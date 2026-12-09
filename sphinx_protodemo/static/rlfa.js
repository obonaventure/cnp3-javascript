/*
 * Fast reroute: remote loop-free alternates (remote LFA, RFC 7490).
 *
 * When no neighbour of S is a loop-free alternate (RFC 5286, see frr.js), S can still protect the link S-E by tunnelling the packets to a
 * remote router X (a "PQ node") that is
 *   - in the P-space of S: S reaches X by shortest paths that never use the protected link S-E:   D(S,X) < cost(S,E) + D(E,X)
 *   - in the Q-space of E: X reaches E by shortest paths that never use the protected link:       D(X,E) < D(X,S) + cost(S,E)
 * and from which the destination D is reached without passing through S:                           D(X,D) < D(X,S) + D(S,D)
 * Extended P-space (option): S can also use the P-space of its neighbours N (the packets are first sent to N, then tunnelled):
 *   D(N,X) < D(N,S) + cost(S,E) + D(E,X).
 * Link costs may be asymmetric ("A-B:2/5"): all distances are directed. ECMP: a destination that has another equal-cost next hop is protected by it.
 *
 * Plain functions (spaces, analyse, coverage, ...) tested outside a browser (tests/rlfa.js), then the page (mountRLFA).
 * Depends on routing.js and frr.js (spf, analyse, parseNet, svgOf, ...).
 */
(function (global) {
  "use strict";
  var ProtoDemo = global.ProtoDemo || (global.ProtoDemo = { protocols: {} });
  var base = ProtoDemo.routing || {}, F = ProtoDemo.frr || {};

  var DEFAULT_LINKS = "A-B:1, B-C:1, C-D:1, D-E:1, E-A:1, C-F:1";
  var DEFAULT_POSITIONS = "A:120,70; B:330,50; C:560,120; D:520,290; E:200,300; F:660,230";
  var INF = Infinity;

  function esc(s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;"); }
  function D(t, x, y) { var d = t[x].dist[y]; return d === undefined ? INF : d; }

  // ------------------------------------------------------------------ P-space, Q-space, PQ nodes

  /**
   * the spaces of the link S-E seen from S: {l (cost of S->E), P, Q, ext: {X: [neighbours N (N != E) through which X is in the extended P-space]}, PQ, extPQ}
   * P: routers X != S with D(S,X) < l + D(E,X); Q: routers Y != S with D(Y,E) < D(Y,S) + l; PQ = P ∩ Q;
   * ext: routers X (not in P) in the P-space of a neighbour N of S: D(N,X) < D(N,S) + l + D(E,X); extPQ = ext ∩ Q.
   */
  function spaces(net, t, S, E) {
    var l = F.cost(net, S, E), P = [], Q = [], ext = {}, nb = F.neighbours(net, S);
    net.routers.forEach(function (x) {
      if (x === S) return;
      if (D(t, S, x) < l + D(t, E, x)) P.push(x);
      if (D(t, x, E) < D(t, x, S) + l) Q.push(x);
    });
    nb.forEach(function (n) {
      if (n === E) return;
      net.routers.forEach(function (x) {
        if (x === S || P.indexOf(x) >= 0) return;
        if (D(t, n, x) < D(t, n, S) + l + D(t, E, x)) { (ext[x] = ext[x] || []).push(n); }
      });
    });
    return {
      l: l, P: P, Q: Q, ext: ext,
      PQ: P.filter(function (x) { return Q.indexOf(x) >= 0; }),
      extPQ: Object.keys(ext).sort().filter(function (x) { return Q.indexOf(x) >= 0; })
    };
  }

  /**
   * the remote LFA candidates of S for the destination d (E is a primary next hop of d): one per router X != S that is in the P-space (or, with
   * `extended`, in the extended P-space) and in the Q-space:
   * {x, via (null: S sends the tunnel along its own shortest path; or the neighbour N through which it is sent), tunnel (cost S -> X), dND: D(X,d), back: D(X,S) + D(S,d), destOK (X reaches d without passing through S), total, chosen}
   * sorted by the preference (lowest total cost, then name); the first usable one is the repair.
   */
  function candidates(net, t, S, E, d, extended) {
    var sp = spaces(net, t, S, E), out = [];
    function add(x, via) {
      var tun = via === null ? D(t, S, x) : F.cost(net, S, via) + D(t, via, x), dxd = D(t, x, d), back = D(t, x, S) + D(t, S, d);
      out.push({ x: x, via: via, tunnel: tun, dXD: dxd, back: back, destOK: dxd < back, total: tun + dxd, chosen: false });
    }
    sp.PQ.forEach(function (x) { add(x, null); });
    if (extended) sp.extPQ.forEach(function (x) { add(x, sp.ext[x].slice().sort(function (a, b) { return F.cost(net, S, a) + D(t, a, x) - F.cost(net, S, b) - D(t, b, x) || (a < b ? -1 : 1); })[0]); });
    out.sort(function (a, b) { return a.total - b.total || (a.x < b.x ? -1 : a.x > b.x ? 1 : 0); });
    var first = out.filter(function (c) { return c.destOK; })[0];
    if (first) first.chosen = true;
    return out;
  }

  /**
   * protection of the link S-E by S: the rows of RFC 5286 (frr.js analyse) completed with the remote LFAs:
   * {dest, cost, nexts, ecmp, local (the RFC 5286 alternate or null), kind: "ecmp" | "lfa" | "rlfa" | "none", alt (neighbour, for ecmp / lfa), pq (candidate for rlfa), cands (all the PQ candidates), why}
   * A remote LFA is looked for only when there is no ECMP or local alternate (RFC 7490: it complements RFC 5286).
   */
  function analyse(net, t, S, E, opts) {
    opts = opts || {};
    var rows = F.analyse(net, t, S, E, opts.prefer), sp = spaces(net, t, S, E);
    return rows.map(function (r) {
      var o = { dest: r.dest, cost: r.cost, nexts: r.nexts, ecmp: r.ecmp, local: r.alt, kind: r.kind, alt: r.alt, pq: null, cands: [], why: r.why, nodeProt: r.nodeProt };
      o.cands = candidates(net, t, S, E, r.dest, !!opts.extended);
      if (r.kind === "none") {
        var pq = o.cands.filter(function (c) { return c.chosen; })[0] || null;
        if (pq) { o.kind = "rlfa"; o.pq = pq; o.why = "remote LFA: tunnel to the PQ node " + pq.x + (pq.via ? " through " + pq.via : ""); }
        else if (!sp.PQ.length && !(opts.extended && sp.extPQ.length)) o.why = "no local LFA and the P-space and the Q-space have no router in common";
        else o.why = "no local LFA; the PQ nodes (" + o.cands.map(function (c) { return c.x; }).join(", ") + ") would send the packets for " + r.dest + " back through " + S;
      }
      return o;
    });
  }

  /** every directed link S->E that is a primary next hop: {s, e, rows, total, protectedN, localN, remoteN, state, spaces} */
  function coverage(net, t, opts) {
    var out = [];
    net.links.forEach(function (l) {
      [[l.a, l.b], [l.b, l.a]].forEach(function (p) {
        var rows = analyse(net, t, p[0], p[1], opts);
        var pr = rows.filter(function (r) { return r.kind !== "none"; }).length;
        out.push({ s: p[0], e: p[1], rows: rows, total: rows.length, protectedN: pr, localN: rows.filter(function (r) { return r.kind === "ecmp" || r.kind === "lfa"; }).length, remoteN: rows.filter(function (r) { return r.kind === "rlfa"; }).length,
          state: !rows.length ? "idle" : pr === rows.length ? "full" : pr === 0 ? "none" : "partial", spaces: spaces(net, t, p[0], p[1]) });
      });
    });
    return out;
  }
  function linkState(cov, a, b) {
    var tot = 0, pr = 0;
    cov.forEach(function (c) { if ((c.s === a && c.e === b) || (c.s === b && c.e === a)) { tot += c.total; pr += c.protectedN; } });
    return !tot ? "idle" : pr === tot ? "full" : pr === 0 ? "none" : "partial";
  }

  /** the path of the repaired packets: [S, ..., X] (tunnel) and [X, ..., d]; the tunnel is sent along S's shortest path to X (or through the neighbour `via`) */
  function repairPaths(t, S, pq, d) {
    var first = pq.via === null ? F.primaryPath(t, S, pq.x) : [S].concat(F.primaryPath(t, pq.via, pq.x));
    return { tunnel: first, rest: F.primaryPath(t, pq.x, d) };
  }
  /** true if one of the shortest paths from x to d (every ECMP choice) uses the directed link u->v */
  function usesEdge(t, x, d, u, v) {
    if (x === d) return false;
    return (t[x].nexts[d] || []).some(function (n) { return (x === u && n === v) || usesEdge(t, n, d, u, v); });
  }

  // ------------------------------------------------------------------ the page

  var CSS = [
    ".fr-link.fr-rep2 .rt-vis{stroke:var(--fr-amber);stroke-width:7;stroke-dasharray:2 6}.fr-link.fr-rep2 .fr-ah{fill:var(--fr-amber)}",
    ".fr-node.fr-p .rt-circ{stroke:#0a7ea4;stroke-width:6}.fr-node.fr-q .rt-circ{stroke:#8250df;stroke-width:6}.fr-node.fr-p.fr-q .rt-circ{stroke:#8250df;stroke-width:6;stroke-dasharray:6 4;fill:rgba(10,126,164,.25)}",
    ".fr-node.fr-s .rt-circ{stroke:var(--rt-msg);stroke-width:7}.fr-node.fr-e .rt-circ{stroke:var(--rt-news);stroke-width:7}.fr-node.fr-n .rt-circ{stroke:var(--fr-amber);stroke-width:7;stroke-dasharray:none;fill:rgba(191,135,0,.3)}",
    ".fr-sp{margin:.2em 0;font-size:.92em}.fr-pq{font-weight:700}.fr-tag-p{color:#0a7ea4;font-weight:700}.fr-tag-q{color:#8250df;font-weight:700}"
  ].join("\n");
  function injectCss() {
    if (F.injectCss) F.injectCss();
    if (typeof document === "undefined" || document.getElementById("rl-css")) return;
    var st = document.createElement("style"); st.id = "rl-css"; st.textContent = CSS; document.head.appendChild(st);
  }

  var FIELDS = [
    { key: "links", label: "Links with their cost: A-B:2 (both directions) or A-B:2/5 (2 from A to B, 5 from B to A), … (up to 8 routers)", attr: "links", def: DEFAULT_LINKS, text: 1, wide: 1 },
    { key: "positions", label: "Positions (optional): A:x,y; B:x,y; … in a 700 × 360 area", attr: "positions", def: null, text: 1, wide: 1 },
    { key: "extended", label: "P-space", attr: "extended", def: "no", select: [["no", "P-space of S only (RFC 7490)"], ["yes", "extended P-space: also the P-space of the neighbours of S"]] }
  ];

  function mountRLFA(el, opts) {
    if (!base.parseTopology || !F.analyse) { el.textContent = "The remote LFA demo needs routing.js and frr.js (load them before rlfa.js)."; return; }
    injectCss();
    opts = opts || {};
    var vals = {}, inputs = {};
    FIELDS.forEach(function (f) {
      var v = opts[f.key];
      if (v === undefined) { var a = el.getAttribute("data-" + f.attr); if (a !== null) v = a; }
      vals[f.key] = v === undefined ? f.def : v;
    });
    if (vals.positions === null) vals.positions = vals.links === DEFAULT_LINKS ? DEFAULT_POSITIONS : "";
    el.innerHTML = ""; el.classList.add("rt");
    var controls = document.createElement("div"); controls.className = "rt-controls";
    FIELDS.forEach(function (f) {
      var lab = document.createElement("label"); lab.textContent = f.label; if (f.wide) lab.className = "rt-wide";
      var inp;
      if (f.select) { inp = document.createElement("select"); f.select.forEach(function (o) { var op = document.createElement("option"); op.value = o[0]; op.textContent = o[1]; inp.appendChild(op); }); }
      else { inp = document.createElement("input"); inp.type = "text"; }
      inp.value = vals[f.key] === null ? "" : vals[f.key];
      if (f.select && inp.value !== String(vals[f.key])) inp.value = f.def;
      lab.appendChild(inp); controls.appendChild(lab); inputs[f.key] = inp;
      inp.addEventListener("change", reset);
    });
    var hint = document.createElement("div"); hint.className = "rt-small";
    hint.innerHTML = "Shortest paths with ECMP, converged. A destination is protected by an <b>ECMP</b> next hop, by a <b>local LFA</b> (RFC 5286: a neighbour) or, when there is none, by a <b>remote LFA</b> (RFC 7490): the packets are tunnelled to a <b>PQ node</b>, a router in the <span class='fr-tag-p'>P-space</span> of S " +
      "(reached by shortest paths that avoid the protected link) and in the <span class='fr-tag-q'>Q-space</span> of E (reaches E without using the link). Link colours: <span class='fr-yes'>green</span> all the destinations protected, <span class='fr-part'>orange</span> some, <span class='fr-no'>red</span> none. " +
      "<b>Click a link</b>, then a direction (or a destination) to see the spaces on the graph (P: blue ring, Q: purple ring, PQ: both), and a destination to see the repair: primary path (blue), tunnel to the PQ node (orange dashed), then the shortest path from the PQ node to the destination (orange dotted).";
    var err = document.createElement("div"); err.className = "rt-err";
    var netDiv = document.createElement("div"), panel = document.createElement("div"), covDiv = document.createElement("div");
    panel.className = "fr-panel"; panel.style.display = "none";
    [controls, hint, err, netDiv, panel, covDiv].forEach(function (x) { el.appendChild(x); });

    var net = null, t = null, cov = null, selLink = null, selDir = null, selRow = null;   // selDir: {s, e}; selRow: destination
    function o() { return { extended: inputs.extended.value === "yes" }; }
    function key(a, b) { return F.edgeKey(a, b); }
    function yn(v) { return v === null ? "n/a" : v ? "<span class='fr-yes'>✓</span>" : "<span class='fr-no'>✗</span>"; }
    function mark(path, cls) { for (var i = 0; i + 1 < path.length; i++) { var g = netDiv.querySelector('.fr-link[data-e="' + key(path[i], path[i + 1]) + '"]'); if (g) g.classList.add(cls); } }
    function pathHtml(p) { return p.map(esc).join(" → "); }
    function listHtml(a, cls) { return a.length ? a.map(function (x) { return "<span class='" + cls + "'>" + esc(x) + "</span>"; }).join(" ") : "<i>none</i>"; }
    function rowOf(rows, d) { var r = null; rows.forEach(function (x) { if (x.dest === d) r = x; }); return r; }

    function draw() {
      Array.prototype.forEach.call(netDiv.querySelectorAll(".fr-link"), function (g) {
        var i = parseInt(g.getAttribute("data-l"), 10), l = net.links[i];
        g.setAttribute("class", "fr-link fr-" + linkState(cov, l.a, l.b) + (i === selLink ? " fr-sel" : ""));
      });
      var cls = {};
      net.routers.forEach(function (r) { cls[r] = "fr-node"; });
      if (selDir) {
        var sp = spaces(net, t, selDir.s, selDir.e);
        sp.P.forEach(function (x) { cls[x] += " fr-p"; });
        if (o().extended) Object.keys(sp.ext).forEach(function (x) { cls[x] += " fr-p"; });
        sp.Q.forEach(function (x) { cls[x] += " fr-q"; });
        cls[selDir.s] += " fr-s"; cls[selDir.e] += " fr-e";
        if (selRow) {
          var row = rowOf(analyse(net, t, selDir.s, selDir.e, o()), selRow);
          if (row) {
            F.primaryPath(t, selDir.s, selRow).length && mark(F.primaryPath(t, selDir.s, selRow), "fr-prim");
            if (row.kind === "rlfa") {
              var rp = repairPaths(t, selDir.s, row.pq, selRow);
              mark(rp.tunnel, "fr-rep"); mark(rp.rest, "fr-rep2"); cls[row.pq.x] += " fr-n";
            } else if (row.alt) { mark(F.repairPath(t, selDir.s, row.alt, selRow), "fr-rep"); cls[row.alt] += " fr-n"; }
          }
        }
      }
      Array.prototype.forEach.call(netDiv.querySelectorAll(".fr-node"), function (g) { g.setAttribute("class", cls[g.getAttribute("data-r")]); });
    }
    function dirHtml(s, e) {
      var rows = analyse(net, t, s, e, o()), sp = spaces(net, t, s, e), h = [], isDir = selDir && selDir.s === s && selDir.e === e;
      h.push("<div class='fr-dir' data-dir='" + esc(s) + esc(e) + "' data-s='" + esc(s) + "' data-e='" + esc(e) + "' tabindex='0' style='cursor:pointer'><b>" + esc(s) + " protects the link " + esc(s) + "–" + esc(e) + "</b>" + (isDir ? " (spaces drawn)" : " (click to draw the spaces)") + "</div>");
      if (!rows.length) { h.push("<div>no destination uses " + esc(e) + " as its next hop at " + esc(s) + ".</div>"); return h.join(""); }
      var pr = rows.filter(function (r) { return r.kind !== "none"; }).length;
      h.push("<div class='fr-sp'>P-space of " + esc(s) + ": " + listHtml(sp.P, "fr-tag-p") + " &nbsp; Q-space of " + esc(e) + ": " + listHtml(sp.Q, "fr-tag-q") + " &nbsp; <b>PQ nodes</b>: " + listHtml(sp.PQ, "fr-pq") +
        (o().extended ? " &nbsp; extended P-space ∩ Q: " + listHtml(sp.extPQ, "fr-pq") : "") + " &nbsp; — " + pr + " of the " + rows.length + " destinations are protected.</div>");
      h.push("<table class='fr-t'><tr><th>destination</th><th>primary path (cost)</th><th>protection</th><th></th></tr>");
      rows.forEach(function (r) {
        var sel = isDir && selRow === r.dest, prot;
        if (r.kind === "ecmp") prot = "<span class='fr-yes'>ECMP</span> via " + esc(r.alt);
        else if (r.kind === "lfa") prot = "<span class='fr-yes'>local LFA</span> via " + esc(r.alt);
        else if (r.kind === "rlfa") prot = "<span class='fr-part'>remote LFA</span>: tunnel to " + esc(r.pq.x) + (r.pq.via ? " via " + esc(r.pq.via) : "") + " (cost " + r.pq.tunnel + ")";
        else prot = "<span class='fr-no'>none</span>";
        h.push("<tr data-d='" + esc(r.dest) + "' data-s='" + esc(s) + "' data-e='" + esc(e) + "' tabindex='0' class='" + (sel ? "fr-selrow" : "") + "'><td><b>" + esc(r.dest) + "</b></td><td>" + pathHtml(F.primaryPath(t, s, r.dest)) + " (" + r.cost + ")" + (r.ecmp ? " <i>ECMP: " + r.nexts.map(esc).join(", ") + "</i>" : "") + "</td><td>" + prot + "</td><td>" + esc(r.why) + "</td></tr>");
      });
      h.push("</table>");
      if (isDir && selRow) {
        var r0 = rowOf(rows, selRow);
        if (r0) {
          var d = r0.dest, l = sp.l;
          h.push("<div><b>Remote LFA candidates for the destination " + esc(d) + "</b> (the router " + esc(s) + " sends to " + esc(e) + " at cost " + l + "; D(" + esc(s) + "," + esc(d) + ") = " + r0.cost + "): " + (r0.kind === "ecmp" || r0.kind === "lfa" ? "not needed, there is a " + (r0.kind === "ecmp" ? "ECMP" : "local") + " alternate" : "") + "</div>");
          h.push("<table class='fr-t'><tr><th>X</th><th>P-space: D(S,X) &lt; cost(S,E) + D(E,X)</th><th>Q-space: D(X,E) &lt; D(X,S) + cost(S,E)</th><th>delivers D: D(X,D) &lt; D(X,S) + D(S,D)</th><th>tunnel path (cost)</th><th>total</th></tr>");
          net.routers.forEach(function (x) {
            if (x === s) return;
            var inP = D(t, s, x) < l + D(t, e, x), inQ = D(t, x, e) < D(t, x, s) + l, c = r0.cands.filter(function (k) { return k.x === x; })[0], extN = sp.ext[x];
            var okD = D(t, x, d) < D(t, x, s) + D(t, s, d);
            h.push("<tr class='" + (c && c.chosen && r0.kind === "rlfa" ? "fr-chosen" : "") + "'><td><b>" + esc(x) + "</b>" + (c && c.chosen && r0.kind === "rlfa" ? " ← PQ node" : "") + "</td><td>" + D(t, s, x) + " &lt; " + l + " + " + D(t, e, x) + " " + yn(inP) +
              (!inP && o().extended && extN ? " <span class='fr-part'>extended: through " + extN.map(esc).join(", ") + "</span>" : "") + "</td><td>" + D(t, x, e) + " &lt; " + D(t, x, s) + " + " + l + " " + yn(inQ) + "</td><td>" + D(t, x, d) + " &lt; " + D(t, x, s) + " + " + D(t, s, d) + " " + yn(okD) + "</td><td>" +
              (c ? pathHtml(repairPaths(t, s, c, d).tunnel) + " (" + c.tunnel + ")" : "—") + "</td><td>" + (c ? c.tunnel + " + " + c.dXD + " = " + c.total : "—") + "</td></tr>");
          });
          h.push("</table>");
        }
      }
      return h.join("");
    }
    function showPanel() {
      if (selLink === null) { panel.style.display = "none"; return; }
      var l = net.links[selLink];
      panel.style.display = "";
      panel.innerHTML = "<b>Link " + esc(l.a) + "–" + esc(l.b) + "</b> (cost " + (l.rcost === l.cost ? l.cost : esc(l.a) + "→" + esc(l.b) + ": " + l.cost + ", " + esc(l.b) + "→" + esc(l.a) + ": " + l.rcost) + ")" + dirHtml(l.a, l.b) + dirHtml(l.b, l.a);
    }
    function showCov() {
      var h = ["<div class='rt-small'><b>Coverage of every link</b> (click a row): destinations whose primary next hop is the link, as seen from each end</div><table class='fr-t'><tr><th>link</th><th>protected by</th><th>destinations</th><th>ECMP / local LFA</th><th>remote LFA</th><th>unprotected</th></tr>"];
      cov.forEach(function (c) {
        if (!c.total) return;
        h.push("<tr data-link='" + esc(key(c.s, c.e)) + "' tabindex='0'><td>" + esc(c.s) + "–" + esc(c.e) + "</td><td>" + esc(c.s) + "</td><td>" + c.rows.map(function (r) { return esc(r.dest); }).join(" ") + "</td><td>" + c.localN + "</td><td class='fr-part'>" + c.remoteN + "</td><td class='" + (c.total - c.protectedN ? "fr-no" : "fr-yes") + "'>" + (c.total - c.protectedN) + " / " + c.total + "</td></tr>");
      });
      h.push("</table>");
      covDiv.innerHTML = h.join("");
    }
    function refresh() { cov = coverage(net, t, o()); draw(); showPanel(); showCov(); }
    function reset() {
      var n = F.parseNet(inputs.links.value, inputs.positions.value);
      if (n.errors.length) { err.textContent = n.errors.join("\n"); return; }
      err.textContent = "";
      net = n; t = F.spfAll(net); selLink = null; selDir = null; selRow = null;
      netDiv.innerHTML = F.svgOf(net);
      refresh();
    }
    netDiv.addEventListener("click", function (e) {
      var g = e.target; while (g && g !== netDiv && !(g.getAttribute && g.getAttribute("data-l") !== null)) g = g.parentNode;
      if (!g || g === netDiv) return;
      var j = parseInt(g.getAttribute("data-l"), 10); selLink = selLink === j ? null : j; selDir = null; selRow = null; refresh();
    });
    netDiv.addEventListener("keydown", function (e) { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.target.dispatchEvent(new MouseEvent("click", { bubbles: true })); } });
    function up(e) {
      var tr = e.target; while (tr && tr !== el && !(tr.getAttribute && (tr.getAttribute("data-d") !== null || tr.getAttribute("data-link") !== null || tr.getAttribute("data-dir") !== null))) tr = tr.parentNode;
      if (!tr || tr === el) return;
      if (tr.getAttribute("data-link") !== null) {
        var k = tr.getAttribute("data-link"), idx = -1; net.links.forEach(function (l, i) { if (key(l.a, l.b) === k) idx = i; });
        selLink = idx; selDir = { s: tr.querySelectorAll("td")[1].textContent, e: k.split("-")[0] === tr.querySelectorAll("td")[1].textContent ? k.split("-")[1] : k.split("-")[0] }; selRow = null; refresh(); return;
      }
      var s = tr.getAttribute("data-s"), e2 = tr.getAttribute("data-e");
      if (tr.getAttribute("data-dir") !== null) { selDir = selDir && selDir.s === s && selDir.e === e2 ? null : { s: s, e: e2 }; selRow = null; refresh(); return; }
      var d = tr.getAttribute("data-d");
      selRow = selDir && selDir.s === s && selDir.e === e2 && selRow === d ? null : d; selDir = { s: s, e: e2 }; refresh();
    }
    panel.addEventListener("click", up); covDiv.addEventListener("click", up);
    [panel, covDiv].forEach(function (x) { x.addEventListener("keydown", function (e) { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); up(e); } }); });
    reset();
  }

  ProtoDemo.rlfa = {
    DEFAULT_LINKS: DEFAULT_LINKS, DEFAULT_POSITIONS: DEFAULT_POSITIONS,
    spaces: spaces, candidates: candidates, analyse: analyse, coverage: coverage, linkState: linkState, repairPaths: repairPaths, usesEdge: usesEdge
  };
  ProtoDemo.protocols.rlfa = mountRLFA;

  function autoMount() {
    var nodes = document.querySelectorAll(".protocol-demo[data-protocol]");
    Array.prototype.forEach.call(nodes, function (el) {
      if (el.getAttribute("data-protocol") === "rlfa" && !el.getAttribute("data-mounted")) { el.setAttribute("data-mounted", "1"); mountRLFA(el); }
    });
  }
  if (typeof document !== "undefined") {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", autoMount);
    else autoMount();
  }
})(typeof window !== "undefined" ? window : this);

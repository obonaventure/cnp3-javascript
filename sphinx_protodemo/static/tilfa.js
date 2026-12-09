/*
 * Fast reroute: TI-LFA, Topology Independent Loop-Free Alternate with Segment Routing (RFC 9855).
 *
 * The network runs a link-state IGP with Segment Routing (every router has a Node-SID, and every link an Adjacency-SID); the IGP has converged.
 * The Point of Local Repair (PLR) S protects the traffic whose primary next hop is E against the failure of the link S-E ("link protection")
 * or of the router E ("node protection"). For each destination D the repair path is the *post-convergence path*: the shortest path from S to D
 * in the topology without the failed resource. It is encoded as a repair list (RL) of segments pushed in front of the packet:
 *   - the outgoing interface is set by S (a neighbour on the post-convergence path, no segment needed: RFC 9855 section 5.1), or by the first Node-SID of the RL;
 *   - a Node-SID(Y) is followed by the routers along the *old* shortest paths (pre-convergence: the other routers have not reacted yet) and is usable
 *     only if none of those paths, ECMP splits included, transits the failed resource: Y is in the P-space of the router that processes the segment;
 *   - an Adjacency-SID(U->V) forces the link U->V (used when no Node-SID is safe);
 *   - the RL ends at a node Q of the Q-space of D (its old shortest paths to D do not transit the failed resource): the original segment (the Node-SID of D) then takes over.
 * The size of the RL is minimised (fewest segments, then fewest adjacency segments); the RFC leaves this optimisation to the implementation (sections 3, 5.4).
 * RFC section numbers of the repair: 5.1 neighbour (no segment, LFA-like), 5.2 one Node-SID (PQ node, remote LFA-like), 5.3 two segments (P and Q adjacent), 5.4 longer lists.
 * Asymmetric costs ("A-B:2/5") and ECMP are supported: all the distances are directed, and every post-convergence ECMP path is considered.
 *
 * Plain functions (analyse, coverage, encode, walk, ...) tested outside a browser (tests/tilfa.js), then the page (mountTILFA).
 * Depends on routing.js and frr.js.
 */
(function (global) {
  "use strict";
  var ProtoDemo = global.ProtoDemo || (global.ProtoDemo = { protocols: {} });
  var base = ProtoDemo.routing || {}, F = ProtoDemo.frr || {};

  var DEFAULT_LINKS = "S-N1:1, S-N2:2, N1-R1:1, N1-R3:1, N2-R1:2, R1-R2:1, R2-R3:10, R3-D:1, N2-N3:1, N3-R2:15";
  var DEFAULT_POSITIONS = "S:60,180; N1:230,70; N2:230,290; R1:380,180; R2:520,300; R3:560,70; D:670,170; N3:380,335";
  var INF = Infinity;

  function esc(s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;"); }
  function D(t, x, y) { var d = t[x].dist[y]; return d === undefined ? INF : d; }

  // ------------------------------------------------------------------ failures and old / new topologies

  /** {mode: "link" | "node", s, e}: the link S-E or the router E fails */
  function failure(S, E, mode) { return { mode: mode === "node" ? "node" : "link", s: S, e: E }; }
  function edgeFails(f, u, v) { return f.mode === "node" ? (u === f.e || v === f.e) : ((u === f.s && v === f.e) || (u === f.e && v === f.s)); }
  /** the network after the failure (the links of the failed resource are removed) */
  function newNet(net, f) {
    return { routers: net.routers, pos: net.pos, errors: [], links: net.links.filter(function (l) { return !edgeFails(f, l.a, l.b); }) };
  }
  /** true if one of the pre-convergence shortest paths from a to b (every ECMP choice) transits the failed resource (for a node failure: b = E counts) */
  function usesFail(t, a, b, f) {
    if (f.mode === "node" && (a === f.e || b === f.e)) return true;
    function go(x) {
      if (x === b) return false;
      return (t[x].nexts[b] || []).some(function (n) { return edgeFails(f, x, n) || go(n); });
    }
    return go(a);
  }
  function safe(t, a, b, f) { return !usesFail(t, a, b, f); }

  /** the spaces of RFC 9855 section 2.1: P(S,X), the extended P'(S,X) (union of the P-spaces of the neighbours that do not use X) and Q(D,X) */
  function spaces(net, t, f, d) {
    var S = f.s, P = [], ext = [], Q = [];
    net.routers.forEach(function (x) {
      if (x !== S && safe(t, S, x, f)) P.push(x);
      if (d && safe(t, x, d, f) && !(f.mode === "node" && x === f.e)) Q.push(x);
    });
    F.neighbours(net, S).forEach(function (n) {
      if (f.mode === "node" ? n === f.e : usesFail(t, S, n, f)) return;   // neighbours reachable from S using X are excluded
      net.routers.forEach(function (x) { if (x !== S && ext.indexOf(x) < 0 && safe(t, n, x, f)) ext.push(x); });
    });
    return { P: P, ext: ext.sort(), Q: Q };
  }

  // ------------------------------------------------------------------ the repair list

  function pcPaths(tn, S, d) {   // all the post-convergence shortest paths (ECMP)
    var out = [];
    (function go(x, p) {
      if (out.length >= 40) return;
      if (x === d) { out.push(p.slice()); return; }
      (tn[x].nexts[d] || []).forEach(function (n) { p.push(n); go(n, p); p.pop(); });
    })(S, [S]);
    return out;
  }

  /**
   * the shortest repair list that follows the post-convergence path pth = [S, v1, ..., D]: {segs, iface, path, q, adjs, count}
   * segs: [{type: "node", to} | {type: "adj", from, to}]; iface: the outgoing interface of S (the neighbour; for a Node-SID the first hops of S's old shortest paths).
   * The first hop S->v1 can be taken without segment (the outgoing interface), the RL then starts at v1; every other move costs one segment:
   * Node-SID(vk) from vj if no old shortest path from vj to vk transits the failure, Adjacency-SID(vj->vj+1) otherwise. The RL stops at a node vq of Q(D, X).
   */
  function encodePath(net, t, f, pth) {
    var d = pth[pth.length - 1], K = pth.length - 1, best = [], j, k;
    best[0] = { n: 0, adj: 0, prev: -1, seg: null };
    function relax(to, cand) { if (!best[to] || cand.n < best[to].n || (cand.n === best[to].n && cand.adj < best[to].adj)) best[to] = cand; }
    for (j = 0; j <= K; j++) {
      if (!best[j]) continue;
      var b = best[j];
      if (j === 0 && K >= 1) relax(1, { n: b.n, adj: b.adj, prev: 0, seg: null, free: true });
      for (k = j + 1; k <= K; k++) if (safe(t, pth[j], pth[k], f)) relax(k, { n: b.n + 1, adj: b.adj, prev: j, seg: { type: "node", to: pth[k] } });
      if (j >= 1 && j < K) relax(j + 1, { n: b.n + 1, adj: b.adj + 1, prev: j, seg: { type: "adj", from: pth[j], to: pth[j + 1] } });
    }
    var bq = -1;
    for (k = 1; k <= K; k++) {
      if (!best[k] || !safe(t, pth[k], d, f)) continue;
      if (bq < 0 || best[k].n < best[bq].n || (best[k].n === best[bq].n && best[k].adj < best[bq].adj)) bq = k;
    }
    if (bq < 0) return null;
    var segs = [], c = bq, free = false;
    while (c > 0) { var bb = best[c]; if (bb.seg) segs.unshift(bb.seg); else free = true; c = bb.prev; }
    var iface;
    if (free) iface = [pth[1]];
    else iface = (t[f.s].nexts[segs[0].type === "node" ? segs[0].to : segs[0].to] || []).slice();   // the first segment is a Node-SID (an Adj-SID is only used after the first hop)
    return { segs: segs, iface: iface, path: pth, q: pth[bq], qIndex: bq, adjs: best[bq].adj, count: best[bq].n, free: free };
  }

  /**
   * what happens to the repaired packet: follow the segments hop by hop with the pre-convergence forwarding tables (every ECMP choice):
   * {ok, paths (all the node paths S ... D), cost, reason}; ok if every path avoids the failed resource, reaches d and costs `want`
   */
  function walk(net, t, f, enc, d, want) {
    var S = f.s, paths = [], bad = null, n0 = net.routers.length * 4;
    function cost(p) { var c = 0; for (var i = 0; i + 1 < p.length; i++) c += F.cost(net, p[i], p[i + 1]); return c; }
    function step(x, list, p) {
      if (bad || paths.length > 200) return;
      if (p.length > n0) { bad = "forwarding loop"; return; }
      if (list.length) {
        var sg = list[0];
        if (sg.type === "node") {
          if (x === sg.to) { step(x, list.slice(1), p); return; }
          var nx = t[x].nexts[sg.to] || [];
          if (!nx.length) { bad = "no route to " + sg.to + " at " + x; return; }
          nx.forEach(function (n) { if (edgeFails(f, x, n)) { bad = x + " would send the packet into the failed resource towards " + sg.to; return; } step(n, list, p.concat([n])); });
        } else {
          if (x !== sg.from) { bad = "the Adjacency-SID " + sg.from + "->" + sg.to + " is processed at " + x; return; }
          if (edgeFails(f, sg.from, sg.to)) { bad = "the Adjacency-SID uses the failed resource"; return; }
          step(sg.to, list.slice(1), p.concat([sg.to]));
        }
        return;
      }
      if (x === d) { paths.push(p); return; }   // the original segment (Node-SID of d)
      var nn = t[x].nexts[d] || [];
      if (!nn.length) { bad = "no route to " + d + " at " + x; return; }
      nn.forEach(function (n) { if (edgeFails(f, x, n)) { bad = x + " would send the packet into the failed resource towards " + d; return; } step(n, list, p.concat([n])); });
    }
    if (enc.free) step(enc.path[1], enc.segs, [S, enc.path[1]]);
    else if (enc.segs.length) {
      var s0 = enc.segs[0], nx0 = t[S].nexts[s0.to] || [];
      nx0.forEach(function (n) { if (edgeFails(f, S, n)) { bad = "S would send the packet into the failed resource"; return; } step(n, enc.segs, [S, n]); });
    } else bad = "empty list without outgoing interface";
    if (!bad && !paths.length) bad = "the packet is dropped";
    if (!bad) paths.forEach(function (p) { if (p[p.length - 1] !== d || cost(p) !== want) bad = "a path costs " + cost(p) + " instead of " + want + " (" + p.join("-") + ")"; if (p.some(function (x, i) { return i > 0 && f.mode === "node" && x === f.e; })) bad = "a path goes through the failed router"; });
    return { ok: !bad, paths: paths, reason: bad };
  }

  /** RFC 9855 section describing a repair of that size */
  function rfcSection(count) { return count === 0 ? "5.1" : count === 1 ? "5.2" : count === 2 ? "5.3" : "5.4"; }

  /**
   * protection of S against the failure f = S-E (link) or E (node): one row per destination D (D != S, and D != E in node mode) whose old shortest paths from S use E:
   * {dest, cost, nexts, ecmp, pcCost, npc (number of post-convergence ECMP paths), enc (the shortest repair list), status: "ok" | "msd" | "none", count, section, spaces (P, ext, Q)}
   * opts.msd: Maximum SID Depth of the PLR (a repair longer than that cannot be installed).
   */
  function analyse(net, t, S, E, opts) {
    opts = opts || {};
    var f = failure(S, E, opts.mode), tn = F.spfAll(newNet(net, f)), msd = opts.msd || 99, rows = [];
    net.routers.slice().sort().forEach(function (d) {
      if (d === S || (f.mode === "node" && d === E)) return;
      var nexts = t[S].nexts[d];
      if (!nexts || nexts.indexOf(E) < 0) return;
      var r = { dest: d, cost: D(t, S, d), nexts: nexts.slice(), ecmp: nexts.length > 1, pcCost: D(tn, S, d), npc: 0, enc: null, status: "none", count: null, section: null, why: "" };
      if (r.pcCost === INF) { r.why = "no path to " + d + " after the failure"; rows.push(r); return; }
      var ps = pcPaths(tn, S, d), bestE = null;
      r.npc = ps.length;
      ps.forEach(function (p) {
        var e = encodePath(net, t, f, p);
        if (e && (!bestE || e.count < bestE.count || (e.count === bestE.count && e.adjs < bestE.adjs))) bestE = e;
      });
      if (!bestE) { r.why = "no repair list found"; rows.push(r); return; }
      r.enc = bestE; r.count = bestE.count; r.section = rfcSection(bestE.count);
      r.status = bestE.count > msd ? "msd" : "ok";
      r.why = r.status === "msd" ? "the repair list needs " + bestE.count + " segments: more than the MSD (" + msd + ")" : "";
      rows.push(r);
    });
    return rows;
  }

  /** every directed link S->E used as a next hop: {s, e, rows, total, ok, state: "full" | "partial" | "none" | "idle", counts: {0, 1, 2, 3 (3 or more)}, max} */
  function coverage(net, t, opts) {
    var out = [];
    net.links.forEach(function (l) {
      [[l.a, l.b], [l.b, l.a]].forEach(function (p) {
        var rows = analyse(net, t, p[0], p[1], opts), counts = { 0: 0, 1: 0, 2: 0, 3: 0 }, ok = 0, mx = 0;
        rows.forEach(function (r) { if (r.count !== null) { counts[Math.min(3, r.count)]++; mx = Math.max(mx, r.count); } if (r.status === "ok") ok++; });
        out.push({ s: p[0], e: p[1], rows: rows, total: rows.length, ok: ok, counts: counts, max: mx, state: !rows.length ? "idle" : ok === rows.length ? "full" : ok === 0 ? "none" : "partial" });
      });
    });
    return out;
  }
  function linkState(cov, a, b) {
    var tot = 0, ok = 0;
    cov.forEach(function (c) { if ((c.s === a && c.e === b) || (c.s === b && c.e === a)) { tot += c.total; ok += c.ok; } });
    return !tot ? "idle" : ok === tot ? "full" : ok === 0 ? "none" : "partial";
  }

  // ------------------------------------------------------------------ the page

  var CSS = [
    ".fr-node.fr-p .rt-circ{stroke:#0a7ea4;stroke-width:6}.fr-node.fr-q .rt-circ{stroke:#8250df;stroke-width:6}.fr-node.fr-p.fr-q .rt-circ{stroke:#8250df;stroke-width:6;stroke-dasharray:6 4;fill:rgba(10,126,164,.25)}",
    ".fr-node.fr-s .rt-circ{stroke:var(--rt-msg);stroke-width:7}.fr-node.fr-e .rt-circ{stroke:var(--rt-news);stroke-width:7}.fr-node.fr-n .rt-circ{stroke:var(--fr-amber);stroke-width:7;stroke-dasharray:none;fill:rgba(191,135,0,.3)}",
    ".fr-link.fr-rep2 .rt-vis{stroke:var(--fr-amber);stroke-width:7;stroke-dasharray:2 6}.fr-link.fr-rep2 .fr-ah{fill:var(--fr-amber)}",
    ".fr-link.fr-dead .rt-vis{stroke:var(--rt-news);stroke-width:7;stroke-dasharray:3 9}",
    ".fr-sp{margin:.2em 0;font-size:.92em}.fr-tag-p{color:#0a7ea4;font-weight:700}.fr-tag-q{color:#8250df;font-weight:700}.fr-seg{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:.95em}"
  ].join("\n");
  function injectCss() {
    if (F.injectCss) F.injectCss();
    if (typeof document === "undefined" || document.getElementById("ti-css")) return;
    var st = document.createElement("style"); st.id = "ti-css"; st.textContent = CSS; document.head.appendChild(st);
  }

  var FIELDS = [
    { key: "links", label: "Links with their cost: A-B:2 (both directions) or A-B:2/5 (2 from A to B, 5 from B to A), … (up to 8 routers)", attr: "links", def: DEFAULT_LINKS, text: 1, wide: 1 },
    { key: "positions", label: "Positions (optional): A:x,y; B:x,y; … in a 700 × 360 area", attr: "positions", def: null, text: 1, wide: 1 },
    { key: "protect", label: "Protection", attr: "protect", def: "link", select: [["link", "link protection: the link S-E fails"], ["node", "node protection: the router E fails"]] },
    { key: "msd", label: "Maximum SID Depth of the routers (segments in a repair list)", attr: "msd", def: "3", select: [["1", "1"], ["2", "2"], ["3", "3"], ["4", "4"], ["5", "5"], ["8", "8"]] }
  ];

  function mountTILFA(el, opts) {
    if (!base.parseTopology || !F.analyse) { el.textContent = "The TI-LFA demo needs routing.js and frr.js (load them before tilfa.js)."; return; }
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
    hint.innerHTML = "Segment Routing, IGP converged. When the link S-E (or the router E) fails, the router S repairs the traffic along the <b>post-convergence path</b>: the shortest path of the network without the failure, which the packet follows thanks to a short <b>repair list</b> of segments. " +
      "A <b>Node-SID</b> can be used only towards a router the <i>old</i> shortest paths reach without transiting the failure (<span class='fr-tag-p'>P-space</span>); otherwise an <b>Adjacency-SID</b> forces one link. The list ends at a router of the <span class='fr-tag-q'>Q-space</span> of the destination. " +
      "Link colours: <span class='fr-yes'>green</span> every destination is repaired within the MSD, <span class='fr-part'>orange</span> some, <span class='fr-no'>red</span> none. <b>Click a link</b>, then a direction and a destination: primary path (blue), repair path (orange dashed to the end of the list, dotted afterwards).";
    var err = document.createElement("div"); err.className = "rt-err";
    var netDiv = document.createElement("div"), panel = document.createElement("div"), covDiv = document.createElement("div");
    panel.className = "fr-panel"; panel.style.display = "none";
    [controls, hint, err, netDiv, panel, covDiv].forEach(function (x) { el.appendChild(x); });

    var net = null, t = null, cov = null, selLink = null, selDir = null, selRow = null;
    function o() { return { mode: inputs.protect.value === "node" ? "node" : "link", msd: parseInt(inputs.msd.value, 10) || 3 }; }
    function key(a, b) { return F.edgeKey(a, b); }
    function mark(path, cls) { for (var i = 0; i + 1 < path.length; i++) { var g = netDiv.querySelector('.fr-link[data-e="' + key(path[i], path[i + 1]) + '"]'); if (g) g.classList.add(cls); } }
    function pathHtml(p) { return p.map(esc).join(" → "); }
    function listHtml(a, cls) { return a.length ? a.map(function (x) { return "<span class='" + cls + "'>" + esc(x) + "</span>"; }).join(" ") : "<i>none</i>"; }
    function segHtml(sg) { return sg.type === "node" ? "Node-SID(" + esc(sg.to) + ")" : "Adj-SID(" + esc(sg.from) + "→" + esc(sg.to) + ")"; }
    function rlHtml(enc) { return enc.segs.length ? "<span class='fr-seg'>⟨" + enc.segs.map(segHtml).join(", ") + "⟩</span>" : "<span class='fr-seg'>⟨⟩ (empty)</span>"; }
    function rowOf(rows, d) { var r = null; rows.forEach(function (x) { if (x.dest === d) r = x; }); return r; }
    function journey(r) {   // the repaired packet's path (first ECMP choice at each step) split into the part carried by the list and the rest
      var f = failure(selDir.s, selDir.e, o().mode), w = walk(net, t, f, r.enc, r.dest, r.pcCost);
      if (!w.paths.length) return null;
      var p = w.paths[0], qi = p.indexOf(r.enc.q);
      return { all: p, upto: qi < 0 ? p : p.slice(0, qi + 1), rest: qi < 0 ? [] : p.slice(qi), walk: w };
    }

    function draw() {
      Array.prototype.forEach.call(netDiv.querySelectorAll(".fr-link"), function (g) {
        var i = parseInt(g.getAttribute("data-l"), 10), l = net.links[i];
        g.setAttribute("class", "fr-link fr-" + linkState(cov, l.a, l.b) + (i === selLink ? " fr-sel" : ""));
      });
      var cls = {};
      net.routers.forEach(function (r) { cls[r] = "fr-node"; });
      if (selDir) {
        var f = failure(selDir.s, selDir.e, o().mode), row = selRow ? rowOf(analyse(net, t, selDir.s, selDir.e, o()), selRow) : null, sp = spaces(net, t, f, selRow);
        sp.P.forEach(function (x) { cls[x] += " fr-p"; });
        sp.Q.forEach(function (x) { if (selRow) cls[x] += " fr-q"; });
        cls[selDir.s] += " fr-s"; cls[selDir.e] += " fr-e";
        if (f.mode === "link") { var gl = netDiv.querySelector('.fr-link[data-e="' + key(selDir.s, selDir.e) + '"]'); if (gl) gl.classList.add("fr-dead"); }
        if (row && row.enc) {
          mark(F.primaryPath(t, selDir.s, selRow), "fr-prim");
          var j = journey(row);
          if (j) { mark(j.upto, "fr-rep"); mark(j.rest, "fr-rep2"); }
          row.enc.segs.forEach(function (sg) { if (sg.type === "node") cls[sg.to] += " fr-n"; });
        }
      }
      Array.prototype.forEach.call(netDiv.querySelectorAll(".fr-node"), function (g) { g.setAttribute("class", cls[g.getAttribute("data-r")]); });
    }
    function dirHtml(s, e) {
      var mode = o().mode, rows = analyse(net, t, s, e, o()), h = [], isDir = selDir && selDir.s === s && selDir.e === e;
      h.push("<div class='fr-dir' data-dir='" + esc(s) + esc(e) + "' data-s='" + esc(s) + "' data-e='" + esc(e) + "' tabindex='0' style='cursor:pointer'><b>" + esc(s) + " protects against the failure of " + (mode === "node" ? "the router " + esc(e) : "the link " + esc(s) + "–" + esc(e)) + "</b>" + (isDir ? " (P-space drawn)" : " (click to draw the P-space)") + "</div>");
      if (!rows.length) { h.push("<div>no destination uses " + esc(e) + " as its next hop at " + esc(s) + ".</div>"); return h.join(""); }
      var ok = rows.filter(function (r) { return r.status === "ok"; }).length;
      h.push("<div class='fr-sp'>" + ok + " of the " + rows.length + " destinations are repaired within the MSD (" + o().msd + ").</div>");
      h.push("<table class='fr-t'><tr><th>destination</th><th>primary path (cost)</th><th>post-convergence path (cost)</th><th>repair list</th><th>RFC 9855</th><th></th></tr>");
      rows.forEach(function (r) {
        var sel = isDir && selRow === r.dest, pc = "—", rl = "<span class='fr-no'>none</span>", sec = "";
        if (r.enc) { pc = pathHtml(r.enc.path) + " (" + r.pcCost + ")" + (r.npc > 1 ? " <i>" + r.npc + " ECMP paths</i>" : ""); rl = (r.status === "ok" ? "" : "<span class='fr-no'>✗ </span>") + rlHtml(r.enc) + " (" + r.count + ")"; sec = "§" + r.section; }
        h.push("<tr data-d='" + esc(r.dest) + "' data-s='" + esc(s) + "' data-e='" + esc(e) + "' tabindex='0' class='" + (sel ? "fr-selrow" : "") + "'><td><b>" + esc(r.dest) + "</b></td><td>" + pathHtml(F.primaryPath(t, s, r.dest)) + " (" + r.cost + ")" + (r.ecmp ? " <i>ECMP: " + r.nexts.map(esc).join(", ") + "</i>" : "") + "</td><td>" + pc + "</td><td>" + rl + "</td><td>" + sec + "</td><td>" + esc(r.why) + "</td></tr>");
      });
      h.push("</table>");
      if (isDir && selRow) {
        var r0 = rowOf(rows, selRow), f = failure(s, e, mode);
        if (r0 && r0.enc) {
          var sp = spaces(net, t, f, selRow), enc = r0.enc, j = journey(r0);
          h.push("<div class='fr-sp'><b>Spaces</b> (pre-convergence shortest paths that do not transit " + (mode === "node" ? esc(e) : "the link " + esc(s) + "–" + esc(e)) + "): P(" + esc(s) + ") = " + listHtml(sp.P, "fr-tag-p") + " &nbsp; extended P' = " + listHtml(sp.ext, "fr-tag-p") + " &nbsp; Q(" + esc(selRow) + ") = " + listHtml(sp.Q, "fr-tag-q") + "</div>");
          h.push("<div><b>Encoding of the post-convergence path " + pathHtml(enc.path) + "</b> (cost " + r0.pcCost + ")</div>");
          h.push("<table class='fr-t'><tr><th>router</th><th>on the path</th><th>Node-SID usable from " + esc(s) + "? (P-space)</th><th>reaches " + esc(selRow) + " without the failure? (Q-space)</th></tr>");
          enc.path.forEach(function (x, i) {
            h.push("<tr class='" + (x === enc.q ? "fr-chosen" : "") + "'><td><b>" + esc(x) + "</b>" + (x === enc.q ? " ← end of the list (Q node)" : "") + "</td><td>" + i + "</td><td>" + (i === 0 ? "—" : (safe(t, s, x, f) ? "<span class='fr-yes'>✓</span>" : "<span class='fr-no'>✗</span>")) + "</td><td>" + (i === 0 ? "—" : (safe(t, x, selRow, f) ? "<span class='fr-yes'>✓</span>" : "<span class='fr-no'>✗</span>")) + "</td></tr>");
          });
          h.push("</table>");
          h.push("<div><b>Repair at " + esc(s) + "</b>: " + (enc.free ? "outgoing interface towards <b>" + esc(enc.iface[0]) + "</b> (a neighbour on the post-convergence path, no segment needed)" : "outgoing interface towards " + enc.iface.map(esc).join(" or ") + " (the old shortest paths to " + esc(enc.segs[0].to) + ")") +
            "; repair list " + rlHtml(enc) + " pushed in front of the Node-SID(" + esc(selRow) + ")" + (enc.segs.length ? "; each segment is popped when its router is reached." : ".") + "</div>");
          if (enc.segs.length) {
            h.push("<ol class='fr-sp'>" + enc.segs.map(function (sg, i) {
              var from = sg.type === "adj" ? sg.from : (i === 0 ? s : enc.segs[i - 1].to);
              return "<li>" + segHtml(sg) + (sg.type === "node" ? ": from " + esc(from) + " the old shortest path(s) to " + esc(sg.to) + " avoid the failure, so the packet is forwarded normally." : ": no Node-SID is safe here, the link " + esc(sg.from) + "→" + esc(sg.to) + " is forced.") + "</li>";
            }).join("") + "</ol>");
          }
          h.push("<div>Then the packet follows the old shortest paths to " + esc(selRow) + " from " + esc(enc.q) + ". " + (j && j.walk.ok ? "<span class='fr-yes'>Verified</span>: every ECMP choice avoids the failure and costs " + r0.pcCost + " (the post-convergence cost)." : "<span class='fr-no'>Problem: " + esc(j ? j.walk.reason : "no path") + "</span>") + (j ? " Path: " + pathHtml(j.all) + "." : "") + "</div>");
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
      var h = ["<div class='rt-small'><b>Size of the repair lists</b> (click a row): destinations whose primary next hop is " + (o().mode === "node" ? "the router" : "the link") + ", as seen from each end; MSD " + o().msd + "</div><table class='fr-t'><tr><th>protects</th><th>from</th><th>destinations</th><th>0 segments (§5.1)</th><th>1 (§5.2)</th><th>2 (§5.3)</th><th>3 or more (§5.4)</th><th>not repaired</th></tr>"];
      cov.forEach(function (c) {
        if (!c.total) return;
        h.push("<tr data-link='" + esc(key(c.s, c.e)) + "' tabindex='0'><td>" + (o().mode === "node" ? "router " + esc(c.e) : "link " + esc(c.s) + "–" + esc(c.e)) + "</td><td>" + esc(c.s) + "</td><td>" + c.rows.map(function (r) { return esc(r.dest); }).join(" ") + "</td><td>" + c.counts[0] + "</td><td>" + c.counts[1] + "</td><td>" + c.counts[2] + "</td><td>" + c.counts[3] + "</td><td class='" + (c.total - c.ok ? "fr-no" : "fr-yes") + "'>" + (c.total - c.ok) + " / " + c.total + "</td></tr>");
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
        var k = tr.getAttribute("data-link"), from = tr.querySelectorAll("td")[1].textContent, idx = -1; net.links.forEach(function (l, i) { if (key(l.a, l.b) === k) idx = i; });
        selLink = idx; selDir = { s: from, e: k.split("-")[0] === from ? k.split("-")[1] : k.split("-")[0] }; selRow = null; refresh(); return;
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

  ProtoDemo.tilfa = {
    DEFAULT_LINKS: DEFAULT_LINKS, DEFAULT_POSITIONS: DEFAULT_POSITIONS,
    failure: failure, newNet: newNet, usesFail: usesFail, spaces: spaces, pcPaths: pcPaths, encodePath: encodePath, walk: walk, analyse: analyse, coverage: coverage, linkState: linkState, rfcSection: rfcSection, edgeFails: edgeFails
  };
  ProtoDemo.protocols.tilfa = mountTILFA;

  function autoMount() {
    var nodes = document.querySelectorAll(".protocol-demo[data-protocol]");
    Array.prototype.forEach.call(nodes, function (el) {
      if (el.getAttribute("data-protocol") === "tilfa" && !el.getAttribute("data-mounted")) { el.setAttribute("data-mounted", "1"); mountTILFA(el); }
    });
  }
  if (typeof document !== "undefined") {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", autoMount);
    else autoMount();
  }
})(typeof window !== "undefined" ? window : this);

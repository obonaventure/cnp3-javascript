/*
 * Fast reroute: loop-free alternates (LFA, RFC 5286).
 *
 * The network runs a shortest-path (link-state) protocol that has converged; costs may be asymmetric ("A-B:2/5": 2 from A to B,
 * 5 from B to A; a link fails in both directions) and ECMP is taken into account. For a router S and one of its links S-E, the question is: when that link fails, can S immediately
 * send the packets of every destination D whose primary next hop is E to another neighbour N, without waiting for
 * the routing protocol to converge, and without N sending them back? RFC 5286 conditions, with D(x,y) the
 * shortest-path distance:
 *   loop-free (inequality 1):      D(N,D) < D(N,S) + D(S,D)      N does not send the packets back through S
 *   node-protecting (inequality 2): D(N,D) < D(N,E) + D(E,D)     N does not use E either (E may be the router that failed)
 *   downstream (inequality 3):     D(N,D) < D(S,D)               N is closer to D than S (no loop even with several failures)
 * ECMP: if D has several equal-cost primary next hops, the others are alternates already (RFC 5286 section 3.5-3.8:
 * they are preferred over the other loop-free neighbours).
 *
 * Plain functions (parseTopology from routing.js, spfAll, analyse, coverage, repairPath, ...) that do not touch
 * the page, so that they can be tested outside a browser (tests/frr.js); then the page (mountFRR).
 * Depends on routing.js (parseTopology, injectCss, esc).
 */
(function (global) {
  "use strict";
  var ProtoDemo = global.ProtoDemo || (global.ProtoDemo = { protocols: {} });
  var base = ProtoDemo.routing || {};

  var DEFAULT_LINKS = "A-B:2, A-C:5, B-C:1, B-D:2, C-E:2, D-E:1, D-F:4, E-F:2";
  var DEFAULT_POSITIONS = "A:70,180; B:230,60; C:230,300; D:470,60; E:470,300; F:630,180";
  var INF = Infinity, RADIUS = 22;
  var uid = 0;

  function esc(s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;"); }

  // ------------------------------------------------------------------ shortest paths

  function linkBetween(net, a, b) {
    for (var i = 0; i < net.links.length; i++) { var l = net.links[i]; if ((l.a === a && l.b === b) || (l.a === b && l.b === a)) return l; }
    return null;
  }
  /** the cost of the link from u to v (asymmetric weights: l.cost is the cost from l.a to l.b, l.rcost from l.b to l.a) */
  function cost(net, u, v) {
    var l = linkBetween(net, u, v);
    return !l ? INF : l.a === u ? l.cost : (l.rcost === undefined ? l.cost : l.rcost);
  }
  /** "A-B:2/5, B-C:1" -> routing.parseTopology + asymmetric costs: {routers, links: [{a, b, cost (a to b), rcost (b to a)}], pos, errors} */
  function parseNet(linksText, posText) {
    var rev = {}, errors = [];
    var plain = String(linksText).split(/[,;\n]+/).map(function (item) {
      var m = /^\s*([A-Za-z0-9]+)\s*-\s*([A-Za-z0-9]+)\s*:\s*(\d+)\s*\/\s*(\d+)\s*$/.exec(item);
      if (!m) return item;
      var r = parseInt(m[4], 10);
      if (!(r >= 1 && r < 16)) errors.push("Links: the cost of " + m[2] + "-" + m[1] + " must be between 1 and 15");
      rev[m[1] + "-" + m[2]] = r;
      return m[1] + "-" + m[2] + ":" + m[3];
    }).join(",");
    var n = base.parseTopology(plain, posText);
    n.errors = errors.concat(n.errors);
    n.links.forEach(function (l) { l.rcost = rev[l.a + "-" + l.b] !== undefined ? rev[l.a + "-" + l.b] : l.cost; });
    return n;
  }
  function neighbours(net, r) {
    var out = [];
    net.links.forEach(function (l) { if (l.a === r) out.push(l.b); else if (l.b === r) out.push(l.a); });
    return out.sort();
  }

  /** Dijkstra with ECMP from src: {dist: {x: d}, nexts: {x: [first hops of all the shortest paths]}} */
  function spf(net, src) {
    var dist = {}, nx = {}, done = {};
    dist[src] = 0; nx[src] = [];
    for (;;) {
      var u = null;
      Object.keys(dist).forEach(function (x) { if (!done[x] && (u === null || dist[x] < dist[u] || (dist[x] === dist[u] && x < u))) u = x; });
      if (u === null) break;
      done[u] = true;
      net.links.forEach(function (l) {
        var v = l.a === u ? l.b : l.b === u ? l.a : null;
        if (v === null || done[v]) return;
        var c = dist[u] + (l.a === u ? l.cost : l.rcost === undefined ? l.cost : l.rcost), first = u === src ? [v] : nx[u];
        if (dist[v] === undefined || c < dist[v]) { dist[v] = c; nx[v] = first.slice(); }
        else if (c === dist[v]) first.forEach(function (f) { if (nx[v].indexOf(f) < 0) nx[v].push(f); });
      });
    }
    Object.keys(nx).forEach(function (k) { nx[k].sort(); });
    return { dist: dist, nexts: nx };
  }
  /** the shortest-path trees of all the routers: {router: spf} */
  function spfAll(net) { var o = {}; net.routers.forEach(function (r) { o[r] = spf(net, r); }); return o; }
  function D(t, x, y) { var d = t[x].dist[y]; return d === undefined ? INF : d; }

  // ------------------------------------------------------------------ loop-free alternates

  /**
   * Protection of the link S-E by S, destination by destination: one row for each destination D whose shortest paths from S use E as a next hop:
   * {dest, cost, nexts (all the primary next hops), ecmp (another primary next hop exists), cands: [...], alt (the chosen alternate router or null),
   *  kind: "ecmp" | "lfa" | "none", nodeProt (the chosen alternate also protects against the failure of E), why}.
   * Each candidate (every neighbour N of S except E): {n, linkCost, dND, viaS, viaE, loopFree (ineq. 1), nodeProt (ineq. 2, null when D = E), downstream (ineq. 3),
   * ecmp (N is another primary next hop of D), total (cost of the alternate path), chosen}.
   * prefer: "node" (default: node-protecting alternates first, then ECMP, then the lowest cost) or "cost" (ECMP, then the lowest cost, then node-protecting).
   */
  function analyse(net, t, S, E, prefer) {
    var rows = [], nb = neighbours(net, S);
    net.routers.slice().sort().forEach(function (d) {
      if (d === S) return;
      var nexts = t[S].nexts[d];
      if (!nexts || nexts.indexOf(E) < 0) return;
      var cands = [];
      nb.forEach(function (n) {
        if (n === E) return;
        var dND = D(t, n, d), viaS = D(t, n, S) + D(t, S, d), viaE = D(t, n, E) + D(t, E, d);
        var c = { n: n, linkCost: cost(net, S, n), dND: dND, viaS: viaS, viaE: viaE, loopFree: dND < viaS, nodeProt: d === E ? null : dND < viaE, downstream: dND < D(t, S, d), ecmp: nexts.indexOf(n) >= 0, total: cost(net, S, n) + dND, chosen: false };
        cands.push(c);
      });
      var ok = cands.filter(function (c) { return c.ecmp || c.loopFree; });   // another primary next hop is always usable
      var np = function (c) { return c.nodeProt === true || (c.nodeProt === null) ? 0 : 1; };   // when D = E every alternate counts as node-protecting (nothing more to do)
      ok.sort(function (x, y) {
        var kx, ky;
        if (prefer === "cost") { kx = [x.ecmp ? 0 : 1, x.total, np(x), x.n]; ky = [y.ecmp ? 0 : 1, y.total, np(y), y.n]; }
        else { kx = [np(x), x.ecmp ? 0 : 1, x.total, x.n]; ky = [np(y), y.ecmp ? 0 : 1, y.total, y.n]; }
        for (var i = 0; i < kx.length; i++) if (kx[i] !== ky[i]) return kx[i] < ky[i] ? -1 : 1;
        return 0;
      });
      var alt = ok.length ? ok[0] : null;
      if (alt) alt.chosen = true;
      var why;
      if (!alt) why = nb.length <= 1 ? "S has no other neighbour" : "no neighbour satisfies D(N,D) < D(N,S) + D(S,D): every other neighbour would send the packets back through " + S;
      else if (alt.ecmp) why = "another primary next hop (equal-cost path) is an alternate already";
      else why = "loop-free alternate";
      rows.push({ dest: d, cost: D(t, S, d), nexts: nexts.slice(), ecmp: nexts.length > 1, cands: cands, alt: alt ? alt.n : null, kind: !alt ? "none" : alt.ecmp ? "ecmp" : "lfa", nodeProt: alt ? (alt.nodeProt !== false) : false, why: why });
    });
    return rows;
  }

  /** every directed link S->E that is a primary next hop of at least one destination: {s, e, rows, total, protectedN, nodeProtN, state: "full"|"partial"|"none"} */
  function coverage(net, t, prefer) {
    var out = [];
    net.links.forEach(function (l) {
      [[l.a, l.b], [l.b, l.a]].forEach(function (p) {
        var rows = analyse(net, t, p[0], p[1], prefer);
        var pr = rows.filter(function (r) { return r.alt !== null; }).length, np = rows.filter(function (r) { return r.alt !== null && r.nodeProt; }).length;
        out.push({ s: p[0], e: p[1], rows: rows, total: rows.length, protectedN: pr, nodeProtN: np, state: !rows.length ? "idle" : pr === rows.length ? "full" : pr === 0 ? "none" : "partial" });
      });
    });
    return out;
  }
  /** the state of a link (both directions): the worst of the two */
  function linkState(cov, a, b) {
    var st = cov.filter(function (c) { return (c.s === a && c.e === b) || (c.s === b && c.e === a); }).map(function (c) { return c.state; });
    var tot = 0, pr = 0;
    cov.forEach(function (c) { if ((c.s === a && c.e === b) || (c.s === b && c.e === a)) { tot += c.total; pr += c.protectedN; } });
    return !tot ? "idle" : pr === tot ? "full" : pr === 0 ? "none" : "partial";
  }

  /** the primary path from x to d (first next hop at each step) */
  function primaryPath(t, x, d) {
    var p = [x], guard = 0;
    while (x !== d && guard++ < 50) { var n = t[x].nexts[d]; if (!n || !n.length) break; x = n[0]; p.push(x); }
    return p;
  }
  /** after the failure of S-E the packets for d go to the alternate n, then follow n's shortest path: [S, n, ...] */
  function repairPath(t, s, n, d) { return [s].concat(primaryPath(t, n, d)); }

  /** all the paths from x to d following every ECMP next hop; true if one of them goes through `avoid` */
  function pathsThrough(t, x, d, avoid) {
    if (x === avoid) return true;
    if (x === d) return false;
    var nx = t[x].nexts[d] || [];
    return nx.some(function (n) { return pathsThrough(t, n, d, avoid); });
  }

  // ------------------------------------------------------------------ the page

  var CSS = [
    ".fr-link .rt-vis{stroke:var(--rt-link);stroke-width:4}.fr-link .rt-hit{stroke:transparent;stroke-width:16}.fr-link{cursor:pointer}",
    ".fr-link.fr-full .rt-vis{stroke:var(--rt-up)}.fr-link.fr-partial .rt-vis{stroke:var(--fr-amber)}.fr-link.fr-none .rt-vis{stroke:var(--rt-news)}",
    ".fr-link.fr-sel .rt-vis{stroke-width:8}",
    ".fr-ah{fill:var(--rt-link)}.fr-link.fr-full .fr-ah{fill:var(--rt-up)}.fr-link.fr-partial .fr-ah{fill:var(--fr-amber)}.fr-link.fr-none .fr-ah{fill:var(--rt-news)}.fr-link.fr-prim .fr-ah{fill:var(--rt-msg)}.fr-link.fr-rep .fr-ah{fill:var(--fr-amber)}",
    ".fr-link.fr-prim .rt-vis{stroke:var(--rt-msg);stroke-width:7}.fr-link.fr-rep .rt-vis{stroke:var(--fr-amber);stroke-width:7;stroke-dasharray:10 6}",
    ".fr-link .rt-cbg{fill:var(--fr-bg,#fff);stroke:var(--rt-link)}.fr-link .rt-cost{font-size:13px;fill:currentColor}",
    ".rt{--fr-amber:#bf8700;--fr-bg:#fff}@media (prefers-color-scheme:dark){.rt{--fr-amber:#e3b341;--fr-bg:#222}}",
    ".fr-node .rt-circ{fill:var(--fr-bg);stroke:var(--rt-link);stroke-width:3}.fr-node.fr-s .rt-circ{stroke:var(--rt-msg);stroke-width:6}.fr-node.fr-e .rt-circ{stroke:var(--rt-news);stroke-width:6}.fr-node.fr-n .rt-circ{stroke:var(--fr-amber);stroke-width:6}",
    ".fr-node .rt-name{font-weight:700;fill:currentColor}",
    ".fr-t{border-collapse:collapse;font-size:.9em;margin:.3em 0}.fr-t th,.fr-t td{border:1px solid rgba(128,128,128,.4);padding:.15em .5em;text-align:left}",
    ".fr-t tr[data-d],.fr-t tr[data-link]{cursor:pointer}.fr-t tr.fr-selrow td{outline:2px solid currentColor;outline-offset:-2px}",
    ".fr-yes{color:var(--rt-up);font-weight:700}.fr-no{color:var(--rt-news);font-weight:700}.fr-part{color:var(--fr-amber);font-weight:700}.fr-chosen td{background:rgba(26,143,60,.15)}",
    ".fr-panel{margin:.5em 0;padding:.4em .7em;border:1px solid rgba(128,128,128,.45);border-radius:8px}"
  ].join("\n");
  function injectCss() {
    if (base.injectCss) base.injectCss();
    if (typeof document === "undefined" || document.getElementById("fr-css")) return;
    var st = document.createElement("style"); st.id = "fr-css"; st.textContent = CSS; document.head.appendChild(st);
  }

  /** an asymmetric link: two parallel arrows, each with the cost of its direction (from u to v: drawn on one side, its cost written next to it) */
  function arrows(p, q, c1, c2) {
    var dx = q.x - p.x, dy = q.y - p.y, len = Math.sqrt(dx * dx + dy * dy) || 1, ux = dx / len, uy = dy / len, nx = -uy, ny = ux, o = 8, out = "";
    [[p, q, 1, c1, 0.42], [q, p, -1, c2, 0.58]].forEach(function (a) {
      var sgn = a[2], from = a[0], to = a[1], ex = sgn * ux, ey = sgn * uy, sx = nx * o * sgn, sy = ny * o * sgn;   // each arrow on its own side
      var x1 = from.x + ex * (RADIUS + 2) + sx, y1 = from.y + ey * (RADIUS + 2) + sy, x2 = to.x - ex * (RADIUS + 12) + sx, y2 = to.y - ey * (RADIUS + 12) + sy;
      var hx = to.x - ex * (RADIUS + 2) + sx, hy = to.y - ey * (RADIUS + 2) + sy;
      var lx = x1 + (x2 - x1) * a[4] + nx * sgn * 14, ly = y1 + (y2 - y1) * a[4] + ny * sgn * 14;
      out += '<line class="rt-vis" x1="' + x1 + '" y1="' + y1 + '" x2="' + x2 + '" y2="' + y2 + '"/>' +
        '<polygon class="fr-ah" points="' + hx + "," + hy + " " + (x2 + nx * 6) + "," + (y2 + ny * 6) + " " + (x2 - nx * 6) + "," + (y2 - ny * 6) + '"/>' +
        '<rect x="' + (lx - 12) + '" y="' + (ly - 11) + '" width="24" height="22" rx="4" class="rt-cbg"/><text x="' + lx + '" y="' + (ly + 5) + '" text-anchor="middle" class="rt-cost">' + a[3] + "</text>";
    });
    return out;
  }
  function svgOf(net) {
    var o = ['<svg viewBox="0 0 700 360" width="100%" role="img" aria-label="Network">'];
    net.links.forEach(function (l, i) {
      var p = net.pos[l.a], q = net.pos[l.b], mx = (p.x + q.x) / 2, my = (p.y + q.y) / 2;
      o.push('<g class="fr-link" data-l="' + i + '" data-e="' + (l.a < l.b ? l.a + "-" + l.b : l.b + "-" + l.a) + '" tabindex="0" role="button" aria-label="Link ' + esc(l.a) + "-" + esc(l.b) + ': show its protection">' +
        '<line class="rt-hit" x1="' + p.x + '" y1="' + p.y + '" x2="' + q.x + '" y2="' + q.y + '"/>' +
        (l.rcost === l.cost
          ? '<line class="rt-vis" x1="' + p.x + '" y1="' + p.y + '" x2="' + q.x + '" y2="' + q.y + '"/><rect x="' + (mx - 12) + '" y="' + (my - 11) + '" width="24" height="22" rx="4" class="rt-cbg"/><text x="' + mx + '" y="' + (my + 5) + '" text-anchor="middle" class="rt-cost">' + l.cost + "</text>"
          : arrows(p, q, l.cost, l.rcost)) + "</g>");
    });
    net.routers.forEach(function (r) {
      var p = net.pos[r];
      o.push('<g class="fr-node" data-r="' + esc(r) + '"><circle class="rt-circ" cx="' + p.x + '" cy="' + p.y + '" r="' + RADIUS + '"/><text class="rt-name" x="' + p.x + '" y="' + (p.y + 6) + '" text-anchor="middle">' + esc(r) + "</text></g>");
    });
    o.push("</svg>");
    return o.join("");
  }

  var FIELDS = [
    { key: "links", label: "Links with their cost: A-B:2 (both directions) or A-B:2/5 (2 from A to B, 5 from B to A), … (up to 8 routers)", attr: "links", def: DEFAULT_LINKS, text: 1, wide: 1 },
    { key: "positions", label: "Positions (optional): A:x,y; B:x,y; … in a 700 × 360 area", attr: "positions", def: null, text: 1, wide: 1 },
    { key: "prefer", label: "When several alternates exist", attr: "prefer", def: "node", select: [["node", "prefer node-protecting alternates, then ECMP, then the lowest cost"], ["cost", "prefer ECMP, then the lowest cost, then node-protecting"]] }
  ];

  function mountFRR(el, opts) {
    if (!base.parseTopology || !base.injectCss) { el.textContent = "The fast-reroute demo needs routing.js (load it before frr.js)."; return; }
    injectCss();
    opts = opts || {};
    var vals = {}, inputs = {};
    FIELDS.forEach(function (f) {
      var v = opts[f.key];
      if (v === undefined) { var a = el.getAttribute("data-" + f.attr); if (a !== null) v = a; }
      vals[f.key] = v === undefined ? f.def : v;
    });
    if (vals.positions === null) vals.positions = vals.links === DEFAULT_LINKS ? DEFAULT_POSITIONS : "";
    el.innerHTML = "";
    el.classList.add("rt");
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
    hint.innerHTML = "The routing protocol has converged: every router uses its shortest paths (with ECMP; the costs can be asymmetric: an asymmetric link is drawn as two arrows, each with the cost of its direction). The colour of a link tells whether the traffic that uses it can be protected by <b>loop-free alternates</b> (RFC 5286) when it fails: " +
      "<span class='fr-yes'>green</span> all the destinations, <span class='fr-part'>orange</span> some, <span class='fr-no'>red</span> none. <b>Click a link</b> to see, for each router at its ends, the destinations that use it and the alternate neighbour; <b>click a destination</b> to see the conditions checked for each neighbour and to draw the primary path (blue) and the repair path (orange, dashed).";
    var err = document.createElement("div"); err.className = "rt-err";
    var netDiv = document.createElement("div"), panel = document.createElement("div"), covDiv = document.createElement("div");
    panel.className = "fr-panel"; panel.style.display = "none";
    [controls, hint, err, netDiv, panel, covDiv].forEach(function (x) { el.appendChild(x); });

    var net = null, t = null, cov = null, selLink = null, selRow = null;   // selRow: {s, e, d}
    function prefer() { return inputs.prefer.value === "cost" ? "cost" : "node"; }
    function yn(v) { return v === null ? "n/a" : v ? "<span class='fr-yes'>✓</span>" : "<span class='fr-no'>✗</span>"; }
    function edgeKey(a, b) { return a < b ? a + "-" + b : b + "-" + a; }
    function mark(path, cls) {
      for (var i = 0; i + 1 < path.length; i++) { var g = netDiv.querySelector('.fr-link[data-e="' + edgeKey(path[i], path[i + 1]) + '"]'); if (g) g.classList.add(cls); }
    }
    function draw() {
      Array.prototype.forEach.call(netDiv.querySelectorAll(".fr-link"), function (g) {
        var i = parseInt(g.getAttribute("data-l"), 10), l = net.links[i];
        g.setAttribute("class", "fr-link fr-" + linkState(cov, l.a, l.b) + (i === selLink ? " fr-sel" : ""));
      });
      Array.prototype.forEach.call(netDiv.querySelectorAll(".fr-node"), function (g) { g.setAttribute("class", "fr-node"); });
      if (selRow) {
        var rows = analyse(net, t, selRow.s, selRow.e, prefer()), row = null;
        rows.forEach(function (r) { if (r.dest === selRow.d) row = r; });
        if (row) {
          mark(primaryPath(t, selRow.s, selRow.d), "fr-prim");
          if (row.alt) mark(repairPath(t, selRow.s, row.alt, selRow.d), "fr-rep");
          netDiv.querySelector('.fr-node[data-r="' + selRow.s + '"]').setAttribute("class", "fr-node fr-s");
          netDiv.querySelector('.fr-node[data-r="' + selRow.e + '"]').setAttribute("class", "fr-node fr-e");
          if (row.alt) netDiv.querySelector('.fr-node[data-r="' + row.alt + '"]').setAttribute("class", "fr-node fr-n");
        }
      }
    }
    function pathHtml(p) { return p.map(esc).join(" → "); }
    function dirHtml(s, e) {
      var rows = analyse(net, t, s, e, prefer()), o = [];
      o.push("<div><b>" + esc(s) + " protects the link " + esc(s) + "–" + esc(e) + "</b> (failure seen from " + esc(s) + "): ");
      if (!rows.length) { o.push("no destination uses " + esc(e) + " as its next hop at " + esc(s) + ".</div>"); return o.join(""); }
      var pr = rows.filter(function (r) { return r.alt; }).length;
      o.push(pr + " of the " + rows.length + " destinations are protected.</div>");
      o.push("<table class='fr-t'><tr><th>destination</th><th>primary path (cost)</th><th>alternate</th><th>protects against</th><th></th></tr>");
      rows.forEach(function (r) {
        var sel = selRow && selRow.s === s && selRow.e === e && selRow.d === r.dest;
        o.push("<tr data-d='" + esc(r.dest) + "' data-s='" + esc(s) + "' data-e='" + esc(e) + "' tabindex='0' class='" + (sel ? "fr-selrow" : "") + "'><td><b>" + esc(r.dest) + "</b></td><td>" + pathHtml(primaryPath(t, s, r.dest)) + " (" + r.cost + ")" + (r.ecmp ? " <i>ECMP: " + r.nexts.map(esc).join(", ") + "</i>" : "") + "</td><td>" +
          (r.alt ? "<span class='fr-yes'>" + esc(r.alt) + "</span>" + (r.kind === "ecmp" ? " (ECMP)" : "") : "<span class='fr-no'>none</span>") + "</td><td>" +
          (r.alt ? (r.nodeProt ? "<span class='fr-yes'>link and node " + esc(e) + "</span>" : "<span class='fr-part'>link only</span>") : "") + "</td><td>" + esc(r.why) + "</td></tr>");
      });
      o.push("</table>");
      if (selRow && selRow.s === s && selRow.e === e) {
        var r0 = null; rows.forEach(function (r) { if (r.dest === selRow.d) r0 = r; });
        if (r0) {
          var d = r0.dest;
          o.push("<div><b>Neighbours of " + esc(s) + " (other than " + esc(e) + ") for the destination " + esc(d) + "</b>: D(" + esc(s) + "," + esc(d) + ") = " + r0.cost + ", D(" + esc(e) + "," + esc(d) + ") = " + D(t, e, d) + ".</div>");
          o.push("<table class='fr-t'><tr><th>N</th><th>D(N,D)</th><th>loop-free: D(N,D) &lt; D(N,S)+D(S,D)</th><th>node-protecting: D(N,D) &lt; D(N,E)+D(E,D)</th><th>downstream: D(N,D) &lt; D(S,D)</th><th>ECMP primary</th><th>path via N (cost)</th></tr>");
          if (!r0.cands.length) o.push("<tr><td colspan='7'>" + esc(s) + " has no other neighbour.</td></tr>");
          r0.cands.forEach(function (c) {
            o.push("<tr class='" + (c.chosen ? "fr-chosen" : "") + "'><td><b>" + esc(c.n) + "</b>" + (c.chosen ? " ← alternate" : "") + "</td><td>" + c.dND + "</td><td>" + c.dND + " &lt; " + c.viaS + " " + yn(c.loopFree) + "</td><td>" +
              (c.nodeProt === null ? "n/a (" + esc(d) + " = " + esc(e) + ")" : c.dND + " &lt; " + c.viaE + " " + yn(c.nodeProt)) + "</td><td>" + c.dND + " &lt; " + r0.cost + " " + yn(c.downstream) + "</td><td>" + (c.ecmp ? "<span class='fr-yes'>yes</span>" : "no") + "</td><td>" +
              ((c.loopFree || c.ecmp) ? pathHtml(repairPath(t, s, c.n, d)) + " (" + c.total + ")" : "—") + "</td></tr>");
          });
          o.push("</table>");
        }
      }
      return o.join("");
    }
    function showPanel() {
      if (selLink === null) { panel.style.display = "none"; return; }
      var l = net.links[selLink];
      panel.style.display = "";
      panel.innerHTML = "<b>Link " + esc(l.a) + "–" + esc(l.b) + "</b> (cost " + (l.rcost === l.cost ? l.cost : esc(l.a) + "→" + esc(l.b) + ": " + l.cost + ", " + esc(l.b) + "→" + esc(l.a) + ": " + l.rcost) + ")" + dirHtml(l.a, l.b) + dirHtml(l.b, l.a);
    }
    function showCov() {
      var o = ["<div class='rt-small'><b>Coverage of every link</b> (click a row): destinations whose primary next hop is the link, as seen from each end</div><table class='fr-t'><tr><th>link</th><th>protected by</th><th>destinations using it</th><th>protected</th><th>node-protected</th></tr>"];
      cov.forEach(function (c) {
        if (!c.total) return;
        o.push("<tr data-link='" + esc(edgeKey(c.s, c.e)) + "' tabindex='0'><td>" + esc(c.s) + "–" + esc(c.e) + "</td><td>" + esc(c.s) + "</td><td>" + c.rows.map(function (r) { return esc(r.dest); }).join(" ") + "</td><td class='" + (c.state === "full" ? "fr-yes" : c.state === "none" ? "fr-no" : "fr-part") + "'>" + c.protectedN + " / " + c.total + "</td><td>" + c.nodeProtN + " / " + c.total + "</td></tr>");
      });
      o.push("</table>");
      covDiv.innerHTML = o.join("");
    }
    function refresh() { cov = coverage(net, t, prefer()); draw(); showPanel(); showCov(); }
    function reset() {
      var n = parseNet(inputs.links.value, inputs.positions.value);
      if (n.errors.length) { err.textContent = n.errors.join("\n"); return; }
      err.textContent = "";
      net = n; t = spfAll(net); selLink = null; selRow = null;
      netDiv.innerHTML = svgOf(net);
      refresh();
    }
    netDiv.addEventListener("click", function (e) {
      var g = e.target; while (g && g !== netDiv && !(g.getAttribute && g.getAttribute("data-l") !== null)) g = g.parentNode;
      if (!g || g === netDiv) return;
      var j = parseInt(g.getAttribute("data-l"), 10); selLink = selLink === j ? null : j; selRow = null; refresh();
    });
    netDiv.addEventListener("keydown", function (e) { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.target.dispatchEvent(new MouseEvent("click", { bubbles: true })); } });
    function up(e) {
      var tr = e.target; while (tr && tr !== el && !(tr.getAttribute && (tr.getAttribute("data-d") !== null || tr.getAttribute("data-link") !== null))) tr = tr.parentNode;
      if (!tr || tr === el) return;
      if (tr.getAttribute("data-link") !== null) {
        var key = tr.getAttribute("data-link"), idx = -1; net.links.forEach(function (l, i) { if (edgeKey(l.a, l.b) === key) idx = i; });
        selLink = idx; selRow = null; refresh(); return;
      }
      var s = tr.getAttribute("data-s"), e2 = tr.getAttribute("data-e"), d = tr.getAttribute("data-d");
      selRow = selRow && selRow.s === s && selRow.e === e2 && selRow.d === d ? null : { s: s, e: e2, d: d }; refresh();
    }
    panel.addEventListener("click", up); covDiv.addEventListener("click", up);
    [panel, covDiv].forEach(function (x) { x.addEventListener("keydown", function (e) { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); up(e); } }); });
    reset();
  }

  ProtoDemo.frr = {
    DEFAULT_LINKS: DEFAULT_LINKS, DEFAULT_POSITIONS: DEFAULT_POSITIONS,
    svgOf: svgOf, injectCss: injectCss, edgeKey: function (a, b) { return a < b ? a + "-" + b : b + "-" + a; }, parseNet: parseNet, cost: cost, spf: spf, spfAll: spfAll, analyse: analyse, coverage: coverage, linkState: linkState, primaryPath: primaryPath, repairPath: repairPath, pathsThrough: pathsThrough, neighbours: neighbours, linkBetween: linkBetween
  };
  ProtoDemo.protocols.frr = mountFRR;

  function autoMount() {
    var nodes = document.querySelectorAll(".protocol-demo[data-protocol]");
    Array.prototype.forEach.call(nodes, function (el) {
      if (el.getAttribute("data-protocol") === "frr" && !el.getAttribute("data-mounted")) { el.setAttribute("data-mounted", "1"); mountFRR(el); }
    });
  }
  if (typeof document !== "undefined") {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", autoMount);
    else autoMount();
  }
})(typeof window !== "undefined" ? window : this);

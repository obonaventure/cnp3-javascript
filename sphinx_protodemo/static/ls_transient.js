/*
 * Transient loops in link state routing (`ls-transient`).
 *
 * After an event (a link fails, is repaired, changes its cost) the two routers of the link originate a new LSP and the LSPs are flooded at once to every router (the
 * databases are synchronised). What the user controls is WHEN each router updates its routing table: clicking a router makes it run Dijkstra on its database and install the
 * result. Until every router has done it, the routing tables are inconsistent and packets may loop or be lost: the connectivity matrix (every router to every other one) shows it.
 *
 * Built on routing.js (link state database, flooding, Dijkstra with the two-way check, connectivity matrix). The logic is in ProtoDemo.lsTransient (tests/ls_transient.js).
 */
(function (global) {
  "use strict";
  var ProtoDemo = global.ProtoDemo || (global.ProtoDemo = { protocols: {} });
  var R = ProtoDemo.routing;
  if (!R) { if (typeof console !== "undefined") console.error("ls_transient.js needs routing.js"); return; }
  var INF = R.INF, esc = R.esc;

  var DEFAULT_LINKS = "A-B:1, B-C:1, C-D:1, D-E:1, E-F:2, F-A:2";
  var DEFAULT_POSITIONS = "A:70,180; B:230,60; C:470,60; D:630,180; E:470,300; F:230,300";

  // ------------------------------------------------------------------ topology with asymmetric costs
  /** "A-B:1/5": the cost from A to B is 1 and from B to A is 5 (a single cost: symmetric). Returns the net of routing.js with l.cost (a to b) and l.rcost (b to a), l.orig, l.rorig */
  function parseNet(linksText, posText) {
    var rev = {}, errors = [], items = [];
    String(linksText === undefined || linksText === null ? "" : linksText).split(/[,;\n]+/).forEach(function (item) {
      item = item.trim(); if (!item) return;
      var m = /^([A-Za-z0-9]+)\s*-\s*([A-Za-z0-9]+)\s*:\s*(\d+)\s*\/\s*(\d+)$/.exec(item);
      if (m) {
        var rc = parseInt(m[4], 10);
        if (!(rc >= 1 && rc < INF)) { errors.push("Links: the cost of " + m[2] + "-" + m[1] + " must be between 1 and " + (INF - 1)); return; }
        rev[m[1] + "-" + m[2]] = rc; items.push(m[1] + "-" + m[2] + ":" + m[3]);
      } else items.push(item);
    });
    var net = R.parseTopology(items.join(", "), posText);
    net.errors = errors.concat(net.errors);
    net.links.forEach(function (l) { var r = rev[l.a + "-" + l.b]; l.rcost = r === undefined ? l.cost : r; l.rorig = l.rcost; });
    return net;
  }
  function costStr(c, rc) { return c >= INF ? "\u221e" : c === rc ? String(c) : c + "/" + rc; }

  // ------------------------------------------------------------------ simulation
  function parseEvents(text, net) {
    var evs = [], errors = [];
    String(text || "").split(/[,;\n]+/).forEach(function (item) {
      item = item.trim(); if (!item) return;
      var m = /^([A-Za-z0-9]+)\s*-\s*([A-Za-z0-9]+)\s*(?::\s*(\d+)\s*(?:\/\s*(\d+))?)?$/.exec(item);
      if (!m) { errors.push("Events: expected 'B-C' (the link fails), 'B-C:7' (new cost) or 'B-C:7/2' (cost from B to C / from C to B), got '" + item + "'"); return; }
      if (!R.findLink(net, m[1], m[2])) { errors.push("Events: there is no link " + m[1] + "-" + m[2]); return; }
      var c = m[3] === undefined ? INF : parseInt(m[3], 10), rc = m[4] === undefined ? c : parseInt(m[4], 10);
      if (m[3] !== undefined && !(c >= 1 && c < INF && rc >= 1 && rc < INF)) { errors.push("Events: the cost of " + m[1] + "-" + m[2] + " must be between 1 and " + (INF - 1)); return; }
      evs.push({ a: m[1], b: m[2], cost: c, rcost: rc });
    });
    return { events: evs, errors: errors };
  }
  /** database synchronisation across the links that are up (what neighbours do when an adjacency comes up): repeats until nothing is newer; returns the number of LSP copies */
  function syncDatabases(sim) {
    var copies = 0, changed = true, guard = 0;
    while (changed && guard++ < 100) {
      changed = false;
      sim.net.links.forEach(function (l) {
        if (l.cost >= INF) return;
        [[l.a, l.b], [l.b, l.a]].forEach(function (p) {
          Object.keys(sim.db[p[0]]).forEach(function (o) {
            var e = sim.db[p[0]][o], c = sim.db[p[1]][o];
            if (!c || c.seq < e.seq) { sim.db[p[1]][o] = { origin: o, seq: e.seq, life: e.life, links: e.links, from: p[0] }; copies++; changed = true; }
          });
        });
      });
    }
    return copies;
  }
  function floodAll(sim, msgs) { var d = R.lsFlood(sim, msgs); return d.length + syncDatabases(sim); }
  function computeAll(sim, who) { (who || sim.net.routers).forEach(function (r) { sim.fib[r] = pending(sim, r); }); }

  /** a converged network (every router originated its LSP, flooded everywhere, every table computed); events: optional "B-C, D-E:7" applied at once */
  function makeSim(o) {
    o = o || {};
    var net = parseNet(o.links === undefined ? DEFAULT_LINKS : o.links, o.positions === undefined ? (o.links === undefined ? DEFAULT_POSITIONS : "") : o.positions);
    if (net.errors.length) return { errors: net.errors, sim: null };
    var ev = parseEvents(o.events, net);
    if (ev.errors.length) return { errors: ev.errors, sim: null };
    var sim = R.makeLsSim(net, { lifetime: 100000, hop: 0 });
    sim.ecmp = !(o.ecmp === false || o.ecmp === 0 || o.ecmp === "0" || o.ecmp === "false");
    sim.fib = {}; sim.sent = 0; sim.events = [];
    net.routers.forEach(function (r) { sim.fib[r] = {}; });
    net.routers.forEach(function (r) { floodAll(sim, R.lsOriginate(sim, r)); });
    computeAll(sim);
    sim.rt = sim.fib; sim.rtChg = {}; net.routers.forEach(function (r) { sim.rtChg[r] = {}; });
    sim.initial = ev.events;
    ev.events.forEach(function (e) { setLinkCost(sim, e.a, e.b, e.cost, e.rcost); });
    return { errors: [], sim: sim };
  }
  /**
   * the link changes: cost = cost from a to b (INF = the link fails, in both directions), rcost = cost from b to a (default: the same cost). Both routers originate a new LSP, flooded to every router; the routing tables are NOT recomputed.
   * Returns {link, a, b, old, oldR, cost, costR, copies} or null when nothing changes.
   */
  function setLinkCost(sim, a, b, cost, rcost) {
    var l = R.findLink(sim.net, a, b);
    if (!l) return null;
    if (a !== l.a) { var t = cost; cost = rcost === undefined ? cost : rcost; rcost = t; }   // the costs were given from b to a
    if (rcost === undefined) rcost = cost;
    if (cost >= INF || rcost >= INF) cost = rcost = INF;
    if (l.cost === cost && l.rcost === rcost) return null;
    var old = l.cost, oldR = l.rcost;
    l.cost = cost; l.rcost = rcost; if (cost < INF) { l.orig = cost; l.rorig = rcost; }
    var m1 = R.lsOriginate(sim, l.a), m2 = R.lsOriginate(sim, l.b), copies = floodAll(sim, m1.concat(m2));
    var ev = { link: l.a + "-" + l.b, a: l.a, b: l.b, old: old, oldR: oldR, cost: cost, costR: rcost, copies: copies };
    sim.events.push(ev);
    return ev;
  }
  function failLink(sim, a, b) { return setLinkCost(sim, a, b, INF); }
  function repairLink(sim, a, b) { var l = R.findLink(sim.net, a, b); return l && l.cost >= INF ? (a === l.a ? setLinkCost(sim, l.a, l.b, l.orig, l.rorig) : setLinkCost(sim, l.a, l.b, l.orig, l.rorig)) : null; }

  /** what router r would install now (Dijkstra on its database; with ECMP every equal-cost next hop is kept: nexts) */
  function pending(sim, r) { return (sim.ecmp ? R.lsSpfAll : R.lsSpf)(sim, r); }
  function nextsOf(e) { return e ? (e.nexts || [e.next]) : []; }
  function sameRoute(a, b) { return (!a && !b) || (a && b && a.cost === b.cost && nextsOf(a).join() === nextsOf(b).join()); }
  /** the routes that change if r updates: [{dest, old, oldNexts, cost, nexts}] (cost null: the route is removed) */
  function diff(sim, r, neu) {
    neu = neu || pending(sim, r);
    var old = sim.fib[r], out = [];
    Object.keys(neu).concat(Object.keys(old)).filter(function (d, i, a) { return a.indexOf(d) === i; }).sort().forEach(function (d) {
      if (!sameRoute(old[d], neu[d])) out.push({ dest: d, old: old[d] ? old[d].cost : null, oldNexts: nextsOf(old[d]), oldNext: old[d] ? old[d].next : null, cost: neu[d] ? neu[d].cost : null, nexts: nextsOf(neu[d]), next: neu[d] ? neu[d].next : null });
    });
    return out;
  }
  function isStale(sim, r) { return diff(sim, r).length > 0; }
  function staleRouters(sim) { return sim.net.routers.filter(function (r) { return isStale(sim, r); }); }
  /** router r runs Dijkstra on its database and installs the table; returns {router, changes} */
  function update(sim, r) {
    var neu = pending(sim, r), ch = diff(sim, r, neu), chg = {};
    ch.forEach(function (c) { chg[c.dest] = true; });
    sim.fib[r] = neu; sim.rtChg[r] = chg;
    return { router: r, changes: ch };
  }
  /** every router in `order` (default: all the stale ones, alphabetical) updates */
  function updateAll(sim, order) { return (order || staleRouters(sim)).map(function (r) { return update(sim, r); }); }
  function clearMarks(sim) { sim.net.routers.forEach(function (r) { sim.rtChg[r] = {}; }); }

  function next(sim) { return function (x, d) { var e = sim.fib[x][d]; return e ? e.next : null; }; }

  /**
   * Every path a packet from src to dst can take with the tables `fib` (ECMP: at each router the packet may take any of the equal-cost next hops; with equal splitting a branch has the probability
   * 1/k at a router with k next hops). Returns {status, paths, delivered (fraction of the flows delivered)}; each path: {status: ok|noroute|blackhole|loop, path, prob, at, to, why, cycle}.
   * status of the pair: ok (every path delivers), partial (some do), noroute (the source has no route), loop / blackhole (no path delivers; loop if one of them loops).
   */
  function traceAll(net, fib, src, dst) {
    var paths = [];
    (function walk(path, prob) {
      var x = path[path.length - 1];
      if (x === dst) { paths.push({ status: "ok", path: path.slice(), prob: prob }); return; }
      var e = fib[x][dst], ns = nextsOf(e);
      if (!ns.length) { paths.push({ status: x === src ? "noroute" : "blackhole", path: path.slice(), at: x, why: "noroute", prob: prob }); return; }
      ns.forEach(function (n) {
        var p = prob / ns.length, c = R.linkCost(net, x, n);
        if (c === null || c >= INF) { paths.push({ status: "blackhole", path: path.slice(), at: x, to: n, why: "link", prob: p }); return; }
        if (path.indexOf(n) >= 0) { var pp = path.concat([n]); paths.push({ status: "loop", path: pp, at: n, cycle: pp.slice(path.indexOf(n)), prob: p }); return; }
        path.push(n); walk(path, p); path.pop();
      });
    })([src], 1);
    var good = 0, anyLoop = false;
    paths.forEach(function (t) { if (t.status === "ok") good += t.prob; if (t.status === "loop") anyLoop = true; });
    var nok = paths.filter(function (t) { return t.status === "ok"; }).length, st;
    if (nok === paths.length) st = "ok";
    else if (nok) st = "partial";
    else st = paths[0].status === "noroute" ? "noroute" : anyLoop ? "loop" : "blackhole";
    return { status: st, paths: paths, delivered: good, anyLoop: anyLoop };
  }
  /** every ordered pair with the tables fib: {results, counts: {ok, partial, noroute, blackhole, loop, loopy (pairs with at least one looping path)}} */
  function analyse(sim, fib) {
    var results = {}, counts = { ok: 0, partial: 0, noroute: 0, blackhole: 0, loop: 0, loopy: 0 };
    sim.net.routers.forEach(function (a) {
      results[a] = {};
      sim.net.routers.forEach(function (b) {
        if (a === b) return;
        var t = traceAll(sim.net, fib, a, b); results[a][b] = t; counts[t.status]++; if (t.anyLoop) counts.loopy++;
      });
    });
    return { results: results, counts: counts };
  }
  /** the connectivity matrix with the current tables */
  function matrix(sim) { return analyse(sim, sim.fib); }
  /** the matrix of the situation where every router has the right table (the target) */
  function finalMatrix(sim) { var f = {}; sim.net.routers.forEach(function (r) { f[r] = pending(sim, r); }); return analyse(sim, f); }

  /**
   * All the orders in which the stale routers can update (m! of them): the tables of every subset of updated routers are tested (2^m), and the orders are counted with a dynamic program.
   * Returns {stale, orders, loopFree (orders without any loop), withLoop, safeOrder (an order without loop, or null), firstLoop: {set, loops:[trace]} (smallest set of updated routers that creates a loop), startLoops}
   */
  function explore(sim) {
    var U = staleRouters(sim), m = U.length, neu = {}, i;
    U.forEach(function (r) { neu[r] = pending(sim, r); });
    var loops = [], loopList = [];
    for (var S = 0; S < (1 << m); S++) {
      var tmp = {};
      sim.net.routers.forEach(function (r) { var k = U.indexOf(r); tmp[r] = k >= 0 && (S >> k & 1) ? neu[r] : sim.fib[r]; });
      var c = analyse(sim, tmp);
      loops[S] = c.counts.loopy;
      if (c.counts.loopy) { var ls = []; sim.net.routers.forEach(function (a) { sim.net.routers.forEach(function (b) { if (a !== b && c.results[a][b].anyLoop) { var lp = c.results[a][b].paths.filter(function (t) { return t.status === "loop"; })[0]; ls.push({ src: a, dst: b, cycle: lp.cycle, partial: c.results[a][b].status === "partial", share: c.results[a][b].paths.filter(function (t) { return t.status === "loop"; }).reduce(function (z, t) { return z + t.prob; }, 0) }); } }); }); loopList[S] = ls; }
    }
    var f = [1], fact = 1;
    for (i = 2; i <= m; i++) fact *= i;
    for (S = 1; S < (1 << m); S++) {
      var tot = 0;
      if (!loops[S]) for (i = 0; i < m; i++) if (S >> i & 1) tot += f[S & ~(1 << i)];
      f[S] = tot;
    }
    var full = (1 << m) - 1, safe = null, firstLoop = null;
    if (f[full] > 0) {   // backtrack: the last router updated is one whose removal leaves a loop-free-reachable set
      safe = []; var cur = full;
      while (cur) { for (i = 0; i < m; i++) if ((cur >> i & 1) && f[cur & ~(1 << i)] > 0) { safe.unshift(U[i]); cur &= ~(1 << i); break; } }
    }
    var bestSize = 99;
    for (S = 1; S <= full; S++) if (loops[S]) { var sz = 0; for (i = 0; i < m; i++) if (S >> i & 1) sz++; if (sz < bestSize) { bestSize = sz; firstLoop = { set: U.filter(function (r, k) { return S >> k & 1; }), loops: loopList[S] }; } }
    return { stale: U, orders: fact, loopFree: m ? f[full] : 1, withLoop: m ? fact - f[full] : 0, safeOrder: m ? safe : [], firstLoop: firstLoop, startLoops: loops[0] || 0 };
  }

  var API = {
    DEFAULT_LINKS: DEFAULT_LINKS, DEFAULT_POSITIONS: DEFAULT_POSITIONS, parseNet: parseNet, costStr: costStr, traceAll: traceAll, analyse: analyse, parseEvents: parseEvents, makeSim: makeSim, setLinkCost: setLinkCost, failLink: failLink, repairLink: repairLink,
    pending: pending, diff: diff, isStale: isStale, staleRouters: staleRouters, update: update, updateAll: updateAll, clearMarks: clearMarks, next: next, matrix: matrix, finalMatrix: finalMatrix, explore: explore, syncDatabases: syncDatabases
  };
  ProtoDemo.lsTransient = API;

  // ------------------------------------------------------------------ the page
  var uid = 0;
  var FIELDS = [
    { key: "links", label: "Links: A-B:cost, … ('A-B:1/5': cost from A to B / from B to A; up to 8 routers)", attr: "links", def: DEFAULT_LINKS, wide: 1 },
    { key: "positions", label: "Positions (optional): A:x,y; B:x,y; … in a 700 × 360 area", attr: "positions", def: null, wide: 1 },
    { key: "ecmp", label: "Dijkstra", attr: "ecmp", def: "1", select: [["1", "ECMP: all the equal-cost next hops"], ["0", "one next hop per destination"]] },
    { key: "events", label: "Events applied at the start (optional): B-C fails, D-E:7 changes the cost of D-E, D-E:7/2 costs 7 from D to E and 2 from E to D", attr: "events", def: "", wide: 1 }
  ];
  var CSS = ".rt-cm td.lt-partial{background:rgba(227,128,0,.38);cursor:pointer;font-weight:700}.lt-pct{font-size:.7em;margin-left:.2em}.lt-c-partial{color:#c25e00;font-weight:700}@media (prefers-color-scheme:dark){.lt-c-partial{color:#ffa657}}" +
    ".lt-box{border:1px solid rgba(128,128,128,.45);border-radius:8px;padding:.3em .7em;margin:.5em 0;font-size:.9em}.lt-stale{font-size:.8em;color:var(--rt-news);font-weight:700;margin-top:.3em}" +
    ".lt-order{font-family:ui-monospace,Menlo,Consolas,monospace;font-weight:700}.rt-node.rt-news .rt-circ{stroke:var(--rt-news);stroke-width:4}.lt-box table{border-collapse:collapse;font-size:.95em}.lt-box td,.lt-box th{border-bottom:1px solid rgba(128,128,128,.3);padding:.1em .5em;text-align:left}";
  function plural(n, w) { return n + " " + w + (n === 1 ? "" : "s"); }
  function chText(c) { return "to " + esc(c.dest) + ": " + (c.old === null ? "no route" : c.old + " via " + c.oldNexts.map(esc).join(", ")) + " → " + (c.cost === null ? "<span class='rt-news'>no route</span>" : c.cost + " via " + c.nexts.map(esc).join(", ")); }
  function traceTxt(t) { return t.path.map(esc).join(" → "); }

  var SYMBOL = { ok: "\u2713", partial: "\u25d0", noroute: "\u2013", blackhole: "\u2716", loop: "\u21bb" };
  var WORD = { ok: "delivered", partial: "partly delivered", noroute: "no route at the source", blackhole: "lost", loop: "loop" };
  /** the matrix (rows: source, columns: destination), always shown; click a cell to draw every path of the packets on the network */
  function makeMatrix(panel, svg, getSim) {
    var sel = null;
    panel.className = "rt-conn";
    function clear() { Array.prototype.forEach.call(svg.querySelectorAll(".rt-path,.rt-loopl,.rt-drop"), function (g) { g.classList.remove("rt-path", "rt-loopl", "rt-drop"); }); }
    function edge(a, b) { return svg.querySelector('.rt-link[data-e="' + (a < b ? a + "-" + b : b + "-" + a) + '"]'); }
    function pathText(src, dst, t) {
      var h = "<b>" + esc(src) + " \u2192 " + esc(dst) + "</b>: " + (t.paths.length === 1 ? "one path" : t.paths.length + " paths (equal-cost next hops, the flows are spread over them)") + ":<ul style='margin:.2em 0'>";
      t.paths.forEach(function (p) {
        var pct = t.paths.length > 1 ? " (" + Math.round(100 * p.prob) + " % of the flows)" : "";
        h += "<li>" + p.path.map(esc).join(" \u2192 ") + ": " + (p.status === "ok" ? "<span class='rt-up'>delivered</span>" : p.status === "noroute" ? "<span class='rt-c-noroute'>no route</span>, the packet is not sent" :
          p.status === "loop" ? "<span class='rt-c-loop'>loop</span> round " + p.cycle.map(esc).join(" \u2192 ") : "<span class='rt-c-blackhole'>lost</span> at " + esc(p.at) + (p.why === "link" ? ": its next hop " + esc(p.to) + " is behind a failed link" : ": no route to " + esc(dst))) + pct + "</li>";
      });
      return h + "</ul>" + (t.status === "partial" ? "<span class='lt-c-partial'>" + Math.round(100 * t.delivered) + " % of the flows are delivered</span>: the packets that take the other paths are lost or loop." : "");
    }
    function update() {
      var sim = getSim(); if (!sim) return;
      clear();
      var net = sim.net, m = matrix(sim), o = ['<table class="rt-t rt-cm"><tr><th>from \\ to</th>'];
      net.routers.forEach(function (d) { o.push("<th>" + esc(d) + "</th>"); });
      o.push("</tr>");
      net.routers.forEach(function (a) {
        o.push("<tr><th>" + esc(a) + "</th>");
        net.routers.forEach(function (b) {
          if (a === b) { o.push("<td class='rt-c-self'>\u00b7</td>"); return; }
          var t = m.results[a][b];
          o.push("<td class='" + (t.status === "partial" ? "lt-partial" : "rt-c-" + t.status) + (sel && sel.s === a && sel.d === b ? " rt-c-sel" : "") + "' data-s='" + esc(a) + "' data-d='" + esc(b) + "' tabindex='0' title='" + WORD[t.status] + (t.status === "partial" ? ": " + Math.round(100 * t.delivered) + " % of the flows" : "") + "'>" + SYMBOL[t.status] + (t.status === "partial" ? "<span class='lt-pct'>" + Math.round(100 * t.delivered) + "%</span>" : "") + "</td>");
        });
        o.push("</tr>");
      });
      o.push("</table>");
      var c = m.counts;
      o.push("<div class='rt-small'><span class='rt-c-ok'>" + SYMBOL.ok + "</span> delivered " + c.ok + " &nbsp; " + (sim.ecmp ? "<span class='lt-c-partial'>" + SYMBOL.partial + "</span> partly delivered (some of the equal-cost paths fail): " + c.partial + " &nbsp; " : "") +
        "<span class='rt-c-noroute'>" + SYMBOL.noroute + "</span> no route at the source: " + c.noroute + " &nbsp; <span class='rt-c-blackhole'>" + SYMBOL.blackhole + "</span> lost: " + c.blackhole + " &nbsp; <span class='rt-c-loop'>" + SYMBOL.loop + "</span> loop: " + c.loop + ". Click a cell to see the paths.</div>");
      var t2 = sel && m.results[sel.s] && m.results[sel.s][sel.d];
      if (t2) o.push("<div class='rt-conn-path'>" + pathText(sel.s, sel.d, t2) + "</div>");
      panel.innerHTML = o.join("");
      if (t2) t2.paths.forEach(function (p) {
        var i, g;
        for (i = 0; i + 1 < p.path.length; i++) { g = edge(p.path[i], p.path[i + 1]); if (g && p.status !== "loop") g.classList.add("rt-path"); }
        if (p.status === "loop") for (i = 0; i + 1 < p.cycle.length; i++) { g = edge(p.cycle[i], p.cycle[i + 1]); if (g) g.classList.add("rt-loopl"); }
        if (p.status === "blackhole" && p.why === "link") { g = edge(p.at, p.to); if (g) g.classList.add("rt-path"); }
        if (p.status !== "ok") { var nd = svg.querySelector('.rt-node[data-r="' + p.at + '"]'); if (nd) nd.classList.add("rt-drop"); }
      });
    }
    function pick(e) { var td = e.target; while (td && td !== panel && !(td.getAttribute && td.getAttribute("data-s"))) td = td.parentNode; if (td && td !== panel) { sel = { s: td.getAttribute("data-s"), d: td.getAttribute("data-d") }; update(); } }
    panel.addEventListener("click", pick);
    panel.addEventListener("keydown", function (e) { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pick(e); } });
    return { update: update, reset: function () { sel = null; } };
  }

  function mountLT(el, opts) {
    R.injectCss();
    if (typeof document !== "undefined" && !document.getElementById("lt-css")) { var st = document.createElement("style"); st.id = "lt-css"; st.textContent = CSS; document.head.appendChild(st); }
    opts = opts || {};
    var id = "lt" + (++uid), vals = {}, inputs = {};
    FIELDS.forEach(function (f) { var v = opts[f.key]; if (v === undefined) { var a = el.getAttribute("data-" + f.attr); if (a !== null) v = a; } vals[f.key] = v === undefined ? f.def : v; });
    if (vals.positions === null) vals.positions = vals.links === DEFAULT_LINKS ? DEFAULT_POSITIONS : "";
    el.innerHTML = ""; el.classList.add("rt");
    var controls = document.createElement("div"); controls.className = "rt-controls";
    FIELDS.forEach(function (f) {
      var lab = document.createElement("label"); lab.textContent = f.label; if (f.wide) lab.className = "rt-wide";
      var inp;
      if (f.select) { inp = document.createElement("select"); f.select.forEach(function (o) { var op = document.createElement("option"); op.value = o[0]; op.textContent = o[1]; inp.appendChild(op); }); if (vals[f.key] === true || vals[f.key] === 1 || vals[f.key] === "true") vals[f.key] = "1"; if (vals[f.key] === false || vals[f.key] === 0 || vals[f.key] === "false") vals[f.key] = "0"; }
      else { inp = document.createElement("input"); inp.type = "text"; }
      inp.value = vals[f.key] === null ? "" : vals[f.key];
      lab.appendChild(inp); controls.appendChild(lab); inputs[f.key] = inp; inp.addEventListener("change", reset);
    });
    var det = document.createElement("details"), sum = document.createElement("summary"); sum.textContent = "Network configuration (can be edited)"; det.appendChild(sum); det.appendChild(controls);
    var hint = document.createElement("div"); hint.className = "rt-small";
    hint.innerHTML = "Link state routing after a topology change. <b>Click a link</b> to fail it, repair it or change its cost: the two routers of the link originate a new LSP, which is <b>flooded at once to every router</b>, so every database is up to date. " +
      "<b>But no routing table changes by itself</b>: <b>click a router</b> (red outline = its table is out of date) to make it run Dijkstra on its database and install the new table. " +
      "The <b>matrix</b> shows what happens to a packet sent from every router to every other one with the tables as they are: <span class='rt-c-ok'>✓</span> delivered, <span class='rt-c-blackhole'>✖</span> lost, <span class='rt-c-loop'>↻</span> <b>loop</b>, <span class='rt-c-noroute'>–</span> no route. " +
      "Update the routers in different orders and watch the loops appear and disappear. Click a cell to draw the path.";
    var err = document.createElement("div"); err.className = "rt-err";
    var buttons = document.createElement("div"); buttons.className = "rt-buttons";
    function btn(t) { var b = document.createElement("button"); b.type = "button"; b.textContent = t; buttons.appendChild(b); return b; }
    var bAll = btn("Update all the routing tables"), bExp = btn("Explore the update orders"), bReset = btn("Reset");
    var netDiv = document.createElement("div"), status = document.createElement("div"); status.className = "rt-status";
    var panel = document.createElement("div"); panel.className = "rt-linkedit";
    panel.innerHTML = '<span class="rt-ltitle"></span> Cost <span class="lt-from"></span>: <input type="number" min="1" max="' + (INF - 1) + '" step="1" class="rt-lcost" aria-label="Cost in the first direction"> <span class="lt-to"></span>: <input type="number" min="1" max="' + (INF - 1) + '" step="1" class="rt-lcost2" placeholder="same" aria-label="Cost in the other direction"> (1 to ' + (INF - 1) + ') <button type="button" class="rt-lset">Set cost</button> ' +
      '<button type="button" class="rt-lfail">Fail the link (∞)</button> <button type="button" class="rt-lrepair">Repair the link</button> <button type="button" class="rt-lclose">Close</button> <span class="rt-lerr rt-err"></span>';
    var orderDiv = document.createElement("div"), connDiv = document.createElement("div"), expDiv = document.createElement("div"), pendDiv = document.createElement("div"), tablesDiv = document.createElement("div");
    var logDiv = document.createElement("div"); logDiv.className = "rt-log";
    [det, hint, buttons, err, netDiv, panel, status, orderDiv, connDiv, expDiv, pendDiv, tablesDiv, logDiv].forEach(function (x) { el.appendChild(x); });

    var sim = null, net = null, selLink = null, seq = [];
    var conn = makeMatrix(connDiv, netDiv, function () { return sim; });

    function log(html) { var d = document.createElement("div"); d.className = "rt-entry"; d.innerHTML = html; logDiv.appendChild(d); logDiv.scrollTop = logDiv.scrollHeight; }
    function problems(m) {
      var out = [];
      sim.net.routers.forEach(function (a) { sim.net.routers.forEach(function (b) { var t = a !== b && m.results[a][b]; if (t && t.anyLoop) { var lp = t.paths.filter(function (x) { return x.status === "loop"; })[0]; out.push(esc(a) + "→" + esc(b) + " (" + lp.cycle.map(esc).join(" → ") + (t.status === "partial" ? ", " + Math.round(100 * lp.prob) + " % of the flows" : "") + ")"); } }); });
      return out;
    }
    function refresh() {
      Array.prototype.forEach.call(netDiv.querySelectorAll(".rt-link"), function (g) {
        var i = parseInt(g.getAttribute("data-l"), 10), l = net.links[i];
        g.classList.toggle("rt-down", l.cost >= INF); g.classList.toggle("rt-sel", i === selLink);
        var tx = g.querySelector(".rt-cost"), rc = g.querySelector(".rt-cbg"), w = l.cost < INF && l.cost !== l.rcost ? 40 : 24, cx = parseFloat(rc.getAttribute("x")) + parseFloat(rc.getAttribute("width")) / 2;
        tx.textContent = costStr(l.cost, l.rcost); rc.setAttribute("width", w); rc.setAttribute("x", cx - w / 2);
        var tt = g.querySelector("title"); if (!tt) { tt = document.createElementNS("http://www.w3.org/2000/svg", "title"); g.appendChild(tt); }
        tt.textContent = l.cost !== l.rcost && l.cost < INF ? "cost " + l.a + " → " + l.b + ": " + l.cost + ", " + l.b + " → " + l.a + ": " + l.rcost : "";
      });
      panel.classList.toggle("rt-open", selLink !== null);
      if (selLink !== null) {
        var l2 = net.links[selLink];
        panel.querySelector(".rt-ltitle").innerHTML = "<b>Link " + esc(l2.a) + "–" + esc(l2.b) + "</b>: " + (l2.cost >= INF ? "<span class='rt-news'>failed (∞)</span>" : "cost " + costStr(l2.cost, l2.rcost) + (l2.cost !== l2.rcost ? " (" + esc(l2.a) + "→" + esc(l2.b) + " " + l2.cost + ", " + esc(l2.b) + "→" + esc(l2.a) + " " + l2.rcost + ")" : "")) + ".";
        panel.querySelector(".lt-from").textContent = l2.a + "→" + l2.b; panel.querySelector(".lt-to").textContent = l2.b + "→" + l2.a;
        panel.querySelector(".rt-lfail").disabled = l2.cost >= INF; panel.querySelector(".rt-lrepair").disabled = l2.cost < INF;
      }
      var st = staleRouters(sim), m = matrix(sim), c = m.counts;
      Array.prototype.forEach.call(netDiv.querySelectorAll(".rt-node"), function (g) { g.classList.toggle("rt-news", st.indexOf(g.getAttribute("data-r")) >= 0); });
      status.innerHTML = (st.length ? "<b>" + plural(st.length, "router") + "</b> with an out-of-date routing table: <b>" + st.map(esc).join(", ") + "</b>. " : "<span class='rt-ok'>Every routing table is up to date.</span> ") +
        "Matrix: " + c.ok + " delivered" + (sim.ecmp ? ", " + (c.partial ? "<span class='lt-c-partial'>" + c.partial + " partly delivered</span>" : "0 partly delivered") : "") + ", " + (c.loopy ? "<span class='rt-c-loop'>" + c.loopy + " with a loop</span>" : "0 with a loop") + ", " + (c.blackhole ? "<span class='rt-c-blackhole'>" + c.blackhole + " lost</span>" : "0 lost") + ", " + c.noroute + " without a route.";
      orderDiv.innerHTML = seq.length ? "<div class='lt-box'>Order of the updates so far: <span class='lt-order'>" + seq.map(esc).join(" → ") + "</span></div>" : "";
      tablesDiv.innerHTML = R.lsTablesHtml(sim, { noDb: true });
      Array.prototype.forEach.call(tablesDiv.querySelectorAll(".rt-card"), function (d) {
        if (st.indexOf(d.getAttribute("data-r")) >= 0) { var x = document.createElement("div"); x.className = "lt-stale"; x.textContent = "out of date: click the router to update"; d.insertBefore(x, d.firstChild); }
      });
      if (st.length) pendDiv.innerHTML = "<details class='lt-box'><summary>What each router would change when it updates (spoiler: try to predict first)</summary><table>" + st.map(function (r) {
        return "<tr><th>" + esc(r) + "</th><td>" + diff(sim, r).map(chText).join("<br>") + "</td></tr>"; }).join("") + "</table></details>";
      else pendDiv.innerHTML = "";
      conn.update();
    }
    function reset() {
      var o = {}; Object.keys(inputs).forEach(function (k) { o[k] = inputs[k].value; });
      var r = makeSim(o);
      if (r.errors.length) { err.textContent = r.errors.join("\n"); return; }
      err.textContent = ""; sim = r.sim; net = sim.net; selLink = null; seq = []; conn.reset(); expDiv.innerHTML = "";
      netDiv.innerHTML = R.svgOf(net, id, { label: "update its routing table" });
      logDiv.innerHTML = "";
      log("Start: every router has originated its LSP, the databases are complete and every routing table is the shortest path computed by Dijkstra.");
      sim.events.forEach(function (e) { logEvent(e); });
      refresh();
    }
    function logEvent(e) {
      var what = e.cost >= INF ? "fails" : e.old >= INF ? "is repaired (cost " + costStr(e.cost, e.costR) + ")" : "changes its cost from " + costStr(e.old, e.oldR) + " to " + costStr(e.cost, e.costR);
      log("<b>Link " + esc(e.a) + "–" + esc(e.b) + " " + what + ".</b> " + esc(e.a) + " and " + esc(e.b) + " originate new LSPs (seq " + sim.own[e.a] + " and " + sim.own[e.b] + "), flooded to every router (" + plural(e.copies, "copy") + ", the databases are synchronised). " +
        "<b>No routing table has changed yet</b>: click the routers to update them." + (e.cost >= INF ? " Until then, a router whose next hop is behind the failed link loses the packets." : ""));
    }
    function changeLink(cost, rcost) {
      var l = net.links[selLink], e = setLinkCost(sim, l.a, l.b, cost, rcost);
      if (!e) return;
      seq = []; expDiv.innerHTML = ""; logEvent(e);
      panel.querySelector(".rt-lerr").textContent = "";
      if (cost < INF) { panel.querySelector(".rt-lcost").value = cost; panel.querySelector(".rt-lcost2").value = ""; }
      refresh();
    }
    function doUpdate(r) {
      var u = update(sim, r), mm = matrix(sim), c = mm.counts, lp = problems(mm);
      seq.push(r);
      log("<b>" + esc(r) + "</b> runs Dijkstra on its database and installs its routing table. " + (u.changes.length ? "Changes: <br>" + u.changes.map(chText).join("<br>") : "<span class='rt-small'>No change.</span>") +
        "<br><span class='rt-small'>Matrix: " + c.ok + " delivered, " + c.partial + " partly, " + c.loopy + " with a loop, " + c.blackhole + " lost." + (lp.length ? " <span class='rt-c-loop'>Loops: " + lp.join(", ") + ".</span>" : "") + "</span>");
      refresh();
    }
    function target(e, attr) { var g = e.target; while (g && g !== netDiv && !(g.getAttribute && g.getAttribute(attr) !== null)) g = g.parentNode; return g && g !== netDiv ? g : null; }
    function act(e) {
      var g = target(e, "data-l");
      if (g) { var i = parseInt(g.getAttribute("data-l"), 10); selLink = selLink === i ? null : i; if (selLink !== null) var lk = net.links[selLink]; panel.querySelector(".rt-lcost").value = lk.cost < INF ? lk.cost : lk.orig; panel.querySelector(".rt-lcost2").value = ""; refresh(); return true; }
      g = target(e, "data-r");
      if (g) { doUpdate(g.getAttribute("data-r")); return true; }
      return false;
    }
    netDiv.addEventListener("click", act);
    netDiv.addEventListener("keydown", function (e) { if ((e.key === "Enter" || e.key === " ") && act(e)) e.preventDefault(); });
    panel.querySelector(".rt-lset").addEventListener("click", function () {
      var v = parseFloat(panel.querySelector(".rt-lcost").value), t2 = panel.querySelector(".rt-lcost2").value, w = t2 === "" ? v : parseFloat(t2);
      if (!(v >= 1 && v < INF && w >= 1 && w < INF) || v !== Math.floor(v) || w !== Math.floor(w)) { panel.querySelector(".rt-lerr").textContent = "The costs must be whole numbers from 1 to " + (INF - 1) + "."; return; }
      changeLink(v, w);
    });
    panel.querySelector(".rt-lfail").addEventListener("click", function () { changeLink(INF); });
    panel.querySelector(".rt-lrepair").addEventListener("click", function () { changeLink(net.links[selLink].orig, net.links[selLink].rorig); });
    panel.querySelector(".rt-lclose").addEventListener("click", function () { selLink = null; refresh(); });
    bAll.addEventListener("click", function () { staleRouters(sim).forEach(doUpdate); });
    bReset.addEventListener("click", reset);
    bExp.addEventListener("click", function () {
      var x = explore(sim);
      if (!x.stale.length) { expDiv.innerHTML = "<div class='lt-box'>Every routing table is up to date: there is nothing to order.</div>"; return; }
      var h = "<div class='lt-box'><b>Exploring the update orders</b>: " + plural(x.stale.length, "router") + " must update (<b>" + x.stale.map(esc).join(", ") + "</b>), so there are <b>" + x.orders + "</b> possible orders. " +
        "<b>" + x.withLoop + "</b> of them (" + Math.round(100 * x.withLoop / x.orders) + " %) create a loop at some step" + (sim.ecmp ? " (on at least one of the equal-cost paths)" : "") + "; <b>" + x.loopFree + "</b> never do.";
      if (x.firstLoop) h += "<br>Smallest case: when only " + (x.firstLoop.set.length === 1 ? "<b>" + esc(x.firstLoop.set[0]) + "</b> has" : "<b>" + x.firstLoop.set.map(esc).join(", ") + "</b> have") + " updated, " + x.firstLoop.loops.slice(0, 3).map(function (l) { return esc(l.src) + "→" + esc(l.dst) + " loops (" + l.cycle.map(esc).join(" → ") + (l.partial ? ", " + Math.round(100 * l.share) + " % of the flows; the other paths may deliver" : "") + ")"; }).join("; ") + ".";
      if (x.safeOrder) h += "<br>A loop-free order: <span class='lt-order'>" + x.safeOrder.map(esc).join(" → ") + "</span>" + " (the routers farthest from the change first: a router only updates once the routers it will send its packets to are ready).";
      else h += "<br>No order avoids every loop.";
      expDiv.innerHTML = h + "</div>";
    });
    reset();
  }

  ProtoDemo.lsTransientMount = mountLT;
  ProtoDemo.protocols["ls-transient"] = mountLT;
})(typeof window !== "undefined" ? window : this);

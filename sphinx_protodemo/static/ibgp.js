/*
 * iBGP demo ("ibgp"): the routers of ONE autonomous system. Some of them are border routers that learn the same
 * prefix from external neighbours (each with its own AS_PATH, MED, LOCAL_PREF); the internal network runs an IGP
 * (IS-IS or OSPF: every router has an IGP routing table computed with Dijkstra from the link costs); the border
 * routers and the others exchange the routes over iBGP sessions (full mesh or route reflectors). Click a border
 * router to make it receive its external route and watch the propagation.
 *
 *   <div class="protocol-demo" data-protocol="ibgp" data-links="R1-R2:5, R2-R3:2"
 *        data-external="R1: 100 900 med=20; R3: 100 900 med=10"></div>
 *   <script src="routing.js"></script><script src="bgp.js"></script><script src="ibgp.js"></script>
 *
 * Needs routing.js (drawing styles, topology parser) and bgp.js (the decision process). The protocol logic is made of
 * plain functions (parseExternal, parseSessions, makeSim, inject, deliver, setSession, setIgpCost, run, ...) that do not
 * touch the page, so that it can be tested outside a browser.
 */
(function (global) {
  "use strict";

  var ProtoDemo = global.ProtoDemo || (global.ProtoDemo = { protocols: {} });
  var base = ProtoDemo.routing || {}, bgp = ProtoDemo.bgp || {};

  var DEFAULT_LINKS = "R1-R4:2, R2-R4:6, R4-R5:4, R3-R5:3, R2-R5:2";
  var DEFAULT_POSITIONS = "R1:70,90; R2:330,60; R3:630,150; R4:210,230; R5:470,260";
  var DEFAULT_EXTERNAL = "R1: 100 900 med=20; R2: 100 900 med=10; R3: 200 900";
  var DEFAULT_PREFIX = "10.0.0.0/8";
  var INF = Infinity, RADIUS = 22;
  var ORIGINS = { i: 0, e: 1, "?": 2 };
  var uid = 0;

  function esc(s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;"); }

  // ------------------------------------------------------------------ parsing

  /** "R1: 100 900 med=20 lp=150 origin=e; R3: 200 900" -> [{router, path, med, lp, origin}] */
  function parseExternal(text, routers) {
    var out = [], errors = [], seen = {};
    String(text).split(/[;\n]+/).forEach(function (item) {
      item = item.trim(); if (!item) return;
      var m = /^([A-Za-z0-9]+)\s*:\s*(.*)$/.exec(item);
      if (!m) { errors.push("External routes: expected 'R1: 100 900 med=10', got '" + item + "'"); return; }
      var r = m[1], e = { router: r, path: [], med: 0, lp: 100, origin: 0 }, ok = true;
      if (routers.indexOf(r) < 0) { errors.push("External routes: unknown router " + r); return; }
      if (seen[r]) { errors.push("External routes: " + r + " appears twice"); return; }
      seen[r] = true;
      m[2].split(/[\s,]+/).forEach(function (tok) {
        if (!tok) return;
        var kv = /^(med|lp|origin)=(\S+)$/.exec(tok);
        if (/^\d+$/.test(tok)) e.path.push(tok);
        else if (kv && kv[1] !== "origin" && /^\d+$/.test(kv[2])) e[kv[1]] = parseInt(kv[2], 10);
        else if (kv && kv[1] === "origin" && ORIGINS[kv[2]] !== undefined) e.origin = ORIGINS[kv[2]];
        else { errors.push("External routes: cannot read '" + tok + "' in '" + item + "' (AS numbers, med=, lp=, origin=i|e|?)"); ok = false; }
      });
      if (ok && !e.path.length) { errors.push("External routes: " + r + " needs an AS path"); return; }
      if (ok) out.push(e);
    });
    if (!out.length && !errors.length) errors.push("External routes: give at least one border router");
    return { external: out, errors: errors };
  }

  /** "mesh" or "R1~R2, R1>R4" (R1~R2: ordinary iBGP session; R1>R4: R1 is a route reflector and R4 its client) -> [{a, b, rr, up}] */
  function parseSessions(text, routers) {
    var out = [], errors = [], seen = {};
    function add(a, b, rr, item) {
      var k = a < b ? a + "-" + b : b + "-" + a;
      if (a === b) { errors.push("Sessions: " + item + " connects a router to itself"); return; }
      if (seen[k]) { errors.push("Sessions: " + k + " appears twice"); return; }
      seen[k] = true; out.push({ a: a, b: b, rr: rr, up: true });
    }
    String(text).split(/[,;\n]+/).forEach(function (item) {
      item = item.trim(); if (!item) return;
      if (/^mesh$/i.test(item)) { for (var i = 0; i < routers.length; i++) for (var j = i + 1; j < routers.length; j++) add(routers[i], routers[j], false, item); return; }
      var m = /^([A-Za-z0-9]+)\s*([~>])\s*([A-Za-z0-9]+)$/.exec(item);
      if (!m) { errors.push("Sessions: expected 'mesh', 'R1~R2' or 'R1>R2' (R1 reflects to its client R2), got '" + item + "'"); return; }
      if (routers.indexOf(m[1]) < 0 || routers.indexOf(m[3]) < 0) { errors.push("Sessions: unknown router in '" + item + "'"); return; }
      add(m[1], m[3], m[2] === ">", item);
    });
    return { sessions: out, errors: errors };
  }

  /** "R1=1.1.1.1, R2=1.1.1.2" -> {R1: "1.1.1.1", ...} (router IDs, or cluster IDs of the route reflectors) */
  function parseIds(text, routers, what) {
    var out = {}, errors = [];
    String(text || "").split(/[,;\n]+/).forEach(function (item) {
      item = item.trim(); if (!item) return;
      var m = /^([A-Za-z0-9]+)\s*=\s*(\d+(?:\.\d+){0,3})$/.exec(item);
      if (!m) { errors.push(what + ": expected 'R1=1.1.1.1' (a number or an IPv4 address), got '" + item + "'"); return; }
      if (routers.indexOf(m[1]) < 0) { errors.push(what + ": unknown router " + m[1]); return; }
      if (out[m[1]] !== undefined) { errors.push(what + ": " + m[1] + " appears twice"); return; }
      out[m[1]] = m[2];
    });
    return { ids: out, errors: errors };
  }

  // --------------------------------------------------------------------- IGP

  /**
   * the IGP routing table of router r, as IS-IS or OSPF computes it with Dijkstra from the link costs:
   * {dest: {cost, nexts: [first hops of all the shortest paths]}} (ECMP: equal-cost first hops are all kept)
   */
  function igpTable(net, r) {
    var dist = {}, nx = {}, done = {}, out = {};
    dist[r] = 0; nx[r] = [];
    for (;;) {
      var u = null;
      Object.keys(dist).forEach(function (x) { if (!done[x] && (u === null || dist[x] < dist[u] || (dist[x] === dist[u] && x < u))) u = x; });
      if (u === null) break;
      done[u] = true;
      net.links.forEach(function (l) {
        if (l.down) return;   // a failed link is not used
        var v = l.a === u ? l.b : l.b === u ? l.a : null;
        if (v === null || done[v]) return;
        var c = dist[u] + l.cost, first = u === r ? [v] : nx[u];
        if (dist[v] === undefined || c < dist[v]) { dist[v] = c; nx[v] = first.slice(); }
        else if (c === dist[v]) first.forEach(function (f) { if (nx[v].indexOf(f) < 0) nx[v].push(f); });
      });
    }
    Object.keys(dist).forEach(function (d) { if (d !== r) out[d] = { cost: dist[d], nexts: nx[d].slice().sort() }; });
    return out;
  }
  function igpAll(net) { var o = {}; net.routers.forEach(function (r) { o[r] = igpTable(net, r); }); return o; }
  function igpCost(sim, a, b) { if (a === b) return 0; var e = sim.igp[a][b]; return e ? e.cost : INF; }

  // ---------------------------------------------------------------- protocol

  /**
   * net: from routing.js parseTopology (the IGP links and their costs); external: parseExternal result; sessions: parseSessions result.
   * opts: {nhs: next-hop-self on the border routers (default true), prefix, rids: {router: router ID} (default: the router's name),
   *        cids: {route reflector: cluster ID} (default: its router ID; RFC 4456: route reflectors of the same cluster share the cluster ID)}
   */
  function makeSim(net, external, sessions, opts) {
    opts = opts || {};
    var sim = { net: net, sessions: sessions, ext: {}, rib: {}, out: {}, changed: {}, sent: 0, delivered: 0, nextId: 1,
      nhs: opts.nhs !== false, prefix: opts.prefix || DEFAULT_PREFIX, igp: igpAll(net), rid: {}, cid: {} };
    net.routers.forEach(function (r) { sim.rid[r] = (opts.rids && opts.rids[r]) || r; });
    net.routers.forEach(function (r) { sim.cid[r] = (opts.cids && opts.cids[r]) || sim.rid[r]; });
    external.forEach(function (e) { sim.ext[e.router] = { router: e.router, path: e.path.slice(), med: e.med, lp: e.lp, origin: e.origin, on: false }; });
    net.routers.forEach(function (r) { sim.rib[r] = { inn: {}, best: null, cands: [], res: null }; sim.out[r] = {}; sim.changed[r] = false; });
    return sim;
  }

  function session(sim, a, b) {
    for (var i = 0; i < sim.sessions.length; i++) {
      var s = sim.sessions[i];
      if ((s.a === a && s.b === b) || (s.a === b && s.b === a)) return s;
    }
    return null;
  }
  /** what q is for r on their session: "client" (r is a route reflector and q its client) or "peer" */
  function viewOf(sim, r, q) { var s = session(sim, r, q); return s && s.rr && s.a === r ? "client" : "peer"; }
  function isRR(sim, r) { return sim.sessions.some(function (s) { return s.rr && s.a === r; }); }
  function peers(sim, r) {
    var out = [];
    sim.sessions.forEach(function (s) { if (!s.up) return; if (s.a === r) out.push(s.b); else if (s.b === r) out.push(s.a); });
    return out.sort();
  }

  function routeKey(r) { return r ? [r.from, r.path.join(" "), r.lp, r.med, r.origin, r.nh, r.originator, (r.cluster || []).join(" ")].join("|") : "none"; }

  /** the candidate routes of router r with their IGP cost and eligibility */
  function candidates(sim, r) {
    var rb = sim.rib[r], out = [], x = sim.ext[r];
    if (x && x.on) out.push({ from: "ext", path: x.path.slice(), lp: x.lp, med: x.med, origin: x.origin, ibgp: false, nh: "ext:" + r, egress: r, originator: undefined, cluster: [], igp: 0, rid: sim.rid[r], peer: sim.rid[r], ext: true, ok: true, why: "" });
    Object.keys(rb.inn).sort().forEach(function (q) {
      var c = {}, u = rb.inn[q];
      Object.keys(u).forEach(function (k) { c[k] = u[k]; });
      if (c.ok) {
        if (c.nh.indexOf("ext:") === 0) { c.ok = false; c.igp = INF; c.why = "next hop " + c.nh.slice(4) + " (an external address) is not reachable in the IGP: needs next-hop-self"; }
        else { var d = igpCost(sim, r, c.nh); if (d === INF) { c.ok = false; c.igp = INF; c.why = "next hop " + c.nh + " is not reachable in the IGP"; } else c.igp = d; }
      }
      c.egress = c.nh.indexOf("ext:") === 0 ? c.nh.slice(4) : c.nh;
      out.push(c);
    });
    return out;
  }

  /** may r advertise `best` to q over iBGP? {adv, why} (the rules of iBGP and of route reflection, RFC 4456) */
  function exportDecision(sim, r, q, best) {
    if (best.from === q) return { adv: null, why: "learned from this peer" };
    if (!best.ext && isRR(sim, r) && (best.originator || sim.rid[best.from]) === sim.rid[q]) return { adv: null, why: "the route was originated by this router (ORIGINATOR_ID " + (best.originator || sim.rid[best.from]) + "): not reflected back to it (RFC 4456)" };
    var adv = { path: best.path.slice(), lp: best.lp, med: best.med, origin: best.origin, nh: best.nh, originator: best.originator, cluster: (best.cluster || []).slice() };
    if (best.ext) {
      adv.nh = sim.nhs ? r : best.nh; adv.originator = undefined;
      return { adv: adv, why: null };
    }
    if (!isRR(sim, r)) return { adv: null, why: "iBGP split horizon: a route learned from an iBGP peer is not advertised to other iBGP peers (only a route reflector does)" };
    var fromClient = viewOf(sim, r, best.from) === "client";
    if (!fromClient && viewOf(sim, r, q) !== "client") return { adv: null, why: "route reflector: a route from a non-client is reflected to clients only" };
    adv.originator = best.originator || sim.rid[best.from]; adv.cluster = [sim.cid[r]].concat(adv.cluster);   // RFC 4456: ORIGINATOR_ID set once (router ID of the router that sent the route into the AS); this cluster's ID prepended
    return { adv: adv, why: null };
  }

  function advertise(sim, r) {
    var best = sim.rib[r].best, msgs = [], blocked = [], o = sim.out[r];
    peers(sim, r).forEach(function (q) {
      var d = best ? exportDecision(sim, r, q, best) : { adv: null, why: null }, old = o[q];
      if (best && !d.adv && d.why !== "learned from this peer") blocked.push({ to: q, why: d.why });
      if (d.adv) {
        if (!old || JSON.stringify(old) !== JSON.stringify(d.adv)) {
          o[q] = d.adv;
          msgs.push({ id: sim.nextId++, kind: "update", from: r, to: q, prefix: sim.prefix, path: d.adv.path, lp: d.adv.lp, med: d.adv.med, origin: d.adv.origin, nh: d.adv.nh, originator: d.adv.originator, cluster: d.adv.cluster });
        }
      } else if (old) { delete o[q]; msgs.push({ id: sim.nextId++, kind: "withdraw", from: r, to: q, prefix: sim.prefix }); }
    });
    sim.sent += msgs.length;
    return { msgs: msgs, blocked: blocked };
  }

  /** run the decision process of router r; returns {res, routes, changed, old, msgs, blocked} */
  function evaluate(sim, r) {
    var rb = sim.rib[r], cands = candidates(sim, r), old = rb.best;
    var res = bgp.decide(cands);
    cands.forEach(function (c) { c.lostAt = null; });
    res.steps.forEach(function (s) { s.dropped.forEach(function (c) { c.lostAt = s.short; }); });
    rb.best = res.best; rb.cands = cands; rb.res = res;
    var changed = routeKey(old) !== routeKey(res.best);
    if (changed) sim.changed[r] = true;
    var adv = advertise(sim, r);
    return { res: res, routes: cands, changed: changed, old: old, router: r, msgs: adv.msgs, blocked: adv.blocked };
  }

  /** a border router receives (on = true) or loses its external route; null if nothing changes or if r is not a border router */
  function inject(sim, r, on) {
    var x = sim.ext[r];
    if (!x || x.on === on) return null;
    x.on = on;
    sim.net.routers.forEach(function (y) { sim.changed[y] = false; });
    return evaluate(sim, r);
  }

  /** an iBGP message arrives; {dropped: true} if the session is down */
  function deliver(sim, msg) {
    var s = session(sim, msg.from, msg.to), to = msg.to;
    if (!s || !s.up) return { dropped: true };
    sim.delivered++;
    sim.net.routers.forEach(function (y) { sim.changed[y] = false; });
    var rb = sim.rib[to], verdict = "accepted", route = null;
    if (msg.kind === "withdraw") {
      if (!rb.inn[msg.from]) verdict = "nothing to withdraw"; else { route = rb.inn[msg.from]; delete rb.inn[msg.from]; }
    } else {
      var ok = true, why = "";
      if (msg.originator !== undefined && msg.originator === sim.rid[to]) { ok = false; why = "ORIGINATOR_ID (" + msg.originator + ") is this router's own router ID: the route came back (reflection loop)"; }
      else if (isRR(sim, to) && (msg.cluster || []).indexOf(sim.cid[to]) >= 0) { ok = false; why = "CLUSTER_LIST contains this route reflector's cluster ID (" + sim.cid[to] + "): reflection loop"; }
      route = { from: msg.from, path: msg.path.slice(), lp: msg.lp, med: msg.med, origin: msg.origin, ibgp: true, nh: msg.nh, originator: msg.originator, cluster: (msg.cluster || []).slice(), rid: msg.originator || sim.rid[msg.from], peer: sim.rid[msg.from], ok: ok, why: why };
      rb.inn[msg.from] = route;
      if (!ok) verdict = why;
    }
    var ev = evaluate(sim, to);
    ev.verdict = verdict; ev.route = route;
    return ev;
  }

  /** an iBGP session goes down (up = false) or comes back; {msgs, evals} or null */
  function setSession(sim, a, b, up) {
    var s = session(sim, a, b);
    if (!s || s.up === up) return null;
    if (up && igpCost(sim, a, b) >= INF) return null;   // the TCP connection cannot be set up: the routers cannot reach each other
    s.up = up; if (up) s.cut = false;
    sim.net.routers.forEach(function (y) { sim.changed[y] = false; });
    var msgs = [], evals = [];
    [[a, b], [b, a]].forEach(function (xy) {
      var x = xy[0], y = xy[1];
      if (!up) {
        delete sim.out[x][y];
        if (sim.rib[x].inn[y]) { delete sim.rib[x].inn[y]; var ev = evaluate(sim, x); evals.push(ev); msgs = msgs.concat(ev.msgs); }
      } else msgs = msgs.concat(advertise(sim, x).msgs);
    });
    return { a: a, b: b, up: up, msgs: msgs, evals: evals };
  }

  /** the cost of an internal link changes: the IGP tables are recomputed and every router re-runs its decision; null if nothing changes */
  function setIgpCost(sim, a, b, cost) {
    var l = null;
    sim.net.links.forEach(function (x) { if ((x.a === a && x.b === b) || (x.a === b && x.b === a)) l = x; });
    if (!l || l.cost === cost) return null;
    var old = l.cost; l.cost = cost; sim.igp = igpAll(sim.net);
    sim.net.routers.forEach(function (y) { sim.changed[y] = false; });
    var msgs = [], evals = [];
    sim.net.routers.forEach(function (r) { var ev = evaluate(sim, r); evals.push(ev); msgs = msgs.concat(ev.msgs); });
    return { old: old, cost: cost, msgs: msgs, evals: evals };
  }

  /**
   * an internal link fails (up = false) or is repaired: the IGP tables are recomputed; an iBGP session whose two routers can no longer reach each other
   * (no IGP path) goes down, and comes back by itself when they reach each other again (unless the user had failed it); every router re-runs its decision.
   * {msgs, evals, cut: [sessions that went down], restored: [sessions that came back]} or null if nothing changes
   */
  function setLinkUp(sim, a, b, up) {
    var l = null;
    sim.net.links.forEach(function (x) { if ((x.a === a && x.b === b) || (x.a === b && x.b === a)) l = x; });
    if (!l || !!l.down === !up) return null;
    l.down = !up; sim.igp = igpAll(sim.net);
    var msgs = [], evals = [], cut = [], restored = [];
    sim.sessions.forEach(function (s) {
      var reach = igpCost(sim, s.a, s.b) < INF, r;
      if (s.up && !reach) { r = setSession(sim, s.a, s.b, false); s.cut = true; cut.push(s); }
      else if (!s.up && s.cut && reach) { r = setSession(sim, s.a, s.b, true); restored.push(s); }
      if (r) { msgs = msgs.concat(r.msgs); evals = evals.concat(r.evals); }
    });
    sim.net.routers.forEach(function (y) { sim.changed[y] = false; });
    sim.net.routers.forEach(function (r) { var ev = evaluate(sim, r); evals.push(ev); msgs = msgs.concat(ev.msgs); });
    return { up: up, msgs: msgs, evals: evals, cut: cut, restored: restored };
  }

  /** deliver messages and what they trigger (first in, first out); converged = false if the limit is reached (the routing oscillates) */
  function run(sim, msgs, max) {
    var queue = msgs.slice(), steps = [], limit = max || 3000;
    while (queue.length && steps.length < limit) {
      var m = queue.shift(), ev = deliver(sim, m);
      steps.push({ msg: m, ev: ev });
      if (!ev.dropped) queue = queue.concat(ev.msgs);
    }
    return { count: steps.length, converged: queue.length === 0, steps: steps, pending: queue };
  }

  /** where router r sends the traffic for the prefix: {egress, first: [first hops], cost} or null (no route); egress === r: it leaves the AS here */
  function forwarding(sim, r) {
    var b = sim.rib[r].best;
    if (!b) return null;
    if (b.egress === undefined) b = sim.rib[r].cands.filter(function (c) { return routeKey(c) === routeKey(b); })[0] || b;
    var e = b.ext ? r : b.egress;
    return { egress: e, first: e === r ? [] : (sim.igp[r][e] ? sim.igp[r][e].nexts : []), cost: b.igp };
  }

  /**
   * the path of a packet for the prefix that starts at router src and is forwarded hop by hop: every router looks up its own BGP best route
   * and sends the packet to the IGP next hop towards the egress of that route (the first one if the IGP has equal-cost paths).
   * {status, path, exit, at, cycle, deflections}: status "ok" (leaves the AS at `exit`), "deflected" (leaves the AS, but not where the source intended:
   * deflections [{at, intended, actual}]), "noroute" (the source has no route), "blackhole" (the packet reaches a router with no route, `at`), "loop" (`cycle`).
   */
  function tracePath(sim, src) {
    var path = [src], x = src, seen = {}, defl = [], intended = null;
    seen[src] = true;
    function egressOf(r) { var b = sim.rib[r].best; return !b ? null : b.ext ? r : b.egress; }
    for (var guard = 0; guard <= sim.net.routers.length + 1; guard++) {
      var b = sim.rib[x].best;
      if (!b) return { status: x === src ? "noroute" : "blackhole", path: path, at: x, deflections: defl };
      var e = egressOf(x);
      if (intended !== null && e !== intended) defl.push({ at: x, intended: intended, actual: e });
      intended = e;
      if (b.ext) return { status: defl.length ? "deflected" : "ok", path: path, exit: x, at: x, deflections: defl };
      var nx = sim.igp[x][e] ? sim.igp[x][e].nexts[0] : null;
      if (!nx) return { status: "blackhole", path: path, at: x, deflections: defl };
      path.push(nx);
      if (seen[nx]) return { status: "loop", path: path, at: nx, cycle: path.slice(path.indexOf(nx)), deflections: defl };
      seen[nx] = true; x = nx;
    }
    return { status: "loop", path: path, at: x, cycle: path.slice(-2), deflections: defl };
  }
  /** the paths from every router: {results: {r: trace}, counts: {ok, deflected, noroute, blackhole, loop}} */
  function tracePaths(sim) {
    var results = {}, counts = { ok: 0, deflected: 0, noroute: 0, blackhole: 0, loop: 0 };
    sim.net.routers.forEach(function (r) { var t = tracePath(sim, r); results[r] = t; counts[t.status]++; });
    return { results: results, counts: counts };
  }

  ProtoDemo.ibgp = {
    tracePath: tracePath, tracePaths: tracePaths,
    DEFAULT_LINKS: DEFAULT_LINKS, DEFAULT_POSITIONS: DEFAULT_POSITIONS, DEFAULT_EXTERNAL: DEFAULT_EXTERNAL, DEFAULT_PREFIX: DEFAULT_PREFIX,
    parseExternal: parseExternal, parseSessions: parseSessions, parseIds: parseIds, igpTable: igpTable, igpAll: igpAll, igpCost: igpCost, makeSim: makeSim, session: session, viewOf: viewOf, isRR: isRR, peers: peers,
    candidates: candidates, exportDecision: exportDecision, inject: inject, deliver: deliver, setSession: setSession, setIgpCost: setIgpCost, setLinkUp: setLinkUp, run: run, forwarding: forwarding, evaluate: evaluate
  };
  
  // ------------------------------------------------------------------------ UI

  var CSS = [
    ".ib-sess{cursor:pointer;outline:none}.ib-vis{fill:none;stroke:var(--rt-up);stroke-width:2.5}.ib-hit{fill:none;stroke:transparent;stroke-width:16;pointer-events:stroke}",
    ".ib-sess:hover .ib-vis,.ib-sess:focus .ib-vis,.ib-sess.rt-sel .ib-vis{stroke-width:4.5}.ib-sess.ib-down .ib-vis{stroke:var(--rt-news);stroke-dasharray:6 5}",
    ".ib-mk{fill:var(--rt-up)}.ib-hidesess .ib-sess{display:none}",
    ".ib-ext{cursor:pointer;outline:none}.ib-ext rect{fill:Canvas;stroke:var(--rt-link);stroke-dasharray:4 3;stroke-width:1.5}.ib-ext.ib-on rect{stroke:var(--rt-msg);stroke-dasharray:none;stroke-width:2.5}",
    ".ib-ext text{font-size:11px;font-family:ui-monospace,Menlo,Consolas,monospace}.ib-extline{stroke:var(--rt-link);stroke-width:1.5;stroke-dasharray:3 3}.ib-ext.ib-on+.ib-extline{stroke:var(--rt-msg)}",
    ".ib-egress{font-size:11px;font-weight:700;fill:var(--rt-msg)!important}.ib-rrtag{font-size:10px;font-weight:700}",
    ".ib-border .rt-circ{stroke-width:4}",
    ".ib-fwd{stroke:var(--rt-msg);stroke-width:3;fill:none}.ib-fwdhead{fill:var(--rt-msg)}",
    ".rt-link.rt-loopl .rt-vis{stroke:var(--ib-loop);stroke-width:6}.rt-node.ib-bh .rt-circ{stroke:var(--rt-news);stroke-width:6}.rt-node.ib-lp .rt-circ{stroke:var(--ib-loop);stroke-width:6}.rt-node.ib-df .rt-circ{stroke:var(--ib-amber);stroke-width:6}",
    ".rt{--ib-loop:#8250df;--ib-amber:#bf8700}@media (prefers-color-scheme:dark){.rt{--ib-loop:#bc8cff;--ib-amber:#e3b341}}",
    ".ib-paths{margin:.5em 0;padding:.4em .7em;border:1px solid rgba(128,128,128,.45);border-radius:8px}.ib-paths table{width:auto}.ib-paths td{padding:.15em .6em}",
    ".ib-paths tr[data-src]{cursor:pointer}.ib-paths tr.ib-sel td{outline:2px solid currentColor;outline-offset:-2px}",
    ".ib-c-ok{color:var(--rt-up);font-weight:700}.ib-c-deflected{color:var(--ib-amber);font-weight:700}.ib-c-noroute{color:var(--ib-amber);font-weight:700}.ib-c-blackhole{color:var(--rt-news);font-weight:700}.ib-c-loop{color:var(--ib-loop);font-weight:700}",
    ".ib-cards{grid-template-columns:repeat(auto-fit,minmax(340px,1fr))!important}",
    ".ib-t td.ib-mark{font-weight:700;color:var(--rt-up);width:1em}.ib-t tr.ib-bad td{color:var(--rt-news);font-style:italic}.ib-t td.ib-lost{font-size:.9em;opacity:.8}",
    ".ib-t tr.ib-nh td{font-weight:700}.ib-fw{font-size:.88em;margin:.25em 0}",
    ".ib-steps{margin:.2em 0 .2em 1em;padding:0;font-size:.95em}"
  ].join("\n");
  function injectCss() {
    if (base.injectCss) base.injectCss();
    if (typeof document === "undefined" || document.getElementById("ib-css")) return;
    var st = document.createElement("style"); st.id = "ib-css"; st.textContent = CSS; document.head.appendChild(st);
  }

  /** the curve of an iBGP session between a and b (a < b): end points, control point */
  function curve(net, a, b) {
    if (a > b) { var t = a; a = b; b = t; }
    var p = net.pos[a], q = net.pos[b], dx = q.x - p.x, dy = q.y - p.y, len = Math.sqrt(dx * dx + dy * dy) || 1, bulge = Math.min(70, 0.25 * len + 15);
    return { a: a, b: b, p: p, q: q, c: { x: (p.x + q.x) / 2 - dy / len * bulge, y: (p.y + q.y) / 2 + dx / len * bulge }, nx: -dy / len, ny: dx / len };
  }
  function bez(cv, t) {
    var u = 1 - t;
    return { x: u * u * cv.p.x + 2 * u * t * cv.c.x + t * t * cv.q.x, y: u * u * cv.p.y + 2 * u * t * cv.c.y + t * t * cv.q.y };
  }

  function extBadge(net, sim, r, id) {
    var x = sim.ext[r], p = net.pos[r], cx = 0, cy = 0;
    net.routers.forEach(function (y) { cx += net.pos[y].x; cy += net.pos[y].y; });
    cx /= net.routers.length; cy /= net.routers.length;
    var dx = p.x - cx, dy = p.y - cy, len = Math.sqrt(dx * dx + dy * dy);
    if (len < 1) { dx = 0; dy = -1; len = 1; }
    var l1 = "AS " + x.path.join(" "), l2 = "MED " + x.med + "  LP " + x.lp + (x.origin ? "  origin " + (x.origin === 1 ? "e" : "?") : "");
    var w = Math.max(l1.length, l2.length) * 6.6 + 14, h = 34, bx = Math.max(w / 2 + 4, Math.min(700 - w / 2 - 4, p.x + dx / len * 82)), by = Math.max(h / 2 + 4, Math.min(356 - h / 2, p.y + dy / len * 82));
    return '<g class="ib-ext' + (x.on ? " ib-on" : "") + '" data-r="' + esc(r) + '" data-x="1" tabindex="0" role="button" aria-label="External route at ' + esc(r) + '">' +
      '<rect x="' + (bx - w / 2) + '" y="' + (by - h / 2) + '" width="' + w + '" height="' + h + '" rx="6"/>' +
      '<text x="' + bx + '" y="' + (by - 3) + '" text-anchor="middle">' + esc(l1) + '</text><text x="' + bx + '" y="' + (by + 11) + '" text-anchor="middle">' + esc(l2) + "</text></g>" +
      '<line class="ib-extline" x1="' + p.x + '" y1="' + p.y + '" x2="' + bx + '" y2="' + by + '"/>';
  }

  function svgOf(net, sim, id) {
    var o = ['<svg class="rt-svg" viewBox="0 0 700 360" width="100%" style="max-width:720px" xmlns="http://www.w3.org/2000/svg">',
      '<defs><marker id="ib-m-' + id + '" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path class="ib-mk" d="M0,0 L10,5 L0,10 z"/></marker>' +
      '<marker id="ib-a-' + id + '" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path class="ib-fwdhead" d="M0,0 L10,5 L0,10 z"/></marker></defs>'];
    net.links.forEach(function (l, i) {
      var p = net.pos[l.a], q = net.pos[l.b], mx = (p.x + q.x) / 2, my = (p.y + q.y) / 2;
      o.push('<g class="rt-link" data-l="' + i + '" data-e="' + (l.a < l.b ? l.a + "-" + l.b : l.b + "-" + l.a) + '" tabindex="0" role="button" aria-label="IGP link ' + esc(l.a) + "-" + esc(l.b) + ': change its cost">' +
        '<line class="rt-hit" x1="' + p.x + '" y1="' + p.y + '" x2="' + q.x + '" y2="' + q.y + '"/><line class="rt-vis" x1="' + p.x + '" y1="' + p.y + '" x2="' + q.x + '" y2="' + q.y + '"/>' +
        '<rect x="' + (mx - 12) + '" y="' + (my - 11) + '" width="24" height="22" rx="4" class="rt-cbg"/><text x="' + mx + '" y="' + (my + 5) + '" text-anchor="middle" class="rt-cost">' + l.cost + "</text></g>");
    });
    sim.sessions.forEach(function (s, i) {
      var cv = curve(net, s.a, s.b), ux = cv.c.x - cv.p.x, uy = cv.c.y - cv.p.y, ul = Math.sqrt(ux * ux + uy * uy) || 1, vx = cv.c.x - cv.q.x, vy = cv.c.y - cv.q.y, vl = Math.sqrt(vx * vx + vy * vy) || 1;
      var x1 = cv.p.x + ux / ul * RADIUS, y1 = cv.p.y + uy / ul * RADIUS, x2 = cv.q.x + vx / vl * (RADIUS + 3), y2 = cv.q.y + vy / vl * (RADIUS + 3);
      var d = "M" + x1 + "," + y1 + " Q" + cv.c.x + "," + cv.c.y + " " + x2 + "," + y2, mk = "";
      if (!s.rr) mk = ' marker-start="url(#ib-m-' + id + ')" marker-end="url(#ib-m-' + id + ')"';
      else mk = cv.b === s.b ? ' marker-end="url(#ib-m-' + id + ')"' : ' marker-start="url(#ib-m-' + id + ')"';   // a route reflector: the arrow points to the client
      o.push('<g class="ib-sess' + (s.up ? "" : " ib-down") + '" data-s="' + i + '" tabindex="0" role="button" aria-label="iBGP session ' + esc(s.a) + (s.rr ? " reflects to " : " - ") + esc(s.b) + ': click to fail or restore it">' +
        '<path class="ib-hit" d="' + d + '"/><path class="ib-vis" d="' + d + '"' + mk + "/></g>");
    });
    o.push('<g id="ib-fwd-' + id + '" style="pointer-events:none"></g>');
    net.routers.forEach(function (r) { if (sim.ext[r]) o.push(extBadge(net, sim, r, id)); });
    net.routers.forEach(function (r) {
      var p = net.pos[r];
      o.push('<g class="rt-node' + (sim.ext[r] ? " ib-border" : "") + '" data-r="' + esc(r) + '" tabindex="0" role="button" aria-label="Router ' + esc(r) + (sim.ext[r] ? ": its external route arrives or is withdrawn" : "") + '">' +
        '<circle class="rt-circ" cx="' + p.x + '" cy="' + p.y + '" r="' + RADIUS + '"/><text class="rt-name" x="' + p.x + '" y="' + (p.y + 6) + '" text-anchor="middle">' + esc(r) + "</text>" +
        (isRR(sim, r) ? '<text class="ib-rrtag" x="' + p.x + '" y="' + (p.y - RADIUS - 4) + '" text-anchor="middle">RR</text>' : "") +
        '<text class="ib-egress" x="' + p.x + '" y="' + (p.y + RADIUS + 14) + '" text-anchor="middle"></text></g>');
    });
    o.push('<g id="rt-flights-' + id + '" style="pointer-events:none"></g></svg>');
    return o.join("");
  }

  function routeText(c) { return c.ext ? "its external route (AS " + esc(c.path.join(" ")) + ")" : "the route of " + esc(c.from) + " (next hop " + esc(c.egress) + ", IGP " + (c.igp === INF ? "∞" : c.igp) + ")"; }

  function tablesHtml(sim, igpChg) {
    igpChg = igpChg || {};
    var o = ['<div class="rt-tables ib-cards">'];
    sim.net.routers.forEach(function (r) {
      var rb = sim.rib[r], fw = forwarding(sim, r), cands = rb.cands.slice();
      cands.sort(function (x, y) { return (rb.best && routeKey(y) === routeKey(rb.best) ? 1 : 0) - (rb.best && routeKey(x) === routeKey(rb.best) ? 1 : 0); });
      o.push('<div class="rt-card" data-r="' + esc(r) + '"><h4>Router ' + esc(r) + (isRR(sim, r) ? " (route reflector)" : "") + (sim.ext[r] ? " (border)" : "") + "</h4>");
      o.push("<div class='rt-small'>router ID <b>" + esc(sim.rid[r]) + "</b>" + (isRR(sim, r) ? ", cluster ID <b>" + esc(sim.cid[r]) + "</b>" : "") + "</div>");
      o.push("<div class='rt-small'><b>BGP</b> routes for <span class='rt-vec'>" + esc(sim.prefix) + "</span></div><table class='rt-t ib-t'><tr><th></th><th>from</th><th>AS_PATH</th><th>LP</th><th>MED</th><th>IGP</th><th>next hop</th><th>lost at</th><th>ORIGINATOR_ID</th><th>CLUSTER_LIST</th></tr>");
      cands.forEach(function (c) {
        var isBest = rb.best && routeKey(c) === routeKey(rb.best);
        o.push("<tr class='" + (c.ok ? "" : "ib-bad ") + (isBest && sim.changed[r] ? "rt-chg" : "") + "'" + (c.ok ? "" : " title='" + esc(c.why) + "'") + "><td class='ib-mark'>" + (isBest ? "&gt;" : c.ok ? "" : "✗") + "</td><td>" + esc(c.from) +
          "</td><td>" + esc(c.path.join(" ")) + "</td><td>" + c.lp + "</td><td>" + c.med + "</td><td>" + (c.ext ? "–" : c.igp === INF ? "∞" : c.igp) + "</td><td>" + (c.ext ? "ext" : esc(c.egress)) + "</td><td class='ib-lost'>" + (c.ok ? (c.lostAt ? esc(c.lostAt) : "") : "ineligible") + "</td><td>" + (c.originator ? esc(c.originator) : "") + "</td><td>" + esc((c.cluster || []).join(" ")) + "</td></tr>");
      });
      if (!cands.length) o.push("<tr class='rt-empty'><td colspan='10'>no route</td></tr>");
      o.push("</table>");
      o.push("<div class='ib-fw'>" + (fw ? (fw.egress === r ? "Traffic leaves the AS here, through the external neighbour." : "Traffic leaves the AS at <b>" + esc(fw.egress) + "</b>: sent to " + fw.first.map(esc).join(" or ") + " (IGP cost " + fw.cost + ").") : "No BGP route: traffic for this prefix is dropped.") + "</div>");
      o.push("<div class='rt-small'><b>IGP</b> routing table (IS-IS / OSPF)</div><table class='rt-t ib-t'><tr><th>to</th><th>cost</th><th>via</th></tr>");
      Object.keys(sim.igp[r]).sort().forEach(function (d) {
        var e = sim.igp[r][d], nhRow = fw && fw.egress === d;
        o.push("<tr class='" + (nhRow ? "ib-nh " : "") + (igpChg[r + d] ? "rt-chg" : "") + "'><td>" + esc(d) + (nhRow ? " ← BGP next hop" : "") + "</td><td>" + e.cost + "</td><td>" + e.nexts.map(esc).join(", ") + "</td></tr>");
      });
      o.push("</table></div>");
    });
    o.push("</div>");
    return o.join("");
  }

  var FIELDS = [
    { key: "links", label: "Internal links with their IGP cost: R1-R2:5, … (up to 8 routers)", attr: "links", def: DEFAULT_LINKS, text: 1, wide: 1 },
    { key: "positions", label: "Positions (optional): R1:x,y; R2:x,y; … in a 700 × 360 area", attr: "positions", def: null, text: 1, wide: 1 },
    { key: "sessions", label: "iBGP sessions: mesh, or R1~R2 (session), R1>R2 (R1 is a route reflector, R2 its client)", attr: "sessions", def: "mesh", text: 1, wide: 1 },
    { key: "routerids", label: "Router IDs (optional, default: the router name): R1=1.1.1.1, R2=1.1.1.2, …", attr: "routerids", def: "", text: 1, wide: 1 },
    { key: "clusters", label: "Cluster IDs of the route reflectors (optional, default: the router ID; reflectors of the same cluster share it): R2=10, R3=10", attr: "clusters", def: "", text: 1, wide: 1 },
    { key: "external", label: "External routes at the border routers: R1: 100 900 med=20 lp=100; R2: …", attr: "external", def: DEFAULT_EXTERNAL, text: 1, wide: 1 },
    { key: "delay", label: "Transmission time of a message (ms, 0 = instant)", attr: "delay", def: 700, min: 0, max: 5000, step: 50 },
    { key: "nexthopself", label: "next-hop-self on the border routers", attr: "nexthopself", def: "yes", select: [["yes", "yes"], ["no", "no (the next hop stays the external address)"]] }
  ];

  function mountIBGP(el, opts) {
    if (!base.injectCss || !bgp.decide) { el.textContent = "The iBGP demo needs routing.js and bgp.js (load them before ibgp.js)."; return; }
    injectCss();
    opts = opts || {};
    var id = ++uid, vals = {}, inputs = {};
    FIELDS.forEach(function (f) {
      var v = opts[f.key];
      if (v === undefined) { var a = el.getAttribute("data-" + f.attr); if (a !== null) v = (f.text || f.select) ? a : parseFloat(a); }
      vals[f.key] = v === undefined ? f.def : v;
    });
    if (vals.positions === null) vals.positions = vals.links === DEFAULT_LINKS ? DEFAULT_POSITIONS : "";
    el.innerHTML = "";
    el.classList.add("rt");
    var controls = document.createElement("div"); controls.className = "rt-controls";
    FIELDS.forEach(function (f) {
      var lab = document.createElement("label"); lab.textContent = f.label;
      if (f.wide) lab.className = "rt-wide";
      var inp;
      if (f.select) {
        inp = document.createElement("select");
        f.select.forEach(function (o) { var op = document.createElement("option"); op.value = o[0]; op.textContent = o[1]; inp.appendChild(op); });
      } else {
        inp = document.createElement("input");
        if (f.text) inp.type = "text"; else { inp.type = "number"; inp.min = f.min; inp.max = f.max; inp.step = f.step; }
      }
      inp.value = vals[f.key] === null ? "" : vals[f.key];
      if (f.select && inp.value !== String(vals[f.key])) inp.value = f.def;
      lab.appendChild(inp); controls.appendChild(lab); inputs[f.key] = inp;
      inp.addEventListener("change", reset);
    });
    var buttons = document.createElement("div"); buttons.className = "rt-buttons";
    var bAll = document.createElement("button"), bRun = document.createElement("button"), bSess = document.createElement("button"), bPaths = document.createElement("button"), bReset = document.createElement("button");
    bAll.textContent = "Every border router receives its route"; bRun.textContent = "Deliver everything (until stable)"; bSess.textContent = "Hide the iBGP sessions"; bPaths.textContent = "Show the paths to the destination"; bReset.textContent = "Reset";
    buttons.appendChild(bAll); buttons.appendChild(bRun); buttons.appendChild(bSess); buttons.appendChild(bPaths); buttons.appendChild(bReset);
    var hint = document.createElement("div"); hint.className = "rt-small";
    hint.innerHTML = "The routers of one AS. The boxes show what the external neighbours advertise to the <b>border routers</b>: <b>click a border router</b> (or its box) to make it receive that route (click again to withdraw it). " +
      "Green curved arrows are the <b>iBGP sessions</b> (an arrow towards the client: a route reflector); straight lines are internal links with their <b>IGP cost</b>. " +
      "A router advertises <i>only its best route</i>, and an iBGP-learned route is not passed to other iBGP peers (except by a route reflector). Each table shows the candidate routes, the step of the decision process where each one lost, and the IGP routing table used to resolve the BGP next hop. " +
      "<b>Click a link</b> to change its IGP cost (hot-potato routing), <b>click a session</b> to fail or restore it.";
    var err = document.createElement("div"); err.className = "rt-err";
    var netDiv = document.createElement("div"), status = document.createElement("div"); status.className = "rt-status";
    var panelL = document.createElement("div"); panelL.className = "rt-linkedit";
    panelL.innerHTML = '<span class="rt-ltitle"></span> New IGP cost (1 to 15): <input type="number" min="1" max="15" step="1" class="rt-lcost"> <button type="button" class="rt-lset">Set cost</button> <button type="button" class="rt-lfail">Fail the link</button> <button type="button" class="rt-lrestore">Restore the link</button> <button type="button" class="rt-lclose">Close</button> <span class="rt-lerr rt-err"></span>';
    var panelS = document.createElement("div"); panelS.className = "rt-linkedit";
    panelS.innerHTML = '<span class="rt-ltitle"></span> <button type="button" class="rt-lfail">Fail the session</button> <button type="button" class="rt-lrestore">Restore the session</button> <button type="button" class="rt-lclose">Close</button>';
    var pathsDiv = document.createElement("div"); pathsDiv.className = "ib-paths"; pathsDiv.style.display = "none";
    var tablesDiv = document.createElement("div"), logDiv = document.createElement("div"); logDiv.className = "rt-log";
    [controls, hint, buttons, err, netDiv, panelL, panelS, status, pathsDiv, tablesDiv, logDiv].forEach(function (x) { el.appendChild(x); });

    var net = null, sim = null, flights = [], raf = null, flightG = null, epoch = 0, queue = [], draining = false, selLink = null, selSess = null, igpChg = {}, showPaths = false, selSrc = null;

    function log(html) {
      var d = document.createElement("div"); d.className = "rt-entry"; d.innerHTML = html;
      logDiv.appendChild(d); logDiv.scrollTop = logDiv.scrollHeight;
    }
    function drawGraph() {
      Array.prototype.forEach.call(netDiv.querySelectorAll(".rt-link"), function (g) {
        var i = parseInt(g.getAttribute("data-l"), 10); g.classList.toggle("rt-sel", i === selLink); g.classList.toggle("rt-down", !!net.links[i].down); g.querySelector(".rt-cost").textContent = net.links[i].cost;
      });
      Array.prototype.forEach.call(netDiv.querySelectorAll(".ib-sess"), function (g) {
        var i = parseInt(g.getAttribute("data-s"), 10); g.classList.toggle("ib-down", !sim.sessions[i].up); g.classList.toggle("rt-sel", i === selSess);
      });
      Array.prototype.forEach.call(netDiv.querySelectorAll(".ib-ext"), function (g) { g.classList.toggle("ib-on", sim.ext[g.getAttribute("data-r")].on); });
      net.routers.forEach(function (r) {
        var t = netDiv.querySelector('.rt-node[data-r="' + r + '"] .ib-egress'), fw = forwarding(sim, r);
        t.textContent = !fw ? "" : fw.egress === r ? "exits here" : "exit: " + fw.egress;
      });
      panelL.classList.toggle("rt-open", selLink !== null); panelS.classList.toggle("rt-open", selSess !== null);
      if (selLink !== null) { var l = net.links[selLink]; panelL.querySelector(".rt-ltitle").innerHTML = "<b>Link " + esc(l.a) + "–" + esc(l.b) + "</b>: IGP cost " + l.cost + (l.down ? ", <span class='rt-news'>failed</span>" : "") + "."; panelL.querySelector(".rt-lfail").disabled = !!l.down; panelL.querySelector(".rt-lrestore").disabled = !l.down; }
      if (selSess !== null) {
        var s = sim.sessions[selSess];
        panelS.querySelector(".rt-ltitle").innerHTML = "<b>iBGP session " + esc(s.a) + (s.rr ? " → " : " – ") + esc(s.b) + "</b>" + (s.rr ? " (" + esc(s.a) + " reflects to its client " + esc(s.b) + ")" : "") + ": " + (s.up ? "up" : "<span class='rt-news'>failed</span>") + ".";
        panelS.querySelector(".rt-lfail").disabled = !s.up; panelS.querySelector(".rt-lrestore").disabled = s.up;
      }
    }
    function pathText(t) { return t.path.map(esc).join(" \u2192 "); }
    function updatePaths() {   // the paths of the packets from every router, drawn and listed; live
      var g = netDiv.querySelector("#ib-fwd-" + id);
      Array.prototype.forEach.call(netDiv.querySelectorAll(".rt-path,.rt-loopl,.ib-bh,.ib-lp,.ib-df"), function (x) { x.classList.remove("rt-path", "rt-loopl", "ib-bh", "ib-lp", "ib-df"); });
      g.innerHTML = "";
      if (!showPaths) return;
      var tp = tracePaths(sim), o = ["<table class='rt-t'><tr><th>from</th><th>path of the packets</th><th>result</th></tr>"];
      net.routers.forEach(function (r) {
        var t = tp.results[r], res, sym;
        if (t.status === "ok") { sym = "\u2713"; res = "leaves the AS at <b>" + esc(t.exit) + "</b>"; }
        else if (t.status === "deflected") { sym = "\u21c4"; res = "<b>deflected</b>: " + t.deflections.map(function (d) { return esc(d.at) + " sends it to " + esc(d.actual) + " although the previous router chose " + esc(d.intended); }).join("; ") + "; leaves the AS at <b>" + esc(t.exit) + "</b>"; }
        else if (t.status === "noroute") { sym = "\u2013"; res = "no BGP route: dropped at the source"; }
        else if (t.status === "blackhole") { sym = "\u2716"; res = "<b>blackhole</b>: " + esc(t.at) + " has no BGP route and drops it"; }
        else { sym = "\u21bb"; res = "<b>loop</b>: " + t.cycle.map(esc).join(" \u2192 "); }
        o.push("<tr data-src='" + esc(r) + "' tabindex='0' class='" + (selSrc === r ? "ib-sel" : "") + "'><td><b>" + esc(r) + "</b></td><td>" + pathText(t) + (t.exit ? " \u2192 external" : "") + "</td><td class='ib-c-" + t.status + "'>" + sym + " " + res + "</td></tr>");
        // arrow to the IGP next hop of every router that has a route
        var b = sim.rib[r].best;
        if (b && !b.ext && sim.igp[r][b.egress]) {
          var n2 = sim.igp[r][b.egress].nexts[0], a = net.pos[r], q = net.pos[n2], dx = q.x - a.x, dy = q.y - a.y, len = Math.sqrt(dx * dx + dy * dy) || 1, ox = -dy / len * 6, oy = dx / len * 6;
          g.insertAdjacentHTML("beforeend", '<line class="ib-fwd" x1="' + (a.x + dx / len * (RADIUS + 3) + ox) + '" y1="' + (a.y + dy / len * (RADIUS + 3) + oy) + '" x2="' + (a.x + dx * 0.62 + ox) + '" y2="' + (a.y + dy * 0.62 + oy) + '" marker-end="url(#ib-a-' + id + ')"/>');
        }
        var nd = netDiv.querySelector('.rt-node[data-r="' + r + '"]');
        if (t.status === "blackhole") netDiv.querySelector('.rt-node[data-r="' + t.at + '"]').classList.add("ib-bh");
        if (t.status === "loop") t.cycle.forEach(function (c) { netDiv.querySelector('.rt-node[data-r="' + c + '"]').classList.add("ib-lp"); });
        t.deflections.forEach(function (d) { netDiv.querySelector('.rt-node[data-r="' + d.at + '"]').classList.add("ib-df"); });
      });
      o.push("</table>");
      var c = tp.counts;
      o.push("<div class='rt-small'><span class='ib-c-ok'>\u2713</span> leaves the AS where the router chose: " + c.ok + " &nbsp; <span class='ib-c-deflected'>\u21c4</span> deflected (a router on the way uses another exit): " + c.deflected +
        " &nbsp; <span class='ib-c-blackhole'>\u2716</span> blackhole (a router on the way has no route): " + c.blackhole + " &nbsp; <span class='ib-c-loop'>\u21bb</span> loop: " + c.loop + " &nbsp; <span class='ib-c-noroute'>\u2013</span> no route at the source: " + c.noroute +
        ". Blue arrows: the IGP next hop each router uses (the first one if there are equal-cost paths). Click a row to draw the path of its packets.</div>");
      pathsDiv.innerHTML = o.join("");
      if (selSrc && tp.results[selSrc]) {   // draw the selected path
        var t2 = tp.results[selSrc], i;
        for (i = 0; i + 1 < t2.path.length; i++) { var e = netDiv.querySelector('.rt-link[data-e="' + (t2.path[i] < t2.path[i + 1] ? t2.path[i] + "-" + t2.path[i + 1] : t2.path[i + 1] + "-" + t2.path[i]) + '"]'); if (e) e.classList.add("rt-path"); }
        if (t2.status === "loop") for (i = 0; i + 1 < t2.cycle.length; i++) { var e2 = netDiv.querySelector('.rt-link[data-e="' + (t2.cycle[i] < t2.cycle[i + 1] ? t2.cycle[i] + "-" + t2.cycle[i + 1] : t2.cycle[i + 1] + "-" + t2.cycle[i]) + '"]'); if (e2) { e2.classList.remove("rt-path"); e2.classList.add("rt-loopl"); } }
      }
    }
    function refresh() {
      drawGraph(); updatePaths();
      tablesDiv.innerHTML = tablesHtml(sim, igpChg);
      var n = net.routers.filter(function (r) { return sim.rib[r].best; }).length, moving = flights.length, active = Object.keys(sim.ext).filter(function (r) { return sim.ext[r].on; }).length;
      status.innerHTML = (active ? (n === net.routers.length ? "<span class='rt-ok'>All " + n + " routers have a BGP route</span>" : n + " of " + net.routers.length + " routers have a BGP route") : "No border router has received its external route yet") +
        ". Messages sent: " + sim.sent + (moving ? ", in transit: " + moving : "") + ".";
    }
    function reset() {
      epoch++; flights = []; queue = []; if (raf) cancelAnimationFrame(raf); raf = null;
      var n = base.parseTopology(inputs.links.value, inputs.positions.value), ex = { external: [], errors: [] }, ss = { sessions: [], errors: [] };
      var ri = { ids: {}, errors: [] }, ci = { ids: {}, errors: [] };
      if (!n.errors.length) {
        ex = parseExternal(inputs.external.value, n.routers); ss = parseSessions(inputs.sessions.value, n.routers);
        ri = parseIds(inputs.routerids.value, n.routers, "Router IDs"); ci = parseIds(inputs.clusters.value, n.routers, "Cluster IDs");
        var seenId = {}; n.routers.forEach(function (r) { var v = ri.ids[r] || r; if (seenId[v]) ri.errors.push("Router IDs: " + v + " is used twice"); seenId[v] = 1; });
        Object.keys(ci.ids).forEach(function (r) { if (!ss.sessions.some(function (s) { return s.rr && s.a === r; })) ci.errors.push("Cluster IDs: " + r + " is not a route reflector"); });
      }
      var errs = n.errors.concat(ex.errors, ss.errors, ri.errors, ci.errors);
      if (errs.length) { err.textContent = errs.join("\n"); return; }
      err.textContent = "";
      net = n; selLink = null; selSess = null; igpChg = {}; selSrc = null;
      sim = makeSim(net, ex.external, ss.sessions, { nhs: inputs.nexthopself.value !== "no", rids: ri.ids, cids: ci.ids });
      netDiv.innerHTML = svgOf(net, sim, id);
      flightG = netDiv.querySelector("#rt-flights-" + id);
      logDiv.innerHTML = "";
      refresh();
    }

    // ---- explanations
    function decisionHtml(ev) {
      var res = ev.res, n = ev.routes.filter(function (c) { return c.ok !== false; }).length, h = "";
      ev.routes.filter(function (c) { return c.ok === false; }).forEach(function (c) { h += "<span class='rt-news'>Route of " + esc(c.from) + " ineligible: " + esc(c.why) + ".</span> "; });
      if (!res.best) return h + "No route left for this prefix.";
      h += "Decision process over <b>" + n + "</b> candidate route" + (n > 1 ? "s" : "") + ": ";
      if (n === 1) h += "only " + routeText(res.best) + ". ";
      else h += "<ul class='ib-steps'>" + res.steps.filter(function (s) { return s.dropped.length; }).map(function (s) {
        return "<li>" + esc(s.name) + ": keeps " + s.kept.map(routeText).join(", ") + (s.kept.length === 1 ? " → <b>decided</b>" : "") + "</li>";
      }).join("") + "</ul>";
      return h + (ev.changed ? "<b>New best route</b>: " + routeText(res.best) + (ev.old ? " (was " + esc(ev.old.ext ? "its external route" : "the route of " + ev.old.from) + ")" : "") + "." : "Best route unchanged (" + routeText(res.best) + ").");
    }
    function sendsHtml(ev) {
      var h = "";
      if (ev.msgs.length) h += " Sends " + ["update", "withdraw"].map(function (k) {
        var to = ev.msgs.filter(function (m) { return m.kind === k; }).map(function (m) { return esc(m.to); });
        return to.length ? k.toUpperCase() + " to " + to.join(", ") : "";
      }).filter(Boolean).join("; ") + ".";
      else h += " Nothing to send.";
      if (ev.blocked.length) h += " <span class='rt-small'>Not advertised to " + ev.blocked.map(function (b) { return esc(b.to) + " (" + esc(b.why) + ")"; }).join("; ") + ".</span>";
      return h;
    }

    // ---- sending, with animated messages along the curved sessions
    function startFlight(msg) {
      var delay = Math.max(0, parseFloat(inputs.delay.value) || 0);
      if (delay === 0) {
        queue.push(msg);
        if (!draining) { draining = true; while (queue.length) receive(queue.shift()); draining = false; }
        return;
      }
      var cv = curve(net, msg.from, msg.to), fwd = msg.from === cv.a;
      var g = document.createElementNS("http://www.w3.org/2000/svg", "g"); g.setAttribute("class", "rt-chip");
      var rows = msg.kind === "withdraw" ? ["WITHDRAW"] : ["UPDATE", "AS " + msg.path.join(" "), "MED " + msg.med + " LP " + msg.lp];
      var w = Math.max.apply(null, rows.map(function (r) { return r.length; })) * 6.7 + 14, h = rows.length * 14 + 6;
      g.innerHTML = '<rect x="' + (-w / 2) + '" y="' + (-h / 2) + '" width="' + w + '" height="' + h + '" rx="5"/>' +
        rows.map(function (r, i) { return '<text x="0" y="' + (-h / 2 + 14 + i * 14 - 3) + '" text-anchor="middle">' + esc(r) + "</text>"; }).join("");
      flightG.appendChild(g);
      flights.push({ msg: msg, g: g, cv: cv, fwd: fwd, t0: performance.now(), dur: delay, epoch: epoch });
      if (!raf) raf = requestAnimationFrame(tick);
    }
    function tick(now) {
      raf = null;
      var done = [];
      flights = flights.filter(function (f) {
        var k = Math.min(1, (now - f.t0) / f.dur), pt = bez(f.cv, f.fwd ? k : 1 - k), off = f.fwd ? 0 : 0;
        f.g.setAttribute("transform", "translate(" + pt.x + "," + pt.y + ")");
        if (k >= 1) { done.push(f); return false; }
        return true;
      });
      done.forEach(function (f) { if (f.epoch === epoch) { if (f.g.parentNode) f.g.parentNode.removeChild(f.g); receive(f.msg); } });
      if (flights.length && !raf) raf = requestAnimationFrame(tick);
    }
    function halt() {
      epoch++; flights = []; queue = []; flightG.innerHTML = "";
      log("<span class='rt-news'>Stopped: more than 3000 messages were delivered, the routing does not converge.</span>");
    }
    function receive(msg) {
      if (sim.delivered > 3000) { halt(); refresh(); return; }
      igpChg = {};
      var ev = deliver(sim, msg), to = esc(msg.to), from = esc(msg.from);
      if (ev.dropped) { log("The " + msg.kind.toUpperCase() + " of <b>" + from + "</b> to <b>" + to + "</b> is <span class='rt-news'>lost</span>: the iBGP session went down while it was in transit."); refresh(); return; }
      var h = "<b>" + to + "</b> receives " + (msg.kind === "withdraw" ? "a WITHDRAW" : "an UPDATE") + " from <b>" + from + "</b> (iBGP)";
      if (msg.kind === "update") {
        h += ": AS_PATH <span class='rt-vec'>" + esc(msg.path.join(" ")) + "</span>, LOCAL_PREF " + msg.lp + ", MED " + msg.med + ", next hop " + esc(String(msg.nh).replace(/^ext:/, "external address of ")) +
          (msg.originator ? ", ORIGINATOR_ID " + esc(msg.originator) + ", CLUSTER_LIST " + esc(msg.cluster.join(" ")) : "");
        if (!ev.route.ok) h += ". <span class='rt-news'>Ineligible: " + esc(ev.route.why) + ".</span>";
      }
      h += ". " + decisionHtml(ev) + sendsHtml(ev);
      log(h);
      ev.msgs.forEach(startFlight);
      refresh();
    }
    function doInject(r) {
      var x = sim.ext[r];
      if (!x) return;
      igpChg = {};
      var ev = inject(sim, r, !x.on);
      if (!ev) return;
      log(x.on ? "<b>" + esc(r) + "</b> receives its external route from the neighbouring AS: AS_PATH <span class='rt-vec'>" + esc(x.path.join(" ")) + "</span>, MED " + x.med + ", LOCAL_PREF " + x.lp + " (import policy). " + decisionHtml(ev) + sendsHtml(ev)
        : "The external route of <b>" + esc(r) + "</b> is withdrawn. " + decisionHtml(ev) + sendsHtml(ev));
      ev.msgs.forEach(startFlight);
      var g = netDiv.querySelector('.rt-node[data-r="' + r + '"]');
      if (g) { g.classList.add("rt-sending"); setTimeout(function () { g.classList.remove("rt-sending"); }, 500); }
      refresh();
    }
    function changeSession(up) {
      var s = sim.sessions[selSess], r = setSession(sim, s.a, s.b, up);
      if (!r) return;
      igpChg = {};
      var h = "iBGP session <b>" + esc(s.a) + (s.rr ? " → " : "–") + esc(s.b) + "</b> " + (up ? "comes back up: both routers send each other what they advertise." : "<span class='rt-news'>goes down</span>: both routers remove the routes learned from the other.");
      r.evals.forEach(function (ev) { h += "<br><b>" + esc(ev.router) + "</b>: " + decisionHtml(ev) + sendsHtml(ev); });
      log(h);
      r.msgs.forEach(startFlight);
      refresh();
    }
    function changeCost(cost) {
      var l = net.links[selLink], before = JSON.stringify(sim.igp), prev = sim.igp, r = setIgpCost(sim, l.a, l.b, cost);
      if (!r) { panelL.querySelector(".rt-lerr").textContent = "The cost is already " + cost + "."; return; }
      igpChg = {};
      net.routers.forEach(function (x) { Object.keys(sim.igp[x]).forEach(function (d) { var a = prev[x][d], b = sim.igp[x][d]; if (!a || a.cost !== b.cost || a.nexts.join() !== b.nexts.join()) igpChg[x + d] = true; }); });
      var h = "IGP link <b>" + esc(l.a) + "–" + esc(l.b) + "</b>: cost " + r.old + " → " + cost + ". The IGP routing tables are recomputed (hot-potato: the IGP cost to each BGP next hop changes).";
      var chg = r.evals.filter(function (ev) { return ev.changed; });
      h += chg.length ? chg.map(function (ev) { return "<br><b>" + esc(ev.router) + "</b>: " + decisionHtml(ev) + sendsHtml(ev); }).join("") : " No router changes its best route.";
      log(h);
      panelL.querySelector(".rt-lerr").textContent = "";
      r.msgs.forEach(startFlight);
      refresh();
    }
    function changeLink(up) {
      var l = net.links[selLink], prev = sim.igp, r = setLinkUp(sim, l.a, l.b, up);
      if (!r) return;
      igpChg = {};
      net.routers.forEach(function (x) { var all = {}; Object.keys(prev[x]).concat(Object.keys(sim.igp[x])).forEach(function (d) { all[d] = 1; }); Object.keys(all).forEach(function (d) { var a = prev[x][d], b = sim.igp[x][d]; if (!a !== !b || (a && (a.cost !== b.cost || a.nexts.join() !== b.nexts.join()))) igpChg[x + d] = true; }); });
      var h = "IGP link <b>" + esc(l.a) + "–" + esc(l.b) + "</b> " + (up ? "is repaired" : "<span class='rt-news'>fails</span>") + ". The IGP routing tables are recomputed (a destination that is no longer reachable disappears from the table).";
      r.cut.forEach(function (s) { h += "<br>The routers " + esc(s.a) + " and " + esc(s.b) + " can no longer reach each other: their iBGP session <span class='rt-news'>goes down</span> and the routes learned over it are removed."; });
      r.restored.forEach(function (s) { h += "<br>" + esc(s.a) + " and " + esc(s.b) + " reach each other again: their iBGP session comes back up and they exchange their routes."; });
      var chg = r.evals.filter(function (ev) { return ev.changed; });
      h += chg.length ? chg.map(function (ev) { return "<br><b>" + esc(ev.router) + "</b>: " + decisionHtml(ev) + sendsHtml(ev); }).join("") : " No router changes its best route.";
      log(h);
      r.msgs.forEach(startFlight);
      refresh();
    }
    function activate(g) {
      if (g.getAttribute("data-r")) { doInject(g.getAttribute("data-r")); return; }
      if (g.getAttribute("data-s") !== null) { var i = parseInt(g.getAttribute("data-s"), 10); selSess = selSess === i ? null : i; selLink = null; drawGraph(); return; }
      var j = parseInt(g.getAttribute("data-l"), 10);
      selLink = selLink === j ? null : j; selSess = null;
      if (selLink !== null) panelL.querySelector(".rt-lcost").value = net.links[j].cost;
      panelL.querySelector(".rt-lerr").textContent = "";
      drawGraph();
    }
    function target(e) {
      var g = e.target; while (g && g !== netDiv && !(g.getAttribute && (g.getAttribute("data-r") || g.getAttribute("data-s") !== null || g.getAttribute("data-l") !== null))) g = g.parentNode;
      return g && g !== netDiv ? g : null;
    }
    netDiv.addEventListener("click", function (e) { var g = target(e); if (g) activate(g); });
    netDiv.addEventListener("keydown", function (e) {
      if (e.key !== "Enter" && e.key !== " ") return;
      var g = target(e); if (g) { e.preventDefault(); activate(g); }
    });
    panelL.querySelector(".rt-lset").addEventListener("click", function () {
      var v = parseFloat(panelL.querySelector(".rt-lcost").value);
      if (!(v >= 1 && v <= 15) || v !== Math.floor(v)) { panelL.querySelector(".rt-lerr").textContent = "The cost must be a whole number from 1 to 15."; return; }
      changeCost(v);
    });
    panelL.querySelector(".rt-lfail").addEventListener("click", function () { changeLink(false); });
    panelL.querySelector(".rt-lrestore").addEventListener("click", function () { changeLink(true); });
    panelL.querySelector(".rt-lclose").addEventListener("click", function () { selLink = null; drawGraph(); });
    panelS.querySelector(".rt-lfail").addEventListener("click", function () { changeSession(false); });
    panelS.querySelector(".rt-lrestore").addEventListener("click", function () { changeSession(true); });
    panelS.querySelector(".rt-lclose").addEventListener("click", function () { selSess = null; drawGraph(); });
    bAll.addEventListener("click", function () { if (sim) Object.keys(sim.ext).sort().forEach(function (r) { if (!sim.ext[r].on) doInject(r); }); });
    bRun.addEventListener("click", function () {
      if (!sim) return;
      var pending = flights.map(function (f) { return f.msg; }).concat(queue);
      epoch++; flights = []; queue = []; flightG.innerHTML = ""; igpChg = {};
      var r = run(sim, pending, 3000), changes = 0;
      r.steps.forEach(function (s) { if (!s.ev.dropped && s.ev.changed) changes++; });
      log(r.converged ? "Delivered <b>" + r.count + "</b> message" + (r.count === 1 ? "" : "s") + " (" + changes + " best route change" + (changes === 1 ? "" : "s") + "): <span class='rt-up'>stable</span>, no message left."
        : "<span class='rt-news'>Stopped after " + r.count + " messages: the routing does not converge (it oscillates).</span>");
      refresh();
    });
    bSess.addEventListener("click", function () {   // only the drawing: the sessions stay up and keep working
      var hide = !netDiv.classList.contains("ib-hidesess");
      netDiv.classList.toggle("ib-hidesess", hide);
      bSess.textContent = hide ? "Show the iBGP sessions" : "Hide the iBGP sessions";
      if (hide && selSess !== null) { selSess = null; drawGraph(); }
    });
    bPaths.addEventListener("click", function () {
      showPaths = !showPaths; pathsDiv.style.display = showPaths ? "" : "none";
      bPaths.textContent = showPaths ? "Hide the paths" : "Show the paths to the destination";
      updatePaths();
    });
    function pickRow(e) {
      var tr = e.target; while (tr && tr !== pathsDiv && !(tr.getAttribute && tr.getAttribute("data-src"))) tr = tr.parentNode;
      if (tr && tr !== pathsDiv) { selSrc = selSrc === tr.getAttribute("data-src") ? null : tr.getAttribute("data-src"); updatePaths(); }
    }
    pathsDiv.addEventListener("click", pickRow);
    pathsDiv.addEventListener("keydown", function (e) { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pickRow(e); } });
    bReset.addEventListener("click", reset);
    reset();
  }

  ProtoDemo.protocols.ibgp = mountIBGP;
  ProtoDemo.ibgp.tablesHtml = tablesHtml; ProtoDemo.ibgp.svgOf = svgOf;

  function autoMount() {
    var nodes = document.querySelectorAll(".protocol-demo[data-protocol]");
    Array.prototype.forEach.call(nodes, function (el) {
      if (el.getAttribute("data-protocol") === "ibgp" && !el.getAttribute("data-mounted")) { el.setAttribute("data-mounted", "1"); mountIBGP(el); }
    });
  }
  if (typeof document !== "undefined") {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", autoMount);
    else autoMount();
  }
})(typeof window !== "undefined" ? window : this);

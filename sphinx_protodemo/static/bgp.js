/*
 * BGP demo ("bgp"): one router per autonomous system (AS), the business relationships of RFC 9234
 * (provider-customer and peer = "shared-cost"), the BGP decision process, and the OTC ("Only To Customer")
 * attribute of RFC 9234 that prevents route leaks.
 *
 *   <div class="protocol-demo" data-protocol="bgp" data-links="A=B, A>C, B>D, C>E"></div>
 *   <script src="routing.js"></script><script src="bgp.js"></script>
 *
 * Links: "A>B" = A is the provider of B (B pays A); "A=B" = shared-cost (peer) link. Needs routing.js (loaded first)
 * for the drawing styles. The protocol logic is made of plain functions (parseTopology, makeSim, decide, originate,
 * deliver, setLink, run, ...) that do not touch the page, so that it can be tested outside a browser.
 */
(function (global) {
  "use strict";

  var ProtoDemo = global.ProtoDemo || (global.ProtoDemo = { protocols: {} });
  var base = ProtoDemo.routing || {};

  var DEFAULT_LINKS = "A=B, A>C, B>D, C=D, C>E, D>F, C>G, D>G";
  var DEFAULT_POSITIONS = "A:200,50; B:500,50; C:110,170; D:590,170; E:60,300; F:640,300; G:350,290";
  var LOCAL_PREF = { customer: 300, peer: 200, provider: 100 };   // what an AS prefers: routes from customers, then peers, then providers
  var RADIUS = 22;
  var uid = 0;

  function esc(s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;"); }

  // -------------------------------------------------------------------- topology

  /** "A=B, A>C" (A>C: A is the provider of C; A=B: shared-cost) + optional "A:70,180; ..." -> {routers, links:[{a,b,rel,up}], pos, errors}; rel "pc": a is the provider of b, "pp": peers */
  function parseTopology(linksText, posText) {
    var links = [], routers = [], errors = [], seen = {};
    String(linksText).split(/[,;\n]+/).forEach(function (item) {
      item = item.trim(); if (!item) return;
      var m = /^([A-Za-z0-9]+)\s*([>=])\s*([A-Za-z0-9]+)$/.exec(item);
      if (!m) { errors.push("Links: expected 'A>B' (A is the provider of B) or 'A=B' (shared-cost), got '" + item + "'"); return; }
      var a = m[1], b = m[3];
      if (a === b) { errors.push("Links: " + item + " connects an AS to itself"); return; }
      var key = a < b ? a + "-" + b : b + "-" + a;
      if (seen[key]) { errors.push("Links: " + key + " appears twice"); return; }
      seen[key] = 1;
      [a, b].forEach(function (r) { if (routers.indexOf(r) < 0) routers.push(r); });
      links.push({ a: a, b: b, rel: m[2] === ">" ? "pc" : "pp", up: true });
    });
    if (!links.length && !errors.length) errors.push("Links: give at least one link");
    if (routers.length > 8) errors.push("At most 8 ASes");
    routers.sort();
    var pos = {};
    if (links.length && base.parseTopology) {   // the layout code of routing.js
      var lay = base.parseTopology(links.map(function (l) { return l.a + "-" + l.b; }).join(","), posText);
      pos = lay.pos;
      lay.errors.forEach(function (e) { if (/^Positions/.test(e)) errors.push(e); });
    }
    return { routers: routers, links: links, pos: pos, errors: errors };
  }

  function findLink(net, a, b) {
    for (var i = 0; i < net.links.length; i++) {
      var l = net.links[i];
      if ((l.a === a && l.b === b) || (l.a === b && l.b === a)) return l;
    }
    return null;
  }
  /** what y is for x: "customer", "provider" or "peer" (null: no link) */
  function roleOf(net, x, y) {
    var l = findLink(net, x, y);
    if (!l) return null;
    if (l.rel === "pp") return "peer";
    return l.a === x ? "customer" : "provider";
  }
  /** the neighbours of x over links that are up */
  function neighbours(net, x) {
    var out = [];
    net.links.forEach(function (l) {
      if (!l.up) return;
      if (l.a === x) out.push(l.b); else if (l.b === x) out.push(l.a);
    });
    return out.sort();
  }

  /** "A:10.1.0.0/16, B:10.2.0.0/16" -> [{as, prefix}]; default: one prefix per AS, 10.<i>.0.0/16 */
  function parsePrefixes(text, routers) {
    var out = [], errors = [];
    String(text || "").split(/[,;\n]+/).forEach(function (item) {
      item = item.trim(); if (!item) return;
      var m = /^([A-Za-z0-9]+)\s*:\s*([0-9.]+\/\d+)$/.exec(item);
      if (!m) { errors.push("Prefixes: expected 'A:10.1.0.0/16', got '" + item + "'"); return; }
      if (routers.indexOf(m[1]) < 0) { errors.push("Prefixes: unknown AS " + m[1]); return; }
      out.push({ as: m[1], prefix: m[2] });
    });
    if (!out.length && !errors.length) routers.forEach(function (r, i) { out.push({ as: r, prefix: "10." + (i + 1) + ".0.0/16" }); });
    return { prefixes: out, errors: errors };
  }

  // ------------------------------------------------------------ decision process

  function ridCompare(x, y) {
    var nx = /^\d+(\.\d+)*$/.test(x), ny = /^\d+(\.\d+)*$/.test(y);
    if (nx && ny) {   // numbers or dotted quads (router IDs): numeric, component by component
      var a = x.split("."), b = y.split(".");
      for (var i = 0; i < Math.max(a.length, b.length); i++) { var d = (+a[i] || 0) - (+b[i] || 0); if (d) return d; }
      return 0;
    }
    return x < y ? -1 : x > y ? 1 : 0;
  }

  var STEPS = [
    { name: "locally originated", short: "local", fn: function (c) { var k = c.filter(function (r) { return r.local; }); return k.length ? k : c; } },
    { name: "highest LOCAL_PREF", short: "LOCAL_PREF", fn: function (c) { var m = Math.max.apply(null, c.map(function (r) { return r.lp; })); return c.filter(function (r) { return r.lp === m; }); } },
    { name: "shortest AS_PATH", short: "AS_PATH", fn: function (c) { var m = Math.min.apply(null, c.map(function (r) { return r.path.length; })); return c.filter(function (r) { return r.path.length === m; }); } },
    { name: "lowest ORIGIN (IGP < EGP < incomplete)", short: "ORIGIN", fn: function (c) { var m = Math.min.apply(null, c.map(function (r) { return r.origin || 0; })); return c.filter(function (r) { return (r.origin || 0) === m; }); } },
    { name: "lowest MED (only compared between routes from the same neighbouring AS)", short: "MED", fn: function (c) {   // RFC 4271: only between routes received from the same neighbouring AS
      var best = {};
      c.forEach(function (r) { var k = r.path[0] || ""; var v = r.med || 0; if (best[k] === undefined || v < best[k]) best[k] = v; });
      return c.filter(function (r) { return (r.med || 0) === best[r.path[0] || ""]; });
    } },
    { name: "eBGP over iBGP", short: "eBGP > iBGP", fn: function (c) { var k = c.filter(function (r) { return !r.ibgp; }); return k.length ? k : c; } },
    { name: "lowest IGP cost to the next hop", short: "IGP cost", fn: function (c) { var m = Math.min.apply(null, c.map(function (r) { return r.igp || 0; })); return c.filter(function (r) { return (r.igp || 0) === m; }); } },
    { name: "lowest router ID (the neighbour with the lowest AS name)", short: "router ID", fn: function (c) {
      var b = c[0]; c.forEach(function (r) { if (ridCompare(String(r.rid), String(b.rid)) < 0) b = r; }); return c.filter(function (r) { return ridCompare(String(r.rid), String(b.rid)) === 0; });
    } },
    { name: "shortest CLUSTER_LIST (RFC 4456)", short: "CLUSTER_LIST", fn: function (c) { var m = Math.min.apply(null, c.map(function (r) { return (r.cluster || []).length; })); return c.filter(function (r) { return (r.cluster || []).length === m; }); } },
    { name: "lowest peer address", short: "peer", fn: function (c) {
      var b = c[0]; c.forEach(function (r) { if (ridCompare(String(r.peer === undefined ? r.rid : r.peer), String(b.peer === undefined ? b.rid : b.peer)) < 0) b = r; }); return [b];
    } }
  ];

  /**
   * the BGP decision process over the eligible routes: {best, steps: [{name, before, kept, dropped}], decidedBy}.
   * A route: {from (neighbour AS, null if local), path, lp, local, origin, med, ibgp, igp, rid, ok}. Only the steps run while
   * several routes remain are listed.
   */
  function decide(routes) {
    var cand = routes.filter(function (r) { return r.ok !== false; }), steps = [], decidedBy = null;
    if (!cand.length) return { best: null, steps: [], decidedBy: null };
    for (var i = 0; i < STEPS.length && cand.length > 1; i++) {
      var next = STEPS[i].fn(cand), dropped = cand.filter(function (r) { return next.indexOf(r) < 0; });
      steps.push({ name: STEPS[i].name, short: STEPS[i].short, before: cand.length, kept: next, dropped: dropped });
      if (dropped.length) decidedBy = STEPS[i].name;
      cand = next;
    }
    return { best: cand[0], steps: steps, decidedBy: decidedBy };
  }

  // -------------------------------------------------------------------- protocol

  /**
   * opts: {lp: {customer, peer, provider}, rfc9234: "all" | "none" | "A, B" (the ASes that implement the OTC attribute),
   *        leakers: "D, E" (ASes that ignore the export rules), prefixes: [{as, prefix}]}
   */
  function makeSim(net, opts) {
    opts = opts || {};
    function list(t) { var o = {}; String(t || "").split(/[,;\s]+/).forEach(function (x) { if (x) o[x] = true; }); return o; }
    var ot = String(opts.rfc9234 === undefined ? "all" : opts.rfc9234).trim(), otcList = list(ot);
    var sim = {
      net: net, lp: { customer: LOCAL_PREF.customer, peer: LOCAL_PREF.peer, provider: LOCAL_PREF.provider },
      leak: list(opts.leakers), rib: {}, out: {}, changed: {}, sent: 0, delivered: 0, nextId: 1,
      prefixes: (opts.prefixes || parsePrefixes("", net.routers).prefixes).map(function (p) { return { as: p.as, prefix: p.prefix, on: false }; })
    };
    if (opts.lp) ["customer", "peer", "provider"].forEach(function (k) { if (opts.lp[k] !== undefined) sim.lp[k] = opts.lp[k]; });
    sim.supports = function (r) { return ot === "all" || (ot !== "none" && ot !== "" && !!otcList[r]); };
    net.routers.forEach(function (r) { sim.rib[r] = {}; sim.out[r] = {}; sim.changed[r] = {}; });
    return sim;
  }

  function entry(sim, r, p) { return sim.rib[r][p] || (sim.rib[r][p] = { inn: {}, best: null }); }
  function routeKey(r) { return r ? (r.local ? "local" : r.from + ":" + r.path.join(" ") + ":" + r.otc) : "none"; }
  function ownPrefix(sim, r, p) { return sim.prefixes.filter(function (x) { return x.as === r && x.prefix === p && x.on; }).length > 0; }

  /** may router r advertise `best` to q? {adv: {path, otc} | null, why} (the RFC 9234 egress rules, or the classic valley-free rule without the OTC attribute) */
  function exportDecision(sim, r, q, best) {
    var role = roleOf(sim.net, r, q), otc = best.otc === undefined ? null : best.otc;
    if (best.from === q) return { adv: null, why: "learned from this neighbour" };
    if (!sim.leak[r]) {
      if (sim.supports(r)) {
        if (otc !== null && (role === "provider" || role === "peer")) return { adv: null, why: "OTC attribute set: not sent to providers and peers (RFC 9234)" };
      } else if (!best.local && roleOf(sim.net, r, best.from) !== "customer" && role !== "customer") {
        return { adv: null, why: "learned from a " + roleOf(sim.net, r, best.from) + ": only advertised to customers" };
      }
    }
    if (sim.supports(r) && otc === null && (role === "customer" || role === "peer")) otc = r;   // RFC 9234 egress: add OTC = own AS
    return { adv: { path: [r].concat(best.path), otc: otc }, why: null };
  }

  /** send what changed in the advertisements of router r for prefix p; returns {msgs, blocked: [{to, why}]} */
  function advertise(sim, r, p) {
    var best = entry(sim, r, p).best, msgs = [], blocked = [], outp = sim.out[r][p] || (sim.out[r][p] = {});
    neighbours(sim.net, r).forEach(function (q) {
      var d = best ? exportDecision(sim, r, q, best) : { adv: null, why: null }, old = outp[q];
      if (best && !d.adv && d.why !== "learned from this neighbour") blocked.push({ to: q, why: d.why });
      if (d.adv) {
        if (!old || JSON.stringify(old) !== JSON.stringify(d.adv)) {
          outp[q] = d.adv;
          msgs.push({ id: sim.nextId++, kind: "update", from: r, to: q, prefix: p, path: d.adv.path, otc: d.adv.otc });
        }
      } else if (old) {
        delete outp[q];
        msgs.push({ id: sim.nextId++, kind: "withdraw", from: r, to: q, prefix: p });
      }
    });
    sim.sent += msgs.length;
    return { msgs: msgs, blocked: blocked };
  }

  /** run the decision process of router r for prefix p; returns {res, changed, old, msgs, blocked} */
  function reevaluate(sim, r, p) {
    var e = entry(sim, r, p), routes = Object.keys(e.inn).sort().map(function (n) { return e.inn[n]; }), old = e.best;
    if (ownPrefix(sim, r, p)) routes.push({ prefix: p, from: null, path: [], otc: null, lp: 0, local: true, origin: 0, med: 0, ibgp: false, igp: 0, rid: r, ok: true });
    var res = decide(routes);
    e.best = res.best;
    var changed = routeKey(old) !== routeKey(res.best);
    if (changed) sim.changed[r][p] = true;
    var adv = advertise(sim, r, p);
    return { res: res, changed: changed, old: old, routes: routes, msgs: adv.msgs, blocked: adv.blocked };
  }

  /** the AS of the prefix starts (or stops, with on = false) to originate it; returns the evaluation or null if nothing changes */
  function setOrigin(sim, as, prefix, on) {
    var o = sim.prefixes.filter(function (x) { return x.as === as && x.prefix === prefix; })[0];
    if (!o || o.on === on) return null;
    sim.changed[as] = {}; o.on = on;
    return reevaluate(sim, as, prefix);
  }

  /** a message arrives: {kind, verdict (accepted | reason it is ineligible), route, ...evaluation} or {dropped: true} if the session is down */
  function deliver(sim, msg) {
    var to = msg.to, p = msg.prefix, l = findLink(sim.net, msg.from, to);
    if (!l || !l.up) return { dropped: true };
    sim.delivered++; sim.changed[to] = {};
    var e = entry(sim, to, p), verdict = "accepted", route = null;
    if (msg.kind === "withdraw") {
      if (!e.inn[msg.from]) verdict = "nothing to withdraw"; else { route = e.inn[msg.from]; delete e.inn[msg.from]; }
    } else {
      var role = roleOf(sim.net, to, msg.from), otc = msg.otc === undefined ? null : msg.otc, ok = true, why = "", note = "";
      if (msg.path.indexOf(to) >= 0) { ok = false; why = "AS_PATH contains " + to + " (loop)"; }
      if (sim.supports(to)) {
        if (role === "customer" && otc !== null) { if (ok) why = "OTC attribute received from a customer: route leak (RFC 9234)"; ok = false; }
        else if (role === "peer" && otc !== null && otc !== msg.from) { if (ok) why = "OTC=" + otc + " received from peer " + msg.from + ": route leak (RFC 9234)"; ok = false; }
        else if ((role === "provider" || role === "peer") && otc === null) { otc = msg.from; note = "OTC set to " + msg.from + " (RFC 9234 ingress)"; }
      }
      route = { prefix: p, from: msg.from, path: msg.path.slice(), otc: otc, lp: sim.lp[role], role: role, local: false, origin: 0, med: 0, ibgp: false, igp: 0, rid: msg.from, ok: ok, why: why, note: note };
      e.inn[msg.from] = route;
      if (!ok) verdict = why;
    }
    var ev = reevaluate(sim, to, p);
    ev.verdict = verdict; ev.route = route;
    return ev;
  }

  /** a session goes down (up = false) or comes back; returns {a, b, msgs, evals} or null */
  function setLink(sim, a, b, up) {
    var l = findLink(sim.net, a, b);
    if (!l || l.up === up) return null;
    l.up = up;
    var msgs = [], evals = [];
    [[a, b], [b, a]].forEach(function (xy) {
      var x = xy[0], y = xy[1];
      sim.changed[x] = {};
      var ps = Object.keys(sim.rib[x]);
      if (!up) {
        ps.forEach(function (p) {
          if (sim.out[x][p]) delete sim.out[x][p][y];
          var e = sim.rib[x][p];
          if (e.inn[y]) { delete e.inn[y]; var ev = reevaluate(sim, x, p); ev.prefix = p; ev.router = x; evals.push(ev); msgs = msgs.concat(ev.msgs); }
        });
      } else {
        ps.forEach(function (p) { var ad = advertise(sim, x, p); msgs = msgs.concat(ad.msgs); });
      }
    });
    return { a: a, b: b, up: up, msgs: msgs, evals: evals };
  }

  /** deliver messages and what they trigger (first in, first out); returns {count, converged, steps: [{msg, ev}]} */
  function run(sim, msgs, max) {
    var queue = msgs.slice(), steps = [], limit = max || 5000;
    while (queue.length && steps.length < limit) {
      var m = queue.shift(), ev = deliver(sim, m);
      steps.push({ msg: m, ev: ev });
      if (!ev.dropped) queue = queue.concat(ev.msgs);
    }
    return { count: steps.length, converged: queue.length === 0, steps: steps };
  }

  /** every AS originates its prefix(es), one after the other, everything is delivered; returns the run result */
  function announceAll(sim, max) {
    var total = { count: 0, converged: true, steps: [] };
    sim.prefixes.forEach(function (o) {
      var ev = setOrigin(sim, o.as, o.prefix, true);
      if (!ev) return;
      var r = run(sim, ev.msgs, max);
      total.count += r.count; total.converged = total.converged && r.converged; total.steps = total.steps.concat(r.steps);
    });
    return total;
  }

  /** the best route of router r for prefix p, or null */
  function bestRoute(sim, r, p) { var e = sim.rib[r][p]; return e ? e.best : null; }
  /** the AS path from r to the origin of p when following the best routes hop by hop: {path, status: "ok" | "noroute" | "blackhole" | "loop"} */
  function forwardPath(sim, r, p) {
    var path = [r], x = r, seen = {};
    seen[r] = true;
    for (var i = 0; i <= sim.net.routers.length; i++) {
      var b = bestRoute(sim, x, p);
      if (!b) return { path: path, status: x === r ? "noroute" : "blackhole" };
      if (b.local) return { path: path, status: "ok" };
      x = b.from; path.push(x);
      if (seen[x]) return { path: path, status: "loop" };
      seen[x] = true;
    }
    return { path: path, status: "loop" };
  }

  ProtoDemo.bgp = {
    DEFAULT_LINKS: DEFAULT_LINKS, DEFAULT_POSITIONS: DEFAULT_POSITIONS, LOCAL_PREF: LOCAL_PREF, STEPS: STEPS,
    parseTopology: parseTopology, parsePrefixes: parsePrefixes, findLink: findLink, roleOf: roleOf, neighbours: neighbours,
    decide: decide, makeSim: makeSim, exportDecision: exportDecision, setOrigin: setOrigin, deliver: deliver, setLink: setLink,
    run: run, announceAll: announceAll, bestRoute: bestRoute, forwardPath: forwardPath, reevaluate: reevaluate
  };
  
  // ------------------------------------------------------------------------ UI

  var CSS = [
    ".bgp-sc .rt-vis{stroke-dasharray:10 6}.rt-link.rt-down .rt-vis{stroke-dasharray:3 6}",
    ".bgp-mk{fill:var(--rt-link)}.bgp-arrowhead{fill:var(--rt-msg)}",
    ".bgp-leak .rt-circ{stroke:var(--rt-news);stroke-dasharray:5 3}",
    ".bgp-pfx{font-size:10px;font-family:ui-monospace,Menlo,Consolas,monospace}",
    ".bgp-arrow{stroke:var(--rt-msg);stroke-width:4;fill:none}",
    ".bgp-cards{grid-template-columns:repeat(auto-fit,minmax(290px,1fr))!important}",
    ".bgp-t td.bgp-mark{font-weight:700;color:var(--rt-up);width:1em}.bgp-t tr.bgp-bad td{color:var(--rt-news);font-style:italic}",
    ".bgp-t td.bgp-pfx2{font-family:ui-monospace,Menlo,Consolas,monospace;white-space:nowrap}",
    ".bgp-pick{display:flex;gap:.5em;align-items:center;font-size:.9em;margin:.3em 0;flex-wrap:wrap}.bgp-pick select{font:inherit;padding:.15em .3em}",
    ".bgp-steps{margin:.2em 0 .2em 1em;padding:0;font-size:.95em}"
  ].join("\n");
  function injectCss() {
    if (base.injectCss) base.injectCss();
    if (typeof document === "undefined" || document.getElementById("bgp-css")) return;
    var st = document.createElement("style"); st.id = "bgp-css"; st.textContent = CSS; document.head.appendChild(st);
  }

  function svgOf(net, sim, id) {
    var o = ['<svg class="rt-svg" viewBox="0 0 700 360" width="100%" style="max-width:720px" xmlns="http://www.w3.org/2000/svg">',
      '<defs><marker id="bgp-m-' + id + '" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto"><path class="bgp-mk" d="M0,0 L10,5 L0,10 z"/></marker>' +
      '<marker id="bgp-a-' + id + '" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path class="bgp-arrowhead" d="M0,0 L10,5 L0,10 z"/></marker></defs>'];
    net.links.forEach(function (l, i) {
      var p = net.pos[l.a], q = net.pos[l.b], x1 = p.x, y1 = p.y, x2 = q.x, y2 = q.y, mk = "";
      if (l.rel === "pc") {   // arrow from the customer (b) to its provider (a): the customer pays
        var dx = p.x - q.x, dy = p.y - q.y, len = Math.sqrt(dx * dx + dy * dy) || 1;
        x1 = q.x + dx / len * RADIUS; y1 = q.y + dy / len * RADIUS; x2 = p.x - dx / len * (RADIUS + 4); y2 = p.y - dy / len * (RADIUS + 4);
        mk = ' marker-end="url(#bgp-m-' + id + ')"';
      }
      o.push('<g class="rt-link' + (l.rel === "pp" ? " bgp-sc" : "") + (l.up ? "" : " rt-down") + '" data-l="' + i + '" data-e="' + (l.a < l.b ? l.a + "-" + l.b : l.b + "-" + l.a) + '" tabindex="0" role="button" aria-label="' +
        (l.rel === "pc" ? esc(l.a) + " is the provider of " + esc(l.b) : esc(l.a) + " and " + esc(l.b) + " are peers") + ': click to fail or restore the link">' +
        '<line class="rt-hit" x1="' + p.x + '" y1="' + p.y + '" x2="' + q.x + '" y2="' + q.y + '"/>' +
        '<line class="rt-vis" x1="' + x1 + '" y1="' + y1 + '" x2="' + x2 + '" y2="' + y2 + '"' + mk + "/></g>");
    });
    o.push('<g id="bgp-arrows-' + id + '" style="pointer-events:none"></g>');
    net.routers.forEach(function (r) {
      var p = net.pos[r];
      o.push('<g class="rt-node' + (sim.leak[r] ? " bgp-leak" : "") + '" data-r="' + esc(r) + '" tabindex="0" role="button" aria-label="AS ' + esc(r) + ': announce or withdraw its prefix">' +
        '<circle class="rt-circ" cx="' + p.x + '" cy="' + p.y + '" r="' + RADIUS + '"/>' +
        '<text class="rt-name" x="' + p.x + '" y="' + (p.y + 6) + '" text-anchor="middle">' + esc(r) + "</text>" +
        '<text class="bgp-pfx" x="' + p.x + '" y="' + (p.y + RADIUS + 14) + '" text-anchor="middle"></text></g>');
    });
    o.push('<g id="rt-flights-' + id + '" style="pointer-events:none"></g></svg>');
    return o.join("");
  }

  function viaText(r) { return r.local ? "local" : "via " + esc(r.from) + " (" + esc(r.path.join(" ")) + ")"; }

  function tablesHtml(sim) {
    var o = ['<div class="rt-tables bgp-cards">'];
    sim.net.routers.forEach(function (r) {
      o.push('<div class="rt-card" data-r="' + esc(r) + '"><h4>AS ' + esc(r) + (sim.leak[r] ? ' <span class="rt-news" title="ignores the export rules">(leaker)</span>' : "") +
        (sim.supports(r) ? "" : ' <span class="rt-small" title="does not implement RFC 9234">(no OTC)</span>') + "</h4><table class='rt-t bgp-t'><tr><th></th><th>prefix</th><th>AS_PATH</th><th>from</th><th>pref</th><th>OTC</th></tr>");
      var any = false;
      sim.prefixes.forEach(function (o2) {
        var p = o2.prefix, e = sim.rib[r][p], rows = [];
        if (ownPrefix(sim, r, p)) rows.push({ local: true });
        if (e) Object.keys(e.inn).sort().forEach(function (n) { rows.push(e.inn[n]); });
        rows.sort(function (x, y) { return (e && e.best === y ? 1 : 0) - (e && e.best === x ? 1 : 0); });
        rows.forEach(function (rw, k) {
          any = true;
          var isBest = e && e.best && ((rw.local && e.best.local) || (!rw.local && e.best === rw));
          if (rw.local) o.push("<tr" + (sim.changed[r][p] ? " class='rt-chg'" : "") + "><td class='bgp-mark'>&gt;</td><td class='bgp-pfx2'>" + esc(p) + "</td><td>(local)</td><td>–</td><td>–</td><td>–</td></tr>");
          else o.push("<tr class='" + (rw.ok ? "" : "bgp-bad ") + (isBest && sim.changed[r][p] ? "rt-chg" : "") + "'" + (rw.ok ? "" : " title='" + esc(rw.why) + "'") + "><td class='bgp-mark'>" + (isBest ? "&gt;" : rw.ok ? "" : "✗") +
            "</td><td class='bgp-pfx2'>" + (k === 0 || true ? esc(p) : "") + "</td><td>" + esc(rw.path.join(" ")) + "</td><td>" + esc(rw.from) + " <span class='rt-small'>(" + esc(rw.role) + ")</span></td><td>" + rw.lp + "</td><td>" + (rw.otc === null ? "" : esc(rw.otc)) + "</td></tr>");
        });
      });
      if (!any) o.push("<tr class='rt-empty'><td colspan='6'>no route</td></tr>");
      o.push("</table></div>");
    });
    o.push("</div>");
    return o.join("");
  }

  var FIELDS = [
    { key: "links", label: "Links: A>B (A is the provider of B), A=B (shared-cost); up to 8 ASes", attr: "links", def: DEFAULT_LINKS, text: 1, wide: 1 },
    { key: "positions", label: "Positions (optional): A:x,y; B:x,y; … in a 700 × 360 area", attr: "positions", def: null, text: 1, wide: 1 },
    { key: "prefixes", label: "Prefixes (optional): A:10.1.0.0/16, … (default: one per AS)", attr: "prefixes", def: "", text: 1, wide: 1 },
    { key: "delay", label: "Transmission time of a message (ms, 0 = instant)", attr: "delay", def: 700, min: 0, max: 5000, step: 50 },
    { key: "rfc9234", label: "ASes implementing RFC 9234 (OTC): all, none or a list", attr: "rfc9234", def: "all", text: 1 },
    { key: "leakers", label: "ASes that ignore the export rules (leakers)", attr: "leakers", def: "", text: 1 },
    { key: "lpcustomer", label: "LOCAL_PREF of routes from customers", attr: "lpcustomer", def: LOCAL_PREF.customer, min: 0, max: 1000, step: 10 },
    { key: "lppeer", label: "… from shared-cost peers", attr: "lppeer", def: LOCAL_PREF.peer, min: 0, max: 1000, step: 10 },
    { key: "lpprovider", label: "… from providers", attr: "lpprovider", def: LOCAL_PREF.provider, min: 0, max: 1000, step: 10 }
  ];

  function mountBGP(el, opts) {
    if (!base.injectCss) { el.textContent = "The BGP demo needs routing.js (load it before bgp.js)."; return; }
    injectCss();
    opts = opts || {};
    var id = ++uid, vals = {}, inputs = {};
    FIELDS.forEach(function (f) {
      var v = opts[f.key];
      if (v === undefined) { var a = el.getAttribute("data-" + f.attr); if (a !== null) v = f.text ? a : parseFloat(a); }
      vals[f.key] = v === undefined ? f.def : v;
    });
    if (vals.positions === null) vals.positions = vals.links === DEFAULT_LINKS ? DEFAULT_POSITIONS : "";
    el.innerHTML = "";
    el.classList.add("rt");
    var controls = document.createElement("div"); controls.className = "rt-controls";
    FIELDS.forEach(function (f) {
      var lab = document.createElement("label"); lab.textContent = f.label;
      if (f.wide) lab.className = "rt-wide";
      var inp = document.createElement("input");
      if (f.text) inp.type = "text"; else { inp.type = "number"; inp.min = f.min; inp.max = f.max; inp.step = f.step; }
      inp.value = vals[f.key] === null ? "" : vals[f.key];
      lab.appendChild(inp); controls.appendChild(lab); inputs[f.key] = inp;
      inp.addEventListener("change", reset);
    });
    var buttons = document.createElement("div"); buttons.className = "rt-buttons";
    var bAll = document.createElement("button"), bRun = document.createElement("button"), bReset = document.createElement("button");
    bAll.textContent = "Every AS announces its prefix"; bRun.textContent = "Deliver everything (until stable)"; bReset.textContent = "Reset";
    buttons.appendChild(bAll); buttons.appendChild(bRun); buttons.appendChild(bReset);
    var pick = document.createElement("div"); pick.className = "bgp-pick";
    var sel = document.createElement("select"); sel.setAttribute("aria-label", "prefix whose best routes are drawn");
    var pl = document.createElement("span"); pl.textContent = "Draw the best routes towards";
    pick.appendChild(pl); pick.appendChild(sel);
    var hint = document.createElement("div"); hint.className = "rt-small";
    hint.innerHTML = "One router per AS. <b>Click an AS</b> to make it announce its prefix (click again to withdraw it). An arrow (→) points from a customer to its provider: the customer pays; a <b>dashed</b> link is <b>shared-cost</b> (peering). " +
      "Each AS applies the <b>BGP decision process</b> (shown in the log) with LOCAL_PREF set by the relationship (customers, then peers, then providers) and the <b>RFC 9234</b> rules: the OTC (Only To Customer) attribute is set on routes learned from providers and peers, and such routes are never advertised to providers and peers. " +
      "<b>Click a link</b> to fail or restore it. An AS in the <i>leakers</i> list ignores the export rules: see whether the OTC attribute stops the leak.";
    var err = document.createElement("div"); err.className = "rt-err";
    var netDiv = document.createElement("div"), status = document.createElement("div"); status.className = "rt-status";
    var panel = document.createElement("div"); panel.className = "rt-linkedit";
    panel.innerHTML = '<span class="rt-ltitle"></span> <button type="button" class="rt-lfail">Fail the link</button> <button type="button" class="rt-lrestore">Restore the link</button> <button type="button" class="rt-lclose">Close</button>';
    var tablesDiv = document.createElement("div"), logDiv = document.createElement("div"); logDiv.className = "rt-log";
    [controls, hint, buttons, pick, err, netDiv, panel, status, tablesDiv, logDiv].forEach(function (x) { el.appendChild(x); });

    var net = null, sim = null, flights = [], raf = null, flightG = null, epoch = 0, queue = [], draining = false, selLink = null;

    function log(html) {
      var d = document.createElement("div"); d.className = "rt-entry"; d.innerHTML = html;
      logDiv.appendChild(d); logDiv.scrollTop = logDiv.scrollHeight;
    }
    function fillSelect() {
      var keep = sel.value; sel.innerHTML = "";
      var o0 = document.createElement("option"); o0.value = ""; o0.textContent = "– nothing –"; sel.appendChild(o0);
      sim.prefixes.forEach(function (p) { var o = document.createElement("option"); o.value = p.prefix; o.textContent = p.prefix + " (AS " + p.as + ")"; sel.appendChild(o); });
      sel.value = keep;
      if (sel.value !== keep) sel.value = "";
    }
    function drawGraph() {
      Array.prototype.forEach.call(netDiv.querySelectorAll(".rt-link"), function (g) {
        var i = parseInt(g.getAttribute("data-l"), 10);
        g.classList.toggle("rt-down", !net.links[i].up); g.classList.toggle("rt-sel", i === selLink);
      });
      panel.classList.toggle("rt-open", selLink !== null);
      if (selLink !== null) {
        var l = net.links[selLink];
        panel.querySelector(".rt-ltitle").innerHTML = "<b>Link " + esc(l.a) + (l.rel === "pc" ? " &gt; " : " = ") + esc(l.b) + "</b> (" + (l.rel === "pc" ? esc(l.a) + " is the provider of " + esc(l.b) : "shared-cost") + "): " + (l.up ? "up" : "<span class='rt-news'>failed</span>") + ".";
        panel.querySelector(".rt-lfail").disabled = !l.up; panel.querySelector(".rt-lrestore").disabled = l.up;
      }
      net.routers.forEach(function (r) {
        var g = netDiv.querySelector('.rt-node[data-r="' + r + '"]'), t = g.querySelector(".bgp-pfx");
        var on = sim.prefixes.filter(function (x) { return x.as === r && x.on; }).map(function (x) { return x.prefix; });
        t.textContent = on.join(" "); g.classList.remove("rt-end");
      });
      var arrows = netDiv.querySelector("#bgp-arrows-" + id); arrows.innerHTML = "";
      var p = sel.value;
      if (p) {
        var o = sim.prefixes.filter(function (x) { return x.prefix === p; })[0], oNode = o && netDiv.querySelector('.rt-node[data-r="' + o.as + '"]');
        if (oNode) oNode.classList.add("rt-end");
        net.routers.forEach(function (r) {
          var b = bestRoute(sim, r, p);
          if (!b || b.local) return;
          var a = net.pos[r], q = net.pos[b.from], dx = q.x - a.x, dy = q.y - a.y, len = Math.sqrt(dx * dx + dy * dy) || 1, ox = -dy / len * 7, oy = dx / len * 7;
          var x1 = a.x + dx / len * (RADIUS + 4) + ox, y1 = a.y + dy / len * (RADIUS + 4) + oy, x2 = a.x + dx / len * (len * 0.55) + ox, y2 = a.y + dy / len * (len * 0.55) + oy;
          arrows.insertAdjacentHTML("beforeend", '<line class="bgp-arrow" x1="' + x1 + '" y1="' + y1 + '" x2="' + x2 + '" y2="' + y2 + '" marker-end="url(#bgp-a-' + id + ')"/>');
        });
      }
    }
    function refresh() {
      fillSelect(); drawGraph();
      tablesDiv.innerHTML = tablesHtml(sim);
      var on = sim.prefixes.filter(function (x) { return x.on; }), moving = flights.length;
      status.innerHTML = (on.length ? on.map(function (o) {
        var n = net.routers.filter(function (r) { return bestRoute(sim, r, o.prefix); }).length;
        return "<span class='rt-vec'>" + esc(o.prefix) + "</span> (AS " + esc(o.as) + "): " + (n === net.routers.length ? "<span class='rt-ok'>all " + n + " ASes have a route</span>" : n + " of " + net.routers.length + " ASes have a route");
      }).join("; ") + ". " : "No AS announces a prefix yet. ") + "Messages sent: " + sim.sent + (moving ? ", in transit: " + moving : "") + ".";
    }
    function reset() {
      epoch++; flights = []; queue = []; if (raf) cancelAnimationFrame(raf); raf = null;
      var n = parseTopology(inputs.links.value, inputs.positions.value);
      var pf = n.errors.length ? { prefixes: [], errors: [] } : parsePrefixes(inputs.prefixes.value, n.routers);
      if (n.errors.length || pf.errors.length) { err.textContent = n.errors.concat(pf.errors).join("\n"); return; }
      err.textContent = "";
      net = n; selLink = null;
      sim = makeSim(net, { rfc9234: inputs.rfc9234.value, leakers: inputs.leakers.value, prefixes: pf.prefixes,
        lp: { customer: +inputs.lpcustomer.value, peer: +inputs.lppeer.value, provider: +inputs.lpprovider.value } });
      netDiv.innerHTML = svgOf(net, sim, id);
      flightG = netDiv.querySelector("#rt-flights-" + id);
      logDiv.innerHTML = ""; sel.innerHTML = "";
      refresh();
    }

    // ---- explanations
    function roleText(r, y) { var role = roleOf(net, r, y); return "AS " + esc(y) + " is a " + (role === "peer" ? "shared-cost peer" : role) + " of AS " + esc(r); }
    function decisionHtml(ev) {
      var res = ev.res, n = ev.routes.filter(function (r) { return r.ok !== false; }).length;
      if (!res.best) return n ? "" : "No route left for this prefix.";
      var h = "Decision process over <b>" + n + "</b> candidate route" + (n > 1 ? "s" : "") + ": ";
      if (n === 1) h += "only one, " + viaText(res.best) + ".";
      else {
        h += "<ul class='bgp-steps'>" + res.steps.filter(function (s) { return s.dropped.length; }).map(function (s) {
          return "<li>" + esc(s.name) + ": keeps " + s.kept.map(viaText).join(", ") + (s.kept.length === 1 ? " → <b>decided</b>" : "") + "</li>";
        }).join("") + "</ul>";
      }
      return h + (ev.changed ? "<b>New best route</b>: " + viaText(res.best) + (ev.old ? " (was " + viaText(ev.old) + ")" : "") + "." : "Best route unchanged (" + viaText(res.best) + ").");
    }
    function sendsHtml(r, ev) {
      var h = "";
      if (ev.msgs.length) h += " Sends " + ["update", "withdraw"].map(function (k) {
        var to = ev.msgs.filter(function (m) { return m.kind === k; }).map(function (m) { return esc(m.to); });
        return to.length ? k.toUpperCase() + " to " + to.join(", ") : "";
      }).filter(Boolean).join("; ") + ".";
      else h += " Nothing to send.";
      if (ev.blocked.length) h += " <span class='rt-small'>Not advertised to " + ev.blocked.map(function (b) { return esc(b.to) + " (" + esc(b.why) + ")"; }).join(", ") + ".</span>";
      return h;
    }

    // ---- sending, with animated messages
    function startFlight(msg) {
      var delay = Math.max(0, parseFloat(inputs.delay.value) || 0);
      if (delay === 0) {
        queue.push(msg);
        if (!draining) { draining = true; while (queue.length) receive(queue.shift()); draining = false; }
        return;
      }
      var p = net.pos[msg.from], q = net.pos[msg.to], dx = q.x - p.x, dy = q.y - p.y, len = Math.sqrt(dx * dx + dy * dy) || 1;
      var ox = -dy / len * 12, oy = dx / len * 12;
      var g = document.createElementNS("http://www.w3.org/2000/svg", "g"); g.setAttribute("class", "rt-chip");
      var rows = msg.kind === "withdraw" ? ["WITHDRAW", msg.prefix] : ["UPDATE " + msg.prefix, "path " + msg.path.join(" ") + (msg.otc ? "  OTC " + msg.otc : "")];
      var w = Math.max.apply(null, rows.map(function (r) { return r.length; })) * 6.7 + 14, h = rows.length * 14 + 6;
      g.innerHTML = '<rect x="' + (-w / 2) + '" y="' + (-h / 2) + '" width="' + w + '" height="' + h + '" rx="5"/>' +
        rows.map(function (r, i) { return '<text x="0" y="' + (-h / 2 + 14 + i * 14 - 3) + '" text-anchor="middle">' + esc(r) + "</text>"; }).join("");
      flightG.appendChild(g);
      flights.push({ msg: msg, g: g, x1: p.x + ox, y1: p.y + oy, x2: q.x + ox, y2: q.y + oy, t0: performance.now(), dur: delay, epoch: epoch });
      if (!raf) raf = requestAnimationFrame(tick);
    }
    function tick(now) {
      raf = null;
      var done = [];
      flights = flights.filter(function (f) {
        var k = Math.min(1, (now - f.t0) / f.dur);
        f.g.setAttribute("transform", "translate(" + (f.x1 + (f.x2 - f.x1) * k) + "," + (f.y1 + (f.y2 - f.y1) * k) + ")");
        if (k >= 1) { done.push(f); return false; }
        return true;
      });
      done.forEach(function (f) { if (f.epoch === epoch) { if (f.g.parentNode) f.g.parentNode.removeChild(f.g); receive(f.msg); } });
      if (flights.length && !raf) raf = requestAnimationFrame(tick);
    }
    function receive(msg) {
      var ev = deliver(sim, msg), to = esc(msg.to), from = esc(msg.from);
      if (ev.dropped) { log("The " + msg.kind.toUpperCase() + " of <b>" + from + "</b> to <b>" + to + "</b> for <span class='rt-vec'>" + esc(msg.prefix) + "</span> is <span class='rt-news'>lost</span>: the session " + from + "–" + to + " went down while it was in transit."); refresh(); return; }
      var h = "<b>" + to + "</b> receives " + (msg.kind === "withdraw" ? "a WITHDRAW" : "an UPDATE") + " from <b>" + from + "</b> for <span class='rt-vec'>" + esc(msg.prefix) + "</span>" +
        (msg.kind === "update" ? ": AS_PATH <span class='rt-vec'>" + esc(msg.path.join(" ")) + "</span>" + (msg.otc ? ", OTC = " + esc(msg.otc) : "") : "") + ". ";
      if (msg.kind === "update") {
        h += roleText(msg.to, msg.from) + ": LOCAL_PREF " + ev.route.lp + ". ";
        if (!ev.route.ok) h += "<span class='rt-news'>Route ineligible: " + esc(ev.route.why) + ".</span> ";
        else if (ev.route.note) h += esc(ev.route.note) + ". ";
      } else if (ev.verdict !== "accepted") h += esc(ev.verdict) + ". ";
      h += decisionHtml(ev) + sendsHtml(msg.to, ev);
      log(h);
      ev.msgs.forEach(startFlight);
      refresh();
    }
    function doOriginate(r) {
      var mine = sim.prefixes.filter(function (x) { return x.as === r; }), on = !mine.every(function (x) { return x.on; });
      mine.forEach(function (o) {
        var ev = setOrigin(sim, r, o.prefix, on);
        if (!ev) return;
        if (on && !sel.value) { fillSelect(); sel.value = o.prefix; }
        log("<b>" + esc(r) + "</b> " + (on ? "originates" : "withdraws") + " <span class='rt-vec'>" + esc(o.prefix) + "</span>." + sendsHtml(r, ev));
        ev.msgs.forEach(startFlight);
      });
      var g = netDiv.querySelector('.rt-node[data-r="' + r + '"]');
      if (g) { g.classList.add("rt-sending"); setTimeout(function () { g.classList.remove("rt-sending"); }, 500); }
      refresh();
    }
    function changeLink(up) {
      var l = net.links[selLink], r = setLink(sim, l.a, l.b, up);
      if (!r) return;
      var h = "Session <b>" + esc(l.a) + "–" + esc(l.b) + "</b> " + (up ? "comes back up: both ASes send each other their best routes." : "<span class='rt-news'>goes down</span>: both ASes remove the routes learned from the other.");
      r.evals.forEach(function (ev) {
        h += "<br><b>" + esc(ev.router) + "</b> for <span class='rt-vec'>" + esc(ev.prefix) + "</span>: " + (decisionHtml(ev) || "no route left.") + sendsHtml(ev.router, ev);
      });
      log(h);
      r.msgs.forEach(startFlight);
      refresh();
    }
    function activate(g) {
      if (g.getAttribute("data-r")) { doOriginate(g.getAttribute("data-r")); return; }
      var i = parseInt(g.getAttribute("data-l"), 10);
      selLink = selLink === i ? null : i; drawGraph();
    }
    function target(e) {
      var g = e.target; while (g && g !== netDiv && !(g.getAttribute && (g.getAttribute("data-r") || g.getAttribute("data-l")))) g = g.parentNode;
      return g && g !== netDiv ? g : null;
    }
    netDiv.addEventListener("click", function (e) { var g = target(e); if (g) activate(g); });
    netDiv.addEventListener("keydown", function (e) {
      if (e.key !== "Enter" && e.key !== " ") return;
      var g = target(e); if (g) { e.preventDefault(); activate(g); }
    });
    panel.querySelector(".rt-lfail").addEventListener("click", function () { changeLink(false); });
    panel.querySelector(".rt-lrestore").addEventListener("click", function () { changeLink(true); });
    panel.querySelector(".rt-lclose").addEventListener("click", function () { selLink = null; drawGraph(); });
    sel.addEventListener("change", drawGraph);
    bAll.addEventListener("click", function () { if (sim) net.routers.forEach(function (r) { if (!sim.prefixes.filter(function (x) { return x.as === r; }).every(function (x) { return x.on; })) doOriginate(r); }); });
    bRun.addEventListener("click", function () {
      if (!sim) return;
      var pending = flights.map(function (f) { return f.msg; }).concat(queue);
      epoch++; flights = []; queue = []; flightG.innerHTML = "";
      var r = run(sim, pending, 5000), changes = 0;
      r.steps.forEach(function (s) { if (!s.ev.dropped && s.ev.changed) changes++; });
      log(r.converged ? "Delivered <b>" + r.count + "</b> message" + (r.count === 1 ? "" : "s") + " (" + changes + " best route change" + (changes === 1 ? "" : "s") + "): <span class='rt-up'>stable</span>, no message left." : "<span class='rt-news'>Stopped after " + r.count + " messages: the routing does not converge.</span>");
      refresh();
    });
    bReset.addEventListener("click", reset);
    reset();
  }

  ProtoDemo.protocols.bgp = mountBGP;
  ProtoDemo.bgp.tablesHtml = tablesHtml; ProtoDemo.bgp.svgOf = svgOf;

  function autoMount() {
    var nodes = document.querySelectorAll(".protocol-demo[data-protocol]");
    Array.prototype.forEach.call(nodes, function (el) {
      if (el.getAttribute("data-protocol") === "bgp" && !el.getAttribute("data-mounted")) { el.setAttribute("data-mounted", "1"); mountBGP(el); }
    });
  }
  if (typeof document !== "undefined") {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", autoMount);
    else autoMount();
  }
})(typeof window !== "undefined" ? window : this);

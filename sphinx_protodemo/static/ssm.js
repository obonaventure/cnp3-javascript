/*
 * PIM-SSM: source-specific multicast with source trees (RFC 4607, RFC 7761).
 *
 * The unicast routing has converged (tables shown, possibly asymmetric costs, links that fail). Two kinds of nodes: PCs (sources and receivers) and routers; all the links are
 * point-to-point. No flooding and no rendez-vous point: the tree is built from the receivers towards the source.
 *   - a receiver subscribes to the channel (S, G) (G in 232.0.0.0/8) with an IGMPv3 INCLUDE report to its router (check box of the table, the report waits in the queue of the router);
 *   - a click on a router processes ONE pending item of its queue:
 *       IGMP report (S, G) from a PC: creates the state (S, G) if needed (iif = the interface of the RPF neighbour towards S, the next hop of the unicast route towards S), adds the PC to the oif
 *         list and, for a new state, sends a Join(S, G) to the RPF neighbour;
 *       Join(S, G) from a neighbour: same thing with the neighbour as new oif (the Join is not propagated further if the state already exists);
 *       Prune(S, G) from a neighbour / IGMP leave: removes the interface from the oif list; an empty oif list removes the state and sends a Prune(S, G) to the RPF neighbour;
 *       data packet (S, G): forwarded on the oif list if it comes from the iif (RPF check), dropped otherwise or when there is no (S, G) state (nothing is flooded);
 *   - a click on a PC makes it send a data packet for (itself, G) to its router;
 *   - link failure / repair: the unicast tables are recomputed; for every (S, G) state whose RPF neighbour changed, the router sends a Join to the new RPF neighbour and a Prune to the old one.
 * Not done: Join/Prune refresh and hold timers (the state does not expire), Hello and neighbour discovery, IGMP timers and queries, multi-access LANs (Assert, Prune override, DR election), ASM (PIM-SM with an RP,
 * shared trees, Register), BIDIR, MSDP.
 *
 * Depends on routing.js and mcast.js (parsers, unicast tables, RPF).
 */
(function (global) {
  "use strict";
  var ProtoDemo = global.ProtoDemo || (global.ProtoDemo = { protocols: {} });
  var base = ProtoDemo.routing || {}, M = ProtoDemo.mcast || {};

  var DEFAULT_GROUP = "232.1.1.1";
  var DEFAULT_SUBS = "pc4: pc1";
  var INF = M.INF, RADIUS = 22;

  function esc(s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;"); }

  /** "pc4: pc1 pc2; pc3: pc1" -> {subs: {receiver: {source: true}}, errors} */
  function parseSubs(text, pcs) {
    var subs = {}, errors = [];
    pcs.forEach(function (p) { subs[p.name] = {}; });
    String(text || "").split(/[;\n]+/).forEach(function (item) {
      item = item.trim(); if (!item) return;
      var m = /^([A-Za-z][A-Za-z0-9_-]*)\s*:\s*(.*)$/.exec(item);
      if (!m || !subs[m[1]]) { errors.push("Subscriptions: expected 'pc4: pc1 pc2' with known PCs, got '" + item + "'"); return; }
      m[2].split(/[,\s]+/).filter(Boolean).forEach(function (src) {
        if (!subs[src]) { errors.push("Subscriptions: unknown source " + src); return; }
        if (src === m[1]) { errors.push("Subscriptions: " + src + " cannot subscribe to itself"); return; }
        subs[m[1]][src] = true;
      });
    });
    return { subs: subs, errors: errors };
  }
  /** an SSM group: 232.0.0.0/8 (RFC 4607) */
  function validGroup(g) { var m = /^232\.(\d+)\.(\d+)\.(\d+)$/.exec(g); return !!m && [m[1], m[2], m[3]].every(function (x) { return +x <= 255; }); }

  function makeSim(net, pcs, group, subs) {
    var sim = { net: net, pcs: pcs, group: group, dist: M.allPairs(net), state: {}, queue: {}, received: {}, seq: 1, sent: {}, subs: {}, steps: 0, members: {} };
    net.routers.forEach(function (r) { sim.state[r] = {}; sim.queue[r] = []; });
    pcs.forEach(function (p) { sim.subs[p.name] = {}; sim.received[p.name] = {}; });
    pcs.forEach(function (p) {
      Object.keys((subs || {})[p.name] || {}).forEach(function (s) { sim.subs[p.name][s] = true; sim.queue[p.router].push({ type: "igmp", op: "report", s: s, id: 0, from: { kind: "host", name: p.name } }); });
    });
    return sim;
  }
  var pcBy = M.pcBy, pcsAt = M.pcsAt, rpf = M.rpf, uniTable = M.uniTable, routerNeighbours = M.routerNeighbours;
  function entryOf(sim, r, s) { return sim.state[r][s] || null; }
  function same(a, b) { return a.kind === b.kind && a.name === b.name; }
  function ifaceText(i) { return i.name; }
  function pendingTotal(sim) { var n = 0; sim.net.routers.forEach(function (r) { n += sim.queue[r].length; }); return n; }
  function stateRows(sim, r) { return Object.keys(sim.state[r]).sort().map(function (s) { return sim.state[r][s]; }); }
  function oifRows(e) { return e.oifs.slice().sort(function (a, b) { return a.kind === b.kind ? (a.name < b.name ? -1 : 1) : (a.kind === "router" ? -1 : 1); }); }
  function joinLine(r, s, g, to, what) { return { kind: "join", text: r + " sends a Join(" + s + ", " + g + ") to " + to + " (" + what + "); it waits in the queue of " + to + "." }; }
  function pruneLine(r, s, g, to, why) { return { kind: "prune", text: r + " sends a Prune(" + s + ", " + g + ") to " + to + " (" + why + "); it waits in the queue of " + to + "." }; }

  /** a PC sends a data packet for (itself, G) to its router */
  function send(sim, pcName) {
    var p = pcBy(sim, pcName), id = sim.seq++;
    sim.queue[p.router].push({ type: "data", s: pcName, id: id, from: { kind: "host", name: pcName } });
    sim.sent[pcName] = (sim.sent[pcName] || 0) + 1;
    return { id: id, router: p.router, lines: [{ kind: "send", text: pcName + " sends the multicast data packet #" + id + " (" + pcName + ", " + sim.group + ") to its router " + p.router + "; it waits in the queue of " + p.router + "." }] };
  }
  /** a receiver subscribes to / leaves the channel (source, G): an IGMPv3 report that waits in the queue of its router; null if nothing changes */
  function subscribe(sim, rcv, s, on) {
    var p = pcBy(sim, rcv);
    if (!p || rcv === s || !pcBy(sim, s) || !!sim.subs[rcv][s] === on) return null;
    if (on) sim.subs[rcv][s] = true; else delete sim.subs[rcv][s];
    sim.queue[p.router].push({ type: "igmp", op: on ? "report" : "leave", s: s, id: 0, from: { kind: "host", name: rcv } });
    return { lines: [{ kind: "send", text: rcv + " " + (on ? "subscribes to" : "leaves") + " the channel (" + s + ", " + sim.group + "): IGMPv3 " + (on ? "INCLUDE (" + s + ") report" : "report that removes " + s + " from its INCLUDE list") + " sent to " + p.router + "; it waits in the queue of " + p.router + "." }] };
  }

  var NOIIF = { kind: "none", name: "none" };
  /** the (S, G) state is created: iif = the RPF interface (none if there is no route towards S: the state is kept and the Join is sent when a route appears), oif = [the first downstream] */
  function createState(sim, r, s, oif) {
    var rp = rpf(sim, r, s);
    var e = { s: s, g: sim.group, iif: rp ? { kind: rp.kind, name: rp.name } : { kind: NOIIF.kind, name: NOIIF.name }, oifs: [oif] };
    sim.state[r][s] = e;
    return e;
  }
  function removeOif(e, name) { var n = e.oifs.length; e.oifs = e.oifs.filter(function (o) { return o.name !== name; }); return e.oifs.length !== n; }

  /** process the oldest pending item of the router; {item, lines, kind} */
  function step(sim, r) {
    var it = sim.queue[r].shift(), g = sim.group;
    if (!it) return { item: null, lines: [{ kind: "info", text: r + " has nothing to process." }], kind: "idle" };
    sim.steps++;
    var lines = [], res = { item: it, lines: lines, kind: "" }, s = it.s, from = it.from;
    function upstream(e, text, what) {
      if (e.iif.kind === "router") {
        sim.queue[e.iif.name].push({ type: text, s: s, id: 0, from: { kind: "router", name: r } });
        lines.push(text === "join" ? joinLine(r, s, g, e.iif.name, what) : pruneLine(r, s, g, e.iif.name, what));
        res.sent = text; res.sentTo = e.iif.name;
      } else if (e.iif.kind === "none") lines.push({ kind: "info", text: r + " has no route towards " + s + ": the state is kept without iif; the Join will be sent when a route appears." });
      else lines.push({ kind: "info", text: "The iif is the link to the source " + s + ": there is no upstream router." });
    }
    if (it.type === "igmp") {
      var rcv = from.name, e0 = entryOf(sim, r, s);
      if (it.op === "report") {
        lines.push({ kind: "join", text: r + " processes the IGMPv3 report of " + rcv + ": INCLUDE (" + s + ") for " + g + "." });
        if (!e0) {
          e0 = createState(sim, r, s, { kind: "host", name: rcv });
          lines.push({ kind: "ok", text: r + " creates the state (" + s + ", " + g + "): iif = " + ifaceText(e0.iif) + " (the RPF interface towards " + s + "), oif = " + rcv + "." });
          res.kind = "created"; upstream(e0, "join", "the new state needs the traffic of " + s);
        } else if (!e0.oifs.some(function (o) { return o.name === rcv; })) { e0.oifs.push({ kind: "host", name: rcv }); res.kind = "oif"; lines.push({ kind: "ok", text: r + " adds " + rcv + " to the oif list of (" + s + ", " + g + "); the state already exists: no Join is sent." }); }
        else { res.kind = "ignored"; lines.push({ kind: "info", text: rcv + " is already in the oif list of (" + s + ", " + g + ")." }); }
        return res;
      }
      lines.push({ kind: "prune", text: r + " processes the IGMPv3 report of " + rcv + ": it does not list " + s + " any more for " + g + "." });
      if (!e0 || !removeOif(e0, rcv)) { res.kind = "ignored"; lines.push({ kind: "info", text: r + " has no (" + s + ", " + g + ") state with " + rcv + " as oif: nothing to do." }); return res; }
      lines.push({ kind: "ok", text: r + " removes " + rcv + " from the oif list of (" + s + ", " + g + ")." });
      res.kind = "removed";
      if (!e0.oifs.length) { delete sim.state[r][s]; lines.push({ kind: "ok", text: "The oif list is empty: " + r + " removes the state (" + s + ", " + g + ")." }); upstream(e0, "prune", "nobody downstream any more"); res.kind = "deleted"; }
      return res;
    }
    if (it.type === "join" || it.type === "prune") {
      var y = from.name, e1 = entryOf(sim, r, s);
      lines.push({ kind: it.type === "join" ? "join" : "prune", text: r + " processes the " + (it.type === "join" ? "Join" : "Prune") + "(" + s + ", " + g + ") received from " + y + "." });
      if (it.type === "join") {
        if (!e1) {
          e1 = createState(sim, r, s, { kind: "router", name: y });
          if (e1.iif.kind === "router" && e1.iif.name === y) { delete sim.state[r][s]; lines.push({ kind: "drop", text: "The Join comes from the RPF neighbour of " + r + " towards " + s + ": it is ignored." }); res.kind = "ignored"; return res; }
          lines.push({ kind: "ok", text: r + " creates the state (" + s + ", " + g + "): iif = " + ifaceText(e1.iif) + " (the RPF interface towards " + s + "), oif = " + y + "." });
          res.kind = "created"; upstream(e1, "join", "the new state needs the traffic of " + s);
        } else if (!e1.oifs.some(function (o) { return o.name === y; })) { e1.oifs.push({ kind: "router", name: y }); res.kind = "oif"; lines.push({ kind: "ok", text: r + " adds " + y + " to the oif list of (" + s + ", " + g + "); the state already exists: the Join is not propagated." }); }
        else { res.kind = "ignored"; lines.push({ kind: "info", text: y + " is already in the oif list: nothing to do." }); }
        return res;
      }
      if (!e1 || !removeOif(e1, y)) { res.kind = "ignored"; lines.push({ kind: "info", text: r + " has no (" + s + ", " + g + ") state with " + y + " as oif: the Prune is ignored." }); return res; }
      lines.push({ kind: "ok", text: r + " removes " + y + " from the oif list of (" + s + ", " + g + ")." });
      res.kind = "removed";
      if (!e1.oifs.length) { delete sim.state[r][s]; lines.push({ kind: "ok", text: "The oif list is empty: " + r + " removes the state (" + s + ", " + g + ")." }); upstream(e1, "prune", "nobody downstream any more"); res.kind = "deleted"; }
      return res;
    }
    // data packet
    var e2 = entryOf(sim, r, s);
    lines.push({ kind: "data", text: r + " processes the data packet #" + it.id + " (" + s + ", " + g + ") received from " + ifaceText(from) + "." });
    if (!e2) { lines.push({ kind: "drop", text: r + " has no state (" + s + ", " + g + "): the packet is dropped (PIM-SSM never floods: nobody asked for this channel here)." }); res.kind = "nostate"; return res; }
    if (!same(e2.iif, from)) { lines.push({ kind: "drop", text: r + " drops the packet: it was not received on the iif of (" + s + ", " + g + ") (" + ifaceText(e2.iif) + ")." }); res.kind = "dropped"; return res; }
    res.kind = "forwarded"; res.forwarded = [];
    e2.oifs.forEach(function (o) {
      if (o.kind === "router") {
        sim.queue[o.name].push({ type: "data", s: s, id: it.id, from: { kind: "router", name: r } });
        lines.push({ kind: "ok", text: r + " forwards a copy of the packet #" + it.id + " to " + o.name + "; it waits in the queue of " + o.name + "." });
      } else {
        (sim.received[o.name][s] = sim.received[o.name][s] || []).push(it.id);
        lines.push({ kind: "deliver", text: r + " delivers the packet #" + it.id + " to " + o.name + ": it receives the channel (" + s + ", " + g + ")." });
      }
      res.forwarded.push(o.name);
    });
    return res;
  }
  function runAll(sim, max) {
    var out = [], limit = max || 1000;
    while (pendingTotal(sim) > 0 && out.length < limit) {
      var r = sim.net.routers.filter(function (x) { return sim.queue[x].length; })[0];
      out.push({ router: r, res: step(sim, r) });
    }
    return out;
  }
  function receivedCount(sim, rcv, s) { return (sim.received[rcv][s] || []).length; }

  /**
   * the link a-b fails or is repaired: the unicast tables are recomputed; the messages in flight on a failed link are lost; the interface of the failed link is removed from the oif lists
   * (an empty list removes the state and the router prunes upstream); for every state whose RPF neighbour changed the router sends a Join to the new RPF neighbour and a Prune to the old one
   * (if the link to it is up); a state without route towards S is removed.
   */
  function setLinkUp(sim, a, b, up) {
    var l = M.findLink(sim.net, a, b), g = sim.group;
    if (!l || !!l.down === !up) return null;
    l.down = !up; sim.dist = M.allPairs(sim.net);
    var res = { up: up, lost: [], removed: [], rehomed: [], deleted: [], lines: [] }, lines = res.lines;
    lines.push({ kind: up ? "ok" : "drop", text: "The link " + a + "–" + b + (up ? " is repaired" : " fails") + ". The unicast routing tables are recomputed (" + a + "→" + b + ": " + l.cost + ", " + b + "→" + a + ": " + l.rcost + ")." });
    if (!up) [a, b].forEach(function (r) {
      var o = r === a ? b : a;
      sim.queue[r] = sim.queue[r].filter(function (it) {
        if (it.from.kind === "router" && it.from.name === o) { res.lost.push({ router: r, item: it }); lines.push({ kind: "drop", text: "The " + it.type + (it.type === "data" ? " packet #" + it.id : "") + "(" + it.s + ", " + g + ") that " + o + " sent to " + r + " is lost with the link." }); return false; }
        return true;
      });
    });
    function linkUp(x, y) { var k = M.findLink(sim.net, x, y); return !!k && !k.down; }
    sim.net.routers.forEach(function (r) {
      Object.keys(sim.state[r]).sort().forEach(function (s) {
        var e = sim.state[r][s];
        if (!up && (r === a || r === b)) {
          var o = r === a ? b : a;
          if (removeOif(e, o)) {
            res.removed.push({ router: r, s: s, oif: o });
            lines.push({ kind: "drop", text: r + " removes the interface " + o + " from the oif list of (" + s + ", " + g + "): the link is down." });
            if (!e.oifs.length) {
              delete sim.state[r][s]; res.deleted.push({ router: r, s: s });
              lines.push({ kind: "drop", text: r + " removes the state (" + s + ", " + g + "): the oif list is empty." });
              if (e.iif.kind === "router" && linkUp(r, e.iif.name)) { sim.queue[e.iif.name].push({ type: "prune", s: s, id: 0, from: { kind: "router", name: r } }); lines.push(pruneLine(r, s, g, e.iif.name, "nobody downstream any more")); }
              return;
            }
          }
        }
        var rp = rpf(sim, r, s);
        if (!rp) {
          if (e.iif.kind !== "none") {
            var old0 = e.iif; e.iif = { kind: NOIIF.kind, name: NOIIF.name }; res.rehomed.push({ router: r, s: s, from: old0.name, to: null });
            lines.push({ kind: "drop", text: r + " has no route towards " + s + " any more: the state (" + s + ", " + g + ") is kept without iif (no data is accepted) until a route comes back." });
            if (old0.kind === "router" && linkUp(r, old0.name)) { sim.queue[old0.name].push({ type: "prune", s: s, id: 0, from: { kind: "router", name: r } }); lines.push(pruneLine(r, s, g, old0.name, "no route towards " + s)); }
          }
          return;
        }
        if (same(rp, e.iif)) return;
        var old = e.iif;
        e.iif = { kind: rp.kind, name: rp.name };
        e.oifs = e.oifs.filter(function (o2) { return !(o2.kind === "router" && o2.name === rp.name); });   // the new upstream cannot also be downstream
        res.rehomed.push({ router: r, s: s, from: old.name, to: rp.name });
        lines.push({ kind: "ok", text: r + " changes the iif of (" + s + ", " + g + ") from " + old.name + " to " + rp.name + ": " + (old.kind === "none" ? "a route towards " + s + " exists again." : "the RPF neighbour towards " + s + " changed.") });
        if (!e.oifs.length) {   // nobody downstream is left: the state is removed and nothing is joined
          delete sim.state[r][s]; res.deleted.push({ router: r, s: s });
          lines.push({ kind: "drop", text: r + " removes the state (" + s + ", " + g + "): the oif list is empty." });
        } else if (rp.kind === "router") { sim.queue[rp.name].push({ type: "join", s: s, id: 0, from: { kind: "router", name: r } }); lines.push(joinLine(r, s, g, rp.name, "the new RPF neighbour")); }
        if (old.kind === "router" && linkUp(r, old.name)) { sim.queue[old.name].push({ type: "prune", s: s, id: 0, from: { kind: "router", name: r } }); lines.push(pruneLine(r, s, g, old.name, "the old RPF neighbour")); }
      });
    });
    if (!res.removed.length && !res.rehomed.length && !res.deleted.length && !res.lost.length) lines.push({ kind: "info", text: "No (S,G) state is affected." });
    return res;
  }

  /** the tree of the source in the states (parent -> child edges really used, member PCs reached) */
  function treeOf(sim, s) { return M.treeOf(sim, s); }
  /** the ideal tree: the union of the reverse shortest paths from the source to the routers of the PCs that subscribed to the source */
  function idealTree(sim, s) {
    var p = pcBy(sim, s), edges = {}, unreachable = [];
    sim.pcs.forEach(function (m) {
      if (!sim.subs[m.name][s]) return;
      var x = m.router, path = [], g = 0, ok = true;
      while (x !== p.router && g++ <= sim.net.routers.length) {
        var rp = rpf(sim, x, s);
        if (!rp || rp.kind !== "router") { ok = false; break; }
        path.push({ from: rp.name, to: x, host: false }); x = rp.name;
      }
      if (!ok || x !== p.router) { unreachable.push(m.name); return; }
      path.forEach(function (ed) { edges[ed.from + ">" + ed.to] = ed; });
      edges[m.router + ">" + m.name] = { from: m.router, to: m.name, host: true };
    });
    return { edges: Object.keys(edges).sort().map(function (k) { return edges[k]; }), unreachable: unreachable };
  }

  ProtoDemo.ssm = {
    DEFAULT_GROUP: DEFAULT_GROUP, DEFAULT_SUBS: DEFAULT_SUBS, parseSubs: parseSubs, validGroup: validGroup, makeSim: makeSim, send: send, subscribe: subscribe, step: step, runAll: runAll, setLinkUp: setLinkUp,
    entryOf: entryOf, stateRows: stateRows, oifRows: oifRows, pendingTotal: pendingTotal, receivedCount: receivedCount, treeOf: treeOf, idealTree: idealTree
  };

  // ------------------------------------------------------------------ the page

  var parseNet = M.parseNet, parsePcs = M.parsePcs, connectivity = M.connectivity, pcBy2 = M.pcBy;
  var DEFAULT_LINKS = M.DEFAULT_LINKS, DEFAULT_POSITIONS = M.DEFAULT_POSITIONS, DEFAULT_PCS = M.DEFAULT_PCS;
  var CSS = [
    ".ss-link{cursor:pointer}.ss-link .rt-hit{stroke:transparent;stroke-width:14}.ss-link.ss-sel .rt-vis{stroke-width:7}.ss-link .ss-la{stroke-width:3}.ss-link.ss-dead .rt-vis{stroke:var(--rt-news);stroke-dasharray:7 6}.ss-link .rt-vis{stroke:var(--rt-link);stroke-width:4}",
    ".ss-link .rt-cbg{fill:var(--ss-bg,#fff);stroke:var(--rt-link)}.ss-link .rt-cost{font-size:12px;fill:currentColor}.rt{--ss-bg:#fff}@media (prefers-color-scheme:dark){.rt{--ss-bg:#222}}",
    ".ss-hl{stroke:var(--rt-link);stroke-width:3}",
    ".ss-node{cursor:pointer}.ss-node .rt-circ{fill:var(--ss-bg);stroke:var(--rt-link);stroke-width:3}.ss-node .rt-name{font-weight:700;fill:currentColor;font-size:14px}.ss-node.ss-pend .rt-circ{stroke:var(--rt-msg);stroke-width:7}",
    ".ss-pc{cursor:pointer}.ss-pc rect{fill:var(--ss-bg);stroke-width:4}.ss-pc text{fill:currentColor;font-size:12px;font-weight:700}.ss-pc .ss-sub{font-weight:400;font-size:10px}",
    ".ss-arrow,.ss-msg,.ss-ideal{pointer-events:none}.ss-arrow{fill:none;stroke-width:3.5}.ss-arrow.ss-tree{stroke-width:4.5}.ss-ideal{fill:none;stroke-width:4;stroke-dasharray:3 6;opacity:.85}",
    ".ss-msg circle{stroke-width:2.5}.ss-msg text{font-size:10px;font-weight:700;fill:#fff}.ss-msg.ss-prune circle,.ss-msg.ss-igmp circle{fill:var(--ss-bg)}.ss-msg.ss-prune circle{stroke:var(--rt-news)}.ss-msg.ss-prune text{fill:var(--rt-news)}.ss-msg.ss-igmp text{fill:currentColor}",
    ".ss-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:.6em}.ss-card{border:1px solid rgba(128,128,128,.45);border-radius:8px;padding:.3em .6em}.ss-card h4{margin:.1em 0}",
    ".ss-t{border-collapse:collapse;font-size:.85em;margin:.2em 0;width:100%}.ss-t th,.ss-t td{border:1px solid rgba(128,128,128,.35);padding:.1em .4em;text-align:left}.ss-subs{width:auto}.ss-subs td{text-align:center}",
    ".ss-drop{color:var(--rt-news);font-weight:700}.ss-prunel{color:var(--rt-news)}.ss-joinl{color:var(--rt-up);font-weight:700}.ss-okl{color:var(--rt-up)}.ss-deliver{color:var(--rt-up);font-weight:700}.ss-datal{font-weight:700}",
    ".ss-dot{display:inline-block;width:.8em;height:.8em;border-radius:50%;margin-right:.25em;vertical-align:-1px}"
  ].join("\n");
  function injectCss() {
    if (base.injectCss) base.injectCss();
    if (typeof document === "undefined" || document.getElementById("ss-css")) return;
    var st = document.createElement("style"); st.id = "ss-css"; st.textContent = CSS; document.head.appendChild(st);
  }
  var FIELDS = [
    { key: "links", label: "Links between the routers with their cost: R1-R2:1, … (at most 8 routers); R1-R2:2/5 = cost 2 from R1 to R2 and 5 from R2 to R1", attr: "links", def: DEFAULT_LINKS, wide: 1 },
    { key: "positions", label: "Router positions (optional): R1:x,y; R2:x,y … in a 700 × 360 area", attr: "positions", def: null, wide: 1 },
    { key: "pcs", label: "PCs (sources and receivers) and their router: pc1: R1, pc2: R3, …", attr: "pcs", def: DEFAULT_PCS, wide: 1 },
    { key: "subscriptions", label: "Subscriptions at the start (receiver: sources): pc4: pc1 pc2; pc3: pc1 (can be changed below)", attr: "subscriptions", def: DEFAULT_SUBS, wide: 1 },
    { key: "group", label: "Group (SSM range 232.0.0.0/8)", attr: "group", def: DEFAULT_GROUP }
  ];
  function dotOf(p) { return "<span class='ss-dot' style='background:" + p.color + "'></span>"; }
  function pcPositions(net, pcs) {
    var pos = {}, cx = 0, cy = 0, by = {};
    net.routers.forEach(function (r) { cx += net.pos[r].x; cy += net.pos[r].y; }); cx /= net.routers.length; cy /= net.routers.length;
    pcs.forEach(function (p) { (by[p.router] = by[p.router] || []).push(p.name); });
    Object.keys(by).forEach(function (r) {
      var q = net.pos[r], dx = q.x - cx, dy = q.y - cy, len = Math.sqrt(dx * dx + dy * dy) || 1, ux = dx / len, uy = dy / len, n = by[r].length;
      by[r].forEach(function (name, k) {
        var off = (k - (n - 1) / 2) * 58, x = q.x + ux * 80 - uy * off, y = q.y + uy * 80 + ux * off;
        pos[name] = { x: Math.max(32, Math.min(668, Math.round(x))), y: Math.max(32, Math.min(328, Math.round(y))) };
      });
    });
    return pos;
  }
  function lerp(p, q, t, off) {
    var dx = q.x - p.x, dy = q.y - p.y, len = Math.sqrt(dx * dx + dy * dy) || 1;
    return { x: p.x + dx * t - dy / len * off, y: p.y + dy * t + dx * off / len };
  }
  function activeOifs(e) { return e.oifs; }

  function svgOf(sim, pp) {
    var net = sim.net, o = ['<svg viewBox="0 0 700 360" width="100%" role="img" aria-label="Network"><defs>'];
    sim.pcs.forEach(function (p, i) {
      o.push('<marker id="ss-t' + i + '" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="15" markerHeight="15" markerUnits="userSpaceOnUse" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="' + p.color + '"/></marker>');
      o.push('<marker id="ss-a' + i + '" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="' + p.color + '"/></marker>');
    });
    o.push('<marker id="ss-la" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="context-stroke"/></marker></defs>');
    net.links.forEach(function (l, i) {
      var p = net.pos[l.a], q = net.pos[l.b], asym = l.cost !== l.rcost, len = Math.sqrt((q.x - p.x) * (q.x - p.x) + (q.y - p.y) * (q.y - p.y)) || 1, t0 = (RADIUS + 3) / len;
      var h = '<g class="ss-link' + (l.down ? " ss-dead" : "") + (i === sim.selLink ? " ss-sel" : "") + '" data-l="' + i + '" data-e="' + (l.a < l.b ? l.a + "-" + l.b : l.b + "-" + l.a) + '" tabindex="0" role="button" aria-label="Link ' + esc(l.a) + "-" + esc(l.b) + ': fail or repair it"><line class="rt-hit" x1="' + p.x + '" y1="' + p.y + '" x2="' + q.x + '" y2="' + q.y + '"/>';
      function label(pt, v, tip) { return '<rect x="' + (pt.x - 11) + '" y="' + (pt.y - 10) + '" width="22" height="20" rx="4" class="rt-cbg"/><text x="' + pt.x + '" y="' + (pt.y + 4) + '" text-anchor="middle" class="rt-cost"><title>cost ' + esc(tip) + "</title>" + v + "</text>"; }
      if (!asym) h += '<line class="rt-vis" x1="' + p.x + '" y1="' + p.y + '" x2="' + q.x + '" y2="' + q.y + '"/>' + label(lerp(p, q, 0.5, 0), l.cost, "both directions");
      else {
        var a1 = lerp(p, q, t0, 8), b1 = lerp(p, q, 1 - t0, 8), a2 = lerp(q, p, t0, 8), b2 = lerp(q, p, 1 - t0, 8);
        h += '<line class="rt-vis ss-la" x1="' + a1.x + '" y1="' + a1.y + '" x2="' + b1.x + '" y2="' + b1.y + '" marker-end="url(#ss-la)"/><line class="rt-vis ss-la" x1="' + a2.x + '" y1="' + a2.y + '" x2="' + b2.x + '" y2="' + b2.y + '" marker-end="url(#ss-la)"/>' +
          label(lerp(p, q, 0.5, 20), l.cost, l.a + "→" + l.b) + label(lerp(q, p, 0.5, 20), l.rcost, l.b + "→" + l.a);
      }
      o.push(h + "</g>");
    });
    sim.pcs.forEach(function (p) { var r = net.pos[p.router], q = pp[p.name]; o.push('<line class="ss-hl" x1="' + r.x + '" y1="' + r.y + '" x2="' + q.x + '" y2="' + q.y + '"/>'); });
    var tree = sim.showTree ? treeOf(sim, sim.showTree) : null, inTree = {};
    if (tree) {
      tree.edges.forEach(function (x) { inTree[x.from + ">" + x.to] = 1; });
      var ic = pcBy2(sim, sim.showTree).color;
      idealTree(sim, sim.showTree).edges.forEach(function (x) {
        if (inTree[x.from + ">" + x.to]) return;
        var from = net.pos[x.from], to = x.host ? pp[x.to] : net.pos[x.to], a = lerp(from, to, 0.18, 0), b = lerp(from, to, 0.82, 0);
        o.push('<line class="ss-ideal" data-ideal="' + esc(x.from + ">" + x.to) + '" x1="' + a.x + '" y1="' + a.y + '" x2="' + b.x + '" y2="' + b.y + '" stroke="' + ic + '"/>');
      });
    }
    sim.pcs.forEach(function (pc, i) {
      if (sim.showTree && pc.name !== sim.showTree) return;
      net.routers.forEach(function (r) {
        var e = sim.state[r][pc.name];
        if (!e) return;
        e.oifs.forEach(function (oif) {
          var from = net.pos[r], to = oif.kind === "router" ? net.pos[oif.name] : pp[oif.name], off = (i - (sim.pcs.length - 1) / 2) * 6, on = tree && inTree[r + ">" + oif.name], a, b;
          if (on) {
            var dl = Math.sqrt((to.x - from.x) * (to.x - from.x) + (to.y - from.y) * (to.y - from.y)) || 1, ts = (RADIUS + 4) / dl, te = 1 - (oif.kind === "host" ? 32 : RADIUS + 6) / dl;
            a = lerp(from, to, ts, off); b = lerp(from, to, Math.max(te, ts + 0.05), off);
          } else { a = lerp(from, to, 0.28, off); b = lerp(from, to, 0.62, off); }
          o.push('<line class="ss-arrow' + (on ? " ss-tree" : "") + '" data-arrow="' + esc(r + ">" + oif.name + ":" + pc.name) + '" x1="' + a.x + '" y1="' + a.y + '" x2="' + b.x + '" y2="' + b.y + '" stroke="' + pc.color + '" marker-end="url(#ss-' + (on ? "t" : "a") + i + ')"/>');
        });
      });
    });
    net.routers.forEach(function (r) {
      var p = net.pos[r], n = sim.queue[r].length;
      o.push('<g class="ss-node' + (n ? " ss-pend" : "") + '" data-r="' + esc(r) + '" tabindex="0" role="button" aria-label="Router ' + esc(r) + ': process its next pending item"><circle class="rt-circ" cx="' + p.x + '" cy="' + p.y + '" r="' + RADIUS + '"/><text class="rt-name" x="' + p.x + '" y="' + (p.y + 5) + '" text-anchor="middle">' + esc(r) + "</text></g>");
    });
    sim.pcs.forEach(function (pc) {
      var q = pp[pc.name], subs = Object.keys(sim.subs[pc.name]).sort();
      o.push('<g class="ss-pc" data-pc="' + esc(pc.name) + '" tabindex="0" role="button" aria-label="PC ' + esc(pc.name) + ': send a multicast packet as a source"><rect x="' + (q.x - 26) + '" y="' + (q.y - 17) + '" width="52" height="34" rx="4" stroke="' + pc.color + '"/><text x="' + q.x + '" y="' + (q.y - 1) + '" text-anchor="middle">' + esc(pc.name) + '</text><text class="ss-sub" x="' + q.x + '" y="' + (q.y + 11) + '" text-anchor="middle">' + (subs.length ? "◀ " + esc(subs.join(" ")) : "") + "</text></g>");
    });
    net.routers.forEach(function (r) {
      sim.queue[r].forEach(function (it, k) {
        var from = it.from.kind === "host" ? pp[it.from.name] : net.pos[it.from.name], c = lerp(from, net.pos[r], 0.75, 0), pc = pcBy2(sim, it.s);
        var dx = net.pos[r].x - from.x, dy = net.pos[r].y - from.y, len = Math.sqrt(dx * dx + dy * dy) || 1, sh = (k % 3) * 14 - 14, cx = c.x - dx / len * sh, cy = c.y - dy / len * sh;
        var letter = it.type === "data" ? "D" : it.type === "join" ? "J" : it.type === "prune" ? "P" : "I";
        o.push('<g class="ss-msg ss-' + (it.type === "join" || it.type === "data" ? "data" : it.type) + '" data-msg="' + esc(r + ":" + it.type + ":" + it.s + ":" + it.from.name) + '"><circle cx="' + cx + '" cy="' + cy + '" r="8" fill="' + (it.type === "join" || it.type === "data" ? pc.color : "") + '" stroke="' + pc.color + '"/><text x="' + cx + '" y="' + (cy + 3.5) + '" text-anchor="middle">' + letter + "</text></g>");
      });
    });
    o.push("</svg>");
    return o.join("");
  }

  function mountSSM(el, opts) {
    if (!base.parseTopology || !M.parseNet) { el.textContent = "The PIM-SSM demo needs routing.js and mcast.js (load them before ssm.js)."; return; }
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
      var inp = document.createElement("input"); inp.type = "text"; inp.value = vals[f.key] === null ? "" : vals[f.key];
      lab.appendChild(inp); controls.appendChild(lab); inputs[f.key] = inp;
      inp.addEventListener("change", reset);
    });
    var buttons = document.createElement("div"); buttons.className = "rt-buttons";
    var bAll = document.createElement("button"), bTree = document.createElement("button"), selTree = document.createElement("select"), bReset = document.createElement("button");
    selTree.setAttribute("aria-label", "Source of the tree");
    bAll.textContent = "Process everything pending"; bTree.textContent = "Show the multicast tree of"; bReset.textContent = "Reset";
    buttons.appendChild(bAll); buttons.appendChild(bTree); buttons.appendChild(selTree); buttons.appendChild(bReset);
    var hint = document.createElement("div"); hint.className = "rt-small";
    hint.innerHTML = "PIM-SSM: source trees, no flooding, no rendez-vous point. A receiver subscribes to a channel (S,G) with an IGMPv3 report (<b>I</b> bubble, check boxes below): the router creates the (S,G) state with the interface towards S (the RPF interface) as iif and sends a <b>Join</b>(S,G) (<b>J</b> bubble) to its RPF neighbour, hop by hop up to the router of the source. " +
      "<b>Click a router</b> to process one pending item of its queue. <b>Click a PC</b> to make it send a data packet as a source (<b>D</b>): the packet follows the oif lists, and is dropped where there is no state. Unsubscribing sends Prunes (<b>P</b>) towards the source. <b>Click a link</b> to fail or repair it: the routers whose RPF neighbour changes join the new one and prune the old one. " +
      "Costs can be asymmetric (R1-R2:2/5), the link is then drawn as two arrows.";
    var err = document.createElement("div"); err.className = "rt-err";
    var netDiv = document.createElement("div"), treeDiv = document.createElement("div"), status = document.createElement("div"); status.className = "rt-status";
    treeDiv.className = "ss-treeinfo rt-small"; treeDiv.style.display = "none";
    var panel = document.createElement("div"); panel.className = "rt-linkedit";
    panel.innerHTML = '<span class="rt-ltitle"></span> <button type="button" class="rt-lfail">Fail the link</button> <button type="button" class="rt-lrestore">Repair the link</button> <button type="button" class="rt-lclose">Close</button>';
    var subsDiv = document.createElement("div"), cardsDiv = document.createElement("div"), logDiv = document.createElement("div"); logDiv.className = "rt-log";
    [controls, hint, buttons, err, netDiv, treeDiv, panel, subsDiv, status, logDiv, cardsDiv].forEach(function (x) { el.appendChild(x); });

    var sim = null, pp = null;
    function log(h) { var d = document.createElement("div"); d.className = "rt-entry"; d.innerHTML = h; logDiv.appendChild(d); logDiv.scrollTop = logDiv.scrollHeight; }
    function linesHtml(lines) { return lines.map(function (l) { return "<div class='ss-" + (l.kind === "drop" ? "drop" : l.kind === "prune" ? "prunel" : l.kind === "join" ? "joinl" : l.kind === "ok" ? "okl" : l.kind === "deliver" ? "deliver" : l.kind === "data" || l.kind === "send" ? "datal" : "infol") + "'>" + esc(l.text) + "</div>"; }).join(""); }

    function uniHtml(r) {
      var o = ["<div class='rt-small'><b>Unicast routing table</b> (converged)</div><table class='ss-t'><tr><th>destination</th><th>next hop</th><th>cost</th></tr>"];
      M.uniTable(sim, r).forEach(function (x) { o.push("<tr><td>" + esc(x.dest) + (x.kind === "pc" ? " <span class='rt-small'>(host)</span>" : "") + "</td><td>" + (x.direct ? "directly connected" : x.next ? esc(x.next) : "<span class='ss-drop'>unreachable</span>") + (x.ties.length ? " <span class='rt-small'>(equal cost via " + x.ties.map(esc).join(", ") + ")</span>" : "") + "</td><td>" + (x.cost >= INF ? "∞" : x.cost) + "</td></tr>"); });
      o.push("</table>");
      return o.join("");
    }
    function mrouteHtml(r) {
      var rows = stateRows(sim, r), o = ["<div class='rt-small'><b>Multicast state</b></div><table class='ss-t'><tr><th>(S,G)</th><th>iif</th><th>oif</th></tr>"];
      rows.forEach(function (e) {
        var pc = pcBy2(sim, e.s);
        o.push("<tr><td>(" + dotOf(pc) + esc(e.s) + ", " + esc(e.g) + ")</td><td>" + (e.iif.kind === "none" ? "<span class='ss-drop'>none (no route)</span>" : esc(e.iif.name)) + "</td><td>" + oifRows(e).map(function (x) { return "<b>" + esc(x.name) + "</b>"; }).join(", ") + "</td></tr>");
      });
      if (!rows.length) o.push("<tr><td colspan='3'>no state</td></tr>");
      o.push("</table>");
      return o.join("");
    }
    function itemText(it) {
      var pc = pcBy2(sim, it.s), who = esc(it.from.name);
      if (it.type === "igmp") return dotOf(pc) + "IGMP " + (it.op === "report" ? "report INCLUDE (" + esc(it.s) + ")" : "leave (" + esc(it.s) + ")") + " from " + who;
      if (it.type === "data") return dotOf(pc) + "data #" + it.id + " (" + esc(it.s) + ") from " + who;
      return dotOf(pc) + (it.type === "join" ? "Join" : "Prune") + "(" + esc(it.s) + ") from " + who;
    }
    function queueHtml(r) {
      var q = sim.queue[r];
      return "<div class='rt-small'><b>Pending</b>: " + (q.length ? q.map(function (it, i) { return (i ? ", " : "") + (i === 0 ? "<b>next → </b>" : "") + itemText(it); }).join("") : "nothing") + "</div>";
    }
    function cardsHtml() {
      var o = ['<div class="ss-cards">'];
      sim.net.routers.forEach(function (r) { o.push('<div class="ss-card" data-card="' + esc(r) + '"><h4>' + esc(r) + (M.pcsAt(sim, r).length ? " <span class='rt-small'>(hosts: " + M.pcsAt(sim, r).map(function (p) { return esc(p.name); }).join(", ") + ")</span>" : "") + "</h4>" + queueHtml(r) + mrouteHtml(r) + uniHtml(r) + "</div>"); });
      o.push("</div>");
      return o.join("");
    }
    function subsHtml() {
      var o = ["<div class='rt-small'><b>Subscriptions</b> (IGMPv3 reports of the receivers): a check box subscribes the PC of the row to the channel (S,G) of the column; <i>received</i> counts the data packets delivered.</div><table class='ss-t ss-subs'><tr><th>receiver \\ source</th>" + sim.pcs.map(function (p) { return "<th>" + dotOf(p) + esc(p.name) + "</th>"; }).join("") + "</tr>"];
      sim.pcs.forEach(function (rc) {
        o.push("<tr><th>" + dotOf(rc) + esc(rc.name) + "</th>" + sim.pcs.map(function (src) {
          if (src === rc) return "<td>–</td>";
          var n = receivedCount(sim, rc.name, src.name);
          return "<td><label><input type='checkbox' data-sub='" + esc(rc.name + "|" + src.name) + "'" + (sim.subs[rc.name][src.name] ? " checked" : "") + "></label>" + (n ? " <span class='rt-small'>(received " + n + ")</span>" : "") + "</td>";
        }).join("") + "</tr>");
      });
      o.push("</table>");
      return o.join("");
    }
    function treeHtml() {
      var s0 = sim.showTree, pc = pcBy2(sim, s0), t = treeOf(sim, s0), id = idealTree(sim, s0), key = function (x) { return x.from + ">" + x.to; }, ik = {}, rk = {};
      id.edges.forEach(function (x) { ik[key(x)] = 1; }); t.edges.forEach(function (x) { rk[key(x)] = 1; });
      var missing = id.edges.filter(function (x) { return !rk[key(x)]; }), extra = t.edges.filter(function (x) { return !ik[key(x)]; });
      var txt = function (a) { return a.map(function (x) { return esc(x.from) + "→" + esc(x.to); }).join(", "); };
      var o = ["<b>Tree of (" + dotOf(pc) + esc(s0) + ", " + esc(sim.group) + ")</b> in the multicast state (thick arrows): "];
      o.push(t.edges.length ? txt(t.edges) + "; receivers reached: " + (t.reached.length ? t.reached.map(esc).join(", ") : "none") + "." : "no router has a confirmed (S,G) state along a path from the source router.");
      o.push(" <b>Ideal tree</b> (shortest paths from the source to the routers of its subscribers, dashed where the state does not have it yet): " + (id.edges.length ? txt(id.edges) : "no subscriber") + (id.unreachable.length ? "; unreachable: " + id.unreachable.map(esc).join(", ") : "") + ".");
      o.push(missing.length || extra.length ? (missing.length ? " Missing in the state: " + txt(missing) + " (Joins pending)." : "") + (extra.length ? " Not in the ideal tree (stale, a Prune is pending): " + txt(extra) + "." : "") : " The state follows the ideal tree.");
      return o.join("");
    }
    function refresh() {
      netDiv.innerHTML = svgOf(sim, pp);
      var l = sim.selLink !== null && sim.selLink !== undefined ? sim.net.links[sim.selLink] : null;
      panel.classList.toggle("rt-open", !!l);
      if (l) { panel.querySelector(".rt-ltitle").innerHTML = "<b>Link " + esc(l.a) + "–" + esc(l.b) + "</b> (" + esc(l.a) + "→" + esc(l.b) + ": " + l.cost + ", " + esc(l.b) + "→" + esc(l.a) + ": " + l.rcost + ")" + (l.down ? ", <span class='rt-news'>failed</span>" : "") + "."; panel.querySelector(".rt-lfail").disabled = !!l.down; panel.querySelector(".rt-lrestore").disabled = !l.down; }
      treeDiv.style.display = sim.showTree ? "" : "none"; treeDiv.innerHTML = sim.showTree ? treeHtml() : "";
      bTree.textContent = sim.showTree ? "Hide the multicast tree" : "Show the multicast tree of";
      subsDiv.innerHTML = subsHtml(); cardsDiv.innerHTML = cardsHtml();
      var n = pendingTotal(sim);
      status.textContent = n ? n + " item" + (n === 1 ? "" : "s") + " pending: click the routers (bubbles)." : "Nothing pending.";
    }
    function reset() {
      var net = parseNet(inputs.links.value, inputs.positions.value), errs = net.errors.slice(), pcs = { pcs: [], errors: [] }, sb = { subs: {}, errors: [] };
      if (!errs.length) {
        pcs = parsePcs(inputs.pcs.value, net.routers);
        if (!pcs.errors.length) sb = parseSubs(inputs.subscriptions.value, pcs.pcs);
        errs = errs.concat(pcs.errors, sb.errors);
        if (!validGroup(inputs.group.value.trim())) errs.push("Group: expected an SSM address 232.0.0.0 - 232.255.255.255, got '" + inputs.group.value + "'");
      }
      if (errs.length) { err.textContent = errs.join("\n"); return; }
      var sm = makeSim(net, pcs.pcs, inputs.group.value.trim(), sb.subs);
      if (!connectivity(sm)) { err.textContent = "The network must be connected (the unicast routing has converged)."; return; }
      err.textContent = ""; sim = sm; sim.selLink = null; sim.showTree = null; pp = pcPositions(net, pcs.pcs);
      selTree.innerHTML = pcs.pcs.map(function (p) { return "<option>" + esc(p.name) + "</option>"; }).join("");
      logDiv.innerHTML = "";
      log("Ready. The unicast routing tables are shown under each router." + (pendingTotal(sim) ? " The subscriptions of the receivers are IGMP reports waiting in the queues of their routers: click the routers to build the trees." : " Subscribe a receiver with the check boxes."));
      refresh();
    }
    function target(ev) {
      var g = ev.target; while (g && g !== netDiv && !(g.getAttribute && (g.getAttribute("data-r") || g.getAttribute("data-pc") || g.getAttribute("data-l") !== null))) g = g.parentNode;
      return g && g !== netDiv ? g : null;
    }
    function activate(g) {
      if (g.getAttribute("data-pc")) { var r0 = send(sim, g.getAttribute("data-pc")); log(linesHtml(r0.lines)); refresh(); return; }
      if (g.getAttribute("data-l") !== null) { var i = parseInt(g.getAttribute("data-l"), 10); sim.selLink = sim.selLink === i ? null : i; refresh(); return; }
      var res = step(sim, g.getAttribute("data-r")); log(linesHtml(res.lines)); refresh();
    }
    function linkOp(up) {
      var l = sim.net.links[sim.selLink], r = setLinkUp(sim, l.a, l.b, up);
      if (!r) return;
      log(linesHtml(r.lines)); refresh();
    }
    netDiv.addEventListener("click", function (ev) { var g = target(ev); if (g) activate(g); });
    netDiv.addEventListener("keydown", function (ev) { if (ev.key !== "Enter" && ev.key !== " ") return; var g = target(ev); if (g) { ev.preventDefault(); activate(g); } });
    panel.querySelector(".rt-lfail").addEventListener("click", function () { linkOp(false); });
    panel.querySelector(".rt-lrestore").addEventListener("click", function () { linkOp(true); });
    panel.querySelector(".rt-lclose").addEventListener("click", function () { sim.selLink = null; refresh(); });
    subsDiv.addEventListener("change", function (ev) {
      var c = ev.target; if (!c.getAttribute || !c.getAttribute("data-sub")) return;
      var parts = c.getAttribute("data-sub").split("|"), r = subscribe(sim, parts[0], parts[1], c.checked);
      if (r) log(linesHtml(r.lines));
      refresh();
    });
    bAll.addEventListener("click", function () {
      var rs = runAll(sim);
      if (!rs.length) { log("Nothing is pending."); return; }
      log("<b>Processing " + rs.length + " pending item" + (rs.length === 1 ? "" : "s") + ":</b>" + rs.map(function (x) { return "<div class='rt-entry'>" + linesHtml(x.res.lines) + "</div>"; }).join(""));
      refresh();
    });
    bTree.addEventListener("click", function () { sim.showTree = sim.showTree ? null : selTree.value; refresh(); });
    selTree.addEventListener("change", function () { if (sim.showTree) { sim.showTree = selTree.value; refresh(); } });
    bReset.addEventListener("click", reset);
    reset();
  }

  ProtoDemo.ssmMount = mountSSM;
  ProtoDemo.protocols.ssm = mountSSM;
  function autoMount() {
    var nodes = document.querySelectorAll(".protocol-demo[data-protocol]");
    Array.prototype.forEach.call(nodes, function (el) {
      if (el.getAttribute("data-protocol") === "ssm" && !el.getAttribute("data-mounted")) { el.setAttribute("data-mounted", "1"); mountSSM(el); }
    });
  }
  if (typeof document !== "undefined") {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", autoMount);
    else autoMount();
  }
})(typeof window !== "undefined" ? window : this);

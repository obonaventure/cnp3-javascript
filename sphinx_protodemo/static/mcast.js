/*
 * Multicast routing, step 1: PIM dense mode (RFC 3973), flood and prune. All the links are point-to-point (also the links between the routers and the PCs): no LAN, so no
 * Assert, no Prune Override, no Join suppression, no designated router.
 *
 * The unicast routing has converged and its tables are shown (shortest paths; among equal paths the neighbour with the lowest name). Two kinds of nodes: PCs (hosts, sources and
 * possibly receivers of the group) and routers.
 *   - a click on a PC makes it send a data packet for (S, G), S = the PC, to its first router; the packet waits in the queue of the router;
 *   - a click on a router processes ONE pending packet or message of this router:
 *       data packet received from a neighbour that is not the RPF neighbour (the next hop of the unicast route towards S): dropped (reverse path forwarding check) and the router
 *         sends a Prune(S, G) to the neighbour, which stops sending on this link;
 *       data packet received from the RPF neighbour: the (S, G) state is created if needed (iif = the interface the packet came from, oif = every other interface, but the
 *         links to the PCs that are not members of G), and a copy is queued at every neighbour of the oif list (delivered to the member PCs); a router whose oif list is empty sends
 *         a Prune(S, G) to its upstream router;
 *       Prune(S, G) from a neighbour: the interface is removed from the oif list; when the oif list becomes empty, the router prunes towards its own upstream router.
 *   - "Expire the prunes" re-floods: the pruned interfaces are put back in the oif lists (prune timers).
 *   - asymmetric link costs (R1-R2:2/5): each router uses its own unicast route towards S for the RPF check;
 *   - a link can fail (and be repaired): the unicast tables are recomputed, the messages in flight on the link are lost, the (S,G) states whose RPF interface is no longer the iif are removed,
 *     the failed interface is removed from the oif lists (and the router prunes if its list is empty).
 * Not done in this step: Graft, prune timers (the button expires them all), Hello and neighbour discovery, IGMP (membership is a flag), State Refresh, sparse mode (PIM-SM, shared trees).
 *
 * Plain functions (parsePcs, makeSim, uniTable, rpf, send, step, ...) tested outside a browser (tests/mcast.js), then the page (mountMcast).
 * Depends on routing.js for the parser of the links and the common CSS.
 */
(function (global) {
  "use strict";
  var ProtoDemo = global.ProtoDemo || (global.ProtoDemo = { protocols: {} });
  var base = ProtoDemo.routing || {};

  var DEFAULT_LINKS = "R1-R2:1, R1-R3:1, R2-R3:1, R2-R4:1, R3-R5:1, R4-R5:1, R4-R6:1, R5-R6:1";
  var DEFAULT_POSITIONS = "R1:90,180; R2:230,70; R3:230,290; R4:400,70; R5:400,290; R6:550,180";
  var DEFAULT_PCS = "pc1: R1, pc2: R3, pc3: R4, pc4: R6";
  var DEFAULT_RECEIVERS = "pc4";
  var DEFAULT_GROUP = "224.1.1.1";
  var COLORS = ["#d1242f", "#1f6feb", "#1a8f3c", "#bf8700", "#8250df", "#0a7ea4", "#bc4c00", "#6e7781"];
  var INF = 1e9, RADIUS = 22;

  function esc(s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;"); }

  // ------------------------------------------------------------------ parsing

  /** "pc1: R1, pc2: R3" -> {pcs: [{name, router}], errors} */
  function parsePcs(text, routers) {
    var pcs = [], errors = [], seen = {};
    String(text || "").split(/[,;\n]+/).forEach(function (item) {
      item = item.trim(); if (!item) return;
      var m = /^([A-Za-z][A-Za-z0-9_-]*)\s*:\s*([A-Za-z0-9]+)$/.exec(item);
      if (!m) { errors.push("PCs: expected 'pc1: R1', got '" + item + "'"); return; }
      if (routers.indexOf(m[1]) >= 0) { errors.push("PCs: " + m[1] + " is also the name of a router"); return; }
      if (routers.indexOf(m[2]) < 0) { errors.push("PCs: " + m[1] + " is attached to the unknown router " + m[2]); return; }
      if (seen[m[1]]) { errors.push("PCs: " + m[1] + " appears twice"); return; }
      seen[m[1]] = 1; pcs.push({ name: m[1], router: m[2], color: COLORS[pcs.length % COLORS.length] });
    });
    if (!pcs.length && !errors.length) errors.push("PCs: give at least one PC");
    if (pcs.length > 8) errors.push("At most 8 PCs");
    return { pcs: pcs, errors: errors };
  }
  function parseReceivers(text, pcs) {
    var out = [], errors = [];
    String(text || "").split(/[,;\s]+/).forEach(function (x) {
      if (!x) return;
      if (!pcs.some(function (p) { return p.name === x; })) { errors.push("Receivers: unknown PC " + x); return; }
      if (out.indexOf(x) < 0) out.push(x);
    });
    return { list: out, errors: errors };
  }
  function validGroup(g) {
    var m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(g);
    return !!m && +m[1] >= 224 && +m[1] <= 239 && [m[2], m[3], m[4]].every(function (x) { return +x <= 255; });
  }

  // ------------------------------------------------------------------ unicast routing (converged)

  /** "R1-R2:2/5": the cost is 2 from R1 to R2 and 5 from R2 to R1 (without /5 both are 2); positions as in routing.js */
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
    n.links.forEach(function (l) { l.rcost = rev[l.a + "-" + l.b] !== undefined ? rev[l.a + "-" + l.b] : l.cost; l.down = false; });
    return n;
  }
  /** the cost of the link from u to v (INF if there is no link or if it has failed) */
  function dirCost(net, u, v) {
    var c = INF;
    net.links.forEach(function (l) {
      if (l.down) return;
      if (l.a === u && l.b === v) c = Math.min(c, l.cost);
      else if (l.a === v && l.b === u) c = Math.min(c, l.rcost);
    });
    return c;
  }
  function allPairs(net) {
    var R = net.routers, d = {};
    R.forEach(function (a) { d[a] = {}; R.forEach(function (b) { d[a][b] = a === b ? 0 : dirCost(net, a, b); }); });
    R.forEach(function (k) { R.forEach(function (i) { R.forEach(function (j) { if (d[i][k] + d[k][j] < d[i][j]) d[i][j] = d[i][k] + d[k][j]; }); }); });
    return d;
  }
  /** the neighbours of the router (the links that have failed do not count) */
  function routerNeighbours(net, r) {
    var out = [];
    net.links.forEach(function (l) { if (l.down) return; if (l.a === r) out.push(l.b); else if (l.b === r) out.push(l.a); });
    return out.sort();
  }
  function findLink(net, a, b) { return net.links.filter(function (l) { return (l.a === a && l.b === b) || (l.a === b && l.b === a); })[0] || null; }

  // ------------------------------------------------------------------ the simulation

  function makeSim(net, pcs, group, members) {
    var sim = { net: net, pcs: pcs, group: group, members: {}, dist: allPairs(net), state: {}, queue: {}, received: {}, seq: 1, sent: {}, steps: 0 };
    net.routers.forEach(function (r) { sim.state[r] = {}; sim.queue[r] = []; });
    pcs.forEach(function (p) { sim.members[p.name] = (members || []).indexOf(p.name) >= 0; sim.received[p.name] = []; });
    return sim;
  }
  function pcBy(sim, name) { return sim.pcs.filter(function (p) { return p.name === name; })[0] || null; }
  function pcsAt(sim, r) { return sim.pcs.filter(function (p) { return p.router === r; }); }
  function connectivity(sim) {
    var R = sim.net.routers;
    return R.every(function (a) { return R.every(function (b) { return sim.dist[a][b] < INF; }); });
  }

  /** the unicast next hops of router r towards the router d: all the equal-cost ones, the first (lowest name) is used */
  function nexts(sim, r, d) {
    if (r === d) return [];
    if (sim.dist[r][d] >= INF) return [];
    return routerNeighbours(sim.net, r).filter(function (n) { return dirCost(sim.net, r, n) + sim.dist[n][d] === sim.dist[r][d]; });
  }
  /** the routing table of the router: a row per router and per PC (the link to them): {dest, kind, next, cost, ties} */
  function uniTable(sim, r) {
    var rows = [];
    sim.net.routers.forEach(function (d) {
      if (d === r) return;
      var nh = nexts(sim, r, d);
      rows.push({ dest: d, kind: "router", next: nh[0] || null, cost: sim.dist[r][d] >= INF ? INF : sim.dist[r][d], ties: nh.slice(1) });
    });
    sim.pcs.forEach(function (p) {
      if (p.router === r) { rows.push({ dest: p.name, kind: "pc", next: p.name, cost: 1, ties: [], direct: true }); return; }
      var nh = nexts(sim, r, p.router);
      rows.push({ dest: p.name, kind: "pc", next: nh[0] || null, cost: sim.dist[r][p.router] >= INF ? INF : sim.dist[r][p.router] + 1, ties: nh.slice(1) });
    });
    return rows;
  }
  /** the RPF interface of the router for the source PC: {kind: "host" | "router", name, ties} (null if unreachable) */
  function rpf(sim, r, s) {
    var p = pcBy(sim, s);
    if (p.router === r) return { kind: "host", name: s, ties: [] };
    var nh = nexts(sim, r, p.router);
    return nh.length ? { kind: "router", name: nh[0], ties: nh.slice(1) } : null;
  }

  function entryOf(sim, r, s) { return sim.state[r][s] || null; }
  function activeOifs(entry) { return entry.oifs.filter(function (o) { return !o.pruned; }); }
  function same(a, b) { return a.kind === b.kind && a.name === b.name; }
  function ifaceText(i) { return i.name; }

  /** a PC sends a data packet for (itself, G) to its router */
  function send(sim, pcName) {
    var p = pcBy(sim, pcName), id = sim.seq++;
    sim.queue[p.router].push({ type: "data", s: pcName, id: id, from: { kind: "pc", name: pcName } });
    sim.sent[pcName] = (sim.sent[pcName] || 0) + 1;
    return { id: id, router: p.router, lines: [{ kind: "send", text: pcName + " sends the multicast data packet #" + id + " (" + pcName + ", " + sim.group + ") to its router " + p.router + "; it waits in the queue of " + p.router + "." }] };
  }

  function pruneLine(r, s, g, to, why) { return { kind: "prune", text: r + " sends a Prune(" + s + ", " + g + ") to " + to + " (" + why + "); it waits in the queue of " + to + "." }; }

  /** process the oldest pending item of the router; {item, lines, kind} (item null: nothing pending) */
  function step(sim, r) {
    var it = sim.queue[r].shift(), g = sim.group;
    if (!it) return { item: null, lines: [{ kind: "info", text: r + " has nothing to process." }], kind: "idle" };
    sim.steps++;
    var lines = [], res = { item: it, lines: lines, kind: "" };
    if (it.type === "prune") {
      var e = entryOf(sim, r, it.s), pr = it.from.name;
      lines.push({ kind: "prune", text: r + " processes the Prune(" + it.s + ", " + g + ") received from " + pr + "." });
      if (!e) { lines.push({ kind: "info", text: r + " has no (" + it.s + ", " + g + ") state: the Prune is ignored." }); res.kind = "ignored"; return res; }
      var o = e.oifs.filter(function (x) { return x.name === pr; })[0];
      if (!o) { lines.push({ kind: "info", text: pr + " is not in the oif list of (" + it.s + ", " + g + "): the Prune is ignored." }); res.kind = "ignored"; return res; }
      if (o.pruned) { lines.push({ kind: "info", text: "The interface " + pr + " was already pruned." }); res.kind = "ignored"; return res; }
      o.pruned = true; o.why = "Prune from " + pr;
      lines.push({ kind: "ok", text: r + " removes " + pr + " from the oif list of (" + it.s + ", " + g + ")." });
      res.kind = "pruned";
      if (!activeOifs(e).length) {
        if (e.iif.kind === "router") {
          sim.queue[e.iif.name].push({ type: "prune", s: it.s, id: it.id, from: { kind: "router", name: r } });
          lines.push({ kind: "info", text: "The oif list of (" + it.s + ", " + g + ") is now empty." }); lines.push(pruneLine(r, it.s, g, e.iif.name, "no downstream router and no member left"));
          res.sentPrune = e.iif.name;
        } else lines.push({ kind: "info", text: "The oif list is now empty, but the iif is the link to the source " + it.s + ": there is no upstream router to prune." });
      }
      return res;
    }
    // data packet
    var s = it.s, rp = rpf(sim, r, s), from = it.from.kind === "pc" ? { kind: "host", name: it.from.name } : it.from;
    lines.push({ kind: "data", text: r + " processes the data packet #" + it.id + " (" + s + ", " + g + ") received from " + ifaceText(from) + "." });
    if (!rp || !same(rp, from)) {
      lines.push({ kind: "drop", text: r + " drops the packet: it was not received on the shortest path towards " + s + " (the RPF interface of " + r + " for " + s + " is " + (rp ? ifaceText(rp) : "none") + (rp && rp.ties.length ? "; equal-cost paths via " + [rp.name].concat(rp.ties).join(" and ") + ", the lowest name is used" : "") + ")." });
      res.kind = "dropped";
      if (from.kind === "router") {
        sim.queue[from.name].push({ type: "prune", s: s, id: it.id, from: { kind: "router", name: r } });
        lines.push(pruneLine(r, s, g, from.name, "the link " + from.name + "–" + r + " is not on the shortest path tree of " + s));
        res.sentPrune = from.name;
      }
      return res;
    }
    var e2 = entryOf(sim, r, s);
    if (!e2) {
      e2 = sim.state[r][s] = { s: s, g: g, iif: { kind: from.kind, name: from.name }, oifs: [] };
      routerNeighbours(sim.net, r).forEach(function (n) { if (!(e2.iif.kind === "router" && e2.iif.name === n)) e2.oifs.push({ kind: "router", name: n, pruned: false, why: "" }); });
      pcsAt(sim, r).forEach(function (p) {
        if (e2.iif.kind === "host" && e2.iif.name === p.name) return;
        e2.oifs.push(sim.members[p.name] ? { kind: "host", name: p.name, pruned: false, why: "" } : { kind: "host", name: p.name, pruned: true, why: "no member of " + g });
      });
      lines.push({ kind: "ok", text: r + " creates the state (" + s + ", " + g + "): iif = " + ifaceText(e2.iif) + ", oif = " + (activeOifs(e2).length ? activeOifs(e2).map(ifaceText).join(", ") : "empty") + (e2.oifs.some(function (o) { return o.pruned; }) ? " (" + e2.oifs.filter(function (o) { return o.pruned; }).map(function (o) { return o.name + ": " + o.why; }).join(", ") + ")" : "") + "." });
      res.created = true;
    } else lines.push({ kind: "info", text: r + " already has the state (" + s + ", " + g + "): iif = " + ifaceText(e2.iif) + "." });
    var out = activeOifs(e2);
    res.kind = "forwarded"; res.forwarded = [];
    out.forEach(function (o) {
      if (o.kind === "router") {
        sim.queue[o.name].push({ type: "data", s: s, id: it.id, from: { kind: "router", name: r } });
        lines.push({ kind: "ok", text: r + " forwards a copy of the packet #" + it.id + " to " + o.name + "; it waits in the queue of " + o.name + "." });
      } else {
        sim.received[o.name].push(it.id);
        lines.push({ kind: "deliver", text: r + " delivers the packet #" + it.id + " on the link to " + o.name + ": " + o.name + " receives it (member of " + g + ")." });
      }
      res.forwarded.push(o.name);
    });
    if (!out.length) {
      res.kind = "nocopy";
      if (e2.iif.kind === "router") {
        sim.queue[e2.iif.name].push({ type: "prune", s: s, id: it.id, from: { kind: "router", name: r } });
        lines.push({ kind: "info", text: "The oif list is empty: " + r + " has no downstream router and no member." });
        lines.push(pruneLine(r, s, g, e2.iif.name, "nobody wants the traffic"));
        res.sentPrune = e2.iif.name;
      } else lines.push({ kind: "info", text: "The oif list is empty, and the iif is the link to the source: nothing to forward and nobody to prune." });
    }
    return res;
  }

  function pendingTotal(sim) { var n = 0; sim.net.routers.forEach(function (r) { n += sim.queue[r].length; }); return n; }
  /** process everything pending (first router with a pending item, in alphabetical order, until nothing remains); returns the results */
  function runAll(sim, max) {
    var out = [], limit = max || 1000;
    while (pendingTotal(sim) > 0 && out.length < limit) {
      var r = sim.net.routers.filter(function (x) { return sim.queue[x].length; })[0];
      out.push({ router: r, res: step(sim, r) });
    }
    return out;
  }
  /** the prune timers expire: the pruned interfaces are put back in the oif lists (except the links to PCs without member) */
  function expirePrunes(sim) {
    var n = 0;
    sim.net.routers.forEach(function (r) {
      Object.keys(sim.state[r]).forEach(function (s) {
        sim.state[r][s].oifs.forEach(function (o) {
          if (!o.pruned) return;
          if (o.kind === "host" && !sim.members[o.name]) return;
          o.pruned = false; o.why = ""; n++;
        });
      });
    });
    return n;
  }
  /**
   * the link a-b fails (up = false) or is repaired: the unicast routing tables are recomputed, then
   *   - the messages of the failed link that are still waiting are lost;
   *   - an (S,G) state is flushed if its iif is no longer the RPF interface (the route towards S changed or disappeared);
   *   - otherwise the failed interface is removed from its oif list; when the list is empty the router prunes upstream;
   *   - when the link is repaired, the new neighbour is added to the oif lists of the states of the two routers (PIM-DM floods to a new neighbour);
   *     the states whose RPF interface changed are flushed.
   * {changed, lost: [{router, item}], flushed: [{router, s, why}], removed: [{router, s, oif}], added, pruned: [{router, s, to}], lines}
   */
  function setLinkUp(sim, a, b, up) {
    var l = findLink(sim.net, a, b), g = sim.group;
    if (!l || !!l.down === !up) return null;
    l.down = !up; sim.dist = allPairs(sim.net);
    var res = { changed: true, up: up, lost: [], flushed: [], removed: [], added: [], pruned: [], lines: [] }, lines = res.lines;
    lines.push({ kind: up ? "ok" : "drop", text: "The link " + a + "–" + b + (up ? " is repaired" : " fails") + ". The unicast routing tables are recomputed (" + a + "→" + b + ": " + l.cost + ", " + b + "→" + a + ": " + l.rcost + ")." });
    if (!up) {
      [a, b].forEach(function (r) {
        var o = r === a ? b : a;
        sim.queue[r] = sim.queue[r].filter(function (it) {
          if (it.from.kind === "router" && it.from.name === o) { res.lost.push({ router: r, item: it }); lines.push({ kind: "drop", text: "The " + (it.type === "prune" ? "Prune(" + it.s + ", " + g + ")" : "data packet #" + it.id + " (" + it.s + ", " + g + ")") + " that " + o + " sent to " + r + " is lost with the link." }); return false; }
          return true;
        });
      });
    }
    sim.net.routers.forEach(function (r) {
      Object.keys(sim.state[r]).sort().forEach(function (s) {
        var e = sim.state[r][s], rp = rpf(sim, r, s);
        if (!rp || !same(rp, e.iif)) {
          delete sim.state[r][s];
          var why = !rp ? "there is no route towards " + s + " any more" : "its RPF interface towards " + s + " is now " + rp.name + " (it was " + e.iif.name + ")";
          res.flushed.push({ router: r, s: s, why: why });
          lines.push({ kind: "drop", text: r + " removes the state (" + s + ", " + g + "): " + why + "." });
          return;
        }
        if (!up && (r === a || r === b)) {
          var o2 = r === a ? b : a, oi = e.oifs.filter(function (x) { return x.kind === "router" && x.name === o2; })[0];
          if (oi) {
            e.oifs = e.oifs.filter(function (x) { return x !== oi; });
            res.removed.push({ router: r, s: s, oif: o2 });
            lines.push({ kind: "drop", text: r + " removes the interface " + o2 + " from the oif list of (" + s + ", " + g + "): the link is down." });
            if (!activeOifs(e).length && e.iif.kind === "router") {
              sim.queue[e.iif.name].push({ type: "prune", s: s, id: 0, from: { kind: "router", name: r } });
              res.pruned.push({ router: r, s: s, to: e.iif.name });
              lines.push(pruneLine(r, s, g, e.iif.name, "the oif list is now empty"));
            }
          }
        }
        if (up && (r === a || r === b)) {
          var o3 = r === a ? b : a;
          if (!(e.iif.kind === "router" && e.iif.name === o3) && !e.oifs.some(function (x) { return x.kind === "router" && x.name === o3; })) {
            e.oifs.push({ kind: "router", name: o3, pruned: false, why: "" });
            res.added.push({ router: r, s: s, oif: o3 });
            lines.push({ kind: "ok", text: r + " adds the new neighbour " + o3 + " to the oif list of (" + s + ", " + g + ")." });
          }
        }
      });
    });
    if (!res.flushed.length && !res.removed.length && !res.lost.length && !res.added.length) lines.push({ kind: "info", text: "No (S,G) state is affected." });
    else if (!up) lines.push({ kind: "info", text: "The interfaces that were pruned on the new paths stay pruned until the prune timers expire (Graft is not implemented): use ‘Expire the prunes’ to flood again." });
    return res;
  }

  /**
   * the multicast tree of the source as it is in the (S,G) states: the edges parent -> child that are really used (the parent has the child in its oif list, not pruned, and the child
   * has the parent as iif), from the router of the source; {edges: [{from, to, host}], routers, reached: [member PCs that the tree reaches]}
   */
  function treeOf(sim, s) {
    var p = pcBy(sim, s), edges = [], routers = [], reached = [], todo = [p.router], seen = {};
    if (!entryOf(sim, p.router, s)) return { edges: edges, routers: routers, reached: reached };
    seen[p.router] = 1;
    while (todo.length) {
      var r = todo.shift(), e = entryOf(sim, r, s);
      routers.push(r);
      activeOifs(e).forEach(function (o) {
        if (o.kind === "host") { edges.push({ from: r, to: o.name, host: true }); reached.push(o.name); return; }
        var ce = entryOf(sim, o.name, s);
        if (!ce || !(ce.iif.kind === "router" && ce.iif.name === r)) return;
        edges.push({ from: r, to: o.name, host: false });
        if (!seen[o.name]) { seen[o.name] = 1; todo.push(o.name); }
      });
    }
    return { edges: edges, routers: routers, reached: reached.sort() };
  }
  /** the ideal tree of the source: the union of the shortest paths (reverse paths, each router uses its RPF neighbour) from the source to the routers of the members */
  function idealTree(sim, s) {
    var p = pcBy(sim, s), edges = {}, unreachable = [];
    sim.pcs.forEach(function (m) {
      if (!sim.members[m.name] || m.name === s) return;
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

  /** a PC becomes (or stops being) a member of the group: the interface towards the PC in the existing state is updated (no Graft: see the README) */
  function setMember(sim, pcName, on) {
    var p = pcBy(sim, pcName);
    if (!p || sim.members[pcName] === on) return false;
    sim.members[pcName] = on;
    Object.keys(sim.state[p.router]).forEach(function (s) {
      sim.state[p.router][s].oifs.forEach(function (o) {
        if (o.kind !== "host" || o.name !== pcName) return;
        if (on && o.pruned && o.why.indexOf("no member") === 0) { o.pruned = false; o.why = ""; }
        if (!on && !o.pruned) { o.pruned = true; o.why = "no member of " + sim.group; }
      });
    });
    return true;
  }
  /** the interfaces of (S, G) at a router in a stable order */
  function oifRows(entry) { return entry.oifs.slice().sort(function (a, b) { return a.kind === b.kind ? (a.name < b.name ? -1 : 1) : (a.kind === "router" ? -1 : 1); }); }
  function stateRows(sim, r) { return Object.keys(sim.state[r]).sort().map(function (s) { return sim.state[r][s]; }); }

  ProtoDemo.mcast = {
    DEFAULT_LINKS: DEFAULT_LINKS, DEFAULT_POSITIONS: DEFAULT_POSITIONS, DEFAULT_PCS: DEFAULT_PCS, DEFAULT_RECEIVERS: DEFAULT_RECEIVERS, DEFAULT_GROUP: DEFAULT_GROUP,
    parsePcs: parsePcs, parseReceivers: parseReceivers, validGroup: validGroup, makeSim: makeSim, connectivity: connectivity, pcBy: pcBy, pcsAt: pcsAt, routerNeighbours: routerNeighbours,
    parseNet: parseNet, allPairs: allPairs, dirCost: dirCost, findLink: findLink, setLinkUp: setLinkUp, INF: INF, uniTable: uniTable, rpf: rpf, nexts: nexts, send: send, step: step, runAll: runAll, expirePrunes: expirePrunes, setMember: setMember, entryOf: entryOf, activeOifs: activeOifs,
    treeOf: treeOf, idealTree: idealTree, oifRows: oifRows, stateRows: stateRows, pendingTotal: pendingTotal
  };

  // ------------------------------------------------------------------ the page

  var CSS = [
    ".mc-link{cursor:pointer}.mc-link .rt-hit{stroke:transparent;stroke-width:14}.mc-link.mc-sel .rt-vis{stroke-width:7}.mc-link .mc-la{stroke-width:3}.mc-link.mc-dead .rt-vis{stroke:var(--rt-news);stroke-dasharray:7 6}.mc-link .rt-vis{stroke:var(--rt-link);stroke-width:4}.mc-link .rt-cbg{fill:var(--mc-bg,#fff);stroke:var(--rt-link)}.mc-link .rt-cost{font-size:12px;fill:currentColor}.rt{--mc-bg:#fff}@media (prefers-color-scheme:dark){.rt{--mc-bg:#222}}",
    ".mc-hl{stroke:var(--rt-link);stroke-width:3}",
    ".mc-node{cursor:pointer}.mc-node .rt-circ{fill:var(--mc-bg);stroke:var(--rt-link);stroke-width:3}.mc-node .rt-name{font-weight:700;fill:currentColor;font-size:14px}.mc-node.mc-pend .rt-circ{stroke:var(--rt-msg);stroke-width:7}",
    ".mc-pc{cursor:pointer}.mc-pc rect{fill:var(--mc-bg);stroke-width:4}.mc-pc text{fill:currentColor;font-size:12px;font-weight:700}.mc-pc .mc-sub{font-weight:400;font-size:10px}",
    ".mc-arrow,.mc-cut,.mc-msg,.mc-ideal{pointer-events:none}.mc-arrow.mc-tree{stroke-width:4.5}.mc-ideal{fill:none;stroke-width:4;stroke-dasharray:3 6;opacity:.85}.mc-arrow{fill:none;stroke-width:3.5}.mc-cut{font-size:15px;font-weight:700;fill:var(--rt-news)}.mc-msg circle{stroke-width:2.5}.mc-msg text{font-size:10px;font-weight:700;fill:#fff}.mc-msg.mc-prune circle{fill:var(--mc-bg);stroke:var(--rt-news)}.mc-msg.mc-prune text{fill:var(--rt-news)}",
    ".mc-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:.6em}.mc-card{border:1px solid rgba(128,128,128,.45);border-radius:8px;padding:.3em .6em}.mc-card h4{margin:.1em 0}",
    ".mc-t{border-collapse:collapse;font-size:.85em;margin:.2em 0;width:100%}.mc-t th,.mc-t td{border:1px solid rgba(128,128,128,.35);padding:.1em .4em;text-align:left}.mc-pruned{text-decoration:line-through;opacity:.7}",
    ".mc-drop{color:var(--rt-news);font-weight:700}.mc-prunel{color:var(--vp-amber,#bf8700);font-weight:700}.mc-okl{color:var(--rt-up)}.mc-deliver{color:var(--rt-up);font-weight:700}.mc-datal{font-weight:700}",
    ".mc-dot{display:inline-block;width:.8em;height:.8em;border-radius:50%;margin-right:.25em;vertical-align:-1px}.mc-recv{display:inline-block;margin-right:1em}"
  ].join("\n");
  function injectCss() {
    if (base.injectCss) base.injectCss();
    if (typeof document === "undefined" || document.getElementById("mc-css")) return;
    var st = document.createElement("style"); st.id = "mc-css"; st.textContent = CSS; document.head.appendChild(st);
  }
  var FIELDS = [
    { key: "links", label: "Links between the routers with their cost: R1-R2:1, … (at most 8 routers); R1-R2:2/5 = cost 2 from R1 to R2 and 5 from R2 to R1", attr: "links", def: DEFAULT_LINKS, wide: 1 },
    { key: "positions", label: "Router positions (optional): R1:x,y; R2:x,y … in a 700 × 360 area", attr: "positions", def: null, wide: 1 },
    { key: "pcs", label: "PCs and their router: pc1: R1, pc2: R3, …", attr: "pcs", def: DEFAULT_PCS, wide: 1 },
    { key: "receivers", label: "PCs that are members of the group at the start (can be changed below)", attr: "receivers", def: DEFAULT_RECEIVERS },
    { key: "group", label: "Multicast group", attr: "group", def: DEFAULT_GROUP }
  ];
  function dotOf(p) { return "<span class='mc-dot' style='background:" + p.color + "'></span>"; }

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
    return { x: p.x + dx * t - dy / len * off, y: p.y + dy * t + dx / len * off };
  }

  function svgOf(sim, pp) {
    var net = sim.net, o = ['<svg viewBox="0 0 700 360" width="100%" role="img" aria-label="Network"><defs>'];
    sim.pcs.forEach(function (p, i) { o.push('<marker id="mc-t' + i + '" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="15" markerHeight="15" markerUnits="userSpaceOnUse" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="' + p.color + '"/></marker>'); });
    sim.pcs.forEach(function (p, i) { o.push('<marker id="mc-a' + i + '" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="' + p.color + '"/></marker>'); });
    o.push('<marker id="mc-la" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="context-stroke"/></marker></defs>');
    net.links.forEach(function (l, i) {
      var p = net.pos[l.a], q = net.pos[l.b], asym = l.cost !== l.rcost, len = Math.sqrt((q.x - p.x) * (q.x - p.x) + (q.y - p.y) * (q.y - p.y)) || 1, t0 = (RADIUS + 3) / len;
      var cls = "mc-link" + (l.down ? " mc-dead" : "") + (i === sim.selLink ? " mc-sel" : "");
      var h = '<g class="' + cls + '" data-l="' + i + '" data-e="' + (l.a < l.b ? l.a + "-" + l.b : l.b + "-" + l.a) + '" tabindex="0" role="button" aria-label="Link ' + esc(l.a) + "-" + esc(l.b) + ': fail or repair it"><line class="rt-hit" x1="' + p.x + '" y1="' + p.y + '" x2="' + q.x + '" y2="' + q.y + '"/>';
      function label(pt, v, tip) { return '<rect x="' + (pt.x - 11) + '" y="' + (pt.y - 10) + '" width="22" height="20" rx="4" class="rt-cbg"/><text x="' + pt.x + '" y="' + (pt.y + 4) + '" text-anchor="middle" class="rt-cost"><title>cost ' + esc(tip) + "</title>" + v + "</text>"; }
      if (!asym) h += '<line class="rt-vis" x1="' + p.x + '" y1="' + p.y + '" x2="' + q.x + '" y2="' + q.y + '"/>' + label(lerp(p, q, 0.5, 0), l.cost, "both directions");
      else {   // two arrows, one per direction, each with its own cost
        var a1 = lerp(p, q, t0, 8), b1 = lerp(p, q, 1 - t0, 8), a2 = lerp(q, p, t0, 8), b2 = lerp(q, p, 1 - t0, 8);
        h += '<line class="rt-vis mc-la" data-dir="' + esc(l.a + ">" + l.b) + '" x1="' + a1.x + '" y1="' + a1.y + '" x2="' + b1.x + '" y2="' + b1.y + '" marker-end="url(#mc-la)"/>' +
          '<line class="rt-vis mc-la" data-dir="' + esc(l.b + ">" + l.a) + '" x1="' + a2.x + '" y1="' + a2.y + '" x2="' + b2.x + '" y2="' + b2.y + '" marker-end="url(#mc-la)"/>' +
          label(lerp(p, q, 0.5, 20), l.cost, l.a + "→" + l.b) + label(lerp(q, p, 0.5, 20), l.rcost, l.b + "→" + l.a);
      }
      o.push(h + "</g>");
    });
    sim.pcs.forEach(function (p) { var r = net.pos[p.router], q = pp[p.name]; o.push('<line class="mc-hl" x1="' + r.x + '" y1="' + r.y + '" x2="' + q.x + '" y2="' + q.y + '"/>'); });
    // the multicast state: an arrow on each oif link, a cross for a pruned one
    var tree = sim.showTree ? treeOf(sim, sim.showTree) : null, inTree = {};
    if (tree) tree.edges.forEach(function (x) { inTree[x.from + ">" + x.to] = 1; });
    if (tree) {   // the edges of the ideal tree that the real tree does not have yet
      var ic = pcBy(sim, sim.showTree).color;
      idealTree(sim, sim.showTree).edges.forEach(function (x) {
        if (inTree[x.from + ">" + x.to]) return;
        var from = net.pos[x.from], to = x.host ? pp[x.to] : net.pos[x.to], a = lerp(from, to, 0.18, 0), b = lerp(from, to, 0.82, 0);
        o.push('<line class="mc-ideal" data-ideal="' + esc(x.from + ">" + x.to) + '" x1="' + a.x + '" y1="' + a.y + '" x2="' + b.x + '" y2="' + b.y + '" stroke="' + ic + '"/>');
      });
    }
    sim.pcs.forEach(function (pc, i) {
      if (sim.showTree && pc.name !== sim.showTree) return;
      net.routers.forEach(function (r) {
        var e = sim.state[r][pc.name];
        if (!e) return;
        e.oifs.forEach(function (oif) {
          var from = net.pos[r], to = oif.kind === "router" ? net.pos[oif.name] : pp[oif.name], off = (i - (sim.pcs.length - 1) / 2) * 6;
          if (oif.pruned) {
            if (oif.why.indexOf("no member") === 0) return;
            var c = lerp(from, to, 0.3, off); o.push('<text class="mc-cut" x="' + c.x + '" y="' + (c.y + 5) + '" text-anchor="middle" data-cut="' + esc(r + ">" + oif.name + ":" + pc.name) + '">✕</text>');
            return;
          }
          var on = tree && inTree[r + ">" + oif.name], a, b;
          if (on) {   // an edge of the tree: a full arrow from node to node with a clear head
            var dl = Math.sqrt((to.x - from.x) * (to.x - from.x) + (to.y - from.y) * (to.y - from.y)) || 1, ts = (RADIUS + 4) / dl, te = 1 - (oif.kind === "host" ? 32 : RADIUS + 6) / dl;
            a = lerp(from, to, ts, off); b = lerp(from, to, Math.max(te, ts + 0.05), off);
          } else { a = lerp(from, to, 0.28, off); b = lerp(from, to, 0.62, off); }
          o.push('<line class="mc-arrow' + (on ? " mc-tree" : "") + '" data-arrow="' + esc(r + ">" + oif.name + ":" + pc.name) + '" x1="' + a.x + '" y1="' + a.y + '" x2="' + b.x + '" y2="' + b.y + '" stroke="' + pc.color + '" marker-end="url(#mc-' + (on ? "t" : "a") + i + ')"/>');
        });
      });
    });
    net.routers.forEach(function (r) {
      var p = net.pos[r], n = sim.queue[r].length;
      o.push('<g class="mc-node' + (n ? " mc-pend" : "") + '" data-r="' + esc(r) + '" tabindex="0" role="button" aria-label="Router ' + esc(r) + ': process its next pending packet"><circle class="rt-circ" cx="' + p.x + '" cy="' + p.y + '" r="' + RADIUS + '"/><text class="rt-name" x="' + p.x + '" y="' + (p.y + 5) + '" text-anchor="middle">' + esc(r) + "</text></g>");
    });
    sim.pcs.forEach(function (pc) {
      var q = pp[pc.name], m = sim.members[pc.name];
      o.push('<g class="mc-pc" data-pc="' + esc(pc.name) + '" tabindex="0" role="button" aria-label="PC ' + esc(pc.name) + ': send a multicast packet"><rect x="' + (q.x - 26) + '" y="' + (q.y - 17) + '" width="52" height="34" rx="4" stroke="' + pc.color + '"/><text x="' + q.x + '" y="' + (q.y - 1) + '" text-anchor="middle">' + esc(pc.name) + '</text><text class="mc-sub" x="' + q.x + '" y="' + (q.y + 11) + '" text-anchor="middle">' + (m ? "member" : "not a member") + "</text></g>");
    });
    // the messages waiting at the routers
    net.routers.forEach(function (r) {
      sim.queue[r].forEach(function (it, k) {
        var from = it.from.kind === "pc" ? pp[it.from.name] : net.pos[it.from.name], c = lerp(from, net.pos[r], 0.75, 0), pc = pcBy(sim, it.s), idx = sim.pcs.indexOf(pc);
        var dx = net.pos[r].x - from.x, dy = net.pos[r].y - from.y, len = Math.sqrt(dx * dx + dy * dy) || 1, sh = (k % 3) * 14 - 14;
        o.push('<g class="mc-msg ' + (it.type === "prune" ? "mc-prune" : "mc-data") + '" data-msg="' + esc(r + ":" + it.type + ":" + it.s + ":" + it.from.name) + '"><circle cx="' + (c.x - dx / len * sh) + '" cy="' + (c.y - dy / len * sh) + '" r="8" fill="' + (it.type === "prune" ? "" : pc.color) + '" stroke="' + pc.color + '"/><text x="' + (c.x - dx / len * sh) + '" y="' + (c.y - dy / len * sh + 3.5) + '" text-anchor="middle">' + (it.type === "prune" ? "P" : "D") + "</text></g>");
      });
    });
    o.push("</svg>");
    return o.join("");
  }

  function mountMcast(el, opts) {
    if (!base.parseTopology) { el.textContent = "The multicast demo needs routing.js (load it before mcast.js)."; return; }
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
    var bAll = document.createElement("button"), bExp = document.createElement("button"), bReset = document.createElement("button");
    var bTree = document.createElement("button"), selTree = document.createElement("select"); selTree.setAttribute("aria-label", "Source of the tree");
    bTree.textContent = "Show the multicast tree of";
    bAll.textContent = "Process everything pending"; bExp.textContent = "Expire the prunes (re-flood)"; bReset.textContent = "Reset";
    buttons.appendChild(bAll); buttons.appendChild(bExp); buttons.appendChild(bTree); buttons.appendChild(selTree); buttons.appendChild(bReset);
    var hint = document.createElement("div"); hint.className = "rt-small";
    hint.innerHTML = "PIM dense mode: flood and prune on point-to-point links (PCs too). The unicast routing has converged (tables below). <b>Click a PC</b>: it sends a multicast data packet (S = the PC, G = the group) to its router, where it waits (the <b>D</b> bubble). " +
      "<b>Click a router</b>: it processes one pending packet. A packet that does not come from the neighbour on the shortest path to S is dropped (the router sends a Prune, the <b>P</b> bubble); otherwise the (S,G) state is created and the packet is copied to every interface except the incoming one. " +
      "Arrows show the oif lists, ✕ a pruned interface. A router without downstream interface prunes towards S. When the costs of a link differ in the two directions, the link is drawn as two arrows, each with the cost of its direction. <b>Click a link</b> to fail or repair it: the unicast tables are recomputed and the (S,G) states that are affected are removed.";
    var err = document.createElement("div"); err.className = "rt-err";
    var recvDiv = document.createElement("div"); recvDiv.className = "rt-small";
    var netDiv = document.createElement("div"), status = document.createElement("div"); status.className = "rt-status";
    var treeDiv = document.createElement("div"); treeDiv.className = "mc-treeinfo rt-small"; treeDiv.style.display = "none";
    var panel = document.createElement("div"); panel.className = "rt-linkedit";
    panel.innerHTML = '<span class="rt-ltitle"></span> <button type="button" class="rt-lfail">Fail the link</button> <button type="button" class="rt-lrestore">Repair the link</button> <button type="button" class="rt-lclose">Close</button>';
    var cardsDiv = document.createElement("div"), logDiv = document.createElement("div"); logDiv.className = "rt-log";
    [controls, hint, buttons, err, netDiv, treeDiv, panel, recvDiv, status, logDiv, cardsDiv].forEach(function (x) { el.appendChild(x); });

    var sim = null, pp = null;
    function log(h) { var d = document.createElement("div"); d.className = "rt-entry"; d.innerHTML = h; logDiv.appendChild(d); logDiv.scrollTop = logDiv.scrollHeight; }
    function linesHtml(lines) { return lines.map(function (l) { return "<div class='mc-" + (l.kind === "drop" ? "drop" : l.kind === "prune" ? "prunel" : l.kind === "ok" ? "okl" : l.kind === "deliver" ? "deliver" : l.kind === "data" || l.kind === "send" ? "datal" : "infol") + "'>" + esc(l.text) + "</div>"; }).join(""); }

    function uniHtml(r) {
      var o = ["<div class='rt-small'><b>Unicast routing table</b> (converged)</div><table class='mc-t'><tr><th>destination</th><th>next hop</th><th>cost</th></tr>"];
      uniTable(sim, r).forEach(function (x) { o.push("<tr><td>" + esc(x.dest) + (x.kind === "pc" ? " <span class='rt-small'>(host)</span>" : "") + "</td><td>" + (x.direct ? "directly connected" : x.next ? esc(x.next) : "<span class='mc-drop'>unreachable</span>") + (x.ties.length ? " <span class='rt-small'>(equal cost via " + x.ties.map(esc).join(", ") + ")</span>" : "") + "</td><td>" + (x.cost >= INF ? "∞" : x.cost) + "</td></tr>"); });
      o.push("</table>");
      return o.join("");
    }
    function mrouteHtml(r) {
      var rows = stateRows(sim, r), o = ["<div class='rt-small'><b>Multicast state</b></div><table class='mc-t'><tr><th>(S,G)</th><th>iif</th><th>oif</th></tr>"];
      rows.forEach(function (e) {
        var pc = pcBy(sim, e.s), act = oifRows(e);
        o.push("<tr><td>(" + dotOf(pc) + esc(e.s) + ", " + esc(e.g) + ")</td><td>" + esc(ifaceText(e.iif)) + "</td><td>" + (act.length ? act.map(function (x) { return x.pruned ? "<span class='mc-pruned' title='" + esc(x.why) + "'>" + esc(ifaceText(x)) + "</span>" : "<b>" + esc(ifaceText(x)) + "</b>"; }).join(", ") : "–") + (activeOifs(e).length ? "" : " <span class='rt-small'>(empty)</span>") + "</td></tr>");
        act.forEach(function (x) { if (x.pruned) o.push("<tr><td colspan='3' class='rt-small'>&nbsp;&nbsp;" + esc(x.name) + " pruned: " + esc(x.why) + "</td></tr>"); });
      });
      if (!rows.length) o.push("<tr><td colspan='3'>no state</td></tr>");
      o.push("</table>");
      return o.join("");
    }
    function queueHtml(r) {
      var q = sim.queue[r];
      return "<div class='rt-small'><b>Pending</b>: " + (q.length ? q.map(function (it, i) { var pc = pcBy(sim, it.s); return (i ? ", " : "") + (i === 0 ? "<b>next → </b>" : "") + dotOf(pc) + (it.type === "prune" ? "Prune(" + esc(it.s) + ") from " : "data #" + it.id + " (" + esc(it.s) + ") from ") + esc(it.from.name); }).join("") : "nothing") + "</div>";
    }
    function cardsHtml() {
      var o = ['<div class="mc-cards">'];
      sim.net.routers.forEach(function (r) { o.push('<div class="mc-card" data-card="' + esc(r) + '"><h4>' + esc(r) + (pcsAt(sim, r).length ? " <span class='rt-small'>(hosts: " + pcsAt(sim, r).map(function (p) { return esc(p.name); }).join(", ") + ")</span>" : "") + "</h4>" + queueHtml(r) + mrouteHtml(r) + uniHtml(r) + "</div>"); });
      o.push("</div>");
      return o.join("");
    }
    function recvHtml() {
      return "Members of " + esc(sim.group) + ": " + sim.pcs.map(function (p) { return "<label class='mc-recv'><input type='checkbox' data-member='" + esc(p.name) + "'" + (sim.members[p.name] ? " checked" : "") + "> " + dotOf(p) + esc(p.name) + (sim.received[p.name].length ? " <span class='rt-small'>(received " + sim.received[p.name].length + ")</span>" : "") + "</label>"; }).join("");
    }
    function treeHtml() {
      var s0 = sim.showTree, pc = pcBy(sim, s0), t = treeOf(sim, s0), id = idealTree(sim, s0), key = function (x) { return x.from + ">" + x.to; }, ik = {}, rk = {};
      id.edges.forEach(function (x) { ik[key(x)] = 1; }); t.edges.forEach(function (x) { rk[key(x)] = 1; });
      var missing = id.edges.filter(function (x) { return !rk[key(x)]; }), extra = t.edges.filter(function (x) { return !ik[key(x)]; });
      var txt = function (a) { return a.map(function (x) { return esc(x.from) + "→" + esc(x.to); }).join(", "); };
      var o = ["<b>Tree of (" + dotOf(pc) + esc(s0) + ", " + esc(sim.group) + ")</b> in the multicast state (thick arrows): "];
      o.push(t.edges.length ? txt(t.edges) + "; members reached: " + (t.reached.length ? t.reached.map(esc).join(", ") : "none") + "." : (sim.sent[s0] ? "no router has a confirmed (S,G) state along a path from the source router." : esc(s0) + " has not sent any packet: there is no state yet."));
      o.push(" <b>Ideal tree</b> (shortest paths from the source to the members' routers, dashed where the state does not have it yet): " + (id.edges.length ? txt(id.edges) : "no member") + (id.unreachable.length ? "; unreachable members: " + id.unreachable.map(esc).join(", ") : "") + ".");
      if (sim.sent[s0]) o.push(missing.length || extra.length ? (missing.length ? " Missing in the state: " + txt(missing) + " (the next packet or an expiry of the prunes will build it)." : "") + (extra.length ? " Not in the ideal tree (still flooding, will be pruned): " + txt(extra) + "." : "") : " The state follows the ideal tree.");
      return o.join("");
    }
    function refresh() {
      netDiv.innerHTML = svgOf(sim, pp);
      var l = sim.selLink !== null && sim.selLink !== undefined ? sim.net.links[sim.selLink] : null;
      panel.classList.toggle("rt-open", !!l);
      if (l) { panel.querySelector(".rt-ltitle").innerHTML = "<b>Link " + esc(l.a) + "–" + esc(l.b) + "</b> (" + esc(l.a) + "→" + esc(l.b) + ": " + l.cost + ", " + esc(l.b) + "→" + esc(l.a) + ": " + l.rcost + ")" + (l.down ? ", <span class='rt-news'>failed</span>" : "") + "."; panel.querySelector(".rt-lfail").disabled = !!l.down; panel.querySelector(".rt-lrestore").disabled = !l.down; }
      recvDiv.innerHTML = recvHtml();
      treeDiv.style.display = sim.showTree ? "" : "none"; treeDiv.innerHTML = sim.showTree ? treeHtml() : "";
      bTree.textContent = sim.showTree ? "Hide the multicast tree" : "Show the multicast tree of";
      cardsDiv.innerHTML = cardsHtml();
      var n = pendingTotal(sim);
      status.textContent = n ? n + " packet" + (n === 1 ? "" : "s") + " or message" + (n === 1 ? "" : "s") + " pending: click the routers (bubbles)." : "Nothing pending.";
    }
    function reset() {
      var net = parseNet(inputs.links.value, inputs.positions.value), errs = net.errors.slice(), pcs = { pcs: [], errors: [] }, rec = { list: [], errors: [] };
      if (!errs.length) {
        pcs = parsePcs(inputs.pcs.value, net.routers);
        if (!pcs.errors.length) rec = parseReceivers(inputs.receivers.value, pcs.pcs);
        errs = errs.concat(pcs.errors, rec.errors);
        if (!validGroup(inputs.group.value.trim())) errs.push("Group: expected a multicast address 224.0.0.0 - 239.255.255.255, got '" + inputs.group.value + "'");
      }
      if (errs.length) { err.textContent = errs.join("\n"); return; }
      var sm = makeSim(net, pcs.pcs, inputs.group.value.trim(), rec.list);
      if (!connectivity(sm)) { err.textContent = "The network must be connected (the unicast routing has converged)."; return; }
      err.textContent = ""; sim = sm; sim.selLink = null; sim.showTree = null;
      selTree.innerHTML = pcs.pcs.map(function (p) { return "<option>" + esc(p.name) + "</option>"; }).join(""); pp = pcPositions(net, pcs.pcs);
      logDiv.innerHTML = "";
      log("Ready. The unicast routing tables are shown under each router. Click a PC to send a multicast packet.");
      refresh();
    }
    function sendFrom(pcName) { var r = send(sim, pcName); log(linesHtml(r.lines)); refresh(); }
    function stepAt(r) { var res = step(sim, r); log(linesHtml(res.lines)); refresh(); }
    function target(ev) {
      var g = ev.target; while (g && g !== netDiv && !(g.getAttribute && (g.getAttribute("data-r") || g.getAttribute("data-pc") || g.getAttribute("data-l") !== null))) g = g.parentNode;
      return g && g !== netDiv ? g : null;
    }
    function activate(g) {
      if (g.getAttribute("data-pc")) { sendFrom(g.getAttribute("data-pc")); return; }
      if (g.getAttribute("data-l") !== null) { var i = parseInt(g.getAttribute("data-l"), 10); sim.selLink = sim.selLink === i ? null : i; refresh(); return; }
      stepAt(g.getAttribute("data-r"));
    }
    function linkOp(up) {
      var l = sim.net.links[sim.selLink], r = setLinkUp(sim, l.a, l.b, up);
      if (!r) return;
      log(linesHtml(r.lines)); refresh();
    }
    panel.querySelector(".rt-lfail").addEventListener("click", function () { linkOp(false); });
    panel.querySelector(".rt-lrestore").addEventListener("click", function () { linkOp(true); });
    panel.querySelector(".rt-lclose").addEventListener("click", function () { sim.selLink = null; refresh(); });
    netDiv.addEventListener("click", function (ev) { var g = target(ev); if (g) activate(g); });
    netDiv.addEventListener("keydown", function (ev) { if (ev.key !== "Enter" && ev.key !== " ") return; var g = target(ev); if (g) { ev.preventDefault(); activate(g); } });
    recvDiv.addEventListener("change", function (ev) {
      var c = ev.target; if (!c.getAttribute || !c.getAttribute("data-member")) return;
      var name = c.getAttribute("data-member"), on = c.checked;
      if (setMember(sim, name, on)) log(esc(name) + (on ? " joins " : " leaves ") + esc(sim.group) + ": " + (on ? "the interface towards it is put in the oif lists; the existing state is updated, but a router that already pruned itself does not send a Graft (not implemented) (use ‘Expire the prunes’)." : "the interface towards it is removed from the oif lists.")) ;
      refresh();
    });
    bAll.addEventListener("click", function () {
      var rs = runAll(sim);
      if (!rs.length) { log("Nothing is pending."); return; }
      log("<b>Processing " + rs.length + " pending item" + (rs.length === 1 ? "" : "s") + ":</b>" + rs.map(function (x) { return "<div class='rt-entry'>" + linesHtml(x.res.lines) + "</div>"; }).join(""));
      refresh();
    });
    bExp.addEventListener("click", function () {
      var n = expirePrunes(sim);
      log(n ? "The prune timers expire: " + n + " pruned interface" + (n === 1 ? "" : "s") + " are back in the oif lists; the next packet is flooded again." : "No pruned interface to restore.");
      refresh();
    });
    bTree.addEventListener("click", function () { sim.showTree = sim.showTree ? null : selTree.value; refresh(); });
    selTree.addEventListener("change", function () { if (sim.showTree) { sim.showTree = selTree.value; refresh(); } });
    bReset.addEventListener("click", reset);
    reset();
  }

  ProtoDemo.protocols.mcast = mountMcast;
  function autoMount() {
    var nodes = document.querySelectorAll(".protocol-demo[data-protocol]");
    Array.prototype.forEach.call(nodes, function (el) {
      if (el.getAttribute("data-protocol") === "mcast" && !el.getAttribute("data-mounted")) { el.setAttribute("data-mounted", "1"); mountMcast(el); }
    });
  }
  if (typeof document !== "undefined") {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", autoMount);
    else autoMount();
  }
})(typeof window !== "undefined" ? window : this);

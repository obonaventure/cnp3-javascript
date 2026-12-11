/*
 * BIER-TE: Tree Engineering for Bit Index Explicit Replication (RFC 9262), forwarding plane.
 *
 * Same network model as bier.js (PCs and routers, point-to-point links, converged unicast routing with possibly asymmetric costs, links that fail), but a bit of the BitString no longer
 * identifies a router: it identifies an ADJACENCY, a way of leaving a router. The packet carries the tree itself, link by link, and the routers do not use the unicast routing to forward it.
 *   - every router has a BIFT-TE: for the bits of its own adjacencies only, the adjacency (forward_connected: the point-to-point link to a neighbour, one bit per direction; local_decap: the
 *     packet is delivered to the local members of the group). The bits are assigned once by the controller (here: 1, 2, 3, ... router by router) and do not depend on the groups;
 *   - the controller (BIER-TE, section 3 of the RFC) computes the tree of a flow (source, group) and installs its BitString in the BFIR: the bits of the links of the tree, directed away from the
 *     source, and of the local_decap adjacencies of the routers that have members. By default the tree is the union of the unicast shortest paths (what BIER would do); the user can engineer it
 *     link by link (a click on a link, button "Toggle the link in the tree"): the tree is then the spanning tree, from the BFIR, of the links chosen, pruned of the branches without member;
 *   - a click on a PC sends a native multicast packet; the BFIR adds the BitString of the flow; a click on a router processes ONE packet (RFC 9262, 4.3.2): for each bit set that is the bit of
 *     one of its adjacencies, a copy is made on that adjacency (delivered to the local members for local_decap); the copies carry the BitString with ALL the bits of the adjacencies of this router
 *     reset (loops are impossible, and a bit could be reused on another router); the bits that are not the router's own are ignored;
 *   - nothing is automatic: when a link fails, the packets that need it are lost (the adjacency is down) and when members change the installed BitString does not follow, until the controller
 *     recomputes the tree (button). The tree is the controller's work, the routers only follow the bits.
 * Not done: forward_routed adjacencies (loose hops through the unicast routing), ECMP adjacencies, bit reuse, several sets (SI) and sub-domains, multi-access links (forward_connected to several
 * neighbours), protection (FRR with BIER-TE), the encapsulation fields, the signalling between the controller and the routers (instant).
 *
 * Depends on routing.js and mcast.js (parsers, unicast tables, links).
 */
(function (global) {
  "use strict";
  var ProtoDemo = global.ProtoDemo || (global.ProtoDemo = { protocols: {} });
  var base = ProtoDemo.routing || {}, M = ProtoDemo.mcast || {};

  var DEFAULT_MEMBERS = "239.1.1.1: pc2 pc3 pc4";
  var DEFAULT_BSL = 32;
  var BSLS = [16, 32, 64, 128];
  var INF = M.INF, RADIUS = 22;

  function esc(s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;"); }

  /** "239.1.1.1: pc2 pc3; 239.1.1.2: pc4" -> {groups: [g...], members: {pc: {g: true}}, errors} */
  function parseMembers(text, pcs) {
    var members = {}, groups = [], errors = [];
    pcs.forEach(function (p) { members[p.name] = {}; });
    String(text || "").split(/[;\n]+/).forEach(function (item) {
      item = item.trim(); if (!item) return;
      var m = /^([0-9.]+)\s*:\s*(.*)$/.exec(item);
      if (!m || !validGroup(m[1])) { errors.push("Members: expected '239.1.1.1: pc2 pc3' with a multicast group, got '" + item + "'"); return; }
      if (groups.indexOf(m[1]) < 0) groups.push(m[1]);
      m[2].split(/[,\s]+/).filter(Boolean).forEach(function (pc) {
        if (!members[pc]) { errors.push("Members: unknown PC " + pc); return; }
        members[pc][m[1]] = true;
      });
    });
    if (!groups.length && !errors.length) errors.push("Members: give at least one group");
    if (groups.length > 4) errors.push("At most 4 groups");
    return { groups: groups, members: members, errors: errors };
  }
  function validGroup(g) { var m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(g); return !!m && [m[1], m[2], m[3], m[4]].every(function (x) { return +x <= 255; }) && +m[1] >= 224 && +m[1] <= 239; }

  // ---- bit strings: sorted arrays of bit positions (1 = rightmost)
  function bsText(bits, bsl) {
    var s = "";
    for (var i = bsl; i >= 1; i--) { s += bits.indexOf(i) >= 0 ? "1" : "0"; if (i > 1 && (i - 1) % 4 === 0) s += " "; }
    return s;
  }
  function bitsList(bits) { return bits.length ? "{" + bits.join(",") + "}" : "{}"; }
  function asc(a, b) { return a - b; }
  function linkKey(a, b) { return a < b ? a + "-" + b : b + "-" + a; }

  /**
   * the bit positions of the adjacencies, assigned by the controller router by router: for each router, one forward_connected bit per neighbour (in the order of the names, whether the link
   * is up or not) and one local_decap bit if PCs are attached. {"R1>R2": bit, "decap:R1": bit}, and the number of bits
   */
  function assignBits(net, pcs) {
    var bits = {}, n = 0;
    net.routers.forEach(function (r) {
      var nb = {};
      net.links.forEach(function (l) { if (l.a === r) nb[l.b] = 1; else if (l.b === r) nb[l.a] = 1; });
      Object.keys(nb).sort().forEach(function (x) { bits[r + ">" + x] = ++n; });
      if (pcs.some(function (p) { return p.router === r; })) bits["decap:" + r] = ++n;
    });
    return { bits: bits, count: n };
  }

  function makeSim(net, pcs, groups, members, bsl) {
    var a = assignBits(net, pcs);
    var sim = { net: net, pcs: pcs, groups: groups.slice(), group: groups[0], bsl: bsl || DEFAULT_BSL, bits: a.bits, nbits: a.count, members: {}, dist: M.allPairs(net), queue: {}, received: {}, seq: 1, sent: {}, steps: 0, flows: {} };
    net.routers.forEach(function (r) { sim.queue[r] = []; });
    pcs.forEach(function (p) {
      sim.members[p.name] = {}; sim.received[p.name] = {};
      groups.forEach(function (g) { sim.members[p.name][g] = !!((members || {})[p.name] || {})[g]; });
    });
    return sim;
  }
  var pcBy = M.pcBy, pcsAt = M.pcsAt, nexts = M.nexts;
  function pendingTotal(sim) { var n = 0; sim.net.routers.forEach(function (r) { n += sim.queue[r].length; }); return n; }
  function receivedCount(sim, pc, g) { return (sim.received[pc][g] || []).length; }
  function linkOf(sim, a, b) { return M.findLink(sim.net, a, b); }

  /** the BIFT-TE of router r: one row per bit of its own adjacencies, sorted by bit: {bit, type: "connected" | "decap", nbr, down, reset} (reset: the bits reset in the copies = all the own bits) */
  function biftOf(sim, r) {
    var rows = [];
    Object.keys(sim.bits).forEach(function (k) {
      var m = /^([^>]+)>(.+)$/.exec(k), d = /^decap:(.+)$/.exec(k);
      if (m && m[1] === r) { var l = linkOf(sim, r, m[2]); rows.push({ bit: sim.bits[k], type: "connected", nbr: m[2], down: !!(l && l.down) }); }
      else if (d && d[1] === r) rows.push({ bit: sim.bits[k], type: "decap", nbr: null, down: false });
    });
    rows.sort(function (a, b) { return a.bit - b.bit; });
    var own = rows.map(function (x) { return x.bit; });
    rows.forEach(function (x) { x.reset = own.slice(); });
    return rows;
  }
  function memberPcsAt(sim, r, g, src) { return pcsAt(sim, r).filter(function (p) { return sim.members[p.name][g] && p.name !== src; }); }
  function targetPcs(sim, g, src) { return sim.pcs.filter(function (p) { return sim.members[p.name][g] && p.name !== src; }); }

  /**
   * RFC 9262, 4.3.2: the forwarding procedure on router r for a BIER-TE packet with this BitString. onCopy(nbr, bits, row) for every copy sent on a forward_connected adjacency, onLocal(pcs, row) for a
   * local_decap; returns the explanation lines. The bits that are not the bits of an adjacency of r are ignored.
   */
  function forward(sim, r, bits, g, src, onCopy, onLocal) {
    var rows = biftOf(sim, r), lines = [], bsl = sim.bsl;
    var mine = rows.filter(function (x) { return bits.indexOf(x.bit) >= 0; });
    if (!mine.length) {
      lines.push({ kind: "drop", text: r + " finds in the BitString (" + bitsList(bits) + ") no bit of its own adjacencies (" + bitsList(rows.map(function (x) { return x.bit; })) + "): nothing to do, the packet is dropped." });
      return lines;
    }
    var own = rows.map(function (x) { return x.bit; }), copy = bits.filter(function (b) { return own.indexOf(b) < 0; });
    lines.push({ kind: "info", text: r + " looks in its BIFT-TE for the bits of the packet: " + bitsList(mine.map(function (x) { return x.bit; })) + " are the bits of its adjacencies; the other bits belong to other routers and are ignored. The copies carry the BitString with all the bits of " + r + " reset: " + bsText(copy, bsl) + "." });
    mine.forEach(function (x) {
      if (x.type === "decap") {
        var local = memberPcsAt(sim, r, g, src);
        lines.push({ kind: "deliver", text: "Bit " + x.bit + " = local_decap: " + r + " removes the BIER-TE header and " + (local.length ? "delivers the packet to " + local.map(function (p) { return p.name; }).join(", ") + "." : "has no member of " + g + " to deliver it to.") });
        onLocal(local, x);
      } else if (x.down) {
        lines.push({ kind: "drop", text: "Bit " + x.bit + " = forward_connected to " + x.nbr + ": the link is down, the copy is dropped (the routers do not reroute: the controller must compute another tree)." });
      } else {
        lines.push({ kind: "ok", text: "Bit " + x.bit + " = forward_connected to " + x.nbr + ": " + r + " sends a copy to " + x.nbr + " with BitString " + bsText(copy, bsl) + "." });
        onCopy(x.nbr, copy, x);
      }
    });
    return lines;
  }

  // ---- the controller

  function flowKey(s, g) { return s + "|" + g; }
  /** the tree of a flow from the current network and members: mode "spt" (union of the unicast shortest paths from the BFIR) or "custom" (spanning tree of the chosen links from the BFIR) */
  function computeTree(sim, s, g, mode, links) {
    var p = pcBy(sim, s), edges = {}, unreachable = [], reachedRouters = {}, targets = targetPcs(sim, g, s);
    reachedRouters[p.router] = true;
    function add(from, to) { edges[from + ">" + to] = { from: from, to: to, host: false, bit: sim.bits[from + ">" + to] }; }
    if (mode === "custom") {
      // the spanning tree of the chosen links from the BFIR (breadth first, names in order), pruned: only the branches that lead to a member are kept (a branch without member would only waste bits)
      var parent = {}, seen = {}, todo = [p.router]; seen[p.router] = true;
      while (todo.length) {
        var x = todo.shift();
        M.routerNeighbours(sim.net, x).forEach(function (y) {
          if (seen[y] || !(links || {})[linkKey(x, y)]) return;
          seen[y] = true; parent[y] = x; todo.push(y);
        });
      }
      targets.forEach(function (m) {
        var y = m.router;
        if (!seen[y]) return;
        reachedRouters[y] = true;
        while (parent[y]) { add(parent[y], y); y = parent[y]; reachedRouters[y] = true; }
      });
    } else {
      targets.forEach(function (m) {
        var x = p.router, path = [], n = 0, ok = true;
        while (x !== m.router && n++ <= sim.net.routers.length) {
          var nh = nexts(sim, x, m.router)[0];
          if (!nh) { ok = false; break; }
          path.push([x, nh]); x = nh;
        }
        if (!ok || x !== m.router) return;
        path.forEach(function (e) { add(e[0], e[1]); reachedRouters[e[1]] = true; });
      });
    }
    var bits = Object.keys(edges).map(function (k) { return edges[k].bit; }), decaps = {};
    targets.forEach(function (m) {
      if (!reachedRouters[m.router]) { unreachable.push(m.name); return; }
      if (!decaps[m.router]) { decaps[m.router] = true; bits.push(sim.bits["decap:" + m.router]); edges[m.router + ">decap"] = { from: m.router, to: "decap", host: true, bit: sim.bits["decap:" + m.router] }; }
    });
    return { bits: bits.sort(asc), edges: Object.keys(edges).sort().map(function (k) { return edges[k]; }), unreachable: unreachable };
  }
  function flowOf(sim, s, g) { return sim.flows[flowKey(s, g)] || null; }
  /** the controller (re)computes the tree of the flow and installs its BitString in the BFIR */
  function install(sim, s, g) {
    var f = flowOf(sim, s, g) || (sim.flows[flowKey(s, g)] = { mode: "spt", links: {}, bits: [], installed: 0 });
    var t = computeTree(sim, s, g, f.mode, f.links);
    f.bits = t.bits; f.edges = t.edges; f.unreachable = t.unreachable; f.installed++;
    var lines = [{ kind: "ok", text: "The controller installs in " + pcBy(sim, s).router + " (BFIR) the tree of (" + s + ", " + g + ") (" + (f.mode === "spt" ? "unicast shortest paths" : "engineered: spanning tree of the chosen links") + "): BitString " + bitsList(f.bits) + " = " + bsText(f.bits, sim.bsl) + "." }];
    if (t.unreachable.length) lines.push({ kind: "drop", text: "The tree cannot reach " + t.unreachable.join(", ") + "." });
    return { flow: f, lines: lines };
  }
  /** the tree of the flow is switched to the shortest paths and recomputed (mode "spt") or, in custom mode, recomputed with the same links */
  function recompute(sim, s, g, mode) {
    var f = flowOf(sim, s, g); if (f && mode) f.mode = mode;
    if (!f) { f = { mode: mode || "spt", links: {}, bits: [], installed: 0 }; sim.flows[flowKey(s, g)] = f; }
    else if (mode) f.mode = mode;
    return install(sim, s, g);
  }
  /** engineering: the link a-b is added to or removed from the tree of the flow (a flow in shortest-path mode first takes the links of its current tree); null if the link does not exist */
  function toggleLink(sim, s, g, a, b) {
    if (!linkOf(sim, a, b)) return null;
    var f = flowOf(sim, s, g) || install(sim, s, g).flow;
    if (f.mode !== "custom") {
      f.mode = "custom"; f.links = {};
      f.edges.forEach(function (e) { if (!e.host) f.links[linkKey(e.from, e.to)] = true; });
    }
    var k = linkKey(a, b), on = !f.links[k];
    if (on) f.links[k] = true; else delete f.links[k];
    var r = install(sim, s, g);
    r.on = on; r.lines.unshift({ kind: on ? "join" : "prune", text: "The link " + a + "–" + b + " is " + (on ? "added to" : "removed from") + " the engineered tree of (" + s + ", " + g + ")." });
    return r;
  }
  /** is the installed BitString what the controller would compute now? (members and link states change without the controller) */
  function stale(sim, s, g) {
    var f = flowOf(sim, s, g); if (!f) return false;
    return computeTree(sim, s, g, f.mode, f.links).bits.join() !== f.bits.join();
  }

  /** a PC sends a native packet (itself, G) to its router, the BFIR */
  function send(sim, pcName, g) {
    var p = pcBy(sim, pcName), id = sim.seq++; g = g || sim.group;
    sim.queue[p.router].push({ type: "native", g: g, s: pcName, id: id, from: { kind: "host", name: pcName } });
    sim.sent[pcName] = (sim.sent[pcName] || 0) + 1;
    return { id: id, router: p.router, lines: [{ kind: "send", text: pcName + " sends the multicast packet #" + id + " (" + pcName + ", " + g + ") to its router " + p.router + ", the BFIR; it waits in the queue of " + p.router + "." }] };
  }
  /** a receiver joins or leaves a group; the controller is NOT told: the installed trees do not change */
  function setMember(sim, pcName, g, on) {
    var p = pcBy(sim, pcName);
    if (!p || sim.groups.indexOf(g) < 0 || !!sim.members[pcName][g] === on) return null;
    sim.members[pcName][g] = on;
    return { lines: [{ kind: on ? "join" : "prune", text: pcName + " " + (on ? "joins" : "leaves") + " the group " + g + ". The installed BitStrings do not change by themselves: " + (on ? "the packets will not reach " + pcName + " until the controller recomputes the tree of the flows" : "the packets still follow the tree, " + p.router + " just has nobody to deliver them to") + "." }] };
  }

  /** process the oldest pending packet of the router; {item, lines, kind, copies: [{to, bits}], delivered: [pc]} */
  function step(sim, r) {
    var it = sim.queue[r].shift(), g;
    if (!it) return { item: null, lines: [{ kind: "info", text: r + " has nothing to process." }], kind: "idle" };
    sim.steps++; g = it.g;
    var lines = [], res = { item: it, lines: lines, kind: "", copies: [], delivered: [] };
    function run(bits) {
      forward(sim, r, bits, g, it.s,
        function (nbr, copy) { sim.queue[nbr].push({ type: "bierte", g: g, s: it.s, id: it.id, bits: copy, from: { kind: "router", name: r } }); res.copies.push({ to: nbr, bits: copy }); },
        function (pcs) { pcs.forEach(function (p) { (sim.received[p.name][g] = sim.received[p.name][g] || []).push(it.id); res.delivered.push(p.name); }); }
      ).forEach(function (l) { lines.push(l); });
    }
    if (it.type === "native") {
      lines.push({ kind: "data", text: r + " (BFIR) processes the native multicast packet #" + it.id + " (" + it.s + ", " + g + ") received from " + it.from.name + "." });
      var f = flowOf(sim, it.s, g);
      if (!f) { var ins = install(sim, it.s, g); f = ins.flow; ins.lines.forEach(function (l) { lines.push(l); }); }
      if (!f.bits.length) { lines.push({ kind: "drop", text: "The BitString of the flow is empty (no member): the packet is dropped." }); res.kind = "nomember"; return res; }
      res.kind = "encapsulated";
      lines.push({ kind: "ok", text: r + " encapsulates the packet with the BitString of the flow (" + it.s + ", " + g + "): " + bitsList(f.bits) + " = " + bsText(f.bits, sim.bsl) + "." });
      run(f.bits);
      return res;
    }
    lines.push({ kind: "data", text: r + " processes the BIER-TE packet #" + it.id + " (" + it.s + ", " + g + ") received from " + it.from.name + ": BitString " + bitsList(it.bits) + " = " + bsText(it.bits, sim.bsl) + "." });
    res.kind = "forwarded";
    run(it.bits);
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

  /** the link a-b fails or is repaired: the IGP tables change (the unicast shortest-path trees with them) but NOT the installed BitStrings; the packets in flight on a failed link are lost */
  function setLinkUp(sim, a, b, up) {
    var l = M.findLink(sim.net, a, b);
    if (!l || !!l.down === !up) return null;
    l.down = !up; sim.dist = M.allPairs(sim.net);
    var res = { up: up, lost: [], lines: [] }, lines = res.lines;
    lines.push({ kind: up ? "ok" : "drop", text: "The link " + a + "–" + b + (up ? " is repaired" : " fails") + ". The IGP recomputes its tables, but the BitStrings installed in the BFIRs do not change: " + (up ? "the adjacencies of the link work again." : "the packets whose BitString has the bits of this link are dropped at the router where the adjacency is down, until the controller recomputes the trees.") });
    if (!up) [a, b].forEach(function (r) {
      var o = r === a ? b : a;
      sim.queue[r] = sim.queue[r].filter(function (it) {
        if (it.from.kind === "router" && it.from.name === o) { res.lost.push({ router: r, item: it }); lines.push({ kind: "drop", text: "The packet #" + it.id + " (" + it.s + ", " + it.g + ") that " + o + " sent to " + r + " is lost with the link." }); return false; }
        return true;
      });
    });
    return res;
  }

  /** the tree that the next packet of the flow follows with the installed BitString (a dry run of the forwarding procedure): edges {from, to, host, bit}, the PCs reached */
  function treeOf(sim, s, g) {
    var f = flowOf(sim, s, g), edges = {}, reached = [], p = pcBy(sim, s), guard = 0;
    var bits = f ? f.bits : computeTree(sim, s, g, "spt", {}).bits;
    var todo = [{ r: p.router, bits: bits }];
    while (todo.length && guard++ < 1000) {
      var x = todo.shift();
      forward(sim, x.r, x.bits, g, s,
        function (nbr, copy, row) { edges[x.r + ">" + nbr] = { from: x.r, to: nbr, host: false, bit: row.bit }; todo.push({ r: nbr, bits: copy }); },
        function (pcs, row) { pcs.forEach(function (m) { edges[x.r + ">" + m.name] = { from: x.r, to: m.name, host: true, bit: row.bit }; reached.push(m.name); }); });
    }
    return { edges: Object.keys(edges).sort().map(function (k) { return edges[k]; }), reached: reached.sort() };
  }

  ProtoDemo.bierte = {
    DEFAULT_MEMBERS: DEFAULT_MEMBERS, DEFAULT_BSL: DEFAULT_BSL, BSLS: BSLS, parseMembers: parseMembers, validGroup: validGroup, bsText: bsText, bitsList: bitsList, linkKey: linkKey, assignBits: assignBits,
    makeSim: makeSim, biftOf: biftOf, forward: forward, computeTree: computeTree, flowOf: flowOf, install: install, recompute: recompute, toggleLink: toggleLink, stale: stale,
    send: send, setMember: setMember, step: step, runAll: runAll, setLinkUp: setLinkUp, pendingTotal: pendingTotal, receivedCount: receivedCount, treeOf: treeOf
  };

  // ------------------------------------------------------------------ the page

  var parseNet = M.parseNet, parsePcs = M.parsePcs, connectivity = M.connectivity, pcBy2 = M.pcBy;
  var DEFAULT_LINKS = M.DEFAULT_LINKS, DEFAULT_POSITIONS = M.DEFAULT_POSITIONS, DEFAULT_PCS = M.DEFAULT_PCS;
  var CSS = [
    ".bt-link{cursor:pointer}.bt-link .rt-hit{stroke:transparent;stroke-width:14}.bt-link.bt-sel .rt-vis{stroke-width:7}.bt-link .bt-la{stroke-width:3}.bt-link.bt-dead .rt-vis{stroke:var(--rt-news);stroke-dasharray:7 6}.bt-link .rt-vis{stroke:var(--rt-link);stroke-width:4}",
    ".bt-link .rt-cbg{fill:var(--bt-bg,#fff);stroke:var(--rt-link)}.bt-link .rt-cost{font-size:12px;fill:currentColor}.rt{--bt-bg:#fff}@media (prefers-color-scheme:dark){.rt{--bt-bg:#222}}",
    ".bt-hl{stroke:var(--rt-link);stroke-width:3}",
    ".bt-node{cursor:pointer}.bt-node .rt-circ{fill:var(--bt-bg);stroke:var(--rt-link);stroke-width:3}.bt-node .rt-name{font-weight:700;fill:currentColor;font-size:14px}.bt-node.bt-pend .rt-circ{stroke:var(--rt-msg);stroke-width:7}",
    ".bt-pc{cursor:pointer}.bt-pc rect{fill:var(--bt-bg);stroke-width:4}.bt-pc text{fill:currentColor;font-size:12px;font-weight:700}.bt-pc .bt-sub{font-weight:400;font-size:10px}",
    ".bt-arrow,.bt-ideal{pointer-events:none}.bt-msg{cursor:help}.bt-arrow{fill:none;stroke-width:3.5}.bt-arrow.bt-tree{stroke-width:4.5}.bt-ideal{fill:none;stroke-width:4;stroke-dasharray:3 6;opacity:.85}",
    ".bt-msg circle{stroke-width:2.5}.bt-msg text{font-size:10px;font-weight:700;fill:#fff}.bt-msg.bt-prune circle,.bt-msg.bt-igmp circle{fill:var(--bt-bg)}.bt-msg.bt-prune circle{stroke:var(--rt-news)}.bt-msg.bt-prune text{fill:var(--rt-news)}.bt-msg.bt-igmp text{fill:currentColor}",
    ".bt-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:.6em}.bt-card{border:1px solid rgba(128,128,128,.45);border-radius:8px;padding:.3em .6em}.bt-card h4{margin:.1em 0}",
    ".bt-t{border-collapse:collapse;font-size:.85em;margin:.2em 0;width:100%}.bt-t th,.bt-t td{border:1px solid rgba(128,128,128,.35);padding:.1em .4em;text-align:left}.bt-subs{width:auto}.bt-subs td{text-align:center}",
    ".bt-drop{color:var(--rt-news);font-weight:700}.bt-prunel{color:var(--rt-news)}.bt-joinl{color:var(--rt-up);font-weight:700}.bt-okl{color:var(--rt-up)}.bt-deliver{color:var(--rt-up);font-weight:700}.bt-datal{font-weight:700}",
    ".bt-bits{paint-order:stroke;stroke:var(--bt-bg);stroke-width:3px;font-size:10px;font-family:monospace;font-weight:700;fill:currentColor;pointer-events:none}.bt-msg.bt-native text{fill:#fff}.bt-mono{font-family:monospace}.bt-bit{font-size:10px;font-family:monospace;fill:currentColor;opacity:.75}.bt-bit.bt-on{font-weight:700;opacity:1;fill:var(--rt-up)}.bt-stale{color:var(--rt-news);font-weight:700}",
    ".bt-dot{display:inline-block;width:.8em;height:.8em;border-radius:50%;margin-right:.25em;vertical-align:-1px}"
  ].join("\n");
  function injectCss() {
    if (base.injectCss) base.injectCss();
    if (typeof document === "undefined" || document.getElementById("bt-css")) return;
    var st = document.createElement("style"); st.id = "bt-css"; st.textContent = CSS; document.head.appendChild(st);
  }
  var FIELDS = [
    { key: "links", label: "Links between the routers with their cost: R1-R2:1, … (at most 8 routers); R1-R2:2/5 = cost 2 from R1 to R2 and 5 from R2 to R1", attr: "links", def: DEFAULT_LINKS, wide: 1 },
    { key: "positions", label: "Router positions (optional): R1:x,y; R2:x,y … in a 700 × 360 area", attr: "positions", def: null, wide: 1 },
    { key: "pcs", label: "PCs (sources and receivers) and their router: pc1: R1, pc2: R3, …", attr: "pcs", def: DEFAULT_PCS, wide: 1 },
    { key: "members", label: "Groups and their members at the start (can be changed below): 239.1.1.1: pc2 pc3; 239.1.1.2: pc4", attr: "members", def: DEFAULT_MEMBERS, wide: 1 },
    { key: "bsl", label: "BitString length (16, 32, 64 or 128; one bit per adjacency is needed, see the BIFT-TEs)", attr: "bsl", def: String(DEFAULT_BSL) }
  ];
  function dotOf(p) { return "<span class='bt-dot' style='background:" + p.color + "'></span>"; }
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

  /** the text shown when the mouse is over a packet bubble */
  function tipOf(sim, it, r) {
    if (it.type === "native") return "Native multicast packet #" + it.id + "\nsource " + it.s + ", group " + it.g + "\nsent by " + it.from.name + " to its router " + r + " (the BFIR)\nno BIER-TE header yet: the BFIR adds the BitString of the flow";
    var what = it.bits.map(function (b) { var k = Object.keys(sim.bits).filter(function (x) { return sim.bits[x] === b; })[0] || "?"; return b + " = " + (k.indexOf("decap:") === 0 ? k.slice(6) + " local_decap" : k.replace(">", "→")); });
    return "BIER-TE packet #" + it.id + "\nsource " + it.s + ", group " + it.g + "\nBitString " + bsText(it.bits, sim.bsl) + "\nbits set: " + what.join(", ") + "\nsent by " + it.from.name + " to " + r;
  }
  function svgOf(sim, pp) {
    var net = sim.net, o = ['<svg viewBox="0 0 700 360" width="100%" role="img" aria-label="Network"><defs>'];
    sim.pcs.forEach(function (p, i) {
      o.push('<marker id="bt-t' + i + '" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="15" markerHeight="15" markerUnits="userSpaceOnUse" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="' + p.color + '"/></marker>');
      o.push('<marker id="bt-a' + i + '" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="' + p.color + '"/></marker>');
    });
    o.push('<marker id="bt-la" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="context-stroke"/></marker></defs>');
    net.links.forEach(function (l, i) {
      var p = net.pos[l.a], q = net.pos[l.b], asym = l.cost !== l.rcost, len = Math.sqrt((q.x - p.x) * (q.x - p.x) + (q.y - p.y) * (q.y - p.y)) || 1, t0 = (RADIUS + 3) / len;
      var h = '<g class="bt-link' + (l.down ? " bt-dead" : "") + (i === sim.selLink ? " bt-sel" : "") + '" data-l="' + i + '" data-e="' + (l.a < l.b ? l.a + "-" + l.b : l.b + "-" + l.a) + '" tabindex="0" role="button" aria-label="Link ' + esc(l.a) + "-" + esc(l.b) + ': fail or repair it"><line class="rt-hit" x1="' + p.x + '" y1="' + p.y + '" x2="' + q.x + '" y2="' + q.y + '"/>';
      function label(pt, v, tip) { return '<rect x="' + (pt.x - 11) + '" y="' + (pt.y - 10) + '" width="22" height="20" rx="4" class="rt-cbg"/><text x="' + pt.x + '" y="' + (pt.y + 4) + '" text-anchor="middle" class="rt-cost"><title>cost ' + esc(tip) + "</title>" + v + "</text>"; }
      if (!asym) h += '<line class="rt-vis" x1="' + p.x + '" y1="' + p.y + '" x2="' + q.x + '" y2="' + q.y + '"/>' + label(lerp(p, q, 0.5, 0), l.cost, "both directions");
      else {
        var a1 = lerp(p, q, t0, 8), b1 = lerp(p, q, 1 - t0, 8), a2 = lerp(q, p, t0, 8), b2 = lerp(q, p, 1 - t0, 8);
        h += '<line class="rt-vis bt-la" x1="' + a1.x + '" y1="' + a1.y + '" x2="' + b1.x + '" y2="' + b1.y + '" marker-end="url(#bt-la)"/><line class="rt-vis bt-la" x1="' + a2.x + '" y1="' + a2.y + '" x2="' + b2.x + '" y2="' + b2.y + '" marker-end="url(#bt-la)"/>' +
          label(lerp(p, q, 0.5, 20), l.cost, l.a + "→" + l.b) + label(lerp(q, p, 0.5, 20), l.rcost, l.b + "→" + l.a);
      }
      var fl = sim.showTree ? flowOf(sim, sim.showTree, sim.group) : null;
      [[l.a, l.b, 0.2, -12, p, q], [l.b, l.a, 0.2, -12, q, p]].forEach(function (d) {
        var b = sim.bits[d[0] + ">" + d[1]], pt = lerp(d[4], d[5], d[2] + (asym ? 0.05 : 0), d[3]), on = fl && fl.bits.indexOf(b) >= 0;
        h += '<text class="bt-bit' + (on ? " bt-on" : "") + '" data-bit="' + b + '" x="' + pt.x + '" y="' + (pt.y + 3) + '" text-anchor="middle"><title>bit ' + b + ": forward_connected " + esc(d[0]) + "→" + esc(d[1]) + '</title>' + b + "</text>";
      });
      o.push(h + "</g>");
    });
    sim.pcs.forEach(function (p) { var r = net.pos[p.router], q = pp[p.name]; o.push('<line class="bt-hl" x1="' + r.x + '" y1="' + r.y + '" x2="' + q.x + '" y2="' + q.y + '"/>'); });
    var tree = sim.showTree ? treeOf(sim, sim.showTree, sim.group) : null;
    if (tree) {
      var pcT = pcBy2(sim, sim.showTree), idx = sim.pcs.indexOf(pcT);
      tree.edges.forEach(function (x) {
        var from = net.pos[x.from], to = x.host ? pp[x.to] : net.pos[x.to];
        var dl = Math.sqrt((to.x - from.x) * (to.x - from.x) + (to.y - from.y) * (to.y - from.y)) || 1, ts = (RADIUS + 4) / dl, te = 1 - (x.host ? 32 : RADIUS + 6) / dl;
        var a = lerp(from, to, ts, 0), b = lerp(from, to, Math.max(te, ts + 0.05), 0);
        o.push('<line class="bt-arrow bt-tree" data-arrow="' + esc(x.from + ">" + x.to) + '" x1="' + a.x + '" y1="' + a.y + '" x2="' + b.x + '" y2="' + b.y + '" stroke="' + pcT.color + '" marker-end="url(#bt-t' + idx + ')"/>');
      });
      var fl2 = flowOf(sim, sim.showTree, sim.group);
      if (fl2) fl2.edges.forEach(function (x) {   // the installed tree where the packets do not go (link down)
        if (x.host || tree.edges.some(function (y) { return y.from === x.from && y.to === x.to; })) return;
        var from = net.pos[x.from], to = net.pos[x.to], a = lerp(from, to, 0.28, 0), b = lerp(from, to, 0.7, 0);
        o.push('<line class="bt-ideal" data-cut="' + esc(x.from + ">" + x.to) + '" x1="' + a.x + '" y1="' + a.y + '" x2="' + b.x + '" y2="' + b.y + '" stroke="' + pcT.color + '"/>');
      });
    }
    net.routers.forEach(function (r) {
      var p = net.pos[r], n = sim.queue[r].length;
      o.push('<g class="bt-node' + (n ? " bt-pend" : "") + '" data-r="' + esc(r) + '" tabindex="0" role="button" aria-label="Router ' + esc(r) + ': process its next pending item"><circle class="rt-circ" cx="' + p.x + '" cy="' + p.y + '" r="' + RADIUS + '"/><text class="rt-name" x="' + p.x + '" y="' + (p.y + 5) + '" text-anchor="middle">' + esc(r) + "</text></g>");
    });
    sim.pcs.forEach(function (pc) {
      var q = pp[pc.name], subs = sim.groups.filter(function (g) { return sim.members[pc.name][g]; });
      o.push('<g class="bt-pc" data-pc="' + esc(pc.name) + '" tabindex="0" role="button" aria-label="PC ' + esc(pc.name) + ': send a multicast packet as a source"><rect x="' + (q.x - 26) + '" y="' + (q.y - 17) + '" width="52" height="34" rx="4" stroke="' + pc.color + '"/><text x="' + q.x + '" y="' + (q.y - 1) + '" text-anchor="middle">' + esc(pc.name) + '</text><text class="bt-sub" x="' + q.x + '" y="' + (q.y + 11) + '" text-anchor="middle">' + (subs.length ? "◀ " + esc(subs.map(function (g) { return g.split(".").slice(2).join("."); }).join(" ")) : "") + "</text></g>");
    });
    net.routers.forEach(function (r) {
      sim.queue[r].forEach(function (it, k) {
        var from = it.from.kind === "host" ? pp[it.from.name] : net.pos[it.from.name], c = lerp(from, net.pos[r], 0.75, 0), pc = pcBy2(sim, it.s);
        var dx = net.pos[r].x - from.x, dy = net.pos[r].y - from.y, len = Math.sqrt(dx * dx + dy * dy) || 1, sh = (k % 3) * 14 - 14, cx = c.x - dx / len * sh, cy = c.y - dy / len * sh;
        var letter = it.type === "native" ? "M" : "T";
        o.push('<g class="bt-msg bt-' + it.type + '" data-msg="' + esc(r + ":" + it.type + ":" + it.s + ":" + it.from.name) + '"><title>' + esc(tipOf(sim, it, r)) + '</title><circle cx="' + cx + '" cy="' + cy + '" r="8" fill="' + pc.color + '" stroke="' + pc.color + '"/><text x="' + cx + '" y="' + (cy + 3.5) + '" text-anchor="middle">' + letter + "</text>" + (it.type === "bierte" ? '<text class="bt-bits" x="' + cx + '" y="' + (cy - 11) + '" text-anchor="middle">' + esc(bitsList(it.bits)) + "</text>" : "") + "</g>");
      });
    });
    o.push("</svg>");
    return o.join("");
  }

  function mountBierTe(el, opts) {
    if (!base.parseTopology || !M.parseNet) { el.textContent = "The BIER-TE demo needs routing.js and mcast.js (load them before bierte.js)."; return; }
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
    var bAll = document.createElement("button"), bTree = document.createElement("button"), selTree = document.createElement("select"), selGroup = document.createElement("select"), bReset = document.createElement("button"), bRecomp = document.createElement("button"), bSpt = document.createElement("button");
    selTree.setAttribute("aria-label", "Source of the tree"); selGroup.setAttribute("aria-label", "Group of the packets and of the tree");
    bAll.textContent = "Process everything pending"; bTree.textContent = "Show the BIER-TE tree of"; bReset.textContent = "Reset"; bRecomp.textContent = "Controller: recompute the tree"; bSpt.textContent = "Controller: shortest-path tree";
    buttons.appendChild(bAll); buttons.appendChild(bTree); buttons.appendChild(selTree); buttons.appendChild(document.createTextNode(" group ")); buttons.appendChild(selGroup); buttons.appendChild(bRecomp); buttons.appendChild(bSpt); buttons.appendChild(bReset);
    var hint = document.createElement("div"); hint.className = "rt-small";
    hint.innerHTML = "BIER-TE (RFC 9262): a bit of the BitString is an <b>adjacency</b> (the small numbers along the links, one per direction, plus a local_decap bit per router with PCs), not a router. The <b>controller</b> chooses the tree of the flow (source, group) and installs its BitString in the BFIR; the routers just follow the bits of their own adjacencies, they do not use the unicast routing. " +
      "<b>Click a PC</b> to send a packet (<b>M</b> bubble, then <b>T</b> bubbles with their bits); <b>click a router</b> to process one packet. <b>Show the BIER-TE tree</b>, then <b>click a link</b> and use <i>Toggle the link in the tree</i> to engineer the tree. " +
      "Nothing is automatic: after a link failure or a membership change the installed tree is out of date until you use <i>Controller: recompute the tree</i>.";
    var err = document.createElement("div"); err.className = "rt-err";
    var netDiv = document.createElement("div"), treeDiv = document.createElement("div"), status = document.createElement("div"); status.className = "rt-status";
    treeDiv.className = "bt-treeinfo rt-small"; treeDiv.style.display = "none";
    var panel = document.createElement("div"); panel.className = "rt-linkedit";
    panel.innerHTML = '<span class="rt-ltitle"></span> <button type="button" class="rt-lfail">Fail the link</button> <button type="button" class="rt-lrestore">Repair the link</button> <button type="button" class="rt-ltree">Toggle the link in the tree</button> <button type="button" class="rt-lclose">Close</button>';
    var subsDiv = document.createElement("div"), cardsDiv = document.createElement("div"), logDiv = document.createElement("div"); logDiv.className = "rt-log";
    [controls, hint, buttons, err, netDiv, treeDiv, panel, subsDiv, status, logDiv, cardsDiv].forEach(function (x) { el.appendChild(x); });

    var sim = null, pp = null;
    function log(h) { var d = document.createElement("div"); d.className = "rt-entry"; d.innerHTML = h; logDiv.appendChild(d); logDiv.scrollTop = logDiv.scrollHeight; }
    function linesHtml(lines) { return lines.map(function (l) { return "<div class='bt-" + (l.kind === "drop" ? "drop" : l.kind === "prune" ? "prunel" : l.kind === "join" ? "joinl" : l.kind === "ok" ? "okl" : l.kind === "deliver" ? "deliver" : l.kind === "data" || l.kind === "send" ? "datal" : "infol") + "'>" + esc(l.text) + "</div>"; }).join(""); }

    function uniHtml(r) {
      var o = ["<div class='rt-small'><b>Unicast routing table</b> (converged)</div><table class='bt-t'><tr><th>destination</th><th>next hop</th><th>cost</th></tr>"];
      M.uniTable(sim, r).forEach(function (x) { o.push("<tr><td>" + esc(x.dest) + (x.kind === "pc" ? " <span class='rt-small'>(host)</span>" : "") + "</td><td>" + (x.direct ? "directly connected" : x.next ? esc(x.next) : "<span class='bt-drop'>unreachable</span>") + (x.ties.length ? " <span class='rt-small'>(equal cost via " + x.ties.map(esc).join(", ") + ")</span>" : "") + "</td><td>" + (x.cost >= INF ? "∞" : x.cost) + "</td></tr>"); });
      o.push("</table>");
      return o.join("");
    }
    function biftHtml(r) {
      var rows = biftOf(sim, r);
      var o = ["<div class='rt-small'><b>BIFT-TE</b> of " + esc(r) + ": only the bits of its own adjacencies (reset bits in the copies: " + esc(bitsList(rows.map(function (x) { return x.bit; }))) + ")</div><table class='bt-t bt-bift'><tr><th>bit</th><th>adjacency</th><th>status</th></tr>"];
      rows.forEach(function (x) {
        o.push("<tr><td>" + x.bit + "</td><td>" + (x.type === "decap" ? "local_decap (deliver to the local members)" : "forward_connected to <b>" + esc(x.nbr) + "</b>") + "</td><td>" + (x.down ? "<span class='bt-drop'>down</span>" : "up") + "</td></tr>");
      });
      o.push("</table>");
      return o.join("");
    }
    function itemText(it) {
      var pc = pcBy2(sim, it.s), who = esc(it.from.name);
      if (it.type === "native") return dotOf(pc) + "native packet #" + it.id + " (" + esc(it.s) + ", " + esc(it.g) + ") from " + who;
      return dotOf(pc) + "BIER-TE packet #" + it.id + " (" + esc(it.s) + ", " + esc(it.g) + ") <span class='bt-mono'>" + esc(bitsList(it.bits)) + "</span> from " + who;
    }
    function queueHtml(r) {
      var q = sim.queue[r];
      return "<div class='rt-small'><b>Pending</b>: " + (q.length ? q.map(function (it, i) { return (i ? ", " : "") + (i === 0 ? "<b>next → </b>" : "") + itemText(it); }).join("") : "nothing") + "</div>";
    }
    function cardsHtml() {
      var o = ['<div class="bt-cards">'];
      sim.net.routers.forEach(function (r) { o.push('<div class="bt-card" data-card="' + esc(r) + '"><h4>' + esc(r) + (M.pcsAt(sim, r).length ? " <span class='rt-small'>(hosts: " + M.pcsAt(sim, r).map(function (p) { return esc(p.name); }).join(", ") + ")</span>" : "") + "</h4>" + queueHtml(r) + biftHtml(r) + uniHtml(r) + "</div>"); });
      o.push("</div>");
      return o.join("");
    }
    function membersHtml() {
      var o = ["<div class='rt-small'><b>Group members</b>: a check box makes the PC of the row a member of the group of the column (its router will deliver the packets of the group); <i>received</i> counts the packets delivered. The installed trees do not follow the members by themselves.</div><table class='bt-t bt-subs'><tr><th></th>" + sim.groups.map(function (g) { return "<th>" + esc(g) + "</th>"; }).join("") + "</tr>"];
      sim.pcs.forEach(function (pc) {
        o.push("<tr><th>" + dotOf(pc) + esc(pc.name) + " <span class='rt-small'>(" + esc(pc.router) + ")</span></th>" + sim.groups.map(function (g) {
          var n = receivedCount(sim, pc.name, g);
          return "<td><label><input type='checkbox' data-mem='" + esc(pc.name + "|" + g) + "'" + (sim.members[pc.name][g] ? " checked" : "") + "></label>" + (n ? " <span class='rt-small'>(received " + n + ")</span>" : "") + "</td>";
        }).join("") + "</tr>");
      });
      o.push("</table>");
      return o.join("");
    }
    function treeHtml() {
      var s0 = sim.showTree, g0 = sim.group, pc = pcBy2(sim, s0), f = flowOf(sim, s0, g0), t = treeOf(sim, s0, g0), want = computeTree(sim, s0, g0, f ? f.mode : "spt", f ? f.links : {});
      var txt = function (a) { return a.map(function (x) { return esc(x.from) + "→" + esc(x.to === "decap" ? "decap" : x.to) + " (bit " + x.bit + ")"; }).join(", "); };
      var o = ["<b>Flow (" + dotOf(pc) + esc(s0) + ", " + esc(g0) + ")</b>: "];
      if (!f) o.push("no tree installed yet (the controller installs the shortest-path tree when the first packet arrives at the BFIR). The tree it would install: " + txt(want.edges) + ".");
      else {
        o.push((f.mode === "spt" ? "tree = union of the unicast shortest paths" : "engineered tree = spanning tree of the chosen links " + (Object.keys(f.links).sort().join(", ") || "(none)")) + ". Installed BitString at the BFIR: <span class='bt-mono'>" + esc(bitsList(f.bits)) + "</span> = <span class='bt-mono'>" + esc(bsText(f.bits, sim.bsl)) + "</span> (" + f.bits.length + " bit" + (f.bits.length === 1 ? "" : "s") + "). Adjacencies: " + txt(f.edges) + ".");
        if (t.reached.join() !== targetPcs(sim, g0, s0).map(function (x) { return x.name; }).sort().join()) o.push(" <span class='bt-stale'>The next packet reaches " + (t.reached.length ? t.reached.map(esc).join(", ") : "nobody") + " but the members are " + (targetPcs(sim, g0, s0).map(function (x) { return esc(x.name); }).join(", ") || "none") + ": the tree is out of date, use <i>Controller: recompute the tree</i>.</span>");
        else if (stale(sim, s0, g0)) o.push(" <span class='bt-stale'>The controller would now compute a different BitString (" + esc(bitsList(want.bits)) + ").</span>");
        else o.push(" The next packet reaches " + (t.reached.length ? t.reached.map(esc).join(", ") : "nobody") + ".");
        if (f.unreachable.length) o.push(" Not reachable by this tree: " + f.unreachable.map(esc).join(", ") + ".");
      }
      return o.join("");
    }
    function refresh() {
      netDiv.innerHTML = svgOf(sim, pp);
      var l = sim.selLink !== null && sim.selLink !== undefined ? sim.net.links[sim.selLink] : null;
      panel.classList.toggle("rt-open", !!l);
      if (l) { panel.querySelector(".rt-ltitle").innerHTML = "<b>Link " + esc(l.a) + "–" + esc(l.b) + "</b> (" + esc(l.a) + "→" + esc(l.b) + ": " + l.cost + ", " + esc(l.b) + "→" + esc(l.a) + ": " + l.rcost + ")" + (l.down ? ", <span class='rt-news'>failed</span>" : "") + "."; panel.querySelector(".rt-lfail").disabled = !!l.down; panel.querySelector(".rt-lrestore").disabled = !l.down; }
      treeDiv.style.display = sim.showTree ? "" : "none"; treeDiv.innerHTML = sim.showTree ? treeHtml() : "";
      bTree.textContent = sim.showTree ? "Hide the BIER-TE tree" : "Show the BIER-TE tree of";
      subsDiv.innerHTML = membersHtml(); cardsDiv.innerHTML = cardsHtml();
      var n = pendingTotal(sim);
      status.textContent = n ? n + " item" + (n === 1 ? "" : "s") + " pending: click the routers (bubbles)." : "Nothing pending.";
    }
    function reset() {
      var net = parseNet(inputs.links.value, inputs.positions.value), errs = net.errors.slice(), pcs = { pcs: [], errors: [] }, mb = { groups: [], members: {}, errors: [] };
      var bsl = parseInt(inputs.bsl.value, 10);
      if (BSLS.indexOf(bsl) < 0) errs.push("BitString length: expected one of " + BSLS.join(", ") + ", got '" + inputs.bsl.value + "'");
      if (!errs.length) {
        pcs = parsePcs(inputs.pcs.value, net.routers);
        if (!pcs.errors.length) mb = parseMembers(inputs.members.value, pcs.pcs);
        errs = errs.concat(pcs.errors, mb.errors);
      }
      if (!errs.length) { var need = assignBits(net, pcs.pcs).count; if (need > bsl) errs.push("The adjacencies need " + need + " bits (one per link direction and one local_decap per router with PCs): use a longer BitString or fewer links."); }
      if (errs.length) { err.textContent = errs.join("\n"); return; }
      var sm = makeSim(net, pcs.pcs, mb.groups, mb.members, bsl);
      if (!connectivity(sm)) { err.textContent = "The network must be connected (the unicast routing has converged)."; return; }
      err.textContent = ""; sim = sm; sim.selLink = null; sim.showTree = null; pp = pcPositions(net, pcs.pcs);
      selTree.innerHTML = pcs.pcs.map(function (p) { return "<option>" + esc(p.name) + "</option>"; }).join("");
      selGroup.innerHTML = mb.groups.map(function (g) { return "<option>" + esc(g) + "</option>"; }).join("");
      logDiv.innerHTML = "";
      log("Ready. The small numbers along the links are the bits of the adjacencies (one per direction). Click a PC to send a packet, then click the routers to process it; show the tree to engineer it with the links.");
      refresh();
    }
    function target(ev) {
      var g = ev.target; while (g && g !== netDiv && !(g.getAttribute && (g.getAttribute("data-r") || g.getAttribute("data-pc") || g.getAttribute("data-l") !== null))) g = g.parentNode;
      return g && g !== netDiv ? g : null;
    }
    function activate(g) {
      if (g.getAttribute("data-pc")) { var r0 = send(sim, g.getAttribute("data-pc"), sim.group); log(linesHtml(r0.lines)); refresh(); return; }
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
    panel.querySelector(".rt-ltree").addEventListener("click", function () {
      var l = sim.net.links[sim.selLink];
      if (!sim.showTree) { sim.showTree = selTree.value; }
      var r = toggleLink(sim, sim.showTree, sim.group, l.a, l.b);
      if (r) log(linesHtml(r.lines)); refresh();
    });
    bRecomp.addEventListener("click", function () {
      var s0 = sim.showTree || selTree.value, f = flowOf(sim, s0, sim.group), r = recompute(sim, s0, sim.group, f ? f.mode : "spt");
      sim.showTree = s0; log(linesHtml(r.lines)); refresh();
    });
    bSpt.addEventListener("click", function () {
      var s0 = sim.showTree || selTree.value, r = recompute(sim, s0, sim.group, "spt");
      sim.showTree = s0; log(linesHtml(r.lines)); refresh();
    });
    panel.querySelector(".rt-lclose").addEventListener("click", function () { sim.selLink = null; refresh(); });
    subsDiv.addEventListener("change", function (ev) {
      var c = ev.target; if (!c.getAttribute || !c.getAttribute("data-mem")) return;
      var parts = c.getAttribute("data-mem").split("|"), r = setMember(sim, parts[0], parts[1], c.checked);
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
    selGroup.addEventListener("change", function () { sim.group = selGroup.value; refresh(); });
    selTree.addEventListener("change", function () { if (sim.showTree) { sim.showTree = selTree.value; refresh(); } });
    bReset.addEventListener("click", reset);
    reset();
  }

  ProtoDemo.bierteMount = mountBierTe;
  ProtoDemo.protocols.bierte = mountBierTe;
  function autoMount() {
    var nodes = document.querySelectorAll(".protocol-demo[data-protocol]");
    Array.prototype.forEach.call(nodes, function (el) {
      if (el.getAttribute("data-protocol") === "bierte" && !el.getAttribute("data-mounted")) { el.setAttribute("data-mounted", "1"); mountBierTe(el); }
    });
  }
  if (typeof document !== "undefined") {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", autoMount);
    else autoMount();
  }
})(typeof window !== "undefined" ? window : this);

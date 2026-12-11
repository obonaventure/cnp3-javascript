/*
 * BIER: Bit Indexed Explicit Replication (RFC 8279), forwarding plane.
 *
 * The unicast routing (IGP) has converged (tables shown, possibly asymmetric costs, links that fail). Two kinds of nodes: PCs (sources and receivers) and routers; all the links are
 * point-to-point. Every router is a BFR (Bit-Forwarding Router) with a BFR-id; a BFR-id d gives a Set Identifier SI = (d-1) div BSL and a bit position (d-1) mod BSL + 1 (bit 1 is the rightmost).
 * The core routers keep NO per-group state: a packet carries the set of its destinations (the BFERs, Bit-Forwarding Egress Routers) as a BitString.
 *   - a router builds its BIFT (Bit Index Forwarding Table) from the IGP: for every BFR-id, the next hop BFR-NBR towards that BFR and the Forwarding Bit Mask F-BM (all the bits whose next hop is that neighbour);
 *   - the receivers join a group (check boxes); the overlay signalling (BGP, controller, ...) is not simulated: the ingress router (BFIR) knows at once which BFERs have members of the group;
 *   - a click on a PC sends a native multicast packet (S, G) to its router; the BFIR encapsulates it: one BIER packet per SI that has BFERs, with the BitString of the BFERs of G in that SI;
 *   - a click on a router processes ONE pending packet with the forwarding procedure of RFC 8279, section 6.5: while the BitString is not empty, take the lowest bit that is set, look up the BIFT entry
 *     of its BFR-id; if the BFR-NBR is the router itself the packet is decapsulated and delivered to the local members of G, otherwise a copy with BitString & F-BM is sent to the BFR-NBR and the bits of
 *     F-BM are cleared in the original BitString (so every BFER gets exactly one copy and no loop is possible);
 *   - link failure / repair: the IGP recomputes the tables (so the BIFTs); the packets in flight on the failed link are lost. There is no BIER state to repair.
 * Not done: the IGP/BGP/OSPF/IS-IS advertisement of the BFR-ids and BIFT construction (the BIFTs come from the converged unicast tables), the overlay (MVPN, IGMP/PIM at the edge), several BIER sub-domains,
 * BIER-TE, fast reroute, MPLS / Ethernet encapsulation (fields TTL, Proto, Entropy, OAM), ECMP (the first equal-cost next hop is used).
 *
 * Depends on routing.js and mcast.js (parsers, unicast tables, links).
 */
(function (global) {
  "use strict";
  var ProtoDemo = global.ProtoDemo || (global.ProtoDemo = { protocols: {} });
  var base = ProtoDemo.routing || {}, M = ProtoDemo.mcast || {};

  var DEFAULT_MEMBERS = "239.1.1.1: pc2 pc3 pc4";
  var DEFAULT_BSL = 8;
  var BSLS = [4, 8, 16, 32, 64];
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
  /** an IPv4 multicast group 224.0.0.0/4 */
  function validGroup(g) { var m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(g); return !!m && [m[1], m[2], m[3], m[4]].every(function (x) { return +x <= 255; }) && +m[1] >= 224 && +m[1] <= 239; }
  /** "R1:1; R2:2" (default: 1, 2, 3, ... in the order of the routers) -> {ids: {router: id}, errors} */
  function parseIds(text, routers, bsl) {
    var ids = {}, errors = [], used = {}, any = false;
    String(text || "").split(/[;,\n]+/).forEach(function (item) {
      item = item.trim(); if (!item) return; any = true;
      var m = /^([A-Za-z0-9]+)\s*:\s*(\d+)$/.exec(item);
      if (!m || routers.indexOf(m[1]) < 0) { errors.push("BFR-ids: expected 'R1:1' with a known router, got '" + item + "'"); return; }
      var d = parseInt(m[2], 10);
      if (d < 1 || d > bsl * 8) { errors.push("BFR-ids: " + m[1] + ":" + d + " must be between 1 and " + bsl * 8 + " (8 sets of " + bsl + " bits at most)"); return; }
      if (used[d]) { errors.push("BFR-ids: " + d + " is used by " + used[d] + " and " + m[1]); return; }
      if (ids[m[1]]) { errors.push("BFR-ids: " + m[1] + " appears twice"); return; }
      used[d] = m[1]; ids[m[1]] = d;
    });
    if (!errors.length) {
      if (!any) routers.forEach(function (r, i) { ids[r] = i + 1; });
      else routers.forEach(function (r) { if (!ids[r]) errors.push("BFR-ids: " + r + " has no BFR-id"); });
    }
    return { ids: ids, errors: errors };
  }

  // ---- bit strings: sorted arrays of bit positions (1 = rightmost)
  function siOf(id, bsl) { return Math.floor((id - 1) / bsl); }
  function bitOf(id, bsl) { return (id - 1) % bsl + 1; }
  function bsText(bits, bsl) {
    var s = "";
    for (var i = bsl; i >= 1; i--) { s += bits.indexOf(i) >= 0 ? "1" : "0"; if (bsl > 4 && i > 1 && (i - 1) % 4 === 0) s += " "; }
    return s;
  }
  function bitsAnd(a, b) { return a.filter(function (x) { return b.indexOf(x) >= 0; }); }
  function bitsMinus(a, b) { return a.filter(function (x) { return b.indexOf(x) < 0; }); }

  function makeSim(net, pcs, groups, members, bsl, ids) {
    var sim = { net: net, pcs: pcs, groups: groups.slice(), group: groups[0], bsl: bsl || DEFAULT_BSL, ids: ids, byId: {}, members: {}, dist: M.allPairs(net), queue: {}, received: {}, seq: 1, sent: {}, steps: 0 };
    net.routers.forEach(function (r) { sim.queue[r] = []; sim.byId[ids[r]] = r; });
    pcs.forEach(function (p) {
      sim.members[p.name] = {}; sim.received[p.name] = {};
      groups.forEach(function (g) { sim.members[p.name][g] = !!((members || {})[p.name] || {})[g]; });
    });
    return sim;
  }
  var pcBy = M.pcBy, pcsAt = M.pcsAt, uniTable = M.uniTable, routerNeighbours = M.routerNeighbours, nexts = M.nexts;
  function pendingTotal(sim) { var n = 0; sim.net.routers.forEach(function (r) { n += sim.queue[r].length; }); return n; }
  function receivedCount(sim, pc, g) { return (sim.received[pc][g] || []).length; }
  function sets(sim) { var n = 0; sim.net.routers.forEach(function (r) { n = Math.max(n, siOf(sim.ids[r], sim.bsl) + 1); }); return n; }

  /** the BIFT of router r: one row per BFR-id (sorted): {id, router, si, bit, nbr (the router itself for its own id, null if unreachable), fbm (the bits of the same SI reachable through the same nbr)} */
  function biftOf(sim, r) {
    var rows = [];
    sim.net.routers.slice().sort(function (a, b) { return sim.ids[a] - sim.ids[b]; }).forEach(function (d) {
      var nh = d === r ? r : (nexts(sim, r, d)[0] || null);
      rows.push({ id: sim.ids[d], router: d, si: siOf(sim.ids[d], sim.bsl), bit: bitOf(sim.ids[d], sim.bsl), nbr: nh, fbm: [] });
    });
    rows.forEach(function (x) {
      x.fbm = x.nbr === null ? [] : rows.filter(function (y) { return y.nbr === x.nbr && y.si === x.si; }).map(function (y) { return y.bit; }).sort(function (a, b) { return a - b; });
    });
    return rows;
  }
  function biftEntry(rows, si, bit) { return rows.filter(function (x) { return x.si === si && x.bit === bit; })[0] || null; }

  /** the BFERs of the group seen from a source: the routers with a member PC (the source PC itself does not count), as {si: bits} */
  function bfersOf(sim, g, src) {
    var out = {}, seen = {};
    sim.pcs.forEach(function (p) {
      if (!sim.members[p.name][g] || p.name === src || seen[p.router]) return;
      seen[p.router] = 1;
      var id = sim.ids[p.router], si = siOf(id, sim.bsl);
      (out[si] = out[si] || []).push(bitOf(id, sim.bsl));
    });
    Object.keys(out).forEach(function (k) { out[k].sort(function (a, b) { return a - b; }); });
    return out;
  }
  function memberPcsAt(sim, r, g, src) { return pcsAt(sim, r).filter(function (p) { return sim.members[p.name][g] && p.name !== src; }); }

  /**
   * RFC 8279, 6.5: the forwarding procedure on router r for a BIER packet (si, bits). Calls onCopy(nbr, bits, entry) for every copy sent to a neighbour and onLocal(pcs, entry) for the local delivery;
   * returns the lines of the explanation.
   */
  function forward(sim, r, si, bits, g, src, onCopy, onLocal) {
    var rows = biftOf(sim, r), rem = bits.slice(), lines = [], bsl = sim.bsl, guard = 0;
    while (rem.length && guard++ <= bsl) {
      var b = Math.min.apply(null, rem), e = biftEntry(rows, si, b);
      var head = "The lowest bit set is " + b + " (SI " + si + ", BFR-id " + (e ? e.id + " = " + e.router : "?") + "): ";
      if (!e || !e.nbr) {
        lines.push({ kind: "drop", text: head + (e ? r + " has no route towards " + e.router + ": the bit is cleared, " + e.router + " will not get the packet." : "no BFR has this id: the bit is cleared.") });
        rem = bitsMinus(rem, [b]); continue;
      }
      if (e.nbr === r) {
        var local = memberPcsAt(sim, r, g, src);
        lines.push({ kind: "deliver", text: head + "the BIFT entry points to " + r + " itself (F-BM " + bsText(e.fbm, bsl) + "): " + r + " is a BFER, it removes the BIER header and " + (local.length ? "delivers the packet to " + local.map(function (p) { return p.name; }).join(", ") + "." : "has no member of " + g + " to deliver it to.") });
        onLocal(local, e); rem = bitsMinus(rem, e.fbm); continue;
      }
      var copy = bitsAnd(rem, e.fbm);
      lines.push({ kind: "ok", text: head + "BIFT: BFR-NBR " + e.nbr + ", F-BM " + bsText(e.fbm, bsl) + ". " + r + " sends to " + e.nbr + " a copy with BitString " + bsText(rem, bsl) + " AND " + bsText(e.fbm, bsl) + " = " + bsText(copy, bsl) + ", and clears the bits of the F-BM in its own BitString" + (rem.length > copy.length ? "" : " (nothing remains)") + "." });
      onCopy(e.nbr, copy, e); rem = bitsMinus(rem, e.fbm);
    }
    if (!rem.length && lines.length) lines.push({ kind: "info", text: "The BitString is empty: the processing of the packet is finished." });
    return lines;
  }

  /** a PC sends a native multicast packet (itself, G) to its router, the BFIR */
  function send(sim, pcName, g) {
    var p = pcBy(sim, pcName), id = sim.seq++; g = g || sim.group;
    sim.queue[p.router].push({ type: "native", g: g, s: pcName, id: id, from: { kind: "host", name: pcName } });
    sim.sent[pcName] = (sim.sent[pcName] || 0) + 1;
    return { id: id, router: p.router, lines: [{ kind: "send", text: pcName + " sends the multicast packet #" + id + " (" + pcName + ", " + g + ") to its router " + p.router + ", the BFIR; it waits in the queue of " + p.router + "." }] };
  }
  /** a receiver joins or leaves a group (the overlay is not simulated: the BFIRs know it at once); null if nothing changes */
  function setMember(sim, pcName, g, on) {
    var p = pcBy(sim, pcName);
    if (!p || sim.groups.indexOf(g) < 0 || !!sim.members[pcName][g] === on) return null;
    sim.members[pcName][g] = on;
    return { lines: [{ kind: on ? "join" : "prune", text: pcName + " " + (on ? "joins" : "leaves") + " the group " + g + ": " + p.router + " (BFR-id " + sim.ids[p.router] + ") " + (on ? "becomes" : "may stop being") + " a BFER of " + g + ". The BFIRs know it at once (overlay signalling not simulated); no router of the core changes anything; the packets already in flight keep their BitString." }] };
  }

  /** process the oldest pending packet of the router; {item, lines, kind, copies: [{to, bits}], delivered: [pc]} */
  function step(sim, r) {
    var it = sim.queue[r].shift(), g;
    if (!it) return { item: null, lines: [{ kind: "info", text: r + " has nothing to process." }], kind: "idle" };
    sim.steps++; g = it.g;
    var lines = [], res = { item: it, lines: lines, kind: "", copies: [], delivered: [] };
    function deliver(pcs) {
      pcs.forEach(function (p) { (sim.received[p.name][g] = sim.received[p.name][g] || []).push(it.id); res.delivered.push(p.name); });
    }
    function run(si, bits) {
      var ls = forward(sim, r, si, bits, g, it.s,
        function (nbr, copy) { sim.queue[nbr].push({ type: "bier", g: g, s: it.s, id: it.id, si: si, bits: copy, from: { kind: "router", name: r } }); res.copies.push({ to: nbr, si: si, bits: copy }); },
        function (pcs) { deliver(pcs); });
      ls.forEach(function (l) { lines.push(l); });
    }
    if (it.type === "native") {
      lines.push({ kind: "data", text: r + " (BFIR) processes the native multicast packet #" + it.id + " (" + it.s + ", " + g + ") received from " + it.from.name + "." });
      var by = bfersOf(sim, g, it.s), sis = Object.keys(by).map(Number).sort(function (a, b) { return a - b; });
      if (!sis.length) { lines.push({ kind: "drop", text: "No BFER has a member of " + g + ": the packet is dropped." }); res.kind = "nomember"; return res; }
      res.kind = "encapsulated"; res.sets = sis;
      lines.push({ kind: "ok", text: r + " finds the BFERs of " + g + ": " + sis.map(function (si) { return "SI " + si + ": " + by[si].map(function (b) { return sim.byId[si * sim.bsl + b]; }).join(", "); }).join("; ") + ". It encapsulates the packet: one BIER packet per SI" + (sis.length > 1 ? " (" + sis.length + " sets: the BitString is too short for all the BFERs)" : "") + "." });
      sis.forEach(function (si) {
        lines.push({ kind: "ok", text: "BIER packet for SI " + si + ": BitString " + bsText(by[si], sim.bsl) + "." });
        run(si, by[si]);
      });
      return res;
    }
    lines.push({ kind: "data", text: r + " processes the BIER packet #" + it.id + " (" + it.s + ", " + g + ") received from " + it.from.name + ": SI " + it.si + ", BitString " + bsText(it.bits, sim.bsl) + "." });
    res.kind = "forwarded";
    run(it.si, it.bits);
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

  /** the link a-b fails or is repaired: the IGP recomputes its tables (so the BIFTs); the packets in flight on a failed link are lost */
  function setLinkUp(sim, a, b, up) {
    var l = M.findLink(sim.net, a, b);
    if (!l || !!l.down === !up) return null;
    l.down = !up; sim.dist = M.allPairs(sim.net);
    var res = { up: up, lost: [], lines: [] }, lines = res.lines;
    lines.push({ kind: up ? "ok" : "drop", text: "The link " + a + "–" + b + (up ? " is repaired" : " fails") + ". The IGP recomputes its tables (" + a + "→" + b + ": " + l.cost + ", " + b + "→" + a + ": " + l.rcost + "), so every router rebuilds its BIFT; there is no multicast state to repair." });
    if (!up) [a, b].forEach(function (r) {
      var o = r === a ? b : a;
      sim.queue[r] = sim.queue[r].filter(function (it) {
        if (it.from.kind === "router" && it.from.name === o) { res.lost.push({ router: r, item: it }); lines.push({ kind: "drop", text: "The packet #" + it.id + " (" + it.s + ", " + it.g + ") that " + o + " sent to " + r + " is lost with the link." }); return false; }
        return true;
      });
    });
    return res;
  }

  /**
   * the tree that the next packet of (source, G) would follow with the current BIFTs: edges {from, to, bits, host} and the PCs reached (a dry run of the forwarding procedure)
   */
  function treeOf(sim, s, g) {
    var edges = {}, reached = [], p = pcBy(sim, s), by = bfersOf(sim, g, s), guard = 0;
    Object.keys(by).forEach(function (k) {
      var si = +k, todo = [{ r: p.router, bits: by[k] }];
      while (todo.length && guard++ < 1000) {
        var x = todo.shift();
        forward(sim, x.r, si, x.bits, g, s,
          function (nbr, copy) { edges[x.r + ">" + nbr + ":" + si] = { from: x.r, to: nbr, host: false, si: si, bits: copy }; todo.push({ r: nbr, bits: copy }); },
          function (pcs) { pcs.forEach(function (m) { edges[x.r + ">" + m.name + ":" + si] = { from: x.r, to: m.name, host: true, si: si, bits: [] }; reached.push(m.name); }); });
      }
    });
    return { edges: Object.keys(edges).sort().map(function (k) { return edges[k]; }), reached: reached.sort() };
  }
  /** the ideal tree: the union of the hop-by-hop unicast paths from the router of the source to the routers of the members */
  function idealTree(sim, s, g) {
    var p = pcBy(sim, s), edges = {}, unreachable = [];
    sim.pcs.forEach(function (m) {
      if (!sim.members[m.name][g] || m.name === s) return;
      var x = p.router, path = [], n = 0, ok = true;
      while (x !== m.router && n++ <= sim.net.routers.length) {
        var nh = nexts(sim, x, m.router)[0];
        if (!nh) { ok = false; break; }
        path.push({ from: x, to: nh, host: false }); x = nh;
      }
      if (!ok || x !== m.router) { unreachable.push(m.name); return; }
      path.forEach(function (ed) { edges[ed.from + ">" + ed.to] = ed; });
      edges[m.router + ">" + m.name] = { from: m.router, to: m.name, host: true };
    });
    return { edges: Object.keys(edges).sort().map(function (k) { return edges[k]; }), unreachable: unreachable };
  }

  ProtoDemo.bier = {
    DEFAULT_MEMBERS: DEFAULT_MEMBERS, DEFAULT_BSL: DEFAULT_BSL, BSLS: BSLS, parseMembers: parseMembers, parseIds: parseIds, validGroup: validGroup, siOf: siOf, bitOf: bitOf, bsText: bsText, bitsAnd: bitsAnd, bitsMinus: bitsMinus,
    makeSim: makeSim, biftOf: biftOf, bfersOf: bfersOf, forward: forward, send: send, setMember: setMember, step: step, runAll: runAll, setLinkUp: setLinkUp,
    pendingTotal: pendingTotal, receivedCount: receivedCount, treeOf: treeOf, idealTree: idealTree, sets: sets
  };

  // ------------------------------------------------------------------ the page

  var parseNet = M.parseNet, parsePcs = M.parsePcs, connectivity = M.connectivity, pcBy2 = M.pcBy;
  var DEFAULT_LINKS = M.DEFAULT_LINKS, DEFAULT_POSITIONS = M.DEFAULT_POSITIONS, DEFAULT_PCS = M.DEFAULT_PCS;
  var CSS = [
    ".bi-link{cursor:pointer}.bi-link .rt-hit{stroke:transparent;stroke-width:14}.bi-link.bi-sel .rt-vis{stroke-width:7}.bi-link .bi-la{stroke-width:3}.bi-link.bi-dead .rt-vis{stroke:var(--rt-news);stroke-dasharray:7 6}.bi-link .rt-vis{stroke:var(--rt-link);stroke-width:4}",
    ".bi-link .rt-cbg{fill:var(--bi-bg,#fff);stroke:var(--rt-link)}.bi-link .rt-cost{font-size:12px;fill:currentColor}.rt{--bi-bg:#fff}@media (prefers-color-scheme:dark){.rt{--bi-bg:#222}}",
    ".bi-hl{stroke:var(--rt-link);stroke-width:3}",
    ".bi-node{cursor:pointer}.bi-node .rt-circ{fill:var(--bi-bg);stroke:var(--rt-link);stroke-width:3}.bi-node .rt-name{font-weight:700;fill:currentColor;font-size:14px}.bi-node.bi-pend .rt-circ{stroke:var(--rt-msg);stroke-width:7}",
    ".bi-pc{cursor:pointer}.bi-pc rect{fill:var(--bi-bg);stroke-width:4}.bi-pc text{fill:currentColor;font-size:12px;font-weight:700}.bi-pc .bi-sub{font-weight:400;font-size:10px}",
    ".bi-arrow,.bi-ideal{pointer-events:none}.bi-msg{cursor:help}.bi-arrow{fill:none;stroke-width:3.5}.bi-arrow.bi-tree{stroke-width:4.5}.bi-ideal{fill:none;stroke-width:4;stroke-dasharray:3 6;opacity:.85}",
    ".bi-msg circle{stroke-width:2.5}.bi-msg text{font-size:10px;font-weight:700;fill:#fff}.bi-msg.bi-prune circle,.bi-msg.bi-igmp circle{fill:var(--bi-bg)}.bi-msg.bi-prune circle{stroke:var(--rt-news)}.bi-msg.bi-prune text{fill:var(--rt-news)}.bi-msg.bi-igmp text{fill:currentColor}",
    ".bi-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:.6em}.bi-card{border:1px solid rgba(128,128,128,.45);border-radius:8px;padding:.3em .6em}.bi-card h4{margin:.1em 0}",
    ".bi-t{border-collapse:collapse;font-size:.85em;margin:.2em 0;width:100%}.bi-t th,.bi-t td{border:1px solid rgba(128,128,128,.35);padding:.1em .4em;text-align:left}.bi-subs{width:auto}.bi-subs td{text-align:center}",
    ".bi-drop{color:var(--rt-news);font-weight:700}.bi-prunel{color:var(--rt-news)}.bi-joinl{color:var(--rt-up);font-weight:700}.bi-okl{color:var(--rt-up)}.bi-deliver{color:var(--rt-up);font-weight:700}.bi-datal{font-weight:700}",
    ".bi-bits{font-size:10px;font-family:monospace;font-weight:700;fill:currentColor;pointer-events:none}.bi-node .bi-id{font-size:10px;fill:currentColor;font-weight:400}.bi-msg.bi-native text{fill:#fff}.bi-bift .bi-own td{font-weight:700}.bi-mono{font-family:monospace}",
    ".bi-dot{display:inline-block;width:.8em;height:.8em;border-radius:50%;margin-right:.25em;vertical-align:-1px}"
  ].join("\n");
  function injectCss() {
    if (base.injectCss) base.injectCss();
    if (typeof document === "undefined" || document.getElementById("bi-css")) return;
    var st = document.createElement("style"); st.id = "bi-css"; st.textContent = CSS; document.head.appendChild(st);
  }
  var FIELDS = [
    { key: "links", label: "Links between the routers with their cost: R1-R2:1, … (at most 8 routers); R1-R2:2/5 = cost 2 from R1 to R2 and 5 from R2 to R1", attr: "links", def: DEFAULT_LINKS, wide: 1 },
    { key: "positions", label: "Router positions (optional): R1:x,y; R2:x,y … in a 700 × 360 area", attr: "positions", def: null, wide: 1 },
    { key: "pcs", label: "PCs (sources and receivers) and their router: pc1: R1, pc2: R3, …", attr: "pcs", def: DEFAULT_PCS, wide: 1 },
    { key: "members", label: "Groups and their members at the start (can be changed below): 239.1.1.1: pc2 pc3; 239.1.1.2: pc4", attr: "members", def: DEFAULT_MEMBERS, wide: 1 },
    { key: "bsl", label: "BitString length (4, 8, 16, 32 or 64; the BFR-ids beyond it use other Set Identifiers)", attr: "bsl", def: String(DEFAULT_BSL) },
    { key: "bfr-ids", label: "BFR-ids (optional, default 1, 2, … in the order of the routers): R1:1; R2:2 …", attr: "bfr-ids", def: "" }
  ];
  function dotOf(p) { return "<span class='bi-dot' style='background:" + p.color + "'></span>"; }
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
    if (it.type === "native") return "Native multicast packet #" + it.id + "\nsource " + it.s + ", group " + it.g + "\nsent by " + it.from.name + " to its router " + r + " (the BFIR)\nno BIER header yet: the BFIR will add one";
    var dest = it.bits.map(function (b) { var n = sim.byId[it.si * sim.bsl + b]; return n + " (BFR-id " + (it.si * sim.bsl + b) + ", bit " + b + ")"; });
    return "BIER packet #" + it.id + "\nsource " + it.s + ", group " + it.g + "\nSI " + it.si + ", BitString " + bsText(it.bits, sim.bsl) + "\ndestinations (BFERs): " + dest.join(", ") + "\nsent by " + it.from.name + " to " + r;
  }
  function svgOf(sim, pp) {
    var net = sim.net, o = ['<svg viewBox="0 0 700 360" width="100%" role="img" aria-label="Network"><defs>'];
    sim.pcs.forEach(function (p, i) {
      o.push('<marker id="bi-t' + i + '" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="15" markerHeight="15" markerUnits="userSpaceOnUse" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="' + p.color + '"/></marker>');
      o.push('<marker id="bi-a' + i + '" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="' + p.color + '"/></marker>');
    });
    o.push('<marker id="bi-la" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="context-stroke"/></marker></defs>');
    net.links.forEach(function (l, i) {
      var p = net.pos[l.a], q = net.pos[l.b], asym = l.cost !== l.rcost, len = Math.sqrt((q.x - p.x) * (q.x - p.x) + (q.y - p.y) * (q.y - p.y)) || 1, t0 = (RADIUS + 3) / len;
      var h = '<g class="bi-link' + (l.down ? " bi-dead" : "") + (i === sim.selLink ? " bi-sel" : "") + '" data-l="' + i + '" data-e="' + (l.a < l.b ? l.a + "-" + l.b : l.b + "-" + l.a) + '" tabindex="0" role="button" aria-label="Link ' + esc(l.a) + "-" + esc(l.b) + ': fail or repair it"><line class="rt-hit" x1="' + p.x + '" y1="' + p.y + '" x2="' + q.x + '" y2="' + q.y + '"/>';
      function label(pt, v, tip) { return '<rect x="' + (pt.x - 11) + '" y="' + (pt.y - 10) + '" width="22" height="20" rx="4" class="rt-cbg"/><text x="' + pt.x + '" y="' + (pt.y + 4) + '" text-anchor="middle" class="rt-cost"><title>cost ' + esc(tip) + "</title>" + v + "</text>"; }
      if (!asym) h += '<line class="rt-vis" x1="' + p.x + '" y1="' + p.y + '" x2="' + q.x + '" y2="' + q.y + '"/>' + label(lerp(p, q, 0.5, 0), l.cost, "both directions");
      else {
        var a1 = lerp(p, q, t0, 8), b1 = lerp(p, q, 1 - t0, 8), a2 = lerp(q, p, t0, 8), b2 = lerp(q, p, 1 - t0, 8);
        h += '<line class="rt-vis bi-la" x1="' + a1.x + '" y1="' + a1.y + '" x2="' + b1.x + '" y2="' + b1.y + '" marker-end="url(#bi-la)"/><line class="rt-vis bi-la" x1="' + a2.x + '" y1="' + a2.y + '" x2="' + b2.x + '" y2="' + b2.y + '" marker-end="url(#bi-la)"/>' +
          label(lerp(p, q, 0.5, 20), l.cost, l.a + "→" + l.b) + label(lerp(q, p, 0.5, 20), l.rcost, l.b + "→" + l.a);
      }
      o.push(h + "</g>");
    });
    sim.pcs.forEach(function (p) { var r = net.pos[p.router], q = pp[p.name]; o.push('<line class="bi-hl" x1="' + r.x + '" y1="' + r.y + '" x2="' + q.x + '" y2="' + q.y + '"/>'); });
    var tree = sim.showTree ? treeOf(sim, sim.showTree, sim.group) : null;
    if (tree) {
      var pcT = pcBy2(sim, sim.showTree), idx = sim.pcs.indexOf(pcT);
      tree.edges.forEach(function (x) {
        var from = net.pos[x.from], to = x.host ? pp[x.to] : net.pos[x.to];
        var dl = Math.sqrt((to.x - from.x) * (to.x - from.x) + (to.y - from.y) * (to.y - from.y)) || 1, ts = (RADIUS + 4) / dl, te = 1 - (x.host ? 32 : RADIUS + 6) / dl;
        var a = lerp(from, to, ts, 0), b = lerp(from, to, Math.max(te, ts + 0.05), 0);
        o.push('<line class="bi-arrow bi-tree" data-arrow="' + esc(x.from + ">" + x.to) + '" x1="' + a.x + '" y1="' + a.y + '" x2="' + b.x + '" y2="' + b.y + '" stroke="' + pcT.color + '" marker-end="url(#bi-t' + idx + ')"/>');
        if (!x.host) { var m = lerp(from, to, 0.5, -11); o.push('<text class="bi-bits" x="' + m.x + '" y="' + (m.y + 3) + '" text-anchor="middle">' + esc(bsText(x.bits, sim.bsl)) + (x.si ? " SI" + x.si : "") + "</text>"); }
      });
    }
    net.routers.forEach(function (r) {
      var p = net.pos[r], n = sim.queue[r].length;
      o.push('<g class="bi-node' + (n ? " bi-pend" : "") + '" data-r="' + esc(r) + '" tabindex="0" role="button" aria-label="Router ' + esc(r) + ': process its next pending item"><circle class="rt-circ" cx="' + p.x + '" cy="' + p.y + '" r="' + RADIUS + '"/><text class="rt-name" x="' + p.x + '" y="' + (p.y - 1) + '" text-anchor="middle">' + esc(r) + '</text><text class="bi-id" x="' + p.x + '" y="' + (p.y + 12) + '" text-anchor="middle">id ' + sim.ids[r] + "</text></g>");
    });
    sim.pcs.forEach(function (pc) {
      var q = pp[pc.name], subs = sim.groups.filter(function (g) { return sim.members[pc.name][g]; });
      o.push('<g class="bi-pc" data-pc="' + esc(pc.name) + '" tabindex="0" role="button" aria-label="PC ' + esc(pc.name) + ': send a multicast packet as a source"><rect x="' + (q.x - 26) + '" y="' + (q.y - 17) + '" width="52" height="34" rx="4" stroke="' + pc.color + '"/><text x="' + q.x + '" y="' + (q.y - 1) + '" text-anchor="middle">' + esc(pc.name) + '</text><text class="bi-sub" x="' + q.x + '" y="' + (q.y + 11) + '" text-anchor="middle">' + (subs.length ? "◀ " + esc(subs.map(function (g) { return g.split(".").slice(2).join("."); }).join(" ")) : "") + "</text></g>");
    });
    net.routers.forEach(function (r) {
      sim.queue[r].forEach(function (it, k) {
        var from = it.from.kind === "host" ? pp[it.from.name] : net.pos[it.from.name], c = lerp(from, net.pos[r], 0.75, 0), pc = pcBy2(sim, it.s);
        var dx = net.pos[r].x - from.x, dy = net.pos[r].y - from.y, len = Math.sqrt(dx * dx + dy * dy) || 1, sh = (k % 3) * 14 - 14, cx = c.x - dx / len * sh, cy = c.y - dy / len * sh;
        var letter = it.type === "native" ? "M" : "B";
        o.push('<g class="bi-msg bi-' + it.type + '" data-msg="' + esc(r + ":" + it.type + ":" + it.s + ":" + it.from.name) + '"><title>' + esc(tipOf(sim, it, r)) + '</title><circle cx="' + cx + '" cy="' + cy + '" r="8" fill="' + pc.color + '" stroke="' + pc.color + '"/><text x="' + cx + '" y="' + (cy + 3.5) + '" text-anchor="middle">' + letter + "</text>" + (it.type === "bier" ? '<text class="bi-bits" x="' + cx + '" y="' + (cy - 11) + '" text-anchor="middle">' + esc(bsText(it.bits, sim.bsl)) + (it.si ? " SI" + it.si : "") + "</text>" : "") + "</g>");
      });
    });
    o.push("</svg>");
    return o.join("");
  }

  function mountBier(el, opts) {
    if (!base.parseTopology || !M.parseNet) { el.textContent = "The BIER demo needs routing.js and mcast.js (load them before bier.js)."; return; }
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
    var bAll = document.createElement("button"), bTree = document.createElement("button"), selTree = document.createElement("select"), selGroup = document.createElement("select"), bReset = document.createElement("button");
    selTree.setAttribute("aria-label", "Source of the tree"); selGroup.setAttribute("aria-label", "Group of the packets and of the tree");
    bAll.textContent = "Process everything pending"; bTree.textContent = "Show the BIER tree of"; bReset.textContent = "Reset";
    buttons.appendChild(bAll); buttons.appendChild(bTree); buttons.appendChild(selTree); buttons.appendChild(document.createTextNode(" group ")); buttons.appendChild(selGroup); buttons.appendChild(bReset);
    var hint = document.createElement("div"); hint.className = "rt-small";
    hint.innerHTML = "BIER (RFC 8279): the routers keep <b>no state per group</b>. Every router has a BFR-id (the bit it owns in the BitString) and a BIFT with, for each BFR-id, the next hop and the F-BM (the bits reached through it). " +
      "<b>Click a PC</b> to send a packet to the selected group (<b>M</b> bubble): its router, the BFIR, writes in a BitString the BFERs that have members and sends a BIER packet (<b>B</b> bubble, with its BitString). " +
      "<b>Click a router</b> to process one pending packet: for each bit set, from the lowest, it sends to the BFR-NBR a copy with BitString AND F-BM and clears the F-BM in its own BitString. The check boxes below change the members. <b>Click a link</b> to fail or repair it.";
    var err = document.createElement("div"); err.className = "rt-err";
    var netDiv = document.createElement("div"), treeDiv = document.createElement("div"), status = document.createElement("div"); status.className = "rt-status";
    treeDiv.className = "bi-treeinfo rt-small"; treeDiv.style.display = "none";
    var panel = document.createElement("div"); panel.className = "rt-linkedit";
    panel.innerHTML = '<span class="rt-ltitle"></span> <button type="button" class="rt-lfail">Fail the link</button> <button type="button" class="rt-lrestore">Repair the link</button> <button type="button" class="rt-lclose">Close</button>';
    var subsDiv = document.createElement("div"), cardsDiv = document.createElement("div"), logDiv = document.createElement("div"); logDiv.className = "rt-log";
    [controls, hint, buttons, err, netDiv, treeDiv, panel, subsDiv, status, logDiv, cardsDiv].forEach(function (x) { el.appendChild(x); });

    var sim = null, pp = null;
    function log(h) { var d = document.createElement("div"); d.className = "rt-entry"; d.innerHTML = h; logDiv.appendChild(d); logDiv.scrollTop = logDiv.scrollHeight; }
    function linesHtml(lines) { return lines.map(function (l) { return "<div class='bi-" + (l.kind === "drop" ? "drop" : l.kind === "prune" ? "prunel" : l.kind === "join" ? "joinl" : l.kind === "ok" ? "okl" : l.kind === "deliver" ? "deliver" : l.kind === "data" || l.kind === "send" ? "datal" : "infol") + "'>" + esc(l.text) + "</div>"; }).join(""); }

    function uniHtml(r) {
      var o = ["<div class='rt-small'><b>Unicast routing table</b> (converged)</div><table class='bi-t'><tr><th>destination</th><th>next hop</th><th>cost</th></tr>"];
      M.uniTable(sim, r).forEach(function (x) { o.push("<tr><td>" + esc(x.dest) + (x.kind === "pc" ? " <span class='rt-small'>(host)</span>" : "") + "</td><td>" + (x.direct ? "directly connected" : x.next ? esc(x.next) : "<span class='bi-drop'>unreachable</span>") + (x.ties.length ? " <span class='rt-small'>(equal cost via " + x.ties.map(esc).join(", ") + ")</span>" : "") + "</td><td>" + (x.cost >= INF ? "∞" : x.cost) + "</td></tr>"); });
      o.push("</table>");
      return o.join("");
    }
    function biftHtml(r) {
      var rows = biftOf(sim, r), multi = sets(sim) > 1;
      var o = ["<div class='rt-small'><b>BIFT</b> of " + esc(r) + " (BFR-id " + sim.ids[r] + "): one entry per BFR-id, no state per group</div><table class='bi-t bi-bift'><tr><th>BFR-id</th>" + (multi ? "<th>SI</th>" : "") + "<th>bit</th><th>BFR</th><th>BFR-NBR</th><th>F-BM</th></tr>"];
      rows.forEach(function (x) {
        o.push("<tr" + (x.router === r ? " class='bi-own'" : "") + "><td>" + x.id + "</td>" + (multi ? "<td>" + x.si + "</td>" : "") + "<td>" + x.bit + "</td><td>" + esc(x.router) + "</td><td>" + (x.nbr === r ? "<i>local</i>" : x.nbr ? esc(x.nbr) : "<span class='bi-drop'>no route</span>") + "</td><td class='bi-mono'>" + (x.nbr ? esc(bsText(x.fbm, sim.bsl)) : "") + "</td></tr>");
      });
      o.push("</table>");
      return o.join("");
    }
    function itemText(it) {
      var pc = pcBy2(sim, it.s), who = esc(it.from.name);
      if (it.type === "native") return dotOf(pc) + "native packet #" + it.id + " (" + esc(it.s) + ", " + esc(it.g) + ") from " + who;
      return dotOf(pc) + "BIER packet #" + it.id + " (" + esc(it.s) + ", " + esc(it.g) + ") SI " + it.si + " <span class='bi-mono'>" + esc(bsText(it.bits, sim.bsl)) + "</span> from " + who;
    }
    function queueHtml(r) {
      var q = sim.queue[r];
      return "<div class='rt-small'><b>Pending</b>: " + (q.length ? q.map(function (it, i) { return (i ? ", " : "") + (i === 0 ? "<b>next → </b>" : "") + itemText(it); }).join("") : "nothing") + "</div>";
    }
    function cardsHtml() {
      var o = ['<div class="bi-cards">'];
      sim.net.routers.forEach(function (r) { o.push('<div class="bi-card" data-card="' + esc(r) + '"><h4>' + esc(r) + (M.pcsAt(sim, r).length ? " <span class='rt-small'>(hosts: " + M.pcsAt(sim, r).map(function (p) { return esc(p.name); }).join(", ") + ")</span>" : "") + "</h4>" + queueHtml(r) + biftHtml(r) + uniHtml(r) + "</div>"); });
      o.push("</div>");
      return o.join("");
    }
    function membersHtml() {
      var o = ["<div class='rt-small'><b>Group members</b>: a check box makes the PC of the row a member of the group of the column (its router becomes a BFER of the group); <i>received</i> counts the packets delivered. Packets are sent to the group chosen in the selector above.</div><table class='bi-t bi-subs'><tr><th></th>" + sim.groups.map(function (g) { return "<th>" + esc(g) + "</th>"; }).join("") + "</tr>"];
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
      var s0 = sim.showTree, g0 = sim.group, pc = pcBy2(sim, s0), t = treeOf(sim, s0, g0), id = idealTree(sim, s0, g0);
      var txt = function (a) { return a.map(function (x) { return esc(x.from) + "→" + esc(x.to); }).join(", "); };
      var key = function (a) { return a.map(function (x) { return x.from + ">" + x.to; }).sort().join(); };
      var tre = t.edges.map(function (x) { return { from: x.from, to: x.to }; }).filter(function (x, i, a) { return a.findIndex(function (y) { return y.from === x.from && y.to === x.to; }) === i; });
      var o = ["<b>Tree of (" + dotOf(pc) + esc(s0) + ", " + esc(g0) + ")</b> that the next packet follows with the current BIFTs (thick arrows, the BitString of each copy next to it): "];
      o.push(tre.length ? txt(tre) + "; receivers reached: " + (t.reached.length ? t.reached.map(esc).join(", ") : "none") + "." : "no member (other than the source).");
      o.push(key(tre) === key(id.edges) ? " It is the union of the unicast shortest paths from the BFIR to the BFERs." : " <b>Different from the union of the unicast paths</b>: " + txt(id.edges) + ".");
      if (id.unreachable.length) o.push(" Unreachable: " + id.unreachable.map(esc).join(", ") + ".");
      return o.join("");
    }
    function refresh() {
      netDiv.innerHTML = svgOf(sim, pp);
      var l = sim.selLink !== null && sim.selLink !== undefined ? sim.net.links[sim.selLink] : null;
      panel.classList.toggle("rt-open", !!l);
      if (l) { panel.querySelector(".rt-ltitle").innerHTML = "<b>Link " + esc(l.a) + "–" + esc(l.b) + "</b> (" + esc(l.a) + "→" + esc(l.b) + ": " + l.cost + ", " + esc(l.b) + "→" + esc(l.a) + ": " + l.rcost + ")" + (l.down ? ", <span class='rt-news'>failed</span>" : "") + "."; panel.querySelector(".rt-lfail").disabled = !!l.down; panel.querySelector(".rt-lrestore").disabled = !l.down; }
      treeDiv.style.display = sim.showTree ? "" : "none"; treeDiv.innerHTML = sim.showTree ? treeHtml() : "";
      bTree.textContent = sim.showTree ? "Hide the BIER tree" : "Show the BIER tree of";
      subsDiv.innerHTML = membersHtml(); cardsDiv.innerHTML = cardsHtml();
      var n = pendingTotal(sim);
      status.textContent = n ? n + " item" + (n === 1 ? "" : "s") + " pending: click the routers (bubbles)." : "Nothing pending.";
    }
    function reset() {
      var net = parseNet(inputs.links.value, inputs.positions.value), errs = net.errors.slice(), pcs = { pcs: [], errors: [] }, mb = { groups: [], members: {}, errors: [] }, ids = { ids: {}, errors: [] };
      var bsl = parseInt(inputs.bsl.value, 10);
      if (BSLS.indexOf(bsl) < 0) errs.push("BitString length: expected one of " + BSLS.join(", ") + ", got '" + inputs.bsl.value + "'");
      if (!errs.length) {
        pcs = parsePcs(inputs.pcs.value, net.routers);
        if (!pcs.errors.length) mb = parseMembers(inputs.members.value, pcs.pcs);
        ids = parseIds(inputs["bfr-ids"].value, net.routers, bsl);
        errs = errs.concat(pcs.errors, mb.errors, ids.errors);
      }
      if (errs.length) { err.textContent = errs.join("\n"); return; }
      var sm = makeSim(net, pcs.pcs, mb.groups, mb.members, bsl, ids.ids);
      if (!connectivity(sm)) { err.textContent = "The network must be connected (the unicast routing has converged)."; return; }
      err.textContent = ""; sim = sm; sim.selLink = null; sim.showTree = null; pp = pcPositions(net, pcs.pcs);
      selTree.innerHTML = pcs.pcs.map(function (p) { return "<option>" + esc(p.name) + "</option>"; }).join("");
      selGroup.innerHTML = mb.groups.map(function (g) { return "<option>" + esc(g) + "</option>"; }).join("");
      logDiv.innerHTML = "";
      log("Ready. Every router has a BFR-id and a BIFT built from its unicast routing table. Click a PC to send a packet to the selected group, then click the routers to process it.");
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

  ProtoDemo.bierMount = mountBier;
  ProtoDemo.protocols.bier = mountBier;
  function autoMount() {
    var nodes = document.querySelectorAll(".protocol-demo[data-protocol]");
    Array.prototype.forEach.call(nodes, function (el) {
      if (el.getAttribute("data-protocol") === "bier" && !el.getAttribute("data-mounted")) { el.setAttribute("data-mounted", "1"); mountBier(el); }
    });
  }
  if (typeof document !== "undefined") {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", autoMount);
    else autoMount();
  }
})(typeof window !== "undefined" ? window : this);

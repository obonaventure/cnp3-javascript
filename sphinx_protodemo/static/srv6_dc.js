/*
 * A "big dumb network": a fat-tree (or a multi-plane two-tier Clos) datacenter whose switches have only STATIC routes and forward packets that are SOURCE-ROUTED with SRv6
 * (uN micro-SIDs, as in "Resilient AI Supercomputer Networking using MRC and SRv6", Handley et al., and the talk "Big dumb networks", IRTF Open, IETF 127). Only the use of SRv6 is simulated.
 *
 * Addressing (RFC 8402 architecture, uSID format of RFC 9800 simplified): the destination address of the outer IPv6 header is a 32-bit locator block (fcbb:bb00) followed by six 16-bit uSIDs:
 *   [ uSID of the first switch | uSID of the second switch | ... | downlink number of the destination NIC | 0 ... ]
 * Every switch has one uSID (0x0101 ... for the tier 0, 0x0201 ... for the tier 1, 0x0301 ... for the tier 2). The sender chooses the whole path: ONE destination address = ONE path.
 * Forwarding (uN behaviour, "shift-and-forward"): the switch compares the first 48 bits of the DA (locator + uSID) with its own; if they match it left-shifts the uSIDs by 16 bits (the uSID of the next
 * hop moves into the first 48 bits), decrements the hop limit and looks the new 48-bit prefix up in its STATIC table, which only contains its neighbours (one entry per port) and never changes:
 * no routing protocol, no ECMP hashing, no load-balancing decision, no reaction to a failure (a packet sent on a dead link is lost). All the ECMP of the topology is used by the SENDER: it
 * builds one address per path (the "entropy values" EV of MRC) and sprays its packets over all of them.
 *
 * Pure logic (ProtoDemo.srv6dc): build, paths, forward, makeSender / sendPackets / probe (a minimal MRC-like sender: it retires a path after a loss, replaces it by a backup path, probes the bad paths),
 * load (permutation traffic with SRv6 spraying and with conventional per-flow ECMP hashing). Tests: tests/srv6_dc.js. Depends on routing.js (page styles) only.
 */
(function (global) {
  "use strict";
  var ProtoDemo = global.ProtoDemo || (global.ProtoDemo = { protocols: {} });
  var base = ProtoDemo.routing || {};
  var BLOCK = "fcbb:bb00", NUSID = 6, HOP_LIMIT = 64;
  function esc(s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;"); }
  function hex4(n) { return ("000" + n.toString(16)).slice(-4); }
  /** the text of an SRv6 address: the locator block and the six 16-bit uSIDs */
  function addrText(ids) { var g = [BLOCK]; for (var i = 0; i < NUSID; i++) g.push(hex4(ids[i] || 0)); return g.join(":"); }
  /** the first 48 bits (locator + one uSID) */
  function prefix48(id) { return BLOCK + ":" + hex4(id); }
  function linkId(a, b) { return a < b ? a + "|" + b : b + "|" + a; }

  // ------------------------------------------------------------------ the topology
  /**
   * o: {kind: "fattree", k (2, 4, 6)} or {kind: "clos", leaves, spines, hosts (per leaf), planes}
   * Returns {errors, net: {kind, switches: [{name, tier, plane, usid, ports: [{port, to, kind: "switch" | "host", id: number to look up}], table: {id: port}, x, y}], hosts: [{name, nics: [{sw, port, plane}], rack, addr, x, y}],
   * links: [{id, a, b, host: bool}], sw: {name: switch}, host: {name: host}, tiers}}
   */
  function build(o) {
    o = o || {};
    var errors = [], net = { kind: o.kind === "clos" ? "clos" : "fattree", switches: [], hosts: [], links: [], sw: {}, host: {}, tiers: 0, params: {} };
    function addSw(name, tier, plane) { var n = net.switches.filter(function (s) { return s.tier === tier; }).length + 1, s = { name: name, tier: tier, plane: plane || 0, usid: (tier + 1) * 256 + n, ports: [], table: {}, x: 0, y: 0 }; net.switches.push(s); net.sw[name] = s; return s; }
    function addLink(a, b, host) { var l = { id: linkId(a, b), a: a, b: b, host: !!host }; net.links.push(l); return l; }
    function connect(sa, sb) {   // switch to switch: a port on each side; the static table of each one has the uSID of the other
      var pa = { port: sa.ports.length + 1, to: sb.name, kind: "switch", id: sb.usid }, pb = { port: sb.ports.length + 1, to: sa.name, kind: "switch", id: sa.usid };
      sa.ports.push(pa); sb.ports.push(pb); sa.table[sb.usid] = pa.port; sb.table[sa.usid] = pb.port; addLink(sa.name, sb.name, false);
    }
    var hostN = 0;
    function addHost(sw, nicPort, plane, hostObj) {
      // the host-facing ports are numbered first: the last uSID of a path is the number of that port
      var p = { port: nicPort, to: hostObj.name, kind: "host", id: nicPort }; sw.ports.push(p); sw.table[nicPort] = nicPort;
      hostObj.nics.push({ sw: sw.name, port: nicPort, plane: plane }); addLink(sw.name, hostObj.name, true);
    }
    if (net.kind === "fattree") {
      var k = parseInt(o.k === undefined ? 4 : o.k, 10);
      if (!(k >= 2 && k <= 6 && k % 2 === 0)) errors.push("Fat-tree: k must be 2, 4 or 6, got '" + o.k + "'");
      if (errors.length) return { errors: errors, net: null };
      var h = k / 2; net.tiers = 3; net.params = { k: k };
      var edge = [], agg = [], core = [], p, i, j, m;
      for (p = 1; p <= k; p++) { edge[p] = []; agg[p] = []; for (i = 1; i <= h; i++) edge[p][i] = addSw("E" + p + "." + i, 0); }
      for (p = 1; p <= k; p++) for (j = 1; j <= h; j++) agg[p][j] = addSw("A" + p + "." + j, 1);
      for (j = 1; j <= h; j++) { core[j] = []; for (m = 1; m <= h; m++) core[j][m] = addSw("C" + j + "." + m, 2); }
      // the hosts first (they take the first ports of the edge switches), then the uplinks
      for (p = 1; p <= k; p++) for (i = 1; i <= h; i++) for (var q = 1; q <= h; q++) {
        var hn = { name: "H" + (++hostN), nics: [], rack: edge[p][i].name, addr: "", x: 0, y: 0 }; net.hosts.push(hn); net.host[hn.name] = hn; addHost(edge[p][i], q, 0, hn);
        hn.addr = "2001:db8:" + hex4(edge[p][i].usid).replace(/^0+/, "") + ":" + q + "::1";
      }
      for (p = 1; p <= k; p++) for (i = 1; i <= h; i++) for (j = 1; j <= h; j++) connect(edge[p][i], agg[p][j]);
      for (p = 1; p <= k; p++) for (j = 1; j <= h; j++) for (m = 1; m <= h; m++) connect(agg[p][j], core[j][m]);
    } else {
      var L = parseInt(o.leaves === undefined ? 4 : o.leaves, 10), S = parseInt(o.spines === undefined ? 4 : o.spines, 10), H = parseInt(o.hosts === undefined ? 2 : o.hosts, 10), P = parseInt(o.planes === undefined ? 1 : o.planes, 10);
      if (!(L >= 2 && L <= 8)) errors.push("Clos: 2 to 8 leaf switches per plane");
      if (!(S >= 1 && S <= 8)) errors.push("Clos: 1 to 8 spine switches per plane");
      if (!(H >= 1 && H <= 4)) errors.push("Clos: 1 to 4 hosts per leaf");
      if (!(P >= 1 && P <= 2)) errors.push("Clos: 1 or 2 planes");
      if (errors.length) return { errors: errors, net: null };
      net.tiers = 2; net.params = { leaves: L, spines: S, hosts: H, planes: P };
      var leaf = [], spine = [], pl, a, b, c;
      function nm(c0, pl2, n) { return P > 1 ? c0 + pl2 + "." + n : c0 + n; }
      for (pl = 1; pl <= P; pl++) { leaf[pl] = []; spine[pl] = []; for (a = 1; a <= L; a++) leaf[pl][a] = addSw(nm("L", pl, a), 0, pl); for (b = 1; b <= S; b++) spine[pl][b] = addSw(nm("S", pl, b), 1, pl); }
      for (a = 1; a <= L; a++) for (c = 1; c <= H; c++) {
        var hn2 = { name: "H" + (++hostN), nics: [], rack: "rack " + a, addr: "", x: 0, y: 0 }; net.hosts.push(hn2); net.host[hn2.name] = hn2;
        for (pl = 1; pl <= P; pl++) addHost(leaf[pl][a], c, pl, hn2);
        hn2.addr = "2001:db8:" + a + ":" + c + "::1";
      }
      for (pl = 1; pl <= P; pl++) for (a = 1; a <= L; a++) for (b = 1; b <= S; b++) connect(leaf[pl][a], spine[pl][b]);
    }
    layout(net);
    return { errors: [], net: net };
  }

  /** positions in a 760 × 420 area */
  function layout(net) {
    var W = 760, tiers = {}, hostsY = 380, top = 40;
    net.switches.forEach(function (s) { (tiers[s.tier] = tiers[s.tier] || []).push(s); });
    var nt = net.tiers, rowY = {};
    for (var t = nt - 1; t >= 0; t--) rowY[t] = top + (nt - 1 - t) * ((hostsY - 50 - top) / nt);
    // the hosts, evenly spaced; a switch of tier 0 is above its hosts; the others above the middle of the switches they are connected to below
    var nh = net.hosts.length;
    net.hosts.forEach(function (h, i) { h.x = Math.round(30 + (W - 60) * (nh === 1 ? 0.5 : i / (nh - 1))); h.y = hostsY; });
    (tiers[0] || []).forEach(function (s) {
      var xs = []; net.hosts.forEach(function (h) { h.nics.forEach(function (n) { if (n.sw === s.name) xs.push(h.x); }); });
      s.x = xs.reduce(function (a, b) { return a + b; }, 0) / xs.length; s.y = rowY[0];
    });
    if (net.kind === "clos" && net.params.planes > 1) {   // the planes side by side: the leaves of the second plane are shifted a little
      (tiers[0] || []).forEach(function (s) { s.x += s.plane === 1 ? -9 : 9; s.y += s.plane === 1 ? 0 : 0; });
    }
    for (var tt = 1; tt < nt; tt++) {
      var row = tiers[tt] || [];
      row.forEach(function (s, i) {
        if (net.kind === "fattree" && tt === 1) {   // the aggregation switches of a pod are spread over the width of the pod
          var below = s.ports.filter(function (p) { return net.sw[p.to] && net.sw[p.to].tier === 0; }).map(function (p) { return net.sw[p.to].x; }), mn = Math.min.apply(null, below), mx = Math.max.apply(null, below), hh = net.params.k / 2, jj = parseInt(s.name.split(".")[1], 10);
          s.x = hh === 1 ? mn : mn + (jj - 0.5) / hh * (mx - mn) + (mx - mn) / (2 * hh) * 0; }
        else if (net.kind === "clos" && net.params.planes > 1) { var pn = row.filter(function (x) { return x.plane === s.plane; }), idx = pn.indexOf(s); s.x = (s.plane === 1 ? 40 : 400) + (idx + 0.5) * (320 / pn.length); }
        else s.x = 30 + (W - 60) * (i + 0.5) / row.length;
        s.y = rowY[tt];
      });
    }
    net.switches.forEach(function (s) { s.x = Math.round(s.x); s.y = Math.round(s.y); });
  }

  // ------------------------------------------------------------------ the paths (the entropy values)
  /**
   * every shortest path between two hosts, from the NIC ports of the source to the NIC ports of the destination (one per plane): the equal-cost multipath set.
   * [{ev, plane, switches: [names], ids: [uSIDs..., downlink number], da, nic: {sw, port}, dstPort, links: [link ids]}]
   */
  function paths(net, src, dst) {
    var s = net.host[src], d = net.host[dst], out = [];
    if (!s || !d || s === d) return out;
    s.nics.forEach(function (ns) {
      d.nics.filter(function (nd) { return nd.plane === ns.plane; }).forEach(function (nd) {
        var dist = {}, queue = [nd.sw]; dist[nd.sw] = 0;
        while (queue.length) { var x = queue.shift(); net.sw[x].ports.forEach(function (p) { if (p.kind === "switch" && dist[p.to] === undefined) { dist[p.to] = dist[x] + 1; queue.push(p.to); } }); }
        var acc = [];
        (function dfs(x, path) {
          if (x === nd.sw) { acc.push(path.slice()); return; }
          net.sw[x].ports.filter(function (p) { return p.kind === "switch" && dist[p.to] === dist[x] - 1; }).sort(function (a, b) { return a.to < b.to ? -1 : 1; }).forEach(function (p) { path.push(p.to); dfs(p.to, path); path.pop(); });
        })(ns.sw, [ns.sw]);
        acc.forEach(function (sw) {
          var ids = sw.map(function (n) { return net.sw[n].usid; }).concat([nd.port]), lk = [linkId(src, ns.sw)];
          for (var i = 0; i + 1 < sw.length; i++) lk.push(linkId(sw[i], sw[i + 1]));
          lk.push(linkId(nd.sw, dst));
          out.push({ ev: out.length, plane: ns.plane, switches: sw, ids: ids, da: addrText(ids), nic: ns, dstPort: nd.port, links: lk });
        });
      });
    });
    return out;
  }

  // ------------------------------------------------------------------ forwarding
  /**
   * sends one packet with the path p (an element of paths()) from src to dst; failed: {link id: true}.
   * Returns {status: "delivered" | "lost" | "dropped", at, why, hops: [{kind: "nic" | "switch" | "nic-rx", at, in (DA received), ops: [text], out (DA sent), to, port, link}], links (traversed link ids)}
   */
  function forward(net, src, dst, p, failed) {
    failed = failed || {};
    var ids = p.ids.slice(), hl = HOP_LIMIT, hops = [], links = [], at = p.nic.sw, h0 = net.host[src], r = { status: "delivered", at: dst, why: "", hops: hops, links: links };
    while (ids.length < NUSID) ids.push(0);
    hops.push({ kind: "nic", at: src, in: null, ops: ["MRC packet: the RDMA packet is encapsulated in an outer IPv6 header (IPv6 in IPv6): outer DA = " + addrText(ids) + " (the uSID of every switch of the path, then the downlink number " + p.dstPort + " of the destination NIC), inner DA = " + net.host[dst].addr, "no routing table, no ECMP: the NIC sends it on its port to " + at], out: addrText(ids), to: at, link: linkId(src, at) });
    if (failed[linkId(src, at)]) { r.status = "lost"; r.at = at; r.why = "the link " + src + "–" + at + " is down"; hops[0].ops.push("LOST: the link is down"); return r; }
    links.push(linkId(src, at));
    for (var guard = 0; guard < 16; guard++) {
      var sw = net.sw[at], ops = [], din = addrText(ids);
      if (ids[0] !== sw.usid) { ops.push("DROP: the first 48 bits of the DA are " + prefix48(ids[0]) + ", not my locator and uSID " + prefix48(sw.usid) + " (the switch has no other route)"); hops.push({ kind: "switch", at: at, in: din, ops: ops, out: null, to: null }); r.status = "dropped"; r.at = at; r.why = "the DA does not start with the uSID of " + at; return r; }
      ops.push("the first 48 bits " + prefix48(ids[0]) + " = my locator and uSID: uN (shift-and-forward)");
      ids.shift(); ids.push(0); hl--;
      ops.push("left-shift of the uSIDs by 16 bits: DA := " + addrText(ids) + ", hop limit " + (hl + 1) + " → " + hl);
      var key = ids[0], port = sw.table[key], pr = port === undefined ? null : sw.ports[port - 1];
      if (!pr) { ops.push("DROP: no static route for " + prefix48(key)); hops.push({ kind: "switch", at: at, in: din, ops: ops, out: null, to: null }); r.status = "dropped"; r.at = at; r.why = "no static route for " + prefix48(key) + " at " + at; return r; }
      ops.push("static table: " + prefix48(key) + " → port " + pr.port + " (" + (pr.kind === "host" ? "the NIC of " : "the switch ") + pr.to + ")");
      var lid = linkId(at, pr.to), hop = { kind: "switch", at: at, in: din, ops: ops, out: addrText(ids), to: pr.to, port: pr.port, link: lid };
      hops.push(hop);
      if (failed[lid]) { ops.push("LOST: the link " + at + "–" + pr.to + " is down, but the switch does not know it (static routes: it forwards blindly)"); r.status = "lost"; r.at = at; r.why = "the link " + at + "–" + pr.to + " is down"; return r; }
      links.push(lid);
      if (pr.kind === "host") {
        hops.push({ kind: "nic-rx", at: pr.to, in: addrText(ids), ops: ["the first 48 bits " + prefix48(ids[0]) + " are the locator and the downlink number of this NIC: the outer header is removed, the RDMA packet (inner DA " + net.host[pr.to].addr + ") is delivered"], out: null, to: null });
        r.at = pr.to; return r;
      }
      at = pr.to;
    }
    r.status = "dropped"; r.why = "too many hops"; return r;
  }

  // ------------------------------------------------------------------ a minimal MRC-like sender: the sender does all the work
  /** a sender with an active set of EVs (n paths, 0 = all of them) and a list of backup paths */
  function makeSender(net, src, dst, n) {
    var all = paths(net, src, dst), na = n > 0 && n < all.length ? n : all.length;
    return { src: src, dst: dst, all: all, active: all.slice(0, na), backup: all.slice(na), bad: [], next: 0, sent: 0, lost: 0, retx: 0, delivered: 0, counters: {}, log: [] };
  }
  /** sends count packets, round robin over the active EVs; a lost packet retires its EV (replaced by a backup EV) and is sent again; returns the log of the events */
  function sendPackets(net, snd, count, failed) {
    var events = [], i, guard = 0;
    for (i = 0; i < count && guard++ < count * 8 + 50;) {
      if (!snd.active.length) { events.push("no working path left: " + (count - i) + " packet(s) cannot be sent"); break; }
      var p = snd.active[snd.next % snd.active.length], r = forward(net, snd.src, snd.dst, p, failed);
      snd.sent++;
      r.links.forEach(function (l) { snd.counters[l] = (snd.counters[l] || 0) + 1; });
      if (r.status === "delivered") { snd.delivered++; snd.next++; i++; continue; }
      snd.lost++; snd.retx++;
      var idx = snd.active.indexOf(p); snd.active.splice(idx, 1); p.ok = 0; snd.bad.push(p);
      var rep = snd.backup.shift(); if (rep) snd.active.splice(idx, 0, rep);
      snd.next = idx;
      events.push("packet lost on EV " + p.ev + " (" + p.switches.join(" → ") + "): " + r.why + "; the EV is retired" + (rep ? " and replaced by the backup EV " + rep.ev : ", no backup EV left") + "; the packet is sent again");
    }
    snd.log = snd.log.concat(events);
    return events;
  }
  /** sends a probe on every bad path: a path that works comes back (after 2 successful probes) at the end of the backup list; returns the events */
  function probe(net, snd, failed) {
    var events = [];
    snd.bad.slice().forEach(function (p) {
      var r = forward(net, snd.src, snd.dst, p, failed);
      if (r.status === "delivered") { p.ok = (p.ok || 0) + 1; if (p.ok >= 2) { snd.bad.splice(snd.bad.indexOf(p), 1); snd.backup.push(p); events.push("EV " + p.ev + " (" + p.switches.join(" → ") + "): 2 probes succeeded, the path is usable again (backup list)"); } else events.push("EV " + p.ev + ": probe delivered (" + p.ok + "/2)"); }
      else { p.ok = 0; events.push("EV " + p.ev + ": probe lost (" + r.why + ")"); }
    });
    snd.log = snd.log.concat(events);
    return events;
  }

  // ------------------------------------------------------------------ load: SRv6 spraying versus per-flow ECMP hashing
  function prng(seed) { var s = (seed >>> 0) || 1; return function () { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; }
  /**
   * permutation traffic: host i sends `packets` packets to host (i + n/2) mod n.
   * mode "spray": every flow sends its packets round robin over all its EVs (the sender uses all the paths);
   * mode "hash": every flow is hashed on ONE path (a conventional ECMP network: all the packets of a flow follow the same path).
   * Returns {mode, counters: {link id: packets}, max, avg, ratio, flows, fabric: number of fabric links}; max / avg over the switch-to-switch links
   */
  function load(net, o) {
    o = o || {};
    var mode = o.mode === "hash" ? "hash" : "spray", packets = o.packets || 64, rnd = prng(o.seed || 1), n = net.hosts.length, counters = {}, flows = 0, i;
    for (i = 0; i < n; i++) {
      var src = net.hosts[i].name, dst = net.hosts[(i + Math.floor(n / 2)) % n].name;
      if (src === dst) continue;
      var ps = paths(net, src, dst); if (!ps.length) continue;
      flows++;
      var start = Math.floor(rnd() * ps.length);
      for (var q = 0; q < packets; q++) {
        var p = mode === "spray" ? ps[(start + q) % ps.length] : ps[start];
        p.links.forEach(function (l) { counters[l] = (counters[l] || 0) + 1; });
      }
    }
    var fab = net.links.filter(function (l) { return !l.host; }), tot = 0, mx = 0;
    fab.forEach(function (l) { var c = counters[l.id] || 0; tot += c; if (c > mx) mx = c; });
    var avg = fab.length ? tot / fab.length : 0;
    return { mode: mode, counters: counters, max: mx, avg: avg, ratio: avg ? mx / avg : 0, flows: flows, fabric: fab.length, packets: packets };
  }
  /** the number of bytes of the SRH that classic SRv6 (one 128-bit SID per switch) would need for a path, against 0 with uSIDs */
  function srhBytes(nSwitches) { return 8 + 16 * nSwitches; }

  ProtoDemo.srv6dc = { BLOCK: BLOCK, NUSID: NUSID, HOP_LIMIT: HOP_LIMIT, addrText: addrText, prefix48: prefix48, linkId: linkId, build: build, paths: paths, forward: forward, makeSender: makeSender, sendPackets: sendPackets, probe: probe, load: load, srhBytes: srhBytes };

  // ------------------------------------------------------------------ the page
  var CSS = [
    ".dc-box{border:1px solid rgba(128,128,128,.45);border-radius:8px;padding:.3em .7em;margin:.5em 0;font-size:.9em}",
    ".dc-link .dc-vis{stroke:var(--rt-link);stroke-width:2.5}.dc-link .dc-hit{stroke:transparent;stroke-width:10}.dc-link{cursor:pointer}.dc-link.dc-host .dc-vis{stroke-width:1.5;opacity:.7}.dc-link.dc-ecmp .dc-vis{stroke:#9ab9ee;stroke-width:3.5}.dc-link.dc-sel .dc-vis{stroke:#1f6feb;stroke-width:6}.dc-link.dc-dead .dc-vis{stroke:var(--rt-news);stroke-dasharray:6 5;stroke-width:3}",
    ".dc-node circle{fill:var(--dc-bg,#fff);stroke:var(--rt-link);stroke-width:2.5}.dc-node text{font-size:9.5px;fill:currentColor;font-weight:700}.dc-node{cursor:pointer}.dc-node.dc-on circle{stroke:#1f6feb;stroke-width:4}.dc-t0 circle{stroke-width:3}.rt{--dc-bg:#fff}@media (prefers-color-scheme:dark){.rt{--dc-bg:#222}}",
    ".dc-host rect{fill:var(--dc-bg,#fff);stroke:var(--rt-link);stroke-width:1.5}.dc-hostg{cursor:pointer}.dc-hostg text{font-size:8px;fill:currentColor}.dc-hostg.dc-src rect{stroke:#1a8f3c;stroke-width:3.5}.dc-hostg.dc-dst rect{stroke:#1f6feb;stroke-width:3.5}",
    ".dc-lbl{font-size:9px;font-weight:700;fill:currentColor;paint-order:stroke;stroke:var(--dc-bg,#fff);stroke-width:3px}",
    ".dc-t{border-collapse:collapse;font-size:.85em;margin:.2em 0;width:100%}.dc-t th,.dc-t td{border:1px solid rgba(128,128,128,.35);padding:.1em .45em;text-align:left;vertical-align:top}.dc-t tr.dc-pick td{background:rgba(31,111,235,.18)}.dc-t tr.dc-row{cursor:pointer}.dc-t tr.dc-bad td{opacity:.55}",
    ".dc-a{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:.92em}.dc-ok{color:var(--rt-up);font-weight:700}.dc-no{color:var(--rt-news);font-weight:700}.dc-bar{display:inline-block;height:.7em;background:#1f6feb;vertical-align:baseline;min-width:1px}",
    ".dc-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:.5em}"
  ].join("\n");
  function injectCss() {
    if (base.injectCss) base.injectCss();
    if (typeof document === "undefined" || document.getElementById("dc-css")) return;
    var st = document.createElement("style"); st.id = "dc-css"; st.textContent = CSS; document.head.appendChild(st);
  }
  var FIELDS = [
    { key: "kind", label: "Topology", attr: "kind", def: "fattree", select: [["fattree", "fat-tree (3 tiers, k-ary)"], ["clos", "two-tier Clos (leaf-spine), optionally multi-plane"]] },
    { key: "k", label: "Fat-tree: k (2, 4 or 6): k pods, (k/2)² paths between pods", attr: "k", def: "4" },
    { key: "leaves", label: "Clos: leaf switches per plane", attr: "leaves", def: "4" },
    { key: "spines", label: "Clos: spine switches per plane", attr: "spines", def: "4" },
    { key: "hosts", label: "Clos: hosts per leaf", attr: "hosts", def: "2" },
    { key: "planes", label: "Clos: planes (1 or 2; each host has one NIC port per plane)", attr: "planes", def: "1" },
    { key: "evs", label: "Paths in the active set of the sender (0 = all of them)", attr: "evs", def: "0" },
    { key: "packets", label: "Packets per flow in the load experiment", attr: "packets", def: "64" },
    { key: "seed", label: "Seed of the random choices (start path of a flow, ECMP hash)", attr: "seed", def: "1" },
    { key: "src", label: "Source host (or click a host)", attr: "src", def: "" },
    { key: "dst", label: "Destination host (or click a second host)", attr: "dst", def: "" }
  ];

  function mountDC(el, opts) {
    if (!base.injectCss) { el.textContent = "The datacenter demo needs routing.js (load it before srv6_dc.js)."; return; }
    injectCss();
    opts = opts || {};
    var vals = {}, inputs = {};
    FIELDS.forEach(function (f) { var v = opts[f.key]; if (v === undefined) { var a = el.getAttribute("data-" + f.attr); if (a !== null) v = a; } vals[f.key] = v === undefined ? f.def : v; });
    el.innerHTML = ""; el.classList.add("rt");
    var controls = document.createElement("div"); controls.className = "rt-controls";
    FIELDS.forEach(function (f) {
      if (f.key === "src" || f.key === "dst") { inputs[f.key] = { value: vals[f.key] || "" }; return; }
      var lab = document.createElement("label"); lab.textContent = f.label; var inp;
      if (f.select) { inp = document.createElement("select"); f.select.forEach(function (o) { var op = document.createElement("option"); op.value = o[0]; op.textContent = o[1]; inp.appendChild(op); }); }
      else { inp = document.createElement("input"); inp.type = "text"; }
      inp.value = vals[f.key]; lab.appendChild(inp); controls.appendChild(lab); inputs[f.key] = inp; inp.addEventListener("change", reset);
    });
    var det = document.createElement("details"), sum = document.createElement("summary"); sum.textContent = "Network configuration (can be edited)"; det.appendChild(sum); det.appendChild(controls);
    var hint = document.createElement("div"); hint.className = "rt-small";
    hint.innerHTML = "<b>A big dumb network</b>: a datacenter whose switches only have <b>static routes</b> (one entry per port, loaded once) and forward <b>SRv6</b> packets. The <b>sender</b> chooses the path: the destination address is the <b>locator</b> (fcbb:bb00) followed by the 16-bit <b>uSID</b> of every switch of the path and the number of the destination port. " +
      "A switch compares the first 48 bits with its own locator and uSID, <b>shifts</b> the uSIDs left by 16 bits and looks the next 48 bits up in its static table. No routing protocol, no ECMP hashing, no reaction to failures: <b>all the ECMP paths of the topology are used by the sender</b>, one address per path, sprayed packet by packet. " +
      "<b>Click a host</b> (source, then destination), <b>click a path</b> of the table to follow a packet, <b>click a link</b> to fail it, <b>click a switch</b> to see its static table.";
    var err = document.createElement("div"); err.className = "rt-err";
    var ctl = document.createElement("div"); ctl.className = "dc-box";
    var srcLab = document.createElement("label"), dstLab = document.createElement("label"), srcSel = document.createElement("select"), dstSel = document.createElement("select");
    srcLab.textContent = "From host "; srcLab.appendChild(srcSel); dstLab.textContent = "  to host "; dstLab.appendChild(dstSel); srcSel.className = "dc-src"; dstSel.className = "dc-dst";
    var line1 = document.createElement("div"); line1.appendChild(srcLab); line1.appendChild(dstLab);
    var line2 = document.createElement("div"), bSpray = document.createElement("button"), bProbe = document.createElement("button"), bReset = document.createElement("button"), bAll = document.createElement("button"), bLoadS = document.createElement("button"), bLoadH = document.createElement("button"), bClear = document.createElement("button"), bRepair = document.createElement("button");
    [bSpray, bProbe, bReset, bAll, bLoadS, bLoadH, bClear, bRepair].forEach(function (b) { b.type = "button"; });
    bSpray.className = "dc-spray"; bSpray.textContent = "Send 100 packets (spraying)"; bProbe.className = "dc-probe"; bProbe.textContent = "Probe the bad paths"; bReset.textContent = "Reset the sender"; bAll.className = "dc-allp"; bAll.textContent = "Show all the paths";
    bLoadS.className = "dc-loads"; bLoadS.textContent = "Load: permutation traffic, SRv6 spraying"; bLoadH.className = "dc-loadh"; bLoadH.textContent = "Load: permutation traffic, ECMP hashing"; bClear.textContent = "Clear the loads"; bRepair.textContent = "Repair all the links";
    [bAll, bSpray, bProbe, bReset].forEach(function (b) { line2.appendChild(b); line2.appendChild(document.createTextNode(" ")); });
    var line3 = document.createElement("div"); [bLoadS, bLoadH, bClear, bRepair].forEach(function (b) { line3.appendChild(b); line3.appendChild(document.createTextNode(" ")); });
    [line1, line2, line3].forEach(function (x) { ctl.appendChild(x); });
    var netDiv = document.createElement("div"), status = document.createElement("div"), pathsDiv = document.createElement("div"), traceDiv = document.createElement("div"), senderDiv = document.createElement("div"), loadDiv = document.createElement("div"), swDiv = document.createElement("div");
    status.className = "rt-status";
    [det, hint, err, ctl, netDiv, status, pathsDiv, traceDiv, senderDiv, loadDiv, swDiv].forEach(function (x) { el.appendChild(x); });

    var net = null, src = null, dst = null, plist = [], sel = 0, showAll = false, failed = {}, snd = null, view = null, selSw = null, pickDst = false;
    function ad(a) { return "<span class='dc-a'>" + esc(a) + "</span>"; }
    function reset() {
      var o = {}; Object.keys(inputs).forEach(function (kk) { o[kk] = inputs[kk].value; });
      var r = build(o);
      if (r.errors.length) { err.textContent = r.errors.join("\n"); return; }
      err.textContent = ""; net = r.net; failed = {}; view = null; selSw = null; showAll = false; sel = 0;
      var opt = net.hosts.map(function (h) { return "<option>" + esc(h.name) + "</option>"; }).join("");
      srcSel.innerHTML = opt; dstSel.innerHTML = opt;
      var names = net.hosts.map(function (h) { return h.name; });
      src = names.indexOf(inputs.src.value) >= 0 ? inputs.src.value : names[0];
      dst = names.indexOf(inputs.dst.value) >= 0 && inputs.dst.value !== src ? inputs.dst.value : names[names.length - 1];
      srcSel.value = src; dstSel.value = dst; inputs.src.value = src; inputs.dst.value = dst;
      newSender(); refresh();
    }
    function newSender() { plist = paths(net, src, dst); sel = 0; snd = makeSender(net, src, dst, parseInt(inputs.evs.value, 10) || 0); }
    function svgHtml() {
      var o = ['<svg viewBox="0 0 760 420" width="100%" role="img" aria-label="Datacenter network">'];
      var inSel = {}, inAll = {}, cnt = view ? view.counters : (snd && snd.sent ? snd.counters : null), maxc = 0;
      if (plist[sel]) plist[sel].links.forEach(function (l) { inSel[l] = true; });
      if (showAll) plist.forEach(function (p) { p.links.forEach(function (l) { inAll[l] = true; }); });
      if (cnt) Object.keys(cnt).forEach(function (l) { if (cnt[l] > maxc) maxc = cnt[l]; });
      net.links.forEach(function (l) {
        var A = net.sw[l.a] || net.host[l.a], B = net.sw[l.b] || net.host[l.b], c = cnt ? (cnt[l.id] || 0) : 0, cl = "dc-link" + (l.host ? " dc-host" : "") + (failed[l.id] ? " dc-dead" : "") + (inSel[l.id] ? " dc-sel" : inAll[l.id] ? " dc-ecmp" : "");
        var style = cnt && !l.host && !failed[l.id] ? ' style="stroke:' + heat(c / (maxc || 1)) + ';stroke-width:' + (2 + 5 * c / (maxc || 1)) + '"' : "";
        o.push('<g class="' + cl + '" data-l="' + esc(l.id) + '"><line class="dc-hit" x1="' + A.x + '" y1="' + A.y + '" x2="' + B.x + '" y2="' + B.y + '"/><line class="dc-vis"' + style + ' x1="' + A.x + '" y1="' + A.y + '" x2="' + B.x + '" y2="' + B.y + '"/></g>');
      });
      if (cnt && net.links.length <= 80) net.links.forEach(function (l) { if (l.host || !cnt[l.id]) return; var A = net.sw[l.a], B = net.sw[l.b]; o.push('<text class="dc-lbl" x="' + ((A.x * 2 + B.x) / 3).toFixed(0) + '" y="' + (((A.y * 2 + B.y) / 3) + 3).toFixed(0) + '" text-anchor="middle" pointer-events="none">' + cnt[l.id] + "</text>"); });
      var R = net.switches.length > 30 ? 10 : 13;
      net.switches.forEach(function (s) {
        var on = plist[sel] && plist[sel].switches.indexOf(s.name) >= 0;
        o.push('<g class="dc-node dc-t' + s.tier + (on || selSw === s.name ? " dc-on" : "") + '" data-sw="' + esc(s.name) + '"><circle cx="' + s.x + '" cy="' + s.y + '" r="' + R + '"/><text x="' + s.x + '" y="' + (s.y + 3) + '" text-anchor="middle">' + esc(net.switches.length > 30 ? s.name.replace(/^[A-Z]/, "") : s.name) + "</text><title>" + esc(s.name) + ": uSID " + hex4(s.usid) + " (" + prefix48(s.usid) + ")</title></g>");
      });
      var hw = net.hosts.length > 30 ? 9 : 14;
      net.hosts.forEach(function (h) {
        o.push('<g class="dc-hostg' + (h.name === src ? " dc-src" : "") + (h.name === dst ? " dc-dst" : "") + '" data-h="' + esc(h.name) + '"><rect class="dc-host" x="' + (h.x - hw / 2) + '" y="' + (h.y - 6) + '" width="' + hw + '" height="12" rx="2"/><text x="' + h.x + '" y="' + (h.y + 17) + '" text-anchor="middle">' + esc(net.hosts.length > 30 ? h.name.slice(1) : h.name) + "</text><title>" + esc(h.name) + " " + esc(h.addr) + "</title></g>");
      });
      o.push("</svg>");
      return o.join("");
    }
    function heat(f) { var a = Math.round(120 + 120 * f), b = Math.round(190 - 150 * f); return "rgb(" + a + "," + b + "," + Math.round(240 - 200 * f) + ")"; }
    function pathsHtml() {
      var h = ["<div class='dc-box'><b>" + esc(src) + " → " + esc(dst) + "</b>: <b>" + plist.length + " equal-cost path" + (plist.length === 1 ? "" : "s") + "</b> (" + (net.kind === "fattree" ? (src === dst ? "" : (net.host[src].nics[0].sw === net.host[dst].nics[0].sw ? "same edge switch" : net.host[src].nics[0].sw.slice(1, 2) === net.host[dst].nics[0].sw.slice(1, 2) ? "same pod: k/2 paths" : "different pods: (k/2)² paths")) : "one per spine and plane") + "). The sender builds <b>one destination address per path</b> (an <i>entropy value</i>, EV); the switches only follow it.<table class='dc-t'><tr><th>EV</th><th>path</th><th>outer destination address (locator, uSIDs of the switches, downlink number)</th><th>state</th></tr>"];
      plist.forEach(function (p, i) {
        var st = snd.active.indexOf(p) >= 0 ? "active" : snd.backup.indexOf(p) >= 0 ? "backup" : snd.bad.indexOf(p) >= 0 ? "<span class='dc-no'>bad</span>" : "", dead = p.links.some(function (l) { return failed[l]; });
        h.push("<tr class='dc-row" + (i === sel ? " dc-pick" : "") + (dead ? " dc-bad" : "") + "' data-ev='" + i + "'><td>" + p.ev + "</td><td>" + esc(src) + " → " + p.switches.map(esc).join(" → ") + " → " + esc(dst) + (dead ? " <span class='dc-no'>(crosses a failed link)</span>" : "") + "</td><td>" + ad(p.da) + "</td><td>" + st + "</td></tr>");
      });
      h.push("</table>");
      if (plist[0]) h.push("<div class='rt-small'>Header: the path is in the destination address itself, so the packet carries <b>no SRH</b>: outer IPv6 header (40 bytes) + inner packet. Classic SRv6 with one 128-bit SID per switch would need an SRH of " + srhBytes(plist[0].switches.length) + " bytes for these " + plist[0].switches.length + " switches.</div>");
      h.push("</div>");
      return h.join("");
    }
    function traceHtml() {
      var p = plist[sel]; if (!p) return "<div class='dc-box'>No path (same host).</div>";
      var r = forward(net, src, dst, p, failed), h = ["<div class='dc-box'><b>A packet on EV " + p.ev + "</b>: " + (r.status === "delivered" ? "<span class='dc-ok'>delivered to " + esc(dst) + "</span>" : "<span class='dc-no'>" + (r.status === "lost" ? "lost" : "dropped") + " at " + esc(r.at) + ": " + esc(r.why) + "</span>") + "<table class='dc-t'><tr><th>device</th><th>destination address received</th><th>operation</th><th>destination address sent</th><th>next</th></tr>"];
      r.hops.forEach(function (x) {
        h.push("<tr><td><b>" + esc(x.at) + "</b></td><td>" + (x.in ? ad(x.in) : "<i>(the NIC builds it)</i>") + "</td><td>" + x.ops.map(function (t) { return /^(DROP|LOST)/.test(t) ? "<span class='dc-no'>" + esc(t) + "</span>" : esc(t); }).join("<br>") + "</td><td>" + (x.out ? ad(x.out) : "") + "</td><td>" + (x.to ? esc(x.to) + (x.port ? " (port " + x.port + ")" : "") : "") + "</td></tr>");
      });
      return h.join("") + "</table></div>";
    }
    function senderHtml() {
      var h = ["<div class='dc-box'><b>The sender</b> (spraying over " + snd.active.length + " active path" + (snd.active.length === 1 ? "" : "s") + "; " + snd.backup.length + " backup, " + snd.bad.length + " bad): sent " + snd.sent + ", delivered " + snd.delivered + ", lost " + snd.lost + "."];
      if (snd.sent) {
        var ls = net.links.filter(function (l) { return !l.host; }).map(function (l) { return { id: l.id, c: snd.counters[l.id] || 0 }; }).filter(function (x) { return x.c; }), mx = ls.reduce(function (a, x) { return Math.max(a, x.c); }, 1);
        h.push("<div class='rt-small'>Packets per fabric link (the network shows them too):</div>" + ls.map(function (x) { return "<span class='dc-a'>" + esc(x.id.replace("|", "–")) + "</span> <span class='dc-bar' style='width:" + Math.round(120 * x.c / mx) + "px'></span> " + x.c; }).join("<br>"));
      }
      if (snd.log.length) h.push("<div class='rt-small'><b>Events</b>:<br>" + snd.log.slice(-8).map(esc).join("<br>") + "</div>");
      return h.join("") + "</div>";
    }
    function loadHtml() {
      if (!view) return "";
      return "<div class='dc-box'><b>Permutation traffic, " + (view.mode === "spray" ? "SRv6 spraying" : "conventional ECMP hashing") + "</b>: " + view.flows + " flows (host i → host i + n/2) of " + view.packets + " packets. " + (view.mode === "spray" ? "Every flow uses <b>all</b> its paths round robin." : "Every flow is hashed on <b>one</b> path: flows collide on the same links.") +
        " Most loaded fabric link: <b>" + view.max + "</b> packets; average over the " + view.fabric + " fabric links: " + view.avg.toFixed(1) + "; ratio <b>" + view.ratio.toFixed(2) + "</b> (1.00 = perfect balance).</div>";
    }
    function switchHtml() {
      if (!selSw) return "";
      var s = net.sw[selSw], h = ["<div class='dc-box'><b>Static table of " + esc(s.name) + "</b> (tier " + s.tier + ", uSID " + ad(hex4(s.usid)) + "): " + (s.ports.length + 1) + " entries for " + s.ports.length + " ports; it never changes, whatever happens in the network.<table class='dc-t'><tr><th>first 48 bits of the DA</th><th>action</th></tr>"];
      h.push("<tr><td>" + ad(prefix48(s.usid)) + "</td><td>my locator and uSID: shift the uSIDs left by 16 bits, then look the new first 48 bits up</td></tr>");
      s.ports.forEach(function (p) { h.push("<tr><td>" + ad(prefix48(p.id)) + "</td><td>port " + p.port + ": " + (p.kind === "host" ? "the NIC of " : "the switch ") + esc(p.to) + "</td></tr>"); });
      return h.join("") + "</table></div>";
    }
    function refresh() {
      netDiv.innerHTML = svgHtml(); pathsDiv.innerHTML = pathsHtml(); traceDiv.innerHTML = traceHtml(); senderDiv.innerHTML = senderHtml(); loadDiv.innerHTML = loadHtml(); swDiv.innerHTML = switchHtml();
      var nf = Object.keys(failed).length;
      status.textContent = net.switches.length + " switches, " + net.hosts.length + " hosts, " + net.links.length + " links" + (nf ? "; " + nf + " failed link" + (nf === 1 ? "" : "s") + " (the switches do not know)" : "") + ".";
    }
    function setPair(a, b) { src = a; dst = b; srcSel.value = a; dstSel.value = b; inputs.src.value = a; inputs.dst.value = b; view = null; newSender(); refresh(); }
    srcSel.addEventListener("change", function () { if (srcSel.value === dst) return; setPair(srcSel.value, dst); });
    dstSel.addEventListener("change", function () { if (dstSel.value === src) return; setPair(src, dstSel.value); });
    bAll.addEventListener("click", function () { showAll = !showAll; bAll.textContent = showAll ? "Hide the other paths" : "Show all the paths"; refresh(); });
    bSpray.addEventListener("click", function () { view = null; sendPackets(net, snd, 100, failed); refresh(); });
    bProbe.addEventListener("click", function () { probe(net, snd, failed); refresh(); });
    bReset.addEventListener("click", function () { view = null; newSender(); refresh(); });
    bLoadS.addEventListener("click", function () { view = load(net, { mode: "spray", packets: parseInt(inputs.packets.value, 10) || 64, seed: parseInt(inputs.seed.value, 10) || 1 }); refresh(); });
    bLoadH.addEventListener("click", function () { view = load(net, { mode: "hash", packets: parseInt(inputs.packets.value, 10) || 64, seed: parseInt(inputs.seed.value, 10) || 1 }); refresh(); });
    bClear.addEventListener("click", function () { view = null; snd.counters = {}; snd.sent = snd.delivered = snd.lost = 0; refresh(); });
    bRepair.addEventListener("click", function () { failed = {}; refresh(); });
    pathsDiv.addEventListener("click", function (e) { var tr = e.target; while (tr && tr !== pathsDiv && !(tr.getAttribute && tr.getAttribute("data-ev") !== null)) tr = tr.parentNode; if (!tr || tr === pathsDiv) return; sel = parseInt(tr.getAttribute("data-ev"), 10); refresh(); });
    netDiv.addEventListener("click", function (e) {
      var g = e.target; while (g && g !== netDiv && !(g.getAttribute && (g.getAttribute("data-h") || g.getAttribute("data-sw") || g.getAttribute("data-l")))) g = g.parentNode;
      if (!g || g === netDiv) return;
      if (g.getAttribute("data-h")) { var hn = g.getAttribute("data-h"); if (!pickDst) { if (hn !== dst) setPair(hn, dst); } else if (hn !== src) setPair(src, hn); pickDst = !pickDst; return; }
      if (g.getAttribute("data-sw")) { var sn = g.getAttribute("data-sw"); selSw = selSw === sn ? null : sn; refresh(); return; }
      var l = g.getAttribute("data-l"); if (failed[l]) delete failed[l]; else failed[l] = true; refresh();
    });
    reset();
  }

  ProtoDemo.srv6dcMount = mountDC;
  ProtoDemo.protocols["srv6-dc"] = mountDC;
})(typeof window !== "undefined" ? window : this);

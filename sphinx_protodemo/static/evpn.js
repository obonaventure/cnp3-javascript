/*
 * EVPN (RFC 7432): a layer-2 VPN service over the provider network, with BGP as the control plane for MAC learning.
 *
 * Same building blocks as vpn.js (provider IGP with Segment Routing Node-SIDs as transport, PEs, P routers, optional route reflectors, an iBGP instance of the
 * ibgp.js core per NLRI), but the customers are Ethernet hosts and the service is an EVI (EVPN instance): a MAC-VRF in every PE that has the EVI.
 *   - Route type 3, Inclusive Multicast Ethernet Tag (RFC 7432 7.3): every PE advertises one per EVI as soon as the EVI exists: RD, Ethernet tag, originating router,
 *     the export Route Target and the PMSI Tunnel attribute (ingress replication, with the label that the sender must use to flood a BUM frame to this PE).
 *   - Route type 2, MAC/IP Advertisement (RFC 7432 7.2): a PE learns the MAC address of a local host in the data plane (the first frame it sends) and advertises it
 *     with the RD, ESI (0: single-homed), Ethernet tag, MAC, optionally the IP address, the label of the EVI (label1) and the Route Targets; the PEs do not learn the MAC
 *     addresses of remote hosts from the frames, only from these routes. MAC mobility (RFC 7432 15): when a host moves, the new PE advertises the MAC with the MAC
 *     Mobility extended community (sequence number = the highest known + 1); the routes with the highest sequence number win and the old PE withdraws its route.
 *   - Forwarding (RFC 7432 section 8, 9): a known unicast MAC goes to the PE of its Type 2 route with the labels [Node-SID of the egress PE, EVI label];
 *     a broadcast frame or an unknown unicast MAC is flooded: to the local ports of the EVI, and by ingress replication to every PE that advertised a Type 3 route for the EVI
 *     (one copy per PE with the labels [Node-SID of the PE, label of its Type 3 route]). The PE may answer an ARP request from its MAC/IP table (ARP suppression, RFC 7432 10).
 * Multihoming (ESI, Ethernet Segment and Ethernet A-D routes, types 1 and 4, DF election, aliasing) is not implemented.
 *
 * Depends on routing.js, bgp.js, ibgp.js and vpn.js (parsers, SRGB / Node-SID labels). Tests: tests/evpn.js.
 */
(function (global) {
  "use strict";
  var ProtoDemo = global.ProtoDemo || (global.ProtoDemo = { protocols: {} });
  var base = ProtoDemo.routing || {}, bgp = ProtoDemo.bgp || {}, I = ProtoDemo.ibgp || {}, V = ProtoDemo.vpn || {};

  var DEFAULT_EVIS = "blue: evi=100 rt=65000:100; green: evi=200 rt=65000:200";
  var DEFAULT_HOSTS = "H1: PE1 blue 00:11:22:33:44:01 ip=10.0.0.1; H2: PE2 blue 00:11:22:33:44:02 ip=10.0.0.2; H3: PE3 blue 00:11:22:33:44:03 ip=10.0.0.3; H4: PE1 green 00:11:22:33:44:04 ip=10.0.0.1; H5: PE3 green 00:11:22:33:44:05 ip=10.0.0.5";
  var INF = Infinity, RADIUS = 22;
  var BCAST = "ff:ff:ff:ff:ff:ff";

  function esc(s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;"); }

  // ------------------------------------------------------------------ parsing

  /** "blue: evi=100 rt=65000:100 pes=PE1+PE2; green: evi=200 import=65000:200 export=65000:200" -> {evis, order, errors}; default RT = 65000:<evi>, default pes = the PEs of its hosts */
  function parseEvis(text, pes) {
    var evis = {}, order = [], errors = [];
    String(text || "").split(/[;\n]+/).forEach(function (item) {
      item = item.trim(); if (!item) return;
      var m = /^([A-Za-z][A-Za-z0-9_-]*)\s*:\s*(.*)$/.exec(item);
      if (!m) { errors.push("EVIs: expected 'blue: evi=100 rt=65000:100', got '" + item + "'"); return; }
      var v = { name: m[1], evi: null, imp: null, exp: null, pes: null, color: V.COLORS[order.length % V.COLORS.length] }, ok = true;
      if (evis[v.name]) { errors.push("EVIs: " + v.name + " is defined twice"); return; }
      m[2].split(/\s+/).forEach(function (tok) {
        if (!tok) return;
        var kv = /^(evi|rt|import|export|pes)=(\S+)$/.exec(tok);
        if (!kv) { errors.push("EVIs: cannot read '" + tok + "' in '" + item + "' (evi=, rt=, import=, export=, pes=)"); ok = false; return; }
        var vals = kv[2].split("+");
        if (kv[1] === "evi") { if (!/^\d+$/.test(kv[2]) || +kv[2] > 65535) { errors.push("EVIs: the EVI number must be 0-65535, got '" + kv[2] + "'"); ok = false; } else v.evi = +kv[2]; return; }
        if (kv[1] === "pes") { v.pes = vals; if (pes) vals.forEach(function (x) { if (pes.indexOf(x) < 0) { errors.push("EVIs: " + x + " is not a PE router"); ok = false; } }); return; }
        vals.forEach(function (x) { if (!/^\d+(\.\d+){0,3}:\d+$/.test(x)) { errors.push("EVIs: '" + x + "' is not a Route Target (65000:100)"); ok = false; } });
        if (kv[1] === "rt") { v.imp = vals.slice(); v.exp = vals.slice(); } else if (kv[1] === "import") v.imp = vals; else v.exp = vals;
      });
      if (!ok) return;
      if (v.evi === null) v.evi = 100 * (order.length + 1);
      if (v.imp === null) v.imp = ["65000:" + v.evi];
      if (v.exp === null) v.exp = ["65000:" + v.evi];
      evis[v.name] = v; order.push(v.name);
    });
    if (!order.length && !errors.length) errors.push("EVIs: define at least one EVI");
    return { evis: evis, order: order, errors: errors };
  }

  function normMac(m) { return m.toLowerCase(); }
  function validMac(m) { return /^([0-9a-fA-F]{2}:){5}[0-9a-fA-F]{2}$/.test(m); }
  function validIp(a) { return /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.test(a) && a.split(".").every(function (x) { return +x <= 255; }); }

  /** "H1: PE1 blue 00:11:22:33:44:01 ip=10.0.0.1; ..." -> {hosts: [{name, pe, evi, mac, ip}], errors}; without a MAC the host gets 02:00:00:00:00:<n> */
  function parseHosts(text, evis, pes) {
    var hosts = [], errors = [], seen = {}, macs = {};
    String(text || "").split(/[;\n]+/).forEach(function (item) {
      item = item.trim(); if (!item) return;
      var m = /^([A-Za-z][A-Za-z0-9_-]*)\s*:\s*(.*)$/.exec(item);
      if (!m) { errors.push("Hosts: expected 'H1: PE1 blue 00:11:22:33:44:01 ip=10.0.0.1', got '" + item + "'"); return; }
      var toks = m[2].split(/\s+/).filter(Boolean), h = { name: m[1], pe: toks[0], evi: toks[1], mac: null, ip: null }, ok = true;
      if (seen[h.name]) { errors.push("Hosts: " + h.name + " appears twice"); return; }
      if (pes.indexOf(h.pe) < 0) { errors.push("Hosts: " + h.name + " is attached to '" + h.pe + "', which is not a PE router"); return; }
      if (!evis[h.evi]) { errors.push("Hosts: " + h.name + " uses the unknown EVI '" + h.evi + "'"); return; }
      toks.slice(2).forEach(function (tok) {
        var kv = /^ip=(\S+)$/.exec(tok);
        if (kv) { if (validIp(kv[1])) h.ip = kv[1]; else { errors.push("Hosts: '" + kv[1] + "' is not an IPv4 address"); ok = false; } return; }
        if (validMac(tok)) { h.mac = normMac(tok); return; }
        errors.push("Hosts: cannot read '" + tok + "' in '" + item + "' (a MAC address 00:11:22:33:44:01 or ip=10.0.0.1)"); ok = false;
      });
      if (!ok) return;
      if (!h.mac) { var n = hosts.length + 1; h.mac = "02:00:00:00:" + ("0" + Math.floor(n / 256).toString(16)).slice(-2) + ":" + ("0" + (n % 256).toString(16)).slice(-2); }
      if (h.mac === BCAST || parseInt(h.mac.slice(0, 2), 16) % 2 === 1) { errors.push("Hosts: " + h.name + " has a group (multicast / broadcast) MAC address " + h.mac); return; }
      var k = h.evi + "/" + h.mac;
      if (macs[k]) { errors.push("Hosts: " + h.name + " and " + macs[k] + " have the same MAC address in the EVI " + h.evi + " (use the move button instead)"); return; }
      macs[k] = h.name; seen[h.name] = 1; hosts.push(h);
    });
    if (!hosts.length && !errors.length) errors.push("Hosts: give at least one host");
    return { hosts: hosts, errors: errors };
  }

  // ------------------------------------------------------------------ the EVPN network

  function cloneNet(net) {
    return { routers: net.routers, pos: net.pos, errors: [], links: net.links.map(function (l) { return { a: l.a, b: l.b, cost: l.cost, orig: l.orig, down: !!l.down }; }) };
  }
  function cloneSessions(ss) { return ss.map(function (s) { return { a: s.a, b: s.b, rr: s.rr, up: s.up, cut: !!s.cut }; }); }

  /**
   * net: provider topology; cfg: {pes, rrs, evis, order, hosts, sessions, srgb}
   * e.nlris: the EVPN routes (type 2 and 3) created so far, one iBGP instance each; e.learned[host] = the PE that has learned its MAC (type 2 advertised)
   */
  function makeEvpn(net, cfg) {
    var e = { net: net, pes: cfg.pes.slice(), rrs: (cfg.rrs || []).slice(), evis: cfg.evis, order: cfg.order, hosts: cfg.hosts.map(function (h) { return { name: h.name, pe: h.pe, evi: h.evi, mac: h.mac, ip: h.ip, home: h.pe }; }),
      sessions: cfg.sessions, srgb: cfg.srgb || {}, errors: [], nlris: [], byKey: {}, learned: {}, evisAt: {}, started: false };
    e.base = I.makeSim(cloneNet(net), [], cloneSessions(cfg.sessions), { nhs: true });
    e.pes.forEach(function (p) { e.evisAt[p] = []; });
    e.order.forEach(function (n) {
      var set = (e.evis[n].pes || []).slice();
      e.hosts.forEach(function (h) { if (h.evi === n && set.indexOf(h.pe) < 0) set.push(h.pe); });
      e.evis[n].at = e.pes.filter(function (p) { return set.indexOf(p) >= 0; });
      e.evis[n].at.forEach(function (p) { e.evisAt[p].push(n); });
    });
    return e;
  }

  function peIdx(e, pe) { return e.pes.indexOf(pe) + 1; }
  function eviIdx(e, evi) { return e.order.indexOf(evi) + 1; }
  function rdOf(e, pe, evi) { return "10.0.0." + peIdx(e, pe) + ":" + e.evis[evi].evi; }
  /** the label of the EVI at the PE for known unicast (label1 of the Type 2 routes) and the label for BUM traffic (PMSI tunnel attribute of the Type 3 route) */
  function evpnLabel(e, pe, evi) { return 2000 + 10 * peIdx(e, pe) + eviIdx(e, evi); }
  function bumLabel(e, pe, evi) { return 3000 + 10 * peIdx(e, pe) + eviIdx(e, evi); }
  function hostBy(e, name) { return e.hosts.filter(function (h) { return h.name === name; })[0] || null; }

  /** the NLRI instance of a route; created on demand: {key, type, rd, evi, origin, mac, ip, seq, label, sim} */
  function getNlri(e, spec) {
    var key = spec.key, n = e.byKey[key];
    if (n) return n;
    var net = cloneNet(e.base.net);
    n = { key: key, type: spec.type, rd: rdOf(e, spec.origin, spec.evi), evi: spec.evi, origin: spec.origin, mac: spec.mac || null, ip: spec.ip || null, seq: 0,
      label: spec.type === 2 ? evpnLabel(e, spec.origin, spec.evi) : bumLabel(e, spec.origin, spec.evi), sim: null };
    n.sim = I.makeSim(net, [{ router: spec.origin, path: [65000 + peIdx(e, spec.origin)], med: 0, lp: 100, origin: 0 }], cloneSessions(e.base.sessions), { nhs: true, prefix: key });
    e.byKey[key] = n; e.nlris.push(n);
    return n;
  }
  function type3Nlri(e, pe, evi) { return getNlri(e, { key: "3:" + rdOf(e, pe, evi) + ":10.0.0." + peIdx(e, pe), type: 3, origin: pe, evi: evi }); }
  function type2Nlri(e, pe, h) { return getNlri(e, { key: "2:" + rdOf(e, pe, h.evi) + ":" + h.mac + (h.ip ? "," + h.ip : ""), type: 2, origin: pe, evi: h.evi, mac: h.mac, ip: h.ip }); }
  function active(n) { return !!n.sim.ext[n.origin].on; }

  /** the export Route Targets of a route (those of its EVI) */
  function rtsOf(e, n) { return e.evis[n.evi].exp.slice(); }
  /** the EVIs of the PE that import the route */
  function importers(e, pe, n) {
    var rts = rtsOf(e, n);
    return (e.evisAt[pe] || []).filter(function (vn) { return e.evis[vn].imp.some(function (x) { return rts.indexOf(x) >= 0; }); });
  }
  /** a route reflector keeps every EVPN route; a PE keeps it if one of its EVIs imports one of its Route Targets */
  function accepts(e, n, to) {
    if (e.rrs.indexOf(to) >= 0) return { ok: true, why: "route reflector: keeps every EVPN route" };
    if (e.pes.indexOf(to) < 0) return { ok: false, why: "not a PE" };
    var imp = importers(e, to, n);
    if (imp.length) return { ok: true, why: "imported into the EVI " + imp.join(", ") };
    return { ok: false, why: "no EVI of " + to + " imports the Route Target " + rtsOf(e, n).join(", ") + ": the PE discards the route" };
  }

  function deliver(e, n, msg) {
    if (msg.kind === "update") {
      var ac = accepts(e, n, msg.to);
      if (!ac.ok) { n.sim.delivered++; return { dropped: false, discarded: true, why: ac.why, msgs: [], res: null, router: msg.to }; }
    }
    return I.deliver(n.sim, msg);
  }
  function run(e, n, msgs, max) {
    var queue = msgs.slice(), steps = [], limit = max || 3000;
    while (queue.length && steps.length < limit) {
      var m = queue.shift(), ev = deliver(e, n, m);
      steps.push({ msg: m, ev: ev });
      if (!ev.dropped) queue = queue.concat(ev.msgs || []);
    }
    return { steps: steps, converged: queue.length === 0, count: steps.length };
  }
  function toggle(e, n, on) {
    var ev = I.inject(n.sim, n.origin, on);
    return { nlri: n, ev: ev, run: ev ? run(e, n, ev.msgs) : null };
  }

  /** every PE advertises a Type 3 route for each of its EVIs (done once, when the network starts) */
  function startup(e) {
    var out = [];
    if (e.started) return out;
    e.started = true;
    e.pes.forEach(function (pe) { e.evisAt[pe].forEach(function (vn) { out.push(toggle(e, type3Nlri(e, pe, vn), true)); }); });
    return out;
  }

  /** the best Type 2 route in the MAC-VRF of an EVI at a PE, for each MAC: [{mac, ip, kind: "local" | "remote", host, egress, label, seq, nlri, others}] */
  function macTable(e, pe, evi) {
    var groups = {}, imp = e.evis[evi].imp;
    e.nlris.forEach(function (n) {
      if (n.type !== 2 || !active(n) && n.origin !== pe) return;
      var cand = null;
      if (n.origin === pe) {
        if (n.evi !== evi || !active(n)) return;
        cand = { kind: "local", egress: pe, label: null, lp: 100, path: [65000 + peIdx(e, pe)], med: 0, origin: 0, ibgp: false, igp: 0, rid: pe };
      } else {
        if (!rtsOf(e, n).some(function (x) { return imp.indexOf(x) >= 0; })) return;
        var b = n.sim.rib[pe] && n.sim.rib[pe].best;
        if (!b || b.ext) return;
        cand = { kind: "remote", egress: b.egress, label: n.label, lp: b.lp, path: b.path.slice(), med: b.med, origin: b.origin, ibgp: true, igp: b.igp, rid: b.rid || b.egress };
      }
      cand.mac = n.mac; cand.ip = n.ip; cand.seq = n.seq; cand.nlri = n.key; cand.ok = true; cand.host = n.mac && hostOf(e, n);
      (groups[n.mac] = groups[n.mac] || []).push(cand);
    });
    var out = [];
    Object.keys(groups).sort().forEach(function (mac) {
      var all = groups[mac], top = Math.max.apply(null, all.map(function (c) { return c.seq; })), pool = all.filter(function (c) { return c.seq === top; });
      var res = bgp.decide(pool), best = res.best;
      best.others = all.filter(function (c) { return c !== best; }); best.decidedBy = pool.length > 1 ? res.decidedBy : (all.length > 1 ? "highest MAC mobility sequence number" : "");
      out.push(best);
    });
    return out;
  }
  function hostOf(e, n) { return e.hosts.filter(function (h) { return h.mac === n.mac && h.evi === n.evi; })[0] || null; }
  function lookupMac(table, mac) { return table.filter(function (r) { return r.mac === mac; })[0] || null; }

  /** where the PE floods a BUM frame of the EVI (ingress replication): [{pe, label, nlri}] from the Type 3 routes it has imported */
  function floodList(e, pe, evi) {
    var out = [], imp = e.evis[evi].imp;
    e.nlris.forEach(function (n) {
      if (n.type !== 3 || n.origin === pe || !active(n) || !rtsOf(e, n).some(function (x) { return imp.indexOf(x) >= 0; })) return;
      var b = n.sim.rib[pe] && n.sim.rib[pe].best;
      if (!b || b.ext) return;
      out.push({ pe: b.egress, label: n.label, nlri: n.key });
    });
    out.sort(function (a, b) { return a.pe < b.pe ? -1 : 1; });
    return out;
  }
  /** the IP -> MAC bindings that the PE has learned from Type 2 routes (ARP suppression) */
  function arpTable(e, pe, evi) {
    var out = {};
    macTable(e, pe, evi).forEach(function (r) { if (r.ip) out[r.ip] = r.mac; });
    return out;
  }

  /** the hops of the SR path from router x to the egress PE with the label stack [Node-SID, service label]; the penultimate hop pops the Node-SID */
  function pathHops(e, x, eg, label) {
    var r = { hops: [], nodes: [x], why: "" }, guard = 0;
    while (x !== eg && guard++ <= e.net.routers.length) {
      var ent = e.base.igp[x][eg];
      if (!ent) { r.why = "the PE " + eg + " is not reachable in the IGP at " + x; return r; }
      var n = ent.nexts[0];
      r.hops.push({ from: x, to: n, stack: n === eg ? [label] : [V.srLabel(e, n, eg), label] });
      r.nodes.push(n); x = n;
    }
    if (x !== eg) r.why = "forwarding loop in the provider network";
    return r;
  }

  /**
   * what happens to a frame sent by the host to the destination MAC (nothing is learned: see learn for that):
   * {kind: "local" | "unicast" | "flood", status: "delivered" | "dropped", delivered: [host names], copies: [{kind, to, hops, nodes, stack, reached: [host names], why}], why, entry}
   */
  function trace(e, srcName, dstMac) {
    var s = hostBy(e, srcName), pe = s.pe, evi = s.evi, r = { src: s, dst: dstMac, kind: "flood", status: "dropped", delivered: [], copies: [], why: "", entry: null };
    var tab = macTable(e, pe, evi), ent = dstMac === BCAST ? null : lookupMac(tab, dstMac);
    r.entry = ent;
    function attached(p, vnames) { return e.hosts.filter(function (h) { return h.pe === p && vnames.indexOf(h.evi) >= 0 && h.name !== s.name; }); }
    if (ent && ent.kind === "local") {
      r.kind = "local";
      var hh = e.hosts.filter(function (h) { return h.mac === dstMac && h.evi === evi; })[0];
      if (hh && hh.pe === pe) { r.status = "delivered"; r.delivered.push(hh.name); r.copies.push({ kind: "local", to: pe, hops: [], nodes: [pe], reached: [hh.name] }); }
      else r.why = "the MAC address is in the table of " + pe + " but the host is no longer on its port: the frame is lost (the route has not been replaced yet)";
      return r;
    }
    if (ent) {
      r.kind = "unicast";
      var p = pathHops(e, pe, ent.egress, ent.label), cp = { kind: "unicast", to: ent.egress, hops: p.hops, nodes: p.nodes, label: ent.label, reached: [] };
      r.copies.push(cp);
      if (p.why) { r.why = p.why; cp.why = p.why; return r; }
      var nl = e.byKey[ent.nlri], at = e.hosts.filter(function (h) { return h.mac === dstMac && h.pe === ent.egress && h.evi === nl.evi; })[0];
      if (at) { cp.reached.push(at.name); r.delivered.push(at.name); r.status = "delivered"; }
      else { cp.why = "at " + ent.egress + " the label " + ent.label + " selects the EVI, but the MAC address is not (or no longer) on a local port: the frame is dropped"; r.why = cp.why; }
      return r;
    }
    // BUM: local ports, then ingress replication to the PEs of the Type 3 routes
    var loc = attached(pe, [evi]);
    r.copies.push({ kind: "local", to: pe, hops: [], nodes: [pe], reached: loc.map(function (h) { return h.name; }) });
    floodList(e, pe, evi).forEach(function (f) {
      var p2 = pathHops(e, pe, f.pe, f.label), n3 = e.byKey[f.nlri], hs = attached(f.pe, [n3.evi]);   // the label of the Type 3 route identifies the EVI of the egress PE
      r.copies.push({ kind: "bum", to: f.pe, hops: p2.hops, nodes: p2.nodes, label: f.label, reached: p2.why ? [] : hs.map(function (h) { return h.name; }), why: p2.why });
    });
    r.copies.forEach(function (c) { c.reached.forEach(function (n) { var h = hostBy(e, n); if ((dstMac === BCAST || h.mac === dstMac) && r.delivered.indexOf(n) < 0) r.delivered.push(n); }); });
    r.status = r.delivered.length ? "delivered" : "dropped";
    if (!r.delivered.length) r.why = dstMac === BCAST ? "nobody else in the EVI" : "no host with this MAC address is reachable in the EVI: the flooded copies are all discarded";
    return r;
  }

  /** ARP request of the host for the IP address: answered by its PE from the MAC/IP routes (suppressed: not flooded) or flooded */
  function arp(e, srcName, ip) {
    var s = hostBy(e, srcName), mac = arpTable(e, s.pe, s.evi)[ip];
    return { suppressed: !!mac, mac: mac || null, local: e.hosts.some(function (h) { return h.pe === s.pe && h.evi === s.evi && h.ip === ip && h.name !== s.name && e.learned[h.name] === s.pe; }) };
  }

  /** the host sends a frame: its PE learns the MAC address and advertises the Type 2 route; the MAC Mobility sequence number is the highest known for this MAC + 1 */
  function learn(e, name) {
    var h = hostBy(e, name), pe = h.pe, n = type2Nlri(e, pe, h);
    if (active(n)) return null;
    var seq = 0, seen = false;
    e.nlris.forEach(function (m) {
      if (m.type !== 2 || m.mac !== h.mac || m === n || !active(m)) return;
      var b = m.sim.rib[pe] && m.sim.rib[pe].best;
      if (b && !b.ext && (!seen || m.seq + 1 > seq)) { seq = m.seq + 1; seen = true; }
    });
    n.seq = seq; n.host = h; e.learned[h.name] = pe;
    var out = [toggle(e, n, true)];
    return { nlri: n, seq: seq, runs: out.concat(settle(e)) };
  }
  /** the MAC address is aged out at the PE that learned it (the host is silent): the route is withdrawn */
  function ageOut(e, name) {
    var pe = e.learned[name], h = hostBy(e, name);
    if (!pe) return null;
    var n = type2Nlri(e, pe, h);
    if (!active(n)) return null;
    delete e.learned[name];
    return { nlri: n, runs: [toggle(e, n, false)] };
  }
  /** MAC mobility: a PE that receives a route for a MAC it advertised itself with a higher sequence number withdraws its own route */
  function settle(e) {
    var out = [], again = true, rounds = 0;
    while (again && rounds++ < 20) {
      again = false;
      e.nlris.slice().forEach(function (n) {
        if (n.type !== 2 || !active(n)) return;
        var pe = n.origin;
        var better = e.nlris.some(function (m) {
          if (m.type !== 2 || m === n || m.mac !== n.mac || m.origin === pe || !active(m) || m.seq <= n.seq) return false;
          var b = m.sim.rib[pe] && m.sim.rib[pe].best;
          return !!b && !b.ext && rtsOf(e, m).some(function (x) { return e.evis[n.evi].imp.indexOf(x) >= 0; });
        });
        if (!better) return;
        var h = hostOf(e, n);
        if (h && e.learned[h.name] === pe) delete e.learned[h.name];
        n.movedAway = true;
        out.push(toggle(e, n, false)); again = true;
      });
    }
    return out;
  }
  /** the host is moved to another PE that has its EVI (the old PE keeps the MAC until it receives the new route) */
  function moveHost(e, name, pe) {
    var h = hostBy(e, name);
    if (!h || h.pe === pe || e.evisAt[pe] === undefined || e.evisAt[pe].indexOf(h.evi) < 0) return false;
    h.pe = pe;
    return true;
  }

  /** the table of reachability: every host sends a frame to the MAC address of every other host */
  function matrix(e) {
    return e.hosts.map(function (s) {
      var res = {};
      e.hosts.forEach(function (d) { if (d !== s) { var t = trace(e, s.name, d.mac); res[d.name] = { t: t, ok: t.delivered.indexOf(d.name) >= 0, kind: t.kind }; } });
      return { host: s, results: res };
    });
  }

  function labelTable(e, r) {
    var rows = [];
    Object.keys(e.base.igp[r]).sort().forEach(function (y) {
      var ent = e.base.igp[r][y], mine = V.srLabel(e, r, y), outs = ent.nexts.map(function (nh) {
        if (nh === y) return "pop (penultimate hop), forward to " + nh;
        var out = V.srLabel(e, nh, y);
        return (out === mine ? "forward with the same label" : "swap " + out) + " to " + nh;
      });
      rows.push({ label: mine, what: "Node-SID of " + y, action: outs.join(" / ") });
    });
    (e.evisAt[r] || []).forEach(function (vn) {
      rows.push({ label: evpnLabel(e, r, vn), what: "EVI " + vn + " (Type 2)", action: "pop, look the destination MAC up in the MAC-VRF " + vn });
      rows.push({ label: bumLabel(e, r, vn), what: "EVI " + vn + " (Type 3)", action: "pop, flood to the local ports of " + vn });
    });
    return rows;
  }

  function setLinkUp(e, a, b, up) {
    var out = [], r0 = I.setLinkUp(e.base, a, b, up);
    if (!r0) return null;
    e.nlris.forEach(function (n) { var r = I.setLinkUp(n.sim, a, b, up); if (r) out.push({ nlri: n, r: r, run: run(e, n, r.msgs) }); });
    return { cut: r0.cut, restored: r0.restored, runs: out };
  }
  function setIgpCost(e, a, b, cost) {
    var out = [], r0 = I.setIgpCost(e.base, a, b, cost);
    if (!r0) return null;
    e.nlris.forEach(function (n) { var r = I.setIgpCost(n.sim, a, b, cost); if (r) out.push({ nlri: n, r: r, run: run(e, n, r.msgs) }); });
    return { old: r0.old, runs: out };
  }
  function setSession(e, a, b, up) {
    var out = [];
    I.setSession(e.base, a, b, up);
    e.nlris.forEach(function (n) { var r = I.setSession(n.sim, a, b, up); if (r) out.push({ nlri: n, run: run(e, n, r.msgs) }); });
    return out;
  }

  ProtoDemo.evpn = {
    DEFAULT_EVIS: DEFAULT_EVIS, DEFAULT_HOSTS: DEFAULT_HOSTS, BCAST: BCAST,
    parseEvis: parseEvis, parseHosts: parseHosts, makeEvpn: makeEvpn, rdOf: rdOf, evpnLabel: evpnLabel, bumLabel: bumLabel, hostBy: hostBy, getNlri: getNlri, type2Nlri: type2Nlri, type3Nlri: type3Nlri,
    active: active, rtsOf: rtsOf, importers: importers, accepts: accepts, deliver: deliver, run: run, startup: startup, macTable: macTable, lookupMac: lookupMac, floodList: floodList, arpTable: arpTable,
    pathHops: pathHops, trace: trace, arp: arp, learn: learn, ageOut: ageOut, settle: settle, moveHost: moveHost, matrix: matrix, labelTable: labelTable, setLinkUp: setLinkUp, setIgpCost: setIgpCost, setSession: setSession
  };
  // exported for srv6_evpn.js (the page elements; FIELDS and the drawing functions are defined below)
  var ready = function () { ProtoDemo.evpn.svgOf = svgOf; ProtoDemo.evpn.hostPositions = hostPositions; ProtoDemo.evpn.injectCss = injectCss; ProtoDemo.evpn.FIELDS = FIELDS; };

  // ------------------------------------------------------------------ the page

  var CSS = [
    ".ev-link{cursor:pointer}.ev-link .rt-vis{stroke:var(--rt-link);stroke-width:4}.ev-link .rt-hit{stroke:transparent;stroke-width:14}.ev-link.ev-sel .rt-vis{stroke-width:7}.ev-link.ev-dead .rt-vis{stroke:var(--rt-news);stroke-dasharray:7 6}.ev-link.ev-path .rt-vis{stroke:var(--rt-msg);stroke-width:7}",
    ".ev-link .rt-cbg{fill:var(--ev-bg,#fff);stroke:var(--rt-link)}.ev-link .rt-cost{font-size:13px;fill:currentColor}.rt{--ev-bg:#fff}@media (prefers-color-scheme:dark){.rt{--ev-bg:#222}}",
    ".ev-acc{stroke-width:3;stroke-dasharray:2 3;opacity:.8}.ev-acc.ev-path{stroke-dasharray:none;stroke-width:5;opacity:1}",
    ".ev-sess{fill:none;stroke:var(--rt-up);stroke-width:2.5;opacity:.85}.ev-sessg.ev-down .ev-sess{stroke:var(--rt-news);stroke-dasharray:5 5}.ev-hide .ev-sessg{display:none}.ev-hit{fill:none;stroke:transparent;stroke-width:12;cursor:pointer}",
    ".ev-node .rt-circ{fill:var(--ev-bg);stroke:var(--rt-link);stroke-width:3}.ev-node.ev-pe .rt-circ{stroke-width:6}.ev-node .rt-name{font-weight:700;fill:currentColor;font-size:14px}.ev-tag{font-size:11px;fill:currentColor;opacity:.75}.ev-node.ev-end .rt-circ{stroke:var(--rt-msg)}",
    ".ev-host{cursor:pointer}.ev-host rect{fill:var(--ev-bg);stroke-width:4}.ev-host text{fill:currentColor;font-size:11px}.ev-host .ev-hname{font-weight:700;font-size:13px}.ev-host:not(.ev-on) rect{stroke-dasharray:4 3;opacity:.7}.ev-host.ev-selh rect{stroke-width:7}",
    ".ev-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(360px,1fr));gap:.6em}.ev-card{border:1px solid rgba(128,128,128,.45);border-radius:8px;padding:.3em .6em}.ev-card h4{margin:.1em 0}",
    ".ev-t{border-collapse:collapse;font-size:.85em;margin:.2em 0;width:100%}.ev-t th,.ev-t td{border:1px solid rgba(128,128,128,.35);padding:.1em .4em;text-align:left}.ev-t tr.ev-best td{background:rgba(26,143,60,.15)}.ev-t tr.ev-bad td{opacity:.6}",
    ".ev-m{width:auto}.ev-m td[data-s]{cursor:pointer;text-align:center}.ev-m td.ev-selc{outline:2px solid currentColor;outline-offset:-2px}",
    ".ev-ok{color:var(--rt-up);font-weight:700}.ev-no{color:var(--rt-news);font-weight:700}.ev-fl{color:var(--rt-msg);font-weight:700}.ev-lbl{font-family:ui-monospace,Menlo,Consolas,monospace}.ev-panel{margin:.5em 0;padding:.4em .7em;border:1px solid rgba(128,128,128,.45);border-radius:8px}.ev-dot{display:inline-block;width:.8em;height:.8em;border-radius:2px;margin-right:.25em;vertical-align:-1px}"
  ].join("\n");
  function injectCss() {
    if (base.injectCss) base.injectCss();
    if (typeof document === "undefined" || document.getElementById("ev-css")) return;
    var st = document.createElement("style"); st.id = "ev-css"; st.textContent = CSS; document.head.appendChild(st);
  }
  var FIELDS = [
    { key: "links", label: "Provider links with their IGP cost: PE1-P1:1, … (the provider routers: up to 8)", attr: "links", def: V.DEFAULT_LINKS, wide: 1 },
    { key: "positions", label: "Positions (optional): PE1:x,y; P1:x,y; H1:x,y … in a 700 × 360 area (hosts are placed next to their PE by default)", attr: "positions", def: null, wide: 1 },
    { key: "pe", label: "PE routers (they hold the EVIs); the other provider routers are P routers (no BGP)", attr: "pe", def: V.DEFAULT_PE, wide: 1 },
    { key: "rr", label: "Route reflectors (optional, provider routers that are not PEs)", attr: "rr", def: "", wide: 1 },
    { key: "sessions", label: "iBGP sessions: auto (mesh of the PEs, or the route reflectors with the PEs as clients), or PE1~PE2, P2>PE1, …", attr: "sessions", def: "auto", wide: 1 },
    { key: "srgb", label: "SRGB start (SR-MPLS): 16000, or 16000, P2=20000 for some routers; Node-SID index = position of the router in the topology + 1", attr: "srgb", def: "16000", wide: 1 },
    { key: "evis", label: "EVIs: blue: evi=100 rt=65000:100 pes=PE1+PE2 (rt= sets import and export; several RTs with +; pes= adds PEs without hosts)", attr: "evis", def: DEFAULT_EVIS, wide: 1 },
    { key: "hosts", label: "Hosts: H1: PE1 blue 00:11:22:33:44:01 ip=10.0.0.1; H2: …", attr: "hosts", def: DEFAULT_HOSTS, wide: 1 }
  ];
  function curve(net, a, b) {
    if (a > b) { var t = a; a = b; b = t; }
    var p = net.pos[a], q = net.pos[b], dx = q.x - p.x, dy = q.y - p.y, len = Math.sqrt(dx * dx + dy * dy) || 1, bulge = Math.min(55, 0.2 * len + 10);
    return { a: a, b: b, p: p, q: q, c: { x: (p.x + q.x) / 2 - dy / len * bulge, y: (p.y + q.y) / 2 + dx / len * bulge } };
  }
  function lbl(n) { return "<span class='ev-lbl'>" + n + "</span>"; }
  function dot(e, vn) { return "<span class='ev-dot' style='background:" + e.evis[vn].color + "'></span>"; }
  function short(mac) { return mac.slice(-5); }

  function hostPositions(e, given) {
    var net = e.net, pos = {}, cx = 0, cy = 0;
    net.routers.forEach(function (r) { cx += net.pos[r].x; cy += net.pos[r].y; }); cx /= net.routers.length; cy /= net.routers.length;
    var by = {};
    e.hosts.forEach(function (h) { (by[h.pe] = by[h.pe] || []).push(h.name); });
    Object.keys(by).forEach(function (pe) {
      var p = net.pos[pe], dx = p.x - cx, dy = p.y - cy, len = Math.sqrt(dx * dx + dy * dy) || 1, ux = dx / len, uy = dy / len, n = by[pe].length;
      by[pe].forEach(function (name, k) {
        if (given[name]) { pos[name] = given[name]; return; }
        var off = (k - (n - 1) / 2) * 62, x = p.x + ux * 85 - uy * off, y = p.y + uy * 85 + ux * off;
        pos[name] = { x: Math.max(30, Math.min(670, Math.round(x))), y: Math.max(35, Math.min(325, Math.round(y))) };
      });
    });
    return pos;
  }

  function svgOf(e, hp) {
    var net = e.net, o = ['<svg viewBox="0 0 700 360" width="100%" role="img" aria-label="Network"><defs><marker id="ev-m" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="var(--rt-up)"/></marker></defs>'];
    net.links.forEach(function (l, i) {
      var p = net.pos[l.a], q = net.pos[l.b], mx = (p.x + q.x) / 2, my = (p.y + q.y) / 2;
      o.push('<g class="ev-link" data-l="' + i + '" data-e="' + (l.a < l.b ? l.a + "-" + l.b : l.b + "-" + l.a) + '" tabindex="0" role="button" aria-label="Link ' + esc(l.a) + "-" + esc(l.b) + ': IGP cost, fail it"><line class="rt-hit" x1="' + p.x + '" y1="' + p.y + '" x2="' + q.x + '" y2="' + q.y + '"/><line class="rt-vis" x1="' + p.x + '" y1="' + p.y + '" x2="' + q.x + '" y2="' + q.y + '"/>' +
        '<rect x="' + (mx - 12) + '" y="' + (my - 11) + '" width="24" height="22" rx="4" class="rt-cbg"/><text x="' + mx + '" y="' + (my + 5) + '" text-anchor="middle" class="rt-cost">' + l.cost + "</text></g>");
    });
    e.sessions.forEach(function (s, i) {
      var cv = curve(net, s.a, s.b), ux = cv.c.x - cv.p.x, uy = cv.c.y - cv.p.y, ul = Math.sqrt(ux * ux + uy * uy) || 1, vx = cv.c.x - cv.q.x, vy = cv.c.y - cv.q.y, vl = Math.sqrt(vx * vx + vy * vy) || 1;
      var d = "M" + (cv.p.x + ux / ul * RADIUS) + "," + (cv.p.y + uy / ul * RADIUS) + " Q" + cv.c.x + "," + cv.c.y + " " + (cv.q.x + vx / vl * (RADIUS + 3)) + "," + (cv.q.y + vy / vl * (RADIUS + 3));
      var mk = !s.rr ? ' marker-start="url(#ev-m)" marker-end="url(#ev-m)"' : (cv.b === s.b ? ' marker-end="url(#ev-m)"' : ' marker-start="url(#ev-m)"');
      o.push('<g class="ev-sessg" data-s="' + i + '" tabindex="0" role="button" aria-label="iBGP session ' + esc(s.a) + " - " + esc(s.b) + ': fail or restore it"><path class="ev-hit" d="' + d + '"/><path class="ev-sess" d="' + d + '"' + mk + "/></g>");
    });
    e.hosts.forEach(function (h) {
      var p = net.pos[h.pe], q = hp[h.name];
      o.push('<line class="ev-acc" data-acc="' + esc(h.name) + '" x1="' + p.x + '" y1="' + p.y + '" x2="' + q.x + '" y2="' + q.y + '" stroke="' + e.evis[h.evi].color + '"/>');
    });
    net.routers.forEach(function (r) {
      var p = net.pos[r], isPE = e.pes.indexOf(r) >= 0, isRR = e.rrs.indexOf(r) >= 0, vs = e.evisAt[r] || [];
      o.push('<g class="ev-node' + (isPE ? " ev-pe" : "") + '" data-r="' + esc(r) + '"><circle class="rt-circ" cx="' + p.x + '" cy="' + p.y + '" r="' + RADIUS + '"/><text class="rt-name" x="' + p.x + '" y="' + (p.y + 5) + '" text-anchor="middle">' + esc(r) + "</text>" +
        '<text class="ev-tag" x="' + p.x + '" y="' + (p.y - RADIUS - 4) + '" text-anchor="middle">' + (isPE ? "PE" : isRR ? "RR" : "P (no BGP)") + "</text>" +
        vs.map(function (vn, k) { return '<rect x="' + (p.x - vs.length * 7 + k * 14) + '" y="' + (p.y + RADIUS + 3) + '" width="12" height="7" fill="' + e.evis[vn].color + '"/>'; }).join("") + "</g>");
    });
    e.hosts.forEach(function (h) {
      var q = hp[h.name], c = e.evis[h.evi].color;
      o.push('<g class="ev-host" data-h="' + esc(h.name) + '" tabindex="0" role="button" aria-label="Host ' + esc(h.name) + ': select it"><rect x="' + (q.x - 27) + '" y="' + (q.y - 16) + '" width="54" height="32" rx="4" stroke="' + c + '"/><text class="ev-hname" x="' + q.x + '" y="' + (q.y - 2) + '" text-anchor="middle">' + esc(h.name) + "</text>" +
        '<text x="' + q.x + '" y="' + (q.y + 11) + '" text-anchor="middle">…' + esc(short(h.mac)) + "</text></g>");
    });
    o.push("</svg>");
    return o.join("");
  }

  function mountEVPN(el, opts) {
    if (!base.parseTopology || !bgp.decide || !I.makeSim || !V.parseVrfs) { el.textContent = "The EVPN demo needs routing.js, bgp.js, ibgp.js and vpn.js (load them before evpn.js)."; return; }
    injectCss();
    opts = opts || {};
    var vals = {}, inputs = {};
    FIELDS.forEach(function (f) {
      var v = opts[f.key];
      if (v === undefined) { var a = el.getAttribute("data-" + f.attr); if (a !== null) v = a; }
      vals[f.key] = v === undefined ? f.def : v;
    });
    if (vals.positions === null) vals.positions = vals.links === V.DEFAULT_LINKS ? V.DEFAULT_POSITIONS : "";
    el.innerHTML = ""; el.classList.add("rt");
    var controls = document.createElement("div"); controls.className = "rt-controls";
    FIELDS.forEach(function (f) {
      var lab = document.createElement("label"); lab.textContent = f.label; if (f.wide) lab.className = "rt-wide";
      var inp = document.createElement("input"); inp.type = "text";
      inp.value = vals[f.key] === null ? "" : vals[f.key];
      lab.appendChild(inp); controls.appendChild(lab); inputs[f.key] = inp;
      inp.addEventListener("change", reset);
    });
    var buttons = document.createElement("div"); buttons.className = "rt-buttons";
    var bAll = document.createElement("button"), bSess = document.createElement("button"), bReset = document.createElement("button");
    bAll.textContent = "Every host sends a frame"; bSess.textContent = "Hide the iBGP sessions"; bReset.textContent = "Reset";
    buttons.appendChild(bAll); buttons.appendChild(bSess); buttons.appendChild(bReset);
    var hint = document.createElement("div"); hint.className = "rt-small";
    hint.innerHTML = "An EVPN service (RFC 7432). Each colour is an EVI (a MAC-VRF in every PE that has it). At the start every PE advertises a <b>Type 3</b> route per EVI (Inclusive Multicast: where to flood broadcast, unknown unicast and multicast frames, by ingress replication). " +
      "<b>Click a host</b>, then <b>Send a frame</b>: its PE learns the MAC address and advertises it in a <b>Type 2</b> route (MAC/IP Advertisement: MAC, IP, EVI label, Route Targets, next hop = the PE); the other PEs learn it only from this route. " +
      "The table shows what happens to a frame from each host to the MAC of each other host (known unicast, or flooded); <b>click a cell</b> to see the labels. You can also <b>move</b> a host to another PE (MAC mobility, sequence number), <b>click a provider link</b> to change its cost or fail it, and <b>click an iBGP session</b> to fail it.";
    var err = document.createElement("div"); err.className = "rt-err";
    var netDiv = document.createElement("div"), status = document.createElement("div"); status.className = "rt-status";
    var panel = document.createElement("div"); panel.className = "rt-linkedit";
    panel.innerHTML = '<span class="rt-ltitle"></span> <span class="ev-cost">New IGP cost (1 to 15): <input type="number" min="1" max="15" step="1" class="rt-lcost"> <button type="button" class="rt-lset">Set cost</button></span> <button type="button" class="rt-lfail">Fail</button> <button type="button" class="rt-lrestore">Restore</button> <button type="button" class="rt-lclose">Close</button> <span class="rt-lerr rt-err"></span>';
    var hpanel = document.createElement("div"); hpanel.className = "rt-linkedit ev-hpanel";
    hpanel.innerHTML = '<span class="ev-htitle"></span> <button type="button" class="ev-hlearn">Send a frame (the PE learns the MAC)</button> <button type="button" class="ev-hage">Age out the MAC</button> <span class="ev-hmove">Move to <select class="ev-hsel"></select> <button type="button" class="ev-hgo">Move</button></span> <button type="button" class="ev-hclose">Close</button>';
    var mxDiv = document.createElement("div"), detDiv = document.createElement("div"); detDiv.className = "ev-panel"; detDiv.style.display = "none";
    var cardsDiv = document.createElement("div"), logDiv = document.createElement("div"); logDiv.className = "rt-log";
    [controls, hint, buttons, err, netDiv, panel, hpanel, status, mxDiv, detDiv, cardsDiv, logDiv].forEach(function (x) { el.appendChild(x); });

    var e = null, hp = null, given = {}, selLink = null, selSess = null, selHost = null, selCell = null;
    function log(h) { var d = document.createElement("div"); d.className = "rt-entry"; d.innerHTML = h; logDiv.appendChild(d); logDiv.scrollTop = logDiv.scrollHeight; }
    function hostTitle(h) { return dot(e, h.evi) + "<b>" + esc(h.name) + "</b>"; }

    function describeUpdate(n, m) {
      var rts = rtsOf(e, n).map(esc).join(" ");
      if (n.type === 3) return "UPDATE EVPN <b>Type 3 (Inclusive Multicast)</b> RD " + esc(n.rd) + ", Ethernet tag 0, originator " + esc(n.origin) + "; PMSI tunnel: ingress replication, label " + lbl(n.label) + "; RT " + rts + "; next hop " + esc(n.origin);
      return "UPDATE EVPN <b>Type 2 (MAC/IP Advertisement)</b> RD " + esc(n.rd) + ", ESI 0, Ethernet tag 0, MAC <b>" + esc(n.mac) + "</b>" + (n.ip ? ", IP " + esc(n.ip) : "") + ", label1 " + lbl(n.label) + "; RT " + rts + (n.seq ? "; MAC mobility sequence number <b>" + n.seq + "</b>" : "") + "; next hop " + esc(n.origin);
    }
    function runLog(runs) {
      var h = [];
      runs.forEach(function (rr) {
        var n = rr.nlri;
        if (!rr.run) return;
        rr.run.steps.forEach(function (st) {
          var m = st.msg, txt;
          if (st.ev.dropped) { h.push("The " + m.kind.toUpperCase() + " for " + esc(n.key) + " from " + esc(m.from) + " to " + esc(m.to) + " is lost (session down)."); return; }
          if (m.kind === "withdraw") txt = esc(m.from) + " → " + esc(m.to) + " WITHDRAW EVPN type " + n.type + " " + esc(n.key);
          else txt = esc(m.from) + " → " + esc(m.to) + " " + describeUpdate(n, m);
          if (st.ev.discarded) txt += ". <span class='rt-news'>" + esc(m.to) + " discards it: " + esc(st.ev.why) + "</span>";
          else if (m.kind === "update") {
            var imp = importers(e, m.to, n);
            txt += ". " + esc(m.to) + (e.rrs.indexOf(m.to) >= 0 ? " (route reflector) keeps it" : " imports it into the EVI " + (imp.length ? imp.map(function (x) { return dot(e, x) + esc(x); }).join(", ") : "none"));
          }
          h.push(txt);
        });
        if (!rr.run.converged) h.push("<span class='rt-news'>The routing of " + esc(n.key) + " does not converge.</span>");
      });
      if (h.length) log(h.join("<br>"));
    }

    function stackRows(c, egress) {
      var o = ["<table class='ev-t'><tr><th>link</th><th>label stack (top first)</th><th>at the receiving router</th></tr>"];
      c.hops.forEach(function (h, i) {
        var last = i === c.hops.length - 1, nxt = last ? null : c.hops[i + 1];
        o.push("<tr><td>" + esc(h.from) + " → " + esc(h.to) + "</td><td>" + h.stack.map(lbl).join(" ") + (h.stack.length === 1 ? " <i>(Node-SID popped by the penultimate hop)</i>" : "") + "</td><td>" + (last ? esc(h.to) + " pops the " + (c.kind === "bum" ? "Type 3" : "EVI") + " label " + lbl(c.label) + (c.kind === "bum" ? " and floods the frame to the local ports of the EVI" : ", which selects the MAC-VRF, and looks the MAC address up") : esc(h.to) + " (P router, no BGP): " + (h.stack[0] === nxt.stack[0] ? "forwards with the same Node-SID label" : "swaps " + lbl(h.stack[0]) + " for " + lbl(nxt.stack[0])) + (nxt.stack.length === 1 ? " (the next router pops it)" : "")) + "</td></tr>");
      });
      o.push("</table>");
      return o.join("");
    }
    function detailHtml() {
      if (!selCell) return null;
      var s = hostBy(e, selCell.src), d = hostBy(e, selCell.dst), t = trace(e, s.name, d.mac), o = [];
      o.push("<div><b>" + esc(s.name) + " → " + esc(d.name) + "</b> (frame to MAC " + esc(d.mac) + ", EVI " + dot(e, s.evi) + esc(s.evi) + " at " + esc(s.pe) + "): " + (t.delivered.indexOf(d.name) >= 0 ? "<span class='ev-ok'>delivered to " + esc(d.name) + "</span>" : "<span class='ev-no'>not delivered</span>" + (t.why ? ": " + esc(t.why) : "")) + "</div>");
      if (t.kind === "local") o.push("<div>The MAC-VRF of " + esc(s.pe) + " has the MAC address on a local port: the frame is switched locally.</div>");
      else if (t.kind === "unicast") o.push("<div>The MAC-VRF " + esc(s.evi) + " of " + esc(s.pe) + " knows the MAC address from the Type 2 route <span class='rt-small'>" + esc(t.entry.nlri) + "</span>: egress <b>" + esc(t.entry.egress) + "</b>, EVI label " + lbl(t.entry.label) + (t.entry.seq ? ", sequence number " + t.entry.seq : "") + ". One copy:</div>" + stackRows(t.copies[0], t.entry.egress));
      else {
        o.push("<div>The MAC address is <b>not in the MAC-VRF</b> of " + esc(s.pe) + ": the frame is <span class='ev-fl'>flooded</span> to the local ports of the EVI and, by ingress replication, to every PE that advertised a Type 3 route for the EVI (one copy each, with the label of the Type 3 route):</div>");
        t.copies.forEach(function (c) {
          if (c.kind === "local") o.push("<div>Local ports of " + esc(s.pe) + ": " + (c.reached.length ? c.reached.map(esc).join(", ") : "no other host") + ".</div>");
          else o.push("<div>Copy to <b>" + esc(c.to) + "</b> (label " + lbl(c.label) + "): hosts reached: " + (c.reached.length ? c.reached.map(esc).join(", ") : "none") + ".</div>" + stackRows(c));
        });
      }
      if (d.ip) {
        var a = arp(e, s.name, d.ip);
        o.push("<div class='rt-small'>ARP request of " + esc(s.name) + " for " + esc(d.ip) + ": " + (a.suppressed ? "<b>answered by " + esc(s.pe) + " from its Type 2 MAC/IP routes</b> (ARP suppression, RFC 7432 10): nothing is flooded." : "the PE has no MAC/IP binding for this address: the request is a broadcast and is flooded to every PE of the EVI.") + "</div>");
      }
      return o.join("");
    }
    function matrixHtml() {
      var mx = matrix(e), o = ["<div class='rt-small'><b>Frames</b>: from each host to the MAC address of each other host (click a cell). ✓ unicast: known MAC (Type 2 route); ✓ flood: unknown MAC, flooded to the PEs of the Type 3 routes; ✗: not delivered</div><table class='ev-t ev-m'><tr><th>from \\ to</th>" + e.hosts.map(function (h) { return "<th>" + hostTitle(h) + "<br><span class='rt-small'>" + esc(h.pe) + "</span></th>"; }).join("") + "</tr>"];
      mx.forEach(function (r) {
        o.push("<tr><th>" + hostTitle(r.host) + " <span class='rt-small'>(" + esc(r.host.pe) + ")</span></th>" + e.hosts.map(function (d) {
          if (d === r.host) return "<td>–</td>";
          var c = r.results[d.name], sel = selCell && selCell.src === r.host.name && selCell.dst === d.name;
          return "<td data-s='" + esc(r.host.name) + "' data-d='" + esc(d.name) + "' tabindex='0' class='" + (sel ? "ev-selc" : "") + "'>" + (!c.ok ? "<span class='ev-no'>✗</span>" : c.kind === "flood" ? "<span class='ev-fl'>✓ flood</span>" : "<span class='ev-ok'>✓ " + (c.kind === "local" ? "local" : "unicast") + "</span>") + "</td>";
        }).join("") + "</tr>");
      });
      o.push("</table>");
      return o.join("");
    }
    function bgpTable(r) {
      var o = ["<div class='rt-small'><b>BGP</b> EVPN routes</div><table class='ev-t'><tr><th></th><th>type</th><th>RD</th><th>MAC / IP or originator</th><th>from</th><th>label</th><th>seq</th><th>next hop</th><th>RT</th></tr>"], rows = 0, isRR = e.rrs.indexOf(r) >= 0;
      e.nlris.forEach(function (n) {
        var rb = n.sim.rib[r];
        rb.cands.forEach(function (c) {
          var isBest = rb.best === c, eg = c.ext ? r : c.egress;
          rows++;
          o.push("<tr class='" + (isBest ? "ev-best" : "") + (c.ok ? "" : " ev-bad") + "'><td>" + (isBest ? "&gt;" : c.ok ? "" : "✗") + "</td><td>" + n.type + (n.type === 2 ? " MAC/IP" : " IM") + "</td><td>" + esc(n.rd) + "</td><td>" + (n.type === 2 ? esc(n.mac) + (n.ip ? " / " + esc(n.ip) : "") : esc(n.origin)) + "</td><td>" + (c.ext ? "local host" : esc(c.from)) + "</td><td>" + lbl(n.label) + (n.type === 3 ? " (ingress repl.)" : "") + "</td><td>" + (n.type === 2 ? n.seq : "–") + "</td><td>" + esc(eg) + "</td><td>" + rtsOf(e, n).map(esc).join(" ") + "</td></tr>");
        });
        if (!isRR && active(n) && n.origin !== r && !accepts(e, n, r).ok) { rows++; o.push("<tr class='ev-bad'><td>✗</td><td>" + n.type + "</td><td>" + esc(n.rd) + "</td><td>" + (n.type === 2 ? esc(n.mac) : esc(n.origin)) + "</td><td>" + esc(n.origin) + "</td><td colspan='4'>discarded: " + esc(accepts(e, n, r).why) + "</td></tr>"); }
      });
      if (!rows) o.push("<tr><td colspan='9'>none</td></tr>");
      o.push("</table>");
      return o.join("");
    }
    function evHtml(r, vn) {
      var tab = macTable(e, r, vn), fl = floodList(e, r, vn), ev = e.evis[vn];
      var o = ["<div class='rt-small'>" + dot(e, vn) + "<b>EVI " + esc(vn) + "</b> (" + ev.evi + ", import RT " + ev.imp.map(esc).join(" ") + ", export RT " + ev.exp.map(esc).join(" ") + ", EVI label " + lbl(evpnLabel(e, r, vn)) + ", flood label " + lbl(bumLabel(e, r, vn)) + ")</div><div class='rt-small'><b>MAC table</b></div><table class='ev-t'><tr><th>MAC</th><th>IP</th><th>via</th><th>label</th><th>seq</th></tr>"];
      tab.forEach(function (x) { o.push("<tr><td>" + esc(x.mac) + "</td><td>" + (x.ip ? esc(x.ip) : "–") + "</td><td>" + (x.kind === "local" ? "local port (" + esc(x.host ? x.host.name : "") + ")" : "PE " + esc(x.egress)) + "</td><td>" + (x.label ? lbl(x.label) : "–") + "</td><td>" + x.seq + (x.others.length ? " <span class='rt-small'>(+" + x.others.length + " other" + (x.decidedBy ? ": " + esc(x.decidedBy) : "") + ")</span>" : "") + "</td></tr>"); });
      if (!tab.length) o.push("<tr><td colspan='5'>empty</td></tr>");
      o.push("</table><div class='rt-small'><b>Flood list</b> (Type 3 routes): " + (fl.length ? fl.map(function (f) { return esc(f.pe) + " " + lbl(f.label); }).join(", ") : "no other PE") + "</div>");
      return o.join("");
    }
    function cardsHtml() {
      var o = ['<div class="ev-cards">'];
      e.net.routers.forEach(function (r) {
        var isPE = e.pes.indexOf(r) >= 0, isRR = e.rrs.indexOf(r) >= 0;
        o.push('<div class="ev-card" data-r="' + esc(r) + '"><h4>' + esc(r) + (isPE ? " (PE)" : isRR ? " (route reflector)" : " (P router)") + "</h4>");
        if (isPE || isRR) o.push(bgpTable(r)); else o.push("<div class='rt-small'><b>BGP</b>: none. A P router never sees the EVPN routes: it only switches labels.</div>");
        if (isPE) (e.evisAt[r] || []).forEach(function (vn) { o.push(evHtml(r, vn)); });
        o.push("<div class='rt-small'><b>Label forwarding table</b></div><table class='ev-t'><tr><th>in label</th><th>for</th><th>action</th></tr>");
        labelTable(e, r).forEach(function (row) { o.push("<tr><td>" + lbl(row.label) + "</td><td>" + esc(row.what) + "</td><td>" + esc(row.action) + "</td></tr>"); });
        o.push("</table></div>");
      });
      o.push("</div>");
      return o.join("");
    }
    function drawGraph() {
      Array.prototype.forEach.call(netDiv.querySelectorAll(".ev-link"), function (g) {
        var i = parseInt(g.getAttribute("data-l"), 10), l = e.base.net.links[i];
        g.classList.toggle("ev-sel", i === selLink); g.classList.toggle("ev-dead", !!l.down); g.classList.remove("ev-path"); g.querySelector(".rt-cost").textContent = l.cost;
      });
      Array.prototype.forEach.call(netDiv.querySelectorAll(".ev-sessg"), function (g) { g.classList.toggle("ev-down", !e.base.sessions[parseInt(g.getAttribute("data-s"), 10)].up); });
      Array.prototype.forEach.call(netDiv.querySelectorAll(".ev-host"), function (g) {
        var h = hostBy(e, g.getAttribute("data-h"));
        g.classList.toggle("ev-on", e.learned[h.name] === h.pe); g.classList.toggle("ev-selh", selHost === h.name);
      });
      Array.prototype.forEach.call(netDiv.querySelectorAll(".ev-acc"), function (g) { g.classList.remove("ev-path"); });
      Array.prototype.forEach.call(netDiv.querySelectorAll(".ev-node"), function (g) { g.classList.remove("ev-end"); });
      if (selCell) {
        var t = trace(e, selCell.src, hostBy(e, selCell.dst).mac), s = hostBy(e, selCell.src);
        t.copies.forEach(function (c) {
          for (var i2 = 0; i2 + 1 < c.nodes.length; i2++) { var a = c.nodes[i2], b = c.nodes[i2 + 1], g2 = netDiv.querySelector('.ev-link[data-e="' + (a < b ? a + "-" + b : b + "-" + a) + '"]'); if (g2) g2.classList.add("ev-path"); }
          if (c.to) { var ge = netDiv.querySelector('.ev-node[data-r="' + c.to + '"]'); if (ge && c.kind !== "local") ge.classList.add("ev-end"); }
          c.reached.concat([s.name]).forEach(function (hn) { var g3 = netDiv.querySelector('.ev-acc[data-acc="' + hn + '"]'); if (g3) g3.classList.add("ev-path"); });
        });
      }
      panel.classList.toggle("rt-open", selLink !== null || selSess !== null);
      if (selLink !== null) { var l2 = e.base.net.links[selLink]; panel.querySelector(".rt-ltitle").innerHTML = "<b>Link " + esc(l2.a) + "–" + esc(l2.b) + "</b>: IGP cost " + l2.cost + (l2.down ? ", <span class='rt-news'>failed</span>" : "") + "."; panel.querySelector(".ev-cost").style.display = ""; panel.querySelector(".rt-lfail").disabled = !!l2.down; panel.querySelector(".rt-lrestore").disabled = !l2.down; }
      if (selSess !== null) { var ss = e.base.sessions[selSess]; panel.querySelector(".rt-ltitle").innerHTML = "<b>iBGP session " + esc(ss.a) + (ss.rr ? " → " : " – ") + esc(ss.b) + "</b>: " + (ss.up ? "up" : "<span class='rt-news'>failed</span>") + "."; panel.querySelector(".ev-cost").style.display = "none"; panel.querySelector(".rt-lfail").disabled = !ss.up; panel.querySelector(".rt-lrestore").disabled = ss.up; }
      var h = selHost && hostBy(e, selHost);
      hpanel.classList.toggle("rt-open", !!h);
      if (h) {
        var learnedAt = e.learned[h.name];
        hpanel.querySelector(".ev-htitle").innerHTML = hostTitle(h) + " (MAC " + esc(h.mac) + (h.ip ? ", IP " + esc(h.ip) : "") + ") is on <b>" + esc(h.pe) + "</b>; " + (learnedAt ? "its MAC is learned at " + esc(learnedAt) + (learnedAt !== h.pe ? " <span class='rt-news'>(the host has moved: stale entry)</span>" : "") : "its MAC is not learned yet") + ".";
        hpanel.querySelector(".ev-hlearn").disabled = learnedAt === h.pe; hpanel.querySelector(".ev-hage").disabled = !learnedAt;
        var sel = hpanel.querySelector(".ev-hsel"), pes = e.evis[h.evi].at.filter(function (p) { return p !== h.pe; });
        sel.innerHTML = pes.map(function (p) { return "<option>" + esc(p) + "</option>"; }).join("");
        hpanel.querySelector(".ev-hmove").style.display = pes.length ? "" : "none";
      }
    }
    function refresh() {
      mxDiv.innerHTML = matrixHtml();
      var d = detailHtml(); detDiv.style.display = d ? "" : "none"; detDiv.innerHTML = d || "";
      cardsDiv.innerHTML = cardsHtml();
      var n2 = e.nlris.filter(function (n) { return n.type === 2 && active(n); }).length;
      status.textContent = n2 + " MAC/IP (Type 2) route" + (n2 === 1 ? "" : "s") + " advertised; " + e.nlris.filter(function (n) { return n.type === 3 && active(n); }).length + " Inclusive Multicast (Type 3) routes.";
      drawGraph();
    }
    function drawSvg() { hp = hostPositions(e, given); netDiv.innerHTML = svgOf(e, hp); netDiv.classList.toggle("ev-hide", bSess.textContent.indexOf("Show") === 0); }
    function reset() {
      var n = base.parseTopology(inputs.links.value, ""), errs = n.errors.slice(), provTxt = [];
      given = {};
      String(inputs.positions.value || "").split(/;+/).forEach(function (it) {
        it = it.trim(); if (!it) return;
        var m = /^([A-Za-z][A-Za-z0-9_-]*)\s*:\s*(\d+)\s*,\s*(\d+)$/.exec(it);
        if (!m) { errs.push("Positions: expected 'PE1:x,y', got '" + it + "'"); return; }
        if (n.routers.indexOf(m[1]) >= 0) provTxt.push(it); else given[m[1]] = { x: +m[2], y: +m[3] };
      });
      var cfg = null;
      if (!errs.length) {
        n = base.parseTopology(inputs.links.value, provTxt.join(";"));
        var pe = V.parseList(inputs.pe.value, n.routers, "PE"), rr = V.parseList(inputs.rr.value, n.routers, "RR"), sg = V.parseSrgb(inputs.srgb.value, n.routers), ev = { evis: {}, order: [], errors: [] }, ho = { hosts: [], errors: [] }, ss = { sessions: [], errors: [] };
        if (!pe.list.length && !pe.errors.length) pe.errors.push("PE: give at least one PE router");
        rr.list.forEach(function (x) { if (pe.list.indexOf(x) >= 0) errs.push("RR: " + x + " is a PE (a route reflector with EVIs is not supported)"); });
        if (!pe.errors.length) { ev = parseEvis(inputs.evis.value, pe.list); if (!ev.errors.length) ho = parseHosts(inputs.hosts.value, ev.evis, pe.list); }
        if (!errs.length && !pe.errors.length && !rr.errors.length) ss = V.buildSessions(inputs.sessions.value, pe.list, rr.list);
        errs = errs.concat(pe.errors, rr.errors, sg.errors, ev.errors, ho.errors, ss.errors);
        cfg = { pes: pe.list, rrs: rr.list, evis: ev.evis, order: ev.order, hosts: ho.hosts, sessions: ss.sessions, srgb: sg.srgb };
      }
      if (errs.length) { err.textContent = errs.join("\n"); return; }
      err.textContent = "";
      e = makeEvpn(n, cfg); selLink = null; selSess = null; selHost = null; selCell = null;
      logDiv.innerHTML = "";
      drawSvg();
      var runs = startup(e);
      log("Every PE advertises a <b>Type 3</b> route for each of its EVIs (RD, originating router, PMSI tunnel = ingress replication with the flood label): the PEs learn where to flood BUM frames.");
      runLog(runs);
      refresh();
    }
    function learnHost(name) {
      var h = hostBy(e, name), r = learn(e, name);
      if (!r) { log(hostTitle(h) + " sends a frame: " + esc(h.pe) + " already knows its MAC address."); return; }
      log(hostTitle(h) + " sends a frame: <b>" + esc(h.pe) + "</b> learns the MAC address " + esc(h.mac) + " on the port of the host (data-plane learning in the EVI " + esc(h.evi) + ") and advertises it" + (r.seq ? " with the MAC mobility sequence number <b>" + r.seq + "</b> (a route for this MAC with sequence number " + (r.seq - 1) + " exists elsewhere)" : "") + ":");
      runLog(r.runs);
      r.runs.forEach(function (x) { if (x.nlri.movedAway && !active(x.nlri)) log("<b>" + esc(x.nlri.origin) + "</b> receives a route for " + esc(x.nlri.mac) + " with a higher sequence number: the host moved; it withdraws its own route."); });
      e.nlris.forEach(function (n) { delete n.movedAway; });
    }
    function ageHost(name) {
      var h = hostBy(e, name), pe = e.learned[name], r = ageOut(e, name);
      if (!r) return;
      log(esc(pe) + " ages out the MAC address of " + hostTitle(h) + " (no frame for a while): it withdraws the Type 2 route.");
      runLog(r.runs);
    }
    function moveTo(name, pe) {
      var h = hostBy(e, name), old = h.pe;
      if (!moveHost(e, name, pe)) return;
      log(hostTitle(h) + " moves from " + esc(old) + " to <b>" + esc(pe) + "</b>. Nothing changes in BGP until it sends a frame: " + esc(e.learned[name] || old) + " keeps the stale entry and the frames for the host are lost.");
      drawSvg(); drawGraph(); refresh();
    }
    function sessionOp(up) {
      var s = e.base.sessions[selSess], out = setSession(e, s.a, s.b, up);
      log("iBGP session <b>" + esc(s.a) + "–" + esc(s.b) + "</b> " + (up ? "comes back up" : "<span class='rt-news'>goes down</span>") + ".");
      runLog(out); refresh();
    }
    function linkOp(up) {
      var l = e.base.net.links[selLink], r = setLinkUp(e, l.a, l.b, up);
      if (!r) return;
      log("IGP link <b>" + esc(l.a) + "–" + esc(l.b) + "</b> " + (up ? "is repaired" : "<span class='rt-news'>fails</span>") + ". The IGP and the SR paths to the Node-SIDs are recomputed" + (r.cut && r.cut.length ? "; the iBGP sessions " + r.cut.map(function (s) { return esc(s.a) + "–" + esc(s.b); }).join(", ") + " go down" : "") + ".");
      runLog(r.runs); refresh();
    }
    function costOp() {
      var l = e.base.net.links[selLink], v = parseFloat(panel.querySelector(".rt-lcost").value);
      if (!(v >= 1 && v <= 15) || v !== Math.floor(v)) { panel.querySelector(".rt-lerr").textContent = "The cost must be a whole number from 1 to 15."; return; }
      var r = setIgpCost(e, l.a, l.b, v);
      if (!r) { panel.querySelector(".rt-lerr").textContent = "The cost is already " + v + "."; return; }
      panel.querySelector(".rt-lerr").textContent = "";
      log("IGP link <b>" + esc(l.a) + "–" + esc(l.b) + "</b>: cost " + r.old + " → " + v + ".");
      runLog(r.runs); refresh();
    }
    function activate(g) {
      if (g.getAttribute("data-h")) { var hn = g.getAttribute("data-h"); selHost = selHost === hn ? null : hn; selLink = null; selSess = null; drawGraph(); return; }
      if (g.getAttribute("data-s") !== null) { var i = parseInt(g.getAttribute("data-s"), 10); selSess = selSess === i ? null : i; selLink = null; selHost = null; panel.querySelector(".rt-lerr").textContent = ""; drawGraph(); return; }
      var j = parseInt(g.getAttribute("data-l"), 10);
      selLink = selLink === j ? null : j; selSess = null; selHost = null;
      if (selLink !== null) panel.querySelector(".rt-lcost").value = e.base.net.links[j].cost;
      panel.querySelector(".rt-lerr").textContent = "";
      drawGraph();
    }
    function target(ev) {
      var g = ev.target; while (g && g !== netDiv && !(g.getAttribute && (g.getAttribute("data-h") || g.getAttribute("data-s") !== null || g.getAttribute("data-l") !== null))) g = g.parentNode;
      return g && g !== netDiv ? g : null;
    }
    netDiv.addEventListener("click", function (ev) { var g = target(ev); if (g) activate(g); });
    netDiv.addEventListener("keydown", function (ev) { if (ev.key !== "Enter" && ev.key !== " ") return; var g = target(ev); if (g) { ev.preventDefault(); activate(g); } });
    panel.querySelector(".rt-lset").addEventListener("click", costOp);
    panel.querySelector(".rt-lfail").addEventListener("click", function () { if (selSess !== null) sessionOp(false); else linkOp(false); });
    panel.querySelector(".rt-lrestore").addEventListener("click", function () { if (selSess !== null) sessionOp(true); else linkOp(true); });
    panel.querySelector(".rt-lclose").addEventListener("click", function () { selLink = null; selSess = null; drawGraph(); });
    hpanel.querySelector(".ev-hlearn").addEventListener("click", function () { if (selHost) { learnHost(selHost); refresh(); } });
    hpanel.querySelector(".ev-hage").addEventListener("click", function () { if (selHost) { ageHost(selHost); refresh(); } });
    hpanel.querySelector(".ev-hgo").addEventListener("click", function () { var v = hpanel.querySelector(".ev-hsel").value; if (selHost && v) moveTo(selHost, v); });
    hpanel.querySelector(".ev-hclose").addEventListener("click", function () { selHost = null; drawGraph(); });
    function pick(ev) {
      var td = ev.target; while (td && td !== mxDiv && !(td.getAttribute && td.getAttribute("data-s"))) td = td.parentNode;
      if (!td || td === mxDiv) return;
      var s = td.getAttribute("data-s"), d = td.getAttribute("data-d");
      selCell = selCell && selCell.src === s && selCell.dst === d ? null : { src: s, dst: d };
      refresh();
    }
    mxDiv.addEventListener("click", pick);
    mxDiv.addEventListener("keydown", function (ev) { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); pick(ev); } });
    bAll.addEventListener("click", function () { if (e) { e.hosts.forEach(function (h) { if (e.learned[h.name] !== h.pe) learnHost(h.name); }); refresh(); } });
    bSess.addEventListener("click", function () {
      var hide = bSess.textContent.indexOf("Hide") === 0;
      bSess.textContent = hide ? "Show the iBGP sessions" : "Hide the iBGP sessions"; netDiv.classList.toggle("ev-hide", hide);
    });
    bReset.addEventListener("click", reset);
    reset();
  }

  ProtoDemo.protocols.evpn = mountEVPN;
  ready();
  function autoMount() {
    var nodes = document.querySelectorAll(".protocol-demo[data-protocol]");
    Array.prototype.forEach.call(nodes, function (el) {
      if (el.getAttribute("data-protocol") === "evpn" && !el.getAttribute("data-mounted")) { el.setAttribute("data-mounted", "1"); mountEVPN(el); }
    });
  }
  if (typeof document !== "undefined") {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", autoMount);
    else autoMount();
  }
})(typeof window !== "undefined" ? window : this);

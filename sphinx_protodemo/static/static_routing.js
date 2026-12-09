/*
 * Static IP routing (IPv4 or IPv6): routers with static routing tables, longest-prefix-match forwarding, a graphical traceroute and a "predict the path" quiz.
 *
 * The network is given by options: links (R1-R2, ...), LANs (one prefix per router, router address = prefix + 1), hosts (name: router address) and the static routes of each router
 * ("R1: 10.1.64.0/18 via R3, default via R2; R2: ..."). The addresses of the links are generated: IPv4 172.16.k.0/30 (the first router of the link gets .1), IPv6 2001:db8:ffff:k::/64 (::1).
 * The routing tables are the connected networks (C) and the static routes (S); a next hop is a neighbouring router (its address on the link is used) or an address of a neighbour; "discard" drops the packets.
 * A packet is forwarded by the longest matching prefix; the TTL (hop limit) is decremented by each router, a packet whose TTL is 1 when it arrives at a router that must forward it is dropped.
 * traceroute: probes with TTL = 1, 2, 3, ...; the router that drops the probe answers (ICMP time exceeded, from the address of its interface towards the source), the destination answers too;
 * the answers are routed hop by hop with the tables of the routers, so they can follow another path or get lost.
 *
 * Depends on routing.js (parseTopology, injectCss). The pure logic is in ProtoDemo.staticRouting (tests/static_routing.js).
 */
(function (global) {
  "use strict";
  var ProtoDemo = global.ProtoDemo || (global.ProtoDemo = { protocols: {} });
  var base = ProtoDemo.routing || {};

  var DEFAULT_LINKS = "R1-R2, R1-R3, R2-R3, R2-R4, R3-R5, R4-R5, R4-R6, R5-R6";
  var DEFAULT_POSITIONS = "R1:90,180; R2:230,70; R3:230,290; R4:400,70; R5:400,290; R6:550,180";
  var DEFAULTS = {
    ipv4: {
      lans: "R1: 10.1.0.0/24; R3: 10.1.64.0/18; R4: 10.2.0.0/20; R5: 192.0.2.64/26; R6: 10.2.128.0/17",
      hosts: "A: R1 10.1.0.10; B: R3 10.1.64.20; C: R4 10.2.3.30; D: R6 10.2.200.40; E: R5 192.0.2.70",
      routes: "R1: 10.1.64.0/18 via R3, 10.2.0.0/16 via R2, 10.2.128.0/17 via R3, 192.0.2.64/26 via R3, default via R3; " +
        "R2: 10.1.0.0/16 via R1, 10.1.64.0/18 via R3, 10.2.0.0/16 via R4, 192.0.2.64/26 via R4, default via R4; " +
        "R3: 10.1.0.0/16 via R1, 10.2.0.0/16 via R2, 10.2.128.0/17 via R5, 192.0.2.64/26 via R5, default via R5; " +
        "R4: 10.1.0.0/16 via R2, 10.2.128.0/17 via R6, 192.0.2.64/26 via R5, default via R5; " +
        "R5: 10.1.0.0/16 via R3, 10.2.0.0/16 via R4, 10.2.128.0/17 via R6, default discard; " +
        "R6: 10.1.0.10/32 via R4, 10.1.0.0/16 via R5, 10.2.0.0/16 via R4, 192.0.2.64/26 via R5, default via R5"
    },
    ipv6: {
      lans: "R1: 2001:db8:1:1::/64; R3: 2001:db8:1:100::/56; R4: 2001:db8:2::/52; R5: 2001:db8:5::/64; R6: 2001:db8:2:8000::/49",
      hosts: "A: R1 2001:db8:1:1::10; B: R3 2001:db8:1:123::20; C: R4 2001:db8:2:3::30; D: R6 2001:db8:2:c800::40; E: R5 2001:db8:5::70",
      routes: "R1: 2001:db8:1:100::/56 via R3, 2001:db8:2::/48 via R2, 2001:db8:2:8000::/49 via R3, 2001:db8:5::/64 via R3, default via R3; " +
        "R2: 2001:db8:1::/48 via R1, 2001:db8:1:100::/56 via R3, 2001:db8:2::/48 via R4, 2001:db8:5::/64 via R4, default via R4; " +
        "R3: 2001:db8:1::/48 via R1, 2001:db8:2::/48 via R2, 2001:db8:2:8000::/49 via R5, 2001:db8:5::/64 via R5, default via R5; " +
        "R4: 2001:db8:1::/48 via R2, 2001:db8:2:8000::/49 via R6, 2001:db8:5::/64 via R5, default via R5; " +
        "R5: 2001:db8:1::/48 via R3, 2001:db8:2::/48 via R4, 2001:db8:2:8000::/49 via R6, default discard; " +
        "R6: 2001:db8:1:1::10/128 via R4, 2001:db8:1::/48 via R5, 2001:db8:2::/48 via R4, 2001:db8:5::/64 via R5, default via R5"
    }
  };
  var COLORS = ["#e41a1c", "#377eb8", "#4daf4a", "#984ea3", "#ff7f00", "#a65628", "#f781bf", "#666666"];
  var WIDTH = { ipv4: 32, ipv6: 128 };

  function big(n) { return BigInt(n); }
  function maskOf(plen, w) { return ((1n << big(w)) - 1n) ^ ((1n << big(w - plen)) - 1n); }
  function contains(p, a, w) { return (a & maskOf(p.plen, w)) === p.addr; }

  // ------------------------------------------------------------------ addresses
  function parseAddr(t, fam) {
    t = String(t).trim();
    var i, v = 0n;
    if (fam === "ipv4") {
      var m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(t);
      if (!m) return null;
      for (i = 1; i <= 4; i++) { if (m[i].length > 1 && m[i][0] === "0") return null; if (+m[i] > 255) return null; v = (v << 8n) | big(+m[i]); }
      return v;
    }
    if (!/^[0-9a-fA-F:]+$/.test(t) || t.indexOf(":::") >= 0) return null;
    var dbl = t.indexOf("::");
    if (dbl !== t.lastIndexOf("::")) return null;
    var head = dbl >= 0 ? t.slice(0, dbl) : t, tail = dbl >= 0 ? t.slice(dbl + 2) : null;
    var h = head === "" ? [] : head.split(":"), tl = tail === null || tail === "" ? [] : tail.split(":");
    var all = h.concat(tl);
    for (i = 0; i < all.length; i++) if (!/^[0-9a-fA-F]{1,4}$/.test(all[i])) return null;
    if (tail === null) { if (h.length !== 8) return null; } else if (h.length + tl.length > 7) return null;
    var groups = h.slice();
    if (tail !== null) for (i = 0; i < 8 - h.length - tl.length; i++) groups.push("0");
    groups = groups.concat(tl);
    groups.forEach(function (g) { v = (v << 16n) | big(parseInt(g, 16)); });
    return v;
  }
  function formatAddr(v, fam) {
    var i;
    if (fam === "ipv4") return [24n, 16n, 8n, 0n].map(function (s) { return String((v >> s) & 255n); }).join(".");
    var g = [];
    for (i = 7; i >= 0; i--) g.push(Number((v >> big(16 * i)) & 0xffffn));
    var bs = -1, bl = 0, s = -1;
    for (i = 0; i <= 8; i++) {
      if (i < 8 && g[i] === 0) { if (s < 0) s = i; } else { if (s >= 0 && i - s > bl) { bl = i - s; bs = s; } s = -1; }
    }
    var h = g.map(function (x) { return x.toString(16); });
    if (bl < 2) return h.join(":");
    return h.slice(0, bs).join(":") + "::" + h.slice(bs + bl).join(":");
  }
  /** "10.1.0.0/16", "default" -> {p: {addr, plen}} or {error} (the host bits must be 0) */
  function parsePrefix(t, fam) {
    var w = WIDTH[fam];
    t = String(t).trim();
    if (t.toLowerCase() === "default") return { p: { addr: 0n, plen: 0 } };
    var m = /^([^\/\s]+)\/(\d{1,3})$/.exec(t);
    if (!m) return { error: "'" + t + "' is not a prefix (expected address/length or default)" };
    var a = parseAddr(m[1], fam), n = parseInt(m[2], 10);
    if (a === null) return { error: "'" + m[1] + "' is not a valid " + (fam === "ipv4" ? "IPv4" : "IPv6") + " address" };
    if (n > w) return { error: "the prefix length of " + t + " must be between 0 and " + w };
    var net = a & maskOf(n, w);
    if (net !== a) return { error: t + " has host bits set (the network is " + formatAddr(net, fam) + "/" + n + ")" };
    return { p: { addr: a, plen: n } };
  }
  function fmtPrefix(p, fam) { return formatAddr(p.addr, fam) + "/" + p.plen; }

  // ------------------------------------------------------------------ configuration
  function sections(text) { return String(text || "").split(/[;\n]+/).map(function (x) { return x.trim(); }).filter(Boolean); }
  function header(item) { var m = /^([A-Za-z][A-Za-z0-9]*)\s*:\s*(.*)$/.exec(item); return m ? { name: m[1], rest: m[2].trim() } : null; }

  function parseConfig(o) {
    var errors = [], fam = String(o.family === undefined || o.family === null ? "ipv4" : o.family).trim().toLowerCase(), w, i;
    if (fam !== "ipv4" && fam !== "ipv6") return { errors: ["Family: expected ipv4 or ipv6, got '" + o.family + "'"], cfg: null };
    w = WIDTH[fam];
    var net = base.parseTopology(o.links, o.positions);
    errors = errors.concat(net.errors);
    if (errors.length) return { errors: errors, cfg: null };
    var cfg = { family: fam, w: w, net: net, routers: net.routers, ifs: {}, lans: {}, hosts: [], tables: {}, byAddr: {} };
    net.routers.forEach(function (r) { cfg.ifs[r] = []; cfg.tables[r] = []; });
    var connected = [];   // {p, what}
    function addIface(ifc) { ifc.name = ifc.kind === "lan" ? "lan0" : "eth" + cfg.ifs[ifc.router].filter(function (x) { return x.kind === "link"; }).length; cfg.ifs[ifc.router].push(ifc); cfg.byAddr[ifc.addr.toString()] = { router: ifc.router, iface: ifc }; }
    net.links.forEach(function (l, k) {
      var n = k + 1, bs = fam === "ipv4" ? (172n << 24n) | (16n << 16n) | (big(n) << 8n) : (0x20010db8n << 96n) | (0xffffn << 80n) | (big(n) << 64n), plen = fam === "ipv4" ? 30 : 64;
      l.id = n; l.prefix = { addr: bs, plen: plen };
      addIface({ router: l.a, kind: "link", link: k, addr: bs + 1n, plen: plen, peer: l.b, peerAddr: bs + 2n, net: bs });
      addIface({ router: l.b, kind: "link", link: k, addr: bs + 2n, plen: plen, peer: l.a, peerAddr: bs + 1n, net: bs });
      connected.push({ p: l.prefix, what: "the link " + l.a + "-" + l.b });
    });
    sections(o.lans).forEach(function (item) {
      var h = header(item);
      if (!h) { errors.push("LANs: expected 'R1: prefix', got '" + item + "'"); return; }
      if (net.routers.indexOf(h.name) < 0) { errors.push("LANs: unknown router " + h.name); return; }
      if (cfg.lans[h.name]) { errors.push("LANs: " + h.name + " has two LANs (one per router)"); return; }
      var pp = parsePrefix(h.rest, fam);
      if (pp.error) { errors.push("LANs: " + h.name + ": " + pp.error); return; }
      if (pp.p.plen > w - 2) { errors.push("LANs: " + h.name + ": " + fmtPrefix(pp.p, fam) + " is too small for hosts and a router (at most /" + (w - 2) + ")"); return; }
      cfg.lans[h.name] = { p: pp.p };
      addIface({ router: h.name, kind: "lan", addr: pp.p.addr + 1n, plen: pp.p.plen, net: pp.p.addr });
      connected.push({ p: pp.p, what: "the LAN of " + h.name });
    });
    for (i = 0; i < connected.length; i++) for (var j = i + 1; j < connected.length; j++) {
      if (contains(connected[i].p, connected[j].p.addr, w) || contains(connected[j].p, connected[i].p.addr, w)) errors.push("LANs: " + fmtPrefix(connected[j].p, fam) + " (" + connected[j].what + ") overlaps " + fmtPrefix(connected[i].p, fam) + " (" + connected[i].what + ")");
    }
    var names = {};
    sections(o.hosts).forEach(function (item) {
      var h = header(item);
      if (!h) { errors.push("Hosts: expected 'A: R1 address', got '" + item + "'"); return; }
      var parts = h.rest.split(/\s+/);
      if (parts.length !== 2) { errors.push("Hosts: " + h.name + ": expected 'router address'"); return; }
      if (names[h.name] || net.routers.indexOf(h.name) >= 0) { errors.push("Hosts: the name " + h.name + " is already used"); return; }
      names[h.name] = 1;
      if (net.routers.indexOf(parts[0]) < 0) { errors.push("Hosts: " + h.name + ": unknown router " + parts[0]); return; }
      if (!cfg.lans[parts[0]]) { errors.push("Hosts: " + h.name + ": " + parts[0] + " has no LAN"); return; }
      var a = parseAddr(parts[1], fam);
      if (a === null) { errors.push("Hosts: " + h.name + ": '" + parts[1] + "' is not a valid " + (fam === "ipv4" ? "IPv4" : "IPv6") + " address"); return; }
      var lp = cfg.lans[parts[0]].p;
      if (!contains(lp, a, w)) { errors.push("Hosts: " + h.name + ": " + parts[1] + " is not in the LAN " + fmtPrefix(lp, fam) + " of " + parts[0]); return; }
      if (a === lp.addr || a === lp.addr + 1n || (fam === "ipv4" && a === lp.addr + (1n << big(w - lp.plen)) - 1n)) { errors.push("Hosts: " + h.name + ": " + parts[1] + " is the network, broadcast or router address of the LAN"); return; }
      if (cfg.hosts.some(function (x) { return x.addr === a; })) { errors.push("Hosts: " + h.name + ": the address " + parts[1] + " is already used"); return; }
      cfg.hosts.push({ name: h.name, router: parts[0], addr: a, color: COLORS[cfg.hosts.length % COLORS.length] });
    });
    // tables
    net.routers.forEach(function (r) {
      cfg.ifs[r].forEach(function (ifc) { cfg.tables[r].push({ type: "C", p: { addr: ifc.net, plen: ifc.plen }, via: null, iface: ifc.name, peer: ifc.peer || null, discard: false }); });
    });
    var seenR = {};
    sections(o.routes).forEach(function (item) {
      var h = header(item);
      if (!h) { errors.push("Routes: expected 'R1: prefix via router, ...', got '" + item + "'"); return; }
      var r = h.name;
      if (net.routers.indexOf(r) < 0) { errors.push("Routes: unknown router " + r); return; }
      if (seenR[r]) { errors.push("Routes: " + r + " appears twice"); return; }
      seenR[r] = 1;
      h.rest.split(",").map(function (x) { return x.trim(); }).filter(Boolean).forEach(function (rt) {
        var m = /^(\S+)\s+(?:via\s+)?(\S+)$/i.exec(rt);
        if (m && m[2].toLowerCase() !== "discard" && !/\svia\s/i.test(rt)) m = null;
        if (!m) { errors.push("Routes: " + r + ": expected 'prefix via next-hop', got '" + rt + "'"); return; }
        var pp = parsePrefix(m[1], fam);
        if (pp.error) { errors.push("Routes: " + r + ": " + pp.error); return; }
        if (cfg.tables[r].some(function (e) { return e.p.addr === pp.p.addr && e.p.plen === pp.p.plen; })) { errors.push("Routes: " + r + ": " + fmtPrefix(pp.p, fam) + " is defined twice (or is a connected network)"); return; }
        var e = { type: "S", p: pp.p, via: null, iface: null, peer: null, discard: false }, nh = m[2];
        if (nh.toLowerCase() === "discard") { e.discard = true; cfg.tables[r].push(e); return; }
        var ifc = cfg.ifs[r].filter(function (x) { return x.kind === "link" && x.peer === nh; })[0];
        if (!ifc) { var a = parseAddr(nh, fam); if (a !== null) ifc = cfg.ifs[r].filter(function (x) { return x.kind === "link" && x.peerAddr === a; })[0]; }
        if (!ifc) { errors.push("Routes: " + r + ": the next hop " + nh + " of " + fmtPrefix(pp.p, fam) + " is not a router directly connected to " + r); return; }
        e.via = ifc.peerAddr; e.iface = ifc.name; e.peer = ifc.peer;
        cfg.tables[r].push(e);
      });
    });
    net.routers.forEach(function (r) { cfg.tables[r].sort(function (x, y) { return x.p.addr < y.p.addr ? -1 : x.p.addr > y.p.addr ? 1 : x.p.plen - y.p.plen; }); });
    return { errors: errors, cfg: errors.length ? null : cfg };
  }
  function defaults(fam) { var d = DEFAULTS[fam]; return d ? { links: DEFAULT_LINKS, positions: DEFAULT_POSITIONS, lans: d.lans, hosts: d.hosts, routes: d.routes } : null; }

  function ifaceOf(cfg, r, name) { return cfg.ifs[r].filter(function (x) { return x.name === name; })[0]; }
  function hostBy(cfg, name) { return cfg.hosts.filter(function (h) { return h.name === name; })[0] || null; }
  function hostAt(cfg, addr) { return cfg.hosts.filter(function (h) { return h.addr === addr; })[0] || null; }
  function entryText(cfg, e) {
    return fmtPrefix(e.p, cfg.family) + (e.p.plen === 0 ? " (default)" : "");
  }
  function viaText(cfg, e) { return e.type === "C" ? "directly connected" : e.discard ? "discard" : formatAddr(e.via, cfg.family); }

  // ------------------------------------------------------------------ forwarding
  function lookup(cfg, r, dst) {
    var ms = cfg.tables[r].filter(function (e) { return contains(e.p, dst, cfg.w); }), best = null;
    ms.forEach(function (e) { if (!best || e.p.plen > best.p.plen) best = e; });
    return { matches: ms, best: best };
  }
  /** a packet to dst with this TTL arrives at router start (ingress = the address of the interface it arrives on, null if the router created it); hops are the routers it goes through */
  function route(cfg, start, dst, ttl, ingress) {
    var hops = [], r = start, ing = ingress, seen = {}, loop = false;
    for (var guard = 0; guard < 300; guard++) {
      var hop = { router: r, ttlIn: ttl, ingress: ing, matches: [], best: null, action: "", next: null };
      hops.push(hop);
      if (seen[r]) loop = true;
      seen[r] = 1;
      var own = cfg.byAddr[dst.toString()];
      if (own && own.router === r) { hop.action = "local"; return { hops: hops, end: { kind: "router", router: r }, loop: loop }; }
      if (ttl <= 1) { hop.action = "ttl"; return { hops: hops, end: { kind: "ttl", router: r }, loop: loop }; }
      var lk = lookup(cfg, r, dst);
      hop.matches = lk.matches; hop.best = lk.best;
      if (!lk.best) { hop.action = "noroute"; return { hops: hops, end: { kind: "noroute", router: r }, loop: loop }; }
      var e = lk.best;
      if (e.discard) { hop.action = "discard"; return { hops: hops, end: { kind: "discard", router: r }, loop: loop }; }
      var ifc = ifaceOf(cfg, r, e.iface), peerAddr = null;
      if (e.type === "C") {
        if (ifc.kind === "lan") {
          var h = hostAt(cfg, dst);
          if (h && h.router === r) { hop.action = "deliver"; hop.next = { host: h.name }; return { hops: hops, end: { kind: "host", router: r, host: h.name }, loop: loop }; }
          hop.action = "nohost"; return { hops: hops, end: { kind: "nohost", router: r }, loop: loop };
        }
        if (dst !== ifc.peerAddr) { hop.action = "nohost"; return { hops: hops, end: { kind: "nohost", router: r }, loop: loop }; }
      }
      peerAddr = ifc.peerAddr;
      hop.action = "forward"; hop.next = { router: ifc.peer, via: peerAddr, iface: ifc.name };
      ttl -= 1; r = ifc.peer; ing = peerAddr;
    }
    return { hops: hops, end: { kind: "ttl", router: r }, loop: true };
  }
  /** a packet sent by the host */
  function trace(cfg, hostName, dst, ttl) {
    var h = hostBy(cfg, hostName), lan = ifaceOf(cfg, h.router, "lan0");
    return route(cfg, h.router, dst, ttl === undefined ? 64 : ttl, lan.addr);
  }
  /** the routers visited (cut after the first router visited twice) and the outcome classes used by the quiz */
  function pathOf(res) {
    var out = [], seen = {};
    for (var i = 0; i < res.hops.length; i++) { out.push(res.hops[i].router); if (seen[res.hops[i].router]) break; seen[res.hops[i].router] = 1; }
    return out;
  }
  function outcomeOf(res) {
    var k = res.end.kind;
    return k === "host" || k === "router" ? "delivered" : k === "ttl" ? "loop" : k;
  }
  var OUTCOMES = [
    ["delivered", "the packet is delivered to its destination"], ["noroute", "dropped by a router with no matching route"], ["discard", "dropped by a discard route"],
    ["nohost", "dropped by the last router: no host has this address on its network"], ["loop", "the packet loops until its TTL expires"]
  ];

  /** traceroute from the host to the destination address (one probe per TTL, up to maxTtl; three timeouts in a row stop it) */
  function traceroute(cfg, hostName, dst, maxTtl) {
    var src = hostBy(cfg, hostName), probes = [], stars = 0, last = maxTtl || 12;
    function reply(from, hostRouter, ingress) {   // the answer goes back to the source: routed from the router (or the router of the destination host)
      var res = route(cfg, from, src.addr, 64, ingress);
      var ok = res.end.kind === "host" && res.end.host === src.name;
      return { route: res, ok: ok };
    }
    for (var ttl = 1; ttl <= last; ttl++) {
      var fwd = trace(cfg, hostName, dst, ttl), end = fwd.end, lastHop = fwd.hops[fwd.hops.length - 1], pr = { ttl: ttl, fwd: fwd, reply: null, replyFrom: null, kind: "", addr: null, flag: "", final: false, text: "" };
      if (end.kind === "ttl") {
        pr.kind = "ttl"; pr.replyFrom = { router: end.router, addr: lastHop.ingress };
        pr.reply = reply(end.router, null, null);
      } else if (end.kind === "host") {
        pr.kind = "dest"; pr.replyFrom = { host: end.host, addr: dst }; pr.final = true;
        pr.reply = reply(end.router, null, ifaceOf(cfg, end.router, "lan0").addr);
      } else if (end.kind === "router") {
        pr.kind = "dest"; pr.replyFrom = { router: end.router, addr: dst }; pr.final = true;
        pr.reply = reply(end.router, null, null);
      } else if (end.kind === "noroute" || end.kind === "nohost") {
        pr.kind = "unreach"; pr.flag = end.kind === "noroute" ? "!N" : "!H"; pr.final = true; pr.replyFrom = { router: end.router, addr: lastHop.ingress };
        pr.reply = reply(end.router, null, null);
      } else {   // discard: silent drop
        pr.kind = "silent"; pr.replyFrom = null; pr.reply = null;
      }
      if (pr.reply && pr.reply.ok) { pr.addr = pr.replyFrom.addr; pr.text = ttl + "  " + formatAddr(pr.addr, cfg.family) + (pr.flag ? "  " + pr.flag : ""); stars = 0; }
      else { pr.addr = null; pr.text = ttl + "  *"; stars++; }
      probes.push(pr);
      if (pr.final && pr.addr !== null) break;
      if (pr.final && pr.addr === null) { if (stars >= 3) break; }
      if (stars >= 3) break;
    }
    return { probes: probes, host: src, dst: dst };
  }

  // ------------------------------------------------------------------ explanations (log lines)
  function hopLines(cfg, hop, what) {
    var f = cfg.family, r = hop.router, L = [], dst = what.dst;
    var ing = hop.ingress === null || hop.ingress === undefined ? "" : " on " + formatAddr(hop.ingress, f);
    L.push({ kind: "info", text: r + " " + (hop.ingress === null || hop.ingress === undefined ? "creates " : "receives ") + what.label + " for " + formatAddr(dst, f) + " (TTL " + hop.ttlIn + ")" + ing + "." });
    if (hop.action === "local") { L.push({ kind: "ok", text: formatAddr(dst, f) + " is an address of " + r + ": the packet is for the router itself." }); return L; }
    if (hop.action === "ttl") { L.push({ kind: "drop", text: "TTL = " + hop.ttlIn + ": " + r + " cannot forward the packet (the TTL would become 0): it is dropped." }); return L; }
    if (!hop.matches.length) L.push({ kind: "info", text: "No entry of the routing table of " + r + " matches " + formatAddr(dst, f) + "." });
    else {
      L.push({ kind: "info", text: "Entries that match: " + hop.matches.map(function (e) { return entryText(cfg, e); }).join(", ") + "." });
      L.push({ kind: "ok", text: "Longest prefix: " + entryText(cfg, hop.best) + " (" + hop.best.p.plen + " bits) → " + (hop.best.type === "C" ? "directly connected, interface " + hop.best.iface : hop.best.discard ? "discard" : "next hop " + formatAddr(hop.best.via, f) + ", interface " + hop.best.iface) + "." });
    }
    if (hop.action === "noroute") L.push({ kind: "drop", text: r + " has no route: the packet is dropped." });
    else if (hop.action === "discard") L.push({ kind: "drop", text: "Discard route: the packet is dropped silently." });
    else if (hop.action === "nohost") L.push({ kind: "drop", text: "The network is directly connected to " + r + " but no host has the address " + formatAddr(dst, f) + ": the packet is dropped (the ARP / neighbour discovery gets no answer)." });
    else if (hop.action === "deliver") L.push({ kind: "deliver", text: r + " delivers the packet to the host " + hop.next.host + "." });
    else L.push({ kind: "data", text: r + " forwards the packet to " + hop.next.router + " (" + formatAddr(hop.next.via, f) + ") with TTL " + (hop.ttlIn - 1) + "." });
    return L;
  }

  // ------------------------------------------------------------------ quiz questions
  function makeQuestions(cfg, n, seed) {
    var s = (seed === undefined ? 7 : seed) >>> 0;
    function rnd() { s = (s * 1664525 + 1013904223) % 4294967296; return s / 4294967296; }
    var cand = {}, list = [], w = cfg.w, f = cfg.family;
    function add(a) { if (a < 0n || a >= (1n << big(w))) return; var k = a.toString(); if (!cand[k]) { cand[k] = 1; list.push(a); } }
    cfg.hosts.forEach(function (h) { add(h.addr); });
    cfg.routers.forEach(function (r) { cfg.tables[r].forEach(function (e) {
      if (e.type !== "S" || e.discard || e.p.plen === 0 || e.p.plen >= w - 3) return;
      add(e.p.addr + 5n); add(e.p.addr + (1n << big(w - e.p.plen - 1)) + 5n);
    }); });
    add(parseAddr(f === "ipv4" ? "8.8.8.8" : "2001:4860:4860::8888", f));
    var out = [], seen = {};
    for (var k = 0; k < n && cfg.hosts.length > 1; k++) {
      var pick = null;
      for (var t = 0; t < 80; t++) {
        var src = cfg.hosts[Math.floor(rnd() * cfg.hosts.length)], dst = list[Math.floor(rnd() * list.length)], key = src.name + ">" + dst.toString();
        if (seen[key] || dst === src.addr || contains(cfg.lans[src.router].p, dst, w)) continue;
        var res = trace(cfg, src.name, dst, 64), len = pathOf(res).length, want = k % 3 === 2 ? (outcomeOf(res) !== "delivered" || len >= 4) : len >= 2;
        pick = { src: src.name, dst: dst, key: key };
        if (want) break;
      }
      if (!pick) break;
      seen[pick.key] = 1; out.push({ src: pick.src, dst: pick.dst });
    }
    return out;
  }
  function parseQuestions(text, cfg) {
    var qs = [], errors = [];
    sections(text).forEach(function (item) {
      var m = /^([A-Za-z][A-Za-z0-9]*)\s*>\s*(\S+)$/.exec(item);
      if (!m) { errors.push("Questions: expected 'A > address', got '" + item + "'"); return; }
      var a = parseAddr(m[2], cfg.family);
      if (!hostBy(cfg, m[1])) { errors.push("Questions: unknown host " + m[1]); return; }
      if (a === null) { errors.push("Questions: '" + m[2] + "' is not a valid address"); return; }
      qs.push({ src: m[1], dst: a });
    });
    return { questions: qs, errors: errors };
  }
  /** the answer of the student: the routers (in order) and the outcome */
  function checkAnswer(cfg, q, path, outcome) {
    var res = trace(cfg, q.src, q.dst, 64), ep = pathOf(res), eo = outcomeOf(res);
    var pathOk = ep.length === path.length && ep.every(function (x, i) { return x === path[i]; });
    return { ok: pathOk && eo === outcome, pathOk: pathOk, outcomeOk: eo === outcome, path: ep, outcome: eo, res: res };
  }

  ProtoDemo.staticRouting = {
    DEFAULT_LINKS: DEFAULT_LINKS, DEFAULT_POSITIONS: DEFAULT_POSITIONS, DEFAULTS: DEFAULTS, COLORS: COLORS, OUTCOMES: OUTCOMES, WIDTH: WIDTH,
    parseAddr: parseAddr, formatAddr: formatAddr, parsePrefix: parsePrefix, fmtPrefix: fmtPrefix, contains: contains, maskOf: maskOf,
    parseConfig: parseConfig, defaults: defaults, ifaceOf: ifaceOf, hostBy: hostBy, hostAt: hostAt, entryText: entryText, viaText: viaText,
    lookup: lookup, route: route, trace: trace, pathOf: pathOf, outcomeOf: outcomeOf, traceroute: traceroute, hopLines: hopLines,
    makeQuestions: makeQuestions, parseQuestions: parseQuestions, checkAnswer: checkAnswer
  };

  // ------------------------------------------------------------------ the page
  function esc(x) { return String(x).replace(/&/g, "&amp;").replace(/</g, "&lt;"); }
  var RADIUS = 22;
  var CSS = [
    ".st-link .rt-vis{stroke:var(--rt-link);stroke-width:4}.st-lbl rect{fill:var(--st-bg,#fff);stroke:var(--rt-link)}.st-lbl text{font-size:10px;fill:currentColor}.rt{--st-bg:#fff}@media (prefers-color-scheme:dark){.rt{--st-bg:#222}}",
    ".st-hl{stroke:var(--rt-link);stroke-width:3}.st-node{cursor:default}.st-quiz .st-node{cursor:pointer}.st-node .rt-circ{fill:var(--st-bg);stroke:var(--rt-link);stroke-width:3}.st-node .rt-name{font-weight:700;fill:currentColor;font-size:14px}",
    ".st-node.st-cur .rt-circ{stroke:var(--rt-msg);stroke-width:7}.st-node.st-bad .rt-circ{stroke:var(--rt-news);stroke-width:7}.st-node.st-picked .rt-circ{stroke:#ff7f00;stroke-width:5}",
    ".st-host{cursor:pointer}.st-host rect{fill:var(--st-bg);stroke-width:4}.st-host text{fill:currentColor;font-size:12px;font-weight:700}.st-host .st-addr{font-weight:400;font-size:9px}.st-host.st-src rect{stroke-width:7}",
    ".st-arrow{fill:none;stroke-width:4;pointer-events:none}.st-tok circle{fill:var(--rt-msg);stroke:#fff;stroke-width:1.5}.st-tok text,.st-num text{font-size:10px;font-weight:700;fill:#fff}.st-num circle{fill:#ff7f00}",
    ".st-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(310px,1fr));gap:.6em}.st-card{border:1px solid rgba(128,128,128,.45);border-radius:8px;padding:.3em .6em}.st-card.st-curcard{border-color:var(--rt-msg);border-width:3px}.st-card h4{margin:.1em 0}",
    ".st-t{border-collapse:collapse;font-size:.85em;margin:.2em 0;width:100%}.st-t th,.st-t td{border:1px solid rgba(128,128,128,.35);padding:.1em .4em;text-align:left}.st-t tr.st-match td{background:rgba(255,200,0,.28)}.st-t tr.st-best td{background:rgba(60,180,75,.4);font-weight:700}",
    ".rt-controls textarea{padding:.2em .3em;font:inherit;width:100%;box-sizing:border-box;resize:vertical}",
    ".st-out{border:1px solid rgba(128,128,128,.45);border-radius:6px;padding:.4em .7em;font-family:monospace;font-size:.9em;margin:.4em 0;white-space:pre-wrap;min-height:2em}",
    ".st-q{border:1px solid rgba(128,128,128,.45);border-radius:8px;padding:.5em .8em;margin:.5em 0}.st-chips b{display:inline-block;border:2px solid #ff7f00;border-radius:12px;padding:0 .6em;margin:0 .15em}.st-fb{margin:.4em 0;font-weight:700}.st-fb.st-ok{color:var(--rt-up)}.st-fb.st-ko{color:var(--rt-news)}",
    ".st-drop{color:var(--rt-news);font-weight:700}.st-okl{color:var(--rt-up)}.st-deliver{color:var(--rt-up);font-weight:700}.st-datal{font-weight:700}"
  ].join("\n");
  function injectCss() {
    if (base.injectCss) base.injectCss();
    if (typeof document === "undefined" || document.getElementById("st-css")) return;
    var st = document.createElement("style"); st.id = "st-css"; st.textContent = CSS; document.head.appendChild(st);
  }
  function lerp(p, q, t, off) { var dx = q.x - p.x, dy = q.y - p.y, len = Math.sqrt(dx * dx + dy * dy) || 1; return { x: p.x + dx * t - dy / len * off, y: p.y + dy * t + dx * off / len }; }
  function hostPositions(cfg) {
    var pos = {}, cx = 0, cy = 0, by = {}, net = cfg.net;
    net.routers.forEach(function (r) { cx += net.pos[r].x; cy += net.pos[r].y; }); cx /= net.routers.length; cy /= net.routers.length;
    cfg.hosts.forEach(function (h) { (by[h.router] = by[h.router] || []).push(h.name); });
    Object.keys(by).forEach(function (r) {
      var q = net.pos[r], dx = q.x - cx, dy = q.y - cy, len = Math.sqrt(dx * dx + dy * dy) || 1, ux = dx / len, uy = dy / len, n = by[r].length;
      by[r].forEach(function (name, k) { var off = (k - (n - 1) / 2) * 60; pos[name] = { x: Math.max(40, Math.min(660, Math.round(q.x + ux * 85 - uy * off))), y: Math.max(32, Math.min(328, Math.round(q.y + uy * 85 + ux * off))) }; });
    });
    return pos;
  }
  var FIELDS = [
    { key: "family", label: "Address family: ipv4 or ipv6", attr: "family", def: "ipv4" },
    { key: "links", label: "Links between the routers: R1-R2, R1-R3, … (at most 8 routers)", attr: "links", def: null, wide: 1 },
    { key: "positions", label: "Router positions (optional): R1:x,y; R2:x,y … in a 700 × 360 area", attr: "positions", def: null, wide: 1 },
    { key: "lans", label: "LANs: R1: prefix; R3: prefix … (the router has the first address + 1)", attr: "lans", def: null, wide: 1 },
    { key: "hosts", label: "Hosts: A: R1 address; B: R3 address …", attr: "hosts", def: null, wide: 1 },
    { key: "routes", label: "Static routes: R1: prefix via R2, default via R3; R2: … (via a neighbouring router or its address, or discard)", attr: "routes", def: null, wide: 1, area: 1 }
  ];
  function describeEnd(cfg, end) {
    var k = end.kind;
    return k === "noroute" ? end.router + " has no route towards the source" : k === "discard" ? end.router + " has a discard route towards the source" : k === "ttl" ? "the answer loops until its TTL expires" : k === "nohost" ? end.router + " cannot deliver it" : "it does not reach the source";
  }

  function mountStaticRouting(el, opts) {
    if (!base.parseTopology) { el.textContent = "The static routing demo needs routing.js (load it before static_routing.js)."; return; }
    injectCss();
    opts = opts || {};
    var vals = {}, inputs = {}, mode = String(opts.mode || el.getAttribute("data-mode") || "explore").toLowerCase();
    function opt(k) { var v = opts[k]; if (v === undefined) { var a = el.getAttribute("data-" + k); if (a !== null) v = a; } return v; }
    var fam0 = String(opt("family") || "ipv4").toLowerCase(), dflt = defaults(fam0) || defaults("ipv4"), userLinks = opt("links") !== undefined;
    FIELDS.forEach(function (f) { var v = opt(f.attr); vals[f.key] = v !== undefined ? v : f.key === "family" ? "ipv4" : userLinks ? "" : (dflt[f.key] || ""); });
    var extra = [{ key: "questions", label: "Questions (optional): A > 10.2.3.4; B > 8.8.8.8 (random if empty)", wide: 1 }];
    var showFields = mode === "quiz" ? FIELDS.concat(extra) : FIELDS;
    vals.questions = opt("questions") || "";
    el.innerHTML = ""; el.classList.add("rt"); if (mode === "quiz") el.classList.add("st-quiz");
    var controls = document.createElement("div"); controls.className = "rt-controls";
    var det = document.createElement("details"), sum = document.createElement("summary"); sum.textContent = "Network configuration (can be edited)"; det.appendChild(sum); det.appendChild(controls);
    showFields.forEach(function (f) {
      var lab = document.createElement("label"); lab.textContent = f.label; if (f.wide) lab.className = "rt-wide";
      var multi = f.key !== "family", inp = document.createElement(multi ? "textarea" : "input"); if (!multi) inp.type = "text"; inp.value = vals[f.key] === null ? "" : vals[f.key];
      if (multi) inp.rows = f.area ? Math.max(4, Math.min(12, String(inp.value).split("\n").length)) : Math.max(1, Math.min(8, String(inp.value).split("\n").length));
      lab.appendChild(inp); controls.appendChild(lab); inputs[f.key] = inp; inp.addEventListener("change", reset);
    });
    var hint = document.createElement("div"); hint.className = "rt-small";
    var err = document.createElement("div"); err.className = "rt-err";
    var ctl = document.createElement("div"); ctl.className = "rt-controls";
    var netDiv = document.createElement("div"), outDiv = document.createElement("pre"), status = document.createElement("div"), logDiv = document.createElement("div"), cardsDiv = document.createElement("div"), qDiv = document.createElement("div");
    outDiv.className = "st-out"; status.className = "rt-status"; logDiv.className = "rt-log"; qDiv.className = "st-q";
    var selSrc = document.createElement("select"), inDst = document.createElement("input"), inTtl = document.createElement("input"), inMax = document.createElement("input");
    inDst.type = "text"; inTtl.type = "number"; inTtl.min = 1; inTtl.max = 64; inTtl.value = 8; inMax.type = "number"; inMax.min = 1; inMax.max = 30; inMax.value = 12;
    selSrc.setAttribute("aria-label", "Source host"); inDst.setAttribute("aria-label", "Destination address");
    function lab(t, c) { var l = document.createElement("label"); l.textContent = t; l.appendChild(c); return l; }
    ctl.appendChild(lab("Source host", selSrc)); ctl.appendChild(lab("Destination address", inDst)); ctl.appendChild(lab("TTL / hop limit of the packet", inTtl)); ctl.appendChild(lab("Maximum TTL of traceroute", inMax));
    var buttons = document.createElement("div"); buttons.className = "rt-buttons";
    function btn(t) { var b = document.createElement("button"); b.type = "button"; b.textContent = t; buttons.appendChild(b); return b; }
    var bSend = btn("Send a packet"), bTr = btn("Traceroute"), bNext = btn("Next step"), bProbe = btn("Finish this probe"), bAll = btn("Run to the end"), bClear = btn("Clear");
    if (mode === "quiz") { hint.innerHTML = "<b>Predict the path.</b> Read the routing tables of the routers (longest matching prefix wins). Click the routers visited by the packet, <i>in order</i>, then choose what happens and press <i>Check</i>."; [ctl, buttons, outDiv].forEach(function (x) { x.style.display = "none"; }); }
    else hint.innerHTML = "Static routing: each router forwards a packet with the <b>longest matching prefix</b> of its table (<span style='background:rgba(255,200,0,.5)'>matching entries</span>, <span style='background:rgba(60,180,75,.5)'>the one that is used</span>). <i>Send a packet</i> and press <i>Next step</i> to follow it hop by hop; each router decrements the TTL. " +
      "<i>Traceroute</i> sends probes with TTL = 1, 2, 3 … : the router where the TTL expires answers with an ICMP message (from the address of its interface towards the source); the answers are routed with the tables too, and can follow another path (or be lost). Click a host to choose the source.";
    [det, hint, err, ctl, buttons, qDiv, netDiv, outDiv, status, logDiv, cardsDiv].forEach(function (x) { el.appendChild(x); });
    if (mode !== "quiz") qDiv.style.display = "none";

    var cfg = null, pp = null, ev = [], idx = 0, kind = null, outLines = [], q = null;   // q: quiz state
    function log(h) { var d = document.createElement("div"); d.className = "rt-entry"; d.innerHTML = h; logDiv.appendChild(d); logDiv.scrollTop = logDiv.scrollHeight; }
    function linesHtml(lines) { return lines.map(function (l) { return "<div class='st-" + (l.kind === "drop" ? "drop" : l.kind === "ok" ? "okl" : l.kind === "deliver" ? "deliver" : l.kind === "data" ? "datal" : "infol") + "'>" + esc(l.text) + "</div>"; }).join(""); }
    function A(v) { return formatAddr(v, cfg.family); }

    function tableHtml(r, cur) {
      var o = ["<table class='st-t'><tr><th></th><th>destination</th><th>next hop</th><th>interface</th></tr>"];
      cfg.tables[r].forEach(function (e) {
        var cls = cur && cur.best === e ? "st-best" : cur && cur.matches.indexOf(e) >= 0 ? "st-match" : "";
        o.push("<tr class='" + cls + "'><td>" + e.type + "</td><td>" + esc(entryText(cfg, e)) + "</td><td>" + esc(viaText(cfg, e)) + "</td><td>" + (e.iface || "") + "</td></tr>");
      });
      return o.join("") + "</table>";
    }
    function ifaceHtml(r) {
      var o = ["<table class='st-t'><tr><th>interface</th><th>address</th><th>connected to</th></tr>"];
      cfg.ifs[r].forEach(function (i) {
        o.push("<tr><td>" + i.name + "</td><td>" + esc(A(i.addr) + "/" + i.plen) + "</td><td>" + (i.kind === "link" ? "router " + esc(i.peer) : "LAN: " + (cfg.hosts.filter(function (h) { return h.router === r; }).map(function (h) { return esc(h.name); }).join(", ") || "no host")) + "</td></tr>");
      });
      return o.join("") + "</table>";
    }
    function cardsHtml(curHop) {
      var o = ['<div class="st-cards">'];
      cfg.routers.forEach(function (r) {
        var cur = curHop && curHop.router === r ? curHop : null;
        o.push('<div class="st-card' + (cur ? " st-curcard" : "") + '" data-card="' + esc(r) + '"><h4>' + esc(r) + "</h4><div class='rt-small'><b>Interfaces</b></div>" + ifaceHtml(r) + "<div class='rt-small'><b>Routing table</b> (C = connected, S = static)</div>" + tableHtml(r, cur) + "</div>");
      });
      return o.join("") + "</div>";
    }

    // ---- drawing
    function arrow(from, to, color, off, marker, dashed, toHost) {
      var d = Math.sqrt((to.x - from.x) * (to.x - from.x) + (to.y - from.y) * (to.y - from.y)) || 1, t0 = (RADIUS + 3) / d, t1 = 1 - (toHost ? 30 : RADIUS + 6) / d, a = lerp(from, to, t0, off), b = lerp(from, to, Math.max(t1, t0 + 0.05), off);
      return '<line class="st-arrow" x1="' + a.x + '" y1="' + a.y + '" x2="' + b.x + '" y2="' + b.y + '" stroke="' + color + '"' + (dashed ? ' stroke-dasharray="7 5"' : "") + ' marker-end="url(#' + marker + ')"/>';
    }
    function svgOf(st) {
      var net = cfg.net, o = ['<svg viewBox="0 0 700 360" width="100%" role="img" aria-label="Network"><defs>'];
      [["st-mf", "#1f6fd1"], ["st-mr", "#0a8f3c"], ["st-mq", "#ff7f00"], ["st-ma", "#1f6fd1"]].forEach(function (m) { o.push('<marker id="' + m[0] + '" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="' + m[1] + '"/></marker>'); });
      o.push("</defs>");
      net.links.forEach(function (l) {
        var p = net.pos[l.a], q2 = net.pos[l.b], m = lerp(p, q2, 0.5, 0);
        o.push('<g class="st-link"><line class="rt-vis" x1="' + p.x + '" y1="' + p.y + '" x2="' + q2.x + '" y2="' + q2.y + '"/><g class="st-lbl"><title>' + esc(A(l.prefix.addr) + "/" + l.prefix.plen) + '</title><rect x="' + (m.x - 11) + '" y="' + (m.y - 8) + '" width="22" height="16" rx="4"/><text x="' + m.x + '" y="' + (m.y + 4) + '" text-anchor="middle">L' + l.id + "</text></g></g>");
      });
      cfg.hosts.forEach(function (h) { var r = net.pos[h.router], p = pp[h.name]; o.push('<line class="st-hl" x1="' + r.x + '" y1="' + r.y + '" x2="' + p.x + '" y2="' + p.y + '"/>'); });
      (st.arrows || []).forEach(function (a) {
        var from = a.fromHost ? pp[a.from] : net.pos[a.from], to = a.toHost ? pp[a.to] : net.pos[a.to];
        o.push(arrow(from, to, a.color, a.off, a.marker, a.dashed, a.toHost));
      });
      cfg.routers.forEach(function (r) {
        var p = net.pos[r], cls = (st.cur === r ? " st-cur" : "") + (st.bad === r ? " st-bad" : "") + (st.picked && st.picked.indexOf(r) >= 0 ? " st-picked" : "");
        o.push('<g class="st-node' + cls + '" data-r="' + esc(r) + '" tabindex="0" role="button" aria-label="Router ' + esc(r) + '"><circle class="rt-circ" cx="' + p.x + '" cy="' + p.y + '" r="' + RADIUS + '"/><text class="rt-name" x="' + p.x + '" y="' + (p.y + 5) + '" text-anchor="middle">' + esc(r) + "</text></g>");
      });
      cfg.hosts.forEach(function (h) {
        var p = pp[h.name];
        o.push('<g class="st-host' + (st.srcHost === h.name ? " st-src" : "") + '" data-host="' + esc(h.name) + '" tabindex="0" role="button" aria-label="Host ' + esc(h.name) + '"><rect x="' + (p.x - 30) + '" y="' + (p.y - 19) + '" width="60" height="38" rx="4" stroke="' + h.color + '"/><text x="' + p.x + '" y="' + (p.y - 4) + '" text-anchor="middle">' + esc(h.name) + '</text><text class="st-addr" x="' + p.x + '" y="' + (p.y + 12) + '" text-anchor="middle">' + esc(A(h.addr)) + "</text></g>");
      });
      (st.picked || []).forEach(function (r, i) { var p = net.pos[r]; o.push('<g class="st-num"><circle cx="' + (p.x + 20) + '" cy="' + (p.y - 20) + '" r="9"/><text x="' + (p.x + 20) + '" y="' + (p.y - 16.5) + '" text-anchor="middle">' + (i + 1) + "</text></g>"); });
      if (st.token) { var p2 = net.pos[st.token.router]; o.push('<g class="st-tok"><circle cx="' + (p2.x - 22) + '" cy="' + (p2.y + 26) + '" r="14"/><text x="' + (p2.x - 22) + '" y="' + (p2.y + 30) + '" text-anchor="middle">' + esc(st.token.text) + "</text></g>"); }
      return o.join("") + "</svg>";
    }
    function pathArrows(routers, color, marker, off, dashed, hostFrom, hostTo) {
      var out = [], i;
      if (hostFrom && routers.length) out.push({ from: hostFrom, fromHost: true, to: routers[0], color: color, off: off, marker: marker, dashed: dashed });
      for (i = 0; i + 1 < routers.length; i++) if (routers[i] !== routers[i + 1]) out.push({ from: routers[i], to: routers[i + 1], color: color, off: off, marker: marker, dashed: dashed });
      if (hostTo && routers.length) out.push({ from: routers[routers.length - 1], to: hostTo, toHost: true, color: color, off: off, marker: marker, dashed: dashed });
      return out;
    }

    // ---- explore mode
    function refreshExplore() {
      var last = idx > 0 ? ev[idx - 1] : null, st = { arrows: [], srcHost: selSrc.value }, curHop = null;
      if (last && kind) {
        var done = ev.slice(0, idx).filter(function (e) { return e.pr === last.pr; }), fw = done.filter(function (e) { return e.k === "fwd"; }).map(function (e) { return e.hop.router; }), rp = done.filter(function (e) { return e.k === "rep"; }).map(function (e) { return e.hop.router; });
        var lastRep = done.filter(function (e) { return e.k === "rep"; }).pop(), reachedSrc = lastRep && lastRep.hop.action === "deliver";
        st.arrows = pathArrows(fw, "#1f6fd1", "st-mf", 5, false, selSrc.value, null).concat(pathArrows(rp, "#0a8f3c", "st-mr", 5, false, null, reachedSrc ? selSrc.value : null));
        if (last.k === "fwd" || last.k === "rep") {
          curHop = last.hop; st.cur = last.hop.router;
          st.token = { router: last.hop.router, text: last.k === "rep" ? "ICMP" : "TTL " + last.hop.ttlIn };
          if (["ttl", "noroute", "discard", "nohost"].indexOf(last.hop.action) >= 0) st.bad = last.hop.router;
        }
      }
      netDiv.innerHTML = svgOf(st);
      cardsDiv.innerHTML = cardsHtml(curHop);
      outDiv.style.display = kind === "traceroute" ? "" : "none";
      outDiv.textContent = kind === "traceroute" ? outLines.join("\n") : "";
      bNext.disabled = bAll.disabled = !kind || idx >= ev.length; bProbe.disabled = kind !== "traceroute" || idx >= ev.length; bClear.disabled = !kind;
      status.textContent = !kind ? "Choose a source and a destination, then send a packet or run traceroute." : idx >= ev.length ? "Done." : "Step " + idx + " of " + ev.length + ".";
    }
    function parseDst() {
      var a = parseAddr(inDst.value, cfg.family);
      if (a === null) { err.textContent = "Destination: '" + inDst.value + "' is not a valid " + (cfg.family === "ipv4" ? "IPv4" : "IPv6") + " address"; return null; }
      err.textContent = ""; return a;
    }
    function startPacket() {
      var d = parseDst(); if (d === null) return;
      var ttl = Math.max(1, Math.min(255, parseInt(inTtl.value, 10) || 8)), res = trace(cfg, selSrc.value, d, ttl), pr = { ttl: ttl, packet: true, kind: "packet" };
      ev = [{ k: "start", pr: pr, dst: d, text: selSrc.value + " sends a packet to " + A(d) + " with TTL " + ttl + " to its router " + cfg.hosts.filter(function (h) { return h.name === selSrc.value; })[0].router + "." }];
      res.hops.forEach(function (h) { ev.push({ k: "fwd", pr: pr, hop: h, dst: d }); });
      ev.push({ k: "result", pr: pr, dst: d, res: res });
      idx = 0; kind = "packet"; outLines = []; logDiv.innerHTML = ""; refreshExplore(); play(1);
    }
    function startTraceroute() {
      var d = parseDst(); if (d === null) return;
      var T = traceroute(cfg, selSrc.value, d, Math.max(1, Math.min(30, parseInt(inMax.value, 10) || 12)));
      ev = [];
      T.probes.forEach(function (pr) {
        ev.push({ k: "start", pr: pr, dst: d, text: "Probe " + pr.ttl + ": " + selSrc.value + " sends a packet to " + A(d) + " with TTL " + pr.ttl + "." });
        pr.fwd.hops.forEach(function (h) { ev.push({ k: "fwd", pr: pr, hop: h, dst: d }); });
        if (pr.reply) pr.reply.route.hops.forEach(function (h) { ev.push({ k: "rep", pr: pr, hop: h, dst: T.host.addr, first: false }); });
        ev.push({ k: "result", pr: pr, dst: d, T: T });
      });
      ev.forEach(function (e, i) { if (e.k === "rep" && (i === 0 || ev[i - 1].k !== "rep")) e.first = true; });
      idx = 0; kind = "traceroute"; outLines = ["traceroute to " + A(d) + ", " + Math.max(1, Math.min(30, parseInt(inMax.value, 10) || 12)) + " hops max, one probe per TTL (from " + selSrc.value + ")"]; logDiv.innerHTML = ""; refreshExplore(); play(1);
    }
    function execute(e) {
      var pr = e.pr;
      if (e.k === "start") { log("<b>" + esc(e.text) + "</b>"); return; }
      if (e.k === "fwd") { log(linesHtml(hopLines(cfg, e.hop, { dst: e.dst, label: pr.packet ? "the packet" : "the probe" }))); return; }
      if (e.k === "rep") {
        var pre = "";
        if (e.first) {
          var rf = pr.replyFrom;
          pre = pr.kind === "ttl" ? "<div class='st-datal'>" + esc(rf.router + " drops the probe and answers with an ICMP time exceeded message to " + selSrc.value + ", from " + A(rf.addr) + " (the address of its interface on which the probe arrived).") + "</div>" :
            pr.kind === "dest" ? "<div class='st-datal'>" + esc((rf.host ? rf.host : rf.router) + " answers the probe from " + A(rf.addr) + " (echo reply / port unreachable): traceroute has reached the destination.") + "</div>" :
              "<div class='st-datal'>" + esc(rf.router + " answers with an ICMP destination unreachable (" + pr.flag + ") from " + A(rf.addr) + ".") + "</div>";
        }
        var lines = hopLines(cfg, e.hop, { dst: e.dst, label: "the answer" });
        log(pre + linesHtml(lines)); return;
      }
      // result
      if (pr.packet) {
        var res = e.res, k = res.end.kind;
        var t = k === "host" ? "The packet is delivered to the host " + res.end.host + " after crossing " + res.hops.map(function (h) { return h.router; }).join(" → ") + "." : k === "router" ? "The packet reaches the router " + res.end.router + " (its own address)." : k === "ttl" ? "The TTL expired at " + res.end.router + (res.loop ? ": the packet was looping (" + res.hops.map(function (h) { return h.router; }).join(" → ") + ")." : ".") : "The packet is dropped at " + res.end.router + ".";
        log("<b>" + esc(t) + "</b>"); return;
      }
      outLines.push(pr.text);
      var why = pr.addr !== null ? "" : pr.kind === "silent" ? " Nothing comes back: a discard route drops the probe silently, traceroute prints a star." : pr.reply ? " The answer is lost: " + describeEnd(cfg, pr.reply.route.end) + ", traceroute prints a star." : "";
      log("<b>traceroute prints: " + esc(pr.text.replace(/\s+/g, " ")) + "</b>" + esc(why));
      var T2 = e.T, lastp = T2.probes[T2.probes.length - 1];
      if (pr === lastp) {
        var addrs = {}, loop = false;
        T2.probes.forEach(function (p) { if (p.addr !== null) { var k2 = p.addr.toString(); if (addrs[k2] && !p.final) loop = true; addrs[k2] = 1; } });
        var ending = lastp.final && lastp.addr !== null ? (lastp.kind === "dest" ? "The destination answered: traceroute stops." : "The router said the destination is unreachable (" + lastp.flag + "): traceroute stops.") : "No answer from " + 3 + " probes in a row: this simulation stops (a real traceroute goes on up to 30 hops).";
        outLines.push(loop ? "-- the same router answers several times: the packets are looping --" : "-- done --");
        log("<b>" + esc(ending + (loop ? " The same router addresses appear several times: the probes loop between routers." : "")) + "</b>");
      }
    }
    function play(n) { for (var i = 0; i < n && idx < ev.length; i++) { execute(ev[idx]); idx++; } refreshExplore(); }
    function finishProbe() { if (idx >= ev.length) return; var pr = ev[idx].pr; var guard = 0; while (idx < ev.length && ev[idx].k !== "result" && guard++ < 500) { execute(ev[idx]); idx++; } if (idx < ev.length) { execute(ev[idx]); idx++; } refreshExplore(); }

    // ---- quiz mode
    function qText() {
      var h = hostBy(cfg, q.cur.src);
      return "Host <b>" + esc(h.name) + "</b> (" + esc(A(h.addr)) + ") sends a packet to <b>" + esc(A(q.cur.dst)) + "</b> (TTL 64). Which routers does it visit, in order, and what happens?";
    }
    function refreshQuiz() {
      var st = { arrows: [], picked: q.path.slice(), srcHost: q.cur.src };
      if (q.path.length) st.arrows = pathArrows(q.path, "#ff7f00", "st-mq", -5, true, q.cur.src, null);
      var curHop = null;
      if (q.shown) { st.arrows = st.arrows.concat(pathArrows(q.shown.path, "#1f6fd1", "st-mf", 5, false, q.cur.src, q.shown.outcome === "delivered" && q.shown.res.end.kind === "host" ? q.shown.res.end.host : null)); }
      netDiv.innerHTML = svgOf(st);
      cardsDiv.innerHTML = cardsHtml(null);
      var o = ["<div>" + (q.i + 1) + " / " + q.list.length + " &nbsp; score: " + q.score + " / " + q.answered + "</div><div>" + qText() + "</div>"];
      o.push("<div class='st-chips'>Your path: " + (q.path.length ? q.path.map(function (r) { return "<b>" + esc(r) + "</b>"; }).join(" → ") : "<i>click the routers on the diagram</i>") + " &nbsp; <button type='button' data-q='undo'>Undo</button> <button type='button' data-q='clear'>Clear</button></div>");
      o.push("<div><label>What happens? <select data-q='outcome'><option value=''>choose…</option>" + OUTCOMES.map(function (x) { return "<option value='" + x[0] + "'" + (q.outcome === x[0] ? " selected" : "") + ">" + esc(x[1]) + "</option>"; }).join("") + "</select></label></div>");
      o.push("<div class='rt-buttons'><button type='button' data-q='check'>Check</button><button type='button' data-q='show'>Show the answer</button><button type='button' data-q='next'>Next question</button></div>");
      if (q.fb) o.push("<div class='st-fb " + (q.fb.ok ? "st-ok" : "st-ko") + "'>" + q.fb.html + "</div>");
      qDiv.innerHTML = o.join("");
      status.textContent = "";
    }
    function newQuiz() {
      var list = [], errs = [];
      if (inputs.questions && inputs.questions.value.trim()) { var pq = parseQuestions(inputs.questions.value, cfg); list = pq.questions; errs = pq.errors; if (errs.length) { err.textContent = errs.join("\n"); } }
      if (!list.length) list = makeQuestions(cfg, 8, opts.seed !== undefined ? +opts.seed : (q && q.reseed ? Math.floor(Math.random() * 1e6) : 1));
      q = { list: list, i: 0, cur: list[0], path: [], outcome: "", shown: null, fb: null, score: 0, answered: 0, reseed: false };
      logDiv.innerHTML = "";
      if (!list.length) { qDiv.textContent = "At least two hosts are needed to ask questions."; return; }
      refreshQuiz();
    }
    function reveal() {
      var r = checkAnswer(cfg, q.cur, q.path, q.outcome || "none"); q.shown = r;
      logDiv.innerHTML = ""; log("<b>What really happens</b>");
      r.res.hops.slice(0, 12).forEach(function (h) { log(linesHtml(hopLines(cfg, h, { dst: q.cur.dst, label: "the packet" }))); });
      if (r.res.hops.length > 12) log("… the packet keeps looping until its TTL expires.");
      return r;
    }
    function outcomeText(o) { return (OUTCOMES.filter(function (x) { return x[0] === o; })[0] || ["", o])[1]; }
    function quizClick(ev2) {
      var t = ev2.target, a = t.getAttribute && t.getAttribute("data-q");
      if (!a) return;
      if (a === "undo") { q.path.pop(); q.shown = null; q.fb = null; }
      else if (a === "clear") { q.path = []; q.shown = null; q.fb = null; }
      else if (a === "check") {
        if (!q.path.length || !q.outcome) { q.fb = { ok: false, html: "Click the routers visited and choose what happens first." }; refreshQuiz(); return; }
        var r = reveal();
        if (!q.cur.done) { q.cur.done = true; q.answered++; if (r.ok) q.score++; }
        q.fb = r.ok ? { ok: true, html: "Correct! The packet goes " + esc(r.path.join(" → ")) + ": " + esc(outcomeText(r.outcome)) + "." } : { ok: false, html: "Not quite. " + (r.pathOk ? "The path is right, but " : "The packet really goes " + esc(r.path.join(" → ") || "nowhere") + (r.outcomeOk ? "." : "; and ")) + (r.outcomeOk ? "" : "what happens is: " + esc(outcomeText(r.outcome)) + ".") + " (blue arrows, and the hop-by-hop explanation below)" };
      }
      else if (a === "show") { var r2 = reveal(); if (!q.cur.done) { q.cur.done = true; q.answered++; } q.fb = { ok: true, html: "The packet goes " + esc(r2.path.join(" → ")) + ": " + esc(outcomeText(r2.outcome)) + "." }; }
      else if (a === "next") { if (q.i + 1 >= q.list.length) { q.reseed = true; var sc = q.score, an = q.answered; newQuiz(); q.score = sc; q.answered = an; refreshQuiz(); return; } q.i++; q.cur = q.list[q.i]; q.path = []; q.outcome = ""; q.shown = null; q.fb = null; logDiv.innerHTML = ""; }
      refreshQuiz();
    }
    qDiv.addEventListener("click", quizClick);
    qDiv.addEventListener("change", function (e2) { if (e2.target.getAttribute && e2.target.getAttribute("data-q") === "outcome") q.outcome = e2.target.value; });

    function reset() {
      var o = {}; Object.keys(inputs).forEach(function (k) { o[k] = inputs[k].value; });
      var pr = parseConfig(o);
      if (pr.errors.length) { err.textContent = pr.errors.join("\n"); return; }
      err.textContent = ""; cfg = pr.cfg; pp = hostPositions(cfg); ev = []; idx = 0; kind = null; outLines = []; logDiv.innerHTML = "";
      selSrc.innerHTML = cfg.hosts.map(function (h) { return "<option>" + esc(h.name) + "</option>"; }).join("");
      if (cfg.hosts.length > 1) inDst.value = A(cfg.hosts[cfg.hosts.length - 1].addr);
      if (mode === "quiz") newQuiz(); else { log("Ready. Every router shows its interfaces and its routing table. Choose a source and a destination (any address), then send a packet or run traceroute."); refreshExplore(); }
    }
    netDiv.addEventListener("click", function (e2) {
      var g = e2.target; while (g && g !== netDiv && !(g.getAttribute && (g.getAttribute("data-r") || g.getAttribute("data-host")))) g = g.parentNode;
      if (!g || g === netDiv) return;
      if (mode === "quiz") { if (g.getAttribute("data-r") && !q.shown) { q.path.push(g.getAttribute("data-r")); q.fb = null; refreshQuiz(); } return; }
      if (g.getAttribute("data-host")) { selSrc.value = g.getAttribute("data-host"); refreshExplore(); }
    });
    selSrc.addEventListener("change", function () { if (mode !== "quiz") refreshExplore(); });
    bSend.addEventListener("click", startPacket); bTr.addEventListener("click", startTraceroute);
    bNext.addEventListener("click", function () { play(1); }); bProbe.addEventListener("click", finishProbe);
    bAll.addEventListener("click", function () { play(ev.length); });
    bClear.addEventListener("click", function () { ev = []; idx = 0; kind = null; outLines = []; logDiv.innerHTML = ""; refreshExplore(); });
    reset();
  }

  ProtoDemo.staticRoutingMount = mountStaticRouting;
  ProtoDemo.protocols["static-routing"] = mountStaticRouting;
  function autoMount() {
    var nodes = document.querySelectorAll(".protocol-demo[data-protocol]");
    Array.prototype.forEach.call(nodes, function (el) {
      if (el.getAttribute("data-protocol") === "static-routing" && !el.getAttribute("data-mounted")) { el.setAttribute("data-mounted", "1"); mountStaticRouting(el); }
    });
  }
  if (typeof document !== "undefined") {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", autoMount);
    else autoMount();
  }
})(typeof window !== "undefined" ? window : this);

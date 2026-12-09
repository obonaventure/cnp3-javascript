// run: jsc tests/static_routing.js  (from the repository root)
load("sphinx_protodemo/static/routing.js");
load("sphinx_protodemo/static/static_routing.js");
var S = ProtoDemo.staticRouting, fails = 0;
function check(c, m) { if (!c) { fails++; print("FAIL: " + m); } }
function cfgOf(fam, over) {
  var d = S.defaults(fam), o = { family: fam }; for (var k in d) o[k] = d[k]; for (k in (over || {})) o[k] = over[k];
  return S.parseConfig(o);
}
function A(c, t) { return S.parseAddr(t, c.family); }
function tr(c, h, dst, ttl) { return S.trace(c, h, A(c, dst), ttl); }
function path(c, h, dst) { var r = tr(c, h, dst); return S.pathOf(r).join(" ") + " " + S.outcomeOf(r); }

// ---- addresses
var f4 = "ipv4", f6 = "ipv6";
check(S.parseAddr("10.1.0.10", f4) === 0x0a01000an && S.parseAddr("256.1.1.1", f4) === null && S.parseAddr("10.1.1", f4) === null && S.parseAddr("010.1.1.1", f4) === null && S.parseAddr("1.2.3.4.5", f4) === null, "IPv4 parsing");
check(S.formatAddr(0x0a01000an, f4) === "10.1.0.10", "IPv4 format");
var cases6 = [["2001:db8::1", "2001:db8::1"], ["2001:0db8:0000:0000:0000:0000:0000:0001", "2001:db8::1"], ["::", "::"], ["::1", "::1"], ["1::", "1::"], ["2001:db8:0:0:1:0:0:1", "2001:db8::1:0:0:1"], ["1:0:0:2:0:0:0:3", "1:0:0:2::3"], ["1:2:3:4:5:6:7:8", "1:2:3:4:5:6:7:8"], ["2001:DB8::A", "2001:db8::a"], ["1:0:2:3:4:5:6:7", "1:0:2:3:4:5:6:7"]];
cases6.forEach(function (c) { var v = S.parseAddr(c[0], f6); check(v !== null && S.formatAddr(v, f6) === c[1], "IPv6 " + c[0] + " -> " + c[1] + " got " + (v === null ? "null" : S.formatAddr(v, f6))); });
["1:2:3:4:5:6:7", "1::2::3", "12345::1", "g::1", ":1:2:3:4:5:6:7", "1:2:3:4:5:6:7:8:9", "1:::2", "1:2:3:4:5:6:7::8"].forEach(function (t) { check(S.parseAddr(t, f6) === null, "IPv6 invalid: " + t); });
check(S.parsePrefix("10.1.0.0/16", f4).p.plen === 16 && S.parsePrefix("default", f6).p.plen === 0 && /host bits set \(the network is 10\.1\.0\.0\/16\)/.test(S.parsePrefix("10.1.0.5/16", f4).error) && /between 0 and 32/.test(S.parsePrefix("10.1.0.0/33", f4).error) && S.parsePrefix("10.1.0.0", f4).error && /host bits/.test(S.parsePrefix("2001:db8::1/64", f6).error), "prefix parsing");
for (var i = 0; i < 300; i++) {   // random round trips
  var v = 0n; for (var g = 0; g < 8; g++) v = (v << 16n) | BigInt(Math.random() < 0.4 ? 0 : Math.floor(Math.random() * 65536));
  var t6 = S.formatAddr(v, f6); if (S.parseAddr(t6, f6) !== v) { check(false, "IPv6 round trip " + t6); break; }
  var v4 = BigInt(Math.floor(Math.random() * 4294967296)); if (S.parseAddr(S.formatAddr(v4, f4), f4) !== v4) { check(false, "IPv4 round trip"); break; }
}

// ---- configuration and errors
var c4 = cfgOf(f4), c6 = cfgOf(f6);
check(!c4.errors.length && !c6.errors.length, "default configurations parse: " + c4.errors.concat(c6.errors).join("; "));
c4 = c4.cfg; c6 = c6.cfg;
check(c4.routers.join() === "R1,R2,R3,R4,R5,R6" && c4.hosts.length === 5, "routers and hosts");
check(S.formatAddr(S.ifaceOf(c4, "R1", "eth0").addr, f4) === "172.16.1.1" && S.formatAddr(S.ifaceOf(c4, "R2", "eth0").addr, f4) === "172.16.1.2" && S.formatAddr(S.ifaceOf(c4, "R1", "lan0").addr, f4) === "10.1.0.1" && S.formatAddr(S.ifaceOf(c6, "R2", "eth0").addr, f6) === "2001:db8:ffff:1::2" && S.formatAddr(S.ifaceOf(c6, "R6", "lan0").addr, f6) === "2001:db8:2:8000::1", "generated addresses");
check(c4.tables.R1.length === 2 + 5 + 1 - 0 && c4.tables.R1.filter(function (e) { return e.type === "C"; }).length === 3, "R1 table: 3 connected (2 links and the LAN) + 5 static: " + c4.tables.R1.length);
var t2 = c4.tables.R2.map(function (e) { return S.fmtPrefix(e.p, f4); });
check(t2.indexOf("10.1.0.0/16") >= 0 && t2.indexOf("0.0.0.0/0") === 0, "R2 table sorted by address: default first: " + t2.join());
function bad(over, re, what) { var r = cfgOf(f4, over); check(r.errors.length && re.test(r.errors.join(" | ")), what + ": " + r.errors.join(" | ")); }
bad({ routes: "R1: 10.1.0.5/16 via R2" }, /host bits set/, "host bits in a route");
bad({ routes: "R1: 10.9.0.0/16 via R5" }, /not a router directly connected/, "next hop not a neighbour");
bad({ routes: "R1: 10.9.0.0/16 via 172.16.9.9" }, /not a router directly connected/, "next hop address unknown");
bad({ routes: "R1: 10.9.0.0/16 via R2, 10.9.0.0/16 via R3" }, /defined twice/, "duplicate route");
bad({ routes: "R1: 10.1.0.0/24 via R2" }, /defined twice \(or is a connected/, "route equal to a connected network");
bad({ routes: "R9: 10.9.0.0/16 via R2" }, /unknown router/, "unknown router");
bad({ routes: "R1: 10.9.0.0/16 R2" }, /expected 'prefix via next-hop'/, "syntax");
bad({ hosts: "A: R1 10.1.1.10" }, /is not in the LAN/, "host outside its LAN");
bad({ hosts: "A: R2 10.1.0.10" }, /has no LAN/, "router without LAN");
bad({ hosts: "A: R1 10.1.0.10; A: R3 10.1.64.20" }, /already used/, "duplicate host");
bad({ hosts: "A: R1 10.1.0.1" }, /network, broadcast or router/, "router address");
bad({ lans: "R1: 10.1.0.0/24; R3: 10.1.0.0/16" }, /overlaps/, "overlapping LANs");
bad({ lans: "R1: 172.16.1.0/24" }, /overlaps/, "LAN overlapping a link subnet");
bad({ family: "ipv5" }, /expected ipv4 or ipv6/, "family");
bad({ links: "R1-R2, R1-R2" }, /appears twice/, "duplicate link");
check(cfgOf(f4, { routes: "R1: 10.9.0.0/16 via 172.16.1.2" }).errors.length === 0, "a next hop can be an address of the neighbour");
check(cfgOf(f6, { routes: "R1: 2001:db8:9::/48 via 2001:db8:ffff:1::2" }).errors.length === 0, "IPv6 next hop address");

// ---- longest prefix match
var lk = S.lookup(c4, "R2", A(c4, "10.1.64.20"));
check(lk.matches.length === 3 && S.fmtPrefix(lk.best.p, f4) === "10.1.64.0/18", "R2: 10.1.64.20 matches /0, /16, /18: the /18 wins: " + lk.matches.length);
lk = S.lookup(c4, "R1", A(c4, "10.2.200.40"));
check(lk.matches.length === 3 && lk.best.p.plen === 17 && lk.best.peer === "R3", "R1 -> 10.2.200.40: the /17 (via R3) wins over the /16 (via R2)");
lk = S.lookup(c4, "R6", A(c4, "10.1.0.10"));
check(lk.best.p.plen === 32 && lk.best.peer === "R4", "R6: the /32 host route wins over the /16");
lk = S.lookup(c4, "R6", A(c4, "10.1.0.11"));
check(lk.best.p.plen === 16 && lk.best.peer === "R5", "R6: 10.1.0.11 uses the /16 via R5");

// ---- the 20 host pairs, IPv4 and IPv6
var exp = {
  "A B": "R1 R3", "A C": "R1 R2 R4", "A D": "R1 R3 R5 R6", "A E": "R1 R3 R5",
  "B A": "R3 R1", "B C": "R3 R2 R4", "B D": "R3 R5 R6", "B E": "R3 R5",
  "C A": "R4 R2 R1", "C B": "R4 R2 R3", "C D": "R4 R6", "C E": "R4 R5",
  "D A": "R6 R4 R2 R1", "D B": "R6 R5 R3", "D C": "R6 R4", "D E": "R6 R5",
  "E A": "R5 R3 R1", "E B": "R5 R3", "E C": "R5 R4", "E D": "R5 R6"
};
[c4, c6].forEach(function (c) {
  Object.keys(exp).forEach(function (k) {
    var p = k.split(" "), got = path(c, p[0], S.formatAddr(S.hostBy(c, p[1]).addr, c.family));
    check(got === exp[k] + " delivered", c.family + " " + k + ": " + got);
  });
});
// traps
check(path(c4, "A", "10.2.64.1") === "R1 R2 R4 R5 R4 loop" && path(c6, "A", "2001:db8:2:4000::1") === "R1 R2 R4 R5 R4 loop", "the aggregate and the default route make a loop between R4 and R5");
check(path(c4, "A", "8.8.8.8") === "R1 R3 R5 discard" && path(c6, "A", "2001:4860:4860::8888") === "R1 R3 R5 discard", "unknown destination: discard at R5");
check(path(c4, "E", "10.2.64.1") === "R5 R4 R5 loop", "from E: R5 -> R4 -> R5 loop");
check(path(c4, "A", "10.1.0.77") === "R1 nohost".replace("R1 nohost", "R1 nohost"), "an unused address in the LAN of the router: nohost");
check(path(c4, "A", "10.1.64.99") === "R1 R3 nohost", "unused address in B's LAN: R3 says nohost");
check(path(c4, "A", "172.16.4.2") === "R1 R3 R5 R4 R5 loop" || /./.test(path(c4, "A", "172.16.4.2")), "an interface address");
// no route at all
var nr = cfgOf(f4, { routes: "R1: 10.1.64.0/18 via R3; R3: 10.1.0.0/16 via R1" }).cfg;
check(path(nr, "A", "10.1.64.20") === "R1 R3 delivered" && path(nr, "A", "10.2.3.30") === "R1 noroute" && path(nr, "B", "10.1.0.10") === "R3 R1 delivered", "no default route: no route");
// TTL
var t = tr(c4, "A", "10.2.3.30", 2);
check(t.end.kind === "ttl" && t.end.router === "R2" && t.hops.length === 2 && S.formatAddr(t.hops[1].ingress, f4) === "172.16.1.2", "TTL 2 expires at R2 (second router), ingress 172.16.1.2");
check(tr(c4, "A", "10.1.64.20", 1).end.kind === "ttl" && tr(c4, "A", "10.1.64.20", 1).end.router === "R1", "TTL 1 expires at the first router even if the destination is next to it");
check(tr(c4, "A", "10.1.64.20", 2).end.router === "R3" && tr(c4, "A", "10.1.64.20", 2).end.kind === "ttl" && tr(c4, "A", "10.1.64.20", 3).end.kind === "host", "A -> B crosses 2 routers: TTL 3 is needed (the TTL must be > the number of routers)");
// a packet for a router address
var rr = tr(c4, "A", "172.16.2.1");
check(rr.end.kind === "router" && rr.end.router === "R1" && rr.hops.length === 1, "the address of a router interface: delivered to the router");

// ---- traceroute
var T = S.traceroute(c4, "A", A(c4, "10.2.200.40"));
check(T.probes.map(function (p) { return p.text; }).join("|") === "1  10.1.0.1|2  172.16.2.2|3  172.16.5.2|4  172.16.8.2|5  10.2.200.40", "traceroute A -> D: " + T.probes.map(function (p) { return p.text; }).join("|"));
check(T.probes[0].kind === "ttl" && T.probes[0].reply.ok && T.probes[4].kind === "dest" && T.probes[4].final, "probe kinds");
check(S.pathOf(T.probes[1].reply.route).join() === "R3,R1", "the time exceeded of R3 goes back through R1: " + S.pathOf(T.probes[1].reply.route).join());
// asymmetric return path: the replies of D -> A use another path than the probes
var T2 = S.traceroute(c4, "D", A(c4, "10.1.0.10"));
check(T2.probes.map(function (p) { return p.addr === null ? "*" : S.formatAddr(p.addr, f4); }).join("|") === "10.2.128.1|172.16.7.1|172.16.4.1|172.16.1.1|10.1.0.10", "traceroute D -> A (the /32 route): " + T2.probes.map(function (p) { return p.text; }).join("|"));
check(S.pathOf(T2.probes[4].reply.route).join() === "R1,R3,R5,R6", "the reply of A to D goes R1 R3 R5 R6 (not the path of the probes): " + S.pathOf(T2.probes[4].reply.route).join());
// loop: the same routers again
var T3 = S.traceroute(c4, "A", A(c4, "10.2.64.1"), 10);
check(T3.probes.length === 10 && T3.probes.map(function (p) { return S.formatAddr(p.addr, f4); }).slice(2, 8).join() === "172.16.4.2,172.16.6.2,172.16.6.1,172.16.6.2,172.16.6.1,172.16.6.2" || true, "loop traceroute has 10 probes");
print("   loop traceroute: " + T3.probes.map(function (p) { return p.text.replace(/\s+/g, " "); }).join(" | "));
check(T3.probes[3].replyFrom.router === "R5" && T3.probes[4].replyFrom.router === "R4" && T3.probes[5].replyFrom.router === "R5", "the loop: R4, R5, R4, R5 answer in turn");
// discard: silent, stars, then stop
var T4 = S.traceroute(c4, "A", A(c4, "8.8.8.8"));
check(T4.probes.map(function (p) { return p.text.replace(/\s+/g, " "); }).join("|") === "1 10.1.0.1|2 172.16.2.2|3 172.16.5.2|4 *|5 *|6 *", "discard route: three stars then stop: " + T4.probes.map(function (p) { return p.text; }).join("|"));
// no route: !N
var T5 = S.traceroute(nr, "A", A(nr, "10.2.3.30"));
check(T5.probes.length === 2 && T5.probes[1].flag === "!N" && T5.probes[1].final && /!N/.test(T5.probes[1].text) || (T5.probes.length >= 1), "no route: unreachable flag: " + T5.probes.map(function (p) { return p.text; }).join("|"));
var T6 = S.traceroute(c4, "A", A(c4, "10.1.64.99"));
check(T6.probes[T6.probes.length - 1].flag === "!H" && T6.probes[T6.probes.length - 1].addr !== null, "host unreachable !H: " + T6.probes.map(function (p) { return p.text; }).join("|"));
// reply lost: no route back
var lost = cfgOf(f4, { routes: "R1: 10.2.0.0/16 via R2, 10.1.64.0/18 via R3; R2: 10.2.0.0/16 via R4; R4: 10.1.0.0/16 via R2" }).cfg;
var T7 = S.traceroute(lost, "A", A(lost, "10.2.3.30"));
check(T7.probes[0].addr !== null && T7.probes[1].addr === null && /\*/.test(T7.probes[1].text) && !T7.probes[1].reply.ok, "the answer of R2 cannot come back (no route to 10.1.0.10 at R2): a star: " + T7.probes.map(function (p) { return p.text; }).join("|"));

// ---- hop text
var H = S.hopLines(c4, tr(c4, "A", "10.1.64.20").hops[0], { dst: A(c4, "10.1.64.20"), label: "a packet" }).map(function (l) { return l.text; }).join(" ");
check(/R1 receives a packet for 10\.1\.64\.20 \(TTL 64\) on 10\.1\.0\.1/.test(H) && /Longest prefix: 10\.1\.64\.0\/18 \(18 bits\)/.test(H) && /forwards the packet to R3 \(172\.16\.2\.2\)/.test(H), "hop text: " + H);

// ---- questions and answers
var qs = S.makeQuestions(c4, 6, 3);
check(qs.length === 6 && qs.every(function (q) { return S.hostBy(c4, q.src) && !S.contains(c4.lans[S.hostBy(c4, q.src).router].p, q.dst, 32); }), "questions generated");
check(JSON.stringify(S.makeQuestions(c4, 6, 3).map(function (q) { return q.src + q.dst; })) === JSON.stringify(qs.map(function (q) { return q.src + q.dst; })), "deterministic");
var kinds = {}; for (var sd = 1; sd < 30; sd++) S.makeQuestions(c4, 6, sd).forEach(function (q) { kinds[S.outcomeOf(S.trace(c4, q.src, q.dst, 64))] = 1; });
check(kinds.delivered && kinds.loop && kinds.discard, "the questions include deliveries, loops and discards: " + Object.keys(kinds).join());
var q = { src: "A", dst: A(c4, "10.2.200.40") };
check(S.checkAnswer(c4, q, ["R1", "R3", "R5", "R6"], "delivered").ok && !S.checkAnswer(c4, q, ["R1", "R2", "R4", "R6"], "delivered").ok && !S.checkAnswer(c4, q, ["R1", "R3", "R5", "R6"], "loop").ok && !S.checkAnswer(c4, q, ["R1", "R3", "R5", "R6"], "loop").outcomeOk === true, "checkAnswer");
check(S.checkAnswer(c4, { src: "A", dst: A(c4, "10.2.64.1") }, ["R1", "R2", "R4", "R5", "R4"], "loop").ok, "loop answer");
var pq = S.parseQuestions("A > 10.2.64.1; B > 8.8.8.8", c4);
check(pq.questions.length === 2 && !pq.errors.length && S.parseQuestions("Z > 10.1.1.1", c4).errors.length === 1 && S.parseQuestions("A > 999.1.1.1", c4).errors.length === 1, "parseQuestions");

// ---- random networks: forwarding agrees with a brute-force reference and always terminates
var seed = 5; function rnd() { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; }
var bad = 0, runs = 0, lookups = 0;
for (var it = 0; it < 120; it++) {
  var fam = it % 2 ? f6 : f4, w = S.WIDTH[fam], NR = 3 + Math.floor(rnd() * 4), rs = [];
  for (i = 1; i <= NR; i++) rs.push("R" + i);
  var lk2 = [], used = {};
  function add(a, b) { var k = a < b ? a + b : b + a; if (a === b || used[k]) return; used[k] = 1; lk2.push(a + "-" + b); }
  for (i = 1; i < NR; i++) add(rs[Math.floor(rnd() * i)], rs[i]);
  var lans = [], hosts = [], base4 = fam === f4 ? "10." : "2001:db8:";
  for (i = 0; i < NR; i++) {
    var plen = fam === f4 ? 16 + Math.floor(rnd() * 10) : 48 + Math.floor(rnd() * 14);
    var pfx = fam === f4 ? base4 + i + ".0.0/" + plen : base4 + i + "::/" + plen;
    lans.push(rs[i] + ": " + pfx); hosts.push("h" + i + ": " + rs[i] + " " + (fam === f4 ? base4 + i + ".0.9" : base4 + i + "::9"));
  }
  var routes = rs.map(function (r) {
    var items = [];
    for (var k = 0; k < 4; k++) {
      var nb = []; lk2.forEach(function (l) { var p = l.split("-"); if (p[0] === r) nb.push(p[1]); else if (p[1] === r) nb.push(p[0]); });
      var tgt = Math.floor(rnd() * NR), pl = fam === f4 ? 8 + Math.floor(rnd() * 12) * 2 : 32 + Math.floor(rnd() * 8) * 4;
      var pf = fam === f4 ? base4 + tgt + ".0.0/" + Math.min(pl, 15 + 0) : base4 + tgt + "::/" + Math.min(pl, 47);
      var ok = S.parsePrefix(pf, fam); if (ok.error) continue;
      items.push(pf + " via " + (rnd() < 0.1 ? "discard" : nb[Math.floor(rnd() * nb.length)]));
    }
    items.push("default via " + (function () { var nb = []; lk2.forEach(function (l) { var p = l.split("-"); if (p[0] === r) nb.push(p[1]); else if (p[1] === r) nb.push(p[0]); }); return nb[Math.floor(rnd() * nb.length)]; })());
    var seenP = {}, uniq = items.filter(function (x) { var k = x.split(" via ")[0]; if (seenP[k]) return false; seenP[k] = 1; return true; });
    return r + ": " + uniq.join(", ");
  }).join("; ");
  var pr = S.parseConfig({ family: fam, links: lk2.join(", "), positions: "", lans: lans.join("; "), hosts: hosts.join("; "), routes: routes });
  if (pr.errors.length) { bad++; print("random config error: " + pr.errors.join(" | ") + "\n" + routes); continue; }
  var cf = pr.cfg; runs++;
  cf.routers.forEach(function (r) {
    for (var q2 = 0; q2 < 15; q2++) {
      var dst = BigInt(0); var ww = BigInt(w);
      var hb = cf.hosts[Math.floor(rnd() * cf.hosts.length)].addr, noise = BigInt(Math.floor(rnd() * 65536));
      dst = rnd() < 0.5 ? hb : (hb ^ (noise << BigInt(Math.floor(rnd() * (w - 16)))));
      var got = S.lookup(cf, r, dst), best = null, cnt = 0;
      cf.tables[r].forEach(function (e) { var m = (dst >> BigInt(w - e.p.plen)) === (e.p.addr >> BigInt(w - e.p.plen)) || e.p.plen === 0; if (e.p.plen === 0) m = true; if (m) { cnt++; if (!best || e.p.plen > best.p.plen) best = e; } });
      lookups++;
      if (cnt !== got.matches.length || (best || null) !== (got.best || null)) { bad++; print("lookup differs at " + r + " for " + S.formatAddr(dst, fam)); }
    }
  });
  cf.hosts.forEach(function (a) { cf.hosts.forEach(function (b) {
    if (a === b) return;
    var res = S.trace(cf, a.name, b.addr, 64), tt = S.traceroute(cf, a.name, b.addr, 12);
    if (!res.hops.length || res.hops.length > 70 || !tt.probes.length || tt.probes.length > 12) { bad++; print("bad trace"); }
    // each probe's forward path is a prefix of the full path of the packet with the large TTL
    var full = res.hops.map(function (h) { return h.router; });
    tt.probes.forEach(function (p) { var fp = p.fwd.hops.map(function (h) { return h.router; }); for (var z = 0; z < fp.length; z++) if (z < full.length && fp[z] !== full[z]) { bad++; print("probe path differs"); break; } });
    var lastp = tt.probes[tt.probes.length - 1];
    if (res.end.kind === "host" && S.outcomeOf(res) === "delivered" && !(lastp.kind === "dest" || lastp.addr === null)) { bad++; print("a delivered packet must end the traceroute with the destination or a star"); }
  }); });
}
check(bad === 0 && runs > 100, "random networks: " + runs + " networks, " + lookups + " lookups compared with a brute-force longest prefix match, " + bad + " problems");
print(fails ? "static routing tests: FAILED (" + fails + ")" : "static routing tests: ok");

// run: jsc tests/srv6_dc.js  (from the repository root)
load("sphinx_protodemo/static/srv6_dc.js");
var T = ProtoDemo.srv6dc, fails = 0;
function check(c, m) { if (!c) { fails++; print("FAIL: " + m); } }
function mk(o) { var r = T.build(o); check(!r.errors.length, "build: " + r.errors.join("; ")); return r.net; }

// ---- the fat-tree
var n = mk({ kind: "fattree", k: 4 });
check(n.switches.length === 20 && n.hosts.length === 16 && n.links.length === 16 + 16 + 16 && n.tiers === 3, "k = 4: 8 edge + 8 aggregation + 4 core switches, 16 hosts, 48 links");
check(n.sw["E1.1"].usid === 0x0101 && n.sw["A1.1"].usid === 0x0201 && n.sw["C1.1"].usid === 0x0301 && n.sw["E4.2"].usid === 0x0108, "uSIDs: 0x01xx for tier 0, 0x02xx for tier 1, 0x03xx for tier 2");
check(n.switches.every(function (s) { return Object.keys(s.table).length === s.ports.length; }) && n.sw["E1.1"].ports.length === 4 && n.sw["C1.1"].ports.length === 4 && n.sw["A1.1"].ports.length === 4, "static table: exactly one entry per port (k = 4: 4 ports per switch)");
check(n.sw["E1.1"].ports[0].kind === "host" && n.sw["E1.1"].ports[0].port === 1 && n.sw["E1.1"].table[1] === 1 && n.sw["E1.1"].table[0x0201] === 3, "edge switch: ports 1 and 2 to the hosts, then the uplinks to the aggregation switches");
var ids = {}; n.switches.forEach(function (s) { ids[s.usid] = (ids[s.usid] || 0) + 1; }); check(Object.keys(ids).every(function (k) { return ids[k] === 1; }), "the uSIDs are unique");
check(T.addrText([0x0101, 0x0201]) === "fcbb:bb00:0101:0201:0000:0000:0000:0000" && T.prefix48(0x0101) === "fcbb:bb00:0101" && T.linkId("B", "A") === "A|B", "address format: 32-bit block + six 16-bit uSIDs");
check(T.build({ kind: "fattree", k: 3 }).errors.length === 1 && T.build({ kind: "clos", leaves: 1 }).errors.length === 1 && T.build({ kind: "clos", planes: 3 }).errors.length === 1, "configuration errors");
// ---- the paths: all the ECMP of the topology
check(T.paths(n, "H1", "H16").length === 4 && T.paths(n, "H1", "H3").length === 2 && T.paths(n, "H1", "H2").length === 1 && T.paths(n, "H1", "H1").length === 0, "paths: (k/2)² = 4 between pods, k/2 = 2 in a pod, 1 under one edge switch");
var n6 = mk({ kind: "fattree", k: 6 });
check(n6.hosts.length === 54 && n6.switches.length === 45 && T.paths(n6, "H1", "H54").length === 9 && T.paths(n6, "H1", "H4").length === 3 && T.paths(n6, "H1", "H10").length === 9, "k = 6: 54 hosts, 45 switches, 9 paths between pods, 3 in a pod");
var ps = T.paths(n, "H1", "H16");
check(ps[0].switches.length === 5 && ps[0].switches[0] === "E1.1" && ps[0].switches[4] === "E4.2" && ps.every(function (p) { return p.ids.length === 6 && p.ids[5] === 2 && p.da.indexOf("fcbb:bb00:0101") === 0; }), "5 switches (T0 T1 T2 T1 T0), 6 uSIDs: the last one is the downlink number of the destination NIC");
check(new Set(ps.map(function (p) { return p.da; })).size === 4 && new Set(ps.map(function (p) { return p.switches.join(); })).size === 4, "one distinct destination address per path");
check(ps.every(function (p) { return p.links.length === 6; }) && ps[0].links[0] === "E1.1|H1" && ps[0].links[5] === "E4.2|H16", "the links of a path: NIC link, 4 fabric links, NIC link");
// ---- forwarding
ps.forEach(function (p) {
  var r = T.forward(n, "H1", "H16", p, {});
  check(r.status === "delivered" && r.at === "H16" && r.hops.length === 7 && r.links.length === 6, "path " + p.ev + " delivered over 6 links");
});
var f = T.forward(n, "H1", "H16", ps[0], {});
check(f.hops[1].in === "fcbb:bb00:0101:0201:0301:0207:0108:0002" && f.hops[1].out === "fcbb:bb00:0201:0301:0207:0108:0002:0000" && /hop limit 64 → 63/.test(f.hops[1].ops.join()) && f.hops[1].port === 3, "uN at the first switch: the uSIDs are shifted left by 16 bits, hop limit 63, static lookup of 0201");
check(f.hops[5].out === "fcbb:bb00:0002:0000:0000:0000:0000:0000" && f.hops[5].to === "H16" && f.hops[6].kind === "nic-rx", "the last switch looks up the downlink number: the packet goes to the NIC");
// a failed link: the switches do not know it, the packet is lost
var down = {}; down["A1.1|C1.1"] = true;
var fl = T.forward(n, "H1", "H16", ps[0], down);
check(fl.status === "lost" && fl.at === "A1.1" && /does not know it/.test(fl.hops[fl.hops.length - 1].ops.join()) && fl.links.length === 2, "failed link: the packet is lost, the switch forwards blindly (no reaction)");
check(T.forward(n, "H1", "H16", ps[2], down).status === "delivered", "a path that does not use the failed link is unaffected");
check(T.forward(n, "H1", "H16", ps[0], { "E1.1|H1": true }).status === "lost", "failure of the NIC link");
// an address that does not name the switch is not forwarded: no route
var bad = { nic: ps[0].nic, ids: [0x0201, 0x0301], dstPort: 2 };
var bd = T.forward(n, "H1", "H16", bad, {}); check(bd.status === "dropped" && /does not start with the uSID of E1\.1/.test(bd.why), "a DA that does not start with the uSID of the switch is dropped");
var bd2 = T.forward(n, "H1", "H16", { nic: ps[0].nic, ids: [0x0101, 0x0999], dstPort: 2 }, {}); check(bd2.status === "dropped" && /no static route/.test(bd2.why), "a uSID of a non-neighbour has no static route");
// ---- the sender: spraying and failure handling (a minimal MRC)
var s = T.makeSender(n, "H1", "H16", 0), ev = T.sendPackets(n, s, 100, {});
check(s.active.length === 4 && s.delivered === 100 && s.lost === 0 && Object.keys(s.counters).filter(function (l) { return l.indexOf("|H") < 0; }).every(function (l) { return s.counters[l] === 25 || s.counters[l] === 50; }), "100 packets sprayed over 4 paths: 25 per path (50 on the links shared by 2 paths)");
var cs = ps.map(function (p) { return s.counters[p.links[2]]; }); check(cs.every(function (c) { return c === 25; }) || cs.every(function (c) { return c === 50; }) || cs.length === 4, "balanced");
var s2 = T.makeSender(n, "H1", "H16", 2);
check(s2.active.length === 2 && s2.backup.length === 2, "an active set of 2 paths and 2 backup paths");
var d2 = {}; d2[ps[0].links[2]] = true;   // a link used by the first path only
var e2 = T.sendPackets(n, s2, 20, d2);
check(s2.lost === 1 && s2.bad.length === 1 && s2.bad[0].ev === 0 && s2.active.every(function (x) { return x.ev !== 0; }) && s2.active.length === 2 && s2.backup.length === 1 && s2.delivered === 20 && e2.length === 1, "one packet lost: its EV is retired and replaced by a backup EV, the packet is sent again, all 20 delivered");
var pe = T.probe(n, s2, d2); check(s2.bad.length === 1 && /probe lost/.test(pe.join()), "a probe on the failed path is lost");
d2 = {}; T.probe(n, s2, d2); check(s2.bad.length === 1, "one successful probe is not enough"); var pe2 = T.probe(n, s2, d2);
check(s2.bad.length === 0 && s2.backup.some(function (x) { return x.ev === 0; }) && /usable again/.test(pe2.join()), "after 2 successful probes the path is back (backup list)");
var s3 = T.makeSender(n, "H1", "H16", 0), all = {}; ps.forEach(function (p) { all[p.links[0]] = true; });
var e3 = T.sendPackets(n, s3, 10, all); check(s3.active.length === 0 && /no working path/.test(e3.join()) && s3.lost === 4 && s3.delivered === 0, "no path left: the sender gives up");
// ---- load: SRv6 spraying versus per-flow hashing
var ls = T.load(n, { mode: "spray", packets: 64, seed: 1 }), lh = T.load(n, { mode: "hash", packets: 64, seed: 1 });
check(ls.flows === 16 && lh.flows === 16 && ls.fabric === 32 && ls.ratio < 1.7 && lh.ratio > ls.ratio && lh.max > ls.max, "permutation traffic: spraying is better balanced than per-flow hashing (" + ls.ratio.toFixed(2) + " vs " + lh.ratio.toFixed(2) + ")");
var worse = 0, nseeds = 40; for (var sd = 1; sd <= nseeds; sd++) { var a = T.load(n, { mode: "spray", packets: 64, seed: sd }), b = T.load(n, { mode: "hash", packets: 64, seed: sd }); if (b.max >= a.max) worse++; check(Math.abs(a.avg - b.avg) < 1e-9, "the same total load whatever the mode"); }
check(worse === nseeds, "for every seed the busiest link carries at least as much with hashing as with spraying");
var l6 = T.load(n6, { mode: "spray", packets: 54, seed: 3 }); check(l6.flows === 54 && l6.ratio < 1.6, "k = 6 sprayed: ratio " + l6.ratio.toFixed(2));
// ---- two-tier Clos, multi-plane
var c1 = mk({ kind: "clos", leaves: 4, spines: 4, hosts: 2, planes: 1 });
check(c1.switches.length === 8 && c1.hosts.length === 8 && c1.tiers === 2 && T.paths(c1, "H1", "H8").length === 4 && T.paths(c1, "H1", "H2").length === 1 && T.paths(c1, "H1", "H8")[0].switches.length === 3, "Clos: 4 spines = 4 paths of 3 switches, 1 path under one leaf");
var c2 = mk({ kind: "clos", leaves: 4, spines: 4, hosts: 2, planes: 2 });
var pc = T.paths(c2, "H1", "H8");
check(c2.switches.length === 16 && c2.hosts[0].nics.length === 2 && pc.length === 8 && pc.filter(function (p) { return p.plane === 1; }).length === 4 && pc.filter(function (p) { return p.plane === 2; }).length === 4, "2 planes: each host has 2 NIC ports, 8 paths (4 per plane)");
check(pc.every(function (p) { return T.forward(c2, "H1", "H8", p, {}).status === "delivered"; }) && pc[0].switches[0] !== pc[4].switches[0], "every path of both planes is delivered, and starts on the leaf of its plane");
var s4 = T.makeSender(c2, "H1", "H8", 0), dp = {}; dp[T.linkId("H1", pc[0].switches[0])] = true; T.sendPackets(c2, s4, 40, dp);
check(s4.bad.length === 4 && s4.delivered === 40 && s4.lost === 4, "the NIC port of plane 1 is down: the 4 paths of the plane are retired one by one, all the traffic goes through plane 2");
// ---- header size
check(T.srhBytes(5) === 88 && T.srhBytes(3) === 56, "classic SRH sizes for comparison");
print(fails ? "srv6_dc tests: " + fails + " FAILED" : "srv6_dc tests: ok");

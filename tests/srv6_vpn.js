// run: jsc tests/srv6_vpn.js  (from the repository root)
["routing", "bgp", "ibgp", "frr", "vpn", "srv6", "srv6_vpn"].forEach(function (f) { load("sphinx_protodemo/static/" + f + ".js"); });
var V = ProtoDemo.vpn, T = ProtoDemo.srv6vpn, fails = 0;
function check(c, m) { if (!c) { fails++; print("FAIL: " + m); } }
function build(o) {
  o = o || {};
  var n = ProtoDemo.routing.parseTopology(o.links || V.DEFAULT_LINKS, ""), pe = V.parseList(o.pe || V.DEFAULT_PE, n.routers, "PE"), vr = V.parseVrfs(o.vrfs || V.DEFAULT_VRFS), st = V.parseSites(o.sites || T.DEFAULT_SITES, vr.vrfs, pe.list), ss = V.buildSessions("auto", pe.list, []);
  check(!n.errors.length && !pe.errors.length && !vr.errors.length && !st.errors.length && !ss.errors.length, "config");
  var v = V.makeVpn(n, { pes: pe.list, rrs: [], vrfs: vr.vrfs, order: vr.order, sites: st.sites, sessions: ss.sessions, srgb: {} });
  v.sites.forEach(function (s) { V.originate(v, s.ce, true); });
  var r = T.makeData(v, o); check(!r.errors.length, "makeData " + r.errors.join(";")); return r.d;
}
function paths(x) { return x.branches.map(function (b) { return b.path.join(""); }).sort().join(","); }
var d = build();
// addresses
check(d.u.idx.PE3 === 6 && d.u.idx.P1 === 1 && T.dtSid(6, 1) === "fc00:0:6::d1" && T.dxSid(6, 2) === "fc00:0:6::e2", "node numbers follow the alphabetical order, SID format");
check(d.info["fc00:0:6::d1"].kind === "dt4" && d.info["fc00:0:6::d1"].vrf === "red" && d.info["fc00:0:6::d2"].vrf === "blue" && d.info["fc00:0:6::e3"].site === "CE3" && T.sidsOf(d, "PE3").some(function (x) { return x.behavior === "End.DT4"; }), "service SIDs");
// one segment: no SRH
var r = T.send(d, "CE1", "10.3.0.1");
check(r.status === "delivered" && r.ces.join() === "CE3" && r.egress === "PE3" && r.sids.join() === "fc00:0:6::d1" && r.pkt.srh === null && T.overhead(r.pkt) === 40 && r.pkt.outer.da === "fc00:0:6::d1", "CE1 → CE3: one segment (the service SID), no SRH, 40 bytes");
check(r.branches.length >= 1 && r.branches.every(function (b) { return b.status === "delivered" && b.ce === "CE3"; }) && Math.abs(r.delivered - 1) < 1e-9, "all the ECMP branches are delivered");
var last = r.branches[0].hops[r.branches[0].hops.length - 1];
check(last.kind === "dt4" && last.out.inner.ttl === 62 && last.out.inner.dst === "10.3.0.1" && r.branches[0].hops[0].kind === "ingress" && r.branches[0].hops[0].out.inner.ttl === 63, "End.DT4: decapsulation, TTL 64 → 63 (ingress) → 62 (egress)");
// the VPN isolation
var iso = T.send(d, "CE1", "10.5.0.1"); check(iso.status === "dropped" && /stays inside its VPN/.test(iso.why) && T.send(d, "CE4", "10.5.0.1").status === "delivered", "the blue VPN reaches 10.5.0.0/24, the red one does not");
// overlapping addresses: 10.1.0.0/24 is in two VRFs of PE1
check(T.send(d, "CE2", "10.1.0.5").ces.join() === "CE1" && T.send(d, "CE5", "10.1.0.5").ces.join() === "CE4", "overlapping prefixes: each VPN reaches its own site");
// local site
var loc = T.send(d, "CE1", "10.1.0.9"); check(loc.status === "delivered" && loc.branches[0].hops[0].kind === "local" && loc.pkt === null, "same PE: no encapsulation");
// steering
var s1 = build({ steer: "PE3=P3" }), a = T.send(s1, "CE1", "10.3.0.1");
check(a.sids.join() === "fc00:0:3::1,fc00:0:6::d1" && a.pkt.srh.list.length === 2 && a.pkt.srh.sl === 1 && a.pkt.outer.da === "fc00:0:3::1" && T.overhead(a.pkt) === 40 + 8 + 32, "H.Encaps: SRH with 2 segments (80 bytes), DA = End of P3");
check(a.status === "delivered" && a.branches.some(function (b) { return b.hops.some(function (h) { return h.at === "P3" && h.kind === "end" && h.out.srh.sl === 0 && h.out.outer.da === "fc00:0:6::d1"; }); }), "End at P3: SL 1 → 0, DA = the service SID");
var s2 = build({ steer: "PE3=P3", mode: "red" }), b = T.send(s2, "CE1", "10.3.0.1");
check(b.status === "delivered" && T.srhSize(b.pkt) === 8 + 16 && T.overhead(b.pkt) === 64 && b.pkt.srh.red && b.pkt.srh.sl === 1 && b.pkt.outer.da === "fc00:0:3::1", "H.Encaps.Red: the first segment is only in the DA: 64 bytes instead of 80");
var s3 = build({ steer: "PE3=P1>P3 P3 P3>P2", mode: "red" }), c = T.send(s3, "CE1", "10.3.0.1");
check(c.sids.length === 4 && T.srhSize(c.pkt) === 8 + 48 && c.status === "delivered", "3 steering segments + service SID, reduced SRH carries 3");
var s4 = build({ steer: "PE3=P1>P3 P3 P3>P2" }), c2 = T.send(s4, "CE1", "10.3.0.1");
check(T.srhSize(c2.pkt) === 8 + 64 && c2.status === "delivered" && paths(c2) === paths(c), "full SRH: 72 bytes; the path does not depend on the SRH flavour");
check(c.branches.every(function (x) { return x.path.join(" ").indexOf("P1 P3") >= 0; }), "End.X P1>P3 forces the link P1-P3 (cost 5)");
// End.DX4
var dx = build({ sid: "dx4" }), e = T.send(dx, "CE1", "10.3.0.1");
check(e.status === "delivered" && e.sids.join() === "fc00:0:6::e3" && e.branches[0].hops[e.branches[0].hops.length - 1].kind === "dx4" && /no IPv4 lookup/.test(e.branches[0].hops[e.branches[0].hops.length - 1].ops.join()), "End.DX4: per-CE SID, no lookup");
V.originate(dx.vpn, "CE3", false);
var gone = T.send(dx, "CE1", "10.3.0.1"); check(gone.status === "dropped" && /no route/.test(gone.why), "CE3 withdrew: the route is withdrawn in the VRF of CE1");
// errors
check(T.makeData(d.vpn, { steer: "PE9=P3" }).errors.length === 1 && T.makeData(d.vpn, { steer: "PE3=Z" }).errors.length === 1 && T.makeData(d.vpn, { steer: "P3=P1" }).errors.length === 1, "steering errors");
// withdrawn CE under DT4
var dt = build(); V.originate(dt.vpn, "CE3", false); var w = T.send(dt, "CE1", "10.3.0.1"); check(w.status === "dropped", "withdrawn: dropped at the ingress");
// ECMP network: hub PE1 .. PE2 through two P routers
var ec = build({ links: "PE1-P1:1, PE1-P2:1, P1-PE2:1, P2-PE2:1", pe: "PE1, PE2", vrfs: "red: rd=65000:1 rt=65000:1", sites: "CE1: PE1 red 10.1.0.0/24; CE2: PE2 red 10.2.0.0/24" });
var ee = T.send(ec, "CE1", "10.2.0.1"); check(ee.branches.length === 2 && paths(ee) === "PE1P1PE2,PE1P2PE2" && Math.abs(ee.branches[0].prob - 0.5) < 1e-9, "ECMP: two paths with 50 % each");
// ---- IPv6 customers (End.DT6 / End.DX6), dual stack
var S6 = "CE1: PE1 red 2001:db8:1::/48 10.1.0.0/24; CE2: PE2 red 2001:db8:2::/48 10.2.0.0/24; CE3: PE3 red 2001:db8:3::/48; CE4: PE1 blue 2001:db8:1::/48; CE5: PE3 blue 2001:db8:5::/48";
var d6 = build({ sites: S6 }), q = T.send(d6, "CE1", "2001:db8:3::1");
check(q.status === "delivered" && q.ces.join() === "CE3" && q.sids.join() === "fc00:0:6::dd1" && d6.info["fc00:0:6::dd1"].kind === "dt6" && q.pkt.inner.v === 6 && q.pkt.srh === null, "IPv6 customers: End.DT6 (fc00:0:6::dd1), IPv6 inner packet, no SRH");
var ql = q.branches[0].hops[q.branches[0].hops.length - 1]; check(ql.kind === "dt6" && /End\.DT6/.test(ql.ops.join()) && /IPv6 hop limit 63 → 62/.test(ql.ops.join()) && /next header 41/.test(q.branches[0].hops[0].ops.join()), "DT6: hop limit, next header 41");
check(T.send(d6, "CE2", "10.1.0.5").ces.join() === "CE1" && T.send(d6, "CE2", "2001:db8:1::5").ces.join() === "CE1" && T.send(d6, "CE2", "10.1.0.5").sids.join() === "fc00:0:4::d1" && T.send(d6, "CE2", "2001:db8:1::5").sids.join() === "fc00:0:4::dd1", "dual stack: IPv4 uses End.DT4, IPv6 uses End.DT6 of the same VRF");
check(T.send(d6, "CE1", "2001:db8:5::1").status === "dropped" && T.send(d6, "CE4", "2001:db8:5::1").ces.join() === "CE5" && T.send(d6, "CE5", "2001:db8:1::9").ces.join() === "CE4", "IPv6 VPN isolation and overlapping IPv6 prefixes");
var x6 = build({ sites: S6, steer: "PE3=P3", mode: "red", sid: "dx6" }), r6 = T.send(x6, "CE1", "2001:db8:3::1");
check(r6.status === "delivered" && r6.sids.join() === "fc00:0:3::1,fc00:0:6::ee3" && W_ok(r6) , "End.DX6 with steering and a reduced SRH");
function W_ok(r) { var h = r.branches[0].hops; return h[h.length - 1].kind === "dx6" && T.overhead(r.pkt) === 64; }
check(V.sampleAddr("2001:db8:1::/48") === "2001:db8:1::1" && V.inPrefix("2001:db8:1::5", "2001:db8:1::/48") && !V.inPrefix("10.1.0.5", "2001:db8:1::/48") && V.validPrefix("2001:db8::/32") && !V.validPrefix("2001:db8::/129") && V.fmtAddr(V.parseAddr("2001:0db8:0:0:0:0:0:1")) === "2001:db8::1", "IPv6 helpers of vpn.js");
print(fails ? "srv6_vpn tests: " + fails + " FAILED" : "srv6_vpn tests: ok");

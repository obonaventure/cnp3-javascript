// run: jsc tests/srv6_evpn.js  (from the repository root)
["routing", "bgp", "ibgp", "frr", "vpn", "evpn", "srv6", "srv6_vpn", "srv6_evpn"].forEach(function (f) { load("sphinx_protodemo/static/" + f + ".js"); });
var V = ProtoDemo.vpn, E = ProtoDemo.evpn, T = ProtoDemo.srv6evpn, W = ProtoDemo.srv6vpn, fails = 0, B = T.BCAST;
function check(c, m) { if (!c) { fails++; print("FAIL: " + m); } }
function build(o) {
  o = o || {};
  var n = ProtoDemo.routing.parseTopology(o.links || V.DEFAULT_LINKS, ""), pe = V.parseList(o.pe || V.DEFAULT_PE, n.routers, "PE"), ev = E.parseEvis(o.evis || E.DEFAULT_EVIS, pe.list), ho = E.parseHosts(o.hosts || E.DEFAULT_HOSTS, ev.evis, pe.list), ss = V.buildSessions("auto", pe.list, []);
  check(!n.errors.length && !pe.errors.length && !ev.errors.length && !ho.errors.length && !ss.errors.length, "config");
  var e = E.makeEvpn(n, { pes: pe.list, rrs: [], evis: ev.evis, order: ev.order, hosts: ho.hosts, sessions: ss.sessions, srgb: {} });
  E.startup(e);
  var r = T.makeData(e, o); check(!r.errors.length, "makeData " + r.errors.join(";")); return r.d;
}
function learnAll(d) { d.e.hosts.forEach(function (h) { E.learn(d.e, h.name); }); }
function mac(d, name) { return E.hostBy(d.e, name).mac; }
var d = build();
check(T.duSid(6, 1) === "fc00:0:6::c1" && T.dmSid(6, 2) === "fc00:0:6::b2" && d.info["fc00:0:6::c1"].kind === "dt2u" && d.info["fc00:0:6::b2"].kind === "dt2m" && d.info["fc00:0:6::b2"].evi === "green" && T.sidsOf(d, "PE3").some(function (x) { return x.behavior === "End.DT2M"; }), "SIDs");
// nothing learned: unknown unicast is flooded to the PEs of the Type 3 routes
var r = T.send(d, "H1", mac(d, "H2"));
check(r.kind === "flood" && r.status === "delivered" && r.delivered.join() === "H2" && r.copies.length === 3 && r.copies[0].kind === "local", "unknown unicast: flooded, local + 2 copies (PE2, PE3) of the blue EVI");
var c2 = r.copies.filter(function (c) { return c.to === "PE2"; })[0], c3 = r.copies.filter(function (c) { return c.to === "PE3"; })[0];
check(c2.sids.join() === "fc00:0:5::b1" && c2.pkt.srh === null && W.overhead(c2.pkt) === 40 && c2.reached.join() === "H2" && c3.reached.length === 0 && c3.branches.every(function (b) { return b.status === "delivered"; }), "End.DT2M of the blue EVI at PE2, no SRH, only H2 accepts it (H3 has another MAC)");
var last = c2.branches[0].hops[c2.branches[0].hops.length - 1];
check(last.kind === "dt2m" && /flooded on the 1 local port/.test(last.ops.join()), "DT2M floods locally");
// broadcast
var bc = T.send(d, "H1", B); check(bc.kind === "flood" && bc.delivered.sort().join() === "H2,H3", "broadcast: H2 and H3 receive it (H4 and H5 are in the green EVI)");
// learning: unicast
learnAll(d);
var u = T.send(d, "H1", mac(d, "H3"));
check(u.kind === "unicast" && u.status === "delivered" && u.delivered.join() === "H3" && u.copies.length === 1 && u.copies[0].sids.join() === "fc00:0:6::c1" && W.overhead(u.copies[0].pkt) === 40, "known unicast: End.DT2U of PE3 for blue, no SRH");
var uh = u.copies[0].branches[0].hops; check(uh[uh.length - 1].kind === "dt2u" && /found, on the port of H3/.test(uh[uh.length - 1].ops.join()), "DT2U: bridge table lookup");
var loc = T.send(d, "H1", mac(d, "H4")); check(loc.kind === "flood" || loc.status === "dropped" || loc.delivered.length === 0, "H4 is in another EVI: unreachable from H1 by MAC");
// same MAC on PE1 for two EVIs is not a problem: H4 green is on PE1 too
check(T.send(d, "H4", mac(d, "H5")).delivered.join() === "H5", "green EVI: H4 → H5");
// steering + reduced SRH
var s1 = build({ steer: "PE3=P3", mode: "red" }); learnAll(s1);
var x = T.send(s1, "H1", mac(s1, "H3")), cp = x.copies[0];
check(x.status === "delivered" && cp.sids.join() === "fc00:0:3::1,fc00:0:6::c1" && cp.pkt.srh.red && W.srhSize(cp.pkt) === 24 && W.overhead(cp.pkt) === 64, "H.Encaps.Red with a steering segment: 64 bytes");
var s2 = build({ steer: "PE3=P3" }); learnAll(s2);
check(W.overhead(T.send(s2, "H1", mac(s2, "H3")).copies[0].pkt) === 80, "H.Encaps: 80 bytes");
// flooded copies go through the steering as well
var s3 = build({ steer: "PE3=P3" }), f3 = T.send(s3, "H1", B);
check(f3.copies.filter(function (c) { return c.to === "PE3"; })[0].sids.length === 2 && f3.copies.filter(function (c) { return c.to === "PE2"; })[0].sids.length === 1, "steering applies to the copies towards PE3 only");
// ECMP
var ec = build({ links: "PE1-P1:1, PE1-P2:1, P1-PE2:1, P2-PE2:1", pe: "PE1, PE2", evis: "e: evi=1 rt=65000:1", hosts: "A: PE1 e 00:00:00:00:00:0a; B: PE2 e 00:00:00:00:00:0b" }); learnAll(ec);
var ee = T.send(ec, "A", mac(ec, "B")); check(ee.copies[0].branches.length === 2 && Math.abs(ee.copies[0].branches[0].prob - 0.5) < 1e-9 && ee.delivered.join() === "B", "ECMP: two paths");
// MAC mobility: the host moves to PE3 (blue), sends a frame, traffic follows
var mv = build(); learnAll(mv); E.moveHost(mv.e, "H2", "PE3");
var stale = T.send(mv, "H1", mac(mv, "H2")); check(stale.status === "dropped", "after the move and before the new frame: lost");
E.learn(mv.e, "H2"); var fresh = T.send(mv, "H1", mac(mv, "H2")); check(fresh.status === "delivered" && fresh.copies[0].to === "PE3" && fresh.copies[0].sids.join() === "fc00:0:6::c1", "after the first frame the Type 2 route of PE3 wins (sequence number)");
// age out → flooded again
var ag = build(); learnAll(ag); E.ageOut(ag.e, "H3"); var af = T.send(ag, "H1", mac(ag, "H3")); check(af.kind === "flood" && af.delivered.join() === "H3", "aged out: the frame is flooded again and still reaches H3");
check(T.makeData(d.e, { steer: "PE9=P3" }).errors.length === 1, "steering error");
print(fails ? "srv6_evpn tests: " + fails + " FAILED" : "srv6_evpn tests: ok");

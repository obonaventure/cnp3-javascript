// run: jsc tests/evpn.js  (from the repository root)
load("sphinx_protodemo/static/routing.js");
load("sphinx_protodemo/static/bgp.js");
load("sphinx_protodemo/static/ibgp.js");
load("sphinx_protodemo/static/vpn.js");
load("sphinx_protodemo/static/evpn.js");
var I = ProtoDemo.ibgp, V = ProtoDemo.vpn, E = ProtoDemo.evpn, R = ProtoDemo.routing, fails = 0;
function check(c, m) { if (!c) { fails++; print("FAIL: " + m); } }
function mk(o) {
  o = o || {};
  var n = R.parseTopology(o.links || V.DEFAULT_LINKS), pe = V.parseList(o.pe || V.DEFAULT_PE, n.routers, "PE"), rr = V.parseList(o.rr || "", n.routers, "RR");
  var ev = E.parseEvis(o.evis || E.DEFAULT_EVIS, pe.list), ho = E.parseHosts(o.hosts || E.DEFAULT_HOSTS, ev.evis, pe.list), ss = V.buildSessions(o.sessions || "", pe.list, rr.list), sg = V.parseSrgb(o.srgb || "16000", n.routers);
  var errs = [n, pe, rr, ev, ho, ss, sg].reduce(function (a, x) { return a.concat(x.errors); }, []);
  check(!errs.length, "parse: " + errs.join("; "));
  var e = E.makeEvpn(n, { pes: pe.list, rrs: rr.list, evis: ev.evis, order: ev.order, hosts: ho.hosts, sessions: ss.sessions, srgb: sg.srgb });
  if (!o.nostart) E.startup(e);
  return e;
}
function learnAll(e) { e.hosts.forEach(function (h) { E.learn(e, h.name); }); }
var M1 = "00:11:22:33:44:01", M2 = "00:11:22:33:44:02", M3 = "00:11:22:33:44:03", M4 = "00:11:22:33:44:04", M5 = "00:11:22:33:44:05";

// ---- parsing
var pe3 = ["PE1", "PE2", "PE3"];
var pv = E.parseEvis("a: evi=10 rt=1:1; b: import=1:1+1:2 export=1:2 pes=PE1+PE2; c:", pe3);
check(!pv.errors.length && pv.evis.a.evi === 10 && pv.evis.b.evi === 200 && pv.evis.b.imp.join() === "1:1,1:2" && pv.evis.c.imp.join() === "65000:300" && pv.evis.b.pes.join() === "PE1,PE2", "parseEvis");
["a: evi=x", "a: foo=1", "", "a: evi=1; a: evi=2", "a: rt=bad", "a: pes=P9", "a: evi=70000"].forEach(function (t) { check(E.parseEvis(t, pe3).errors.length > 0, "EVI rejected: " + t); });
var ph = E.parseHosts("A: PE1 a 00:11:22:33:44:AA ip=10.0.0.1; B: PE2 a", pv.evis, pe3).hosts;
check(ph[0].mac === "00:11:22:33:44:aa" && ph[0].ip === "10.0.0.1" && ph[1].mac === "02:00:00:00:00:02" && ph[1].ip === null, "parseHosts (MAC lower-cased, default MAC)");
["A: P1 a", "A: PE1 zz", "A: PE1 a 00:11", "A: PE1 a ip=300.1.1.1", "A: PE1 a; A: PE2 a", "A: PE1 a 00:11:22:33:44:01; B: PE2 a 00:11:22:33:44:01", "A: PE1 a ff:ff:ff:ff:ff:ff", "A: PE1 a 01:00:5e:00:00:01", "garbage"].forEach(function (t) { check(E.parseHosts(t, pv.evis, ["PE1", "PE2"]).errors.length > 0, "host rejected: " + t); });
check(E.parseHosts("A: PE1 a 00:11:22:33:44:01; B: PE2 b 00:11:22:33:44:01", pv.evis, ["PE1", "PE2"]).errors.length === 0, "the same MAC in two EVIs is allowed");

// ---- Type 3 routes at startup
var e = mk({ nostart: true }), st = E.startup(e);
check(e.nlris.length === 5 && e.nlris.every(function (n) { return n.type === 3; }) && st.length === 5 && E.startup(e).length === 0, "5 Type 3 routes: PE1 (blue, green), PE2 (blue), PE3 (blue, green)");
var n3 = E.type3Nlri(e, "PE1", "blue");
check(n3.key === "3:10.0.0.1:100:10.0.0.1" && n3.label === E.bumLabel(e, "PE1", "blue") && n3.label !== E.evpnLabel(e, "PE1", "blue"), "Type 3 NLRI and BUM label: " + n3.key);
check(!!n3.sim.rib.PE2.best && !!n3.sim.rib.PE3.best && E.floodList(e, "PE1", "blue").map(function (f) { return f.pe; }).join() === "PE2,PE3" && E.floodList(e, "PE1", "green").map(function (f) { return f.pe; }).join() === "PE3", "flood lists: blue to PE2 and PE3, green only to PE3");
var g3 = E.type3Nlri(e, "PE1", "green");
check(!g3.sim.rib.PE2.best && Object.keys(g3.sim.rib.PE2.inn).length === 0 && !E.accepts(e, g3, "PE2").ok && /no EVI of PE2 imports the Route Target 65000:200/.test(E.accepts(e, g3, "PE2").why), "PE2 has no green EVI: it discards the green Type 3 route");
check(E.macTable(e, "PE1", "blue").length === 0, "no MAC learned yet");

// ---- Type 2: learning, advertisement, MAC-VRF
var l1 = E.learn(e, "H1");
var n2 = E.type2Nlri(e, "PE1", E.hostBy(e, "H1"));
check(l1 && l1.seq === 0 && n2.key === "2:10.0.0.1:100:" + M1 + ",10.0.0.1" && n2.label === E.evpnLabel(e, "PE1", "blue") && E.learn(e, "H1") === null && e.learned.H1 === "PE1", "H1 learned at PE1: Type 2 with MAC, IP, label1 " + n2.key);
check(!!n2.sim.rib.PE2.best && !!n2.sim.rib.PE3.best, "the Type 2 route reaches PE2 and PE3");
var t2 = E.macTable(e, "PE2", "blue");
check(t2.length === 1 && t2[0].mac === M1 && t2[0].kind === "remote" && t2[0].egress === "PE1" && t2[0].label === n2.label && t2[0].ip === "10.0.0.1" && t2[0].seq === 0, "MAC-VRF blue at PE2: H1 via PE1");
check(E.macTable(e, "PE1", "blue")[0].kind === "local" && E.arpTable(e, "PE2", "blue")["10.0.0.1"] === M1, "local entry at PE1; the MAC/IP binding at PE2");
// green: same IP 10.0.0.1 for H4 on PE1: no confusion
learnAll(e);
check(E.macTable(e, "PE3", "blue").length === 3 && E.macTable(e, "PE3", "green").length === 2 && E.macTable(e, "PE2", "blue").length === 3, "after learning everything: 3 blue MACs at PE3 and PE2, 2 green at PE3");
check(E.macTable(e, "PE3", "blue").every(function (r) { return [M1, M2, M3].indexOf(r.mac) >= 0; }) && E.arpTable(e, "PE3", "green")["10.0.0.1"] === M4 && E.arpTable(e, "PE3", "blue")["10.0.0.1"] === M1, "the same IP 10.0.0.1 is in two EVIs without any confusion");
var nb = E.type2Nlri(e, "PE1", E.hostBy(e, "H4"));
check(!nb.sim.rib.PE2.best && Object.keys(nb.sim.rib.PE2.inn).length === 0 && E.macTable(e, "PE2", "blue").every(function (r) { return r.mac !== M4; }), "PE2 discards the green Type 2 route (no import RT)");

// ---- forwarding
var u = E.trace(e, "H1", M2);
check(u.kind === "unicast" && u.status === "delivered" && u.delivered.join() === "H2" && u.copies.length === 1 && u.copies[0].nodes.join() === "PE1,P1,P2,PE2", "known unicast H1 -> H2: " + u.copies[0].nodes);
var c = u.copies[0], pl = E.evpnLabel(e, "PE2", "blue");
check(c.hops.length === 3 && c.hops[0].stack.join() === [V.srLabel(e, "P1", "PE2"), pl].join() && c.hops[2].stack.join() === String(pl) && c.label === pl, "labels [Node-SID of PE2, EVI label] then PHP: " + JSON.stringify(c.hops));
var bc = E.trace(e, "H1", E.BCAST);
check(bc.kind === "flood" && bc.status === "delivered" && bc.delivered.sort().join() === "H2,H3" && bc.copies.length === 3 && bc.copies[0].kind === "local" && bc.copies[0].reached.length === 0, "broadcast from H1: ingress replication to PE2 and PE3, not to the green hosts: " + bc.delivered);
var cp = bc.copies.filter(function (x) { return x.to === "PE3"; })[0];
check(cp.kind === "bum" && cp.label === E.bumLabel(e, "PE3", "blue") && cp.hops[cp.hops.length - 1].stack.join() === String(cp.label) && cp.reached.join() === "H3", "the copy to PE3 uses the label of PE3's Type 3 route");
var green = E.trace(e, "H4", E.BCAST);
check(green.copies.length === 2 && green.copies[1].to === "PE3" && green.delivered.join() === "H5", "green broadcast goes only to PE3");
var unk = E.trace(e, "H1", "00:de:ad:be:ef:00");
check(unk.kind === "flood" && unk.status === "dropped" && /flooded copies are all discarded/.test(unk.why) && unk.copies.length === 3, "unknown unicast: flooded, nobody has it");
check(E.trace(e, "H1", M4).status === "dropped" && E.trace(e, "H4", M1).status === "dropped", "isolation: blue and green hosts cannot reach each other");
// local delivery
var e2 = mk({ hosts: "A: PE1 blue 00:11:22:33:44:01; B: PE1 blue 00:11:22:33:44:02; C: PE2 blue 00:11:22:33:44:03" });
check(E.trace(e2, "A", M2).kind === "flood" && E.trace(e2, "A", M2).delivered.join() === "B", "B not learned yet: A's frame is flooded and reaches B on the local port");
E.learn(e2, "B");
var tl = E.trace(e2, "A", M2);
check(tl.kind === "local" && tl.status === "delivered" && tl.copies[0].hops.length === 0, "B learned: local switching, no provider traffic");
// ARP suppression
check(E.arp(e, "H2", "10.0.0.1").suppressed && E.arp(e, "H2", "10.0.0.1").mac === M1 && !E.arp(e, "H2", "10.0.0.77").suppressed && E.arp(e, "H5", "10.0.0.1").mac === M4, "ARP suppression from the MAC/IP routes (per EVI)");

// ---- age out / withdraw
var ao = E.ageOut(e, "H3");
check(ao && !n2.sim.rib.PE3.best === false && E.macTable(e, "PE1", "blue").every(function (r) { return r.mac !== M3; }) && E.trace(e, "H1", M3).kind === "flood" && E.ageOut(e, "H3") === null, "H3 aged out: the Type 2 route is withdrawn everywhere; frames to it are flooded again");
E.learn(e, "H3");
check(E.trace(e, "H1", M3).kind === "unicast", "H3 learned again");

// ---- MAC mobility
check(E.moveHost(e, "H1", "PE2") && E.hostBy(e, "H1").pe === "PE2" && !E.moveHost(e, "H1", "PE2") && !E.moveHost(e, "H1", "P1") && !E.moveHost(e, "H5", "PE2"), "move H1 to PE2 (not to a P router, and H5 cannot move to PE2: no green EVI)");
var lost = E.trace(e, "H3", M1);
check(lost.status === "dropped" && /no longer/.test(lost.why), "before the new route: frames for H1 still go to PE1 and are lost: " + lost.why);
var mv = E.learn(e, "H1"), n2b = E.type2Nlri(e, "PE2", E.hostBy(e, "H1"));
check(mv && mv.seq === 1 && n2b.seq === 1 && n2b.key !== n2.key, "PE2 learns H1: Type 2 with MAC mobility sequence number 1 (the route of PE1 had 0)");
check(!E.active(n2) && e.learned.H1 === "PE2" && n2.movedAway === true && mv.runs.length === 2, "PE1 receives the higher sequence number and withdraws its own route");
var after = E.trace(e, "H3", M1);
check(after.status === "delivered" && after.copies[0].to === "PE2" && E.macTable(e, "PE3", "blue").filter(function (r) { return r.mac === M1; }).length === 1 && E.macTable(e, "PE3", "blue").filter(function (r) { return r.mac === M1; })[0].egress === "PE2", "traffic to H1 now goes to PE2");
// move back: seq 2
E.moveHost(e, "H1", "PE1"); var mb = E.learn(e, "H1");
check(mb.seq === 2 && E.trace(e, "H3", M1).copies[0].to === "PE1" && !E.active(n2b), "moved back: sequence number 2, PE2 withdraws");

// ---- IGP failure: the Node-SID path changes, the labels of the EVI do not
var tr0 = E.trace(e, "H1", M2), fl = E.setLinkUp(e, "P1", "P2", false), tr1 = E.trace(e, "H1", M2);
check(fl && tr1.status === "delivered" && tr1.copies[0].nodes.join() === "PE1,P1,P3,P2,PE2" && tr1.copies[0].label === tr0.copies[0].label, "P1-P2 fails: the path goes through P3 with the same EVI label");
E.setLinkUp(e, "P1", "P2", true);
check(E.trace(e, "H1", M2).copies[0].nodes.join() === "PE1,P1,P2,PE2", "repaired");
E.setLinkUp(e, "P2", "PE2", false);
check(E.trace(e, "H1", M2).status === "dropped" && E.trace(e, "H1", E.BCAST).delivered.join() === "H3", "PE2 cut off: unicast dropped, the flood still reaches H3");
E.setLinkUp(e, "P2", "PE2", true);
// a route learned after a failure
var late = mk(); E.setLinkUp(late, "P2", "PE2", false); E.learn(late, "H2");
check(!late.byKey["2:10.0.0.2:100:" + M2 + ",10.0.0.2"].sim.rib.PE1.best, "a Type 2 route created while PE2 is cut off does not reach the other PEs");
E.setLinkUp(late, "P2", "PE2", true);
check(!!late.byKey["2:10.0.0.2:100:" + M2 + ",10.0.0.2"].sim.rib.PE1.best, "and appears when the link is repaired");
var scst = E.setIgpCost(e, "P1", "P2", 9);
check(scst && E.trace(e, "H1", M2).copies[0].nodes.indexOf("P3") > 0, "cost change moves the Node-SID path");

// ---- iBGP session failure
var es = mk(); learnAll(es);
E.setSession(es, "PE1", "PE3", false);
check(E.macTable(es, "PE3", "blue").every(function (r) { return r.mac !== M1; }) && E.macTable(es, "PE3", "blue").some(function (r) { return r.mac === M2; }), "session PE1-PE3 down: PE3 loses H1's route (and PE1's Type 3 route: floods skip PE1)");
check(E.floodList(es, "PE3", "blue").map(function (f) { return f.pe; }).join() === "PE2", "flood list of PE3 without PE1");
E.setSession(es, "PE1", "PE3", true);
check(E.macTable(es, "PE3", "blue").some(function (r) { return r.mac === M1; }), "session restored");

// ---- route reflector
var er = mk({ rr: "P2" }); learnAll(er);
check(er.sessions.every(function (s) { return s.rr && s.a === "P2"; }) && E.trace(er, "H1", M3).kind === "unicast" && E.trace(er, "H1", E.BCAST).delivered.sort().join() === "H2,H3", "through a route reflector");
var nr = E.type2Nlri(er, "PE1", E.hostBy(er, "H4"));
check(!!nr.sim.rib.P2.best && !nr.sim.rib.PE2.best && E.accepts(er, nr, "P2").ok, "the RR keeps the green route; PE2 still discards it");

// ---- different SRGBs
var esr = mk({ srgb: "16000, P2=20000" }); learnAll(esr);
var ts = E.trace(esr, "H1", M2);
check(ts.copies[0].hops[0].stack[0] === 16000 + esr.net.routers.indexOf("PE2") + 1 && ts.copies[0].hops[1].stack[0] === 20000 + esr.net.routers.indexOf("PE2") + 1, "SRGB 20000 at P2: the Node-SID label is swapped: " + JSON.stringify(ts.copies[0].hops));
check(E.labelTable(esr, "PE2").some(function (r) { return r.label === E.evpnLabel(esr, "PE2", "blue") && /MAC-VRF/.test(r.action); }) && E.labelTable(esr, "PE2").some(function (r) { return /Type 3/.test(r.what) && /flood/.test(r.action); }), "label table of PE2: EVI labels");

// ---- shared Route Targets: two EVIs importing each other's routes (a route target per site)
var ex = mk({ evis: "a: evi=1 import=1:1+1:2 export=1:1; b: evi=2 import=1:2 export=1:2", hosts: "X: PE1 a 00:00:00:00:00:0a; Y: PE2 b 00:00:00:00:00:0b" });
learnAll(ex);
check(E.macTable(ex, "PE1", "a").some(function (r) { return r.mac === "00:00:00:00:00:0b"; }) && !E.macTable(ex, "PE2", "b").some(function (r) { return r.mac === "00:00:00:00:00:0a"; }), "asymmetric import: a imports b's routes, b does not import a's");

// ---- matrix
var mx = E.matrix(e);
check(mx.length === 5 && mx[0].results.H2.ok && mx[0].results.H2.kind === "unicast" && !mx[0].results.H4.ok && mx[3].results.H5.ok, "matrix");

// ---- random networks: delivery follows the Route Targets
var seed = 11; function rnd() { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; }
var bad = 0, runs = 0, nu = 0, nf = 0, nd = 0;
for (var it = 0; it < 150; it++) {
  var NP = 3 + Math.floor(rnd() * 2), pes = ["PE1", "PE2", "PE3", "PE4"].slice(0, NP), rt = pes.concat(["P1", "P2"]), lk = [], used = {};
  function add(a, b) { var k = a < b ? a + b : b + a; if (a === b || used[k]) return; used[k] = 1; lk.push(a + "-" + b + ":" + (1 + Math.floor(rnd() * 4))); }
  for (var i = 1; i < rt.length; i++) add(rt[Math.floor(rnd() * i)], rt[i]);
  add(rt[Math.floor(rnd() * rt.length)], rt[Math.floor(rnd() * rt.length)]);
  var nv = 2 + Math.floor(rnd() * 2), names = ["a", "b", "c"].slice(0, nv), vs = names.map(function (n, k) { var imp = ["1:" + (k + 1)]; if (rnd() < 0.3) imp.push("1:" + ((k + 1) % nv + 1)); return n + ": evi=" + (k + 1) + " import=" + imp.join("+") + " export=1:" + (k + 1); });
  var hs = []; for (var s = 0; s < 6; s++) hs.push("H" + s + ": " + pes[Math.floor(rnd() * NP)] + " " + names[Math.floor(rnd() * nv)] + " 00:00:00:00:00:" + ("0" + (s + 16).toString(16)).slice(-2));
  var re = mk({ links: lk.join(", "), pe: pes.join(", "), evis: vs.join("; "), hosts: hs.join("; "), rr: rnd() < 0.3 ? "P1" : "" });
  runs++;
  re.hosts.forEach(function (h) { if (rnd() < 0.8) E.learn(re, h.name); });
  re.hosts.forEach(function (src) {
    re.hosts.concat([{ name: "BC", mac: E.BCAST }]).forEach(function (d) {
      if (d.name === src.name) return;
      var t = E.trace(re, src.name, d.mac), se = re.evis[src.evi];
      // who should receive: hosts whose PE has an EVI that imports the source's RT... (a flooded frame goes to the PEs whose EVI the source's EVI imports the Type 3 of; here: dst EVI's export matches src import)
      var should = re.hosts.filter(function (h) {
        if (h.name === src.name) return false;
        if (d.name !== "BC" && h.mac !== d.mac) return false;
        if (h.pe === src.pe && h.evi === src.evi) return true;
        return h.evi !== undefined && re.evis[h.evi].exp.some(function (x) { return se.imp.indexOf(x) >= 0; }) && (d.name === "BC" || true) && h.pe !== src.pe;
      });
      if (t.kind === "unicast") nu++; else nf++;
      if (t.status === "delivered") nd++;
      t.delivered.forEach(function (n) { if (!should.some(function (h) { return h.name === n; })) { bad++; print("delivered to " + n + " from " + src.name + " to " + d.name); } });
      if (t.kind === "flood") should.forEach(function (h) { if (t.delivered.indexOf(h.name) < 0) { bad++; print("flood missed " + h.name + " from " + src.name + " to " + d.name + " " + lk.join(",") + "|" + vs.join("|") + "|" + hs.join("|")); } });
    });
  });
}
check(runs === 150 && bad === 0 && nu > 200 && nf > 400 && nd > 400, "random EVPN networks: " + runs + " networks, " + nu + " unicast, " + nf + " flooded, " + nd + " delivered, " + bad + " problems");
print(fails ? "evpn tests: FAILED (" + fails + ")" : "evpn tests: ok");

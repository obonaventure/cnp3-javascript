// run: jsc tests/vpn.js  (from the repository root)
load("sphinx_protodemo/static/routing.js");
load("sphinx_protodemo/static/bgp.js");
load("sphinx_protodemo/static/ibgp.js");
load("sphinx_protodemo/static/vpn.js");
var I = ProtoDemo.ibgp, V = ProtoDemo.vpn, R = ProtoDemo.routing, fails = 0;
function check(c, m) { if (!c) { fails++; print("FAIL: " + m); } }
function mk(o) {
  o = o || {};
  var n = R.parseTopology(o.links || V.DEFAULT_LINKS), pe = V.parseList(o.pe || V.DEFAULT_PE, n.routers, "PE"), rr = V.parseList(o.rr || "", n.routers, "RR");
  var vr = V.parseVrfs(o.vrfs || V.DEFAULT_VRFS), st = V.parseSites(o.sites || V.DEFAULT_SITES, vr.vrfs, pe.list), ss = V.buildSessions(o.sessions || "", pe.list, rr.list);
  var errs = [n, pe, rr, vr, st, ss].reduce(function (a, x) { return a.concat(x.errors); }, []);
  check(!errs.length, "parse: " + errs.join("; "));
  var v = V.makeVpn(n, { pes: pe.list, rrs: rr.list, vrfs: vr.vrfs, order: vr.order, sites: st.sites, sessions: ss.sessions });
  return v;
}
function on(v, ce) { var r = V.originate(v, ce, true); return r; }
function all(v) { v.sites.forEach(function (s) { on(v, s.id); }); }

// ---- parsing
var pv = V.parseVrfs("red: rd=65000:1 rt=65000:1; blue: rd=65000:2 import=65000:2+65000:9 export=65000:2; green: rd=1.2.3.4:5");
check(!pv.errors.length && pv.vrfs.red.imp.join() === "65000:1" && pv.vrfs.red.exp.join() === "65000:1" && pv.vrfs.blue.imp.join() === "65000:2,65000:9" && pv.vrfs.blue.exp.join() === "65000:2" && pv.vrfs.green.imp.join() === "1.2.3.4:5" && pv.order.join() === "red,blue,green", "parseVrfs");
check(V.parseVrfs("red: rd=x").errors.length === 1 && V.parseVrfs("red: foo=1").errors.length === 1 && V.parseVrfs("").errors.length === 1 && V.parseVrfs("red: rd=1:1; red: rd=1:2").errors.length === 1, "parseVrfs errors");
check(V.parseVrfs("a: ").vrfs.a.rd === "65000:1", "default RD");
var ps = V.parseSites("C1: PE1 red 10.0.0.0/8 10.1.0.0/24 as=7 med=3 lp=150", pv.vrfs, ["PE1"]).sites[0];
check(ps.ce === "C1" && ps.pe === "PE1" && ps.vrf === "red" && ps.prefixes.length === 2 && ps.as === 7 && ps.med === 3 && ps.lp === 150, "parseSites");
["C1: PE9 red 10.0.0.0/8", "C1: PE1 nope 10.0.0.0/8", "C1: PE1 red 10.0.0.0/33", "C1: PE1 red 300.0.0.0/8", "C1: PE1 red", "C1: PE1 red 10.0.0.0/8; C1: PE1 red 10.1.0.0/16", "garbage"].forEach(function (t) { check(V.parseSites(t, pv.vrfs, ["PE1"]).errors.length > 0, "site rejected: " + t); });
check(V.inPrefix("10.1.0.7", "10.1.0.0/24") && !V.inPrefix("10.2.0.7", "10.1.0.0/24") && V.inPrefix("1.2.3.4", "0.0.0.0/0") && V.inPrefix("10.1.0.1", "10.1.0.1/32") && V.sampleAddr("10.1.0.0/24") === "10.1.0.1" && V.sampleAddr("10.1.0.5/32") === "10.1.0.5", "prefix helpers");

// ---- the default network: red and blue use the same prefix 10.1.0.0/24
var v = mk();
check(v.nlris.length === 5 && v.nlris.map(function (n) { return n.key; }).indexOf("65000:1:10.1.0.0/24") >= 0 && v.nlris.map(function (n) { return n.key; }).indexOf("65000:2:10.1.0.0/24") >= 0, "VPN-IPv4 NLRIs: the RD makes the two 10.1.0.0/24 distinct: " + v.nlris.map(function (n) { return n.key; }));
check(v.sessions.length === 3, "iBGP mesh between the 3 PEs");
all(v);
var t1 = V.vrfTable(v, "PE1", "red");
check(t1.map(function (r) { return r.prefix + ":" + r.kind; }).join() === "10.1.0.0/24:CE,10.2.0.0/24:BGP,10.3.0.0/24:BGP", "PE1 VRF red: its own CE and the two remote red prefixes: " + t1.map(function (r) { return r.prefix + ":" + r.kind; }));
var t1b = V.vrfTable(v, "PE1", "blue");
check(t1b.map(function (r) { return r.prefix + ":" + r.kind; }).join() === "10.1.0.0/24:CE,10.5.0.0/24:BGP", "PE1 VRF blue: its CE4 and CE5's prefix; no red route");
check(V.vrfTable(v, "PE2", "red").length === 3 && V.vrfsAt(v, "PE2").join() === "red", "PE2 has only the VRF red");
// RT filter: PE2 has no blue VRF: it discards the blue routes (nothing stored)
var nb = v.nlris.filter(function (n) { return n.key === "65000:2:10.5.0.0/24"; })[0];
check(!nb.sim.rib.PE2.best && Object.keys(nb.sim.rib.PE2.inn).length === 0 && !!nb.sim.rib.PE1.best, "PE2 discards the blue VPN-IPv4 route (no import RT) and PE1 keeps it");
var ac = V.accepts(v, nb, "PE2", "PE3");
check(!ac.ok && /no VRF of PE2 imports the Route Target 65000:2/.test(ac.why), "reason: " + ac.why);
check(V.accepts(v, nb, "PE1", "PE3").ok, "PE1 accepts it");
// labels
check(V.vpnLabel(v, "PE2", "red") === 1021 && V.vpnLabel(v, "PE1", "blue") === 1012 && V.srLabel(v, "P1", "PE2") !== V.srLabel(v, "P1", "PE3"), "VPN labels per PE and VRF");
// SR labels: SRGB start of the receiver + index of the egress (position + 1); PE2 is the 4th router of the default topology
check(V.srLabel(v, "P1", "PE2") === 16000 + v.net.routers.indexOf("PE2") + 1 && V.parseSrgb("16000, P2=20000", v.net.routers).srgb.P2 === 20000 && V.parseSrgb("P9=1000", v.net.routers).errors.length === 1 && V.parseSrgb("x", v.net.routers).errors.length === 1, "SR labels and SRGB parsing");
// forwarding: CE1 -> 10.2.0.1
var tr = V.trace(v, "CE1", "10.2.0.1");
check(tr.status === "delivered" && tr.ce === "CE2" && tr.nodes.join() === "CE1,PE1,P1,P2,PE2,CE2" && tr.label === V.vpnLabel(v, "PE2", "red"), "CE1 -> CE2: " + tr.nodes.join("-"));
check(tr.hops.length === 3 && tr.hops[0].stack.join() === [V.srLabel(v, "P1", "PE2"), tr.label].join() && tr.hops[1].stack.join() === [V.srLabel(v, "P2", "PE2"), tr.label].join() && tr.hops[2].stack.join() === String(tr.label), "label stacks: transport label swapped hop by hop, popped by the penultimate hop, VPN label unchanged: " + JSON.stringify(tr.hops));
// overlapping addresses
var tr2 = V.trace(v, "CE2", "10.1.0.1"), tr3 = V.trace(v, "CE5", "10.1.0.1"), tr4 = V.trace(v, "CE3", "10.1.0.1");
check(tr2.ce === "CE1" && tr3.ce === "CE4" && tr4.ce === "CE1", "the same address 10.1.0.1 reaches CE1 from the red sites and CE4 from the blue ones: " + [tr2.ce, tr3.ce, tr4.ce]);
// isolation
var tr5 = V.trace(v, "CE1", "10.5.0.1"), tr6 = V.trace(v, "CE5", "10.2.0.1");
check(tr5.status === "dropped" && /VRF red/.test(tr5.why) && tr6.status === "dropped" && /VRF blue/.test(tr6.why), "isolation: a red site cannot reach a blue site: " + tr5.why);
// local delivery in the same PE
var tr7 = V.trace(v, "CE1", "10.1.0.9");
check(tr7.status === "delivered" && tr7.ce === "CE1" && tr7.hops.length === 0, "an address of the own site is delivered locally");
// matrix
var mx = V.matrix(v);
check(mx.prefixes.length === 4 && mx.rows.length === 5 && mx.rows[0].results["10.2.0.0/24"].ce === "CE2", "matrix: " + mx.prefixes.join());
// withdraw
V.originate(v, "CE2", false);
check(V.trace(v, "CE1", "10.2.0.1").status === "dropped" && V.vrfTable(v, "PE1", "red").length === 2, "CE2 withdraws: the route disappears from the other VRFs");
on(v, "CE2");
check(V.trace(v, "CE1", "10.2.0.1").status === "delivered", "and comes back");
check(V.originate(v, "CE2", true) === null && V.originate(v, "CE9", true) === null, "no-ops");

// ---- different SRGBs: the Node-SID label is swapped at the boundary
var vs = mk(); vs.srgb = V.parseSrgb("16000, P2=20000", vs.net.routers).srgb; all(vs);
var ts = V.trace(vs, "CE1", "10.2.0.1");
check(ts.hops[0].stack[0] === 16000 + vs.net.routers.indexOf("PE2") + 1 && ts.hops[1].stack[0] === 20000 + vs.net.routers.indexOf("PE2") + 1 && ts.hops[2].stack.length === 1, "SRGB of P2 is 20000: the label towards P2 uses it: " + JSON.stringify(ts.hops));
check(V.labelTable(vs, "P1").some(function (r) { return /Node-SID of PE2/.test(r.what) && /swap 20/.test(r.action); }) && V.labelTable(v, "P1").some(function (r) { return /Node-SID of PE2/.test(r.what) && /same label/.test(r.action); }), "label table: swap with different SRGBs, same label otherwise");

// ---- IGP failure: the transport path changes, the VPN label does not
var f = V.setLinkUp(v, "P1", "P2", false);
var trf = V.trace(v, "CE1", "10.2.0.1");
check(f && trf.status === "delivered" && trf.nodes.join() === "CE1,PE1,P1,P3,P2,PE2,CE2" && trf.label === tr.label, "P1-P2 fails: the packets go through P3, same VPN label: " + trf.nodes.join("-"));
V.setLinkUp(v, "P1", "P2", true);
check(V.trace(v, "CE1", "10.2.0.1").nodes.join() === tr.nodes.join(), "repaired");
V.setLinkUp(v, "P2", "PE2", false);
var tpart = V.trace(v, "CE1", "10.2.0.1");
check(tpart.status === "dropped", "PE2 cut off: dropped (" + tpart.why + ")");
V.setLinkUp(v, "P2", "PE2", true);
var fc = V.setIgpCost(v, "P1", "P2", 9);
check(fc && V.trace(v, "CE1", "10.2.0.1").nodes.indexOf("P3") > 0, "cost change: P1-P2 9: via P3");

// ---- route reflector in the core (P2): P2 keeps every VPN route, the PEs get them from it
var vr2 = mk({ rr: "P2" });
check(vr2.sessions.length === 3 && vr2.sessions.every(function (s) { return s.rr && s.a === "P2"; }), "RR P2 with the 3 PEs as clients");
all(vr2);
var nb2 = vr2.nlris.filter(function (n) { return n.key === "65000:2:10.5.0.0/24"; })[0];
check(!!nb2.sim.rib.P2.best && Object.keys(nb2.sim.rib.PE2.inn).length === 0 && V.trace(vr2, "CE4", "10.5.0.1").ce === "CE5" && V.trace(vr2, "CE1", "10.3.0.1").ce === "CE3", "the RR keeps the blue route (no filtering); PE2 still discards it; the VPNs work through the RR");
check(V.accepts(vr2, nb2, "P2", "PE3").ok && /route reflector/.test(V.accepts(vr2, nb2, "P2", "PE3").why), "RR accepts everything");

// ---- hub and spoke with Route Targets: spokes only see the hub
var hs = mk({ vrfs: "hub: rd=65000:1 import=65000:2 export=65000:1; spoke: rd=65000:2 import=65000:1 export=65000:2", sites: "H: PE1 hub 10.0.0.0/16; S1: PE2 spoke 10.1.0.0/24; S2: PE3 spoke 10.2.0.0/24" });
all(hs);
check(V.trace(hs, "S1", "10.0.0.1").ce === "H" && V.trace(hs, "H", "10.1.0.1").ce === "S1" && V.trace(hs, "H", "10.2.0.1").ce === "S2", "hub <-> spokes");
check(V.trace(hs, "S1", "10.2.0.1").status === "dropped" && /VRF spoke/.test(V.trace(hs, "S1", "10.2.0.1").why), "spoke to spoke: no route (the spokes do not import each other's Route Target)");
// extranet: a shared services VRF
var ex = mk({ vrfs: "red: rd=65000:1 import=65000:1+65000:9 export=65000:1; blue: rd=65000:2 import=65000:2+65000:9 export=65000:2; shared: rd=65000:9 import=65000:1+65000:2 export=65000:9", sites: "A: PE1 red 10.1.0.0/24; B: PE2 blue 10.2.0.0/24; S: PE3 shared 10.9.0.0/24" });
all(ex);
check(V.trace(ex, "A", "10.9.0.1").ce === "S" && V.trace(ex, "B", "10.9.0.1").ce === "S" && V.trace(ex, "S", "10.1.0.1").ce === "A" && V.trace(ex, "A", "10.2.0.1").status === "dropped", "extranet: both customers reach the shared services, not each other");

// ---- the same RD for two VRFs with the same prefix on different PEs: one NLRI with two origins (the VPNs leak into each other's decision)
var sr = mk({ vrfs: "red: rd=65000:1 rt=65000:1; blue: rd=65000:1 rt=65000:2", sites: "A: PE1 red 10.1.0.0/24; B: PE3 blue 10.1.0.0/24" });
check(sr.nlris.length === 1 && sr.nlris[0].origins.length === 2, "the same RD and prefix: a single NLRI, the two routes compete in the decision process");
var sre = mk({ vrfs: "red: rd=65000:1 rt=65000:1; blue: rd=65000:1 rt=65000:2", sites: "A: PE1 red 10.1.0.0/24; B: PE1 blue 10.1.0.0/24" });
check(sre.errors.length === 1 && /different RDs/.test(sre.errors[0]), "same RD, same prefix, same PE: reported: " + sre.errors);
// multihoming: one prefix behind two PEs (same VRF): the BGP decision (IGP cost) picks the closer egress
var mh = mk({ vrfs: "red: rd=65000:1 rt=65000:1", sites: "A: PE1 red 10.1.0.0/24; B: PE3 red 10.1.0.0/24; C: PE2 red 10.2.0.0/24" });
all(mh);
var tmh = V.trace(mh, "C", "10.1.0.1");
check(mh.nlris.length === 2 && tmh.status === "delivered" && tmh.ce === "A", "multihomed prefix: PE2 picks the closest egress (PE1, IGP 4 vs 4?): " + tmh.ce + " " + tmh.nodes.join("-"));
// LOCAL_PREF from the CE decides first
var mh2 = mk({ vrfs: "red: rd=65000:1 rt=65000:1", sites: "A: PE1 red 10.1.0.0/24 lp=100; B: PE3 red 10.1.0.0/24 lp=200; C: PE2 red 10.2.0.0/24" });
all(mh2);
check(V.trace(mh2, "C", "10.1.0.1").ce === "B", "LOCAL_PREF 200 at PE3 wins over the IGP distance");
// longest prefix match in the VRF
var lm = mk({ vrfs: "red: rd=65000:1 rt=65000:1", sites: "A: PE1 red 10.0.0.0/8; B: PE2 red 10.1.0.0/16; C: PE3 red 10.1.2.0/24" });
all(lm);
check(V.trace(lm, "A", "10.1.2.9").ce === "C" && V.trace(lm, "A", "10.1.9.9").ce === "B" && V.trace(lm, "B", "10.200.0.1").ce === "A", "longest prefix match");

// ---- random VPN networks: delivery follows the Route Targets
var seed = 7; function rnd() { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; }
var bad = 0, nd = 0, ndrop = 0, runs = 0;
for (var it = 0; it < 300; it++) {
  var NP = 3 + Math.floor(rnd() * 2), pes = ["PE1", "PE2", "PE3", "PE4"].slice(0, NP), ps2 = ["P1", "P2"], rt = pes.concat(ps2), lk = [], used = {};
  function add(a, b) { var k = a < b ? a + b : b + a; if (a === b || used[k]) return; used[k] = 1; lk.push(a + "-" + b + ":" + (1 + Math.floor(rnd() * 4))); }
  for (var i = 1; i < rt.length; i++) add(rt[Math.floor(rnd() * i)], rt[i]);
  add(rt[Math.floor(rnd() * rt.length)], rt[Math.floor(rnd() * rt.length)]);
  var nv = 2 + Math.floor(rnd() * 2), vs = [], vnames = ["a", "b", "c"].slice(0, nv);
  vnames.forEach(function (n, k) {
    var imp = [100 + k]; if (rnd() < 0.4) imp.push(100 + (k + 1) % nv);
    vs.push(n + ": rd=65000:" + (k + 1) + " import=" + imp.map(function (x) { return "1:" + x; }).join("+") + " export=1:" + (100 + k));
  });
  var sts = [], pf = ["10.1.0.0/24", "10.2.0.0/24", "10.3.0.0/24"];
  for (var s = 0; s < 6; s++) { var pr = pes[Math.floor(rnd() * NP)], vn = vnames[Math.floor(rnd() * nv)]; sts.push("S" + s + ": " + pr + " " + vn + " " + pf[Math.floor(rnd() * 3)]); }
  var rv = mk({ links: lk.join(", "), pe: pes.join(", "), vrfs: vs.join("; "), sites: sts.join("; "), rr: rnd() < 0.3 ? "P1" : "" });
  if (rv.errors.length) continue;
  runs++;
  rv.sites.forEach(function (st) { if (rnd() < 0.85) V.originate(rv, st.ce, true); });
  rv.sites.forEach(function (src) {
    ["10.1.0.1", "10.2.0.1", "10.3.0.1"].forEach(function (addr) {
      var t = V.trace(rv, src.ce, addr);
      var srcVrf = rv.vrfs[src.vrf], cand = rv.sites.filter(function (d) {
        return rv.on[d.ce] && d.prefixes.some(function (p) { return V.inPrefix(addr, p); }) && (d.ce === src.ce || rv.vrfs[d.vrf].exp.some(function (x) { return srcVrf.imp.indexOf(x) >= 0; }) || (d.pe === src.pe && d.vrf === src.vrf));
      });
      if (t.status === "delivered") {
        nd++;
        if (!cand.some(function (d) { return d.ce === t.ce; })) { bad++; print("delivered to a CE that should not be reachable " + src.ce + " " + addr + " -> " + t.ce); }
        if (t.nodes[0] !== src.ce || t.nodes[t.nodes.length - 1] !== t.ce) bad++;
        t.hops.forEach(function (h, k) { if (h.stack.length !== (k === t.hops.length - 1 ? 1 : 2)) bad++; });
      } else {
        ndrop++;
        if (cand.length) { bad++; print("dropped although a CE is reachable " + src.ce + " " + addr + " cand " + cand.map(function (d) { return d.ce; }) + " " + t.why + " " + lk.join(",") + vs.join("|") + sts.join("|")); }
      }
    });
  });
}
check(runs > 100 && bad === 0 && nd > 300 && ndrop > 300, "random VPN networks: " + runs + " networks, " + nd + " delivered, " + ndrop + " dropped, " + bad + " problems");

// ---- a CE attached to two PEs (multihoming), with a route reflector: same RD or different RDs
var dh = V.parseSites("CE1: PE1 red 10.1.0.0/24 | PE2 red 10.1.0.0/24 med=10; CE3: PE3 red 10.3.0.0/24", V.parseVrfs("red: rd=65000:1 rt=65000:1").vrfs, ["PE1", "PE2", "PE3"]);
check(!dh.errors.length && dh.sites.length === 3 && dh.sites[0].id === "CE1@PE1" && dh.sites[1].id === "CE1@PE2" && dh.sites[2].id === "CE3" && dh.sites[0].att === 2 && dh.sites[2].att === 1 && dh.sites[0].as === dh.sites[1].as && dh.sites[1].med === 10 && dh.sites[0].med === 0 && dh.sites[2].as === dh.sites[0].as + 1, "multihomed CE: attachments, ids, same AS, own med");
check(/attached twice/.test(V.parseSites("CE1: PE1 red 10.1.0.0/24 | PE1 red 10.1.0.0/24", V.parseVrfs("red: rd=1:1").vrfs, ["PE1"]).errors.join()) && /not a PE/.test(V.parseSites("CE1: PE1 red 10.1.0.0/24 | P9 red 10.1.0.0/24", V.parseVrfs("red: rd=1:1").vrfs, ["PE1"]).errors.join()) && /no prefix on its attachment to PE2/.test(V.parseSites("CE1: PE1 red 10.1.0.0/24 | PE2 red", V.parseVrfs("red: rd=1:1").vrfs, ["PE1", "PE2"]).errors.join()), "multihoming errors");
var RRL = "PE1-P1:1, PE2-P1:3, PE3-P1:1";   // P1 is the route reflector; PE3 is closer to PE1 than to PE2
function ncands(v, key, r) { var n = v.nlris.filter(function (x) { return x.key === key; })[0]; return n ? n.sim.rib[r].cands.length : -1; }
var same = mk({ links: RRL, pe: "PE1, PE2, PE3", rr: "P1", vrfs: "red: rd=65000:1 rt=65000:1", sites: "CE1: PE1 red 10.1.0.0/24 | PE2 red 10.1.0.0/24; CE3: PE3 red 10.3.0.0/24" });
check(same.nlris.length === 2 && same.nlris.filter(function (x) { return x.prefix === "10.1.0.0/24"; })[0].origins.length === 2, "same RD: one VPN-IPv4 NLRI with two origins (PE1 and PE2)");
all(same);
check(ncands(same, "65000:1:10.1.0.0/24", "P1") === 2 && ncands(same, "65000:1:10.1.0.0/24", "PE3") === 1, "same RD: the route reflector receives both routes but reflects only its best one: PE3 learns a single path");
var tS = V.vrfTable(same, "PE3", "red").filter(function (r) { return r.prefix === "10.1.0.0/24"; })[0];
check(tS && tS.egress === "PE1" && tS.others.length === 0, "same RD: PE3 only knows PE1 (no backup path)");
check(V.trace(same, "CE3", "10.1.0.5").status === "delivered" && V.trace(same, "CE3", "10.1.0.5").egress === "PE1", "same RD: traffic of CE3 goes through PE1");
var sameMed = mk({ links: RRL, pe: "PE1, PE2, PE3", rr: "P1", vrfs: "red: rd=65000:1 rt=65000:1", sites: "CE1: PE1 red 10.1.0.0/24 | PE2 red 10.1.0.0/24 med=10; CE3: PE3 red 10.3.0.0/24" }); all(sameMed);
check(ncands(sameMed, "65000:1:10.1.0.0/24", "P1") === 1 && ncands(sameMed, "65000:1:10.1.0.0/24", "PE2") === 2, "same RD with a worse MED at PE2: PE2 prefers the route of PE1 (lower MED) over its own eBGP route, so it does not advertise its own route: the RR never sees it");
V.originate(same, "CE1@PE1", false);
var tS2 = V.vrfTable(same, "PE3", "red").filter(function (r) { return r.prefix === "10.1.0.0/24"; })[0];
check(tS2 && tS2.egress === "PE2" && V.trace(same, "CE3", "10.1.0.5").egress === "PE2" && V.trace(same, "CE3", "10.1.0.5").ce === "CE1" && V.trace(same, "CE3", "10.1.0.5").cid === "CE1@PE2", "same RD: after the withdrawal at PE1 the RR reflects the route of PE2");
var diff = mk({ links: RRL, pe: "PE1, PE2, PE3", rr: "P1", vrfs: "red1: rd=65000:1 rt=65000:1; red2: rd=65000:11 rt=65000:1", sites: "CE1: PE1 red1 10.1.0.0/24 | PE2 red2 10.1.0.0/24 med=10; CE3: PE3 red1 10.3.0.0/24" });
check(diff.nlris.filter(function (x) { return x.prefix === "10.1.0.0/24"; }).length === 2, "different RDs: two VPN-IPv4 NLRIs for the same prefix");
all(diff);
check(ncands(diff, "65000:1:10.1.0.0/24", "PE3") === 1 && ncands(diff, "65000:11:10.1.0.0/24", "PE3") === 1, "different RDs: the RR reflects both routes, PE3 learns both");
var tD = V.vrfTable(diff, "PE3", "red1").filter(function (r) { return r.prefix === "10.1.0.0/24"; })[0];
check(tD && tD.others.length === 1 && tD.egress === "PE1" && tD.others[0].egress === "PE2", "different RDs: PE3 has a best path (PE1) and a backup (PE2)");
V.originate(diff, "CE1@PE1", false);
var tD2 = V.vrfTable(diff, "PE3", "red1").filter(function (r) { return r.prefix === "10.1.0.0/24"; })[0];
check(tD2 && tD2.egress === "PE2" && tD2.others.length === 0 && V.trace(diff, "CE3", "10.1.0.5").status === "delivered", "different RDs: after the withdrawal PE3 uses the backup it already had");
// the CE selects its attachment: by name = the first one that is up
var sNm = V.siteOf(diff, "CE1"); check(sNm.id === "CE1@PE2" && V.siteOf(diff, "CE1@PE1").id === "CE1@PE1", "siteOf: by id, or by name (first attachment that is up)");
check(V.trace(diff, "CE1@PE2", "10.3.0.1").status === "delivered" && V.trace(diff, "CE1@PE2", "10.3.0.1").nodes[0] === "CE1@PE2", "a multihomed CE sends through the chosen attachment");
print(fails ? "vpn tests: FAILED (" + fails + ")" : "vpn tests: ok");

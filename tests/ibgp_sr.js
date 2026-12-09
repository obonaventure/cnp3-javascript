// run: jsc tests/ibgp_sr.js  (from the repository root)
load("sphinx_protodemo/static/routing.js");
load("sphinx_protodemo/static/bgp.js");
load("sphinx_protodemo/static/ibgp.js");
load("sphinx_protodemo/static/ibgp_sr.js");
var I = ProtoDemo.ibgp, S = ProtoDemo.ibgpsr, R = ProtoDemo.routing, fails = 0;
function check(c, m) { if (!c) { fails++; print("FAIL: " + m); } }
function mk(o) {
  o = o || {};
  var n = R.parseTopology(o.links || S.DEFAULT_LINKS), ex = I.parseExternal(o.external || S.DEFAULT_EXTERNAL, n.routers), co = S.parseCore(o.core === undefined ? S.DEFAULT_CORE : o.core, n.routers);
  var bgpR = n.routers.filter(function (r) { return co.core.indexOf(r) < 0; }), ss = I.parseSessions(o.sessions || "mesh", bgpR);
  var sg = S.parseSrgb(o.srgb || "", n.routers), ns = S.parseNodeSids(o.nodesids || "", n.routers), ps = S.parsePrefixSid(o.prefixsid, ex.external.map(function (e) { return e.router; }));
  check(![n, ex, co, ss, sg, ns, ps].some(function (x) { return x.errors.length; }), "parse: " + [n, ex, co, ss, sg, ns, ps].map(function (x) { return x.errors.join(";"); }).join("|"));
  return S.makeSim(n, ex.external, ss.sessions, { core: co.core, srgb: sg.srgb, idx: ns.idx, attrs: ps.attrs, osrgb: o.osrgb !== false });
}
function inj(s, r) { return I.run(s, I.inject(s, r, true).msgs); }

// ---- parsing
var r7 = ["C1", "C2", "C3", "E1", "E2", "E3", "I1"];
check(S.parseCore("C1, C2", r7).core.join() === "C1,C2" && S.parseCore("Z", r7).errors.length === 1 && S.parseCore(r7.join(","), r7).errors.length === 1, "parseCore");
var sg = S.parseSrgb("C2=20000+4000", r7);
check(sg.srgb.C1.start === 16000 && sg.srgb.C1.size === 8000 && sg.srgb.C2.start === 20000 && sg.srgb.C2.size === 4000 && !sg.errors.length && S.parseSrgb("C1=10+5", r7).errors.length === 1 && S.parseSrgb("C1=x", r7).errors.length === 1 && S.parseSrgb("Z=16000+10", r7).errors.length === 1, "parseSrgb");
var nsd = S.parseNodeSids("E1=50", r7);
check(nsd.idx.C1 === 1 && nsd.idx.E1 === 50 && nsd.idx.I1 === 7 && !nsd.errors.length && S.parseNodeSids("C1=2", r7).errors.length === 1, "parseNodeSids (default 1..n, duplicates rejected)");
var ps = S.parsePrefixSid("", ["E1", "E2"]);
check(ps.attrs.E1.index === 100 && ps.attrs.E2.index === 100, "default label index 100");
var ps2 = S.parsePrefixSid("200, E2=none, E1=7", ["E1", "E2", "E3"]);
check(ps2.attrs.E1.index === 7 && ps2.attrs.E2.kind === "none" && ps2.attrs.E3.index === 200 && S.parsePrefixSid("E9=1", ["E1"]).errors.length === 1 && S.parsePrefixSid("abc", ["E1"]).errors.length === 1, "parsePrefixSid");

// ---- labels
var s = mk();
check(S.nodeLabel(s, "C1", "E3") === 16000 + s.sr.idx.E3 && s.sr.idx.E3 === 6, "Node-SID label = SRGB of the receiving router + index of the destination");
var s2 = mk({ srgb: "C1=20000+8000" });
check(S.nodeLabel(s2, "C1", "E3") === 20006 && S.nodeLabel(s2, "C2", "E3") === 16006, "different SRGBs: the label of the same Node-SID differs per router");
var inf = S.egressInfo(s, "E1");
check(inf.status === "acceptable" && inf.label === 16100 && inf.index === 100 && inf.osrgb.start === 16000 && inf.osrgb.size === 8000, "egress label = SRGB start + index: " + JSON.stringify(inf));
var infb = S.egressInfo(mk({ srgb: "E1=20000+8000" }), "E1");
check(infb.label === 20100 && infb.status === "acceptable", "the egress uses its own SRGB");
var infc = S.egressInfo(mk({ prefixsid: "E1=9000" }), "E1");
check(infc.status === "conflicting" && infc.label >= 30000 && infc.index === 9000 && /outside the SRGB/.test(infc.why), "index outside the SRGB: conflicting, dynamic label: " + JSON.stringify(infc));
var infn = S.egressInfo(mk({ prefixsid: "E1=none" }), "E1");
check(infn.status === "absent" && infn.index === null && infn.osrgb === null && infn.label >= 30000, "no attribute: dynamic label, no index");
check(S.egressInfo(mk({ osrgb: false }), "E1").osrgb === null && S.egressInfo(mk({ osrgb: false }), "E1").label === 16100, "Originator SRGB TLV optional");
check(S.egressInfo(mk({ prefixsid: "E1=9000" }), "E1").osrgb !== null, "a conflicting attribute is still propagated (with its Originator SRGB)");
// ingress view: own SRGB differs; consistency check with the Originator SRGB
var s3 = mk({ srgb: "I1=20000+8000" }), v = S.ingressView(s3, "I1", "E1");
check(v.nlri === 16100 && v.ownLabel === 20100 && /consistent/.test(v.check), "I1 would derive 20100 with its SRGB but uses the NLRI label 16100: " + JSON.stringify(v));

// ---- the BGP-free core: no sessions, no BGP state in the core; SR forwarding through it
var sa = mk();
check(sa.sessions.length === 6 && sa.sessions.every(function (x) { return ["C1", "C2", "C3"].indexOf(x.a) < 0 && ["C1", "C2", "C3"].indexOf(x.b) < 0; }), "mesh among the 4 BGP routers only");
inj(sa, "E1"); inj(sa, "E2"); inj(sa, "E3");
["C1", "C2", "C3"].forEach(function (c) { check(sa.rib[c].best === null && Object.keys(sa.rib[c].inn).length === 0, c + " learns nothing (BGP-free)"); });
check(sa.rib.I1.best && sa.rib.I1.best.egress === "E2", "I1 prefers E2 (MED 10 < 20 for AS 100; E3's route from AS 200 loses to the lower IGP cost / router ID: " + sa.rib.I1.best.egress + ")");
var tp = S.srPath(sa, "I1");
check(tp.status === "ok" && tp.exit === sa.rib.I1.best.egress && tp.path[0] === "I1" && tp.path[tp.path.length - 1] === tp.exit, "SR path from I1 reaches the egress: " + tp.path.join("-"));
check(tp.hops.every(function (h, i) { return i === tp.hops.length - 1 ? h.stack.length === 1 : h.stack.length === 2 && h.stack[0] === S.nodeLabel(sa, h.to, tp.egress) && h.stack[1] === tp.bgpLabel; }) && tp.hops[tp.hops.length - 1].stack[0] === tp.bgpLabel, "label stacks: [Node-SID(egress) as seen by the next router, BGP label], penultimate hop popping: " + JSON.stringify(tp.hops));
var cnt = S.tracePaths(sa, "sr").counts;
check(cnt.ok === 4 && cnt.blackhole === 0 && cnt.loop === 0, "SR forwarding: every BGP router reaches the exit: " + JSON.stringify(cnt));
// plain IP forwarding in the same network: the core drops the packets
var ip = S.tracePaths(sa, "ip");
check(ip.results.I1.status === "blackhole" && ip.results.I1.at === "C1" && ip.counts.blackhole >= 1, "plain IP: I1's packets are dropped by the BGP-free C1: " + JSON.stringify(ip.results.I1.status + ip.results.I1.at));
// core routers are not sources
check(Object.keys(S.tracePaths(sa, "sr").results).join() === "E1,E2,E3,I1" && S.srPath(sa, "C1").status === "noroute", "core routers do not originate traffic");
// label table: Node-SIDs (swap / pop) and the BGP label at the egress
var lt = S.labelTable(sa, "C1");
check(lt.length === Object.keys(sa.igp.C1).length && lt.some(function (r) { return r.what === "Node-SID(E1)" && r.label === 16000 + sa.sr.idx.E1 && /pop/.test(r.action); }) && lt.some(function (r) { return r.what === "Node-SID(E3)" && /swap/.test(r.action); }), "label table of C1");
var le = S.labelTable(sa, "E1");
check(le.some(function (r) { return r.what === "BGP label of the prefix" && r.label === 16100 && /external neighbour/.test(r.action); }), "BGP label at the egress: pop, forward to the external neighbour");
// the penultimate hop pops the transport label: the egress receives only the BGP label
var e1only = mk(); inj(e1only, "E1");
var p1 = S.srPath(e1only, "I1");
check(p1.exit === "E1" && p1.hops.length === 2 && p1.hops[0].stack.length === 2 && p1.hops[1].stack.length === 1 && p1.hops[1].stack[0] === 16100, "I1 -> C1 -> E1: 2 labels on the first link, only the BGP label on the last");
// the ingress is itself the egress
var ie = S.srPath(e1only, "E1");
check(ie.status === "ok" && ie.hops.length === 0 && ie.exit === "E1", "E1 exits directly");
// an IGP failure reroutes the SR path (Node-SID follow the IGP); a partition: blackhole at the source, sessions cut
var sf = mk(); inj(sf, "E3");
var before = S.srPath(sf, "I1").path.join("-");
var lf = I.setLinkUp(sf, "C2", "C3", false); I.run(sf, lf.msgs);
var after = S.srPath(sf, "I1");
check(after.status === "ok" && after.exit === "E3" && before.length > 0, "link failure inside the core: the IGP reroutes the SR path: " + before + " -> " + after.path.join("-"));
var lf2 = I.setLinkUp(sf, "C1", "C3", false); I.run(sf, lf2.msgs);
check(sf.sessions.some(function (x) { return !x.up; }) && S.srPath(sf, "I1").status !== "ok", "partition: the sessions towards E3 go down");
// SR still works with route reflectors: E1 and E2 clients of I1
var rr = mk({ sessions: "I1>E1, I1>E2, I1>E3" });
inj(rr, "E1"); inj(rr, "E2");
check(S.srPath(rr, "E3").status === "ok" && ["E1", "E2"].indexOf(S.srPath(rr, "E3").exit) >= 0, "with a route reflector: E3 learns the routes and uses the label stack");
// nexthop is always the egress (next-hop-self)
check(sa.rib.I1.best.nh === sa.rib.I1.best.egress && sa.nhs === true, "next-hop-self");
// two egress routers with different SRGBs: the label of the NLRI is the egress's own
var s4 = mk({ srgb: "E1=17000+1000, E2=18000+1000", prefixsid: "50" }); inj(s4, "E1"); inj(s4, "E2");
check(S.egressInfo(s4, "E1").label === 17050 && S.egressInfo(s4, "E2").label === 18050, "same label index, different labels: SRGB-dependent");
var pe = S.srPath(s4, "I1");
check(pe.bgpLabel === S.egressInfo(s4, pe.egress).label && pe.hops[pe.hops.length - 1].stack[0] === pe.bgpLabel, "the ingress pushes the NLRI label of the best egress");

// ---- random BGP-free cores: SR forwarding delivers every packet whose BGP next hop is reachable; plain IP drops what crosses a core router
var seed = 99; function rnd() { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; }
var okc = 0, bad = 0, ipb = 0;
for (var it = 0; it < 150; it++) {
  var N = 5 + Math.floor(rnd() * 3), nm = "ABCDEFG".slice(0, N).split(""), lk = [], used = {};
  function add(a, b) { var k = a < b ? a + b : b + a; if (a === b || used[k]) return; used[k] = 1; lk.push(a + "-" + b + ":" + (1 + Math.floor(rnd() * 5))); }
  for (var i = 1; i < N; i++) add(nm[Math.floor(rnd() * i)], nm[i]);
  for (var q = 0; q < 3; q++) add(nm[Math.floor(rnd() * N)], nm[Math.floor(rnd() * N)]);
  var core = nm.filter(function () { return rnd() < 0.4; }); if (core.length >= N - 1) core = core.slice(0, N - 2);
  var edge = nm.filter(function (x) { return core.indexOf(x) < 0; });
  var ext = edge.filter(function () { return rnd() < 0.6; }); if (!ext.length) ext = [edge[0]];
  var sx = mk({ links: lk.join(", "), core: core.join(", "), external: ext.map(function (b) { return b + ": 100"; }).join("; "), sessions: "mesh" });
  ext.forEach(function (b) { I.run(sx, I.inject(sx, b, true).msgs); });
  var tr = S.tracePaths(sx, "sr"), tip = S.tracePaths(sx, "ip");
  edge.forEach(function (r) {
    var t = tr.results[r], b = sx.rib[r].best;
    if (!b) { if (t.status !== "noroute") bad++; return; }
    if (t.status !== "ok") { bad++; print("SR path not ok " + lk.join(",") + " core " + core + " " + r + " " + t.status); return; }
    if (t.exit !== (b.ext ? r : b.egress)) bad++;
    // every intermediate router is reached through the IGP: the path follows the IGP shortest path costs
    var c = 0; for (var h = 0; h + 1 < t.path.length; h++) c += sx.net.links.filter(function (l) { return (l.a === t.path[h] && l.b === t.path[h + 1]) || (l.b === t.path[h] && l.a === t.path[h + 1]); })[0].cost;
    if (!b.ext && c !== sx.igp[r][b.egress].cost) { bad++; print("path cost mismatch"); }
    // the stacks have 2 labels except on the last link
    t.hops.forEach(function (hp, ii) { if (hp.stack.length !== (ii === t.hops.length - 1 ? 1 : 2)) bad++; });
    var ti = tip.results[r];
    if (ti.status === "blackhole") ipb++;
    // the core never has a BGP route
    core.forEach(function (cr) { if (sx.rib[cr].best) bad++; });
  });
  okc++;
}
check(okc === 150 && bad === 0 && ipb > 10, "150 random BGP-free cores: SR forwarding always delivers (" + bad + " problems); plain IP blackholes in " + ipb + " cases");
print(fails ? "ibgp-sr tests: FAILED (" + fails + ")" : "ibgp-sr tests: ok");

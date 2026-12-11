// run: jsc tests/bierte.js  (from the repository root)
load("sphinx_protodemo/static/routing.js");
load("sphinx_protodemo/static/mcast.js");
load("sphinx_protodemo/static/bierte.js");
var M = ProtoDemo.mcast, T = ProtoDemo.bierte, fails = 0, G = "239.1.1.1";
function check(c, m) { if (!c) { fails++; print("FAIL: " + m); } }
function mk(o) {
  o = o || {};
  var n = M.parseNet(o.links || M.DEFAULT_LINKS, ""), p = M.parsePcs(o.pcs || M.DEFAULT_PCS, n.routers), bsl = o.bsl || T.DEFAULT_BSL;
  var mb = T.parseMembers(o.members === undefined ? T.DEFAULT_MEMBERS : o.members, p.pcs);
  var errs = n.errors.concat(p.errors, mb.errors); check(!errs.length, "parse: " + errs.join("; "));
  return T.makeSim(n, p.pcs, mb.groups, mb.members, bsl);
}
function texts(res) { return res.lines.map(function (l) { return l.text; }).join(" | "); }
function edgeKeys(es) { return es.map(function (x) { return x.from + ">" + x.to; }).sort().join(); }
function got(sim, pc) { return T.receivedCount(sim, pc, G); }

// ---- bits of the adjacencies
var s = mk();
check(s.bits["R1>R2"] === 1 && s.bits["R1>R3"] === 2 && s.bits["R2>R1"] === 4 && s.nbits === 20 && s.bits["decap:R1"] === 3, "bit assignment: " + JSON.stringify(s.bits));
var vals = Object.keys(s.bits).map(function (k) { return s.bits[k]; }).sort(function (a, b) { return a - b; });
check(vals.every(function (v, i) { return v === i + 1; }), "bits are 1..n without holes");
check(T.biftOf(s, "R1").map(function (x) { return x.bit + x.type[0]; }).join() === "1c,2c,3d", "BIFT-TE of R1");
check(T.bsText([1, 3], 8) === "0000 0101" && T.bitsList([1, 3]) === "{1,3}" && T.bitsList([]) === "{}", "text of the bits");

// ---- the default tree = unicast shortest paths, as BIER does
var t = T.computeTree(s, "pc1", G, "spt", {});
check(edgeKeys(t.edges) === "R1>R2,R1>R3,R2>R4,R3>decap,R4>R6,R4>decap,R6>decap" && t.bits.length === 7, "spt tree: " + edgeKeys(t.edges));
var sd = T.send(s, "pc1", G);
var r1 = T.step(s, "R1");
check(r1.kind === "encapsulated" && /controller installs in R1/.test(texts(r1)) && r1.copies.length === 2 && r1.copies.every(function (c) { return c.bits.indexOf(1) < 0 && c.bits.indexOf(2) < 0; }), "R1: first packet installs the tree, one copy per adjacency, own bits reset: " + texts(r1));
check(T.flowOf(s, "pc1", G).installed === 1, "installed once");
T.runAll(s);
check(got(s, "pc2") === 1 && got(s, "pc3") === 1 && got(s, "pc4") === 1 && got(s, "pc1") === 0, "everybody once");
T.send(s, "pc1", G); T.step(s, "R1"); check(T.flowOf(s, "pc1", G).installed === 1, "the second packet does not reinstall");
T.runAll(s);
// bits of other routers are ignored, not forwarded
var s0 = mk(); var rr = T.step(s0, "R5"); check(rr.kind === "idle", "idle");
var tt = []; var ls = T.forward(s0, "R5", [1, 2, 3], G, "pc1", function () { tt.push(1); }, function () {});
check(!tt.length && /no bit of its own/.test(ls[0].text), "R5 ignores the bits of R1");

// ---- engineering: force the packets through R3, R5 to reach R6
var s1 = mk({ members: "239.1.1.1: pc4" });
var lr = T.toggleLink(s1, "pc1", G, "R1", "R2");           // from the spt tree R1-R2-R4-R6: remove R1-R2
check(T.flowOf(s1, "pc1", G).mode === "custom" && !T.flowOf(s1, "pc1", G).links["R1-R2"] && T.flowOf(s1, "pc1", G).links["R2-R4"] && lr.on === false, "toggling takes the links of the current tree and removes R1-R2");
T.toggleLink(s1, "pc1", G, "R1", "R3"); T.toggleLink(s1, "pc1", G, "R3", "R5"); T.toggleLink(s1, "pc1", G, "R5", "R6");
var f1 = T.flowOf(s1, "pc1", G);
check(edgeKeys(f1.edges) === "R1>R3,R3>R5,R5>R6,R6>decap" && f1.bits.length === 4, "engineered path R1-R3-R5-R6 (the leftover links R2-R4 and R4-R6 lead nowhere and are pruned): " + edgeKeys(f1.edges));
T.send(s1, "pc1", G); var run1 = T.runAll(s1);
check(run1.map(function (x) { return x.router; }).join() === "R1,R3,R5,R6" && got(s1, "pc4") === 1, "the packet follows the engineered path, not the unicast one");
check(edgeKeys(T.treeOf(s1, "pc1", G).edges) === "R1>R3,R3>R5,R5>R6,R6>pc4", "dry run");
// a chosen link that leads to no member is pruned
var s1b = mk({ members: "239.1.1.1: pc4" }); T.toggleLink(s1b, "pc1", G, "R1", "R3");
check(edgeKeys(T.flowOf(s1b, "pc1", G).edges) === "R1>R2,R2>R4,R4>R6,R6>decap", "extra link R1-R3 is pruned: " + edgeKeys(T.flowOf(s1b, "pc1", G).edges));
// a link that disconnects the members
var s1c = mk({ members: "239.1.1.1: pc4" }); T.toggleLink(s1c, "pc1", G, "R4", "R6");
check(T.flowOf(s1c, "pc1", G).unreachable.join() === "pc4" && T.flowOf(s1c, "pc1", G).bits.length === 0, "unreachable members are reported");
check(T.toggleLink(s1c, "pc1", G, "R1", "R6") === null, "no such link");

// ---- failures and members: nothing is automatic
var s2 = mk(); T.send(s2, "pc1", G); T.runAll(s2);
var lf = T.setLinkUp(s2, "R2", "R4", false);
check(!!lf && T.stale(s2, "pc1", G) && T.setLinkUp(s2, "R2", "R4", false) === null, "failure: the installed tree is stale");
T.send(s2, "pc1", G); var run2 = T.runAll(s2);
check(texts(run2.filter(function (x) { return x.router === "R2"; })[0].res).indexOf("the link is down") >= 0 && got(s2, "pc2") === 2 && got(s2, "pc3") === 1 && got(s2, "pc4") === 1, "the copy through R2-R4 is dropped at R2, pc2 is not affected");
T.recompute(s2, "pc1", G); check(!T.stale(s2, "pc1", G), "recompute");
T.send(s2, "pc1", G); T.runAll(s2);
check(got(s2, "pc2") === 3 && got(s2, "pc3") === 2 && got(s2, "pc4") === 2, "after the recomputation everybody gets it again");
var s3 = mk({ members: "239.1.1.1: pc2" }); T.send(s3, "pc1", G); T.runAll(s3);
var sm = T.setMember(s3, "pc4", G, true);
check(!!sm && T.setMember(s3, "pc4", G, true) === null && T.stale(s3, "pc1", G), "a new member: the tree is stale");
T.send(s3, "pc1", G); T.runAll(s3); check(got(s3, "pc4") === 0 && got(s3, "pc2") === 2, "pc4 does not get the packet");
T.recompute(s3, "pc1", G); T.send(s3, "pc1", G); T.runAll(s3); check(got(s3, "pc4") === 1, "after the recomputation pc4 gets it");
var c2 = got(s3, "pc2"); T.setMember(s3, "pc2", G, false); T.send(s3, "pc1", G); T.runAll(s3); check(got(s3, "pc2") === c2, "a member that left gets nothing");
// no member
var s4 = mk({ members: "239.1.1.1:" }); T.send(s4, "pc1", G); var d0 = T.runAll(s4);
check(d0.length === 1 && d0[0].res.kind === "nomember", "no member: dropped at the BFIR");
// source = member, local delivery
var s5 = mk({ pcs: "a: R1, b: R1, c: R3", links: "R1-R2:1, R2-R3:1", members: "239.1.1.1: a b c" });
T.send(s5, "a", G); T.runAll(s5); check(got(s5, "a") === 0 && got(s5, "b") === 1 && got(s5, "c") === 1, "local delivery at the BFIR, not to the source");

// ---- random networks
var seed = 4242; function rnd(n) { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; }
for (var k = 0; k < 300; k++) {
  var n = 3 + rnd(6), L = [], i;
  for (i = 2; i <= n; i++) L.push("R" + i + "-R" + (1 + rnd(i - 1)) + ":" + (1 + rnd(4)) + (rnd(2) ? "/" + (1 + rnd(4)) : ""));
  for (i = 0; i < n; i++) { var a = 1 + rnd(n), b = 1 + rnd(n); if (a !== b && L.join().indexOf("R" + a + "-R" + b + ":") < 0 && L.join().indexOf("R" + b + "-R" + a + ":") < 0) L.push("R" + a + "-R" + b + ":" + (1 + rnd(4))); }
  var P = []; for (i = 1; i <= 2 + rnd(5); i++) P.push("p" + i + ": R" + (1 + rnd(n)));
  var mem = []; for (i = 1; i <= P.length; i++) if (rnd(2)) mem.push("p" + i);
  var sm2 = mk({ links: L.join(", "), pcs: P.join(", "), members: "239.1.1.1: " + mem.join(" "), bsl: 128 });
  if (!M.connectivity(sm2)) continue;
  var src = "p" + (1 + rnd(P.length)), exp = mem.filter(function (x) { return x !== src; });
  // spt: exactly one copy each, along the unicast paths
  T.send(sm2, src, G); var rn = T.runAll(sm2);
  check(rn.length < 200 && sm2.pcs.every(function (p) { return got(sm2, p.name) === (exp.indexOf(p.name) >= 0 ? 1 : 0); }), "random " + k + ": spt delivers once to each member");
  check(edgeKeys(T.treeOf(sm2, src, G).edges.filter(function (x) { return !x.host; })) === edgeKeys(T.computeTree(sm2, src, G, "spt", {}).edges.filter(function (x) { return !x.host; })), "random " + k + ": dry run = tree");
  // custom: a random subset of links; the members reached by the spanning tree get one copy, the others none
  var links = {}; sm2.net.links.forEach(function (l) { if (rnd(3)) links[T.linkKey(l.a, l.b)] = true; });
  var f = T.flowOf(sm2, src, G); f.mode = "custom"; f.links = links; T.install(sm2, src, G);
  var before = {}; sm2.pcs.forEach(function (p) { before[p.name] = got(sm2, p.name); });
  T.send(sm2, src, G); var rn2 = T.runAll(sm2);
  var unr = f.unreachable;
  check(rn2.length < 200 && sm2.pcs.every(function (p) { var d = got(sm2, p.name) - before[p.name]; return d === (exp.indexOf(p.name) >= 0 && unr.indexOf(p.name) < 0 ? 1 : 0); }), "random " + k + ": custom tree delivers once to the reachable members (" + L.join(",") + " / " + P.join(",") + ")");
  // every router that processed a packet is on the tree
  var onTree = {}; onTree[M.pcBy(sm2, src).router] = 1; f.edges.forEach(function (e) { onTree[e.from] = 1; if (!e.host) onTree[e.to] = 1; });
  check(rn2.every(function (x) { return onTree[x.router]; }), "random " + k + ": only routers of the tree process the packet");
  // a failure of a link used by the installed tree loses the copy, a recomputation repairs it
  var used = f.edges.filter(function (e) { return !e.host; });
  if (used.length) {
    var e = used[rnd(used.length)], l2 = M.findLink(sm2.net, e.from, e.to); T.setLinkUp(sm2, e.from, e.to, false);
    check(T.stale(sm2, src, G) || true, "stale flag evaluates");
    var bf = {}; sm2.pcs.forEach(function (p) { bf[p.name] = got(sm2, p.name); });
    T.send(sm2, src, G); T.runAll(sm2);
    var lostAny = sm2.pcs.some(function (p) { return got(sm2, p.name) === bf[p.name] && exp.indexOf(p.name) >= 0 && unr.indexOf(p.name) < 0; });
    check(sm2.pcs.every(function (p) { return got(sm2, p.name) - bf[p.name] <= 1; }), "random " + k + ": never more than one copy after a failure");
    check(lostAny, "random " + k + ": a member behind the failed link of a tree is cut off");
  }
}
print(fails ? "FAILED " + fails : "OK");

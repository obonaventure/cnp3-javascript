// run: jsc tests/bier.js  (from the repository root)
load("sphinx_protodemo/static/routing.js");
load("sphinx_protodemo/static/mcast.js");
load("sphinx_protodemo/static/bier.js");
var M = ProtoDemo.mcast, B = ProtoDemo.bier, fails = 0;
function check(c, m) { if (!c) { fails++; print("FAIL: " + m); } }
function mk(o) {
  o = o || {};
  var n = M.parseNet(o.links || M.DEFAULT_LINKS, ""), p = M.parsePcs(o.pcs || M.DEFAULT_PCS, n.routers), bsl = o.bsl || B.DEFAULT_BSL;
  var mb = B.parseMembers(o.members === undefined ? B.DEFAULT_MEMBERS : o.members, p.pcs), ids = B.parseIds(o.ids || "", n.routers, bsl);
  var errs = n.errors.concat(p.errors, mb.errors, ids.errors); check(!errs.length, "parse: " + errs.join("; "));
  return B.makeSim(n, p.pcs, mb.groups, mb.members, bsl, ids.ids);
}
function texts(res) { return res.lines.map(function (l) { return l.text; }).join(" | "); }
function keys(t) { return t.edges.map(function (x) { return x.from + ">" + x.to; }).filter(function (x, i, a) { return a.indexOf(x) === i; }).sort().join(); }
function bift(sim, r, id) { return B.biftOf(sim, r).filter(function (x) { return x.id === id; })[0]; }

// ---- parsing and bit arithmetic
check(B.siOf(1, 8) === 0 && B.bitOf(1, 8) === 1 && B.siOf(8, 8) === 0 && B.bitOf(8, 8) === 8 && B.siOf(9, 8) === 1 && B.bitOf(9, 8) === 1 && B.siOf(6, 4) === 1 && B.bitOf(6, 4) === 2, "SI and bit of a BFR-id");
check(B.bsText([1, 3], 4) === "0101" && B.bsText([3, 4, 6], 8) === "0010 1100" && B.bsText([], 4) === "0000", "bsText: bit 1 is the rightmost");
check(B.bitsAnd([1, 2, 3], [2, 3, 4]).join() === "2,3" && B.bitsMinus([1, 2, 3], [2]).join() === "1,3", "and / minus");
var pcs = [{ name: "a" }, { name: "b" }];
var pm = B.parseMembers("239.1.1.1: a b; 239.2.2.2: b", pcs);
check(!pm.errors.length && pm.groups.join() === "239.1.1.1,239.2.2.2" && pm.members.b["239.2.2.2"] && !pm.members.a["239.2.2.2"], "parseMembers");
["junk", "10.0.0.1: a", "239.1.1.1: z", ""].forEach(function (t) { check(B.parseMembers(t, pcs).errors.length > 0, "members rejected: '" + t + "'"); });
var rs = ["R1", "R2", "R3"];
check(B.parseIds("", rs, 8).ids.R3 === 3 && B.parseIds("R1:3; R2:1; R3:2", rs, 8).ids.R1 === 3, "parseIds");
["R1:1; R2:1; R3:2", "R1:0; R2:1; R3:2", "R1:1; R2:2", "R1:1; R2:2; R3:99", "R9:1; R2:2; R3:3"].forEach(function (t) { check(B.parseIds(t, rs, 8).errors.length > 0, "ids rejected: " + t); });

// ---- BIFT of the default network (ids 1..6 = R1..R6, BSL 8)
var s = mk();
var e4 = bift(s, "R1", 4), e3 = bift(s, "R1", 3), e6 = bift(s, "R1", 6), e1 = bift(s, "R1", 1);
check(e1.nbr === "R1" && e1.fbm.join() === "1", "R1: own entry is local");
check(e3.nbr === "R3" && e3.fbm.join() === "3,5", "R1: R3 and R5 through R3, F-BM " + e3.fbm);
check(e4.nbr === "R2" && e4.fbm.join() === "2,4,6" && e6.nbr === "R2" && e6.fbm.join() === "2,4,6", "R1: R2, R4, R6 through R2 (tie R1-R2-R4-R6 / R1-R3-R5-R6: lowest name)");
check(B.biftOf(s, "R4").filter(function (x) { return x.nbr === "R4"; }).length === 1, "one local entry per BIFT");

// ---- a packet step by step: pc1 -> {pc2 (R3), pc3 (R4), pc4 (R6)}
var sd = B.send(s, "pc1", "239.1.1.1");
check(B.pendingTotal(s) === 1 && s.queue.R1[0].type === "native" && /sends the multicast packet #1/.test(texts(sd)), "pc1's native packet waits at R1");
var r1 = B.step(s, "R1");
check(r1.kind === "encapsulated" && r1.copies.length === 2 && r1.copies[0].to === "R3" && r1.copies[0].bits.join() === "3" && r1.copies[1].to === "R2" && r1.copies[1].bits.join() === "4,6" && /BitString 0010 1100 AND 0001 0100 = 0000 0100/.test(texts(r1)), "R1 encapsulates 00101100 and sends 00000100 to R3 and 00101000 to R2: " + texts(r1));
check(r1.copies.map(function (c) { return c.to + ":" + B.bsText(c.bits, 8); }).join() === "R3:0000 0100,R2:0010 1000", "copies: " + r1.copies.map(function (c) { return c.to + ":" + B.bsText(c.bits, 8); }).join());
check(B.step(s, "R5").kind === "idle", "R5 has nothing");
var q3 = B.step(s, "R3");
check(q3.delivered.join() === "pc2" && q3.copies.length === 0 && /R3 is a BFER/.test(texts(q3)), "R3 delivers to pc2");
var q2 = B.step(s, "R2");
check(q2.copies.length === 1 && q2.copies[0].to === "R4" && q2.copies[0].bits.join() === "4,6", "R2 sends one copy (R4, R6) to R4");
var q4 = B.step(s, "R4");
check(q4.delivered.join() === "pc3" && q4.copies.length === 1 && q4.copies[0].to === "R6" && q4.copies[0].bits.join() === "6", "R4 delivers to pc3 and sends the bit of R6 to R6");
var q6 = B.step(s, "R6");
check(q6.delivered.join() === "pc4" && B.pendingTotal(s) === 0, "R6 delivers to pc4");
check(B.receivedCount(s, "pc2", "239.1.1.1") === 1 && B.receivedCount(s, "pc3", "239.1.1.1") === 1 && B.receivedCount(s, "pc4", "239.1.1.1") === 1 && B.receivedCount(s, "pc1", "239.1.1.1") === 0, "everybody once, the source never");
check(keys(B.treeOf(s, "pc1", "239.1.1.1")) === "R1>R2,R1>R3,R2>R4,R3>pc2,R4>R6,R4>pc3,R6>pc4" && keys(B.idealTree(s, "pc1", "239.1.1.1")) === keys(B.treeOf(s, "pc1", "239.1.1.1")), "tree = union of the unicast paths");

// ---- no member, other group, member changes
var s2 = mk({ members: "239.1.1.1: pc2; 239.1.1.2:" });
B.send(s2, "pc1", "239.1.1.2"); var d0 = B.runAll(s2);
check(d0.length === 1 && d0[0].res.kind === "nomember" && /No BFER/.test(texts(d0[0].res)), "no member: dropped at the BFIR");
var sc = B.setMember(s2, "pc4", "239.1.1.2", true);
check(!!sc && /joins the group 239\.1\.1\.2/.test(texts(sc)) && B.setMember(s2, "pc4", "239.1.1.2", true) === null, "join; the same join changes nothing");
B.send(s2, "pc1", "239.1.1.2"); B.runAll(s2);
check(B.receivedCount(s2, "pc4", "239.1.1.2") === 1 && B.receivedCount(s2, "pc2", "239.1.1.2") === 0, "only the members of the group");
// the source is a member: it does not get its own packet; a second PC on the same router does
var s3 = mk({ pcs: "a: R1, b: R1, c: R3", links: "R1-R2:1, R2-R3:1", members: "239.1.1.1: a b c" });
B.send(s3, "a", "239.1.1.1"); B.runAll(s3);
check(B.receivedCount(s3, "a", "239.1.1.1") === 0 && B.receivedCount(s3, "b", "239.1.1.1") === 1 && B.receivedCount(s3, "c", "239.1.1.1") === 1, "local delivery at the BFIR, not to the source");

// ---- sets: BSL 4 with 6 routers needs two SIs
var s4 = mk({ bsl: 4, members: "239.1.1.1: pc2 pc3 pc4" });
check(B.sets(s4) === 2 && bift(s4, "R1", 6).si === 1 && bift(s4, "R1", 6).bit === 2 && bift(s4, "R1", 4).si === 0, "BFR-id 6: SI 1, bit 2");
check(bift(s4, "R1", 4).fbm.join() === "2,4" && bift(s4, "R1", 6).fbm.join() === "2", "F-BM per SI: R2, R4 in SI 0; R6 in SI 1");
B.send(s4, "pc1", "239.1.1.1"); var x4 = B.step(s4, "R1");
check(/one BIER packet per SI/.test(texts(x4)) && s4.queue.R2.some(function (it) { return it.si === 1; }) && s4.queue.R2.some(function (it) { return it.si === 0; }), "two packets, one per SI");
B.runAll(s4);
check(["pc2", "pc3", "pc4"].every(function (p) { return B.receivedCount(s4, p, "239.1.1.1") === 1; }), "everybody once with two SIs");

// ---- failure: the BIFT is recomputed, packets in flight are lost
var s5 = mk();
B.send(s5, "pc1", "239.1.1.1"); B.step(s5, "R1");
var lf = B.setLinkUp(s5, "R1", "R2", false);
check(lf.lost.length === 1 && lf.lost[0].router === "R2" && bift(s5, "R1", 4).nbr === "R3" && B.setLinkUp(s5, "R1", "R2", false) === null, "R1-R2 fails: the copy in flight is lost; R1 now reaches R4 through R3");
B.runAll(s5);
check(B.receivedCount(s5, "pc2", "239.1.1.1") === 1 && B.receivedCount(s5, "pc3", "239.1.1.1") === 0, "only the copy to R3 arrived");
B.send(s5, "pc1", "239.1.1.1"); B.runAll(s5);
check(B.receivedCount(s5, "pc3", "239.1.1.1") === 1 && B.receivedCount(s5, "pc4", "239.1.1.1") === 1, "the next packet follows the new paths");
B.setLinkUp(s5, "R1", "R2", true); check(bift(s5, "R1", 4).nbr === "R2", "repair restores the BIFT");
// partition: no route, the bit is cleared
var s6 = mk({ links: "R1-R2:1, R2-R3:1", pcs: "a: R1, b: R3", members: "239.1.1.1: b" });
B.setLinkUp(s6, "R2", "R3", false); B.send(s6, "a", "239.1.1.1"); var pr = B.runAll(s6);
check(/no route towards R3/.test(texts(pr[0].res)) && B.receivedCount(s6, "b", "239.1.1.1") === 0 && B.pendingTotal(s6) === 0, "partition: the bit of R3 is cleared at R1");

// ---- random networks: every member gets exactly one copy, along the unicast paths; no loops
var seed = 12345; function rnd(n) { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; }
for (var t = 0; t < 300; t++) {
  var n = 3 + rnd(6), L = [], i, j;
  for (i = 2; i <= n; i++) L.push("R" + i + "-R" + (1 + rnd(i - 1)) + ":" + (1 + rnd(4)) + (rnd(2) ? "/" + (1 + rnd(4)) : ""));
  for (i = 0; i < n; i++) { var a = 1 + rnd(n), b = 1 + rnd(n); if (a !== b && L.join().indexOf("R" + a + "-R" + b + ":") < 0 && L.join().indexOf("R" + b + "-R" + a + ":") < 0) L.push("R" + a + "-R" + b + ":" + (1 + rnd(4)) + (rnd(2) ? "/" + (1 + rnd(4)) : "")); }
  var P = []; for (i = 1; i <= 2 + rnd(5); i++) P.push("p" + i + ": R" + (1 + rnd(n)));
  var bsl = [4, 8, 16][rnd(3)], mem = []; for (i = 1; i <= P.length; i++) if (rnd(2)) mem.push("p" + i);
  var ids = []; var perm = []; for (i = 1; i <= n; i++) perm.push(i); for (i = n - 1; i > 0; i--) { j = rnd(i + 1); var tmp = perm[i]; perm[i] = perm[j]; perm[j] = tmp; }
  for (i = 1; i <= n; i++) ids.push("R" + i + ":" + perm[i - 1]);
  var sm = mk({ links: L.join(", "), pcs: P.join(", "), members: "239.5.5.5: " + mem.join(" "), bsl: bsl, ids: ids.join("; ") });
  if (!M.connectivity(sm)) continue;
  var src = "p" + (1 + rnd(P.length)), exp = mem.filter(function (x) { return x !== src; });
  var tree = B.treeOf(sm, src, "239.5.5.5");
  check(keys(tree) === keys(B.idealTree(sm, src, "239.5.5.5")), "random " + t + ": tree equals the union of unicast paths");
  B.send(sm, src, "239.5.5.5"); var run = B.runAll(sm);
  check(run.length < 200 && B.pendingTotal(sm) === 0, "random " + t + ": terminates");
  var ok = sm.pcs.every(function (p) { return B.receivedCount(sm, p.name, "239.5.5.5") === (exp.indexOf(p.name) >= 0 ? 1 : 0); });
  check(ok, "random " + t + ": exactly one copy per member, none to the others (" + L.join(",") + " / " + P.join(",") + " / mem " + mem.join(",") + " / src " + src + ")");
  // after a random link failure the packet still reaches the members that are reachable
  var l = sm.net.links[rnd(sm.net.links.length)]; B.setLinkUp(sm, l.a, l.b, false);
  B.send(sm, src, "239.5.5.5"); B.runAll(sm);
  var reach = sm.pcs.filter(function (p) { return exp.indexOf(p.name) >= 0 && sm.dist[pcRouter(sm, src)][p.router] < M.INF; });
  check(sm.pcs.every(function (p) { var n = B.receivedCount(sm, p.name, "239.5.5.5"); return n === (exp.indexOf(p.name) < 0 ? 0 : 1 + (reach.indexOf(p) >= 0 ? 1 : 0)); }), "random " + t + ": after a failure the reachable members get one more copy");
}
function pcRouter(sim, name) { return M.pcBy(sim, name).router; }
print(fails ? "FAILED " + fails : "OK");

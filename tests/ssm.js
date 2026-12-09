// run: jsc tests/ssm.js  (from the repository root)
load("sphinx_protodemo/static/routing.js");
load("sphinx_protodemo/static/mcast.js");
load("sphinx_protodemo/static/ssm.js");
var M = ProtoDemo.mcast, S = ProtoDemo.ssm, fails = 0;
function check(c, m) { if (!c) { fails++; print("FAIL: " + m); } }
function mk(links, pcs, subs, group) {
  var n = M.parseNet(links || M.DEFAULT_LINKS, ""), p = M.parsePcs(pcs || M.DEFAULT_PCS, n.routers), sb = S.parseSubs(subs === undefined ? S.DEFAULT_SUBS : subs, p.pcs);
  var errs = n.errors.concat(p.errors, sb.errors); check(!errs.length, "parse: " + errs.join("; "));
  return S.makeSim(n, p.pcs, group || S.DEFAULT_GROUP, sb.subs);
}
function texts(res) { return res.lines.map(function (l) { return l.text; }).join(" | "); }
function key(t) { return t.edges.map(function (x) { return x.from + ">" + x.to; }).join(); }
function oifs(sim, r, s) { var e = S.entryOf(sim, r, s); return e ? e.oifs.map(function (o) { return o.name; }).sort().join() + "<" + e.iif.name : "-"; }

// ---- parsing
var pcs = [{ name: "a" }, { name: "b" }];
check(S.parseSubs("a: b", pcs).subs.a.b === true && S.parseSubs("a: b; b: a", pcs).subs.b.a === true, "parseSubs");
["a: a", "a: z", "z: a", "junk"].forEach(function (t) { check(S.parseSubs(t, pcs).errors.length > 0, "subs rejected: " + t); });
check(S.validGroup("232.1.1.1") && S.validGroup("232.255.255.255") && !S.validGroup("224.1.1.1") && !S.validGroup("233.1.1.1") && !S.validGroup("232.1.1"), "SSM range 232/8");

// ---- the join travels from the receiver to the source, step by step
var s = mk();
check(S.pendingTotal(s) === 1 && s.queue.R6.length === 1 && s.queue.R6[0].type === "igmp" && s.subs.pc4.pc1, "pc4's initial IGMP report waits at R6");
var r6 = S.step(s, "R6");
check(r6.kind === "created" && oifs(s, "R6", "pc1") === "pc4<R4" && s.queue.R4.length === 1 && s.queue.R4[0].type === "join" && /creates the state \(pc1, 232\.1\.1\.1\): iif = R4/.test(texts(r6)) && /sends a Join\(pc1, 232\.1\.1\.1\) to R4/.test(texts(r6)), "R6 creates (pc1,G) iif R4 oif pc4 and joins R4: " + texts(r6));
check(S.step(s, "R5").kind === "idle", "R5 has nothing");
var r4 = S.step(s, "R4");
check(r4.kind === "created" && oifs(s, "R4", "pc1") === "R6<R2" && s.queue.R2.length === 1, "R4: oif R6, iif R2, Join to R2");
var r2 = S.step(s, "R2");
check(oifs(s, "R2", "pc1") === "R4<R1" && s.queue.R1[0].type === "join", "R2: oif R4 iif R1");
var r1 = S.step(s, "R1");
check(oifs(s, "R1", "pc1") === "R2<pc1" && S.pendingTotal(s) === 0 && /iif is the link to the source pc1/.test(texts(r1)) && ["R3", "R5"].every(function (r) { return !S.entryOf(s, r, "pc1"); }), "R1: iif the source pc1, no further Join; R3 and R5 have no state: nothing flooded");
check(key(S.treeOf(s, "pc1")) === "R1>R2,R2>R4,R4>R6,R6>pc4" && key(S.idealTree(s, "pc1")) === "R1>R2,R2>R4,R4>R6,R6>pc4", "the tree R1-R2-R4-R6-pc4");
// data follows the tree
var sd = S.send(s, "pc1"); var rr = S.runAll(s);
check(rr.map(function (x) { return x.router; }).join() === "R1,R2,R4,R6" && S.receivedCount(s, "pc4", "pc1") === 1 && rr.every(function (x) { return x.res.kind === "forwarded"; }), "data goes through R1 R2 R4 R6 only, pc4 receives it once");
// no state: dropped, no flooding
var s2 = mk(null, null, ""); S.send(s2, "pc1"); var d0 = S.runAll(s2);
check(d0.length === 1 && d0[0].res.kind === "nostate" && /never floods/.test(texts(d0[0].res)) && S.receivedCount(s2, "pc4", "pc1") === 0, "no subscription: the packet is dropped at the first router");
// a second receiver joins: the Join stops where the state exists
var sb = S.subscribe(s, "pc3", "pc1", true);
check(sb && s.subs.pc3.pc1 && s.queue.R4.length === 1 && S.subscribe(s, "pc3", "pc1", true) === null && S.subscribe(s, "pc1", "pc1", true) === null && S.subscribe(s, "pc9", "pc1", true) === null, "pc3 subscribes (twice: nothing; to itself or unknown: nothing)");
var r4b = S.step(s, "R4");
check(r4b.kind === "oif" && oifs(s, "R4", "pc1") === "R6,pc3<R2" && S.pendingTotal(s) === 0 && /the state already exists: no Join is sent/.test(texts(r4b)), "R4 adds pc3 to the existing state: no Join sent");
S.send(s, "pc1"); S.runAll(s);
check(S.receivedCount(s, "pc3", "pc1") === 1 && S.receivedCount(s, "pc4", "pc1") === 2, "both receive the next packet");
// a branch: pc2 at R3 subscribes
S.subscribe(s, "pc2", "pc1", true); var rb = S.runAll(s);
check(rb.map(function (x) { return x.router; }).join() === "R3,R1" && oifs(s, "R3", "pc1") === "pc2<R1" && oifs(s, "R1", "pc1") === "R2,R3<pc1", "pc2 joins: R3 creates the state and joins R1, which adds R3 and stops: " + rb.map(function (x) { return x.router; }));
check(key(S.treeOf(s, "pc1")) === "R1>R2,R1>R3,R2>R4,R3>pc2,R4>R6,R4>pc3,R6>pc4", "tree with the branches: " + key(S.treeOf(s, "pc1")));
// leave: prune up to the branching point
S.subscribe(s, "pc4", "pc1", false); var lv = S.runAll(s);
check(lv.map(function (x) { return x.router; }).join() === "R6,R4" && !S.entryOf(s, "R6", "pc1") && oifs(s, "R4", "pc1") === "pc3<R2" && S.pendingTotal(s) === 0, "pc4 leaves: R6 removes its state and prunes R4, which keeps pc3: " + lv.map(function (x) { return x.router; }));
S.subscribe(s, "pc3", "pc1", false); S.runAll(s);
check(!S.entryOf(s, "R4", "pc1") && !S.entryOf(s, "R2", "pc1") && oifs(s, "R1", "pc1") === "R3<pc1", "pc3 leaves: the Prunes go up to R1, which keeps R3");
S.send(s, "pc1"); S.runAll(s);
check(S.receivedCount(s, "pc2", "pc1") === 1 && S.receivedCount(s, "pc4", "pc1") === 2, "the data only follows the remaining branch");
// the leave of someone that is not subscribed is ignored
var s3 = mk(null, null, ""); s3.subs.pc4.pc1 = true; S.subscribe(s3, "pc4", "pc1", false);
check(S.step(s3, "R6").kind === "ignored", "leave without state ignored");
// RPF check on data
var s4 = mk(); S.runAll(s4); s4.queue.R4.push({ type: "data", s: "pc1", id: 99, from: { kind: "router", name: "R5" } });
check(S.step(s4, "R4").kind === "dropped", "data from a neighbour that is not the iif: dropped");
// two sources, the same group
var s5 = mk(null, null, "pc4: pc1 pc2"); S.runAll(s5);
check(!!S.entryOf(s5, "R6", "pc1") && !!S.entryOf(s5, "R6", "pc2") && S.stateRows(s5, "R6").length === 2, "(pc1,G) and (pc2,G) are two independent states");

// ---- link failure and re-homing
var f = mk(); S.runAll(f);
S.send(f, "pc1"); S.runAll(f);
var fr = S.setLinkUp(f, "R2", "R4", false);
check(fr && S.setLinkUp(f, "R2", "R4", false) === null && S.setLinkUp(f, "R1", "R4", false) === null, "R2-R4 fails");
check(oifs(f, "R2", "pc1") === "-" && fr.deleted.some(function (x) { return x.router === "R2"; }) && fr.removed[0].router === "R2" && fr.removed[0].oif === "R4" && /R2 sends a Prune\(pc1, 232\.1\.1\.1\) to R1/.test(texts(fr)), "R2 loses its oif over the failed link: empty, state removed, Prune to R1");
check(oifs(f, "R4", "pc1") === "R6<R5" && oifs(f, "R6", "pc1") === "pc4<R5" && fr.rehomed.some(function (x) { return x.router === "R4" && x.from === "R2" && x.to === "R5"; }) && fr.rehomed.some(function (x) { return x.router === "R6" && x.from === "R4" && x.to === "R5"; }), "R4 and R6 change their iif to R5 and send Joins");
check(f.queue.R5.length === 2 && f.queue.R5.every(function (it) { return it.type === "join"; }) && f.queue.R4.some(function (it) { return it.type === "prune" && it.from.name === "R6"; }), "Joins to R5, Prune from R6 to its old neighbour R4");
S.runAll(f);
check(key(S.treeOf(f, "pc1")) === "R1>R3,R3>R5,R5>R6,R6>pc4" && key(S.idealTree(f, "pc1")) === key(S.treeOf(f, "pc1")) && !S.entryOf(f, "R4", "pc1") && !S.entryOf(f, "R2", "pc1"), "reconverged on R1-R3-R5-R6: R2 and R4 have no state any more");
S.send(f, "pc1"); S.runAll(f);
check(S.receivedCount(f, "pc4", "pc1") === 2, "after the re-homing pc4 receives again");
var fu = S.setLinkUp(f, "R2", "R4", true);
check(fu && fu.rehomed.some(function (x) { return x.router === "R6" && x.to === "R4"; }), "repair: R6's best path is back through R4: it re-homes: " + JSON.stringify(fu.rehomed));
S.runAll(f);
check(key(S.treeOf(f, "pc1")) === key(S.idealTree(f, "pc1")) && key(S.idealTree(f, "pc1")) === "R1>R2,R2>R4,R4>R6,R6>pc4" && !S.entryOf(f, "R5", "pc1") && !S.entryOf(f, "R3", "pc1"), "back on the original tree, R3 and R5 pruned");
// messages in flight on the failed link are lost
var f2 = mk(); S.step(f2, "R6"); S.step(f2, "R4");   // the Join of R4 waits at R2
var lr = S.setLinkUp(f2, "R2", "R4", false);
check(lr.lost.length === 1 && lr.lost[0].router === "R2" && lr.lost[0].item.type === "join", "the Join in flight on the failed link is lost");
S.runAll(f2);
check(key(S.treeOf(f2, "pc1")) === key(S.idealTree(f2, "pc1")) && key(S.treeOf(f2, "pc1")) === "R1>R3,R3>R5,R5>R6,R6>pc4", "the routers re-join through the new paths even though the Join was lost");
// no route: partition. The states are kept without iif and the routers join again when the link is repaired
var p = mk("A-B:1, B-C:1", "s: A, t: C", "t: s"); S.runAll(p);
var cut = S.setLinkUp(p, "A", "B", false);
check(S.entryOf(p, "B", "s").iif.kind === "none" && S.entryOf(p, "C", "s").iif.kind === "none" && cut.rehomed.filter(function (x) { return x.to === null; }).length === 2, "B and C have no route towards s any more: their states are kept without iif");
S.send(p, "s"); S.runAll(p);
check(S.receivedCount(p, "t", "s") === 0, "nothing reaches t during the partition");
var heal = S.setLinkUp(p, "A", "B", true);
check(heal.rehomed.length === 1 && heal.rehomed[0].router === "C" && heal.rehomed[0].to === "B" && S.pendingTotal(p) === 1 && !S.entryOf(p, "B", "s"), "repair: C (which pruned B when it lost its route and kept its state) joins B again; B recreates its state and joins A");
S.runAll(p); S.send(p, "s"); S.runAll(p);
check(S.receivedCount(p, "t", "s") === 1 && key(S.treeOf(p, "s")) === "A>B,B>C,C>t", "the tree is rebuilt: " + key(S.treeOf(p, "s")));

// ---- random networks and operations: after the queues are empty the states form exactly the ideal trees and every subscriber gets one copy of each packet
var seed = 9; function rnd() { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; }
var bad = 0, runs = 0, nops = 0;
function checkState(sm, tag) {
  var ok = true;
  sm.pcs.forEach(function (src) {
    var id = S.idealTree(sm, src.name), tr = S.treeOf(sm, src.name);
    var want = {}; id.edges.forEach(function (x) { want[x.from] = 1; if (!x.host) want[x.to] = 1; });
    var have = {}; sm.net.routers.forEach(function (r) { if (S.entryOf(sm, r, src.name)) have[r] = 1; });
    if (Object.keys(want).sort().join() !== Object.keys(have).sort().join()) { ok = false; print(tag + ": states of " + src.name + " at " + Object.keys(have).sort() + " expected " + Object.keys(want).sort() + " " + id.unreachable); }
    if (!id.unreachable.length && key(tr) !== id.edges.map(function (x) { return x.from + ">" + x.to; }).join() && key(tr).split(",").sort().join() !== id.edges.map(function (x) { return x.from + ">" + x.to; }).sort().join()) { ok = false; print(tag + ": tree of " + src.name + " " + key(tr) + " vs ideal " + id.edges.map(function (x) { return x.from + ">" + x.to; })); }
  });
  return ok;
}
for (var it = 0; it < 250; it++) {
  var NR = 3 + Math.floor(rnd() * 5), rs = []; for (var i = 1; i <= NR; i++) rs.push("R" + i);
  var lk = [], used = {};
  function add(a, b) { var k = a < b ? a + b : b + a; if (a === b || used[k]) return; used[k] = 1; lk.push(a + "-" + b + ":" + (1 + Math.floor(rnd() * 4)) + (rnd() < 0.5 ? "/" + (1 + Math.floor(rnd() * 4)) : "")); }
  for (i = 1; i < NR; i++) add(rs[Math.floor(rnd() * i)], rs[i]);
  for (i = 0; i < NR; i++) add(rs[Math.floor(rnd() * NR)], rs[Math.floor(rnd() * NR)]);
  var NP = 3 + Math.floor(rnd() * 3), pl = []; for (i = 0; i < NP; i++) pl.push("p" + i + ": " + rs[Math.floor(rnd() * NR)]);
  var sm = mk(lk.join(", "), pl.join(", "), ""); runs++;
  var ok = true, oplog = [];
  for (var op = 0; op < 8; op++) {
    var kind = rnd();
    if (kind < 0.55) { var r0 = "p" + Math.floor(rnd() * NP), s0 = "p" + Math.floor(rnd() * NP); if (r0 !== s0) { oplog.push((sm.subs[r0][s0] ? "leave " : "join ") + r0 + " " + s0); S.subscribe(sm, r0, s0, !sm.subs[r0][s0]); } }
    else if (kind < 0.8) { var l0 = sm.net.links[Math.floor(rnd() * sm.net.links.length)]; oplog.push((l0.down ? "repair " : "fail ") + l0.a + "-" + l0.b); S.setLinkUp(sm, l0.a, l0.b, !!l0.down); }
    else { var sp = "p" + Math.floor(rnd() * NP); oplog.push("send " + sp); S.send(sm, sp); }
    nops++;
    var before = {}; sm.pcs.forEach(function (p) { before[p.name] = {}; sm.pcs.forEach(function (q) { before[p.name][q.name] = S.receivedCount(sm, p.name, q.name); }); });
    var rr0 = S.runAll(sm, 500);
    if (S.pendingTotal(sm) !== 0) { ok = false; print("did not quiesce " + lk.join(",")); break; }
    if (M.connectivity(sm)) { if (!checkState(sm, lk.join(",") + " | " + pl.join(",") + " ops " + oplog.join("; "))) ok = false; }
  }
  // finally every subscriber receives exactly one copy of a packet from each source it subscribed to (connected network)
  if (ok && M.connectivity(sm)) {
    var b2 = {}; sm.pcs.forEach(function (p) { b2[p.name] = {}; sm.pcs.forEach(function (q) { b2[p.name][q.name] = S.receivedCount(sm, p.name, q.name); }); });
    sm.pcs.forEach(function (src) { S.send(sm, src.name); }); S.runAll(sm, 500);
    sm.pcs.forEach(function (rcv) { sm.pcs.forEach(function (src) { var exp = sm.subs[rcv.name][src.name] ? 1 : 0, got = S.receivedCount(sm, rcv.name, src.name) - b2[rcv.name][src.name]; if (got !== exp) { ok = false; print("delivery: " + rcv.name + " from " + src.name + " got " + got + " expected " + exp + " " + lk.join(",") + " | " + pl.join(",")); } }); });
  }
  if (!ok) bad++;
}
check(runs === 250 && bad === 0, "random networks: " + runs + " networks, " + nops + " operations (subscribe, leave, link failure or repair, data), " + bad + " wrong");
print(fails ? "ssm tests: FAILED (" + fails + ")" : "ssm tests: ok");

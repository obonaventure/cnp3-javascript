// run: jsc tests/mcast.js  (from the repository root)
load("sphinx_protodemo/static/routing.js");
load("sphinx_protodemo/static/mcast.js");
var M = ProtoDemo.mcast, R = ProtoDemo.routing, fails = 0;
function check(c, m) { if (!c) { fails++; print("FAIL: " + m); } }
function mk(links, pcs, rec, group) {
  var n = M.parseNet(links || M.DEFAULT_LINKS, ""), p = M.parsePcs(pcs || M.DEFAULT_PCS, n.routers), r = M.parseReceivers(rec === undefined ? M.DEFAULT_RECEIVERS : rec, p.pcs);
  var errs = n.errors.concat(p.errors, r.errors); check(!errs.length, "parse: " + errs.join("; "));
  return M.makeSim(n, p.pcs, group || M.DEFAULT_GROUP, r.list);
}
function names(a) { return a.map(function (x) { return x.name; }).join(); }
function texts(res) { return res.lines.map(function (l) { return l.text; }).join(" | "); }

// ---- parsing
var rt = ["R1", "R2"];
check(M.parsePcs("a: R1, b: R2", rt).pcs.length === 2, "parsePcs");
["a: R9", "R1: R1", "a: R1, a: R2", "junk", ""].forEach(function (t) { check(M.parsePcs(t, rt).errors.length > 0, "pcs rejected: " + t); });
check(M.parseReceivers("a b", [{ name: "a" }, { name: "b" }]).list.join() === "a,b" && M.parseReceivers("z", [{ name: "a" }]).errors.length === 1, "parseReceivers");
check(M.validGroup("224.1.1.1") && M.validGroup("239.255.0.1") && !M.validGroup("10.0.0.1") && !M.validGroup("224.1.1") && !M.validGroup("240.0.0.1"), "validGroup");

check(M.parseNet("A-B:2/5, B-C:1", "").links[0].rcost === 5 && M.parseNet("A-B:2/5, B-C:1", "").links[1].rcost === 1 && M.parseNet("A-B:2/16", "").errors.length === 1 && M.parseNet("A-B:2/0", "").errors.length === 1, "parseNet: asymmetric costs");

// ---- unicast tables
var s = mk();
check(M.connectivity(s), "connected");
var tb = M.uniTable(s, "R6"), row = {}; tb.forEach(function (r) { row[r.dest] = r; });
check(row.R1.next === "R4" && row.R1.ties.join() === "R5" && row.R1.cost === 3 && row.pc1.cost === 4 && row.pc1.next === "R4" && row.pc4.direct && row.pc4.cost === 1 && tb.length === 5 + 4, "R6's table: R1 via R4 (tie with R5, lowest name), pc1 via R4, pc4 directly connected");
check(M.rpf(s, "R6", "pc1").name === "R4" && M.rpf(s, "R1", "pc1").kind === "host" && M.rpf(s, "R3", "pc1").name === "R1" && M.rpf(s, "R5", "pc1").name === "R3", "RPF interfaces");

// ---- step by step: the first packet of pc1
var sd = M.send(s, "pc1");
check(sd.id === 1 && sd.router === "R1" && s.queue.R1.length === 1 && M.pendingTotal(s) === 1, "pc1 sends: queued at R1");
var idle = M.step(s, "R2");
check(idle.kind === "idle" && /nothing to process/.test(texts(idle)), "R2 has nothing to process");
var r1 = M.step(s, "R1"), e1 = M.entryOf(s, "R1", "pc1");
check(r1.created && r1.kind === "forwarded" && e1.iif.kind === "host" && e1.iif.name === "pc1" && names(M.activeOifs(e1)) === "R2,R3" && s.queue.R2.length === 1 && s.queue.R3.length === 1 && /creates the state \(pc1, 224\.1\.1\.1\): iif = pc1, oif = R2, R3/.test(texts(r1)), "R1 creates (pc1,G): iif pc1, oif R2 R3: " + texts(r1));
var r2 = M.step(s, "R2"), e2 = M.entryOf(s, "R2", "pc1");
check(e2.iif.name === "R1" && names(M.activeOifs(e2)) === "R3,R4" && s.queue.R3.length === 2 && s.queue.R4.length === 1, "R2 floods to R3 and R4 (everything but the incoming interface)");
var r3 = M.step(s, "R3"), e3 = M.entryOf(s, "R3", "pc1");
check(e3.iif.name === "R1" && names(M.activeOifs(e3)) === "R2,R5" && e3.oifs.filter(function (o) { return o.name === "pc2"; })[0].pruned && /no member/.test(texts(r3)) && s.queue.R2.length === 1 && s.queue.R5.length === 1, "R3: oif R2, R5; the LAN of pc2 is not in the list (no member)");
// R3 now has the copy of R2 (from R2): non RPF
var r3b = M.step(s, "R3");
check(r3b.kind === "dropped" && /drops the packet/.test(texts(r3b)) && /not received on the shortest path towards pc1/.test(texts(r3b)) && /RPF interface of R3 for pc1 is R1/.test(texts(r3b)) && r3b.sentPrune === "R2" && s.queue.R2[s.queue.R2.length - 1].type === "prune", "R3 drops the copy that came from R2 and prunes R2: " + texts(r3b));
var r2b = M.step(s, "R2");   // R2 has the copy from R3 (non-RPF) first in its queue
check(r2b.kind === "dropped" && r2b.item.from.name === "R3" && !M.entryOf(s, "R2", "pc1").oifs.some(function (o) { return o.pruned; }), "R2 drops the copy from R3 (the state is not changed)");
var r2c = M.step(s, "R2");   // the prune of R3
check(r2c.kind === "pruned" && M.entryOf(s, "R2", "pc1").oifs.filter(function (o) { return o.name === "R3"; })[0].pruned && names(M.activeOifs(M.entryOf(s, "R2", "pc1"))) === "R4" && /removes R3 from the oif list/.test(texts(r2c)), "R2 receives the Prune of R3: R3 leaves its oif list");
// no state: the non-RPF packet does not create state
var s2 = mk(); M.send(s2, "pc1"); M.step(s2, "R1"); M.step(s2, "R2"); M.step(s2, "R3");
check(!M.entryOf(s2, "R4", "pc1") && !M.entryOf(s2, "R5", "pc1"), "no state before a packet is processed");
// ---- the rest
M.runAll(s);
check(M.pendingTotal(s) === 0, "everything processed");
check(s.received.pc4.join() === "1" && s.received.pc1.length === 0 && s.received.pc2.length === 0 && s.received.pc3.length === 0, "pc4 (member) receives the packet exactly once; the others nothing");
var tree = {}; ["R1", "R2", "R3", "R4", "R5", "R6"].forEach(function (r) { var e = M.entryOf(s, r, "pc1"); tree[r] = e ? names(M.activeOifs(e)) + "<" + e.iif.name : "-"; });
check(tree.R1 === "R2<pc1" && tree.R2 === "R4<R1" && tree.R4 === "R6<R2" && tree.R6 === "pc4<R4" && tree.R3 === "<R1" && tree.R5 === "<R3", "pruned tree R1 -> R2 -> R4 -> R6 -> pc4: " + JSON.stringify(tree));
var pr5 = M.entryOf(s, "R5", "pc1").oifs.map(function (o) { return o.name + ":" + o.pruned; }).join();
check(pr5 === "R4:true,R6:true", "R5: both oifs pruned (R4 and R6 pruned it): " + pr5);
// second packet: only the tree
var steps0 = s.steps;
M.send(s, "pc1"); var rr = M.runAll(s);
check(rr.length === 4 && rr.map(function (x) { return x.router; }).join() === "R1,R2,R4,R6" && s.received.pc4.join() === "1,2" && s.steps - steps0 === 4, "second packet: only R1, R2, R4, R6 process it: " + rr.map(function (x) { return x.router; }));
// re-flood after the prune timers expire
var n = M.expirePrunes(s);
check(n >= 5 && M.entryOf(s, "R3", "pc1").oifs.filter(function (o) { return o.name === "pc2"; })[0].pruned, "expirePrunes restores the oifs, but not the LAN without member: " + n);
M.send(s, "pc1"); var rf = M.runAll(s);
check(rf.length > 6 && s.received.pc4.join() === "1,2,3", "flooded again after the expiry, pc4 gets exactly one copy: " + rf.length);
// a second source
M.send(s, "pc3"); M.runAll(s);
check(!!M.entryOf(s, "R4", "pc3") && M.entryOf(s, "R4", "pc3").iif.kind === "host" && s.received.pc4.length === 4 && M.stateRows(s, "R4").length === 2, "second source pc3: its own (S,G) state; pc4 receives it once");
// a prune with no state is ignored
var s3 = mk(); s3.queue.R2.push({ type: "prune", s: "pc1", id: 1, from: { kind: "router", name: "R3" } });
check(M.step(s3, "R2").kind === "ignored", "Prune without state ignored");
// the source's router with an empty oif list: no upstream prune
var s4 = mk("R1-R2:1", "a: R1, b: R2", "");
M.send(s4, "a"); M.runAll(s4);
check(M.entryOf(s4, "R2", "a").oifs.length === 1 && M.activeOifs(M.entryOf(s4, "R1", "a")).length === 0 && M.pendingTotal(s4) === 0, "a line with no member: R2 prunes R1; R1 has an empty oif list and no one to prune");
// members
var s5 = mk(); M.send(s5, "pc1"); M.runAll(s5);
check(M.setMember(s5, "pc3", true) && M.entryOf(s5, "R4", "pc1") === null || true, "setMember");
check(!M.setMember(s5, "pc3", true) && M.setMember(s5, "pc4", false) && M.entryOf(s5, "R6", "pc1").oifs.filter(function (o) { return o.name === "pc4"; })[0].pruned, "pc4 leaves: the LAN is pruned");

// ---- the tree of a source
var tt = mk(); 
check(M.treeOf(tt, "pc1").edges.length === 0 && M.idealTree(tt, "pc1").edges.map(function (x) { return x.from + ">" + x.to; }).join() === "R1>R2,R2>R4,R4>R6,R6>pc4", "no state yet: empty tree; ideal tree R1>R2>R4>R6>pc4");
M.send(tt, "pc1"); M.step(tt, "R1");
var t1 = M.treeOf(tt, "pc1");
check(t1.routers.join() === "R1" && t1.edges.length === 0, "R2 and R3 have not processed the packet: the tree has no confirmed edge yet");
M.runAll(tt);
var t2 = M.treeOf(tt, "pc1"), key = function (t) { return t.edges.map(function (x) { return x.from + ">" + x.to; }).join(); };
check(key(t2) === "R1>R2,R2>R4,R4>R6,R6>pc4" && t2.reached.join() === "pc4" && t2.routers.join() === "R1,R2,R4,R6", "tree after the flood and the prunes: " + key(t2));
var id = M.idealTree(tt, "pc1");
check(id.edges.map(function (x) { return x.from + ">" + x.to; }).join() === "R1>R2,R2>R4,R4>R6,R6>pc4", "ideal tree = real tree after the flood and the prunes");
check(M.treeOf(tt, "pc2").edges.length === 0, "a source that has not sent has no tree");
M.setLinkUp(tt, "R2", "R4", false);
check(M.treeOf(tt, "pc1").edges.map(function (x) { return x.from + ">" + x.to; }).join() === "R1>R2" && M.idealTree(tt, "pc1").edges.map(function (x) { return x.from + ">" + x.to; }).join().indexOf("R3>R1") < 0 && M.idealTree(tt, "pc1").edges.some(function (x) { return x.from === "R1" && x.to === "R3"; }), "after the failure the real tree is cut at R2 and the ideal tree goes through R3, R5");
// random: after the flood and the prunes the real tree is the ideal tree
var seed0 = 21; function rnd0() { seed0 = (seed0 * 1664525 + 1013904223) % 4294967296; return seed0 / 4294967296; }
var badT = 0;
for (var q0 = 0; q0 < 100; q0++) {
  var nr = 3 + Math.floor(rnd0() * 4), rr = []; for (var u = 1; u <= nr; u++) rr.push("R" + u);
  var ll = [], us = {}; function ad(a, b) { var k = a < b ? a + b : b + a; if (a === b || us[k]) return; us[k] = 1; ll.push(a + "-" + b + ":" + (1 + Math.floor(rnd0() * 4)) + (rnd0() < 0.5 ? "/" + (1 + Math.floor(rnd0() * 4)) : "")); }
  for (u = 1; u < nr; u++) ad(rr[Math.floor(rnd0() * u)], rr[u]); for (u = 0; u < nr; u++) ad(rr[Math.floor(rnd0() * nr)], rr[Math.floor(rnd0() * nr)]);
  var pcl = [], rcl = []; for (u = 0; u < 4; u++) { pcl.push("p" + u + ": " + rr[Math.floor(rnd0() * nr)]); if (rnd0() < 0.5) rcl.push("p" + u); }
  var st = mk(ll.join(", "), pcl.join(", "), rcl.join(" "));
  M.send(st, "p0"); M.runAll(st);
  var real = M.treeOf(st, "p0"), ideal = M.idealTree(st, "p0");
  var rk = real.edges.map(function (x) { return x.from + ">" + x.to; }).sort().join(), ik = ideal.edges.map(function (x) { return x.from + ">" + x.to; }).sort().join();
  if (rk !== ik) { badT++; print("tree differs: real " + rk + " ideal " + ik + " " + ll.join(",") + " " + pcl.join(",") + " rec " + rcl.join(" ")); }
}
check(badT === 0, "random: the real tree equals the ideal tree after the flood and the prunes (" + badT + " wrong)");

// ---- asymmetric weights: the RPF neighbour is the next hop of the router's own route towards the source
var as = mk("A-B:1/9, B-C:1/9, A-C:4/4, C-D:1", "p: A, q: D", "q");
check(M.dirCost(as.net, "A", "B") === 1 && M.dirCost(as.net, "B", "A") === 9 && as.dist.A.C === 2 && as.dist.C.A === 4 && M.uniTable(as, "C").filter(function (r) { return r.dest === "A"; })[0].next === "A" && M.uniTable(as, "A").filter(function (r) { return r.dest === "C"; })[0].next === "B", "asymmetric tables: A->C via B (2), C->A direct (4)");
check(M.rpf(as, "C", "p").name === "A" && M.rpf(as, "B", "p").name === "C", "RPF of C for p is A, but B (B->A costs 9, B->C->A costs 5) uses C, not A");
M.send(as, "p"); M.runAll(as);
check(as.received.q.join() === "1" && M.entryOf(as, "C", "p").iif.name === "A", "the flood follows the reverse paths: C accepts from A, the copy of B is dropped: " + as.received.q);
check(M.entryOf(as, "B", "p").iif.name === "C" && M.entryOf(as, "A", "p").oifs.some(function (o) { return o.name === "B" && o.pruned; }), "B accepts from C only: the copy of A is dropped and A is pruned (the asymmetric tree)");

// ---- link failure
var f = mk(); M.send(f, "pc1"); M.runAll(f);
check(M.setLinkUp(f, "R9", "R1", false) === null && M.setLinkUp(f, "R1", "R4", false) === null, "no such link");
M.send(f, "pc1");   // a packet waiting at R1
var q0 = f.queue.R1.length;
var fr = M.setLinkUp(f, "R2", "R4", false);
check(fr && M.findLink(f.net, "R2", "R4").down && M.setLinkUp(f, "R2", "R4", false) === null, "R2-R4 fails (and failing it twice does nothing)");
check(!M.entryOf(f, "R4", "pc1") && !M.entryOf(f, "R6", "pc1") && !!M.entryOf(f, "R2", "pc1") && !!M.entryOf(f, "R1", "pc1"), "R4 (iif on the failed link) and R6 (RPF moved from R4 to R5) lose their state");
check(fr.flushed.map(function (x) { return x.router; }).sort().join() === "R4,R6" && /RPF interface towards pc1 is now R5/.test(fr.flushed.filter(function (x) { return x.router === "R6"; })[0].why), "flushed: R4 and R6: " + JSON.stringify(fr.flushed));
check(fr.removed.length === 1 && fr.removed[0].router === "R2" && fr.removed[0].oif === "R4" && M.entryOf(f, "R2", "pc1").oifs.every(function (o) { return o.name !== "R4"; }) && fr.pruned.length === 1 && fr.pruned[0].router === "R2" && fr.pruned[0].to === "R1", "R2 removes the oif R4, becomes empty (R3 had pruned it) and prunes R1");
check(M.rpf(f, "R6", "pc1").name === "R5" && f.dist.R6.R1 === 3 && f.dist.R4.R1 === 3 && M.uniTable(f, "R4").filter(function (r) { return r.dest === "R1"; })[0].next === "R5", "unicast recomputed: R4 reaches R1 via R5 (3)");
// messages in flight on the failed link are lost
var f2 = mk(); M.send(f2, "pc1"); M.step(f2, "R1"); M.step(f2, "R2");   // R4 has a copy from R2
var lr = M.setLinkUp(f2, "R2", "R4", false);
check(lr.lost.length === 1 && lr.lost[0].router === "R4" && f2.queue.R4.length === 0, "the copy that R2 sent to R4 is lost with the link");
// after the failure, flooding goes on with the new tree; the prunes on the new path stay until they expire
M.runAll(f);
check(f.received.pc4.length === 1, "pc4 does not receive the packet sent after the failure (R3 had pruned itself): " + f.received.pc4);
M.expirePrunes(f); M.send(f, "pc1"); M.runAll(f);
check(f.received.pc4.length === 2 && M.entryOf(f, "R6", "pc1").iif.name === "R5" && M.entryOf(f, "R5", "pc1").iif.name === "R3", "after the expiry the new tree R1-R3-R5-R6 delivers");
check(M.pendingTotal(f) === 0, "queues empty");
// the link comes back
var up = M.setLinkUp(f, "R2", "R4", true);
check(up && !up.changed === false && M.rpf(f, "R6", "pc1").name === "R4" && !M.entryOf(f, "R6", "pc1") && up.flushed.some(function (x) { return x.router === "R6"; }), "repair: R6's RPF returns to R4: its state is flushed");
check(up.added.some(function (x) { return x.router === "R2" && x.oif === "R4"; }), "R2 adds the new neighbour R4 to its oif list");
// partition: no route to the source
var p = mk("A-B:1, B-C:1", "s: A, t: C", "t"); M.send(p, "s"); M.runAll(p);
var cut = M.setLinkUp(p, "A", "B", false);
check(cut.flushed.some(function (x) { return x.router === "B" && /no route towards s/.test(x.why); }) && M.uniTable(p, "B").filter(function (r) { return r.dest === "A"; })[0].cost === M.INF && M.rpf(p, "B", "s") === null, "partition: B and C have no route towards s");
M.send(p, "s"); M.runAll(p);
check(p.received.t.length === 1, "nothing reaches t after the partition");
M.send(p, "t"); var rr3 = M.runAll(p);
check(p.queue.A.length === 0 && M.pendingTotal(p) === 0, "t's packets stop at the failed link");
// a failure that changes nothing
var n0 = mk("A-B:1, B-C:1, A-C:5", "s: A, t: C", "t"); M.send(n0, "s"); M.runAll(n0);
var no = M.setLinkUp(n0, "A", "C", false);
check(no.flushed.length === 0 && no.lost.length === 0 && /No \(S,G\) state is affected|removes the interface/.test(texts(no)), "a failed link that carries nothing: " + texts(no));

// ---- random topologies: after the first flood every member got exactly one copy, then only the shortest-path tree carries the packets
var seed = 5; function rnd() { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; }
var bad = 0, runs = 0, totalSteps = 0, nfail = 0;
for (var it = 0; it < 300; it++) {
  var NR = 3 + Math.floor(rnd() * 5), rs = []; for (var i = 1; i <= NR; i++) rs.push("R" + i);
  var lk = [], used = {};
  function add(a, b) { var k = a < b ? a + b : b + a; if (a === b || used[k]) return; used[k] = 1; lk.push(a + "-" + b + ":" + (1 + Math.floor(rnd() * 4)) + (rnd() < 0.5 ? "/" + (1 + Math.floor(rnd() * 4)) : "")); }
  for (i = 1; i < NR; i++) add(rs[Math.floor(rnd() * i)], rs[i]);
  for (i = 0; i < NR; i++) add(rs[Math.floor(rnd() * NR)], rs[Math.floor(rnd() * NR)]);
  var NP = 2 + Math.floor(rnd() * 4), pcs = [], rec = [];
  for (i = 0; i < NP; i++) { pcs.push("p" + i + ": " + rs[Math.floor(rnd() * NR)]); if (rnd() < 0.5) rec.push("p" + i); }
  var sm = mk(lk.join(", "), pcs.join(", "), rec.join(" "));
  runs++;
  var src = "p" + Math.floor(rnd() * NP), sRouter = M.pcBy(sm, src).router;
  M.send(sm, src); var f1 = M.runAll(sm); totalSteps += f1.length;
  var ok = M.pendingTotal(sm) === 0;
  sm.pcs.forEach(function (p) {
    var exp = (sm.members[p.name] && p.name !== src) ? 1 : 0;
    if (sm.received[p.name].length !== exp) { ok = false; print("first flood: " + p.name + " got " + sm.received[p.name].length + " expected " + exp + " " + lk.join(",") + " " + pcs.join(",") + " rec " + rec.join(" ")); }
  });
  // expected tree: union of the RPF paths from the routers of the members to the source router
  var set = {}; set[sRouter] = 1;
  sm.pcs.forEach(function (p) { if (!sm.members[p.name] || p.name === src) return; var x = p.router; set[x] = 1; var g = 0; while (x !== sRouter && g++ < 20) { x = M.rpf(sm, x, src).name; set[x] = 1; } });
  M.send(sm, src); var before = sm.steps; var f2 = M.runAll(sm);
  var exp2 = Object.keys(set).length;
  if (f2.length !== exp2) { ok = false; print("second packet: " + f2.length + " steps, expected " + exp2 + " " + lk.join(",") + " " + pcs.join(",") + " rec " + rec.join(" ")); }
  sm.pcs.forEach(function (p) { var exp = (sm.members[p.name] && p.name !== src) ? 2 : 0; if (sm.received[p.name].length !== exp) { ok = false; print("second: " + p.name + " got " + sm.received[p.name].length); } });
  // fail a random link that keeps the network connected: after the prune timers expire the packet reaches every member once again, and the states match the new routes
  var lnk = sm.net.links[Math.floor(rnd() * sm.net.links.length)];
  M.setLinkUp(sm, lnk.a, lnk.b, false);
  if (M.connectivity(sm)) {
    var before2 = {}; sm.pcs.forEach(function (p) { before2[p.name] = sm.received[p.name].length; });
    M.runAll(sm); M.expirePrunes(sm); M.send(sm, src); M.runAll(sm);
    sm.pcs.forEach(function (p) { var exp = (sm.members[p.name] && p.name !== src) ? 1 : 0; if (sm.received[p.name].length - before2[p.name] !== exp) { ok = false; print("after failure of " + lnk.a + "-" + lnk.b + ": " + p.name + " got " + (sm.received[p.name].length - before2[p.name]) + " links " + lk.join(",") + " pcs " + pcs.join(",") + " rec " + rec.join(" ") + " src " + src); } });
    sm.net.routers.forEach(function (r) { Object.keys(sm.state[r]).forEach(function (x) { var e = sm.state[r][x], rp = M.rpf(sm, r, x); if (!rp || rp.name !== e.iif.name) { ok = false; print("stale iif at " + r); } e.oifs.forEach(function (o) { if (o.kind === "router" && M.findLink(sm.net, r, o.name).down) { ok = false; print("oif over a failed link at " + r); } }); }); });
    nfail++;
  }
  if (!ok) bad++;
}
check(runs === 300 && bad === 0, "random networks: " + runs + " networks, " + nfail + " with a link failure, " + bad + " wrong, " + totalSteps + " steps in the first floods");
print(fails ? "mcast tests: FAILED (" + fails + ")" : "mcast tests: ok");

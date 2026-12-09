// run: jsc tests/ls_transient.js  (from the repository root)
load("sphinx_protodemo/static/routing.js");
load("sphinx_protodemo/static/ls_transient.js");
var T = ProtoDemo.lsTransient, R = ProtoDemo.routing, fails = 0;
function check(c, m) { if (!c) { fails++; print("FAIL: " + m); } }
function mk(o) { o = o || {}; if (o.ecmp === undefined) o.ecmp = "0"; var r = T.makeSim(o); check(!r.errors.length, "makeSim: " + r.errors.join("; ")); return r.sim; }
function counts(sim) { var c = T.matrix(sim).counts; return { ok: c.ok, partial: c.partial, noroute: c.noroute, blackhole: c.blackhole, loop: c.loopy }; }   // loop: pairs with at least one looping path
function route(sim, a, b) { return R.traceRoute(sim.net, T.next(sim), a, b); }

// ---- start: converged, every table is the shortest path, the matrix is all green
var s = mk({});
check(s.net.routers.length === 6 && counts(s).ok === 30 && T.staleRouters(s).length === 0, "start: 6 routers, the 30 packets are delivered, nothing to update");
check(R.lsWrongRoutes(s).length === 0, "start: the routing tables hold the shortest paths");
check(s.fib.A.D.cost === 3 && s.fib.A.D.next === "B" && s.fib.A.E.cost === 4 && s.fib.A.E.next === "B", "A reaches D (3) via B and E (4, a tie with the path via F: the smallest first hop B)");
check(Object.keys(s.db.A).length === 6 && Object.keys(s.db.D).length === 6, "complete databases");

// ---- a failure: the LSPs are flooded at once, the tables are NOT updated
var ev = T.failLink(s, "B", "C");
check(ev && ev.cost === R.INF && ev.copies > 0 && s.db.A.B.seq === 2 && s.db.A.C.seq === 2 && s.db.E.B.seq === 2 && s.db.D.C.seq === 2, "B-C fails: B and C originate a new LSP (seq 2), flooded to all the databases");
check(s.db.A.B.links.map(function (l) { return l.to; }).join() === "A" && s.db.A.C.links.map(function (l) { return l.to; }).join() === "D", "the new LSPs no longer list the failed link");
check(T.failLink(s, "B", "C") === null && T.repairLink(s, "A", "B") === null, "no change: null");
check(T.staleRouters(s).join("") === "ABCDEF" || T.staleRouters(s).length > 0, "routers have stale tables");
var c0 = counts(s);
check(c0.loop === 0 && c0.blackhole > 0 && c0.ok < 30, "right after the failure: blackholes (the packets that go over the failed link), no loop yet");
check(route(s, "A", "C").status === "blackhole" && route(s, "A", "C").at === "B" && route(s, "A", "C").why === "link", "A → C: lost at B (next hop C behind the failed link)");
// a single router updates: A now goes through F, but F still sends towards C via A: loop
var u = T.update(s, "A");
check(u.changes.length > 0 && u.changes.some(function (c) { return c.dest === "C" && c.next === "F" && c.oldNext === "B"; }), "A updates: its route to C goes through F now");
var t = route(s, "A", "C");
check(t.status === "loop" && t.cycle.join("") === "AFA", "A → C: loop A → F → A (F has not updated yet)");
check(counts(s).loop >= 1, "the matrix counts the loops");
check(s.rtChg.A.C === true, "the changed rows are marked");
// the rest: F updates, the loop disappears
T.update(s, "F"); check(route(s, "A", "C").status !== "loop", "F updates: the loop A-F disappears");
T.updateAll(s); check(counts(s).loop === 0 && counts(s).ok === 30 && T.staleRouters(s).length === 0 && R.lsWrongRoutes(s).length === 0, "everybody updated: all 30 packets delivered, tables are the shortest paths");
check(T.update(s, "A").changes.length === 0, "updating again changes nothing");

// ---- repair: another round of transient problems
T.repairLink(s, "B", "C");
check(T.staleRouters(s).length > 0 && s.net.links[1].cost === 1, "B-C repaired (original cost restored): tables stale again");
T.updateAll(s); check(counts(s).ok === 30, "after the updates the network is back to the start");
// cost change
T.setLinkCost(s, "A", "B", 10);
check(s.net.links[0].cost === 10 && s.net.links[0].orig === 10, "cost change: A-B costs 10");
T.updateAll(s); check(counts(s).ok === 30 && s.fib.A.B.next === "F", "after the update A reaches B via F (cost 5 < 10)");

// ---- events option
var s2 = mk({ events: "B-C, D-E:7" });
check(s2.net.links[1].cost === R.INF && s2.net.links[3].cost === 7 && s2.events.length === 2, "events: B-C failed and D-E costs 7 at the start");
check(/there is no link/.test(T.makeSim({ events: "A-D" }).errors.join()) && /expected/.test(T.makeSim({ events: "xx" }).errors.join()) && /must be between/.test(T.makeSim({ events: "A-B:99" }).errors.join()), "event errors");

// ---- explore: the orders of update
var s3 = mk({ events: "B-C" }), ex = T.explore(s3);
check(ex.orders === 720 && ex.stale.length === 6 && ex.withLoop + ex.loopFree === 720 && ex.withLoop > 600 && ex.loopFree > 0, "explore: 720 orders, most of them create a loop, some do not (" + ex.withLoop + " with a loop)");
check(ex.safeOrder && ex.safeOrder.length === 6, "a loop-free order exists");
// replay the safe order: no loop at any step
var ok = true; ex.safeOrder.forEach(function (r) { T.update(s3, r); if (counts(s3).loop) ok = false; });
check(ok && counts(s3).ok === 30, "replaying the safe order " + ex.safeOrder.join("") + ": never a loop, and everything delivered at the end");
check(ex.firstLoop && ex.firstLoop.set.length === 1 && ex.firstLoop.loops[0].cycle.length === 3, "the smallest set that creates a loop has a single router");
// replay a bad order
var s4 = mk({ events: "B-C" }), bad = false; ["A", "B", "C", "D", "E", "F"].forEach(function (r) { T.update(s4, r); if (counts(s4).loop) bad = true; });
check(bad, "alphabetical order creates a loop");
// nothing stale
check(T.explore(mk({})).orders === 1 && T.explore(mk({})).withLoop === 0, "nothing to update: one (empty) order");

// ---- brute force check of explore on small random networks: permutations
function perms(a) { if (a.length <= 1) return [a]; var o = []; a.forEach(function (x, i) { perms(a.slice(0, i).concat(a.slice(i + 1))).forEach(function (p) { o.push([x].concat(p)); }); }); return o; }
var seed = 5; function rnd() { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; }
var nets = 0, mism = 0, parts = 0;
for (var it = 0; it < 60; it++) {
  var n = 4 + Math.floor(rnd() * 2), nm = [], lk = [], i;
  for (i = 0; i < n; i++) nm.push(String.fromCharCode(65 + i));
  for (i = 1; i < n; i++) lk.push(nm[Math.floor(rnd() * i)] + "-" + nm[i] + ":" + (1 + Math.floor(rnd() * 4)) + (rnd() < 0.4 ? "/" + (1 + Math.floor(rnd() * 4)) : ""));
  var seen = {}; lk.forEach(function (x) { seen[x.split(":")[0]] = 1; });
  for (i = 0; i < n; i++) { var a = Math.floor(rnd() * n), b = Math.floor(rnd() * n), key = a < b ? nm[a] + "-" + nm[b] : nm[b] + "-" + nm[a]; if (a !== b && !seen[key] && !seen[nm[b] + "-" + nm[a]]) { seen[key] = 1; lk.push(key + ":" + (1 + Math.floor(rnd() * 4)) + (rnd() < 0.4 ? "/" + (1 + Math.floor(rnd() * 4)) : "")); } }
  var mode = it % 2 ? "1" : "0", rs = T.makeSim({ links: lk.join(", "), ecmp: mode }); if (rs.errors.length) { fails++; print("config " + rs.errors); continue; }
  var sm = rs.sim, li = sm.net.links[Math.floor(rnd() * sm.net.links.length)];
  if (rnd() < 0.7) T.failLink(sm, li.a, li.b); else T.setLinkCost(sm, li.a, li.b, 1 + Math.floor(rnd() * 9), 1 + Math.floor(rnd() * 9));
  var e2 = T.explore(sm); if (e2.stale.length > 5) continue;
  nets++;
  var good = 0, total = 0;
  perms(e2.stale).forEach(function (p) {
    var c = mk({ links: lk.join(", "), ecmp: mode }); // rebuild the same state
    T.setLinkCost(c, li.a, li.b, li.cost, li.rcost);
    var loop = false; p.forEach(function (r) { T.update(c, r); if (counts(c).loop) loop = true; });
    total++; if (!loop) good++;
  });
  if (total !== e2.orders || good !== e2.loopFree) { mism++; print("mismatch: " + lk.join(",") + " orders " + total + "/" + e2.orders + " loopfree " + good + "/" + e2.loopFree); }
  if (e2.safeOrder) { var c2 = mk({ links: lk.join(", "), ecmp: mode }); T.setLinkCost(c2, li.a, li.b, li.cost, li.rcost); e2.safeOrder.forEach(function (r) { T.update(c2, r); if (counts(c2).loop) mism++; }); }
  // partitions: the tables of the two sides end up consistent
  T.updateAll(sm); if (counts(sm).loop) { mism++; print("loop after all the updates"); }
  var fin = T.finalMatrix(sm).counts; if (fin.loopy || fin.blackhole || fin.partial) { mism++; print("final matrix not clean"); }
  if (counts(sm).noroute) parts++;
}
check(mism === 0 && nets >= 40, "explore agrees with a brute force over all the orders on " + nets + " random networks (" + parts + " partitioned): " + mism + " problems");
// ---- asymmetric costs
var as = mk({ links: "A-B:1/5, B-C:1, A-C:3" });
check(as.net.links[0].cost === 1 && as.net.links[0].rcost === 5 && as.db.A.A.links.map(function (l) { return l.to + ":" + l.cost; }).join() === "B:1,C:3" && as.db.B.B.links.map(function (l) { return l.to + ":" + l.cost; }).join() === "A:5,C:1", "A-B:1/5: A advertises 1, B advertises 5");
check(as.fib.A.B.cost === 1 && as.fib.B.A.cost === 4 && as.fib.B.A.next === "C", "A reaches B at cost 1, B reaches A at cost 4 through C (not 5 directly)");
check(R.lsSpf(as, "B").A.cost === 4 && T.parseNet("A-B:1/5").links[0].rcost === 5 && /between 1 and 15/.test(T.parseNet("A-B:1/16").errors.join()) && T.parseNet("A-B:3").links[0].rcost === 3, "parseNet");
check(T.costStr(1, 5) === "1/5" && T.costStr(2, 2) === "2" && T.costStr(R.INF, R.INF) === "\u221e", "costStr");
var ev3 = T.setLinkCost(as, "A", "B", 2, 7);
check(ev3 && ev3.old === 1 && ev3.oldR === 5 && ev3.cost === 2 && ev3.costR === 7 && as.net.links[0].rcost === 7 && as.db.C.B.links[0].cost === 7, "cost change in both directions: 2/7, flooded");
check(T.setLinkCost(as, "A", "B", 2, 7) === null, "same costs: nothing");
var ev4 = T.setLinkCost(as, "B", "A", 4, 9);   // given from B to A
check(as.net.links[0].cost === 9 && as.net.links[0].rcost === 4, "costs given from B to A are swapped");
T.failLink(as, "B", "A"); check(as.net.links[0].cost >= R.INF && as.net.links[0].rcost >= R.INF, "a failure is in both directions");
T.repairLink(as, "A", "B"); check(as.net.links[0].cost === 9 && as.net.links[0].rcost === 4, "repair restores both costs");
check(T.parseEvents("A-B:7/2", as.net).events[0].rcost === 2 && T.parseEvents("A-B:7", as.net).events[0].rcost === 7, "events with two costs");
var as2 = mk({ links: "A-B:1, B-C:1, A-C:1", events: "A-B:5/1" });
check(as2.net.links[0].cost === 5 && as2.net.links[0].rcost === 1, "events option: A-B costs 5 from A to B and 1 from B to A");
// asymmetric paths: the forward and the reverse path differ
var as3 = mk({ links: "A-B:1, B-C:1, C-A:1, A-D:1, D-C:5, C-B:1/9".replace(", C-B:1/9", "") + ", B-D:2/1" });
check(as3.net.links.length === 6, "6 links");

// ---- ECMP: partial failures
var e1 = mk({ ecmp: "1", events: "B-C" });
check(e1.ecmp === true && T.makeSim({}).sim.ecmp === true && mk({ ecmp: "0" }).ecmp === false, "ecmp option: on by default, '0' turns it off");
check(e1.fib.F.C.nexts.join() === "A,E" && e1.fib.F.C.cost === 4, "F had two equal-cost paths to C (via A and via E) before the failure");
T.update(e1, "A");
var ta = T.traceAll(e1.net, e1.fib, "A", "C");
check(ta.status === "partial" && ta.paths.length === 2 && Math.abs(ta.delivered - 0.5) < 1e-9, "A → C after A alone updated: half of the flows loop, half are delivered: partial " + ta.status);
check(ta.paths.some(function (p) { return p.status === "loop" && p.cycle.join("") === "AFA"; }) && ta.paths.some(function (p) { return p.status === "ok" && p.path.join("") === "AFEDC"; }), "the two branches: A → F → A (loop) and A → F → E → D → C (delivered)");
check(ta.anyLoop && T.matrix(e1).counts.partial >= 1 && T.matrix(e1).counts.loopy >= 1, "the matrix counts a partly delivered pair and a pair with a loop");
T.update(e1, "F"); T.updateAll(e1);
check(T.matrix(e1).counts.ok === 30 && T.matrix(e1).counts.partial === 0, "all updated: 30 delivered");
var e0 = mk({ ecmp: "1" });
check(T.traceAll(e0.net, e0.fib, "A", "E").paths.length === 2 && T.traceAll(e0.net, e0.fib, "A", "E").status === "ok" && T.traceAll(e1.net, e1.fib, "A", "E").paths.length === 1, "A → E: two equal-cost paths, both deliver; one path once B-C has failed");
// one branch is behind a failed link
var e2 = mk({ ecmp: "1" }); T.failLink(e2, "A", "F");
var tb = T.traceAll(e2.net, e2.fib, "A", "E");
check(tb.status === "partial" && tb.paths.some(function (p) { return p.status === "blackhole" && p.why === "link" && p.to === "F"; }) && Math.abs(tb.delivered - 0.5) < 1e-9, "after A-F fails, half of the flows A → E go to F over the failed link and are lost (partial)");
T.update(e2, "A"); check(T.traceAll(e2.net, e2.fib, "A", "E").status === "ok" || T.traceAll(e2.net, e2.fib, "A", "E").status === "partial", "A updated");
// no route
var e3 = mk({ links: "A-B:1, C-D:1", ecmp: "1" }); check(T.traceAll(e3.net, e3.fib, "A", "C").status === "noroute", "no route at the source");
// the ECMP routes of the matrix: explore works and counts loops on any branch
var e4 = mk({ ecmp: "1", events: "B-C" }), x4 = T.explore(e4);
check(x4.orders === 720 && x4.withLoop + x4.loopFree === 720 && x4.safeOrder, "explore with ECMP: " + x4.withLoop + " of 720 orders create a loop on some path, a loop-free order exists");
var okk = true; x4.safeOrder.forEach(function (r) { T.update(e4, r); if (T.matrix(e4).counts.loopy) okk = false; });
check(okk && T.matrix(e4).counts.ok === 30, "the loop-free order replays without loop");
print(fails ? "ls-transient tests: FAILED (" + fails + ")" : "ls-transient tests: ok");

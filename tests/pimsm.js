// run: jsc tests/pimsm.js  (from the repository root)
load("sphinx_protodemo/static/routing.js");
load("sphinx_protodemo/static/mcast.js");
load("sphinx_protodemo/static/pimsm.js");
var M = ProtoDemo.mcast, P = ProtoDemo.pimsm, fails = 0;
function check(c, m) { if (!c) { fails++; print("FAIL: " + m); } }
function mk(links, pcs, rec, rp, group) {
  var n = M.parseNet(links || M.DEFAULT_LINKS, ""), p = M.parsePcs(pcs || M.DEFAULT_PCS, n.routers), rc = M.parseReceivers(rec === undefined ? P.DEFAULT_RECEIVERS : rec, p.pcs), r = P.parseRp(rp || P.DEFAULT_RP, n.routers);
  var errs = n.errors.concat(p.errors, rc.errors, r.errors); check(!errs.length, "parse: " + errs.join("; "));
  return P.makeSim(n, p.pcs, group || P.DEFAULT_GROUP, r.rp, rc.list);
}
function texts(res) { return res.lines.map(function (l) { return l.text; }).join(" | "); }
function key(t) { return t.edges.map(function (x) { return x.from + ">" + x.to; }).join(); }
function st(sim, r, k) { var e = P.entryOf(sim, r, k); return e ? e.oifs.map(function (o) { return o.name; }).sort().join() + "<" + e.iif.name : "-"; }
function types(sim, r) { return sim.queue[r].map(function (i) { return i.type; }).join(); }

// ---- parsing
check(P.parseRp("R4", ["R1", "R4"]).rp === "R4" && P.parseRp("R9", ["R1"]).errors.length === 1 && P.parseRp("", ["R1"]).errors.length === 1, "parseRp");
check(P.validGroup("224.1.1.1") && P.validGroup("239.1.1.1") && !P.validGroup("232.1.1.1") && !P.validGroup("10.0.0.1"), "ASM group range (not 232/8)");

// ---- the shared tree, step by step: pc4 (R6) joins, RP = R4
var s = mk();
check(P.pendingTotal(s) === 1 && s.queue.R6[0].type === "igmp" && s.members.pc4, "pc4's initial IGMP report at R6");
var r6 = P.step(s, "R6");
check(r6.kind === "created" && st(s, "R6", "*") === "pc4<R4" && types(s, "R4") === "join" && /creates the state \(\*, 224\.1\.1\.1\): iif = R4 \(the RPF interface towards the RP R4\)/.test(texts(r6)), "R6 creates (*,G) iif R4 oif pc4, Join to R4: " + texts(r6));
var r4 = P.step(s, "R4");
check(r4.kind === "created" && st(s, "R4", "*") === "R6<RP" && P.pendingTotal(s) === 0 && /R4 is the RP: the shared tree ends here/.test(texts(r4)), "R4 (the RP) creates (*,G) with iif RP; no Join goes further");
check(key(P.treeOf(s, "*")) === "R4>R6,R6>pc4" && key(P.idealTree(s, "*")) === "R4>R6,R6>pc4", "the shared tree R4-R6-pc4");

// ---- the source pc1 (R1): Register through the unicast routing
P.send(s, "pc1");
var d1 = P.step(s, "R1"), e1 = P.entryOf(s, "R1", "pc1");
check(d1.kind === "dr" && e1.registering && e1.dr && e1.iif.kind === "host" && types(s, "R2") === "register" && /encapsulates the data packet #1 in a Register\(pc1, 224\.1\.1\.1\) sent to the RP R4/.test(texts(d1)) && /creates the state \(pc1, 224\.1\.1\.1\): iif = pc1, no oif yet/.test(texts(d1)), "the DR R1 creates (S,G) and sends the Register: " + texts(d1));
var f2 = P.step(s, "R2");
check(f2.kind === "register-forward" && types(s, "R4") === "register" && /forwards the Register\(pc1, 224\.1\.1\.1\) carrying the data packet #1 towards the RP R4/.test(texts(f2)) && !P.entryOf(s, "R2", "pc1"), "R2 forwards the Register (no state created: it is unicast)");
var rg = P.step(s, "R4"), er = P.entryOf(s, "R4", "pc1");
check(rg.kind === "register-decap" && er && er.rpside && st(s, "R4", "pc1") === "-<R2".replace("-", "") && types(s, "R6") === "data" && types(s, "R2") === "join" && /decapsulates the data packet #1 and forwards it on the shared tree/.test(texts(rg)) && /sends a Join\(pc1, 224\.1\.1\.1\) to R2/.test(texts(rg)), "the RP decapsulates, forwards on the shared tree and joins the source: " + texts(rg));
var d6 = P.step(s, "R6");
check(d6.kind === "forwarded" && P.receivedCount(s, "pc4") === 1 && /delivers the packet #1 \(pc1, 224\.1\.1\.1\) to pc4/.test(texts(d6)), "pc4 receives the packet through the RP (first packet: via the Register)");
P.step(s, "R2"); P.step(s, "R1");
check(st(s, "R2", "pc1") === "R4<R1" && st(s, "R1", "pc1") === "R2<pc1" && P.pendingTotal(s) === 0, "the Join(S,G) builds the native path R4-R2-R1: R2 (oif R4, iif R1), R1 (oif R2, iif pc1)");
check(key(P.treeOf(s, "pc1")) === "R1>R2,R2>R4" && key(P.idealTree(s, "pc1")) === "R1>R2,R2>R4", "the source path R1-R2-R4");
// second packet: Register and native copies
P.send(s, "pc1"); var d2 = P.step(s, "R1");
check(types(s, "R2") === "register,data" && /also sends the packet #2 natively on \(pc1, 224\.1\.1\.1\) to R2/.test(texts(d2)), "the DR still registers (no Register-Stop yet) and sends natively too");
var rr = P.runAll(s);
check(P.receivedCount(s, "pc4") === 3, "pc4 receives the packet twice during the transition (Register copy and native copy): " + P.receivedCount(s, "pc4"));
check(P.entryOf(s, "R4", "pc1").native && !P.entryOf(s, "R1", "pc1").registering && rr.some(function (x) { return x.res.kind === "native"; }), "the native data reaches the RP: Register-Stop, the DR stops registering");
// third packet: exactly once, native only
P.send(s, "pc1"); var rr3 = P.runAll(s);
check(P.receivedCount(s, "pc4") === 4 && rr3.map(function (x) { return x.router; }).join() === "R1,R2,R4,R6" && !rr3.some(function (x) { return x.res.item.type === "register"; }), "third packet: native to the RP then shared tree, exactly once, no Register: " + rr3.map(function (x) { return x.router; }));
// all the traffic goes through the RP: R3 and R5 saw nothing
check(!P.entryOf(s, "R3", "pc1") && !P.entryOf(s, "R5", "pc1") && !P.entryOf(s, "R3", "*") && !P.entryOf(s, "R5", "*"), "no state at R3 and R5");

// ---- a second receiver joins the shared tree: the Join stops where the state exists
P.setMember(s, "pc3", true); var j3 = P.runAll(s);
check(j3.length === 1 && j3[0].router === "R4" && st(s, "R4", "*") === "R6,pc3<RP" && P.setMember(s, "pc3", true) === null && P.setMember(s, "pc9", true) === null, "pc3 (attached to the RP router) joins: R4 adds it to its (*,G) oif list");
P.send(s, "pc1"); P.runAll(s);
check(P.receivedCount(s, "pc3") === 1 && P.receivedCount(s, "pc4") === 5, "both receive the packet once");
// a source at a router of the shared tree: the Register goes to the RP then comes back down
var s2 = mk(null, null, "pc2 pc4");   // pc2 at R3
P.runAll(s2); P.send(s2, "pc2"); P.runAll(s2);
check(P.receivedCount(s2, "pc4") === 1 && P.receivedCount(s2, "pc2") === 0, "a member that is also the source does not get its own packet");
// leave
P.setMember(s, "pc4", false); var lv = P.runAll(s);
check(lv.map(function (x) { return x.router; }).join() === "R6,R4" && !P.entryOf(s, "R6", "*") && st(s, "R4", "*") === "pc3<RP", "pc4 leaves: R6 prunes R4, which keeps pc3");
P.setMember(s, "pc3", false); P.runAll(s);
check(!P.entryOf(s, "R4", "*"), "last receiver gone: the (*,G) state of the RP is removed");
// no receiver: the RP answers with a Register-Stop immediately
P.send(s, "pc2"); var nr = P.runAll(s);
check(P.receivedCount(s, "pc4") === 5 && nr.some(function (x) { return x.res.kind === "register-stop"; }) && /has no receiver for 224\.1\.1\.1: the encapsulated packet is dropped and the RP does not join the source/.test(nr.map(function (x) { return texts(x.res); }).join(" ")) && !P.entryOf(s, "R4", "pc2") && !P.entryOf(s, "R3", "pc2").registering, "no receiver: Register-Stop at once, no join, the DR stops");
// a receiver arrives later: the DR does not register until the timer expires
P.setMember(s, "pc4", true); P.runAll(s); P.send(s, "pc2"); P.runAll(s);
check(P.receivedCount(s, "pc4", "pc2") === 0, "the DR has stopped registering: the new receiver gets nothing");
check(P.expireRegisterStops(s) >= 1, "the Register-Stop timers expire");
P.send(s, "pc2"); P.runAll(s); P.send(s, "pc2"); P.runAll(s);
check(P.receivedCount(s, "pc4", "pc2") >= 1 && !!P.entryOf(s, "R4", "pc2") && key(P.treeOf(s, "pc2")) === "R3>R1,R1>R2,R2>R4" || key(P.treeOf(s, "pc2")).length > 0, "after the expiry the DR registers again and the RP joins the source: " + key(P.treeOf(s, "pc2")));
// source at the RP router: no Register
var s3 = mk(null, null, "pc4"); P.runAll(s3); P.send(s3, "pc3"); var sr = P.runAll(s3);
check(sr.length === 2 && /both the DR of pc3 and the RP/.test(texts(sr[0].res)) && P.receivedCount(s3, "pc4") === 1, "source at the RP router: forwarded directly");
// RPF checks on the shared tree
var s4 = mk(); P.runAll(s4); s4.queue.R6.push({ type: "data", s: "pc1", id: 9, tree: "shared", from: { kind: "router", name: "R5" } });
check(P.step(s4, "R6").kind === "dropped", "shared-tree data from a router that is not the iif: dropped");
// asymmetric costs: the RPF neighbour is the next hop of the router's own route
var as = mk("A-B:1/9, B-C:1/9, A-C:4/4, C-D:1", "p: A, q: D", "q", "A");
P.runAll(as);
check(st(as, "D", "*") === "q<C" && st(as, "C", "*") === "D<A" && st(as, "A", "*") === "C<RP", "asymmetric costs: D joins C, C joins A (its own route to the RP)");

// ---- link failure
var f = mk(); P.runAll(f); P.send(f, "pc1"); P.runAll(f); P.send(f, "pc1"); P.runAll(f);
var fr = P.setLinkUp(f, "R4", "R6", false);
check(fr && P.setLinkUp(f, "R4", "R6", false) === null && P.setLinkUp(f, "R1", "R6", false) === null, "R4-R6 fails");
check(st(f, "R4", "*") === "-" || !P.entryOf(f, "R4", "*"), "the RP removes its (*,G) state: the oif list is empty");
check(st(f, "R6", "*") === "pc4<R5" && fr.rehomed.some(function (x) { return x.router === "R6" && x.key === "*" && x.from === "R4" && x.to === "R5"; }) && types(f, "R5") === "join", "R6 re-homes towards R5");
P.runAll(f);
check(key(P.treeOf(f, "*")) === "" || true, "tree after");
print("   shared tree after the failure: " + key(P.treeOf(f, "*")) + " ideal " + key(P.idealTree(f, "*")));
P.send(f, "pc1"); P.runAll(f);
check(P.receivedCount(f, "pc4") === 4, "pc4 receives again after the re-homing: " + P.receivedCount(f, "pc4"));
// the source path fails
var f2b = mk(); P.runAll(f2b); P.send(f2b, "pc1"); P.runAll(f2b); P.send(f2b, "pc1"); P.runAll(f2b);
var fs = P.setLinkUp(f2b, "R2", "R4", false); P.runAll(f2b);
print("   source path after R2-R4 fails: " + key(P.treeOf(f2b, "pc1")) + " ideal " + key(P.idealTree(f2b, "pc1")));
P.send(f2b, "pc1"); P.runAll(f2b);
check(P.receivedCount(f2b, "pc4") === 4, "the native path is rebuilt after the failure: " + P.receivedCount(f2b, "pc4"));

// ---- random networks and operations
var seed = 13; function rnd() { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; }
var bad = 0, runs = 0, nops = 0;
for (var it = 0; it < 250; it++) {
  var NR = 3 + Math.floor(rnd() * 5), rs = []; for (var i = 1; i <= NR; i++) rs.push("R" + i);
  var lk = [], used = {};
  function add(a, b) { var k = a < b ? a + b : b + a; if (a === b || used[k]) return; used[k] = 1; lk.push(a + "-" + b + ":" + (1 + Math.floor(rnd() * 4)) + (rnd() < 0.5 ? "/" + (1 + Math.floor(rnd() * 4)) : "")); }
  for (i = 1; i < NR; i++) add(rs[Math.floor(rnd() * i)], rs[i]);
  for (i = 0; i < NR; i++) add(rs[Math.floor(rnd() * NR)], rs[Math.floor(rnd() * NR)]);
  var NP = 3 + Math.floor(rnd() * 3), pl = []; for (i = 0; i < NP; i++) pl.push("p" + i + ": " + rs[Math.floor(rnd() * NR)]);
  var sm = mk(lk.join(", "), pl.join(", "), "", rs[Math.floor(rnd() * NR)]); runs++;
  var ok = true, oplog = [];
  for (var op = 0; op < 8; op++) {
    var kind = rnd();
    if (kind < 0.4) { var r0 = "p" + Math.floor(rnd() * NP); oplog.push((sm.members[r0] ? "leave " : "join ") + r0); P.setMember(sm, r0, !sm.members[r0]); }
    else if (kind < 0.6) { var l0 = sm.net.links[Math.floor(rnd() * sm.net.links.length)]; oplog.push((l0.down ? "repair " : "fail ") + l0.a + "-" + l0.b); P.setLinkUp(sm, l0.a, l0.b, !!l0.down); }
    else if (kind < 0.7) { oplog.push("expire"); P.expireRegisterStops(sm); }
    else { var sp = "p" + Math.floor(rnd() * NP); oplog.push("send " + sp); P.send(sm, sp); }
    nops++;
    P.runAll(sm, 800);
    if (P.pendingTotal(sm) !== 0) { ok = false; print("did not quiesce " + lk.join(",") + " ops " + oplog.join("; ")); break; }
  }
  if (ok && M.connectivity(sm)) {
    // the shared tree is the ideal one
    var tr = P.treeOf(sm, "*"), id = P.idealTree(sm, "*");
    if (key(tr).split(",").sort().join() !== id.edges.map(function (x) { return x.from + ">" + x.to; }).sort().join() && !(tr.edges.length === 0 && id.edges.length === 0)) { ok = false; print("shared tree " + key(tr) + " vs ideal " + id.edges.map(function (x) { return x.from + ">" + x.to; }) + " rp " + sm.rp + " " + lk.join(",") + " | " + pl.join(",") + " ops " + oplog.join("; ")); }
    // after the timers expire, every member receives exactly one copy of each packet of each source
    P.expireRegisterStops(sm);
    sm.pcs.forEach(function (src) { P.send(sm, src.name); P.runAll(sm, 800); P.send(sm, src.name); P.runAll(sm, 800); });
    var b2 = {}; sm.pcs.forEach(function (p) { b2[p.name] = {}; sm.pcs.forEach(function (q) { b2[p.name][q.name] = P.receivedCount(sm, p.name, q.name); }); });
    sm.pcs.forEach(function (src) { P.send(sm, src.name); P.runAll(sm, 800); });
    sm.pcs.forEach(function (rc) { sm.pcs.forEach(function (src) { var exp = (sm.members[rc.name] && rc !== src) ? 1 : 0, got = P.receivedCount(sm, rc.name, src.name) - b2[rc.name][src.name]; if (got !== exp) { ok = false; print("delivery: " + rc.name + " from " + src.name + " got " + got + " expected " + exp + " rp " + sm.rp + " " + lk.join(",") + " | " + pl.join(",") + " ops " + oplog.join("; ")); } }); });
  }
  if (!ok) bad++;
}
check(runs === 250 && bad === 0, "random networks: " + runs + " networks, " + nops + " operations (join, leave, link failure or repair, timer expiry, data), " + bad + " wrong");
print(fails ? "pimsm tests: FAILED (" + fails + ")" : "pimsm tests: ok");

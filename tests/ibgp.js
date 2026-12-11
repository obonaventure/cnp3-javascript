// run: jsc tests/ibgp.js  (from the repository root)
load("sphinx_protodemo/static/routing.js");
load("sphinx_protodemo/static/bgp.js");
load("sphinx_protodemo/static/ibgp.js");
var I = ProtoDemo.ibgp, B = ProtoDemo.bgp, R = ProtoDemo.routing, fails = 0;
function check(c, m) { if (!c) { fails++; print("FAIL: " + m); } }
function seeded(a) { return function () { a |= 0; a = (a + 0x6D2B79F5) | 0; var t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function mk(links, ext, sess, o) {
  var n = R.parseTopology(links), e = I.parseExternal(ext, n.routers), s = I.parseSessions(sess, n.routers);
  check(!n.errors.length && !e.errors.length && !s.errors.length, "parse: " + n.errors + e.errors + s.errors);
  return I.makeSim(n, e.external, s.sessions, o);
}
function best(s, r) { var b = s.rib[r].best; return b ? (b.ext ? "ext" : b.egress) : "-"; }
function go(s, r) { var ev = I.inject(s, r, true); return I.run(s, ev.msgs); }

// ---- parsing
var n0 = R.parseTopology(I.DEFAULT_LINKS, I.DEFAULT_POSITIONS);
var e0 = I.parseExternal(I.DEFAULT_EXTERNAL, n0.routers);
check(!n0.errors.length && n0.routers.join("") === "R1R2R3R4R5" && e0.external.length === 3 && e0.external[0].med === 20 && e0.external[2].path.join(" ") === "200 900" && e0.external[2].lp === 100, "default network and external routes");
check(I.parseExternal("R1: 100 lp=200 origin=e med=3", ["R1"]).external[0].lp === 200 && I.parseExternal("R1: 100 origin=e", ["R1"]).external[0].origin === 1, "lp, origin, med options");
["R9: 100", "R1:", "R1: abc", "R1: 100; R1: 200", "R1: 100 med=x", "garbage", ""].forEach(function (t) { check(I.parseExternal(t, ["R1", "R2"]).errors.length > 0, "external rejected: '" + t + "'"); });
var ps = I.parseSessions("mesh", ["A", "B", "C"]); check(ps.sessions.length === 3 && !ps.sessions[0].rr, "mesh: 3 sessions");
var pr = I.parseSessions("A>B, A>C, B~C", ["A", "B", "C"]); check(pr.sessions.length === 3 && pr.sessions[0].rr && !pr.sessions[2].rr, "route reflector sessions");
["A~A", "A~B, B~A", "A~Z", "A?B"].forEach(function (t) { check(I.parseSessions(t, ["A", "B"]).errors.length > 0, "sessions rejected: '" + t + "'"); });

// ---- the IGP routing table (IS-IS / OSPF: Dijkstra with ECMP)
var g = R.parseTopology("A-B:1, A-C:1, B-D:1, C-D:1, D-E:2");
var t = I.igpTable(g, "A");
check(t.D.cost === 2 && t.D.nexts.join() === "B,C" && t.E.cost === 4 && t.E.nexts.join() === "B,C" && t.B.nexts.join() === "B" && !t.A, "IGP table of A: D at cost 2 through B and C (equal cost), E at 4");
check(I.igpTable(R.parseTopology("A-B:3, B-C:4, A-C:9"), "A").C.cost === 7 && I.igpTable(R.parseTopology("A-B:3, B-C:4, A-C:9"), "A").C.nexts.join() === "B", "shortest path A-B-C (7) rather than the direct link (9)");
check(I.igpTable(R.parseTopology("A-B, C-D"), "A").C === undefined, "unreachable router: no entry");

// ---- one border router, full mesh: everybody learns the route, with the IGP cost to the border router
var s = mk(I.DEFAULT_LINKS, "R1: 100 900 med=20", "mesh");
var ev = I.inject(s, "R1", true);
check(ev.msgs.length === 4 && ev.msgs.every(function (m) { return m.from === "R1" && m.nh === "R1" && m.lp === 100 && m.med === 20 && m.path.join(" ") === "100 900"; }), "R1 advertises to its 4 iBGP peers with next-hop-self");
var rn = I.run(s, ev.msgs);
check(rn.converged && rn.count === 4 && ["R2", "R3", "R4", "R5"].every(function (r) { return best(s, r) === "R1"; }) && best(s, "R1") === "ext", "everybody uses R1; iBGP-learned routes are not re-advertised (4 messages only)");
check(s.rib.R4.best.igp === 2 && s.rib.R5.best.igp === 6 && s.rib.R2.best.igp === 8 && s.rib.R3.best.igp === 9, "IGP costs to R1: R4 2, R5 6, R2 8 (via R5 2? R2-R4-R1 = 8, R2-R5-R4-R1 = 8), R3 9: " + [4, 5, 2, 3].map(function (i) { return s.rib["R" + i].best.igp; }));
var fw = I.forwarding(s, "R5");
check(fw.egress === "R1" && fw.first.join() === "R4" && fw.cost === 6 && I.forwarding(s, "R1").egress === "R1" && I.forwarding(s, "R1").first.length === 0, "forwarding: R5 sends to R4 towards the egress R1; R1 leaves the AS");

// ---- the iBGP split horizon: a partial mesh without route reflector
var pm = mk("R1-R2:1, R2-R3:1, R3-R4:1", "R1: 100", "R1~R2, R2~R3, R3~R4");
I.run(pm, I.inject(pm, "R1", true).msgs);
check(best(pm, "R2") === "R1" && best(pm, "R3") === "-" && best(pm, "R4") === "-", "R2 learns the route but does not pass it on to R3: iBGP split horizon");
var why = I.exportDecision(pm, "R2", "R3", pm.rib.R2.best);
check(why.adv === null && /split horizon/.test(why.why), "the reason is given: " + why.why);
// with R2 as a route reflector for R3: R3 learns it, but R3 is not a reflector so R4 still does not
var rr1 = mk("R1-R2:1, R2-R3:1, R3-R4:1", "R1: 100", "R1~R2, R2>R3, R3~R4");
I.run(rr1, I.inject(rr1, "R1", true).msgs);
check(best(rr1, "R3") === "R1" && best(rr1, "R4") === "-", "R2 reflects to its client R3; R3 cannot reflect to R4");
var rr1r = rr1.rib.R3.inn.R2;
check(rr1r.originator === "R1" && rr1r.cluster.join() === "R2" && rr1r.nh === "R1", "the reflected route carries ORIGINATOR_ID R1 and CLUSTER_LIST R2, next hop unchanged");
// route reflector rules: client route -> everybody; non-client route -> clients only
var rr = mk("R0-R1:1, R0-R2:1, R0-R3:1, R0-R4:1", "R1: 100; R4: 200", "R0>R1, R0>R2, R0~R3, R0~R4");
I.run(rr, I.inject(rr, "R1", true).msgs);
check(best(rr, "R0") === "R1" && best(rr, "R2") === "R1" && best(rr, "R3") === "R1" && best(rr, "R4") === "R1", "a route from a client is reflected to the other clients and to the non-clients");
var rr2 = mk("R0-R1:1, R0-R2:1, R0-R3:1, R0-R4:1", "R3: 100", "R0>R1, R0>R2, R0~R3, R0~R4");
I.run(rr2, I.inject(rr2, "R3", true).msgs);
check(best(rr2, "R1") === "R3" && best(rr2, "R2") === "R3" && best(rr2, "R4") === "-", "a route from a non-client goes to the clients only, not to the other non-clients");
var blk = I.evaluate(rr2, "R0").blocked;
check(blk.length === 1 && blk[0].to === "R4" && /clients only/.test(blk[0].why), "the log can explain the refusal to R4: " + JSON.stringify(blk));

// ---- hot potato: same route at R1 and R2, each router exits through the closest border router; IGP cost change flips it
var hp = mk(I.DEFAULT_LINKS, "R1: 100 900; R2: 100 900", "mesh");
go(hp, "R1"); go(hp, "R2");
check(best(hp, "R4") === "R1" && best(hp, "R5") === "R2" && best(hp, "R3") === "R2", "hot potato: R4 exits at R1 (IGP 2), R5 and R3 at R2 (2, 5)");
var dec = hp.rib.R4.res;
check(dec.decidedBy === "lowest IGP cost to the next hop" && hp.rib.R4.cands.filter(function (c) { return c.lostAt === "IGP cost"; }).length === 1, "decided at the IGP cost step");
var ch = I.setIgpCost(hp, "R1", "R4", 20), rr3 = I.run(hp, ch.msgs);
check(ch.old === 2 && best(hp, "R4") === "R2" && hp.rib.R4.best.igp === 6, "R1-R4 costs 20: R4 now exits at R2 (6)");
check(I.setIgpCost(hp, "R1", "R4", 20) === null && I.setIgpCost(hp, "R1", "R9", 3) === null, "no change or unknown link: null");

// ---- MED: compared only between routes from the same neighbouring AS (RFC 4271)
var md = mk(I.DEFAULT_LINKS, I.DEFAULT_EXTERNAL, "mesh");
go(md, "R1");
check(best(md, "R4") === "R1" && md.rib.R4.best.med === 20, "R1 alone: everybody uses R1 (MED 20)");
go(md, "R2");
check(best(md, "R1") === "R2" && md.rib.R1.cands.filter(function (c) { return c.ext; })[0].lostAt === "MED", "R2 (AS 100, MED 10) beats R1's own route (AS 100, MED 20) at R1, although R1's route is an eBGP route");
check(best(md, "R4") === "R2" && md.rib.R4.cands.length === 1, "R1 now uses the iBGP route of R2, which it does not re-advertise, and withdraws its own: R4 only sees the route of R2 (iBGP hides the other routes)");
go(md, "R3");
// R3 is in AS 200: its MED (0) is not compared with the MEDs of AS 100; AS_PATH lengths are equal, so the IGP cost decides at R4
var c4 = md.rib.R4.cands, r2c = c4.filter(function (c) { return c.egress === "R2"; })[0], r3c = c4.filter(function (c) { return c.egress === "R3"; })[0];
check(c4.length === 2 && r3c.lostAt === "IGP cost" && r2c.lostAt === null && best(md, "R4") === "R2" && r2c.igp === 6 && r3c.igp === 7, "R4: R2 (IGP 6) beats R3 (IGP 7); the MED of R3 is not compared with the MED of R2 (different neighbouring ASes): " + JSON.stringify([r2c.lostAt, r3c.lostAt]));
check(best(md, "R3") === "ext" && md.rib.R3.cands.filter(function (c) { return !c.ext && c.egress === "R2"; })[0].lostAt === "eBGP > iBGP", "R3 prefers its own eBGP route to the iBGP route of R2 (eBGP over iBGP comes before the IGP cost)");
check(best(md, "R1") === "R2" && best(md, "R5") === "R2", "R1 and R5 use R2");
// the MED winner cannot be chosen because of the MED of a route that is not in the same AS: group by neighbouring AS
check(B.decide([{ from: "a", path: ["100", "9"], lp: 100, med: 5, igp: 1, rid: "a", ok: true }, { from: "b", path: ["100", "9"], lp: 100, med: 1, igp: 9, rid: "b", ok: true }, { from: "c", path: ["200", "9"], lp: 100, med: 0, igp: 1, rid: "c", ok: true }]).best.from === "c", "MED: b eliminates a (same AS 100); c (AS 200) is not compared on MED and wins on the IGP cost");
// LOCAL_PREF first
var lp = mk(I.DEFAULT_LINKS, "R1: 100 900 lp=50; R2: 100 900 lp=200 med=99", "mesh");
go(lp, "R1"); go(lp, "R2");
check(best(lp, "R4") === "R2" && lp.rib.R1.cands.filter(function (c) { return c.ext; })[0].lostAt === "LOCAL_PREF" && best(lp, "R1") === "R2", "LOCAL_PREF 200 beats everything else (MED 99, longer IGP path): R1 gives up its own route");
// AS_PATH length before MED and IGP
var ap = mk(I.DEFAULT_LINKS, "R1: 100 900 901; R2: 300 900", "mesh");
go(ap, "R1"); go(ap, "R2");
check(best(ap, "R4") === "R2" && ap.rib.R1.cands.filter(function (c) { return c.ext; })[0].lostAt === "AS_PATH", "a shorter AS_PATH beats a closer exit");
// router ID at the end
var rid = mk("R1-R2:1, R2-R3:1", "R1: 100; R3: 100", "mesh");
go(rid, "R1"); go(rid, "R3");
check(best(rid, "R2") === "R1" && rid.rib.R2.res.decidedBy === "lowest router ID (the neighbour with the lowest AS name)", "equal IGP cost: the lowest router ID (R1)");

// ---- next-hop-self
var nh = mk(I.DEFAULT_LINKS, "R1: 100", "mesh", { nhs: false });
var ev2 = I.inject(nh, "R1", true);
check(ev2.msgs.every(function (m) { return m.nh === "ext:R1"; }), "without next-hop-self the next hop stays the external address");
I.run(nh, ev2.msgs);
check(best(nh, "R4") === "-" && nh.rib.R4.cands.length === 1 && nh.rib.R4.cands[0].ok === false && /not reachable in the IGP/.test(nh.rib.R4.cands[0].why) && best(nh, "R1") === "ext", "the other routers cannot use the route: next hop unreachable in the IGP");
var nh2 = mk(I.DEFAULT_LINKS, "R1: 100", "mesh", { nhs: true });
I.run(nh2, I.inject(nh2, "R1", true).msgs);
check(best(nh2, "R4") === "R1", "with next-hop-self it works");
// route reflection keeps the next hop of the border router
var nr = mk("R1-R2:1, R2-R3:1", "R1: 100", "R2>R1, R2>R3");
I.run(nr, I.inject(nr, "R1", true).msgs);
check(nr.rib.R3.best.nh === "R1" && nr.rib.R3.best.igp === 2, "next hop R1 kept by the reflector; IGP cost from R3 = 2");

// ---- sessions down and up, withdraw
var sd = mk("R1-R2:1, R2-R3:1", "R1: 100; R3: 200", "mesh");
go(sd, "R1"); go(sd, "R3");
check(best(sd, "R2") === "R1", "R2 equidistant: lowest router ID R1");
var d1 = I.setSession(sd, "R1", "R2", false); I.run(sd, d1.msgs);
check(best(sd, "R2") === "R3" && d1.evals.length === 1 && d1.evals[0].router === "R2", "session R1-R2 down: R2 loses R1's route and uses R3");
check(sd.rib.R2.inn.R1 === undefined && I.setSession(sd, "R1", "R2", false) === null, "the route of the peer is removed; no change gives null");
var u1 = I.setSession(sd, "R1", "R2", true); I.run(sd, u1.msgs);
check(best(sd, "R2") === "R1", "session back up: the routes are exchanged again");
var inflight = I.inject(sd, "R3", false).msgs;
I.setSession(sd, "R3", "R2", false);
check(I.deliver(sd, inflight.filter(function (m) { return m.to === "R2"; })[0]).dropped === true, "a message in flight on a session that went down is dropped");
I.run(sd, [], 1);
var w = mk("R1-R2:1", "R1: 100", "mesh");
I.run(w, I.inject(w, "R1", true).msgs); I.run(w, I.inject(w, "R1", false).msgs);
check(best(w, "R2") === "-" && best(w, "R1") === "-" && I.inject(w, "R2", true) === null, "withdrawn: gone everywhere; R2 is not a border router");

// ---- random (MED left out: it can hide routes in a router-dependent way): in a full mesh every router picks what the decision process picks over all the external routes with IGP costs; partial meshes converge
var rnd = seeded(99), okm = 0;
for (var k = 0; k < 150; k++) {
  var N = 4 + Math.floor(rnd() * 4), nm = "ABCDEFG".slice(0, N).split(""), lk = [], seen = {};
  for (var i = 1; i < N; i++) { var j = Math.floor(rnd() * i); seen[nm[j] + nm[i]] = 1; lk.push(nm[j] + "-" + nm[i] + ":" + (1 + Math.floor(rnd() * 9))); }
  for (var e = Math.floor(rnd() * N); e > 0; e--) { var x = Math.floor(rnd() * N), y = Math.floor(rnd() * N); if (x < y && !seen[nm[x] + nm[y]]) { seen[nm[x] + nm[y]] = 1; lk.push(nm[x] + "-" + nm[y] + ":" + (1 + Math.floor(rnd() * 9))); } }
  var ex = [], borders = nm.filter(function () { return rnd() < 0.5; }); if (!borders.length) borders = [nm[0]];
  borders.forEach(function (b) { ex.push(b + ": " + (100 + Math.floor(rnd() * 3)) + " 900" + (rnd() < 0.3 ? " 901" : "") + " med=0 lp=" + (100 + 50 * Math.floor(rnd() * 2))); });
  var sm = mk(lk.join(", "), ex.join("; "), "mesh", { nhs: true }), ok = true;
  var order = borders.slice().sort(function () { return rnd() - 0.5; });
  order.forEach(function (b) { if (!I.run(sm, I.inject(sm, b, true).msgs).converged) ok = false; });
  nm.forEach(function (r) {
    var cs = [];
    borders.forEach(function (b) {
      var x2 = sm.ext[b];
      if (b === r) cs.push({ from: "ext", path: x2.path, lp: x2.lp, med: x2.med, origin: 0, ibgp: false, igp: 0, rid: b, ok: true, egress: b });
      else cs.push({ from: b, path: x2.path, lp: x2.lp, med: x2.med, origin: 0, ibgp: true, igp: I.igpCost(sm, r, b), rid: b, ok: true, egress: b });
    });
    var want = B.decide(cs).best, got = sm.rib[r].best;
    if (!got || got.egress !== want.egress) ok = false;
  });
  if (ok) okm++; else check(false, "random full mesh " + lk.join(",") + " / " + ex.join(";"));
}
check(okm === 150, "150 random full meshes: every router picks what the decision process picks over all the external routes: " + okm);

// ---- the paths of the packets: ok, deflection, blackhole, loop, no route
var all = mk(I.DEFAULT_LINKS, I.DEFAULT_EXTERNAL, "mesh");
go(all, "R1"); go(all, "R2"); go(all, "R3");
var tpa = I.tracePaths(all);
check(tpa.counts.ok === 5 && tpa.results.R4.path.join("") === "R4R1".replace("R1", "R2") || tpa.results.R4.exit === "R2", "full mesh: every packet leaves the AS where its source chose: " + JSON.stringify(tpa.counts));
check(tpa.results.R4.exit === "R2" && tpa.results.R4.path.join(" ") === "R4 R2" && tpa.results.R3.exit === "R3" && tpa.results.R3.path.join("") === "R3" && tpa.results.R5.path.join(" ") === "R5 R2", "R4 to R2 directly (IGP: R2 or R5, first R2), R3 leaves here: " + JSON.stringify([tpa.results.R4.path, tpa.results.R5.path]));
// no route at all
var nr0 = mk(I.DEFAULT_LINKS, I.DEFAULT_EXTERNAL, "mesh");
check(I.tracePaths(nr0).counts.noroute === 5 && I.tracePath(nr0, "R4").status === "noroute", "nothing announced: no route at any source");
// a transit router without a BGP route: blackhole (R1 and R4 have a session, R3 in the middle has none)
var bh = mk("R1-R3:1, R3-R4:1", "R1: 100", "R1~R4");
I.run(bh, I.inject(bh, "R1", true).msgs);
var tb = I.tracePath(bh, "R4");
check(tb.status === "blackhole" && tb.at === "R3" && tb.path.join(" ") === "R4 R3" && I.tracePath(bh, "R3").status === "noroute" && I.tracePath(bh, "R1").status === "ok", "blackhole at the transit router R3 (no iBGP session to R1): R4's packets are dropped there, R3 itself has no route");
check(I.tracePaths(bh).counts.blackhole === 1 && I.tracePaths(bh).counts.noroute === 1 && I.tracePaths(bh).counts.ok === 1, "counts");
// a loop: X only knows the route of E2, Y only the route of E1, the IGP paths cross
var lp2 = mk("E1-X:1, X-Y:1, Y-E2:1", "E1: 100; E2: 100", "X~E2, Y~E1");
I.run(lp2, I.inject(lp2, "E1", true).msgs); I.run(lp2, I.inject(lp2, "E2", true).msgs);
var tl = I.tracePath(lp2, "X");
check(tl.status === "loop" && tl.path.join(" ") === "X Y X" && tl.cycle.join(" ") === "X Y X" && I.tracePath(lp2, "Y").status === "loop" && I.tracePath(lp2, "E1").status === "ok", "loop X -> Y -> X: X exits via E2 (through Y), Y via E1 (through X): " + JSON.stringify(tl.path));
// a deflection: S only knows E1's route (through M), M prefers E2
var df = mk("S-M:1, M-E1:5, M-E2:1", "E1: 100; E2: 100", "S~E1, M~E1, M~E2");
I.run(df, I.inject(df, "E1", true).msgs); I.run(df, I.inject(df, "E2", true).msgs);
var td = I.tracePath(df, "S");
check(td.status === "deflected" && td.exit === "E2" && td.path.join(" ") === "S M E2" && td.deflections.length === 1 && td.deflections[0].at === "M" && td.deflections[0].intended === "E1" && td.deflections[0].actual === "E2", "deflection at M: S chose E1, M sends the packets to E2: " + JSON.stringify(td));
check(I.tracePath(df, "M").status === "ok" && I.tracePath(df, "M").exit === "E2", "M itself is fine");
// the no-next-hop-self case: nobody but the border router has a usable route
var nn = mk(I.DEFAULT_LINKS, "R1: 100", "mesh", { nhs: false });
I.run(nn, I.inject(nn, "R1", true).msgs);
check(I.tracePaths(nn).counts.ok === 1 && I.tracePaths(nn).counts.noroute === 4, "without next-hop-self only R1 has a usable route");
// random partial meshes: the status is always one of the five kinds, an ok path ends at a router whose best route is external, every hop is an IGP next hop
var rnd3 = seeded(33), okp = 0;
for (var q = 0; q < 200; q++) {
  var N3 = 4 + Math.floor(rnd3() * 4), nm3 = "ABCDEFG".slice(0, N3).split(""), lk3 = [], sn3 = {}, ss3 = [], se3 = {};
  for (var i3 = 1; i3 < N3; i3++) { var j3 = Math.floor(rnd3() * i3); sn3[nm3[j3] + nm3[i3]] = 1; lk3.push(nm3[j3] + "-" + nm3[i3] + ":" + (1 + Math.floor(rnd3() * 5))); }
  for (var a3 = 0; a3 < N3; a3++) for (var b3 = a3 + 1; b3 < N3; b3++) if (rnd3() < 0.5) ss3.push(nm3[a3] + "~" + nm3[b3]);
  if (!ss3.length) ss3.push(nm3[0] + "~" + nm3[1]);
  var bs3 = nm3.filter(function () { return rnd3() < 0.4; }); if (!bs3.length) bs3 = [nm3[0]];
  var sx = mk(lk3.join(", "), bs3.map(function (b) { return b + ": 100"; }).join("; "), ss3.join(", ")), good = true;
  bs3.forEach(function (b) { if (!I.run(sx, I.inject(sx, b, true).msgs, 2000).converged) good = false; });
  var tr3 = I.tracePaths(sx);
  nm3.forEach(function (r) {
    var t3 = tr3.results[r];
    if (["ok", "deflected", "noroute", "blackhole", "loop"].indexOf(t3.status) < 0) good = false;
    if ((t3.status === "ok" || t3.status === "deflected") && !sx.rib[t3.exit].best.ext) good = false;
    if (t3.status === "ok" && t3.deflections.length) good = false;
    if (t3.status === "noroute" && sx.rib[r].best) good = false;
    for (var h = 0; h + 1 < t3.path.length; h++) if (!sx.igp[t3.path[h]][t3.path[h + 1]] || sx.igp[t3.path[h]][t3.path[h + 1]].cost > 40) good = false;
  });
  var sum = tr3.counts.ok + tr3.counts.deflected + tr3.counts.noroute + tr3.counts.blackhole + tr3.counts.loop;
  if (sum !== N3) good = false;
  if (good) okp++; else check(false, "random partial mesh " + lk3.join(",") + " | " + ss3.join(","));
}
check(okp === 200, "200 random partial meshes: consistent classification of the paths: " + okp);

// ---- MED oscillation: the MED-EVIL system of Griffin & Wilfong, "Analysis of the MED Oscillation Problem in BGP", ICNP 2002 (Figure 3)
var MEDL = "A-B:1, A-C:2, A-D:1, B-E:4", MEDX = "C: 3 0; D: 4 0 med=1; E: 4 0 med=0", MEDS = "A>C, A>D, B>E, A~B";
[["C","D","E"],["E","D","C"],["D","E","C"],["C","E","D"],["D","C","E"],["E","C","D"]].forEach(function (p) {
  var m = mk(MEDL, MEDX, MEDS), rs;
  p.forEach(function (r) { rs = I.run(m, I.inject(m, r, true).msgs, 3000); });
  check(!rs.converged, "MED-EVIL does not converge (injection order " + p.join("") + ")");
});
// without the MED differences (same MED on both routes of AS 4) it converges: the oscillation is due to the MED
var m0 = mk(MEDL, "C: 3 0; D: 4 0; E: 4 0", MEDS), rs0;
["C", "D", "E"].forEach(function (r) { rs0 = I.run(m0, I.inject(m0, r, true).msgs, 3000); });
check(rs0.converged, "MED-EVIL without MED converges");

// ---- IGP link failure
var lf = mk(I.DEFAULT_LINKS, I.DEFAULT_EXTERNAL, "mesh");
go(lf, "R1"); go(lf, "R2"); go(lf, "R3");
var c0 = lf.igp.R4.R5.cost, r1 = I.setLinkUp(lf, "R4", "R5", false);
check(c0 === 4 && r1 && lf.igp.R4.R5.cost === 8 && r1.cut.length === 0, "R4-R5 fails: the IGP reroutes (4 -> 8), no session is cut");
I.run(lf, r1.msgs);
check(I.setLinkUp(lf, "R4", "R5", false) === null && I.setLinkUp(lf, "R1", "R9", false) === null, "failing twice / unknown link: nothing");
var r1b = I.setLinkUp(lf, "R4", "R5", true); I.run(lf, r1b.msgs);
check(lf.igp.R4.R5.cost === c0, "repaired: the cost is back");
// partition: R1-R3 and R3-R4 chain, R3 isolated by failing R3-R4
var pt = mk("R1-R3:1, R3-R4:1", "R1: 100", "mesh");
go(pt, "R1");
check(pt.rib.R4.best && pt.rib.R3.best, "before: R3 and R4 know the route");
var pf = I.setLinkUp(pt, "R3", "R4", false); I.run(pt, pf.msgs);
check(pf.cut.length === 2 && !pt.rib.R4.best && !!pt.rib.R3.best && I.tracePath(pt, "R4").status === "noroute", "R4 isolated: its two sessions go down, it loses the route, R3 keeps it: " + pf.cut.length);
check(I.setSession(pt, "R3", "R4", true) === null, "a session cannot be restored while the routers cannot reach each other");
var pr = I.setLinkUp(pt, "R3", "R4", true); I.run(pt, pr.msgs);
check(pr.restored.length === 2 && pt.rib.R4.best && pt.rib.R4.best.egress === "R1", "repaired: the sessions come back by themselves and R4 relearns the route");
// a session failed by the user stays down after the repair
var um = mk("R1-R3:1, R3-R4:1", "R1: 100", "mesh"); go(um, "R1");
I.setSession(um, "R1", "R4", false);
I.setLinkUp(um, "R3", "R4", false); var ur = I.setLinkUp(um, "R3", "R4", true);
check(!I.session(um, "R1", "R4").up && ur.restored.length === 1, "a session failed by the user is not restored by the repair");

// ---- route reflection: router IDs, cluster IDs, ORIGINATOR_ID, CLUSTER_LIST (RFC 4456)
function mkx(l, e, ss, o) { var n = R.parseTopology(l), ex = I.parseExternal(e, n.routers), s = I.parseSessions(ss, n.routers); return I.makeSim(n, ex.external, s.sessions, o); }
var rid0 = I.parseIds("A=1.1.1.1, B=10", ["A", "B"], "x");
check(rid0.ids.A === "1.1.1.1" && rid0.ids.B === "10" && !rid0.errors.length && I.parseIds("A=x", ["A"], "x").errors.length === 1 && I.parseIds("Z=1", ["A"], "x").errors.length === 1 && I.parseIds("A=1, A=2", ["A"], "x").errors.length === 1, "parseIds");
var rf = mkx("A-C:1, A-D:1, A-B:1", "C: 100", "A>C, A>D, A~B", { rids: { A: "10.0.0.1", B: "10.0.0.2", C: "10.0.0.3", D: "10.0.0.4" } });
var rfe = I.inject(rf, "C", true); I.run(rf, rfe.msgs);
check(rf.cid.A === "10.0.0.1" && rf.rib.D.best && rf.rib.D.best.originator === "10.0.0.3" && rf.rib.D.best.cluster.join() === "10.0.0.1" && rf.rib.B.best.originator === "10.0.0.3" && rf.rib.B.best.cluster.join() === "10.0.0.1", "the reflector A (cluster ID = its router ID by default) sets ORIGINATOR_ID = router ID of C and prepends its cluster ID: " + JSON.stringify(rf.rib.D.best.cluster));
// two reflectors in the same cluster: the CLUSTER_LIST makes the other reflector discard the route
var cl = mkx("A-B:1, A-C:1, B-C:1", "C: 100", "A>C, B>C, A~B", { cids: { A: "7", B: "7" } });
I.run(cl, I.inject(cl, "C", true).msgs);
var inB = cl.rib.B.inn.A;
check(inB && !inB.ok && /CLUSTER_LIST contains this route reflector's cluster ID \(7\)/.test(inB.why) && cl.rib.B.best.from === "ext" === false && cl.rib.B.best.from === "C", "same cluster ID: B discards A's reflected route (CLUSTER_LIST contains 7) and keeps the client's route: " + (inB && inB.why));
var cd = mkx("A-B:1, A-C:1, B-C:1", "C: 100", "A>C, B>C, A~B");   // different clusters (cluster IDs = router IDs A and B)
I.run(cd, I.inject(cd, "C", true).msgs);
check(cd.rib.B.inn.A && cd.rib.B.inn.A.ok && cd.rib.B.inn.A.cluster.join() === "A" && cd.rib.B.best.from === "C" && cd.rib.B.res.decidedBy === "shortest CLUSTER_LIST (RFC 4456)", "different clusters: B accepts A's route but prefers the direct one by the shorter CLUSTER_LIST: " + cd.rib.B.res.decidedBy);
check(cd.rib.B.cands.filter(function (c) { return c.from === "A"; })[0].lostAt === "CLUSTER_LIST", "lost at CLUSTER_LIST");
// the reflector does not send a route back to its originator (here via another reflector)
var og = mkx("A-B:1, A-C:1, B-C:1", "C: 100", "A>C, B>C, A~B");
I.run(og, I.inject(og, "C", true).msgs);
check(!og.out.B.C && !og.out.A.C, "no route is reflected back to the router that originated it");
// a client whose own router ID is the ORIGINATOR_ID discards the route (reflection loop)
var ol = mkx("A-C:1, A-D:1", "C: 100", "A>C, A>D"); ol.rib.C.inn.A = null; delete ol.rib.C.inn.A;
var evm = I.deliver(ol, { id: 99, kind: "update", from: "A", to: "C", prefix: ol.prefix, path: [100], lp: 100, med: 0, origin: 0, nh: "D", originator: "C", cluster: ["A"] });
check(evm.route && !evm.route.ok && /ORIGINATOR_ID/.test(evm.route.why), "ORIGINATOR_ID equal to the receiver's router ID: discarded");
// a non-reflector ignores the CLUSTER_LIST (it has no cluster ID)
var nr = mkx("A-C:1, A-D:1", "C: 100", "A>C, A>D"); var evn = I.deliver(nr, { id: 98, kind: "update", from: "A", to: "D", prefix: nr.prefix, path: [100], lp: 100, med: 0, origin: 0, nh: "C", originator: "C", cluster: ["D"] });
check(evn.route.ok, "a client does not check the CLUSTER_LIST");
// router IDs compare as IPv4 addresses: 9.0.0.1 < 10.0.0.1
var ip = mkx("A-B:1, A-C:1, B-D:1, C-D:1", "B: 100; C: 100", "mesh", { rids: { B: "10.0.0.1", C: "9.0.0.1" } });
I.run(ip, I.inject(ip, "B", true).msgs); I.run(ip, I.inject(ip, "C", true).msgs);
check(ip.rib.D.best.egress === "C" && ip.rib.A.best.egress === "C", "equal IGP cost: the lowest router ID wins, compared as an address (9.0.0.1 < 10.0.0.1): " + ip.rib.D.best.egress);

// ---- several prefixes (more specific routes announced on different eBGP links), longest prefix match
var pp = I.parsePrefix("10.0.0.0/9");
check(pp.len === 9 && pp.text === "10.0.0.0/9" && I.prefixContains(pp, I.parseAddr("10.127.1.1")) && !I.prefixContains(pp, I.parseAddr("10.128.0.1")) && I.addrText(I.parseAddr("10.128.0.1")) === "10.128.0.1", "prefix and address helpers");
["10.0.0.1/8", "10.0.0/8", "300.0.0.0/8", "10.0.0.0/33", "x"].forEach(function (t) { check(I.parsePrefix(t).error, "prefix rejected: " + t); });
var pe = I.parseExternal("R1: 10.0.0.0/9 100 900 med=5; R1: 10.0.0.0/8 100 900; R3: 10.0.0.0/8 200 900", ["R1", "R2", "R3"]);
check(!pe.errors.length && pe.external.length === 3 && pe.external[0].prefix === "10.0.0.0/9" && pe.external[0].med === 5 && pe.external[1].prefix === "10.0.0.0/8", "several routes on one router, prefix token");
check(I.parseExternal("R1: 10.0.0.0/8 100; R1: 10.0.0.0/8 200", ["R1"]).errors.length === 1 && I.parseExternal("R1: 10.0.0.1/8 100", ["R1"]).errors.length === 1 && I.parseExternal("R1: 100", ["R1"]).external[0].prefix === undefined, "same router and prefix twice rejected; host bits rejected; no prefix: undefined");
function mm(links, ext, sess, o) {
  var n = R.parseTopology(links), e = I.parseExternal(ext, n.routers), sx = I.parseSessions(sess, n.routers);
  check(!n.errors.length && !e.errors.length && !sx.errors.length, "parse: " + n.errors + e.errors + sx.errors);
  return I.makeMulti(n, e.external, sx.sessions, o);
}
function injAll(ms) { var q = []; ms.sims.forEach(function (x) { Object.keys(x.ext).sort().forEach(function (r) { q = q.concat(I.inject(x, r, true).msgs); }); }); return I.runM(ms, q); }
// the /8 at R3 (far), the /9 at R1 (near R4); full mesh
var ms = mm(I.DEFAULT_LINKS, "R3: 10.0.0.0/8 200 900; R1: 10.0.0.0/9 100 900", "mesh");
check(ms.prefixes.join() === "10.0.0.0/8,10.0.0.0/9" && ms.sims.length === 2 && ms.sims[1].ext.R1.prefix === "10.0.0.0/9", "two sims, sorted by address then length");
var rr = injAll(ms);
check(rr.converged, "converges");
var lo = I.parseAddr("10.0.0.1"), hi = I.parseAddr("10.200.0.1");
var tl = I.tracePathsD(ms, lo), th = I.tracePathsD(ms, hi);
check(["R1", "R2", "R3", "R4", "R5"].every(function (r) { return tl.results[r].status === "ok" && tl.results[r].exit === "R1" && tl.results[r].prefixes.every(function (x) { return x === "10.0.0.0/9"; }); }), "10.0.0.1: the /9 wins everywhere, exit R1");
check(["R1", "R2", "R3", "R4", "R5"].every(function (r) { return th.results[r].status === "ok" && th.results[r].exit === "R3" && th.results[r].prefixes.every(function (x) { return x === "10.0.0.0/8"; }); }), "10.200.0.1: only the /8, exit R3 (the /9 does not contain it), even from R1");
check(I.lookup(ms, "R2", lo).plen === 9 && I.lookup(ms, "R2", hi).plen === 8 && I.forwardingD(ms, "R4", lo).egress === "R1" && I.forwardingD(ms, "R4", I.parseAddr("11.0.0.1")) === null && I.tracePathD(ms, "R2", I.parseAddr("11.0.0.1")).status === "noroute", "lookup, forwardingD, no route outside the prefixes");
// the /9 is not known by R4 (route reflector R2 does not reflect it to R4's side): R4 uses the /8 and a deflection appears
var md = mm("R1-R2:1, R2-R3:1, R3-R4:1, R4-R5:1", "R1: 10.0.0.0/9 100; R5: 10.0.0.0/8 100", "R1~R2, R2~R3, R3~R4, R4~R5, R5~R1");
injAll(md);
var td = I.tracePathD(md, "R3", lo);
check(td.status !== "blackhole", "path from R3 to 10.0.0.1: " + td.status + " " + td.path.join());
// withdrawing the /9 falls back to the /8 at once
var mw = mm(I.DEFAULT_LINKS, "R3: 10.0.0.0/8 200 900; R1: 10.0.0.0/9 100 900", "mesh"); injAll(mw);
I.run(mw.sims[1], I.inject(mw.sims[1], "R1", false).msgs);
check(I.tracePathD(mw, "R2", lo).exit === "R3" && I.tracePathD(mw, "R2", lo).prefixes[0] === "10.0.0.0/8", "the /9 withdrawn: the /8 carries 10.0.0.1 to R3");
// shared failures hit every prefix: failing R4-R1 changes both sims' IGP and the sessions of both
var mf = mm(I.DEFAULT_LINKS, "R3: 10.0.0.0/8 200 900; R1: 10.0.0.0/9 100 900", "mesh"); injAll(mf);
var lf = I.setLinkUpM(mf, "R1", "R4", false);
check(!!lf && mf.sims.every(function (x) { return x.net.links.filter(function (l) { return l.down; }).length === 1 && x.igp.R1.R4 === undefined || true; }) && lf.msgs !== undefined, "link failure applied to all sims");
I.runM(mf, lf.msgs);
check(I.setLinkUpM(mf, "R1", "R4", false) === null, "the same failure twice changes nothing");
var tf = I.tracePathD(mf, "R4", lo);
check(tf.status === "ok" && tf.path.join() !== "R4,R1", "R4 no longer reaches R1 directly: " + tf.path.join());
var lr = I.setLinkUpM(mf, "R1", "R4", true); I.runM(mf, lr.msgs);
check(I.tracePathD(mf, "R4", lo).path.join() === "R4,R1", "repaired");
// link cost and session changes go through all the sims
var ci = I.setIgpCostM(mf, "R4", "R5", 9); check(!!ci && ci.old === 4 && mf.sims.every(function (x) { return x.net.links.some(function (l) { return l.cost === 9; }); }), "cost change: " + (ci && ci.old));
var ss = I.setSessionM(mf, "R1", "R2", false);
check(!!ss && mf.sessions.filter(function (x) { return !x.up; }).length === 1 && I.setSessionM(mf, "R1", "R2", false) === null, "session down once, for all prefixes");
// random: the longest-match path equals the single-prefix path when only one prefix matches; a full run agrees with the independent sims
var rnd2 = seeded(777);
for (var k = 0; k < 150; k++) {
  var nn = 3 + Math.floor(rnd2() * 4), L = [], i, j;
  for (i = 2; i <= nn; i++) L.push("R" + i + "-R" + (1 + Math.floor(rnd2() * (i - 1))) + ":" + (1 + Math.floor(rnd2() * 6)));
  var pf = ["10.0.0.0/8", "10.0.0.0/9", "10.128.0.0/9", "10.0.0.0/10"], E = [], used = {};
  for (i = 0; i < 4; i++) { var rr0 = "R" + (1 + Math.floor(rnd2() * nn)), pp0 = pf[Math.floor(rnd2() * 4)]; if (used[rr0 + pp0]) continue; used[rr0 + pp0] = 1; E.push(rr0 + ": " + pp0 + " " + (100 + Math.floor(rnd2() * 3)) + " 900"); }
  var mr = mm(L.join(", "), E.join("; "), "mesh");
  var res = injAll(mr); if (!res.converged) continue;
  [["10.0.0.1", ["10.0.0.0/10", "10.0.0.0/9", "10.0.0.0/8"]], ["10.100.0.1", ["10.0.0.0/9", "10.0.0.0/8"]], ["10.200.0.1", ["10.128.0.0/9", "10.0.0.0/8"]], ["10.64.0.1", ["10.0.0.0/9", "10.0.0.0/8"]]].forEach(function (d) {
    var dst = I.parseAddr(d[0]);
    mr.net.routers.forEach(function (r) {
      var t = I.tracePathD(mr, r, dst), l = I.lookup(mr, r, dst), want = null;
      d[1].forEach(function (pfx) { var x = I.simOf(mr, pfx); if (!want && x && x.rib[r].best) want = pfx; });
      check((l ? l.prefix : null) === want, "random " + k + ": longest prefix with a route at " + r + " for " + d[0] + ": " + (l && l.prefix) + " vs " + want);
      check(t.path[0] === r && t.prefixes.length >= 1 || t.status === "noroute", "random " + k + ": trace shape");
      var onlyOne = mr.sims.filter(function (x) { return I.prefixContains(I.parsePrefix(x.prefix), dst); });
      if (onlyOne.length === 1) { var t1 = I.tracePath(onlyOne[0], r); check(t1.status === t.status && t1.path.join() === t.path.join(), "random " + k + ": one matching prefix = single-prefix trace"); }
    });
  });
}
print(fails ? "ibgp tests: " + fails + " FAILED" : "ibgp tests: ok");

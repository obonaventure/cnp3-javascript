// run: jsc tests/bgp.js  (from the repository root)
load("sphinx_protodemo/static/routing.js");
load("sphinx_protodemo/static/bgp.js");
var B = ProtoDemo.bgp, fails = 0;
function check(c, m) { if (!c) { fails++; print("FAIL: " + m); } }
function seeded(a) { return function () { a |= 0; a = (a + 0x6D2B79F5) | 0; var t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function mk(links, o) { var n = B.parseTopology(links); check(!n.errors.length, "parse " + links + ": " + n.errors); return B.makeSim(n, o); }
// announce a prefix that may not be in the default list
function orig(s, as, p, on) { if (!s.prefixes.some(function (x) { return x.as === as && x.prefix === p; })) s.prefixes.push({ as: as, prefix: p, on: false }); return ProtoDemo.bgp.setOrigin(s, as, p, on); }
function best(s, r, p) { var b = B.bestRoute(s, r, p); return b ? (b.local ? "local" : b.path.join("")) : "-"; }

// ---- topology
var n = B.parseTopology(B.DEFAULT_LINKS, B.DEFAULT_POSITIONS);
check(!n.errors.length && n.routers.join("") === "ABCDEFG" && n.links.length === 8, "default network");
check(B.roleOf(n, "A", "C") === "customer" && B.roleOf(n, "C", "A") === "provider" && B.roleOf(n, "A", "B") === "peer" && B.roleOf(n, "A", "F") === null, "roles: A is the provider of C, A and B are peers");
check(B.neighbours(n, "G").join("") === "CD", "neighbours of G");
["A-B", "A>A", "A>B, B>A", "A>B, A=B", "", "A?B", "A>B, B>C, C>D, D>E, E>F, F>G, G>H, H>I"].forEach(function (t) { check(B.parseTopology(t).errors.length > 0, "rejected: '" + t + "'"); });
var pf = B.parsePrefixes("", ["A", "B"]); check(pf.prefixes.length === 2 && pf.prefixes[1].prefix === "10.2.0.0/16", "default prefixes");
check(B.parsePrefixes("A:10.9.0.0/24, Z:1.0.0.0/8", ["A"]).errors.length === 1, "unknown AS in prefixes");

// ---- decision process, step by step, on synthetic routes
function rt(o) { var r = { from: "X", path: ["X"], lp: 100, local: false, origin: 0, med: 0, ibgp: false, igp: 0, rid: "X", ok: true }; for (var k in o) r[k] = o[k]; return r; }
var d = B.decide([rt({ from: "P", rid: "P", lp: 100 }), rt({ from: "C", rid: "C", lp: 300, path: ["C", "Y", "Z"] })]);
check(d.best.from === "C" && d.decidedBy === "highest LOCAL_PREF" && d.steps.length === 2 && d.steps[0].name === "locally originated" && d.steps[0].dropped.length === 0, "LOCAL_PREF beats a shorter path: " + d.decidedBy);
d = B.decide([rt({ from: "P", rid: "P", path: ["P", "Q", "R"] }), rt({ from: "S", rid: "S", path: ["S"] })]);
check(d.best.from === "S" && d.decidedBy === "shortest AS_PATH", "shortest AS_PATH");
d = B.decide([rt({ from: "P", rid: "P", origin: 2 }), rt({ from: "S", rid: "S", origin: 0 })]);
check(d.best.from === "S" && d.decidedBy === "lowest ORIGIN (IGP < EGP < incomplete)", "ORIGIN");
d = B.decide([rt({ from: "P", rid: "P", path: ["N", "A"], med: 50 }), rt({ from: "S", rid: "S", path: ["N", "B"], med: 10 })]);
check(d.best.from === "S" && /MED/.test(d.decidedBy), "MED compared between routes from the same neighbouring AS");
d = B.decide([rt({ from: "P", rid: "P", path: ["M", "A"], med: 50 }), rt({ from: "S", rid: "S", path: ["N", "B"], med: 10 })]);
check(d.best.from === "P" && /router ID/.test(d.decidedBy), "MED not compared between different neighbouring ASes: falls through to the router ID (P < S)");
d = B.decide([rt({ from: "P", rid: "P", ibgp: true }), rt({ from: "S", rid: "S", ibgp: false })]);
check(d.best.from === "S" && d.decidedBy === "eBGP over iBGP", "eBGP over iBGP");
d = B.decide([rt({ from: "P", rid: "P", igp: 20 }), rt({ from: "S", rid: "S", igp: 5 })]);
check(d.best.from === "S" && /IGP cost/.test(d.decidedBy), "lowest IGP cost");
d = B.decide([rt({ from: "S", rid: "S" }), rt({ from: "P", rid: "P" })]);
check(d.best.from === "P" && /router ID/.test(d.decidedBy), "lowest router ID");
d = B.decide([rt({ from: "P", rid: "10" }), rt({ from: "S", rid: "9" })]);
check(d.best.from === "S", "numeric router IDs compare as numbers (9 < 10)");
d = B.decide([rt({ from: "P", lp: 300 }), rt({ local: true, from: null, path: [], lp: 0, rid: "L" })]);
check(d.best.local && d.decidedBy === "locally originated", "a locally originated route wins first");
d = B.decide([rt({ ok: false }), rt({ from: "S", rid: "S" })]);
check(d.best.from === "S" && d.steps.length === 0, "an ineligible route is not a candidate");
check(B.decide([rt({ ok: false })]).best === null && B.decide([]).best === null, "no candidate: no best route");
// a tie on everything but the router ID; the order of the routes does not matter
var r1 = rt({ from: "B", rid: "B" }), r2 = rt({ from: "A", rid: "A" });
check(B.decide([r1, r2]).best.from === "A" && B.decide([r2, r1]).best.from === "A", "order independent");

// ---- a small network: provider A above B and C, which are both providers of D
var P4 = "10.4.0.0/16";
var s = mk("A>B, A>C, B>D, C>D");
var ev = orig(s, "D", P4, true);
check(ev.msgs.map(function (m) { return m.to + m.kind; }).join() === "Bupdate,Cupdate", "D announces its prefix to both providers");
check(ev.msgs[0].path.join("") === "D" && ev.msgs[0].otc === null, "to a provider: AS_PATH D, no OTC");
var rn = B.run(s, ev.msgs);
check(rn.converged && best(s, "B", P4) === "D" && best(s, "C", P4) === "D" && best(s, "D", P4) === "local", "B and C learn the route; D has it as a local route");
check(best(s, "A", P4) === "BD" && Object.keys(s.rib.A[P4].inn).sort().join("") === "BC", "A has two routes of equal length (B D) and (C D): the lowest router ID wins");
check(B.reevaluate(s, "A", P4).res.decidedBy === "lowest router ID (the neighbour with the lowest AS name)", "decided by the router ID");
check(s.rib.B[P4].inn.A === undefined, "A does not send B the route it learned from B");
var cr = s.rib.C[P4].inn;
check(cr.A && cr.A.path.join("") === "ABD" && cr.A.ok && cr.D.path.join("") === "D" && best(s, "C", P4) === "D", "C hears the route from its provider A (A B D) and keeps the one of its customer D");
check(cr.D.lp === 300 && cr.A.lp === 100 && cr.A.otc === "A", "LOCAL_PREF 300 from the customer, 100 from the provider; the route from the provider carries OTC=A");
var wv = orig(s, "D", P4, false);
B.run(s, wv.msgs);
check(["A", "B", "C", "D"].every(function (r) { return best(s, r, P4) === "-"; }) && orig(s, "D", P4, false) === null, "withdrawn everywhere (nothing to do the second time)");

// ---- export rules: valley-free
var v = mk("A>B, A>C, B=C, B>D");   // B and C are customers of A and peers; D is a customer of B
B.run(v, orig(v, "C", "10.3.0.0/16", true).msgs);
check(best(v, "B", "10.3.0.0/16") === "C" && best(v, "D", "10.3.0.0/16") === "BC" && best(v, "A", "10.3.0.0/16") === "C", "a route from a peer goes to customers only: D hears it from B");
check(v.rib.A["10.3.0.0/16"].inn.B === undefined, "B does not give the peer route to its provider A");
check(v.rib.B["10.3.0.0/16"].inn.C.otc === "C" && v.rib.D["10.3.0.0/16"].inn.B.otc === "C", "the OTC attribute (C) set when C advertised to its peer is kept down to D");
var v2 = mk("A>B, A>C, B=C, B>D");
B.run(v2, orig(v2, "D", "10.4.0.0/16", true).msgs);
check(best(v2, "B", "10.4.0.0/16") === "D" && best(v2, "A", "10.4.0.0/16") === "BD" && best(v2, "C", "10.4.0.0/16") === "BD", "a customer route goes everywhere");
check(v2.rib.C["10.4.0.0/16"].inn.B.lp === 200 && v2.rib.C["10.4.0.0/16"].inn.A.lp === 100 && v2.rib.C["10.4.0.0/16"].inn.A.path.join("") === "ABD", "C: the peer B (200) is preferred to the provider A (100), same path length");
// LOCAL_PREF before AS_PATH: a longer customer route beats a shorter peer route
var pc = mk("A>M, M>X, A=Y, Y>X");
B.run(pc, orig(pc, "X", "10.9.0.0/16", true).msgs);
check(best(pc, "A", "10.9.0.0/16") === "MX" && B.bestRoute(pc, "A", "10.9.0.0/16").lp === 300, "A prefers the longer path through its customer M (300) to the one through its peer Y (200)");
check(Object.keys(pc.rib.A["10.9.0.0/16"].inn).sort().join() === "M,Y" && pc.rib.A["10.9.0.0/16"].inn.Y.path.join("") === "YX", "the peer route (Y X) is a candidate");
// the preferences can be changed
var pl = B.makeSim(B.parseTopology("A>M, M>X, A=Y, Y>X"), { lp: { customer: 310, peer: 200, provider: 100 } });
B.run(pl, orig(pl, "X", "10.9.0.0/16", true).msgs);
check(pl.rib.A["10.9.0.0/16"].inn.M.lp === 310 && pl.rib.A["10.9.0.0/16"].inn.Y.lp === 200 && pl.lp.provider === 100, "the LOCAL_PREF values are configurable");

// ---- link failure and restoration
var f = mk("A>B, A>C, B>D, C>D");
B.run(f, orig(f, "D", P4, true).msgs);
check(best(f, "A", P4) === "BD" && best(f, "B", P4) === "D", "before the failure: A via B");
var fl = B.setLink(f, "B", "D", false);
check(fl.evals.length === 1 && fl.evals[0].router === "B" && fl.evals[0].res.best === null && fl.msgs.length === 1 && fl.msgs[0].kind === "withdraw" && fl.msgs[0].to === "A", "B-D fails: B loses its route and withdraws it from A");
B.run(f, fl.msgs);
check(best(f, "A", P4) === "CD" && best(f, "B", P4) === "ACD", "A switches to C; B now learns the route from its provider A (path A C D)");
var fr = B.setLink(f, "B", "D", true); B.run(f, fr.msgs);
check(best(f, "B", P4) === "D" && best(f, "A", P4) === "BD", "restored: B uses D again and A goes back to B (router ID)");
check(B.setLink(f, "B", "D", true) === null && B.setLink(f, "B", "Z", false) === null, "no change or unknown link: null");
var inflight = orig(f, "D", P4, false).msgs;
B.setLink(f, "D", "B", false);
check(B.deliver(f, inflight.filter(function (m) { return m.to === "B"; })[0]).dropped === true, "a message in flight on a session that went down is dropped");

// ---- route leaks and RFC 9234: D is a customer of the peers A and B; X is a customer of A
var PX = "10.1.0.0/16";
function leakNet(rfc, leakers) { var x = mk("A>D, B>D, A=B, A>X, B>Y", { rfc9234: rfc, leakers: leakers }); B.run(x, orig(x, "X", PX, true).msgs); return x; }
var h = leakNet("all", "");
check(best(h, "B", PX) === "AX" && best(h, "D", PX) === "AX" && h.rib.D[PX].inn.B.path.join("") === "BAX", "honest D: B reaches X through its peer A; D keeps the route of A");
check(h.rib.B[PX].inn.D === undefined, "honest D does not advertise the route of its provider A to its other provider B");
var lg = leakNet("none", "D");
check(best(lg, "B", PX) === "DAX" && lg.rib.B[PX].inn.D.lp === 300, "D leaks without OTC: B prefers the leaked route through its customer D (300) to its peer A (200)");
var lo = leakNet("all", "D");
var leaked = lo.rib.B[PX].inn.D;
check(leaked && leaked.ok === false && /route leak/.test(leaked.why) && leaked.otc === "A" && best(lo, "B", PX) === "AX", "with RFC 9234 the leaked route (OTC=A received from a customer) is ineligible: " + (leaked && leaked.why));
var lp2 = leakNet("B", "D");   // only B implements it: D does not mark the route, B cannot tell
check(best(lp2, "B", PX) === "DAX", "only B implements OTC but D does not set it: the leak is not detected");
var lp3 = leakNet("D", "D");   // D marks the route but B does not check
check(lp3.rib.B[PX].inn.D.otc === "A" && best(lp3, "B", PX) === "DAX", "D sets OTC but B does not implement it: the leak is not detected");
// a leak towards a peer is detected too: D and C are peers, D leaks the route of its provider A to C
var pe = mk("A>D, A>X, D=C, A>C", { rfc9234: "all", leakers: "D" });
B.run(pe, orig(pe, "X", PX, true).msgs);
check(pe.rib.C[PX].inn.D && pe.rib.C[PX].inn.D.ok === false && /OTC=A received from peer D/.test(pe.rib.C[PX].inn.D.why) && best(pe, "C", PX) === "AX", "a leak to a peer: OTC=A differs from the peer's AS: ineligible");
// AS_PATH loop detection
var lpn = mk("A>B, B>C", {});
B.deliver(lpn, { id: 1, kind: "update", from: "B", to: "A", prefix: "p", path: ["B", "A"], otc: null });
check(lpn.rib.A.p.inn.B.ok === false && /loop/.test(lpn.rib.A.p.inn.B.why) && best(lpn, "A", "p") === "-", "a path containing the AS itself is ineligible");

// ---- random hierarchies: both modes (OTC on / classic filters) give the same valley-free routes, reachability = valley-free reachability
function valleyFree(net, path) {   // path [r, ..., origin]: the announcement goes from the origin to r
  var p = path.slice().reverse(), phase = 0;   // 0: up, 1: after the peer link, 2: down
  for (var i = 0; i + 1 < p.length; i++) {
    var role = B.roleOf(net, p[i], p[i + 1]);   // what the next AS is for the current one
    if (role === "provider") { if (phase !== 0) return false; }
    else if (role === "peer") { if (phase !== 0) return false; phase = 1; }
    else phase = 2;
  }
  return true;
}
function vfReach(net, o) {
  var seen = {}, queue = [[o, 0]], reach = {};
  seen[o + "0"] = true; reach[o] = true;
  while (queue.length) {
    var st = queue.shift(), u = st[0], ph = st[1];
    B.neighbours(net, u).forEach(function (v) {
      var role = B.roleOf(net, u, v), nph = -1;
      if (role === "provider" && ph === 0) nph = 0; else if (role === "peer" && ph === 0) nph = 1; else if (role === "customer") nph = 2;
      if (nph < 0 || seen[v + nph]) return;
      seen[v + nph] = true; reach[v] = true; queue.push([v, nph]);
    });
  }
  return reach;
}
var rnd = seeded(2024), okr = 0;
for (var t = 0; t < 120; t++) {
  var N = 4 + Math.floor(rnd() * 5), nm = "ABCDEFGH".slice(0, N).split(""), seen = {}, lk = [];
  for (var i = 1; i < N; i++) { var pj = Math.floor(rnd() * i); seen[nm[pj] + nm[i]] = 1; lk.push(nm[pj] + ">" + nm[i]); }
  for (var e = Math.floor(rnd() * N * 1.5); e > 0; e--) {
    var x = Math.floor(rnd() * N), y = Math.floor(rnd() * N), lo2 = Math.min(x, y), hi = Math.max(x, y);
    if (lo2 === hi || seen[nm[lo2] + nm[hi]]) continue;
    seen[nm[lo2] + nm[hi]] = 1; lk.push(rnd() < 0.5 ? nm[lo2] + ">" + nm[hi] : nm[lo2] + "=" + nm[hi]);
  }
  var simA = mk(lk.join(", "), { rfc9234: "all" }), simB = mk(lk.join(", "), { rfc9234: "none" }), good = true;
  var ra = B.announceAll(simA, 20000), rb = B.announceAll(simB, 20000);
  if (!ra.converged || !rb.converged) good = false;
  simA.prefixes.forEach(function (o) {
    var reach = vfReach(simA.net, o.as);
    nm.forEach(function (r) {
      var ba = B.bestRoute(simA, r, o.prefix), bb = B.bestRoute(simB, r, o.prefix);
      if ((ba === null) !== !reach[r]) good = false;
      if (ba && bb && ba.path.join("") !== bb.path.join("")) good = false;
      if ((ba === null) !== (bb === null)) good = false;
      if (ba) {
        var fp = B.forwardPath(simA, r, o.prefix);
        if (fp.status !== "ok" || !valleyFree(simA.net, [r].concat(ba.path))) good = false;
        // customer routes first
        var cands = Object.keys(simA.rib[r][o.prefix].inn).map(function (n2) { return simA.rib[r][o.prefix].inn[n2]; }).filter(function (c) { return c.ok; });
        var maxLp = Math.max.apply(null, cands.map(function (c) { return c.lp; }));
        if (!ba.local && ba.lp !== maxLp) good = false;
      }
    });
  });
  if (good) okr++; else check(false, "random hierarchy " + lk.join(","));
}
check(okr === 120, "120 random hierarchies: converge, same routes with and without OTC, valley-free, loop-free, reachable iff a valley-free path exists, best LOCAL_PREF: " + okr);

// random link failures and restorations keep the same properties
var rnd2 = seeded(7), okf = 0, totf = 0;
for (t = 0; t < 80; t++) {
  var sf = mk("A>B, A>C, B>D, C>D, B=C, C>E, D>E, A>F, B>F", { rfc9234: "all" });
  B.announceAll(sf, 20000);
  for (var k = 0; k < 4; k++) {
    var l = sf.net.links[Math.floor(rnd2() * sf.net.links.length)], ch = B.setLink(sf, l.a, l.b, !l.up);
    var rr = B.run(sf, ch.msgs, 20000), g2 = rr.converged;
    sf.prefixes.forEach(function (o) {
      var reach = vfReach(sf.net, o.as);   // only over the links that are up (neighbours() skips the others)
      sf.net.routers.forEach(function (r) {
        var b2 = B.bestRoute(sf, r, o.prefix);
        if ((b2 === null) !== !reach[r]) g2 = false;
        if (b2 && (B.forwardPath(sf, r, o.prefix).status !== "ok" || !valleyFree(sf.net, [r].concat(b2.path)))) g2 = false;
      });
    });
    totf++; if (g2) okf++; else check(false, "failure sequence " + k + " " + l.a + l.b);
  }
}
check(okf === totf, "320 random failures/restorations: converge to valley-free reachability: " + okf + "/" + totf);
print(fails ? "bgp tests: " + fails + " FAILED" : "bgp tests: ok");

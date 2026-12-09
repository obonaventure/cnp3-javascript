// run: jsc tests/ecmp.js  (from the repository root)
load("sphinx_protodemo/static/routing.js");
var R = ProtoDemo.routing, fails = 0;
function check(c, m) { if (!c) { fails++; print("FAIL: " + m); } }
function seeded(a) { return function () { a |= 0; a = (a + 0x6D2B79F5) | 0; var t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function mk(links) { var n = R.parseTopology(links); check(!n.errors.length, "parse " + links); var s = R.makeLsSim(n); s.ecmp = true; R.lsSyncAll(s); R.lsUpdateRoutes(s); return s; }
function rt(s, r, d) { var e = s.rt[r][d]; return e ? e.cost + "/" + e.nexts.join("+") : "-"; }

// the diamond: two equal paths
var d = mk("S-X:1, S-Y:1, X-T:1, Y-T:1");
check(rt(d, "S", "T") === "2/X+Y" && rt(d, "T", "S") === "2/X+Y" && rt(d, "S", "X") === "1/X", "diamond: S reaches T through X and Y: " + rt(d, "S", "T"));
check(R.ecmpPaths(d, "S", "T").map(function (p) { return p.join(""); }).join() === "SXT,SYT", "two paths S-X-T and S-Y-T");
check(R.lsSpf(d, "S").T.next === "X" && R.lsSpf(d, "S").T.cost === 2, "the single-path Dijkstra still returns one next hop");

// the default ECMP network: A -> E has three equal paths (B, C, D), A -> F too
var s = mk(R.ECMP_LINKS);
check(rt(s, "A", "E") === "3/B+C+D" && rt(s, "A", "F") === "4/B+C+D" && rt(s, "F", "A") === "4/E" && rt(s, "E", "A") === "3/B+C+D", "default network: " + rt(s, "A", "E") + " " + rt(s, "A", "F") + " " + rt(s, "F", "A"));
check(R.ecmpPaths(s, "A", "F").map(function (p) { return p.join(""); }).join() === "ABEF,ACEF,ADEF", "three paths A to F");
check(R.lsWrongRoutes(s).length === 0, "all costs are shortest");
// a combination of ties: next hops are the union over all predecessors
var u = mk("A-B:1, A-C:1, B-D:1, C-D:1, D-E:1, B-E:2");
check(rt(u, "A", "D") === "2/B+C" && rt(u, "A", "E") === "3/B+C" && R.ecmpPaths(u, "A", "E").length === 3, "paths through D and the direct B-E: " + rt(u, "A", "E") + " " + R.ecmpPaths(u, "A", "E").map(function (p) { return p.join(""); }));

// the update with ECMP notices a change of next hops even when the cost is the same
var before = JSON.stringify(s.rt.A);
var r1 = R.lsSetLinkCost(s, "A", "B", 2);   // A-B costs 2: A->E via B costs 4, via C and D 3
var ch = R.lsUpdateRoutes(s);
check(r1 && r1.old === 1 && r1.cost === 2 && r1.seq.A === 2 && r1.seq.B === 2 && r1.packets > 0, "link change: A and B originate seq 2");
check(rt(s, "A", "E") === "3/C+D" && rt(s, "A", "F") === "4/C+D", "A-B = 2: B drops out of A's next hops: " + rt(s, "A", "E"));
check(ch.some(function (c) { return c.router === "A" && c.dest === "E" && c.old === 3 && c.cost === 3 && c.oldNexts.join() === "B,C,D" && c.nexts.join() === "C,D"; }), "the change list shows the same cost with fewer next hops");
check(rt(s, "B", "A") === "2/A" && rt(s, "A", "B") === "2/B", "the link cost applies in both directions: " + rt(s, "B", "A") + " " + rt(s, "A", "B"));
check(R.lsSetLinkCost(s, "A", "B", 2) === null, "no change, null");
// failure of a link: the other equal-cost paths remain; failing all three leaves no route
R.lsSetLinkCost(s, "A", "C", R.INF); R.lsUpdateRoutes(s);
check(rt(s, "A", "E") === "3/D", "A-C failed: only D remains (B costs 4): " + rt(s, "A", "E"));
R.lsSetLinkCost(s, "A", "D", R.INF); R.lsSetLinkCost(s, "A", "B", R.INF); R.lsUpdateRoutes(s);
check(Object.keys(s.rt.A).length === 0 && R.lsWrongRoutes(s).length === 0, "A isolated: no route, and no route is expected");
R.lsSetLinkCost(s, "A", "B", 1); R.lsUpdateRoutes(s);
check(rt(s, "A", "F") === "4/B" && R.ecmpPaths(s, "A", "F").length === 1, "A-B restored: single path again " + rt(s, "A", "F"));
check(R.lsSetLinkCost(R.makeLsSim(R.parseTopology("A-B")), "A", "C", 3) === null, "unknown link: null");

// hashing: a flow always takes the same path; flows spread over the paths
var h = mk(R.ECMP_LINKS), cnt = {}, N = 3000, bad = 0;
for (var f = 1; f <= N; f++) {
  var p = R.ecmpFlowPath(h, "A", "F", f), q = R.ecmpFlowPath(h, "A", "F", f);
  if (!p || p.join("") !== q.join("")) bad++; else cnt[p.join("")] = (cnt[p.join("")] || 0) + 1;
}
var keys = Object.keys(cnt).sort();
check(bad === 0 && keys.join() === "ABEF,ACEF,ADEF", "flows use exactly the three paths: " + keys);
check(keys.every(function (k) { return cnt[k] > N * 0.28 && cnt[k] < N * 0.39; }), "roughly one third each: " + JSON.stringify(cnt));
check(R.ecmpHash(5, "A") === R.ecmpHash(5, "A") && R.ecmpHash(5, "A") !== R.ecmpHash(6, "A") && R.ecmpHash(5, "A") !== R.ecmpHash(5, "B"), "the hash depends on the flow and on the router");
// two ECMP stages: S -> {X, Y} -> T; the second stage is independent, 4 combinations in a bigger network
var two = mk("S-X:1, S-Y:1, X-M:1, Y-M:1, M-P:1, M-Q:1, P-T:1, Q-T:1"), c2 = {};
for (f = 1; f <= 2000; f++) { var pp = R.ecmpFlowPath(two, "S", "T", f).join(""); c2[pp] = (c2[pp] || 0) + 1; }
check(Object.keys(c2).length === 4 && Object.keys(c2).every(function (k) { return c2[k] > 2000 * 0.18; }), "2 x 2 equal-cost paths all used: " + JSON.stringify(c2));
check(R.ecmpFlowPath(R.makeLsSim(R.parseTopology("A-B, C-D")), "A", "D", 1) === null, "no route: null");

// random graphs: ECMP tables agree with brute force: the next hops are exactly the neighbours n with cost(r,n) + dist(n,d) = dist(r,d); every path followed has the shortest cost
var rnd = seeded(11), ok = 0, multi = 0;
for (var k = 0; k < 200; k++) {
  var NN = 3 + Math.floor(rnd() * 6), nm = "ABCDEFGH".slice(0, NN).split(""), seen = {}, lk = [];
  var add = function (a, b) { var key = a < b ? a + b : b + a; if (a !== b && !seen[key]) { seen[key] = 1; lk.push(a + "-" + b + ":" + (1 + Math.floor(rnd() * 3))); } };
  for (var i = 1; i < NN; i++) add(nm[i], nm[Math.floor(rnd() * i)]);
  for (var e = Math.floor(rnd() * NN) + 1; e > 0; e--) add(nm[Math.floor(rnd() * NN)], nm[Math.floor(rnd() * NN)]);
  var g = mk(lk.join(", ")), best = R.shortest(g.net), good = R.lsWrongRoutes(g).length === 0;
  nm.forEach(function (r) {
    nm.forEach(function (dd) {
      if (r === dd) return;
      var want = R.neighbours(g.net, r).filter(function (n) { return R.linkCost(g.net, r, n) + best[n][dd] === best[r][dd]; }).sort();
      var got = g.rt[r][dd].nexts;
      if (want.join() !== got.join()) good = false;
      if (got.length > 1) multi++;
    });
  });
  var pa = R.ecmpPaths(g, nm[0], nm[NN - 1]);
  if (!pa.length || !pa.every(function (p) { var t = 0; for (var j = 0; j + 1 < p.length; j++) t += R.linkCost(g.net, p[j], p[j + 1]); return t === best[nm[0]][nm[NN - 1]]; })) good = false;
  if (good) ok++; else check(false, "random graph " + lk.join(","));
}
check(ok === 200 && multi > 100, "200 random graphs: next hop sets match brute force, every path is a shortest path (" + multi + " multipath routes seen)");
// random cost changes keep the tables right
var rnd2 = seeded(3), ok2 = 0, tot = 0;
for (k = 0; k < 100; k++) {
  var g2 = mk("A-B:1, A-C:1, B-D:1, C-D:1, D-E:2, B-E:3, C-E:3");
  for (var m = 0; m < 4; m++) {
    var l = g2.net.links[Math.floor(rnd2() * g2.net.links.length)];
    R.lsSetLinkCost(g2, l.a, l.b, rnd2() < 0.25 ? R.INF : 1 + Math.floor(rnd2() * 4)); R.lsUpdateRoutes(g2);
    tot++; if (R.lsWrongRoutes(g2).length === 0) ok2++;
  }
}
check(ok2 === tot, "400 random link changes: ECMP tables always shortest: " + ok2 + "/" + tot);
print(fails ? "ecmp tests: " + fails + " FAILED" : "ecmp tests: ok");

// run: jsc tests/routing.js  (from the repository root)
load("sphinx_protodemo/static/routing.js");
var R = ProtoDemo.routing, fails = 0;
function check(c, m) { if (!c) { fails++; print("FAIL: " + m); } }
function seeded(a) { return function () { a |= 0; a = (a + 0x6D2B79F5) | 0; var t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function net(links, pos) { var n = R.parseTopology(links, pos); check(!n.errors.length, "parse " + links + ": " + n.errors); return n; }
function entry(sim, r, d) { var e = sim.tables[r][d]; return e ? e.cost + "/" + e.next : "-"; }

// topology parsing
var n = net(R.DEFAULT_LINKS, R.DEFAULT_POSITIONS);
check(n.routers.join("") === "ABCDEF" && n.links.length === 8 && n.pos.A.x === 70, "default network");
check(R.linkCost(n, "B", "A") === 2 && R.linkCost(n, "A", "F") === null && R.neighbours(n, "B").join("") === "ACD", "link costs and neighbours");
check(net("A-B, B-C:3").links[0].cost === 1, "cost defaults to 1");
var circ = R.parseTopology("A-B, B-C, C-A", "A:1,1"); check(!circ.errors.length && circ.pos.A.x !== 1, "incomplete positions: circle layout");
["A-A:1", "A-B:0", "A-B:16", "A-B, B-A", "A B", "", "A-B:x", "A-B, B-C, C-D, D-E, E-F, F-G, G-H, H-I"].forEach(function (t) { check(R.parseTopology(t).errors.length, "rejected: '" + t + "'"); });

// initial tables are empty; a vector always contains the router itself at cost 0
var sim = R.makeSim(n);
check(R.neighbours(n, "A").length === 2 && n.routers.every(function (r) { return Object.keys(sim.tables[r]).length === 0; }), "every table starts empty");
check(R.vectorOf(sim, "B").map(function (e) { return e.dest + e.cost; }).join() === "B0", "vector of an empty router: itself at cost 0");
check(R.wrongEntries(sim).length === 30 && Object.keys(sim.dirty).every(function (r) { return sim.dirty[r]; }), "30 routes missing (6 routers x 5), every router has news");

// the update rule, by hand. 1. B sends [B=0] to A, C and D: they learn B through the link
var msgs = R.send(sim, "B");
check(msgs.length === 3 && msgs.map(function (m) { return m.to; }).join("") === "ACD" && !sim.dirty.B && sim.sent === 3, "B sends to its three neighbours");
var rA = R.deliver(sim, msgs[0]);
R.deliver(sim, msgs[1]); R.deliver(sim, msgs[2]);
check(entry(sim, "A", "B") === "2/B" && entry(sim, "C", "B") === "1/B" && entry(sim, "D", "B") === "3/B", "A, C, D learn B at the cost of the link");
check(rA.changes.length === 1 && sim.changed.A.B && sim.dirty.A && Object.keys(sim.tables.B).length === 0, "one change at A; B has learned nothing");
check(rA.lines.length === 1 && rA.lines[0].dest === "B" && rA.lines[0].action === "new" && rA.lines[0].cand === 2, "line for B: 2 + 0 = 2, new");
// 2. A sends [A=0, B=2] to B and C
var m2 = R.send(sim, "A"), rB = R.deliver(sim, m2[0]), rC = R.deliver(sim, m2[1]);
check(m2.map(function (m) { return m.to; }).join("") === "BC", "A's neighbours are B and C");
check(entry(sim, "B", "A") === "2/A" && rB.lines.length === 1, "B learns A (its own entry is skipped)");
var cl = {}; rC.lines.forEach(function (l) { cl[l.dest] = l; });
check(entry(sim, "C", "A") === "5/A" && cl.A.action === "new" && cl.B.action === "keep" && cl.B.cand === 7 && cl.B.cur === 1 && entry(sim, "C", "B") === "1/B", "C: A new at 5, B kept (5 + 2 = 7 > 1)");
// 3. C sends [A=5, B=1, C=0] to A, B and E
var m3 = R.send(sim, "C"); check(m3.map(function (m) { return m.to; }).join("") === "ABE", "C sends to A, B, E");
R.deliver(sim, m3[0]); R.deliver(sim, m3[1]); R.deliver(sim, m3[2]);
check(entry(sim, "A", "C") === "5/C" && entry(sim, "A", "B") === "2/B", "A learns C at 5 and keeps B at 2 (5 + 1 = 6)");
check(entry(sim, "B", "C") === "1/C" && entry(sim, "B", "A") === "2/A", "B learns C, keeps A");
check(entry(sim, "E", "A") === "7/C" && entry(sim, "E", "B") === "3/C" && entry(sim, "E", "C") === "2/C", "E learns everything through C (2 + 5, 2 + 1, 2 + 0)");
// the same vector twice changes nothing
check(R.deliver(sim, m3[2]).changes.length === 0, "same vector twice: no change");
// a better route is taken: B tells A about C at cost 1 -> A: C 2 + 1 = 3 < 5
var mb = R.send(sim, "B")[0]; var rb = R.deliver(sim, mb);
check(mb.to === "A" && entry(sim, "A", "C") === "3/B" && rb.lines.some(function (l) { return l.dest === "C" && l.action === "better" && l.cur === 5 && l.cand === 3; }), "A: C 5 -> 3 via B (better)");

// convergence on the default network: the known shortest paths
sim = R.makeSim(n);
var rounds = R.converge(sim);
check(R.wrongEntries(sim).length === 0 && rounds <= 5, "default converges in " + rounds + " rounds");
check(entry(sim, "A", "F") === "7/B" && entry(sim, "F", "A") === "7/E" && entry(sim, "A", "E") === "5/B" && entry(sim, "D", "C") === "3/E", "known costs " + [entry(sim, "A", "F"), entry(sim, "F", "A"), entry(sim, "A", "E"), entry(sim, "D", "C")]);
var rt = R.route(sim, "A", "F"); check(rt && rt.path.join("") === "ABCEF" && rt.cost === 7, "route A to F follows the next hops: " + (rt && rt.path.join("")));

// random connected graphs: synchronous rounds give Dijkstra's costs, next hops follow shortest paths without loops
var rnd = seeded(11), tested = 0;
for (var t = 0; t < 200; t++) {
  var N = 4 + Math.floor(rnd() * 5), names = "ABCDEFGH".slice(0, N).split(""), seen = {}, links = [];
  function add(a, b) { var k = a < b ? a + b : b + a; if (a !== b && !seen[k]) { seen[k] = 1; links.push(a + "-" + b + ":" + (1 + Math.floor(rnd() * 5))); } }
  for (var i = 1; i < N; i++) add(names[i], names[Math.floor(rnd() * i)]);        // a tree: connected
  for (var e = Math.floor(rnd() * N); e > 0; e--) add(names[Math.floor(rnd() * N)], names[Math.floor(rnd() * N)]);
  var g = net(links.join(", ")), s = R.makeSim(g), r = R.converge(s);
  check(r <= N, "rounds " + r + " for " + N + " routers");
  check(R.wrongEntries(s).length === 0, "converged to shortest paths: " + links.join(","));
  var best = R.shortest(g), loops = 0;
  g.routers.forEach(function (a) { g.routers.forEach(function (b) { var p = R.route(s, a, b), reach = best[a][b] < R.INF; if (reach ? (!p || p.cost !== best[a][b]) : p !== null) loops++; }); });
  check(loops === 0, "next hops give shortest routes: " + links.join(","));
  tested++;
}
check(tested === 200, "random graphs");

// triggered updates: after every router sent once, changes propagate by themselves and the tables become correct
var s2 = R.makeSim(n, { auto: true }), queue = [], delivered = 0;
n.routers.forEach(function (r) { queue = queue.concat(R.send(s2, r)); });
while (queue.length && delivered < 2000) { var m = queue.shift(); queue = queue.concat(R.deliver(s2, m).sent); delivered++; }
check(!queue.length && delivered < 300 && R.wrongEntries(s2).length === 0, "triggered updates converge: " + delivered + " messages");
// with triggered updates, learning something makes a router send at once
var s3 = R.makeSim(n, { auto: true }), ms = R.send(s3, "A"), first = R.deliver(s3, ms[0]);
check(first.changes.length === 1 && first.sent.map(function (m) { return m.to; }).join("") === "ACD", "B learns A and sends its new vector to A, C and D");
check(R.deliver(R.makeSim(n), ms[0]).sent.length === 0, "without triggered updates nothing is sent automatically");

// costs of 16 or more are unreachable
var chain = net("A-B:15, B-C:15"), sc = R.makeSim(chain); R.converge(sc);
check(entry(sc, "A", "C") === "-" && R.wrongEntries(sc).length === 0, "30 >= 16: C unreachable from A");
// disconnected network: unreachable destinations stay absent and are not counted as wrong
var sd = R.makeSim(net("A-B, C-D")); R.converge(sd);
check(entry(sd, "A", "C") === "-" && R.wrongEntries(sd).length === 0, "disconnected network");

// the content shown on the vector in transit
check(R.chipLines([{ dest: "A", cost: 0 }, { dest: "B", cost: 2 }]).join("|") === "A=0 B=2", "chip text, one row");
check(R.chipLines(R.vectorOf(sim, "E")).length >= 1 && R.chipLines(R.vectorOf(R.makeSim(n), "B")).join("|") === "B=0", "empty router: its own entry only");
var many = [0, 1, 2, 3, 4, 5].map(function (i) { return { dest: "ABCDEF".charAt(i), cost: i }; });
check(R.chipLines(many).join("|") === "A=0 B=1 C=2 D=3|E=4 F=5", "chip text wraps after 4 entries");

// ---- link cost changes and failures
function converged(links) { var g = net(links), x = R.makeSim(g); R.converge(x); return x; }
// cost increase, by hand: on the default network B-C goes from 1 to 10
var sc1 = converged(R.DEFAULT_LINKS);
check(entry(sc1, "B", "C") === "1/C" && entry(sc1, "A", "C") === "3/B" && entry(sc1, "B", "E") === "3/C", "before: B-C costs 1");
var ch = R.setLinkCost(sc1, "B", "C", 10);
check(ch.old === 1 && ch.cost === 10 && R.linkCost(sc1.net, "C", "B") === 10, "link updated");
check(entry(sc1, "B", "C") === "10/C" && entry(sc1, "C", "B") === "10/B", "the direct routes cost 10 now");
check(entry(sc1, "B", "E") === "12/C" && entry(sc1, "C", "A") === "12/B" && entry(sc1, "C", "D") === "3/E", "routes via the link cost 9 more (B-E: 3 - 1 + 10 = 12, C-A: 3 - 1 + 10 = 12); C's route to D does not use it");
check(sc1.dirty.B && sc1.dirty.C && ch.changes.every(function (c) { return (c.router === "B" || c.router === "C") && c.cost > c.old; }), "both ends have news, only routes via the link changed");
R.converge(sc1); check(R.wrongEntries(sc1).length === 0 && entry(sc1, "B", "C") === "6/D", "reconverges: B reaches C via D at cost 6");
// the same cost again is not a change
check(R.setLinkCost(sc1, "B", "C", 10) === null, "no change, no event");
// a cost decrease is used at once for the direct route
var sc2 = converged(R.DEFAULT_LINKS); R.setLinkCost(sc2, "A", "C", 1);
check(entry(sc2, "A", "C") === "1/C" && entry(sc2, "C", "A") === "1/A", "cheaper direct link used at once");
R.converge(sc2); check(R.wrongEntries(sc2).length === 0 && entry(sc2, "A", "B") === "2/B", "reconverges after a decrease");

// failure: cost INF. Routes through it become unreachable, nothing is sent over it
var sf = converged(R.DEFAULT_LINKS), n0 = R.neighbours(sf.net, "A").join("");
var fr = R.setLinkCost(sf, "A", "B", R.INF);
check(n0 === "BC" && R.neighbours(sf.net, "A").join("") === "C" && R.neighbours(sf.net, "B").join("") === "CD", "a failed link is not a neighbour any more");
check(entry(sf, "A", "B") === "16/B" && entry(sf, "A", "D") === "16/B" && entry(sf, "A", "C") === "16/B", "routes via the failed link: cost 16 (unreachable), next hop kept");
check(sf.tables.A.B.cost === R.INF && sf.tables.A.D.cost === R.INF && sf.tables.A.F.cost === R.INF && sf.tables.A.C.cost === R.INF && sf.tables.B.A.cost === R.INF, "A: every route through B is lost (16 = infinity), B: route to A lost");
check(sf.tables.B.C.cost === 1 && sf.tables.A.C.cost === R.INF, "routes that do not use the link are untouched at B");
check(R.vectorOf(sf, "A").some(function (e) { return e.dest === "D" && e.cost === R.INF; }), "an unreachable route is advertised with cost 16");
check(R.send(sf, "A").map(function (m) { return m.to; }).join("") === "C", "A sends only over the links that are up");
var vec = { id: 1, from: "A", to: "B", vec: R.vectorOf(sf, "A") };
check(R.deliver(sf, vec).dropped === true, "a vector arriving over a failed link is lost");
R.converge(sf); check(R.wrongEntries(sf).length === 0 && entry(sf, "A", "B") === "6/C", "reconverges around the failure: A reaches B at cost 6 via C (A-C-B = 5 + 1)");
// restore the link
R.setLinkCost(sf, "A", "B", 2);
check(sf.tables.A.B.cost === 2 && sf.tables.A.B.next === "B" && sf.tables.B.A.cost === 2, "restored link used again for the direct route");
R.converge(sf); check(R.wrongEntries(sf).length === 0 && sf.tables.A.F.cost === 7, "reconverges after the restore");

// count to infinity (no split horizon): A-B-C, then B-C fails
var cc = converged("A-B:1, B-C:1");
check(entry(cc, "A", "C") === "2/B" && entry(cc, "B", "C") === "1/C", "chain converged");
R.setLinkCost(cc, "B", "C", R.INF);
check(cc.tables.B.C.cost === R.INF && cc.tables.A.C.cost === 2, "B knows C is gone, A does not yet");
var seq = [], from = "A", to = "B", steps = 0;
// A tells B about C (cost 2) before B has told A that C is lost
function exchange(x, y) { R.deliver(cc, R.send(cc, x).filter(function (m) { return m.to === y; })[0]); }
exchange("A", "B"); seq.push(entry(cc, "B", "C"));
check(seq[0] === "3/A", "B believes A: C at 1 + 2 = 3 via A, a loop");
exchange("B", "A"); seq.push(entry(cc, "A", "C"));
check(seq[1] === "4/B", "A follows its next hop B: C at 1 + 3 = 4");
while (cc.tables.A.C.cost < R.INF || cc.tables.B.C.cost < R.INF) { exchange("A", "B"); exchange("B", "A"); if (++steps > 40) break; }
check(steps > 5 && steps <= 8 && cc.tables.A.C.cost === R.INF && cc.tables.B.C.cost === R.INF, "the cost counts up by 2 per exchange until 16: " + steps + " exchanges");

// triggered updates react to a link change
var sa = R.makeSim(net(R.DEFAULT_LINKS), { auto: true }), q0 = [];
net(R.DEFAULT_LINKS).routers.forEach(function (r) { q0 = q0.concat(R.send(sa, r)); });
var guard = 0; while (q0.length && guard++ < 3000) q0 = q0.concat(R.deliver(sa, q0.shift()).sent);
check(R.wrongEntries(sa).length === 0, "auto: converged");
var cha = R.setLinkCost(sa, "B", "C", R.INF);
check(cha.sent.length > 0 && cha.sent.every(function (m) { return m.from === "B" || m.from === "C"; }), "auto: B and C send their vectors at once after the failure");
guard = 0; q0 = cha.sent.slice(); while (q0.length && guard++ < 5000) q0 = q0.concat(R.deliver(sa, q0.shift()).sent);
check(!q0.length, "auto: the triggered updates stop by themselves (" + guard + " messages)");
// routers only keep their best route: after the cascade some routes can be valid but not optimal, because the neighbours
// that know a better path have no news and stay silent; one round of vectors from everybody (periodic update) fixes it
var staleBefore = R.wrongEntries(sa).length;
check(R.wrongEntries(sa).every(function (w) { return w.have === null || w.have > w.want; }), "auto: after the failure no route is cheaper than the real shortest path");
R.converge(sa); check(R.wrongEntries(sa).length === 0, "auto: a round of vectors from every router repairs it (" + staleBefore + " entries were not optimal)");

// random graphs: one random cost change or failure, then rounds until stable, give the shortest paths
var rnd2 = seeded(23), okc = 0, unreach = 0;
for (var t2 = 0; t2 < 200; t2++) {
  var N2 = 4 + Math.floor(rnd2() * 4), nm = "ABCDEFGH".slice(0, N2).split(""), sn = {}, lk = [];
  function add2(a, b) { var k = a < b ? a + b : b + a; if (a !== b && !sn[k]) { sn[k] = 1; lk.push(a + "-" + b + ":" + (1 + Math.floor(rnd2() * 4))); } }
  for (var i2 = 1; i2 < N2; i2++) add2(nm[i2], nm[Math.floor(rnd2() * i2)]);
  for (var e2 = 1 + Math.floor(rnd2() * N2); e2 > 0; e2--) add2(nm[Math.floor(rnd2() * N2)], nm[Math.floor(rnd2() * N2)]);
  var g2 = net(lk.join(", ")), x2 = R.makeSim(g2); R.converge(x2);
  for (var k2 = 0; k2 < 3; k2++) {   // three successive changes, with reconvergence in between
    var li = g2.links[Math.floor(rnd2() * g2.links.length)], nc = rnd2() < 0.4 ? R.INF : 1 + Math.floor(rnd2() * 9);
    R.setLinkCost(x2, li.a, li.b, nc);
    var rounds2 = R.converge(x2, 80);
    if (rounds2 >= 80) check(false, "did not stabilise: " + lk.join(","));
    var bad2 = R.wrongEntries(x2);
    check(bad2.length === 0, "after changing " + li.a + "-" + li.b + " to " + nc + " in " + lk.join(",") + ": " + JSON.stringify(bad2.slice(0, 2)));
    if (!bad2.length) okc++;
  }
}
check(okc === 600, "600 changes reconverged: " + okc);

// rendering of failed links and infinite routes
var gf = R.makeSim(n); R.converge(gf); R.setLinkCost(gf, "A", "B", R.INF);
var hf = R.svgOf(gf.net, 1) + R.tablesHtml(gf) + R.chipLines(R.vectorOf(gf, "A")).join();
check(hf.indexOf("rt-down") > 0 && hf.indexOf("∞") > 0 && hf.indexOf("undefined") < 0 && hf.indexOf("NaN") < 0 && R.chipLines(R.vectorOf(gf, "A")).join().indexOf("=∞") > 0, "render with a failed link: dashed link, ∞ in the tables and on the vector");

// ---- split horizon and poisoned reverse
function build(links, h) { var g = net(links), x = R.makeSim(g, { horizon: h }); R.converge(x, 80); return x; }
function vt(v) { return R.vecText(v); }
var hn = build(R.DEFAULT_LINKS, "none"), hs = build(R.DEFAULT_LINKS, "split"), hp = build(R.DEFAULT_LINKS, "poison");
check(R.wrongEntries(hn).length === 0 && R.wrongEntries(hs).length === 0 && R.wrongEntries(hp).length === 0, "all three modes converge to the shortest paths");
// A reaches B, C, D, E, F all through B once converged
check(vt(R.vectorOf(hn, "A", "B")) === "A=0, B=2, C=3, D=5, E=5, F=7", "no protection: the same full vector for everybody");
check(vt(R.vectorOf(hs, "A", "B")) === "A=0", "split horizon: A leaves out every route learned from B");
check(vt(R.vectorOf(hs, "A", "C")) === "A=0, B=2, C=3, D=5, E=5, F=7", "split horizon: the full vector for C, which is not the next hop of any route");
check(vt(R.vectorOf(hp, "A", "B")) === "A=0, B=∞, C=∞, D=∞, E=∞, F=∞" && R.vectorOf(hp, "A", "B").filter(function (e) { return e.poisoned; }).length === 5, "poisoned reverse: those routes advertised with cost 16");
check(vt(R.vectorOf(hp, "A", "C")) === vt(R.vectorOf(hn, "A", "C")) && R.vectorOf(hs, "A").length === 6, "poisoned reverse: nothing changes for the other neighbour; without `to`, the full vector");
// the messages of one send carry different vectors
var ms = R.send(R.makeSim(net(R.DEFAULT_LINKS), { horizon: "split" }), "B");
check(ms.length === 3 && ms.every(function (m) { return vt(m.vec) === "B=0"; }), "empty table: nothing to leave out");
var hm = R.send(hs, "B");
check(hm.map(function (m) { return m.to; }).join("") === "ACD" && vt(hm[0].vec) === "B=0, C=1, D=3, E=3, F=5" && vt(hm[1].vec) === "A=2, B=0, D=3" && vt(hm[2].vec) === "A=2, B=0, C=1, E=3, F=5",
  "B's three messages carry three different vectors (routes via the receiver left out): " + hm.map(function (m) { return vt(m.vec); }).join(" | "));
// a poisoned route received from the next hop is followed; from another neighbour it is ignored
var pn = build("A-B:1, B-C:1", "poison");
var tel = R.deliver(pn, { id: 1, from: "B", to: "A", vec: [{ dest: "B", cost: 0 }, { dest: "C", cost: R.INF, poisoned: true }] });
check(entry(pn, "A", "C") === "16/B" && tel.lines[1] && tel.lines[1].action === "follow", "A follows the next hop B that says C = infinity");
var pm = build("A-B:1, B-C:1, A-C:1", "poison"), keep = R.deliver(pm, { id: 2, from: "B", to: "A", vec: [{ dest: "C", cost: R.INF, poisoned: true }] });
check(keep.lines[0].action === "keep" && pm.tables.A.C.cost === 1, "a poisoned route from a neighbour that is not the next hop changes nothing");
var pz = R.makeSim(net("A-B:1, B-C:1"), { horizon: "poison" }), ign = R.deliver(pz, { id: 3, from: "B", to: "A", vec: [{ dest: "C", cost: R.INF }] });
check(ign.lines[0].action === "ignored" && !pz.tables.A.C, "an unreachable destination is not added");

// the count to infinity of the chain: without protection the cost climbs, with split horizon / poisoned reverse it does not
["none", "split", "poison"].forEach(function (h) {
  var cx = build("A-B:1, B-C:1", h); R.setLinkCost(cx, "B", "C", R.INF);
  function xchg(x, y) { R.deliver(cx, R.send(cx, x).filter(function (m) { return m.to === y; })[0]); }
  xchg("A", "B"); var bAfter = cx.tables.B.C.cost; xchg("B", "A"); var aAfter = cx.tables.A.C.cost, extra = 0;
  while ((cx.tables.A.C.cost < R.INF || cx.tables.B.C.cost < R.INF) && extra < 40) { xchg("A", "B"); xchg("B", "A"); extra++; }
  if (h === "none") check(bAfter === 3 && aAfter === 4 && extra > 5, "chain, no protection: counts (" + bAfter + ", " + aAfter + ", " + extra + " more exchanges)");
  else check(bAfter === R.INF && aAfter === R.INF && extra === 0, "chain, " + h + ": both ends say infinity at once (" + bAfter + ", " + aAfter + ", " + extra + ")");
});
// ... but not in a loop of three routers: A, B, C triangle, D behind C, link C-D fails
["none", "split", "poison"].forEach(function (h) {
  var tx = build("A-B:1, B-C:1, A-C:1, C-D:1", h); R.setLinkCost(tx, "C", "D", R.INF);
  function xchg(x, y) { R.deliver(tx, R.send(tx, x).filter(function (m) { return m.to === y; })[0]); }
  xchg("C", "B"); xchg("A", "B"); xchg("B", "C"); xchg("C", "A");
  check(tx.tables.B.D.cost === 3 && tx.tables.B.D.next === "A" && tx.tables.C.D.cost === 4 && tx.tables.A.D.cost === 5, "triangle, " + h + ": the three routers believe each other (B 3 via A, C 4 via B, A 5 via C)");
  var loops = 0; while (loops < 60 && !(tx.tables.A.D.cost >= R.INF && tx.tables.B.D.cost >= R.INF && tx.tables.C.D.cost >= R.INF)) { xchg("A", "B"); xchg("B", "C"); xchg("C", "A"); loops++; }
  check(loops >= 4 && loops < 60, "triangle, " + h + ": still counts to infinity, " + loops + " more loops");
});

// split horizon alone can leave a stale loop: two routers whose routes to a dead destination point at each other
// (each leaves that route out of its vector for the other, and nothing ever expires it); poisoned reverse breaks it
function afterFailure(h) {
  var lx = build("B-A:3, C-A:1, D-A:1, E-A:1, D-E:3", h); R.setLinkCost(lx, "A", "B", R.INF);
  for (var i = 0; i < 20; i++) if (!R.round(lx).changes) break;
  return lx;
}
var stuck = afterFailure("split"), fine1 = afterFailure("poison"), fine2 = afterFailure("none");
check(entry(stuck, "D", "B") === "7/E" && entry(stuck, "E", "B") === "7/D" && R.wrongEntries(stuck).length === 4, "split horizon: D and E keep a route to B (7) through each other, 4 stale entries: " + entry(stuck, "D", "B") + " " + entry(stuck, "E", "B"));
check(R.wrongEntries(fine1).length === 0 && fine1.tables.D.B.cost === R.INF && fine1.tables.E.B.cost === R.INF, "poisoned reverse: the same failure ends with B unreachable everywhere");
check(R.wrongEntries(fine2).length === 0, "no protection: it counts to infinity and ends correctly");

// random graphs, random cost changes and failures, rounds of vectors: without protection and with poisoned reverse the shortest paths always come out;
// with split horizon alone most changes do, but some leave stale loops
var rnd3 = seeded(31), okm = { none: 0, split: 0, poison: 0 }, tot3 = { none: 0, split: 0, poison: 0 };
["none", "split", "poison"].forEach(function (h) {
  for (var t3 = 0; t3 < 100; t3++) {
    var N3 = 4 + Math.floor(rnd3() * 4), nm3 = "ABCDEFGH".slice(0, N3).split(""), sn3 = {}, lk3 = [];
    function add3(a, b) { var k = a < b ? a + b : b + a; if (a !== b && !sn3[k]) { sn3[k] = 1; lk3.push(a + "-" + b + ":" + (1 + Math.floor(rnd3() * 4))); } }
    for (var i3 = 1; i3 < N3; i3++) add3(nm3[i3], nm3[Math.floor(rnd3() * i3)]);
    for (var e3 = 1 + Math.floor(rnd3() * N3); e3 > 0; e3--) add3(nm3[Math.floor(rnd3() * N3)], nm3[Math.floor(rnd3() * N3)]);
    var g3 = net(lk3.join(", ")), x3 = R.makeSim(g3, { horizon: h });
    check(R.converge(x3, 80) < 80 && R.wrongEntries(x3).length === 0, h + ": converges from empty tables: " + lk3.join(","));
    for (var k3 = 0; k3 < 3; k3++) {
      var li3 = g3.links[Math.floor(rnd3() * g3.links.length)], nc3 = rnd3() < 0.4 ? R.INF : 1 + Math.floor(rnd3() * 9);
      R.setLinkCost(x3, li3.a, li3.b, nc3);
      var rr = R.converge(x3, 120), bad3 = R.wrongEntries(x3);
      tot3[h]++; if (rr < 120 && bad3.length === 0) okm[h]++;
      else if (h !== "split") check(false, h + ": after " + li3.a + "-" + li3.b + " = " + nc3 + " in " + lk3.join(",") + ": " + JSON.stringify(bad3.slice(0, 2)));
    }
  }
});
check(okm.none === 300 && okm.poison === 300, "300 link changes reconverge without protection and with poisoned reverse: " + JSON.stringify(okm));
check(okm.split < 300 && okm.split > 200, "split horizon alone: most changes reconverge, some leave stale loops: " + okm.split + "/300");

// ---- connectivity check: what happens to a packet sent from every router to every other
function nextOf(sim) { return function (x, d) { var e = sim.tables[x][d]; return e && e.cost < R.INF ? e.next : null; }; }
(function () {
  var e0 = R.makeSim(net("A-B:1, B-C:1")), c0 = R.connectivity(e0.net, nextOf(e0));
  check(c0.counts.noroute === 6 && c0.counts.ok === 0 && c0.results.A.C.status === "noroute" && c0.results.A.C.path.join("") === "A", "empty tables: no route at the source for the 6 pairs");
  R.converge(e0); var c1 = R.connectivity(e0.net, nextOf(e0));
  check(c1.counts.ok === 6 && c1.results.A.C.path.join("") === "ABC", "converged: all 6 pairs delivered, A to C through B");
  // B-C fails; A still believes C is 2 away through B: the packet is lost at B (blackhole), B itself has no route (not even sent)
  R.setLinkCost(e0, "B", "C", R.INF);
  var c2 = R.connectivity(e0.net, nextOf(e0)), t = c2.results.A.C;
  check(t.status === "blackhole" && t.at === "B" && t.why === "noroute" && t.path.join("") === "AB", "after the failure: A's packets to C are lost at B (blackhole): " + JSON.stringify(t));
  check(c2.results.B.C.status === "noroute" && c2.results.C.A.status === "noroute" && c2.results.A.B.status === "ok", "B and C know that C is unreachable; A to B still works");
  // B sends its vector (C = infinity), A learns... then A sends first: B learns C=3 via A: a transient loop
  R.deliver(e0, R.send(e0, "A").filter(function (m) { return m.to === "B"; })[0]);
  var c3 = R.connectivity(e0.net, nextOf(e0)), t3 = c3.results.A.C;
  check(t3.status === "loop" && t3.path.join("") === "ABA" && t3.cycle.join("") === "ABA" && c3.results.B.C.status === "loop" && c3.counts.loop === 2, "count to infinity: A and B send C's packets to each other (loop): " + JSON.stringify(t3));
  // a route over a failed link (not possible in the simulator, but the check handles it): blackhole at the link
  var tl = R.traceRoute(e0.net, function (x, d) { return x === "A" ? "B" : x === "B" ? "C" : null; }, "A", "C");
  check(tl.status === "blackhole" && tl.why === "link" && tl.at === "B" && tl.to === "C", "next hop behind a failed link: blackhole at the link");
  check(R.traceRoute(e0.net, function () { return "C"; }, "A", "C").status === "blackhole", "a next hop that is not a neighbour: lost");
  // after repair everything is delivered
  R.converge(e0, 60);
  var c4 = R.connectivity(e0.net, nextOf(e0));
  check(c4.counts.ok === 2 && c4.counts.noroute === 4 && c4.counts.blackhole + c4.counts.loop === 0, "converged after the failure: A and B reach each other, C is unreachable (no route at the source, no blackhole, no loop): " + JSON.stringify(c4.counts));
  // the default network, every router: delivered, and a random check that converged tables always deliver on connected graphs
  var dd = R.makeSim(net(R.DEFAULT_LINKS)); R.converge(dd);
  check(R.connectivity(dd.net, nextOf(dd)).counts.ok === 30, "default network converged: 30 of 30");
})();

// rendering
var h = R.svgOf(n, 1) + R.tablesHtml(sim) + R.lineHtml(rA.lines[0], "A", "B");
check(h.indexOf("undefined") < 0 && h.indexOf("NaN") < 0 && h.indexOf("data-r=\"F\"") > 0 && h.split("data-l=").length === 9, "render sane, 8 links drawn");
print(fails ? "routing tests: " + fails + " FAILED" : "routing tests: ok");

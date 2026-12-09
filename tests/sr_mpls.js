// run: jsc tests/sr_mpls.js  (from the repository root)
load("sphinx_protodemo/static/routing.js");
load("sphinx_protodemo/static/frr.js");
load("sphinx_protodemo/static/sr_mpls.js");
var T = ProtoDemo.srMpls, F = ProtoDemo.frr, fails = 0;
function check(c, m) { if (!c) { fails++; print("FAIL: " + m); } }
function mk(o) { var r = T.makeSim(o || {}); check(!r.errors.length, "makeSim: " + r.errors.join("; ")); return r.sim; }
function send(sim, src, text) { var p = T.parseSegments(sim, text); check(!p.errors.length, "segments " + text + ": " + p.errors.join(";")); return T.forward(sim, src, p.segs); }
function pstr(b) { return b.path.join(""); }
function paths(r) { return r.branches.map(pstr).sort().join(","); }

// ---- configuration
var s = mk();
check(s.routers.join("") === "ABCDEF" && s.idx.A === 1 && s.idx.F === 6 && s.srgb.A.start === 16000 && s.srgb.A.size === 8000 && s.php === true, "defaults: SRGB 16000+8000, indices 1..6, PHP");
check(s.adj.A.B === 24000 && s.adj.A.D === 24001 && s.adj.B.A === 24000 && s.adj.B.C === 24001 && s.adj.B.E === 24002, "Adjacency-SIDs: 24000, 24001, ... per router in the order of its neighbours (local labels)");
check(/outside the SRGB/.test(T.makeSim({ sids: "A=9000" }).errors.join()) && /same index/.test(T.makeSim({ sids: "A=2, B=2" }).errors.join()) && /unknown router/.test(T.makeSim({ srgb: "Z=16000+10" }).errors.join()) && /expected/.test(T.makeSim({ srgb: "A=16000" }).errors.join()) && /inside the SRGB/.test(T.makeSim({ adjbase: "16500" }).errors.join()) && /unknown router/.test(T.makeSim({ sids: "Z=1" }).errors.join()), "configuration errors");
check(/outside the SRGB of E/.test(T.makeSim({ srgb: "E=17000+4" }).errors.join()), "an SRGB too small for the Node-SID indices is refused");
// segments
var ps = T.parseSegments(s, "C, C>F F");
check(ps.segs.length === 3 && ps.segs[1].type === "adj" && ps.segs[1].from === "C" && T.segsText(ps.segs) === "C C>F F", "parse segments");
check(T.parseSegments(s, "Z").errors.length === 1 && T.parseSegments(s, "A>C").errors.length === 1 && T.parseSegments(s, "A>").errors.length === 1 && T.parseSegments(s, "").segs.length === 0, "segment errors: unknown router, no such adjacency, syntax");
// stack labels
check(T.stackFor(s, "A", T.parseSegments(s, "C C>F F").segs).join() === "16003,24001,16006", "stack of [C, C>F, F] pushed by A: 16003, then the adjacency label of C towards F (C: B=24000, F=24001), then 16006");

// ---- label tables
var ia = T.ilm(s, "A"), rf = ia.filter(function (r) { return r.target === "F" && r.kind === "node"; })[0];
check(rf.label === 16006 && rf.ops.length === 2 && rf.ops[0].nh === "B" && rf.ops[1].nh === "D" && rf.ops[0].op === "swap" && rf.ops[0].out === 16006, "A: label 16006 (Node-SID of F): ECMP via B and D, swap 16006 → 16006");
check(ia.filter(function (r) { return r.target === "A" && r.kind === "node"; })[0].ops[0].op === "next", "A: its own Node-SID: NEXT");
check(ia.filter(function (r) { return r.target === "B" && r.kind === "node"; })[0].ops[0].op === "pop" && ia.filter(function (r) { return r.target === "B" && r.kind === "node"; })[0].ops[0].php === true, "A: the Node-SID of its neighbour B: pop (PHP)");
check(ia.filter(function (r) { return r.kind === "adj"; }).length === 2, "A has 2 adjacency labels");

// ---- ECMP, Node-SID only
var r1 = send(s, "A", "F");
check(r1.branches.length === 3 && paths(r1) === "ABCF,ABEF,ADEF" && r1.branches.every(function (b) { return b.status === "delivered" && b.at === "F" && b.cost === 3; }), "A → F: three equal-cost paths, delivered at F");
var prob = {}; r1.branches.forEach(function (b) { prob[pstr(b)] = b.prob; });
check(Math.abs(prob.ADEF - 0.5) < 1e-9 && Math.abs(prob.ABCF - 0.25) < 1e-9 && Math.abs(prob.ABEF - 0.25) < 1e-9 && Math.abs(r1.delivered - 1) < 1e-9, "equal split at each router: 1/2 via D, 1/4 and 1/4 via B");
var h = r1.branches.filter(function (b) { return pstr(b) === "ADEF"; })[0].hops;
check(h.length === 4 && h[0].in.length === 0 && /^push 1 label \[16006\]/.test(h[0].ops[0]) && h[0].out.join() === "16006" && h[1].kind === "swap" && h[2].kind === "pop" && h[2].out.length === 0 && h[3].kind === "deliver", "A→D→E→F: push at A, swap at D, PHP at E (no label arrives at F), delivered");
check(h[0].ecmp[0] === 2 && h[0].ecmp[1] === 2 && /ECMP: 2 equal-cost next hops/.test(h[0].ops.join()), "the ECMP choice at A is explained");

// ---- adjacency SID: steering
var r2 = send(s, "A", "C C>F");
check(r2.branches.length === 1 && pstr(r2.branches[0]) === "ABCF" && r2.branches[0].status === "delivered" && r2.branches[0].at === "F" && r2.stack.join() === "16003,24001", "A: [C, C>F]: path A-B-C-F, delivered at F; stack 16003 | 24001");
var hh = r2.branches[0].hops;
check(hh[0].out.join() === "16003,24001" && hh[1].kind === "pop" && hh[1].out.join() === "24001" && hh[2].kind === "adj" && hh[2].out.length === 0 && hh[2].to === "F", "hops: A swaps/pushes, B pops (PHP), C pops the Adjacency-SID and sends it to F");
// steering away from the shortest path: A → F through the bottom, then up: [D, D>E, E>B? ...]
var r3 = send(s, "A", "D D>E E>F");
check(paths(r3) === "ADEF" && r3.branches[0].status === "delivered" && r3.branches[0].cost === 3, "adjacency segments force the path A-D-E-F (no ECMP)");
var r4 = send(s, "A", "A>B B>C C>F");
check(paths(r4) === "ABCF" && r4.branches.length === 1, "only adjacency segments: the ingress pops its own adjacency");
// a path that is not a shortest path: A -> D -> E -> B -> C
var r5 = send(s, "A", "A>D D>E E>B B>C");
check(paths(r5) === "ADEBC" && r5.branches[0].cost === 4 && T.dist(s, "A", "C") === 2, "steering: A-D-E-B-C costs 4 while the IGP distance A→C is 2");
// ECMP inside the list: [B, F]: A→B direct, then B→F: two paths
var r6 = send(s, "A", "B F");
check(r6.branches.length === 2 && paths(r6) === "ABCF,ABEF" && r6.stack.join() === "16002,16006", "[B, F]: ECMP only between B and F");
// segment list ending where the packet already is
var r7 = send(s, "A", "A"); check(r7.branches.length === 1 && pstr(r7.branches[0]) === "A" && r7.branches[0].status === "delivered", "Node-SID of the ingress itself: delivered at once");
var r8 = send(s, "A", ""); check(r8.branches.length === 1 && r8.branches[0].status === "delivered" && /plain IP/.test(r8.branches[0].hops[0].ops[0]), "empty list");

// ---- errors: a segment processed at the wrong router
var e1 = send(s, "A", "B>E");
check(e1.branches.length === 1 && e1.branches[0].status === "dropped" && e1.branches[0].at === "A" && /Adjacency-SID of B→E/.test(e1.branches[0].why) && /must be processed by that router/.test(e1.branches[0].why), "an Adjacency-SID of another router is dropped at the ingress");
var e2 = send(s, "A", "C B>E");   // B>E processed at C
check(e2.branches[0].status === "dropped" && e2.branches[0].at === "C", "B>E after the Node-SID of C is processed at C: dropped there");
check(T.lookup(s, "A", 20000).kind === "noindex" && T.lookup(s, "A", 30000).kind === "unknown" && T.lookup(s, "A", 16003).target === "C" && T.lookup(s, "B", 24002).to === "E", "lookup");

// ---- heterogeneous SRGBs: the label is rewritten at every hop
var g = mk({ srgb: "E=17000+1000, C=20000+1000" });
var rg = send(g, "A", "F");
var viaE = rg.branches.filter(function (b) { return pstr(b) === "ABEF"; })[0], viaC = rg.branches.filter(function (b) { return pstr(b) === "ABCF"; })[0];
check(viaE.hops[1].in.join() === "16006" && viaE.hops[1].out.join() === "17006" && /swap 16006 → 17006/.test(viaE.hops[1].ops.join()), "B swaps 16006 to 17006 towards E (SRGB of E starts at 17000)");
check(viaC.hops[1].out.join() === "20006" && viaC.hops[2].kind === "pop", "B swaps 16006 to 20006 towards C, which pops (PHP)");
// stack labels: each segment in the SRGB of the router that processes it
var rs = send(g, "A", "E F");
check(rs.stack.join() === "16005,17006", "stack [E, F]: the label of F is E's: 17006");
check(rs.branches.every(function (b) { return b.status === "delivered" && b.at === "F"; }), "delivered with heterogeneous SRGBs");
var rs2 = send(g, "A", "E E>F");
check(rs2.stack.join() === "16005," + g.adj.E.F, "stack [E, E>F]");

// ---- without PHP: the penultimate hop swaps, the endpoint pops
var np = mk({ php: "no" }), rn = send(np, "A", "F");
var bn = rn.branches.filter(function (b) { return pstr(b) === "ADEF"; })[0];
check(bn.hops[2].kind === "swap" && bn.hops[2].out.join() === "16006" && bn.hops[3].in.join() === "16006" && /NEXT: pop 16006/.test(bn.hops[3].ops.join()) && bn.status === "delivered", "no PHP: E swaps to 16006, F receives the label and pops it (NEXT)");
check(T.ilm(np, "E").filter(function (r) { return r.target === "F" && r.kind === "node"; })[0].ops[0].op === "swap", "no PHP: the table of E swaps");

// ---- asymmetric costs and other topologies
var asy = mk({ links: "A-B:1/5, B-C:1, A-C:3" });
check(send(asy, "A", "B").branches[0].cost === 1 && send(asy, "B", "A").branches[0].cost === 4 && pstr(send(asy, "B", "A").branches[0]) === "BCA", "asymmetric costs: B reaches A through C");
var tie = mk({ links: "A-B:1, A-C:1, B-D:1, C-D:1" });
check(send(tie, "A", "D").branches.length === 2 && send(tie, "D", "A").branches.length === 2, "square: ECMP both ways");

// ---- random: for node segments only, the branches are all the equal-cost paths between the successive endpoints (counted independently); adjacency segments are single hops
function countPaths(sim, x, y) {   // number of shortest paths from x to y (DP on the distances, independent of the next-hop sets)
  var order = sim.routers.slice().sort(function (a, b) { return T.dist(sim, x, a) - T.dist(sim, x, b); }), n = {}; n[x] = 1;
  order.forEach(function (v) { if (v === x || T.dist(sim, x, v) === Infinity) return; n[v] = 0; sim.net.links.forEach(function (l) { [[l.a, l.b], [l.b, l.a]].forEach(function (p) { if (p[1] === v && n[p[0]] !== undefined && T.dist(sim, x, p[0]) + F.cost(sim.net, p[0], v) === T.dist(sim, x, v)) n[v] += n[p[0]]; }); }); });
  return n[y] || 0;
}
var seed = 3; function rnd() { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; }
var bad = 0, cnt = 0, delivered = 0;
for (var it = 0; it < 120; it++) {
  var n = 4 + Math.floor(rnd() * 4), nm = [], lk = [], i;
  for (i = 0; i < n; i++) nm.push(String.fromCharCode(65 + i));
  for (i = 1; i < n; i++) lk.push(nm[Math.floor(rnd() * i)] + "-" + nm[i] + ":" + (1 + Math.floor(rnd() * 3)) + (rnd() < 0.3 ? "/" + (1 + Math.floor(rnd() * 3)) : ""));
  var have = {}; lk.forEach(function (x) { have[x.split(":")[0]] = 1; });
  for (i = 0; i < n; i++) { var a = Math.floor(rnd() * n), b = Math.floor(rnd() * n); if (a !== b) { var k1 = nm[Math.min(a, b)] + "-" + nm[Math.max(a, b)]; if (!have[k1] && !have[nm[Math.max(a, b)] + "-" + nm[Math.min(a, b)]]) { have[k1] = 1; lk.push(k1 + ":" + (1 + Math.floor(rnd() * 3))); } } }
  var srg = []; nm.forEach(function (x) { if (rnd() < 0.4) srg.push(x + "=" + (16000 + 1000 * Math.floor(rnd() * 8)) + "+500"); });
  var rs0 = T.makeSim({ links: lk.join(", "), srgb: srg.join(", "), php: rnd() < 0.7 ? "yes" : "no" });
  if (rs0.errors.length) { bad++; print("config " + rs0.errors); continue; }
  var sm = rs0.sim, src = nm[Math.floor(rnd() * n)], segs = [], cur = src, expect = 1, expCost = 0, ok = true;
  var m = 1 + Math.floor(rnd() * 4);
  for (var q = 0; q < m; q++) {
    if (rnd() < 0.3) { var nbs = sm.net.links.filter(function (l) { return l.a === cur || l.b === cur; }); var l = nbs[Math.floor(rnd() * nbs.length)], v = l.a === cur ? l.b : l.a; segs.push({ type: "adj", from: cur, to: v }); expCost += F.cost(sm.net, cur, v); cur = v; }
    else { var y = nm[Math.floor(rnd() * n)]; if (T.dist(sm, cur, y) === Infinity) { ok = false; break; } segs.push({ type: "node", to: y }); expect *= countPaths(sm, cur, y); expCost += T.dist(sm, cur, y); cur = y; }
  }
  if (!ok) continue;
  var rr = T.forward(sm, src, segs); cnt++;
  var psum = 0; rr.branches.forEach(function (b) { psum += b.prob; });
  if (rr.branches.length !== expect || rr.branches.some(function (b) { return b.status !== "delivered" || b.at !== cur || b.cost !== expCost; }) || Math.abs(psum - 1) > 1e-9) { bad++; print("mismatch " + lk.join(",") + " " + T.segsText(segs) + " from " + src + ": " + rr.branches.length + "/" + expect + " " + rr.branches.map(function (b) { return b.status + b.at + b.cost; }).join(" ") + " exp " + cur + " " + expCost); }
  else delivered++;
}
check(bad === 0 && cnt >= 100, "random networks, heterogeneous SRGBs, PHP or not: " + cnt + " segment lists, every branch delivered at the endpoint with the sum of the IGP costs, the number of branches equals the number of ECMP paths (" + bad + " problems)");
print(fails ? "sr-mpls tests: FAILED (" + fails + ")" : "sr-mpls tests: ok");

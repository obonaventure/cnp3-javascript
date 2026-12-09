// run: jsc tests/frr.js  (from the repository root)
load("sphinx_protodemo/static/routing.js");
load("sphinx_protodemo/static/frr.js");
var F = ProtoDemo.frr, R = ProtoDemo.routing, fails = 0;
function check(c, m) { if (!c) { fails++; print("FAIL: " + m); } }
function seeded(a) { return function () { a |= 0; a = (a + 0x6D2B79F5) | 0; var t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function net(l) { var n = F.parseNet(l); check(!n.errors.length, "parse " + l + n.errors); return n; }
function row(rows, d) { return rows.filter(function (r) { return r.dest === d; })[0]; }

// ---- a triangle: S-E:1, S-N:1, N-E:1. S protects S-E: D=E is reached through N (loop-free: D(N,E)=1 < D(N,S)+D(S,E)=2)
var tri = net("S-E:1, S-N:1, N-E:1"), tt = F.spfAll(tri);
var r1 = F.analyse(tri, tt, "S", "E");
check(r1.length === 1 && r1[0].dest === "E" && r1[0].alt === "N" && r1[0].kind === "lfa" && r1[0].nodeProt === true, "triangle: N protects S-E for the destination E");
check(F.linkState(F.coverage(tri, tt), "S", "E") === "full", "triangle: the link is fully protected");

// ---- a ring of 4: A-B, B-C, C-D, D-A (all 1). A->C: ECMP via B and D. A->B: via B; D is the other neighbour: D(D,B)=2 < D(D,A)+D(A,B)=2? no -> not loop-free
var ring = net("A-B:1, B-C:1, C-D:1, D-A:1"), rt = F.spfAll(ring);
var ra = F.analyse(ring, rt, "A", "B");
check(ra.length === 2 && row(ra, "B").alt === null && row(ra, "B").kind === "none", "ring: B is not protected (the only other neighbour D would send the packets back through A: 2 < 2 is false)");
check(row(ra, "C").nexts.join() === "B,D" && row(ra, "C").kind === "ecmp" && row(ra, "C").alt === "D" && row(ra, "C").ecmp, "ring: C has two equal-cost next hops: D is an alternate already (ECMP)");
check(F.linkState(F.coverage(ring, rt), "A", "B") === "partial", "ring: the link A-B is partially protected");
// ECMP alternate preferred over a non-ECMP one; the non-ECMP neighbour is listed as a candidate
var ec = net("S-E:1, S-X:1, S-Y:1, E-D:1, X-D:1, Y-D:2");
var et = F.spfAll(ec), er = row(F.analyse(ec, et, "S", "E"), "D");
check(er.nexts.join() === "E,X" && er.alt === "X" && er.kind === "ecmp" && er.cands.length === 2, "ECMP: X is the other primary next hop and is chosen: " + JSON.stringify(er.nexts));
var cy = er.cands.filter(function (c) { return c.n === "Y"; })[0];
check(cy.loopFree === true && !cy.ecmp && cy.total === 3 && cy.dND === 2, "Y is also loop-free (3 < 1+... ) but not ECMP");
// preference "cost" vs "node": make a node-protecting non-ECMP alternate vs a link-only ECMP alternate
// D reached from S via E (cost 2) or via X (cost 2); N is loop-free; X's path to D goes through E (not node-protecting): D(X,D)=? X-E:1 -> X to D via E costs 2... build: S-E:1, E-D:1, S-X:1, X-E:... 
var np = net("S-E:1, E-D:1, S-X:1, X-D:1, S-N:1, N-W:1, W-D:1");   // S->D: E,D (2) or X,D (2): ECMP E,X. N: 1 + N-W-D = 3.
var npt = F.spfAll(np), nprow = row(F.analyse(np, npt, "S", "E", "node"), "D");
check(nprow.alt === "X" && nprow.kind === "ecmp" && nprow.nodeProt === true, "ECMP alternate X (its path to D avoids E) chosen");
// node protection: S-E, S-X where X's shortest path to D uses E: X-E:1, E-D:1, X-D:5, S-E:1, S-X:1, and a second neighbour N with a path avoiding E
var nq = net("S-E:1, E-D:1, S-X:1, X-E:1, X-D:9, S-N:2, N-D:2");
var nqt = F.spfAll(nq);
var nrow = row(F.analyse(nq, nqt, "S", "E", "node"), "D");
var cx = nrow.cands.filter(function (c) { return c.n === "X"; })[0], cn = nrow.cands.filter(function (c) { return c.n === "N"; })[0];
check(cx.loopFree === true && cx.nodeProt === false && cn.loopFree === true && cn.nodeProt === true, "X is link-protecting only (its path goes through E), N is node-protecting: " + JSON.stringify([cx.nodeProt, cn.nodeProt]));
check(nrow.alt === "N" && nrow.nodeProt === true, "'node' preference: N (node-protecting)");
var crow = row(F.analyse(nq, nqt, "S", "E", "cost"), "D");
check(crow.alt === "X" && crow.nodeProt === false, "'cost' preference: X (lowest cost, link-protecting only): " + crow.alt);
// destination = E: node protection is n/a
var rd = row(F.analyse(tri, tt, "S", "E"), "E");
check(rd.cands[0].nodeProt === null && rd.nodeProt === true, "destination E: node protection does not apply");
// no other neighbour
var ln = net("A-B:1, B-C:1"), lt = F.spfAll(ln), lr = F.analyse(ln, lt, "A", "B");
check(lr.length === 2 && lr.every(function (r) { return r.alt === null && /no other neighbour/.test(r.why); }), "a router with one neighbour cannot protect its link");
check(F.linkState(F.coverage(ln, lt), "A", "B") === "none", "link state none");
// idle link: no destination uses it
var idle = net("A-B:1, B-C:1, A-C:1, C-D:9, B-D:1");   // C-D never used as a primary next hop (cost 9)
var it = F.spfAll(idle);
check(F.analyse(idle, it, "C", "D").filter(function (r) { return r.dest === "D"; }).length === 0 && F.linkState(F.coverage(idle, it), "C", "D") === "idle", "a link nobody uses: idle");
// the default network
var dn = R.parseTopology(F.DEFAULT_LINKS, F.DEFAULT_POSITIONS), dt = F.spfAll(dn);
check(!dn.errors.length && dt.A.nexts.E.join() === "B", "default: A->E through B (ECMP below)" + dt.A.nexts.E.join());
check(dt.B.nexts.E.join() === "C,D", "default has ECMP: B->E via C and D");

// ---- asymmetric weights
var as0 = F.parseNet("A-B:2/5, B-C:1");
check(!as0.errors.length && as0.links[0].cost === 2 && as0.links[0].rcost === 5 && as0.links[1].rcost === 1 && F.cost(as0, "A", "B") === 2 && F.cost(as0, "B", "A") === 5 && F.cost(as0, "C", "B") === 1, "parse A-B:2/5");
check(F.parseNet("A-B:2/x").errors.length > 0 && F.parseNet("A-B:2/16").errors.length > 0 && F.parseNet("A-B:2/0").errors.length > 0, "bad reverse costs rejected");
var at = F.spfAll(as0);
check(at.A.dist.B === 2 && at.B.dist.A === 5 && at.C.dist.A === 6 && at.A.dist.C === 3, "the distances follow the direction: A->B 2, B->A 5, C->A 6");
// the ring: with symmetric costs D cannot protect A-B (2 < 2 false); with D->A expensive D can
var sym = net("A-B:1, B-C:1, C-D:1, D-A:1"), asy = net("A-B:1, B-C:1, C-D:1, A-D:1/5");
check(row(F.analyse(sym, F.spfAll(sym), "A", "B"), "B").alt === null, "symmetric ring: B unprotected");
var ar = row(F.analyse(asy, F.spfAll(asy), "A", "B"), "B");
check(ar.alt === "D" && ar.cands[0].dND === 2 && ar.cands[0].viaS === 4 && ar.cands[0].loopFree, "asymmetric: D->A costs 5, so D reaches B directly (2 < D(D,A)=3 + 1): D is a loop-free alternate: " + JSON.stringify(ar.cands[0]));
check(ar.cands[0].linkCost === 1, "the cost of the alternate path uses the cost A->D (1), not D->A");
// and the opposite: expensive A->D: D->A cheap
var asy2 = net("A-B:1, B-C:1, C-D:1, A-D:5/1");
check(F.cost(asy2, "A", "D") === 5 && F.cost(asy2, "D", "A") === 1, "A-D:5/1");
var tr2 = F.spfAll(asy2);
check(tr2.D.nexts.B.join() === "A,C" && tr2.D.dist.B === 2 && tr2.A.nexts.D.join() === "B" && tr2.A.dist.D === 3, "asymmetric shortest paths: D reaches B through A or C (ECMP, 2), A reaches D through B (3)");
var ad = row(F.analyse(asy2, tr2, "A", "B"), "D");
check(ad.alt === "D" && ad.cands[0].linkCost === 5 && ad.cands[0].total === 5 && ad.cands[0].dND === 0, "A->D uses B; the alternate is the direct (expensive, 5) link to D itself")

// ---- random graphs: the inequalities agree with an explicit search, the repair works (simulation of the forwarding after the failure)
var rnd = seeded(5), nchecked = 0, bad = 0, nECMP = 0, nNone = 0, nNP = 0;
for (var it2 = 0; it2 < 300; it2++) {
  var N = 4 + Math.floor(rnd() * 5), nm = "ABCDEFGH".slice(0, N).split(""), seen = {}, lk = [];
  function add(a, b) { var k = a < b ? a + b : b + a; if (a === b || seen[k]) return; seen[k] = 1; lk.push(a + "-" + b + ":" + (1 + Math.floor(rnd() * 3)) + (rnd() < 0.5 ? "/" + (1 + Math.floor(rnd() * 5)) : "")); }
  for (var i = 1; i < N; i++) add(nm[Math.floor(rnd() * i)], nm[i]);
  for (var e2 = 0; e2 < N; e2++) add(nm[Math.floor(rnd() * N)], nm[Math.floor(rnd() * N)]);
  var g = net(lk.join(", ")), gt = F.spfAll(g), prefs = ["node", "cost"];
  prefs.forEach(function (pf) {
    F.coverage(g, gt, pf).forEach(function (cv) {
      var S = cv.s, E = cv.e;
      cv.rows.forEach(function (r) {
        nchecked++;
        var d = r.dest;
        if (r.ecmp) nECMP++;
        // each candidate: loopFree <=> no shortest path of N to D goes through S
        r.cands.forEach(function (c) {
          if (c.loopFree !== !F.pathsThrough(gt, c.n, d, S)) { bad++; print("loopFree mismatch " + lk.join(",") + " " + S + E + d + c.n); }
          if (d !== E && c.nodeProt !== !F.pathsThrough(gt, c.n, d, E)) { bad++; print("nodeProt mismatch " + lk.join(",") + " " + S + E + d + c.n); }
          if (c.downstream && !c.loopFree) { bad++; print("downstream but not loop-free"); }   // D(N,D) < D(S,D) <= D(N,S)+D(S,D)
        });
        // ECMP: another primary next hop => always an alternate and chosen kind ecmp (when its candidate exists)
        if (r.ecmp && r.kind !== "ecmp") {   // allowed only when the "node" preference picks a node-protecting non-ECMP alternate instead of link-only ECMP ones
          var ecs = r.cands.filter(function (c) { return c.ecmp; });
          if (!(pf === "node" && r.nodeProt && ecs.every(function (c) { return c.nodeProt === false; }))) { bad++; print("ecmp not used " + lk.join(",") + S + E + d); }
        }
        if (!r.ecmp && r.kind === "ecmp") { bad++; print("ecmp without ecmp"); }
        // none <=> no usable candidate
        var usable = r.cands.filter(function (c) { return c.loopFree || c.ecmp; });
        if ((r.alt === null) !== (usable.length === 0)) { bad++; print("none mismatch"); }
        if (r.alt === null) nNone++;
        if (r.alt !== null) {
          // simulate: the packets leave S towards alt, then follow the shortest paths (every ECMP choice): they reach D, never pass S again, never use the failed link S-E; node-protecting: never pass E
          var c2 = r.cands.filter(function (c) { return c.chosen; })[0];
          if (!c2 || c2.n !== r.alt) { bad++; print("chosen mismatch"); return; }
          if (r.kind === "lfa" || r.kind === "ecmp") {
            var viaS = F.pathsThrough(gt, r.alt, d, S);
            // an ECMP alternate is another primary next hop of S, so it is closer to D than S: it cannot come back through S
            if (viaS) { bad++; print("alternate loops through S " + lk.join(",") + S + E + d + r.alt); }
          }
          if (r.nodeProt && d !== E && F.pathsThrough(gt, r.alt, d, E)) { bad++; print("claims node protection but goes through E " + lk.join(",") + S + E + d + r.alt); }
          if (r.nodeProt) nNP++;
          var p = F.repairPath(gt, S, r.alt, d);
          if (p[0] !== S || p[1] !== r.alt || p[p.length - 1] !== d) { bad++; print("repair path does not reach D"); }
          for (var h = 1; h < p.length; h++) { if (p[h] === S) { bad++; print("repair path returns to S"); } }
        } else {
          // no alternate: every other neighbour has a shortest path to D back through S (the packets would loop)
          r.cands.forEach(function (c) { if (!F.pathsThrough(gt, c.n, d, S)) { bad++; print("a loop-free neighbour was missed"); } });
        }
      });
    });
  });
}
check(bad === 0 && nchecked > 2000 && nECMP > 50 && nNone > 50 && nNP > 50, "random graphs (half of the links asymmetric): " + nchecked + " (S,E,D) checked, " + nECMP + " with ECMP, " + nNone + " unprotected, " + nNP + " node-protected, " + bad + " problems");
print(fails ? "frr tests: FAILED (" + fails + ")" : "frr tests: ok");

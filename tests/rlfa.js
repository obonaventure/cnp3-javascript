// run: jsc tests/rlfa.js  (from the repository root)
load("sphinx_protodemo/static/routing.js");
load("sphinx_protodemo/static/frr.js");
load("sphinx_protodemo/static/rlfa.js");
var F = ProtoDemo.frr, L = ProtoDemo.rlfa, fails = 0;
function check(c, m) { if (!c) { fails++; print("FAIL: " + m); } }
function seeded(a) { return function () { a |= 0; a = (a + 0x6D2B79F5) | 0; var t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function net(l) { var n = F.parseNet(l); check(!n.errors.length, "parse " + l + n.errors); return n; }
function row(rows, d) { return rows.filter(function (r) { return r.dest === d; })[0]; }

// ---- a ring of 5 (all costs 1): A protects A-B. No local LFA (E would send the packets back? D(E,B)=2 < D(E,A)+D(A,B)=2: no)
var ring = net("A-B:1, B-C:1, C-D:1, D-E:1, E-A:1"), rt = F.spfAll(ring);
var sp = L.spaces(ring, rt, "A", "B");
check(sp.P.join() === "D,E" && sp.Q.join() === "B,C,D" && sp.PQ.join() === "D" && sp.l === 1, "ring of 5: P-space {D,E}, Q-space {B,C,D}, PQ node D: " + JSON.stringify([sp.P, sp.Q, sp.PQ]));
var rows = L.analyse(ring, rt, "A", "B");
check(rows.length === 2 && row(rows, "B").kind === "rlfa" && row(rows, "B").pq.x === "D" && row(rows, "B").pq.via === null && row(rows, "B").pq.tunnel === 2 && row(rows, "B").pq.dXD === 2 && row(rows, "B").pq.total === 4, "B: remote LFA through the PQ node D (tunnel 2 + 2): " + JSON.stringify(row(rows, "B").pq));
check(row(F.analyse(ring, rt, "A", "B"), "B").kind === "none", "RFC 5286 alone: B has no alternate");
check(row(rows, "C").kind === "lfa" && row(rows, "C").alt === "E", "C has a local LFA (E: 2 < 1 + 2 = 3), no remote LFA needed");
var rp = L.repairPaths(rt, "A", row(rows, "B").pq, "B");
check(rp.tunnel.join() === "A,E,D" && rp.rest.join() === "D,C,B", "tunnel A-E-D, then D-C-B");
check(L.linkState(L.coverage(ring, rt), "A", "B") === "full", "the link is fully protected");
// ring of 6: P and Q have nothing in common -> not protected
var r6 = net("A-B:1, B-C:1, C-D:1, D-E:1, E-F:1, F-A:1"), t6 = F.spfAll(r6), s6 = L.spaces(r6, t6, "A", "B");
check(s6.P.join() === "E,F" && s6.Q.join() === "B,C,D" && s6.PQ.length === 0, "ring of 6: P {E,F} Q {B,C,D}: no PQ node: " + JSON.stringify([s6.P, s6.Q]));
var a6 = L.analyse(r6, t6, "A", "B");
check(row(a6, "B").kind === "none" && /no router in common/.test(row(a6, "B").why) && row(a6, "C").kind === "none" && row(a6, "D").kind === "ecmp" && L.linkState(L.coverage(r6, t6), "A", "B") === "partial", "ring of 6: B and C not protected (with the reason), D has ECMP");
// extended P-space on the ring of 6: the P-space of the neighbour F reaches D (D(F,D)=3 < D(F,A)+1+D(B,D)=1+1+2=4)
var e6 = L.spaces(r6, t6, "A", "B");
check(e6.ext.D && e6.ext.D.join() === "F" && e6.extPQ.join() === "D", "extended P-space of A: D through F");
var x6 = L.analyse(r6, t6, "A", "B", { extended: true });
check(row(x6, "B").kind === "rlfa" && row(x6, "B").pq.x === "D" && row(x6, "B").pq.via === "F", "extended P-space: A sends the packets to F, which tunnels them to D (a PQ node): " + JSON.stringify(row(x6, "B").pq));
var xp = L.repairPaths(t6, "A", row(x6, "B").pq, "B");
check(xp.tunnel.join() === "A,F,E,D" && xp.rest.join() === "D,C,B", "path A-F-E-D then D-C-B: " + xp.tunnel.join());
// a local LFA is kept when it exists; the remote LFA is only used otherwise
var tri = net("S-E:1, S-N:1, N-E:1"), tt = F.spfAll(tri);
check(L.analyse(tri, tt, "S", "E")[0].kind === "lfa" && L.analyse(tri, tt, "S", "E")[0].alt === "N", "local LFA kept");
// ECMP kept
var rg = net("A-B:1, B-C:1, C-D:1, D-A:1");
check(row(L.analyse(rg, F.spfAll(rg), "A", "B"), "C").kind === "ecmp", "ECMP kept");
// asymmetric costs: D->A expensive on the ring of 4 (A-D:1/5) gives a local LFA; with A->D expensive, rLFA?
var as = net("A-B:1, B-C:1, C-D:1, D-E:1, A-E:1/4"), at = F.spfAll(as);
var sa = L.spaces(as, at, "A", "B");
check(sa.l === 1 && at.E.dist.A === 4 && at.A.dist.E === 1, "asymmetric: E->A costs 4");
// P uses D(S,X) (A->X) and Q uses D(X,E) (X->E): brute-force check of the definitions on the asymmetric ring
var okP = true, okQ = true;
as.routers.forEach(function (x) {
  if (x === "A") return;
  if ((sa.P.indexOf(x) >= 0) !== !L.usesEdge(at, "A", x, "A", "B")) okP = false;
  if ((sa.Q.indexOf(x) >= 0) !== !L.usesEdge(at, x, "B", "A", "B") && x !== "B") okQ = false;
});
check(okP && okQ, "P-space and Q-space agree with the explicit search of the shortest paths (asymmetric ring)");

// ---- random graphs (half of the links asymmetric): the spaces agree with an explicit search; the repairs work; the coverage only grows
var rnd = seeded(11), nrows = 0, bad = 0, nR = 0, nX = 0, nNone = 0;
for (var it = 0; it < 300; it++) {
  var N = 4 + Math.floor(rnd() * 5), nm = "ABCDEFGH".slice(0, N).split(""), seen = {}, lk = [];
  function add(a, b) { var k = a < b ? a + b : b + a; if (a === b || seen[k]) return; seen[k] = 1; lk.push(a + "-" + b + ":" + (1 + Math.floor(rnd() * 3)) + (rnd() < 0.5 ? "/" + (1 + Math.floor(rnd() * 5)) : "")); }
  for (var i = 1; i < N; i++) add(nm[Math.floor(rnd() * i)], nm[i]);
  for (var e2 = 0; e2 < N; e2++) add(nm[Math.floor(rnd() * N)], nm[Math.floor(rnd() * N)]);
  var g = net(lk.join(", ")), gt = F.spfAll(g);
  [false, true].forEach(function (ext) {
    L.coverage(g, gt, { extended: ext }).forEach(function (cv) {
      var S = cv.s, E = cv.e, sps = cv.spaces;
      g.routers.forEach(function (x) {
        if (x === S) return;
        if ((sps.P.indexOf(x) >= 0) !== !L.usesEdge(gt, S, x, S, E)) { bad++; print("P mismatch " + lk.join(",") + " " + S + E + x); }
        if (x !== E && (sps.Q.indexOf(x) >= 0) !== !L.usesEdge(gt, x, E, S, E)) { bad++; print("Q mismatch " + lk.join(",") + " " + S + E + x); }
      });
      if (sps.Q.indexOf(E) < 0) { bad++; print("E must be in Q"); }
      var plain = F.analyse(g, gt, S, E);
      cv.rows.forEach(function (r, ri) {
        nrows++;
        var d = r.dest;
        if (plain[ri].kind !== "none" && (r.kind !== plain[ri].kind || r.alt !== plain[ri].alt)) { bad++; print("local alternate lost " + lk.join(",") + S + E + d); }
        if (r.kind === "rlfa") {
          nR++; if (r.pq.via) nX++;
          var pq = r.pq, rp = L.repairPaths(gt, S, pq, d);
          // the tunnel never uses the failed link S->E (every ECMP choice), the packets from X to d never come back through S, X is in Q
          var tunOK;
          if (pq.via === null) tunOK = !L.usesEdge(gt, S, pq.x, S, E);
          else tunOK = pq.via !== E && !L.usesEdge(gt, pq.via, pq.x, S, E) && !F.pathsThrough(gt, pq.via, pq.x, S);
          if (!tunOK) { bad++; print("tunnel uses the failed link " + lk.join(",") + S + E + d + pq.x + " via " + pq.via); }
          if (F.pathsThrough(gt, pq.x, d, S)) { bad++; print("X sends the packets back through S " + lk.join(",") + S + E + d + pq.x); }
          if (rp.tunnel[0] !== S || rp.tunnel[rp.tunnel.length - 1] !== pq.x || rp.rest[0] !== pq.x || rp.rest[rp.rest.length - 1] !== d) { bad++; print("bad repair path"); }
          for (var h = 0; h + 1 < rp.tunnel.length; h++) if (rp.tunnel[h] === S && rp.tunnel[h + 1] === E) { bad++; print("tunnel path takes S->E"); }
          for (var h2 = 0; h2 + 1 < rp.rest.length; h2++) if (rp.rest[h2] === S) { bad++; print("rest of the path through S"); }
          if (!sps.Q.indexOf || sps.Q.indexOf(pq.x) < 0) { bad++; print("PQ not in Q"); }
          // optimal choice: no usable candidate cheaper
          r.cands.forEach(function (c) { if (c.destOK && c.total < pq.total) { bad++; print("not the cheapest PQ"); } });
        }
        if (r.kind === "none") {
          nNone++;
          // no usable PQ candidate at all
          if (r.cands.some(function (c) { return c.destOK; })) { bad++; print("a usable PQ candidate was missed"); }
        }
      });
    });
  });
  // coverage with extended P-space is at least the coverage without
  var c0 = L.coverage(g, gt, { extended: false }), c1 = L.coverage(g, gt, { extended: true });
  c0.forEach(function (c, i) { if (c1[i].protectedN < c.protectedN) { bad++; print("extended P-space protects less"); } });
}
check(bad === 0 && nrows > 3000 && nR > 100 && nNone > 50 && nX > 5, "random graphs: " + nrows + " rows, " + nR + " remote LFAs (" + nX + " through the extended P-space), " + nNone + " unprotected, " + bad + " problems");
print(fails ? "rlfa tests: FAILED (" + fails + ")" : "rlfa tests: ok");

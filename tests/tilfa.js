// run: jsc tests/tilfa.js  (from the repository root)
load("sphinx_protodemo/static/routing.js");
load("sphinx_protodemo/static/frr.js");
load("sphinx_protodemo/static/tilfa.js");
var F = ProtoDemo.frr, T = ProtoDemo.tilfa, fails = 0;
function check(c, m) { if (!c) { fails++; print("FAIL: " + m); } }
function seeded(a) { return function () { a |= 0; a = (a + 0x6D2B79F5) | 0; var t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function net(l) { var n = F.parseNet(l); check(!n.errors.length, "parse " + l + n.errors); return n; }
function row(rows, d) { return rows.filter(function (r) { return r.dest === d; })[0]; }
function rl(r) { return r.enc.segs.map(function (s) { return s.type === "node" ? "N:" + s.to : "A:" + s.from + ">" + s.to; }).join(" "); }

// ---- the default network: node protection of N1 at S
var dn = net(T.DEFAULT_LINKS), dt = F.spfAll(dn);
var nr = T.analyse(dn, dt, "S", "N1", { mode: "node" });
check(row(nr, "D").enc.path.join() === "S,N2,R1,R2,R3,D" && rl(row(nr, "D")) === "N:R2 A:R2>R3" && row(nr, "D").count === 2 && row(nr, "D").section === "5.3" && row(nr, "D").enc.iface.join() === "N2", "node protection, D: post-convergence path S-N2-R1-R2-R3-D, list <Node-SID(R2), Adj-SID(R2>R3)>: " + rl(row(nr, "D")));
check(row(nr, "R1").count === 0 && row(nr, "R1").enc.free && rl(row(nr, "R1")) === "" && row(nr, "R1").section === "5.1", "R1: the neighbour N2 is on the post-convergence path and in the Q-space: empty list (5.1)");
check(T.analyse(dn, dt, "S", "N1", { mode: "node" }).every(function (r) { return r.dest !== "N1"; }), "node protection: the router N1 itself is not a destination");
var lr = T.analyse(dn, dt, "S", "N1", { mode: "link" });
check(rl(row(lr, "D")) === "N:R1" && row(lr, "D").section === "5.2" && row(lr, "D").enc.path.join() === "S,N2,R1,N1,R3,D" && row(lr, "N1").count === 1, "link protection, D: the post-convergence path crosses N1 (only the link fails): one Node-SID(R1) (5.2)");
check(row(lr, "D").enc.iface.join() === "N2" && row(lr, "R3").pcCost === 6, "outgoing interface N2");
// MSD
var ms = T.analyse(dn, dt, "S", "N1", { mode: "node", msd: 1 });
check(row(ms, "D").status === "msd" && /MSD/.test(row(ms, "D").why) && row(ms, "R1").status === "ok", "MSD 1: D needs 2 segments");
check(T.linkState(T.coverage(dn, dt, { mode: "node", msd: 1 }), "S", "N1") === "partial" && T.linkState(T.coverage(dn, dt, { mode: "node", msd: 3 }), "S", "N1") === "full", "link state follows the MSD");
// spaces (RFC 9855 section 2.1)
var f = T.failure("S", "N1", "node"), sp = T.spaces(dn, dt, f, "D");
check(sp.P.join() === "N2,N3" && sp.ext.indexOf("R1") >= 0 && sp.ext.indexOf("R2") >= 0 && sp.Q.join() === "D,R3", "P(S) = {N2, N3} (R1 is reached through N1), extended P' also holds R1 and R2 (through N2), Q(D) = {D, R3}: " + JSON.stringify(sp));

// ---- a triangle: LFA-like, empty list
var tri = net("S-E:1, S-N:1, N-E:1"), tt = F.spfAll(tri), tr = T.analyse(tri, tt, "S", "E", { mode: "link" });
check(tr.length === 1 && tr[0].count === 0 && tr[0].enc.free && tr[0].enc.iface.join() === "N", "triangle: empty repair list through N");
// ring of 5 (RFC 7490 case): one segment, the PQ node D (remote LFA-like)
var ring = net("A-B:1, B-C:1, C-D:1, D-E:1, E-A:1"), rgt = F.spfAll(ring), ra = T.analyse(ring, rgt, "A", "B", { mode: "link" });
check(row(ra, "B").count === 1 && rl(row(ra, "B")) === "N:D" && row(ra, "B").section === "5.2" && row(ra, "B").enc.iface.join() === "E", "ring of 5: <Node-SID(D)>");
// ring of 6: the P-space of A and the Q-space of B do not meet: still protected (TI-LFA does not need a PQ node): Node-SID(E)? then Adj
var r6 = net("A-B:1, B-C:1, C-D:1, D-E:1, E-F:1, F-A:1"), t6 = F.spfAll(r6), a6 = T.analyse(r6, t6, "A", "B", { mode: "link" });
check(row(a6, "B").status === "ok" && row(a6, "B").enc.path.join() === "A,F,E,D,C,B" && row(a6, "B").count === 1 && rl(row(a6, "B")) === "N:D" && row(a6, "B").enc.iface.join() === "F", "ring of 6 (no remote LFA with the P-space of A alone): TI-LFA sends to F, which has the Node-SID(D) safe: " + rl(row(a6, "B")));
check(a6.every(function (r) { return r.status === "ok"; }), "every destination repaired");
// a bridge: no repair (the destination is cut off)
var br = net("A-B:1, B-C:1"), bt = F.spfAll(br), ba = T.analyse(br, bt, "A", "B", { mode: "link" });
check(ba.length === 2 && ba.every(function (r) { return r.status === "none" && /no path/.test(r.why); }) && T.linkState(T.coverage(br, bt, { mode: "link" }), "A", "B") === "none", "a bridge cannot be protected");
// ECMP: a ring of 4: A->C has two equal post... the other primary next hop is a free repair
var r4 = net("A-B:1, B-C:1, C-D:1, D-A:1"), t4 = F.spfAll(r4), a4 = T.analyse(r4, t4, "A", "B", { mode: "link" });
check(row(a4, "C").ecmp && row(a4, "C").count === 0 && row(a4, "C").enc.path.join() === "A,D,C", "ECMP destination: the other equal-cost path is the repair (empty list)");
check(row(a4, "B").status === "ok" && row(a4, "B").enc.path.join() === "A,D,C,B", "B protected along A-D-C-B");
// asymmetric costs: post-convergence path uses the directed costs
var as = net("A-B:1, B-C:1, C-D:1, A-D:1/5"), at = F.spfAll(as), aa = T.analyse(as, at, "A", "B", { mode: "link" });
check(row(aa, "B").pcCost === 3 && row(aa, "B").enc.path.join() === "A,D,C,B", "asymmetric: A->D costs 1 (D->A costs 5): post-convergence cost 3 from A to B");
var as2 = net("A-B:1, B-C:1, C-D:1, A-D:5/1"), at2 = F.spfAll(as2), aa2 = T.analyse(as2, at2, "A", "B", { mode: "link" });
check(row(aa2, "B").pcCost === 7 && row(aa2, "B").enc.path.join() === "A,D,C,B", "asymmetric: A->D costs 5: post-convergence cost 5+1+1 = 7");

// ---- random graphs: the repair lists are valid and minimal
var rnd = seeded(23), nrows = 0, bad = 0, nz = 0, n1 = 0, n2 = 0, n3 = 0, nadj = 0, nEcmp = 0, nNone = 0, nBrute = 0;
function allSegs(n) {   // every possible segment in the network
  var out = [];
  n.routers.forEach(function (x) { out.push({ type: "node", to: x }); });
  n.links.forEach(function (l) { out.push({ type: "adj", from: l.a, to: l.b }); out.push({ type: "adj", from: l.b, to: l.a }); });
  return out;
}
function bruteMin(n, t, f, d, want, maxLen) {   // the shortest valid repair list by exhaustive search (outgoing interface: any neighbour with no segment, or the first Node-SID)
  var segs = allSegs(n), nb = F.neighbours(n, f.s).filter(function (x) { return f.mode === "node" ? x !== f.e : !(x === f.e); });
  for (var len = 0; len <= maxLen; len++) {
    var found = false;
    (function gen(list) {
      if (found) return;
      if (list.length === len) {
        nb.forEach(function (x) { if (!found && T.walk(n, t, f, { free: true, path: [f.s, x], segs: list, q: null }, d, want).ok) found = true; });
        if (len > 0 && list[0].type === "node" && !found && T.walk(n, t, f, { free: false, path: [f.s], segs: list, q: null }, d, want).ok) found = true;
        return;
      }
      segs.forEach(function (sg) { gen(list.concat([sg])); });
    })([]);
    if (found) return len;
  }
  return maxLen + 1;
}
for (var it = 0; it < 250; it++) {
  var N = 4 + Math.floor(rnd() * 4), nm = "ABCDEFGH".slice(0, N).split(""), seen = {}, lk = [];
  function add(a, b) { var k = a < b ? a + b : b + a; if (a === b || seen[k]) return; seen[k] = 1; lk.push(a + "-" + b + ":" + (1 + Math.floor(rnd() * 4)) + (rnd() < 0.4 ? "/" + (1 + Math.floor(rnd() * 6)) : "")); }
  for (var i = 1; i < N; i++) add(nm[Math.floor(rnd() * i)], nm[i]);
  for (var e2 = 0; e2 < N + 1; e2++) add(nm[Math.floor(rnd() * N)], nm[Math.floor(rnd() * N)]);
  var g = net(lk.join(", ")), gt = F.spfAll(g);
  ["link", "node"].forEach(function (mode) {
    T.coverage(g, gt, { mode: mode }).forEach(function (cv) {
      var S = cv.s, E = cv.e, ff = T.failure(S, E, mode), tn = F.spfAll(T.newNet(g, ff));
      cv.rows.forEach(function (r) {
        nrows++;
        var d = r.dest;
        if (r.ecmp) nEcmp++;
        // the post-convergence cost is the distance in the network without the failure
        if (r.pcCost !== (tn[S].dist[d] === undefined ? Infinity : tn[S].dist[d])) { bad++; print("pcCost mismatch"); }
        if (r.enc === null) { nNone++; if (r.pcCost !== Infinity) { bad++; print("no list although d is reachable " + lk.join(",") + S + E + d + mode); } return; }
        var w = T.walk(g, gt, ff, r.enc, d, r.pcCost);
        if (!w.ok) { bad++; print("invalid repair " + mode + " " + lk.join(",") + " " + S + E + d + ": " + w.reason + " " + JSON.stringify(r.enc.segs)); return; }
        // the repair path costs exactly the post-convergence cost, never goes through the failure
        w.paths.forEach(function (p) { for (var h = 0; h + 1 < p.length; h++) if (T.edgeFails(ff, p[h], p[h + 1])) { bad++; print("path uses the failure"); } });
        if (r.count === 0) nz++; else if (r.count === 1) n1++; else if (r.count === 2) n2++; else n3++;
        if (r.enc.adjs) nadj++;
        if (r.enc.free && r.enc.iface.join() !== r.enc.path[1]) { bad++; print("iface"); }
        // minimality against an exhaustive search of all the segment lists up to the found size - 1 (skipped for long ones)
        if (r.count >= 1 && r.count <= 3 && nBrute < 400 && g.routers.length <= 6) {
          nBrute++;
          var bm = bruteMin(g, gt, ff, d, r.pcCost, r.count - 1);
          if (bm <= r.count - 1) { bad++; print("a shorter list exists (" + bm + " < " + r.count + ") " + mode + " " + lk.join(",") + " " + S + E + d + " " + JSON.stringify(r.enc.segs)); }
        }
      });
    });
  });
}
check(bad === 0 && nrows > 2500 && nz > 100 && n1 > 100 && n2 > 50 && n3 >= 1 && nadj > 5 && nEcmp > 50 && nBrute >= 200, "random graphs: " + nrows + " repairs (" + nz + " empty, " + n1 + " with 1 segment, " + n2 + " with 2, " + n3 + " with 3 or more; " + nadj + " use an Adj-SID; " + nEcmp + " ECMP; " + nNone + " cut off), " + nBrute + " minimality checks, " + bad + " problems");
print(fails ? "tilfa tests: FAILED (" + fails + ")" : "tilfa tests: ok");

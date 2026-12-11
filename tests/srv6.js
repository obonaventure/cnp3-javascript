// run: jsc tests/srv6.js  (from the repository root)
load("sphinx_protodemo/static/routing.js");
load("sphinx_protodemo/static/frr.js");
load("sphinx_protodemo/static/srv6.js");
var T = ProtoDemo.srv6, F = ProtoDemo.frr, fails = 0;
function check(c, m) { if (!c) { fails++; print("FAIL: " + m); } }
function mk(o) { var r = T.makeSim(o || {}); check(!r.errors.length, "makeSim: " + r.errors.join("; ")); return r.sim; }
function send(sim, src, dst, text, mode) { var p = T.parseSegments(sim, text); check(!p.errors.length, "segments " + text + ": " + p.errors.join(";")); return T.forward(sim, src, dst, p.segs, mode); }
function pstr(b) { return b.path.join(""); }
function paths(r) { return r.branches.map(pstr).sort().join(","); }
function kinds(b) { return b.hops.map(function (h) { return h.at + ":" + h.kind; }).join(" "); }

// ---- configuration and addresses
var s = mk();
check(s.routers.join("") === "ABCDEF" && s.idx.A === 1 && s.idx.F === 6 && s.mode === "insert", "defaults: node numbers 1..6, insertion");
check(T.locatorOf(3) === "fc00:0:3::" && T.endOf(3) === "fc00:0:3::1" && T.endxOf(3, 2) === "fc00:0:3::f2" && T.loopOf(3) === "2001:db8:3::1", "address plan");
check(s.adjFn.B.A === 1 && s.adjFn.B.C === 2 && s.adjFn.B.E === 3 && s.info["fc00:0:2::f3"].to === "E" && s.info["fc00:0:2::f3"].kind === "endx" && s.info["fc00:0:2::1"].kind === "end" && s.info["2001:db8:2::1"].router === "B", "End.X of B: f1 → A, f2 → C, f3 → E");
check(/same number/.test(T.makeSim({ sids: "A=2, B=2" }).errors.join()) && /unknown router/.test(T.makeSim({ sids: "Z=3" }).errors.join()) && /between 1 and 9999/.test(T.makeSim({ sids: "A=0" }).errors.join()) && T.makeSim({ sids: "A=7" }).sim.idx.A === 7 && T.makeSim({ mode: "encap" }).sim.mode === "encap", "node numbers and mode");
var ps = T.parseSegments(s, "C, C>F F");
check(ps.segs.length === 3 && ps.segs[1].type === "endx" && T.segsText(ps.segs) === "C C>F F" && T.sidOf(s, ps.segs[0]) === "fc00:0:3::1" && T.sidOf(s, ps.segs[1]) === "fc00:0:3::f2", "parse and SIDs");
check(T.parseSegments(s, "Z").errors.length === 1 && T.parseSegments(s, "A>C").errors.length === 1 && T.parseSegments(s, "A>").errors.length === 1 && T.parseSegments(s, "").segs.length === 0, "segment errors");
var lt = T.localSids(s, "B"), fb = T.fib(s, "A");
check(lt.length === 4 && lt[0].behavior === "End" && lt[1].behavior === "End.X" && fb.filter(function (r) { return r.local; }).length === 2 && fb.filter(function (r) { return r.router === "F" && r.kind === "locator"; })[0].nexts.join() === "B,D", "local SIDs and FIB (ECMP towards F)");

// ---- the SRH written by the source node
var pi = T.buildPacket(s, "A", "F", T.parseSegments(s, "C C>F").segs, "insert");
check(pi.srh.list.join() === "2001:db8:6::1,fc00:0:3::f2,fc00:0:3::1" && pi.srh.sl === 2 && pi.da === "fc00:0:3::1" && pi.sa === "2001:db8:1::1" && !pi.inner && T.overhead(pi) === 56, "insertion: Segment List[0] = destination, reverse order, SL = 2, DA = first segment, 56 bytes");
var pe = T.buildPacket(s, "A", "F", T.parseSegments(s, "C C>F").segs, "encap");
check(pe.srh.list.join() === "fc00:0:3::f2,fc00:0:3::1" && pe.srh.sl === 1 && pe.da === "fc00:0:3::1" && pe.inner.da === "2001:db8:6::1" && T.overhead(pe) === 40 + 8 + 32, "encapsulation: no destination in the list, SL = 1, inner packet, 80 bytes");
var pn = T.buildPacket(s, "A", "F", [], "insert"); check(pn.srh === null && pn.da === "2001:db8:6::1" && T.overhead(pn) === 0, "no segment: plain IPv6");

// ---- plain IPv6 and a single End segment (ECMP)
var r0 = send(s, "A", "F", "");
check(r0.branches.length === 3 && paths(r0) === "ABCF,ABEF,ADEF" && r0.branches.every(function (b) { return b.status === "delivered" && b.at === "F" && b.cost === 3; }) && Math.abs(r0.delivered - 1) < 1e-9, "plain IPv6 A → F: three equal-cost paths");
var h0 = r0.branches.filter(function (b) { return pstr(b) === "ADEF"; })[0];
check(kinds(h0) === "A:source D:transit E:transit F:deliver" && h0.hops[0].out.hl === 64 && h0.hops[1].out.hl === 63 && h0.hops[2].out.hl === 62 && /ECMP: 2 equal-cost/.test(h0.hops[0].ops.join()), "hop limit: not decremented by the source, then 63, 62");
var r1 = send(s, "A", "F", "C");   // End of C then the destination F
check(paths(r1) === "ABCF" && r1.branches.length === 1 && kinds(r1.branches[0]) === "A:source B:transit C:end F:deliver", "[C]: A-B-C (shortest path to C), then C-F");
var c1 = r1.branches[0].hops[2];
check(c1.in.srh.sl === 1 && c1.out.srh.sl === 0 && c1.out.da === "2001:db8:6::1" && /SL := 1 - 1 = 0, DA := Segment List\[0\] = 2001:db8:6::1/.test(c1.ops.join()), "End at C: SL 1 → 0, DA = the destination");
var b1 = r1.branches[0].hops[1];
check(b1.kind === "transit" && b1.in.srh.sl === 1 && b1.out.srh.sl === 1 && b1.out.da === "fc00:0:3::1" && /SRH \(if any\) is ignored/.test(b1.ops.join()), "B is a transit router: it ignores the SRH");

// ---- End.X: steering
var r2 = send(s, "A", "F", "C C>F");
check(paths(r2) === "ABCF" && r2.branches.length === 1 && kinds(r2.branches[0]) === "A:source B:transit C:endx F:deliver", "[C, C>F]: A-B-C then the End.X of C towards F");
var x2 = r2.branches[0].hops[2];
check(x2.to === "F" && /End.X: send the packet on the adjacency C→F \(no FIB lookup\)/.test(x2.ops.join()) && x2.out.srh.sl === 0, "End.X: sent on the adjacency");
check(/the new DA is also local to C/.test(x2.ops.join()), "End then End.X at the same router: the processing continues");
// force a path that is not the shortest: A-D-E-B-C-F
var r3 = send(s, "A", "F", "D>E E>B B>C C>F");
check(paths(r3) === "ADEBCF" && r3.branches.length === 1 && r3.branches[0].cost === 5 && T.dist(s, "A", "F") === 3 && r3.branches[0].status === "delivered", "End.X segments only: A-D-E-B-C-F (5) while the IGP distance is 3");
check(r3.branches[0].hops[0].kind === "source" && r3.branches[0].hops[0].to === "D", "the first segment is routed by the source: D>E is the End.X of D, reached through the FIB");
// any SID can follow any other (unlike MPLS labels): [E, B>C]
var r4 = send(s, "A", "F", "E B>C");
check(paths(r4) === "ABEBCF,ADEBCF" && r4.branches.every(function (b) { return b.status === "delivered"; }), "[E, B>C]: ECMP to E (two paths), then back to B (the End.X of B towards C), then C-F: " + paths(r4));
// a segment list that starts with a local SID
var r5 = send(s, "A", "F", "A>B B>C C>F");
check(paths(r5) === "ABCF" && r5.branches[0].hops[0].kind === "endx" && /DA fc00:0:1::f1 is a local SID/.test(r5.branches[0].hops[0].ops.join()), "the first segment is a local End.X: processed by the source node itself");
var r6 = send(s, "A", "F", "A"); check(r6.branches.length === 3 && r6.branches.every(function (b) { return b.status === "delivered"; }) && /local SID/.test(r6.branches[0].hops[0].ops.join()), "End of the source itself, then ECMP to F");
// the destination is the router of the last segment
var r7 = send(s, "A", "C", "C"); check(paths(r7) === "ABC" && r7.branches[0].status === "delivered" && r7.branches[0].hops[r7.branches[0].hops.length - 1].kind === "deliver", "[C] then the destination C itself: End at C, SL 0, DA = address of C: delivered");

// ---- encapsulation
var e1 = send(s, "A", "F", "C C>F", "encap");
check(paths(e1) === "ABCF" && e1.branches[0].status === "delivered", "encapsulation: same path");
var ek = e1.branches[0].hops;
check(ek[2].kind === "endx" || ek[2].kind === "decap" || /decapsulation/.test(ek[2].ops.join()), "the endpoint of the last segment decapsulates");
check(ek.some(function (h) { return h.kind === "decap" && h.out.srh === null && h.out.da === "2001:db8:6::1" && /outer IPv6 header and the SRH are removed/.test(h.ops.join()); }), "decapsulation: the inner packet continues towards F");
check(ek[1].in.inner && ek[1].in.inner.da === "2001:db8:6::1" && ek[1].in.srh.sl === 1, "in the core the inner packet is untouched and SL = 1");
var e2 = send(s, "A", "F", "D>E E>F", "encap");
check(paths(e2) === "ADEF" && e2.branches[0].status === "delivered", "encapsulation with End.X segments");
check(send(s, "A", "F", "", "encap").branches.length === 3, "encapsulation without segment: plain IPv6");

// ---- asymmetric costs and failures of the model: unreachable
var sa = mk({ links: "A-B:1/9, B-C:1, A-C:3/1" });
var ra = send(sa, "A", "C", ""); check(paths(ra) === "ABC" && ra.branches[0].cost === 2, "asymmetric costs: A → C by B");
var rb = send(sa, "C", "A", ""); check(paths(rb) === "CA" && rb.branches[0].cost === 1, "asymmetric costs: C → A directly");
var sd = mk({ links: "A-B:1, C-D:1" }) ; // disconnected network
var rd = send(sd, "A", "D", ""); check(rd.branches.length === 1 && rd.branches[0].status === "dropped" && /no route/.test(rd.branches[0].why), "no route: dropped");

// ---- random networks: the packet follows the shortest paths between the segments
var seed = 99; function rnd(n) { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; }
for (var k = 0; k < 300; k++) {
  var n = 3 + rnd(6), L = [], i;
  for (i = 2; i <= n; i++) L.push("R" + i + "-R" + (1 + rnd(i - 1)) + ":" + (1 + rnd(4)) + (rnd(2) ? "/" + (1 + rnd(4)) : ""));
  for (i = 0; i < n; i++) { var a = 1 + rnd(n), b = 1 + rnd(n); if (a !== b && L.join().indexOf("R" + a + "-R" + b + ":") < 0 && L.join().indexOf("R" + b + "-R" + a + ":") < 0) L.push("R" + a + "-R" + b + ":" + (1 + rnd(4))); }
  var sm = mk({ links: L.join(", ") }), rt = sm.routers, src = rt[rnd(n)], dst = rt[rnd(n)], segs = [], m = rnd(4);
  for (i = 0; i < m; i++) {
    if (rnd(3) === 0) { var x = rt[rnd(n)], nb = Object.keys(sm.adjFn[x]); segs.push(x + ">" + nb[rnd(nb.length)]); } else segs.push(rt[rnd(n)]);
  }
  ["insert", "encap"].forEach(function (mode) {
    var res = send(sm, src, dst, segs.join(" "), mode), via = [src], ps2 = T.parseSegments(sm, segs.join(" ")).segs, want = 0;
    // the expected waypoints: End: the router; End.X: the router then its neighbour; finally the destination
    ps2.forEach(function (sg) { via.push(sg.type === "end" ? sg.to : sg.from); if (sg.type === "endx") via.push(sg.to); });
    via.push(dst);
    // exact expectation: travel by shortest paths to the router of each SID; an End.X then costs the link itself
    want = 0; var cur = src;
    ps2.forEach(function (sg) {
      var rr = sg.type === "end" ? sg.to : sg.from;
      want += T.dist(sm, cur, rr); cur = rr;
      if (sg.type === "endx") { want += F.cost(sm.net, sg.from, sg.to); cur = sg.to; }
    });
    want += T.dist(sm, cur, dst);
    check(Math.abs(res.delivered - 1) < 1e-9 && res.branches.every(function (bb) { return bb.status === "delivered" && bb.at === dst && bb.cost === want; }), "random " + k + " " + mode + ": delivered at " + dst + " with cost " + want + " (" + L.join(",") + " / " + src + ">" + segs.join(" ") + ">" + dst + ") got " + res.branches.map(function (bb) { return bb.status + bb.cost + pstr(bb); }).join("|"));
    var tot = 0; res.branches.forEach(function (bb) { tot += bb.prob; }); check(Math.abs(tot - 1) < 1e-9, "random " + k + ": the probabilities add up to 1");
  });
}
print(fails ? "srv6 tests: " + fails + " FAILED" : "srv6 tests: ok");

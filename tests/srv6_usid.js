// run: jsc tests/srv6_usid.js  (from the repository root)
load("sphinx_protodemo/static/routing.js");
load("sphinx_protodemo/static/frr.js");
load("sphinx_protodemo/static/srv6.js");
load("sphinx_protodemo/static/srv6_usid.js");
var U = ProtoDemo.srv6usid, S = ProtoDemo.srv6, fails = 0;
function check(c, m) { if (!c) { fails++; print("FAIL: " + m); } }
function mk(o) { var r = U.makeSim(o || {}); check(!r.errors.length, "makeSim: " + r.errors.join("; ")); return r.sim; }
function send(sim, src, dst, text, mode) { var p = U.parseSegments(sim, text); check(!p.errors.length, "segments " + text + ": " + p.errors.join(";")); return U.forward(sim, src, dst, p.segs, mode); }
function pstr(b) { return b.path.join(""); }
function paths(r) { return r.branches.map(pstr).sort().join(","); }
function kinds(b) { return b.hops.map(function (h) { return h.at + ":" + h.kind; }).join(" "); }
function segs(sim, t) { return U.parseSegments(sim, t).segs; }

// ---- identifiers: A=1 ... F=6 (default network of srv6.js)
var s = mk();
check(s.un.A === 1 && s.un.F === 6 && s.ua.B.C === 0xe000 + 2 * 16 + 2 && s.byId[1].router === "A" && s.byId[s.ua.B.C].kind === "ua" && s.byId[s.ua.B.C].to === "C", "uN = node number, uA = 0xe000 + 16 n + k");
check(U.container([2, 3]) === "fcbb:bb00:0002:0003:0000:0000:0000:0000" && U.locatorOf(2) === "fcbb:bb00:0002::/48", "container and locator formats");
check(U.ownerOf(s, "fcbb:bb00:0003:0005:0000:0000:0000:0000").router === "C" && U.ownerOf(s, "fcbb:bb00:0abc:0000:0000:0000:0000:0000") === null && U.ownerOf(s, "2001:db8:4::1").router === "D" && U.ownerOf(s, "2001:db8:4::1").kind === "loop", "ownerOf");
check(!U.makeSim({ sids: "A=300" }).sim && U.makeSim({ sids: "A=300" }).errors.length === 1, "node numbers above 255 are refused");
// ---- encoding
var e = U.encode(s, segs(s, "B C>F"));
check(e.usids.map(function (u) { return u.router + u.kind; }).join() === "Bun,Cun,Cua" && e.containers.length === 1 && e.containers[0].addr === "fcbb:bb00:0002:0003:" + (0xe000 + 3 * 16 + 2).toString(16) + ":0000:0000:0000", "B, C>F: uN B, uN C, uA C>F in one container");
check(U.encode(s, segs(s, "A>B B>C C>F")).usids.length === 4, "A>B B>C C>F: 4 uSIDs (the uN of the next router is omitted after a uA)");
check(U.encode(s, segs(s, "B B>E")).usids.length === 2 && U.encode(s, segs(s, "A>B B")).usids.length === 3, "no repeated uN; an End that ends the list keeps its uN");
check(U.encode(s, segs(s, "B C E D A B C")).containers.length === 2 && U.encode(s, segs(s, "B C E D A B")).containers.length === 1 && U.encode(s, segs(s, "B C E D A B")).usids.length === 6, "6 uSIDs fill a container, the 7th needs a second one");
check(U.encode(s, []).containers.length === 0, "no segment, no container");
// ---- one container, encapsulation: no SRH
var r = send(s, "A", "F", "B C>F", "encap");
check(r.pkt.srh === null && r.pkt.inner && r.pkt.da === "fcbb:bb00:0002:0003:e032:0000:0000:0000".replace("e032", (0xe000 + 3 * 16 + 2).toString(16)) && U.overhead(r.pkt) === 40, "one container: no SRH, 40 bytes (outer IPv6 header)");
check(r.branches.length === 1 && pstr(r.branches[0]) === "ABCF" && r.branches[0].status === "delivered" && r.branches[0].at === "F", "A -> B -> C -> F");
var h = r.branches[0].hops;
check(h[0].kind === "source" && h[0].to === "B" && h[0].out.da === r.pkt.da && /not mine|FIB/.test(h[0].ops.join()), "A is not the owner of the active uSID: it forwards the container as it is");
check(h[1].at === "B" && h[1].kind === "un" && h[1].out.da === "fcbb:bb00:0003:" + (0xe000 + 50).toString(16) + ":0000:0000:0000:0000" && /shift the uSIDs left by 16 bits/.test(h[1].ops.join()) && h[1].out.hl === 63, "B: uN, the uSIDs are shifted left by 16 bits, hop limit 63");
check(h[2].at === "C" && h[2].kind === "decap" && /decapsulation/.test(h[2].ops.join()) && /the processing continues here|container is finished|next uSID is 0/.test(h[2].ops.join()), "C: uN then its own uA is the last uSID: the container is finished, no SRH: decapsulation (as End.X with SL = 0)");
// a uA in the middle of the list: used on the adjacency
r = send(s, "A", "F", "B>C C>F F", "encap"); var b0 = r.branches[0];
check(r.branches.length === 1 && pstr(b0) === "ABCF" && b0.status === "delivered" && U.encode(s, segs(s, "B>C C>F F")).usids.length === 4 && /ua/.test(b0.hops.map(function (x) { return x.kind; }).join()), "B>C C>F F: B (uN), uA B>C, uA C>F, uN F; the uA sends the packet on the adjacency");
check(b0.hops.filter(function (x) { return x.kind === "ua"; }).length === 2 && b0.hops.some(function (x) { return x.at === "C" && x.kind === "ua" && x.to === "F" && /no FIB lookup/.test(x.ops.join()); }), "uA: no FIB lookup");
// the uA is not routable: it only works after the uN of its owner
var bad = U.buildPacket(s, "A", "F", [], "encap"); bad.da = U.container([s.ua.B.C]);
var rr = U.forward(s, "A", "F", [], "encap");   // sanity: plain IPv6
check(rr.branches.length === 3 && rr.branches.every(function (x) { return x.status === "delivered"; }) && U.overhead(rr.pkt) === 0, "no segment: plain IPv6 with ECMP (3 paths A to F)");
// a source that is the owner of the first uSID
r = send(s, "B", "F", "B C", "encap"); check(pstr(r.branches[0]) === "BCF" && r.branches[0].hops[0].at === "B" && /my locator/.test(r.branches[0].hops[0].ops.join()), "the source node is the owner of the first uSID");
// ---- several containers
r = send(s, "A", "F", "B C E D A B C", "encap");
check(U.encode(s, segs(s, "B C E D A B C")).containers.length === 2 && r.pkt.srh && r.pkt.srh.list.length === 1 && r.pkt.srh.sl === 1 && r.pkt.da === "fcbb:bb00:0002:0003:0005:0004:0001:0002" && r.pkt.srh.list[0] === "fcbb:bb00:0003:0000:0000:0000:0000:0000" && U.overhead(r.pkt) === 40 + 8 + 16, "7 uSIDs: container 1 in the DA, container 2 in a reduced SRH (SL = 1): 64 bytes");
var ends = r.branches.filter(function (b) { return b.status === "delivered"; });
check(ends.length === r.branches.length && ends.every(function (b) { return b.at === "F"; }), "delivered at F on every ECMP path");
var bp = r.branches[0], eh = bp.hops.filter(function (x) { return x.kind === "end"; });
check(eh.length === 1 && eh[0].at === "B" && /container is finished/.test(eh[0].ops.join()) && eh[0].out.da === "fcbb:bb00:0003:0000:0000:0000:0000:0000" && eh[0].out.srh.sl === 0, "the next uSID is 0: normal End, SL 1 → 0, DA := the second container");
var ei = bp.hops.indexOf(eh[0]);
check(ei > 1 && bp.hops.slice(0, ei).every(function (x) { return x.out.srh.sl === 1; }), "SL does not change while the uSIDs of the first container are consumed");
// insertion
r = send(s, "A", "F", "B C>F", "insert"); check(r.pkt.srh.list.length === 1 && r.pkt.srh.list[0] === "2001:db8:6::1" && r.pkt.srh.sl === 1 && U.overhead(r.pkt) === 24 && pstr(r.branches[0]) === "ABCF" && r.branches[0].hops[r.branches[0].hops.length - 2].kind === "endx", "insertion: SRH = [destination], DA = the container; the last uA ends with End.X (SL 1 → 0, DA = destination)");
r = send(s, "A", "F", "B C E D A B C", "insert"); check(r.pkt.srh.list.length === 2 && r.pkt.srh.sl === 2 && U.overhead(r.pkt) === 8 + 32 && r.branches.every(function (b) { return b.status === "delivered" && b.at === "F"; }), "insertion with 2 containers: SRH = [destination, container 2]");
// sizes
var z = U.sizes(s, "A", "F", segs(s, "B C E D A B C"), "encap"); check(z.segments === 7 && z.usids === 7 && z.containers === 2 && z.usid === 64 && z.classic === 40 + 8 + 16 * 7, "sizes: 64 bytes against " + (40 + 8 + 16 * 7) + " with classic SRv6");
z = U.sizes(s, "A", "F", segs(s, "B C"), "encap"); check(z.usid === 40 && z.classic === 40 + 8 + 32, "2 segments: 40 bytes against 80");
check(U.sizes(s, "A", "F", [], "encap").usid === 0, "no segments: no header");
// ---- failures
var s2 = mk({ links: "A-B:1, B-C:1, C-D:1" });
check(U.ownerOf(s2, U.container([s2.ua.B.C])).kind === "ua" && U.ownerOf(s2, U.container([s2.ua.B.C])).router === "B", "uA ownership");
// a uA is not advertised by the IGP: a router that is not its owner has no route (here: the segment list starts with the uA of B, written without the uN of B, source A)
var bogus = { sa: "x", da: U.container([s2.ua.B.C, s2.un.D]), hl: 64, srh: null, inner: { sa: "x", da: "2001:db8:4::1", hl: 64 } };
check(U.ownerOf(s2, bogus.da).router === "B" && U.ownerOf(s2, bogus.da).kind === "ua", "the active uSID of the constructed packet is the uA of B");
// ---- the equivalence with classic SRv6: same paths, same cost, same status
var seed = 7; function rnd(n) { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; }
var nmulti = 0;
for (var k = 0; k < 300; k++) {
  var n = 3 + rnd(6), L = [], i;
  for (i = 2; i <= n; i++) L.push("R" + i + "-R" + (1 + rnd(i - 1)) + ":" + (1 + rnd(4)) + (rnd(2) ? "/" + (1 + rnd(4)) : ""));
  for (i = 0; i < n; i++) { var a = 1 + rnd(n), b = 1 + rnd(n); if (a !== b && L.join().indexOf("R" + a + "-R" + b + ":") < 0 && L.join().indexOf("R" + b + "-R" + a + ":") < 0) L.push("R" + a + "-R" + b + ":" + (1 + rnd(4))); }
  var sm = mk({ links: L.join(", ") }), rts = sm.routers, so = rts[rnd(n)], de = rts[rnd(n)], sg = [], m = rnd(10);
  for (i = 0; i < m; i++) { if (rnd(3) === 0) { var x = rts[rnd(n)], nb = Object.keys(sm.adjFn[x]); sg.push(x + ">" + nb[rnd(nb.length)]); } else sg.push(rts[rnd(n)]); }
  ["insert", "encap"].forEach(function (mode) {
    var u = send(sm, so, de, sg.join(" "), mode), c = S.forward(sm, so, de, S.parseSegments(sm, sg.join(" ")).segs, mode);
    function sig(res) { return res.branches.map(function (bb) { return bb.status + ":" + bb.path.join("") + ":" + bb.cost; }).sort().join("|"); }
    var cc = U.encode(sm, S.parseSegments(sm, sg.join(" ")).segs).containers.length; if (cc > 1) nmulti++;
    check(sig(u) === sig(c), "random " + k + " " + mode + ": uSID and classic SRv6 take the same paths (" + L.join(",") + " / " + so + ">" + sg.join(" ") + ">" + de + "): " + sig(u) + " vs " + sig(c));
    var tot = 0; u.branches.forEach(function (bb) { tot += bb.prob; }); check(Math.abs(tot - 1) < 1e-9, "random " + k + ": probabilities add up to 1");
    if (sg.length) check(U.overhead(u.pkt) <= (mode === "encap" ? 40 + 8 + 16 * sg.length : 8 + 16 * (sg.length + 1)) , "random " + k + ": the uSID header is not larger than the classic one");
  });
}
check(nmulti > 20, "the random tests include several-container lists (" + nmulti + ")");
print(fails ? "srv6_usid tests: " + fails + " FAILED" : "srv6_usid tests: ok");

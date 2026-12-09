// run: jsc tests/linkstate.js  (from the repository root)
load("sphinx_protodemo/static/routing.js");
var R = ProtoDemo.routing, fails = 0;
function check(c, m) { if (!c) { fails++; print("FAIL: " + m); } }
function seeded(a) { return function () { a |= 0; a = (a + 0x6D2B79F5) | 0; var t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function mk(links, o) { var n = R.parseTopology(links); check(!n.errors.length, "parse " + links); return R.makeLsSim(n, o); }
function dbText(s, r) { return Object.keys(s.db[r]).sort().map(function (o) { return o + "#" + s.db[r][o].seq + "@" + s.db[r][o].life; }).join(" "); }

// LSP content and empty databases
var s = mk(R.DEFAULT_LINKS);
check(R.lsLinksText(R.lspLinks(s.net, "B")) === "A:2 C:1 D:3", "LSP of B lists its links: " + R.lsLinksText(R.lspLinks(s.net, "B")));
check(s.net.routers.every(function (r) { return dbText(s, r) === ""; }) && R.lsStale(s).length === 0, "databases start empty, nothing stale before anybody originates");

// chain A-B-C-D: A originates; the LSP crosses the chain, its remaining lifetime shrinks by one per hop
var c = mk("A-B:1, B-C:2, C-D:3");
var m = R.lsOriginate(c, "A");
check(m.length === 1 && m[0].to === "B" && m[0].lsp.seq === 1 && m[0].lsp.life === 60 && dbText(c, "A") === "A#1@60", "A originates seq 1, sends to B");
var done = R.lsFlood(c, m);
check(done.length === 3 && done.map(function (d) { return d.res.action; }).join() === "new,new,new", "flooded along the chain: 3 deliveries, all new");
check(dbText(c, "B") === "A#1@59" && dbText(c, "C") === "A#1@58" && dbText(c, "D") === "A#1@57", "lifetime 60, 59, 58, 57 along the chain: " + dbText(c, "B") + " " + dbText(c, "C") + " " + dbText(c, "D"));
check(R.lsStale(c).length === 0 && c.sent === 3 && c.dup === 0, "everybody has A's LSP; 3 messages, no duplicate");
check(R.lsStale(c).length === 0 && R.lsLinksText(c.db.D.A.links) === "B:1", "the content travels unchanged");
// every router originates: each database complete
["B", "C", "D"].forEach(function (r) { R.lsFlood(c, R.lsOriginate(c, r)); });
check(R.lsStale(c).length === 0 && Object.keys(c.db.A).join("") === "ABCD" && Object.keys(c.db.D).length === 4, "all four LSPs everywhere");
// a new LSP of A replaces the old one: seq 2
R.lsFlood(c, R.lsOriginate(c, "A"));
check(c.own.A === 2 && ["A", "B", "C", "D"].every(function (r) { return c.db[r].A.seq === 2; }), "seq 2 replaces seq 1 everywhere");
var d3 = R.lsDeliver(c, { id: 0, from: "C", to: "B", lsp: { origin: "A", seq: 1, life: 60, links: [] } });
check(d3.action === "older" && c.db.B.A.seq === 2 && d3.forwarded.length === 0, "an older LSP is discarded");
var d4 = R.lsDeliver(c, { id: 0, from: "C", to: "B", lsp: { origin: "A", seq: 2, life: 5, links: [] } });
check(d4.action === "duplicate" && c.dup === 1 && c.db.B.A.life === 59 && d4.forwarded.length === 0, "same seq: duplicate, discarded and counted, stored copy kept");

// triangle: the flood does not go back to the sender, duplicates appear where the paths meet
var t = mk("A-B, B-C, A-C");
var tm = R.lsOriginate(t, "A");
check(tm.map(function (x) { return x.to; }).join("") === "BC", "A sends to B and C");
var td = R.lsFlood(t, tm);
// B gets it from A, forwards to C (not back to A); C got it from A, forwards to B; each then receives a duplicate
check(td.length === 4 && td.filter(function (d) { return d.res.action === "duplicate"; }).length === 2 && t.dup === 2 && t.sent === 4, "triangle: 4 messages, 2 duplicates: " + td.map(function (d) { return d.msg.from + d.msg.to + ":" + d.res.action; }).join(" "));
check(!td.some(function (d) { return d.msg.to === d.msg.lsp.origin && d.msg.from === d.msg.to; }) && td.every(function (d) { return d.res.forwarded.every(function (f) { return f.to !== d.msg.from; }); }), "never forwarded back to the sender");
// the stored copy is the one that arrived first (lifetime 59)
check(dbText(t, "B") === "A#1@59" && dbText(t, "C") === "A#1@59", "B and C store the copy that came directly: lifetime 59");

// a router with several neighbours floods to all but the sender (star)
var st = mk("H-A, H-B, H-C, H-D");
var sm = R.lsOriginate(st, "A"), sd = R.lsFlood(st, sm);
check(sd.length === 4 && st.sent === 4 && R.lsStale(st).length === 0, "star: A -> H -> B, C, D (4 messages)");

// overtaking: the old copy arrives later through the long path
var ov = mk("A-B:1, B-C:1");
var v1 = R.lsOriginate(ov, "A"); R.lsDeliver(ov, v1[0]);   // seq 1 at B, not yet forwarded
var v2 = R.lsOriginate(ov, "A"); var r2 = R.lsDeliver(ov, v2[0]);   // seq 2 at B
check(r2.action === "newer" && r2.old.seq === 1 && r2.forwarded.length === 1, "seq 2 replaces seq 1 (newer)");
var rc = R.lsDeliver(ov, r2.forwarded[0]);
var late = R.lsDeliver(ov, { id: 9, from: "B", to: "C", lsp: { origin: "A", seq: 1, life: 59, links: [] } });
check(rc.action === "new" && late.action === "older" && ov.db.C.A.seq === 2, "a late seq 1 reaching C after seq 2 is discarded");

// the lifetime counts down
var ag = mk("A-B, B-C", { lifetime: 20 });
R.lsFlood(ag, R.lsOriginate(ag, "A"));
var gone = R.lsAdvance(ag, 10);
check(gone.length === 0 && dbText(ag, "A") === "A#1@10" && dbText(ag, "B") === "A#1@9" && dbText(ag, "C") === "A#1@8", "ten seconds later: " + dbText(ag, "A") + " " + dbText(ag, "B") + " " + dbText(ag, "C"));
var gone2 = R.lsAdvance(ag, 8);
check(gone2.length === 1 && gone2[0].router === "C" && !ag.db.C.A && ag.db.B.A.life === 1 && ag.db.A.A.life === 2, "C's copy (lifetime 8 - 8 = 0) is removed first");
check(R.lsStale(ag).length === 1 && R.lsStale(ag)[0].router === "C" && R.lsStale(ag)[0].have === null, "C is missing A's LSP");
R.lsAdvance(ag, 5);
check(Object.keys(ag.db.A).length === 0 && Object.keys(ag.db.B).length === 0, "all copies are gone");
// a refresh (new seq, full lifetime) restores everything
R.lsFlood(ag, R.lsOriginate(ag, "A"));
check(ag.own.A === 2 && dbText(ag, "C") === "A#2@18" && R.lsStale(ag).length === 0, "a refresh gives seq 2 and the full lifetime again");
// too old on arrival
var old = mk("A-B", { lifetime: 5 });
var ex = R.lsDeliver(old, { id: 1, from: "A", to: "B", lsp: { origin: "A", seq: 1, life: 1, links: [] } });
check(ex.action === "expired" && !old.db.B.A, "an LSP that reaches a remaining lifetime of 0 while crossing a link is discarded");

// random connected graphs: when every router originates and everything is flooded, all databases are complete and identical in sequence numbers; message count bounded
var rnd = seeded(5), ok = 0;
for (var k = 0; k < 150; k++) {
  var N = 3 + Math.floor(rnd() * 6), nm = "ABCDEFGH".slice(0, N).split(""), seen = {}, lk = [];
  var add = function (a, b) { var key = a < b ? a + b : b + a; if (a !== b && !seen[key]) { seen[key] = 1; lk.push(a + "-" + b + ":" + (1 + Math.floor(rnd() * 5))); } };
  for (var i = 1; i < N; i++) add(nm[i], nm[Math.floor(rnd() * i)]);
  for (var e = Math.floor(rnd() * N); e > 0; e--) add(nm[Math.floor(rnd() * N)], nm[Math.floor(rnd() * N)]);
  var g = mk(lk.join(", ")), L = g.net.links.length;
  var order = nm.slice().sort(function () { return rnd() - 0.5; });
  order.forEach(function (r) { R.lsFlood(g, R.lsOriginate(g, r)); if (rnd() < 0.4) R.lsFlood(g, R.lsOriginate(g, r)); });
  var allSeq = nm.every(function (x) { return nm.every(function (o) { return g.db[x][o] && g.db[x][o].seq === g.own[o]; }); });
  // each LSP instance crosses each link at most once in each direction, and at least once: between L and 2L - (N - 1)... check the bound 2L
  var instances = nm.reduce(function (t2, o) { return t2 + g.own[o]; }, 0);
  if (allSeq && R.lsStale(g).length === 0 && g.sent <= 2 * L * instances && g.sent >= (N - 1) * instances) ok++;
  else check(false, "random graph " + lk.join(","));
}
check(ok === 150, "150 random graphs: complete databases, message count between (N-1) and 2L per LSP: " + ok);

// ---- routing tables: Dijkstra on the database
function rtText(x, r) { x = R.lsSpf(x, r); return Object.keys(x).sort().map(function (d) { return d + "=" + x[d].cost + "/" + x[d].next; }).join(" "); }
var dn = mk(R.DEFAULT_LINKS);
check(rtText(dn, "A") === "" && R.lsUpdateRoutes(dn).length === 0, "empty databases: no routes");
R.lsFlood(dn, R.lsOriginate(dn, "A"));
check(rtText(dn, "A") === "" && rtText(dn, "B") === "", "only A's LSP is known: no two-way link, no route (the neighbours' LSPs are missing)");
R.lsFlood(dn, R.lsOriginate(dn, "B"));
check(rtText(dn, "A") === "B=2/B" && rtText(dn, "C") === "" && rtText(dn, "F") === "", "A and B know each other: A reaches B; C (no own LSP) has no table");
R.lsFlood(dn, R.lsOriginate(dn, "C"));
check(rtText(dn, "A") === "B=2/B C=3/B" && rtText(dn, "B") === "A=2/A C=1/C", "with C: A-C goes through B (2+1 < 5)");
["D", "E", "F"].forEach(function (r) { R.lsFlood(dn, R.lsOriginate(dn, r)); });
var chg = R.lsUpdateRoutes(dn);
check(chg.length === 30 && R.lsWrongRoutes(dn).length === 0, "complete databases: 30 routes, all shortest: " + chg.length);
check(rtText(dn, "A") === "B=2/B C=3/B D=5/B E=5/B F=7/B" && rtText(dn, "F") === "A=7/E B=5/E C=4/E D=3/E E=2/E", "default network: A and F tables: " + rtText(dn, "A") + " | " + rtText(dn, "F"));
check(R.lsUpdateRoutes(dn).length === 0 && dn.rtChg.A.B !== true, "no change on a second run");
// a router that is missing from the databases is unreachable; an expired LSP removes routes
var ex2 = mk("A-B, B-C", { lifetime: 20 });
["A", "B", "C"].forEach(function (r) { R.lsFlood(ex2, R.lsOriginate(ex2, r)); }); R.lsUpdateRoutes(ex2);
check(rtText(ex2, "A") === "B=1/B C=2/B", "chain: A reaches C through B");
R.lsFlood(ex2, R.lsOriginate(ex2, "B")); R.lsFlood(ex2, R.lsOriginate(ex2, "A"));   // C does not refresh
R.lsAdvance(ex2, 19); R.lsFlood(ex2, R.lsOriginate(ex2, "B")); R.lsFlood(ex2, R.lsOriginate(ex2, "A"));
R.lsAdvance(ex2, 2);   // C's own LSP dies everywhere (lifetime 20)
var ch2 = R.lsUpdateRoutes(ex2);
check(rtText(ex2, "A") === "B=1/B" && ch2.some(function (c) { return c.router === "A" && c.dest === "C" && c.cost === null; }), "C's LSP expired: A loses its route to C: " + rtText(ex2, "A"));
// the two-way check: a router that lists a link the other end does not list
var tw = mk("A-B, B-C");
R.lsFlood(tw, R.lsOriginate(tw, "A")); R.lsFlood(tw, R.lsOriginate(tw, "B"));
check(rtText(tw, "B") === "A=1/A", "B-C is not used before C's LSP (B lists C, C is unknown)");
// the ignored links (two-way check)
var ig = R.lsIgnored(tw, "B");
check(ig.length === 1 && ig[0].from === "B" && ig[0].to === "C" && ig[0].reason === "missing" && R.lsIgnored(tw, "C").length === 0, "B ignores B-C: C's LSP is missing; C has no database");
var ow = mk("A-B"); R.lsFlood(ow, R.lsOriginate(ow, "A")); R.lsFlood(ow, R.lsOriginate(ow, "B"));
ow.db.A.B.links = [];   // a copy of B's LSP that does not list the link to A
var ig2 = R.lsIgnored(ow, "A");
check(ig2.length === 1 && ig2[0].from === "A" && ig2[0].to === "B" && ig2[0].reason === "oneway" && rtText(ow, "A") === "", "A lists B but B's LSP does not list A: ignored (oneway), no route: " + JSON.stringify(ig2));
check(R.lsIgnored(dn, "A").length === 0, "complete databases: nothing ignored");
// equal costs: the first hop with the smallest name
var eq = mk("S-X:1, S-Y:1, X-T:1, Y-T:1");
["S", "T", "X", "Y"].forEach(function (r) { R.lsFlood(eq, R.lsOriginate(eq, r)); });
check(R.lsSpf(eq, "S").T.next === "X" && R.lsSpf(eq, "T").S.next === "X" && R.lsSpf(eq, "S").T.cost === 2, "equal cost paths: the smallest first hop (X)");
// random graphs: with all LSPs flooded, every table is the shortest path table; next hops are neighbours and lead strictly closer
var rnd2 = seeded(77), okr = 0;
for (var q = 0; q < 150; q++) {
  var N2 = 3 + Math.floor(rnd2() * 6), nm2 = "ABCDEFGH".slice(0, N2).split(""), sn = {}, lk2 = [];
  var add2 = function (a, b) { var key = a < b ? a + b : b + a; if (a !== b && !sn[key]) { sn[key] = 1; lk2.push(a + "-" + b + ":" + (1 + Math.floor(rnd2() * 9))); } };
  for (var i2 = 1; i2 < N2; i2++) add2(nm2[i2], nm2[Math.floor(rnd2() * i2)]);
  for (var e2 = Math.floor(rnd2() * N2); e2 > 0; e2--) add2(nm2[Math.floor(rnd2() * N2)], nm2[Math.floor(rnd2() * N2)]);
  var g2 = mk(lk2.join(", "));
  nm2.forEach(function (r) { R.lsFlood(g2, R.lsOriginate(g2, r)); });
  R.lsUpdateRoutes(g2);
  var good = R.lsWrongRoutes(g2).length === 0 && nm2.every(function (r) {
    var t2 = R.lsSpf(g2, r), best = ProtoDemo.routing.shortest(g2.net);
    return Object.keys(t2).every(function (d) { var nx = t2[d].next; return R.neighbours(g2.net, r).indexOf(nx) >= 0 && R.linkCost(g2.net, r, nx) + (nx === d ? 0 : best[nx][d]) === t2[d].cost; });
  });
  if (good) okr++; else check(false, "random graph " + lk2.join(","));
}
check(okr === 150, "150 random graphs: routing tables from the LSDB are the shortest paths with valid next hops: " + okr);

// ---- connectivity with link state databases that are not synchronised
(function () {
  function nx(sim) { return function (x, d) { var e = sim.rt[x][d]; return e ? e.next : null; }; }
  var c = mk("A-B, B-C, C-D");
  var c0 = R.connectivity(c.net, nx(c));
  check(c0.counts.noroute === 12, "no LSP yet: no route at any source");
  // D never originates its LSP
  R.lsFlood(c, R.lsOriginate(c, "A")); R.lsFlood(c, R.lsOriginate(c, "B")); R.lsFlood(c, R.lsOriginate(c, "C"));
  R.lsUpdateRoutes(c);
  var c1 = R.connectivity(c.net, nx(c));
  check(c1.results.A.C.status === "ok" && c1.results.A.D.status === "noroute" && c1.results.D.A.status === "noroute", "D unknown: nobody has a route to D, D has none: " + JSON.stringify(c1.counts));
  // synchronised, then B loses part of its database
  var sm = mk("A-B, B-C, C-D");
  R.lsFlood(sm, R.lsOriginate(sm, "C")); R.lsFlood(sm, R.lsOriginate(sm, "D"));
  R.lsFlood(sm, R.lsOriginate(sm, "B")); R.lsFlood(sm, R.lsOriginate(sm, "A"));
  R.lsUpdateRoutes(sm);
  check(R.connectivity(sm.net, nx(sm)).counts.ok === 12, "all synchronised: 12 of 12");
  delete sm.db.B.D; delete sm.db.B.C; R.lsUpdateRoutes(sm);   // B loses part of its database: it can no longer route to C and D
  var c2 = R.connectivity(sm.net, nx(sm));
  check(c2.results.A.D.status === "blackhole" && c2.results.A.D.at === "B" && c2.results.A.D.path.join("") === "AB" && c2.results.B.D.status === "noroute", "A believes it can reach D through B, B has lost its routes: blackhole at B: " + JSON.stringify(c2.results.A.D));
})();
print(fails ? "linkstate tests: " + fails + " FAILED" : "linkstate tests: ok");

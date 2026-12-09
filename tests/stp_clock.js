// run: jsc tests/stp_clock.js  (from the repository root)
load("sphinx_protodemo/static/routing.js");
load("sphinx_protodemo/static/stp_clock.js");
var T = ProtoDemo.stpClock, fails = 0;
function check(c, m) { if (!c) { fails++; print("FAIL: " + m); } }
function mk(o) { var r = T.makeSim(o); check(!r.errors.length, "makeSim: " + r.errors.join("; ")); return r.sim; }
function states(sim, b) { return sim.bridges[b].ports.map(function (p) { return p.state; }).join(","); }
function txt(lines) { return lines.map(function (l) { return l.text; }).join(" | "); }

// ---- parsing
var tp = T.parseTopology("B1-B2:19, B2-B3:4/100, B1-B2", "");
check(!tp.errors.length && tp.links.length === 3 && tp.links[1].c1 === 4 && tp.links[1].c2 === 100 && tp.links[2].c1 === 19 && tp.links[0].npar === 2 && tp.links[2].par === 1 && tp.bridges.join() === "B1,B2,B3", "parse: costs, asymmetric cost, parallel links");
check(T.parseTopology("B1-B1", "").errors.length === 1 && T.parseTopology("B1-B2:0", "").errors.length === 1 && T.parseTopology("B1_B2", "").errors.length === 1 && T.parseTopology("", "").errors.length === 1, "parse errors");
var bad = T.makeSim({ links: "B1-B2", priorities: "B1: 70000" }); check(/priority between 0 and 65535/.test(bad.errors.join()), "bad priority");
check(/Unknown bridge/.test(T.makeSim({ links: "B1-B2", priorities: "B9: 1" }).errors.join()), "unknown bridge");
check(/forward delay - 1/.test(T.makeSim({ links: "B1-B2", forwardDelay: 5, maxAge: 20 }).errors.join()) && /hello time/.test(T.makeSim({ links: "B1-B2", hello: 10, maxAge: 20 }).errors.join()), "802.1D timer constraints");

// ---- two bridges, step by step (the Linux behaviour)
var s = mk({ links: "B1-B2" });
check(states(s, "B1") === "listening" && states(s, "B2") === "listening" && s.bridges.B1.bridge_id === "8000.020000000001" && s.bridges.B1.ports[0].port_id === 0x8001 && s.bridges.B1.ports[0].name === "eth0", "at start: every port is listening, every bridge is its own root; ids 8000.02..01, port id 8001");
check(T.bpdusInFlight(s).length === 0 && T.nextEvent(s).t === 2 && T.nextEvent(s).kind === "hello", "the first event is the hello timer at t = 2 s");
var r = T.step(s);
check(s.t === 2 && /B1: hello timer/.test(txt(r.lines)) && /sends Config BPDU: root 8000\.020000000001 cost 0 bridge 8000\.020000000001 port 8001 age 0 max-age 20 hello 2 fd 15 flags none/.test(txt(r.lines)) && T.bpdusInFlight(s).length === 1, "t = 2: B1 sends a Config BPDU (age 0, max age 20, hello 2, forward delay 15)");
r = T.step(s); check(/B2: hello timer/.test(txt(r.lines)), "then the hello timer of B2");
r = T.step(s);   // B1's BPDU arrives at B2
check(/B2 eth0 receives Config BPDU: root 8000\.020000000001/.test(txt(r.lines)) && /supersedes the information of the port \(the root is better\)/.test(txt(r.lines)) && /root port eth0, root bridge 8000\.020000000001, root path cost 19/.test(txt(r.lines)), "B2 receives it: the root is better: root port eth0, cost 19");
check(s.bridges.B2.root_port === 1 && s.bridges.B2.root_path_cost === 19 && T.role(s.bridges.B2, s.bridges.B2.ports[0]) === "root" && /B2 becomes|root selection/.test(txt(r.lines)), "B2: root port 1");
check(/message age timer 20 s/.test(txt(r.lines)) && s.bridges.B2.ports[0].message_age_timer.exp === 22, "B2 records the information with the message age timer 20 s (it expires at t = 22)");
// B2 has a single port: it is its root port, so nothing is sent from it; B2's own BPDU (hello at t=2) reaches B1 and is inferior
r = T.step(s);
check(/B1 eth0 receives Config BPDU: root 8000\.020000000002/.test(txt(r.lines)) && /inferior|replies/.test(txt(r.lines)), "B1 receives the BPDU of B2 (sent before B2 knew the root): inferior, B1 replies: " + txt(r.lines));
T.runUntil(s, 14);
check(states(s, "B1") === "listening" && states(s, "B2") === "listening", "t = 14: still listening");
T.runUntil(s, 15);
check(states(s, "B1") === "learning" && states(s, "B2") === "learning", "t = 15: learning (forward delay 15 s)");
T.runUntil(s, 29); check(states(s, "B1") === "learning", "t = 29");
T.runUntil(s, 30);
check(states(s, "B1") === "forwarding" && states(s, "B2") === "forwarding", "t = 30: forwarding");
// topology change: B2's port goes forwarding and B2 is not designated for a port... B1 is designated: B1 detects a change as root
check(s.bridges.B1.topology_change === 1 && s.bridges.B1.topology_change_detected === 1, "B1 (the root) sets the topology change flag when its designated port reaches forwarding");
T.runUntil(s, 30 + 35 - 1); check(s.bridges.B1.topology_change === 1, "the TC flag stays 35 s (forward delay + max age)");
T.runUntil(s, 30 + 35 + 3); check(s.bridges.B1.topology_change === 0 && s.bridges.B2.topology_change === 0 && T.stable(s), "then it is cleared on both bridges");
check(/root port\t\t   1\t\t\tpath cost\t\t  19/.test(T.showStp(s, "B2")) && /state\t\t\tforwarding/.test(T.showStp(s, "B2")) && /^B2\n bridge id\t\t8000\.020000000002\n designated root\t8000\.020000000001/.test(T.showStp(s, "B2")), "showstp format");
print("--- showstp B2:\n" + T.showStp(s, "B2").replace(/\t/g, "    "));

// deliverInFlight: the BPDUs now, not the timers
var di = mk({ links: "B1-B2, B2-B3" }); T.step(di); T.step(di);
var dr = T.deliverInFlight(di);
check(T.bpdusInFlight(di).length === 0 && /receives Config BPDU/.test(txt(dr.lines)) && di.t === 2 && T.nextEvent(di).type === "timer", "deliverInFlight delivers the BPDUs and keeps the timers");

// ---- the triangle: one port must block, at t = ~2 s, and the TCNs
var tri = mk({ links: "B1-B2, B1-B3, B2-B3" });
T.runUntil(tri, 5);
var blocked = []; tri.order.forEach(function (n) { tri.bridges[n].ports.forEach(function (p) { if (p.state === "blocking") blocked.push(n + "/" + p.name); }); });
check(blocked.length === 1 && blocked[0] === "B3/eth1", "triangle: B3's port to B2 blocks (B2 has the lowest id among the non-roots): " + blocked.join());
T.runUntil(tri, 120); T.runStable(tri, 100);
check(T.stable(tri) && states(tri, "B1") === "forwarding,forwarding" && states(tri, "B2") === "forwarding,forwarding" && states(tri, "B3") === "forwarding,blocking", "triangle stable: " + states(tri, "B3"));
var ex = T.expected(tri);
check(ex.state["B3/2"] === "blocking" && ex.state["B3/1"] === "forwarding" && ex.rootPort.B3 === 1 && ex.cost.B3 === 19, "expected() agrees on the triangle");

// ---- the link failure: the root port fails, the blocked port takes over after the forward delay
T.setLinkUp(tri, 1, false);   // B1-B3
check(tri.bridges.B3.ports[0].state === "disabled" && tri.bridges.B3.root_port === 2 && tri.bridges.B3.ports[1].state === "listening" && tri.bridges.B3.root_path_cost === 38, "B1-B3 fails: B3's blocked port becomes the root port (cost 38) and starts listening at once");
check(/./.test(txt(tri.lines)), "log");
T.runUntil(tri, tri.t + 1);
check(tri.bridges.B3.ports[1].state === "listening", "state after one second: " + tri.bridges.B3.ports[1].state);
var t0 = tri.t; T.runUntil(tri, t0 + 40);
check(tri.bridges.B3.ports[1].state === "forwarding", "B3's new root port is forwarding after 2 × forward delay");
check(T.runStable(tri, 200).stable, "stable again");

// ---- the root fails: the others elect a new root (the old information ages out)
var rt = mk({ links: "B1-B2, B1-B3, B2-B3, B2-B4, B3-B4" });
T.runStable(rt, 300);
T.setLinkUp(rt, 0, false); T.setLinkUp(rt, 1, false);   // B1 is isolated
T.runStable(rt, 300);
var ex2 = T.expected(rt);
check(ex2.root.B3 === rt.bridges.B2.bridge_id && rt.bridges.B3.designated_root === rt.bridges.B2.bridge_id && rt.bridges.B4.designated_root === rt.bridges.B2.bridge_id && rt.bridges.B1.designated_root === rt.bridges.B1.bridge_id, "B1 isolated: B2 is the new root (the old information has aged out); B1 is alone");
// ---- priority
var pr = mk({ links: "B1-B2, B2-B3, B1-B3", priorities: "B3: 4096" });
T.runStable(pr, 300);
check(pr.bridges.B3.designated_root === pr.bridges.B3.bridge_id && T.isRoot(pr.bridges.B3) && pr.bridges.B1.designated_root === pr.bridges.B3.bridge_id, "priority 4096: B3 is the root");
T.setBridgePriority(pr, "B1", 0); T.runStable(pr, 300);
check(pr.bridges.B2.designated_root === pr.bridges.B1.bridge_id && T.isRoot(pr.bridges.B1) && !T.isRoot(pr.bridges.B3), "brctl setbridgeprio B1 0: B1 becomes the root");
// ---- path cost
var pc = mk({ links: "B1-B2, B2-B3, B1-B3" }); T.runStable(pc, 300);
check(pc.bridges.B3.root_port === 2, "B3's root port: eth1 (the link to B1 has cost 19)".replace("eth1", "port 2"));
T.setPathCost(pc, "B3", 2, 100); T.runStable(pc, 300);
check(pc.bridges.B3.root_port === 1 && pc.bridges.B3.root_path_cost === 38, "path cost 100 on the direct link: B3 prefers the path through B2 (38)");
// ---- parallel links: the port id decides
var pl = mk({ links: "B1-B2, B1-B2" }); T.runStable(pl, 300);
check(states(pl, "B2") === "forwarding,blocking" && pl.bridges.B2.root_port === 1, "parallel links: the lowest port id (of the designated port, then of the local port) wins: " + states(pl, "B2"));
T.setPortPriority(pl, "B1", 1, 200); T.runUntil(pl, pl.t + 150); T.runStable(pl, 300);
check(pl.bridges.B2.root_port === 2 && states(pl, "B2") === "blocking,forwarding", "brctl setportprio B1 eth0 200: the other link is used");

// ---- random networks and failures: the result is the one computed directly, and the invariants
var seed = 21; function rnd() { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; }
var problems = 0, runs = 0, ops = 0, transitions = 0;
var ALLOWED = { "disabled>blocking": 1, "blocking>listening": 1, "listening>learning": 1, "learning>forwarding": 1, "listening>blocking": 1, "learning>blocking": 1, "forwarding>blocking": 1, "blocking>disabled": 1, "disabled>listening": 1, "listening>disabled": 1, "learning>disabled": 1, "forwarding>disabled": 1 };
for (var it = 0; it < 120; it++) {
  var n = 3 + Math.floor(rnd() * 5), nm = [], lk = [], pri = [];
  for (var i = 1; i <= n; i++) nm.push("B" + i);
  for (i = 1; i < n; i++) lk.push(nm[Math.floor(rnd() * i)] + "-" + nm[i] + ":" + [4, 19, 19, 100][Math.floor(rnd() * 4)]);
  for (i = 0; i < n; i++) { var a = Math.floor(rnd() * n), b = Math.floor(rnd() * n); if (a !== b && rnd() < 0.7) lk.push(nm[a] + "-" + nm[b] + ":" + [4, 19, 19, 100][Math.floor(rnd() * 4)]); }
  nm.forEach(function (x) { if (rnd() < 0.3) pri.push(x + ": " + [0, 4096, 8192, 32768, 61440][Math.floor(rnd() * 5)]); });
  var r2 = T.makeSim({ links: lk.join(", "), priorities: pri.join("; ") });
  if (r2.errors.length) { problems++; print("config: " + r2.errors.join("|")); continue; }
  var sm = r2.sim; runs++;
  var lastT = {}; sm.order.forEach(function (x) { sm.bridges[x].ports.forEach(function (p) { lastT[x + "/" + p.no] = { s: p.state, t: 0, listenSince: 0 }; }); });
  function checkNow(tag) {
    var ex = T.expected(sm), ok = true;
    sm.order.forEach(function (x) {
      var br = sm.bridges[x];
      if (br.designated_root !== ex.root[x] || br.root_path_cost !== ex.cost[x] || br.root_port !== ex.rootPort[x]) { ok = false; print(tag + ": " + x + " root " + br.designated_root + "/" + ex.root[x] + " cost " + br.root_path_cost + "/" + ex.cost[x] + " rp " + br.root_port + "/" + ex.rootPort[x]); }
      br.ports.forEach(function (p) { if (p.state !== ex.state[x + "/" + p.no]) { ok = false; print(tag + ": " + x + " " + p.name + " " + p.state + " expected " + ex.state[x + "/" + p.no]); } });
    });
    // no loop: the forwarding links form a forest (union-find)
    var par = {}; function find(x) { while (par[x] !== x) { par[x] = par[par[x]]; x = par[x]; } return x; }
    sm.order.forEach(function (x) { par[x] = x; });
    sm.links.forEach(function (l) { var pa = sm.bridges[l.a].ports[l.pa - 1], pb = sm.bridges[l.b].ports[l.pb - 1]; if (pa.state === "forwarding" && pb.state === "forwarding") { var ra = find(l.a), rb = find(l.b); if (ra === rb) { ok = false; print(tag + ": a loop of forwarding ports through " + l.a + "-" + l.b); } else par[ra] = rb; } });
    return ok;
  }
  function watch() {   // transitions: allowed ones, and the forward delay respected
    sm.order.forEach(function (x) { sm.bridges[x].ports.forEach(function (p) {
      var key = x + "/" + p.no, prev = lastT[key] || { s: "disabled", t: 0 };
      if (prev.s !== p.state) {
        transitions++;
        if (!ALLOWED[prev.s + ">" + p.state]) { problems++; print("illegal transition " + prev.s + " > " + p.state + " at " + x); }
        if (p.state === "learning" && sm.t - prev.t < 15 && prev.s === "listening") { problems++; print("learning too early at " + x + " " + (sm.t - prev.t)); }
        lastT[key] = { s: p.state, t: sm.t, listenSince: prev.s === "blocking" && p.state === "listening" ? sm.t : (lastT[key] ? lastT[key].listenSince : 0) };
        if (p.state === "forwarding" && sm.t - (lastT[key].listenSince || 0) < 30) { problems++; print("forwarding before 2 × forward delay at " + x); }
      }
    }); });
  }
  function run(limit) { var e, end = sm.t + limit; while ((e = T.nextEvent(sm)) && e.t <= end) { T.step(sm); watch(); } if (sm.t < end) sm.t = end; }
  run(200);
  if (!checkNow("start #" + it + " " + lk.join(","))) problems++;
  for (var k = 0; k < 4; k++) {
    var kind = rnd(); ops++;
    if (kind < 0.55) { var li = Math.floor(rnd() * sm.links.length); T.setLinkUp(sm, li, !sm.links[li].up); }
    else if (kind < 0.8) { var bn = nm[Math.floor(rnd() * n)]; T.setBridgePriority(sm, bn, [0, 4096, 32768, 36864][Math.floor(rnd() * 4)]); }
    else { var bn2 = nm[Math.floor(rnd() * n)], br2 = sm.bridges[bn2]; T.setPathCost(sm, bn2, 1 + Math.floor(rnd() * br2.ports.length), [4, 19, 100][Math.floor(rnd() * 3)]); }
    watch(); run(250);
    if (!checkNow("op " + k + " #" + it + " " + lk.join(","))) { problems++; break; }
  }
}
check(problems === 0 && runs === 120, "random networks: " + runs + " networks, " + ops + " operations (link failure or repair, bridge priority, path cost), " + transitions + " port state transitions checked: " + problems + " problems");
print(fails ? "stp-clock tests: FAILED (" + fails + ")" : "stp-clock tests: ok");

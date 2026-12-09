// run: jsc tests/stp.js  (from the repository root)
load("sphinx_protodemo/static/routing.js");
load("sphinx_protodemo/static/stp.js");
var T = ProtoDemo.stp, fails = 0;
function check(c, m) { if (!c) { fails++; print("FAIL: " + m); } }
function mk(o) { var r = T.makeSim(o); check(!r.errors.length, "makeSim: " + r.errors.join("; ")); return r.sim; }
function states(sim, b) { return sim.bridges[b].ports.map(function (p) { return p.state; }).join(","); }
function txt(r) { return r.lines.map(function (l) { return l.text; }).join(" | "); }

// the protocol "period": the roots send their BPDU, everything is delivered, the information that was not refreshed expires (its neighbour stopped sending), the forward delay expires
function round(sim) {
  var mark = sim.rcv;
  sim.order.forEach(function (n) { if (T.isRoot(sim.bridges[n])) T.hello(sim, n); });
  T.deliverAll(sim);
  sim.order.forEach(function (n) { sim.bridges[n].ports.forEach(function (p) { if (p.msgAgePending && p.lastRecord <= mark && p.state !== "disabled") T.maxAgeExpire(sim, n, p.no); }); });
  T.deliverAll(sim);
  T.forwardDelayExpireAll(sim);
}
function matches(sim) {
  var ex = T.expected(sim), ok = true;
  sim.order.forEach(function (x) {
    var br = sim.bridges[x];
    if (br.designated_root !== ex.root[x] || br.root_path_cost !== ex.cost[x] || br.root_port !== ex.rootPort[x]) ok = false;
    br.ports.forEach(function (p) { if (p.state !== ex.state[x + "/" + p.no]) ok = false; });
  });
  return ok;
}
function converge(sim, max) { var k = 0; while (k < (max || 40) && !(matches(sim) && T.stable(sim))) { round(sim); k++; } return k; }

// ---- parsing
var tp = T.parseTopology("B1-B2:19, B2-B3:4/100, B1-B2", "");
check(!tp.errors.length && tp.links.length === 3 && tp.links[1].c1 === 4 && tp.links[1].c2 === 100 && tp.links[0].npar === 2 && tp.links[2].par === 1, "parse: costs, asymmetric cost, parallel links");
check(T.parseTopology("B1-B1", "").errors.length === 1 && T.parseTopology("B1-B2:0", "").errors.length === 1 && T.parseTopology("", "").errors.length === 1, "parse errors");
check(/priority between 0 and 65535/.test(T.makeSim({ links: "B1-B2", priorities: "B1: 70000" }).errors.join()) && /Unknown bridge/.test(T.makeSim({ links: "B1-B2", priorities: "B9: 1" }).errors.join()) && /forward delay - 1/.test(T.makeSim({ links: "B1-B2", forwardDelay: 5, maxAge: 20 }).errors.join()), "errors");

// ---- two bridges, by clicks (no timers: nothing happens by itself)
var s = mk({ links: "B1-B2" });
check(states(s, "B1") === "listening" && states(s, "B2") === "listening" && s.queue.length === 0 && s.bridges.B1.bridge_id === "8000.020000000001" && s.bridges.B1.ports[0].port_id === 0x8001, "start: listening ports, nothing in flight, nothing happens by itself");
check(T.deliver(s) === null && T.deliverAll(s).count === 0 && T.maxAgeExpire(s, "B1", 1) === null && T.forwardDelayExpire(s, "B1", 2) === null, "nothing to deliver, no stored information to expire");
var r = T.hello(s, "B1");
check(r.sent === 1 && s.queue.length === 1 && /B1: the hello timer expires/.test(txt(r)) && /sends Config BPDU: root 8000\.020000000001 cost 0 bridge 8000\.020000000001 port 8001 age 0 max-age 20 hello 2 fd 15 flags none/.test(txt(r)), "click B1: its designated port sends a Config BPDU (age 0, max age 20, hello 2, forward delay 15)");
T.hello(s, "B2");
r = T.deliver(s);   // B1's BPDU reaches B2
check(/B2 eth0 receives Config BPDU: root 8000\.020000000001/.test(txt(r)) && /supersedes the information of the port \(the root is better\)/.test(txt(r)) && /root port eth0, root bridge 8000\.020000000001, root path cost 19/.test(txt(r)) && s.bridges.B2.root_port === 1, "B2 receives it: root port eth0, cost 19");
check(s.bridges.B2.ports[0].msgAgePending && s.bridges.B2.ports[0].msgAge === 0, "B2 stored the information: message age timer pending");
r = T.deliver(s);   // B2's old BPDU (it claimed to be the root) reaches B1
check(/inferior/.test(txt(r)) && /replies/.test(txt(r)) && s.queue.length === 1, "B1 receives the BPDU B2 sent before knowing the root: inferior, B1 replies");
T.deliverAll(s);
check(s.queue.length === 0 && states(s, "B1") === "listening", "still listening: the forward delay has to expire");
r = T.forwardDelayExpire(s, "B1", 1);
check(states(s, "B1") === "learning" && /listening → learning/.test(txt(r)) && states(s, "B2") === "listening", "forward delay expires on B1 eth0 only: learning");
T.forwardDelayExpire(s, "B2", 1); r = T.forwardDelayExpire(s, "B1", 1);
check(states(s, "B1") === "forwarding" && states(s, "B2") === "learning" && /learning → forwarding/.test(txt(r)) && s.bridges.B1.topology_change === 1 && s.bridges.B1.tcTimerPending, "B1 forwarding: as a designated port of the root it sets the topology change flag");
check(T.forwardDelayExpire(s, "B1", 1) === null, "a forwarding port has no forward delay timer");
var all = T.forwardDelayExpireAll(s);
check(all.count === 1 && states(s, "B2") === "forwarding" && T.stable(s), "forward delay expires on all the ports: B2 forwarding; stable");
check(!s.bridges.B2.topology_change_detected, "B2 has no designated port: no topology change to report");
// the TC flag follows the BPDUs of the root, then the topology change timer is clicked
T.hello(s, "B1"); T.deliverAll(s);
check(s.bridges.B2.topology_change === 1 && /flags TC/.test(txt({ lines: s.lines.slice(-4) })), "the TC flag is in the BPDUs of the root: B2 copies it");
r = T.topologyChangeTimerExpire(s, "B1");
check(s.bridges.B1.topology_change === 0 && !s.bridges.B1.tcTimerPending && /TC flag is cleared/.test(txt(r)) && s.bridges.B2.topology_change === 1, "B1's topology change timer expires: cleared at B1 only");
T.hello(s, "B1"); T.deliverAll(s);
check(s.bridges.B2.topology_change === 0, "the next BPDU of the root clears the flag at B2");
check(/TC flag.*|no topology change timer/.test(txt(T.topologyChangeTimerExpire(s, "B2"))), "only the root has a topology change timer");
var st = T.showStp(s, "B2");
check(/^B2\n bridge id\t\t8000\.020000000002\n designated root\t8000\.020000000001/.test(st) && /root port\t\t   1\t\t\tpath cost\t\t  19/.test(st) && /state\t\t\tforwarding/.test(st) && /message age timer\t  20\.00/.test(st), "showstp format (timers frozen: the message age timer shows its full value)");

// ---- TCN: chain B1-B2-B3
var ch = mk({ links: "B1-B2, B2-B3" });
converge(ch);
check(matches(ch) && T.stable(ch) && states(ch, "B2") === "forwarding,forwarding", "chain converged");
check(ch.bridges.B2.topology_change_detected === 1 && ch.bridges.B2.topology_change_detected && !T.isRoot(ch.bridges.B2), "B2 detected a topology change (a designated port reached forwarding) but did not send anything by itself");
check(ch.queue.length === 0, "no TCN is sent automatically");
r = T.sendTcn(ch, "B1"); check(/root bridge: it has no root port/.test(txt(r)) && ch.queue.length === 0, "the root cannot send a TCN");
r = T.sendTcn(ch, "B2");
check(ch.queue.length === 1 && ch.queue[0].bpdu.type === "tcn" && ch.queue[0].to.bridge === "B1" && /TCN BPDU transmitted on the root port eth0/.test(txt(r)), "B2 transmits a TCN on its root port");
r = T.deliver(ch);
check(/TCN BPDU received on a designated port: it is acknowledged at once/.test(txt(r)) && ch.bridges.B1.topology_change === 1 && ch.queue.length === 1 && ch.queue[0].bpdu.type === "config" && ch.queue[0].bpdu.tca === 1 && ch.queue[0].bpdu.tc === 1, "B1 acknowledges at once: Config BPDU with TCA and TC");
r = T.deliver(ch);
check(ch.bridges.B2.topology_change_detected === 0 && /acknowledged/.test(txt(r)), "B2 receives the TCA on its root port: no more TCN to send");
// the TCN of B3? B3 detected nothing
check(ch.bridges.B3.topology_change_detected === 0, "B3 has nothing to report");
// a TCN received on a port that is not designated is ignored
var ch2 = mk({ links: "B1-B2, B1-B3, B2-B3" }); converge(ch2);
ch2.queue.push({ id: 99, from: { bridge: "B1", port: 1 }, to: { bridge: "B3", port: 2 }, bpdu: { type: "tcn", id: 99 }, link: 2 });
check(/not designated|ignored/.test(txt(T.deliver(ch2, 99))), "a TCN on a blocked port is ignored");

// ---- the triangle
var tri = mk({ links: "B1-B2, B1-B3, B2-B3" });
T.hello(tri, "B1"); T.hello(tri, "B2"); T.hello(tri, "B3"); T.deliverAll(tri);
var blocked = []; tri.order.forEach(function (n) { tri.bridges[n].ports.forEach(function (p) { if (p.state === "blocking") blocked.push(n + "/" + p.name); }); });
check(blocked.length === 1 && blocked[0] === "B3/eth1", "triangle: B3's port to B2 blocks as soon as the BPDUs are delivered (before any forward delay): " + blocked.join());
converge(tri);
check(matches(tri) && states(tri, "B3") === "forwarding,blocking" && T.role(tri.bridges.B3, tri.bridges.B3.ports[1]) === "alternate", "triangle stable");
// link failure of the root port of B3: the blocked port becomes the root port at once and starts listening; no BPDU is needed
r = T.setLinkUp(tri, 1, false);
check(tri.bridges.B3.root_port === 2 && tri.bridges.B3.ports[1].state === "listening" && tri.bridges.B3.root_path_cost === 38 && tri.bridges.B3.ports[0].state === "disabled", "B1-B3 fails: B3's blocked port is the root port (cost 38) and starts listening");
T.forwardDelayExpireAll(tri); T.forwardDelayExpireAll(tri);
check(tri.bridges.B3.ports[1].state === "forwarding", "two forward delays later: forwarding");
// in-flight BPDUs on a failed link are lost
T.hello(tri, "B1"); var q0 = tri.queue.length; r = T.setLinkUp(tri, 0, false);
check(r.lost >= 1 && tri.queue.every(function (e) { return e.link !== 0; }), "BPDUs in flight on the failed link are lost");
T.setLinkUp(tri, 0, true); T.setLinkUp(tri, 1, true); converge(tri); check(matches(tri), "links repaired: converged");

// ---- the root fails: nothing changes until the stored information expires
var rt = mk({ links: "B1-B2, B1-B3, B2-B3, B2-B4, B3-B4" });
converge(rt);
T.setLinkUp(rt, 0, false); T.setLinkUp(rt, 1, false);   // B1 is isolated
check(T.isRoot(rt.bridges.B2), "B1 isolated: B2 has no stored information left on its other ports: it becomes the root at once");
T.hello(rt, "B2"); T.deliverAll(rt);
check(rt.bridges.B3.designated_root === rt.bridges.B1.bridge_id && !matches(rt), "but B3 keeps the old information about B1 (stored on its port to B2): the BPDUs of B2 are worse, they do not supersede it until it expires");
check(T.maxAgeExpire(rt, "B3", 2) !== null && rt.bridges.B3.designated_root !== rt.bridges.B1.bridge_id, "the message age timer of that port expires: B3 accepts B2 as the root");
converge(rt);
check(matches(rt) && rt.bridges.B2.designated_root === rt.bridges.B2.bridge_id && rt.bridges.B4.designated_root === rt.bridges.B2.bridge_id && rt.bridges.B1.designated_root === rt.bridges.B1.bridge_id, "after the information expires: B2 is the new root, B1 is alone");
// a port without stored information cannot expire
check(T.maxAgeExpire(rt, "B1", 1) === null, "a disabled port has nothing to expire");

// ---- priority, path cost, parallel links
var pr = mk({ links: "B1-B2, B2-B3, B1-B3", priorities: "B3: 4096" }); converge(pr);
check(T.isRoot(pr.bridges.B3) && pr.bridges.B1.designated_root === pr.bridges.B3.bridge_id, "priority 4096: B3 is the root");
T.setBridgePriority(pr, "B1", 0); converge(pr);
check(T.isRoot(pr.bridges.B1) && !T.isRoot(pr.bridges.B3) && matches(pr), "brctl setbridgeprio B1 0: B1 becomes the root");
var pc = mk({ links: "B1-B2, B2-B3, B1-B3" }); converge(pc);
T.setPathCost(pc, "B3", 2, 100); converge(pc);
check(pc.bridges.B3.root_port === 1 && pc.bridges.B3.root_path_cost === 38 && matches(pc), "path cost 100 on the direct link: B3 uses the path through B2 (38)");
var pl = mk({ links: "B1-B2, B1-B2" }); converge(pl);
check(states(pl, "B2") === "forwarding,blocking" && pl.bridges.B2.root_port === 1, "parallel links: the lowest port id wins");
T.setPortPriority(pl, "B1", 1, 200);   // the new port id is not better: B2 ignores it until the old information expires
for (var i = 0; i < 6; i++) round(pl);
check(pl.bridges.B2.root_port === 2 && states(pl, "B2") === "blocking,forwarding" && matches(pl), "brctl setportprio B1 eth0 200: the other link is used");

// ---- random networks: after each operation and a few protocol periods the result is the computed one
var seed = 21; function rnd() { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; }
var problems = 0, runs = 0, ops = 0, transitions = 0;
var ALLOWED = { "disabled>listening": 1, "listening>learning": 1, "learning>forwarding": 1, "listening>blocking": 1, "learning>blocking": 1, "forwarding>blocking": 1, "blocking>listening": 1, "blocking>disabled": 1, "listening>disabled": 1, "learning>disabled": 1, "forwarding>disabled": 1, "disabled>blocking": 1 };
for (var it = 0; it < 120; it++) {
  var n = 3 + Math.floor(rnd() * 5), nm = [], lk = [], pri = [];
  for (i = 1; i <= n; i++) nm.push("B" + i);
  for (i = 1; i < n; i++) lk.push(nm[Math.floor(rnd() * i)] + "-" + nm[i] + ":" + [4, 19, 19, 100][Math.floor(rnd() * 4)]);
  for (i = 0; i < n; i++) { var a = Math.floor(rnd() * n), b = Math.floor(rnd() * n); if (a !== b && rnd() < 0.7) lk.push(nm[a] + "-" + nm[b] + ":" + [4, 19, 19, 100][Math.floor(rnd() * 4)]); }
  nm.forEach(function (x) { if (rnd() < 0.3) pri.push(x + ": " + [0, 4096, 8192, 32768, 61440][Math.floor(rnd() * 5)]); });
  var r2 = T.makeSim({ links: lk.join(", "), priorities: pri.join("; ") });
  if (r2.errors.length) { problems++; print("config: " + r2.errors.join("|")); continue; }
  var sm = r2.sim; runs++;
  var oplog = [];
  function snap() { sm.lines.forEach(function (l) { var m = /^(B\d+) (eth\d+): (\w+) → (\w+)/.exec(l.text); if (l.kind === "state" && m) { transitions++; if (!ALLOWED[m[3] + ">" + m[4]]) { problems++; print("illegal transition " + m[3] + " > " + m[4] + " at " + m[1]); } } }); sm.lines = []; }
  snap();
  function settle(tag) {
    var k = 0, good = 0;
    while (k < 60 && good < 3) { round(sm); snap(); good = (matches(sm) && T.stable(sm)) ? good + 1 : 0; k++; }
    var ok = good >= 3;
    if (!ok) {
      problems++; print(tag + " did not converge to the computed state: " + lk.join(",") + " prio " + pri.join(";") + " ops " + oplog.join("; "));
      var ex = T.expected(sm); sm.order.forEach(function (x) { var br = sm.bridges[x]; print("   " + x + " root " + br.designated_root + "/" + ex.root[x] + " cost " + br.root_path_cost + "/" + ex.cost[x] + " rp " + br.root_port + "/" + ex.rootPort[x] + " ports " + br.ports.map(function (p) { return p.state + "(" + ex.state[x + "/" + p.no] + ")" + (p.msgAgePending ? "*" : ""); }).join(" ")); });
      return false;
    }
    // no loop among the forwarding ports
    var par = {}; function find(x) { while (par[x] !== x) { par[x] = par[par[x]]; x = par[x]; } return x; }
    sm.order.forEach(function (x) { par[x] = x; });
    sm.links.forEach(function (l) { var pa = sm.bridges[l.a].ports[l.pa - 1], pb = sm.bridges[l.b].ports[l.pb - 1]; if (pa.state === "forwarding" && pb.state === "forwarding") { var ra = find(l.a), rb = find(l.b); if (ra === rb) { ok = false; problems++; print(tag + ": a loop of forwarding ports"); } else par[ra] = rb; } });
    return ok;
  }
  if (!settle("start #" + it)) continue;
  for (var k2 = 0; k2 < 4; k2++) {
    var kind = rnd(); ops++;
    if (kind < 0.55) { var li = Math.floor(rnd() * sm.links.length); oplog.push((sm.links[li].up ? "fail " : "repair ") + li); T.setLinkUp(sm, li, !sm.links[li].up); }
    else if (kind < 0.8) { var bq = nm[Math.floor(rnd() * n)], pq = [0, 4096, 32768, 36864][Math.floor(rnd() * 4)]; oplog.push("prio " + bq + " " + pq); T.setBridgePriority(sm, bq, pq); }
    else { var bn2 = nm[Math.floor(rnd() * n)], pno = 1 + Math.floor(rnd() * sm.bridges[bn2].ports.length), pcv = [4, 19, 100][Math.floor(rnd() * 3)]; oplog.push("cost " + bn2 + " " + pno + " " + pcv); T.setPathCost(sm, bn2, pno, pcv); }
    snap();
    if (!settle("op " + k2 + " #" + it)) break;
  }
}
check(problems === 0 && runs === 120, "random networks: " + runs + " networks, " + ops + " operations, " + transitions + " port state transitions: " + problems + " problems");
print(fails ? "stp tests: FAILED (" + fails + ")" : "stp tests: ok");

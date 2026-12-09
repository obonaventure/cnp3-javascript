// TCP connection release: FIN, FIN+ACK, ACK
var window = {}; var document;
load("sphinx_protodemo/static/abp.js");
var P = window.ProtoDemo, bad = 0;
function check(c, msg) { if (!c) { bad++; if (bad < 8) print("FAIL", msg); } }
var base = {delay: 100, interval: 30, lossData: 0, lossAck: 0, timeout: 1000, backoff: 2, retries: 5, fastrtx: 3, relative: 1, seed: 1,
            cmss: 4, smss: 1460, cwin: 12, swin: 65535, message: "Hello, TCP world!", close: 1, cdelay: 0, timewait: 3000};
function opts(o) { var r = {}; for (var k in base) r[k] = base[k]; for (var k in o) r[k] = o[k]; return r; }
function states(r, side) { return r.marks.filter(function (m) { return m.type == "state" && m.side == side; }).map(function (m) { return m.label; }); }

// FIN, FIN+ACK, ACK
var r = P.simulateTCP(opts({}));
var tail = r.tx.slice(-3);
tail.forEach(function (x) { print("#" + x.num, x.label); });
check(r.completed && r.tcp.released, "release completes");
check(tail[0].label === "Flags [F.], seq 18, ack 1, win 65535, length 0", "server FIN: " + tail[0].label);
check(tail[1].label === "Flags [F.], seq 1, ack 19, win 12, length 0", "client FIN+ACK: " + tail[1].label);
check(tail[2].label === "Flags [.], ack 2, win 65535, length 0", "final ACK: " + tail[2].label);
check(states(r, "R").slice(-3).join() === "FIN_WAIT_1,TIME_WAIT,CLOSED (TIME_WAIT over)", "server states " + states(r, "R").join());
check(states(r, "S").slice(-2).join() === "LAST_ACK,CLOSED", "client states " + states(r, "S").join());
check(r.tcp.serverState === "CLOSED" && r.tcp.clientState === "CLOSED", "both closed");

// client closes later: FIN, ACK, then FIN, ACK (four segments)
var c = P.simulateTCP(opts({cdelay: 500}));
var t4 = c.tx.slice(-4);
check(t4.map(function (x) { return x.label.replace(/, win.*/, ""); }).join(" | ") === "Flags [F.], seq 18, ack 1 | Flags [.], ack 19 | Flags [F.], seq 1, ack 19 | Flags [.], ack 2", "four segments: " + t4.map(function (x) { return x.label; }).join(" | "));
check(t4[2].t0 - t4[1].t0 === 500 && c.completed, "close() after 500 ms");
check(states(c, "R").slice(-4).join() === "FIN_WAIT_1,FIN_WAIT_2,TIME_WAIT,CLOSED (TIME_WAIT over)" && states(c, "S").slice(-3).join() === "CLOSE_WAIT,LAST_ACK,CLOSED", "states with separate ACK: " + states(c, "R").join() + " / " + states(c, "S").join());

// no release
var n = P.simulateTCP(opts({close: 0}));
check(n.completed && n.tx.filter(function (x) { return x.seg.flags.indexOf("F") >= 0; }).length === 0, "close off: no FIN");
// no data: handshake then release
var e = P.simulateTCP(opts({message: ""}));
check(e.completed && e.tx.length === 6, "no data: handshake + release = 6 segments, got " + e.tx.length);

// losses in the release phase (numbering: 13 segments before the FIN in the no-loss trace? find it)
var finNum = r.tx.filter(function (x) { return x.seg.flags == "F." && x.kind == "A"; })[0].num;
var l1 = P.simulateTCP(opts({dropSeg: [finNum]}));   // server FIN lost: retransmitted after RTO, doubled
var fins = l1.tx.filter(function (x) { return x.seg.flags == "F." && x.kind == "A"; });
check(l1.completed && fins.length === 2 && fins[1].t0 - fins[0].t0 === 1000, "FIN lost");
var l2 = P.simulateTCP(opts({dropSeg: [finNum + 1]}));   // FIN+ACK lost: the server's FIN timer retransmits, the client answers again
check(l2.completed && l2.tx.filter(function (x) { return x.seg.flags == "F."; }).length >= 4, "FIN+ACK lost");
var l3 = P.simulateTCP(opts({dropSeg: [finNum + 2]}));   // last ACK lost: client retransmits FIN+ACK, server in TIME_WAIT acknowledges again
check(l3.completed && l3.marks.some(function (m) { return /duplicate FIN, send ACK again/.test(m.label); }), "last ACK lost: TIME_WAIT re-acks");

// random losses: when everything completes both sides are closed; the string is complete
var done = 0, other = 0;
for (var seed = 0; seed < 400; seed++) for (var cd of [0, 300]) {
  var q = P.simulateTCP(opts({seed: seed, cdelay: cd, lossData: .25, lossAck: .25, retries: 6}));
  if (q.completed) { done++; check(q.tcp.clientState === "CLOSED" && (q.tcp.serverState === "CLOSED" || q.tcp.serverState === "TIME_WAIT"), "closed " + seed); }
  else other++;
  // a FIN+ACK is only sent by a client that has seen the FIN
  var firstFin = q.tx.filter(function (x) { return x.kind == "A" && x.seg.flags == "F."; })[0];
  q.tx.filter(function (x) { return x.kind == "D" && x.seg.flags == "F."; }).forEach(function (x) { check(firstFin && x.t0 >= firstFin.t1, "client FIN after server FIN " + seed); });
}
print("completed", done, "not completed", other);
print("TCP release bad", bad);

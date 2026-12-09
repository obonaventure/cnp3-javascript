// TCP handshake: tcpdump-style labels, state machine invariants
var window = {}; var document;
load("sphinx_protodemo/static/abp.js");
var P = window.ProtoDemo, bad = 0;
function check(c, msg) { if (!c) { bad++; if (bad < 6) print("FAIL", msg); } }

// no loss: 3 segments, client established after one RTT, server after 1.5 RTT
var r = P.simulateTCP({delay: 100, lossData: 0, lossAck: 0, timeout: 1000, retries: 3, relative: 1, seed: 1});
check(r.completed && r.tx.length === 3, "no-loss completes with 3 segments");
check(r.tcp.clientAt === 200 && r.tcp.serverAt === 300, "times " + r.tcp.clientAt + " " + r.tcp.serverAt);
r.tx.forEach(function (x) { print(x.label); });
check(/^Flags \[S\], seq \d+, win 65535, options \[mss 1460\], length 0$/.test(r.tx[0].label), "SYN format");
check(/^Flags \[S\.\], seq \d+, ack \d+, win 65535, options \[mss 1460\], length 0$/.test(r.tx[1].label), "SYN+ACK format");
check(r.tx[2].label === "Flags [.], ack 1, win 65535, length 0", "relative ACK: " + r.tx[2].label);
var a = P.simulateTCP({delay: 100, lossData: 0, lossAck: 0, timeout: 1000, retries: 3, relative: 0, seed: 1});
var sisn = /seq (\d+)/.exec(a.tx[1].label)[1];
check(a.tx[2].label === "Flags [.], ack " + (Number(sisn) + 1) + ", win 65535, length 0", "absolute ACK: " + a.tx[2].label);
check(/ack (\d+)/.exec(a.tx[1].label)[1] === String(Number(/seq (\d+)/.exec(a.tx[0].label)[1]) + 1), "SYN+ACK acks ISN+1");

// loss: when completed both ends are ESTABLISHED, retransmissions carry the same label, backoff doubles
var done = 0, failed = 0;
for (var seed = 0; seed < 500; seed++) {
  var q = P.simulateTCP({delay: 100, lossData: .4, lossAck: .4, timeout: 1000, retries: 3, relative: 1, seed: seed});
  if (q.completed) { done++; check(q.tcp.clientState === "ESTABLISHED" && q.tcp.serverState === "ESTABLISHED", "states " + seed); }
  else failed++;
  var syns = q.tx.filter(function (x) { return x.kind === "D" && x.seg.syn; });
  check(syns.every(function (x) { return x.label === syns[0].label; }), "SYN retransmissions identical " + seed);
  check(syns.length <= 4, "at most 1 + retries SYNs " + seed);
  for (var i = 1; i < syns.length; i++) check(syns[i].t0 - syns[i - 1].t0 === 1000 * Math.pow(2, i - 1), "backoff " + seed + " " + i);
  var synacks = q.tx.filter(function (x) { return x.kind === "A" && x.seg.syn; });
  check(synacks.length <= syns.length + 3, "SYN+ACKs answer SYNs or timers " + seed);
  if (q.completed) check(q.tx.some(function (x) { return x.kind === "D" && !x.seg.syn && !x.lost; }), "ACK delivered " + seed);
}
print("completed", done, "failed", failed);
// premature timer (RTO < RTT) still converges
var pr = P.simulateTCP({delay: 100, lossData: 0, lossAck: 0, timeout: 120, retries: 3, relative: 1, seed: 3});
check(pr.completed, "premature timer completes"); print("premature:", pr.tx.length, "segments,", pr.marks.map(function (m) { return m.label; }).join(" | "));
// give up
var g = P.simulateTCP({delay: 100, lossData: 1, lossAck: 0, timeout: 1000, retries: 2, relative: 1, seed: 1});
check(!g.completed && g.tcp.clientState === "CLOSED" && g.tcp.syns === 3, "gives up after 2 retransmissions");
// forced losses: segments 1 and 2 (both SYNs) lost, then the handshake completes with backoff 1000 + 2000 ms
var f = P.simulateTCP({delay: 100, lossData: 0, lossAck: 0, timeout: 1000, retries: 3, relative: 1, seed: 1, dropSeg: [1, 2]});
check(f.completed && f.tx[0].lost && f.tx[1].lost && !f.tx[2].lost && f.tx[2].t0 === 3000, "dropSeg 1,2");
check(f.tx.map(function (x) { return x.num; }).join() === "1,2,3,4,5", "numbering");
check(f.tx.filter(function (x) { return x.lost; }).length === 2, "only listed segments lost");
var f2 = P.simulateTCP({delay: 100, lossData: 0, lossAck: 0, timeout: 1000, retries: 3, relative: 1, seed: 1, dropSeg: [2]});
check(f2.completed && f2.tx[1].lost && f2.tx[2].num === 3 && f2.tx[2].t0 === 1000, "SYN+ACK lost: SYN retransmitted after the timer");
// window and MSS appear in the labels
var m = P.simulateTCP({delay: 100, lossData: 0, lossAck: 0, timeout: 1000, retries: 3, relative: 1, seed: 1, cmss: 4, smss: 8, cwin: 20, swin: 100});
check(/win 20, options \[mss 4\]/.test(m.tx[0].label) && /win 100, options \[mss 8\]/.test(m.tx[1].label) && m.tx[2].label === "Flags [.], ack 1, win 20, length 0", "win/mss labels " + m.tx.map(function(x){return x.label}).join(" | "));
check(m.tcp.segSize === 4, "the client MSS (not the smaller one) limits the server");
// backoff factor: SYNs at 0, 1000, 1000 + 3 x 1000
var b3 = P.simulateTCP({delay: 100, lossData: 0, lossAck: 0, timeout: 1000, backoff: 3, retries: 3, relative: 1, seed: 1, dropSeg: [1, 2]});
check(b3.tx[1].t0 === 1000 && b3.tx[2].t0 === 4000, "backoff 3: " + b3.tx.map(function (x) { return x.t0; }).join());
var b1 = P.simulateTCP({delay: 100, lossData: 0, lossAck: 0, timeout: 500, backoff: 1, retries: 3, relative: 1, seed: 1, dropSeg: [1, 2]});
check(b1.tx[1].t0 === 500 && b1.tx[2].t0 === 1000, "backoff 1 (constant timer)");
print("TCP bad", bad);

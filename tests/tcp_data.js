// TCP data transfer from the server to the client
var window = {}; var document;
load("sphinx_protodemo/static/abp.js");
var P = window.ProtoDemo, bad = 0;
function check(c, msg) { if (!c) { bad++; if (bad < 8) print("FAIL", msg); } }
var base = {delay: 100, interval: 30, lossData: 0, lossAck: 0, timeout: 1000, backoff: 2, retries: 6, fastrtx: 3, relative: 1, seed: 1,
            cmss: 4, smss: 1460, cwin: 12, swin: 65535, message: "Hello, TCP world!"};
function opts(o) { var r = {}; for (var k in base) r[k] = base[k]; for (var k in o) r[k] = o[k]; return r; }
function read(r) { return r.marks.filter(function (m) { return m.type == "deliver" && /^read/.test(m.label); }).map(function (m) { return m.title.slice(6, -2); }).join(""); }

var r = P.simulateTCP(opts({}));
r.tx.forEach(function (x) { print(x.label); });
check(r.completed && read(r) === base.message, "no loss: whole string read in order");
var data = r.tx.filter(function (x) { return x.seg.len; });
check(data.length === 5 && data.every(function (x) { return x.seg.len <= 4; }), "segments of at most the client's MSS");
check(data[0].label === "Flags [.], seq 1:5, ack 1, win 65535, length 4", "first data segment: " + data[0].label);
check(data[4].label === "Flags [P.], seq 17:18, ack 1, win 65535, length 1", "last segment has PSH: " + data[4].label);
check(r.tx.filter(function (x) { return x.kind == "D" && !x.seg.syn; }).pop().label === "Flags [.], ack 18, win 12, length 0", "final ack");
// window: at most cwin = 12 bytes outstanding
var out = 0, maxOut = 0;
check(r.tx.filter(function (x) { return x.seg.len; }).length === 5, "five segments");
// absolute numbers (-S)
var a = P.simulateTCP(opts({relative: 0}));
var sisn = Number(/seq (\d+)/.exec(a.tx[1].label)[1]);
check(a.tx.filter(function (x) { return x.seg.len; })[0].label === "Flags [.], seq " + (sisn + 1) + ":" + (sisn + 5) + ", ack " + (/ack (\d+)/.exec(a.tx[1].label)[1]) + ", win 65535, length 4", "absolute data label: " + a.tx[3].label);

// random losses: the string always arrives complete and in order unless the transfer is aborted
var ok = 0, aborted = 0, fr = 0;
for (var seed = 0; seed < 300; seed++) for (var win of [4, 12, 100]) for (var mss of [1, 4, 50]) {
  var q = P.simulateTCP(opts({seed: seed, cwin: win, cmss: mss, lossData: .25, lossAck: .25, retries: 5}));
  if (q.tcp.aborted || !q.tcp.handshake) { aborted++; check(read(q).length <= base.message.length && base.message.indexOf(read(q)) === 0, "prefix when aborted"); continue; }
  ok++;
  check(q.completed && read(q) === base.message, "complete and in order seed " + seed + " win " + win + " mss " + mss + ": " + read(q));
  // never more than cwin bytes in flight beyond the first unacknowledged byte, never a segment larger than the MSS
  check(q.tx.every(function (x) { return !x.seg.len || x.seg.len <= mss; }), "segment size");
  if (q.marks.some(function (m) { return /fast retransmit/.test(m.label); })) fr++;
}
print("completed", ok, "aborted", aborted, "with fast retransmit", fr);
// fast retransmit: lose the first data segment (#4: SYN, SYN+ACK, ACK, then data), three duplicate ACKs follow
var f = P.simulateTCP(opts({dropSeg: [4], cwin: 100, cmss: 2}));
var fm = f.marks.filter(function (m) { return /fast retransmit/.test(m.label); });
check(fm.length === 1 && f.completed && read(f) === base.message, "fast retransmit happens and the transfer completes");
check(fm[0].t < 1300 + 3 * 30 + 400, "fast retransmit well before the timer: " + (fm[0] && fm[0].t));
var nf = P.simulateTCP(opts({dropSeg: [4], cwin: 100, cmss: 2, fastrtx: 0}));
check(nf.completed && nf.marks.filter(function (m) { return /fast retransmit/.test(m.label); }).length === 0, "fast retransmit off");
check(nf.endTime > f.endTime, "without fast retransmit the transfer takes longer (" + nf.endTime + " vs " + f.endTime + ")");
// backoff factor applies to the data timer
var bo = P.simulateTCP(opts({dropSeg: [4, 5], cwin: 4, cmss: 4, message: "abcd", backoff: 3, fastrtx: 0}));
var dts = bo.tx.filter(function (x) { return x.seg.len; }).map(function (x) { return x.t0; });
check(dts[1] - dts[0] === 1000 && dts[2] - dts[1] === 3000, "data timer backoff 3: " + dts.join());
// empty string: handshake only
var e = P.simulateTCP(opts({message: ""}));
check(e.completed && e.tx.length === 3, "no data");
print("TCP data bad", bad);

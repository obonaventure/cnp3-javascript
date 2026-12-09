// GBN / SR: data.request and data.indication spell the message, in order, when the windows fit
var window = {}; var document;
load("sphinx_protodemo/static/abp.js");
var P = window.ProtoDemo, bad = 0, N = 0, msg = "selective";
function chars(marks, type, off) { return marks.filter(function (m) { return m.type == type; }).map(function (m) { return m.label.charAt(off); }).join(""); }
[["GBN", P.simulateGBN], ["SR", P.simulateSR]].forEach(function (pr) {
  for (var sw = 1; sw <= 5; sw++) for (var seed = 0; seed < 100; seed++) {
    var r = pr[1]({message: msg, packets: msg.length, delay: 100, interval: 20, sw: sw, rw: sw, bits: 4,
                   lossData: .3, lossAck: .3, timeout: 200 + sw * 20 + 20, seed: seed});
    var req = r.marks.filter(function (m) { return m.type == "request"; });
    var bufOk = req.every(function (m, i) { return m.buf.cells.map(function (c) { return c.n; }).join("") === msg.slice(i + 1); });
    var dataOk = r.tx.filter(function (x) { return x.kind == "D"; }).every(function (x) { return x.ch === msg[x.pkt]; });
    N++;
    if (!r.completed || chars(r.marks, "deliver", 17) !== msg || chars(r.marks, "request", 14) !== msg || !bufOk || !dataOk) {
      bad++; if (bad < 5) print("bad", pr[0], sw, seed, chars(r.marks, "deliver", 17), chars(r.marks, "request", 14));
    }
  }
});
print("windowed message runs", N, "bad", bad);

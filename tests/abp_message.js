var window = {}; var document;
load("sphinx_protodemo/static/abp.js");
var P = window.ProtoDemo, bad = 0;
for (var seed = 0; seed < 200; seed++) {
  var msg = "protocol"; 
  var r = P.simulateABP({message: msg, packets: 8, delay: 100, lossData: .4, lossAck: .4, timeout: 220, seed: seed});
  var ind = r.marks.filter(function (m) { return m.type == "deliver"; }).map(function (m) { return m.label.charAt(17); }).join("");
  var req = r.marks.filter(function (m) { return m.type == "request"; });
  var reqs = req.map(function (m) { return m.label.charAt(14); }).join("");
  var bufOk = req.every(function (m, i) { return m.buf.cells.map(function (c) { return c.n; }).join("") === msg.slice(i + 1); });
  var expOk = r.tx.filter(function (x) { return x.kind == "D" && !x.lost; }).every(function (x) { return x.exp === 0 || x.exp === 1; });
  if (!r.completed || ind !== msg || reqs !== msg || !bufOk || !expOk) { bad++; print("bad", seed, ind, reqs); }
}
print("message runs bad", bad);
print(JSON.stringify(P.simulateABP({packets: 3, delay: 100, lossData: 0, lossAck: 0, timeout: 220, seed: 1}).marks.map(function (m) { return m.label; })));

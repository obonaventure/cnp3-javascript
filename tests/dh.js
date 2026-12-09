// run: jsc tests/dh.js  (from the repository root)
load("sphinx_protodemo/static/dh.js");
var D = ProtoDemo.dh, fails = 0;
function check(c, m) { if (!c) { fails++; print("FAIL: " + m); } }
function base(o) {
  var p = { p: 23, g: 5, a: 6, b: 15, eve: "passive", e: 13, message: "Hello Bob" };
  for (var k in o) p[k] = o[k];
  return p;
}

// the classic example
var s = ProtoDemo.simulateDH(base());
check(!s.errors && s.A === 8 && s.B === 19 && s.keyA === 2 && s.keyB === 2, "p=23 g=5 a=6 b=15: A=8 B=19 key=2, got " + [s.A, s.B, s.keyA, s.keyB]);
check(s.generator && s.ord === 22 && s.powers.length === 22 && s.powers[0] === 5 && s.powers[21] === 1, "5 is a generator mod 23");
check(D.powmod(5, 6, 23) === 8 && D.powmod(2, 10, 1000) === 24 && D.powmod(7, 560, 561) === 1, "powmod");

// both sides always agree; Eve's brute force gives the same key
var n = 0, primes = [];
for (var i = 5; i < 200; i++) if (D.isPrime(i)) primes.push(i);
primes.forEach(function (P) {
  for (var g = 2; g <= P - 2; g += 3) {
    var a = 2 + (g * 7) % (P - 3), b = 2 + (g * 11 + 5) % (P - 3), r = ProtoDemo.simulateDH(base({ p: P, g: g, a: a, b: b }));
    n++;
    check(!r.errors && r.keyA === r.keyB, "agree p=" + P + " g=" + g);
    check(r.eveKey === r.keyA, "Eve finds the key p=" + P + " g=" + g + " a=" + a);
    check(r.A === D.powmod(g, a, P) && D.powmod(g, r.eve.x, P) === r.A && r.eve.x <= r.ord, "log is valid and within the order");
    check(r.bobReads === "Hello Bob" && r.eveReads === "Hello Bob", "message read by Bob and Eve");
  }
});
check(n > 300, "configurations tested: " + n);

// generator detection against the definition (order = p - 1)
var mism = 0;
primes.forEach(function (P) { for (var g = 2; g < P - 1; g++) if (D.isGenerator(g, P) !== (D.order(g, P) === P - 1)) mism++; });
check(mism === 0, "isGenerator agrees with the order: " + mism);
s = ProtoDemo.simulateDH(base({ p: 13, g: 3, a: 4, b: 7 }));   // 3 has order 3 modulo 13
check(!s.generator && s.ord === 3, "3 mod 13 is not a generator, order " + s.ord);

// man in the middle
s = ProtoDemo.simulateDH(base({ eve: "mitm" }));
check(!s.errors && s.E === D.powmod(5, 13, 23) && s.keyA === D.powmod(s.E, 6, 23) && s.keyB === D.powmod(s.E, 15, 23), "MITM keys use E");
check(s.eveKeyA === s.keyA && s.eveKeyB === s.keyB, "Eve shares a key with each");
check(s.eveReads === "Hello Bob" && s.bobReads === "Hello Bob", "Eve reads and relays; Bob reads the message");
check(!s.same, "Alice and Bob have different keys");
var differ = 0, tot = 0;
primes.slice(5).forEach(function (P) {
  var r = ProtoDemo.simulateDH(base({ p: P, g: 2, a: 3, b: 5, e: 7, eve: "mitm" }));
  tot++; check(r.eveKeyA === r.keyA && r.eveKeyB === r.keyB && r.eveReads === "Hello Bob" && r.bobReads === "Hello Bob", "MITM relay p=" + P);
  if (r.keyA !== r.keyB) differ++;
});
check(differ > tot / 2, "keys usually differ with MITM: " + differ + "/" + tot);

// toy cipher
check(D.caesar("Hello, Bob!", 3) === "Khoor, Ere!" && D.caesar(D.caesar("Zz Aa", 5), -5) === "Zz Aa", "caesar");
s = ProtoDemo.simulateDH(base({ message: "" }));
check(!s.errors && s.bobReads === "", "empty message");

// errors
["p: 22", "p: 4", "p: 1000003", "g: 1", "g: 22", "a: 1", "a: 22", "b: 0"].forEach(function (x) {
  var kv = x.split(": "), o = {}; o[kv[0]] = +kv[1];
  check(ProtoDemo.simulateDH(base(o)).errors, "rejected " + x);
});
check(ProtoDemo.simulateDH(base({ eve: "mitm", e: 1 })).errors, "Eve's secret checked in mitm mode only");
check(!ProtoDemo.simulateDH(base({ e: 1 })).errors, "Eve's secret ignored when passive");
// a large p still works (999983 is prime), Eve's search is bounded by p
s = ProtoDemo.simulateDH(base({ p: 999983, g: 5, a: 123456, b: 654321 }));
check(!s.errors && s.keyA === s.keyB && s.eveKey === s.keyA, "large p");
// rendering
[{}, { eve: "mitm" }, { message: "" }, { p: 13, g: 3, a: 4, b: 7 }, { p: 999983, g: 5, a: 4242 }, { message: "a<b>&c" }].forEach(function (o) {
  var h = ProtoDemo.renderDH(ProtoDemo.simulateDH(base(o)));
  check(h.indexOf("undefined") < 0 && h.indexOf("NaN") < 0 && h.indexOf("<svg") > 0 && h.indexOf("<b>&c") < 0, "render " + JSON.stringify(o));
});
print(fails ? "dh tests: " + fails + " FAILED" : "dh tests: ok");

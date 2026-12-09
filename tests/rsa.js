// run: jsc tests/rsa.js  (from the repository root)
load("sphinx_protodemo/static/rsa.js");
var R = ProtoDemo.rsa, fails = 0;
function check(c, m) { if (!c) { fails++; print("FAIL: " + m); } }
function base(o) {
  var p = { alice: "17, 23", bob: "29, 31", ealice: 0, ebob: 0, mode: "encrypt", format: "text", message: "Hi Bob!", tamper: 0 };
  for (var k in o) p[k] = o[k];
  return p;
}

// key generation, values worked out by hand
var A = R.keygen("Alice", "17, 23", 0), B = R.keygen("Bob", "29, 31", 0);
check(A.n === 391 && A.phi === 352 && A.e === 3 && A.d === 235, "Alice keys " + JSON.stringify([A.n, A.phi, A.e, A.d]));
check(B.n === 899 && B.phi === 840 && B.e === 11 && B.d === 611, "Bob keys " + JSON.stringify([B.n, B.phi, B.e, B.d]));
check(R.powmod(5, 117, 19) === 1 && R.powmod(7, 560, 561) === 1 && R.powmod(2, 10, 1000) === 24, "powmod");
check(R.keygen("x", "17, 17", 0).error && R.keygen("x", "15, 7", 0).error && R.keygen("x", "17", 0).error, "invalid primes rejected");
check(R.keygen("x", "17, 23", 4).error && /common factor/.test(R.keygen("x", "17, 23", 4).error), "e with a common factor rejected");
check(R.keygen("x", "17, 23", 5).d === 141 && (5 * 141) % 352 === 1, "chosen e = 5");
check(R.keygen("x", "3, 5", 0).e === 3, "smallest primes");
check(R.keygen("x", "2, 3", 0).error, "phi too small");
check(R.keygen("x", "3001, 3", 0).error, "prime too large");

// d is the inverse of e for many prime pairs, and decryption inverts encryption for every m < n
var primes = []; for (var i = 2; i < 120; i++) if (R.isPrime(i)) primes.push(i);
var pairs = 0;
for (var a = 0; a < primes.length; a += 3) for (var b = a + 1; b < primes.length; b += 4) {
  var k = R.keygen("k", primes[a] + "," + primes[b], 0);
  if (k.error) continue;
  pairs++;
  check((k.e * k.d) % k.phi === 1 && R.gcd(k.e, k.phi) === 1, "e*d = 1 mod phi for " + primes[a] + "," + primes[b]);
  for (var m = 0; m < k.n; m++) {
    if (R.powmod(R.powmod(m, k.e, k.n), k.d, k.n) !== m) { check(false, "decrypt(encrypt(" + m + ")) for n=" + k.n); break; }
    if (R.powmod(R.powmod(m, k.d, k.n), k.e, k.n) !== m) { check(false, "verify(sign(" + m + ")) for n=" + k.n); break; }
  }
}
check(pairs > 30, "enough prime pairs tested: " + pairs);

// encrypt: Bob recovers the text
var s = ProtoDemo.simulateRSA(base());
check(!s.errors && s.rows.every(function (r) { return r.back === r.m; }) && s.rows.length === 7, "encrypt round trip");
check(s.rows[0].c === R.powmod(72, B.e, B.n) && s.rows[0].wire === s.rows[0].c, "first ciphertext");
check(s.worked && s.worked.trace.length === (11).toString(2).length && s.worked.result === s.rows[0].c, "worked example");
s = ProtoDemo.simulateRSA(base({ tamper: 1 }));
check(s.rows[0].back !== s.rows[0].m && s.rows.slice(1).every(function (r) { return r.back === r.m; }), "tampered ciphertext gives a wrong first character only");

// sign: Bob verifies; tampering is detected on the first number only
s = ProtoDemo.simulateRSA(base({ mode: "sign" }));
check(s.rows.every(function (r) { return r.ok; }), "signatures verify");
check(s.rows[0].s === R.powmod(72, A.d, A.n), "signature = m^d mod n");
s = ProtoDemo.simulateRSA(base({ mode: "sign", tamper: 1 }));
check(!s.rows[0].ok && s.rows.slice(1).every(function (r) { return r.ok; }), "tampered message rejected");
// a signature made with the wrong key does not verify
var forged = R.powmod(72, B.d % A.n || 5, A.n);
check(R.powmod(forged, A.e, A.n) !== 72, "wrong private key does not verify");

// sign then encrypt
s = ProtoDemo.simulateRSA(base({ mode: "both" }));
check(!s.errors && s.rows.every(function (r) { return r.back === r.m; }), "sign+encrypt round trip");
s = ProtoDemo.simulateRSA(base({ mode: "both", alice: "29, 31", bob: "17, 23", message: "A" }));
check(s.errors && s.errors.length > 0, "n of Alice larger than n of Bob: error");
s = ProtoDemo.simulateRSA(base({ mode: "both", tamper: 1 }));
check(s.rows[0].back !== s.rows[0].m, "tampered sign+encrypt gives garbage");

// numbers format, limits, errors
s = ProtoDemo.simulateRSA(base({ format: "numbers", message: "65, 66, 67" }));
check(!s.errors && s.rows.length === 3 && s.rows[2].back === 67, "numbers format");
check(ProtoDemo.simulateRSA(base({ format: "numbers", message: "1000" })).errors, "number >= n rejected");
check(ProtoDemo.simulateRSA(base({ message: "" })).errors, "empty message rejected");
check(ProtoDemo.simulateRSA(base({ alice: "18, 23" })).errors, "composite rejected");
check(ProtoDemo.simulateRSA(base({ mode: "sign", alice: "5, 7", message: "A" })).errors, "m >= n_A rejected in sign mode");

// rendering is well formed
["encrypt", "sign", "both"].forEach(function (mode) {
  [0, 1].forEach(function (t) {
    var h = ProtoDemo.renderRSA(ProtoDemo.simulateRSA(base({ mode: mode, tamper: t })));
    check(h.indexOf("undefined") < 0 && h.indexOf("NaN") < 0 && h.indexOf("<svg") > 0, "render " + mode + " tamper " + t);
  });
});
print(fails ? "rsa tests: " + fails + " FAILED" : "rsa tests: ok");

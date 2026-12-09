// run: jsc tests/checksum.js  (from the repository root)
load("sphinx_protodemo/static/checksum.js");
var C = ProtoDemo.checksum, fails = 0;
function check(c, m) { if (!c) { fails++; print("FAIL: " + m); } }
function seeded(a) { return function () { a |= 0; a = (a + 0x6D2B79F5) | 0; var t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function bitsOfText(s) { var b = []; for (var i = 0; i < s.length; i++) b = b.concat(C.bitsOfWord(s.charCodeAt(i)).slice(8)); return b; }

// published check values of the textbook (non reflected, init 0, no final xor) variants
check(C.crc16(bitsOfText("123456789"), 0x1021) === 0x31C3, "CRC-16/XMODEM check value 0x31C3, got " + C.crc16(bitsOfText("123456789"), 0x1021).toString(16));
check(C.crc16(bitsOfText("123456789"), 0x8005) === 0xFEE8, "CRC-16/BUYPASS check value 0xFEE8, got " + C.crc16(bitsOfText("123456789"), 0x8005).toString(16));
// RFC 1071 example
var w = [0x0001, 0xf203, 0xf4f5, 0xf6f7];
check(C.onesSum(w) === 0xddf2 && C.internetChecksum(w) === 0x220d, "RFC 1071 example");
check(C.onesSum(w.concat([0x220d])) === 0xFFFF, "words plus checksum sum to 0xFFFF");

function frame(msg, poly, format) { return C.makeFrame({ message: msg, format: format || "text", poly: poly || "ccitt" }); }
function noflips(fr) { return fr.bits.map(function () { return 0; }); }
function with_(fr, idx) { var f = noflips(fr); idx.forEach(function (i) { f[i] = 1; }); return f; }
function v(fr, flips) { var a = C.analyse(fr, flips); return { crc: C.verdict(a.crc), ck: C.verdict(a.ck), a: a }; }

var fr = frame("Hello!");
check(fr.words.length === 3 && fr.nData === 48 && fr.bits.length === 80, "frame layout");
check(fr.crc === C.crc16(fr.data, 0x1021) && C.crc16(fr.data.concat(C.bitsOfWord(fr.crc)), 0x1021) === 0, "feeding the CRC back gives remainder 0");
var r = v(fr, noflips(fr));
check(r.crc === "none" && r.ck === "none", "no error: both accept");
check(C.division(fr.data.concat(new Array(16).fill(0)), 0x1021).remainder === fr.crc, "long division gives the CRC");
check(frame("abc").padded && frame("abc").words.length === 2 && !frame("abcd").padded, "odd length padded with a zero byte");
check(frame("48 65 6C 6C", "ccitt", "hex").words[0] === 0x4865, "hex input");
["", "x".repeat(25), "é€"].forEach(function (m) { check(frame(m).error, "rejected: " + JSON.stringify(m)); });
check(frame("zz", "ccitt", "hex").error && frame("ab", "foo").error, "bad hex / poly");

// properties over many random frames, both generators
var rnd = seeded(7), stats = { single: 0, dbl: 0, burst: 0, odd: 0, mult: 0, swap: 0, col: 0, ckburst: 0 };
["ccitt", "ibm"].forEach(function (pk) {
  for (var t = 0; t < 60; t++) {
    var len = 2 + Math.floor(rnd() * 10), msg = "";
    for (var k = 0; k < len; k++) msg += String.fromCharCode(Math.floor(rnd() * 256));
    var f = frame(msg, pk), n = f.nData, tot = n + 16;   // frame protected by the CRC: data + CRC
    // every single-bit error in data or CRC: both CRC and (for data bits) checksum detect
    for (var i = 0; i < tot; i++) {
      var a = v(f, with_(f, [i])); stats.single++;
      check(a.crc === "detected", "CRC single bit " + i);
      if (i < n) check(a.ck === "detected", "checksum single bit " + i);
    }
    // every double-bit error within the CRC-protected frame
    for (var x = 0; x < tot; x += 3) for (var y = x + 1; y < tot; y += 5) { stats.dbl++; check(v(f, with_(f, [x, y])).crc === "detected", "CRC double bit " + x + "," + y); }
    // bursts up to 16 bits: CRC always detects
    for (var L = 2; L <= 16; L++) for (var rep = 0; rep < 6; rep++) {
      var s = Math.floor(rnd() * (tot - L + 1)), fl = [s, s + L - 1];
      for (var b = s + 1; b < s + L - 1; b++) if (rnd() < 0.5) fl.push(b);
      stats.burst++; check(v(f, with_(f, fl)).crc === "detected", "CRC burst " + L);
      if (L <= 15 && s + L <= n) { stats.ckburst++; check(v(f, with_(f, fl)).ck === "detected", "checksum burst " + L + " at " + s); }
    }
    // odd number of errors: CRC always detects (generator divisible by x + 1)
    for (var rep2 = 0; rep2 < 20; rep2++) {
      var cnt = 1 + 2 * Math.floor(rnd() * 5), idx = []; while (idx.length < cnt) { var q = Math.floor(rnd() * tot); if (idx.indexOf(q) < 0) idx.push(q); }
      stats.odd++; check(v(f, with_(f, idx)).crc === "detected", "CRC odd number of errors " + cnt);
    }
    // multiple of the generator: undetected by the CRC
    var pm = C.applyPreset(f, "multiple", {}, rnd);
    stats.mult++; check(v(f, pm.flips).crc === "missed", "multiple of the generator is missed by the CRC (" + pk + ")");
    // swap two words / compensating flips: undetected by the checksum, detected by the CRC
    var ps = C.applyPreset(f, "swap", {}, rnd);
    if (ps.done) { stats.swap++; var rs = v(f, ps.flips); check(rs.ck === "missed" && rs.crc === "detected", "swap: checksum misses, CRC detects " + rs.ck + "/" + rs.crc); }
    var pc = C.applyPreset(f, "column", {}, rnd);
    if (pc.done) { stats.col++; var rc = v(f, pc.flips); check(rc.ck === "missed" && rc.crc === "detected", "column: checksum misses, CRC detects " + rc.ck + "/" + rc.crc); }
  }
});
print(JSON.stringify(stats));

// 0x0000 <-> 0xFFFF is invisible to the checksum
var fz = frame("00 00 12 34", "ccitt", "hex"), flipsz = with_(fz, [0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15]);
var rz = v(fz, flipsz); check(rz.ck === "missed" && rz.crc === "detected", "0000 -> FFFF: checksum misses, CRC detects");
// a flip in a trailer only affects the receiver that uses it
var rt = v(fr, with_(fr, [fr.nData + 3]));
check(rt.crc === "detected" && rt.ck === "none", "flip in the CRC field: CRC rejects, checksum frame unaffected");
rt = v(fr, with_(fr, [fr.nData + 16 + 3]));
check(rt.ck === "detected" && rt.crc === "none", "flip in the checksum field");
// a short frame: the generator pattern spills into the CRC field
var f1 = frame("A"); check(v(f1, C.applyPreset(f1, "multiple", {}, rnd).flips).crc === "missed", "multiple of the generator on a 1-word frame");
// presets that cannot apply
var f2 = frame("AA"); check(!C.applyPreset(f2, "swap", {}, rnd).done, "swap impossible with one word");
check(!C.applyPreset(frame("00 00 00 00", "ccitt", "hex"), "column", {}, rnd).done, "no column pair in all-zero data");
// random presets
var pr = C.applyPreset(fr, "random", { n: 5 }, seeded(3)); check(pr.flips.reduce(function (a, b) { return a + b; }, 0) === 5, "5 random bits");
pr = C.applyPreset(fr, "burst", { len: 8 }, seeded(4)); var ones = pr.flips.reduce(function (a, b) { return a + b; }, 0);
check(ones >= 2 && ones <= 8, "burst of 8");

// rendering
[frame("Hello!"), frame("Hi", "ibm"), frame("00 FF", "ccitt", "hex")].forEach(function (f) {
  [noflips(f), with_(f, [0]), with_(f, [f.nData + 2, f.nData + 20])].forEach(function (fl) {
    var h = C.render(f, fl, "n<ote").html;
    check(h.indexOf("undefined") < 0 && h.indexOf("NaN") < 0 && h.indexOf("ck-bit") > 0 && h.indexOf("n<ote") < 0, "render sane");
  });
});
print(fails ? "checksum tests: " + fails + " FAILED" : "checksum tests: ok");

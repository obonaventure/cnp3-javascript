/*
 * RSA demo ("rsa"): key generation for Alice and Bob with small primes, then
 * encryption, signature, or both, one number at a time.
 *
 *   <div class="protocol-demo" data-protocol="rsa" data-mode="sign"
 *        data-alice="17, 23" data-bob="29, 31" data-message="Hi Bob"></div>
 *   <script src="rsa.js"></script>
 *
 * "Textbook" RSA, on purpose: each character code is encrypted or signed on its
 * own, without padding or hash. All numbers stay below 2^53 (primes up to 3000).
 */
(function (global) {
  "use strict";

  var ProtoDemo = global.ProtoDemo || (global.ProtoDemo = { protocols: {} });
  var MAXPRIME = 3000;

  // ------------------------------------------------------------------- arithmetic

  function gcd(a, b) { while (b) { var t = a % b; a = b; b = t; } return a; }
  function isPrime(n) {
    if (n < 2) return false;
    for (var i = 2; i * i <= n; i++) if (n % i === 0) return false;
    return true;
  }
  /** b^e mod n by square-and-multiply (left to right); trace: [{bit, square, mult, r}] */
  function powmod(b, e, n, trace) {
    var r = 1 % n, bits = e.toString(2);
    for (var i = 0; i < bits.length; i++) {
      var sq = (r * r) % n, mul = null;
      r = sq;
      if (bits.charAt(i) === "1") { mul = (r * b) % n; r = mul; }
      if (trace) trace.push({ bit: bits.charAt(i), square: sq, mult: mul, r: r });
    }
    return r;
  }
  /** extended Euclid on (phi, e): rows {q, r, t}; r = t*e mod phi; returns {rows, d} (d = e^-1 mod phi, or null) */
  function inverse(e, phi) {
    var rows = [{ q: "", r: phi, t: 0 }, { q: "", r: e, t: 1 }], r0 = phi, r1 = e, t0 = 0, t1 = 1;
    while (r1 !== 0) {
      var q = Math.floor(r0 / r1), r2 = r0 - q * r1, t2 = t0 - q * t1;
      r0 = r1; r1 = r2; t0 = t1; t1 = t2;
      rows.push({ q: q, r: r1, t: t1 });
    }
    return { rows: rows, d: r0 === 1 ? ((t0 % phi) + phi) % phi : null };
  }

  /** "17, 23" (+ wanted e, 0 = smallest valid) -> {p, q, n, phi, e, d, rows, autoE} or {error} */
  function keygen(name, primes, wantedE) {
    var v = String(primes).split(/[\s,;]+/).filter(Boolean).map(Number);
    if (v.length !== 2 || v.some(function (x) { return !(x >= 2) || x !== Math.floor(x); }))
      return { error: name + ": give two prime numbers, e.g. 17, 23" };
    var p = v[0], q = v[1];
    if (p > MAXPRIME || q > MAXPRIME) return { error: name + ": primes up to " + MAXPRIME + " (the numbers must stay exact in JavaScript)" };
    if (!isPrime(p)) return { error: name + ": " + p + " is not prime" };
    if (!isPrime(q)) return { error: name + ": " + q + " is not prime" };
    if (p === q) return { error: name + ": the two primes must be different" };
    var n = p * q, phi = (p - 1) * (q - 1), e = wantedE, auto = !wantedE;
    if (auto) { e = 3; while (e < phi && gcd(e, phi) !== 1) e++; }
    if (!(e > 1 && e < phi)) return { error: name + ": e must satisfy 1 < e < " + phi + (auto ? " (the primes are too small)" : "") };
    if (gcd(e, phi) !== 1) return { error: name + ": e = " + e + " has a common factor " + gcd(e, phi) + " with φ(n) = " + phi + ": no private key exists" };
    var inv = inverse(e, phi);
    return { name: name, p: p, q: q, n: n, phi: phi, e: e, d: inv.d, rows: inv.rows, autoE: auto };
  }

  function encode(msg, format) {
    if (format === "numbers") {
      var a = msg.split(/[^0-9]+/).filter(Boolean).map(Number);
      return a.length ? { nums: a } : { error: "Message: give numbers separated by commas" };
    }
    if (!msg.length) return { error: "Message: give at least one character" };
    var nums = [];
    for (var i = 0; i < msg.length; i++) nums.push(msg.charCodeAt(i));
    return { nums: nums };
  }
  function show(nums, format) {
    return format === "numbers" ? nums.join(", ") : nums.map(function (c) { return c >= 32 && c < 0x10000 ? String.fromCharCode(c) : "·"; }).join("");
  }

  /**
   * p: {alice, bob, ealice, ebob, format, message, mode: encrypt|sign|both, tamper}
   * returns {errors} or {alice, bob, nums, mode, rows, eve, worked}
   */
  function simulateRSA(p) {
    var A = keygen("Alice", p.alice, p.ealice), B = keygen("Bob", p.bob, p.ebob), errors = [];
    if (A.error) errors.push(A.error);
    if (B.error) errors.push(B.error);
    var m = encode(p.message, p.format);
    if (m.error) errors.push(m.error);
    if (errors.length) return { errors: errors };
    var mode = p.mode, nums = m.nums, tamper = !!p.tamper;
    var limits = mode === "encrypt" ? [["Bob", B.n]] : mode === "sign" ? [["Alice", A.n]] : [["Alice", A.n], ["Bob", B.n]];
    limits.forEach(function (l) {
      nums.forEach(function (x) { if (x >= l[1] && errors.length < 3) errors.push("The number " + x + " must be smaller than n of " + l[0] + " (" + l[1] + "): use larger primes or a shorter alphabet"); });
    });
    if (errors.length) return { errors: errors };

    var rows = [], first = true, worked = null;
    for (var i = 0; i < nums.length; i++) {
      var x = nums[i], row = { m: x };
      if (mode === "encrypt") {
        var tr = first ? [] : null;
        row.c = powmod(x, B.e, B.n, tr);
        if (first) worked = { what: "Alice encrypts " + x, base: x, exp: B.e, n: B.n, trace: tr, result: row.c, key: "Bob's public key (e, n) = (" + B.e + ", " + B.n + ")" };
        row.wire = (tamper && i === 0) ? (row.c + 1) % B.n : row.c;
        row.back = powmod(row.wire, B.d, B.n);
      } else if (mode === "sign") {
        var tr2 = first ? [] : null;
        row.s = powmod(x, A.d, A.n, tr2);
        if (first) worked = { what: "Alice signs " + x, base: x, exp: A.d, n: A.n, trace: tr2, result: row.s, key: "Alice's private key (d, n) = (" + A.d + ", " + A.n + ")" };
        row.wireM = (tamper && i === 0) ? (x + 1) % A.n : x;
        row.check = powmod(row.s, A.e, A.n);
        row.ok = row.check === row.wireM;
      } else {
        var tr3 = first ? [] : null;
        row.s = powmod(x, A.d, A.n, tr3);
        if (row.s >= B.n) return { errors: ["The signature " + row.s + " of " + x + " is not smaller than n of Bob (" + B.n + "), so Bob's key cannot encrypt it: choose keys with n of Alice < n of Bob"] };
        row.c = powmod(row.s, B.e, B.n);
        if (first) worked = { what: "Alice signs " + x + " (first step)", base: x, exp: A.d, n: A.n, trace: tr3, result: row.s, key: "Alice's private key (d, n) = (" + A.d + ", " + A.n + ")" };
        row.wire = (tamper && i === 0) ? (row.c + 1) % B.n : row.c;
        row.s2 = powmod(row.wire, B.d, B.n);
        row.back = powmod(row.s2, A.e, A.n);
      }
      first = false;
      rows.push(row);
    }
    // what an eavesdropper can do with the public modulus of Bob (or Alice)
    var target = mode === "sign" ? A : B, small = Math.min(target.p, target.q);
    var eve = { who: target.name, n: target.n, divisions: small - 1, p: target.p, q: target.q };
    return { alice: A, bob: B, nums: nums, mode: mode, rows: rows, eve: eve, worked: worked, tamper: tamper, format: p.format };
  }

  // ------------------------------------------------------------------- rendering

  function esc(s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;"); }
  function sup(b, e) { return b + "<sup>" + e + "</sup>"; }

  function keyCard(k, cls) {
    var o = ['<div class="rs-card ' + cls + '"><h4>' + k.name + "</h4><ol>"];
    o.push("<li>Two primes: <b>p = " + k.p + "</b>, <b>q = " + k.q + "</b></li>");
    o.push("<li><b>n = p · q = " + k.n + "</b></li>");
    o.push("<li>φ(n) = (p − 1)(q − 1) = " + (k.p - 1) + " · " + (k.q - 1) + " = <b>" + k.phi + "</b></li>");
    o.push("<li><b>e = " + k.e + "</b>: gcd(e, φ(n)) = gcd(" + k.e + ", " + k.phi + ") = 1" + (k.autoE ? " (smallest valid value)" : "") + "</li>");
    o.push("<li><b>d = " + k.d + "</b>: e · d mod φ(n) = " + k.e + " · " + k.d + " mod " + k.phi + " = " + ((k.e * k.d) % k.phi) + "</li>");
    o.push("</ol>");
    o.push('<div class="rs-pub">public key (e, n) = (' + k.e + ", " + k.n + ')</div>');
    o.push('<div class="rs-priv">private key (d, n) = (' + k.d + ", " + k.n + ")</div>");
    o.push("<details><summary>How d is computed (extended Euclid)</summary><table class='rs-t'><tr><th>quotient</th><th>remainder r</th><th>t</th></tr>");
    k.rows.forEach(function (r) { o.push("<tr><td>" + r.q + "</td><td>" + r.r + "</td><td>" + r.t + "</td></tr>"); });
    o.push("</table><div class='rs-small'>Each row: r = previous r − quotient · r of the row above; t likewise. The row with r = 1 gives t; d = t mod φ(n) = " + k.d + ".</div></details>");
    o.push("</div>");
    return o.join("");
  }

  function diagram(sim) {
    var A = sim.alice, B = sim.bob, m = sim.mode, W = 860, H = 200;
    var wire = sim.rows.map(function (r) { return m === "sign" ? r.wireM + "|" + r.s : r.wire; });
    var label = m === "sign" ? "message and signature (m | s)" : "ciphertext";
    var o = ['<svg class="rs-svg" viewBox="0 0 ' + W + " " + H + '" width="100%" style="max-width:' + W + 'px" xmlns="http://www.w3.org/2000/svg">'];
    o.push('<defs><marker id="rsa-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto"><path d="M0,0 L10,5 L0,10 z" class="rs-fa"/></marker></defs>');
    function box(x, k, role) {
      o.push('<rect class="rs-box" x="' + x + '" y="10" width="220" height="120" rx="8"/>');
      o.push('<text class="rs-bt" x="' + (x + 110) + '" y="34" text-anchor="middle">' + k.name + "</text>");
      o.push('<text class="rs-pubt" x="' + (x + 12) + '" y="62">public (e, n) = (' + k.e + ", " + k.n + ")</text>");
      o.push('<text class="rs-privt" x="' + (x + 12) + '" y="84">private (d, n) = (' + k.d + ", " + k.n + ")</text>");
      o.push('<text class="rs-st" x="' + (x + 12) + '" y="112">' + role + "</text>");
    }
    var rA = m === "encrypt" ? "uses Bob's public key" : m === "sign" ? "uses its own private key" : "private key, then Bob's public key";
    var rB = m === "encrypt" ? "uses its own private key" : m === "sign" ? "uses Alice's public key" : "private key, then Alice's public key";
    box(10, A, rA); box(W - 230, B, rB);
    o.push('<path class="rs-arrow" d="M240,70 H' + (W - 242) + '" marker-end="url(#rsa-arrow)"/>');
    o.push('<text class="rs-st" x="' + W / 2 + '" y="52" text-anchor="middle">' + label + "</text>");
    var txt = wire.join("  ");
    o.push('<text class="rs-wire" x="' + W / 2 + '" y="92" text-anchor="middle">' + esc(txt.length > 70 ? txt.slice(0, 67) + "…" : txt) + "</text>");
    o.push('<text class="rs-eve" x="' + W / 2 + '" y="156" text-anchor="middle">Eve sees only these numbers and the public keys' + (sim.tamper ? " and changes the first number by 1" : "") + "</text>");
    o.push("</svg>");
    return o.join("");
  }

  function exchange(sim) {
    var m = sim.mode, A = sim.alice, B = sim.bob, f = sim.format, o = [];
    function chr(n) { return f === "numbers" ? "" : esc(show([n], f)); }
    o.push('<table class="rs-t rs-ex"><thead>');
    if (m === "encrypt") {
      o.push("<tr><th>char</th><th>m</th><th>Alice: c = m<sup>e</sup> mod n<br>with Bob's (e, n)</th><th>sent</th><th>Bob: m' = c<sup>d</sup> mod n<br>with Bob's (d, n)</th><th>char</th></tr></thead><tbody>");
      sim.rows.forEach(function (r) {
        o.push("<tr><td>" + chr(r.m) + "</td><td>" + r.m + "</td><td>" + sup(r.m, B.e) + " mod " + B.n + " = <b>" + r.c + "</b></td><td class='rs-wc'>" + r.wire +
          "</td><td>" + sup(r.wire, B.d) + " mod " + B.n + " = <b>" + r.back + "</b></td><td class='" + (r.back === r.m ? "rs-ok" : "rs-bad") + "'>" + chr(r.back) + "</td></tr>");
      });
    } else if (m === "sign") {
      o.push("<tr><th>char</th><th>m</th><th>Alice: s = m<sup>d</sup> mod n<br>with Alice's (d, n)</th><th>sent (m, s)</th><th>Bob: s<sup>e</sup> mod n<br>with Alice's (e, n)</th><th>= m ?</th></tr></thead><tbody>");
      sim.rows.forEach(function (r) {
        o.push("<tr><td>" + chr(r.m) + "</td><td>" + r.m + "</td><td>" + sup(r.m, A.d) + " mod " + A.n + " = <b>" + r.s + "</b></td><td class='rs-wc'>(" + r.wireM + ", " + r.s +
          ")</td><td>" + sup(r.s, A.e) + " mod " + A.n + " = <b>" + r.check + "</b></td><td class='" + (r.ok ? "rs-ok" : "rs-bad") + "'>" + r.check + (r.ok ? " = " : " ≠ ") + r.wireM + (r.ok ? " ✓" : " ✗") + "</td></tr>");
      });
    } else {
      o.push("<tr><th>char</th><th>m</th><th>Alice signs: s = m<sup>d</sup> mod n<br>Alice's (d, n)</th><th>Alice encrypts: c = s<sup>e</sup> mod n<br>Bob's (e, n)</th><th>sent</th><th>Bob decrypts: s' = c<sup>d</sup> mod n<br>Bob's (d, n)</th><th>Bob verifies: m' = s'<sup>e</sup> mod n<br>Alice's (e, n)</th><th>char</th></tr></thead><tbody>");
      sim.rows.forEach(function (r) {
        o.push("<tr><td>" + chr(r.m) + "</td><td>" + r.m + "</td><td>" + sup(r.m, A.d) + " mod " + A.n + " = <b>" + r.s + "</b></td><td>" + sup(r.s, B.e) + " mod " + B.n + " = <b>" + r.c +
          "</b></td><td class='rs-wc'>" + r.wire + "</td><td>" + sup(r.wire, B.d) + " mod " + B.n + " = <b>" + r.s2 + "</b></td><td>" + sup(r.s2, A.e) + " mod " + A.n + " = <b>" + r.back +
          "</b></td><td class='" + (r.back === r.m ? "rs-ok" : "rs-bad") + "'>" + chr(r.back) + "</td></tr>");
      });
    }
    o.push("</tbody></table>");
    return o.join("");
  }

  function outcome(sim) {
    var m = sim.mode, rows = sim.rows, f = sim.format, got;
    if (m === "sign") {
      var bad = rows.filter(function (r) { return !r.ok; }).length;
      return bad ? "<span class='rs-bad'>Bob rejects the message: " + bad + " signature(s) do not match. Either the message or the signature was changed, or the signature was not made with Alice's private key.</span>"
        : "<span class='rs-ok'>Bob accepts the message: every signature verifies with Alice's public key, so it was produced with Alice's private key (and the message was not changed).</span>";
    }
    got = rows.map(function (r) { return r.back; });
    var same = rows.every(function (r) { return r.back === r.m; });
    return (same ? "<span class='rs-ok'>" : "<span class='rs-bad'>") + "Bob obtains: <b>" + esc(show(got, f)) + "</b>" +
      (same ? " — the original message." : " — not the original message (a number was changed on the way).") + "</span>" +
      (m === "both" ? " <span class='rs-small'>Without a hash or redundancy in the message, Bob only sees that the result looks wrong; real systems sign a hash of the message.</span>" : "");
  }

  function worked(w) {
    var o = ["<details open><summary>Worked example: " + esc(w.what) + " = " + sup(w.base, w.exp) + " mod " + w.n + "</summary>"];
    o.push("<div class='rs-small'>With " + esc(w.key) + ". Square and multiply: the exponent " + w.exp + " in binary is <b>" + w.exp.toString(2) + "</b>; for each bit, square the running result, and multiply it by " + w.base + " when the bit is 1 (all modulo " + w.n + ").</div>");
    o.push("<table class='rs-t'><tr><th>bit</th><th>square mod " + w.n + "</th><th>× " + w.base + " mod " + w.n + " (if bit = 1)</th><th>result</th></tr>");
    var prev = 1;
    w.trace.forEach(function (t) {
      o.push("<tr><td>" + t.bit + "</td><td>" + prev + "² = " + t.square + "</td><td>" + (t.mult === null ? "—" : t.square + " · " + w.base + " = " + t.mult) + "</td><td><b>" + t.r + "</b></td></tr>");
      prev = t.r;
    });
    o.push("</table><div>Result: <b>" + w.result + "</b></div></details>");
    return o.join("");
  }

  var CSS = [
    ".rs{font-family:inherit;max-width:1100px;margin:1em 0;--rs-pub:#1a8f3c;--rs-priv:#d1242f;--rs-q:#1f6feb}",
    "@media (prefers-color-scheme:dark){.rs{--rs-pub:#56d364;--rs-priv:#ff7b72;--rs-q:#6cb2ff}}",
    ".rs-controls{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:.5em .9em;margin-bottom:.6em}",
    ".rs-controls label{display:flex;flex-direction:column;font-size:.85em}",
    ".rs-controls label.rs-wide{grid-column:1/-1}",
    ".rs-controls input,.rs-controls select{padding:.2em .3em;font:inherit;width:100%;box-sizing:border-box}",
    ".rs-err{color:var(--rs-priv);font-size:.85em;white-space:pre-wrap}",
    ".rs-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:.8em;margin:.6em 0}",
    ".rs-card{border:1px solid rgba(128,128,128,.45);border-radius:8px;padding:.3em .9em .6em}",
    ".rs-card h4{margin:.3em 0}.rs-card ol{margin:.2em 0 .5em 1.2em;padding:0;font-size:.92em}",
    ".rs-pub{color:var(--rs-pub);font-weight:700;font-family:ui-monospace,Menlo,Consolas,monospace}",
    ".rs-priv{color:var(--rs-priv);font-weight:700;font-family:ui-monospace,Menlo,Consolas,monospace}",
    ".rs-t{border-collapse:collapse;font-size:.88em;margin:.4em 0}",
    ".rs-t th,.rs-t td{border:1px solid rgba(128,128,128,.35);padding:.15em .5em;text-align:left;font-family:ui-monospace,Menlo,Consolas,monospace}",
    ".rs-t th{font-family:inherit;font-weight:600}",
    ".rs-ex{width:100%}.rs-wc{color:var(--rs-q);font-weight:700}",
    ".rs-ok{color:var(--rs-pub);font-weight:700}.rs-bad{color:var(--rs-priv);font-weight:700}",
    ".rs-small{font-size:.85em;opacity:.85;margin:.3em 0}",
    ".rs-svg{display:block}.rs-svg text{fill:currentColor;font-family:inherit}",
    ".rs-box{fill:none;stroke:currentColor}.rs-bt{font-size:16px;font-weight:700}",
    ".rs-svg .rs-pubt{fill:var(--rs-pub);font-size:13px;font-family:ui-monospace,Menlo,Consolas,monospace}",
    ".rs-svg .rs-privt{fill:var(--rs-priv);font-size:13px;font-family:ui-monospace,Menlo,Consolas,monospace}",
    ".rs-st{font-size:12px;opacity:.85}.rs-svg .rs-wire{fill:var(--rs-q);font-size:14px;font-weight:700;font-family:ui-monospace,Menlo,Consolas,monospace}",
    ".rs-svg .rs-eve{font-size:13px;font-style:italic;opacity:.85}",
    ".rs-arrow{fill:none;stroke:var(--rs-q);stroke-width:2.2}.rs-fa{fill:var(--rs-q)}",
    ".rs h3{margin:.9em 0 .2em}.rs details{margin:.5em 0}.rs summary{cursor:pointer}"
  ].join("\n");

  function injectCss() {
    if (typeof document === "undefined" || document.getElementById("rs-css")) return;
    var st = document.createElement("style");
    st.id = "rs-css"; st.textContent = CSS;
    document.head.appendChild(st);
  }

  // ------------------------------------------------------------------------ UI

  var FIELDS = [
    { key: "alice", label: "Alice: two primes p, q", attr: "alice", def: "17, 23", text: 1 },
    { key: "bob", label: "Bob: two primes p, q", attr: "bob", def: "29, 31", text: 1 },
    { key: "ealice", label: "Alice: public exponent e (0 = smallest valid)", attr: "alice-e", def: 0, min: 0, max: 10000000, step: 1, int: 1 },
    { key: "ebob", label: "Bob: public exponent e (0 = smallest valid)", attr: "bob-e", def: 0, min: 0, max: 10000000, step: 1, int: 1 },
    { key: "mode", label: "What Alice sends to Bob", attr: "mode", def: "encrypt", select: [["encrypt", "an encrypted message (confidentiality)"], ["sign", "a signed message (authenticity)"], ["both", "a signed, then encrypted message"]] },
    { key: "format", label: "Message is", attr: "format", def: "text", select: [["text", "text (one character code per number)"], ["numbers", "numbers, e.g. 65, 66, 67"]] },
    { key: "message", label: "Message", attr: "message", def: "Hi Bob!", text: 1, wide: 1 },
    { key: "tamper", label: "Eve changes the first number sent by 1 (1 = yes)", attr: "tamper", def: 0, min: 0, max: 1, step: 1, int: 1 }
  ];

  function mountRSA(el, opts) {
    injectCss();
    opts = opts || {};
    var vals = {}, inputs = {};
    FIELDS.forEach(function (f) {
      var v = opts[f.key];
      if (v === undefined) {
        var a = el.getAttribute("data-" + f.attr);
        if (a !== null) v = (f.text || f.select) ? a : parseFloat(a);
      }
      vals[f.key] = v === undefined ? f.def : v;
    });
    el.innerHTML = "";
    el.classList.add("rs");
    var controls = document.createElement("div"); controls.className = "rs-controls";
    FIELDS.forEach(function (f) {
      var lab = document.createElement("label"); lab.textContent = f.label;
      if (f.wide) lab.className = "rs-wide";
      var inp;
      if (f.select) {
        inp = document.createElement("select");
        f.select.forEach(function (s) { var op = document.createElement("option"); op.value = s[0]; op.textContent = s[1]; inp.appendChild(op); });
      } else {
        inp = document.createElement("input");
        if (f.text) inp.type = "text"; else { inp.type = "number"; inp.min = f.min; inp.max = f.max; inp.step = f.step; }
      }
      inp.value = vals[f.key];
      lab.appendChild(inp); controls.appendChild(lab); inputs[f.key] = inp;
      inp.addEventListener("change", go);
    });
    var err = document.createElement("div"); err.className = "rs-err";
    var out = document.createElement("div");
    el.appendChild(controls); el.appendChild(err); el.appendChild(out);

    function go() {
      var p = {}, bad = [];
      FIELDS.forEach(function (f) {
        var s = inputs[f.key].value;
        if (f.text || f.select) p[f.key] = s;
        else {
          var v = parseFloat(s);
          if (isNaN(v) || v < f.min || v > f.max) bad.push(f.label + " must be in [" + f.min + ", " + f.max + "]");
          p[f.key] = Math.round(v);
        }
      });
      if (bad.length) { err.textContent = bad.join("\n"); return; }
      var sim = simulateRSA(p);
      if (sim.errors) { err.textContent = sim.errors.join("\n"); out.innerHTML = ""; return; }
      err.textContent = "";
      out.innerHTML = render(sim);
    }
    go();
  }

  function render(sim) {
    var e = sim.eve, o = [];
    o.push("<h3>1. Key generation</h3><div class='rs-cards'>" + keyCard(sim.alice, "rs-alice") + keyCard(sim.bob, "rs-bob") + "</div>");
    o.push("<div class='rs-small'>The public key (e, n) is published; the private key (d, n) stays with its owner. p, q and φ(n) are secret too: whoever knows them can compute d.</div>");
    o.push("<h3>2. " + (sim.mode === "encrypt" ? "Alice encrypts a message for Bob" : sim.mode === "sign" ? "Alice signs a message for Bob" : "Alice signs a message, then encrypts it for Bob") + "</h3>");
    o.push(diagram(sim));
    o.push(exchange(sim));
    o.push("<div>" + outcome(sim) + "</div>");
    o.push(worked(sim.worked));
    o.push("<details><summary>Why the keys are too small to be secure</summary><div class='rs-small'>From the public modulus n = " + e.n + " of " + e.who +
      ", Eve finds the factors by trial division: dividing by 2, 3, 4, … she finds p = " + Math.min(e.p, e.q) + " after " + e.divisions + " division(s), so q = " + Math.max(e.p, e.q) +
      ", φ(n) and the private key. With a 2048-bit n this search is out of reach.</div></details>");
    return o.join("");
  }

  ProtoDemo.protocols.rsa = mountRSA;
  ProtoDemo.simulateRSA = simulateRSA;
  ProtoDemo.rsa = { keygen: keygen, powmod: powmod, inverse: inverse, isPrime: isPrime, gcd: gcd };
  ProtoDemo.renderRSA = render;

  function autoMount() {
    var nodes = document.querySelectorAll(".protocol-demo[data-protocol]");
    Array.prototype.forEach.call(nodes, function (el) {
      var f = ProtoDemo.protocols[el.getAttribute("data-protocol")];
      if (f && !el.getAttribute("data-mounted")) { el.setAttribute("data-mounted", "1"); f(el); }
    });
  }
  if (typeof document !== "undefined") {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", autoMount);
    else autoMount();
  }
})(typeof window !== "undefined" ? window : this);

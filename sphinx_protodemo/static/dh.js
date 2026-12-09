/*
 * Diffie-Hellman demo ("dh"): Alice and Bob agree on a secret over a channel Eve
 * can read, using small numbers. Eve is either a passive eavesdropper (she can
 * break small numbers by brute force) or an active man in the middle (she
 * defeats the exchange whatever the size, unless the public values are authenticated).
 *
 *   <div class="protocol-demo" data-protocol="dh" data-p="23" data-g="5"
 *        data-alice-secret="6" data-bob-secret="15" data-eve="passive"></div>
 *   <script src="dh.js"></script>
 *
 * All numbers stay below 2^53 (p up to 1,000,000). The shared secret is turned into
 * a Caesar shift to encrypt a message: a toy cipher, only there to use the key.
 */
(function (global) {
  "use strict";

  var ProtoDemo = global.ProtoDemo || (global.ProtoDemo = { protocols: {} });
  var MAXP = 1000000;

  // ------------------------------------------------------------------- arithmetic

  function isPrime(n) {
    if (n < 2) return false;
    for (var i = 2; i * i <= n; i++) if (n % i === 0) return false;
    return true;
  }
  /** b^e mod n by square and multiply; trace: [{bit, square, mult, r}] */
  function powmod(b, e, n, trace) {
    var r = 1 % n, bits = e.toString(2);
    b = b % n;
    for (var i = 0; i < bits.length; i++) {
      var sq = (r * r) % n, mul = null;
      r = sq;
      if (bits.charAt(i) === "1") { mul = (r * b) % n; r = mul; }
      if (trace) trace.push({ bit: bits.charAt(i), square: sq, mult: mul, r: r });
    }
    return r;
  }
  function primeFactors(n) {
    var f = [];
    for (var d = 2; d * d <= n; d++) if (n % d === 0) { f.push(d); while (n % d === 0) n /= d; }
    if (n > 1) f.push(n);
    return f;
  }
  /** order of g modulo the prime p (smallest k > 0 with g^k = 1) */
  function order(g, p) {
    var x = g % p, k = 1;
    while (x !== 1) { x = (x * g) % p; k++; if (k > p) return 0; }
    return k;
  }
  /** g is a primitive root of the prime p: its order is p - 1 */
  function isGenerator(g, p) {
    return primeFactors(p - 1).every(function (q) { return powmod(g, (p - 1) / q, p) !== 1; });
  }
  /** smallest x >= 1 with g^x = y (mod p): what Eve does; attempts: first values tried */
  function discreteLog(g, y, p, keep) {
    var x = 1, v = g % p, tried = [];
    while (x <= p) {
      if (tried.length < keep) tried.push({ x: x, v: v });
      if (v === y % p) return { x: x, steps: x, tried: tried };
      v = (v * g) % p; x++;
    }
    return { x: null, steps: p, tried: tried };
  }

  function caesar(text, k) {
    return text.replace(/[A-Za-z]/g, function (c) {
      var base = c <= "Z" ? 65 : 97;
      return String.fromCharCode(((c.charCodeAt(0) - base + k + 26) % 26) + base);
    });
  }
  function shiftOf(secret) { return (secret % 25) + 1; }

  /**
   * p: {p, g, a, b, eve: "passive"|"mitm", e (Eve's secret, mitm), message}
   * returns {errors} or the whole exchange
   */
  function simulateDH(q) {
    var errors = [], P = q.p, g = q.g, a = q.a, b = q.b;
    if (!(P >= 5) || P > MAXP || P !== Math.floor(P)) errors.push("p must be a prime between 5 and " + MAXP);
    else if (!isPrime(P)) errors.push("p = " + P + " is not prime");
    if (errors.length) return { errors: errors };
    if (!(g >= 2 && g <= P - 2)) errors.push("g must be between 2 and p − 2 = " + (P - 2));
    [["Alice's secret", a], ["Bob's secret", b]].concat(q.eve === "mitm" ? [["Eve's secret", q.e]] : []).forEach(function (s) {
      if (!(s[1] >= 2 && s[1] <= P - 2)) errors.push(s[0] + " must be between 2 and p − 2 = " + (P - 2));
    });
    if (errors.length) return { errors: errors };

    var trA = [], tr = [];
    var A = powmod(g, a, P, trA), B = powmod(g, b, P);
    var sim = { p: P, g: g, a: a, b: b, A: A, B: B, mode: q.eve, message: q.message };
    sim.ord = order(g, P);
    sim.generator = sim.ord === P - 1;
    sim.factors = primeFactors(P - 1);
    sim.workedA = { trace: trA, result: A };
    // Powers of g (cycle), for small p
    sim.powers = [];
    for (var k = 1, x = g % P; k <= Math.min(sim.ord, 40); k++, x = (x * g) % P) sim.powers.push(x);

    if (q.eve === "mitm") {
      var E = powmod(g, q.e, P);
      sim.e = q.e; sim.E = E;
      sim.keyA = powmod(E, a, P);     // Alice thinks it is Bob's value
      sim.keyB = powmod(E, b, P);
      sim.eveKeyA = powmod(A, q.e, P);
      sim.eveKeyB = powmod(B, q.e, P);
      sim.same = sim.keyA === sim.keyB;
    } else {
      sim.keyA = powmod(B, a, P, tr);
      sim.keyB = powmod(A, b, P);
      sim.workedKey = { trace: tr, result: sim.keyA };
      // Eve knows p, g, A, B and finds a by trying g^1, g^2, ...
      var dl = discreteLog(g, A, P, 12);
      sim.eve = dl;
      sim.eveKey = dl.x === null ? null : powmod(B, dl.x, P);
    }
    // toy encryption with the shared key
    var msg = q.message || "";
    if (q.eve === "mitm") {
      sim.shiftA = shiftOf(sim.keyA); sim.shiftB = shiftOf(sim.keyB);
      sim.c1 = caesar(msg, sim.shiftA);                       // Alice -> Eve
      sim.eveReads = caesar(sim.c1, -shiftOf(sim.eveKeyA));   // Eve decrypts with the key she shares with Alice
      sim.c2 = caesar(sim.eveReads, shiftOf(sim.eveKeyB));    // Eve re-encrypts for Bob
      sim.bobReads = caesar(sim.c2, -sim.shiftB);
      sim.bobIfDropped = caesar(sim.c1, -sim.shiftB);         // Bob decrypts Alice's ciphertext himself
    } else {
      sim.shiftA = shiftOf(sim.keyA); sim.shiftB = shiftOf(sim.keyB);
      sim.c1 = caesar(msg, sim.shiftA);
      sim.bobReads = caesar(sim.c1, -sim.shiftB);
      sim.eveReads = sim.eveKey === null ? null : caesar(sim.c1, -shiftOf(sim.eveKey));
    }
    return sim;
  }

  // ------------------------------------------------------------------- rendering

  function esc(s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;"); }
  function sup(b, e) { return b + "<sup>" + e + "</sup>"; }

  function diagram(s) {
    var W = 860, mitm = s.mode === "mitm", H = mitm ? 190 : 220, o = [];
    o.push('<svg class="dh-svg" viewBox="0 0 ' + W + " " + H + '" width="100%" style="max-width:' + W + 'px" xmlns="http://www.w3.org/2000/svg">');
    o.push('<defs><marker id="dh-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto"><path d="M0,0 L10,5 L0,10 z" class="dh-fa"/></marker></defs>');
    function person(x, name, secret, pub, key) {
      o.push('<rect class="dh-box" x="' + x + '" y="10" width="200" height="130" rx="8"/>');
      o.push('<text class="dh-bt" x="' + (x + 100) + '" y="34" text-anchor="middle">' + name + "</text>");
      o.push('<text class="dh-priv" x="' + (x + 12) + '" y="62">secret ' + (name === "Alice" ? "a" : "b") + " = " + secret + "</text>");
      o.push('<text class="dh-pub" x="' + (x + 12) + '" y="86">sends ' + pub[0] + " = " + pub[1] + "</text>");
      o.push('<text class="dh-key" x="' + (x + 12) + '" y="118">key = ' + key + "</text>");
    }
    person(10, "Alice", s.a, ["A", s.A], s.keyA);
    person(W - 210, "Bob", s.b, ["B", s.B], s.keyB);
    if (!mitm) {
      o.push('<path class="dh-arrow" d="M215,62 H' + (W - 217) + '" marker-end="url(#dh-arrow)"/>');
      o.push('<text class="dh-wire" x="' + W / 2 + '" y="54" text-anchor="middle">A = ' + s.A + "</text>");
      o.push('<path class="dh-arrow" d="M' + (W - 215) + ",108 H217" + '" marker-end="url(#dh-arrow)"/>');
      o.push('<text class="dh-wire" x="' + W / 2 + '" y="100" text-anchor="middle">B = ' + s.B + "</text>");
      o.push('<rect class="dh-box dh-eve" x="' + (W / 2 - 190) + '" y="152" width="380" height="58" rx="8"/>');
      o.push('<text class="dh-et" x="' + W / 2 + '" y="176" text-anchor="middle">Eve reads the channel: p = ' + s.p + ", g = " + s.g + ", A = " + s.A + ", B = " + s.B + "</text>");
      o.push('<text class="dh-et" x="' + W / 2 + '" y="198" text-anchor="middle">but not the secrets a and b</text>');
    } else {
      var ex = W / 2 - 100;
      o.push('<rect class="dh-box dh-eve" x="' + ex + '" y="10" width="200" height="130" rx="8"/>');
      o.push('<text class="dh-bt" x="' + W / 2 + '" y="34" text-anchor="middle">Eve (in the middle)</text>');
      o.push('<text class="dh-priv" x="' + (ex + 12) + '" y="62">secret e = ' + s.e + "</text>");
      o.push('<text class="dh-pub" x="' + (ex + 12) + '" y="86">sends E = ' + s.E + " to both</text>");
      o.push('<text class="dh-key" x="' + (ex + 12) + '" y="112">key with Alice = ' + s.eveKeyA + "</text>");
      o.push('<text class="dh-key" x="' + (ex + 12) + '" y="130">key with Bob = ' + s.eveKeyB + "</text>");
      o.push('<path class="dh-arrow" d="M215,62 H' + (ex - 3) + '" marker-end="url(#dh-arrow)"/>');
      o.push('<text class="dh-wire" x="' + (215 + (ex - 215) / 2) + '" y="54" text-anchor="middle">A = ' + s.A + "</text>");
      o.push('<path class="dh-arrow dh-bad" d="M' + (ex + 203) + ",62 H" + (W - 217) + '" marker-end="url(#dh-arrow)"/>');
      o.push('<text class="dh-wire dh-badt" x="' + (ex + 200 + (W - 217 - ex - 200) / 2) + '" y="54" text-anchor="middle">E = ' + s.E + "</text>");
      o.push('<path class="dh-arrow" d="M' + (W - 215) + ",108 H" + (ex + 203) + '" marker-end="url(#dh-arrow)"/>');
      o.push('<text class="dh-wire" x="' + (ex + 200 + (W - 217 - ex - 200) / 2) + '" y="100" text-anchor="middle">B = ' + s.B + "</text>");
      o.push('<path class="dh-arrow dh-bad" d="M' + (ex - 3) + ",108 H217" + '" marker-end="url(#dh-arrow)"/>');
      o.push('<text class="dh-wire dh-badt" x="' + (215 + (ex - 215) / 2) + '" y="100" text-anchor="middle">E = ' + s.E + "</text>");
    }
    o.push("</svg>");
    return o.join("");
  }

  function params(s) {
    var o = ["<h3>1. Public parameters</h3><ul class='dh-list'>"];
    o.push("<li><b>p = " + s.p + "</b> is prime (a large prime in practice: 2048 bits or more).</li>");
    o.push("<li><b>g = " + s.g + "</b> modulo p has order <b>" + s.ord + "</b>: " + sup(s.g, s.ord) + " mod " + s.p + " = 1. " +
      (s.generator ? "It is a <b>generator</b> (primitive root): its powers reach every value from 1 to " + (s.p - 1) + "."
        : "<span class='dh-bad'>It is not a generator (the order is not p − 1 = " + (s.p - 1) + "): its powers only take " + s.ord + " different values, so the shared secret has fewer possible values and Eve has fewer to try.</span>") + "</li>");
    o.push("</ul>");
    o.push("<details><summary>Powers of g = " + s.g + " modulo " + s.p + (s.ord > 40 ? " (first 40)" : "") + "</summary><div class='dh-pow'>");
    s.powers.forEach(function (v, i) { o.push("<span><i>" + sup(s.g, i + 1) + "</i> = " + v + "</span>"); });
    o.push("</div></details>");
    return o.join("");
  }

  function steps(s) {
    var o = ["<h3>2. The exchange</h3>", diagram(s), "<table class='dh-t'><tr><th>Alice</th><th>Bob</th></tr>"];
    o.push("<tr><td>chooses the secret <b class='dh-priv'>a = " + s.a + "</b></td><td>chooses the secret <b class='dh-priv'>b = " + s.b + "</b></td></tr>");
    o.push("<tr><td>computes <b>A = g<sup>a</sup> mod p</b> = " + sup(s.g, s.a) + " mod " + s.p + " = <b class='dh-pub'>" + s.A + "</b> and sends it</td>" +
      "<td>computes <b>B = g<sup>b</sup> mod p</b> = " + sup(s.g, s.b) + " mod " + s.p + " = <b class='dh-pub'>" + s.B + "</b> and sends it</td></tr>");
    if (s.mode === "mitm") {
      o.push("<tr><td>receives <b>" + s.E + "</b> (she believes it is Bob's B) and computes <b>E<sup>a</sup> mod p</b> = " + sup(s.E, s.a) + " mod " + s.p + " = <b class='dh-key'>" + s.keyA + "</b></td>" +
        "<td>receives <b>" + s.E + "</b> (he believes it is Alice's A) and computes <b>E<sup>b</sup> mod p</b> = " + sup(s.E, s.b) + " mod " + s.p + " = <b class='dh-key'>" + s.keyB + "</b></td></tr>");
    } else {
      o.push("<tr><td>receives B and computes <b>B<sup>a</sup> mod p</b> = " + sup(s.B, s.a) + " mod " + s.p + " = <b class='dh-key'>" + s.keyA + "</b></td>" +
        "<td>receives A and computes <b>A<sup>b</sup> mod p</b> = " + sup(s.A, s.b) + " mod " + s.p + " = <b class='dh-key'>" + s.keyB + "</b></td></tr>");
    }
    o.push("</table>");
    if (s.mode === "mitm") {
      o.push("<div>" + (s.same ? "<span class='dh-ok'>By chance the two keys are equal (" + s.keyA + ").</span> Eve knows it anyway."
        : "<span class='dh-bad'>Alice and Bob do not have the same key (" + s.keyA + " and " + s.keyB + ")</span>, but each shares a key with Eve (" + s.eveKeyA + " with Alice: " +
          sup(s.A, s.e) + " mod " + s.p + "; " + s.eveKeyB + " with Bob: " + sup(s.B, s.e) + " mod " + s.p + "), so Eve can decrypt and re-encrypt everything.") + "</div>");
    } else {
      o.push("<div><span class='dh-ok'>Both obtain " + s.keyA + "</span>" + (s.keyA === s.keyB ? "" : " <span class='dh-bad'>(not equal: bug)</span>") +
        ": (g<sup>b</sup>)<sup>a</sup> = g<sup>ab</sup> = (g<sup>a</sup>)<sup>b</sup> mod p. Nobody else can compute it without a or b.</div>");
    }
    if (s.workedKey || s.workedA) {
      var w = s.workedKey ? { what: sup(s.B, s.a) + " mod " + s.p, base: s.B, exp: s.a, trace: s.workedKey.trace, result: s.workedKey.result, who: "Alice computes the shared key" }
        : { what: sup(s.g, s.a) + " mod " + s.p, base: s.g, exp: s.a, trace: s.workedA.trace, result: s.workedA.result, who: "Alice computes her public value" };
      o.push("<details><summary>Worked example: " + w.who + " = " + w.what + "</summary><div class='dh-small'>Square and multiply: " + w.exp + " in binary is <b>" + w.exp.toString(2) +
        "</b>; for each bit, square the running result, and multiply by " + w.base + " when the bit is 1 (all modulo " + s.p + ").</div>");
      o.push("<table class='dh-t'><tr><th>bit</th><th>square mod " + s.p + "</th><th>× " + w.base + " (if bit = 1)</th><th>result</th></tr>");
      var prev = 1;
      w.trace.forEach(function (t) {
        o.push("<tr><td>" + t.bit + "</td><td>" + prev + "² = " + t.square + "</td><td>" + (t.mult === null ? "—" : t.square + " · " + w.base + " = " + t.mult) + "</td><td><b>" + t.r + "</b></td></tr>");
        prev = t.r;
      });
      o.push("</table></details>");
    }
    return o.join("");
  }

  function eveSection(s) {
    var o = [];
    if (s.mode === "mitm") {
      o.push("<h3>3. Eve in the middle</h3><div class='dh-small'>Eve replaces A and B by her own value E = g<sup>e</sup> mod p = " + sup(s.g, s.e) + " mod " + s.p + " = " + s.E +
        ". Diffie-Hellman alone does not authenticate the values: Alice and Bob must check that A and B are really theirs (signatures, certificates) &mdash; otherwise the size of p does not matter.</div>");
      return o.join("");
    }
    var e = s.eve;
    o.push("<h3>3. Eve, the passive eavesdropper</h3><div class='dh-small'>Eve knows p, g, A and B. To get the key she needs a (or b): the <b>discrete logarithm</b>, the x such that g<sup>x</sup> mod p = A. " +
      "No fast method is known for large p, but with p = " + s.p + " she simply tries x = 1, 2, 3, …</div>");
    if (e.x === null) { o.push("<div class='dh-bad'>No x found.</div>"); return o.join(""); }
    o.push("<table class='dh-t'><tr><th>x</th>" + e.tried.map(function (t) { return "<td>" + t.x + "</td>"; }).join("") + (e.steps > e.tried.length ? "<td>…</td>" : "") + "</tr>");
    o.push("<tr><th>g<sup>x</sup> mod p</th>" + e.tried.map(function (t) { return "<td" + (t.v === s.A % s.p ? " class='dh-ok'" : "") + ">" + t.v + "</td>"; }).join("") + (e.steps > e.tried.length ? "<td class='dh-ok'>" + s.A + "</td>" : "") + "</tr></table>");
    o.push("<div>She finds <b>x = " + e.x + "</b> after <b>" + e.steps + "</b> multiplication(s)" + (e.x === s.a ? "" : " (not Alice's a = " + s.a + ", but " + s.a + " ≡ " + e.x + " modulo the order " + s.ord + " of g: it gives the same key)") +
      ", then computes B<sup>x</sup> mod p = " + sup(s.B, e.x) + " mod " + s.p + " = <b class='dh-bad'>" + s.eveKey + "</b>, the shared key. " +
      "For a p of 2048 bits the same search would need about 2<sup>2048</sup> steps.</div>");
    return o.join("");
  }

  function messageSection(s) {
    if (!s.message) return "";
    var o = ["<h3>4. Using the key</h3><div class='dh-small'>A toy cipher: the key k gives the shift (k mod 25) + 1 of a Caesar cipher (letters only). Real protocols derive keys for AES or ChaCha20 from the shared secret.</div>"];
    o.push("<table class='dh-t'><tr><th></th><th>shift</th><th>text</th></tr>");
    o.push("<tr><td>Alice sends</td><td>" + s.shiftA + "</td><td><code>" + esc(s.c1) + "</code> (from \"" + esc(s.message) + "\")</td></tr>");
    if (s.mode === "mitm") {
      o.push("<tr><td>Eve decrypts (key " + s.eveKeyA + ")</td><td>" + shiftOf(s.eveKeyA) + "</td><td class='dh-bad'><code>" + esc(s.eveReads) + "</code></td></tr>");
      o.push("<tr><td>Eve re-encrypts for Bob (key " + s.eveKeyB + ")</td><td>" + shiftOf(s.eveKeyB) + "</td><td><code>" + esc(s.c2) + "</code></td></tr>");
      o.push("<tr><td>Bob decrypts (key " + s.keyB + ")</td><td>" + s.shiftB + "</td><td><code>" + esc(s.bobReads) + "</code></td></tr></table>");
      o.push("<div class='dh-small'>Eve reads everything and Bob notices nothing. If Eve only forwarded Alice's ciphertext unchanged, Bob would get <code>" + esc(s.bobIfDropped) + "</code>" + (s.bobIfDropped === s.message ? "" : " (garbage)") + ".</div>");
    } else {
      o.push("<tr><td>Bob decrypts (key " + s.keyB + ")</td><td>" + s.shiftB + "</td><td class='" + (s.bobReads === s.message ? "dh-ok" : "dh-bad") + "'><code>" + esc(s.bobReads) + "</code></td></tr>");
      o.push("<tr><td>Eve decrypts (key " + s.eveKey + ")</td><td>" + shiftOf(s.eveKey) + "</td><td class='dh-bad'><code>" + esc(s.eveReads) + "</code></td></tr></table>");
      o.push("<div class='dh-small'>With a large p Eve could not find the key and would only see <code>" + esc(s.c1) + "</code>.</div>");
    }
    return o.join("");
  }

  function render(s) { return params(s) + steps(s) + eveSection(s) + messageSection(s); }

  var CSS = [
    ".dh{font-family:inherit;max-width:1100px;margin:1em 0;--dh-pub:#1a8f3c;--dh-priv:#d1242f;--dh-q:#1f6feb;--dh-key:#b7791f}",
    "@media (prefers-color-scheme:dark){.dh{--dh-pub:#56d364;--dh-priv:#ff7b72;--dh-q:#6cb2ff;--dh-key:#e3b341}}",
    ".dh-controls{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:.5em .9em;margin-bottom:.6em}",
    ".dh-controls label{display:flex;flex-direction:column;font-size:.85em}",
    ".dh-controls label.dh-wide{grid-column:1/-1}",
    ".dh-controls input,.dh-controls select{padding:.2em .3em;font:inherit;width:100%;box-sizing:border-box}",
    ".dh-err{color:var(--dh-priv);font-size:.85em;white-space:pre-wrap}",
    ".dh h3{margin:.9em 0 .2em}.dh details{margin:.5em 0}.dh summary{cursor:pointer}",
    ".dh-list{margin:.2em 0 .2em 1.2em;padding:0}",
    ".dh-pow{display:flex;flex-wrap:wrap;gap:.2em .9em;font-size:.88em;margin:.3em 0}.dh-pow i{opacity:.7;font-style:normal}",
    ".dh-t{border-collapse:collapse;font-size:.9em;margin:.4em 0}",
    ".dh-t th,.dh-t td{border:1px solid rgba(128,128,128,.35);padding:.2em .6em;text-align:left;vertical-align:top}",
    ".dh-priv{color:var(--dh-priv)}.dh-pub{color:var(--dh-pub)}.dh-key{color:var(--dh-key)}",
    "b.dh-priv,b.dh-pub,b.dh-key{font-weight:700}",
    ".dh-ok{color:var(--dh-pub);font-weight:700}.dh-bad{color:var(--dh-priv)}td.dh-bad,.dh-t td.dh-bad{font-weight:700}",
    ".dh-small{font-size:.85em;opacity:.9;margin:.3em 0}",
    ".dh-svg{display:block}.dh-svg text{fill:currentColor;font-family:inherit}",
    ".dh-box{fill:none;stroke:currentColor}.dh-eve{stroke:var(--dh-priv);stroke-dasharray:5 3}",
    ".dh-svg .dh-bt{font-size:16px;font-weight:700}",
    ".dh-svg .dh-priv{fill:var(--dh-priv);font-size:13px;font-family:ui-monospace,Menlo,Consolas,monospace}",
    ".dh-svg .dh-pub{fill:var(--dh-pub);font-size:13px;font-family:ui-monospace,Menlo,Consolas,monospace}",
    ".dh-svg .dh-key{fill:var(--dh-key);font-size:14px;font-weight:700;font-family:ui-monospace,Menlo,Consolas,monospace}",
    ".dh-svg .dh-wire{fill:var(--dh-q);font-size:14px;font-weight:700;font-family:ui-monospace,Menlo,Consolas,monospace}",
    ".dh-svg .dh-badt{fill:var(--dh-priv)}.dh-svg .dh-et{font-size:13px;font-style:italic;opacity:.9}",
    ".dh-arrow{fill:none;stroke:var(--dh-q);stroke-width:2.2}.dh-arrow.dh-bad{stroke:var(--dh-priv)}.dh-fa{fill:var(--dh-q)}"
  ].join("\n");

  function injectCss() {
    if (typeof document === "undefined" || document.getElementById("dh-css")) return;
    var st = document.createElement("style");
    st.id = "dh-css"; st.textContent = CSS;
    document.head.appendChild(st);
  }

  // ------------------------------------------------------------------------ UI

  var FIELDS = [
    { key: "p", label: "Prime p (at most " + MAXP + ")", attr: "p", def: 23, min: 5, max: MAXP, step: 1, int: 1 },
    { key: "g", label: "Base g (2 … p−2)", attr: "g", def: 5, min: 2, max: MAXP, step: 1, int: 1 },
    { key: "a", label: "Alice's secret a", attr: "alice-secret", def: 6, min: 2, max: MAXP, step: 1, int: 1 },
    { key: "b", label: "Bob's secret b", attr: "bob-secret", def: 15, min: 2, max: MAXP, step: 1, int: 1 },
    { key: "eve", label: "Eve", attr: "eve", def: "passive", select: [["passive", "only listens (eavesdropper)"], ["mitm", "replaces the public values (man in the middle)"]] },
    { key: "e", label: "Eve's secret (man in the middle)", attr: "eve-secret", def: 13, min: 2, max: MAXP, step: 1, int: 1 },
    { key: "message", label: "Message Alice sends with the key (empty = none)", attr: "message", def: "Hello Bob", text: 1, wide: 1 }
  ];

  function mountDH(el, opts) {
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
    el.classList.add("dh");
    var controls = document.createElement("div"); controls.className = "dh-controls";
    FIELDS.forEach(function (f) {
      var lab = document.createElement("label"); lab.textContent = f.label;
      if (f.wide) lab.className = "dh-wide";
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
    var err = document.createElement("div"); err.className = "dh-err";
    var out = document.createElement("div");
    el.appendChild(controls); el.appendChild(err); el.appendChild(out);

    function go() {
      var p = {}, bad = [];
      FIELDS.forEach(function (f) {
        var s = inputs[f.key].value;
        if (f.text || f.select) p[f.key] = s;
        else {
          var v = parseFloat(s);
          if (isNaN(v)) bad.push(f.label + " must be a number");
          p[f.key] = Math.round(v);
        }
      });
      if (bad.length) { err.textContent = bad.join("\n"); return; }
      var sim = simulateDH(p);
      if (sim.errors) { err.textContent = sim.errors.join("\n"); out.innerHTML = ""; return; }
      err.textContent = "";
      out.innerHTML = render(sim);
    }
    go();
  }

  ProtoDemo.protocols.dh = mountDH;
  ProtoDemo.simulateDH = simulateDH;
  ProtoDemo.dh = { powmod: powmod, order: order, isGenerator: isGenerator, discreteLog: discreteLog, isPrime: isPrime, caesar: caesar };
  ProtoDemo.renderDH = render;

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

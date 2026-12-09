/*
 * Error detection demo ("checksum"): CRC-16 and the Internet checksum.
 *
 * The sender computes a CRC-16 and an Internet checksum (RFC 1071) of the data.
 * The frame is shown as bits; click a bit to flip it and see whether the CRC
 * and the checksum detect the error. Presets build typical errors, including
 * ones that one of the two schemes cannot detect.
 *
 *   <div class="protocol-demo" data-protocol="checksum" data-message="Hello!"
 *        data-poly="ccitt"></div>
 *   <script src="checksum.js"></script>
 *
 * CRC: plain polynomial division (no initial value, no reflection, no final xor), the
 * textbook form. The usual variants (initial value, reflected bits, final xor) do not
 * change which errors are detected, only the values.
 */
(function (global) {
  "use strict";

  var ProtoDemo = global.ProtoDemo || (global.ProtoDemo = { protocols: {} });

  var POLYS = {
    ccitt: { value: 0x1021, name: "CRC-16-CCITT", text: "x¹⁶ + x¹² + x⁵ + 1" },
    ibm: { value: 0x8005, name: "CRC-16-IBM", text: "x¹⁶ + x¹⁵ + x² + 1" }
  };

  // ------------------------------------------------------------------- arithmetic

  function hex4(v) { return ("0000" + v.toString(16).toUpperCase()).slice(-4); }
  function bitsOfWord(w) { var a = []; for (var i = 15; i >= 0; i--) a.push((w >> i) & 1); return a; }
  function wordsOfBits(bits) {
    var w = [];
    for (var i = 0; i < bits.length; i += 16) { var v = 0; for (var j = 0; j < 16; j++) v = (v << 1) | bits[i + j]; w.push(v); }
    return w;
  }
  /** remainder of (bits followed by 16 zeros) divided by the generator, bit by bit; feeding the CRC back gives 0 */
  function crc16(bits, poly) {
    var reg = 0;
    for (var i = 0; i < bits.length; i++) {
      var top = ((reg >> 15) & 1) ^ bits[i];
      reg = (reg << 1) & 0xFFFF;
      if (top) reg ^= poly;
    }
    return reg;
  }
  /** one's complement sum of 16-bit words; steps: [{word, sum, carry}] */
  function onesSum(words, steps) {
    var sum = 0;
    words.forEach(function (w) {
      var raw = sum + w, carry = raw > 0xFFFF;
      sum = carry ? (raw & 0xFFFF) + 1 : raw;
      if (steps) steps.push({ word: w, raw: raw, carry: carry, sum: sum });
    });
    return sum;
  }
  function internetChecksum(words) { return (~onesSum(words)) & 0xFFFF; }

  /**
   * long division steps for display: bits is the dividend including the 16 trailing positions
   * (zeros when computing, the received CRC when checking); returns {lines, remainder}
   */
  function division(bits, poly) {
    var g = bitsOfWord(poly), gbits = [1].concat(g), cur = bits.slice(), lines = [];
    function s(a) { return a.join(""); }
    for (var i = 0; i + 17 <= cur.length; i++) {
      if (cur[i] === 1) {
        for (var k = 0; k < 17; k++) cur[i + k] ^= gbits[k];
        lines.push({ pos: i, gen: s(gbits), result: s(cur) });
      }
    }
    return { lines: lines, remainder: wordsOfBits(cur.slice(-16))[0], start: s(bits), generator: s(gbits) };
  }

  // ------------------------------------------------------------------- frame

  function parseData(msg, format) {
    var bytes = [], i;
    if (format === "hex") {
      var h = msg.replace(/[\s,:]|0x/gi, "");
      if (!h.length || !/^[0-9a-fA-F]+$/.test(h)) return { error: "Data: give hexadecimal digits, e.g. 48 65 6C 6C" };
      if (h.length % 2) h = "0" + h;
      for (i = 0; i < h.length; i += 2) bytes.push(parseInt(h.substr(i, 2), 16));
    } else {
      if (!msg.length) return { error: "Data: give at least one character" };
      for (i = 0; i < msg.length; i++) {
        var c = msg.charCodeAt(i);
        if (c > 255) return { error: "Data: characters up to code 255 only (one byte per character)" };
        bytes.push(c);
      }
    }
    if (bytes.length > 24) return { error: "Data: at most 24 bytes" };
    var padded = false;
    if (bytes.length % 2) { bytes.push(0); padded = true; }
    return { bytes: bytes, padded: padded };
  }

  /** the sender's frame: data bits, CRC bits, checksum bits */
  function makeFrame(p) {
    var d = parseData(p.message, p.format);
    if (d.error) return { error: d.error };
    var poly = POLYS[p.poly];
    if (!poly) return { error: "poly must be ccitt or ibm" };
    var words = [];
    for (var i = 0; i < d.bytes.length; i += 2) words.push((d.bytes[i] << 8) | d.bytes[i + 1]);
    var data = [];
    words.forEach(function (w) { data = data.concat(bitsOfWord(w)); });
    var crc = crc16(data, poly.value), steps = [], sum = onesSum(words, steps), ck = (~sum) & 0xFFFF;
    return {
      bytes: d.bytes, padded: d.padded, words: words, data: data, poly: poly, polyKey: p.poly, format: p.format,
      crc: crc, ck: ck, sum: sum, steps: steps,
      bits: data.concat(bitsOfWord(crc), bitsOfWord(ck)), nData: data.length
    };
  }

  /** what the two receivers conclude from the frame after the bit flips (flips: array of 0/1, same length as frame.bits) */
  function analyse(fr, flips) {
    var n = fr.nData, recv = fr.bits.map(function (b, i) { return b ^ (flips[i] || 0); });
    var data = recv.slice(0, n), crcBits = recv.slice(n, n + 16), ckBits = recv.slice(n + 16, n + 32);
    var count = function (a, b) { var c = 0; for (var i = a; i < b; i++) c += flips[i] ? 1 : 0; return c; };
    var fData = count(0, n), fCrc = count(n, n + 16), fCk = count(n + 16, n + 32);
    var words = wordsOfBits(data), rcrc = wordsOfBits(crcBits)[0], rck = wordsOfBits(ckBits)[0];
    var remainder = crc16(data.concat(crcBits), fr.poly.value);
    var steps = [], total = onesSum(words.concat([rck]), steps);
    return {
      recv: recv, data: data, words: words, rcrc: rcrc, rck: rck,
      flips: { data: fData, crc: fCrc, ck: fCk },
      crc: { error: fData + fCrc > 0, ok: remainder === 0, remainder: remainder, computed: crc16(data, fr.poly.value) },
      ck: { error: fData + fCk > 0, ok: total === 0xFFFF, total: total, computed: internetChecksum(words), steps: steps }
    };
  }
  function verdict(v) {   // error: bits changed, ok: check passes
    return !v.error ? (v.ok ? "none" : "bug") : v.ok ? "missed" : "detected";
  }

  // ---------------------------------------------------------- error presets (pure)

  function randomBits(rnd, n, total) {
    var set = {}, out = [];
    while (out.length < Math.min(n, total)) { var i = Math.floor(rnd() * total); if (!set[i]) { set[i] = 1; out.push(i); } }
    return out;
  }
  /** each preset returns {flips: [indices into fr.bits], text} or {text} when impossible */
  var PRESETS = {
    random: function (fr, o, rnd) { return { flips: randomBits(rnd, o.n, fr.nData), text: o.n + " random bit(s) of the data" }; },
    burst: function (fr, o, rnd) {
      var L = Math.max(1, Math.min(o.len, fr.nData)), start = Math.floor(rnd() * (fr.nData - L + 1)), fl = [start];
      if (L > 1) { fl.push(start + L - 1); for (var i = start + 1; i < start + L - 1; i++) if (rnd() < 0.5) fl.push(i); }
      return { flips: fl, text: "a burst of " + L + " bits (first and last bit wrong, the others at random)" };
    },
    swap: function (fr) {
      if (fr.words.length < 2) return { text: "needs at least two 16-bit words" };
      if (fr.words[0] === fr.words[1]) return { text: "the first two words are equal: swapping them changes nothing" };
      var fl = [];
      for (var b = 0; b < 16; b++) if (fr.data[b] !== fr.data[16 + b]) { fl.push(b); fl.push(16 + b); }
      return { flips: fl, text: "the first two 16-bit words swapped" };
    },
    column: function (fr) {
      var W = fr.words.length;
      for (var b = 0; b < 16; b++) for (var i = 0; i < W; i++) for (var j = 0; j < W; j++)
        if (i !== j && fr.data[16 * i + b] === 0 && fr.data[16 * j + b] === 1) return { flips: [16 * i + b, 16 * j + b], text: "bit " + (15 - b) + " of word " + (i + 1) + " goes 0→1 and bit " + (15 - b) + " of word " + (j + 1) + " goes 1→0 (in the same column: the sum does not change)" };
      return { text: "no pair of bits with the values 0 and 1 in the same column of two words in this data" };
    },
    multiple: function (fr) {
      var g = [1].concat(bitsOfWord(fr.poly.value)), fl = [];
      for (var k = 0; k < 17; k++) if (g[k]) fl.push(k);   // positions in data followed by the CRC field
      return { flips: fl, text: "the bits of the generator polynomial (a multiple of the generator)" };
    }
  };
  function applyPreset(fr, name, o, rnd) {
    var r = PRESETS[name](fr, o || {}, rnd || Math.random), flips = new Array(fr.bits.length), i;
    for (i = 0; i < flips.length; i++) flips[i] = 0;
    // the preset's positions index the frame protected by the CRC: data then CRC field
    (r.flips || []).forEach(function (p) { flips[p] = 1; });
    return { flips: flips, text: r.text, done: !!r.flips };
  }

  // ------------------------------------------------------------------- rendering

  function esc(s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;"); }
  function bin16(v) { return bitsOfWord(v).join("").replace(/(....)/g, "$1 ").trim(); }

  function label(fr, i) {
    var b1 = fr.bytes[2 * i], b2 = fr.bytes[2 * i + 1];
    function ch(b) { return b >= 33 && b < 127 ? String.fromCharCode(b) : b === 32 ? "␣" : "·"; }
    return fr.format === "hex" ? hex4(fr.words[i]) : ch(b1) + ch(b2);
  }

  function bitRow(fr, an, flips, from, title, cls, hexv) {
    var o = ['<div class="ck-row ' + cls + '"><div class="ck-lab">' + esc(title) + "</div><div class='ck-bits'>"];
    for (var k = 0; k < 16; k++) {
      var i = from + k, f = flips[i] ? 1 : 0;
      o.push('<button type="button" class="ck-bit' + (f ? " ck-flip" : "") + (k && k % 4 === 0 ? " ck-sp" : "") + '" data-i="' + i + '" title="' +
        (f ? "flipped (was " + fr.bits[i] + ")" : "click to flip") + '">' + an.recv[i] + "</button>");
    }
    o.push("</div><div class='ck-hex'>" + hexv + "</div></div>");
    return o.join("");
  }

  function badge(kind) {
    return { none: "<span class='ck-ok'>no error</span>", detected: "<span class='ck-det'>error DETECTED</span>",
      missed: "<span class='ck-miss'>error NOT detected</span>", bug: "<span class='ck-miss'>inconsistent</span>" }[kind];
  }

  function crcCard(fr, an) {
    var v = an.crc, kind = verdict(v), o = ["<div class='ck-card ck-crc'><h4>" + fr.poly.name + " receiver</h4>"];
    o.push("<div class='ck-small'>Generator " + fr.poly.text + " = 0x1" + hex4(fr.poly.value) + ". The receiver divides data followed by the CRC by the generator: the remainder must be 0.</div>");
    o.push("<div>Remainder: <b>0x" + hex4(v.remainder) + "</b> " + (v.ok ? "= 0: frame accepted" : "≠ 0: frame rejected") + "</div>");
    o.push("<div class='ck-small'>CRC of the received data: 0x" + hex4(v.computed) + "; CRC received: 0x" + hex4(an.rcrc) + " (sent: 0x" + hex4(fr.crc) + ")</div>");
    o.push("<div class='ck-verdict'>" + badge(kind) + "</div>");
    if (kind === "missed") o.push("<div class='ck-small'>The error pattern (received XOR sent) is a multiple of the generator, so the remainder is still 0.</div>");
    o.push("</div>");
    return o.join("");
  }
  function ckCard(fr, an) {
    var v = an.ck, kind = verdict(v), o = ["<div class='ck-card ck-sum'><h4>Internet checksum receiver</h4>"];
    o.push("<div class='ck-small'>The receiver adds all 16-bit words, the checksum included, in one's complement (a carry out of bit 15 is added back at the right): the sum must be 0xFFFF.</div>");
    o.push("<div>Sum: <b>0x" + hex4(v.total) + "</b> " + (v.ok ? "= 0xFFFF: frame accepted" : "≠ 0xFFFF: frame rejected") + "</div>");
    o.push("<div class='ck-small'>Checksum of the received data: 0x" + hex4(v.computed) + "; checksum received: 0x" + hex4(an.rck) + " (sent: 0x" + hex4(fr.ck) + ")</div>");
    o.push("<div class='ck-verdict'>" + badge(kind) + "</div>");
    if (kind === "missed") o.push("<div class='ck-small'>The changes cancel in the one's complement sum (for example two words swapped, or +x in one word and −x in another), so the sum is unchanged.</div>");
    o.push("</div>");
    return o.join("");
  }

  function sender(fr) {
    var o = ["<h3>Sender</h3><div class='ck-small'>Data: " + fr.bytes.length + " bytes = " + fr.words.length + " words of 16 bits" + (fr.padded ? " (a zero byte was added to make an even number of bytes)" : "") + ".</div>"];
    o.push("<details data-id='crc'><summary>CRC computation: the data followed by 16 zeros is divided by the generator (CRC = 0x" + hex4(fr.crc) + ")</summary>" + divisionHtml(fr.data.concat(new Array(16).fill(0)), fr.poly.value, "remainder = CRC") + "</details>");
    o.push("<details data-id='sum'><summary>Internet checksum computation: sum of the words = 0x" + hex4(fr.sum) + ", checksum = its complement = 0x" + hex4(fr.ck) + "</summary><table class='ck-t'><tr><th>word</th><th>sum</th><th>carry added back</th></tr>");
    fr.steps.forEach(function (s) {
      o.push("<tr><td>" + hex4(s.word) + "</td><td>" + hex4(s.sum) + "</td><td>" + (s.carry ? "yes (sum was 0x" + s.raw.toString(16).toUpperCase() + ")" : "") + "</td></tr>");
    });
    o.push("</table><div class='ck-small'>Checksum = bitwise complement of 0x" + hex4(fr.sum) + " = <b>0x" + hex4(fr.ck) + "</b>.</div></details>");
    return o.join("");
  }

  function divisionHtml(bits, poly, what) {
    if (bits.length > 160) return "<div class='ck-small'>(too long to display)</div>";
    var d = division(bits, poly), o = ["<pre class='ck-pre'>" + d.start + "   dividend"];
    d.lines.forEach(function (l) {
      o.push(new Array(l.pos + 1).join(" ") + d.generator + "   xor at position " + l.pos);
      o.push(l.result);
    });
    o.push("</pre><div class='ck-small'>" + what + " = last 16 bits = 0x" + hex4(d.remainder) + "</div>");
    return o.join("\n");
  }

  function render(fr, flips, note, open) {
    var an = analyse(fr, flips), o = [], W = fr.words.length, i;
    o.push(sender(fr));
    o.push("<h3>Received frame</h3><div class='ck-small'>Click a bit to flip it, or use the buttons. Bits that differ from what was sent are outlined in red.</div>");
    o.push("<div class='ck-frame'>");
    for (i = 0; i < W; i++) o.push(bitRow(fr, an, flips, 16 * i, "data " + (i + 1) + "  " + label(fr, i), "ck-data", hex4(an.words[i])));
    o.push(bitRow(fr, an, flips, fr.nData, fr.poly.name, "ck-rcrc", hex4(an.rcrc)));
    o.push(bitRow(fr, an, flips, fr.nData + 16, "Internet checksum", "ck-rsum", hex4(an.rck)));
    o.push("</div>");
    var nf = an.flips.data + an.flips.crc + an.flips.ck;
    o.push("<div class='ck-small'>" + nf + " bit(s) flipped: " + an.flips.data + " in the data, " + an.flips.crc + " in the CRC, " + an.flips.ck + " in the checksum." + (note ? " <i>" + esc(note) + "</i>" : "") + "</div>");
    o.push("<div class='ck-cards'>" + crcCard(fr, an) + ckCard(fr, an) + "</div>");
    o.push("<details data-id='rdiv'><summary>CRC check: division of the received frame</summary>" + divisionHtml(an.data.concat(an.recv.slice(fr.nData, fr.nData + 16)), fr.poly.value, "remainder") + "</details>");
    o.push("<details data-id='info'><summary>What each scheme detects</summary><ul class='ck-small'>" +
      "<li><b>CRC-16</b> detects all single-bit and double-bit errors (frames up to 32 767 bits), every odd number of bit errors (both generators have the factor x + 1), every burst of up to 16 bits, and a fraction 1 − 2<sup>−16</sup> of the other errors. It misses the error patterns that are multiples of the generator.</li>" +
      "<li><b>Internet checksum</b> detects all single-bit errors and bursts shorter than 16 bits, but not errors that leave the sum unchanged: words in a different order, one word +x and another −x, a 0x0000 word replaced by 0xFFFF. It is much cheaper to compute (additions) than a CRC.</li></ul></details>");
    return { html: o.join(""), an: an };
  }

  var CSS = [
    ".ck{font-family:inherit;max-width:900px;margin:1em 0;--ck-crc:#1f6feb;--ck-sum:#1a8f3c;--ck-bad:#d1242f;--ck-warn:#b7791f}",
    "@media (prefers-color-scheme:dark){.ck{--ck-crc:#6cb2ff;--ck-sum:#56d364;--ck-bad:#ff7b72;--ck-warn:#e3b341}}",
    ".ck-controls{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:.5em .9em;margin-bottom:.6em}",
    ".ck-controls label{display:flex;flex-direction:column;font-size:.85em}",
    ".ck-controls label.ck-wide{grid-column:1/-1}",
    ".ck-controls input,.ck-controls select{padding:.2em .3em;font:inherit;width:100%;box-sizing:border-box}",
    ".ck-err{color:var(--ck-bad);font-size:.85em;white-space:pre-wrap}",
    ".ck h3{margin:.9em 0 .2em}.ck details{margin:.5em 0}.ck summary{cursor:pointer}",
    ".ck-small{font-size:.85em;opacity:.9;margin:.3em 0}",
    ".ck-frame{margin:.4em 0}.ck-row{display:flex;align-items:center;gap:.6em;margin:.18em 0;padding:.1em .4em;border-left:4px solid rgba(128,128,128,.45)}",
    ".ck-rcrc{border-left-color:var(--ck-crc)}.ck-rsum{border-left-color:var(--ck-sum)}",
    ".ck-lab{width:11em;font-size:.82em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}",
    ".ck-rcrc .ck-lab{color:var(--ck-crc);font-weight:700}.ck-rsum .ck-lab{color:var(--ck-sum);font-weight:700}",
    ".ck-bits{display:flex}.ck-hex{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:.85em;opacity:.8}",
    ".ck-bit{width:1.7em;height:1.9em;margin:0 1px;padding:0;font:inherit;font-family:ui-monospace,Menlo,Consolas,monospace;cursor:pointer;border:1px solid rgba(128,128,128,.6);border-radius:3px;background:transparent;color:inherit}",
    ".ck-bit.ck-sp{margin-left:.6em}.ck-bit:hover{background:rgba(128,128,128,.25)}",
    ".ck-bit.ck-flip{border:2px solid var(--ck-bad);color:var(--ck-bad);font-weight:700;background:rgba(209,36,47,.12)}",
    ".ck-tools{display:flex;flex-wrap:wrap;gap:.4em .6em;align-items:center;margin:.5em 0}",
    ".ck-tools button{padding:.25em .7em;font:inherit;cursor:pointer}.ck-tools input{width:3.5em;padding:.15em .3em;font:inherit}",
    ".ck-tools label{font-size:.85em;display:flex;align-items:center;gap:.3em}",
    ".ck-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(340px,1fr));gap:.8em;margin:.6em 0}",
    ".ck-card{border:1px solid rgba(128,128,128,.45);border-radius:8px;padding:.1em .9em .6em;border-top:4px solid var(--ck-crc)}",
    ".ck-card.ck-sum{border-top-color:var(--ck-sum)}.ck-card h4{margin:.4em 0}",
    ".ck-verdict{font-size:1.05em;margin:.4em 0}",
    ".ck-ok{color:var(--ck-sum);font-weight:700}.ck-det{color:var(--ck-crc);font-weight:700}.ck-miss{color:var(--ck-bad);font-weight:700}",
    ".ck-t{border-collapse:collapse;font-size:.88em;margin:.4em 0}",
    ".ck-t th,.ck-t td{border:1px solid rgba(128,128,128,.35);padding:.15em .6em;text-align:left;font-family:ui-monospace,Menlo,Consolas,monospace}",
    ".ck-pre{font-size:12px;line-height:1.25;overflow-x:auto;margin:.3em 0;padding:.4em .6em;border:1px solid rgba(128,128,128,.35);border-radius:4px}"
  ].join("\n");

  function injectCss() {
    if (typeof document === "undefined" || document.getElementById("ck-css")) return;
    var st = document.createElement("style");
    st.id = "ck-css"; st.textContent = CSS;
    document.head.appendChild(st);
  }

  // ------------------------------------------------------------------------ UI

  var FIELDS = [
    { key: "message", label: "Data (at most 24 bytes)", attr: "message", def: "Hello!", text: 1, wide: 1 },
    { key: "format", label: "Data is", attr: "format", def: "text", select: [["text", "text (one byte per character)"], ["hex", "hexadecimal bytes"]] },
    { key: "poly", label: "CRC-16 generator", attr: "poly", def: "ccitt", select: [["ccitt", "CRC-16-CCITT: x¹⁶ + x¹² + x⁵ + 1"], ["ibm", "CRC-16-IBM: x¹⁶ + x¹⁵ + x² + 1"]] }
  ];

  function mountChecksum(el, opts) {
    injectCss();
    opts = opts || {};
    var vals = {}, inputs = {};
    FIELDS.forEach(function (f) {
      var v = opts[f.key];
      if (v === undefined) { var a = el.getAttribute("data-" + f.attr); if (a !== null) v = a; }
      vals[f.key] = v === undefined ? f.def : v;
    });
    var preset = opts.errors !== undefined ? opts.errors : el.getAttribute("data-flip");   // optional initial flips: bit numbers
    el.innerHTML = "";
    el.classList.add("ck");
    var controls = document.createElement("div"); controls.className = "ck-controls";
    FIELDS.forEach(function (f) {
      var lab = document.createElement("label"); lab.textContent = f.label;
      if (f.wide) lab.className = "ck-wide";
      var inp;
      if (f.select) {
        inp = document.createElement("select");
        f.select.forEach(function (s) { var op = document.createElement("option"); op.value = s[0]; op.textContent = s[1]; inp.appendChild(op); });
      } else { inp = document.createElement("input"); inp.type = "text"; }
      inp.value = vals[f.key];
      lab.appendChild(inp); controls.appendChild(lab); inputs[f.key] = inp;
      inp.addEventListener("change", function () { flips = null; go(); });
    });
    var err = document.createElement("div"); err.className = "ck-err";
    var tools = document.createElement("div"); tools.className = "ck-tools";
    tools.innerHTML = '<button data-a="reset">No error</button> <button data-a="one">1 random bit</button>' +
      ' <label><button data-a="random">Flip</button><input type="number" min="1" max="64" value="3" data-n="n"> random bits</label>' +
      ' <label><button data-a="burst">Burst of</button><input type="number" min="1" max="64" value="8" data-n="len"> bits</label>' +
      ' <button data-a="swap">Swap two words</button> <button data-a="column">Compensating flips in one column</button> <button data-a="multiple">Multiple of the generator</button>';
    var out = document.createElement("div");
    el.appendChild(controls); el.appendChild(err); el.appendChild(tools); el.appendChild(out);

    var fr = null, flips = null, note = "", openSet = {};

    function go() {
      var f = makeFrame({ message: inputs.message.value, format: inputs.format.value, poly: inputs.poly.value });
      if (f.error) { err.textContent = f.error; out.innerHTML = ""; fr = null; return; }
      err.textContent = "";
      var changed = !fr || fr.bits.length !== f.bits.length;
      fr = f;
      if (!flips || changed) {
        flips = new Array(fr.bits.length).fill(0); note = "";
        if (preset) { String(preset).split(/[\s,;]+/).forEach(function (s) { var i = parseInt(s, 10); if (i >= 0 && i < flips.length) flips[i] = 1; }); preset = null; }
      }
      draw();
    }
    function draw() {
      var r = render(fr, flips, note);
      out.innerHTML = r.html;
      Array.prototype.forEach.call(out.querySelectorAll("details[data-id]"), function (d) { if (openSet[d.getAttribute("data-id")]) d.open = true; });
    }
    out.addEventListener("toggle", function (e) { var d = e.target; if (d && d.getAttribute && d.getAttribute("data-id")) openSet[d.getAttribute("data-id")] = d.open; }, true);
    out.addEventListener("click", function (e) {
      var b = e.target;
      if (!b.classList || !b.classList.contains("ck-bit")) return;
      var i = parseInt(b.getAttribute("data-i"), 10);
      flips[i] = flips[i] ? 0 : 1; note = ""; draw();
    });
    tools.addEventListener("click", function (e) {
      var b = e.target, a = b.getAttribute && b.getAttribute("data-a");
      if (!a || !fr) return;
      if (a === "reset") { flips = new Array(fr.bits.length).fill(0); note = ""; draw(); return; }
      var o = {};
      Array.prototype.forEach.call(tools.querySelectorAll("input"), function (i) { o[i.getAttribute("data-n")] = Math.max(1, parseInt(i.value, 10) || 1); });
      var name = a === "one" ? "random" : a;
      if (a === "one") o.n = 1;
      var r = applyPreset(fr, name, o, Math.random);
      if (r.done) flips = r.flips;
      note = (r.done ? "Applied: " : "Not possible: ") + r.text;
      draw();
    });
    go();
  }

  ProtoDemo.protocols.checksum = mountChecksum;
  ProtoDemo.checksum = {
    crc16: crc16, internetChecksum: internetChecksum, onesSum: onesSum, makeFrame: makeFrame, analyse: analyse, verdict: verdict,
    applyPreset: applyPreset, division: division, render: render, POLYS: POLYS, bitsOfWord: bitsOfWord, wordsOfBits: wordsOfBits
  };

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

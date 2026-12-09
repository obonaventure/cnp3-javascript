/*
 * Reliable-transfer protocol demos: alternating bit (abp), go-back-n (gbn),
 * selective repeat (sr), and an ABP quiz (abp-quiz).
 *
 * Self-contained (no dependencies). Usage:
 *   <div class="protocol-demo" data-protocol="abp"
 *        data-packets="5" data-delay="100" data-loss-data="0.2" data-loss-ack="0.2"></div>
 *   <script src="abp.js"></script>
 * or programmatically: ProtoDemo.mount("abp", element, {packets: 5, ...});
 *
 * The whole transfer is simulated up front (seeded PRNG, so runs are
 * reproducible), then drawn as an SVG time-sequence diagram (time flows down).
 */
(function (global) {
  "use strict";

  var ProtoDemo = global.ProtoDemo || (global.ProtoDemo = { protocols: {} });

  // ---------------------------------------------------------------- simulation

  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  var MAX_TX = 2000; // safety net against runaway simulations

  /**
   * p: {packets, delay, lossData, lossAck, timeout, seed}
   * optional dropData / dropAck: arrays of packet numbers whose first data
   * segment / first ack is lost (replaces the random losses)
   * returns {tx: [...], marks: [...], endTime, stats}
   * tx:   {kind:'D'|'A', bit, pkt, t0, t1, lost, retrans, ignored}
   * mark: {side:'S'|'R', t, type:'timeout'|'deliver'|'dup', pkt}
   */
  // characters still waiting in the sender's buffer, from index `from`
  function bufferCells(msg, from) {
    var cells = [];
    for (var i = from; i < msg.length; i++) cells.push({ n: msg[i], i: i, st: "buf" });
    return { cells: cells, hi: null, cap: 100, maxcw: 16, minw: 9 };
  }

  function letters(n) {
    var m = "";
    for (var i = 0; i < n; i++) m += String.fromCharCode(97 + i % 26);
    return m;
  }

  /*
   * The ABP transfers a message, one character per packet (p.message, or
   * p.packets letters a, b, c... when it is not given). Extra marks:
   * 'request' (sender, data.request("c") with the buffer of characters still to
   * send in mark.win) and, on each segment, tx.exp = the bit the receiver
   * expected when it arrived.
   */
  function simulate(p) {
    var msg = typeof p.message === "string" ? p.message : letters(p.packets), total = msg.length;
    var rnd = mulberry32(p.seed);
    var tx = [], marks = [], events = [], order = 0;
    var cur = 0;           // sender: packet currently being sent
    var timerToken = 0;
    var expected = 0;      // receiver: next expected bit
    var delivered = 0;
    var endTime = 0, done = false;
    var sentOnce = {}, acked = {};

    function push(t, type, data) { events.push({ t: t, o: order++, type: type, data: data }); }

    function sendData(t) {
      var bit = cur % 2;
      if (!sentOnce[cur]) {
        marks.push({ side: "S", t: t, type: "request", pkt: cur, label: 'data.request("' + msg[cur] + '")', arrow: true,
                     buf: bufferCells(msg, cur + 1) });
      }
      var d = { kind: "D", bit: bit, pkt: cur, t0: t, t1: t + p.delay,
                lost: p.dropData ? (!sentOnce[cur] && p.dropData.indexOf(cur) >= 0) : rnd() < p.lossData, retrans: !!sentOnce[cur], ignored: false, ch: msg[cur] };
      sentOnce[cur] = true;
      tx.push(d);
      if (!d.lost) push(d.t1, "data", d);
      var token = ++timerToken;
      push(t + p.timeout, "timeout", token);
    }

    function sendAck(t, bit, pkt) {
      var a = { kind: "A", bit: bit, pkt: pkt, t0: t, t1: t + p.delay,
                lost: p.dropAck ? (!acked[pkt] && p.dropAck.indexOf(pkt) >= 0) : rnd() < p.lossAck, retrans: false, ignored: false };
      acked[pkt] = true;
      tx.push(a);
      if (!a.lost) push(a.t1, "ack", a);
    }

    sendData(0);
    while (events.length && !done && tx.length < MAX_TX) {
      events.sort(function (x, y) { return x.t - y.t || x.o - y.o; });
      var e = events.shift(), t = e.t;
      if (e.type === "timeout") {
        if (e.data !== timerToken) continue;           // timer was cancelled
        marks.push({ side: "S", t: t, type: "timeout", pkt: cur });
        sendData(t);
      } else if (e.type === "data") {
        var d = e.data;
        d.exp = expected;
        if (d.bit === expected) {
          marks.push({ side: "R", t: t, type: "deliver", pkt: d.pkt, label: 'data.indication("' + msg[d.pkt] + '")', arrow: true });
          expected ^= 1; delivered++;
        } else {
          marks.push({ side: "R", t: t, type: "dup", pkt: d.pkt });
        }
        sendAck(t, d.bit, d.pkt);                      // always ack the bit received
      } else if (e.type === "ack") {
        if (e.data.bit === cur % 2) {
          timerToken++;                                // cancel timer
          cur++;
          if (cur >= total) { done = true; endTime = t; }
          else sendData(t);
        } else {
          e.data.ignored = true;                       // stale ack (premature timeout)
        }
      }
    }
    if (!done) endTime = tx.length ? tx[tx.length - 1].t1 : 0;

    var dataTx = tx.filter(function (x) { return x.kind === "D"; });
    return {
      tx: tx, marks: marks, endTime: endTime, completed: done,
      stats: {
        dataSent: dataTx.length,
        retrans: dataTx.filter(function (x) { return x.retrans; }).length,
        dataLost: dataTx.filter(function (x) { return x.lost; }).length,
        acksSent: tx.length - dataTx.length,
        acksLost: tx.filter(function (x) { return x.kind === "A" && x.lost; }).length,
        delivered: delivered
      }
    };
  }


  // Shared plumbing for the windowed protocols: event queue, lossy channel.
  function makeNet(p) {
    var n = { rnd: mulberry32(p.seed), tx: [], marks: [], events: [], order: 0 };
    n.msg = typeof p.message === "string" ? p.message : letters(p.packets);
    var sentData = {}, ackedFor = {};   // for the forced losses of the quiz (p.dropData / p.dropAck)
    n.push = function (t, type, data) { n.events.push({ t: t, o: n.order++, type: type, data: data }); };
    n.pop = function () {
      n.events.sort(function (x, y) { return x.t - y.t || x.o - y.o; });
      return n.events.shift();
    };
    n.data = function (t, pkt, seq, retrans) {
      var d = { kind: "D", bit: seq, pkt: pkt, t0: t, t1: t + p.delay,
                lost: p.dropData ? (!sentData[pkt] && p.dropData.indexOf(pkt) >= 0) : n.rnd() < p.lossData,
                retrans: retrans, ignored: false, ch: n.msg[pkt] };
      sentData[pkt] = true;
      n.tx.push(d);
      if (!d.lost) n.push(d.t1, "data", d);
      return d;
    };
    // pkt: the segment whose arrival triggered this ack
    n.ack = function (t, seq, pkt) {
      var a = { kind: "A", bit: seq, pkt: pkt, t0: t, t1: t + p.delay,
                lost: p.dropAck ? (!ackedFor[pkt] && p.dropAck.indexOf(pkt) >= 0) : n.rnd() < p.lossAck,
                retrans: false, ignored: false };
      ackedFor[pkt] = true;
      n.tx.push(a);
      if (!a.lost) n.push(a.t1, "ack", a);
      return a;
    };
    // generic segment (TCP): kind "D" goes left to right (client to server), "A" right to left;
    // arrives as an event of type "seg"
    n.segment = function (kind, t, extra) {
      var num = n.tx.length + 1;     // segments are numbered in order of transmission, retransmissions included
      var g = { kind: kind, t0: t, t1: t + p.delay, num: num, ignored: false, retrans: false, pkt: -1, bit: 0 };
      g.lost = n.rnd() < (kind === "D" ? p.lossData : p.lossAck) || !!p.dropSeg && p.dropSeg.indexOf(num) >= 0;
      for (var k in extra) g[k] = extra[k];
      n.tx.push(g);
      if (!g.lost) n.push(g.t1, "seg", g);
      return g;
    };
    // win (optional): {cells: [{n: packet number, st: state}], hi: highlighted packet number}
    n.mark = function (side, t, type, label, win, extra) {
      var m = { side: side, t: t, type: type, pkt: 0, label: label, win: win };
      for (var k in extra) m[k] = extra[k];
      n.marks.push(m);
    };
    // data.request(c) at the sender: window contents next to the lifeline, buffer of
    // the characters not yet requested further left
    n.request = function (t, a, win) {
      n.mark("S", t, "request", 'data.request("' + n.msg[a] + '")', win, { arrow: true, buf: bufferCells(n.msg, a + 1) });
    };
    n.result = function (done, endTime, delivered, corrupt) {
      var dataTx = n.tx.filter(function (x) { return x.kind === "D"; });
      if (!done) endTime = n.tx.length ? n.tx[n.tx.length - 1].t1 : 0;
      return {
        tx: n.tx, marks: n.marks, endTime: endTime, completed: done,
        stats: {
          dataSent: dataTx.length,
          retrans: dataTx.filter(function (x) { return x.retrans; }).length,
          dataLost: dataTx.filter(function (x) { return x.lost; }).length,
          acksSent: n.tx.length - dataTx.length,
          acksLost: n.tx.filter(function (x) { return x.kind === "A" && x.lost; }).length,
          delivered: delivered, corrupt: corrupt
        }
      };
    };
    return n;
  }

  /**
   * Go-back-n. p adds: sw (sender window), bits (sequence number bits),
   * interval (ms between two consecutive transmissions by the sender).
   * The receiver window is 1. Sequence numbers are really taken modulo 2^bits,
   * so a window that is too large produces wrong deliveries (counted in
   * stats.corrupt) instead of being silently correct.
   */
  function simulateGBN(p) {
    var net = makeNet(p), n = p.packets, N = p.sw, M = Math.pow(2, p.bits);
    var base = 0, sendPtr = 0, maxSent = -1, freeAt = 0, pumpPending = false, timerTok = 0;
    var expected = 0, delivered = 0, corrupt = 0, done = false, endTime = 0;

    function startTimer(t) { net.push(t + p.timeout, "timeout", ++timerTok); }
    function schedulePump(t) {
      if (pumpPending) return;
      pumpPending = true; net.push(Math.max(t, freeAt), "pump");
    }
    function limit() { return Math.min(base + N, n); }

    net.push(0, "pump"); pumpPending = true;
    while (net.events.length && !done && net.tx.length < MAX_TX) {
      var e = net.pop(), t = e.t;
      if (e.type === "pump") {
        pumpPending = false;
        if (sendPtr < limit()) {
          var a = sendPtr++, first = a > maxSent;
          net.data(t, a, a % M, !first);
          maxSent = Math.max(maxSent, a);
          if (first) {
            var cells = [];
            for (var w = base; w < limit(); w++) cells.push({ n: net.msg[w], i: w, st: w <= maxSent ? "sent" : "free" });
            net.request(t, a, { cells: cells, hi: a });
          }
          if (a === base) startTimer(t);
          freeAt = t + p.interval;
          if (sendPtr < limit()) schedulePump(freeAt);
        }
      } else if (e.type === "timeout") {
        if (e.data !== timerTok) continue;
        net.mark("S", t, "timeout", "timeout, go back to #" + (base + 1));
        sendPtr = base; schedulePump(t);
      } else if (e.type === "data") {
        var d = e.data;
        d.exp = expected % M;
        if (d.bit === expected % M) {
          var ind = 'data.indication("' + net.msg[d.pkt] + '")';
          if (d.pkt === expected) net.mark("R", t, "deliver", ind, undefined, { arrow: true });
          else { net.mark("R", t, "error", "WRONG: " + ind, undefined, { arrow: true }); corrupt++; }
          expected++; delivered++;
          net.ack(t, (expected - 1) % M, d.pkt);
        } else {
          net.mark("R", t, "dup", "out of order, discard",
                   { cells: [{ n: "?", i: expected, st: "missing" }], hi: expected });
          if (expected > 0) net.ack(t, (expected - 1) % M, d.pkt);
        }
      } else if (e.type === "ack") {
        var k = -1;
        for (var i = base; i <= maxSent; i++) if (i % M === e.data.bit) { k = i; break; }
        if (k < 0) { e.data.ignored = true; continue; }
        base = k + 1; sendPtr = Math.max(sendPtr, base);
        if (base >= n) { done = true; endTime = t; break; }
        if (base <= maxSent) startTimer(t); else timerTok++;
        schedulePump(t);
      }
    }
    return net.result(done, endTime, delivered, corrupt);
  }

  /**
   * Selective repeat. p adds: sw, rw (receiver window), bits, interval.
   * Acks are selective (ack k acknowledges only segment k); each segment has
   * its own timer; the receiver buffers out-of-order segments inside its window.
   */
  function simulateSR(p) {
    var net = makeNet(p), n = p.packets, N = p.sw, R = p.rw, M = Math.pow(2, p.bits);
    var base = 0, nextNew = 0, acked = {}, sent = {}, tok = {}, queue = [], inQueue = {};
    var freeAt = 0, pumpPending = false;
    var rbase = 0, buf = {}, delivered = 0, corrupt = 0, done = false, endTime = 0;

    function schedulePump(t) {
      if (pumpPending) return;
      pumpPending = true; net.push(Math.max(t, freeAt), "pump");
    }
    function enqueue(a) { if (!inQueue[a]) { inQueue[a] = true; queue.push(a); } }
    function fill(t) {
      while (nextNew < Math.min(base + N, n)) enqueue(nextNew++);
      if (queue.length) schedulePump(t);
    }
    function mod(x) { return ((x % M) + M) % M; }

    fill(0);
    while (net.events.length && !done && net.tx.length < MAX_TX) {
      var e = net.pop(), t = e.t;
      if (e.type === "pump") {
        pumpPending = false;
        while (queue.length) {
          var a = queue.shift(); inQueue[a] = false;
          if (acked[a]) continue;
          var first = !sent[a];
          net.data(t, a, a % M, !first); sent[a] = true;
          if (first) {
            var cells = [];
            for (var w = base; w < Math.min(base + N, n); w++)
              cells.push({ n: net.msg[w], i: w, st: acked[w] ? "acked" : sent[w] ? "sent" : "free" });
            net.request(t, a, { cells: cells, hi: a });
          }
          tok[a] = (tok[a] || 0) + 1;
          net.push(t + p.timeout, "timeout", { a: a, tok: tok[a] });
          freeAt = t + p.interval;
          if (queue.length) schedulePump(freeAt);
          break;
        }
      } else if (e.type === "timeout") {
        var a2 = e.data.a;
        if (acked[a2] || tok[a2] !== e.data.tok) continue;
        net.mark("S", t, "timeout", "timeout #" + (a2 + 1));
        enqueue(a2); schedulePump(t);
      } else if (e.type === "data") {
        var d = e.data, s = d.bit, dd = mod(s - rbase);
        d.exp = mod(rbase);
        if (dd < R) {
          var r = rbase + dd;
          if (buf[r] === undefined) {
            buf[r] = d.pkt;
            if (dd > 0) {
              var rc = [];
              for (var w2 = rbase; w2 < Math.min(rbase + R, n); w2++)
                rc.push({ n: buf[w2] !== undefined ? net.msg[buf[w2]] : "?", i: w2, st: buf[w2] !== undefined ? "got" : "missing" });
              net.mark("R", t, "buffer", "out of order, buffered", { cells: rc, hi: r });
            }
          } else net.mark("R", t, "dup", "duplicate, re-ack");
          net.ack(t, s, d.pkt);
          var k = 0;   // successive indications of one flush are drawn one interval apart
          while (buf[rbase] !== undefined) {
            var ind = 'data.indication("' + net.msg[buf[rbase]] + '")', tk = t + k++ * p.interval;
            if (buf[rbase] === rbase) net.mark("R", tk, "deliver", ind, undefined, { arrow: true });
            else { net.mark("R", tk, "error", "WRONG: " + ind, undefined, { arrow: true }); corrupt++; }
            delete buf[rbase]; rbase++; delivered++;
          }
        } else if (mod(rbase - s) >= 1 && mod(rbase - s) <= N) {
          net.mark("R", t, "dup", "old duplicate, re-ack"); net.ack(t, s, d.pkt);
        } else net.mark("R", t, "dup", "outside window, discard");
      } else if (e.type === "ack") {
        var k = -1;
        for (var i = base; i < nextNew; i++) if (i % M === e.data.bit && !acked[i]) { k = i; break; }
        if (k < 0) { e.data.ignored = true; continue; }
        acked[k] = true; tok[k] = (tok[k] || 0) + 1;
        while (acked[base]) base++;
        if (base >= n) { done = true; endTime = t; break; }
        fill(t);
      }
    }
    return net.result(done, endTime, delivered, corrupt);
  }


  var TCP_WIN = 65535, TCP_MSS = 1460;      // defaults of the window and MSS parameters

  // One segment as tcpdump prints it. tcpdump shows SYN and SYN+ACK with absolute
  // numbers and everything after them relative to the initial sequence numbers
  // (unless -S); a segment without data has no seq field.
  function tcpdump(seg, p, ackBase, seqBase) {
    var abs = seg.syn || !p.relative, parts = ["Flags [" + seg.flags + "]"];
    if (seg.syn) parts.push("seq " + seg.seq);
    else if (seg.len || seg.flags.indexOf("F") >= 0) {   // data: first:last+1; a FIN shows its sequence number
      var first = p.relative ? seg.seq - seqBase : seg.seq;
      parts.push("seq " + first + (seg.len ? ":" + (first + seg.len) : ""));
    }
    if (seg.flags.indexOf(".") >= 0) parts.push("ack " + (abs ? seg.ack : seg.ack - ackBase));
    parts.push("win " + seg.win);
    if (seg.syn) parts.push("options [mss " + seg.mss + "]");
    parts.push("length " + (seg.len || 0));
    return parts.join(", ");
  }

  /**
   * TCP connection establishment (three-way handshake, RFC 793). The client is
   * the left lifeline (segments of kind "D"), the server the right one ("A").
   * p: delay, lossData (client to server), lossAck (server to client),
   *    timeout (initial retransmission timer, doubled after each retransmission),
   *    retries (maximum retransmissions of the SYN / of the SYN+ACK),
   *    relative (1: tcpdump relative numbers, 0: absolute, like tcpdump -S), seed,
   *    cwin / swin (advertised windows), cmss / smss (MSS options),
   *    dropSeg (numbers, from 1, of the segments to lose, counted in order of
   *    transmission over both directions, retransmissions included),
   *    backoff (factor applied to the retransmission timer after each timeout),
   *    message (the string the server sends once the connection is established),
   *    interval (ms between two segments sent), fastrtx (duplicate ACKs that trigger
   *    a fast retransmit, 0 = off),
   *    close (1: the server closes the connection once its data is acknowledged),
   *    cdelay (ms between the client receiving the FIN and its application calling
   *    close(); 0: at once, so the ACK of the FIN and the client's FIN are one FIN+ACK
   *    segment, otherwise a separate ACK, then the FIN later),
   *    timewait (duration of TIME_WAIT, ms).
   * The MSS option announced by an end is the largest segment it accepts to
   * receive: the server sends segments of at most the client's MSS. There is no
   * negotiation. No congestion control: the sender is limited by the window the
   * client advertises. The client application reads data as soon as it is in order.
   */
  function simulateTCP(p) {
    var net = makeNet(p);
    var win = { D: p.cwin || TCP_WIN, A: p.swin || TCP_WIN }, mss = { D: p.cmss || TCP_MSS, A: p.smss || TCP_MSS };
    var cISN = Math.floor(net.rnd() * 4294967296), sISN = Math.floor(net.rnd() * 4294967296);
    var C = { state: "CLOSED", sent: 0, tok: 0, at: null, fsent: 0, ftok: 0, closedAt: null },
        S = { state: "LISTEN", sent: 0, tok: 0, at: null, fsent: 0, ftok: 0, twtok: 0, finAt: null, twAt: null };
    var msg = typeof p.message === "string" ? p.message : "", len = msg.length;
    var backoff = p.backoff || 2, interval = p.interval || 30, segSize = mss.D;   // the client's MSS limits what the server sends
    // server (sender): una = first unacknowledged byte, nxt = next byte to send, wnd = window advertised by the client
    var D = { una: 0, nxt: 0, wnd: win.D, rto: p.timeout, rtx: 0, tok: 0, armed: false, dup: 0, fr: false,
              freeAt: 0, pump: false, done: null, aborted: false };
    var R = { nxt: 0, got: {}, done: null };      // client (receiver): next byte expected, bytes held, in order or not

    function send(kind, t, flags, seq, ack, retrans) {
      var seg = { flags: flags, syn: flags.charAt(0) === "S", seq: seq, ack: ack, win: win[kind], mss: mss[kind] };
      return net.segment(kind, t, { retrans: retrans, seg: seg, label: tcpdump(seg, p, kind === "D" ? sISN : cISN, kind === "D" ? cISN : sISN) });
    }
    function cellChar(c) { return c === " " ? "\u00b7" : c; }
    function fmt(off) { return p.relative ? off + 1 : sISN + 1 + off; }          // byte offset as sequence number
    function trunc(x) { return x.length > 12 ? x.slice(0, 12) + "\u2026" : x; }

    function startTimer(t) { D.armed = true; net.push(t + D.rto, "dtimer", ++D.tok); }
    function stopTimer() { D.armed = false; D.tok++; }
    function schedulePump(t) { if (!D.pump) { D.pump = true; net.push(Math.max(t, D.freeAt), "dpump"); } }
    // sending window: bytes the receiver allows (sent: blue, not yet sent: dashed); the bytes beyond are the buffer
    function sendData(t, off, size, retrans) {
      var seg = { flags: off + size === len ? "P." : ".", syn: false, seq: sISN + 1 + off, ack: cISN + 1, win: win.A,
                  len: size, payload: msg.substr(off, size) };
      net.segment("A", t, { retrans: retrans, seg: seg, label: tcpdump(seg, p, cISN, sISN) });
      var cells = [], buf = [], end = Math.min(D.una + D.wnd, len), i;
      for (i = D.una; i < end; i++) cells.push({ n: cellChar(msg[i]), i: i, st: i < D.nxt ? "sent" : "free" });
      for (i = end; i < len; i++) buf.push({ n: cellChar(msg[i]), i: i, st: "buf" });
      net.mark("R", t, "window", "", { cells: cells, hr: [off, off + size], cap: 140, maxcw: 16, minw: 9,
        caption: "window " + fmt(D.una) + ":" + fmt(D.una + D.wnd) }, { buf: { cells: buf, hi: null, cap: 80, maxcw: 12, minw: 9 } });
    }
    function pump(t) {
      D.pump = false;
      if (D.aborted) return;
      var room = D.wnd - (D.nxt - D.una), left = len - D.nxt;
      if (room <= 0 || left <= 0) return;
      var size = Math.min(segSize, room, left), off = D.nxt;
      D.nxt += size;
      sendData(t, off, size, false);
      if (!D.armed) startTimer(t);
      D.freeAt = t + interval;
      if (D.wnd - (D.nxt - D.una) > 0 && len - D.nxt > 0) schedulePump(D.freeAt);
    }
    function retransmit(t) {
      sendData(t, D.una, Math.min(segSize, D.nxt - D.una), true);
      D.freeAt = Math.max(D.freeAt, t + interval);
    }
    function startData(t) {                       // the server application hands the string to TCP
      if (!len) { startClose(t); return; }
      net.mark("R", t, "request", 'send("' + trunc(msg) + '")', undefined, { arrow: true, inward: true, title: 'send("' + msg + '")' });
      schedulePump(t);
    }
    // ---- connection release: the server closes first (active close), the client follows (passive close)
    function sendServerFin(t) {                   // FIN: carries an ACK too, tcpdump prints it [F.]
      var retrans = S.fsent++ > 0;
      send("A", t, "F.", sISN + 1 + len, cISN + 1, retrans);
      net.push(t + p.timeout * Math.pow(backoff, S.fsent - 1), "sftimer", ++S.ftok);
    }
    function startClose(t) {                      // server application: close()
      if (!p.close) return;
      net.mark("R", t, "request", "close()", undefined, { arrow: true, inward: true });
      setState("R", S, t, "FIN_WAIT_1");
      S.finAt = t;
      sendServerFin(t);
    }
    function enterTimeWait(t) {                   // ACK of the client's FIN, then wait before forgetting the connection
      setState("R", S, t, "TIME_WAIT");
      send("A", t, ".", sISN + 2 + len, cISN + 2, false);
      net.push(t + p.timewait, "twtimer", ++S.twtok);
    }
    function serverRelease(t, g, q) {
      var isFin = q.flags.indexOf("F") >= 0, finAcked = q.ack === sISN + 2 + len;
      if (S.state === "FIN_WAIT_1") {
        if (!finAcked) { g.ignored = true; return; }
        S.ftok++;
        if (isFin) enterTimeWait(t);              // FIN+ACK: acknowledges our FIN and carries the client's FIN
        else setState("R", S, t, "FIN_WAIT_2");
      } else if (S.state === "FIN_WAIT_2") {
        if (isFin) enterTimeWait(t); else g.ignored = true;
      } else if (S.state === "TIME_WAIT") {
        if (isFin) {                              // our ACK was lost: acknowledge again, restart TIME_WAIT
          net.mark("R", t, "dup", "duplicate FIN, send ACK again");
          send("A", t, ".", sISN + 2 + len, cISN + 2, true);
          net.push(t + p.timewait, "twtimer", ++S.twtok);
        } else g.ignored = true;
      } else g.ignored = true;
    }
    function sendClientFin(t) {                   // FIN+ACK: the client's FIN, acknowledging the server's FIN
      var retrans = C.fsent++ > 0;
      send("D", t, "F.", cISN + 1, sISN + 2 + len, retrans);
      net.push(t + p.timeout * Math.pow(backoff, C.fsent - 1), "cftimer", ++C.ftok);
    }
    function clientFin(t, g, q) {
      var off = q.seq - (sISN + 1);
      if (off !== R.nxt) { g.ignored = true; return; }
      if (C.state === "ESTABLISHED") {
        net.mark("S", t, "deliver", "end of stream", undefined);
        if (p.cdelay > 0) {                       // the application closes later: ACK now, FIN later
          setState("S", C, t, "CLOSE_WAIT");
          send("D", t, ".", cISN + 1, sISN + 2 + len, false);
          net.push(t + p.cdelay, "cclose");
        } else { setState("S", C, t, "LAST_ACK"); sendClientFin(t); }
      } else if (C.state === "CLOSE_WAIT") {
        net.mark("S", t, "dup", "duplicate FIN, send ACK again");
        send("D", t, ".", cISN + 1, sISN + 2 + len, true);
      } else if (C.state === "LAST_ACK") {
        net.mark("S", t, "dup", "duplicate FIN, send FIN+ACK again");
        sendClientFin(t);
      } else g.ignored = true;
    }
    // client: store the bytes that fall in its window, show the window, deliver what is in order, acknowledge
    function clientData(t, g, q) {
      var off = q.seq - (sISN + 1), fresh = false, r0 = R.nxt, hiGot = -1, i;
      for (i = 0; i < q.len; i++) {
        var b = off + i;
        if (b >= R.nxt && b < R.nxt + win.D && R.got[b] === undefined) { R.got[b] = q.payload.charAt(i); fresh = true; }
      }
      var end = Math.min(r0 + win.D, len), cells = [];
      for (i = r0; i < end; i++) if (R.got[i] !== undefined) hiGot = i;
      for (i = r0; i < end; i++) {
        var has = R.got[i] !== undefined, hole = !has && i < hiGot;
        cells.push({ n: has ? cellChar(R.got[i]) : hole ? "?" : "", i: i, st: has ? "got" : hole ? "missing" : "free" });
      }
      var w = { cells: cells, hr: fresh ? [off, off + q.len] : null, cap: 140, maxcw: 16, minw: 9,
                caption: "window " + fmt(r0) + ":" + fmt(r0 + win.D) };
      var chunk = "";
      while (R.got[R.nxt] !== undefined) chunk += R.got[R.nxt++];
      if (chunk) net.mark("S", t, "deliver", 'read("' + trunc(chunk) + '")', w, { arrow: true, outward: true, title: 'read("' + chunk + '")' });
      else net.mark("S", t, fresh ? "buffer" : "dup", fresh ? "out of order, buffered" : "duplicate, discard", w);
      send("D", t, ".", cISN + 1, sISN + 1 + R.nxt, false);
      if (R.nxt === len && R.done === null) R.done = t;
    }
    function setState(side, who, t, state, note) {
      who.state = state;
      net.mark(side, t, "state", state + (note ? " " + note : ""));
    }
    function sendSyn(t) {                         // client: SYN, timer doubles at each retransmission
      var retrans = C.sent++ > 0;
      send("D", t, "S", cISN, 0, retrans);
      net.push(t + p.timeout * Math.pow(backoff, C.sent - 1), "ctimer", ++C.tok);
    }
    function sendSynAck(t) {                      // server: SYN+ACK, same backoff
      var retrans = S.sent++ > 0;
      send("A", t, "S.", sISN, cISN + 1, retrans);
      net.push(t + p.timeout * Math.pow(backoff, S.sent - 1), "stimer", ++S.tok);
    }

    net.mark("S", 0, "request", "connect()", undefined, { arrow: true });
    setState("S", C, 0, "SYN_SENT");
    net.mark("R", 0, "request", "listen()", undefined, { arrow: true, inward: true });
    net.mark("R", 0, "state", "LISTEN");
    sendSyn(0);

    while (net.events.length && net.tx.length < MAX_TX) {
      var e = net.pop(), t = e.t;
      if (e.type === "ctimer") {
        if (e.data !== C.tok || C.state !== "SYN_SENT") continue;
        net.mark("S", t, "timeout", "retransmission timer expires");
        if (C.sent - 1 >= p.retries) {
          setState("S", C, t, "CLOSED", "(connect() fails: timeout)");
          net.mark("S", t, "error", "");
        } else sendSyn(t);
      } else if (e.type === "stimer") {
        if (e.data !== S.tok || S.state !== "SYN_RCVD") continue;
        net.mark("R", t, "timeout", "retransmission timer expires");
        if (S.sent - 1 >= p.retries) setState("R", S, t, "LISTEN", "(gives up on this client)");
        else sendSynAck(t);
      } else if (e.type === "cclose") {
        if (C.state !== "CLOSE_WAIT") continue;
        net.mark("S", t, "request", "close()", undefined, { arrow: true });
        setState("S", C, t, "LAST_ACK");
        sendClientFin(t);
      } else if (e.type === "sftimer" || e.type === "cftimer") {
        var srv = e.type === "sftimer", who = srv ? S : C, side = srv ? "R" : "S";
        if (e.data !== who.ftok || who.state !== (srv ? "FIN_WAIT_1" : "LAST_ACK")) continue;
        net.mark(side, t, "timeout", "retransmission timer expires");
        if (who.fsent - 1 >= p.retries) { setState(side, who, t, "CLOSED", "(too many retransmissions)"); net.mark(side, t, "error", ""); }
        else if (srv) sendServerFin(t); else sendClientFin(t);
      } else if (e.type === "twtimer") {
        if (e.data !== S.twtok || S.state !== "TIME_WAIT") continue;
        setState("R", S, t, "CLOSED", "(TIME_WAIT over)"); S.twAt = t;
      } else if (e.type === "dpump") {
        pump(t);
      } else if (e.type === "dtimer") {
        if (e.data !== D.tok || !D.armed) continue;
        net.mark("R", t, "timeout", "retransmission timer expires (" + Math.round(D.rto) + " ms)");
        if (D.rtx >= p.retries) {
          D.aborted = true; stopTimer();
          setState("R", S, t, "CLOSED", "(too many retransmissions)");
          net.mark("R", t, "error", "");
        } else { D.rtx++; retransmit(t); D.rto *= backoff; startTimer(t); }
      } else if (e.type === "seg") {
        var g = e.data, q = g.seg;
        if (g.kind === "D") {                                     // arrives at the server
          if (q.syn) {
            if (S.state === "LISTEN") { setState("R", S, t, "SYN_RCVD"); S.sent = 0; sendSynAck(t); }
            else if (S.state === "SYN_RCVD") { net.mark("R", t, "dup", "duplicate SYN, resend SYN+ACK"); sendSynAck(t); }
            else { net.mark("R", t, "dup", "duplicate SYN, send ACK"); send("A", t, ".", sISN + 1, cISN + 1, true); }
          } else if (S.state === "SYN_RCVD" && q.ack === sISN + 1) {
            S.tok++; setState("R", S, t, "ESTABLISHED"); S.at = t;
            startData(t);
          } else if (S.state === "ESTABLISHED" && !D.aborted) {      // acknowledgement of data
            var a = q.ack - (sISN + 1);
            if (a > D.una && a <= D.nxt) {
              D.una = a; D.wnd = q.win; D.dup = 0; D.fr = false; D.rtx = 0; D.rto = p.timeout;
              if (D.una === len) { stopTimer(); D.done = t; net.mark("R", t, "state", "all data acknowledged"); startClose(t); }
              else { if (D.una < D.nxt) startTimer(t); else stopTimer(); schedulePump(t); }
            } else if (a === D.una && D.una < D.nxt) {
              if (++D.dup === p.fastrtx && !D.fr) {
                D.fr = true;
                net.mark("R", t, "timeout", p.fastrtx + " duplicate ACKs: fast retransmit");
                retransmit(t); startTimer(t);
              }
            } else g.ignored = true;
          } else if (S.state === "FIN_WAIT_1" || S.state === "FIN_WAIT_2" || S.state === "TIME_WAIT") serverRelease(t, g, q);
          else g.ignored = true;
        } else {                                                  // arrives at the client
          if (!q.syn) {
            if (q.flags.indexOf("F") >= 0) clientFin(t, g, q);
            else if (q.len && C.state === "ESTABLISHED") clientData(t, g, q);
            else if (C.state === "LAST_ACK" && q.ack === cISN + 2) { C.ftok++; setState("S", C, t, "CLOSED"); C.closedAt = t; }
            else g.ignored = true;
            continue;
          }
          if (C.state === "SYN_SENT" && q.ack === cISN + 1) {
            C.tok++; setState("S", C, t, "ESTABLISHED"); C.at = t;
            send("D", t, ".", cISN + 1, sISN + 1, false);
          } else if (C.state === "ESTABLISHED") {
            net.mark("S", t, "dup", "duplicate SYN+ACK, send ACK");
            send("D", t, ".", cISN + 1, sISN + 1, true);
          } else g.ignored = true;
        }
      }
    }

    var handshake = C.at !== null && S.at !== null;
    var released = (S.state === "TIME_WAIT" || S.state === "CLOSED") && C.closedAt !== null;
    var done = handshake && (len === 0 || D.done !== null) && (!p.close || released);
    var endTime = 0;
    net.marks.forEach(function (m) { endTime = Math.max(endTime, m.t); });
    net.tx.forEach(function (x) { endTime = Math.max(endTime, x.lost ? x.t0 : x.t1); });
    var sim = net.result(done, endTime, 0, 0);
    sim.roles = ["Client", "Server"];
    sim.layout = { W: 1080, xS: 350, xR: 830, mono: true, lostFrac: 0.95, arrowLen: 120, minWidth: 900 };
    // room for the labels of segments sent one interval apart, but a bounded height
    sim.scale = Math.max(0.1, Math.min(2, Math.max(14 / interval, 40 / p.delay), 2400 / Math.max(endTime, 1)));
    sim.tcp = { segSize: segSize, clientAt: C.at, serverAt: S.at, syns: C.sent, synacks: S.sent, clientState: C.state, serverState: S.state,
                handshake: handshake, released: released, finAt: S.finAt, closedAt: C.closedAt, len: len, ackedAt: D.done, deliveredAt: R.done, aborted: D.aborted,
                dataSegs: net.tx.filter(function (x) { return x.seg && x.seg.len; }).length,
                dataRetrans: net.tx.filter(function (x) { return x.seg && x.seg.len && x.retrans; }).length };
    return sim;
  }

  // ----------------------------------------------------------------- rendering

  var NS = "http://www.w3.org/2000/svg";
  function esc(s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;"); }

  // pixels per ms; windowed protocols need room for the back-to-back segments
  function scaleOf(p) {
    return Math.min(2, Math.max(0.4, Math.min(1.2, 70 / p.delay), p.interval ? 16 / p.interval : 0));
  }

  function drawDiagram(sim, p) {
    var wide = sim.marks.some(function (m) { return m.win || m.buf; });
    var windowed = sim.marks.some(function (m) { return m.side === "S" && m.win; });
    var L = sim.layout || {};
    var W = L.W || (windowed ? 920 : wide ? 880 : 640), xS = L.xS || (windowed ? 440 : wide ? 360 : 150), xR = L.xR || (windowed ? 650 : wide ? 570 : 490);
    var top = 50, bottom = 30, roles = sim.roles || ["Sender", "Receiver"];
    var scale = sim.scale || scaleOf(p);
    var tEnd = sim.marks.reduce(function (a, m) { return Math.max(a, m.t); }, sim.endTime);   // indications of a flush can be later
    var H = top + tEnd * scale + bottom + 20;
    var Y = function (t) { return top + t * scale; };
    var s = [];
    s.push('<svg class="pd-svg" data-scale="' + scale + '" data-tend="' + tEnd + '"' +
      (L.minWidth ? ' style="min-width:' + L.minWidth + 'px"' : "") + ' viewBox="0 0 ' + W + " " + H + '" width="100%" role="img" ' +
      'aria-label="Time sequence diagram">');
    s.push('<defs>' +
      '<marker id="pd-ah-D" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" class="pd-fill-D"/></marker>' +
      '<marker id="pd-ah-A" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" class="pd-fill-A"/></marker>' +
      '<marker id="pd-ah-P" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L10,5 L0,10 z" class="pd-fill-P"/></marker>' +
      '</defs>');
    // lifelines
    s.push('<text x="' + xS + '" y="20" class="pd-title" text-anchor="middle">' + roles[0] + '</text>');
    s.push('<text x="' + xR + '" y="20" class="pd-title" text-anchor="middle">' + roles[1] + '</text>');
    s.push('<line x1="' + xS + '" y1="' + (top - 15) + '" x2="' + xS + '" y2="' + (H - 10) + '" class="pd-life"/>');
    s.push('<line x1="' + xR + '" y1="' + (top - 15) + '" x2="' + xR + '" y2="' + (H - 10) + '" class="pd-life"/>');
    // time ticks (about 10 labels at most)
    var step = niceStep(tEnd / 8);
    for (var t = 0; t <= tEnd + 1e-9; t += step) {
      s.push('<text x="8" y="' + (Y(t) + 4) + '" class="pd-tick">' + Math.round(t) + ' ms</text>');
      s.push('<line x1="62" y1="' + Y(t) + '" x2="70" y2="' + Y(t) + '" class="pd-life"/>');
    }
    // packets
    sim.tx.forEach(function (x, i) {
      var from = x.kind === "D" ? xS : xR, to = x.kind === "D" ? xR : xS;
      var y0 = Y(x.t0), y1 = Y(x.t1);
      var frac = x.lost ? (L.lostFrac || 0.55) : 1;
      var xe = from + (to - from) * frac, ye = y0 + (y1 - y0) * frac;
      var cls = "pd-pkt pd-" + x.kind + (x.lost ? " pd-lost" : "") + (x.ignored ? " pd-ignored" : "");
      s.push('<g class="pd-item" data-y="' + y0.toFixed(1) + '">');
      s.push('<line x1="' + from + '" y1="' + y0 + '" x2="' + xe + '" y2="' + ye + '" class="' + cls + '"' +
        (x.lost ? "" : ' marker-end="url(#pd-ah-' + x.kind + ')"') + "/>");
      if (x.lost) {
        s.push('<path d="M' + (xe - 6) + "," + (ye - 6) + " l12,12 m0,-12 l-12,12" + '" class="pd-cross"/>');
      }
      if (x.num !== undefined) {
        s.push('<text x="' + (from + (to > from ? 7 : -7)) + '" y="' + (y0 + 11) + '" text-anchor="' + (to > from ? "start" : "end") +
          '" class="pd-segnum">#' + x.num + "</text>");
      }
      if (x.exp !== undefined && !x.lost) {      // receiver state when the segment arrives
        // right of the receiver, above the data.indication arrow (or the "duplicate" note)
        s.push('<g class="pd-item" data-y="' + y1.toFixed(1) + '"><text x="' + (xR + 9) + '" y="' + (y1 - (x.bit === x.exp ? 19 : 9)) +
          '" text-anchor="start" class="pd-exp">expects seq num ' + x.exp + "</text></g>");
      }
      var label = x.label !== undefined ? x.label : x.kind === "D" ? "D(" + x.bit + ") " + (x.ch !== undefined ? '"' + x.ch + '"' : "#" + (x.pkt + 1)) : "A(" + x.bit + ")";
      // keep text left-to-right: acks travel right-to-left, so flip their direction
      var ang = (to > from ? Math.atan2(y1 - y0, to - from) : Math.atan2(y0 - y1, from - to)) * 180 / Math.PI;
      var mx = from + (to - from) * frac / 2, my = y0 + (y1 - y0) * frac / 2;   // label centred on the drawn part
      s.push('<text transform="translate(' + mx + "," + (my - 5) + ") rotate(" + ang + ')" text-anchor="middle" class="pd-label' + (L.mono ? " pd-mono" : "") + '">' + esc(label) + "</text>");
      s.push("</g>");
    });
    // markers: service primitives (horizontal arrows), window / buffer contents, notes
    function cellsSvg(w, x0, y, rightAlign) {       // returns {svg, width}
      var cells = w.cells, cw = Math.min(w.maxcw || 22, Math.floor((w.cap || 110) / (cells.length || 1))), ch = 14, g = "";
      var width = cw * cells.length, xs = rightAlign ? x0 - width : x0;
      cells.forEach(function (c, i) {
        var cx = xs + i * cw, hi = (w.hi !== null && w.hi !== undefined && c.i === w.hi) || (w.hr && c.i >= w.hr[0] && c.i < w.hr[1]) ? " pd-w-hi" : "";
        g += '<rect x="' + cx + '" y="' + (y - ch / 2) + '" width="' + cw + '" height="' + ch + '" class="pd-w pd-w-' + c.st + hi + '"/>';
        if (cw >= (w.minw || 9)) g += '<text x="' + (cx + cw / 2) + '" y="' + (y + 3.5) + '" text-anchor="middle" class="pd-wn pd-w-' + c.st + '">' + esc(c.n) + "</text>";
      });
      if (w.caption && cells.length) g += '<text x="' + xs + '" y="' + (y - 10) + '" class="pd-cap">' + esc(w.caption) + "</text>";
      return { svg: g, width: width, x: xs };
    }
    function arrowSvg(xa, xb, y, txt, cls) {
      return '<line x1="' + xa + '" y1="' + y + '" x2="' + xb + '" y2="' + y + '" class="pd-prim" marker-end="url(#pd-ah-P)"/>' +
        '<text x="' + ((xa + xb) / 2) + '" y="' + (y - 5) + '" text-anchor="middle" class="pd-note ' + cls + '">' + txt + "</text>";
    }
    sim.marks.forEach(function (m) {
      var x = m.side === "S" ? xS : xR, y = Y(m.t), txt, cls = "pd-mark pd-m-" + m.type;
      if (m.label !== undefined) txt = esc(m.label);
      else if (m.type === "timeout") txt = "timeout";
      else if (m.type === "deliver") txt = "deliver #" + (m.pkt + 1);
      else txt = "duplicate, discard";
      var left = m.side === "S", g = m.title ? "<title>" + esc(m.title) + "</title>" : "", len = L.arrowLen || 130, c, ty = y + (m.type === "state" ? 16 : 4);
      if (!m.arrow && m.type !== "window") g += '<circle cx="' + x + '" cy="' + y + '" r="4" class="' + cls + '"/>';
      if (left) {
        // outward from the sender line: window contents, data.request arrow, buffer, note
        var edge = x - (m.win ? 9 : 3);
        if (m.win) { c = cellsSvg(m.win, edge, y, true); g += c.svg; edge = c.x - 3; }
        if (m.arrow) { g += m.outward ? arrowSvg(edge, edge - len, y, txt, cls) : arrowSvg(edge - len, edge, y, txt, cls); txt = ""; edge -= len + 8; }
        if (m.buf && m.buf.cells.length) { c = cellsSvg(m.buf, edge, y, true); g += c.svg; edge = c.x - 6; }
        if (txt) g += '<text x="' + (edge - (m.win || m.buf || m.arrow ? 0 : 6)) + '" y="' + ty + '" text-anchor="end" class="pd-note ' + cls + '">' + txt + "</text>";
      } else {
        // outward from the receiver line: data.indication arrow, window contents, note
        var redge = x + 9;
        if (m.arrow) { g += m.inward ? arrowSvg(x + len, x + 3, y, txt, cls) : arrowSvg(x + 3, x + len, y, txt, cls); txt = ""; redge = x + len + 8; }
        if (m.win) { c = cellsSvg(m.win, redge, y, false); g += c.svg; redge = c.x + c.width + 6; }
        if (m.buf && m.buf.cells.length) { c = cellsSvg(m.buf, redge, y, false); g += c.svg; redge = c.x + c.width + 6; }
        if (txt) g += '<text x="' + redge + '" y="' + ty + '" text-anchor="start" class="pd-note ' + cls + '">' + txt + "</text>";
      }
      s.push('<g class="pd-item" data-y="' + y.toFixed(1) + '">' + g + "</g>");
    });
    s.push("</svg>");
    return s.join("");
  }

  function niceStep(raw) {
    if (!(raw > 0)) return 1;
    var mag = Math.pow(10, Math.floor(Math.log10(raw)));
    var f = raw / mag;
    return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * mag;
  }

  // ------------------------------------------------------------------------ UI

  var CSS = [
    ".pd{font-family:inherit;max-width:700px;margin:1em 0}",
    ".pd-controls{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:.5em .9em;margin-bottom:.6em}",
    ".pd-controls label{display:flex;flex-direction:column;font-size:.85em}",
    ".pd-controls input{padding:.2em .3em;font:inherit;width:100%;box-sizing:border-box}",
    ".pd-buttons{display:flex;gap:.5em;margin:.4em 0;flex-wrap:wrap;align-items:center}",
    ".pd-buttons button{padding:.3em .9em;font:inherit;cursor:pointer}",
    ".pd-stats{font-size:.85em;margin:.4em 0;opacity:.85}",
    ".pd-err{color:#c0392b;font-size:.85em}",
    ".pd{--pd-D:#1f6feb;--pd-A:#1a8f3c;--pd-X:#d1242f;--pd-W:#b7791f;--pd-life:#888}",
    "@media (prefers-color-scheme:dark){.pd{--pd-D:#6cb2ff;--pd-A:#56d364;--pd-X:#ff7b72;--pd-W:#e3b341;--pd-life:#999}}",
    ".pd-svg{display:block;background:transparent}",
    ".pd-svg text{fill:currentColor;font-family:inherit}",
    ".pd-title{font-weight:bold;font-size:15px}",
    ".pd-tick{font-size:10px;opacity:.7}",
    ".pd-life{stroke:var(--pd-life);stroke-width:1.5;fill:none}",
    ".pd-pkt{stroke-width:2;fill:none}",
    ".pd-D{stroke:var(--pd-D)} .pd-A{stroke:var(--pd-A)}",
    ".pd-fill-D{fill:var(--pd-D)} .pd-fill-A{fill:var(--pd-A)}",
    ".pd-lost{stroke-dasharray:5 3}",
    ".pd-ignored{opacity:.55}",
    ".pd-cross{stroke:var(--pd-X);stroke-width:2.5;fill:none}",
    ".pd-svg .pd-label{font-size:11px}",
    ".pd-svg .pd-note{font-size:11px}",
    ".pd-svg text.pd-m-timeout{fill:var(--pd-W)} circle.pd-m-timeout{fill:var(--pd-W)}",
    ".pd-svg text.pd-m-deliver{fill:var(--pd-A)} circle.pd-m-deliver{fill:var(--pd-A)}",
    ".pd-svg text.pd-m-dup{fill:var(--pd-X)} circle.pd-m-dup{fill:var(--pd-X)}",
    ".pd-svg text.pd-m-buffer{fill:var(--pd-W)} circle.pd-m-buffer{fill:var(--pd-W)}",
    ".pd-svg text.pd-m-error{fill:var(--pd-X);font-weight:bold} circle.pd-m-error{fill:var(--pd-X)}",
    ".pd-svg rect.pd-w{stroke-width:1;fill:none} .pd-svg rect.pd-w-hi{stroke-width:2.5}",
    ".pd-svg .pd-wn{font-size:10px;font-weight:bold}",
    ".pd-svg .pd-prim{stroke:currentColor;stroke-width:1.5;fill:none} .pd-fill-P{fill:currentColor}",
    ".pd-svg .pd-label.pd-mono{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:9px}",
    ".pd-svg .pd-cap{font-size:8px;opacity:.7}",
    ".pd-svg text.pd-m-state{font-weight:bold}",
    ".pd-svg .pd-segnum{font-size:9px;opacity:.7}",
    ".pd-svg .pd-exp{font-size:10px;font-style:italic;opacity:.8}",
    ".pd-svg rect.pd-w-buf{stroke:var(--pd-life);fill:none} .pd-svg text.pd-w-buf{fill:currentColor}",
    ".pd-svg text.pd-m-request{fill:var(--pd-D)} circle.pd-m-request{fill:var(--pd-D)}",
    ".pd-svg rect.pd-w-sent{stroke:var(--pd-D);fill:var(--pd-D);fill-opacity:.15} .pd-svg text.pd-w-sent{fill:var(--pd-D)}",
    ".pd-svg rect.pd-w-acked,.pd-svg rect.pd-w-got{stroke:var(--pd-A);fill:var(--pd-A);fill-opacity:.15} .pd-svg text.pd-w-acked,.pd-svg text.pd-w-got{fill:var(--pd-A)}",
    ".pd-svg rect.pd-w-missing{stroke:var(--pd-X);fill:var(--pd-X);fill-opacity:.12} .pd-svg text.pd-w-missing{fill:var(--pd-X)}",
    ".pd-svg rect.pd-w-free{stroke:var(--pd-life);stroke-dasharray:2 2} .pd-svg text.pd-w-free{opacity:.6}",
    ".pd-legend{font-size:.8em;margin:.3em 0;opacity:.9}",
    ".pd-legend b{margin-right:.2em;padding:0 .3em;border:1px solid currentColor;border-radius:2px}",
    ".pd-legend .pd-lg-D{color:var(--pd-D)} .pd-legend .pd-lg-A{color:var(--pd-A)} .pd-legend .pd-lg-X{color:var(--pd-X)}",
    ".pd-warn{color:var(--pd-W);font-size:.85em}",
    ".pd-item{transition:opacity .15s}"
  ].join("\n");

  function injectCss() {
    if (document.getElementById("pd-css")) return;
    var st = document.createElement("style");
    st.id = "pd-css"; st.textContent = CSS;
    document.head.appendChild(st);
  }

  var F = {
    message:  { key: "message",  label: "Message to send (one character per packet)", def: "abcde", text: 1, attr: "message" },
    packets:  { key: "packets",  label: "Packets to send",       def: 5,   min: 1, max: 50,   step: 1,    attr: "packets", int: 1 },
    delay:    { key: "delay",    label: "One-way delay (ms)",    def: 100, min: 1, max: 2000, step: 10,   attr: "delay" },
    interval: { key: "interval", label: "Time between segments sent (ms)", def: 20, min: 1, max: 500, step: 5, attr: "interval" },
    sw:       { key: "sw",       label: "Sender window (packets)", def: 4, min: 1, max: 256,  step: 1,    attr: "window", int: 1 },
    rw:       { key: "rw",       label: "Receiver window (packets)", def: 4, min: 1, max: 256, step: 1,   attr: "recv-window", int: 1 },
    bits:     { key: "bits",     label: "Sequence number bits",  def: 3,   min: 1, max: 8,    step: 1,    attr: "bits", int: 1 },
    lossData: { key: "lossData", label: "Data loss probability", def: 0.2, min: 0, max: 0.95, step: 0.05, attr: "loss-data" },
    lossAck:  { key: "lossAck",  label: "Ack loss probability",  def: 0.2, min: 0, max: 0.95, step: 0.05, attr: "loss-ack" },
    timeout:  { key: "timeout",  label: "Retransmission timer (ms)", def: null, min: 1, max: 10000, step: 10, attr: "timeout" },
    cwin:     { key: "cwin",     label: "Client window (bytes)", def: 65535, min: 1, max: 65535, step: 1, attr: "client-window", int: 1 },
    swin:     { key: "swin",     label: "Server window (bytes)", def: 65535, min: 1, max: 65535, step: 1, attr: "server-window", int: 1 },
    cmss:     { key: "cmss",     label: "Client MSS (bytes)", def: 1460, min: 1, max: 9000, step: 1, attr: "client-mss", int: 1 },
    smss:     { key: "smss",     label: "Server MSS (bytes)", def: 1460, min: 1, max: 9000, step: 1, attr: "server-mss", int: 1 },
    dropSeg:  { key: "dropSeg",  label: "Segments lost: numbers in order of transmission, e.g. 1,2,7", def: "1,2", text: 1, list: 1, attr: "lost-segments" },
    backoff:  { key: "backoff",  label: "Backoff factor of the retransmission timer", def: 2, min: 1, max: 10, step: 0.5, attr: "backoff" },
    fastrtx:  { key: "fastrtx",  label: "Fast retransmit after n duplicate ACKs (0 = off)", def: 3, min: 0, max: 10, step: 1, attr: "fast-retransmit", int: 1 },
    close:    { key: "close",    label: "Server closes after its data is acknowledged (1 = yes)", def: 1, min: 0, max: 1, step: 1, attr: "close", int: 1 },
    cdelay:   { key: "cdelay",   label: "Client calls close() after (ms; 0 = at once, FIN+ACK)", def: 0, min: 0, max: 20000, step: 100, attr: "client-close-delay" },
    timewait: { key: "timewait", label: "TIME_WAIT duration (ms)", def: 3000, min: 0, max: 20000, step: 500, attr: "time-wait" },
    retries:  { key: "retries",  label: "Maximum retransmissions of SYN / SYN+ACK", def: 3, min: 0, max: 8, step: 1, attr: "retries", int: 1 },
    relative: { key: "relative", label: "tcpdump numbers: 1 = relative, 0 = absolute (-S)", def: 1, min: 0, max: 1, step: 1, attr: "relative", int: 1 },
    seed:     { key: "seed",     label: "Random seed",           def: 1,   min: 0, max: 99999, step: 1,  attr: "seed", int: 1 }
  };
  function fields(names, over) {
    return names.split(" ").map(function (n) {
      var f = {}; for (var k in F[n]) f[k] = F[n][k];
      if (over && over[n]) for (k in over[n]) f[k] = over[n][k];
      return f;
    });
  }

  // Largest window sizes for which the protocol is correct with 2^bits sequence
  // numbers. GBN (receiver window 1): sw + 1 <= M. SR: a receiver must tell a
  // new segment from an old retransmission, which needs sw + max(sw, rw) <= M
  // (the usual sw + rw <= M when both windows are equal).
  function windowWarn(p, selective) {
    var M = Math.pow(2, p.bits), need = selective ? p.sw + Math.max(p.sw, p.rw) : p.sw + 1;
    if (need > M)
      return "Warning: " + (selective ? "sender window + max(sender window, receiver window)" : "sender window + 1") +
        " = " + need + " exceeds the number of sequence numbers (" + M + "): the protocol may deliver wrong data.";
    return "";
  }

  var CONFIGS = {
    abp: {
      fields: fields("message delay lossData lossAck timeout seed"),
      note: "Next to the sender: the characters still waiting in its buffer after each data.request. " +
        "<i>expects seq num n</i>: the sequence number the receiver expects when the segment arrives.",
      sim: simulate,
      defTimeout: function (v) { return 2 * v.delay + 20; },
      timeoutDeps: ["delay"]
    },
    gbn: {
      fields: fields("message delay interval sw bits lossData lossAck timeout seed", { message: { def: "abcdefghijkl" }, lossData: { def: 0.1 }, lossAck: { def: 0.1 } }),
      sim: simulateGBN,
      defTimeout: function (v) { return 2 * v.delay + v.sw * v.interval + 20; },
      timeoutDeps: ["delay", "interval", "sw"],
      windows: "gbn",
      warn: function (p) { return windowWarn(p, false); }
    },
    tcp: {
      wide: true,
      fields: fields("message delay interval cmss smss cwin swin dropSeg lossData lossAck timeout backoff retries fastrtx close cdelay timewait relative seed", {
        message: { label: "String sent by the server (bytes)", def: "Hello, TCP world!", minlen: 0, maxlen: 60 },
        interval: { def: 30 },
        cmss: { def: 4 }, cwin: { def: 12 }, dropSeg: { def: "1,7" },
        lossData: { label: "Random loss probability, client to server", def: 0 },
        lossAck: { label: "Random loss probability, server to client", def: 0 },
        timeout: { label: "Initial retransmission timer (ms)", def: 1000 },
        retries: { label: "Maximum retransmissions (SYN, SYN+ACK, data, FIN)" } }),
      sim: simulateTCP,
      timeoutDeps: [],
      note: "Segments are labelled like <i>tcpdump</i> output. <i>S</i> = SYN, <i>.</i> = ACK. " +
        "<i>#n</i> numbers the segments in order of transmission (retransmissions included): list the ones to lose in the field above. " +
        "Server (sender), right: the window it may use (blue = sent, not acknowledged; dashed = may be sent; <i>·</i> = space) and the bytes still in its buffer. " +
        "Client (receiver), left: the window it accepts (green = received, red <i>?</i> = missing). " +
        "Release: <i>[F.]</i> is a FIN (with ACK); the client's <i>[F.]</i> acknowledges the server's FIN and carries its own FIN.",
      summary: function (sim, p) {
        var t = sim.tcp, lost = sim.tx.filter(function (x) { return x.lost; }).length;
        var head = t.handshake ? "Connection established: the client at t = " + Math.round(t.clientAt) + " ms, the server at t = " + Math.round(t.serverAt) + " ms."
          : "Connection not established (client " + t.clientState + ", server " + t.serverState + ").";
        var data = !t.handshake || !t.len ? "" : t.aborted ? " Transfer aborted after too many retransmissions."
          : " The " + t.len + " bytes are acknowledged at t = " + Math.round(t.ackedAt) + " ms (" + t.dataSegs + " data segments of at most " + t.segSize +
            " bytes, the client's MSS, " + t.dataRetrans + " of them retransmissions).";
        var rel = !t.handshake || !p.close || t.aborted ? "" : t.released
          ? " Connection released: the client is CLOSED at t = " + Math.round(t.closedAt) + " ms, the server in " + t.serverState + "."
          : " Release not completed (client " + t.clientState + ", server " + t.serverState + ").";
        return head + data + rel + " SYN sent " + t.syns + " time(s), SYN+ACK " + t.synacks + " time(s); " + lost + " segment(s) lost.";
      }
    },
    sr: {
      fields: fields("message delay interval sw rw bits lossData lossAck timeout seed", { message: { def: "abcdefghijkl" }, lossData: { def: 0.1 }, lossAck: { def: 0.1 } }),
      sim: simulateSR,
      defTimeout: function (v) { return 2 * v.delay + v.sw * v.interval + 20; },
      timeoutDeps: ["delay", "interval", "sw"],
      windows: "sr",
      warn: function (p) { return windowWarn(p, true); }
    }
  };

  // Progressive reveal: one one-way delay takes ~250 ms of wall-clock time.
  function animateReveal(out, p) {
    var items = out.querySelectorAll(".pd-item");
    var svg = out.querySelector("svg"), top = 50;
    var scale = svg && parseFloat(svg.getAttribute("data-scale")) || scaleOf(p);
    var tend = svg && parseFloat(svg.getAttribute("data-tend")) || 0;
    var t0 = performance.now(), speed = Math.max(p.delay / 250, tend / 12000);   // sim ms per wall ms, whole run in at most ~12 s
    Array.prototype.forEach.call(items, function (it) { it.style.opacity = 0; });
    var timer = setInterval(function () {
      var now = (performance.now() - t0) * speed, all = true;
      Array.prototype.forEach.call(items, function (it) {
        var tt = (parseFloat(it.getAttribute("data-y")) - top) / scale;
        if (tt <= now) it.style.opacity = 1; else all = false;
      });
      if (all) clearInterval(timer);
    }, 40);
    return timer;
  }

  function mountProtocol(cfg, el, opts) {
    injectCss();
    opts = opts || {};
    var FIELDS = cfg.fields, vals = {};
    FIELDS.forEach(function (f) {
      var v = opts[f.key];
      if (v === undefined) {
        var a = el.getAttribute("data-" + f.attr);
        if (a !== null) v = f.text ? a : parseFloat(a);
      }
      vals[f.key] = v === undefined ? f.def : v;
    });
    if (vals.message !== undefined && opts.message === undefined && el.getAttribute("data-message") === null) {
      var np = opts.packets !== undefined ? opts.packets : parseFloat(el.getAttribute("data-packets"));
      if (np >= 1) vals.message = letters(Math.min(50, Math.round(np)));   // data-packets given: generate a message
    }
    if (vals.timeout === null) vals.timeout = cfg.defTimeout(vals);
    var animate = opts.animate !== false && el.getAttribute("data-animate") !== "false";

    el.innerHTML = "";
    el.classList.add("pd");
    var controls = document.createElement("div"); controls.className = "pd-controls";
    var inputs = {};
    FIELDS.forEach(function (f) {
      var lab = document.createElement("label"); lab.textContent = f.label;
      var inp = document.createElement("input");
      if (f.text) inp.type = "text";
      else { inp.type = "number"; inp.min = f.min; inp.max = f.max; inp.step = f.step; }
      inp.value = vals[f.key];
      lab.appendChild(inp); controls.appendChild(lab); inputs[f.key] = inp;
    });
    var buttons = document.createElement("div"); buttons.className = "pd-buttons";
    var run = document.createElement("button"); run.textContent = "Run";
    var rnd = document.createElement("button"); rnd.textContent = "New random seed";
    buttons.appendChild(run); buttons.appendChild(rnd);
    var err = document.createElement("div"); err.className = "pd-err";
    var warn = document.createElement("div"); warn.className = "pd-warn";
    var stats = document.createElement("div"); stats.className = "pd-stats";
    var out = document.createElement("div");
    el.appendChild(controls); el.appendChild(buttons); el.appendChild(err); el.appendChild(warn);
    el.appendChild(stats); el.appendChild(out);
    if (cfg.wide) { el.style.maxWidth = "1100px"; out.style.overflowX = "auto"; }
    if (cfg.note) {
      var nt = document.createElement("div"); nt.className = "pd-legend"; nt.innerHTML = cfg.note;
      el.insertBefore(nt, out);
    }
    if (cfg.windows) {
      var lg = document.createElement("div"); lg.className = "pd-legend";
      lg.innerHTML = "Left of the sender: the buffer of characters not yet requested, the <i>data.request</i> arrow, " +
        "and the sender window, drawn each time a packet is placed in it: " +
        "<span class='pd-lg-D'><b>c</b>sent, not yet acknowledged</span> " +
        (cfg.windows === "sr" ? "<span class='pd-lg-A'><b>c</b>acknowledged</span> " : "") +
        "<span><b style='border-style:dashed'>c</b>not sent yet</span>. " +
        "Right of the receiver: the <i>data.indication</i> arrow and, above it, <i>expects seq num n</i>; when a segment " +
        "arrives out of order, the receiver window: " +
        (cfg.windows === "sr" ? "<span class='pd-lg-A'><b>c</b>received, buffered</span> " : "") +
        "<span class='pd-lg-X'><b>?</b>missing" + (cfg.windows === "sr" ? "" : " (expected next)") + "</span>. " +
        "The packet that triggered the display has a thick border.";
      el.insertBefore(lg, out);
    }

    var timer = null;

    function read() {
      var p = {}, bad = [];
      FIELDS.forEach(function (f) {
        if (f.list) {
          var items = inputs[f.key].value.split(/[\s,;]+/).filter(Boolean), nums = items.map(Number);
          if (nums.some(function (v) { return !(v >= 1) || v !== Math.floor(v); })) bad.push(f.label + ": positive integers separated by commas expected");
          p[f.key] = nums;
          return;
        }
        if (f.text) {
          p[f.key] = inputs[f.key].value;
          var lo = f.minlen === undefined ? 1 : f.minlen, hi = f.maxlen || 50;
          if (p[f.key].length < lo || p[f.key].length > hi) bad.push(f.label + " must have " + lo + " to " + hi + " characters");
          return;
        }
        var v = parseFloat(inputs[f.key].value);
        if (isNaN(v) || v < f.min || v > f.max) bad.push(f.label + " must be in [" + f.min + ", " + f.max + "]");
        p[f.key] = f.int ? Math.round(v) : v;
      });
      if (bad.length) { err.textContent = bad.join("; "); return null; }
      err.textContent = "";
      if (p.message !== undefined) p.packets = p.message.length;
      return p;
    }

    function go() {
      var p = read(); if (!p) return;
      var sim = cfg.sim(p);
      out.innerHTML = drawDiagram(sim, p);
      var st = sim.stats;
      warn.textContent = cfg.warn ? cfg.warn(p) : "";
      stats.textContent = (sim.completed ? "Transfer complete" : "Transfer not completed (stuck or too many transmissions)") +
        " at t = " + Math.round(sim.endTime) + " ms. Data segments sent: " + st.dataSent +
        " (" + st.retrans + " retransmissions, " + st.dataLost + " lost). Acks sent: " + st.acksSent +
        " (" + st.acksLost + " lost). Packets delivered: " + st.delivered + "/" + p.packets + "." +
        (st.corrupt ? " Wrong data delivered " + st.corrupt + " time(s)!" : "");
      if (cfg.summary) stats.textContent = cfg.summary(sim, p);
      if (timer) clearInterval(timer);
      timer = animate ? animateReveal(out, p) : null;
    }

    run.addEventListener("click", go);
    rnd.addEventListener("click", function () {
      inputs.seed.value = Math.floor(Math.random() * 100000); go();
    });
    FIELDS.forEach(function (f) {
      inputs[f.key].addEventListener("change", function () {
        if (f.key === "timeout") inputs.timeout.dataset.touched = "1";
        else if (cfg.timeoutDeps.indexOf(f.key) >= 0 && !inputs.timeout.dataset.touched) {
          var v = {};
          FIELDS.forEach(function (g) { v[g.key] = parseFloat(inputs[g.key].value); });
          if (!isNaN(v.delay) && !isNaN(v.interval || 0) && !isNaN(v.sw || 0)) inputs.timeout.value = cfg.defTimeout(v);
        }
        go();
      });
    });
    go();
  }

  function mountABP(el, opts) { mountProtocol(CONFIGS.abp, el, opts); }

  // ---------------------------------------------------------------------- quiz

  function pickDistinct(rnd, n, k) {
    var all = [], out = [];
    for (var i = 0; i < n; i++) all.push(i);
    for (i = 0; i < k; i++) out.push(all.splice(Math.floor(rnd() * all.length), 1)[0]);
    return out.sort(function (a, b) { return a - b; });
  }

  function list(a) { return a.map(function (x) { return "#" + (x + 1); }).join(", ") || "none"; }

  function qfields(names, over) {
    var o = { packets: { def: 5, max: 20 }, timeout: { def: null }, seed: { max: 99999 },
              lossData: { label: "Lost data segments: packet numbers, e.g. 1,7,9", attr: "lost-data", def: "2", list: 1 },
              lossAck: { label: "Lost acks: packet numbers, e.g. 3,4", attr: "lost-ack", def: "3", list: 1 } };
    for (var k in over) { o[k] = o[k] || {}; for (var j in over[k]) o[k][j] = over[k][j]; }
    var fs = fields(names, o);
    fs.forEach(function (f) { if (!f.list) f.int = 1; });
    return fs;
  }

  var WIN_INFO = " The sender transmits a new segment as soon as its window allows, but never more than one every " +
    "interval ms; the first segment leaves at t = 0. The receiver acknowledges immediately. ";

  var QUIZ = {
    abp: {
      fields: qfields("packets delay timeout lossData lossAck", { timeout: { def: 300, label: "Retransmission timer (ms, at least 2 x delay)" } }),
      minTimeout: function (p) { return 2 * p.delay; },
      info: function (p) {
        return "Sending " + p.packets + " packets with a one-way delay of " + p.delay + " ms and a retransmission timer of " +
          p.timeout + " ms. The first transmission of packet(s) <b>" + list(p.dropData) + "</b> and the first ack of packet(s) <b>" +
          list(p.dropAck) + "</b> are lost. ";
      },
      explain: function (p, sim) {
        var n = p.lossData + p.lossAck;
        return "The transfer takes " + Math.round(sim.endTime) + " ms: " + p.packets + " round-trips of " + 2 * p.delay +
          " ms, plus " + n + " timeout(s) of " + p.timeout + " ms (each lost segment or ack costs one " +
          "retransmission timer): " + p.packets + " x " + 2 * p.delay + " + " + n + " x " + p.timeout + " = " +
          Math.round(sim.endTime) + " ms.";
      },
      sim: simulate, pick: false
    },
    gbn: {
      fields: qfields("packets delay interval sw bits lossData lossAck timeout", { packets: { def: 6 }, sw: { def: 3 }, timeout: { label: "Retransmission timer (ms, default 2 x delay + window x interval + 20)" } }),
      minTimeout: function (p) { return 2 * p.delay + p.sw * p.interval; },
      warn: function (p) { return windowWarn(p, false); },
      info: function (p) {
        return "Go-back-n: " + p.packets + " packets, sender window " + p.sw + ", " + p.bits + "-bit sequence numbers, " +
          "one-way delay " + p.delay + " ms, one segment sent every " + p.interval + " ms at most, retransmission timer " + p.timeout + " ms." +
          WIN_INFO + "Acks are cumulative. There is one timer, for the oldest unacknowledged segment: it is started when that " +
          "segment is sent and restarted whenever an ack acknowledges new segments. On timeout all unacknowledged segments are resent. " +
          "Lost: the first transmission of segment(s) " + "<b>" + list(p.dropData) + "</b>" +
          " and the first ack sent in reaction to segment(s) <b>" + list(p.dropAck) + "</b>. ";
      },
      explain: function (p, sim) {
        return "The sender receives the ack of the last packet at " + Math.round(sim.endTime) + " ms (" +
          sim.stats.dataSent + " data segments sent, " + sim.stats.retrans + " of them retransmissions).";
      },
      sim: simulateGBN, pick: true
    },
    sr: {
      fields: qfields("packets delay interval sw rw bits lossData lossAck timeout", { packets: { def: 6 }, sw: { def: 3 }, rw: { def: 3 }, timeout: { label: "Retransmission timer (ms, default 2 x delay + window x interval + 20)" } }),
      minTimeout: function (p) { return 2 * p.delay + p.sw * p.interval; },
      warn: function (p) { return windowWarn(p, true); },
      info: function (p) {
        return "Selective repeat: " + p.packets + " packets, sender window " + p.sw + ", receiver window " + p.rw + ", " +
          p.bits + "-bit sequence numbers, one-way delay " + p.delay + " ms, one segment sent every " + p.interval +
          " ms at most, retransmission timer " + p.timeout + " ms." + WIN_INFO +
          "Acks are selective. Each segment has its own timer, started when it is sent; on timeout only that segment is " +
          "queued for retransmission. " +
          "Lost: the first transmission of segment(s) <b>" + list(p.dropData) + "</b>" +
          " and the first ack sent in reaction to segment(s) <b>" + list(p.dropAck) + "</b>. ";
      },
      explain: function (p, sim) {
        return "The sender receives the last ack at " + Math.round(sim.endTime) + " ms (" +
          sim.stats.dataSent + " data segments sent, " + sim.stats.retrans + " of them retransmissions).";
      },
      sim: simulateSR, pick: true
    }
  };

  function mountQuiz(q, el, opts) {
    injectCss();
    opts = opts || {};
    var FIELDS = q.fields, init = {};
    FIELDS.forEach(function (f) {
      var v = opts[f.key];
      if (v === undefined) { var a = el.getAttribute("data-" + f.attr); if (a !== null) v = f.list ? a : parseFloat(a); }
      else if (f.list) v = [].concat(v).join(",");
      init[f.key] = v === undefined ? f.def : v;
    });
    if (init.timeout === null) init.timeout = 2 * init.delay + (init.sw || 0) * (init.interval || 0) + 20;

    el.innerHTML = ""; el.classList.add("pd");
    var controls = document.createElement("div"); controls.className = "pd-controls";
    var inputs = {};
    FIELDS.forEach(function (f) {
      var lab = document.createElement("label"); lab.textContent = f.label;
      var inp = document.createElement("input");
      if (f.list) inp.type = "text";
      else { inp.type = "number"; inp.min = f.min; inp.max = f.max; inp.step = f.step; }
      inp.value = init[f.key];
      lab.appendChild(inp); controls.appendChild(lab); inputs[f.key] = inp;
    });
    var qd = document.createElement("div"); qd.className = "pd-buttons";
    var guessLab = document.createElement("label");
    guessLab.textContent = "Your prediction: total duration of the transfer (ms) ";
    var guess = document.createElement("input"); guess.type = "number"; guess.step = 10; guess.style.width = "8em";
    guessLab.appendChild(guess);
    var check = document.createElement("button"); check.textContent = "Check";
    var again = document.createElement("button"); again.textContent = "Random losses";
    qd.appendChild(guessLab); qd.appendChild(check); qd.appendChild(again);
    var err = document.createElement("div"); err.className = "pd-err";
    var msg = document.createElement("div"); msg.className = "pd-stats";
    var out = document.createElement("div");
    var info = document.createElement("div"); info.className = "pd-stats";
    el.appendChild(controls); el.appendChild(info); el.appendChild(qd); el.appendChild(err);
    el.appendChild(msg); el.appendChild(out);
    var timer = null, scenario = null;

    function parseList(text, max, label, bad) {
      var out = [];
      text.split(/[\s,;]+/).filter(Boolean).forEach(function (x) {
        var v = Number(x);
        if (!(v >= 1 && v <= max && v === Math.floor(v))) bad.push(label + ": '" + x + "' is not a packet number between 1 and " + max);
        else if (out.indexOf(v - 1) >= 0) bad.push(label + ": " + v + " appears twice");
        else out.push(v - 1);
      });
      return out.sort(function (a, b) { return a - b; });
    }

    function build() {
      var p = {}, bad = [];
      FIELDS.forEach(function (f) {
        if (f.list) return;
        var v = parseFloat(inputs[f.key].value);
        if (isNaN(v) || v < f.min || v > f.max) bad.push(f.label + " must be in [" + f.min + ", " + f.max + "]");
        p[f.key] = Math.round(v);
      });
      if (!bad.length) {
        p.dropData = parseList(inputs.lossData.value, p.packets, "Lost data segments", bad);
        p.dropAck = parseList(inputs.lossAck.value, p.packets, "Lost acks", bad);
      }
      if (!bad.length) {
        p.lossData = p.dropData.length; p.lossAck = p.dropAck.length;
        if (p.timeout < q.minTimeout(p)) bad.push("the timer must be at least " + q.minTimeout(p) + " ms so that the answer is well defined");
        var w = q.warn ? q.warn(p) : "";
        if (w) bad.push(w.replace("Warning: ", "") + " Choose smaller windows or more bits");
      }
      err.textContent = bad.join("; ");
      if (bad.length) return null;
      p.seed = 1;
      return p;
    }

    function newScenario() {
      if (timer) clearInterval(timer);
      out.innerHTML = ""; msg.textContent = ""; guess.value = "";
      var p = build(); if (!p) { scenario = null; info.textContent = ""; return; }
      scenario = p;
      info.innerHTML = q.info(p) + "How long (in ms) until the sender receives the acknowledgement of the last packet?";
    }

    check.addEventListener("click", function () {
      if (!scenario) return;
      var g = parseFloat(guess.value);
      if (isNaN(g)) { err.textContent = "Enter a prediction first."; return; }
      err.textContent = "";
      var p = scenario, sim = q.sim(p), ok = Math.abs(g - sim.endTime) < 0.5;
      msg.innerHTML = (ok ? "<b>Correct!</b> " : "<b>Not quite</b> (you said " + g + " ms). ") + q.explain(p, sim);
      out.innerHTML = drawDiagram(sim, p);
      if (timer) clearInterval(timer);
      timer = animateReveal(out, p);
    });
    again.addEventListener("click", function () {
      var n = parseFloat(inputs.packets.value);
      if (!(n >= 1)) return;
      function randomList(cur) {
        var k = Math.min(n, Math.max(1, cur.split(/[\s,;]+/).filter(Boolean).length)), all = [], out = [];
        for (var i = 1; i <= n; i++) all.push(i);
        while (k-- > 0) out.push(all.splice(Math.floor(Math.random() * all.length), 1)[0]);
        return out.sort(function (a, b) { return a - b; }).join(",");
      }
      inputs.lossData.value = randomList(inputs.lossData.value);
      inputs.lossAck.value = randomList(inputs.lossAck.value);
      newScenario();
    });
    FIELDS.forEach(function (f) { inputs[f.key].addEventListener("change", newScenario); });
    newScenario();
  }

  function mountABPQuiz(el, opts) { mountQuiz(QUIZ.abp, el, opts); }

  ProtoDemo.protocols.abp = mountABP;
  ProtoDemo.protocols["gbn-quiz"] = function (el, opts) { mountQuiz(QUIZ.gbn, el, opts); };
  ProtoDemo.protocols["sr-quiz"] = function (el, opts) { mountQuiz(QUIZ.sr, el, opts); };
  ProtoDemo.protocols.gbn = function (el, opts) { mountProtocol(CONFIGS.gbn, el, opts); };
  ProtoDemo.protocols.sr = function (el, opts) { mountProtocol(CONFIGS.sr, el, opts); };
  ProtoDemo.protocols.tcp = function (el, opts) { mountProtocol(CONFIGS.tcp, el, opts); };
  ProtoDemo.simulateTCP = simulateTCP;
  ProtoDemo.simulateGBN = simulateGBN;
  ProtoDemo.simulateSR = simulateSR;
  ProtoDemo.protocols["abp-quiz"] = mountABPQuiz;
  ProtoDemo.simulateABP = simulate;
  ProtoDemo.mount = function (name, el, opts) { return ProtoDemo.protocols[name](el, opts); };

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

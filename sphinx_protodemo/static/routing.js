/*
 * Routing protocol demos. Currently: basic distance vector ("dv").
 *
 * A small network of routers is drawn with the cost of each link. Every router
 * starts with an empty table. Click a router: it sends its distance vector (itself at
 * cost 0, plus the routes in its table) to its neighbours, which update their tables
 * (Bellman-Ford).
 *
 *   <div class="protocol-demo" data-protocol="dv"
 *        data-links="A-B:2, B-C:1, A-C:5"></div>
 *   <script src="routing.js"></script>
 *
 * The protocol logic is made of plain functions (parseTopology, makeSim, send,
 * deliver, ...) that do not touch the page, so that it can be tested outside a browser.
 */
(function (global) {
  "use strict";

  var ProtoDemo = global.ProtoDemo || (global.ProtoDemo = { protocols: {} });

  var INF = 16;   // a cost of 16 or more is unreachable, as in RIP
  var DEFAULT_LINKS = "A-B:2, A-C:5, B-C:1, B-D:3, C-E:2, D-E:1, D-F:4, E-F:2";
  var DEFAULT_POSITIONS = "A:70,180; B:230,60; C:230,300; D:470,60; E:470,300; F:630,180";

  // -------------------------------------------------------------------- topology

  /** "A-B:2, B-C:1" (+ optional "A:70,180; ...") -> {routers, links, pos, errors} */
  function parseTopology(linksText, posText) {
    var links = [], routers = [], errors = [], seen = {};
    String(linksText).split(/[,;\n]+/).forEach(function (item) {
      item = item.trim(); if (!item) return;
      var m = /^([A-Za-z0-9]+)\s*-\s*([A-Za-z0-9]+)\s*(?::\s*(\d+))?$/.exec(item);
      if (!m) { errors.push("Links: expected 'A-B:cost' (cost optional), got '" + item + "'"); return; }
      var a = m[1], b = m[2], c = m[3] === undefined ? 1 : parseInt(m[3], 10);
      if (a === b) { errors.push("Links: " + item + " connects a router to itself"); return; }
      if (!(c >= 1 && c < INF)) { errors.push("Links: the cost of " + a + "-" + b + " must be between 1 and " + (INF - 1)); return; }
      var key = a < b ? a + "-" + b : b + "-" + a;
      if (seen[key]) { errors.push("Links: " + key + " appears twice"); return; }
      seen[key] = 1;
      [a, b].forEach(function (r) { if (routers.indexOf(r) < 0) routers.push(r); });
      links.push({ a: a, b: b, cost: c, orig: c });
    });
    if (!links.length && !errors.length) errors.push("Links: give at least one link");
    if (routers.length > 8) errors.push("At most 8 routers");
    routers.sort();
    var pos = {}, ok = false;
    if (posText) {
      ok = true;
      String(posText).split(/;+/).forEach(function (item) {
        item = item.trim(); if (!item) return;
        var m = /^([A-Za-z0-9]+)\s*:\s*(\d+)\s*,\s*(\d+)$/.exec(item);
        if (!m) { errors.push("Positions: expected 'A:x,y', got '" + item + "'"); ok = false; return; }
        pos[m[1]] = { x: +m[2], y: +m[3] };
      });
      routers.forEach(function (r) { if (!pos[r]) ok = false; });
    }
    if (!ok) {   // circle layout
      pos = {};
      routers.forEach(function (r, i) {
        var ang = -Math.PI / 2 + 2 * Math.PI * i / routers.length;
        pos[r] = { x: Math.round(350 + 250 * Math.cos(ang)), y: Math.round(180 + 130 * Math.sin(ang)) };
      });
    }
    return { routers: routers, links: links, pos: pos, errors: errors };
  }

  function linkCost(net, a, b) {
    for (var i = 0; i < net.links.length; i++) {
      var l = net.links[i];
      if ((l.a === a && l.b === b) || (l.a === b && l.b === a)) return l.cost;
    }
    return null;
  }
  /** the neighbours of r over links that are up (a failed link has cost INF) */
  function neighbours(net, r) {
    var n = [];
    net.links.forEach(function (l) {
      if (l.cost >= INF) return;
      if (l.a === r) n.push(l.b); else if (l.b === r) n.push(l.a);
    });
    return n.sort();
  }
  function findLink(net, a, b) {
    for (var i = 0; i < net.links.length; i++) {
      var l = net.links[i];
      if ((l.a === a && l.b === b) || (l.a === b && l.b === a)) return l;
    }
    return null;
  }

  /** shortest path costs from every router (Dijkstra): {A: {A: 0, B: 2, ...}} (unreachable: absent) */
  function shortest(net) {
    var all = {};
    net.routers.forEach(function (src) {
      var dist = {}, done = {};
      dist[src] = 0;
      for (;;) {
        var u = null;
        Object.keys(dist).forEach(function (r) { if (!done[r] && (u === null || dist[r] < dist[u])) u = r; });
        if (u === null) break;
        done[u] = true;
        neighbours(net, u).forEach(function (v) {
          var c = dist[u] + linkCost(net, u, v);
          if (dist[v] === undefined || c < dist[v]) dist[v] = c;
        });
      }
      all[src] = dist;
    });
    return all;
  }

  // ------------------------------------------------------------------- protocol

  /** every routing table starts empty: a router only learns routes from the vectors it receives */
  function makeSim(net, opts) {
    var sim = { net: net, tables: {}, dirty: {}, changed: {}, auto: !!(opts && opts.auto), horizon: (opts && opts.horizon) || "none", sent: 0, delivered: 0, nextId: 1 };
    net.routers.forEach(function (r) {
      sim.tables[r] = {};
      sim.dirty[r] = true;      // has never sent its vector
      sim.changed[r] = {};
    });
    return sim;
  }

  /**
   * the distance vector of router r: itself at cost 0, then the routes of its table; [{dest, cost}] sorted by destination.
   * `to` is the neighbour the vector is for; it matters when sim.horizon is "split" (the routes whose next hop is that
   * neighbour are left out) or "poison" (they are advertised with cost INF instead). Without `to`: the full vector.
   */
  function vectorOf(sim, r, to) {
    var t = sim.tables[r], vec = [{ dest: r, cost: 0 }], h = sim.horizon;
    Object.keys(t).forEach(function (d) {
      if (to !== undefined && t[d].next === to && h !== "none") {
        if (h === "poison") vec.push({ dest: d, cost: INF, poisoned: true });
        return;   // split horizon: do not tell a neighbour about the routes learned from it
      }
      vec.push({ dest: d, cost: t[d].cost });
    });
    return vec.sort(function (a, b) { return a.dest < b.dest ? -1 : a.dest > b.dest ? 1 : 0; });
  }

  /** router r sends its vector to every neighbour (a different vector for each one with a split horizon); returns the messages */
  function send(sim, r) {
    var msgs = [];
    neighbours(sim.net, r).forEach(function (n) {
      msgs.push({ id: sim.nextId++, from: r, to: n, vec: vectorOf(sim, r, n) });
    });
    sim.sent += msgs.length;
    sim.dirty[r] = false;
    return msgs;
  }

  /**
   * the neighbour processes a received vector (Bellman-Ford):
   * cost to d via the sender = cost of the link + cost advertised by the sender.
   * returns {lines, changes, sent}: one line per destination, the table entries changed,
   * and the messages sent in reaction when triggered updates are on
   */
  function deliver(sim, msg) {
    var to = msg.to, from = msg.from, t = sim.tables[to], link = linkCost(sim.net, to, from), lines = [], changes = [];
    if (link === null || link >= INF) return { dropped: true, lines: [], changes: [], sent: [] };   // the link failed while the vector was in transit
    sim.delivered++;
    sim.changed[to] = {};
    msg.vec.forEach(function (e) {
      if (e.dest === to) return;
      var cand = Math.min(INF, link + e.cost), cur = t[e.dest], line = { dest: e.dest, link: link, adv: e.cost, cand: cand, cur: cur ? cur.cost : null, curNext: cur ? cur.next : null };
      if (!cur) {
        if (cand >= INF) { line.action = "ignored"; line.why = "unreachable: no route is created"; } else line.action = "new";
      }
      else if (cand < cur.cost) { line.action = "better"; }
      else if (cur.next === from && cand !== cur.cost) { line.action = "follow"; }   // news from the next hop always counts
      else { line.action = "keep"; }
      if (line.action === "new" || line.action === "better" || line.action === "follow") {
        t[e.dest] = { cost: cand, next: from };
        sim.changed[to][e.dest] = true;
        changes.push({ dest: e.dest, old: line.cur, cost: cand, via: from });
      }
      lines.push(line);
    });
    var sent = [];
    if (changes.length) {
      sim.dirty[to] = true;
      if (sim.auto) sent = send(sim, to);
    }
    return { lines: lines, changes: changes, sent: sent };
  }

  /**
   * the cost of the link a-b becomes `cost` (INF = the link fails). Its two routers notice at once:
   * a route whose next hop is the other end of the link costs (cost - old cost) more, and becomes
   * unreachable (INF) when the link fails; a direct route to the other end is used again if it is now cheaper.
   * Both routers have news for their neighbours. returns {old, cost, changes: [{router, dest, old, cost, via}], sent} or null
   */
  function setLinkCost(sim, a, b, cost) {
    var l = findLink(sim.net, a, b);
    if (!l || cost === l.cost) return null;
    cost = Math.min(INF, cost);
    var old = l.cost, changes = [], sent = [];
    l.cost = cost;
    [[l.a, l.b], [l.b, l.a]].forEach(function (p) {
      var x = p[0], y = p[1], t = sim.tables[x];
      sim.changed[x] = {};
      Object.keys(t).forEach(function (d) {
        var e = t[d];
        if (e.next !== y) return;
        var c = cost >= INF ? INF : old >= INF ? e.cost : Math.min(INF, e.cost - old + cost);
        if (c !== e.cost) { changes.push({ router: x, dest: d, old: e.cost, cost: c, via: y }); e.cost = c; sim.changed[x][d] = true; }
      });
      var direct = t[y];
      if (direct && cost < INF && direct.cost > cost) {   // the link is up again, or cheaper than the route used
        changes.push({ router: x, dest: y, old: direct.cost, cost: cost, via: y });
        t[y] = { cost: cost, next: y }; sim.changed[x][y] = true;
      }
      sim.dirty[x] = true;
    });
    if (sim.auto) [l.a, l.b].forEach(function (x) { if (cost < INF || sim.tables[x]) sent = sent.concat(send(sim, x)); });
    return { old: old, cost: cost, changes: changes, sent: sent, a: l.a, b: l.b };
  }

  /** every router sends its vector, all vectors are taken before any is processed (one synchronous round) */
  function round(sim) {
    var msgs = [], changes = 0;
    sim.net.routers.forEach(function (r) { msgs = msgs.concat(send(sim, r)); });
    msgs.forEach(function (m) { changes += deliver(sim, m).changes.length; });
    return { messages: msgs.length, changes: changes };
  }
  /** rounds until nothing changes; returns the number of rounds that changed something */
  function converge(sim, max) {
    var n = 0;
    while (n < (max || 50)) { var r = round(sim); if (!r.changes) break; n++; }
    return n;
  }

  /** table entries that differ from the shortest paths: [{router, dest, have, want}] */
  function wrongEntries(sim) {
    var best = shortest(sim.net), bad = [];
    sim.net.routers.forEach(function (r) {
      sim.net.routers.forEach(function (d) {
        if (d === r) return;   // a router has no route to itself in its table
        var want = best[r][d] === undefined || best[r][d] >= INF ? null : best[r][d], e = sim.tables[r][d], have = e && e.cost < INF ? e.cost : null;
        if (have !== want) bad.push({ router: r, dest: d, have: have, want: want });
      });
    });
    return bad;
  }

  /** follow the next hops from src to dst: {path, cost} or null (loop, or no route) */
  function route(sim, src, dst) {
    var path = [src], cur = src, cost = 0;
    while (cur !== dst) {
      var e = sim.tables[cur][dst];
      if (!e || e.cost >= INF || path.length > sim.net.routers.length) return null;
      cost += linkCost(sim.net, cur, e.next);
      cur = e.next; path.push(cur);
    }
    return { path: path, cost: cost };
  }

  // ------------------------------------------------------------------- rendering

  function esc(s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;"); }
  function cs(c) { return c === null || c === undefined ? "∞" : c; }
  function costText(c) { return c === null || c === undefined ? "∞" : c >= INF ? "∞" : c; }
  function vecText(vec) { return vec.map(function (e) { return e.dest + "=" + costText(e.cost); }).join(", "); }

  /** the text of a vector message, in rows of at most 4 entries: ["A=0 B=2 C=5 D=8", "E=3"] */
  function chipLines(vec) {
    var rows = [];
    for (var i = 0; i < vec.length; i += 4) rows.push(vec.slice(i, i + 4).map(function (e) { return e.dest + "=" + costText(e.cost); }).join(" "));
    return rows;
  }

  var R = 22;   // router radius

  function svgOf(net, id, opt) {
    opt = opt || {};
    var o = ['<svg class="rt-svg" viewBox="0 0 700 360" width="100%" style="max-width:720px" xmlns="http://www.w3.org/2000/svg">'];
    net.links.forEach(function (l, i) {
      var p = net.pos[l.a], q = net.pos[l.b], mx = (p.x + q.x) / 2, my = (p.y + q.y) / 2;
      o.push('<g class="rt-link' + (l.cost >= INF ? " rt-down" : "") + (opt.fixedLinks ? " rt-fixed" : "") + '" data-e="' + (l.a < l.b ? l.a + "-" + l.b : l.b + "-" + l.a) + '"' + (opt.fixedLinks ? "" : ' data-l="' + i + '" tabindex="0" role="button" aria-label="Link ' + esc(l.a) + "-" + esc(l.b) + ': change its cost"') + ">" +
        '<line class="rt-hit" x1="' + p.x + '" y1="' + p.y + '" x2="' + q.x + '" y2="' + q.y + '"/>' +
        '<line class="rt-vis" x1="' + p.x + '" y1="' + p.y + '" x2="' + q.x + '" y2="' + q.y + '"/>' +
        '<rect x="' + (mx - 12) + '" y="' + (my - 11) + '" width="24" height="22" rx="4" class="rt-cbg"/>' +
        '<text x="' + mx + '" y="' + (my + 5) + '" text-anchor="middle" class="rt-cost">' + costText(l.cost) + "</text></g>");
    });
    net.routers.forEach(function (r) {
      var p = net.pos[r];
      o.push('<g class="rt-node" data-r="' + esc(r) + '" tabindex="0" role="button" aria-label="Router ' + esc(r) + ': ' + (opt.label || "send its distance vector") + '">' +
        '<circle class="rt-circ" cx="' + p.x + '" cy="' + p.y + '" r="' + R + '"/>' +
        '<text class="rt-name" x="' + p.x + '" y="' + (p.y + 6) + '" text-anchor="middle">' + esc(r) + "</text>" +
        '<circle class="rt-dot" cx="' + (p.x + 17) + '" cy="' + (p.y - 17) + '" r="6"><title>The table changed (or the vector was never sent): this router has news for its neighbours</title></circle></g>');
    });
    o.push('<g id="rt-flights-' + id + '" style="pointer-events:none"></g>');
    o.push("</svg>");
    return o.join("");
  }

  function tablesHtml(sim) {
    var o = ['<div class="rt-tables">'];
    sim.net.routers.forEach(function (r) {
      o.push('<div class="rt-card" data-r="' + esc(r) + '"><h4>Router ' + esc(r) + (sim.dirty[r] ? ' <span class="rt-news" title="has news for its neighbours">●</span>' : "") + "</h4><table class='rt-t'><tr><th>to</th><th>cost</th><th>via</th></tr>");
      var dests = Object.keys(sim.tables[r]).sort();
      dests.forEach(function (d) {
        var e = sim.tables[r][d], ch = sim.changed[r][d];
        o.push("<tr" + (ch ? " class='rt-chg'" : "") + "><td>" + esc(d) + "</td><td" + (e.cost >= INF ? " class='rt-infc'" : "") + ">" + costText(e.cost) + "</td><td>" + esc(e.next) + "</td></tr>");
      });
      if (!dests.length) o.push("<tr class='rt-empty'><td colspan='3'>empty</td></tr>");
      o.push("</table></div>");
    });
    o.push("</div>");
    return o.join("");
  }

  function lineHtml(l, to, from) {
    var calc = esc(from) + "–" + esc(to) + " " + l.link + " + " + costText(l.adv) + " = <b>" + costText(l.cand) + "</b>";
    var cur = l.cur === null ? "no route yet" : "current " + costText(l.cur) + " via " + esc(l.curNext);
    var res = { new: "<span class='rt-up'>new route via " + esc(from) + "</span>", better: "<span class='rt-up'>better: update via " + esc(from) + "</span>",
      follow: "<span class='rt-up'>the next hop " + esc(from) + " changed its cost: update" + (l.cand >= INF ? " (route lost)" : "") + "</span>", keep: "keep", ignored: l.why }[l.action];
    return "<tr><td>" + esc(l.dest) + "</td><td>" + calc + "</td><td>" + cur + "</td><td>" + res + "</td></tr>";
  }

  // ------------------------------------------------------------- connectivity check

  /**
   * a packet from src to dst, forwarded hop by hop with next(router, dst) -> next hop or null. Result {status, path, at, to}:
   *   ok        delivered;
   *   noroute   the source has no route: the packet is not even sent;
   *   blackhole the packet is lost inside the network: a router on the way has no route (at), or the next hop (to) is reached over a failed link;
   *   loop      a router is visited twice (at); cycle: the routers of the loop.
   */
  function traceRoute(net, next, src, dst) {
    var path = [src], x = src, seen = {};
    seen[src] = true;
    for (var guard = 0; guard <= net.routers.length + 1; guard++) {
      if (x === dst) return { status: "ok", path: path };
      var n = next(x, dst);
      if (n === null || n === undefined) return { status: x === src ? "noroute" : "blackhole", path: path, at: x, why: "noroute" };
      var c = linkCost(net, x, n);
      if (c === null || c >= INF) return { status: "blackhole", path: path, at: x, to: n, why: "link" };
      path.push(n);
      if (seen[n]) return { status: "loop", path: path, at: n, cycle: path.slice(path.indexOf(n)) };
      seen[n] = true; x = n;
    }
    return { status: "loop", path: path, at: x, cycle: path.slice(-2) };
  }

  /** every ordered pair of routers: {results: {src: {dst: trace}}, counts: {ok, noroute, blackhole, loop}} */
  function connectivity(net, next) {
    var results = {}, counts = { ok: 0, noroute: 0, blackhole: 0, loop: 0 };
    net.routers.forEach(function (a) {
      results[a] = {};
      net.routers.forEach(function (b) {
        if (a === b) return;
        var t = traceRoute(net, next, a, b); results[a][b] = t; counts[t.status]++;
      });
    });
    return { results: results, counts: counts };
  }

  var CONN_SYMBOL = { ok: "\u2713", noroute: "\u2013", blackhole: "\u2716", loop: "\u21bb" };
  var CONN_TEXT = { ok: "delivered", noroute: "no route at the source", blackhole: "blackhole", loop: "loop" };

  function traceText(t, src, dst) {
    var p = t.path.map(esc).join(" \u2192 ");
    if (t.status === "ok") return "<b>" + esc(src) + " \u2192 " + esc(dst) + "</b>: " + p + ": <span class='rt-up'>delivered</span>.";
    if (t.status === "noroute") return "<b>" + esc(src) + " \u2192 " + esc(dst) + "</b>: <span class='rt-c-noroute'>no route</span>: " + esc(src) + " has no route to " + esc(dst) + ", the packet is not sent.";
    if (t.status === "blackhole") return "<b>" + esc(src) + " \u2192 " + esc(dst) + "</b>: " + p + ": <span class='rt-c-blackhole'>blackhole</span>: the packet is lost at " + esc(t.at) + (t.why === "link" ? ", its next hop " + esc(t.to) + " is behind a failed link" : ", which has no route to " + esc(dst)) + ".";
    return "<b>" + esc(src) + " \u2192 " + esc(dst) + "</b>: " + p + ": <span class='rt-c-loop'>loop</span>: the packet goes round " + t.cycle.map(esc).join(" \u2192 ") + " until its TTL expires.";
  }

  /**
   * "Check connectivity" for a simulation: the button shows a matrix (rows: source, columns: destination) coloured by the fate of the packet sent
   * from each router to each other router, kept up to date as the tables change; click a cell to draw the path on the network.
   * ctx: {net(), next()}: the current network and forwarding function; svg: the element holding the drawing.
   */
  function makeConn(btn, panel, svg, ctx) {
    var shown = false, sel = null;
    btn.textContent = "Check connectivity";
    panel.className = "rt-conn"; panel.style.display = "none";
    function clear() {
      Array.prototype.forEach.call(svg.querySelectorAll(".rt-path,.rt-loopl,.rt-drop"), function (g) { g.classList.remove("rt-path", "rt-loopl", "rt-drop"); });
    }
    function edge(a, b) { return svg.querySelector('.rt-link[data-e="' + (a < b ? a + "-" + b : b + "-" + a) + '"]'); }
    function update() {
      clear();
      if (!shown) return;
      var net = ctx.net(), m = connectivity(net, ctx.next()), o = ['<table class="rt-t rt-cm"><tr><th>from \\ to</th>'];
      net.routers.forEach(function (d) { o.push("<th>" + esc(d) + "</th>"); });
      o.push("</tr>");
      net.routers.forEach(function (a) {
        o.push("<tr><th>" + esc(a) + "</th>");
        net.routers.forEach(function (b) {
          if (a === b) { o.push("<td class='rt-c-self'>\u00b7</td>"); return; }
          var t = m.results[a][b];
          o.push("<td class='rt-c-" + t.status + (sel && sel.s === a && sel.d === b ? " rt-c-sel" : "") + "' data-s='" + esc(a) + "' data-d='" + esc(b) + "' tabindex='0' title='" + CONN_TEXT[t.status] + "'>" + CONN_SYMBOL[t.status] + "</td>");
        });
        o.push("</tr>");
      });
      o.push("</table>");
      var c = m.counts, tot = c.ok + c.noroute + c.blackhole + c.loop;
      o.push("<div class='rt-small'><span class='rt-c-ok'>" + CONN_SYMBOL.ok + "</span> delivered " + c.ok + " of " + tot + " &nbsp; <span class='rt-c-noroute'>" + CONN_SYMBOL.noroute + "</span> no route at the source (the packet is not sent): " + c.noroute +
        " &nbsp; <span class='rt-c-blackhole'>" + CONN_SYMBOL.blackhole + "</span> blackhole (the packet is lost on the way): " + c.blackhole + " &nbsp; <span class='rt-c-loop'>" + CONN_SYMBOL.loop + "</span> loop: " + c.loop + ". Click a cell to see the path.</div>");
      if (sel && m.results[sel.s] && m.results[sel.s][sel.d]) {
        var t2 = m.results[sel.s][sel.d];
        o.push("<div class='rt-conn-path'>" + traceText(t2, sel.s, sel.d) + "</div>");
      }
      panel.innerHTML = o.join("");
      if (sel && m.results[sel.s] && m.results[sel.s][sel.d]) {   // draw the path
        var t3 = m.results[sel.s][sel.d], i;
        for (i = 0; i + 1 < t3.path.length; i++) { var g = edge(t3.path[i], t3.path[i + 1]); if (g) g.classList.add("rt-path"); }
        if (t3.status === "blackhole" && t3.why === "link") { var gl = edge(t3.at, t3.to); if (gl) gl.classList.add("rt-path"); }
        if (t3.status === "loop") for (i = 0; i + 1 < t3.cycle.length; i++) { var gc = edge(t3.cycle[i], t3.cycle[i + 1]); if (gc) gc.classList.add("rt-loopl"); }
        var nd = t3.status === "ok" ? null : svg.querySelector('.rt-node[data-r="' + t3.at + '"]');
        if (nd) nd.classList.add("rt-drop");
      }
    }
    function pick(e) {
      var td = e.target; while (td && td !== panel && !(td.getAttribute && td.getAttribute("data-s"))) td = td.parentNode;
      if (td && td !== panel) { sel = { s: td.getAttribute("data-s"), d: td.getAttribute("data-d") }; update(); }
    }
    panel.addEventListener("click", pick);
    panel.addEventListener("keydown", function (e) { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pick(e); } });
    btn.addEventListener("click", function () {
      shown = !shown; panel.style.display = shown ? "" : "none";
      btn.textContent = shown ? "Hide connectivity check" : "Check connectivity";
      update();
    });
    return { update: update, reset: function () { sel = null; } };
  }

  var CSS = [
    ".rt{font-family:inherit;max-width:760px;margin:1em 0;--rt-link:#8a8a8a;--rt-up:#1a8f3c;--rt-msg:#1f6feb;--rt-news:#d1242f}",
    "@media (prefers-color-scheme:dark){.rt{--rt-link:#999;--rt-up:#56d364;--rt-msg:#6cb2ff;--rt-news:#ff7b72}}",
    ".rt-controls{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:.5em .9em;margin-bottom:.6em}",
    ".rt-controls label{display:flex;flex-direction:column;font-size:.85em}",
    ".rt-controls label.rt-wide{grid-column:1/-1}",
    ".rt-controls input,.rt-controls select{padding:.2em .3em;font:inherit;width:100%;box-sizing:border-box}",
    ".rt-err{color:var(--rt-news);font-size:.85em;white-space:pre-wrap}",
    ".rt-buttons{display:flex;gap:.5em;margin:.4em 0;flex-wrap:wrap;align-items:center}.rt-buttons button{padding:.3em .9em;font:inherit;cursor:pointer}",
    ".rt-status{font-size:.9em;margin:.4em 0}.rt-status .rt-ok{color:var(--rt-up);font-weight:700}",
    ".rt-small{font-size:.85em;opacity:.85}",
    ".rt-svg{display:block}.rt-svg text{fill:currentColor;font-family:inherit}",
    ".rt-link{cursor:pointer;outline:none}.rt-link .rt-vis{stroke:var(--rt-link);stroke-width:3}.rt-link .rt-hit{stroke:transparent;stroke-width:22;pointer-events:stroke}",
    ".rt-link.rt-fixed{cursor:default}.rt-link.rt-fixed .rt-hit{pointer-events:none}",
    ".rt-link.rt-fixed:hover .rt-vis{stroke:var(--rt-link);stroke-width:3}",
    ".rt-cbg{fill:Canvas;stroke:var(--rt-link)}.rt-cost{font-size:13px;font-weight:700}",
    ".rt-link:hover .rt-vis,.rt-link:focus .rt-vis,.rt-link.rt-sel .rt-vis{stroke:var(--rt-msg);stroke-width:5}.rt-link.rt-sel .rt-cbg{stroke:var(--rt-msg);stroke-width:2.5}",
    ".rt-link.rt-down .rt-vis{stroke:var(--rt-news);stroke-dasharray:7 6}.rt-link.rt-down .rt-cbg{stroke:var(--rt-news)}.rt-link.rt-down .rt-cost{fill:var(--rt-news)!important;font-size:16px}",
    ".rt-linkedit{display:none;align-items:center;gap:.5em;flex-wrap:wrap;margin:.4em 0;padding:.4em .7em;border:1px solid var(--rt-msg);border-radius:6px;font-size:.9em}",
    ".rt-linkedit.rt-open{display:flex}.rt-linkedit input{width:4.5em;padding:.2em .3em;font:inherit}.rt-linkedit button{padding:.25em .8em;font:inherit;cursor:pointer}",
    ".rt-link.rt-path .rt-vis{stroke:var(--rt-msg);stroke-width:6}.rt-node.rt-end .rt-circ{stroke:var(--rt-msg);stroke-width:5}",
    ".rt-conn{margin:.5em 0;padding:.4em .7em;border:1px solid rgba(128,128,128,.45);border-radius:8px;--rt-amber:#bf8700;--rt-loop:#8250df}",
    "@media (prefers-color-scheme:dark){.rt-conn{--rt-amber:#e3b341;--rt-loop:#bc8cff}}",
    ".rt-cm{width:auto;margin:.2em 0}.rt-cm th,.rt-cm td{text-align:center;min-width:2em;padding:.25em .5em;border:1px solid rgba(128,128,128,.35)}",
    ".rt-cm td[data-s]{cursor:pointer;font-weight:700}.rt-cm td.rt-c-ok{background:rgba(26,143,60,.28)}.rt-cm td.rt-c-noroute{background:rgba(191,135,0,.30)}",
    ".rt-cm td.rt-c-blackhole{background:rgba(209,36,47,.30)}.rt-cm td.rt-c-loop{background:rgba(130,80,223,.30)}.rt-cm td.rt-c-sel{outline:3px solid currentColor;outline-offset:-3px}",
    "span.rt-c-ok{color:var(--rt-up);font-weight:700}span.rt-c-noroute{color:var(--rt-amber);font-weight:700}span.rt-c-blackhole{color:var(--rt-news);font-weight:700}span.rt-c-loop{color:var(--rt-loop);font-weight:700}",
    ".rt-conn-path{margin:.4em 0;font-size:.92em}",
    ".rt-link.rt-down.rt-path .rt-vis{stroke:var(--rt-news)}.rt-link.rt-loopl .rt-vis{stroke:var(--rt-loop);stroke-width:6}.rt-node.rt-drop .rt-circ{stroke:var(--rt-news);stroke-width:6}",
    ".rt-h2{font-size:.85em;margin:.6em 0 .2em;opacity:.85}",
    ".rt-t td.rt-infc{color:var(--rt-news);font-weight:700}",
    ".rt-node{cursor:pointer;outline:none}.rt-circ{fill:Canvas;stroke:currentColor;stroke-width:2}.rt-name{font-size:18px;font-weight:700}",
    ".rt-node:hover .rt-circ,.rt-node:focus .rt-circ{stroke:var(--rt-msg);stroke-width:4}",
    ".rt-node.rt-sending .rt-circ{stroke:var(--rt-msg);stroke-width:5}",
    ".rt-dot{fill:var(--rt-news);stroke:Canvas;stroke-width:1.5;display:none}.rt-node.rt-news .rt-dot{display:block}",
    ".rt-chip rect{fill:var(--rt-msg);stroke:Canvas;stroke-width:1}.rt-chip text{fill:#fff!important;font-size:11px;font-weight:700;font-family:ui-monospace,Menlo,Consolas,monospace}",
    ".rt-tables{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:.6em;margin:.6em 0}",
    ".rt-card{border:1px solid rgba(128,128,128,.45);border-radius:8px;padding:0 .6em .4em}.rt-card h4{margin:.4em 0}",
    ".rt-news{color:var(--rt-news)}",
    ".rt-t{border-collapse:collapse;font-size:.88em;width:100%}.rt-t th,.rt-t td{border-bottom:1px solid rgba(128,128,128,.3);padding:.1em .4em;text-align:left}",
    ".rt-t tr.rt-chg td{background:rgba(26,143,60,.22);font-weight:700}.rt-t tr.rt-empty td{opacity:.6;font-style:italic}",
    ".rt-log{max-height:22em;overflow-y:auto;border:1px solid rgba(128,128,128,.35);border-radius:6px;padding:.3em .7em;font-size:.88em}",
    ".rt-log .rt-entry{margin:.5em 0;padding-bottom:.4em;border-bottom:1px dotted rgba(128,128,128,.4)}",
    ".rt-log table{border-collapse:collapse;margin:.2em 0;font-size:.95em}.rt-log td{padding:.05em .6em;border-bottom:1px solid rgba(128,128,128,.2)}",
    ".rt-up{color:var(--rt-up);font-weight:700}.rt-vec{font-family:ui-monospace,Menlo,Consolas,monospace}"
  ].join("\n");

  function injectCss() {
    if (typeof document === "undefined" || document.getElementById("rt-css")) return;
    var st = document.createElement("style");
    st.id = "rt-css"; st.textContent = CSS;
    document.head.appendChild(st);
  }

  // ------------------------------------------------------------------------ UI

  var FIELDS = [
    { key: "links", label: "Links: A-B:cost, … (up to 8 routers)", attr: "links", def: DEFAULT_LINKS, text: 1, wide: 1 },
    { key: "positions", label: "Positions (optional): A:x,y; B:x,y; … in a 700 × 360 area", attr: "positions", def: null, text: 1, wide: 1 },
    { key: "delay", label: "Transmission time of a vector (ms, 0 = instant)", attr: "delay", def: 700, min: 0, max: 5000, step: 50 },
    { key: "horizon", label: "Loop avoidance", attr: "horizon", def: "none", select: [["none", "none (basic distance vector)"], ["split", "split horizon"], ["poison", "split horizon with poisoned reverse"]] }
  ];
  var uid = 0;

  function mountDV(el, opts) {
    injectCss();
    opts = opts || {};
    var id = ++uid, vals = {}, inputs = {};
    FIELDS.forEach(function (f) {
      var v = opts[f.key];
      if (v === undefined) { var a = el.getAttribute("data-" + f.attr); if (a !== null) v = (f.text || f.select) ? a : parseFloat(a); }
      vals[f.key] = v === undefined ? f.def : v;
    });
    // triggered updates: no control on the page, only the attribute / option (data-auto="1")
    var autoVal = opts.auto !== undefined ? opts.auto : parseFloat(el.getAttribute("data-auto"));
    var auto = autoVal === 1 || autoVal === true;
    if (vals.positions === null) vals.positions = vals.links === DEFAULT_LINKS ? DEFAULT_POSITIONS : "";
    el.innerHTML = "";
    el.classList.add("rt");
    var controls = document.createElement("div"); controls.className = "rt-controls";
    FIELDS.forEach(function (f) {
      var lab = document.createElement("label"); lab.textContent = f.label;
      if (f.wide) lab.className = "rt-wide";
      var inp;
      if (f.select) {
        inp = document.createElement("select");
        f.select.forEach(function (o) { var op = document.createElement("option"); op.value = o[0]; op.textContent = o[1]; inp.appendChild(op); });
      } else {
        inp = document.createElement("input");
        if (f.text) inp.type = "text"; else { inp.type = "number"; inp.min = f.min; inp.max = f.max; inp.step = f.step; }
      }
      inp.value = vals[f.key] === null ? "" : vals[f.key];
      if (f.select && inp.value !== String(vals[f.key])) inp.value = f.def;   // unknown value in the attribute
      lab.appendChild(inp); controls.appendChild(lab); inputs[f.key] = inp;
      inp.addEventListener("change", reset);
    });
    var buttons = document.createElement("div"); buttons.className = "rt-buttons";
    var bAll = document.createElement("button"), bConv = document.createElement("button"), bReset = document.createElement("button");
    bAll.textContent = "Every router sends"; bConv.textContent = "Run until nothing changes"; bReset.textContent = "Reset";
    var bConn = document.createElement("button");
    buttons.appendChild(bAll); buttons.appendChild(bConv); buttons.appendChild(bConn); buttons.appendChild(bReset);
    var hint = document.createElement("div"); hint.className = "rt-small";
    hint.innerHTML = "<b>Click a router</b> to make it send its distance vector to its neighbours. Every routing table starts empty; a router advertises itself (cost 0) and the routes of its table. " +
      "A <span class='rt-news'>●</span> marks a router whose table changed since it last sent its vector. Green rows: entries changed by the last vector received. " +
      "<b>Click a link</b> to change its cost, or to make it fail (cost ∞ = 16): the two routers at its ends notice at once, the other routers only learn about it from the vectors they receive. " +
      "<i>Loop avoidance</i>: with a <b>split horizon</b> a router does not tell a neighbour about the routes it learned from that neighbour; with <b>poisoned reverse</b> it does, with cost ∞.";
    var err = document.createElement("div"); err.className = "rt-err";
    var netDiv = document.createElement("div"), status = document.createElement("div"); status.className = "rt-status";
    var panel = document.createElement("div"); panel.className = "rt-linkedit";
    panel.innerHTML = '<span class="rt-ltitle"></span> New cost (1 to ' + (INF - 1) + '): <input type="number" min="1" max="' + (INF - 1) + '" step="1" class="rt-lcost">' +
      ' <button type="button" class="rt-lset">Set cost</button> <button type="button" class="rt-lfail">Fail the link (∞)</button> <button type="button" class="rt-lclose">Close</button> <span class="rt-lerr rt-err"></span>';
    var tablesDiv = document.createElement("div"), logDiv = document.createElement("div"); logDiv.className = "rt-log";
    var connDiv = document.createElement("div");
    [controls, hint, buttons, err, netDiv, panel, status, connDiv, tablesDiv, logDiv].forEach(function (x) { el.appendChild(x); });

    var net = null, sim = null, flights = [], raf = null, flightG = null, epoch = 0, selLink = null;
    var conn = makeConn(bConn, connDiv, netDiv, { net: function () { return net; }, next: function () { return function (x, d) { var e = sim.tables[x][d]; return e && e.cost < INF ? e.next : null; }; } });

    function log(html) {
      var d = document.createElement("div"); d.className = "rt-entry"; d.innerHTML = html;
      logDiv.appendChild(d); logDiv.scrollTop = logDiv.scrollHeight;
    }
    function updateLinks() {
      Array.prototype.forEach.call(netDiv.querySelectorAll(".rt-link"), function (g) {
        var i = parseInt(g.getAttribute("data-l"), 10), l = net.links[i];
        g.classList.toggle("rt-down", l.cost >= INF);
        g.classList.toggle("rt-sel", i === selLink);
        g.querySelector(".rt-cost").textContent = costText(l.cost);
      });
      panel.classList.toggle("rt-open", selLink !== null);
      if (selLink !== null) {
        var l2 = net.links[selLink];
        panel.querySelector(".rt-ltitle").innerHTML = "<b>Link " + esc(l2.a) + "–" + esc(l2.b) + "</b>: " + (l2.cost >= INF ? "<span class='rt-news'>failed (∞)</span>" : "cost " + l2.cost) + ".";
        panel.querySelector(".rt-lset").textContent = l2.cost >= INF ? "Restore with this cost" : "Set cost";
        panel.querySelector(".rt-lfail").disabled = l2.cost >= INF;
      }
    }
    function refresh() {
      updateLinks();
      tablesDiv.innerHTML = tablesHtml(sim);
      Array.prototype.forEach.call(netDiv.querySelectorAll(".rt-node"), function (g) {
        g.classList.toggle("rt-news", !!sim.dirty[g.getAttribute("data-r")]);
      });
      var bad = wrongEntries(sim), moving = flights.length;
      status.innerHTML = (bad.length ? bad.length + " table entr" + (bad.length > 1 ? "ies are" : "y is") + " not yet the shortest path (missing or too costly)."
        : "<span class='rt-ok'>All routing tables hold the shortest paths.</span>") +
        " Vectors sent: " + sim.sent + (moving ? ", in transit: " + moving : "") + "." +
        (sim.horizon === "split" ? " Split horizon." : sim.horizon === "poison" ? " Split horizon with poisoned reverse." : "");
      conn.update();
    }
    function reset() {
      epoch++; flights = []; if (raf) cancelAnimationFrame(raf); raf = null;
      var n = parseTopology(inputs.links.value, inputs.positions.value);
      if (n.errors.length) { err.textContent = n.errors.join("\n"); return; }
      err.textContent = "";
      net = n; selLink = null; conn.reset();
      sim = makeSim(net, { auto: auto, horizon: inputs.horizon.value });
      netDiv.innerHTML = svgOf(net, id);
      flightG = netDiv.querySelector("#rt-flights-" + id);
      logDiv.innerHTML = "";
      refresh();
    }

    // ---- sending, with animated vectors
    function startFlight(msg) {
      var delay = Math.max(0, parseFloat(inputs.delay.value) || 0);
      if (delay === 0) { receive(msg); return; }
      var p = net.pos[msg.from], q = net.pos[msg.to], dx = q.x - p.x, dy = q.y - p.y, len = Math.sqrt(dx * dx + dy * dy) || 1;
      var ox = -dy / len * 12, oy = dx / len * 12;   // shift to the side so that opposite vectors do not overlap
      var g = document.createElementNS("http://www.w3.org/2000/svg", "g");
      g.setAttribute("class", "rt-chip");
      var rows = chipLines(msg.vec), w = Math.max.apply(null, rows.map(function (r) { return r.length; })) * 6.7 + 14, h = rows.length * 14 + 6;
      g.innerHTML = '<rect x="' + (-w / 2) + '" y="' + (-h / 2) + '" width="' + w + '" height="' + h + '" rx="5"/>' +
        rows.map(function (r, i) { return '<text x="0" y="' + (-h / 2 + 14 + i * 14 - 3) + '" text-anchor="middle">' + esc(r) + "</text>"; }).join("");
      flightG.appendChild(g);
      flights.push({ msg: msg, g: g, x1: p.x + ox, y1: p.y + oy, x2: q.x + ox, y2: q.y + oy, t0: performance.now(), dur: delay, epoch: epoch });
      if (!raf) raf = requestAnimationFrame(tick);
    }
    function tick(now) {
      raf = null;
      var done = [];
      flights = flights.filter(function (f) {
        var k = Math.min(1, (now - f.t0) / f.dur);
        f.g.setAttribute("transform", "translate(" + (f.x1 + (f.x2 - f.x1) * k) + "," + (f.y1 + (f.y2 - f.y1) * k) + ")");
        if (k >= 1) { done.push(f); return false; }
        return true;
      });
      done.forEach(function (f) { if (f.epoch === epoch) { if (f.g.parentNode) f.g.parentNode.removeChild(f.g); receive(f.msg); } });
      if (flights.length && !raf) raf = requestAnimationFrame(tick);
    }
    function receive(msg) {
      var r = deliver(sim, msg);
      if (r.dropped) {
        log("The vector of <b>" + esc(msg.from) + "</b> to <b>" + esc(msg.to) + "</b> (<span class='rt-vec'>" + esc(vecText(msg.vec)) + "</span>) is <span class='rt-news'>lost</span>: the link " + esc(msg.from) + "–" + esc(msg.to) + " failed while it was in transit.");
        refresh(); return;
      }
      var h = "<b>" + esc(msg.to) + "</b> receives the vector of <b>" + esc(msg.from) + "</b>: <span class='rt-vec'>" + esc(vecText(msg.vec)) + "</span>" +
        "<table>" + r.lines.map(function (l) { return lineHtml(l, msg.to, msg.from); }).join("") + "</table>" +
        (r.changes.length ? "" : "<span class='rt-small'>No change in the table of " + esc(msg.to) + ".</span>");
      if (r.sent.length) h += " <span class='rt-small'>Triggered update: " + esc(msg.to) + " sends its new vector to " + r.sent.map(function (m) { return esc(m.to); }).join(", ") + ".</span>";
      log(h);
      r.sent.forEach(startFlight);
      refresh();
    }
    function doSend(r) {
      var msgs = send(sim, r), groups = [], byText = {};
      msgs.forEach(function (m) {   // neighbours that get the same vector are listed together
        var k = vecText(m.vec);
        if (!byText[k]) { byText[k] = { text: k, to: [] }; groups.push(byText[k]); }
        byText[k].to.push(m.to);
      });
      var h = "<b>" + esc(r) + "</b> sends its vector ";
      if (groups.length === 1) h += "<span class='rt-vec'>" + esc(groups[0].text) + "</span> to " + groups[0].to.map(esc).join(", ") + ".";
      else h += "(a different one to each neighbour, " + (sim.horizon === "poison" ? "the routes learned from a neighbour are advertised back to it with cost \u221e" : "the routes learned from a neighbour are left out of the vector sent to it") + "):" +
        groups.map(function (g) { return "<br>\u2192 <b>" + g.to.map(esc).join(", ") + "</b>: <span class='rt-vec'>" + esc(g.text) + "</span>"; }).join("");
      log(h);
      var g = netDiv.querySelector('.rt-node[data-r="' + r + '"]');
      if (g) { g.classList.add("rt-sending"); setTimeout(function () { g.classList.remove("rt-sending"); }, 500); }
      msgs.forEach(startFlight);
      refresh();
    }

    function activate(g) {
      if (g.getAttribute("data-r")) { doSend(g.getAttribute("data-r")); return; }
      var i = parseInt(g.getAttribute("data-l"), 10);
      selLink = selLink === i ? null : i;
      if (selLink !== null) panel.querySelector(".rt-lcost").value = net.links[i].cost >= INF ? net.links[i].orig : net.links[i].cost;
      panel.querySelector(".rt-lerr").textContent = "";
      updateLinks();
    }
    function target(e) {
      var g = e.target; while (g && g !== netDiv && !(g.getAttribute && (g.getAttribute("data-r") || g.getAttribute("data-l")))) g = g.parentNode;
      return g && g !== netDiv ? g : null;
    }
    netDiv.addEventListener("click", function (e) { var g = target(e); if (g) activate(g); });
    netDiv.addEventListener("keydown", function (e) {
      if (e.key !== "Enter" && e.key !== " ") return;
      var g = target(e); if (g) { e.preventDefault(); activate(g); }
    });
    function changeLink(cost) {
      var l = net.links[selLink], was = l.cost, r = setLinkCost(sim, l.a, l.b, cost), name = "<b>" + esc(l.a) + "–" + esc(l.b) + "</b>";
      if (!r) { panel.querySelector(".rt-lerr").textContent = "The cost is already " + costText(cost) + "."; return; }
      var h = was >= INF ? "Link " + name + " is back, with cost " + r.cost + "." : r.cost >= INF ? "Link " + name + " <span class='rt-news'>fails</span> (cost ∞)." : "Link " + name + ": cost " + was + " \u2192 " + r.cost + ".";
      h += " <span class='rt-small'>" + esc(l.a) + " and " + esc(l.b) + " notice it at once; the other routers will only learn about it from vectors.</span>";
      if (r.changes.length) h += "<table>" + r.changes.map(function (c) {
        return "<tr><td><b>" + esc(c.router) + "</b></td><td>to " + esc(c.dest) + "</td><td>" + costText(c.old) + " \u2192 " + costText(c.cost) + "</td><td>" + (c.cost >= INF ? "<span class='rt-news'>unreachable</span>" : "") + " via " + esc(c.via) + "</td></tr>";
      }).join("") + "</table>";
      else h += " <span class='rt-small'>No route of " + esc(l.a) + " or " + esc(l.b) + " changes.</span>";
      if (r.sent.length) h += " <span class='rt-small'>Triggered updates: " + esc(l.a) + " and " + esc(l.b) + " send their vectors.</span>";
      log(h);
      r.sent.forEach(startFlight);
      panel.querySelector(".rt-lerr").textContent = "";
      if (cost < INF) panel.querySelector(".rt-lcost").value = cost;
      refresh();
    }
    panel.querySelector(".rt-lset").addEventListener("click", function () {
      var v = parseFloat(panel.querySelector(".rt-lcost").value);
      if (!(v >= 1 && v < INF) || v !== Math.floor(v)) { panel.querySelector(".rt-lerr").textContent = "The cost must be a whole number from 1 to " + (INF - 1) + "."; return; }
      changeLink(v);
    });
    panel.querySelector(".rt-lfail").addEventListener("click", function () { changeLink(INF); });
    panel.querySelector(".rt-lclose").addEventListener("click", function () { selLink = null; updateLinks(); });
    bAll.addEventListener("click", function () { if (sim) net.routers.forEach(doSend); });
    bConv.addEventListener("click", function () {
      if (!sim) return;
      epoch++; flights = []; flightG.innerHTML = "";   // vectors in transit are replaced by synchronous rounds
      var rounds = 0;
      for (;;) {
        var before = JSON.stringify(sim.tables), r = round(sim);
        if (JSON.stringify(sim.tables) === before) break;
        rounds++;
        log("Round " + rounds + ": every router sent its vector (" + r.messages + " messages); " + r.changes + " table entr" + (r.changes === 1 ? "y" : "ies") + " changed.");
        if (rounds >= 50) break;
      }
      log("Stable after " + rounds + " round(s): another vector from any router would change nothing.");
      refresh();
    });
    bReset.addEventListener("click", reset);
    reset();
  }

  // ================================================================= link state: flooding
  //
  // Every router describes its own links in a link state packet (LSP): origin, sequence
  // number, remaining lifetime and the list of (neighbour, cost). A router that originates an LSP sends it to its neighbours;
  // a router that receives one compares it with the copy in its database: a new or newer sequence number is
  // installed and flooded to every neighbour except the one it came from; the same or an older number is discarded.
  // As in IS-IS the packet carries a REMAINING LIFETIME that counts down to 0 (it starts at `lifetime` seconds); a copy whose
  // lifetime reaches 0 is removed from the database. For the demo it also loses `hop` seconds at each hop.

  /** the LSP content of router r: its links that are up, sorted by neighbour */
  function lspLinks(net, r) {
    var out = [];
    net.links.forEach(function (l) {
      if (l.cost >= INF) return;
      if (l.a === r) out.push({ to: l.b, cost: l.cost }); else if (l.b === r) out.push({ to: l.a, cost: l.rcost === undefined ? l.cost : l.rcost });   // l.rcost: asymmetric cost, from b to a
    });
    return out.sort(function (x, y) { return x.to < y.to ? -1 : x.to > y.to ? 1 : 0; });
  }
  function lsLinksText(links) { return links.map(function (l) { return l.to + ":" + l.cost; }).join(" "); }

  function makeLsSim(net, opts) {
    opts = opts || {};
    var sim = { net: net, db: {}, own: {}, changed: {}, lifetime: opts.lifetime || 60, hop: opts.hop === undefined ? 1 : opts.hop,
      time: 0, sent: 0, dup: 0, nextId: 1, rt: {}, rtChg: {} };
    net.routers.forEach(function (r) { sim.db[r] = {}; sim.own[r] = 0; sim.changed[r] = {}; sim.rt[r] = {}; sim.rtChg[r] = {}; });
    return sim;
  }

  function lsMessages(sim, from, lsp, except) {
    var msgs = [];
    neighbours(sim.net, from).forEach(function (n) {
      if (n === except) return;
      msgs.push({ id: sim.nextId++, from: from, to: n, lsp: { origin: lsp.origin, seq: lsp.seq, life: lsp.life, links: lsp.links } });
    });
    sim.sent += msgs.length;
    return msgs;
  }

  /** router r builds a new LSP (sequence number + 1, remaining lifetime = the full lifetime), stores it and sends it to its neighbours; returns the messages */
  function lsOriginate(sim, r) {
    var e = { origin: r, seq: ++sim.own[r], life: sim.lifetime, links: lspLinks(sim.net, r), from: r };
    sim.db[r][r] = e;
    sim.changed[r] = {}; sim.changed[r][r] = true;
    return lsMessages(sim, r, e);
  }

  /** a router receives an LSP: {action: new|newer|duplicate|older|expired, entry, forwarded: [messages], old} */
  function lsDeliver(sim, msg) {
    var to = msg.to, l = msg.lsp, cur = sim.db[to][l.origin], life = l.life - sim.hop;
    sim.changed[to] = {};
    if (life <= 0) return { action: "expired", life: life, old: cur || null, forwarded: [] };
    var action = !cur ? "new" : l.seq > cur.seq ? "newer" : l.seq === cur.seq ? "duplicate" : "older";
    if (action === "duplicate") sim.dup++;
    if (action === "duplicate" || action === "older") return { action: action, life: life, old: cur, forwarded: [] };
    var e = { origin: l.origin, seq: l.seq, life: life, links: l.links, from: msg.from };
    sim.db[to][l.origin] = e;
    sim.changed[to][l.origin] = true;
    return { action: action, life: life, entry: e, old: cur || null, forwarded: lsMessages(sim, to, e, msg.from) };
  }

  /** deliver messages and everything they trigger, in order of generation (breadth first); returns [{msg, res}] */
  function lsFlood(sim, msgs) {
    var queue = msgs.slice(), done = [];
    while (queue.length && done.length < 20000) {
      var m = queue.shift(), res = lsDeliver(sim, m);
      done.push({ msg: m, res: res });
      queue = queue.concat(res.forwarded);
    }
    return done;
  }

  /** time passes: every LSP of every database lifetime shrinks; those reaching 0 are removed; returns [{router, origin}] */
  function lsAdvance(sim, secs) {
    var gone = [];
    sim.time += secs;
    sim.net.routers.forEach(function (r) {
      sim.changed[r] = {};
      Object.keys(sim.db[r]).forEach(function (o) {
        var e = sim.db[r][o]; e.life -= secs;
        if (e.life <= 0) { delete sim.db[r][o]; gone.push({ router: r, origin: o }); }
      });
    });
    return gone;
  }

  /** entries that are missing or older than the latest LSP originated by their origin: [{router, origin, have, want}] */
  function lsStale(sim) {
    var out = [];
    sim.net.routers.forEach(function (x) {
      sim.net.routers.forEach(function (o) {
        var want = sim.own[o], e = sim.db[x][o];
        if (want > 0 && (!e || e.seq < want)) out.push({ router: x, origin: o, have: e ? e.seq : null, want: want });
      });
    });
    return out;
  }

  /**
   * Dijkstra on the database of router r: {dest: {cost, next}} (r itself excluded). A link u-v is used only if the LSPs of
   * both u and v list it (the two-way check), so a router whose LSP is not in the database is unreachable. Equal costs:
   * the first hop with the smallest name. Without its own LSP in the database a router knows no topology.
   */
  function lsSpf(sim, r) {
    var db = sim.db[r], dist = {}, next = {}, done = {}, out = {};
    if (!db[r]) return out;
    function adj(u) {
      return db[u].links.filter(function (l) { var b = db[l.to]; return b && b.links.some(function (x) { return x.to === u; }); });
    }
    dist[r] = 0;
    for (;;) {
      var u = null;
      Object.keys(dist).forEach(function (x) { if (!done[x] && (u === null || dist[x] < dist[u] || (dist[x] === dist[u] && x < u))) u = x; });
      if (u === null) break;
      done[u] = true;
      adj(u).forEach(function (l) {
        var v = l.to, c = dist[u] + l.cost, first = u === r ? v : next[u];
        if (done[v]) return;
        if (dist[v] === undefined || c < dist[v] || (c === dist[v] && first < next[v])) { dist[v] = c; next[v] = first; }
      });
    }
    Object.keys(dist).forEach(function (d) { if (d !== r) out[d] = { cost: dist[d], next: next[d] }; });
    return out;
  }

  /**
   * the links that the two-way check made Dijkstra ignore in router r: links listed by a router that r can reach, whose other end
   * has no LSP in the database ("missing") or does not list the link back ("oneway"): [{from, to, reason}]
   */
  function lsIgnored(sim, r) {
    var db = sim.db[r], out = [];
    if (!db[r]) return out;
    var reach = lsSpf(sim, r);
    [r].concat(Object.keys(reach)).sort().forEach(function (u) {
      db[u].links.forEach(function (l) {
        var b = db[l.to];
        if (!b) out.push({ from: u, to: l.to, reason: "missing" });
        else if (!b.links.some(function (x) { return x.to === u; })) out.push({ from: u, to: l.to, reason: "oneway" });
      });
    });
    return out;
  }

  /** run Dijkstra in every router; keeps the tables in sim.rt, marks the changed rows in sim.rtChg; returns [{router, dest, old, cost, next}] (cost null: route removed) */
  function lsUpdateRoutes(sim) {
    var changes = [];
    sim.net.routers.forEach(function (r) {
      var old = sim.rt[r], neu = (sim.ecmp ? lsSpfAll : lsSpf)(sim, r), chg = {};
      Object.keys(neu).concat(Object.keys(old)).forEach(function (d) {
        var a = old[d], b = neu[d];
        if (a && b && a.cost === b.cost && a.next === b.next && (a.nexts || []).join() === (b.nexts || []).join()) return;
        if (!a && !b) return;
        chg[d] = true;
        changes.push({ router: r, dest: d, old: a ? a.cost : null, oldNext: a ? a.next : null, oldNexts: a ? a.nexts : null, cost: b ? b.cost : null, next: b ? b.next : null, nexts: b ? b.nexts : null });
      });
      sim.rt[r] = neu; sim.rtChg[r] = chg;
    });
    changes.sort(function (x, y) { return x.router < y.router ? -1 : x.router > y.router ? 1 : x.dest < y.dest ? -1 : x.dest > y.dest ? 1 : 0; });
    return changes;
  }

  /** routes that are missing or costlier than the shortest path of the real network: [{router, dest, have, want}] */
  function lsWrongRoutes(sim) {
    var best = shortest(sim.net), out = [];
    sim.net.routers.forEach(function (r) {
      Object.keys(best[r]).forEach(function (d) {
        if (d === r) return;
        var e = sim.rt[r][d];
        if (!e || e.cost !== best[r][d]) out.push({ router: r, dest: d, have: e ? e.cost : null, want: best[r][d] });
      });
    });
    return out;
  }

  function lsTablesHtml(sim, opt) {
    opt = opt || {};
    var o = ['<div class="rt-tables rt-ls">'];
    sim.net.routers.forEach(function (r) {
      o.push('<div class="rt-card" data-r="' + esc(r) + '">');
      var os = opt.noDb ? [] : Object.keys(sim.db[r]).sort();
      if (!opt.noDb) o.push("<h4>Database of " + esc(r) + "</h4><table class='rt-t'><tr><th>origin</th><th>seq</th><th>lifetime</th><th>links</th></tr>");
      os.forEach(function (d) {
        var e = sim.db[r][d], old = e.life <= sim.lifetime * 0.25;
        o.push("<tr" + (sim.changed[r][d] ? " class='rt-chg'" : "") + "><td>" + esc(d) + "</td><td>" + e.seq + "</td><td" + (old ? " class='rt-infc'" : "") + ">" + e.life + "</td><td>" + esc(lsLinksText(e.links)) + "</td></tr>");
      });
      if (!os.length && !opt.noDb) o.push("<tr class='rt-empty'><td colspan='4'>empty</td></tr>");
      if (!opt.noDb) o.push("</table>");
      o.push("<h4 class='rt-h2'" + (opt.noDb ? " style='margin-top:.4em'" : "") + ">" + (opt.noDb ? "Router " + esc(r) + ": " : "") + "Routing table (Dijkstra" + (sim.ecmp ? ", ECMP" : "") + ")</h4><table class='rt-t'><tr><th>to</th><th>cost</th><th>via</th></tr>");
      var ds = Object.keys(sim.rt[r]).sort();
      ds.forEach(function (d) {
        var e = sim.rt[r][d];
        o.push("<tr" + (sim.rtChg[r][d] ? " class='rt-chg'" : "") + "><td>" + esc(d) + "</td><td>" + e.cost + "</td><td>" + (e.nexts ? e.nexts.map(esc).join(", ") : esc(e.next)) + "</td></tr>");
      });
      if (!ds.length) o.push("<tr class='rt-empty'><td colspan='3'>empty</td></tr>");
      o.push("</table></div>");
    });
    o.push("</div>");
    return o.join("");
  }

  var LS_FIELDS = [
    { key: "links", label: "Links: A-B:cost, … (up to 8 routers)", attr: "links", def: DEFAULT_LINKS, text: 1, wide: 1 },
    { key: "positions", label: "Positions (optional): A:x,y; B:x,y; … in a 700 × 360 area", attr: "positions", def: null, text: 1, wide: 1 },
    { key: "delay", label: "Transmission time of an LSP (ms, 0 = instant)", attr: "delay", def: 700, min: 0, max: 5000, step: 50 },
    { key: "lifetime", label: "Lifetime of an LSP (s)", attr: "lifetime", def: 60, min: 10, max: 3600, step: 10 },
    { key: "ecmp", label: "Dijkstra", attr: "ecmp", def: "0", select: [["0", "one next hop per destination"], ["1", "ECMP: all equal-cost next hops"]] }
  ];

  function mountLS(el, opts) {
    injectCss();
    opts = opts || {};
    var id = ++uid, vals = {}, inputs = {};
    LS_FIELDS.forEach(function (f) {
      var v = opts[f.key];
      if (v === undefined) { var a = el.getAttribute("data-" + f.attr); if (a !== null) v = (f.text || f.select) ? a : parseFloat(a); }
      if (f.select && v !== undefined) v = (v === true || v === 1 || v === "1" || v === "true") ? "1" : "0";
      vals[f.key] = v === undefined ? f.def : v;
    });
    if (vals.positions === null) vals.positions = vals.links === DEFAULT_LINKS ? DEFAULT_POSITIONS : "";
    el.innerHTML = "";
    el.classList.add("rt");
    var controls = document.createElement("div"); controls.className = "rt-controls";
    LS_FIELDS.forEach(function (f) {
      var lab = document.createElement("label"); lab.textContent = f.label;
      if (f.wide) lab.className = "rt-wide";
      var inp;
      if (f.select) {
        inp = document.createElement("select");
        f.select.forEach(function (o) { var op = document.createElement("option"); op.value = o[0]; op.textContent = o[1]; inp.appendChild(op); });
      } else {
        inp = document.createElement("input");
        if (f.text) inp.type = "text"; else { inp.type = "number"; inp.min = f.min; inp.max = f.max; inp.step = f.step; }
      }
      inp.value = vals[f.key] === null ? "" : vals[f.key];
      lab.appendChild(inp); controls.appendChild(lab); inputs[f.key] = inp;
      inp.addEventListener("change", reset);
    });
    var buttons = document.createElement("div"); buttons.className = "rt-buttons";
    var bAll = document.createElement("button"), bAge = document.createElement("button"), bReset = document.createElement("button");
    bAll.textContent = "Every router originates its LSP"; bAge.textContent = "Let time pass:"; bReset.textContent = "Reset";
    var secs = document.createElement("input"); secs.type = "number"; secs.min = 1; secs.max = 3600; secs.value = 10; secs.style.width = "4.5em"; secs.setAttribute("aria-label", "seconds");
    var secsLab = document.createElement("span"); secsLab.textContent = "s";
    var bConn = document.createElement("button");
    buttons.appendChild(bAll); buttons.appendChild(bAge); buttons.appendChild(secs); buttons.appendChild(secsLab); buttons.appendChild(bConn); buttons.appendChild(bReset);
    var hint = document.createElement("div"); hint.className = "rt-small";
    hint.innerHTML = "<b>Click a router</b> to make it originate a new link state packet (LSP): its name, a <b>sequence number</b> (one more each time), a <b>remaining lifetime</b> (full) and the list of its links. " +
      "It sends the LSP to its neighbours. A router that receives an LSP <b>installs and floods</b> it (to all neighbours except the sender) if the sequence number is new or higher than the one in its database, " +
      "and <b>discards</b> it otherwise. The lifetime counts down with time (and loses 1 s at each hop); a copy whose lifetime reaches 0 is removed. Whenever its database changes, a router runs <b>Dijkstra</b> on it to compute its <b>routing table</b> (with the ECMP option it keeps <b>all</b> the equal-cost next hops): a link is used only if the LSPs of both its ends list it, so a router whose LSP has not arrived is unreachable. Green rows: entries changed by the last LSP received.";
    var err = document.createElement("div"); err.className = "rt-err";
    var netDiv = document.createElement("div"), status = document.createElement("div"); status.className = "rt-status";
    var tablesDiv = document.createElement("div"), logDiv = document.createElement("div"); logDiv.className = "rt-log";
    var connDiv = document.createElement("div");
    [controls, hint, buttons, err, netDiv, status, connDiv, tablesDiv, logDiv].forEach(function (x) { el.appendChild(x); });

    var net = null, sim = null, flights = [], raf = null, flightG = null, epoch = 0, queue = [], draining = false;
    var conn = makeConn(bConn, connDiv, netDiv, { net: function () { return net; }, next: function () { return function (x, d) { var e = sim.rt[x][d]; return e ? e.next : null; }; } });

    function log(html) {
      var d = document.createElement("div"); d.className = "rt-entry"; d.innerHTML = html;
      logDiv.appendChild(d); logDiv.scrollTop = logDiv.scrollHeight;
    }
    function spf(who) {   // the routers in `who` have a new database: they run Dijkstra; log the two-way check and the routes that changed
      var ch = lsUpdateRoutes(sim), h = [];
      who.forEach(function (r) {
        var mine = ch.filter(function (c) { return c.router === r; }), ign = lsIgnored(sim, r), part = "<b>" + esc(r) + "</b> runs Dijkstra on its database";
        if (!sim.db[r][r]) { h.push(part + ": it has no LSP of its own yet, so it knows no topology."); return; }
        part += ". <i>Two-way check</i>: a link is used only if the LSPs of both ends list it";
        part += ign.length ? "; ignored: " + ign.map(function (g) {
          return esc(g.from) + "\u2013" + esc(g.to) + " (" + (g.reason === "missing" ? "the LSP of " + esc(g.to) + " is not in the database" : "the LSP of " + esc(g.to) + " does not list " + esc(g.from)) + ")";
        }).join(", ") : "; every link listed was confirmed by its other end";
        part += ". " + (mine.length ? "Routing table: " + mine.map(function (c) {
          return c.cost === null ? "route to " + esc(c.dest) + " lost" : (c.old === null ? "new route to " : "route to ") + esc(c.dest) + " " + (c.old === null ? "" : c.old + " \u2192 ") + c.cost + " via " + (c.nexts ? c.nexts.map(esc).join(", ") : esc(c.next));
        }).join(", ") + "." : "No change in the routing table.");
        h.push(part);
      });
      if (h.length) log("<span class='rt-small'>" + h.join("<br>") + "</span>");
    }
    function refresh() {
      tablesDiv.innerHTML = lsTablesHtml(sim);
      var bad = lsStale(sim), moving = flights.length, started = net.routers.some(function (r) { return sim.own[r] > 0; });
      status.innerHTML = "Time: " + sim.time + " s. " + (!started ? "No router has originated an LSP yet."
        : bad.length ? bad.length + " database entr" + (bad.length > 1 ? "ies are" : "y is") + " missing or older than the latest LSP of its origin."
        : "<span class='rt-ok'>Every database holds the latest LSP of every router that originated one.</span>") +
        (started ? (function () { var w = lsWrongRoutes(sim); return w.length ? " " + w.length + " route" + (w.length > 1 ? "s are" : " is") + " missing or not the shortest path." : " <span class='rt-ok'>All routing tables hold the shortest paths.</span>"; })() : "") +
        " LSPs sent: " + sim.sent + ", duplicates discarded: " + sim.dup + (moving ? ", in transit: " + moving : "") + ".";
      conn.update();
    }
    function reset() {
      epoch++; flights = []; queue = []; if (raf) cancelAnimationFrame(raf); raf = null;
      var n = parseTopology(inputs.links.value, inputs.positions.value);
      if (n.errors.length) { err.textContent = n.errors.join("\n"); return; }
      err.textContent = "";
      net = n; conn.reset();
      sim = makeLsSim(net, { lifetime: Math.max(10, parseFloat(inputs.lifetime.value) || 60) });
      sim.ecmp = inputs.ecmp.value === "1";
      netDiv.innerHTML = svgOf(net, id, { fixedLinks: true, label: "originate a new LSP" });
      flightG = netDiv.querySelector("#rt-flights-" + id);
      logDiv.innerHTML = "";
      refresh();
    }

    function startFlight(msg) {
      var delay = Math.max(0, parseFloat(inputs.delay.value) || 0);
      if (delay === 0) {   // instant: handled in order of generation, not recursively
        queue.push(msg);
        if (!draining) { draining = true; while (queue.length) receive(queue.shift()); draining = false; }
        return;
      }
      var p = net.pos[msg.from], q = net.pos[msg.to], dx = q.x - p.x, dy = q.y - p.y, len = Math.sqrt(dx * dx + dy * dy) || 1;
      var ox = -dy / len * 12, oy = dx / len * 12;
      var g = document.createElementNS("http://www.w3.org/2000/svg", "g");
      g.setAttribute("class", "rt-chip");
      var rows = ["LSP " + msg.lsp.origin, "seq " + msg.lsp.seq + " life " + msg.lsp.life, lsLinksText(msg.lsp.links)];
      var w = Math.max.apply(null, rows.map(function (r) { return r.length; })) * 6.7 + 14, h = rows.length * 14 + 6;
      g.innerHTML = '<rect x="' + (-w / 2) + '" y="' + (-h / 2) + '" width="' + w + '" height="' + h + '" rx="5"/>' +
        rows.map(function (r, i) { return '<text x="0" y="' + (-h / 2 + 14 + i * 14 - 3) + '" text-anchor="middle">' + esc(r) + "</text>"; }).join("");
      flightG.appendChild(g);
      flights.push({ msg: msg, g: g, x1: p.x + ox, y1: p.y + oy, x2: q.x + ox, y2: q.y + oy, t0: performance.now(), dur: delay, epoch: epoch });
      if (!raf) raf = requestAnimationFrame(tick);
    }
    function tick(now) {
      raf = null;
      var done = [];
      flights = flights.filter(function (f) {
        var k = Math.min(1, (now - f.t0) / f.dur);
        f.g.setAttribute("transform", "translate(" + (f.x1 + (f.x2 - f.x1) * k) + "," + (f.y1 + (f.y2 - f.y1) * k) + ")");
        if (k >= 1) { done.push(f); return false; }
        return true;
      });
      done.forEach(function (f) { if (f.epoch === epoch) { if (f.g.parentNode) f.g.parentNode.removeChild(f.g); receive(f.msg); } });
      if (flights.length && !raf) raf = requestAnimationFrame(tick);
    }
    function receive(msg) {
      var r = lsDeliver(sim, msg), l = msg.lsp, to = esc(msg.to);
      var h = "<b>" + to + "</b> receives the LSP of <b>" + esc(l.origin) + "</b> from <b>" + esc(msg.from) + "</b> (seq " + l.seq + ", lifetime " + l.life + " \u2212 " + sim.hop + " = " + r.life + "; <span class='rt-vec'>" + esc(lsLinksText(l.links)) + "</span>): ";
      var fw = r.forwarded.length ? "flooded to " + r.forwarded.map(function (m) { return esc(m.to); }).join(", ") + " (not back to " + esc(msg.from) + ")" + "." : "nobody to flood it to (its only neighbour is " + esc(msg.from) + ").";
      if (r.action === "new") h += "<span class='rt-up'>new</span>: not in the database, installed; " + fw;
      else if (r.action === "newer") h += "<span class='rt-up'>newer</span> than the stored copy (seq " + r.old.seq + "): replaced; " + fw;
      else if (r.action === "duplicate") h += "<span class='rt-news'>duplicate</span>: the database already holds seq " + r.old.seq + ", discarded (not flooded again).";
      else if (r.action === "older") h += "<span class='rt-news'>older</span> than the stored copy (seq " + r.old.seq + "): discarded.";
      else h += "<span class='rt-news'>too old</span>: its remaining lifetime reaches 0, discarded.";
      log(h);
      spf(r.entry ? [msg.to] : []);
      r.forwarded.forEach(startFlight);
      refresh();
    }
    function doOriginate(r) {
      var msgs = lsOriginate(sim, r), e = sim.db[r][r];
      log("<b>" + esc(r) + "</b> originates an LSP: seq <b>" + e.seq + "</b>, lifetime " + e.life + ", links <span class='rt-vec'>" + esc(lsLinksText(e.links)) + "</span>. It sends it to " + msgs.map(function (m) { return esc(m.to); }).join(", ") + ".");
      var g = netDiv.querySelector('.rt-node[data-r="' + r + '"]');
      if (g) { g.classList.add("rt-sending"); setTimeout(function () { g.classList.remove("rt-sending"); }, 500); }
      spf([r]);
      msgs.forEach(startFlight);
      refresh();
    }
    function activate(g) { doOriginate(g.getAttribute("data-r")); }
    function target(e) {
      var g = e.target; while (g && g !== netDiv && !(g.getAttribute && g.getAttribute("data-r"))) g = g.parentNode;
      return g && g !== netDiv ? g : null;
    }
    netDiv.addEventListener("click", function (e) { var g = target(e); if (g) activate(g); });
    netDiv.addEventListener("keydown", function (e) {
      if (e.key !== "Enter" && e.key !== " ") return;
      var g = target(e); if (g) { e.preventDefault(); activate(g); }
    });
    bAll.addEventListener("click", function () { if (sim) net.routers.forEach(doOriginate); });
    bAge.addEventListener("click", function () {
      if (!sim) return;
      var s = Math.max(1, Math.floor(parseFloat(secs.value) || 0)), gone = lsAdvance(sim, s);
      log("<b>" + s + " s</b> pass: every remaining lifetime shrinks by " + s + "." + (gone.length ? " <span class='rt-news'>Removed (lifetime 0)</span>: " +
        gone.map(function (x) { return "LSP of " + esc(x.origin) + " at " + esc(x.router); }).join(", ") + ". An origin must originate a new LSP before that to keep its entry alive." : ""));
      spf(gone.map(function (x) { return x.router; }).filter(function (x, i, a) { return a.indexOf(x) === i; }));
      refresh();
    });
    bReset.addEventListener("click", reset);
    reset();
  }

  // ======================================================== link state with ECMP (equal-cost multipath)

  var ECMP_LINKS = "A-B:1, A-C:1, A-D:2, B-E:2, C-E:2, D-E:1, E-F:1";
  var ECMP_POSITIONS = "A:70,180; B:250,50; C:250,180; D:250,310; E:470,180; F:640,180";

  /** like lsSpf, but keeps every first hop of every shortest path: {dest: {cost, next (the first one), nexts: [sorted first hops]}} */
  function lsSpfAll(sim, r) {
    var db = sim.db[r], dist = {}, nx = {}, done = {}, out = {};
    if (!db[r]) return out;
    function adj(u) {
      return db[u].links.filter(function (l) { var b = db[l.to]; return b && b.links.some(function (x) { return x.to === u; }); });
    }
    dist[r] = 0; nx[r] = [];
    for (;;) {
      var u = null;
      Object.keys(dist).forEach(function (x) { if (!done[x] && (u === null || dist[x] < dist[u] || (dist[x] === dist[u] && x < u))) u = x; });
      if (u === null) break;
      done[u] = true;
      adj(u).forEach(function (l) {
        var v = l.to, c = dist[u] + l.cost, first = u === r ? [v] : nx[u];
        if (done[v]) return;
        if (dist[v] === undefined || c < dist[v]) { dist[v] = c; nx[v] = first.slice(); }
        else if (c === dist[v]) first.forEach(function (f) { if (nx[v].indexOf(f) < 0) nx[v].push(f); });
      });
    }
    Object.keys(dist).forEach(function (d) {
      if (d === r) return;
      var n = nx[d].slice().sort();
      out[d] = { cost: dist[d], next: n[0], nexts: n };
    });
    return out;
  }

  /** every path from src to dst obtained by following the routing tables (all equal-cost next hops): [[src, ..., dst]] */
  function ecmpPaths(sim, src, dst) {
    var out = [], N = sim.net.routers.length;
    (function walk(path) {
      var x = path[path.length - 1];
      if (x === dst) { out.push(path.slice()); return; }
      if (path.length > N) return;
      var e = sim.rt[x][dst];
      if (!e) return;
      (e.nexts || [e.next]).forEach(function (n) { if (path.indexOf(n) >= 0) return; path.push(n); walk(path); path.pop(); });
    })([src]);
    return out;
  }

  /** the hash a router computes for a flow (think: of the 5-tuple), 32 bits; the router name acts as a seed */
  function ecmpHash(flow, router) {
    var h = Math.imul(flow | 0, 2654435761) ^ 0x9E3779B9;
    for (var i = 0; i < router.length; i++) h = Math.imul(h ^ router.charCodeAt(i), 2246822519);
    h ^= h >>> 15; h = Math.imul(h, 3266489917); h ^= h >>> 13;
    return h >>> 0;
  }
  /** the path taken by one flow: every router picks one of its equal-cost next hops with the hash of the flow; null if there is no route */
  function ecmpFlowPath(sim, src, dst, flow) {
    var path = [src], x = src, guard = 0;
    while (x !== dst && guard++ < 20) {
      var e = sim.rt[x][dst];
      if (!e) return null;
      var n = e.nexts || [e.next];
      x = n[ecmpHash(flow, x) % n.length];
      path.push(x);
    }
    return x === dst ? path : null;
  }

  /** every router originates its LSP and everything is flooded: the databases are synchronised; returns the number of packets */
  function lsSyncAll(sim) {
    var n = 0;
    sim.net.routers.forEach(function (r) { n += lsFlood(sim, lsOriginate(sim, r)).length; });
    return n;
  }

  /** the cost of the link a-b changes (INF = failure): its two routers originate new LSPs, flooded at once; null if nothing changes */
  function lsSetLinkCost(sim, a, b, cost) {
    var l = findLink(sim.net, a, b);
    if (!l || l.cost === cost) return null;
    var old = l.cost, packets = 0, seq = {};
    l.cost = cost;
    [a, b].forEach(function (x) { packets += lsFlood(sim, lsOriginate(sim, x)).length; seq[x] = sim.own[x]; });
    return { old: old, cost: cost, packets: packets, seq: seq };
  }

  var ECMP_FIELDS = [
    { key: "links", label: "Links: A-B:cost, … (up to 8 routers)", attr: "links", def: ECMP_LINKS, text: 1, wide: 1 },
    { key: "positions", label: "Positions (optional): A:x,y; B:x,y; … in a 700 × 360 area", attr: "positions", def: null, text: 1, wide: 1 },
    { key: "flows", label: "Flows sent by one click on \"Send flows\"", attr: "flows", def: 30, min: 1, max: 1000, step: 1 }
  ];

  function mountECMP(el, opts) {
    injectCss();
    opts = opts || {};
    var id = ++uid, vals = {}, inputs = {};
    ECMP_FIELDS.forEach(function (f) {
      var v = opts[f.key];
      if (v === undefined) { var a = el.getAttribute("data-" + f.attr); if (a !== null) v = f.text ? a : parseFloat(a); }
      vals[f.key] = v === undefined ? f.def : v;
    });
    if (vals.positions === null) vals.positions = vals.links === ECMP_LINKS ? ECMP_POSITIONS : "";
    el.innerHTML = "";
    el.classList.add("rt");
    var controls = document.createElement("div"); controls.className = "rt-controls";
    ECMP_FIELDS.forEach(function (f) {
      var lab = document.createElement("label"); lab.textContent = f.label;
      if (f.wide) lab.className = "rt-wide";
      var inp = document.createElement("input");
      if (f.text) inp.type = "text"; else { inp.type = "number"; inp.min = f.min; inp.max = f.max; inp.step = f.step; }
      inp.value = vals[f.key] === null ? "" : vals[f.key];
      lab.appendChild(inp); controls.appendChild(lab); inputs[f.key] = inp;
      if (f.text) inp.addEventListener("change", reset);
    });
    var pick = document.createElement("div"); pick.className = "rt-buttons";
    var selFrom = document.createElement("select"), selTo = document.createElement("select");
    var bFlows = document.createElement("button"), bReset = document.createElement("button");
    selFrom.setAttribute("aria-label", "source router"); selTo.setAttribute("aria-label", "destination router");
    bFlows.textContent = "Send flows"; bReset.textContent = "Reset";
    var l1 = document.createElement("span"); l1.textContent = "Traffic from"; var l2 = document.createElement("span"); l2.textContent = "to";
    [l1, selFrom, l2, selTo, bFlows, bReset].forEach(function (x) { pick.appendChild(x); });
    var hint = document.createElement("div"); hint.className = "rt-small";
    hint.innerHTML = "Link state routing with <b>ECMP</b>: the routers have flooded their LSPs and every database is complete. Each router runs Dijkstra and keeps <b>all</b> the next hops of its shortest paths. " +
      "Choose a source and a destination (or click two routers): the links used by the shortest paths are drawn in blue. <b>Send flows</b>: every router sends each flow to one of its equal-cost next hops, chosen with a hash of the flow, so a flow always follows the same path and the flows are spread over the paths. " +
      "<b>Click a link</b> to change its cost or make it fail: its two routers flood new LSPs and every router recomputes its table.";
    var err = document.createElement("div"); err.className = "rt-err";
    var netDiv = document.createElement("div"), pathsDiv = document.createElement("div"), status = document.createElement("div"); status.className = "rt-status";
    var panel = document.createElement("div"); panel.className = "rt-linkedit";
    panel.innerHTML = '<span class="rt-ltitle"></span> New cost (1 to ' + (INF - 1) + '): <input type="number" min="1" max="' + (INF - 1) + '" step="1" class="rt-lcost">' +
      ' <button type="button" class="rt-lset">Set cost</button> <button type="button" class="rt-lfail">Fail the link (∞)</button> <button type="button" class="rt-lclose">Close</button> <span class="rt-lerr rt-err"></span>';
    var tablesDiv = document.createElement("div"), logDiv = document.createElement("div"); logDiv.className = "rt-log";
    [controls, hint, pick, err, netDiv, panel, pathsDiv, status, tablesDiv, logDiv].forEach(function (x) { el.appendChild(x); });

    var net = null, sim = null, selLink = null, counts = {}, nextFlow = 1, picks = 0;

    function log(html) {
      var d = document.createElement("div"); d.className = "rt-entry"; d.innerHTML = html;
      logDiv.appendChild(d); logDiv.scrollTop = logDiv.scrollHeight;
    }
    function viaText(c) { return c === null ? "none" : c.cost + " via " + c.nexts.map(esc).join(", "); }
    function pathCost(p) { var t = 0; for (var i = 0; i + 1 < p.length; i++) t += linkCost(net, p[i], p[i + 1]); return t; }
    function describeChanges(ch) {
      var by = {}, order = [];
      ch.forEach(function (c) { if (!by[c.router]) { by[c.router] = []; order.push(c.router); } by[c.router].push(c); });
      return order.map(function (r) {
        return "<b>" + esc(r) + "</b>: " + by[r].map(function (c) {
          return "to " + esc(c.dest) + " " + (c.old === null ? "" : c.old + " via " + c.oldNexts.map(esc).join(", ") + " → ") + (c.cost === null ? "unreachable" : c.cost + " via " + c.nexts.map(esc).join(", "));
        }).join("; ");
      }).join("<br>");
    }
    function update() {   // links and nodes drawn according to the state, then the paths table, the status and the routing tables
      var from = selFrom.value, to = selTo.value, paths = from && to && from !== to ? ecmpPaths(sim, from, to) : [], used = {};
      paths.forEach(function (p) { for (var i = 0; i + 1 < p.length; i++) used[p[i] < p[i + 1] ? p[i] + p[i + 1] : p[i + 1] + p[i]] = true; });
      Array.prototype.forEach.call(netDiv.querySelectorAll(".rt-link"), function (g) {
        var i = parseInt(g.getAttribute("data-l"), 10), l = net.links[i];
        g.classList.toggle("rt-down", l.cost >= INF);
        g.classList.toggle("rt-sel", i === selLink);
        g.classList.toggle("rt-path", !!used[l.a < l.b ? l.a + l.b : l.b + l.a]);
        g.querySelector(".rt-cost").textContent = costText(l.cost);
      });
      Array.prototype.forEach.call(netDiv.querySelectorAll(".rt-node"), function (g) {
        var r = g.getAttribute("data-r"); g.classList.toggle("rt-end", r === from || r === to);
      });
      panel.classList.toggle("rt-open", selLink !== null);
      if (selLink !== null) {
        var l2x = net.links[selLink];
        panel.querySelector(".rt-ltitle").innerHTML = "<b>Link " + esc(l2x.a) + "–" + esc(l2x.b) + "</b>: " + (l2x.cost >= INF ? "<span class='rt-news'>failed (∞)</span>" : "cost " + l2x.cost) + ".";
        panel.querySelector(".rt-lset").textContent = l2x.cost >= INF ? "Restore with this cost" : "Set cost";
        panel.querySelector(".rt-lfail").disabled = l2x.cost >= INF;
      }
      var h = "";
      if (from && to && from !== to) {
        var e = sim.rt[from][to];
        h = "<b>" + esc(from) + " → " + esc(to) + "</b>: " + (e ? "cost " + e.cost + ", " + e.nexts.length + " equal-cost next hop" + (e.nexts.length > 1 ? "s" : "") + " at " + esc(from) + " (" + e.nexts.map(esc).join(", ") + "), " + paths.length + " path" + (paths.length > 1 ? "s" : "") + "."
          : "<span class='rt-news'>no route</span>.");
        if (paths.length) {
          var total = paths.reduce(function (t, p) { return t + (counts[p.join("")] || 0); }, 0);
          h += "<table class='rt-t'><tr><th>path</th><th>cost</th><th>flows</th></tr>" + paths.map(function (p) {
            var c = counts[p.join("")] || 0;
            return "<tr><td>" + p.map(esc).join(" → ") + "</td><td>" + pathCost(p) + "</td><td>" + (total ? c + " (" + Math.round(100 * c / total) + " %)" : "–") + "</td></tr>";
          }).join("") + "</table>";
        }
      }
      pathsDiv.innerHTML = h;
      var multi = 0, wrong = lsWrongRoutes(sim);
      net.routers.forEach(function (r) { Object.keys(sim.rt[r]).forEach(function (d) { if (sim.rt[r][d].nexts.length > 1) multi++; }); });
      status.innerHTML = (wrong.length ? wrong.length + " route(s) missing or not shortest." : "<span class='rt-ok'>All routing tables hold the shortest paths.</span>") +
        " Routes with several equal-cost next hops: <b>" + multi + "</b>. LSPs flooded so far: " + sim.sent + ".";
      tablesDiv.innerHTML = lsTablesHtml(sim, { noDb: true });
    }
    function fillSelects() {
      var f = selFrom.value, t = selTo.value;
      [selFrom, selTo].forEach(function (s) {
        s.innerHTML = "";
        var o0 = document.createElement("option"); o0.value = ""; o0.textContent = "–"; s.appendChild(o0);
        net.routers.forEach(function (r) { var o = document.createElement("option"); o.value = r; o.textContent = r; s.appendChild(o); });
      });
      selFrom.value = net.routers.indexOf(f) >= 0 ? f : net.routers[0];
      selTo.value = net.routers.indexOf(t) >= 0 ? t : net.routers[net.routers.length - 1];
      if (selFrom.value === selTo.value) selTo.value = "";
    }
    function reset() {
      var n = parseTopology(inputs.links.value, inputs.positions.value);
      if (n.errors.length) { err.textContent = n.errors.join("\n"); return; }
      err.textContent = "";
      net = n; selLink = null; counts = {}; nextFlow = 1;
      sim = makeLsSim(net); sim.ecmp = true;
      netDiv.innerHTML = svgOf(net, id, { label: "choose it as source or destination" });
      var fl = netDiv.querySelector("#rt-flights-" + id); if (fl) fl.parentNode.removeChild(fl);
      fillSelects();
      logDiv.innerHTML = "";
      var packets = lsSyncAll(sim); lsUpdateRoutes(sim);
      log("Every router originated its LSP (seq 1) and flooded it: " + packets + " packets, every database holds the " + net.routers.length + " LSPs. Each router ran Dijkstra and kept <b>all</b> equal-cost next hops.");
      update();
    }

    function changeLink(cost) {
      var l = net.links[selLink], was = l.cost, r = lsSetLinkCost(sim, l.a, l.b, cost);
      if (!r) { panel.querySelector(".rt-lerr").textContent = "The cost is already " + costText(cost) + "."; return; }
      var ch = lsUpdateRoutes(sim), name = "<b>" + esc(l.a) + "–" + esc(l.b) + "</b>";
      counts = {};
      log((was >= INF ? "Link " + name + " is back, with cost " + cost + "." : cost >= INF ? "Link " + name + " <span class='rt-news'>fails</span> (cost ∞)." : "Link " + name + ": cost " + was + " → " + cost + ".") +
        " <b>" + esc(l.a) + "</b> (seq " + r.seq[l.a] + ") and <b>" + esc(l.b) + "</b> (seq " + r.seq[l.b] + ") originate new LSPs and flood them (" + r.packets + " packets). " +
        (ch.length ? "Routing tables that changed:<br><span class='rt-vec'>" + describeChanges(ch) + "</span>" : "No routing table changes."));
      panel.querySelector(".rt-lerr").textContent = "";
      if (cost < INF) panel.querySelector(".rt-lcost").value = cost;
      update();
    }
    netDiv.addEventListener("click", function (e) { activate(target(e)); });
    netDiv.addEventListener("keydown", function (e) {
      if (e.key !== "Enter" && e.key !== " ") return;
      var g = target(e); if (g) { e.preventDefault(); activate(g); }
    });
    function target(e) {
      var g = e.target; while (g && g !== netDiv && !(g.getAttribute && (g.getAttribute("data-r") || g.getAttribute("data-l")))) g = g.parentNode;
      return g && g !== netDiv ? g : null;
    }
    function activate(g) {
      if (!g) return;
      if (g.getAttribute("data-r")) {   // routers are picked as source, then destination
        var r = g.getAttribute("data-r");
        if (picks % 2 === 0) { selFrom.value = r; if (selTo.value === r) selTo.value = ""; } else { selTo.value = r; if (selFrom.value === r) selFrom.value = ""; }
        picks++; counts = {}; update(); return;
      }
      var i = parseInt(g.getAttribute("data-l"), 10);
      selLink = selLink === i ? null : i;
      if (selLink !== null) panel.querySelector(".rt-lcost").value = net.links[i].cost >= INF ? net.links[i].orig : net.links[i].cost;
      panel.querySelector(".rt-lerr").textContent = "";
      update();
    }
    [selFrom, selTo].forEach(function (s) { s.addEventListener("change", function () { counts = {}; update(); }); });
    panel.querySelector(".rt-lset").addEventListener("click", function () {
      var v = parseFloat(panel.querySelector(".rt-lcost").value);
      if (!(v >= 1 && v < INF) || v !== Math.floor(v)) { panel.querySelector(".rt-lerr").textContent = "The cost must be a whole number from 1 to " + (INF - 1) + "."; return; }
      changeLink(v);
    });
    panel.querySelector(".rt-lfail").addEventListener("click", function () { changeLink(INF); });
    panel.querySelector(".rt-lclose").addEventListener("click", function () { selLink = null; update(); });
    bFlows.addEventListener("click", function () {
      var from = selFrom.value, to = selTo.value;
      if (!from || !to || from === to) { err.textContent = "Choose two different routers."; return; }
      err.textContent = "";
      var n = Math.max(1, Math.min(1000, Math.floor(parseFloat(inputs.flows.value) || 30))), lost = 0, first = nextFlow;
      for (var i = 0; i < n; i++, nextFlow++) {
        var p = ecmpFlowPath(sim, from, to, nextFlow);
        if (p) counts[p.join("")] = (counts[p.join("")] || 0) + 1; else lost++;
      }
      log("<b>" + n + " flows</b> (numbers " + first + " to " + (nextFlow - 1) + ") from <b>" + esc(from) + "</b> to <b>" + esc(to) + "</b>: " + (lost ? lost + " have no route. " : "") +
        "each router sent every flow to one of its equal-cost next hops chosen with a hash of the flow.");
      update();
    });
    bReset.addEventListener("click", reset);
    reset();
  }

  ProtoDemo.protocols.dv = mountDV;
  ProtoDemo.protocols.ecmp = mountECMP;
  ProtoDemo.protocols.ls = mountLS;
  ProtoDemo.routing = {
    INF: INF, parseTopology: parseTopology, linkCost: linkCost, injectCss: injectCss, esc: esc, neighbours: neighbours, shortest: shortest, traceRoute: traceRoute, connectivity: connectivity, makeSim: makeSim,
    vectorOf: vectorOf, chipLines: chipLines, vecText: vecText, setLinkCost: setLinkCost, findLink: findLink, costText: costText, send: send, deliver: deliver, round: round, converge: converge, wrongEntries: wrongEntries, route: route, traceRoute: traceRoute, connectivity: connectivity,
    makeConn: makeConn, tablesHtml: tablesHtml, svgOf: svgOf, lineHtml: lineHtml, DEFAULT_LINKS: DEFAULT_LINKS, DEFAULT_POSITIONS: DEFAULT_POSITIONS,
    makeLsSim: makeLsSim, lspLinks: lspLinks, lsLinksText: lsLinksText, lsOriginate: lsOriginate, lsDeliver: lsDeliver, lsFlood: lsFlood, lsAdvance: lsAdvance, lsStale: lsStale, lsSpf: lsSpf, lsSpfAll: lsSpfAll, ecmpPaths: ecmpPaths, ecmpHash: ecmpHash, ecmpFlowPath: ecmpFlowPath, lsSyncAll: lsSyncAll, lsSetLinkCost: lsSetLinkCost, ECMP_LINKS: ECMP_LINKS, ECMP_POSITIONS: ECMP_POSITIONS, lsIgnored: lsIgnored, lsUpdateRoutes: lsUpdateRoutes, lsWrongRoutes: lsWrongRoutes, lsTablesHtml: lsTablesHtml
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

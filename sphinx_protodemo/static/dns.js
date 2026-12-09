/*
 * DNS resolution demo ("dns").
 *
 * A laptop asks a recursive resolver; the resolver knows the addresses of two
 * root servers (root hints) and follows referrals root -> TLD -> authoritative
 * server. Name servers are identified by their IP address (IPv4 or IPv6) and
 * configured with a small text format (records A, AAAA and NS).
 *
 *   <div class="protocol-demo" data-protocol="dns"
 *        data-queries="www.example.org A; www.example.net AAAA"></div>
 *   <script src="dns.js"></script>
 *
 * The whole resolution is simulated up front (deterministic), then replayed
 * step by step on a tree of servers plus a log of the DNS messages.
 */
(function (global) {
  "use strict";

  var ProtoDemo = global.ProtoDemo || (global.ProtoDemo = { protocols: {} });

  // ------------------------------------------------------------------ config

  var DEFAULT_CONFIG = [
    "; One block per kind of name server. A server is identified by its IP address",
    "; (IPv4 or IPv6); several addresses after 'server' are several servers with the",
    "; same configuration. 'zone' is the zone the server is authoritative for.",
    "; Records: <name> <A|AAAA|NS> <value>   ('@' is the zone name)",
    "",
    "; ---- root servers (a.root-servers.net and b.root-servers.net)",
    "server 198.41.0.4 170.247.170.2",
    "zone .",
    "org.        NS    a.nic.org.",
    "org.        NS    b.nic.org.",
    "net.        NS    a.nic.net.",
    "a.nic.org.  A     192.0.2.1",
    "b.nic.org.  A     192.0.2.2",
    "a.nic.net.  A     198.51.100.1",
    "a.nic.net.  AAAA  2001:db8:100::1",
    "",
    "; ---- servers of the .org top-level domain",
    "server 192.0.2.1 192.0.2.2",
    "zone org.",
    "@                 NS    a.nic.org.",
    "@                 NS    b.nic.org.",
    "a.nic.org.        A     192.0.2.1",
    "b.nic.org.        A     192.0.2.2",
    "example.org.      NS    ns1.example.org.",
    "example.org.      NS    ns2.example.org.",
    "ns1.example.org.  A     192.0.2.53",
    "ns2.example.org.  AAAA  2001:db8:53::2",
    "",
    "; ---- servers of the .net top-level domain",
    "server 198.51.100.1 2001:db8:100::1",
    "zone net.",
    "@                 NS    a.nic.net.",
    "a.nic.net.        A     198.51.100.1",
    "a.nic.net.        AAAA  2001:db8:100::1",
    "example.net.      NS    ns.example.net.",
    "ns.example.net.   A     198.51.100.53",
    "",
    "; ---- authoritative servers of example.org",
    "server 192.0.2.53 2001:db8:53::2",
    "zone example.org.",
    "@                 NS    ns1.example.org.",
    "@                 NS    ns2.example.org.",
    "ns1.example.org.  A     192.0.2.53",
    "ns2.example.org.  AAAA  2001:db8:53::2",
    "www.example.org.  A     192.0.2.80",
    "www.example.org.  AAAA  2001:db8:80::1",
    "mail.example.org. A     192.0.2.25",
    "example.org.      MX    10 mail.example.org.",
    "example.org.      MX    20 relay.example.net.",
    "",
    "; ---- authoritative server of example.net",
    "server 198.51.100.53",
    "zone example.net.",
    "@                 NS    ns.example.net.",
    "ns.example.net.   A     198.51.100.53",
    "www.example.net.  A     198.51.100.80",
    "www.example.net.  AAAA  2001:db8:100:80::1",
    "ftp.example.net.  A     198.51.100.21",
    "relay.example.net. A    198.51.100.25"
  ].join("\n");

  function esc(s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;"); }

  function isV4(s) {
    return /^\d{1,3}(\.\d{1,3}){3}$/.test(s) && s.split(".").every(function (x) { return +x <= 255; });
  }
  function isV6(s) {
    if (!/^[0-9a-f:]+$/i.test(s) || s.indexOf(":") < 0 || s.indexOf(":::") >= 0) return false;
    var parts = s.split(":"), groups = parts.filter(Boolean);
    if (groups.some(function (g) { return g.length > 4; })) return false;
    if (s.indexOf("::") >= 0) return s.split("::").length === 2 && groups.length <= 7;
    return parts.length === 8 && groups.length === 8;
  }
  function isIP(s) { return isV4(s) || isV6(s); }
  function ipKey(s) { return s.toLowerCase(); }

  // names are stored lower case, without the trailing dot; the root is ""
  function norm(n) { return n === "." ? "" : n.toLowerCase().replace(/\.$/, ""); }
  function fq(n) { return n === "" ? "." : n + "."; }
  function under(name, zone) { return zone === "" || name === zone || name.slice(-(zone.length + 1)) === "." + zone; }
  // MX values are stored as "preference exchange" (exchange without trailing dot)
  function mxTarget(r) { return r.type === "MX" ? r.value.split(" ")[1] : r.value; }
  function rrText(r) {
    var v = r.type === "NS" ? fq(r.value) : r.type === "MX" ? r.value.split(" ")[0] + " " + fq(mxTarget(r)) : r.value;
    return fq(r.name) + " " + r.type + " " + v;
  }

  /** text -> {servers: {ip: {ip, zone, records}}, order: [ip...], errors: [...]} */
  function parseConfig(text) {
    var servers = {}, order = [], errors = [], block = null;
    function closeBlock() {
      if (!block) return;
      if (block.zone === null) errors.push("line " + block.line + ": 'server' block without a 'zone' line");
      block = null;
    }
    text.split("\n").forEach(function (raw, i) {
      var line = raw.replace(/;.*$/, "").trim();
      if (!line) return;
      var tok = line.split(/\s+/), where = "line " + (i + 1) + ": ";
      if (tok[0] === "server") {
        closeBlock();
        if (tok.length < 2) { errors.push(where + "'server' needs at least one IP address"); return; }
        block = { zone: null, records: [], line: i + 1 };
        tok.slice(1).forEach(function (ip) {
          if (!isIP(ip)) { errors.push(where + "'" + ip + "' is not an IPv4 or IPv6 address"); return; }
          var k = ipKey(ip);
          if (servers[k]) { errors.push(where + "address " + ip + " is used by two servers"); return; }
          servers[k] = { ip: ip, zone: null, records: block.records, block: block };
          order.push(k);
        });
        return;
      }
      if (!block) { errors.push(where + "expected a 'server' line first"); return; }
      if (tok[0] === "zone") {
        if (tok.length !== 2) { errors.push(where + "'zone' needs a zone name"); return; }
        block.zone = norm(tok[1]);
        return;
      }
      var isMX = tok.length === 4 && tok[1].toUpperCase() === "MX";
      if (tok.length !== 3 && !isMX) { errors.push(where + "expected: name type value (MX: name MX preference exchange)"); return; }
      if (block.zone === null) { errors.push(where + "put the 'zone' line before the records"); return; }
      var type = tok[1].toUpperCase(), name = tok[0] === "@" ? block.zone : norm(tok[0]), val = tok[2];
      if (["A", "AAAA", "NS", "MX"].indexOf(type) < 0) { errors.push(where + "unsupported record type " + tok[1] + " (A, AAAA, NS, MX)"); return; }
      if (type === "MX" && !isMX) { errors.push(where + "expected: name MX preference exchange"); return; }
      if (type === "MX" && !/^\d{1,5}$/.test(tok[2])) { errors.push(where + "the MX preference must be a number"); return; }
      if (type === "A" && !isV4(val)) { errors.push(where + "'" + val + "' is not an IPv4 address"); return; }
      if (type === "AAAA" && !isV6(val)) { errors.push(where + "'" + val + "' is not an IPv6 address"); return; }
      if (!under(name, block.zone)) { errors.push(where + fq(name) + " is outside the zone " + fq(block.zone)); return; }
      block.records.push({ name: name, type: type, value: type === "NS" ? norm(val) : type === "MX" ? String(parseInt(tok[2], 10)) + " " + norm(tok[3]) : val });
    });
    closeBlock();
    order.forEach(function (k) { servers[k].zone = servers[k].block.zone; delete servers[k].block; });
    return { servers: servers, order: order.filter(function (k) { return servers[k].zone !== null; }), errors: errors };
  }

  function parseQueries(text) {
    var out = [], err = null;
    text.split(/[;\n]+/).forEach(function (item) {
      item = item.trim(); if (!item) return;
      var tok = item.split(/\s+/), type = (tok[1] || "A").toUpperCase();
      if (tok.length > 2 || ["A", "AAAA", "NS", "MX"].indexOf(type) < 0) err = "Queries: expected 'name [A|AAAA|NS|MX]' separated by ';', got '" + item + "'";
      out.push({ name: norm(tok[0]), type: type });
    });
    if (!out.length) err = "Queries: give at least one name";
    return err ? { error: err } : { list: out };
  }

  // ---------------------------------------------------------- authoritative server

  function glueFor(srv, nsRecords) {
    var add = [];
    nsRecords.forEach(function (ns) {
      srv.records.forEach(function (r) {
        if ((r.type === "A" || r.type === "AAAA") && r.name === mxTarget(ns)) add.push(r);
      });
    });
    return add;
  }

  /** what a server answers for (qname, qtype): {rcode, answer, referral, authority, additional} */
  function serverAnswer(srv, qname, qtype) {
    var z = srv.zone, cut = null;
    if (!under(qname, z)) return { rcode: "REFUSED", answer: [] };
    srv.records.forEach(function (r) {
      if (r.type === "NS" && r.name !== z && under(qname, r.name) && (cut === null || r.name.length > cut.length)) cut = r.name;
    });
    if (cut !== null) {
      var auth = srv.records.filter(function (r) { return r.type === "NS" && r.name === cut; });
      return { rcode: "NOERROR", answer: [], referral: true, authority: auth, additional: glueFor(srv, auth) };
    }
    var ans = srv.records.filter(function (r) { return r.name === qname && r.type === qtype; });
    if (ans.length) return { rcode: "NOERROR", answer: ans, additional: qtype === "NS" || qtype === "MX" ? glueFor(srv, ans) : [] };
    var exists = srv.records.some(function (r) { return under(r.name, qname); });
    return { rcode: exists ? "NOERROR" : "NXDOMAIN", answer: [] };
  }

  function replyText(r) {
    if (r.referral)
      return "REFERRAL to " + fq(r.authority[0].name) + " — authority: " + r.authority.map(rrText).join("; ") +
        (r.additional.length ? "; additional (glue): " + r.additional.map(rrText).join("; ") : "");
    if (r.rcode === "REFUSED") return "REFUSED (not authoritative for this name)";
    if (r.rcode === "NXDOMAIN") return "NXDOMAIN (the name does not exist)";
    if (!r.answer.length) return "NOERROR, empty answer (the name exists but has no record of this type)";
    return "ANSWER: " + r.answer.map(rrText).join("; ") + (r.additional && r.additional.length ? " \u2014 additional: " + r.additional.map(rrText).join("; ") : "");
  }
  function replyKind(r) {
    return r.referral ? "referral" : r.answer.length ? "answer" : r.rcode === "NOERROR" ? "nodata" : "nx";
  }

  // ----------------------------------------------------------------- simulation

  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /**
   * p: {config, queries, roots: [ip], down: [ip], prefer: 4|6, delay, cdelay, timeout,
   *     cache: 0|1, ttl, nsttl, gap, seed}
   * returns {errors} or {cfg, log, msgs, queries, endTime, stats}
   * msg: {n, t, from, to, dir: 'q'|'r', kind, text, lost}; from/to are "laptop", "resolver" or an address
   * log: msgs and notes {note, kind, after} in chronological order
   */
  function simulateDNS(p) {
    var cfg = parseConfig(p.config);
    if (cfg.errors.length) return { errors: cfg.errors };
    var qs = parseQueries(p.queries);
    if (qs.error) return { errors: [qs.error] };

    var rnd = mulberry32(p.seed || 1), t = 0, msgs = [], log = [], cache = {};
    var alone = p.resolver === 0, me = alone ? "laptop" : "resolver", Me = alone ? "The laptop" : "The resolver", useCache = p.cache && !alone;
    var down = {}; (p.down || []).forEach(function (a) { down[ipKey(a)] = 1; });
    var stats = { toServers: 0, timeouts: 0 };

    function note(text, kind) { log.push({ note: text, kind: kind || "info", after: msgs.length, t: t }); }
    function send(from, to, dir, kind, text, lost) {
      var m = { n: msgs.length + 1, t: t, from: from, to: to, dir: dir, kind: kind, text: text, lost: !!lost };
      msgs.push(m); log.push(m); return m;
    }
    function cget(n, ty) { var e = useCache ? cache[n + "|" + ty] : null; return e && e.exp > t ? e.vals : null; }
    function cput(n, ty, vals, ttl) { if (useCache && ttl > 0) cache[n + "|" + ty] = { vals: vals, exp: t + ttl * 1000 }; }

    // candidate addresses: optionally shuffled, preferred IP version first
    function order(addrs) {
      var a = addrs.slice(), i, j, x;
      if (p.seed) for (i = a.length - 1; i > 0; i--) { j = Math.floor(rnd() * (i + 1)); x = a[i]; a[i] = a[j]; a[j] = x; }
      var v4 = a.filter(isV4), v6 = a.filter(function (s) { return !isV4(s); });
      return p.prefer === 6 ? v6.concat(v4) : v4.concat(v6);
    }

    function ask(addr, qname, qtype) {
      var qtext = fq(qname) + " " + qtype + " ?", srv = cfg.servers[ipKey(addr)];
      stats.toServers++;
      if (!srv || down[ipKey(addr)]) {
        send(me, addr, "q", "lost", qtext, true);
        t += p.timeout; stats.timeouts++;
        note("No reply from " + addr + (srv ? "" : " (no server at this address)") + " after " + p.timeout + " ms: timeout.", "warn");
        return null;
      }
      send(me, addr, "q", "query", qtext);
      t += p.delay;
      var r = serverAnswer(srv, qname, qtype);
      send(addr, me, "r", replyKind(r), replyText(r));
      t += p.delay;
      return r;
    }

    function addressesOf(names, glue) {
      var out = [];
      names.forEach(function (n) {
        glue.forEach(function (r) { if (r.name === n && out.indexOf(r.value) < 0) out.push(r.value); });
        ["A", "AAAA"].forEach(function (ty) {
          (cget(n, ty) || []).forEach(function (v) { if (out.indexOf(v) < 0) out.push(v); });
        });
      });
      return out;
    }

    // closest delegation known by the cache, else the root hints
    function start(qname) {
      var labels = qname === "" ? [] : qname.split(".");
      for (var i = 0; i < labels.length; i++) {
        var z = labels.slice(i).join("."), ns = cget(z, "NS");
        if (ns) {
          var a = addressesOf(ns, []);
          if (a.length) return { servers: order(a), zone: z };
        }
      }
      return { servers: order(p.roots), zone: "" };
    }

    function fail(why) { note("Resolution fails: " + why + ".", "warn"); return { rcode: "SERVFAIL", answer: [], why: why }; }

    var inflight = {};
    function resolve(qname, qtype, depth) {
      var ikey = qname + "|" + qtype;
      if (inflight[ikey]) return fail("circular dependency: to find " + fq(qname) + " " + qtype + " the resolver would first need " + fq(qname) + " " + qtype + " itself");
      inflight[ikey] = 1;
      try { return resolveInner(qname, qtype, depth); } finally { delete inflight[ikey]; }
    }
    function resolveInner(qname, qtype, depth) {
      if (depth > 5) return fail("too many nested lookups of name servers (a name server whose address can only be found through itself?)");
      var hit = cget(qname, qtype);
      if (hit) {
        note("Cache hit: " + Me.toLowerCase() + " already knows " + fq(qname) + " " + qtype + ".", "info");
        return { rcode: "NOERROR", cached: true, answer: hit.map(function (v) { return { name: qname, type: qtype, value: v }; }) };
      }
      var st = start(qname), servers = st.servers, zone = st.zone;
      if (zone !== "") note("The cache holds the name servers of " + fq(zone) + ": " + Me.toLowerCase() + " skips the servers above.", "info");
      for (var iter = 0; iter < 10; iter++) {
        var reply = null, i, lame = 0, tm = stats.timeouts;
        for (i = 0; i < servers.length && !reply; i++) {
          reply = ask(servers[i], qname, qtype);
          if (reply && reply.rcode === "REFUSED") {
            lame++; reply = null;
            note(servers[i] + " is not authoritative for " + fq(qname) + " (lame delegation): " + (i + 1 < servers.length ? "trying the next server." : "no other server to try."), "warn");
          }
        }
        if (!reply) return fail("no server of " + fq(zone) + " gave a usable answer (" + (stats.timeouts - tm) + " timeout(s), " + lame + " REFUSED)");
        if (reply.referral) {
          var zn = reply.authority[0].name;
          if (!(under(qname, zn) && zn.length > zone.length))   // no progress
            return fail("the referral to " + fq(zn) + " does not lead closer to " + fq(qname) + " (delegation loop)");
          zone = zn;
          var names = reply.authority.map(function (r) { return r.value; });
          cput(zn, "NS", names, p.nsttl);
          var g = {};
          reply.additional.forEach(function (r) { (g[r.name + "|" + r.type] = g[r.name + "|" + r.type] || []).push(r.value); });
          Object.keys(g).forEach(function (k) { var x = k.split("|"); cput(x[0], x[1], g[k], p.nsttl); });
          var addrs = addressesOf(names, reply.additional);
          for (i = 0; i < names.length && !addrs.length; i++) {
            note("No address for the name server " + fq(names[i]) + " in the referral: " + Me.toLowerCase() + " resolves it first.", "info");
            var sub = resolve(names[i], "A", depth + 1);
            addrs = sub.answer.map(function (r) { return r.value; });
          }
          if (!addrs.length) return fail("no address for the name servers of " + fq(zone) + " (" + names.map(fq).join(", ") + ")");
          servers = order(addrs);
          continue;
        }
        if (reply.answer.length)
          cput(qname, qtype, reply.answer.map(function (r) { return r.value; }), qtype === "NS" ? p.nsttl : p.ttl);
        return { rcode: reply.rcode, answer: reply.answer };
      }
      return fail("too many referrals");
    }

    var results = [];
    qs.list.forEach(function (q, qi) {
      if (qi) t += p.gap * 1000;
      note("Query " + (qi + 1) + ": the laptop looks up " + fq(q.name) + " " + q.type + (alone ? " by itself (no resolver, no cache)" : ""), "head");
      if (!alone) { send("laptop", "resolver", "q", "query", fq(q.name) + " " + q.type + " ?"); t += p.cdelay; }
      var r = resolve(q.name, q.type, 0), kind, text;
      if (r.answer.length) { kind = "answer"; text = "ANSWER: " + r.answer.map(rrText).join("; ") + (r.cached ? " (from the resolver's cache)" : ""); }
      else if (r.rcode === "NXDOMAIN") { kind = "nx"; text = "NXDOMAIN (the name does not exist)"; }
      else if (r.rcode === "SERVFAIL") { kind = "nx"; text = "SERVFAIL (" + r.why + ")"; }
      else { kind = "nodata"; text = "NOERROR, empty answer (no " + q.type + " record)"; }
      if (alone) note("Result: " + text, "info");
      else { send("resolver", "laptop", "r", kind, text); t += p.cdelay; }
      results.push({ query: q, rcode: r.rcode, answer: r.answer, cached: !!r.cached, why: r.why });
    });
    return { cfg: cfg, me: me, alone: alone, msgs: msgs, log: log, results: results, endTime: t, stats: stats, down: down };
  }

  // --------------------------------------------------------------------- layout

  var X0 = 190, NH = 28, NGAP = 6, HEAD = 24, GAP = 22;

  function layoutTree(sim) {
    var cfg = sim.cfg, zones = {}, order = [], ghosts = [];
    cfg.order.forEach(function (k) {
      var zn = cfg.servers[k].zone;
      if (!zones[zn]) { zones[zn] = { name: zn, label: "zone " + fq(zn), servers: [], children: [] }; order.push(zn); }
      zones[zn].servers.push(cfg.servers[k].ip);
    });
    sim.msgs.forEach(function (m) {
      [m.from, m.to].forEach(function (a) {
        if (!HOSTS[a] && !cfg.servers[ipKey(a)] && ghosts.indexOf(a) < 0) ghosts.push(a);
      });
    });
    if (ghosts.length) { zones["?"] = { name: "?", label: "no server configured", servers: ghosts, children: [], ghost: true }; order.push("?"); }
    var tops = [];
    order.forEach(function (zn) {
      var z = zones[zn], best = null;
      z.h = HEAD + z.servers.length * (NH + NGAP) + 4;
      if (!z.ghost) order.forEach(function (o) {
        if (o !== "?" && o !== zn && under(zn, o) && (best === null || o.length > best.length)) best = o;
      });
      z.parent = best;
      if (best !== null) zones[best].children.push(zn); else tops.push(zn);
    });
    function subH(z) {
      var s = 0;
      z.children.forEach(function (c, i) { s += subH(zones[c]) + (i ? GAP : 0); });
      return Math.max(z.h, s);
    }
    var maxDepth = 0;
    order.forEach(function (zn) {
      var d = 0, z = zones[zn];
      while (z.parent !== null && z.parent !== undefined) { d++; z = zones[z.parent]; }
      maxDepth = Math.max(maxDepth, d);
    });
    // columns get narrower when the tree is deep (7 columns of 190 px = about 1500 px)
    var COLW = maxDepth < 3 ? 250 : 190, ZW = COLW - 18, NW = ZW - 18;
    function place(z, top, depth) {
      var span = subH(z), tot = 0, y;
      z.depth = depth; z.y = top + (span - z.h) / 2; z.x = X0 + depth * COLW - 9;
      z.children.forEach(function (c, i) { tot += subH(zones[c]) + (i ? GAP : 0); });
      y = top + (span - tot) / 2;
      z.children.forEach(function (c) { place(zones[c], y, depth + 1); y += subH(zones[c]) + GAP; });
    }
    var y = 10;
    tops.forEach(function (zn) { place(zones[zn], y, 0); y += subH(zones[zn]) + GAP; });
    var nodes = {};
    order.forEach(function (zn) {
      var z = zones[zn];
      z.servers.forEach(function (ip, i) {
        nodes[ipKey(ip)] = { ip: ip, x: z.x + 9, y: z.y + HEAD + i * (NH + NGAP), w: NW, h: NH, zone: zn };
      });
    });
    var treeH = Math.max(y, 230);
    return { zw: ZW, nw: NW, zones: zones, order: order, nodes: nodes, W: X0 + (maxDepth + 1) * COLW - 10, H: treeH + 10 };
  }

  // ------------------------------------------------------------------- drawing

  var uid = 0;

  function bez(x1, y1, x2, y2) {
    var dx = (x2 - x1) * 0.55;
    return { p0: [x1, y1], p1: [x1 + dx, y1], p2: [x2 - dx, y2], p3: [x2, y2] };
  }
  function bezAt(b, t) {
    var u = 1 - t;
    function f(i) { return u * u * u * b.p0[i] + 3 * u * u * t * b.p1[i] + 3 * u * t * t * b.p2[i] + t * t * t * b.p3[i]; }
    return [f(0), f(1)];
  }
  function bezPath(b) {
    return "M" + b.p0 + " C" + b.p1 + " " + b.p2 + " " + b.p3;
  }

  var HOSTS = { laptop: 1, resolver: 1 };
  var COLOR = { query: "q", answer: "a", referral: "w", nodata: "w", nx: "x", lost: "x" };

  function draw(sim, L, step, sel, id) {
    var o = [], W = L.W, H = L.H, ry = H / 2 - 22, ly = Math.max(10, ry - 120), BX = 16, BW = 150, BH = 44;
    var cur = sim.msgs[step - 1];
    var active = {};
    if (cur) { active[cur.from] = 1; active[cur.to] = 1; }
    o.push('<svg class="dn-svg" viewBox="0 0 ' + W + " " + H + '" width="100%" style="max-width:' + W + 'px" xmlns="http://www.w3.org/2000/svg">');
    o.push("<defs>");
    ["q", "a", "w", "x"].forEach(function (c) {
      o.push('<marker id="dn' + id + c + '" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" class="dn-f' + c + '"/></marker>');
    });
    o.push("</defs>");

    // delegation edges and zone boxes
    L.order.forEach(function (zn) {
      var z = L.zones[zn];
      if (z.parent !== null && z.parent !== undefined) {
        var pz = L.zones[z.parent], x1 = pz.x + L.zw, y1 = pz.y + pz.h / 2, x2 = z.x, y2 = z.y + z.h / 2, xm = (x1 + x2) / 2;
        o.push('<path class="dn-edge" d="M' + x1 + "," + y1 + " H" + xm + " V" + y2 + " H" + x2 + '"/>');
      }
    });
    L.order.forEach(function (zn) {
      var z = L.zones[zn];
      o.push('<rect class="dn-zone' + (z.ghost ? " dn-ghost" : "") + '" x="' + z.x + '" y="' + z.y + '" width="' + L.zw + '" height="' + z.h + '" rx="6"/>');
      o.push('<text class="dn-zlabel" x="' + (z.x + 9) + '" y="' + (z.y + 16) + '">' + esc(z.label) + "</text>");
    });

    // arrows (under the nodes)
    var shown = sim.msgs.slice(0, step), hubX = BX + BW;
    shown.forEach(function (m) {
      var isCur = m.n === step, cls = COLOR[m.kind], q = m.dir === "q", g;
      var other = q ? m.to : m.from, b, tb, pos;
      if (HOSTS[m.from] && HOSTS[m.to]) {
        var x = q ? 62 : 118;   // query on the left, reply on the right
        var y1 = m.from === "laptop" ? ly + BH : ry, y2 = m.from === "laptop" ? ry : ly + BH;
        b = bez(x, y1, x, y2); b.p1 = [x, y1]; b.p2 = [x, y2];
        pos = bezAt(b, 0.5);
      } else {
        var nd = L.nodes[ipKey(other)], off = q ? -4 : 4;
        var sy = ry + BH / 2 + off, ny = nd.y + NH / 2 + off;
        b = q ? bez(hubX, sy, nd.x, ny) : bez(nd.x, ny, hubX, sy);
        pos = bezAt(b, q ? 0.84 : 0.28);
      }
      g = '<g class="dn-msg' + (isCur ? " dn-cur" : "") + '">';
      g += '<path class="dn-line dn-s' + cls + (m.kind === "lost" ? " dn-dash" : "") + '" d="' + bezPath(b) + '"' +
        (m.kind === "lost" ? "" : ' marker-end="url(#dn' + id + cls + ')"') + "/>";
      if (m.kind === "lost") { var e = bezAt(b, 0.97); g += '<text class="dn-x" x="' + e[0] + '" y="' + (e[1] + 5) + '" text-anchor="middle">✕</text>'; }
      g += '<circle class="dn-b dn-bg' + cls + '" cx="' + pos[0] + '" cy="' + pos[1] + '" r="9"/>' +
        '<text class="dn-bn" x="' + pos[0] + '" y="' + (pos[1] + 3.5) + '" text-anchor="middle">' + m.n + "</text></g>";
      o.push(g);
    });

    // nodes
    L.order.forEach(function (zn) {
      L.zones[zn].servers.forEach(function (ip) {
        var nd = L.nodes[ipKey(ip)], isDown = sim.down[ipKey(ip)] || L.zones[zn].ghost;
        var fs = Math.min(12, Math.round((nd.w - 56) / (0.62 * ip.length) * 10) / 10);
        o.push('<g class="dn-node" data-ip="' + esc(ip) + '">' +
          '<rect class="dn-nrect' + (active[ip] ? " dn-act" : "") + (isDown ? " dn-dn" : "") + (sel === ipKey(ip) ? " dn-sel" : "") +
          '" x="' + nd.x + '" y="' + nd.y + '" width="' + nd.w + '" height="' + NH + '" rx="5"/>' +
          '<text class="dn-ip" x="' + (nd.x + 10) + '" y="' + (nd.y + 18) + '" style="font-size:' + fs + 'px">' + esc(ip) + "</text>" +
          (isDown ? '<text class="dn-dnl" x="' + (nd.x + nd.w - 8) + '" y="' + (nd.y + 18) + '" text-anchor="end">' +
            (L.zones[zn].ghost ? "none" : "down") + "</text>" : "") + "</g>");
      });
    });
    // laptop and resolver
    (sim.alone ? [["laptop", ry, "Laptop"]] : [["laptop", ly, "Laptop"], ["resolver", ry, "Recursive resolver"]]).forEach(function (b) {
      o.push('<rect class="dn-box' + (active[b[0]] ? " dn-act" : "") + '" x="' + BX + '" y="' + b[1] + '" width="' + BW + '" height="' + BH + '" rx="7"/>' +
        '<text class="dn-bl" x="' + (BX + BW / 2) + '" y="' + (b[1] + 26) + '" text-anchor="middle">' + b[2] + "</text>");
    });
    o.push("</svg>");
    return o.join("");
  }

  function fmtT(t) { return t < 1000 ? Math.round(t) + " ms" : (t / 1000).toFixed(3).replace(/0+$/, "").replace(/\.$/, "") + " s"; }
  function who(a) { return a === "laptop" ? "laptop" : a === "resolver" ? "resolver" : a; }

  function drawLog(sim, step) {
    var o = ['<table class="dn-log"><thead><tr><th>#</th><th>time</th><th>from → to</th><th>message</th></tr></thead><tbody>'];
    sim.log.forEach(function (e) {
      if (e.note !== undefined) {
        if (e.after <= step) o.push('<tr class="dn-note dn-n' + e.kind + '"><td colspan="4">' + esc(e.note) + "</td></tr>");
        return;
      }
      if (e.n > step) return;
      o.push('<tr class="dn-row dn-r' + COLOR[e.kind] + (e.n === step ? " dn-currow" : "") + '" data-n="' + e.n + '"><td>' + e.n + "</td><td>" + fmtT(e.t) + "</td><td>" +
        esc(who(e.from)) + " → " + esc(who(e.to)) + "</td><td>" + (e.lost ? "<s>" : "") + esc(e.text) + (e.lost ? "</s> (lost)" : "") + "</td></tr>");
    });
    o.push("</tbody></table>");
    return o.join("");
  }

  var CSS = [
    ".dn{font-family:inherit;max-width:1100px;margin:1em 0;--dn-q:#1f6feb;--dn-a:#1a8f3c;--dn-x:#d1242f;--dn-w:#b7791f;--dn-edge:#999}",
    "@media (prefers-color-scheme:dark){.dn{--dn-q:#6cb2ff;--dn-a:#56d364;--dn-x:#ff7b72;--dn-w:#e3b341;--dn-edge:#999}}",
    ".dn-controls{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:.5em .9em;margin-bottom:.6em}",
    ".dn-controls label{display:flex;flex-direction:column;font-size:.85em}",
    ".dn-controls label.dn-wide{grid-column:1/-1}",
    ".dn-controls input,.dn-controls select{padding:.2em .3em;font:inherit;width:100%;box-sizing:border-box}",
    ".dn-buttons{display:flex;gap:.5em;margin:.4em 0;flex-wrap:wrap;align-items:center}",
    ".dn-buttons button{padding:.3em .9em;font:inherit;cursor:pointer}",
    ".dn details{margin:.4em 0}.dn summary{cursor:pointer;font-size:.9em}",
    ".dn textarea{width:100%;box-sizing:border-box;font:12px/1.35 ui-monospace,Menlo,Consolas,monospace;margin-top:.3em}",
    ".dn-err{color:var(--dn-x);font-size:.85em;white-space:pre-wrap}",
    ".dn-stats,.dn-legend{font-size:.85em;margin:.4em 0;opacity:.85}",
    ".dn-svg{display:block}.dn-svg text{fill:currentColor;font-family:inherit}",
    ".dn-zone{fill:none;stroke:var(--dn-edge);stroke-dasharray:4 3}.dn-ghost{stroke:var(--dn-x)}",
    ".dn-zlabel{font-size:11px;opacity:.75}",
    ".dn-edge{fill:none;stroke:var(--dn-edge);stroke-width:1.2}",
    ".dn-nrect,.dn-box{fill:Canvas;stroke:currentColor;stroke-width:1;opacity:.95}",
    ".dn-nrect.dn-act,.dn-box.dn-act{stroke-width:2.6;stroke:var(--dn-q)}.dn-nrect.dn-dn{stroke:var(--dn-x);stroke-dasharray:4 2}",
    ".dn-nrect.dn-sel{fill:rgba(31,111,235,.12)}",
    ".dn-node{cursor:pointer}.dn-ip{font-family:ui-monospace,Menlo,Consolas,monospace}",
    ".dn-dnl{font-size:10px;fill:var(--dn-x)!important}.dn-bl{font-size:13px;font-weight:600}",
    ".dn-line{fill:none;stroke-width:1.6;opacity:.45}.dn-cur .dn-line{opacity:1;stroke-width:2.6}",
    ".dn-sq{stroke:var(--dn-q)}.dn-sa{stroke:var(--dn-a)}.dn-sw{stroke:var(--dn-w)}.dn-sx{stroke:var(--dn-x)}.dn-dash{stroke-dasharray:5 4}",
    ".dn-fq{fill:var(--dn-q)}.dn-fa{fill:var(--dn-a)}.dn-fw{fill:var(--dn-w)}.dn-fx{fill:var(--dn-x)}",
    ".dn-bgq{fill:var(--dn-q)}.dn-bga{fill:var(--dn-a)}.dn-bgw{fill:var(--dn-w)}.dn-bgx{fill:var(--dn-x)}",
    ".dn-svg .dn-bn{fill:#fff;font-size:10.5px;font-weight:700}.dn-svg .dn-x{fill:var(--dn-x);font-size:15px;font-weight:700}",
    ".dn-msg .dn-b{opacity:.6}.dn-cur .dn-b{opacity:1}",
    ".dn-log{border-collapse:collapse;font-size:.85em;width:100%;margin-top:.6em}",
    ".dn-log th,.dn-log td{text-align:left;padding:.15em .5em;border-bottom:1px solid rgba(128,128,128,.25);vertical-align:top}",
    ".dn-log td:nth-child(1),.dn-log td:nth-child(2){white-space:nowrap}",
    ".dn-log td:nth-child(3){white-space:nowrap;font-family:ui-monospace,Menlo,Consolas,monospace;font-size:.95em}",
    ".dn-row{cursor:pointer}.dn-currow{background:rgba(31,111,235,.14)}",
    ".dn-rq td:nth-child(1){color:var(--dn-q);font-weight:700}.dn-ra td:nth-child(1){color:var(--dn-a);font-weight:700}",
    ".dn-rw td:nth-child(1){color:var(--dn-w);font-weight:700}.dn-rx td:nth-child(1){color:var(--dn-x);font-weight:700}",
    ".dn-note td{font-style:italic;opacity:.8}.dn-nhead td{font-weight:700;font-style:normal;opacity:1;padding-top:.7em;border-bottom:1px solid currentColor}",
    ".dn-nwarn td{color:var(--dn-x)}",
    ".dn pre{font-size:12px;margin:.4em 0;padding:.4em .6em;border:1px solid rgba(128,128,128,.35);border-radius:4px;overflow-x:auto}"
  ].join("\n");

  function injectCss() {
    if (typeof document === "undefined" || document.getElementById("dn-css")) return;
    var st = document.createElement("style");
    st.id = "dn-css"; st.textContent = CSS;
    document.head.appendChild(st);
  }

  // ------------------------------------------------------------------------ UI

  var FIELDS = [
    { key: "queries", label: "Queries of the laptop: name [A|AAAA|NS|MX], separated by ;", attr: "queries", def: "www.example.org A; www.example.net AAAA; www.example.org A", text: 1, wide: 1 },
    { key: "resolver", label: "Resolver (1 = the laptop asks a resolver, 0 = the laptop resolves by itself, no cache)", attr: "resolver", def: 1, min: 0, max: 1, step: 1, int: 1 },
    { key: "roots", label: "Root servers known by the resolver (addresses)", attr: "roots", def: "198.41.0.4, 170.247.170.2", text: 1, ips: 1 },
    { key: "down", label: "Servers that do not answer (addresses)", attr: "down", def: "", text: 1, ips: 1, empty: 1 },
    { key: "prefer", label: "Resolver tries first", attr: "prefer", def: 4, select: [[4, "IPv4 addresses"], [6, "IPv6 addresses"]] },
    { key: "seed", label: "Server choice: 0 = configuration order, else random with this seed", attr: "seed", def: 0, min: 0, max: 99999, step: 1, int: 1 },
    { key: "delay", label: "Resolver ↔ server one-way delay (ms)", attr: "delay", def: 40, min: 1, max: 2000, step: 5 },
    { key: "cdelay", label: "Laptop ↔ resolver one-way delay (ms)", attr: "client-delay", def: 5, min: 0, max: 500, step: 1 },
    { key: "timeout", label: "Resolver timeout (ms)", attr: "timeout", def: 500, min: 1, max: 10000, step: 50 },
    { key: "cache", label: "Resolver cache (1 = on, 0 = off)", attr: "cache", def: 1, min: 0, max: 1, step: 1, int: 1 },
    { key: "ttl", label: "TTL of A and AAAA records (s)", attr: "ttl", def: 300, min: 0, max: 100000, step: 10, int: 1 },
    { key: "nsttl", label: "TTL of NS records and glue (s)", attr: "ns-ttl", def: 3600, min: 0, max: 1000000, step: 60, int: 1 },
    { key: "gap", label: "Time between two queries (s)", attr: "gap", def: 10, min: 0, max: 100000, step: 1, int: 1 }
  ];

  function recordsText(srv) {
    return "; server " + srv.ip + ", zone " + fq(srv.zone) + "\n" + srv.records.map(rrText).join("\n");
  }

  function mountDNS(el, opts) {
    injectCss();
    opts = opts || {};
    var id = ++uid, vals = {}, inputs = {};
    FIELDS.forEach(function (f) {
      var v = opts[f.key];
      if (v === undefined) {
        var a = el.getAttribute("data-" + f.attr);
        if (a !== null) v = f.text ? a : parseFloat(a);
      }
      vals[f.key] = v === undefined ? f.def : v;
    });
    var config = opts.config !== undefined ? opts.config : el.getAttribute("data-config") || DEFAULT_CONFIG;
    var animate = opts.animate !== false && el.getAttribute("data-animate") !== "false";

    el.innerHTML = "";
    el.classList.add("dn");
    var controls = document.createElement("div"); controls.className = "dn-controls";
    FIELDS.forEach(function (f) {
      var lab = document.createElement("label"); lab.textContent = f.label;
      if (f.wide) lab.className = "dn-wide";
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
    });
    var det = document.createElement("details");
    var sum = document.createElement("summary"); sum.textContent = "Configuration of the name servers (editable)";
    var ta = document.createElement("textarea"); ta.rows = 24; ta.spellcheck = false; ta.value = config;
    det.appendChild(sum); det.appendChild(ta);
    var buttons = document.createElement("div"); buttons.className = "dn-buttons";
    var btn = {};
    [["run", "Run"], ["reset", "Restore the configuration"], ["step", "Step ▶"], ["play", "Play"], ["all", "Show all"]].forEach(function (b) {
      var x = document.createElement("button"); x.textContent = b[1]; buttons.appendChild(x); btn[b[0]] = x;
    });
    var err = document.createElement("div"); err.className = "dn-err";
    var stats = document.createElement("div"); stats.className = "dn-stats";
    var legend = document.createElement("div"); legend.className = "dn-legend";
    legend.innerHTML = "Tree of servers: each box is a zone, each line a delegation; servers are identified by their address. " +
      "Numbered arrows: <b style='color:var(--dn-q)'>queries</b>, <b style='color:var(--dn-w)'>referrals</b>, " +
      "<b style='color:var(--dn-a)'>answers</b>, <b style='color:var(--dn-x)'>errors and timeouts</b>. " +
      "Click a server to see its records, a line of the log to jump to that message.";
    var out = document.createElement("div"), conf = document.createElement("pre"), logDiv = document.createElement("div");
    conf.style.display = "none";
    [controls, det, buttons, err, stats, legend, out, conf, logDiv].forEach(function (x) { el.appendChild(x); });

    var sim = null, L = null, step = 0, sel = null, timer = null;

    function read() {
      var p = { config: ta.value }, bad = [];
      FIELDS.forEach(function (f) {
        var s = inputs[f.key].value;
        if (f.ips) {
          var a = s.split(/[\s,;]+/).filter(Boolean);
          if (!a.length && !f.empty) bad.push(f.label + ": at least one address");
          a.forEach(function (x) { if (!isIP(x)) bad.push("'" + x + "' is not an IP address"); });
          p[f.key] = a;
        } else if (f.text) p[f.key] = s;
        else {
          var v = parseFloat(s);
          if (isNaN(v) || (f.min !== undefined && (v < f.min || v > f.max))) bad.push(f.label + " must be in [" + f.min + ", " + f.max + "]");
          p[f.key] = f.int || f.select ? Math.round(v) : v;
        }
      });
      if (bad.length) { err.textContent = bad.join("\n"); return null; }
      return p;
    }

    function stop() { if (timer) { clearInterval(timer); timer = null; btn.play.textContent = "Play"; } }
    function show() {
      out.innerHTML = draw(sim, L, step, sel, id);
      logDiv.innerHTML = drawLog(sim, step);
      btn.step.disabled = btn.play.disabled = step >= sim.msgs.length;
      if (step >= sim.msgs.length) stop();
    }
    function go() {
      stop();
      var p = read(); if (!p) return;
      sim = simulateDNS(p);
      if (sim.errors) { err.textContent = sim.errors.join("\n"); return; }
      err.textContent = "";
      L = layoutTree(sim); sel = null; conf.style.display = "none";
      var s = sim.stats, last = sim.results.map(function (r, i) {
        return (i + 1) + ": " + (r.answer.length ? r.answer.map(function (a) { return a.value; }).join(", ") : r.rcode === "NOERROR" ? "no data" : r.rcode) + (r.cached ? " (cache)" : "");
      });
      stats.textContent = sim.msgs.length + " messages, " + s.toServers + " queries sent by " + (sim.alone ? "the laptop" : "the resolver") + " to name servers" +
        (s.timeouts ? " (" + s.timeouts + " timeout" + (s.timeouts > 1 ? "s" : "") + ")" : "") + ", finished at t = " + fmtT(sim.endTime) + ". Results — " + last.join("; ") + ".";
      step = animate ? 0 : sim.msgs.length;
      show();
      if (animate) play();
    }
    function play() {
      if (timer) { stop(); return; }
      if (step >= sim.msgs.length) step = 0;
      btn.play.textContent = "Pause";
      timer = setInterval(function () { step++; show(); }, 650);
      step++; show();
    }

    btn.run.addEventListener("click", go);
    btn.reset.addEventListener("click", function () { ta.value = config; go(); });
    btn.step.addEventListener("click", function () { stop(); if (step < sim.msgs.length) { step++; show(); } });
    btn.play.addEventListener("click", play);
    btn.all.addEventListener("click", function () { stop(); step = sim.msgs.length; show(); });
    FIELDS.forEach(function (f) { inputs[f.key].addEventListener("change", go); });
    ta.addEventListener("change", go);
    logDiv.addEventListener("click", function (e) {
      var tr = e.target; while (tr && tr !== logDiv && !(tr.getAttribute && tr.getAttribute("data-n"))) tr = tr.parentNode;
      if (tr && tr !== logDiv) { stop(); step = parseInt(tr.getAttribute("data-n"), 10); show(); }
    });
    out.addEventListener("click", function (e) {
      var g = e.target; while (g && g !== out && !(g.getAttribute && g.getAttribute("data-ip"))) g = g.parentNode;
      if (!g || g === out) return;
      var k = ipKey(g.getAttribute("data-ip")), srv = sim.cfg.servers[k];
      sel = sel === k ? null : k;
      conf.style.display = sel && srv ? "block" : "none";
      if (sel && srv) conf.textContent = recordsText(srv);
      out.innerHTML = draw(sim, L, step, sel, id);
    });
    go();
  }

  ProtoDemo.protocols.dns = mountDNS;
  ProtoDemo.simulateDNS = simulateDNS;
  ProtoDemo.parseDNSConfig = parseConfig;
  ProtoDemo.renderDNS = function (sim, step) { return draw(sim, layoutTree(sim), step, null, 0); };
  ProtoDemo.renderDNSLog = drawLog;
  ProtoDemo.DNS_DEFAULT_CONFIG = DEFAULT_CONFIG;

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

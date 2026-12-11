/*
 * BGP/MPLS IP VPNs (RFC 4364).
 *
 * A provider network (an IGP with Segment Routing: SR-MPLS Node-SIDs as transport labels, no LDP, no RSVP-TE) connects the customer sites. The provider edge routers (PE) hold one VRF
 * (virtual routing and forwarding table) per customer attached to them; the provider routers (P) run no BGP; route reflectors (RR) are optional.
 *   - a customer edge router (CE) gives its prefixes to its PE (eBGP); the PE installs them in the VRF of the CE and exports them over iBGP as
 *     VPN-IPv4 routes: the NLRI is "RD:prefix" (the 8-byte Route Distinguisher makes overlapping customer addresses distinct), with the export
 *     Route Targets (extended communities), a VPN label allocated by the egress PE, and itself as next hop;
 *   - a PE (not a route reflector) keeps a VPN-IPv4 route only if one of its VRFs imports one of its Route Targets (RFC 4364 section 4.3.2); a route reflector keeps all;
 *   - each VRF selects its routes (BGP decision process among the routes with the same IPv4 prefix whatever their RD) and forwards the packets of its CEs;
 *   - forwarding: the ingress PE looks up the destination in the VRF of the incoming CE and pushes two labels: the Node-SID of the egress PE (label = SRGB of the receiving router + index) that leads to the egress PE through the P routers
 *     (kept or swapped at every hop, popped by the penultimate hop) and the VPN label, which tells the egress PE which VRF must forward the packet (RFC 4364 section 4.1, 5).
 * Each VPN-IPv4 NLRI is an independent BGP route: one instance of the iBGP core of ibgp.js (decision process, route reflection, IGP) per NLRI.
 *
 * Plain functions (parse*, makeVpn, originate, vrfTable, trace, ...) tested outside a browser (tests/vpn.js), then the page (mountVPN).
 * Depends on routing.js, bgp.js and ibgp.js.
 */
(function (global) {
  "use strict";
  var ProtoDemo = global.ProtoDemo || (global.ProtoDemo = { protocols: {} });
  var base = ProtoDemo.routing || {}, bgp = ProtoDemo.bgp || {}, I = ProtoDemo.ibgp || {};

  var DEFAULT_LINKS = "PE1-P1:1, P1-P2:2, P2-PE2:1, P2-P3:2, P1-P3:5, P3-PE3:1";
  var DEFAULT_POSITIONS = "PE1:80,110; P1:240,170; P2:410,110; PE2:590,90; P3:420,260; PE3:600,270";
  var DEFAULT_PE = "PE1, PE2, PE3";
  var DEFAULT_VRFS = "red: rd=65000:1 rt=65000:1; blue: rd=65000:2 rt=65000:2";
  var DEFAULT_SITES = "CE1: PE1 red 10.1.0.0/24; CE2: PE2 red 10.2.0.0/24; CE3: PE3 red 10.3.0.0/24; CE4: PE1 blue 10.1.0.0/24; CE5: PE3 blue 10.5.0.0/24";
  var COLORS = ["#d1242f", "#1f6feb", "#1a8f3c", "#bf8700", "#8250df", "#0a7ea4"];
  var INF = Infinity, RADIUS = 22, uid = 0;

  function esc(s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;"); }

  // ------------------------------------------------------------------ parsing

  function parseList(text, routers, what) {
    var out = [], errors = [];
    String(text || "").split(/[,;\s]+/).forEach(function (x) {
      if (!x) return;
      if (routers.indexOf(x) < 0) { errors.push(what + ": unknown router " + x); return; }
      if (out.indexOf(x) < 0) out.push(x);
    });
    return { list: out, errors: errors };
  }

  /**
   * "red: rd=65000:1 rt=65000:1; blue: rd=65000:2 import=65000:2+65000:9 export=65000:2" -> {vrfs: {name: {name, rd, imp, exp, color}}, order, errors}
   * rt= sets both lists; import= / export= take several Route Targets separated by +; without them the RT is the RD; without rd the RD is 65000:<number of the VRF>
   */
  function parseVrfs(text) {
    var vrfs = {}, order = [], errors = [];
    String(text || "").split(/[;\n]+/).forEach(function (item) {
      item = item.trim(); if (!item) return;
      var m = /^([A-Za-z][A-Za-z0-9_-]*)\s*:\s*(.*)$/.exec(item);
      if (!m) { errors.push("VRFs: expected 'red: rd=65000:1 rt=65000:1', got '" + item + "'"); return; }
      var v = { name: m[1], rd: null, imp: null, exp: null, color: COLORS[order.length % COLORS.length] }, ok = true;
      if (vrfs[v.name]) { errors.push("VRFs: " + v.name + " is defined twice"); return; }
      m[2].split(/\s+/).forEach(function (tok) {
        if (!tok) return;
        var kv = /^(rd|rt|import|export)=(\S+)$/.exec(tok);
        if (!kv) { errors.push("VRFs: cannot read '" + tok + "' in '" + item + "' (rd=, rt=, import=, export=)"); ok = false; return; }
        var vals = kv[2].split("+");
        vals.forEach(function (x) { if (!/^\d+(\.\d+){0,3}:\d+$/.test(x)) { errors.push("VRFs: '" + x + "' is not a Route Distinguisher / Route Target (65000:1)"); ok = false; } });
        if (kv[1] === "rd") v.rd = vals[0];
        else if (kv[1] === "rt") { v.imp = vals.slice(); v.exp = vals.slice(); }
        else if (kv[1] === "import") v.imp = vals; else v.exp = vals;
      });
      if (!ok) return;
      if (v.rd === null) v.rd = "65000:" + (order.length + 1);
      if (v.imp === null) v.imp = [v.rd];
      if (v.exp === null) v.exp = [v.rd];
      vrfs[v.name] = v; order.push(v.name);
    });
    if (!order.length && !errors.length) errors.push("VRFs: define at least one VRF");
    return { vrfs: vrfs, order: order, errors: errors };
  }

  /** an IPv4 or IPv6 address: {v: 4 | 6, b: [bytes]} or null ("2001:db8::1" with "::" compression; no embedded IPv4) */
  function parseAddr(a) {
    a = String(a);
    var m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(a);
    if (m) { var b4 = [+m[1], +m[2], +m[3], +m[4]]; return b4.every(function (x) { return x <= 255; }) ? { v: 4, b: b4 } : null; }
    if (!/^[0-9a-fA-F:]+$/.test(a) || a.indexOf(":::") >= 0 || a.split("::").length > 2) return null;
    var halves = a.split("::"), head = halves[0] ? halves[0].split(":") : [], tail = halves.length > 1 && halves[1] ? halves[1].split(":") : [];
    if (halves.length === 1 && head.length !== 8) return null;
    if (halves.length > 1 && head.length + tail.length > 7) return null;
    var groups = head.concat(halves.length > 1 ? new Array(8 - head.length - tail.length).fill("0") : [], tail), b = [];
    for (var k = 0; k < groups.length; k++) { if (!/^[0-9a-fA-F]{1,4}$/.test(groups[k])) return null; var x = parseInt(groups[k], 16); b.push(x >> 8, x & 255); }
    return b.length === 16 ? { v: 6, b: b } : null;
  }
  function fmtAddr(x) {
    if (x.v === 4) return x.b.join(".");
    var g = [], best = -1, bestLen = 0, cur = -1, len = 0, k;
    for (k = 0; k < 8; k++) g.push((x.b[2 * k] * 256 + x.b[2 * k + 1]).toString(16));
    for (k = 0; k < 8; k++) { if (g[k] === "0") { if (cur < 0) { cur = k; len = 0; } len++; if (len > bestLen) { best = cur; bestLen = len; } } else cur = -1; }
    if (bestLen < 2) return g.join(":");
    return g.slice(0, best).join(":") + "::" + g.slice(best + bestLen).join(":");
  }
  function validAddr(a) { return !!parseAddr(a); }
  function validPrefix(p) {
    var m = /^([^\/]+)\/(\d+)$/.exec(p), a = m && parseAddr(m[1]);
    return !!a && +m[2] <= (a.v === 4 ? 32 : 128);
  }
  function ip2n(a) { var p = a.split(".").map(Number); return ((p[0] * 256 + p[1]) * 256 + p[2]) * 256 + p[3]; }
  /** -1, 0, 1: IPv4 before IPv6, then by address */
  function addrCmp(x, y) {
    var a = parseAddr(x), b = parseAddr(y);
    if (a.v !== b.v) return a.v - b.v;
    for (var k = 0; k < a.b.length; k++) if (a.b[k] !== b.b[k]) return a.b[k] - b.b[k];
    return 0;
  }
  function masked(a, len) { return a.b.map(function (x, k) { var bits = Math.max(0, Math.min(8, len - 8 * k)); return x & (255 << (8 - bits) & 255); }); }
  /** true if the address a is inside the prefix p ("10.1.0.0/24", "2001:db8:1::/48"); an address of the other family never matches */
  function inPrefix(a, p) {
    var parts = p.split("/"), x = parseAddr(a), y = parseAddr(parts[0]);
    if (!x || !y || x.v !== y.v) return false;
    var m = masked(x, +parts[1]), n = masked(y, +parts[1]);
    return m.every(function (v, k) { return v === n[k]; });
  }
  /** an address used to test a prefix: the first host (network + 1) unless the prefix is a /31, a /32 (IPv6: /127, /128) */
  function sampleAddr(p) {
    var parts = p.split("/"), a = parseAddr(parts[0]), len = +parts[1], max = a.v === 4 ? 32 : 128;
    if (len > max - 2) return fmtAddr(a);
    var b = masked(a, len), k = b.length - 1;
    while (k >= 0 && ++b[k] === 256) { b[k] = 0; k--; }
    return fmtAddr({ v: a.v, b: b });
  }
  /** 4 or 6 */
  function family(a) { var x = parseAddr(a.split("/")[0]); return x ? x.v : 0; }

  /**
   * "CE1: PE1 red 10.1.0.0/24 10.9.0.0/16 as=65001 med=5 lp=100; CE2: ..." -> {sites: [{ce, id, att, pe, vrf, prefixes, as, med, lp}], errors}
   * A CE can be attached to several PEs (multihoming): "CE1: PE1 red 10.1.0.0/24 | PE2 red2 10.1.0.0/24 med=10" (one attachment per "|", each one with its own VRF, prefixes, med, lp).
   * One entry of `sites` per attachment: ce = name of the customer device, id = key of the attachment (= ce if it has a single attachment, "ce@pe" otherwise), att = number of attachments of the CE.
   */
  function parseSites(text, vrfs, pes) {
    var sites = [], errors = [], seen = {}, nces = 0;
    String(text || "").split(/[;\n]+/).forEach(function (item) {
      item = item.trim(); if (!item) return;
      var m = /^([A-Za-z][A-Za-z0-9_-]*)\s*:\s*(.*)$/.exec(item);
      if (!m) { errors.push("Sites: expected 'CE1: PE1 red 10.1.0.0/24', got '" + item + "'"); return; }
      var ce = m[1], atts = m[2].split("|"), mine = [], ok = true, defAs = 65001 + nces;
      if (seen[ce]) { errors.push("Sites: " + ce + " appears twice"); return; }
      atts.forEach(function (a) {
        var toks = a.split(/\s+/).filter(Boolean), s = { ce: ce, id: ce, att: atts.length, pe: toks[0], vrf: toks[1], prefixes: [], as: defAs, med: 0, lp: 100 };
        if (pes.indexOf(s.pe) < 0) { errors.push("Sites: " + ce + " is attached to '" + s.pe + "', which is not a PE router"); ok = false; return; }
        if (!vrfs[s.vrf]) { errors.push("Sites: " + ce + " uses the unknown VRF '" + s.vrf + "'"); ok = false; return; }
        if (mine.some(function (x) { return x.pe === s.pe; })) { errors.push("Sites: " + ce + " is attached twice to " + s.pe); ok = false; return; }
        toks.slice(2).forEach(function (tok) {
          var kv = /^(as|med|lp)=(\d+)$/.exec(tok);
          if (kv) { s[kv[1]] = parseInt(kv[2], 10); return; }
          if (validPrefix(tok)) { if (s.prefixes.indexOf(tok) < 0) s.prefixes.push(tok); return; }
          errors.push("Sites: cannot read '" + tok + "' in '" + item + "' (an IPv4 or IPv6 prefix, as=, med=, lp=)"); ok = false;
        });
        if (!s.prefixes.length) { errors.push("Sites: " + ce + " has no prefix" + (atts.length > 1 ? " on its attachment to " + s.pe : "")); ok = false; return; }
        if (atts.length > 1) s.id = ce + "@" + s.pe;
        mine.push(s);
      });
      if (!ok) return;
      seen[ce] = 1; nces++; mine.forEach(function (x) { sites.push(x); });
    });
    if (!sites.length && !errors.length) errors.push("Sites: give at least one customer site");
    return { sites: sites, errors: errors };
  }

  /** the iBGP sessions: "auto" (mesh between the PEs, or each RR with every PE as its client and the RRs in a mesh) or an explicit list (see ibgp.js) */
  function buildSessions(text, pes, rrs) {
    var t = String(text || "").trim(), bgpR = pes.concat(rrs);
    if (t === "" || /^auto$/i.test(t)) {
      var parts = [];
      if (!rrs.length) parts.push("mesh");
      else {
        rrs.forEach(function (r) { pes.forEach(function (p) { parts.push(r + ">" + p); }); });
        for (var i = 0; i < rrs.length; i++) for (var j = i + 1; j < rrs.length; j++) parts.push(rrs[i] + "~" + rrs[j]);
      }
      t = parts.join(", ");
      if (t === "mesh" && pes.length < 2) return { sessions: [], errors: [] };
      return I.parseSessions(t, /mesh/.test(t) ? pes : bgpR);
    }
    return I.parseSessions(t, bgpR);
  }

  // ------------------------------------------------------------------ the VPN network

  function cloneNet(net) {
    return { routers: net.routers, pos: net.pos, errors: [], links: net.links.map(function (l) { return { a: l.a, b: l.b, cost: l.cost, orig: l.orig, down: !!l.down }; }) };
  }
  function cloneSessions(ss) { return ss.map(function (s) { return { a: s.a, b: s.b, rr: s.rr, up: s.up }; }); }

  /**
   * net: provider topology (routing.js parseTopology); cfg: {pes, rrs, vrfs (parseVrfs.vrfs), order, sites, sessions (list of ibgp sessions)}
   * one iBGP instance per VPN-IPv4 NLRI "RD:prefix"; {base (IGP only), nlris: [{key, rd, prefix, sim, origins: [{site, pe, vrf}]}], on: {ce: bool}}
   */
  function makeVpn(net, cfg) {
    var v = { net: net, pes: cfg.pes.slice(), rrs: (cfg.rrs || []).slice(), vrfs: cfg.vrfs, order: cfg.order, sites: cfg.sites, errors: [], nlris: [], on: {}, sessions: cfg.sessions, srgb: cfg.srgb || {}, delivered: 0 };
    v.base = I.makeSim(cloneNet(net), [], cloneSessions(cfg.sessions), { nhs: true });
    var byKey = {};
    cfg.sites.forEach(function (s) {
      v.on[s.id] = false;
      s.prefixes.forEach(function (p) {
        var vrf = cfg.vrfs[s.vrf], key = vrf.rd + ":" + p;
        var n = byKey[key];
        if (!n) { n = byKey[key] = { key: key, rd: vrf.rd, prefix: p, sim: null, origins: [] }; v.nlris.push(n); }
        if (n.origins.some(function (o) { return o.pe === s.pe; })) { v.errors.push("The sites " + n.origins.filter(function (o) { return o.pe === s.pe; })[0].site.id + " and " + s.id + " both give " + p + " to " + s.pe + " with the RD " + vrf.rd + ": not supported (use different RDs)"); return; }
        n.origins.push({ site: s, pe: s.pe, vrf: s.vrf });
      });
    });
    v.nlris.forEach(function (n) {
      var ext = n.origins.map(function (o) { return { router: o.pe, path: [o.site.as], med: o.site.med, lp: o.site.lp, origin: 0 }; });
      n.sim = I.makeSim(cloneNet(net), ext, cloneSessions(cfg.sessions), { nhs: true, prefix: n.key });
    });
    return v;
  }

  /** the VRFs configured on a PE (those of its sites) */
  function vrfsAt(vpn, pe) { var o = []; vpn.sites.forEach(function (s) { if (s.pe === pe && o.indexOf(s.vrf) < 0) o.push(s.vrf); }); return o; }
  function originAt(n, pe) { return n.origins.filter(function (o) { return o.pe === pe; })[0] || null; }
  /** the export Route Targets of the NLRI as advertised by the egress PE */
  function rtsOf(vpn, n, egress) { var o = originAt(n, egress); return o ? vpn.vrfs[o.vrf].exp.slice() : []; }
  /** which VRFs of the PE import the route of the NLRI originated at `egress` */
  function importers(vpn, pe, n, egress) {
    var rts = rtsOf(vpn, n, egress);
    return vrfsAt(vpn, pe).filter(function (vn) { return vpn.vrfs[vn].imp.some(function (x) { return rts.indexOf(x) >= 0; }); });
  }
  /** does the router keep the VPN-IPv4 route? a route reflector keeps all of them; a PE only if one of its VRFs imports one of the Route Targets (RFC 4364 4.3.2) */
  function accepts(vpn, n, to, egress) {
    if (vpn.rrs.indexOf(to) >= 0) return { ok: true, why: "route reflector: keeps every VPN-IPv4 route" };
    if (vpn.pes.indexOf(to) < 0) return { ok: false, why: "not a PE" };
    var imp = importers(vpn, to, n, egress);
    if (imp.length) return { ok: true, why: "imported into " + imp.join(", ") };
    return { ok: false, why: "no VRF of " + to + " imports the Route Target " + rtsOf(vpn, n, egress).join(", ") + ": the PE discards the route" };
  }

  /** the label allocated by the egress PE for a VRF (per-VRF label allocation: the egress looks the destination up in that VRF) */
  function vpnLabel(vpn, pe, vrf) { return 1000 + 10 * (vpn.pes.indexOf(pe) + 1) + vpn.order.indexOf(vrf) + 1; }
  /** SRGB start of a router (default 16000); the Node-SID index of a router is its position in the topology + 1 */
  function srgbStart(vpn, x) { return vpn.srgb && vpn.srgb[x] !== undefined ? vpn.srgb[x] : 16000; }
  /** the SR-MPLS label of the Node-SID of `fec` as used on a link towards router x: SRGB start of x + index of fec (RFC 8402, 8660) */
  function srLabel(vpn, x, fec) { return srgbStart(vpn, x) + vpn.net.routers.indexOf(fec) + 1; }
  /** "16000" or "16000, P2=20000": the SRGB start of every router and of some routers */
  function parseSrgb(text, routers) {
    var map = {}, errors = [], def = 16000;
    String(text || "").split(/[,;\s]+/).forEach(function (t) {
      if (!t) return;
      var m = /^(?:([A-Za-z][A-Za-z0-9_-]*)=)?(\d+)$/.exec(t);
      if (!m || +m[2] < 16 || +m[2] > 1000000) { errors.push("SRGB: expected '16000' or 'P2=20000', got '" + t + "'"); return; }
      if (!m[1]) def = +m[2]; else if (routers.indexOf(m[1]) < 0) errors.push("SRGB: unknown router " + m[1]); else map[m[1]] = +m[2];
    });
    routers.forEach(function (r) { if (map[r] === undefined) map[r] = def; });
    return { srgb: map, errors: errors };
  }

  /** deliver one iBGP message of the NLRI instance: a PE without matching import RT discards the UPDATE */
  function deliver(vpn, n, msg) {
    if (msg.kind === "update") {
      var ac = accepts(vpn, n, msg.to, msg.nh);
      if (!ac.ok) { n.sim.delivered++; return { dropped: false, discarded: true, why: ac.why, msgs: [], res: null, router: msg.to }; }
    }
    return I.deliver(n.sim, msg);
  }
  /** deliver the messages and what they trigger; {steps: [{msg, ev}], converged} */
  function run(vpn, n, msgs, max) {
    var queue = msgs.slice(), steps = [], limit = max || 3000;
    while (queue.length && steps.length < limit) {
      var m = queue.shift(), ev = deliver(vpn, n, m);
      steps.push({ msg: m, ev: ev });
      if (!ev.dropped) queue = queue.concat(ev.msgs || []);
    }
    return { steps: steps, converged: queue.length === 0, count: steps.length };
  }

  /** a CE starts (on = true) or stops advertising its prefixes to its PE: [{nlri, evt, run}] */
  function originate(vpn, id, on) {
    var site = vpn.sites.filter(function (s) { return s.id === id; })[0], out = [];
    if (!site || vpn.on[id] === on) return null;
    vpn.on[id] = on;
    vpn.nlris.forEach(function (n) {
      if (!n.origins.some(function (o) { return o.site === site; })) return;
      var o = originAt(n, site.pe);
      // the PE exports the route as long as one of the CEs behind it gives the prefix: here a NLRI has one origin per PE
      var ev = I.inject(n.sim, site.pe, on);
      out.push({ nlri: n, ev: ev, run: ev ? run(vpn, n, ev.msgs) : null });
    });
    return out;
  }

  /** the routes of the VRF at a PE: [{prefix, kind: "CE" | "BGP" | "local VRF", ce, egress, label, nlri, rts, best, others: [...]}] sorted by prefix */
  function vrfTable(vpn, pe, vrf) {
    var cands = {};   // prefix -> [candidate]
    function add(prefix, c) { (cands[prefix] = cands[prefix] || []).push(c); }
    vpn.sites.forEach(function (s) {
      if (s.pe !== pe || s.vrf !== vrf || !vpn.on[s.id]) return;
      s.prefixes.forEach(function (p) { add(p, { prefix: p, kind: "CE", ce: s.ce, cid: s.id, egress: pe, label: null, nlri: vpn.vrfs[vrf].rd + ":" + p, rts: [], lp: s.lp, path: [s.as], med: s.med, origin: 0, ibgp: false, igp: 0, rid: pe, ok: true }); });
    });
    vpn.nlris.forEach(function (n) {
      var b = n.sim.rib[pe] && n.sim.rib[pe].best;
      if (!b) return;
      var egress = b.ext ? pe : b.egress, o = originAt(n, egress);
      if (!o || !vpn.vrfs[vrf].imp.some(function (x) { return vpn.vrfs[o.vrf].exp.indexOf(x) >= 0; })) return;
      if (b.ext && o.vrf === vrf) return;   // the CE route of this very VRF is already there
      add(n.prefix, { prefix: n.prefix, kind: b.ext ? "local VRF" : "BGP", ce: b.ext ? o.site.ce : null, cid: b.ext ? o.site.id : null, egress: egress, label: b.ext ? null : vpnLabel(vpn, egress, o.vrf), nlri: n.key, rts: rtsOf(vpn, n, egress), lp: b.lp, path: b.path.slice(), med: b.med, origin: b.origin, ibgp: !b.ext, igp: b.ext ? 0 : b.igp, rid: b.ext ? pe : (b.rid || egress), ok: true, originVrf: o.vrf });
    });
    var out = [];
    Object.keys(cands).sort().forEach(function (p) {
      var res = bgp.decide(cands[p]), best = res.best;
      best.best = true; best.others = cands[p].filter(function (c) { return c !== best; }); best.decidedBy = res.decidedBy;
      out.push(best);
    });
    return out;
  }
  /** longest-prefix match of the address in the VRF table */
  function lookup(table, addr) {
    var best = null;
    table.forEach(function (r) { if (inPrefix(addr, r.prefix) && (!best || +r.prefix.split("/")[1] > +best.prefix.split("/")[1])) best = r; });
    return best;
  }

  /**
   * the path of a packet from the CE `ceName` to the address `addr`:
   * {status: "delivered" | "dropped", ce (destination), ingress, egress, vrf, nodes (CE, PE, P, ..., PE, CE), hops: [{from, to, stack}], label, why}
   * stack: the labels on the link, top first: [Node-SID label of the egress PE for the receiving router, VPN label]; the penultimate hop pops the transport label
   */
  /** the attachment of a CE: by id ("CE1@PE2"), or by name (a multihomed CE sends through its first attachment that is up) */
  function siteOf(vpn, name) {
    var byId = vpn.sites.filter(function (x) { return x.id === name; })[0];
    if (byId) return byId;
    var all = vpn.sites.filter(function (x) { return x.ce === name; });
    return all.filter(function (x) { return vpn.on[x.id]; })[0] || all[0] || null;
  }
  function trace(vpn, ceName, addr) {
    var s = siteOf(vpn, ceName);
    var r = { status: "dropped", ce: null, cid: null, ingress: s.pe, egress: null, vrf: s.vrf, nodes: [s.id, s.pe], hops: [], label: null, why: "" };
    var tab = vrfTable(vpn, s.pe, s.vrf), e = lookup(tab, addr);
    if (!e) { r.why = "no route to " + addr + " in the VRF " + s.vrf + " of " + s.pe + " (the traffic of a VPN stays inside its VPN)"; return r; }
    r.prefix = e.prefix;
    if (e.kind === "CE") { r.status = "delivered"; r.ce = e.ce; r.cid = e.cid; r.egress = s.pe; r.nodes.push(e.cid); r.why = "local site"; return r; }
    if (e.kind === "local VRF") { r.status = "delivered"; r.ce = e.ce; r.cid = e.cid; r.egress = s.pe; r.nodes.push(e.cid); r.why = "route leaked from the VRF " + e.originVrf + " of the same PE (Route Target)"; return r; }
    var eg = e.egress, label = e.label, x = s.pe, guard = 0;
    r.egress = eg; r.label = label;
    while (x !== eg && guard++ <= vpn.net.routers.length) {
      var ent = vpn.base.igp[x][eg];
      if (!ent) { r.why = "the egress PE " + eg + " is not reachable in the IGP at " + x; r.at = x; return r; }
      var n = ent.nexts[0];
      r.hops.push({ from: x, to: n, stack: n === eg ? [label] : [srLabel(vpn, n, eg), label] });
      r.nodes.push(n); x = n;
    }
    if (x !== eg) { r.why = "forwarding loop in the provider network"; return r; }
    // the egress PE: the VPN label selects the VRF
    var tab2 = vrfTable(vpn, eg, e.originVrf), e2 = lookup(tab2, addr);
    if (!e2 || e2.kind !== "CE") { r.why = "at " + eg + " the VRF " + e.originVrf + " has no route to " + addr + " (the CE stopped advertising it)"; return r; }
    r.status = "delivered"; r.ce = e2.ce; r.cid = e2.cid; r.nodes.push(e2.cid); r.why = "";
    return r;
  }

  /** every CE (source) towards the sample address of every distinct prefix: {prefixes, addrs, rows: [{ce, results: {prefix: trace}}]} */
  function matrix(vpn) {
    var prefixes = [];
    vpn.sites.forEach(function (s) { s.prefixes.forEach(function (p) { if (prefixes.indexOf(p) < 0) prefixes.push(p); }); });
    prefixes.sort(function (a, b) { return addrCmp(a.split("/")[0], b.split("/")[0]) || (+a.split("/")[1] - +b.split("/")[1]); });
    var rows = vpn.sites.map(function (s) {
      var res = {};
      prefixes.forEach(function (p) { res[p] = trace(vpn, s.id, sampleAddr(p)); });
      return { ce: s.id, site: s, results: res };
    });
    return { prefixes: prefixes, rows: rows };
  }

  /** the label forwarding table of a router: the Node-SID labels (continue / swap / pop) and, for a PE, the VPN labels (pop, then the VRF lookup) */
  function labelTable(vpn, r) {
    var rows = [];
    Object.keys(vpn.base.igp[r]).sort().forEach(function (y) {
      var ent = vpn.base.igp[r][y], mine = srLabel(vpn, r, y), outs = ent.nexts.map(function (nh) {
        if (nh === y) return "pop (penultimate hop), forward to " + nh;
        var out = srLabel(vpn, nh, y);
        return (out === mine ? "forward with the same label" : "swap " + out) + " to " + nh;
      });
      rows.push({ label: mine, what: "Node-SID of " + y, action: outs.join(" / ") });
    });
    vrfsAt(vpn, r).forEach(function (vn) { rows.push({ label: vpnLabel(vpn, r, vn), what: "VPN label of " + vn, action: "pop, look the destination up in the VRF " + vn }); });
    return rows;
  }

  /** a provider link fails / is repaired, or its cost changes: applied to the IGP and to every NLRI instance; returns the runs */
  function setLinkUp(vpn, a, b, up) {
    var out = [], r0 = I.setLinkUp(vpn.base, a, b, up);
    if (!r0) return null;
    vpn.nlris.forEach(function (n) { var r = I.setLinkUp(n.sim, a, b, up); if (r) out.push({ nlri: n, r: r, run: run(vpn, n, r.msgs) }); });
    return { cut: r0.cut, restored: r0.restored, runs: out };
  }
  function setIgpCost(vpn, a, b, cost) {
    var out = [], r0 = I.setIgpCost(vpn.base, a, b, cost);
    if (!r0) return null;
    vpn.nlris.forEach(function (n) { var r = I.setIgpCost(n.sim, a, b, cost); if (r) out.push({ nlri: n, r: r, run: run(vpn, n, r.msgs) }); });
    return { old: r0.old, runs: out };
  }

  ProtoDemo.vpn = {
    DEFAULT_LINKS: DEFAULT_LINKS, DEFAULT_POSITIONS: DEFAULT_POSITIONS, DEFAULT_PE: DEFAULT_PE, DEFAULT_VRFS: DEFAULT_VRFS, DEFAULT_SITES: DEFAULT_SITES, COLORS: COLORS,
    parseList: parseList, parseVrfs: parseVrfs, parseSites: parseSites, buildSessions: buildSessions, validPrefix: validPrefix, inPrefix: inPrefix, sampleAddr: sampleAddr, ip2n: ip2n, parseAddr: parseAddr, fmtAddr: fmtAddr, validAddr: validAddr, addrCmp: addrCmp, family: family,
    makeVpn: makeVpn, vrfsAt: vrfsAt, rtsOf: rtsOf, importers: importers, accepts: accepts, vpnLabel: vpnLabel, srLabel: srLabel, srgbStart: srgbStart, parseSrgb: parseSrgb, deliver: deliver, run: run, originate: originate,
    vrfTable: vrfTable, lookup: lookup, trace: trace, matrix: matrix, labelTable: labelTable, setLinkUp: setLinkUp, setIgpCost: setIgpCost,
    siteOf: siteOf, originAt: originAt, svgOf: svgOf, cePositions: cePositions, injectCss: injectCss
  };

  // ------------------------------------------------------------------ the page

  var CSS = [
    ".vp-link{cursor:pointer}.vp-link .rt-vis{stroke:var(--rt-link);stroke-width:4}.vp-link .rt-hit{stroke:transparent;stroke-width:14}.vp-link.vp-sel .rt-vis{stroke-width:7}.vp-link.vp-dead .rt-vis{stroke:var(--rt-news);stroke-dasharray:7 6}.vp-link.vp-path .rt-vis{stroke:var(--rt-msg);stroke-width:7}",
    ".vp-link .rt-cbg{fill:var(--vp-bg,#fff);stroke:var(--rt-link)}.vp-link .rt-cost{font-size:13px;fill:currentColor}.rt{--vp-bg:#fff;--vp-amber:#bf8700}@media (prefers-color-scheme:dark){.rt{--vp-bg:#222;--vp-amber:#e3b341}}",
    ".vp-acchit{stroke:transparent;stroke-width:14;cursor:pointer}.vp-acc{stroke-width:3;stroke-dasharray:2 3;opacity:.8}.vp-acc.vp-off{opacity:.3}.vp-accg:hover .vp-acc{stroke-width:5}.vp-acc.vp-path{stroke-dasharray:none;stroke-width:5;opacity:1}",
    ".vp-sess{fill:none;stroke:var(--rt-up);stroke-width:2.5;opacity:.85}.vp-sessg.vp-down .vp-sess{stroke:var(--rt-news);stroke-dasharray:5 5}.vp-hide .vp-sessg{display:none}.vp-hit{fill:none;stroke:transparent;stroke-width:12;cursor:pointer}",
    ".vp-node .rt-circ{fill:var(--vp-bg);stroke:var(--rt-link);stroke-width:3}.vp-node.vp-pe .rt-circ{stroke-width:6}.vp-node .rt-name{font-weight:700;fill:currentColor;font-size:14px}.vp-tag{font-size:11px;fill:currentColor;opacity:.75}.vp-node.vp-end .rt-circ{stroke:var(--rt-msg)}",
    ".vp-ce{cursor:pointer}.vp-ce rect{fill:var(--vp-bg);stroke-width:4}.vp-ce.vp-on rect{fill-opacity:1}.vp-ce text{fill:currentColor;font-size:11px}.vp-ce .vp-cename{font-weight:700;font-size:13px}.vp-ce:not(.vp-on) rect{stroke-dasharray:4 3;opacity:.7}",
    ".vp-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(340px,1fr));gap:.6em}.vp-card{border:1px solid rgba(128,128,128,.45);border-radius:8px;padding:.3em .6em}.vp-card h4{margin:.1em 0}",
    ".vp-t{border-collapse:collapse;font-size:.85em;margin:.2em 0;width:100%}.vp-t th,.vp-t td{border:1px solid rgba(128,128,128,.35);padding:.1em .4em;text-align:left}.vp-t tr.vp-best td{background:rgba(26,143,60,.15)}.vp-t tr.vp-bad td{opacity:.6}",
    ".vp-m{width:auto}.vp-m td[data-ce]{cursor:pointer;text-align:center}.vp-m td.vp-selc{outline:2px solid currentColor;outline-offset:-2px}",
    ".vp-ok{color:var(--rt-up);font-weight:700}.vp-no{color:var(--rt-news);font-weight:700}.vp-lbl{font-family:ui-monospace,Menlo,Consolas,monospace}.vp-panel{margin:.5em 0;padding:.4em .7em;border:1px solid rgba(128,128,128,.45);border-radius:8px}.vp-dot{display:inline-block;width:.8em;height:.8em;border-radius:2px;margin-right:.25em;vertical-align:-1px}"
  ].join("\n");
  function injectCss() {
    if (base.injectCss) base.injectCss();
    if (typeof document === "undefined" || document.getElementById("vp-css")) return;
    var st = document.createElement("style"); st.id = "vp-css"; st.textContent = CSS; document.head.appendChild(st);
  }
  var FIELDS = [
    { key: "links", label: "Provider links with their IGP cost: PE1-P1:1, … (the provider routers: up to 8)", attr: "links", def: DEFAULT_LINKS, text: 1, wide: 1 },
    { key: "positions", label: "Positions (optional): PE1:x,y; P1:x,y; CE1:x,y … in a 700 × 360 area (CEs are placed next to their PE by default)", attr: "positions", def: null, text: 1, wide: 1 },
    { key: "pe", label: "PE routers (they hold the VRFs); the other provider routers are P routers (no BGP)", attr: "pe", def: DEFAULT_PE, text: 1, wide: 1 },
    { key: "rr", label: "Route reflectors (optional, provider routers that are not PEs)", attr: "rr", def: "", text: 1, wide: 1 },
    { key: "sessions", label: "iBGP sessions: auto (mesh of the PEs, or the route reflectors with the PEs as clients), or PE1~PE2, P2>PE1, …", attr: "sessions", def: "auto", text: 1, wide: 1 },
    { key: "srgb", label: "SRGB start (SR-MPLS): 16000, or 16000, P2=20000 for some routers; Node-SID index = position of the router in the topology + 1", attr: "srgb", def: "16000", text: 1, wide: 1 },
    { key: "vrfs", label: "VRFs: red: rd=65000:1 rt=65000:1; blue: rd=65000:2 import=65000:2 export=65000:2 (rt= sets import and export; several RTs with +)", attr: "vrfs", def: DEFAULT_VRFS, text: 1, wide: 1 },
    { key: "sites", label: "Customer sites: CE1: PE1 red 10.1.0.0/24 10.9.0.0/16 as=65001 med=0 lp=100; CE2: …", attr: "sites", def: DEFAULT_SITES, text: 1, wide: 1 }
  ];
  ProtoDemo.vpn.FIELDS = FIELDS;
  function curve(net, a, b) {
    if (a > b) { var t = a; a = b; b = t; }
    var p = net.pos[a], q = net.pos[b], dx = q.x - p.x, dy = q.y - p.y, len = Math.sqrt(dx * dx + dy * dy) || 1, bulge = Math.min(55, 0.2 * len + 10);
    return { a: a, b: b, p: p, q: q, c: { x: (p.x + q.x) / 2 - dy / len * bulge, y: (p.y + q.y) / 2 + dx / len * bulge } };
  }
  function lbl(n) { return "<span class='vp-lbl'>" + n + "</span>"; }
  function dot(vpn, vn) { return "<span class='vp-dot' style='background:" + vpn.vrfs[vn].color + "'></span>"; }

  function cePositions(net, sites, given) {
    var pos = {}, cx = 0, cy = 0;
    net.routers.forEach(function (r) { cx += net.pos[r].x; cy += net.pos[r].y; }); cx /= net.routers.length; cy /= net.routers.length;
    var by = {}, multi = {};
    sites.forEach(function (s) { if (s.att > 1) (multi[s.ce] = multi[s.ce] || []).push(s.pe); else (by[s.pe] = by[s.pe] || []).push(s.ce); });
    function clamp(x, y) { return { x: Math.max(30, Math.min(670, Math.round(x))), y: Math.max(35, Math.min(325, Math.round(y))) }; }
    Object.keys(by).forEach(function (pe) {
      var p = net.pos[pe], dx = p.x - cx, dy = p.y - cy, len = Math.sqrt(dx * dx + dy * dy) || 1, ux = dx / len, uy = dy / len, n = by[pe].length;
      by[pe].forEach(function (ce, k) {
        if (given[ce]) { pos[ce] = given[ce]; return; }
        var off = (k - (n - 1) / 2) * 62;
        pos[ce] = clamp(p.x + ux * 85 - uy * off, p.y + uy * 85 + ux * off);
      });
    });
    Object.keys(multi).forEach(function (ce) {   // a multihomed CE: beyond the middle of its PEs, away from the centre of the network
      if (given[ce]) { pos[ce] = given[ce]; return; }
      var px = 0, py = 0; multi[ce].forEach(function (pe) { px += net.pos[pe].x; py += net.pos[pe].y; }); px /= multi[ce].length; py /= multi[ce].length;
      var dx = px - cx, dy = py - cy, len = Math.sqrt(dx * dx + dy * dy) || 1;
      pos[ce] = clamp(px + dx / len * 80, py + dy / len * 80);
    });
    return pos;
  }

  function svgOf(vpn, cep) {
    var net = vpn.net, o = ['<svg viewBox="0 0 700 360" width="100%" role="img" aria-label="Network"><defs><marker id="vp-m" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="var(--rt-up)"/></marker></defs>'];
    net.links.forEach(function (l, i) {
      var p = net.pos[l.a], q = net.pos[l.b], mx = (p.x + q.x) / 2, my = (p.y + q.y) / 2;
      o.push('<g class="vp-link" data-l="' + i + '" data-e="' + (l.a < l.b ? l.a + "-" + l.b : l.b + "-" + l.a) + '" tabindex="0" role="button" aria-label="Link ' + esc(l.a) + "-" + esc(l.b) + ': IGP cost, fail it"><line class="rt-hit" x1="' + p.x + '" y1="' + p.y + '" x2="' + q.x + '" y2="' + q.y + '"/><line class="rt-vis" x1="' + p.x + '" y1="' + p.y + '" x2="' + q.x + '" y2="' + q.y + '"/>' +
        '<rect x="' + (mx - 12) + '" y="' + (my - 11) + '" width="24" height="22" rx="4" class="rt-cbg"/><text x="' + mx + '" y="' + (my + 5) + '" text-anchor="middle" class="rt-cost">' + l.cost + "</text></g>");
    });
    vpn.sessions.forEach(function (s, i) {
      var cv = curve(net, s.a, s.b), ux = cv.c.x - cv.p.x, uy = cv.c.y - cv.p.y, ul = Math.sqrt(ux * ux + uy * uy) || 1, vx = cv.c.x - cv.q.x, vy = cv.c.y - cv.q.y, vl = Math.sqrt(vx * vx + vy * vy) || 1;
      var d = "M" + (cv.p.x + ux / ul * RADIUS) + "," + (cv.p.y + uy / ul * RADIUS) + " Q" + cv.c.x + "," + cv.c.y + " " + (cv.q.x + vx / vl * (RADIUS + 3)) + "," + (cv.q.y + vy / vl * (RADIUS + 3));
      var mk = !s.rr ? ' marker-start="url(#vp-m)" marker-end="url(#vp-m)"' : (cv.b === s.b ? ' marker-end="url(#vp-m)"' : ' marker-start="url(#vp-m)"');
      o.push('<g class="vp-sessg" data-s="' + i + '" tabindex="0" role="button" aria-label="iBGP session ' + esc(s.a) + " - " + esc(s.b) + ': fail or restore it"><path class="vp-hit" d="' + d + '"/><path class="vp-sess" d="' + d + '"' + mk + "/></g>");
    });
    vpn.sites.forEach(function (s) {
      var p = net.pos[s.pe], q = cep[s.ce];
      o.push('<g class="vp-accg" data-att="' + esc(s.id) + '"><line class="vp-acchit" x1="' + p.x + '" y1="' + p.y + '" x2="' + q.x + '" y2="' + q.y + '"/><line class="vp-acc" data-acc="' + esc(s.id) + '" x1="' + p.x + '" y1="' + p.y + '" x2="' + q.x + '" y2="' + q.y + '" stroke="' + vpn.vrfs[s.vrf].color + '"/></g>');
    });
    net.routers.forEach(function (r) {
      var p = net.pos[r], isPE = vpn.pes.indexOf(r) >= 0, isRR = vpn.rrs.indexOf(r) >= 0, vs = vrfsAt(vpn, r);
      o.push('<g class="vp-node' + (isPE ? " vp-pe" : "") + '" data-r="' + esc(r) + '"><circle class="rt-circ" cx="' + p.x + '" cy="' + p.y + '" r="' + RADIUS + '"/><text class="rt-name" x="' + p.x + '" y="' + (p.y + 5) + '" text-anchor="middle">' + esc(r) + "</text>" +
        '<text class="vp-tag" x="' + p.x + '" y="' + (p.y - RADIUS - 4) + '" text-anchor="middle">' + (isPE ? "PE" : isRR ? "RR (no VRF)" : "P (no BGP)") + "</text>" +
        vs.map(function (vn, k) { return '<rect x="' + (p.x - vs.length * 7 + k * 14) + '" y="' + (p.y + RADIUS + 3) + '" width="12" height="7" fill="' + vpn.vrfs[vn].color + '"/>'; }).join("") + "</g>");
    });
    vpn.sites.forEach(function (s) {
      if (s.id !== vpn.sites.filter(function (x) { return x.ce === s.ce; })[0].id) return;   // one box per CE, even if it has several attachments
      var q = cep[s.ce], c = vpn.vrfs[s.vrf].color;
      o.push('<g class="vp-ce" data-ce="' + esc(s.ce) + '" tabindex="0" role="button" aria-label="Customer site ' + esc(s.ce) + ': advertise or withdraw its prefixes"><rect x="' + (q.x - 27) + '" y="' + (q.y - 16) + '" width="54" height="32" rx="4" stroke="' + c + '"/><text class="vp-cename" x="' + q.x + '" y="' + (q.y - 2) + '" text-anchor="middle">' + esc(s.ce) + "</text>" +
        '<text x="' + q.x + '" y="' + (q.y + 11) + '" text-anchor="middle">' + esc(s.prefixes[0]) + (s.prefixes.length > 1 ? " +" + (s.prefixes.length - 1) : "") + "</text></g>");
    });
    o.push("</svg>");
    return o.join("");
  }

  function mountVPN(el, opts) {
    if (!base.parseTopology || !bgp.decide || !I.makeSim) { el.textContent = "The VPN demo needs routing.js, bgp.js and ibgp.js (load them before vpn.js)."; return; }
    injectCss();
    opts = opts || {};
    var vals = {}, inputs = {};
    FIELDS.forEach(function (f) {
      var v = opts[f.key];
      if (v === undefined) { var a = el.getAttribute("data-" + f.attr); if (a !== null) v = a; }
      vals[f.key] = v === undefined ? f.def : v;
    });
    if (vals.positions === null) vals.positions = vals.links === DEFAULT_LINKS ? DEFAULT_POSITIONS : "";
    el.innerHTML = ""; el.classList.add("rt");
    var controls = document.createElement("div"); controls.className = "rt-controls";
    FIELDS.forEach(function (f) {
      var lab = document.createElement("label"); lab.textContent = f.label; if (f.wide) lab.className = "rt-wide";
      var inp = document.createElement("input"); inp.type = "text";
      inp.value = vals[f.key] === null ? "" : vals[f.key];
      lab.appendChild(inp); controls.appendChild(lab); inputs[f.key] = inp;
      inp.addEventListener("change", reset);
    });
    var buttons = document.createElement("div"); buttons.className = "rt-buttons";
    var bAll = document.createElement("button"), bSess = document.createElement("button"), bReset = document.createElement("button");
    bAll.textContent = "Every CE advertises its prefixes"; bSess.textContent = "Hide the iBGP sessions"; bReset.textContent = "Reset";
    buttons.appendChild(bAll); buttons.appendChild(bSess); buttons.appendChild(bReset);
    var hint = document.createElement("div"); hint.className = "rt-small";
    hint.innerHTML = "A BGP/MPLS VPN (RFC 4364). Each colour is a VRF. <b>Click a customer site (CE)</b> to make it advertise its prefixes to its PE (click again to withdraw). The PE exports them as <b>VPN-IPv4 routes</b> (RD:prefix, Route Targets, VPN label, next hop = the PE) over iBGP; " +
      "a PE keeps a route only if one of its VRFs <b>imports</b> one of its Route Targets. The P routers run no BGP: they forward the packets on the Node-SID label of the egress PE (Segment Routing, no LDP). The table shows what each site reaches when it sends a packet to the first address of each prefix; <b>click a cell</b> to see the path and the labels. " +
      "<b>Click a provider link</b> to change its cost or fail it, <b>click an iBGP session</b> to fail it. A CE attached to two PEs (<code>CE1: PE1 red … | PE2 red2 …</code>) is drawn once: click the CE for all its attachments, an access link for one.";
    var err = document.createElement("div"); err.className = "rt-err";
    var netDiv = document.createElement("div"), status = document.createElement("div"); status.className = "rt-status";
    var panel = document.createElement("div"); panel.className = "rt-linkedit";
    panel.innerHTML = '<span class="rt-ltitle"></span> <span class="vp-cost">New IGP cost (1 to 15): <input type="number" min="1" max="15" step="1" class="rt-lcost"> <button type="button" class="rt-lset">Set cost</button></span> <button type="button" class="rt-lfail">Fail</button> <button type="button" class="rt-lrestore">Restore</button> <button type="button" class="rt-lclose">Close</button> <span class="rt-lerr rt-err"></span>';
    var mxDiv = document.createElement("div"), detDiv = document.createElement("div"); detDiv.className = "vp-panel"; detDiv.style.display = "none";
    var cardsDiv = document.createElement("div"), logDiv = document.createElement("div"); logDiv.className = "rt-log";
    [controls, hint, buttons, err, netDiv, panel, status, mxDiv, detDiv, cardsDiv, logDiv].forEach(function (x) { el.appendChild(x); });

    var vpn = null, cep = null, selLink = null, selSess = null, selCell = null;
    function log(h) { var d = document.createElement("div"); d.className = "rt-entry"; d.innerHTML = h; logDiv.appendChild(d); logDiv.scrollTop = logDiv.scrollHeight; }
    function ceTitle(s) { return dot(vpn, s.vrf) + "<b>" + esc(s.id) + "</b>"; }

    function runLog(runs) {   // log the messages of the NLRI instances
      var h = [];
      runs.forEach(function (rr) {
        var n = rr.nlri;
        if (!rr.run) return;
        rr.run.steps.forEach(function (st) {
          var m = st.msg;
          if (st.ev.dropped) { h.push("The " + m.kind.toUpperCase() + " for " + esc(n.key) + " from " + esc(m.from) + " to " + esc(m.to) + " is lost (session down)."); return; }
          var txt;
          if (m.kind === "withdraw") txt = esc(m.from) + " → " + esc(m.to) + " WITHDRAW " + esc(n.key);
          else txt = esc(m.from) + " → " + esc(m.to) + " UPDATE VPN-IPv4 <b>" + esc(n.key) + "</b>: RT " + rtsOf(vpn, n, m.nh).map(esc).join(" ") + ", VPN label " + lbl(vpnLabel(vpn, m.nh, originAt(n, m.nh).vrf)) + ", next hop " + esc(m.nh);
          if (st.ev.discarded) txt += ". <span class='rt-news'>" + esc(m.to) + " discards it: " + esc(st.ev.why) + "</span>";
          else if (m.kind === "update") {
            var imp = importers(vpn, m.to, n, m.nh);
            txt += ". " + esc(m.to) + (vpn.rrs.indexOf(m.to) >= 0 ? " (route reflector) keeps it" : " imports it into " + (imp.length ? imp.map(function (x) { return dot(vpn, x) + esc(x); }).join(", ") : "no VRF"));
          }
          h.push(txt);
        });
        if (!rr.run.converged) h.push("<span class='rt-news'>The routing of " + esc(n.key) + " does not converge.</span>");
      });
      if (h.length) log(h.join("<br>"));
    }

    function matrixHtml() {
      var mx = matrix(vpn), o = ["<div class='rt-small'><b>Reachability</b>: a packet from each site to the first address of each prefix (click a cell)</div><table class='vp-t vp-m'><tr><th>from \\ to</th>" + mx.prefixes.map(function (p) { return "<th>" + esc(p) + "<br><span class='rt-small'>" + esc(sampleAddr(p)) + "</span></th>"; }).join("") + "</tr>"];
      mx.rows.forEach(function (r) {
        o.push("<tr><th>" + ceTitle(r.site) + " <span class='rt-small'>(" + esc(r.site.vrf) + ")</span></th>" + mx.prefixes.map(function (p) {
          var t = r.results[p], sel = selCell && selCell.ce === r.ce && selCell.prefix === p;
          return "<td data-ce='" + esc(r.ce) + "' data-p='" + esc(p) + "' tabindex='0' class='" + (sel ? "vp-selc" : "") + "'>" + (t.status === "delivered" ? "<span class='vp-ok'>✓ " + esc(t.ce) + "</span>" : "<span class='vp-no'>✗</span>") + "</td>";
        }).join("") + "</tr>");
      });
      o.push("</table>");
      return o.join("");
    }
    function detailHtml() {
      if (!selCell) return null;
      var site = vpn.sites.filter(function (s) { return s.id === selCell.ce; })[0], addr = sampleAddr(selCell.prefix), t = trace(vpn, selCell.ce, addr), o = [];
      o.push("<div><b>" + esc(selCell.ce) + " → " + esc(addr) + "</b> (VRF " + dot(vpn, site.vrf) + esc(site.vrf) + " of " + esc(site.pe) + "): " + (t.status === "delivered" ? "<span class='vp-ok'>delivered to " + esc(t.ce) + "</span>" : "<span class='vp-no'>dropped</span>: " + esc(t.why)) + "</div>");
      var tab = vrfTable(vpn, site.pe, site.vrf), e = lookup(tab, addr);
      if (e) o.push("<div>The VRF " + esc(site.vrf) + " of " + esc(site.pe) + " matches <b>" + esc(e.prefix) + "</b> (" + (e.kind === "CE" ? "the site " + esc(e.ce) + " is attached here" : e.kind === "local VRF" ? "leaked from another VRF of the same PE" : "VPN-IPv4 route " + esc(e.nlri) + ", egress <b>" + esc(e.egress) + "</b>, VPN label " + lbl(e.label)) + ").</div>");
      if (t.hops && t.hops.length) {
        o.push("<div>" + esc(site.pe) + " pushes the VPN label " + lbl(t.label) + " and the Node-SID label of <b>" + esc(t.egress) + "</b>:</div><table class='vp-t'><tr><th>link</th><th>label stack (top first)</th><th>at the receiving router</th></tr>");
        t.hops.forEach(function (h, i) {
          var last = i === t.hops.length - 1, nxt = last ? null : t.hops[i + 1];
          o.push("<tr><td>" + esc(h.from) + " → " + esc(h.to) + "</td><td>" + h.stack.map(lbl).join(" ") + (h.stack.length === 1 ? " <i>(Node-SID popped by the penultimate hop)</i>" : "") + "</td><td>" + (last ? esc(h.to) + " pops the VPN label, which selects the VRF <b>" + esc(e.originVrf) + "</b>, and forwards the IP packet to " + (t.ce ? esc(t.ce) : "the site") : esc(h.to) + " (P router, no BGP): swaps " + lbl(h.stack[0]) + " for " + lbl(nxt.stack[0]) + (nxt.stack.length === 1 ? " (pop towards " + esc(t.egress) + ")" : "")) + "</td></tr>");
        });
        o.push("</table>");
      }
      return o.join("");
    }
    function bgpTable(r) {
      var o = ["<div class='rt-small'><b>BGP</b> VPN-IPv4 routes</div><table class='vp-t'><tr><th></th><th>NLRI (RD:prefix)</th><th>from</th><th>LP</th><th>MED</th><th>IGP</th><th>next hop</th><th>RT</th><th>VPN label</th></tr>"], rows = 0, isRR = vpn.rrs.indexOf(r) >= 0;
      vpn.nlris.forEach(function (n) {
        var rb = n.sim.rib[r];
        rb.cands.forEach(function (c) {
          var isBest = rb.best === c, eg = c.ext ? r : c.egress, org = originAt(n, eg);
          rows++;
          o.push("<tr class='" + (isBest ? "vp-best" : "") + (c.ok ? "" : " vp-bad") + "'><td>" + (isBest ? "&gt;" : c.ok ? "" : "✗") + "</td><td>" + esc(n.key) + "</td><td>" + (c.ext ? "CE " + esc(org.site.ce) : esc(c.from)) + "</td><td>" + c.lp + "</td><td>" + c.med + "</td><td>" + (c.ext ? "–" : c.igp === INF ? "∞" : c.igp) + "</td><td>" + esc(eg) + "</td><td>" + rtsOf(vpn, n, eg).map(esc).join(" ") + "</td><td>" + lbl(vpnLabel(vpn, eg, org.vrf)) + "</td></tr>");
        });
        if (!isRR) n.origins.forEach(function (og) {
          if (og.pe === r || !n.sim.ext[og.pe].on) return;
          var ac = accepts(vpn, n, r, og.pe);
          if (!ac.ok) { rows++; o.push("<tr class='vp-bad'><td>✗</td><td>" + esc(n.key) + "</td><td>" + esc(og.pe) + "</td><td colspan='6'>discarded: " + esc(ac.why) + "</td></tr>"); }
        });
      });
      if (!rows) o.push("<tr><td colspan='9'>none</td></tr>");
      o.push("</table>");
      return o.join("");
    }
    function vrfHtml(r, vn) {
      var tab = vrfTable(vpn, r, vn), o = ["<div class='rt-small'>" + dot(vpn, vn) + "<b>VRF " + esc(vn) + "</b> (RD " + esc(vpn.vrfs[vn].rd) + ", import RT " + vpn.vrfs[vn].imp.map(esc).join(" ") + ", export RT " + vpn.vrfs[vn].exp.map(esc).join(" ") + ")</div><table class='vp-t'><tr><th>prefix</th><th>via</th><th>VPN label</th><th>from NLRI</th></tr>"];
      tab.forEach(function (e) { o.push("<tr><td>" + esc(e.prefix) + "</td><td>" + (e.kind === "CE" ? "CE " + esc(e.ce) + " (eBGP)" : e.kind === "local VRF" ? "leaked: CE " + esc(e.ce) : "PE " + esc(e.egress)) + "</td><td>" + (e.label ? lbl(e.label) : "–") + "</td><td>" + esc(e.nlri) + (e.others.length ? " <span class='rt-small'>(+" + e.others.length + " other)</span>" : "") + "</td></tr>"); });
      if (!tab.length) o.push("<tr><td colspan='4'>empty</td></tr>");
      o.push("</table>");
      return o.join("");
    }
    function cardsHtml() {
      var o = ['<div class="vp-cards">'];
      vpn.net.routers.forEach(function (r) {
        var isPE = vpn.pes.indexOf(r) >= 0, isRR = vpn.rrs.indexOf(r) >= 0;
        o.push('<div class="vp-card" data-r="' + esc(r) + '"><h4>' + esc(r) + (isPE ? " (PE)" : isRR ? " (route reflector)" : " (P router)") + "</h4>");
        if (isPE || isRR) o.push(bgpTable(r)); else o.push("<div class='rt-small'><b>BGP</b>: none. A P router never sees the VPN routes: it only switches labels.</div>");
        if (isPE) vrfsAt(vpn, r).forEach(function (vn) { o.push(vrfHtml(r, vn)); });
        o.push("<div class='rt-small'><b>Label forwarding table</b></div><table class='vp-t'><tr><th>in label</th><th>for</th><th>action</th></tr>");
        labelTable(vpn, r).forEach(function (row) { o.push("<tr><td>" + lbl(row.label) + "</td><td>" + esc(row.what) + "</td><td>" + esc(row.action) + "</td></tr>"); });
        o.push("</table></div>");
      });
      o.push("</div>");
      return o.join("");
    }
    function drawGraph() {
      Array.prototype.forEach.call(netDiv.querySelectorAll(".vp-link"), function (g) {
        var i = parseInt(g.getAttribute("data-l"), 10), l = vpn.base.net.links[i];
        g.classList.toggle("vp-sel", i === selLink); g.classList.toggle("vp-dead", !!l.down); g.classList.remove("vp-path"); g.querySelector(".rt-cost").textContent = l.cost;
      });
      Array.prototype.forEach.call(netDiv.querySelectorAll(".vp-sessg"), function (g) { g.classList.toggle("vp-down", !vpn.base.sessions[parseInt(g.getAttribute("data-s"), 10)].up); });
      Array.prototype.forEach.call(netDiv.querySelectorAll(".vp-ce"), function (g) { var nm = g.getAttribute("data-ce"); g.classList.toggle("vp-on", vpn.sites.some(function (x) { return x.ce === nm && vpn.on[x.id]; })); });
      Array.prototype.forEach.call(netDiv.querySelectorAll(".vp-acc"), function (g) { g.classList.remove("vp-path"); g.classList.toggle("vp-off", !vpn.on[g.getAttribute("data-acc")]); });
      Array.prototype.forEach.call(netDiv.querySelectorAll(".vp-node"), function (g) { g.classList.remove("vp-end"); });
      if (selCell) {
        var t = trace(vpn, selCell.ce, sampleAddr(selCell.prefix));
        var provider = t.nodes.filter(function (x) { return vpn.net.routers.indexOf(x) >= 0; });
        for (var i2 = 0; i2 + 1 < provider.length; i2++) { var a = provider[i2], b = provider[i2 + 1], g2 = netDiv.querySelector('.vp-link[data-e="' + (a < b ? a + "-" + b : b + "-" + a) + '"]'); if (g2) g2.classList.add("vp-path"); }
        [t.nodes[0], t.cid].forEach(function (c) { var g3 = c && netDiv.querySelector('.vp-acc[data-acc="' + c + '"]'); if (g3) g3.classList.add("vp-path"); });
        if (t.egress) { var ge = netDiv.querySelector('.vp-node[data-r="' + t.egress + '"]'); if (ge) ge.classList.add("vp-end"); }
      }
      panel.classList.toggle("rt-open", selLink !== null || selSess !== null);
      if (selLink !== null) { var l2 = vpn.base.net.links[selLink]; panel.querySelector(".rt-ltitle").innerHTML = "<b>Link " + esc(l2.a) + "–" + esc(l2.b) + "</b>: IGP cost " + l2.cost + (l2.down ? ", <span class='rt-news'>failed</span>" : "") + "."; panel.querySelector(".vp-cost").style.display = ""; panel.querySelector(".rt-lfail").disabled = !!l2.down; panel.querySelector(".rt-lrestore").disabled = !l2.down; }
      if (selSess !== null) { var s = vpn.base.sessions[selSess]; panel.querySelector(".rt-ltitle").innerHTML = "<b>iBGP session " + esc(s.a) + (s.rr ? " → " : " – ") + esc(s.b) + "</b>: " + (s.up ? "up" : "<span class='rt-news'>failed</span>") + "."; panel.querySelector(".vp-cost").style.display = "none"; panel.querySelector(".rt-lfail").disabled = !s.up; panel.querySelector(".rt-lrestore").disabled = s.up; }
    }
    function refresh() {
      mxDiv.innerHTML = matrixHtml();
      var d = detailHtml(); detDiv.style.display = d ? "" : "none"; detDiv.innerHTML = d || "";
      cardsDiv.innerHTML = cardsHtml();
      var on = vpn.sites.filter(function (s) { return vpn.on[s.id]; }).map(function (s) { return s.id; });
      status.textContent = on.length ? "Sites advertising their prefixes: " + on.join(", ") + "." : "No site advertises its prefixes yet: click a customer site.";
      drawGraph();
    }
    function reset() {
      var n = base.parseTopology(inputs.links.value, ""), errs = n.errors.slice();
      var given = {}, provTxt = [];
      String(inputs.positions.value || "").split(/;+/).forEach(function (it) {
        it = it.trim(); if (!it) return;
        var m = /^([A-Za-z][A-Za-z0-9_-]*)\s*:\s*(\d+)\s*,\s*(\d+)$/.exec(it);
        if (!m) { errs.push("Positions: expected 'PE1:x,y', got '" + it + "'"); return; }
        if (n.routers.indexOf(m[1]) >= 0) provTxt.push(it); else given[m[1]] = { x: +m[2], y: +m[3] };
      });
      var cfg = null;
      if (!errs.length) {
        n = base.parseTopology(inputs.links.value, provTxt.join(";"));
        var pe = parseList(inputs.pe.value, n.routers, "PE"), rr = parseList(inputs.rr.value, n.routers, "RR"), vr = parseVrfs(inputs.vrfs.value), sg = parseSrgb(inputs.srgb.value, n.routers), st = { sites: [], errors: [] }, ss = { sessions: [], errors: [] };
        if (!pe.list.length && !pe.errors.length) pe.errors.push("PE: give at least one PE router");
        rr.list.forEach(function (x) { if (pe.list.indexOf(x) >= 0) errs.push("RR: " + x + " is a PE (a route reflector with VRFs is not supported)"); });
        if (!vr.errors.length && !pe.errors.length) st = parseSites(inputs.sites.value, vr.vrfs, pe.list);
        if (!errs.length && !pe.errors.length && !rr.errors.length) ss = buildSessions(inputs.sessions.value, pe.list, rr.list);
        errs = errs.concat(pe.errors, rr.errors, sg.errors, vr.errors, st.errors, ss.errors);
        cfg = { pes: pe.list, rrs: rr.list, vrfs: vr.vrfs, order: vr.order, sites: st.sites, sessions: ss.sessions, srgb: sg.srgb };
      }
      if (errs.length) { err.textContent = errs.join("\n"); return; }
      var v = makeVpn(n, cfg);
      if (v.errors.length) { err.textContent = v.errors.join("\n"); return; }
      err.textContent = "";
      vpn = v; cep = cePositions(n, cfg.sites, given); selLink = null; selSess = null; selCell = null;
      netDiv.innerHTML = svgOf(vpn, cep);
      netDiv.classList.toggle("vp-hide", bSess.textContent.indexOf("Show") === 0);
      logDiv.innerHTML = "";
      refresh();
    }
    function toggleAtt(id, on) {
      var res = originate(vpn, id, on), s = vpn.sites.filter(function (x) { return x.id === id; })[0];
      if (!res) return;
      var h = ceTitle(s) + (on ? " advertises " + s.prefixes.map(esc).join(", ") + " to " + esc(s.pe) + " (eBGP, AS " + s.as + (s.med ? ", MED " + s.med : "") + (s.lp !== 100 ? ", local preference " + s.lp : "") + "). " + esc(s.pe) + " installs the routes in the VRF " + dot(vpn, s.vrf) + esc(s.vrf) + " and exports them as VPN-IPv4 routes (RD " + esc(vpn.vrfs[s.vrf].rd) + ", RT " + vpn.vrfs[s.vrf].exp.map(esc).join(" ") + ", VPN label " + lbl(vpnLabel(vpn, s.pe, s.vrf)) + ", next hop " + esc(s.pe) + ")." : " withdraws its prefixes from " + esc(s.pe) + ".");
      log(h); runLog(res);
    }
    function toggleCE(ce) {   // click on a CE: all its attachments (the first click announces, the next one withdraws)
      var all = vpn.sites.filter(function (x) { return x.ce === ce; }), on = !all.some(function (x) { return vpn.on[x.id]; });
      all.forEach(function (x) { toggleAtt(x.id, on); });
      refresh();
    }
    function sessionOp(up) {
      var s = vpn.base.sessions[selSess], out = [];
      I.setSession(vpn.base, s.a, s.b, up);
      vpn.nlris.forEach(function (n) { var r = I.setSession(n.sim, s.a, s.b, up); if (r) out.push({ nlri: n, run: run(vpn, n, r.msgs) }); });
      log("iBGP session <b>" + esc(s.a) + "–" + esc(s.b) + "</b> " + (up ? "comes back up" : "<span class='rt-news'>goes down</span>") + ".");
      runLog(out); refresh();
    }
    function linkOp(up) {
      var l = vpn.base.net.links[selLink], r = setLinkUp(vpn, l.a, l.b, up);
      if (!r) return;
      log("IGP link <b>" + esc(l.a) + "–" + esc(l.b) + "</b> " + (up ? "is repaired" : "<span class='rt-news'>fails</span>") + ". The IGP and the SR paths to the Node-SIDs are recomputed" + (r.cut && r.cut.length ? "; the iBGP sessions " + r.cut.map(function (s) { return esc(s.a) + "–" + esc(s.b); }).join(", ") + " go down" : "") + ".");
      runLog(r.runs); refresh();
    }
    function costOp() {
      var l = vpn.base.net.links[selLink], v = parseFloat(panel.querySelector(".rt-lcost").value);
      if (!(v >= 1 && v <= 15) || v !== Math.floor(v)) { panel.querySelector(".rt-lerr").textContent = "The cost must be a whole number from 1 to 15."; return; }
      var r = setIgpCost(vpn, l.a, l.b, v);
      if (!r) { panel.querySelector(".rt-lerr").textContent = "The cost is already " + v + "."; return; }
      panel.querySelector(".rt-lerr").textContent = "";
      log("IGP link <b>" + esc(l.a) + "–" + esc(l.b) + "</b>: cost " + r.old + " → " + v + ".");
      runLog(r.runs); refresh();
    }
    function activate(g) {
      if (g.getAttribute("data-att")) { var id = g.getAttribute("data-att"); toggleAtt(id, !vpn.on[id]); refresh(); return; }
      if (g.getAttribute("data-ce")) { toggleCE(g.getAttribute("data-ce")); return; }
      if (g.getAttribute("data-s") !== null) { var i = parseInt(g.getAttribute("data-s"), 10); selSess = selSess === i ? null : i; selLink = null; panel.querySelector(".rt-lerr").textContent = ""; drawGraph(); return; }
      var j = parseInt(g.getAttribute("data-l"), 10);
      selLink = selLink === j ? null : j; selSess = null;
      if (selLink !== null) panel.querySelector(".rt-lcost").value = vpn.base.net.links[j].cost;
      panel.querySelector(".rt-lerr").textContent = "";
      drawGraph();
    }
    function target(e) {
      var g = e.target; while (g && g !== netDiv && !(g.getAttribute && (g.getAttribute("data-ce") || g.getAttribute("data-att") || g.getAttribute("data-s") !== null || g.getAttribute("data-l") !== null))) g = g.parentNode;
      return g && g !== netDiv ? g : null;
    }
    netDiv.addEventListener("click", function (e) { var g = target(e); if (g) activate(g); });
    netDiv.addEventListener("keydown", function (e) { if (e.key !== "Enter" && e.key !== " ") return; var g = target(e); if (g) { e.preventDefault(); activate(g); } });
    panel.querySelector(".rt-lset").addEventListener("click", costOp);
    panel.querySelector(".rt-lfail").addEventListener("click", function () { if (selSess !== null) sessionOp(false); else linkOp(false); });
    panel.querySelector(".rt-lrestore").addEventListener("click", function () { if (selSess !== null) sessionOp(true); else linkOp(true); });
    panel.querySelector(".rt-lclose").addEventListener("click", function () { selLink = null; selSess = null; drawGraph(); });
    function pick(e) {
      var td = e.target; while (td && td !== mxDiv && !(td.getAttribute && td.getAttribute("data-ce"))) td = td.parentNode;
      if (!td || td === mxDiv) return;
      var ce = td.getAttribute("data-ce"), p = td.getAttribute("data-p");
      selCell = selCell && selCell.ce === ce && selCell.prefix === p ? null : { ce: ce, prefix: p };
      refresh();
    }
    mxDiv.addEventListener("click", pick);
    mxDiv.addEventListener("keydown", function (e) { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pick(e); } });
    bAll.addEventListener("click", function () { if (vpn) vpn.sites.forEach(function (s) { if (!vpn.on[s.id]) toggleAtt(s.id, true); }); refresh(); });
    bSess.addEventListener("click", function () {
      var hide = bSess.textContent.indexOf("Hide") === 0;
      bSess.textContent = hide ? "Show the iBGP sessions" : "Hide the iBGP sessions"; netDiv.classList.toggle("vp-hide", hide);
    });
    bReset.addEventListener("click", reset);
    reset();
  }

  ProtoDemo.protocols.vpn = mountVPN;
  function autoMount() {
    var nodes = document.querySelectorAll(".protocol-demo[data-protocol]");
    Array.prototype.forEach.call(nodes, function (el) {
      if (el.getAttribute("data-protocol") === "vpn" && !el.getAttribute("data-mounted")) { el.setAttribute("data-mounted", "1"); mountVPN(el); }
    });
  }
  if (typeof document !== "undefined") {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", autoMount);
    else autoMount();
  }
})(typeof window !== "undefined" ? window : this);

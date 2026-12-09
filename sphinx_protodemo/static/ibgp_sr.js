/*
 * iBGP with Segment Routing: a BGP-free core and the BGP Prefix-SID attribute (RFC 8669).
 *
 * Built on the iBGP core of ibgp.js (decision process, route reflection, IGP tables, ...), which is not modified. Here:
 *   - some routers are "core" routers that do not run BGP at all (no iBGP session, no BGP table): they only run the IGP and Segment Routing;
 *   - every router has an SRGB (a range of labels, a local property) and a Node-SID index; the IGP Node-SID of Y is, on a link towards the router X,
 *     the label SRGB(X).start + index(Y) (RFC 8402, 8660);
 *   - the egress border routers (next-hop-self) originate the prefix as a labeled-unicast route (RFC 8277) with the BGP Prefix-SID attribute (RFC 8669, type 40):
 *     a Label-Index TLV (the label is derived from the index and the SRGB of the originator: label = SRGB.start + index; if the index is outside the SRGB the attribute is
 *     "conflicting" and the router allocates a dynamic label instead, section 4.1) and optionally an Originator SRGB TLV (section 3.2). The attribute is propagated unchanged (section 5);
 *     the Label field of the NLRI is the label the originator programmed (section 5.1);
 *   - an ingress router looks up the BGP route (its next hop is the egress) and pushes two labels: the Node-SID of the egress (transport, through the BGP-free core)
 *     and the BGP label of the NLRI. The core routers forward on the top label only; they never see the prefix. With "plain IP" forwarding the same network blackholes the traffic in the core.
 * RFC 8669 itself does not discuss BGP-free cores; the transport through the core is plain SR (RFC 8402).
 *
 * Plain functions (parse*, makeSim, egressInfo, srPath, ...) tested outside a browser (tests/ibgp_sr.js), then the page (mountIBGPSR).
 * Depends on routing.js, bgp.js and ibgp.js.
 */
(function (global) {
  "use strict";
  var ProtoDemo = global.ProtoDemo || (global.ProtoDemo = { protocols: {} });
  var base = ProtoDemo.routing || {}, bgp = ProtoDemo.bgp || {}, I = ProtoDemo.ibgp || {};

  var DEFAULT_LINKS = "I1-C1:1, E1-C1:2, C1-C2:2, C1-C3:5, C2-C3:2, E2-C2:2, E3-C3:1";
  var DEFAULT_POSITIONS = "I1:50,200; E1:210,50; C1:230,200; C2:420,120; C3:430,300; E2:610,60; E3:625,300";
  var DEFAULT_EXTERNAL = "E1: 100 900 med=20; E2: 100 900 med=10; E3: 200 900";
  var DEFAULT_CORE = "C1, C2, C3";
  var DEFAULT_SESSIONS = "mesh";
  var DEFAULT_SRGB = { start: 16000, size: 8000 };
  var DEFAULT_INDEX = 100;
  var DYNAMIC_BASE = 30000;   // dynamic labels (outside the default SRGB)
  var INF = Infinity, RADIUS = 22, uid = 0;

  function esc(s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;"); }

  // ------------------------------------------------------------------ parsing

  /** "C1, C2" -> {list, errors} */
  function parseCore(text, routers) {
    var out = [], errors = [];
    String(text || "").split(/[,;\s]+/).forEach(function (x) {
      if (!x) return;
      if (routers.indexOf(x) < 0) { errors.push("BGP-free routers: unknown router " + x); return; }
      if (out.indexOf(x) < 0) out.push(x);
    });
    if (out.length >= routers.length) errors.push("BGP-free routers: at least one router must run BGP");
    return { core: out, errors: errors };
  }
  /** "R1=16000+8000, R2=20000+4000" -> {srgb: {router: {start, size}}, errors}; the default SRGB 16000+8000 */
  function parseSrgb(text, routers) {
    var srgb = {}, errors = [];
    routers.forEach(function (r) { srgb[r] = { start: DEFAULT_SRGB.start, size: DEFAULT_SRGB.size }; });
    String(text || "").split(/[,;\n]+/).forEach(function (item) {
      item = item.trim(); if (!item) return;
      var m = /^([A-Za-z0-9]+)\s*=\s*(\d+)\s*\+\s*(\d+)$/.exec(item);
      if (!m) { errors.push("SRGB: expected 'R1=16000+8000' (first label + number of labels), got '" + item + "'"); return; }
      if (routers.indexOf(m[1]) < 0) { errors.push("SRGB: unknown router " + m[1]); return; }
      var s = parseInt(m[2], 10), n = parseInt(m[3], 10);
      if (s < 16 || n < 1 || s + n > 1048576) { errors.push("SRGB: labels must be between 16 and 1048575 (" + item + ")"); return; }
      srgb[m[1]] = { start: s, size: n };
    });
    return { srgb: srgb, errors: errors };
  }
  /** "C1=5, E2=9" -> {idx: {router: index}, errors}; default: 1, 2, 3, ... in the order of the router names */
  function parseNodeSids(text, routers) {
    var idx = {}, errors = [], given = {}, used = {};
    String(text || "").split(/[,;\n]+/).forEach(function (item) {
      item = item.trim(); if (!item) return;
      var m = /^([A-Za-z0-9]+)\s*=\s*(\d+)$/.exec(item);
      if (!m) { errors.push("Node-SID indexes: expected 'R1=5', got '" + item + "'"); return; }
      if (routers.indexOf(m[1]) < 0) { errors.push("Node-SID indexes: unknown router " + m[1]); return; }
      given[m[1]] = parseInt(m[2], 10);
    });
    routers.forEach(function (r, i) { idx[r] = given[r] !== undefined ? given[r] : i + 1; });
    routers.forEach(function (r) { if (used[idx[r]]) errors.push("Node-SID indexes: " + idx[r] + " is used by " + used[idx[r]] + " and " + r); used[idx[r]] = r; });
    return { idx: idx, errors: errors };
  }
  /** "100" (all the egress routers) or "E1=100, E2=none, E3=7000000": the Label-Index of the prefix at each egress router (none: no BGP Prefix-SID attribute) */
  function parsePrefixSid(text, borders) {
    var out = {}, errors = [], all = null;
    String(text === undefined || text === null || String(text).trim() === "" ? DEFAULT_INDEX : text).split(/[,;\n]+/).forEach(function (item) {
      item = item.trim(); if (!item) return;
      if (/^\d+$/.test(item)) { all = { kind: "index", index: parseInt(item, 10) }; return; }
      var m = /^([A-Za-z0-9]+)\s*=\s*(\d+|none)$/i.exec(item);
      if (!m) { errors.push("Prefix-SID: expected a label index ('100') or 'E1=100, E2=none', got '" + item + "'"); return; }
      if (borders.indexOf(m[1]) < 0) { errors.push("Prefix-SID: " + m[1] + " is not a border router"); return; }
      out[m[1]] = /^none$/i.test(m[2]) ? { kind: "none" } : { kind: "index", index: parseInt(m[2], 10) };
    });
    borders.forEach(function (b) { if (!out[b]) out[b] = all || { kind: "index", index: DEFAULT_INDEX }; });
    return { attrs: out, errors: errors };
  }

  // ------------------------------------------------------------------ the simulation

  /**
   * net, external, sessions: as for ibgp.js (the sessions must not involve a BGP-free router); opts: {core: [routers without BGP], srgb, idx, attrs (parsePrefixSid), osrgb: boolean (Originator SRGB TLV)}
   * next-hop-self is always on: the next hop of a BGP route is the egress router, reached through the IGP / SR.
   */
  function makeSim(net, external, sessions, opts) {
    opts = opts || {};
    var sim = I.makeSim(net, external, sessions, { nhs: true });
    var srgb = opts.srgb || parseSrgb("", net.routers).srgb, idx = opts.idx || parseNodeSids("", net.routers).idx;
    sim.sr = { core: (opts.core || []).slice(), srgb: srgb, idx: idx, attrs: opts.attrs || parsePrefixSid("", external.map(function (e) { return e.router; })).attrs, osrgb: !!opts.osrgb };
    return sim;
  }
  function isCore(sim, r) { return sim.sr.core.indexOf(r) >= 0; }

  /** the label of the Node-SID of y as seen on a link towards x (the SRGB of the receiving router x) */
  function nodeLabel(sim, x, y) { return sim.sr.srgb[x].start + sim.sr.idx[y]; }
  /** the label that router r would derive from a label index (null: the index is outside its SRGB: "conflicting") */
  function derive(sim, r, index) { var g = sim.sr.srgb[r]; return index < g.size ? g.start + index : null; }
  function dynamicLabel(sim, r) { return DYNAMIC_BASE + sim.net.routers.indexOf(r); }

  /**
   * what the egress border router e advertises for the prefix (RFC 8669): {kind, index, status, label (NLRI label), osrgb ({start, size} or null), why}
   * status: "acceptable" (label = SRGB.start + index), "conflicting" (the index is outside the SRGB of the router: it ignores it and uses a dynamic label, section 4.1), "absent" (no attribute: plain labeled unicast)
   */
  function egressInfo(sim, e) {
    var a = sim.sr.attrs[e] || { kind: "none" };
    if (a.kind === "none") return { kind: "none", index: null, status: "absent", label: dynamicLabel(sim, e), osrgb: null, why: "no BGP Prefix-SID attribute: the egress allocates a dynamic label (RFC 8277)" };
    var l = derive(sim, e, a.index), g = sim.sr.srgb[e];
    if (l === null) return { kind: "index", index: a.index, status: "conflicting", label: dynamicLabel(sim, e), osrgb: sim.sr.osrgb ? { start: g.start, size: g.size } : null, why: "label index " + a.index + " is outside the SRGB " + g.start + "–" + (g.start + g.size - 1) + " of " + e + ": the attribute is conflicting, the router ignores it for the label and uses a dynamic label (RFC 8669 section 4.1); it is still propagated unchanged" };
    return { kind: "index", index: a.index, status: "acceptable", label: l, osrgb: sim.sr.osrgb ? { start: g.start, size: g.size } : null, why: "label = SRGB start " + g.start + " + index " + a.index };
  }
  /** what the ingress router i knows of the route towards the egress e: its own local label for the index (its SRGB differs), and whether the Originator SRGB agrees with the NLRI label */
  function ingressView(sim, i, e) {
    var info = egressInfo(sim, e), v = { info: info, nlri: info.label, ownLabel: null, check: null };
    if (info.index !== null) v.ownLabel = derive(sim, i, info.index);
    if (info.osrgb && info.index !== null) {
      var ol = info.osrgb.start + info.index;
      v.check = info.index >= info.osrgb.size ? "the label index is outside the Originator SRGB" : ol === info.label ? "the Originator SRGB gives the NLRI label " + ol + ": consistent" : "the Originator SRGB gives " + ol + " but the NLRI label is " + info.label;
    }
    return v;
  }

  /**
   * the path of a packet for the prefix from the BGP router src with SR forwarding: the ingress pushes [Node-SID(egress), BGP label]; the core only looks at the top label
   * {status: "ok" | "noroute" | "blackhole", path, exit, hops: [{from, to, stack (labels, top first)}], egress, bgpLabel}
   */
  function srPath(sim, src) {
    var b = sim.rib[src].best;
    if (isCore(sim, src)) return { status: "noroute", path: [src], hops: [], why: "BGP-free router: it does not know the prefix and does not originate traffic for it" };
    if (!b) return { status: "noroute", path: [src], hops: [], why: "no BGP route" };
    if (b.ext) return { status: "ok", path: [src], exit: src, egress: src, hops: [], bgpLabel: null };
    var e = b.egress, x = src, path = [src], hops = [], info = egressInfo(sim, e);
    for (var g = 0; x !== e && g <= sim.net.routers.length; g++) {
      var ent = sim.igp[x][e];
      if (!ent) return { status: "blackhole", path: path, at: x, egress: e, hops: hops, bgpLabel: info.label, why: "the BGP next hop " + e + " is not reachable in the IGP at " + x };
      var n = ent.nexts[0];
      hops.push({ from: x, to: n, stack: n === e ? [info.label] : [nodeLabel(sim, n, e), info.label] });   // penultimate hop popping: the egress receives the BGP label only
      path.push(n); x = n;
    }
    return { status: "ok", path: path, exit: e, egress: e, hops: hops, bgpLabel: info.label };
  }
  /** the paths from all the BGP routers with SR forwarding or with plain IP forwarding (hop by hop BGP lookups: ibgp.js tracePath); counts per status */
  function tracePaths(sim, mode) {
    var results = {}, counts = { ok: 0, deflected: 0, noroute: 0, blackhole: 0, loop: 0 };
    sim.net.routers.forEach(function (r) {
      if (isCore(sim, r)) return;
      var t = mode === "ip" ? I.tracePath(sim, r) : srPath(sim, r);
      if (mode !== "ip" && !t.deflections) t.deflections = [];
      results[r] = t; counts[t.status]++;
    });
    return { results: results, counts: counts };
  }

  /** the label forwarding table of router r: the Node-SIDs (swap / pop) and, for a border router with its external route, the BGP label (pop, forward to the external neighbour) */
  function labelTable(sim, r) {
    var rows = [];
    Object.keys(sim.igp[r]).sort().forEach(function (y) {
      var ent = sim.igp[r][y], nh = ent.nexts;
      var outs = nh.map(function (n) { return n === y ? "pop (penultimate hop)" : "swap " + nodeLabel(sim, n, y); });
      rows.push({ label: nodeLabel(sim, r, y), what: "Node-SID(" + y + ")", action: outs.join(" / "), via: nh.slice() });
    });
    if (sim.ext[r]) { var inf = egressInfo(sim, r); rows.push({ label: inf.label, what: "BGP label of the prefix", action: sim.ext[r].on ? "pop, forward to the external neighbour" : "pop (the external route is not active)", via: [] }); }
    return rows;
  }

  ProtoDemo.ibgpsr = {
    DEFAULT_LINKS: DEFAULT_LINKS, DEFAULT_POSITIONS: DEFAULT_POSITIONS, DEFAULT_EXTERNAL: DEFAULT_EXTERNAL, DEFAULT_CORE: DEFAULT_CORE, DEFAULT_INDEX: DEFAULT_INDEX,
    parseCore: parseCore, parseSrgb: parseSrgb, parseNodeSids: parseNodeSids, parsePrefixSid: parsePrefixSid, makeSim: makeSim, isCore: isCore, nodeLabel: nodeLabel, derive: derive, egressInfo: egressInfo, ingressView: ingressView,
    srPath: srPath, tracePaths: tracePaths, labelTable: labelTable
  };

  // ------------------------------------------------------------------ the page

  var CSS = [
    ".sr-core .rt-circ{stroke-dasharray:5 4;fill:rgba(128,128,128,.18)}.sr-tag{font-size:11px;fill:currentColor;opacity:.7}",
    ".sr-sess{fill:none;stroke:var(--rt-up);stroke-width:3;opacity:.9}.sr-sess.sr-down{stroke:var(--rt-news);stroke-dasharray:5 5}.sr-hit{fill:none;stroke:transparent;stroke-width:14;cursor:pointer}",
    ".sr-link{cursor:pointer}.sr-link .rt-vis{stroke:var(--rt-link);stroke-width:4}.sr-link .rt-hit{stroke:transparent;stroke-width:14}.sr-link.sr-sel .rt-vis{stroke-width:7}.sr-link.sr-dead .rt-vis{stroke:var(--rt-news);stroke-dasharray:7 6}",
    ".sr-link.sr-path .rt-vis{stroke:var(--rt-msg);stroke-width:7}.sr-link .rt-cbg{fill:var(--sr-bg,#fff);stroke:var(--rt-link)}.sr-link .rt-cost{font-size:13px;fill:currentColor}",
    ".rt{--sr-bg:#fff;--sr-amber:#bf8700}@media (prefers-color-scheme:dark){.rt{--sr-bg:#222;--sr-amber:#e3b341}}",
    ".sr-node{cursor:pointer}.sr-node .rt-circ{fill:var(--sr-bg);stroke:var(--rt-link);stroke-width:3}.sr-node.sr-border .rt-circ{stroke-width:5}.sr-node .rt-name{font-weight:700;fill:currentColor}.sr-node.sr-on .rt-circ{stroke:var(--rt-up)}.sr-node.sr-end .rt-circ{stroke:var(--rt-msg);stroke-width:7}",
    ".sr-ext{cursor:pointer}.sr-ext rect{fill:var(--sr-bg);stroke:var(--rt-link);stroke-width:2}.sr-ext.sr-active rect{stroke:var(--rt-up);stroke-width:3}.sr-ext text{font-size:11px;fill:currentColor}",
    ".sr-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(330px,1fr));gap:.6em}.sr-card{border:1px solid rgba(128,128,128,.45);border-radius:8px;padding:.3em .6em}.sr-card h4{margin:.1em 0}",
    ".sr-t{border-collapse:collapse;font-size:.85em;margin:.2em 0;width:100%}.sr-t th,.sr-t td{border:1px solid rgba(128,128,128,.35);padding:.1em .4em;text-align:left}.sr-t tr.sr-best td{background:rgba(26,143,60,.15)}.sr-t tr.sr-bad td{opacity:.55}",
    ".sr-t tr[data-src]{cursor:pointer}.sr-t tr.sr-selrow td{outline:2px solid currentColor;outline-offset:-2px}",
    ".sr-ok{color:var(--rt-up);font-weight:700}.sr-no{color:var(--rt-news);font-weight:700}.sr-warn{color:var(--sr-amber);font-weight:700}",
    ".sr-lbl{font-family:ui-monospace,Menlo,Consolas,monospace}.sr-panel{margin:.5em 0;padding:.4em .7em;border:1px solid rgba(128,128,128,.45);border-radius:8px}"
  ].join("\n");
  function injectCss() {
    if (base.injectCss) base.injectCss();
    if (typeof document === "undefined" || document.getElementById("sr-css")) return;
    var st = document.createElement("style"); st.id = "sr-css"; st.textContent = CSS; document.head.appendChild(st);
  }

  var FIELDS = [
    { key: "links", label: "Internal links with their IGP cost: A-B:5, … (up to 8 routers)", attr: "links", def: DEFAULT_LINKS, text: 1, wide: 1 },
    { key: "positions", label: "Positions (optional): A:x,y; B:x,y; … in a 700 × 360 area", attr: "positions", def: null, text: 1, wide: 1 },
    { key: "core", label: "BGP-free routers (they run only the IGP and Segment Routing)", attr: "core", def: DEFAULT_CORE, text: 1, wide: 1 },
    { key: "sessions", label: "iBGP sessions between the routers that run BGP: mesh, R1~R2, R1>R2 (route reflector and client)", attr: "sessions", def: DEFAULT_SESSIONS, text: 1, wide: 1 },
    { key: "external", label: "External routes at the border routers: E1: 100 900 med=20; E2: …", attr: "external", def: DEFAULT_EXTERNAL, text: 1, wide: 1 },
    { key: "srgb", label: "SRGB of the routers (optional, default 16000+8000): R1=16000+8000, R2=20000+4000", attr: "srgb", def: "", text: 1, wide: 1 },
    { key: "nodesids", label: "Node-SID indexes (optional, default 1, 2, 3, … in the order of the names): R1=5, R2=9", attr: "nodesids", def: "", text: 1, wide: 1 },
    { key: "prefixsid", label: "BGP Prefix-SID label index of the prefix at the egress routers: 100, or E1=100, E2=none, E3=9000", attr: "prefixsid", def: "100", text: 1, wide: 1 },
    { key: "originatorsrgb", label: "Originator SRGB TLV", attr: "originatorsrgb", def: "yes", select: [["yes", "yes (the egress adds its SRGB)"], ["no", "no"]] },
    { key: "forwarding", label: "Forwarding", attr: "forwarding", def: "sr", select: [["sr", "Segment Routing: label stack [Node-SID of the egress, BGP label]"], ["ip", "plain IP: every router looks up the BGP route"]] }
  ];

  function curve(net, a, b) {
    if (a > b) { var t = a; a = b; b = t; }
    var p = net.pos[a], q = net.pos[b], dx = q.x - p.x, dy = q.y - p.y, len = Math.sqrt(dx * dx + dy * dy) || 1, bulge = Math.min(60, 0.22 * len + 12);
    return { a: a, b: b, p: p, q: q, c: { x: (p.x + q.x) / 2 - dy / len * bulge, y: (p.y + q.y) / 2 + dx / len * bulge } };
  }

  function svgOf(net, sim) {
    var o = ['<svg viewBox="0 0 700 360" width="100%" role="img" aria-label="Network"><defs><marker id="sr-m" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="var(--rt-up)"/></marker></defs>'];
    net.links.forEach(function (l, i) {
      var p = net.pos[l.a], q = net.pos[l.b], mx = (p.x + q.x) / 2, my = (p.y + q.y) / 2;
      o.push('<g class="sr-link" data-l="' + i + '" data-e="' + (l.a < l.b ? l.a + "-" + l.b : l.b + "-" + l.a) + '" tabindex="0" role="button" aria-label="Link ' + esc(l.a) + "-" + esc(l.b) + ': IGP cost, fail it"><line class="rt-hit" x1="' + p.x + '" y1="' + p.y + '" x2="' + q.x + '" y2="' + q.y + '"/><line class="rt-vis" x1="' + p.x + '" y1="' + p.y + '" x2="' + q.x + '" y2="' + q.y + '"/>' +
        '<rect x="' + (mx - 12) + '" y="' + (my - 11) + '" width="24" height="22" rx="4" class="rt-cbg"/><text x="' + mx + '" y="' + (my + 5) + '" text-anchor="middle" class="rt-cost">' + l.cost + "</text></g>");
    });
    sim.sessions.forEach(function (s, i) {
      var cv = curve(net, s.a, s.b), ux = cv.c.x - cv.p.x, uy = cv.c.y - cv.p.y, ul = Math.sqrt(ux * ux + uy * uy) || 1, vx = cv.c.x - cv.q.x, vy = cv.c.y - cv.q.y, vl = Math.sqrt(vx * vx + vy * vy) || 1;
      var d = "M" + (cv.p.x + ux / ul * RADIUS) + "," + (cv.p.y + uy / ul * RADIUS) + " Q" + cv.c.x + "," + cv.c.y + " " + (cv.q.x + vx / vl * (RADIUS + 3)) + "," + (cv.q.y + vy / vl * (RADIUS + 3));
      var mk = !s.rr ? ' marker-start="url(#sr-m)" marker-end="url(#sr-m)"' : (cv.b === s.b ? ' marker-end="url(#sr-m)"' : ' marker-start="url(#sr-m)"');
      o.push('<g class="sr-sessg" data-s="' + i + '" tabindex="0" role="button" aria-label="iBGP session ' + esc(s.a) + " - " + esc(s.b) + ': fail or restore it"><path class="sr-hit" d="' + d + '"/><path class="sr-sess" d="' + d + '"' + mk + "/></g>");
    });
    net.routers.forEach(function (r) {
      var p = net.pos[r], ex = sim.ext[r];
      if (ex) {
        var bx = Math.max(4, Math.min(560, p.x - 60)), by = p.y < 180 ? p.y - 62 : p.y + 36, tx = bx + 4;
        o.push('<g class="sr-ext" data-r="' + esc(r) + '" tabindex="0" role="button" aria-label="External route at ' + esc(r) + '"><rect x="' + bx + '" y="' + by + '" width="130" height="30" rx="5"/><text x="' + tx + '" y="' + (by + 13) + '">AS ' + esc(ex.path.join(" ")) + "</text><text x=\"" + tx + '" y="' + (by + 25) + '">MED ' + ex.med + "  LP " + ex.lp + "</text></g>");
      }
    });
    net.routers.forEach(function (r) {
      var p = net.pos[r], core = isCore(sim, r);
      o.push('<g class="sr-node' + (core ? " sr-core" : "") + (sim.ext[r] ? " sr-border" : "") + '" data-r="' + esc(r) + '" tabindex="0" role="button" aria-label="Router ' + esc(r) + '"><circle class="rt-circ" cx="' + p.x + '" cy="' + p.y + '" r="' + RADIUS + '"/><text class="rt-name" x="' + p.x + '" y="' + (p.y + 5) + '" text-anchor="middle">' + esc(r) + "</text>" +
        (core ? '<text class="sr-tag" x="' + p.x + '" y="' + (p.y - RADIUS - 4) + '" text-anchor="middle">no BGP</text>' : (I.isRR(sim, r) ? '<text class="sr-tag" x="' + p.x + '" y="' + (p.y - RADIUS - 4) + '" text-anchor="middle">RR</text>' : "")) + "</g>");
    });
    o.push("</svg>");
    return o.join("");
  }

  function mountIBGPSR(el, opts) {
    if (!base.parseTopology || !bgp.decide || !I.makeSim) { el.textContent = "The iBGP-SR demo needs routing.js, bgp.js and ibgp.js (load them before ibgp_sr.js)."; return; }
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
      var inp;
      if (f.select) { inp = document.createElement("select"); f.select.forEach(function (o) { var op = document.createElement("option"); op.value = o[0]; op.textContent = o[1]; inp.appendChild(op); }); }
      else { inp = document.createElement("input"); inp.type = "text"; }
      inp.value = vals[f.key] === null ? "" : vals[f.key];
      if (f.select && inp.value !== String(vals[f.key])) inp.value = f.def;
      lab.appendChild(inp); controls.appendChild(lab); inputs[f.key] = inp;
      inp.addEventListener("change", function () { if (f.key === "forwarding") refresh(); else reset(); });
    });
    var buttons = document.createElement("div"); buttons.className = "rt-buttons";
    var bAll = document.createElement("button"), bReset = document.createElement("button");
    bAll.textContent = "Every border router receives its route"; bReset.textContent = "Reset";
    buttons.appendChild(bAll); buttons.appendChild(bReset);
    var hint = document.createElement("div"); hint.className = "rt-small";
    hint.innerHTML = "A <b>BGP-free core</b>: the dashed routers run no BGP. The border routers learn the prefix from their external neighbours (<b>click a border router</b> or its box); they advertise it over iBGP as a labeled-unicast route with the <b>BGP Prefix-SID</b> attribute of RFC 8669 (a label index, derived into a label with the SRGB of the egress). " +
      "An ingress router pushes two labels: the <b>Node-SID of the egress</b> (the BGP next hop, reached through the core by the IGP) and the <b>BGP label</b>. Click a row of the path table to see the labels hop by hop. With <i>plain IP</i> forwarding, the same network drops the packets in the core. " +
      "<b>Click a link</b> to change its cost or fail it, <b>click a session</b> to fail it.";
    var err = document.createElement("div"); err.className = "rt-err";
    var netDiv = document.createElement("div"), status = document.createElement("div"); status.className = "rt-status";
    var panel = document.createElement("div"); panel.className = "rt-linkedit";
    panel.innerHTML = '<span class="rt-ltitle"></span> <span class="sr-cost">New IGP cost (1 to 15): <input type="number" min="1" max="15" step="1" class="rt-lcost"> <button type="button" class="rt-lset">Set cost</button></span> <button type="button" class="rt-lfail">Fail</button> <button type="button" class="rt-lrestore">Restore</button> <button type="button" class="rt-lclose">Close</button> <span class="rt-lerr rt-err"></span>';
    var pathsDiv = document.createElement("div"); pathsDiv.className = "sr-panel";
    var tablesDiv = document.createElement("div"), logDiv = document.createElement("div"); logDiv.className = "rt-log";
    [controls, hint, buttons, err, netDiv, panel, status, pathsDiv, tablesDiv, logDiv].forEach(function (x) { el.appendChild(x); });

    var net = null, sim = null, selLink = null, selSess = null, selSrc = null, igpChg = {};
    function mode() { return inputs.forwarding.value === "ip" ? "ip" : "sr"; }
    function log(h) { var d = document.createElement("div"); d.className = "rt-entry"; d.innerHTML = h; logDiv.appendChild(d); logDiv.scrollTop = logDiv.scrollHeight; }
    function nodeEl(r) { return netDiv.querySelector('.sr-node[data-r="' + r + '"]'); }
    function lbl(n) { return "<span class='sr-lbl'>" + n + "</span>"; }

    function evText(ev) {
      var b = ev.res && ev.res.best;
      return "<b>" + esc(ev.router) + "</b>: " + (!b ? "no BGP route" : b.ext ? "best route: its external route" : "best route: egress <b>" + esc(b.egress) + "</b>" + (ev.res.decidedBy ? " (decided by: " + esc(ev.res.decidedBy) + ")" : "")) + (ev.changed ? " <i>(changed)</i>" : "");
    }
    function runAll(msgs, title) {
      var steps = I.run(sim, msgs, 3000), h = title ? [title] : [];
      steps.steps.forEach(function (s) {
        var m = s.msg;
        if (s.ev.dropped) { h.push("The " + m.kind.toUpperCase() + " of " + esc(m.from) + " to " + esc(m.to) + " is lost (session down)."); return; }
        var info = m.kind === "update" ? " UPDATE: AS_PATH " + esc(m.path.join(" ")) + ", MED " + m.med + ", next hop <b>" + esc(m.nh) + "</b>" + (function () { var inf = egressInfo(sim, m.nh); return inf.index !== null ? ", Prefix-SID label index " + inf.index + (inf.osrgb ? ", originator SRGB " + inf.osrgb.start + "+" + inf.osrgb.size : "") + ", NLRI label " + inf.label + (inf.status === "conflicting" ? " <span class='sr-warn'>(conflicting index → dynamic label)</span>" : "") : ", NLRI label " + inf.label + " (no Prefix-SID attribute)"; })() : " WITHDRAW";
        h.push(esc(m.from) + " → " + esc(m.to) + info + ". " + (s.ev.route && !s.ev.route.ok ? "<span class='rt-news'>Ineligible: " + esc(s.ev.route.why) + ".</span> " : "") + evText(s.ev));
      });
      if (!steps.converged) h.push("<span class='rt-news'>The routing does not converge (stopped after " + steps.count + " messages).</span>");
      log(h.join("<br>"));
    }

    function pathRows() {
      var tp = tracePaths(sim, mode()), o = ["<div><b>Paths of the packets for " + esc(sim.prefix) + "</b> (" + (mode() === "sr" ? "Segment Routing: stack [Node-SID(egress), BGP label]" : "plain IP: every router looks up its BGP route") + ")</div><table class='sr-t'><tr><th>from</th><th>path</th><th>result</th></tr>"];
      sim.net.routers.forEach(function (r) {
        if (isCore(sim, r)) return;
        var t = tp.results[r], res, cls;
        if (t.status === "ok") { cls = "sr-ok"; res = "✓ leaves the AS at <b>" + esc(t.exit) + "</b>"; }
        else if (t.status === "deflected") { cls = "sr-warn"; res = "⇄ deflected: leaves at " + esc(t.exit); }
        else if (t.status === "noroute") { cls = "sr-warn"; res = "– " + esc(t.why || "no BGP route: dropped at the source"); }
        else if (t.status === "blackhole") { cls = "sr-no"; res = "✖ blackhole at <b>" + esc(t.at) + "</b>: " + esc(t.why || "no BGP route there (a BGP-free router)"); }
        else { cls = "sr-no"; res = "↻ loop " + (t.cycle || []).map(esc).join(" → "); }
        o.push("<tr data-src='" + esc(r) + "' tabindex='0' class='" + (selSrc === r ? "sr-selrow" : "") + "'><td><b>" + esc(r) + "</b></td><td>" + t.path.map(esc).join(" → ") + (t.exit ? " → external" : "") + "</td><td class='" + cls + "'>" + res + "</td></tr>");
      });
      o.push("</table>");
      if (selSrc && tp.results[selSrc] && mode() === "sr") {
        var t2 = tp.results[selSrc];
        if (t2.hops && t2.hops.length) {
          var v = ingressView(sim, selSrc, t2.egress);
          o.push("<div>Packets from <b>" + esc(selSrc) + "</b>: BGP route with next hop <b>" + esc(t2.egress) + "</b>, NLRI label " + lbl(v.nlri) + (v.info.index !== null ? " (label index " + v.info.index + (v.ownLabel !== null && v.ownLabel !== v.nlri ? "; with its own SRGB " + esc(selSrc) + " would derive " + v.ownLabel + ", but it uses the label of the NLRI" : "") + ")" : "") + (v.check ? ". " + esc(v.check) : "") +
            ". " + esc(selSrc) + " pushes the Node-SID of " + esc(t2.egress) + " and the BGP label.</div><table class='sr-t'><tr><th>link</th><th>label stack on the link (top first)</th><th>at the receiving router</th></tr>");
          t2.hops.forEach(function (h, i) {
            var last = i === t2.hops.length - 1, nxt = last ? null : t2.hops[i + 1];
            o.push("<tr><td>" + esc(h.from) + " → " + esc(h.to) + "</td><td>" + h.stack.map(lbl).join(" ") + (h.stack.length === 1 && h.to === t2.egress ? " <i>(the transport label was popped by the penultimate hop)</i>" : "") + "</td><td>" + (last ? esc(h.to) + " pops the BGP label " + lbl(t2.bgpLabel) + " and forwards the packet to its external neighbour" : esc(h.to) + (isCore(sim, h.to) ? " (BGP-free)" : "") + ": swaps " + lbl(h.stack[0]) + " for " + lbl(nxt.stack[0]) + (nxt.stack.length === 1 ? " (pop towards " + esc(t2.egress) + ")" : "")) + "</td></tr>");
          });
          o.push("</table>");
        }
      }
      var c = tp.counts;
      o.push("<div class='rt-small'><span class='sr-ok'>✓</span> " + c.ok + " &nbsp; <span class='sr-warn'>⇄</span> deflected " + c.deflected + " &nbsp; <span class='sr-no'>✖</span> blackhole " + c.blackhole + " &nbsp; <span class='sr-no'>↻</span> loop " + c.loop + " &nbsp; <span class='sr-warn'>–</span> no route " + c.noroute + "</div>");
      return o.join("");
    }

    function cardsHtml() {
      var o = ['<div class="sr-cards">'];
      net.routers.forEach(function (r) {
        var core = isCore(sim, r), g = sim.sr.srgb[r];
        o.push('<div class="sr-card" data-r="' + esc(r) + '"><h4>Router ' + esc(r) + (core ? " (BGP-free)" : I.isRR(sim, r) ? " (route reflector)" : "") + (sim.ext[r] ? " (border)" : "") + "</h4>");
        o.push("<div class='rt-small'>SRGB " + g.start + "–" + (g.start + g.size - 1) + ", Node-SID index " + sim.sr.idx[r] + " (label " + nodeLabel(sim, r, r) + " on its incoming links)" + (sim.ext[r] ? ", BGP label of the prefix " + lbl(egressInfo(sim, r).label) : "") + "</div>");
        if (core) o.push("<div class='rt-small'><b>BGP</b>: none. This router never learns the prefix; it forwards the packets on the top label.</div>");
        else {
          var rb = sim.rib[r], cands = rb.cands.slice();
          o.push("<div class='rt-small'><b>BGP</b> routes for <span class='rt-vec'>" + esc(sim.prefix) + "</span></div><table class='sr-t'><tr><th></th><th>from</th><th>AS_PATH</th><th>LP</th><th>MED</th><th>IGP</th><th>next hop (egress)</th><th>label</th><th>lost at</th></tr>");
          cands.forEach(function (c) {
            var isBest = rb.best && c === rb.best || (rb.best && c.from === rb.best.from && c.nh === rb.best.nh);
            var inf = c.ok ? egressInfo(sim, c.egress) : null;
            o.push("<tr class='" + (isBest ? "sr-best " : "") + (c.ok ? "" : "sr-bad") + "'" + (c.ok ? "" : " title='" + esc(c.why) + "'") + "><td>" + (isBest ? "&gt;" : c.ok ? "" : "✗") + "</td><td>" + esc(c.from) + "</td><td>" + esc(c.path.join(" ")) + "</td><td>" + c.lp + "</td><td>" + c.med + "</td><td>" + (c.ext ? "–" : c.igp === INF ? "∞" : c.igp) + "</td><td>" + (c.ext ? "ext" : esc(c.egress)) + "</td><td>" + (inf ? lbl(inf.label) + (inf.index !== null ? " <span class='rt-small'>idx " + inf.index + "</span>" : "") : "") + "</td><td>" + (c.ok ? esc(c.lostAt || "") : "ineligible") + "</td></tr>");
          });
          if (!cands.length) o.push("<tr><td colspan='9'>no route</td></tr>");
          o.push("</table>");
        }
        o.push("<div class='rt-small'><b>IGP + SR</b> forwarding table (labels)</div><table class='sr-t'><tr><th>in label</th><th>for</th><th>action</th></tr>");
        labelTable(sim, r).forEach(function (row) { o.push("<tr class='" + (igpChg[r + row.what] ? "rt-chg" : "") + "'><td>" + lbl(row.label) + "</td><td>" + esc(row.what) + "</td><td>" + esc(row.action) + "</td></tr>"); });
        o.push("</table></div>");
      });
      o.push("</div>");
      return o.join("");
    }

    function drawGraph() {
      Array.prototype.forEach.call(netDiv.querySelectorAll(".sr-link"), function (g) {
        var i = parseInt(g.getAttribute("data-l"), 10), l = net.links[i];
        g.classList.toggle("sr-sel", i === selLink); g.classList.toggle("sr-dead", !!l.down); g.classList.remove("sr-path"); g.querySelector(".rt-cost").textContent = l.cost;
      });
      Array.prototype.forEach.call(netDiv.querySelectorAll(".sr-sessg"), function (g) {
        var i = parseInt(g.getAttribute("data-s"), 10); g.querySelector(".sr-sess").classList.toggle("sr-down", !sim.sessions[i].up);
      });
      Array.prototype.forEach.call(netDiv.querySelectorAll(".sr-ext"), function (g) { g.classList.toggle("sr-active", sim.ext[g.getAttribute("data-r")].on); });
      net.routers.forEach(function (r) { var n = nodeEl(r); n.classList.toggle("sr-on", !!(sim.ext[r] && sim.ext[r].on)); n.classList.remove("sr-end"); });
      if (selSrc) {
        var t = mode() === "ip" ? I.tracePath(sim, selSrc) : srPath(sim, selSrc);
        for (var i2 = 0; i2 + 1 < t.path.length; i2++) { var a = t.path[i2], b = t.path[i2 + 1], g2 = netDiv.querySelector('.sr-link[data-e="' + (a < b ? a + "-" + b : b + "-" + a) + '"]'); if (g2) g2.classList.add("sr-path"); }
        if (t.exit) nodeEl(t.exit).classList.add("sr-end");
      }
      panel.classList.toggle("rt-open", selLink !== null || selSess !== null);
      if (selLink !== null) { var l2 = net.links[selLink]; panel.querySelector(".rt-ltitle").innerHTML = "<b>Link " + esc(l2.a) + "–" + esc(l2.b) + "</b>: IGP cost " + l2.cost + (l2.down ? ", <span class='rt-news'>failed</span>" : "") + "."; panel.querySelector(".sr-cost").style.display = ""; panel.querySelector(".rt-lfail").disabled = !!l2.down; panel.querySelector(".rt-lrestore").disabled = !l2.down; }
      if (selSess !== null) { var s = sim.sessions[selSess]; panel.querySelector(".rt-ltitle").innerHTML = "<b>iBGP session " + esc(s.a) + (s.rr ? " → " : " – ") + esc(s.b) + "</b>: " + (s.up ? "up" : "<span class='rt-news'>failed</span>") + "."; panel.querySelector(".sr-cost").style.display = "none"; panel.querySelector(".rt-lfail").disabled = !s.up; panel.querySelector(".rt-lrestore").disabled = s.up; }
    }
    function refresh() {
      drawGraph();
      pathsDiv.innerHTML = pathRows();
      tablesDiv.innerHTML = cardsHtml();
      var on = Object.keys(sim.ext).filter(function (r) { return sim.ext[r].on; });
      status.textContent = on.length ? "Routes received at: " + on.join(", ") + "." : "No border router has received its route yet: click a border router.";
      drawGraph();
    }
    function reset() {
      var n = base.parseTopology(inputs.links.value, inputs.positions.value);
      var errs = n.errors.slice(), ex = { external: [], errors: [] }, ss = { sessions: [], errors: [] }, co = { core: [], errors: [] }, sg = { srgb: {}, errors: [] }, ns = { idx: {}, errors: [] }, ps = { attrs: {}, errors: [] };
      if (!n.errors.length) {
        co = parseCore(inputs.core.value, n.routers);
        ex = I.parseExternal(inputs.external.value, n.routers);
        var bgpR = n.routers.filter(function (r) { return co.core.indexOf(r) < 0; }), txt = inputs.sessions.value;
        co.core.forEach(function (c) { if (new RegExp("(^|[^A-Za-z0-9])" + c + "([^A-Za-z0-9]|$)").test(txt)) errs.push("Sessions: " + c + " is a BGP-free router, it cannot have an iBGP session"); });
        if (!errs.length) ss = I.parseSessions(txt, bgpR);
        ex.external.forEach(function (e) { if (co.core.indexOf(e.router) >= 0) errs.push("External routes: " + e.router + " is a BGP-free router, it cannot receive an external route"); });
        sg = parseSrgb(inputs.srgb.value, n.routers); ns = parseNodeSids(inputs.nodesids.value, n.routers);
        ps = parsePrefixSid(inputs.prefixsid.value, ex.external.map(function (e) { return e.router; }));
      }
      errs = errs.concat(co.errors, ex.errors, ss.errors, sg.errors, ns.errors, ps.errors);
      if (errs.length) { err.textContent = errs.join("\n"); return; }
      err.textContent = "";
      net = n; selLink = null; selSess = null; selSrc = null; igpChg = {};
      sim = makeSim(net, ex.external, ss.sessions, { core: co.core, srgb: sg.srgb, idx: ns.idx, attrs: ps.attrs, osrgb: inputs.originatorsrgb.value !== "no" });
      netDiv.innerHTML = svgOf(net, sim);
      logDiv.innerHTML = "";
      refresh();
    }
    function inject(r) {
      var on = !sim.ext[r].on, ev = I.inject(sim, r, on);
      if (!ev) return;
      igpChg = {};
      var inf = egressInfo(sim, r);
      runAll(ev.msgs, "<b>" + esc(r) + "</b> " + (on ? "receives its external route" : "loses its external route") + ". " + (on ? "It advertises it over iBGP with next hop " + esc(r) + " (next-hop-self) and the label " + lbl(inf.label) + ": " + esc(inf.why) + "." : "") + "<br>" + evText(ev));
      refresh();
    }
    function changeLinkCost() {
      var l = net.links[selLink], v = parseFloat(panel.querySelector(".rt-lcost").value);
      if (!(v >= 1 && v <= 15) || v !== Math.floor(v)) { panel.querySelector(".rt-lerr").textContent = "The cost must be a whole number from 1 to 15."; return; }
      var r = I.setIgpCost(sim, l.a, l.b, v);
      if (!r) { panel.querySelector(".rt-lerr").textContent = "The cost is already " + v + "."; return; }
      panel.querySelector(".rt-lerr").textContent = "";
      runAll(r.msgs, "IGP link <b>" + esc(l.a) + "–" + esc(l.b) + "</b>: cost " + r.old + " → " + v + ". The IGP and the Node-SID forwarding are recomputed.");
      refresh();
    }
    function changeLink(up) {
      var l = net.links[selLink], r = I.setLinkUp(sim, l.a, l.b, up);
      if (!r) return;
      runAll(r.msgs, "IGP link <b>" + esc(l.a) + "–" + esc(l.b) + "</b> " + (up ? "is repaired" : "<span class='rt-news'>fails</span>") + ". The IGP and the Node-SID forwarding are recomputed" + (r.cut.length ? "; the iBGP sessions " + r.cut.map(function (s) { return esc(s.a) + "–" + esc(s.b); }).join(", ") + " go down (no IGP path)" : "") + ".");
      refresh();
    }
    function changeSession(up) {
      var s = sim.sessions[selSess], r = I.setSession(sim, s.a, s.b, up);
      if (!r) return;
      runAll(r.msgs, "iBGP session <b>" + esc(s.a) + "–" + esc(s.b) + "</b> " + (up ? "comes back up" : "<span class='rt-news'>goes down</span>") + ".");
      refresh();
    }
    function activate(g) {
      if (g.getAttribute("data-r")) { inject(g.getAttribute("data-r")); return; }
      if (g.getAttribute("data-s") !== null) { var i = parseInt(g.getAttribute("data-s"), 10); selSess = selSess === i ? null : i; selLink = null; panel.querySelector(".rt-lerr").textContent = ""; drawGraph(); return; }
      var j = parseInt(g.getAttribute("data-l"), 10);
      selLink = selLink === j ? null : j; selSess = null;
      if (selLink !== null) panel.querySelector(".rt-lcost").value = net.links[j].cost;
      panel.querySelector(".rt-lerr").textContent = "";
      drawGraph();
    }
    function target(e) {
      var g = e.target; while (g && g !== netDiv && !(g.getAttribute && (g.getAttribute("data-r") || g.getAttribute("data-s") !== null || g.getAttribute("data-l") !== null))) g = g.parentNode;
      return g && g !== netDiv ? g : null;
    }
    netDiv.addEventListener("click", function (e) { var g = target(e); if (g) { var r = g.getAttribute("data-r"); if (r && isCore(sim, r)) return; activate(g); } });
    netDiv.addEventListener("keydown", function (e) { if (e.key !== "Enter" && e.key !== " ") return; var g = target(e); if (g) { e.preventDefault(); var r = g.getAttribute("data-r"); if (r && isCore(sim, r)) return; activate(g); } });
    panel.querySelector(".rt-lset").addEventListener("click", changeLinkCost);
    panel.querySelector(".rt-lfail").addEventListener("click", function () { if (selSess !== null) changeSession(false); else changeLink(false); });
    panel.querySelector(".rt-lrestore").addEventListener("click", function () { if (selSess !== null) changeSession(true); else changeLink(true); });
    panel.querySelector(".rt-lclose").addEventListener("click", function () { selLink = null; selSess = null; drawGraph(); });
    pathsDiv.addEventListener("click", function (e) {
      var tr = e.target; while (tr && tr !== pathsDiv && !(tr.getAttribute && tr.getAttribute("data-src"))) tr = tr.parentNode;
      if (tr && tr !== pathsDiv) { selSrc = selSrc === tr.getAttribute("data-src") ? null : tr.getAttribute("data-src"); refresh(); }
    });
    bAll.addEventListener("click", function () { if (sim) Object.keys(sim.ext).sort().forEach(function (r) { if (!sim.ext[r].on) inject(r); }); });
    bReset.addEventListener("click", reset);
    reset();
  }

  ProtoDemo.protocols["ibgp-sr"] = mountIBGPSR;

  function autoMount() {
    var nodes = document.querySelectorAll(".protocol-demo[data-protocol]");
    Array.prototype.forEach.call(nodes, function (el) {
      if (el.getAttribute("data-protocol") === "ibgp-sr" && !el.getAttribute("data-mounted")) { el.setAttribute("data-mounted", "1"); mountIBGPSR(el); }
    });
  }
  if (typeof document !== "undefined") {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", autoMount);
    else autoMount();
  }
})(typeof window !== "undefined" ? window : this);

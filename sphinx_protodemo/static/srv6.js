/*
 * Segment Routing with the IPv6 data plane, SRv6 (RFC 8402 architecture, RFC 8754 Segment Routing Header; the behaviours End and End.X are those of RFC 8986).
 *
 * The IGP has converged: every router has its shortest-path tree (ECMP everywhere, asymmetric costs allowed) and advertises
 *   - a locator, an IPv6 prefix fc00:0:N::/48 (N = the node number of the router): the shortest paths to the locator lead to the router;
 *   - its SIDs, 128-bit IPv6 addresses inside the locator: End (fc00:0:N::1, the Node-SID: "go to this router and continue with the next segment") and
 *     End.X (fc00:0:N::fK, an Adjacency-SID: "...and send the packet on the adjacency K");
 *   - a loopback address 2001:db8:N::1 (the address of the router, source and destination of the packets).
 * Unlike the MPLS labels, a SID is a GLOBAL address: it is routed by the IGP like any other destination, and any segment can follow any other.
 *
 * The SR source node (or the ingress of the SR domain) writes the segment list in a Segment Routing Header (SRH, routing type 4, RFC 8754): the segments are stored in reverse
 * order (Segment List[0] is the LAST segment), Segments Left (SL) is the index of the active segment and the destination address (DA) of the IPv6 header is the active segment.
 *   - insertion (RFC 8754 4.1): the SRH is inserted in the packet; Segment List[0] is the original destination, SL = n and DA = the first segment;
 *   - encapsulation: the packet is wrapped in an outer IPv6 header (next header 41) with the SRH; the inner packet is not changed; the endpoint of the last segment decapsulates.
 * Processing at a router (RFC 8754 4.3): if DA is not an address of the router it is a transit router: it ignores the SRH and forwards by the IPv6 FIB (shortest path to the locator,
 * all the ECMP next hops are followed in the model); if DA is a local SID (or address) and SL > 0: SL := SL - 1, DA := Segment List[SL], hop limit - 1, and the packet is forwarded:
 * End: by the FIB lookup of the new DA; End.X: directly on the adjacency of the SID. If SL = 0 the router processes the next header: it decapsulates (outer header) or delivers the
 * packet to the upper layer (the destination).
 * Not simulated: HMAC TLV and other TLVs, PSP/USP flavours (SRH removal before the last segment), End.DT/DX behaviours, reduced SRH, SR domain boundary filtering (RFC 8754 5),
 * the IPv6 extension header ordering, ICMPv6 errors, failures and the TI-LFA protection of the segments, anycast SIDs.
 *
 * The pure logic is in ProtoDemo.srv6 (tests/srv6.js). Depends on routing.js and frr.js (parseNet with asymmetric costs, spfAll, drawing).
 */
(function (global) {
  "use strict";
  var ProtoDemo = global.ProtoDemo || (global.ProtoDemo = { protocols: {} });
  var base = ProtoDemo.routing || {}, F = ProtoDemo.frr || {};

  var DEFAULT_LINKS = "A-B:1, B-C:1, D-E:1, E-F:1, A-D:1, B-E:1, C-F:1";
  var DEFAULT_POSITIONS = "A:90,90; B:350,90; C:610,90; D:90,270; E:350,270; F:610,270";
  var HOP_LIMIT = 64;
  function esc(s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;"); }

  // ------------------------------------------------------------------ configuration
  function parseIdx(text, routers, errors) {
    var out = {}, used = {};
    routers.forEach(function (r, i) { out[r] = i + 1; });
    String(text || "").split(/[,;\n]+/).forEach(function (item) {
      item = item.trim(); if (!item) return;
      var m = /^([A-Za-z0-9]+)\s*=\s*(\d+)$/.exec(item);
      if (!m) { errors.push("Node numbers: expected 'A=1', got '" + item + "'"); return; }
      if (routers.indexOf(m[1]) < 0) { errors.push("Node numbers: unknown router " + m[1]); return; }
      if (+m[2] < 1 || +m[2] > 9999) { errors.push("Node numbers: " + m[1] + "=" + m[2] + " must be between 1 and 9999"); return; }
      out[m[1]] = parseInt(m[2], 10);
    });
    routers.forEach(function (r) { if (used[out[r]] !== undefined) errors.push("Node numbers: " + r + " and " + used[out[r]] + " have the same number " + out[r]); used[out[r]] = r; });
    return out;
  }
  function locatorOf(n) { return "fc00:0:" + n + "::"; }
  function endOf(n) { return "fc00:0:" + n + "::1"; }
  function endxOf(n, k) { return "fc00:0:" + n + "::f" + k; }
  function loopOf(n) { return "2001:db8:" + n + "::1"; }

  /**
   * o: {links, positions, sids ("A=1, B=2": node numbers, default 1, 2, ... in alphabetical order), mode ("insert" | "encap")}
   * Returns {errors, sim: {net, t, routers, idx, adjFn: {router: {neighbour: k}}, info: {address: {router, kind: "end"|"endx"|"loop", to, text}}, mode}}
   */
  function makeSim(o) {
    o = o || {};
    var net = F.parseNet(o.links === undefined ? DEFAULT_LINKS : o.links, o.positions === undefined ? (o.links === undefined ? DEFAULT_POSITIONS : "") : o.positions), errors = net.errors.slice();
    if (errors.length) return { errors: errors, sim: null };
    var routers = net.routers.slice().sort(), idx = parseIdx(o.sids, routers, errors);
    if (errors.length) return { errors: errors, sim: null };
    var adjFn = {}, info = {};
    routers.forEach(function (r) {
      var n = idx[r];
      info[endOf(n)] = { router: r, kind: "end", text: "End (Node-SID) of " + r };
      info[loopOf(n)] = { router: r, kind: "loop", text: "address of " + r };
      adjFn[r] = {};
      var nb = []; net.links.forEach(function (l) { if (l.a === r) nb.push(l.b); else if (l.b === r) nb.push(l.a); });
      nb.sort().forEach(function (v, k) { adjFn[r][v] = k + 1; info[endxOf(n, k + 1)] = { router: r, kind: "endx", to: v, text: "End.X (Adjacency-SID) of " + r + " towards " + v }; });
    });
    var mode = o.mode === "encap" ? "encap" : "insert";
    return { errors: [], sim: { net: net, t: F.spfAll(net), routers: routers, idx: idx, adjFn: adjFn, info: info, mode: mode } };
  }
  function cost(sim, u, v) { return F.cost(sim.net, u, v); }
  function sidOf(sim, sg) { return sg.type === "end" ? endOf(sim.idx[sg.to]) : endxOf(sim.idx[sg.from], sim.adjFn[sg.from][sg.to]); }
  function dist(sim, x, y) { var d = sim.t[x].dist[y]; return d === undefined ? Infinity : d; }

  // ------------------------------------------------------------------ segments
  /** "C C>F F": a router name is its End SID, "C>F" the End.X SID that C allocated for its adjacency towards F; returns {segs, errors} */
  function parseSegments(sim, text) {
    var segs = [], errors = [];
    String(text || "").split(/[\s,;]+/).forEach(function (tok) {
      if (!tok) return;
      var m = /^([A-Za-z0-9]+)>([A-Za-z0-9]+)$/.exec(tok);
      if (m) {
        if (sim.routers.indexOf(m[1]) < 0 || sim.routers.indexOf(m[2]) < 0) { errors.push("Segments: unknown router in '" + tok + "'"); return; }
        if (!sim.adjFn[m[1]][m[2]]) { errors.push("Segments: " + m[1] + " has no adjacency towards " + m[2]); return; }
        segs.push({ type: "endx", from: m[1], to: m[2] });
      } else if (/^[A-Za-z0-9]+$/.test(tok)) {
        if (sim.routers.indexOf(tok) < 0) { errors.push("Segments: unknown router '" + tok + "'"); return; }
        segs.push({ type: "end", to: tok });
      } else errors.push("Segments: expected a router (End SID) or X>Y (End.X SID), got '" + tok + "'");
    });
    return { segs: segs, errors: errors };
  }
  function segText(sg) { return sg.type === "end" ? sg.to : sg.from + ">" + sg.to; }
  function segsText(segs) { return segs.map(segText).join(" "); }

  // ------------------------------------------------------------------ packets
  /** a short name of an address for the chips: C (End of C), C>F (End.X), @D (address of D) */
  function shortName(sim, addr) {
    var i = sim.info[addr];
    return !i ? addr : i.kind === "end" ? i.router : i.kind === "endx" ? i.router + ">" + i.to : "@" + i.router;
  }
  function clonePkt(p) { return JSON.parse(JSON.stringify(p)); }
  /**
   * the packet written by the source node: src sends to the router dst (its address) with the segment list; mode "insert" (SRH inserted, Segment List[0] = the destination)
   * or "encap" (outer IPv6 header + SRH, the original packet inside). No segment: a plain IPv6 packet.
   */
  function buildPacket(sim, src, dst, segs, mode) {
    var sa = loopOf(sim.idx[src]), da = loopOf(sim.idx[dst]);
    if (!segs.length) return { sa: sa, da: da, hl: HOP_LIMIT, srh: null, inner: null };
    var list = segs.map(function (sg) { return sidOf(sim, sg); }).reverse();
    if ((mode || sim.mode) === "encap") return { sa: sa, da: list[list.length - 1], hl: HOP_LIMIT, srh: { list: list, sl: list.length - 1 }, inner: { sa: sa, da: da, hl: HOP_LIMIT } };
    list = [da].concat(list);
    return { sa: sa, da: list[list.length - 1], hl: HOP_LIMIT, srh: { list: list, sl: list.length - 1 }, inner: null };
  }
  /** the size in bytes of the SRH (8 + 16 per segment) and of the outer IPv6 header added in encapsulation mode */
  function overhead(p) { return (p.srh ? 8 + 16 * p.srh.list.length : 0) + (p.inner ? 40 : 0); }

  // ------------------------------------------------------------------ the FIB and the SID table
  /**
   * the table of router r: [{prefix, kind: "locator" | "address", router, ops: [{nh}] | local}] the IPv6 FIB (routes towards the locators and addresses of the other routers; the own ones are local)
   * and the local SID table: [{sid, behavior, to}]
   */
  function fib(sim, r) {
    var rows = [];
    sim.routers.forEach(function (x) {
      var n = sim.idx[x], nh = x === r ? [] : (sim.t[r].nexts[x] || []);
      rows.push({ prefix: locatorOf(n) + "/48", kind: "locator", router: x, local: x === r, nexts: nh });
      rows.push({ prefix: loopOf(n) + "/128", kind: "address", router: x, local: x === r, nexts: nh });
    });
    return rows;
  }
  function localSids(sim, r) {
    var n = sim.idx[r], rows = [{ sid: endOf(n), behavior: "End", to: null }];
    Object.keys(sim.adjFn[r]).sort().forEach(function (v) { rows.push({ sid: endxOf(n, sim.adjFn[r][v]), behavior: "End.X", to: v }); });
    return rows;
  }

  // ------------------------------------------------------------------ forwarding
  /**
   * sends the packet from src to the router dst with the segment list; every ECMP next hop is followed (equal split: prob = 1/k per choice).
   * Returns {pkt, branches: [{status: "delivered" | "dropped", at, why, path, hops, cost, prob}], delivered (probability)}.
   * hop: {at, in (the packet received, null at the source), ops: [text], to, out (the packet sent), kind: "source" | "transit" | "end" | "endx" | "decap" | "deliver" | "drop", ecmp: [k, n]}.
   */
  function forward(sim, src, dst, segs, mode) {
    mode = mode || sim.mode;
    var pkt0 = buildPacket(sim, src, dst, segs, mode), branches = [], N = sim.routers.length, limit = 4 * N + 4 * segs.length + 8;
    function done(b) { branches.push(b); }
    function visit(at, pkt, hops, path, prob, origin) {
      var ops = [], inPkt = origin ? null : clonePkt(pkt);
      if (origin) {
        if (!segs.length) ops.push("no segment: " + at + " sends a plain IPv6 packet to " + pkt.da);
        else if (mode === "encap") ops.push("encapsulate: outer IPv6 header (next header 41) with an SRH of " + pkt.srh.list.length + " segment" + (pkt.srh.list.length > 1 ? "s" : "") + " (" + overhead(pkt) + " bytes added); Segment List is the reverse of the segment list, SL = " + pkt.srh.sl + ", DA = Segment List[" + pkt.srh.sl + "] = " + pkt.da);
        else ops.push("insert an SRH (" + overhead(pkt) + " bytes): Segment List[0] = the destination " + pkt.srh.list[0] + ", then the segments in reverse order; SL = " + pkt.srh.sl + ", DA = Segment List[" + pkt.srh.sl + "] = " + pkt.da);
      }
      if (hops.length > limit) { done({ status: "dropped", at: at, why: "the packet travels for too long (a loop)", path: path, hops: hops, prob: prob }); return; }
      for (var guard = 0; guard < 50; guard++) {
        var inf = sim.info[pkt.da];
        if (!inf) { fail(at, "no route to " + pkt.da + " (no router advertises a prefix that contains it)", ops, inPkt, hops, path, prob); return; }
        if (inf.router === at) {
          var srh = pkt.srh;
          if (srh && srh.sl > 0) {   // endpoint processing (RFC 8754 4.3.1)
            var old = pkt.da;
            pkt = clonePkt(pkt); pkt.srh.sl--; pkt.da = pkt.srh.list[pkt.srh.sl]; pkt.hl--;
            ops.push(pkt0 && inf.kind === "loop" ? "DA " + old + " is an address of " + at + " and SL > 0: it acts as a segment endpoint" : "DA " + old + " is a local SID: " + inf.text);
            ops.push("SL := " + (pkt.srh.sl + 1) + " - 1 = " + pkt.srh.sl + ", DA := Segment List[" + pkt.srh.sl + "] = " + pkt.da + " (" + describe(sim, pkt.da) + "), hop limit " + (pkt.hl + 1) + " → " + pkt.hl);
            if (pkt.hl <= 0) { fail(at, "hop limit exceeded", ops, inPkt, hops, path, prob); return; }
            if (inf.kind === "endx") {
              ops.push("End.X: send the packet on the adjacency " + at + "→" + inf.to + " (no FIB lookup)");
              hops = hops.concat([{ at: at, in: inPkt, ops: ops, to: inf.to, out: clonePkt(pkt), kind: "endx" }]);
              visit(inf.to, pkt, hops, path.concat([inf.to]), prob, false);
              return;
            }
            // End (or the base SR behaviour of an address): forward by the FIB lookup of the new DA; if it is local the processing continues here
            var ni = sim.info[pkt.da];
            if (ni && ni.router === at) { ops.push("the new DA is also local to " + at + ": the processing continues here"); continue; }
            return transit(at, pkt, hops, path, prob, ops, inPkt, "end");
          }
          // SL = 0 or no SRH: the next header is processed
          if (pkt.inner) {
            ops.push("SL = 0 (last segment): " + (inf.kind === "loop" ? "DA " + pkt.da : "DA " + pkt.da + " (" + inf.text + ")") + "; the next header is IPv6 (41): the outer IPv6 header and the SRH are removed (decapsulation)");
            pkt = { sa: pkt.inner.sa, da: pkt.inner.da, hl: pkt.inner.hl, srh: null, inner: null };
            ops.push("the inner packet (" + pkt.sa + " → " + pkt.da + ") is processed: " + describe(sim, pkt.da));
            hops = hops.concat([{ at: at, in: inPkt, ops: ops.slice(), to: null, out: clonePkt(pkt), kind: "decap", cont: true }]);
            ops = []; inPkt = clonePkt(pkt);
            var ii = sim.info[pkt.da];
            if (ii && ii.router === at) continue;
            return transit(at, pkt, hops, path, prob, ops, inPkt, "transit");
          }
          if (inf.kind === "loop") {
            ops.push("DA " + pkt.da + " is an address of " + at + (srh ? " and SL = 0 (the SRH is finished)" : "") + ": the packet is delivered to the upper layer");
            hops = hops.concat([{ at: at, in: inPkt, ops: ops, to: null, out: null, kind: "deliver" }]);
            done({ status: "delivered", at: at, path: path, hops: hops, prob: prob });
            return;
          }
          fail(at, "DA " + pkt.da + " is a SID of " + at + " (" + (inf.kind === "end" ? "End" : "End.X") + ") but there is no SRH with Segments Left > 0", ops, inPkt, hops, path, prob);
          return;
        }
        return transit(at, pkt, hops, path, prob, ops, inPkt, "transit");
      }
    }
    // the router is not the owner of DA: forward by the IPv6 FIB; the SRH is ignored (RFC 8754 4.2: a transit node does not process it)
    function transit(at, pkt, hops, path, prob, ops, inPkt, kind) {
      var inf = sim.info[pkt.da], nexts = sim.t[at].nexts[inf.router] || [], first = hops.length === 0 && inPkt === null;
      if (!nexts.length) { fail(at, "no route to " + pkt.da + " (towards " + inf.router + ")", ops, inPkt, hops, path, prob); return; }
      var isLoc = inf.kind !== "loop";
      if (kind === "transit" && !first) {
        pkt = clonePkt(pkt); pkt.hl--;
        ops.push("DA " + pkt.da + " is not an address of " + at + ": transit router, the SRH (if any) is ignored; hop limit " + (pkt.hl + 1) + " → " + pkt.hl);
        if (pkt.hl <= 0) { fail(at, "hop limit exceeded", ops, inPkt, hops, path, prob); return; }
      }
      ops.push("IPv6 FIB: " + pkt.da + " matches " + (isLoc ? "the locator " + locatorOf(sim.idx[inf.router]) + "/48" : "the address " + pkt.da + "/128") + " advertised by " + inf.router + ": shortest path");
      nexts.forEach(function (nh) {
        var o2 = ops.slice(); if (nexts.length > 1) o2.push("ECMP: " + nexts.length + " equal-cost next hops towards " + inf.router + " (" + nexts.join(", ") + ")");
        var hop = { at: at, in: inPkt, ops: o2, to: nh, out: clonePkt(pkt), kind: first ? "source" : kind, ecmp: [nexts.indexOf(nh) + 1, nexts.length] };
        visit(nh, pkt, hops.concat([hop]), path.concat([nh]), prob / nexts.length, false);
      });
    }
    function fail(at, why, ops, inPkt, hops, path, prob) {
      ops.push("DROP: " + why);
      done({ status: "dropped", at: at, why: why, path: path, hops: hops.concat([{ at: at, in: inPkt, ops: ops, to: null, out: null, kind: "drop" }]), prob: prob });
    }
    visit(src, pkt0, [], [src], 1, true);
    var del = 0;
    branches.forEach(function (b) { var c = 0; for (var i = 0; i + 1 < b.path.length; i++) c += cost(sim, b.path[i], b.path[i + 1]); b.cost = c; if (b.status === "delivered") del += b.prob; });
    return { pkt: pkt0, segs: segs, dst: dst, branches: branches, delivered: del };
  }
  /** what an address is, for the explanations */
  function describe(sim, addr) { var i = sim.info[addr]; return i ? i.text : "unknown address"; }

  ProtoDemo.srv6 = {
    DEFAULT_LINKS: DEFAULT_LINKS, DEFAULT_POSITIONS: DEFAULT_POSITIONS, HOP_LIMIT: HOP_LIMIT, locatorOf: locatorOf, endOf: endOf, endxOf: endxOf, loopOf: loopOf,
    makeSim: makeSim, parseSegments: parseSegments, segText: segText, segsText: segsText, sidOf: sidOf, buildPacket: buildPacket, overhead: overhead, shortName: shortName, fib: fib, localSids: localSids, forward: forward, dist: dist, describe: describe
  };

  // ------------------------------------------------------------------ the page
  var CSS = [
    ".s6-box{border:1px solid rgba(128,128,128,.45);border-radius:8px;padding:.3em .7em;margin:.5em 0;font-size:.9em}",
    ".fr-link.s6-used .rt-vis{stroke:#1f6feb;stroke-width:7}.fr-link.s6-used .fr-ah{fill:#1f6feb}.fr-node.s6-src .rt-circ{stroke:#1a8f3c;stroke-width:7}.fr-node.s6-dst .rt-circ{stroke:#1f6feb;stroke-width:7}.fr-node.s6-drop .rt-circ{stroke:var(--rt-news);stroke-width:7;stroke-dasharray:5 4}.fr-node{cursor:pointer}",
    ".s6-chip rect{fill:#1f6feb;stroke:Canvas;stroke-width:1}.s6-chip text{fill:#fff!important;font-size:10.5px;font-weight:700;font-family:ui-monospace,Menlo,Consolas,monospace}",
    ".s6-seg{display:inline-block;margin:.1em .2em;padding:.1em .6em;border:1px solid rgba(128,128,128,.6);border-radius:12px;background:transparent;font:inherit;cursor:pointer}.s6-seg:hover,.s6-seg:focus{border-color:var(--rt-msg)}.s6-seg small{opacity:.7;margin-left:.3em}",
    ".s6-seg.s6-adj{border-style:dashed}.s6-segs-in{font-family:ui-monospace,Menlo,Consolas,monospace;width:100%;box-sizing:border-box;padding:.25em .4em}",
    ".s6-a{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:.92em}.s6-hit td{background:rgba(31,111,235,.18)}.s6-drop-t{color:var(--rt-news);font-weight:700}.s6-ok{color:var(--rt-up);font-weight:700}.s6-act{font-weight:700;background:rgba(31,111,235,.2)}",
    ".s6-t{border-collapse:collapse;font-size:.86em;margin:.2em 0;width:100%}.s6-t th,.s6-t td{border:1px solid rgba(128,128,128,.35);padding:.1em .45em;text-align:left;vertical-align:top}",
    ".s6-pk{font-size:.82em;line-height:1.35}.s6-pk .s6-l{display:block;white-space:normal;word-break:break-all}.s6-t td:nth-child(3){min-width:240px;width:34%}.s6-pk small{opacity:.75}",
    ".s6-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:.5em}.s6-card{border:1px solid rgba(128,128,128,.45);border-radius:8px;padding:.2em .6em}"
  ].join("\n");
  function injectCss() {
    if (F.injectCss) F.injectCss();
    if (typeof document === "undefined" || document.getElementById("s6-css")) return;
    var st = document.createElement("style"); st.id = "s6-css"; st.textContent = CSS; document.head.appendChild(st);
  }
  var FIELDS = [
    { key: "links", label: "Links with their cost: A-B:2 (both directions) or A-B:2/5, … (up to 8 routers)", attr: "links", def: DEFAULT_LINKS, wide: 1 },
    { key: "positions", label: "Positions (optional): A:x,y; B:x,y; … in a 700 × 360 area", attr: "positions", def: null, wide: 1 },
    { key: "sids", label: "Node numbers, in the locators fc00:0:N::/48 (default 1, 2, … in alphabetical order): A=1, B=2", attr: "sids", def: "", wide: 1 },
    { key: "mode", label: "How the source node adds the SRH", attr: "mode", def: "insert", select: [["insert", "insertion (RFC 8754 4.1): the SRH is inserted in the packet"], ["encap", "encapsulation: outer IPv6 header + SRH"]] },
    { key: "src", label: "Source node (or click a router)", attr: "src", def: "" },
    { key: "dst", label: "Destination router", attr: "dst", def: "" },
    { key: "segments", label: "Segment list: a router is its End SID, X>Y is the End.X SID of X towards Y", attr: "segments", def: "", wide: 1 }
  ];

  function mountSRv6(el, opts) {
    if (!base.injectCss || !F.parseNet) { el.textContent = "The SRv6 demo needs routing.js and frr.js (load them before srv6.js)."; return; }
    injectCss();
    opts = opts || {};
    var vals = {}, inputs = {};
    FIELDS.forEach(function (f) { var v = opts[f.key]; if (v === undefined) { var a = el.getAttribute("data-" + f.attr); if (a !== null) v = a; } vals[f.key] = v === undefined ? f.def : v; });
    if (vals.positions === null) vals.positions = vals.links === DEFAULT_LINKS ? DEFAULT_POSITIONS : "";
    el.innerHTML = ""; el.classList.add("rt");
    var controls = document.createElement("div"), srcSel = null, dstSel = null; controls.className = "rt-controls";
    FIELDS.forEach(function (f) {
      if (f.key === "src" || f.key === "segments" || f.key === "dst") return;
      var lab = document.createElement("label"); lab.textContent = f.label; if (f.wide) lab.className = "rt-wide";
      var inp;
      if (f.select) { inp = document.createElement("select"); f.select.forEach(function (o) { var op = document.createElement("option"); op.value = o[0]; op.textContent = o[1]; inp.appendChild(op); }); }
      else { inp = document.createElement("input"); inp.type = "text"; }
      inp.value = vals[f.key] === null ? "" : vals[f.key];
      if (f.select && inp.value !== String(vals[f.key])) inp.value = f.def;
      lab.appendChild(inp); controls.appendChild(lab); inputs[f.key] = inp; inp.addEventListener("change", reset);
    });
    inputs.src = { value: vals.src || "" }; inputs.dst = { value: vals.dst || "" };
    var det = document.createElement("details"), sum = document.createElement("summary"); sum.textContent = "Network configuration (can be edited)"; det.appendChild(sum); det.appendChild(controls);
    var hint = document.createElement("div"); hint.className = "rt-small";
    hint.innerHTML = "<b>Segment routing over IPv6</b> (SRv6, RFC 8402, RFC 8754). The IGP has converged (ECMP everywhere). Every router advertises a <b>locator</b> (fc00:0:N::/48) and has <b>SIDs</b> inside it: <b>End</b> (the Node-SID) and <b>End.X</b> (an Adjacency-SID per link). A SID is an IPv6 address, routed like any other: <i>any</i> segment can follow any other. " +
      "<b>Click a router</b> to make it the source node, choose the destination, then build the <b>segment list</b> (buttons, or type it): the source writes it in a <b>Segment Routing Header</b> (stored in reverse order, <b>SL</b> = Segments Left points to the active segment, DA = the active segment). " +
      "Routers that are not the DA only forward it (they ignore the SRH); the owner of a SID decrements SL and rewrites the DA.";
    var err = document.createElement("div"); err.className = "rt-err";
    var ctl = document.createElement("div"); ctl.className = "s6-box";
    var srcLab = document.createElement("label"); srcLab.textContent = "Source node: "; srcSel = document.createElement("select"); srcLab.appendChild(srcSel);
    var dstLab = document.createElement("label"); dstLab.textContent = "  sends to the address of router: "; dstSel = document.createElement("select"); dstLab.appendChild(dstSel);
    var segIn = document.createElement("input"); segIn.type = "text"; segIn.className = "s6-segs-in"; segIn.setAttribute("aria-label", "Segment list"); segIn.value = vals.segments;
    var segLab = document.createElement("div"); segLab.className = "rt-small"; segLab.textContent = "Segment list (first segment visited first):";
    var pal = document.createElement("div"), act = document.createElement("div"), segErr = document.createElement("div"); segErr.className = "rt-err";
    var bUndo = document.createElement("button"), bClear = document.createElement("button");
    bUndo.type = bClear.type = "button"; bUndo.textContent = "Remove the last segment"; bClear.textContent = "Clear";
    act.appendChild(bUndo); act.appendChild(document.createTextNode(" ")); act.appendChild(bClear);
    var line1 = document.createElement("div"); line1.appendChild(srcLab); line1.appendChild(dstLab);
    [line1, segLab, segIn, segErr, pal, act].forEach(function (x) { ctl.appendChild(x); });
    var netDiv = document.createElement("div"), res = document.createElement("div"), sidDiv = document.createElement("div"), tabDiv = document.createElement("div");
    [det, hint, err, ctl, netDiv, res, sidDiv, tabDiv].forEach(function (x) { el.appendChild(x); });

    var sim = null, src = null, dst = null, segs = [], result = null;
    function ad(a) { return "<span class='s6-a'>" + esc(a) + "</span>"; }
    function reset() {
      var o = {}; Object.keys(inputs).forEach(function (k) { o[k] = inputs[k].value; });
      var r = makeSim(o);
      if (r.errors.length) { err.textContent = r.errors.join("\n"); return; }
      err.textContent = ""; sim = r.sim;
      var opt = sim.routers.map(function (x) { return "<option>" + esc(x) + "</option>"; }).join("");
      srcSel.innerHTML = opt; dstSel.innerHTML = opt;
      src = sim.routers.indexOf(inputs.src.value) >= 0 ? inputs.src.value : (sim.routers.indexOf(vals.src) >= 0 ? vals.src : sim.routers[0]);
      dst = sim.routers.indexOf(inputs.dst.value) >= 0 ? inputs.dst.value : (sim.routers.indexOf(vals.dst) >= 0 ? vals.dst : sim.routers[sim.routers.length - 1]);
      inputs.src.value = src; srcSel.value = src; inputs.dst.value = dst; dstSel.value = dst;
      netDiv.innerHTML = F.svgOf(sim.net);
      var ps = parseSegments(sim, segIn.value); segs = ps.segs; segErr.textContent = ps.errors.join("\n");
      refresh();
    }
    function setSegs(list) { segs = list; segIn.value = segsText(segs); segErr.textContent = ""; refresh(); }
    function palette() {
      var h = ["<div class='rt-small'>Add a segment (any SID can follow any other): <b>End</b> (Node-SID: the packet goes to the router by the shortest paths) </div><div>"];
      sim.routers.forEach(function (x) { h.push("<button type='button' class='s6-seg' data-seg='" + esc(x) + "' title='End SID of " + esc(x) + ": " + endOf(sim.idx[x]) + "'>" + esc(x) + "</button>"); });
      h.push("</div><div class='rt-small'><b>End.X</b> (Adjacency-SID: go to X, then use its link towards Y):</div><div>");
      sim.routers.forEach(function (x) { Object.keys(sim.adjFn[x]).sort().forEach(function (v) { h.push("<button type='button' class='s6-seg s6-adj' data-seg='" + esc(x + ">" + v) + "' title='End.X SID of " + esc(x) + " towards " + esc(v) + ": " + endxOf(sim.idx[x], sim.adjFn[x][v]) + "'>" + esc(x) + "&gt;" + esc(v) + "</button>"); }); });
      h.push("</div>");
      pal.innerHTML = h.join("");
    }
    function draw() {
      var svg = netDiv.querySelector("svg"); if (!svg) return;
      Array.prototype.forEach.call(svg.querySelectorAll(".fr-link"), function (g) { g.setAttribute("class", "fr-link"); });
      Array.prototype.forEach.call(svg.querySelectorAll(".fr-node"), function (g) { g.setAttribute("class", "fr-node"); });
      var old = svg.querySelector(".s6-chips"); if (old) old.parentNode.removeChild(old);
      function cls(sel, c) { var g = svg.querySelector(sel); if (g) g.classList.add(c); }
      var chips = {}, order = [];
      result.branches.forEach(function (b) {
        b.hops.forEach(function (h) {
          if (!h.to) return;
          cls('.fr-link[data-e="' + F.edgeKey(h.at, h.to) + '"]', "s6-used");
          var k = h.at + ">" + h.to; if (!chips[k]) { chips[k] = h; order.push(k); }
        });
        if (b.status === "dropped") cls('.fr-node[data-r="' + b.at + '"]', "s6-drop"); else cls('.fr-node[data-r="' + b.at + '"]', "s6-dst");
      });
      cls('.fr-node[data-r="' + src + '"]', "s6-src");
      var o = ['<g class="s6-chips" style="pointer-events:none">'];
      order.forEach(function (k) {
        var h = chips[k], p = sim.net.pos[h.at], q = sim.net.pos[h.to], dx = q.x - p.x, dy = q.y - p.y, len = Math.sqrt(dx * dx + dy * dy) || 1, nx = -dy / len, ny = dx / len;
        var tx = "DA " + shortName(sim, h.out.da) + (h.out.srh ? " SL=" + h.out.srh.sl : ""), w = tx.length * 6.4 + 10, cx = p.x + dx * 0.55 + nx * 15, cy = p.y + dy * 0.55 + ny * 15;
        o.push('<g class="s6-chip" transform="translate(' + cx + "," + cy + ')"><rect x="' + (-w / 2) + '" y="-9" width="' + w + '" height="16" rx="4"/><text x="0" y="3" text-anchor="middle">' + esc(tx) + "</text></g>");
      });
      o.push("</g>");
      svg.insertAdjacentHTML("beforeend", o.join(""));
    }
    function pktHtml(p) {
      if (!p) return "";
      var h = ["<div class='s6-pk'>"];
      h.push("<span class='s6-l'>IPv6 " + ad(p.sa) + " → DA <b class='s6-a'>" + esc(p.da) + "</b> <small>(" + esc(describe(sim, p.da)) + ")</small>, HL " + p.hl + "</span>");
      if (p.srh) {
        h.push("<span class='s6-l'>SRH (" + (8 + 16 * p.srh.list.length) + " B): <b>SL = " + p.srh.sl + "</b>, Last Entry = " + (p.srh.list.length - 1) + "</span>");
        for (var i = p.srh.list.length - 1; i >= 0; i--) h.push("<span class='s6-l " + (i === p.srh.sl ? "s6-act" : "") + "'>&nbsp;[" + i + "] " + ad(p.srh.list[i]) + " <small>" + esc(describe(sim, p.srh.list[i])) + "</small>" + (i === p.srh.sl ? " ◀ active" : "") + "</span>");
      }
      if (p.inner) h.push("<span class='s6-l'>inner IPv6 " + ad(p.inner.sa) + " → " + ad(p.inner.da) + ", HL " + p.inner.hl + "</span>");
      h.push("</div>");
      return h.join("");
    }
    function resultHtml() {
      var r = result, h = [], igp = dist(sim, src, dst);
      h.push("<div class='s6-box s6-sum'><b>Source node " + esc(src) + "</b> sends to " + ad(loopOf(sim.idx[dst])) + " (router " + esc(dst) + "), segment list <b>" + (segs.length ? esc(segsText(segs)) : "(empty)") + "</b>" + (segs.length ? ", " + (sim.mode === "encap" ? "encapsulation" : "insertion") + ": +" + overhead(r.pkt) + " bytes of headers" : "") + ". ");
      var nd = r.branches.filter(function (b) { return b.status === "delivered"; });
      h.push(r.branches.length + (r.branches.length === 1 ? " path" : " paths (ECMP)") + ", " + (Math.abs(r.delivered - 1) < 1e-9 ? "<span class='s6-ok'>all delivered</span>" : r.delivered > 0 ? "<span class='s6-drop-t'>" + Math.round(100 * r.delivered) + " % of the flows delivered</span>" : "<span class='s6-drop-t'>dropped</span>") + (nd.length ? " at " + esc(nd[0].at) : "") + ". ");
      var costs = nd.map(function (b) { return b.cost; }).filter(function (c, i, a) { return a.indexOf(c) === i; }).sort(function (a, b) { return a - b; });
      if (costs.length) h.push("Cost " + costs.join(" or ") + "; IGP shortest path " + esc(src) + "→" + esc(dst) + ": " + (igp === Infinity ? "unreachable" : igp) + (costs[0] > igp ? " <span class='rt-small'>(the segment list steers the packet away from the shortest path)</span>" : "") + ".");
      h.push("</div>");
      r.branches.forEach(function (b, i) {
        h.push("<details class='s6-box' open><summary><b>Path " + (i + 1) + "</b>" + (r.branches.length > 1 ? " (" + Math.round(100 * b.prob) + " % of the flows)" : "") + ": " + b.path.map(esc).join(" → ") + ", cost " + b.cost + ": " + (b.status === "delivered" ? "<span class='s6-ok'>delivered at " + esc(b.at) + "</span>" : "<span class='s6-drop-t'>dropped at " + esc(b.at) + ": " + esc(b.why) + "</span>") + "</summary>");
        h.push("<table class='s6-t'><tr><th>router</th><th>packet received</th><th>operation</th><th>packet sent</th><th>next hop</th></tr>");
        b.hops.forEach(function (x) {
          h.push("<tr><td><b>" + esc(x.at) + "</b></td><td>" + (x.in ? pktHtml(x.in) : "<i>native IPv6 packet</i>") + "</td><td>" + x.ops.map(function (t) { return /^DROP/.test(t) ? "<span class='s6-drop-t'>" + esc(t) + "</span>" : esc(t); }).join("<br>") + "</td><td>" + (x.out ? pktHtml(x.out) : "") + "</td><td>" + (x.to ? esc(x.to) : "") + "</td></tr>");
        });
        h.push("</table></details>");
      });
      return h.join("");
    }
    function sidHtml() {
      var h = ["<details class='s6-box'><summary><b>Locators and SIDs</b></summary><table class='s6-t'><tr><th>router</th><th>locator</th><th>End SID (Node-SID)</th><th>End.X SIDs (Adjacency-SIDs)</th><th>address</th></tr>"];
      sim.routers.forEach(function (x) {
        var n = sim.idx[x];
        h.push("<tr><td><b>" + esc(x) + "</b> <small>(node " + n + ")</small></td><td>" + ad(locatorOf(n) + "/48") + "</td><td>" + ad(endOf(n)) + "</td><td>" + Object.keys(sim.adjFn[x]).sort().map(function (v) { return esc(x) + "→" + esc(v) + ": " + ad(endxOf(n, sim.adjFn[x][v])); }).join("<br>") + "</td><td>" + ad(loopOf(n)) + "</td></tr>");
      });
      return h.join("") + "</table></details>";
    }
    function tablesHtml() {
      var used = {};
      result.branches.forEach(function (b) { b.hops.forEach(function (x) { if (x.in) used[x.at + "/" + x.in.da] = true; used[x.at + "/" + (x.out ? x.out.da : "")] = true; }); });
      var h = ["<details class='s6-box'><summary><b>Tables</b> of the routers: local SIDs and IPv6 FIB (the entries used by the packet are highlighted)</summary><div class='s6-cards'>"];
      sim.routers.forEach(function (x) {
        h.push("<div class='s6-card'><b>" + esc(x) + "</b><div class='rt-small'>Local SIDs</div><table class='s6-t'><tr><th>SID</th><th>behaviour</th></tr>");
        localSids(sim, x).forEach(function (row) { h.push("<tr class='" + (used[x + "/" + row.sid] ? "s6-hit" : "") + "'><td>" + ad(row.sid) + "</td><td>" + (row.to ? "End.X: SL--, DA := next segment, send on the adjacency towards " + esc(row.to) : "End: SL--, DA := next segment, forward by the FIB") + "</td></tr>"); });
        h.push("</table><div class='rt-small'>IPv6 FIB</div><table class='s6-t'><tr><th>prefix</th><th>via</th></tr>");
        fib(sim, x).forEach(function (row) {
          var hit = false; Object.keys(used).forEach(function (k) { var a = k.split("/"); if (a[0] === x && sim.info[a[1]] && sim.info[a[1]].router === row.router && (row.kind === "locator" || sim.info[a[1]].kind === "loop")) hit = true; });
          h.push("<tr class='" + (hit ? "s6-hit" : "") + "'><td>" + ad(row.prefix) + "</td><td>" + (row.local ? "local" : row.nexts.length ? row.nexts.map(esc).join(" or ") : "<i>no route</i>") + "</td></tr>");
        });
        h.push("</table></div>");
      });
      return h.join("") + "</div></details>";
    }
    function refresh() {
      palette();
      result = forward(sim, src, dst, segs);
      res.innerHTML = resultHtml(); sidDiv.innerHTML = sidHtml(); tabDiv.innerHTML = tablesHtml();
      draw();
    }
    srcSel.addEventListener("change", function () { src = srcSel.value; inputs.src.value = src; refresh(); });
    dstSel.addEventListener("change", function () { dst = dstSel.value; inputs.dst.value = dst; refresh(); });
    segIn.addEventListener("change", function () { var ps = parseSegments(sim, segIn.value); segErr.textContent = ps.errors.join("\n"); if (!ps.errors.length) { segs = ps.segs; refresh(); } });
    pal.addEventListener("click", function (e) {
      var b = e.target; while (b && b !== pal && !(b.getAttribute && b.getAttribute("data-seg"))) b = b.parentNode;
      if (!b || b === pal) return;
      var ps = parseSegments(sim, b.getAttribute("data-seg")); setSegs(segs.concat(ps.segs));
    });
    bUndo.addEventListener("click", function () { setSegs(segs.slice(0, -1)); });
    bClear.addEventListener("click", function () { setSegs([]); });
    netDiv.addEventListener("click", function (e) {
      var g = e.target; while (g && g !== netDiv && !(g.getAttribute && g.getAttribute("data-r") !== null)) g = g.parentNode;
      if (!g || g === netDiv) return;
      src = g.getAttribute("data-r"); srcSel.value = src; inputs.src.value = src; refresh();
    });
    reset();
  }

  ProtoDemo.srv6Mount = mountSRv6;
  ProtoDemo.protocols.srv6 = mountSRv6;
})(typeof window !== "undefined" ? window : this);

/*
 * SRv6 micro-segments (uSID), the NEXT-CSID flavor of "Compressed SRv6 Segment List Encoding in SRv6" (RFC 9800), on top of SRv6 (RFC 8402, RFC 8754, RFC 8986).
 *
 * A classic SRv6 segment is a 128-bit SID: a segment list of n segments costs 8 + 16 n bytes of SRH. RFC 9800 compresses the list: all the SIDs of the domain are taken from ONE
 * locator block (here fcbb:bb00::/32, the first 32 bits of the address) and the rest of the SID is a 16-bit Compressed SID (C-SID, "uSID"). A 128-bit container holds the block and up to
 * SIX uSIDs (32 + 6 × 16 = 128 bits):
 *
 *        block        uSID 1   uSID 2   uSID 3   uSID 4   uSID 5   uSID 6
 *   fcbb:bb00     :  0002   :  0003   :  e035   :  0005   :  0000   :  0000
 *
 * The container is the destination address. The first uSID is the ACTIVE one. The IGP advertises one /48 locator per router: block + the uN uSID of the router (here the node number):
 *   - uN (NEXT-CSID flavor of End): the first 48 bits of the DA are my locator: if the next uSID is not 0, shift the uSIDs left by 16 bits ("shift and forward": the next uSID becomes the active one,
 *     zeros come in on the right), decrement the hop limit and forward by the FIB lookup of the new DA. If the next uSID is 0 (the container is finished), do the normal End behaviour of RFC 8986:
 *     SL--, DA := the next 128-bit container of the SRH and FIB lookup.
 *   - uA (NEXT-CSID flavor of End.X): the same shift but the packet is sent on the adjacency (no FIB lookup). A uA uSID (here 0xe000 + 16 × node + k) is local to its router and is NOT advertised
 *     by the IGP: it is always used after the uN of its router (or after a uA that leads to this router), so that the router finds it as one of its own SIDs.
 * A path of more than 6 uSIDs uses several containers: the first one is the DA, the others are in an SRH (reduced SRH: the first container is not repeated in the SRH; with ONE container
 * and encapsulation there is no SRH at all). Transit routers, and routers that do not support uSID, forward the packet as any IPv6 packet.
 *
 * Not simulated: the REPLACE-CSID flavor (RFC 9800 4.2), other block and C-SID lengths (the 32-bit block and 16-bit C-SIDs of RFC 9800 are used), the global/local C-SID split of uA (all 16-bit uSIDs
 * of this model are in one space), End.DT/End.DX uSIDs (see the VPN simulators), the HMAC TLV, the PSP/USP flavors, failures, TI-LFA, anycast uSIDs, SR domain boundaries.
 *
 * The pure logic is in ProtoDemo.srv6usid (tests/srv6_usid.js); it reuses the network, the segment syntax and the shortest paths of srv6.js (load routing.js, frr.js, srv6.js first).
 */
(function (global) {
  "use strict";
  var ProtoDemo = global.ProtoDemo || (global.ProtoDemo = { protocols: {} });
  var base = ProtoDemo.routing || {}, F = ProtoDemo.frr || {}, S = ProtoDemo.srv6 || {};
  var BLOCK = [0xfcbb, 0xbb00], PER = 6, HOP_LIMIT = 64;
  function esc(s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;"); }
  function hex4(n) { return ("000" + n.toString(16)).slice(-4); }
  function fmt(g) { return g.map(hex4).join(":"); }
  function parse(a) { return String(a).split(":").map(function (x) { return parseInt(x, 16) || 0; }); }
  function isBlock(a) { return String(a).indexOf("fcbb:bb00:") === 0 && String(a).split(":").length === 8; }
  function clonePkt(p) { return JSON.parse(JSON.stringify(p)); }
  /** the address of a container: the block and up to six uSIDs, padded with zeros */
  function container(ids) { var g = BLOCK.slice(); for (var i = 0; i < PER; i++) g.push(ids[i] || 0); return fmt(g); }
  function locatorOf(id) { return fmt(BLOCK.concat([id])) + "::/48"; }

  // ------------------------------------------------------------------ the network
  /** same options as srv6.makeSim; adds sim.un[router] (uN uSID), sim.ua[router][neighbour] (uA uSID), sim.byId[uSID] = {router, kind: "un" | "ua", to}, sim.loops[address] = router */
  function makeSim(o) {
    var r = S.makeSim(o);
    if (r.errors.length) return r;
    var sim = r.sim, errors = [];
    sim.byId = {}; sim.loops = {}; sim.un = {}; sim.ua = {};
    sim.routers.forEach(function (x) {
      var n = sim.idx[x];
      if (n > 255) { errors.push("Node numbers: " + x + "=" + n + " must be at most 255 (the uSID of the router is its node number)"); return; }
      sim.un[x] = n; sim.ua[x] = {}; sim.byId[n] = { router: x, kind: "un" }; sim.loops[S.loopOf(n)] = x;
      Object.keys(sim.adjFn[x]).forEach(function (v) { var id = 0xe000 + n * 16 + sim.adjFn[x][v]; sim.ua[x][v] = id; sim.byId[id] = { router: x, kind: "ua", to: v }; });
    });
    return errors.length ? { errors: errors, sim: null } : { errors: [], sim: sim };
  }
  /** who owns an address: {router, kind: "un" | "ua" | "loop", to, id} or null */
  function ownerOf(sim, da) {
    if (sim.loops[da]) return { router: sim.loops[da], kind: "loop" };
    if (!isBlock(da)) return null;
    var g = parse(da), o = sim.byId[g[2]];
    return o ? { router: o.router, kind: o.kind, to: o.to, id: g[2] } : null;
  }
  /** the name of a uSID: C (uN of C), C>F (uA of C towards F) or its hex value */
  function usidName(sim, id) { var o = sim.byId[id]; return !o ? hex4(id) : o.kind === "un" ? o.router : o.router + ">" + o.to; }
  /** the non-zero uSIDs of an address of the block */
  function usidsOf(da) { return isBlock(da) ? parse(da).slice(2).filter(function (x) { return x !== 0; }) : []; }
  function shortName(sim, da) {
    if (sim.loops[da]) return "@" + sim.loops[da];
    return isBlock(da) ? usidsOf(da).map(function (id) { return usidName(sim, id); }).join(".") : da;
  }
  function describe(sim, da) {
    if (sim.loops[da]) return "address of " + sim.loops[da];
    if (!isBlock(da)) return "unknown address";
    var u = usidsOf(da); if (!u.length) return "the locator block alone";
    return "uSIDs " + u.map(function (id) { return usidName(sim, id); }).join(", ");
  }

  // ------------------------------------------------------------------ the encoding of a segment list
  /**
   * segs (srv6.parseSegments: "C" = End SID, "C>F" = End.X SID) -> {usids: [{id, kind, router, to}], containers: [{ids, addr}]}.
   * End X -> the uN of X; End.X X>Y -> the uN of X, then the uA of X towards Y. The uN of a router is not repeated when the previous uSID is its own uN, or a uA that leads to it
   * (before a uA: the router finds the uA among its own SIDs); an End SID that ends the list always keeps its uN (this is the router that decapsulates).
   */
  function encode(sim, segs) {
    var us = [];
    function un(x) { return { id: sim.un[x], kind: "un", router: x }; }
    function same(l, x) { return l && ((l.kind === "un" && l.router === x) || (l.kind === "ua" && l.to === x)); }
    segs.forEach(function (sg) {
      var l = us[us.length - 1];
      if (sg.type === "end") { if (!(l && l.kind === "un" && l.router === sg.to)) us.push(un(sg.to)); }
      else { if (!same(l, sg.from)) us.push(un(sg.from)); us.push({ id: sim.ua[sg.from][sg.to], kind: "ua", router: sg.from, to: sg.to }); }
    });
    var cs = [];
    for (var i = 0; i < us.length; i += PER) { var ids = us.slice(i, i + PER).map(function (u) { return u.id; }); cs.push({ ids: ids, addr: container(ids), from: i }); }
    return { usids: us, containers: cs };
  }
  /**
   * the packet of the source: mode "encap" (outer header; DA = the first container; SRH only for the other containers, none for one container) or "insert" (SRH = [destination, other containers],
   * the first container is the DA). SRH: list in reverse order, sl = Segments Left; the first container is only in the DA (reduced SRH: sl = list length).
   */
  function buildPacket(sim, src, dst, segs, mode) {
    mode = mode || sim.mode;
    var sa = S.loopOf(sim.idx[src]), da = S.loopOf(sim.idx[dst]);
    if (!segs.length) return { sa: sa, da: da, hl: HOP_LIMIT, srh: null, inner: null };
    var cs = encode(sim, segs).containers.map(function (c) { return c.addr; }), rest = cs.slice(1).reverse();
    if (mode === "encap") return { sa: sa, da: cs[0], hl: HOP_LIMIT, srh: rest.length ? { list: rest, sl: rest.length } : null, inner: { sa: sa, da: da, hl: HOP_LIMIT } };
    var list = [da].concat(rest);
    return { sa: sa, da: cs[0], hl: HOP_LIMIT, srh: { list: list, sl: list.length }, inner: null };
  }
  function overhead(p) { return (p.srh ? 8 + 16 * p.srh.list.length : 0) + (p.inner ? 40 : 0); }
  /** the overhead with uSIDs and with the classic SRH of srv6.js, in bytes */
  function sizes(sim, src, dst, segs, mode) {
    var enc = encode(sim, segs);
    return { segments: segs.length, usids: enc.usids.length, containers: enc.containers.length, usid: segs.length ? overhead(buildPacket(sim, src, dst, segs, mode)) : 0, classic: segs.length ? S.overhead(S.buildPacket(sim, src, dst, segs, mode)) : 0 };
  }

  // ------------------------------------------------------------------ the tables
  /** the IPv6 FIB of router r: one /48 locator per router (block + uN) and the loopback addresses */
  function fib(sim, r) {
    var rows = [];
    sim.routers.forEach(function (x) {
      var nh = x === r ? [] : (sim.t[r].nexts[x] || []);
      rows.push({ prefix: locatorOf(sim.un[x]), kind: "locator", router: x, local: x === r, nexts: nh });
      rows.push({ prefix: S.loopOf(sim.idx[x]) + "/128", kind: "address", router: x, local: x === r, nexts: nh });
    });
    return rows;
  }
  /** the local SIDs of router r: the uN and the uA of every adjacency */
  function localSids(sim, r) {
    var rows = [{ sid: fmt(BLOCK.concat([sim.un[r]])) + "::", id: sim.un[r], behavior: "uN", to: null }];
    Object.keys(sim.ua[r]).sort().forEach(function (v) { rows.push({ sid: fmt(BLOCK.concat([sim.ua[r][v]])) + "::", id: sim.ua[r][v], behavior: "uA", to: v }); });
    return rows;
  }

  // ------------------------------------------------------------------ forwarding
  /**
   * as srv6.forward: every ECMP next hop is followed. Returns {pkt, enc, branches: [{status, at, why, path, hops, cost, prob}], delivered}.
   * hop: {at, in, ops, to, out, kind: "source" | "transit" | "un" | "ua" | "end" | "endx" | "decap" | "deliver" | "drop", ecmp: [k, n]}.
   */
  function forward(sim, src, dst, segs, mode) {
    mode = mode || sim.mode;
    var pkt0 = buildPacket(sim, src, dst, segs, mode), enc = encode(sim, segs), branches = [], N = sim.routers.length, limit = 4 * N + 4 * enc.containers.length * N + 8;
    function done(b) { branches.push(b); }
    function fail(at, why, ops, inPkt, hops, path, prob) {
      ops.push("DROP: " + why);
      done({ status: "dropped", at: at, why: why, path: path, hops: hops.concat([{ at: at, in: inPkt, ops: ops, to: null, out: null, kind: "drop" }]), prob: prob });
    }
    function visit(at, pkt, hops, path, prob, origin) {
      var ops = [], inPkt = origin ? null : clonePkt(pkt);
      if (origin) {
        if (!segs.length) ops.push("no segment: " + at + " sends a plain IPv6 packet to " + pkt.da);
        else {
          var m = enc.containers.length;
          ops.push((mode === "encap" ? "encapsulate: outer IPv6 header (next header 41)" : "insert an SRH") + ": " + segs.length + " segment" + (segs.length > 1 ? "s" : "") + " → " + enc.usids.length + " uSID" + (enc.usids.length > 1 ? "s" : "") + " in " + m + " container" + (m > 1 ? "s" : "") + " of up to " + PER + " uSIDs (" + overhead(pkt) + " bytes added)");
          ops.push("DA = " + pkt.da + (pkt.srh ? "; SRH (reduced, the first container is only in the DA): " + pkt.srh.list.length + " entr" + (pkt.srh.list.length > 1 ? "ies" : "y") + ", SL = " + pkt.srh.sl : mode === "encap" ? "; no SRH is needed: the whole path is in the destination address" : ""));
        }
      }
      if (hops.length > limit) { done({ status: "dropped", at: at, why: "the packet travels for too long (a loop)", path: path, hops: hops, prob: prob }); return; }
      for (var guard = 0; guard < 60; guard++) {
        var own = ownerOf(sim, pkt.da);
        if (!own) { fail(at, "no route to " + pkt.da + " (no router advertises a prefix that contains it)", ops, inPkt, hops, path, prob); return; }
        if (own.router !== at) return transit(at, pkt, hops, path, prob, ops, inPkt, "transit");
        if (own.kind === "loop") {
          if (pkt.inner) { ops.push("DA " + pkt.da + " is an address of " + at + ": the next header is IPv6 (41): decapsulation"); var r1 = decap(at, pkt, hops, ops, inPkt); pkt = r1.pkt; hops = r1.hops; ops = []; inPkt = clonePkt(pkt); var o1 = ownerOf(sim, pkt.da); if (o1 && o1.router === at) continue; return transit(at, pkt, hops, path, prob, ops, inPkt, "transit"); }
          ops.push("DA " + pkt.da + " is an address of " + at + (pkt.srh ? " and SL = 0 (the SRH is finished)" : "") + ": the packet is delivered to the upper layer");
          hops = hops.concat([{ at: at, in: inPkt, ops: ops, to: null, out: null, kind: "deliver" }]);
          done({ status: "delivered", at: at, path: path, hops: hops, prob: prob });
          return;
        }
        // a local uN or uA
        var g = parse(pkt.da), sid = own.kind === "un" ? "uN" : "uA", old = pkt.da;
        pkt = clonePkt(pkt);
        ops.push("the first 48 bits " + fmt(g.slice(0, 3)) + " are " + (own.kind === "un" ? "my locator (block + my uN uSID " + hex4(own.id) + ")" : "my uA uSID " + hex4(own.id) + " (adjacency towards " + own.to + ")") + ": " + sid + " (NEXT-CSID)");
        if (g[3] !== 0) {   // shift and forward
          pkt.da = fmt([g[0], g[1], g[3], g[4], g[5], g[6], g[7], 0]); pkt.hl--;
          ops.push("the next uSID " + hex4(g[3]) + " is not 0: shift the uSIDs left by 16 bits: DA := " + pkt.da + ", hop limit " + (pkt.hl + 1) + " → " + pkt.hl + " (SL is not changed)");
          if (pkt.hl <= 0) { fail(at, "hop limit exceeded", ops, inPkt, hops, path, prob); return; }
          if (own.kind === "ua") {
            ops.push("uA: send the packet on the adjacency " + at + "→" + own.to + " (no FIB lookup)");
            hops = hops.concat([{ at: at, in: inPkt, ops: ops, to: own.to, out: clonePkt(pkt), kind: "ua" }]);
            visit(own.to, pkt, hops, path.concat([own.to]), prob, false);
            return;
          }
          var ni = ownerOf(sim, pkt.da);
          if (ni && ni.router === at) { ops.push("the new first 48 bits are also a SID of " + at + ": the processing continues here"); continue; }
          return transit(at, pkt, hops, path, prob, ops, inPkt, "un");
        }
        // the container is finished (the next uSID is 0): the SID behaves like End / End.X (RFC 8986)
        if (pkt.srh && pkt.srh.sl > 0) {
          pkt.srh.sl--; pkt.da = pkt.srh.list[pkt.srh.sl]; pkt.hl--;
          ops.push("the next uSID is 0: the container is finished, standard " + (own.kind === "un" ? "End" : "End.X") + " behaviour: SL := " + (pkt.srh.sl + 1) + " - 1 = " + pkt.srh.sl + ", DA := Segment List[" + pkt.srh.sl + "] = " + pkt.da + " (" + describe(sim, pkt.da) + "), hop limit " + (pkt.hl + 1) + " → " + pkt.hl);
          if (pkt.hl <= 0) { fail(at, "hop limit exceeded", ops, inPkt, hops, path, prob); return; }
          if (own.kind === "ua") {
            ops.push("End.X: send the packet on the adjacency " + at + "→" + own.to + " (no FIB lookup)");
            hops = hops.concat([{ at: at, in: inPkt, ops: ops, to: own.to, out: clonePkt(pkt), kind: "endx" }]);
            visit(own.to, pkt, hops, path.concat([own.to]), prob, false);
            return;
          }
          var ne = ownerOf(sim, pkt.da);
          if (ne && ne.router === at) { ops.push("the new DA is also local to " + at + ": the processing continues here"); continue; }
          return transit(at, pkt, hops, path, prob, ops, inPkt, "end");
        }
        if (pkt.inner) {
          ops.push("the next uSID is 0 and there is no container left (SL = 0 or no SRH): the last segment. The next header is IPv6 (41): the outer IPv6 header and the SRH are removed (decapsulation)");
          var r2 = decap(at, pkt, hops, ops, inPkt); pkt = r2.pkt; hops = r2.hops; ops = []; inPkt = clonePkt(pkt);
          var o2 = ownerOf(sim, pkt.da); if (o2 && o2.router === at) continue;
          return transit(at, pkt, hops, path, prob, ops, inPkt, "transit");
        }
        fail(at, "DA " + old + " is a " + sid + " SID of " + at + " but there is no SRH with Segments Left > 0 and no encapsulated packet", ops, inPkt, hops, path, prob);
        return;
      }
    }
    function decap(at, pkt, hops, ops, inPkt) {
      var inner = { sa: pkt.inner.sa, da: pkt.inner.da, hl: pkt.inner.hl, srh: null, inner: null };
      ops.push("the inner packet (" + inner.sa + " → " + inner.da + ") is processed: " + describe(sim, inner.da));
      return { pkt: inner, hops: hops.concat([{ at: at, in: inPkt, ops: ops.slice(), to: null, out: clonePkt(inner), kind: "decap", cont: true }]) };
    }
    // the router is not the owner of the active uSID: forward by the IPv6 FIB on the first 48 bits; the SRH is ignored
    function transit(at, pkt, hops, path, prob, ops, inPkt, kind) {
      var inf = ownerOf(sim, pkt.da), first = hops.length === 0 && inPkt === null;
      if (!inf) { fail(at, "no route to " + pkt.da + " (no router advertises a prefix that contains it)", ops, inPkt, hops, path, prob); return; }
      if (inf.kind === "ua") { fail(at, "no route to " + pkt.da + ": the uA uSID " + hex4(inf.id) + " belongs to " + inf.router + " and is not advertised by the IGP: it can only follow the uN of " + inf.router, ops, inPkt, hops, path, prob); return; }
      var nexts = sim.t[at].nexts[inf.router] || [];
      if (!nexts.length) { fail(at, "no route to " + pkt.da + " (towards " + inf.router + ")", ops, inPkt, hops, path, prob); return; }
      if (kind === "transit" && !first) {
        pkt = clonePkt(pkt); pkt.hl--;
        ops.push("DA " + pkt.da + " is not mine: transit router, the SRH (if any) is ignored; hop limit " + (pkt.hl + 1) + " → " + pkt.hl);
        if (pkt.hl <= 0) { fail(at, "hop limit exceeded", ops, inPkt, hops, path, prob); return; }
      }
      ops.push("IPv6 FIB: " + (inf.kind === "loop" ? "the address " + pkt.da + "/128" : "the first 48 bits " + fmt(parse(pkt.da).slice(0, 3)) + " match the locator " + locatorOf(inf.id)) + " advertised by " + inf.router + ": shortest path");
      nexts.forEach(function (nh) {
        var o2 = ops.slice(); if (nexts.length > 1) o2.push("ECMP: " + nexts.length + " equal-cost next hops towards " + inf.router + " (" + nexts.join(", ") + ")");
        var hop = { at: at, in: inPkt, ops: o2, to: nh, out: clonePkt(pkt), kind: first ? "source" : kind, ecmp: [nexts.indexOf(nh) + 1, nexts.length] };
        visit(nh, pkt, hops.concat([hop]), path.concat([nh]), prob / nexts.length, false);
      });
    }
    visit(src, pkt0, [], [src], 1, true);
    var del = 0;
    branches.forEach(function (b) { var c = 0; for (var i = 0; i + 1 < b.path.length; i++) c += F.cost(sim.net, b.path[i], b.path[i + 1]); b.cost = c; if (b.status === "delivered") del += b.prob; });
    return { pkt: pkt0, enc: enc, segs: segs, dst: dst, branches: branches, delivered: del };
  }

  ProtoDemo.srv6usid = {
    BLOCK: BLOCK, PER: PER, HOP_LIMIT: HOP_LIMIT, makeSim: makeSim, ownerOf: ownerOf, container: container, locatorOf: locatorOf, usidName: usidName, usidsOf: usidsOf, shortName: shortName, describe: describe,
    encode: encode, buildPacket: buildPacket, overhead: overhead, sizes: sizes, fib: fib, localSids: localSids, forward: forward, parseSegments: S.parseSegments, segsText: S.segsText
  };

  // ------------------------------------------------------------------ the page
  var CSS = [
    ".su-box{border:1px solid rgba(128,128,128,.45);border-radius:8px;padding:.3em .7em;margin:.5em 0;font-size:.9em}",
    ".fr-link.su-used .rt-vis{stroke:#1f6feb;stroke-width:7}.fr-link.su-used .fr-ah{fill:#1f6feb}.fr-node.su-src .rt-circ{stroke:#1a8f3c;stroke-width:7}.fr-node.su-dst .rt-circ{stroke:#1f6feb;stroke-width:7}.fr-node.su-drop .rt-circ{stroke:var(--rt-news);stroke-width:7;stroke-dasharray:5 4}.fr-node{cursor:pointer}",
    ".su-chip rect{fill:#1f6feb;stroke:Canvas;stroke-width:1}.su-chip text{fill:#fff!important;font-size:10.5px;font-weight:700;font-family:ui-monospace,Menlo,Consolas,monospace}",
    ".su-seg{display:inline-block;margin:.1em .2em;padding:.1em .6em;border:1px solid rgba(128,128,128,.6);border-radius:12px;background:transparent;font:inherit;cursor:pointer}.su-seg:hover,.su-seg:focus{border-color:var(--rt-msg)}.su-seg.su-adj{border-style:dashed}.su-segs-in{font-family:ui-monospace,Menlo,Consolas,monospace;width:100%;box-sizing:border-box;padding:.25em .4em}",
    ".su-a{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:.92em}.su-blk{opacity:.6}.su-act{font-weight:700;background:rgba(31,111,235,.22);border-radius:3px}.su-hit td{background:rgba(31,111,235,.18)}.su-drop-t{color:var(--rt-news);font-weight:700}.su-ok{color:var(--rt-up);font-weight:700}",
    ".su-t{border-collapse:collapse;font-size:.86em;margin:.2em 0;width:100%}.su-t th,.su-t td{border:1px solid rgba(128,128,128,.35);padding:.1em .45em;text-align:left;vertical-align:top}.su-t td:nth-child(3){min-width:240px;width:34%}",
    ".su-pk{font-size:.82em;line-height:1.35}.su-pk .su-l{display:block;white-space:normal;word-break:break-all}.su-pk small{opacity:.75}",
    ".su-cont{display:flex;flex-wrap:wrap;gap:2px;margin:.15em 0}.su-cell{min-width:3.2em;text-align:center;border:1px solid rgba(128,128,128,.55);padding:.1em .3em;font-family:ui-monospace,Menlo,Consolas,monospace;font-size:.85em}.su-cell small{display:block;font-family:inherit;opacity:.75}.su-cell.su-b{background:rgba(128,128,128,.2)}.su-cell.su-z{opacity:.4}.su-cell.su-n{background:rgba(31,111,235,.16)}.su-cell.su-x{background:rgba(26,143,60,.18)}",
    ".su-bar{display:inline-block;height:.7em;vertical-align:baseline}.su-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:.5em}.su-card{border:1px solid rgba(128,128,128,.45);border-radius:8px;padding:.2em .6em}"
  ].join("\n");
  function injectCss() {
    if (F.injectCss) F.injectCss();
    if (typeof document === "undefined" || document.getElementById("su-css")) return;
    var st = document.createElement("style"); st.id = "su-css"; st.textContent = CSS; document.head.appendChild(st);
  }
  var DEFAULT_LINKS = "A-B:1, B-C:1, D-E:1, E-F:1, A-D:1, B-E:1, C-F:1";
  var FIELDS = [
    { key: "links", label: "Links with their cost: A-B:2 (both directions) or A-B:2/5, … (up to 8 routers)", attr: "links", def: DEFAULT_LINKS, wide: 1 },
    { key: "positions", label: "Positions (optional): A:x,y; B:x,y; … in a 700 × 360 area", attr: "positions", def: null, wide: 1 },
    { key: "sids", label: "Node numbers = the uN uSID of the router, 1 to 255 (default 1, 2, … in alphabetical order): A=1, B=2", attr: "sids", def: "", wide: 1 },
    { key: "mode", label: "How the source node adds the uSIDs", attr: "mode", def: "encap", select: [["encap", "encapsulation: outer IPv6 header (no SRH for one container)"], ["insert", "insertion: SRH with the destination and the other containers"]] },
    { key: "src", label: "Source node (or click a router)", attr: "src", def: "" },
    { key: "dst", label: "Destination router", attr: "dst", def: "" },
    { key: "segments", label: "Segment list: a router is its uN, X>Y is the uA of X towards Y (preceded by the uN of X)", attr: "segments", def: "", wide: 1 }
  ];

  function mountUsid(el, opts) {
    if (!base.injectCss || !F.parseNet || !S.makeSim) { el.textContent = "The uSID demo needs routing.js, frr.js and srv6.js (load them before srv6_usid.js)."; return; }
    injectCss();
    opts = opts || {};
    var vals = {}, inputs = {};
    FIELDS.forEach(function (f) { var v = opts[f.key]; if (v === undefined) { var a = el.getAttribute("data-" + f.attr); if (a !== null) v = a; } vals[f.key] = v === undefined ? f.def : v; });
    if (vals.positions === null) vals.positions = vals.links === DEFAULT_LINKS ? S.DEFAULT_POSITIONS : "";
    el.innerHTML = ""; el.classList.add("rt");
    var controls = document.createElement("div"), srcSel, dstSel; controls.className = "rt-controls";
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
    hint.innerHTML = "<b>SRv6 micro-segments</b> (uSID, <b>RFC 9800</b>, NEXT-CSID flavor). All the SIDs of the domain share the 32-bit <b>block</b> fcbb:bb00; the rest of a SID is a 16-bit <b>uSID</b>. A 128-bit <b>container</b> (the destination address) holds the block and <b>six uSIDs</b>: a whole path fits in the destination address and needs no SRH. " +
      "A router whose uSID is the first one (<b>active</b>) <b>shifts</b> the uSIDs left by 16 bits and forwards: <b>uN</b> by the FIB lookup of the new first 48 bits, <b>uA</b> on one adjacency. When the next uSID is 0 the container is finished: the router does the normal End and takes the next container from the SRH. " +
      "<b>Click a router</b> to make it the source, choose the destination and build the <b>segment list</b>; compare the header with classic SRv6 (one 128-bit SID per segment).";
    var err = document.createElement("div"); err.className = "rt-err";
    var ctl = document.createElement("div"); ctl.className = "su-box";
    var srcLab = document.createElement("label"); srcLab.textContent = "Source node: "; srcSel = document.createElement("select"); srcLab.appendChild(srcSel);
    var dstLab = document.createElement("label"); dstLab.textContent = "  sends to the address of router: "; dstSel = document.createElement("select"); dstLab.appendChild(dstSel);
    var segIn = document.createElement("input"); segIn.type = "text"; segIn.className = "su-segs-in"; segIn.setAttribute("aria-label", "Segment list"); segIn.value = vals.segments;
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
    function ad(a) { return "<span class='su-a'>" + esc(a) + "</span>"; }
    /** an address: the block dimmed, the active uSID highlighted */
    function addr(a) {
      if (!isBlock(a)) return ad(a);
      var g = a.split(":");
      return "<span class='su-a'><span class='su-blk'>" + g[0] + ":" + g[1] + "</span>:<span class='su-act'>" + g[2] + "</span>:" + g.slice(3).join(":") + "</span>";
    }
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
      var ps = S.parseSegments(sim, segIn.value); segs = ps.segs; segErr.textContent = ps.errors.join("\n");
      refresh();
    }
    function setSegs(list) { segs = list; segIn.value = S.segsText(segs); segErr.textContent = ""; refresh(); }
    function palette() {
      var h = ["<div class='rt-small'>Add a segment: a router (its <b>uN</b>: the packet goes there by the shortest paths)</div><div>"];
      sim.routers.forEach(function (x) { h.push("<button type='button' class='su-seg' data-seg='" + esc(x) + "' title='uN of " + esc(x) + ": " + fmt(BLOCK.concat([sim.un[x]])) + "::'>" + esc(x) + "</button>"); });
      h.push("</div><div class='rt-small'><b>uA</b> (go to X, then use its link towards Y):</div><div>");
      sim.routers.forEach(function (x) { Object.keys(sim.adjFn[x]).sort().forEach(function (v) { h.push("<button type='button' class='su-seg su-adj' data-seg='" + esc(x + ">" + v) + "' title='uA of " + esc(x) + " towards " + esc(v) + ": uSID " + hex4(sim.ua[x][v]) + "'>" + esc(x) + "&gt;" + esc(v) + "</button>"); }); });
      h.push("</div>");
      pal.innerHTML = h.join("");
    }
    function draw() {
      var svg = netDiv.querySelector("svg"); if (!svg) return;
      Array.prototype.forEach.call(svg.querySelectorAll(".fr-link"), function (g) { g.setAttribute("class", "fr-link"); });
      Array.prototype.forEach.call(svg.querySelectorAll(".fr-node"), function (g) { g.setAttribute("class", "fr-node"); });
      var old = svg.querySelector(".su-chips"); if (old) old.parentNode.removeChild(old);
      function cls(sel, c) { var g = svg.querySelector(sel); if (g) g.classList.add(c); }
      var chips = {}, order = [];
      result.branches.forEach(function (b) {
        b.hops.forEach(function (h) {
          if (!h.to) return;
          cls('.fr-link[data-e="' + F.edgeKey(h.at, h.to) + '"]', "su-used");
          var k = h.at + ">" + h.to; if (!chips[k]) { chips[k] = h; order.push(k); }
        });
        if (b.status === "dropped") cls('.fr-node[data-r="' + b.at + '"]', "su-drop"); else cls('.fr-node[data-r="' + b.at + '"]', "su-dst");
      });
      cls('.fr-node[data-r="' + src + '"]', "su-src");
      var o = ['<g class="su-chips" style="pointer-events:none">'];
      order.forEach(function (k) {
        var h = chips[k], p = sim.net.pos[h.at], q = sim.net.pos[h.to], dx = q.x - p.x, dy = q.y - p.y, len = Math.sqrt(dx * dx + dy * dy) || 1, nx = -dy / len, ny = dx / len;
        var tx = "DA " + shortName(sim, h.out.da) + (h.out.srh ? " SL=" + h.out.srh.sl : ""), w = tx.length * 6.4 + 10, cx = p.x + dx * 0.55 + nx * 15, cy = p.y + dy * 0.55 + ny * 15;
        o.push('<g class="su-chip" transform="translate(' + cx + "," + cy + ')"><rect x="' + (-w / 2) + '" y="-9" width="' + w + '" height="16" rx="4"/><text x="0" y="3" text-anchor="middle">' + esc(tx) + "</text></g>");
      });
      o.push("</g>");
      svg.insertAdjacentHTML("beforeend", o.join(""));
    }
    function pktHtml(p) {
      if (!p) return "";
      var h = ["<div class='su-pk'>"];
      h.push("<span class='su-l'>IPv6 " + ad(p.sa) + " → DA " + addr(p.da) + " <small>(" + esc(describe(sim, p.da)) + ")</small>, HL " + p.hl + "</span>");
      if (p.srh) {
        h.push("<span class='su-l'>SRH (" + (8 + 16 * p.srh.list.length) + " B): <b>SL = " + p.srh.sl + "</b>, Last Entry = " + (p.srh.list.length - 1) + "</span>");
        for (var i = p.srh.list.length - 1; i >= 0; i--) h.push("<span class='su-l'>&nbsp;[" + i + "] " + addr(p.srh.list[i]) + (i === p.srh.sl ? " ◀ next" : "") + " <small>" + esc(describe(sim, p.srh.list[i])) + "</small></span>");
      }
      if (p.inner) h.push("<span class='su-l'>inner IPv6 " + ad(p.inner.sa) + " → " + ad(p.inner.da) + ", HL " + p.inner.hl + "</span>");
      h.push("</div>");
      return h.join("");
    }
    function encodingHtml() {
      var enc = result.enc, z = sizes(sim, src, dst, segs, sim.mode);
      if (!segs.length) return "";
      var h = ["<div class='su-box'><b>Encoding</b>: " + segs.length + " segment" + (segs.length > 1 ? "s" : "") + " → " + enc.usids.length + " uSID" + (enc.usids.length > 1 ? "s" : "") + " → " + enc.containers.length + " container" + (enc.containers.length > 1 ? "s" : "") + " (" + PER + " uSIDs per container)."];
      enc.containers.forEach(function (c, i) {
        h.push("<div class='rt-small'>Container " + (i + 1) + (i === 0 ? " (the destination address of the packet)" : " (in the SRH)") + ": " + ad(c.addr) + "</div><div class='su-cont'><span class='su-cell su-b'>fcbb<small>block</small></span><span class='su-cell su-b'>bb00<small>block</small></span>");
        for (var k = 0; k < PER; k++) {
          var u = enc.usids[c.from + k];
          h.push(u ? "<span class='su-cell " + (u.kind === "un" ? "su-n" : "su-x") + "'>" + hex4(u.id) + "<small>" + esc(u.kind === "un" ? "uN " + u.router : "uA " + u.router + ">" + u.to) + "</small></span>" : "<span class='su-cell su-z'>0000<small>end</small></span>");
        }
        h.push("</div>");
      });
      h.push("<div class='rt-small'>Header added: <b>" + z.usid + " bytes</b> with uSIDs (" + (sim.mode === "encap" ? "outer IPv6 header 40" + (z.containers > 1 ? " + SRH " + (8 + 16 * (z.containers - 1)) : ", no SRH") : "SRH " + z.usid) + ") against <b>" + z.classic + " bytes</b> with classic SRv6 (one 128-bit SID per segment" + (sim.mode === "encap" ? ": outer header 40 + SRH " + (z.classic - 40) : "") + ")" + (z.usid < z.classic ? ": " + Math.round(100 * (1 - z.usid / z.classic)) + " % smaller" : "") + ".</div></div>");
      return h.join("");
    }
    function resultHtml() {
      var r = result, h = [], igp = S.dist(sim, src, dst);
      h.push("<div class='su-box su-sum'><b>Source node " + esc(src) + "</b> sends to " + ad(S.loopOf(sim.idx[dst])) + " (router " + esc(dst) + "), segment list <b>" + (segs.length ? esc(S.segsText(segs)) : "(empty)") + "</b>" + (segs.length ? ", " + (sim.mode === "encap" ? "encapsulation" : "insertion") + ": <b>+" + overhead(r.pkt) + " bytes</b>" : "") + ". ");
      var nd = r.branches.filter(function (b) { return b.status === "delivered"; });
      h.push(r.branches.length + (r.branches.length === 1 ? " path" : " paths (ECMP)") + ", " + (Math.abs(r.delivered - 1) < 1e-9 ? "<span class='su-ok'>all delivered</span>" : r.delivered > 0 ? "<span class='su-drop-t'>" + Math.round(100 * r.delivered) + " % of the flows delivered</span>" : "<span class='su-drop-t'>dropped</span>") + ". ");
      var costs = nd.map(function (b) { return b.cost; }).filter(function (c, i, a) { return a.indexOf(c) === i; }).sort(function (a, b) { return a - b; });
      if (costs.length) h.push("Cost " + costs.join(" or ") + "; IGP shortest path " + esc(src) + "→" + esc(dst) + ": " + (igp === Infinity ? "unreachable" : igp) + (costs[0] > igp ? " <span class='rt-small'>(the uSIDs steer the packet away from the shortest path)</span>" : "") + ".");
      h.push("</div>");
      h.push(encodingHtml());
      r.branches.forEach(function (b, i) {
        h.push("<details class='su-box' open><summary><b>Path " + (i + 1) + "</b>" + (r.branches.length > 1 ? " (" + Math.round(100 * b.prob) + " % of the flows)" : "") + ": " + b.path.map(esc).join(" → ") + ", cost " + b.cost + ": " + (b.status === "delivered" ? "<span class='su-ok'>delivered at " + esc(b.at) + "</span>" : "<span class='su-drop-t'>dropped at " + esc(b.at) + ": " + esc(b.why) + "</span>") + "</summary>");
        h.push("<table class='su-t'><tr><th>router</th><th>packet received</th><th>operation</th><th>packet sent</th><th>next hop</th></tr>");
        b.hops.forEach(function (x) {
          h.push("<tr><td><b>" + esc(x.at) + "</b></td><td>" + (x.in ? pktHtml(x.in) : "<i>native IPv6 packet</i>") + "</td><td>" + x.ops.map(function (t) { return /^DROP/.test(t) ? "<span class='su-drop-t'>" + esc(t) + "</span>" : esc(t); }).join("<br>") + "</td><td>" + (x.out ? pktHtml(x.out) : "") + "</td><td>" + (x.to ? esc(x.to) : "") + "</td></tr>");
        });
        h.push("</table></details>");
      });
      return h.join("");
    }
    function sidHtml() {
      var h = ["<details class='su-box'><summary><b>Block, locators and uSIDs</b></summary><div class='rt-small'>Block: fcbb:bb00::/32 (shared by all the SIDs). Locator of a router = block + its uN uSID (/48).</div><table class='su-t'><tr><th>router</th><th>locator /48 (uN)</th><th>uA SIDs (adjacencies)</th><th>address</th></tr>"];
      sim.routers.forEach(function (x) {
        h.push("<tr><td><b>" + esc(x) + "</b></td><td>" + ad(locatorOf(sim.un[x])) + " <small>(uSID " + hex4(sim.un[x]) + ")</small></td><td>" + Object.keys(sim.ua[x]).sort().map(function (v) { return esc(x) + "→" + esc(v) + ": uSID " + ad(hex4(sim.ua[x][v])); }).join("<br>") + "</td><td>" + ad(S.loopOf(sim.idx[x])) + "</td></tr>");
      });
      return h.join("") + "</table></details>";
    }
    function tablesHtml() {
      var used = {};
      result.branches.forEach(function (b) { b.hops.forEach(function (x) { if (x.in) used[x.at + "/" + x.in.da] = true; used[x.at + "/" + (x.out ? x.out.da : "")] = true; }); });
      var h = ["<details class='su-box'><summary><b>Tables</b> of the routers: local SIDs and IPv6 FIB (the entries used by the packet are highlighted)</summary><div class='su-cards'>"];
      sim.routers.forEach(function (x) {
        h.push("<div class='su-card'><b>" + esc(x) + "</b><div class='rt-small'>Local SIDs</div><table class='su-t'><tr><th>SID</th><th>behaviour</th></tr>");
        localSids(sim, x).forEach(function (row) {
          var hit = Object.keys(used).some(function (k) { var a = k.split("/"); return a[0] === x && isBlock(a[1]) && parse(a[1])[2] === row.id; });
          h.push("<tr class='" + (hit ? "su-hit" : "") + "'><td>" + ad(row.sid) + "</td><td>" + (row.to ? "uA: shift left by 16 bits, send on the adjacency towards " + esc(row.to) + " (if the next uSID is 0: End.X)" : "uN: shift left by 16 bits, FIB lookup (if the next uSID is 0: End)") + "</td></tr>");
        });
        h.push("</table><div class='rt-small'>IPv6 FIB (the first 48 bits of the DA)</div><table class='su-t'><tr><th>prefix</th><th>via</th></tr>");
        fib(sim, x).forEach(function (row) {
          var hit = Object.keys(used).some(function (k) { var a = k.split("/"), o = ownerOf(sim, a[1]); return a[0] === x && o && o.router === row.router && (row.kind === "locator" ? o.kind !== "loop" : o.kind === "loop"); });
          h.push("<tr class='" + (hit ? "su-hit" : "") + "'><td>" + ad(row.prefix) + "</td><td>" + (row.local ? "local" : row.nexts.length ? row.nexts.map(esc).join(" or ") : "<i>no route</i>") + "</td></tr>");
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
    segIn.addEventListener("change", function () { var ps = S.parseSegments(sim, segIn.value); segErr.textContent = ps.errors.join("\n"); if (!ps.errors.length) { segs = ps.segs; refresh(); } });
    pal.addEventListener("click", function (e) {
      var b = e.target; while (b && b !== pal && !(b.getAttribute && b.getAttribute("data-seg"))) b = b.parentNode;
      if (!b || b === pal) return;
      var ps = S.parseSegments(sim, b.getAttribute("data-seg")); setSegs(segs.concat(ps.segs));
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

  ProtoDemo.srv6usidMount = mountUsid;
  ProtoDemo.protocols["srv6-usid"] = mountUsid;
})(typeof window !== "undefined" ? window : this);

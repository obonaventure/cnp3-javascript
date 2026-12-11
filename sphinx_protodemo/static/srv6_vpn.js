/*
 * BGP/SRv6 VPNs for IPv4 and IPv6 customers (RFC 9252, RFC 8986 behaviours End.DT4, End.DX4, End.DT6 and End.DX6, headend behaviours H.Encaps and H.Encaps.Red of RFC 8986, SRH of RFC 8754).
 *
 * IPv6 customers: the sites may give IPv6 prefixes (2001:db8:1::/48): the SIDs are End.DT6 (fc00:0:N::dd<k>) and End.DX6 (fc00:0:N::ee<j>), the inner header is IPv6 (next header 41).
 * The control plane is the one of vpn.js (VRFs, Route Distinguishers and Route Targets, VPN-IPv4 routes, one iBGP instance per NLRI): the only difference is that the egress PE
 * advertises, instead of an MPLS VPN label, an SRv6 SERVICE SID (the SRv6 L3 Service TLV of the Prefix-SID attribute, RFC 9252):
 *   - End.DT4: one SID per VRF ("decapsulate and look the inner IPv4 destination up in the table of the VRF"), fc00:0:N::d<k>;
 *   - End.DX4: one SID per CE ("decapsulate and send the IPv4 packet to this next hop, without any lookup"), fc00:0:N::e<j>.
 * The provider network is an SRv6 domain (srv6.js): the IGP advertises the locator fc00:0:N::/48 of every router; the P routers only need these routes (no VPN state, no BGP).
 * The ingress PE looks the destination up in the VRF of the CE, finds the egress PE and its service SID and ENCAPSULATES the customer IPv4 packet in an outer IPv6 header:
 *   - H.Encaps: an SRH carries the whole segment list [steering segments..., service SID] and the DA is the first segment;
 *   - H.Encaps.Red (reduced SRH): the first segment is only in the DA, it is not repeated in the SRH (16 bytes saved); if there is a single segment no SRH is written (the DA is the service SID).
 * An optional steering policy per egress PE (traffic engineering) puts End and End.X SIDs of the provider routers before the service SID.
 * (The insertion mode H.Insert of RFC 8754 does not apply: the customer packet is IPv4, it cannot carry an SRH.)
 * Not simulated: link failures, IGP cost changes, the BGP session UI of vpn.js, End.DT46, End.DT2U/DT2M (EVPN), uSID, HMAC, PSP/USP flavours.
 *
 * Depends on routing.js, bgp.js, ibgp.js, frr.js, vpn.js and srv6.js. Tests: tests/srv6_vpn.js.
 */
(function (global) {
  "use strict";
  var ProtoDemo = global.ProtoDemo || (global.ProtoDemo = { protocols: {} });
  var base = ProtoDemo.routing || {}, bgp = ProtoDemo.bgp || {}, I = ProtoDemo.ibgp || {}, V = ProtoDemo.vpn || {}, S = ProtoDemo.srv6 || {};

  var HOP_LIMIT = 64, TTL = 64;
  var DEFAULT_SITES = "CE1: PE1 red 10.1.0.0/24; CE2: PE2 red 10.2.0.0/24; CE3: PE3 red 10.3.0.0/24; CE4: PE1 blue 10.1.0.0/24; CE5: PE3 blue 10.5.0.0/24";
  function esc(s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;"); }

  // ------------------------------------------------------------------ configuration
  function dtSid(n, k) { return "fc00:0:" + n + "::d" + k; }
  function dxSid(n, j) { return "fc00:0:" + n + "::e" + j; }
  function dtSid6(n, k) { return "fc00:0:" + n + "::dd" + k; }
  function dxSid6(n, j) { return "fc00:0:" + n + "::ee" + j; }

  /**
   * vpn: the object of vpn.makeVpn (control plane); o: {mode: "encaps" | "red", sid: "dt4" | "dx4", steer: "PE3=P1>P3 P3; PE2=P3"}
   * Returns {errors, d: {vpn, u (the srv6.js model of the provider network), info (address -> what it is), mode, sidtype, steer: {egress: [segments]}}}
   */
  function makeData(vpn, o) {
    o = o || {};
    var errors = [], links = vpn.net.links.map(function (l) { return l.a + "-" + l.b + ":" + l.cost; }).join(", "), r = S.makeSim({ links: links, positions: "" });
    if (r.errors.length) return { errors: r.errors, d: null };
    var u = r.sim, info = {}, order = vpn.order;
    Object.keys(u.info).forEach(function (a) { info[a] = u.info[a]; });
    var mode = o.mode === "red" ? "red" : "encaps", sidtype = /^dx/.test(o.sid || "") ? "dx" : "dt";
    vpn.pes.forEach(function (pe) {
      var n = u.idx[pe];
      V.vrfsAt(vpn, pe).forEach(function (vn) { info[dtSid6(n, order.indexOf(vn) + 1)] = { router: pe, kind: "dt6", vrf: vn, text: "End.DT6 of " + pe + " (VRF " + vn + ")" }; });
      vpn.sites.filter(function (s) { return s.pe === pe; }).forEach(function (s) { info[dxSid6(n, vpn.sites.indexOf(s) + 1)] = { router: pe, kind: "dx6", site: s.id, vrf: s.vrf, text: "End.DX6 of " + pe + " (CE " + s.id + ")" }; });
      V.vrfsAt(vpn, pe).forEach(function (vn) { info[dtSid(n, order.indexOf(vn) + 1)] = { router: pe, kind: "dt4", vrf: vn, text: "End.DT4 of " + pe + " (VRF " + vn + ")" }; });
      vpn.sites.filter(function (s) { return s.pe === pe; }).forEach(function (s) { info[dxSid(n, vpn.sites.indexOf(s) + 1)] = { router: pe, kind: "dx4", site: s.id, vrf: s.vrf, text: "End.DX4 of " + pe + " (CE " + s.id + ")" }; });
    });
    var steer = {};
    String(o.steer || "").split(/[;\n]+/).forEach(function (item) {
      item = item.trim(); if (!item) return;
      var m = /^([A-Za-z0-9]+)\s*=\s*(.*)$/.exec(item);
      if (!m) { errors.push("Steering: expected 'PE3=P1>P3 P3', got '" + item + "'"); return; }
      if (vpn.pes.indexOf(m[1]) < 0) { errors.push("Steering: " + m[1] + " is not a PE router"); return; }
      var ps = S.parseSegments(u, m[2]);
      if (ps.errors.length) { errors = errors.concat(ps.errors.map(function (e) { return "Steering " + m[1] + ": " + e; })); return; }
      steer[m[1]] = ps.segs;
    });
    if (errors.length) return { errors: errors, d: null };
    return { errors: [], d: { vpn: vpn, u: u, info: info, mode: mode, sidtype: sidtype, steer: steer } };
  }
  /** the service SID that the egress PE advertises for the route (per VRF with End.DT4, per CE with End.DX4) */
  function serviceSid(d, egress, originVrf, site, fam) {
    var n = d.u.idx[egress], six = fam === 6;
    return d.sidtype === "dx" ? (six ? dxSid6 : dxSid)(n, d.vpn.sites.indexOf(site) + 1) : (six ? dtSid6 : dtSid)(n, d.vpn.order.indexOf(originVrf) + 1);
  }
  function nameOf(d, a) {
    var i = d.info[a];
    if (!i) return a;
    return i.kind === "end" ? i.router : i.kind === "endx" ? i.router + ">" + i.to : i.kind === "loop" ? "@" + i.router : /^dt/.test(i.kind) ? i.router + ":" + i.kind.toUpperCase() + "(" + i.vrf + ")" : i.router + ":" + i.kind.toUpperCase() + "(" + i.site + ")";
  }
  /** the SIDs of a router: [{sid, behavior, text}] */
  function sidsOf(d, r) {
    var out = S.localSids(d.u, r).map(function (x) { return { sid: x.sid, behavior: x.behavior, text: x.to ? "send on the adjacency towards " + x.to : "continue with the next segment" }; });
    Object.keys(d.info).sort().forEach(function (a) {
      var i = d.info[a];
      var fam = i.kind && /[46]$/.test(i.kind) ? "IPv" + i.kind.slice(-1) : "";
      if (i.router === r && /^dt[46]$/.test(i.kind)) out.push({ sid: a, behavior: "End." + i.kind.toUpperCase(), text: "decapsulate, look the " + fam + " destination up in the VRF " + i.vrf });
      if (i.router === r && /^dx[46]$/.test(i.kind)) out.push({ sid: a, behavior: "End." + i.kind.toUpperCase(), text: "decapsulate, send the " + fam + " packet to the CE " + i.site });
    });
    return out;
  }

  // ------------------------------------------------------------------ the packet
  function clone(p) { return JSON.parse(JSON.stringify(p)); }
  /**
   * the packet sent by the ingress PE: outer {sa, da, hl}, srh {list (the full list, Segment List[0] = last segment), sl, red} or null, inner {src, dst, ttl}
   * segs: the segment SIDs in the order of visit (the last one is the service SID). With a reduced SRH the first segment is not in the SRH (srh.red).
   */
  function encaps(d, ingress, sids, inner) {
    var list = sids.slice().reverse(), outer = { sa: S.loopOf(d.u.idx[ingress]), da: sids[0], hl: HOP_LIMIT };
    var srh = null;
    if (sids.length > 1) srh = { list: list, sl: list.length - 1, red: d.mode === "red" };
    return { outer: outer, srh: srh, inner: inner };
  }
  /** the bytes of the SRH: 8 + 16 per segment carried (a reduced SRH does not carry the first segment); 0 without SRH */
  function srhSize(p) { return p.srh ? 8 + 16 * (p.srh.list.length - (p.srh.red ? 1 : 0)) : 0; }
  function overhead(p) { return 40 + srhSize(p); }

  // ------------------------------------------------------------------ forwarding
  /**
   * the packet of the CE `ceName` to the IPv4 address addr. Returns {status, why, ingress, egress, entry (route of the VRF), sids, pkt (sent by the ingress PE), branches: [...]}
   * branches: [{status: "delivered" | "dropped", ce, at, why, path (routers), hops, prob}]; hop: {at, in, ops, to, out, kind: "ingress" | "transit" | "end" | "endx" | "dt4" | "dx4" | "drop", ecmp}
   * (in / out: {outer, srh, inner}; before the ingress PE and after the egress PE the packet is the IPv4 packet {inner} only).
   */
  function send(d, ceName, addr) {
    var vpn = d.vpn, s = V.siteOf(vpn, ceName), N = vpn.net.routers.length;
    var res = { status: "dropped", why: "", ce: s.id, addr: addr, ingress: s.pe, egress: null, entry: null, sids: [], pkt: null, branches: [], delivered: 0, ces: [] };
    var fam = V.family(addr), pfx = s.prefixes.filter(function (p) { return V.family(p) === fam; })[0] || s.prefixes[0], FAM = "IPv" + fam, LIM = fam === 6 ? "hop limit" : "TTL";
    var inner0 = { src: V.sampleAddr(pfx), dst: addr, ttl: TTL, v: fam };
    var tab = V.vrfTable(vpn, s.pe, s.vrf), e = V.lookup(tab, addr);
    function dropAll(why, at) { res.why = why; res.branches.push({ status: "dropped", at: at || s.pe, why: why, path: [s.pe], hops: [{ at: s.pe, in: { inner: inner0 }, ops: ["DROP: " + why], to: null, out: null, kind: "drop" }], prob: 1 }); return res; }
    if (!e) return dropAll("no route to " + addr + " in the VRF " + s.vrf + " of " + s.pe + " (the traffic of a VPN stays inside its VPN)");
    res.entry = e;
    if (e.kind !== "BGP") {
      res.status = "delivered"; res.delivered = 1; res.egress = s.pe; res.ces = [e.ce]; res.cids = [e.cid];
      res.branches.push({ status: "delivered", ce: e.ce, cid: e.cid, at: s.pe, path: [s.pe], prob: 1, hops: [{ at: s.pe, in: { inner: inner0 }, ops: ["the VRF " + s.vrf + " matches " + e.prefix + ": " + (e.kind === "CE" ? "the site " + e.ce + " is attached to this PE" : "route leaked from another VRF of this PE") + ": the packet is not encapsulated"], to: null, out: { inner: inner0 }, kind: "local" }] });
      return res;
    }
    var eg = e.egress, n = vpn.nlris.filter(function (x) { return x.key === e.nlri; })[0], og = V.originAt(n, eg);
    res.egress = eg;
    var service = serviceSid(d, eg, og.vrf, og.site, fam), waypoints = d.steer[eg] || [];
    var sids = waypoints.map(function (sg) { return S.sidOf(d.u, sg); }).concat([service]); res.sids = sids;
    var inner1 = clone(inner0); inner1.ttl--;
    var pkt0 = encaps(d, s.pe, sids, inner1); res.pkt = pkt0;
    var limit = 4 * N + 4 * sids.length + 8;
    function done(b) { res.branches.push(b); }
    function fail(at, why, ops, inPkt, hops, path, prob) {
      ops.push("DROP: " + why);
      done({ status: "dropped", at: at, why: why, path: path, hops: hops.concat([{ at: at, in: inPkt, ops: ops, to: null, out: null, kind: "drop" }]), prob: prob });
    }
    function transit(at, pkt, hops, path, prob, ops, inPkt, kind) {
      var inf = d.info[pkt.outer.da], nexts = d.u.t[at].nexts[inf.router] || [];
      if (!nexts.length) { fail(at, "no route to " + pkt.outer.da + " (towards " + inf.router + ")", ops, inPkt, hops, path, prob); return; }
      if (kind === "transit") {
        pkt = clone(pkt); pkt.outer.hl--;
        ops.push("DA " + pkt.outer.da + " is not an address of " + at + ": transit router, the SRH (if any) is ignored; hop limit " + (pkt.outer.hl + 1) + " → " + pkt.outer.hl);
        if (pkt.outer.hl <= 0) { fail(at, "hop limit exceeded", ops, inPkt, hops, path, prob); return; }
      }
      ops.push("IPv6 FIB: " + pkt.outer.da + " matches the locator " + S.locatorOf(d.u.idx[inf.router]) + "/48 advertised by " + inf.router + ": shortest path");
      nexts.forEach(function (nh) {
        var o2 = ops.slice(); if (nexts.length > 1) o2.push("ECMP: " + nexts.length + " equal-cost next hops towards " + inf.router + " (" + nexts.join(", ") + ")");
        visit(nh, pkt, hops.concat([{ at: at, in: inPkt, ops: o2, to: nh, out: clone(pkt), kind: kind, ecmp: [nexts.indexOf(nh) + 1, nexts.length] }]), path.concat([nh]), prob / nexts.length, false);
      });
    }
    function visit(at, pkt, hops, path, prob, origin) {
      var ops = [], inPkt = origin ? { inner: inner0 } : clone(pkt);
      if (origin) {
        ops.push("the VRF " + s.vrf + " of " + at + " matches " + e.prefix + " (VPN-IPv4 route " + e.nlri + "): egress PE " + eg + ", service SID " + service + " (" + (d.sidtype === "dx" ? "End.DX" + fam + " of the CE " + og.site.ce : "End.DT" + fam + " of the VRF " + og.vrf) + ")");
        ops.push((d.mode === "red" ? "H.Encaps.Red" : "H.Encaps") + ": " + FAM + " " + LIM + " " + inner0.ttl + " → " + inner1.ttl + ", outer IPv6 header (next header " + (fam === 6 ? "41" : "4") + ") " + (pkt.srh ? "with an SRH of " + (pkt.srh.list.length - (pkt.srh.red ? 1 : 0)) + " segment" + (pkt.srh.list.length - (pkt.srh.red ? 1 : 0) > 1 ? "s" : "") + (pkt.srh.red ? " (reduced: the first segment " + sids[0] + " is only in the DA)" : "") + ", SL = " + pkt.srh.sl : "and no SRH (a single segment: the DA is the service SID)") + "; DA = " + pkt.outer.da + "; " + overhead(pkt) + " bytes added");
        ops.push("the DA is not a local SID: IPv6 forwarding");
        return transit(at, pkt, hops, path, prob, ops, inPkt, "ingress");
      }
      if (hops.length > limit) { done({ status: "dropped", at: at, why: "the packet travels for too long (a loop)", path: path, hops: hops, prob: prob }); return; }
      for (var guard = 0; guard < 50; guard++) {
        var inf = d.info[pkt.outer.da];
        if (!inf) { fail(at, "no route to " + pkt.outer.da, ops, inPkt, hops, path, prob); return; }
        if (inf.router !== at) return transit(at, pkt, hops, path, prob, ops, inPkt, "transit");
        var srh = pkt.srh;
        if (inf.kind === "end" || inf.kind === "endx") {
          if (!srh || srh.sl === 0) { fail(at, "DA " + pkt.outer.da + " is " + inf.text + " but Segments Left = 0: nothing to process (the last segment must be a decapsulating SID such as End.DT" + fam + ")", ops, inPkt, hops, path, prob); return; }
          var old = pkt.outer.da;
          pkt = clone(pkt); pkt.srh.sl--; pkt.outer.da = pkt.srh.list[pkt.srh.sl]; pkt.outer.hl--;
          ops.push("DA " + old + " is a local SID: " + inf.text);
          ops.push("SL := " + (pkt.srh.sl + 1) + " - 1 = " + pkt.srh.sl + ", DA := Segment List[" + pkt.srh.sl + "] = " + pkt.outer.da + " (" + nameOf(d, pkt.outer.da) + "), hop limit " + (pkt.outer.hl + 1) + " → " + pkt.outer.hl);
          if (pkt.outer.hl <= 0) { fail(at, "hop limit exceeded", ops, inPkt, hops, path, prob); return; }
          if (inf.kind === "endx") {
            ops.push("End.X: send the packet on the adjacency " + at + "→" + inf.to + " (no FIB lookup)");
            visit(inf.to, pkt, hops.concat([{ at: at, in: inPkt, ops: ops, to: inf.to, out: clone(pkt), kind: "endx" }]), path.concat([inf.to]), prob, false);
            return;
          }
          var ni = d.info[pkt.outer.da];
          if (ni && ni.router === at) { ops.push("the new DA is also local to " + at + ": the processing continues here"); continue; }
          return transit(at, pkt, hops, path, prob, ops, inPkt, "end");
        }
        if (inf.kind === "loop") { fail(at, "DA " + pkt.outer.da + " is the address of " + at + ", not a SID that decapsulates the VPN packet", ops, inPkt, hops, path, prob); return; }
        // End.DT4 / End.DX4
        var beh = "End." + inf.kind.toUpperCase();
        if (+inf.kind.slice(-1) !== pkt.inner.v) { fail(at, beh + " cannot process an " + FAM + " packet (it expects " + "IPv" + inf.kind.slice(-1) + ")", ops, inPkt, hops, path, prob); return; }
        if (srh && srh.sl > 0) { fail(at, beh + " with Segments Left = " + srh.sl + " > 0: the SID must be the last segment", ops, inPkt, hops, path, prob); return; }
        ops.push("DA " + pkt.outer.da + " is a local SID: " + inf.text + (srh ? "; SL = 0" : "; no SRH"));
        var ip = clone(pkt.inner); ip.ttl--;
        ops.push(beh + ": the outer IPv6 header" + (srh ? " and its SRH are" : " is") + " removed, " + FAM + " " + LIM + " " + pkt.inner.ttl + " → " + ip.ttl);
        if (ip.ttl <= 0) { fail(at, FAM + " " + LIM + " exceeded", ops, inPkt, hops, path, prob); return; }
        var ce, cid, vrfTab;
        if (/^dt/.test(inf.kind)) {
          vrfTab = V.vrfTable(vpn, at, inf.vrf); var e2 = V.lookup(vrfTab, ip.dst);
          if (!e2 || e2.kind !== "CE") { fail(at, "the VRF " + inf.vrf + " of " + at + " has no route to " + ip.dst + (e2 ? " through a CE" : "") + " (the CE stopped advertising it)", ops, inPkt, hops, path, prob); return; }
          ce = e2.ce; cid = e2.cid; ops.push("lookup of " + ip.dst + " in the VRF " + inf.vrf + ": " + e2.prefix + " via the CE " + ce);
        } else {
          cid = inf.site; ce = vpn.sites.filter(function (x) { return x.id === cid; })[0].ce;
          if (!vpn.on[cid]) { fail(at, "the CE " + ce + " does not advertise its prefixes any more (End.DX" + fam + " has no lookup: the SID is still installed, but its next hop is gone)", ops, inPkt, hops, path, prob); return; }
          ops.push("no " + FAM + " lookup: the packet is sent to the CE " + ce + " (next hop of the SID)");
        }
        ops.push("the " + FAM + " packet is delivered to " + ce);
        done({ status: "delivered", ce: ce, cid: cid, at: at, path: path, hops: hops.concat([{ at: at, in: inPkt, ops: ops, to: null, out: { inner: ip }, kind: inf.kind, ce: ce }]), prob: prob });
        return;
      }
    }
    visit(s.pe, pkt0, [], [s.pe], 1, true);
    var del = 0, ces = [];
    res.branches.forEach(function (b) { if (b.status === "delivered") { del += b.prob; if (ces.indexOf(b.ce) < 0) ces.push(b.ce); } });
    res.delivered = del; res.status = del > 1 - 1e-9 ? "delivered" : del > 0 ? "partial" : "dropped"; res.ces = ces;
    if (res.status !== "delivered") res.why = (res.branches.filter(function (b) { return b.status === "dropped"; })[0] || {}).why || "";
    return res;
  }

  ProtoDemo.srv6vpn = {
    HOP_LIMIT: HOP_LIMIT, TTL: TTL, DEFAULT_SITES: DEFAULT_SITES, dtSid: dtSid, dxSid: dxSid, dtSid6: dtSid6, dxSid6: dxSid6,
    makeData: makeData, serviceSid: serviceSid, nameOf: nameOf, sidsOf: sidsOf, encaps: encaps, srhSize: srhSize, overhead: overhead, send: send
  };

  // ------------------------------------------------------------------ the page
  var CSS = [
    ".sv-box{border:1px solid rgba(128,128,128,.45);border-radius:8px;padding:.3em .7em;margin:.5em 0;font-size:.9em}",
    ".vp-link.sv-used .rt-vis{stroke:#1f6feb;stroke-width:7}.vp-acc.sv-used{stroke-dasharray:none;stroke-width:5;opacity:1}.vp-node.sv-end .rt-circ{stroke:#1f6feb;stroke-width:8}.vp-node.sv-src .rt-circ{stroke:#1a8f3c;stroke-width:8}.vp-node.sv-drop .rt-circ{stroke:var(--rt-news);stroke-width:8;stroke-dasharray:5 4}",
    ".sv-chip rect{fill:#1f6feb;stroke:Canvas;stroke-width:1}.sv-chip text{fill:#fff!important;font-size:10px;font-weight:700;font-family:ui-monospace,Menlo,Consolas,monospace}",
    ".sv-a{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:.92em}.sv-hit td{background:rgba(31,111,235,.18)}.sv-drop-t{color:var(--rt-news);font-weight:700}.sv-ok{color:var(--rt-up);font-weight:700}.sv-act{font-weight:700;background:rgba(31,111,235,.2)}",
    ".sv-t{border-collapse:collapse;font-size:.85em;margin:.2em 0;width:100%}.sv-t th,.sv-t td{border:1px solid rgba(128,128,128,.35);padding:.1em .45em;text-align:left;vertical-align:top}.sv-t td:nth-child(3){min-width:240px;width:34%}",
    ".sv-pk{font-size:.82em;line-height:1.35}.sv-pk .sv-l{display:block;word-break:break-all}.sv-pk small{opacity:.75}",
    ".sv-chipb{display:inline-block;margin:.1em .2em;padding:.05em .6em;border:1px solid rgba(128,128,128,.6);border-radius:12px;background:transparent;font:inherit;cursor:pointer}.sv-m td[data-ce],.sv-m td[data-p]{cursor:pointer;text-align:center}.sv-m td.sv-selc{outline:2px solid currentColor;outline-offset:-2px}",
    ".sv-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(330px,1fr));gap:.5em}.sv-card{border:1px solid rgba(128,128,128,.45);border-radius:8px;padding:.2em .6em}"
  ].join("\n");
  function injectCss() {
    if (V.injectCss) V.injectCss();
    if (typeof document === "undefined" || document.getElementById("sv-css")) return;
    var st = document.createElement("style"); st.id = "sv-css"; st.textContent = CSS; document.head.appendChild(st);
  }
  var FIELDS = V.FIELDS ? V.FIELDS.filter(function (f) { return f.key !== "srgb"; }) : [];
  var EXTRA = [
    { key: "mode", label: "Headend behaviour of the ingress PE", attr: "mode", def: "encaps", select: [["encaps", "H.Encaps: the SRH carries every segment"], ["red", "H.Encaps.Red: reduced SRH (the first segment is only in the DA)"]] },
    { key: "sid", label: "Service SID advertised by the egress PE (RFC 9252)", attr: "sid", def: "dt4", select: [["dt4", "End.DT4 / End.DT6: one SID per VRF (lookup in the VRF)"], ["dx4", "End.DX4 / End.DX6: one SID per CE (no lookup)"]] },
    { key: "steer", label: "Steering (optional, traffic engineering): PE3=P1>P3 P3; PE2=P3 (segments inserted before the service SID for the traffic towards that egress PE)", attr: "steer", def: "", text: 1, wide: 1 },
    { key: "src", label: "Source CE", attr: "src", def: "" },
    { key: "dst", label: "Destination address (IPv4 or IPv6)", attr: "dst", def: "" }
  ];

  function mountSV(el, opts) {
    if (!base.parseTopology || !bgp.decide || !I.makeSim || !V.makeVpn || !S.makeSim) { el.textContent = "The SRv6 VPN demo needs routing.js, bgp.js, ibgp.js, frr.js, vpn.js and srv6.js (load them before srv6_vpn.js)."; return; }
    injectCss();
    opts = opts || {};
    var vals = {}, inputs = {}, ALL = FIELDS.concat(EXTRA);
    ALL.forEach(function (f) { var v = opts[f.key]; if (v === undefined) { var a = el.getAttribute("data-" + f.attr); if (a !== null) v = a; } vals[f.key] = v === undefined ? f.def : v; });
    if (vals.positions === null) vals.positions = vals.links === V.DEFAULT_LINKS ? V.DEFAULT_POSITIONS : "";
    el.innerHTML = ""; el.classList.add("rt");
    var controls = document.createElement("div"); controls.className = "rt-controls";
    ALL.forEach(function (f) {
      if (f.key === "src" || f.key === "dst") { inputs[f.key] = { value: vals[f.key] || "" }; return; }
      var lab = document.createElement("label"); lab.textContent = f.label; if (f.wide) lab.className = "rt-wide";
      var inp;
      if (f.select) { inp = document.createElement("select"); f.select.forEach(function (o) { var op = document.createElement("option"); op.value = o[0]; op.textContent = o[1]; inp.appendChild(op); }); }
      else inp = document.createElement("input"), inp.type = "text";
      inp.value = vals[f.key] === null ? "" : vals[f.key];
      if (f.select && inp.value !== String(vals[f.key])) inp.value = f.def;
      lab.appendChild(inp); controls.appendChild(lab); inputs[f.key] = inp; inp.addEventListener("change", reset);
    });
    var det = document.createElement("details"), sum = document.createElement("summary"); sum.textContent = "Network configuration (can be edited)"; det.appendChild(sum); det.appendChild(controls);
    var hint = document.createElement("div"); hint.className = "rt-small";
    hint.innerHTML = "<b>BGP/SRv6 VPN</b> (RFC 9252, RFC 8986). Same control plane as the MPLS VPN (VRFs, RD, Route Targets, VPN-IPv4 routes over iBGP), but the egress PE advertises an <b>SRv6 service SID</b> (<b>End.DT4</b> per VRF or <b>End.DX4</b> per CE) instead of a VPN label, and the provider routers only route <b>locators</b> (fc00:0:N::/48). " +
      "The ingress PE <b>encapsulates</b> the customer packet (H.Encaps with a full SRH, or H.Encaps.Red with a reduced SRH); the optional <b>steering</b> adds End / End.X segments before the service SID. Choose a <b>source CE</b> and a <b>destination address</b> (click a cell of the table, or a router…), <b>click a CE</b> to make it stop or start advertising.";
    var err = document.createElement("div"); err.className = "rt-err";
    var ctl = document.createElement("div"); ctl.className = "sv-box";
    var srcLab = document.createElement("label"); srcLab.textContent = "Source CE: "; var srcSel = document.createElement("select"); srcLab.appendChild(srcSel);
    var dstLab = document.createElement("label"); dstLab.textContent = "  sends a packet to the address "; var dstIn = document.createElement("input"); dstIn.type = "text"; dstIn.size = 14; dstIn.className = "sv-dst"; dstIn.setAttribute("aria-label", "Destination address"); dstLab.appendChild(dstIn);
    var chips = document.createElement("div");
    ctl.appendChild(srcLab); ctl.appendChild(dstLab); ctl.appendChild(chips);
    var netDiv = document.createElement("div"), status = document.createElement("div"), mxDiv = document.createElement("div"), res = document.createElement("div"), tabDiv = document.createElement("div");
    status.className = "rt-status";
    [det, hint, err, ctl, netDiv, status, res, mxDiv, tabDiv].forEach(function (x) { el.appendChild(x); });

    var vpn = null, d = null, cep = null, src = null, result = null;
    function ad(a) { return "<span class='sv-a'>" + esc(a) + "</span>"; }
    function reset() {
      var o = {}; Object.keys(inputs).forEach(function (k) { o[k] = inputs[k].value; });
      var n = base.parseTopology(o.links, ""), errs = n.errors.slice(), given = {}, provTxt = [];
      String(o.positions || "").split(/;+/).forEach(function (it) {
        it = it.trim(); if (!it) return;
        var m = /^([A-Za-z][A-Za-z0-9_-]*)\s*:\s*(\d+)\s*,\s*(\d+)$/.exec(it);
        if (!m) { errs.push("Positions: expected 'PE1:x,y', got '" + it + "'"); return; }
        if (n.routers.indexOf(m[1]) >= 0) provTxt.push(it); else given[m[1]] = { x: +m[2], y: +m[3] };
      });
      var cfg = null;
      if (!errs.length) {
        n = base.parseTopology(o.links, provTxt.join(";"));
        var pe = V.parseList(o.pe, n.routers, "PE"), rr = V.parseList(o.rr, n.routers, "RR"), vr = V.parseVrfs(o.vrfs), st = { sites: [], errors: [] }, ss = { sessions: [], errors: [] };
        if (!pe.list.length && !pe.errors.length) pe.errors.push("PE: give at least one PE router");
        rr.list.forEach(function (x) { if (pe.list.indexOf(x) >= 0) errs.push("RR: " + x + " is a PE (a route reflector with VRFs is not supported)"); });
        if (!vr.errors.length && !pe.errors.length) st = V.parseSites(o.sites, vr.vrfs, pe.list);
        if (!errs.length && !pe.errors.length && !rr.errors.length) ss = V.buildSessions(o.sessions, pe.list, rr.list);
        errs = errs.concat(pe.errors, rr.errors, vr.errors, st.errors, ss.errors);
        cfg = { pes: pe.list, rrs: rr.list, vrfs: vr.vrfs, order: vr.order, sites: st.sites, sessions: ss.sessions, srgb: {} };
      }
      if (errs.length) { err.textContent = errs.join("\n"); return; }
      var v = V.makeVpn(n, cfg);
      if (v.errors.length) { err.textContent = v.errors.join("\n"); return; }
      v.sites.forEach(function (s) { V.originate(v, s.id, true); });   // every CE advertises its prefixes
      var r = makeData(v, { mode: o.mode, sid: o.sid, steer: o.steer });
      if (r.errors.length) { err.textContent = r.errors.join("\n"); return; }
      err.textContent = ""; vpn = v; d = r.d; cep = V.cePositions(n, cfg.sites, given);
      srcSel.innerHTML = vpn.sites.map(function (s) { return "<option>" + esc(s.id) + "</option>"; }).join("");
      var ces = vpn.sites.map(function (s) { return s.id; });
      src = ces.indexOf(inputs.src.value) >= 0 ? inputs.src.value : ces[0]; inputs.src.value = src; srcSel.value = src;
      var pf = []; vpn.sites.forEach(function (s) { s.prefixes.forEach(function (p) { if (pf.indexOf(p) < 0) pf.push(p); }); });
      if (!inputs.dst.value || !V.validAddr(inputs.dst.value)) { var other = vpn.sites.filter(function (s) { return s.ce !== V.siteOf(vpn, src).ce; })[0]; inputs.dst.value = V.sampleAddr((other || vpn.sites[0]).prefixes[0]); }
      dstIn.value = inputs.dst.value;
      chips.innerHTML = pf.sort().map(function (p) { return "<button type='button' class='sv-chipb' data-addr='" + esc(V.sampleAddr(p)) + "'>" + esc(V.sampleAddr(p)) + "</button>"; }).join("");
      netDiv.innerHTML = V.svgOf(vpn, cep);
      netDiv.classList.add("vp-hide");
      refresh();
    }
    function pktHtml(p) {
      if (!p) return "";
      var h = ["<div class='sv-pk'>"];
      if (p.outer) {
        h.push("<span class='sv-l'>IPv6 " + ad(p.outer.sa) + " → DA <b class='sv-a'>" + esc(p.outer.da) + "</b> <small>(" + esc(nameOf(d, p.outer.da)) + ")</small>, HL " + p.outer.hl + "</span>");
        if (p.srh) {
          var n = p.srh.list.length;
          h.push("<span class='sv-l'>SRH (" + srhSize(p) + " B" + (p.srh.red ? ", reduced" : "") + "): <b>SL = " + p.srh.sl + "</b>, Last Entry = " + (n - 1 - (p.srh.red ? 1 : 0)) + "</span>");
          for (var i = n - 1; i >= 0; i--) {
            if (p.srh.red && i === n - 1) { h.push("<span class='sv-l'>&nbsp;[" + i + "] <small>not carried: it is the first segment, in the DA</small>" + (i === p.srh.sl ? " ◀ active" : "") + "</span>"); continue; }
            h.push("<span class='sv-l " + (i === p.srh.sl ? "sv-act" : "") + "'>&nbsp;[" + i + "] " + ad(p.srh.list[i]) + " <small>" + esc(nameOf(d, p.srh.list[i])) + "</small>" + (i === p.srh.sl ? " ◀ active" : "") + "</span>");
          }
        } else h.push("<span class='sv-l'><small>no SRH</small></span>");
      }
      h.push("<span class='sv-l'>IPv" + p.inner.v + " " + ad(p.inner.src) + " → " + ad(p.inner.dst) + ", " + (p.inner.v === 6 ? "HL " : "TTL ") + p.inner.ttl + "</span></div>");
      return h.join("");
    }
    function resultHtml() {
      var r = result, h = [];
      h.push("<div class='sv-box sv-sum'><b>" + esc(r.ce) + "</b> → " + ad(r.addr) + ": " + (r.status === "delivered" ? "<span class='sv-ok'>delivered to " + r.ces.map(esc).join(", ") + "</span>" : r.status === "partial" ? "<span class='sv-drop-t'>" + Math.round(100 * r.delivered) + " % delivered</span>" : "<span class='sv-drop-t'>dropped</span>: " + esc(r.why)) + ". ");
      if (r.pkt) h.push("Ingress PE <b>" + esc(r.ingress) + "</b>, egress PE <b>" + esc(r.egress) + "</b>, " + (d.mode === "red" ? "H.Encaps.Red" : "H.Encaps") + ", segment list <span class='sv-a'>" + r.sids.map(function (a) { return esc(nameOf(d, a)); }).join(" ") + "</span>: <b>" + overhead(r.pkt) + " bytes</b> of headers (40 outer IPv6 + " + srhSize(r.pkt) + " SRH). " + (r.branches.length > 1 ? r.branches.length + " paths (ECMP)." : ""));
      h.push("</div>");
      r.branches.forEach(function (b, i) {
        h.push("<details class='sv-box' open><summary><b>Path " + (i + 1) + "</b>" + (r.branches.length > 1 ? " (" + Math.round(100 * b.prob) + " % of the flows)" : "") + ": " + esc(r.ce) + " → " + b.path.map(esc).join(" → ") + (b.status === "delivered" ? " → " + esc(b.ce) + ": <span class='sv-ok'>delivered</span>" : ": <span class='sv-drop-t'>dropped at " + esc(b.at) + ": " + esc(b.why) + "</span>") + "</summary>");
        h.push("<table class='sv-t'><tr><th>router</th><th>packet received</th><th>operation</th><th>packet sent</th><th>next hop</th></tr>");
        b.hops.forEach(function (x) {
          h.push("<tr><td><b>" + esc(x.at) + "</b></td><td>" + pktHtml(x.in) + "</td><td>" + x.ops.map(function (t) { return /^DROP/.test(t) ? "<span class='sv-drop-t'>" + esc(t) + "</span>" : esc(t); }).join("<br>") + "</td><td>" + (x.out ? pktHtml(x.out) : "") + "</td><td>" + (x.to ? esc(x.to) : x.ce ? "CE " + esc(x.ce) : "") + "</td></tr>");
        });
        h.push("</table></details>");
      });
      return h.join("");
    }
    function matrixHtml() {
      var pf = []; vpn.sites.forEach(function (s) { s.prefixes.forEach(function (p) { if (pf.indexOf(p) < 0) pf.push(p); }); }); pf.sort();
      var o = ["<div class='rt-small'><b>Reachability</b>: a packet from each site to the first address of each prefix (click a cell)</div><table class='sv-t sv-m' style='width:auto'><tr><th>from \\ to</th>" + pf.map(function (p) { return "<th>" + esc(p) + "</th>"; }).join("") + "</tr>"];
      vpn.sites.forEach(function (s) {
        o.push("<tr><th>" + esc(s.id) + " <span class='rt-small'>(" + esc(s.vrf) + ")</span></th>" + pf.map(function (p) {
          var t = send(d, s.id, V.sampleAddr(p)), sel = s.id === src && V.sampleAddr(p) === dstIn.value;
          return "<td data-ce='" + esc(s.id) + "' data-p='" + esc(V.sampleAddr(p)) + "' tabindex='0' class='" + (sel ? "sv-selc" : "") + "'>" + (t.status === "delivered" ? "<span class='sv-ok'>✓ " + t.ces.map(esc).join(",") + "</span>" : t.status === "partial" ? "<span class='sv-drop-t'>~</span>" : "<span class='sv-drop-t'>✗</span>") + "</td>";
        }).join("") + "</tr>");
      });
      return o.join("") + "</table>";
    }
    function tablesHtml() {
      var used = {};
      if (result) result.branches.forEach(function (b) { b.hops.forEach(function (x) { if (x.in && x.in.outer) used[x.at + "/" + x.in.outer.da] = true; if (x.out && x.out.outer) used[x.at + "/" + x.out.outer.da] = true; }); });
      var h = ["<details class='sv-box'><summary><b>SIDs and VRFs</b> of the routers (the SIDs used by the packet are highlighted)</summary><div class='sv-cards'>"];
      vpn.net.routers.forEach(function (r) {
        var isPE = vpn.pes.indexOf(r) >= 0;
        h.push("<div class='sv-card'><b>" + esc(r) + "</b> <span class='rt-small'>" + (isPE ? "PE" : vpn.rrs.indexOf(r) >= 0 ? "route reflector" : "P router: no BGP, no VPN state") + ", locator " + esc(S.locatorOf(d.u.idx[r])) + "/48</span><table class='sv-t'><tr><th>SID</th><th>behaviour</th><th>action</th></tr>");
        sidsOf(d, r).forEach(function (row) { h.push("<tr class='" + (used[r + "/" + row.sid] ? "sv-hit" : "") + "'><td>" + ad(row.sid) + "</td><td>" + esc(row.behavior) + "</td><td>" + esc(row.text) + "</td></tr>"); });
        h.push("</table>");
        if (isPE) V.vrfsAt(vpn, r).forEach(function (vn) {
          var tab = V.vrfTable(vpn, r, vn);
          h.push("<div class='rt-small'><b>VRF " + esc(vn) + "</b> (RD " + esc(vpn.vrfs[vn].rd) + ")</div><table class='sv-t'><tr><th>prefix</th><th>via</th><th>service SID (RFC 9252)</th></tr>");
          tab.forEach(function (e) {
            var sid = "–";
            if (e.kind === "BGP") { var nl = vpn.nlris.filter(function (x) { return x.key === e.nlri; })[0], og = V.originAt(nl, e.egress); sid = ad(serviceSid(d, e.egress, og.vrf, og.site)); }
            h.push("<tr><td>" + esc(e.prefix) + "</td><td>" + (e.kind === "CE" ? "CE " + esc(e.ce) : e.kind === "local VRF" ? "leaked: CE " + esc(e.ce) : "PE " + esc(e.egress)) + "</td><td>" + sid + "</td></tr>");
          });
          if (!tab.length) h.push("<tr><td colspan='3'>empty</td></tr>");
          h.push("</table>");
        });
        h.push("</div>");
      });
      return h.join("") + "</div></details>";
    }
    function draw() {
      var svg = netDiv.querySelector("svg"); if (!svg) return;
      Array.prototype.forEach.call(svg.querySelectorAll(".sv-used"), function (g) { g.classList.remove("sv-used"); });
      Array.prototype.forEach.call(svg.querySelectorAll(".vp-node"), function (g) { g.classList.remove("sv-end", "sv-src", "sv-drop"); });
      var old = svg.querySelector(".sv-chips"); if (old) old.parentNode.removeChild(old);
      Array.prototype.forEach.call(svg.querySelectorAll(".vp-ce"), function (g) { var nm = g.getAttribute("data-ce"); g.classList.toggle("vp-on", vpn.sites.some(function (x) { return x.ce === nm && vpn.on[x.id]; })); });
      function cls(sel, c) { var g = svg.querySelector(sel); if (g) g.classList.add(c); }
      var seen = {}, order = [];
      cls('.vp-acc[data-acc="' + result.ce + '"]', "sv-used");   // result.ce = id of the attachment of the source
      result.branches.forEach(function (b) {
        b.hops.forEach(function (h) {
          if (!h.to) return;
          cls('.vp-link[data-e="' + (h.at < h.to ? h.at + "-" + h.to : h.to + "-" + h.at) + '"]', "sv-used");
          var k = h.at + ">" + h.to; if (!seen[k] && h.out && h.out.outer) { seen[k] = h; order.push(k); }
        });
        if (b.status === "delivered") { cls('.vp-acc[data-acc="' + b.cid + '"]', "sv-used"); cls('.vp-node[data-r="' + b.at + '"]', "sv-end"); } else cls('.vp-node[data-r="' + b.at + '"]', "sv-drop");
      });
      cls('.vp-node[data-r="' + result.ingress + '"]', "sv-src");
      var o = ['<g class="sv-chips" style="pointer-events:none">'];
      order.forEach(function (k) {
        var h = seen[k], p = vpn.net.pos[h.at], q = vpn.net.pos[h.to], dx = q.x - p.x, dy = q.y - p.y, len = Math.sqrt(dx * dx + dy * dy) || 1, nx = -dy / len, ny = dx / len;
        var tx = "DA " + nameOf(d, h.out.outer.da) + (h.out.srh ? " SL=" + h.out.srh.sl : ""), w = tx.length * 6 + 10, cx = p.x + dx * 0.5 + nx * 17, cy = p.y + dy * 0.5 + ny * 17;
        o.push('<g class="sv-chip" transform="translate(' + cx + "," + cy + ')"><rect x="' + (-w / 2) + '" y="-9" width="' + w + '" height="15" rx="4"/><text x="0" y="2" text-anchor="middle">' + esc(tx) + "</text></g>");
      });
      o.push("</g>");
      svg.insertAdjacentHTML("beforeend", o.join(""));
    }
    function refresh() {
      var addr = dstIn.value.trim();
      if (!V.validAddr(addr)) { res.innerHTML = "<div class='rt-err'>Enter an IPv4 address such as 10.2.0.1 or an IPv6 address such as 2001:db8:2::1.</div>"; return; }
      result = send(d, src, addr);
      res.innerHTML = resultHtml(); mxDiv.innerHTML = matrixHtml(); tabDiv.innerHTML = tablesHtml();
      var on = vpn.sites.filter(function (s) { return vpn.on[s.id]; }).map(function (s) { return s.id; });
      status.textContent = "Sites advertising their prefixes: " + (on.length ? on.join(", ") : "none") + " (click a CE to withdraw or announce).";
      draw();
    }
    srcSel.addEventListener("change", function () { src = srcSel.value; inputs.src.value = src; refresh(); });
    dstIn.addEventListener("change", function () { inputs.dst.value = dstIn.value.trim(); refresh(); });
    chips.addEventListener("click", function (e) { var b = e.target.getAttribute && e.target.getAttribute("data-addr"); if (b) { dstIn.value = b; inputs.dst.value = b; refresh(); } });
    mxDiv.addEventListener("click", function (e) {
      var td = e.target; while (td && td !== mxDiv && !(td.getAttribute && td.getAttribute("data-p"))) td = td.parentNode;
      if (!td || td === mxDiv) return;
      src = td.getAttribute("data-ce"); srcSel.value = src; inputs.src.value = src; dstIn.value = td.getAttribute("data-p"); inputs.dst.value = dstIn.value; refresh();
    });
    netDiv.addEventListener("click", function (e) {
      var g = e.target; while (g && g !== netDiv && !(g.getAttribute && (g.getAttribute("data-ce") || g.getAttribute("data-att")))) g = g.parentNode;
      if (!g || g === netDiv) return;
      var att = g.getAttribute("data-att"), ce = g.getAttribute("data-ce");
      if (att) V.originate(vpn, att, !vpn.on[att]);
      else { var all = vpn.sites.filter(function (x) { return x.ce === ce; }), on = !all.some(function (x) { return vpn.on[x.id]; }); all.forEach(function (x) { V.originate(vpn, x.id, on); }); }
      refresh();
    });
    reset();
  }

  ProtoDemo.srv6vpnMount = mountSV;
  ProtoDemo.protocols["srv6-vpn"] = mountSV;
})(typeof window !== "undefined" ? window : this);

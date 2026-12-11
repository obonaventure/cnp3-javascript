/*
 * EVPN over SRv6 (RFC 9252, RFC 8986 behaviours End.DT2U and End.DT2M; control plane RFC 7432 as in evpn.js).
 *
 * The control plane is the one of evpn.js (EVIs = MAC-VRFs, Type 3 Inclusive Multicast routes, Type 2 MAC/IP routes, MAC mobility, one iBGP instance per route). The MPLS labels are replaced by SRv6 SIDs
 * advertised by the egress PE in the routes (SRv6 L2 Service TLV of the Prefix-SID attribute, RFC 9252 section 6):
 *   - End.DT2U (fc00:0:N::c<k>, one per EVI) in the Type 2 routes: "decapsulate the Ethernet frame and look its destination MAC up in the bridge table of the EVI" (unicast);
 *   - End.DT2M (fc00:0:N::b<k>, one per EVI) in the Type 3 routes: "decapsulate and flood the frame on all the local ports of the EVI" (broadcast, unknown unicast, multicast: ingress replication).
 * The ingress PE encapsulates the Ethernet frame in an outer IPv6 header (next header 143), with H.Encaps (full SRH) or H.Encaps.Red (reduced SRH); one segment = no SRH.
 * One copy per remote PE for a flooded frame (ingress replication). The optional steering inserts End / End.X SIDs before the service SID. The P routers only route locators.
 * Not simulated: ESI multihoming, split horizon, End.DT2UT, DF election, link failures, ARP suppression, uSID.
 *
 * Depends on routing.js, bgp.js, ibgp.js, frr.js, vpn.js, evpn.js, srv6.js and srv6_vpn.js (encapsulation helpers). Tests: tests/srv6_evpn.js.
 */
(function (global) {
  "use strict";
  var ProtoDemo = global.ProtoDemo || (global.ProtoDemo = { protocols: {} });
  var base = ProtoDemo.routing || {}, bgp = ProtoDemo.bgp || {}, I = ProtoDemo.ibgp || {}, V = ProtoDemo.vpn || {}, E = ProtoDemo.evpn || {}, S = ProtoDemo.srv6 || {}, W = ProtoDemo.srv6vpn || {};
  var BCAST = "ff:ff:ff:ff:ff:ff";
  function esc(s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;"); }

  function duSid(n, k) { return "fc00:0:" + n + "::c" + k; }
  function dmSid(n, k) { return "fc00:0:" + n + "::b" + k; }
  function clone(p) { return JSON.parse(JSON.stringify(p)); }

  /** e: the object of evpn.makeEvpn; o: {mode: "encaps" | "red", steer: "PE3=P1>P3 P3"}. Returns {errors, d} */
  function makeData(e, o) {
    o = o || {};
    var errors = [], links = e.net.links.map(function (l) { return l.a + "-" + l.b + ":" + l.cost; }).join(", "), r = S.makeSim({ links: links, positions: "" });
    if (r.errors.length) return { errors: r.errors, d: null };
    var u = r.sim, info = {};
    Object.keys(u.info).forEach(function (a) { info[a] = u.info[a]; });
    e.pes.forEach(function (pe) {
      (e.evisAt[pe] || []).forEach(function (vn) {
        var k = e.order.indexOf(vn) + 1;
        info[duSid(u.idx[pe], k)] = { router: pe, kind: "dt2u", evi: vn, text: "End.DT2U of " + pe + " (EVI " + vn + ")" };
        info[dmSid(u.idx[pe], k)] = { router: pe, kind: "dt2m", evi: vn, text: "End.DT2M of " + pe + " (EVI " + vn + ")" };
      });
    });
    var steer = {};
    String(o.steer || "").split(/[;\n]+/).forEach(function (item) {
      item = item.trim(); if (!item) return;
      var m = /^([A-Za-z0-9]+)\s*=\s*(.*)$/.exec(item);
      if (!m) { errors.push("Steering: expected 'PE3=P1>P3 P3', got '" + item + "'"); return; }
      if (e.pes.indexOf(m[1]) < 0) { errors.push("Steering: " + m[1] + " is not a PE router"); return; }
      var ps = S.parseSegments(u, m[2]);
      if (ps.errors.length) { errors = errors.concat(ps.errors.map(function (x) { return "Steering " + m[1] + ": " + x; })); return; }
      steer[m[1]] = ps.segs;
    });
    if (errors.length) return { errors: errors, d: null };
    return { errors: [], d: { e: e, u: u, info: info, mode: o.mode === "red" ? "red" : "encaps", steer: steer } };
  }
  function sidOfEvi(d, pe, evi, kind) { var n = d.u.idx[pe], k = d.e.order.indexOf(evi) + 1; return kind === "dt2m" ? dmSid(n, k) : duSid(n, k); }
  function nameOf(d, a) {
    var i = d.info[a];
    return !i ? a : i.kind === "end" ? i.router : i.kind === "endx" ? i.router + ">" + i.to : i.kind === "loop" ? "@" + i.router : i.router + ":" + (i.kind === "dt2u" ? "DT2U" : "DT2M") + "(" + i.evi + ")";
  }
  function sidsOf(d, r) {
    var out = S.localSids(d.u, r).map(function (x) { return { sid: x.sid, behavior: x.behavior, text: x.to ? "send on the adjacency towards " + x.to : "continue with the next segment" }; });
    Object.keys(d.info).sort().forEach(function (a) {
      var i = d.info[a];
      if (i.router === r && i.kind === "dt2u") out.push({ sid: a, behavior: "End.DT2U", text: "decapsulate, look the destination MAC up in the bridge table of " + i.evi });
      if (i.router === r && i.kind === "dt2m") out.push({ sid: a, behavior: "End.DT2M", text: "decapsulate, flood on all the local ports of " + i.evi });
    });
    return out;
  }

  /**
   * one encapsulated copy from the ingress PE to the egress PE: sids = [steering..., service SID]; finish(at, inf, frame) -> {reached: [host names], note}
   * Returns {sids, pkt, branches: [{status, at, why, path, hops, prob, reached}], reached}; hop: {at, in, ops, to, out, kind, ecmp}; packet {outer, srh, inner: {smac, dmac}}
   */
  function walk(d, ingress, sids, frame, finish) {
    var N = d.e.net.routers.length, branches = [], limit = 4 * N + 4 * sids.length + 8;
    var pkt0 = W.encaps(d, ingress, sids, frame);
    function done(b) { branches.push(b); }
    function fail(at, why, ops, inPkt, hops, path, prob) {
      ops.push("DROP: " + why);
      done({ status: "dropped", at: at, why: why, path: path, hops: hops.concat([{ at: at, in: inPkt, ops: ops, to: null, out: null, kind: "drop" }]), prob: prob, reached: [] });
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
      var ops = [], inPkt = origin ? { inner: frame } : clone(pkt);
      if (origin) {
        var carried = pkt.srh ? pkt.srh.list.length - (pkt.srh.red ? 1 : 0) : 0;
        ops.push((d.mode === "red" ? "H.Encaps.Red" : "H.Encaps") + ": the Ethernet frame is encapsulated in an outer IPv6 header (next header 143)" + (pkt.srh ? " with an SRH of " + carried + " segment" + (carried > 1 ? "s" : "") + (pkt.srh.red ? " (reduced: the first segment is only in the DA)" : "") + ", SL = " + pkt.srh.sl : " and no SRH (a single segment: the DA is the service SID)") + "; DA = " + pkt.outer.da + "; " + W.overhead(pkt) + " bytes added");
        ops.push("the DA is not a local SID: IPv6 forwarding");
        return transit(at, pkt, hops, path, prob, ops, inPkt, "ingress");
      }
      if (hops.length > limit) { done({ status: "dropped", at: at, why: "the packet travels for too long (a loop)", path: path, hops: hops, prob: prob, reached: [] }); return; }
      for (var guard = 0; guard < 50; guard++) {
        var inf = d.info[pkt.outer.da];
        if (!inf) { fail(at, "no route to " + pkt.outer.da, ops, inPkt, hops, path, prob); return; }
        if (inf.router !== at) return transit(at, pkt, hops, path, prob, ops, inPkt, "transit");
        var srh = pkt.srh;
        if (inf.kind === "end" || inf.kind === "endx") {
          if (!srh || srh.sl === 0) { fail(at, "DA " + pkt.outer.da + " is " + inf.text + " but Segments Left = 0: nothing to process (the last segment must be a decapsulating SID)", ops, inPkt, hops, path, prob); return; }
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
        if (inf.kind === "loop") { fail(at, "DA " + pkt.outer.da + " is the address of " + at + ", not a SID that decapsulates the frame", ops, inPkt, hops, path, prob); return; }
        var beh = inf.kind === "dt2u" ? "End.DT2U" : "End.DT2M";
        if (srh && srh.sl > 0) { fail(at, beh + " with Segments Left = " + srh.sl + " > 0: the SID must be the last segment", ops, inPkt, hops, path, prob); return; }
        ops.push("DA " + pkt.outer.da + " is a local SID: " + inf.text + (srh ? "; SL = 0" : "; no SRH"));
        ops.push(beh + ": the outer IPv6 header" + (srh ? " and its SRH are" : " is") + " removed; the Ethernet frame " + frame.smac + " → " + (frame.dmac === BCAST ? "broadcast" : frame.dmac) + " is processed in the bridge table of the EVI " + inf.evi);
        var f = finish(at, inf, frame);
        ops.push(f.note);
        done({ status: "delivered", at: at, path: path, hops: hops.concat([{ at: at, in: inPkt, ops: ops, to: null, out: { inner: frame }, kind: inf.kind, reached: f.reached }]), prob: prob, reached: f.reached });
        return;
      }
    }
    visit(ingress, pkt0, [], [ingress], 1, true);
    var reached = [];
    branches.forEach(function (b) { b.reached.forEach(function (n) { if (reached.indexOf(n) < 0) reached.push(n); }); });
    return { sids: sids, pkt: pkt0, branches: branches, reached: reached };
  }

  /**
   * the host sends a frame to dstMac (the MACs are those known by the PE at this moment: call learn first to make the PE learn the source):
   * {kind: "local" | "unicast" | "flood", status: "delivered" | "dropped", delivered: [host names], copies: [{kind: "local" | "unicast" | "bum", to, sids, pkt, branches, reached, why}], entry, why}
   */
  function send(d, srcName, dstMac) {
    var e = d.e, s = E.hostBy(e, srcName), pe = s.pe, evi = s.evi, r = { src: s, dst: dstMac, kind: "flood", status: "dropped", delivered: [], copies: [], why: "", entry: null };
    var frame = { smac: s.mac, dmac: dstMac }, tab = E.macTable(e, pe, evi), ent = dstMac === BCAST ? null : E.lookupMac(tab, dstMac);
    r.entry = ent;
    function steerSids(egress) { return (d.steer[egress] || []).map(function (sg) { return S.sidOf(d.u, sg); }); }
    function hostsAt(p, vn) { return e.hosts.filter(function (h) { return h.pe === p && h.evi === vn && h.name !== s.name; }); }
    function add(c) { c.reached.forEach(function (n) { var h = E.hostBy(e, n); if ((dstMac === BCAST || h.mac === dstMac) && r.delivered.indexOf(n) < 0) r.delivered.push(n); }); }
    if (ent && ent.kind === "local") {
      r.kind = "local";
      var hh = e.hosts.filter(function (h) { return h.mac === dstMac && h.evi === evi; })[0];
      if (hh && hh.pe === pe) { r.status = "delivered"; r.delivered.push(hh.name); r.copies.push({ kind: "local", to: pe, reached: [hh.name], branches: [], sids: [], pkt: null }); }
      else r.why = "the MAC address is in the table of " + pe + " but the host is no longer on its port: the frame is lost (the route has not been replaced yet)";
      return r;
    }
    if (ent) {
      r.kind = "unicast";
      var nl = e.byKey[ent.nlri], sid = sidOfEvi(d, ent.egress, nl.evi, "dt2u");
      var w = walk(d, pe, steerSids(ent.egress).concat([sid]), frame, function (at, inf, fr) {
        var at2 = e.hosts.filter(function (h) { return h.pe === at && h.evi === inf.evi && h.mac === fr.dmac; })[0];
        return at2 ? { reached: [at2.name], note: "lookup of " + fr.dmac + ": found, on the port of " + at2.name + ": the frame is forwarded to " + at2.name } : { reached: [], note: "lookup of " + fr.dmac + ": the MAC address is not (or no longer) on a local port of " + at + ": the frame is not delivered" };
      });
      var c = { kind: "unicast", to: ent.egress, sids: w.sids, pkt: w.pkt, branches: w.branches, reached: w.reached };
      r.copies.push(c); add(c);
      r.status = r.delivered.length ? "delivered" : "dropped";
      if (!r.delivered.length) r.why = (w.branches.filter(function (b) { return b.status === "dropped"; })[0] || {}).why || "at " + ent.egress + " the MAC address is not (or no longer) on a local port: the frame is dropped";
      return r;
    }
    // BUM: the local ports, then one encapsulated copy per PE of the Type 3 routes
    var loc = hostsAt(pe, evi);
    var lc = { kind: "local", to: pe, reached: loc.map(function (h) { return h.name; }), branches: [], sids: [], pkt: null }; r.copies.push(lc); add(lc);
    E.floodList(e, pe, evi).forEach(function (f) {
      var n3 = e.byKey[f.nlri], sid3 = sidOfEvi(d, f.pe, n3.evi, "dt2m");
      var w2 = walk(d, pe, steerSids(f.pe).concat([sid3]), frame, function (at, inf, fr) {
        var hs = e.hosts.filter(function (h) { return h.pe === at && h.evi === inf.evi && h.name !== s.name; });
        var rc = hs.filter(function (h) { return fr.dmac === BCAST || h.mac === fr.dmac; });
        return { reached: rc.map(function (h) { return h.name; }), note: "flooded on the " + hs.length + " local port" + (hs.length === 1 ? "" : "s") + " of the EVI " + inf.evi + (hs.length ? " (" + hs.map(function (h) { return h.name; }).join(", ") + ")" : "") + (fr.dmac === BCAST ? "" : ": only the host with the MAC " + fr.dmac + " accepts it") };
      });
      var c2 = { kind: "bum", to: f.pe, sids: w2.sids, pkt: w2.pkt, branches: w2.branches, reached: w2.reached };
      r.copies.push(c2); add(c2);
    });
    r.status = r.delivered.length ? "delivered" : "dropped";
    if (!r.delivered.length) r.why = dstMac === BCAST ? "nobody else in the EVI" : "no host with this MAC address is reachable in the EVI: the flooded copies are all discarded";
    return r;
  }

  ProtoDemo.srv6evpn = { duSid: duSid, dmSid: dmSid, BCAST: BCAST, makeData: makeData, sidOfEvi: sidOfEvi, nameOf: nameOf, sidsOf: sidsOf, walk: walk, send: send };

  // ------------------------------------------------------------------ the page
  var CSS = [
    ".sx-box{border:1px solid rgba(128,128,128,.45);border-radius:8px;padding:.3em .7em;margin:.5em 0;font-size:.9em}",
    ".ev-link.sx-used .rt-vis{stroke:#1f6feb;stroke-width:7}.ev-acc.sx-used{stroke-dasharray:none;stroke-width:5;opacity:1}.ev-node.sx-end .rt-circ{stroke:#1f6feb;stroke-width:8}.ev-node.sx-src .rt-circ{stroke:#1a8f3c;stroke-width:8}.ev-node.sx-drop .rt-circ{stroke:var(--rt-news);stroke-width:8;stroke-dasharray:5 4}",
    ".sx-chip rect{fill:#1f6feb;stroke:Canvas;stroke-width:1}.sx-chip text{fill:#fff!important;font-size:10px;font-weight:700;font-family:ui-monospace,Menlo,Consolas,monospace}",
    ".sx-a{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:.92em}.sx-hit td{background:rgba(31,111,235,.18)}.sx-drop-t{color:var(--rt-news);font-weight:700}.sx-ok{color:var(--rt-up);font-weight:700}.sx-fl{color:var(--rt-msg);font-weight:700}.sx-act{font-weight:700;background:rgba(31,111,235,.2)}",
    ".sx-t{border-collapse:collapse;font-size:.85em;margin:.2em 0;width:100%}.sx-t th,.sx-t td{border:1px solid rgba(128,128,128,.35);padding:.1em .45em;text-align:left;vertical-align:top}.sx-t td:nth-child(3){min-width:240px;width:34%}",
    ".sx-pk{font-size:.82em;line-height:1.35}.sx-pk .sx-l{display:block;word-break:break-all}.sx-pk small{opacity:.75}.sx-m td[data-s]{cursor:pointer;text-align:center}.sx-m td.sx-selc{outline:2px solid currentColor;outline-offset:-2px}",
    ".sx-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(330px,1fr));gap:.5em}.sx-card{border:1px solid rgba(128,128,128,.45);border-radius:8px;padding:.2em .6em}"
  ].join("\n");
  function injectCss() {
    if (E.injectCss) E.injectCss();
    if (typeof document === "undefined" || document.getElementById("sx-css")) return;
    var st = document.createElement("style"); st.id = "sx-css"; st.textContent = CSS; document.head.appendChild(st);
  }
  var EXTRA = [
    { key: "mode", label: "Headend behaviour of the ingress PE", attr: "mode", def: "encaps", select: [["encaps", "H.Encaps: the SRH carries every segment"], ["red", "H.Encaps.Red: reduced SRH (the first segment is only in the DA)"]] },
    { key: "steer", label: "Steering (optional): PE3=P1>P3 P3; PE2=P3 (segments inserted before the service SID for the traffic towards that egress PE)", attr: "steer", def: "", wide: 1 },
    { key: "src", label: "Source host", attr: "src", def: "" },
    { key: "dst", label: "Destination MAC", attr: "dst", def: "" }
  ];

  function mountSX(el, opts) {
    if (!base.parseTopology || !bgp.decide || !I.makeSim || !V.parseVrfs || !E.makeEvpn || !E.svgOf || !S.makeSim || !W.encaps) { el.textContent = "The SRv6 EVPN demo needs routing.js, bgp.js, ibgp.js, frr.js, vpn.js, evpn.js, srv6.js and srv6_vpn.js (load them before srv6_evpn.js)."; return; }
    injectCss();
    opts = opts || {};
    var vals = {}, inputs = {}, ALL = E.FIELDS.filter(function (f) { return f.key !== "srgb"; }).concat(EXTRA);
    ALL.forEach(function (f) { var v = opts[f.key]; if (v === undefined) { var a = el.getAttribute("data-" + f.attr); if (a !== null) v = a; } vals[f.key] = v === undefined ? f.def : v; });
    if (vals.positions === null) vals.positions = vals.links === V.DEFAULT_LINKS ? V.DEFAULT_POSITIONS : "";
    el.innerHTML = ""; el.classList.add("rt");
    var controls = document.createElement("div"); controls.className = "rt-controls";
    ALL.forEach(function (f) {
      if (f.key === "src" || f.key === "dst") { inputs[f.key] = { value: vals[f.key] || "" }; return; }
      var lab = document.createElement("label"); lab.textContent = f.label; if (f.wide) lab.className = "rt-wide";
      var inp;
      if (f.select) { inp = document.createElement("select"); f.select.forEach(function (o) { var op = document.createElement("option"); op.value = o[0]; op.textContent = o[1]; inp.appendChild(op); }); }
      else { inp = document.createElement("input"); inp.type = "text"; }
      inp.value = vals[f.key] === null ? "" : vals[f.key];
      if (f.select && inp.value !== String(vals[f.key])) inp.value = f.def;
      lab.appendChild(inp); controls.appendChild(lab); inputs[f.key] = inp; inp.addEventListener("change", reset);
    });
    var det = document.createElement("details"), sum = document.createElement("summary"); sum.textContent = "Network configuration (can be edited)"; det.appendChild(sum); det.appendChild(controls);
    var hint = document.createElement("div"); hint.className = "rt-small";
    hint.innerHTML = "<b>EVPN over SRv6</b> (RFC 7432, RFC 9252, RFC 8986). Same control plane as the MPLS EVPN: every PE advertises a <b>Type 3</b> route per EVI (where to flood) and, when a host sends its first frame, a <b>Type 2</b> route (MAC). Instead of labels the routes carry <b>SRv6 service SIDs</b>: <b>End.DT2U</b> (Type 2: look the MAC up in the bridge table) and <b>End.DT2M</b> (Type 3: flood on the local ports). " +
      "The ingress PE encapsulates the Ethernet frame (H.Encaps or H.Encaps.Red); a flooded frame is replicated, one copy per remote PE. <b>Click a host</b> to make it the source, choose the destination MAC, then use <b>Send a frame</b> (the PE learns the MAC and advertises it) and look at the result.";
    var err = document.createElement("div"); err.className = "rt-err";
    var ctl = document.createElement("div"); ctl.className = "sx-box";
    var srcLab = document.createElement("label"); srcLab.textContent = "Source host: "; var srcSel = document.createElement("select"); srcSel.className = "sx-src"; srcLab.appendChild(srcSel);
    var dstLab = document.createElement("label"); dstLab.textContent = "  sends a frame to "; var dstSel = document.createElement("select"); dstSel.className = "sx-dst"; dstLab.appendChild(dstSel);
    var bSend = document.createElement("button"), bAll = document.createElement("button"), bAge = document.createElement("button");
    bSend.type = bAll.type = bAge.type = "button"; bSend.className = "sx-send"; bSend.textContent = "Send a frame (the PE learns the MAC)"; bAll.textContent = "Every host sends a frame"; bAge.textContent = "Age out the MAC of the source";
    var line = document.createElement("div"); [bSend, document.createTextNode(" "), bAll, document.createTextNode(" "), bAge].forEach(function (x) { line.appendChild(x); });
    ctl.appendChild(srcLab); ctl.appendChild(dstLab); ctl.appendChild(line);
    var netDiv = document.createElement("div"), status = document.createElement("div"), res = document.createElement("div"), mxDiv = document.createElement("div"), tabDiv = document.createElement("div"), logDiv = document.createElement("div");
    status.className = "rt-status"; logDiv.className = "rt-log";
    [det, hint, err, ctl, netDiv, status, res, mxDiv, tabDiv, logDiv].forEach(function (x) { el.appendChild(x); });

    var e = null, d = null, hp = null, src = null, dstv = null, result = null;
    function ad(a) { return "<span class='sx-a'>" + esc(a) + "</span>"; }
    function log(h) { var x = document.createElement("div"); x.className = "rt-entry"; x.innerHTML = h; logDiv.appendChild(x); logDiv.scrollTop = logDiv.scrollHeight; }
    function macName(m) { if (m === BCAST) return "broadcast"; var h = e.hosts.filter(function (x) { return x.mac === m; })[0]; return h ? h.name + " (" + m + ")" : m; }
    function reset() {
      var o = {}; Object.keys(inputs).forEach(function (k) { o[k] = inputs[k].value; });
      var n = base.parseTopology(o.links, ""), errs = n.errors.slice(), provTxt = [], given = {};
      String(o.positions || "").split(/;+/).forEach(function (it) {
        it = it.trim(); if (!it) return;
        var m = /^([A-Za-z][A-Za-z0-9_-]*)\s*:\s*(\d+)\s*,\s*(\d+)$/.exec(it);
        if (!m) { errs.push("Positions: expected 'PE1:x,y', got '" + it + "'"); return; }
        if (n.routers.indexOf(m[1]) >= 0) provTxt.push(it); else given[m[1]] = { x: +m[2], y: +m[3] };
      });
      var cfg = null;
      if (!errs.length) {
        n = base.parseTopology(o.links, provTxt.join(";"));
        var pe = V.parseList(o.pe, n.routers, "PE"), rr = V.parseList(o.rr, n.routers, "RR"), ev = { evis: {}, order: [], errors: [] }, ho = { hosts: [], errors: [] }, ss = { sessions: [], errors: [] };
        if (!pe.list.length && !pe.errors.length) pe.errors.push("PE: give at least one PE router");
        rr.list.forEach(function (x) { if (pe.list.indexOf(x) >= 0) errs.push("RR: " + x + " is a PE (a route reflector with EVIs is not supported)"); });
        if (!pe.errors.length) { ev = E.parseEvis(o.evis, pe.list); if (!ev.errors.length) ho = E.parseHosts(o.hosts, ev.evis, pe.list); }
        if (!errs.length && !pe.errors.length && !rr.errors.length) ss = V.buildSessions(o.sessions, pe.list, rr.list);
        errs = errs.concat(pe.errors, rr.errors, ev.errors, ho.errors, ss.errors);
        cfg = { pes: pe.list, rrs: rr.list, evis: ev.evis, order: ev.order, hosts: ho.hosts, sessions: ss.sessions, srgb: {} };
      }
      if (errs.length) { err.textContent = errs.join("\n"); return; }
      var ee = E.makeEvpn(n, cfg), r = makeData(ee, { mode: o.mode, steer: o.steer });
      if (r.errors.length) { err.textContent = r.errors.join("\n"); return; }
      err.textContent = ""; e = ee; d = r.d; logDiv.innerHTML = "";
      E.startup(e);
      log("Every PE advertises a <b>Type 3</b> route per EVI with its <b>End.DT2M</b> SID: the PEs learn where to flood the BUM frames.");
      hp = E.hostPositions(e, given); netDiv.innerHTML = E.svgOf(e, hp); netDiv.classList.add("ev-hide");
      srcSel.innerHTML = e.hosts.map(function (h) { return "<option>" + esc(h.name) + "</option>"; }).join("");
      var names = e.hosts.map(function (h) { return h.name; });
      src = names.indexOf(inputs.src.value) >= 0 ? inputs.src.value : names[0]; inputs.src.value = src; srcSel.value = src;
      dstSel.innerHTML = fillDst();
      var cur = inputs.dst.value; if (!cur || !dstSel.querySelector('option[value="' + cur + '"]')) { var oh = e.hosts.filter(function (h) { return h.name !== src && h.evi === E.hostBy(e, src).evi; })[0]; cur = oh ? oh.mac : BCAST; }
      dstSel.value = cur; dstv = cur; inputs.dst.value = cur;
      refresh();
    }
    function fillDst() { return e.hosts.map(function (h) { return "<option value='" + esc(h.mac) + "'>" + esc(h.name) + " (" + esc(h.mac) + ")</option>"; }).join("") + "<option value='" + BCAST + "'>broadcast (ff:ff:ff:ff:ff:ff)</option>"; }
    function learnHost(name) {
      var h = E.hostBy(e, name), r = E.learn(e, name);
      if (!r) { log(esc(name) + " sends a frame: " + esc(h.pe) + " already knows its MAC address."); return; }
      log("<b>" + esc(name) + "</b> sends a frame: <b>" + esc(h.pe) + "</b> learns the MAC address " + esc(h.mac) + " in the EVI " + esc(h.evi) + " and advertises a <b>Type 2</b> route with the service SID " + ad(sidOfEvi(d, h.pe, h.evi, "dt2u")) + " (End.DT2U).");
    }
    function pktHtml(p) {
      if (!p) return "";
      var h = ["<div class='sx-pk'>"];
      if (p.outer) {
        h.push("<span class='sx-l'>IPv6 " + ad(p.outer.sa) + " → DA <b class='sx-a'>" + esc(p.outer.da) + "</b> <small>(" + esc(nameOf(d, p.outer.da)) + ")</small>, HL " + p.outer.hl + "</span>");
        if (p.srh) {
          var n = p.srh.list.length;
          h.push("<span class='sx-l'>SRH (" + W.srhSize(p) + " B" + (p.srh.red ? ", reduced" : "") + "): <b>SL = " + p.srh.sl + "</b></span>");
          for (var i = n - 1; i >= 0; i--) {
            if (p.srh.red && i === n - 1) { h.push("<span class='sx-l'>&nbsp;[" + i + "] <small>not carried: first segment, in the DA</small>" + (i === p.srh.sl ? " ◀ active" : "") + "</span>"); continue; }
            h.push("<span class='sx-l " + (i === p.srh.sl ? "sx-act" : "") + "'>&nbsp;[" + i + "] " + ad(p.srh.list[i]) + " <small>" + esc(nameOf(d, p.srh.list[i])) + "</small>" + (i === p.srh.sl ? " ◀ active" : "") + "</span>");
          }
        } else h.push("<span class='sx-l'><small>no SRH</small></span>");
      }
      h.push("<span class='sx-l'>Ethernet " + ad(p.inner.smac) + " → " + ad(p.inner.dmac === BCAST ? "broadcast" : p.inner.dmac) + "</span></div>");
      return h.join("");
    }
    function resultHtml() {
      var r = result, h = [];
      h.push("<div class='sx-box sx-sum'><b>" + esc(r.src.name) + "</b> (" + esc(r.src.pe) + ", EVI " + esc(r.src.evi) + ") → " + esc(macName(r.dst)) + ": " + (r.kind === "local" ? "known MAC, local port" : r.kind === "unicast" ? "<span class='sx-ok'>known unicast</span>: Type 2 route of " + esc(r.entry.egress) + ", End.DT2U" : "<span class='sx-fl'>flooded</span> (" + (r.dst === BCAST ? "broadcast" : "unknown unicast") + "): End.DT2M, one copy per PE") + ". " +
        (r.status === "delivered" ? "<span class='sx-ok'>Delivered to " + r.delivered.map(esc).join(", ") + "</span>" : "<span class='sx-drop-t'>not delivered</span>: " + esc(r.why)) + ".</div>");
      r.copies.forEach(function (c, ci) {
        if (!c.branches.length) { h.push("<div class='sx-box'>" + (c.kind === "local" ? "Local ports of " + esc(c.to) + ": " + (c.reached.length ? c.reached.map(esc).join(", ") : "no other host") + "." : "") + "</div>"); return; }
        h.push("<div class='sx-box'><b>Copy to " + esc(c.to) + "</b> (" + (c.kind === "unicast" ? "End.DT2U" : "End.DT2M") + "), segment list " + c.sids.map(function (a) { return "<span class='sx-a'>" + esc(nameOf(d, a)) + "</span>"; }).join(" ") + ": <b>" + W.overhead(c.pkt) + " bytes</b> of headers (40 + " + W.srhSize(c.pkt) + " SRH)");
        c.branches.forEach(function (b, i) {
          h.push("<details open><summary>" + (c.branches.length > 1 ? "Path " + (i + 1) + " (" + Math.round(100 * b.prob) + " %)" : "Path") + ": " + b.path.map(esc).join(" → ") + (b.status === "delivered" ? ": <span class='sx-ok'>" + (b.reached.length ? "delivered to " + b.reached.map(esc).join(", ") : "decapsulated, no host accepts the frame") + "</span>" : ": <span class='sx-drop-t'>dropped at " + esc(b.at) + ": " + esc(b.why) + "</span>") + "</summary>");
          h.push("<table class='sx-t'><tr><th>router</th><th>packet received</th><th>operation</th><th>packet sent</th><th>next hop</th></tr>");
          b.hops.forEach(function (x) {
            h.push("<tr><td><b>" + esc(x.at) + "</b></td><td>" + pktHtml(x.in) + "</td><td>" + x.ops.map(function (t) { return /^DROP/.test(t) ? "<span class='sx-drop-t'>" + esc(t) + "</span>" : esc(t); }).join("<br>") + "</td><td>" + (x.out ? pktHtml(x.out) : "") + "</td><td>" + (x.to ? esc(x.to) : x.reached ? (x.reached.length ? "host " + x.reached.map(esc).join(", ") : "–") : "") + "</td></tr>");
          });
          h.push("</table></details>");
        });
        h.push("</div>");
      });
      return h.join("");
    }
    function matrixHtml() {
      var o = ["<div class='rt-small'><b>Frames</b>: from each host to the MAC of each other host (click a cell). ✓ unicast: Type 2 route (End.DT2U); ✓ flood: unknown MAC, End.DT2M copies; ✗: not delivered</div><table class='sx-t sx-m' style='width:auto'><tr><th>from \\ to</th>" + e.hosts.map(function (h) { return "<th>" + esc(h.name) + "</th>"; }).join("") + "</tr>"];
      e.hosts.forEach(function (s) {
        o.push("<tr><th>" + esc(s.name) + " <span class='rt-small'>(" + esc(s.pe) + ", " + esc(s.evi) + ")</span></th>" + e.hosts.map(function (t) {
          if (t === s) return "<td>–</td>";
          var x = send(d, s.name, t.mac), ok = x.delivered.indexOf(t.name) >= 0, sel = s.name === src && t.mac === dstv;
          return "<td data-s='" + esc(s.name) + "' data-m='" + esc(t.mac) + "' tabindex='0' class='" + (sel ? "sx-selc" : "") + "'>" + (!ok ? "<span class='sx-drop-t'>✗</span>" : x.kind === "flood" ? "<span class='sx-fl'>✓ flood</span>" : "<span class='sx-ok'>✓ " + (x.kind === "local" ? "local" : "unicast") + "</span>") + "</td>";
        }).join("") + "</tr>");
      });
      return o.join("") + "</table>";
    }
    function tablesHtml() {
      var used = {};
      if (result) result.copies.forEach(function (c) { c.branches.forEach(function (b) { b.hops.forEach(function (x) { if (x.in && x.in.outer) used[x.at + "/" + x.in.outer.da] = true; }); }); });
      var h = ["<details class='sx-box'><summary><b>SIDs and MAC tables</b> of the routers (the SIDs used are highlighted)</summary><div class='sx-cards'>"];
      e.net.routers.forEach(function (r) {
        var isPE = e.pes.indexOf(r) >= 0;
        h.push("<div class='sx-card'><b>" + esc(r) + "</b> <span class='rt-small'>" + (isPE ? "PE" : e.rrs.indexOf(r) >= 0 ? "route reflector" : "P router: no BGP, no EVPN state") + ", locator " + esc(S.locatorOf(d.u.idx[r])) + "/48</span><table class='sx-t'><tr><th>SID</th><th>behaviour</th><th>action</th></tr>");
        sidsOf(d, r).forEach(function (row) { h.push("<tr class='" + (used[r + "/" + row.sid] ? "sx-hit" : "") + "'><td>" + ad(row.sid) + "</td><td>" + esc(row.behavior) + "</td><td>" + esc(row.text) + "</td></tr>"); });
        h.push("</table>");
        if (isPE) (e.evisAt[r] || []).forEach(function (vn) {
          var tab = E.macTable(e, r, vn);
          h.push("<div class='rt-small'><b>Bridge table of " + esc(vn) + "</b> (flood list: " + (E.floodList(e, r, vn).map(function (f) { return esc(f.pe); }).join(", ") || "empty") + ")</div><table class='sx-t'><tr><th>MAC</th><th>port / PE</th><th>service SID</th></tr>");
          tab.forEach(function (x) { h.push("<tr><td>" + esc(x.mac) + "</td><td>" + (x.kind === "local" ? "local port" + (x.host ? " (" + esc(x.host.name) + ")" : "") : "PE " + esc(x.egress)) + "</td><td>" + (x.kind === "remote" ? ad(sidOfEvi(d, x.egress, e.byKey[x.nlri].evi, "dt2u")) : "–") + "</td></tr>"); });
          if (!tab.length) h.push("<tr><td colspan='3'>empty: nothing learned yet</td></tr>");
          h.push("</table>");
        });
        h.push("</div>");
      });
      return h.join("") + "</div></details>";
    }
    function draw() {
      var svg = netDiv.querySelector("svg"); if (!svg) return;
      Array.prototype.forEach.call(svg.querySelectorAll(".sx-used"), function (g) { g.classList.remove("sx-used"); });
      Array.prototype.forEach.call(svg.querySelectorAll(".ev-node"), function (g) { g.classList.remove("sx-end", "sx-src", "sx-drop"); });
      var old = svg.querySelector(".sx-chips"); if (old) old.parentNode.removeChild(old);
      function cls(sel, c) { var g = svg.querySelector(sel); if (g) g.classList.add(c); }
      var seen = {}, order = [];
      cls('.ev-acc[data-acc="' + result.src.name + '"]', "sx-used");
      result.delivered.forEach(function (n) { cls('.ev-acc[data-acc="' + n + '"]', "sx-used"); });
      result.copies.forEach(function (c) {
        c.branches.forEach(function (b) {
          b.hops.forEach(function (h) {
            if (!h.to) return;
            cls('.ev-link[data-e="' + (h.at < h.to ? h.at + "-" + h.to : h.to + "-" + h.at) + '"]', "sx-used");
            var k = h.at + ">" + h.to; if (!seen[k] && h.out && h.out.outer) { seen[k] = h; order.push(k); }
          });
          cls('.ev-node[data-r="' + b.at + '"]', b.status === "delivered" ? "sx-end" : "sx-drop");
        });
      });
      cls('.ev-node[data-r="' + result.src.pe + '"]', "sx-src");
      var o = ['<g class="sx-chips" style="pointer-events:none">'];
      order.forEach(function (k) {
        var h = seen[k], p = e.net.pos[h.at], q = e.net.pos[h.to], dx = q.x - p.x, dy = q.y - p.y, len = Math.sqrt(dx * dx + dy * dy) || 1, nx = -dy / len, ny = dx / len;
        var tx = "DA " + nameOf(d, h.out.outer.da) + (h.out.srh ? " SL=" + h.out.srh.sl : ""), w = tx.length * 6 + 10, cx = p.x + dx * 0.5 + nx * 17, cy = p.y + dy * 0.5 + ny * 17;
        o.push('<g class="sx-chip" transform="translate(' + cx + "," + cy + ')"><rect x="' + (-w / 2) + '" y="-9" width="' + w + '" height="15" rx="4"/><text x="0" y="2" text-anchor="middle">' + esc(tx) + "</text></g>");
      });
      o.push("</g>");
      svg.insertAdjacentHTML("beforeend", o.join(""));
    }
    function refresh() {
      result = send(d, src, dstv);
      res.innerHTML = resultHtml(); mxDiv.innerHTML = matrixHtml(); tabDiv.innerHTML = tablesHtml();
      var n2 = e.nlris.filter(function (n) { return n.type === 2 && E.active(n); }).length;
      status.textContent = n2 + " MAC/IP (Type 2) route" + (n2 === 1 ? "" : "s") + " advertised; " + e.nlris.filter(function (n) { return n.type === 3 && E.active(n); }).length + " Inclusive Multicast (Type 3) routes.";
      draw();
    }
    srcSel.addEventListener("change", function () { src = srcSel.value; inputs.src.value = src; refresh(); });
    dstSel.addEventListener("change", function () { dstv = dstSel.value; inputs.dst.value = dstv; refresh(); });
    bSend.addEventListener("click", function () { learnHost(src); refresh(); });
    bAll.addEventListener("click", function () { e.hosts.forEach(function (h) { if (!e.learned[h.name]) learnHost(h.name); }); refresh(); });
    bAge.addEventListener("click", function () { var pe = e.learned[src], r = E.ageOut(e, src); if (r) log(esc(pe) + " ages out the MAC address of <b>" + esc(src) + "</b>: it withdraws the Type 2 route."); refresh(); });
    mxDiv.addEventListener("click", function (ev) {
      var td = ev.target; while (td && td !== mxDiv && !(td.getAttribute && td.getAttribute("data-m"))) td = td.parentNode;
      if (!td || td === mxDiv) return;
      src = td.getAttribute("data-s"); srcSel.value = src; inputs.src.value = src; dstv = td.getAttribute("data-m"); dstSel.value = dstv; inputs.dst.value = dstv; refresh();
    });
    netDiv.addEventListener("click", function (ev) {
      var g = ev.target; while (g && g !== netDiv && !(g.getAttribute && g.getAttribute("data-h"))) g = g.parentNode;
      if (!g || g === netDiv) return;
      src = g.getAttribute("data-h"); srcSel.value = src; inputs.src.value = src; refresh();
    });
    reset();
  }

  ProtoDemo.srv6evpnMount = mountSX;
  ProtoDemo.protocols["srv6-evpn"] = mountSX;
})(typeof window !== "undefined" ? window : this);

/*
 * Segment Routing with the MPLS data plane (RFC 8402 architecture, RFC 8660 MPLS data plane): Node-SIDs and Adjacency-SIDs.
 *
 * The IGP has converged: every router has its shortest-path tree (ECMP everywhere, asymmetric costs allowed). The routers advertise
 *   - an SRGB (Segment Routing Global Block, a range of labels, a *local* choice: 16000+8000 by default),
 *   - a Node-SID: an index (the same everywhere); the label of the Node-SID of X, as seen by a router R, is SRGB(R).start + index(X),
 *   - an Adjacency-SID for each adjacency: a local label (outside the SRGB) that only means something at the router that allocated it.
 * A segment list is a stack of labels pushed by the ingress router. The label of a segment is the one the router that PROCESSES the segment expects: the
 * endpoint of the previous segment (RFC 8660 section 2.1); only for the first segment it is the label the first hop expects. Processing of the top label L at router R:
 *   - L = SRGB(R).start + i, X = the router with index i:
 *       X = R: the segment is complete (NEXT: pop; the next label, if any, is processed by R);
 *       otherwise forward along the shortest paths to X (ECMP: one copy of the packet per next hop in the model; real routers hash the flows):
 *         if the next hop is X and penultimate hop popping is on (the default): pop the label (PHP); otherwise swap to SRGB(next hop).start + i (CONTINUE);
 *   - L = Adjacency-SID of R towards V: pop, send the packet on that adjacency to V (the segment is complete when it arrives);
 *   - any other label: dropped. An empty stack at a router: the packet is delivered there.
 * Not simulated yet: anycast SIDs, prefix SIDs of external prefixes, binding SIDs, SRLB, flags (NP-flag, explicit null), failures, TTL, entropy labels.
 *
 * The pure logic is in ProtoDemo.srMpls (tests/sr_mpls.js). Depends on routing.js and frr.js (parseNet with asymmetric costs, spfAll, drawing).
 */
(function (global) {
  "use strict";
  var ProtoDemo = global.ProtoDemo || (global.ProtoDemo = { protocols: {} });
  var base = ProtoDemo.routing || {}, F = ProtoDemo.frr || {};

  var DEFAULT_LINKS = "A-B:1, B-C:1, D-E:1, E-F:1, A-D:1, B-E:1, C-F:1";
  var DEFAULT_POSITIONS = "A:90,90; B:350,90; C:610,90; D:90,270; E:350,270; F:610,270";
  var DEFAULT_SRGB = { start: 16000, size: 8000 }, ADJ_BASE = 24000;
  function esc(s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;"); }

  // ------------------------------------------------------------------ configuration
  function parseSrgb(text, routers, errors) {
    var out = {};
    routers.forEach(function (r) { out[r] = { start: DEFAULT_SRGB.start, size: DEFAULT_SRGB.size }; });
    String(text || "").split(/[,;\n]+/).forEach(function (item) {
      item = item.trim(); if (!item) return;
      var m = /^([A-Za-z0-9]+)\s*=\s*(\d+)\s*\+\s*(\d+)$/.exec(item);
      if (!m) { errors.push("SRGB: expected 'A=16000+8000' (first label + number of labels), got '" + item + "'"); return; }
      if (routers.indexOf(m[1]) < 0) { errors.push("SRGB: unknown router " + m[1]); return; }
      var s = parseInt(m[2], 10), n = parseInt(m[3], 10);
      if (s < 16 || n < 1 || s + n > 1048576) { errors.push("SRGB: the labels must be between 16 and 1048575 (" + item + ")"); return; }
      out[m[1]] = { start: s, size: n };
    });
    return out;
  }
  function parseIdx(text, routers, errors) {
    var out = {}, used = {};
    routers.forEach(function (r, i) { out[r] = i + 1; });
    String(text || "").split(/[,;\n]+/).forEach(function (item) {
      item = item.trim(); if (!item) return;
      var m = /^([A-Za-z0-9]+)\s*=\s*(\d+)$/.exec(item);
      if (!m) { errors.push("Node-SIDs: expected 'A=1' (index), got '" + item + "'"); return; }
      if (routers.indexOf(m[1]) < 0) { errors.push("Node-SIDs: unknown router " + m[1]); return; }
      out[m[1]] = parseInt(m[2], 10);
    });
    routers.forEach(function (r) { if (used[out[r]] !== undefined) errors.push("Node-SIDs: " + r + " and " + used[out[r]] + " have the same index " + out[r]); used[out[r]] = r; });
    return out;
  }

  /**
   * o: {links, positions, srgb ("A=16000+8000, ..."), sids ("A=1, B=2"; default: 1, 2, ... in alphabetical order), php ("yes" | "no"), adjbase (24000)}
   * Returns {errors, sim: {net, t, routers, srgb, idx, owner (index -> router), adj: {router: {neighbour: label}}, adjOwner (router: {label: neighbour}), php, adjbase}}
   */
  function makeSim(o) {
    o = o || {};
    var net = F.parseNet(o.links === undefined ? DEFAULT_LINKS : o.links, o.positions === undefined ? (o.links === undefined ? DEFAULT_POSITIONS : "") : o.positions), errors = net.errors.slice();
    if (errors.length) return { errors: errors, sim: null };
    var routers = net.routers.slice().sort(), srgb = parseSrgb(o.srgb, routers, errors), idx = parseIdx(o.sids, routers, errors);
    var adjbase = o.adjbase === undefined || o.adjbase === "" ? ADJ_BASE : parseInt(o.adjbase, 10);
    if (!(adjbase >= 16 && adjbase < 1048000)) errors.push("Adjacency-SID base label: expected a number between 16 and 1047999");
    if (errors.length) return { errors: errors, sim: null };
    var owner = {}, adj = {}, adjOwner = {};
    routers.forEach(function (r) { owner[idx[r]] = r; });
    routers.forEach(function (r) {
      routers.forEach(function (x) { if (idx[x] >= srgb[r].size) errors.push("The Node-SID index " + idx[x] + " of " + x + " is outside the SRGB of " + r + " (" + srgb[r].size + " labels)"); });
    });
    routers.forEach(function (r) {
      adj[r] = {}; adjOwner[r] = {};
      var nb = []; net.links.forEach(function (l) { if (l.a === r) nb.push(l.b); else if (l.b === r) nb.push(l.a); });
      nb.sort().forEach(function (v, k) {
        var lab = adjbase + k; adj[r][v] = lab; adjOwner[r][lab] = v;
        routers.forEach(function (x) { if (lab >= srgb[x].start && lab < srgb[x].start + srgb[x].size) errors.push("The Adjacency-SID " + lab + " of " + r + " is inside the SRGB of " + x + ": choose another base label"); });
      });
    });
    if (errors.length) return { errors: errors.filter(function (e, i, a) { return a.indexOf(e) === i; }).slice(0, 6), sim: null };
    var php = !(o.php === false || o.php === "no" || o.php === "0" || o.php === 0);
    return { errors: [], sim: { net: net, t: F.spfAll(net), routers: routers, srgb: srgb, idx: idx, owner: owner, adj: adj, adjOwner: adjOwner, php: php, adjbase: adjbase } };
  }
  function cost(sim, u, v) { return F.cost(sim.net, u, v); }

  // ------------------------------------------------------------------ segments
  /** "C C>F F": a router name is its Node-SID, "C>F" the Adjacency-SID that C allocated for its adjacency towards F; returns {segs, errors} */
  function parseSegments(sim, text) {
    var segs = [], errors = [];
    String(text || "").split(/[\s,;]+/).forEach(function (tok) {
      if (!tok) return;
      var m = /^([A-Za-z0-9]+)>([A-Za-z0-9]+)$/.exec(tok);
      if (m) {
        if (sim.routers.indexOf(m[1]) < 0 || sim.routers.indexOf(m[2]) < 0) { errors.push("Segments: unknown router in '" + tok + "'"); return; }
        if (!sim.adj[m[1]][m[2]]) { errors.push("Segments: " + m[1] + " has no adjacency towards " + m[2]); return; }
        segs.push({ type: "adj", from: m[1], to: m[2] });
      } else if (/^[A-Za-z0-9]+$/.test(tok)) {
        if (sim.routers.indexOf(tok) < 0) { errors.push("Segments: unknown router '" + tok + "'"); return; }
        segs.push({ type: "node", to: tok });
      } else errors.push("Segments: expected a router (Node-SID) or X>Y (Adjacency-SID), got '" + tok + "'");
    });
    return { segs: segs, errors: errors };
  }
  function segText(sg) { return sg.type === "node" ? sg.to : sg.from + ">" + sg.to; }
  function segsText(segs) { return segs.map(segText).join(" "); }
  /** the router where a segment ends (where the next segment is processed) */
  function endpoint(sg) { return sg.to; }

  /**
   * the label stack of the segment list as the ingress pushes it (top first). The label of segment k is the one expected by the router that processes it, the endpoint
   * of segment k-1 (the ingress for k = 0: the top label is then rewritten by the ingress itself towards its next hop, see forward()).
   */
  function stackFor(sim, src, segs) {
    var proc = src, out = [];
    segs.forEach(function (sg) {
      out.push(sg.type === "node" ? sim.srgb[proc].start + sim.idx[sg.to] : sim.adj[sg.from][sg.to]);
      proc = endpoint(sg);
    });
    return out;
  }

  /** what a label means at router r: {kind: "node", index, target} | {kind: "adj", to} | {kind: "unknown"} */
  function lookup(sim, r, label) {
    var g = sim.srgb[r];
    if (label >= g.start && label < g.start + g.size) { var i = label - g.start; return sim.owner[i] ? { kind: "node", index: i, target: sim.owner[i] } : { kind: "noindex", index: i }; }
    if (sim.adjOwner[r][label] !== undefined) return { kind: "adj", to: sim.adjOwner[r][label] };
    return { kind: "unknown" };
  }
  /** who allocated a label as an Adjacency-SID: [{router, to}] (explains a mistake) */
  function adjOwners(sim, label) {
    var out = [];
    sim.routers.forEach(function (r) { if (sim.adjOwner[r][label] !== undefined) out.push({ router: r, to: sim.adjOwner[r][label] }); });
    return out;
  }

  /**
   * the forwarding (label) table of router r: [{label, kind, target, ops: [{nh, op: "pop"|"swap"|"next"|"adj", out, php}]}]:
   * one row per Node-SID (including the router's own) and one per Adjacency-SID
   */
  function ilm(sim, r) {
    var rows = [];
    sim.routers.forEach(function (x) {
      var label = sim.srgb[r].start + sim.idx[x], row = { label: label, kind: "node", target: x, index: sim.idx[x], ops: [] };
      if (x === r) row.ops.push({ op: "next", nh: null, out: null });
      else (sim.t[r].nexts[x] || []).forEach(function (nh) {
        if (nh === x && sim.php) row.ops.push({ op: "pop", nh: nh, out: null, php: true });
        else row.ops.push({ op: "swap", nh: nh, out: sim.srgb[nh].start + sim.idx[x] });
      });
      rows.push(row);
    });
    Object.keys(sim.adjOwner[r]).map(Number).sort(function (a, b) { return a - b; }).forEach(function (lab) {
      var v = sim.adjOwner[r][lab];
      rows.push({ label: lab, kind: "adj", target: v, ops: [{ op: "adj", nh: v, out: null }] });
    });
    return rows;
  }

  // ------------------------------------------------------------------ forwarding
  /**
   * sends a packet from src with the segment list segs; every ECMP next hop is followed (equal split: prob = 1/k per choice).
   * Returns {stack, branches: [{status: "delivered" | "dropped", at, why, path, hops, cost, prob}], delivered (probability), endpoint (end of the last segment)}.
   * hop: {at, in (labels on arrival, top first; [] at the ingress), ops: [text], to, out (labels on the wire), kind, ecmp: [k, n]}.
   */
  function forward(sim, src, segs) {
    var stack0 = stackFor(sim, src, segs), branches = [], N = sim.routers.length, limit = 4 * N + 4 * segs.length + 8;
    function done(b) { branches.push(b); }
    function visit(at, stack, hops, path, prob, ingress) {
      var ops = [], inStack = ingress ? [] : stack.slice();
      if (ingress) ops.push(stack.length ? "push " + stack.length + " label" + (stack.length > 1 ? "s" : "") + " [" + stack.join(" | ") + "] (the label of each segment is the one expected by the router that processes it)" : "no segment: the packet is forwarded as plain IP");
      if (hops.length > limit) { done({ status: "dropped", at: at, why: "the packet travels for too long (a loop)", path: path, hops: hops, prob: prob }); return; }
      for (var guard = 0; guard < 50; guard++) {
        if (!stack.length) { ops.push("no label left: the packet is delivered to " + at); hops = hops.concat([{ at: at, in: inStack, ops: ops, to: null, out: [], kind: "deliver" }]); done({ status: "delivered", at: at, path: path, hops: hops, prob: prob }); return; }
        var top = stack[0], m = lookup(sim, at, top), rest = stack.slice(1);
        if (m.kind === "node" && m.target === at) { ops.push("NEXT: pop " + top + " (" + at + " is the endpoint of the Node-SID)"); stack = rest; continue; }
        if (m.kind === "node") {
          var nexts = sim.t[at].nexts[m.target] || [];
          if (!nexts.length) { fail(at, "no route to " + m.target + " (Node-SID " + top + ")", ops, inStack, hops, path, prob); return; }
          nexts.forEach(function (nh) {
            var pop = nh === m.target && sim.php, out = pop ? rest : [sim.srgb[nh].start + m.index].concat(rest), o2 = ops.slice();
            o2.push(pop ? "pop " + top + " (penultimate hop popping: " + nh + " is the endpoint of the Node-SID of " + m.target + ")" : "swap " + top + " → " + out[0] + " (Node-SID of " + m.target + ", index " + m.index + ", in the SRGB of " + nh + ")");
            if (nexts.length > 1) o2.push("ECMP: " + nexts.length + " equal-cost next hops towards " + m.target + " (" + nexts.join(", ") + ")");
            var hop = { at: at, in: inStack, ops: o2, to: nh, out: out, kind: pop ? "pop" : "swap", ecmp: [nexts.indexOf(nh) + 1, nexts.length] };
            visit(nh, out, hops.concat([hop]), path.concat([nh]), prob / nexts.length, false);
          });
          return;
        }
        if (m.kind === "adj") {
          var o3 = ops.slice(); o3.push("pop " + top + " (Adjacency-SID of " + at + " towards " + m.to + "): send on the adjacency " + at + "→" + m.to);
          var hop2 = { at: at, in: inStack, ops: o3, to: m.to, out: rest, kind: "adj" };
          visit(m.to, rest, hops.concat([hop2]), path.concat([m.to]), prob, false);
          return;
        }
        var why = m.kind === "noindex" ? "the label " + top + " is in the SRGB of " + at + " (index " + m.index + ") but no router has the Node-SID index " + m.index : "the label " + top + " is neither in the SRGB of " + at + " nor one of its Adjacency-SIDs";
        var ow = adjOwners(sim, top);
        if (ow.length) why += "; it is the Adjacency-SID of " + ow.map(function (x) { return x.router + "→" + x.to; }).join(", ") + ": it must be processed by that router";
        fail(at, why, ops, inStack, hops, path, prob);
        return;
      }
    }
    function fail(at, why, ops, inStack, hops, path, prob) {
      ops.push("DROP: " + why);
      done({ status: "dropped", at: at, why: why, path: path, hops: hops.concat([{ at: at, in: inStack, ops: ops, to: null, out: [], kind: "drop" }]), prob: prob });
    }
    visit(src, stack0, [], [src], 1, true);
    var del = 0;
    branches.forEach(function (b) { var c = 0; for (var i = 0; i + 1 < b.path.length; i++) c += cost(sim, b.path[i], b.path[i + 1]); b.cost = c; if (b.status === "delivered") del += b.prob; });
    return { stack: stack0, segs: segs, branches: branches, delivered: del, endpoint: segs.length ? endpoint(segs[segs.length - 1]) : src };
  }

  /** the IGP distance from x to y (Infinity if unreachable) */
  function dist(sim, x, y) { var d = sim.t[x].dist[y]; return d === undefined ? Infinity : d; }

  ProtoDemo.srMpls = {
    DEFAULT_LINKS: DEFAULT_LINKS, DEFAULT_POSITIONS: DEFAULT_POSITIONS, DEFAULT_SRGB: DEFAULT_SRGB, ADJ_BASE: ADJ_BASE,
    makeSim: makeSim, parseSegments: parseSegments, segText: segText, segsText: segsText, stackFor: stackFor, lookup: lookup, adjOwners: adjOwners, ilm: ilm, forward: forward, dist: dist, endpoint: endpoint
  };

  // ------------------------------------------------------------------ the page
  var CSS = [
    ".sm-box{border:1px solid rgba(128,128,128,.45);border-radius:8px;padding:.3em .7em;margin:.5em 0;font-size:.9em}",
    ".fr-link.sm-used .rt-vis{stroke:#1f6feb;stroke-width:7}.fr-link.sm-used .fr-ah{fill:#1f6feb}.fr-node.sm-src .rt-circ{stroke:#1a8f3c;stroke-width:7}.fr-node.sm-dst .rt-circ{stroke:#1f6feb;stroke-width:7}.fr-node.sm-drop .rt-circ{stroke:var(--rt-news);stroke-width:7;stroke-dasharray:5 4}.fr-node{cursor:pointer}",
    ".sm-chip rect{fill:#1f6feb;stroke:Canvas;stroke-width:1}.sm-chip text{fill:#fff!important;font-size:10.5px;font-weight:700;font-family:ui-monospace,Menlo,Consolas,monospace}",
    ".sm-seg{display:inline-block;margin:.1em .2em;padding:.1em .6em;border:1px solid rgba(128,128,128,.6);border-radius:12px;background:transparent;font:inherit;cursor:pointer}.sm-seg:hover,.sm-seg:focus{border-color:var(--rt-msg)}.sm-seg small{opacity:.7;margin-left:.3em}",
    ".sm-seg.sm-adj{border-style:dashed}.sm-segs-in{font-family:ui-monospace,Menlo,Consolas,monospace;width:100%;box-sizing:border-box;padding:.25em .4em}",
    ".sm-lab{font-family:ui-monospace,Menlo,Consolas,monospace;font-weight:700}.sm-hit td{background:rgba(31,111,235,.18)}.sm-drop-t{color:var(--rt-news);font-weight:700}.sm-ok{color:var(--rt-up);font-weight:700}",
    ".sm-t{border-collapse:collapse;font-size:.86em;margin:.2em 0;width:100%}.sm-t th,.sm-t td{border:1px solid rgba(128,128,128,.35);padding:.1em .45em;text-align:left;vertical-align:top}",
    ".sm-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:.5em}.sm-card{border:1px solid rgba(128,128,128,.45);border-radius:8px;padding:.2em .6em}"
  ].join("\n");
  function injectCss() {
    if (F.injectCss) F.injectCss();
    if (typeof document === "undefined" || document.getElementById("sm-css")) return;
    var st = document.createElement("style"); st.id = "sm-css"; st.textContent = CSS; document.head.appendChild(st);
  }
  var FIELDS = [
    { key: "links", label: "Links with their cost: A-B:2 (both directions) or A-B:2/5, … (up to 8 routers)", attr: "links", def: DEFAULT_LINKS, wide: 1 },
    { key: "positions", label: "Positions (optional): A:x,y; B:x,y; … in a 700 × 360 area", attr: "positions", def: null, wide: 1 },
    { key: "srgb", label: "SRGB of the routers (default 16000+8000): E=17000+1000, C=20000+1000", attr: "srgb", def: "", wide: 1 },
    { key: "sids", label: "Node-SID indices (default 1, 2, … in alphabetical order): A=1, B=2", attr: "sids", def: "", wide: 1 },
    { key: "php", label: "Penultimate hop popping", attr: "php", def: "yes", select: [["yes", "yes: the router before the endpoint pops the label"], ["no", "no: the endpoint pops it"]] },
    { key: "adjbase", label: "First Adjacency-SID label (outside the SRGBs)", attr: "adjbase", def: "24000" },
    { key: "src", label: "Ingress router (or click a router)", attr: "src", def: "" },
    { key: "segments", label: "Segment list: a router is its Node-SID, X>Y is the Adjacency-SID of X towards Y", attr: "segments", def: "F", wide: 1 }
  ];

  function mountSR(el, opts) {
    if (!base.injectCss || !F.parseNet) { el.textContent = "The segment routing demo needs routing.js and frr.js (load them before sr_mpls.js)."; return; }
    injectCss();
    opts = opts || {};
    var vals = {}, inputs = {};
    FIELDS.forEach(function (f) { var v = opts[f.key]; if (v === undefined) { var a = el.getAttribute("data-" + f.attr); if (a !== null) v = a; } vals[f.key] = v === undefined ? f.def : v; });
    if (vals.positions === null) vals.positions = vals.links === DEFAULT_LINKS ? DEFAULT_POSITIONS : "";
    el.innerHTML = ""; el.classList.add("rt");
    var controls = document.createElement("div"), srcSel = null; controls.className = "rt-controls";
    FIELDS.forEach(function (f) {
      if (f.key === "src" || f.key === "segments") return;
      var lab = document.createElement("label"); lab.textContent = f.label; if (f.wide) lab.className = "rt-wide";
      var inp;
      if (f.select) { inp = document.createElement("select"); f.select.forEach(function (o) { var op = document.createElement("option"); op.value = o[0]; op.textContent = o[1]; inp.appendChild(op); }); }
      else { inp = document.createElement("input"); inp.type = "text"; }
      inp.value = vals[f.key] === null ? "" : vals[f.key];
      if (f.select && inp.value !== String(vals[f.key])) inp.value = f.def;
      lab.appendChild(inp); controls.appendChild(lab); inputs[f.key] = inp; inp.addEventListener("change", reset);
    });
    inputs.src = { value: vals.src || "" };   // the ingress is chosen in the page (select, click on a router)
    var det = document.createElement("details"), sum = document.createElement("summary"); sum.textContent = "Network configuration (can be edited)"; det.appendChild(sum); det.appendChild(controls);
    var hint = document.createElement("div"); hint.className = "rt-small";
    hint.innerHTML = "<b>Segment routing with MPLS</b> (RFC 8402, RFC 8660). The IGP has converged (ECMP everywhere). Every router has a <b>Node-SID</b> (an index; the label is the index + the start of the SRGB of the router that processes it) and an <b>Adjacency-SID</b> per adjacency (a local label). " +
      "<b>Click a router</b> to make it the ingress, then build the <b>segment list</b> with the buttons (or type it): the ingress pushes one label per segment; a Node-SID follows the shortest paths (all the ECMP branches are drawn), an Adjacency-SID forces one link. " +
      "The result shows what every router does with the labels (<b>swap</b>, <b>pop</b>, penultimate hop popping, <b>NEXT</b>).";
    var err = document.createElement("div"); err.className = "rt-err";
    var ctl = document.createElement("div"); ctl.className = "sm-box";
    var srcLab = document.createElement("label"); srcLab.textContent = "Ingress router: "; srcSel = document.createElement("select"); srcLab.appendChild(srcSel);
    var segIn = document.createElement("input"); segIn.type = "text"; segIn.className = "sm-segs-in"; segIn.setAttribute("aria-label", "Segment list"); segIn.value = vals.segments;
    var segLab = document.createElement("div"); segLab.className = "rt-small"; segLab.textContent = "Segment list (first segment first):";
    var pal = document.createElement("div"), act = document.createElement("div"), segErr = document.createElement("div"); segErr.className = "rt-err";
    var bUndo = document.createElement("button"), bClear = document.createElement("button");
    bUndo.type = bClear.type = "button"; bUndo.textContent = "Remove the last segment"; bClear.textContent = "Clear";
    act.appendChild(bUndo); act.appendChild(document.createTextNode(" ")); act.appendChild(bClear);
    [srcLab, segLab, segIn, segErr, pal, act].forEach(function (x) { ctl.appendChild(x); });
    var netDiv = document.createElement("div"), res = document.createElement("div"), sidDiv = document.createElement("div"), tabDiv = document.createElement("div");
    [det, hint, err, ctl, netDiv, res, sidDiv, tabDiv].forEach(function (x) { el.appendChild(x); });

    var sim = null, src = null, segs = [], result = null;
    function lab(n) { return "<span class='sm-lab'>" + n + "</span>"; }
    function stackHtml(a) { return a.length ? a.map(lab).join(" | ") : "<i>no label</i>"; }
    function reset() {
      var o = {}; Object.keys(inputs).forEach(function (k) { o[k] = inputs[k].value; });
      var r = makeSim(o);
      if (r.errors.length) { err.textContent = r.errors.join("\n"); return; }
      err.textContent = ""; sim = r.sim;
      srcSel.innerHTML = sim.routers.map(function (x) { return "<option>" + esc(x) + "</option>"; }).join("");
      src = sim.routers.indexOf(inputs.src.value) >= 0 ? inputs.src.value : (sim.routers.indexOf(vals.src) >= 0 ? vals.src : sim.routers[0]);
      inputs.src.value = src; srcSel.value = src;
      netDiv.innerHTML = F.svgOf(sim.net);
      var ps = parseSegments(sim, segIn.value); segs = ps.segs; segErr.textContent = ps.errors.join("\n");
      refresh();
    }
    function setSegs(list) { segs = list; segIn.value = segsText(segs); segErr.textContent = ""; refresh(); }
    function palette() {
      var e = segs.length ? endpoint(segs[segs.length - 1]) : src, h = ["<div class='rt-small'>Add a segment (processed by <b>" + esc(e) + "</b>" + (segs.length ? ", the endpoint of the previous one" : ", the ingress") + "): "];
      h.push("</div><div>");
      sim.routers.forEach(function (x) { h.push("<button type='button' class='sm-seg' data-seg='" + esc(x) + "' title='Node-SID of " + esc(x) + ": index " + sim.idx[x] + "'>" + esc(x) + "<small>" + (sim.srgb[e].start + sim.idx[x]) + "</small></button>"); });
      Object.keys(sim.adj[e]).sort().forEach(function (v) { h.push("<button type='button' class='sm-seg sm-adj' data-seg='" + esc(e + ">" + v) + "' title='Adjacency-SID of " + esc(e) + " towards " + esc(v) + "'>" + esc(e) + "&gt;" + esc(v) + "<small>" + sim.adj[e][v] + "</small></button>"); });
      h.push("</div>");
      pal.innerHTML = h.join("");
    }
    function draw() {
      var svg = netDiv.querySelector("svg"); if (!svg) return;
      Array.prototype.forEach.call(svg.querySelectorAll(".fr-link"), function (g) { g.setAttribute("class", "fr-link"); });
      Array.prototype.forEach.call(svg.querySelectorAll(".fr-node"), function (g) { g.setAttribute("class", "fr-node"); });
      var old = svg.querySelector(".sm-chips"); if (old) old.parentNode.removeChild(old);
      function cls(sel, c) { var g = svg.querySelector(sel); if (g) g.classList.add(c); }
      var chips = {}, order = [];
      result.branches.forEach(function (b) {
        b.hops.forEach(function (h) {
          if (!h.to) return;
          cls('.fr-link[data-e="' + F.edgeKey(h.at, h.to) + '"]', "sm-used");
          var k = h.at + ">" + h.to; if (!chips[k]) { chips[k] = h; order.push(k); }
        });
        if (b.status === "dropped") cls('.fr-node[data-r="' + b.at + '"]', "sm-drop"); else cls('.fr-node[data-r="' + b.at + '"]', "sm-dst");
      });
      cls('.fr-node[data-r="' + src + '"]', "sm-src");
      var o = ['<g class="sm-chips" style="pointer-events:none">'];
      order.forEach(function (k) {
        var h = chips[k], p = sim.net.pos[h.at], q = sim.net.pos[h.to], dx = q.x - p.x, dy = q.y - p.y, len = Math.sqrt(dx * dx + dy * dy) || 1, nx = -dy / len, ny = dx / len;
        var tx = h.out.length ? h.out.join(" | ") : "no label", w = tx.length * 6.4 + 10, cx = p.x + dx * 0.55 + nx * 15, cy = p.y + dy * 0.55 + ny * 15;
        o.push('<g class="sm-chip" transform="translate(' + cx + "," + cy + ')"><rect x="' + (-w / 2) + '" y="-9" width="' + w + '" height="16" rx="4"/><text x="0" y="3" text-anchor="middle">' + esc(tx) + "</text></g>");
      });
      o.push("</g>");
      svg.insertAdjacentHTML("beforeend", o.join(""));
    }
    function resultHtml() {
      var r = result, h = [], dst = r.endpoint, igp = dist(sim, src, dst);
      h.push("<div class='sm-box sm-sum'><b>Ingress " + esc(src) + "</b>, segment list <span class='sm-lab'>" + (segs.length ? esc(segsText(segs)) : "(empty)") + "</span>: the ingress pushes " + (r.stack.length ? stackHtml(r.stack) + " <span class='rt-small'>(top first; the label of each segment is the one expected by the router that processes it)</span>" : "no label") + ". ");
      var nd = r.branches.filter(function (b) { return b.status === "delivered"; }).length;
      h.push(r.branches.length + (r.branches.length === 1 ? " path" : " paths (ECMP)") + ", " + (Math.abs(r.delivered - 1) < 1e-9 ? "<span class='sm-ok'>all delivered</span>" : r.delivered > 0 ? "<span class='sm-drop-t'>" + Math.round(100 * r.delivered) + " % of the flows delivered</span>" : "<span class='sm-drop-t'>dropped</span>") +
        (nd ? " at " + esc(r.branches.filter(function (b) { return b.status === "delivered"; })[0].at) : "") + ". ");
      var costs = r.branches.filter(function (b) { return b.status === "delivered"; }).map(function (b) { return b.cost; }).filter(function (c, i, a) { return a.indexOf(c) === i; }).sort(function (a, b) { return a - b; });
      if (costs.length && segs.length) h.push("Cost " + costs.join(" or ") + "; IGP shortest path " + esc(src) + "→" + esc(dst) + ": " + (igp === Infinity ? "unreachable" : igp) + (costs[0] > igp ? " <span class='rt-small'>(the segment list steers the packet away from the shortest path)</span>" : "") + ".");
      h.push("</div>");
      r.branches.forEach(function (b, i) {
        h.push("<details class='sm-box' open><summary><b>Path " + (i + 1) + "</b>" + (r.branches.length > 1 ? " (" + Math.round(100 * b.prob) + " % of the flows)" : "") + ": " + b.path.map(esc).join(" → ") + ", cost " + b.cost + ": " + (b.status === "delivered" ? "<span class='sm-ok'>delivered at " + esc(b.at) + "</span>" : "<span class='sm-drop-t'>dropped at " + esc(b.at) + "</span>") + "</summary>");
        h.push("<table class='sm-t'><tr><th>router</th><th>labels received</th><th>operation</th><th>labels sent</th><th>next hop</th></tr>");
        b.hops.forEach(function (x) {
          h.push("<tr><td><b>" + esc(x.at) + "</b></td><td>" + (x.in.length ? stackHtml(x.in) : "<i>IP packet</i>") + "</td><td>" + x.ops.map(function (t) { return /^DROP/.test(t) ? "<span class='sm-drop-t'>" + esc(t) + "</span>" : esc(t); }).join("<br>") + "</td><td>" + (x.to ? stackHtml(x.out) : "") + "</td><td>" + (x.to ? esc(x.to) : "") + "</td></tr>");
        });
        h.push("</table></details>");
      });
      return h.join("");
    }
    function sidHtml() {
      var h = ["<details class='sm-box'><summary><b>Segment identifiers</b> (SRGB, Node-SID, Adjacency-SIDs)</summary><table class='sm-t'><tr><th>router</th><th>SRGB</th><th>Node-SID index</th><th>label of its Node-SID (in its own SRGB)</th><th>Adjacency-SIDs (local labels)</th></tr>"];
      sim.routers.forEach(function (x) {
        h.push("<tr><td><b>" + esc(x) + "</b></td><td>" + sim.srgb[x].start + "–" + (sim.srgb[x].start + sim.srgb[x].size - 1) + "</td><td>" + sim.idx[x] + "</td><td>" + lab(sim.srgb[x].start + sim.idx[x]) + "</td><td>" + Object.keys(sim.adj[x]).sort().map(function (v) { return esc(x) + "→" + esc(v) + ": " + lab(sim.adj[x][v]); }).join(", ") + "</td></tr>");
      });
      return h.join("") + "</table></details>";
    }
    function tablesHtml() {
      var used = {};
      result.branches.forEach(function (b) { b.hops.forEach(function (x, i) { var top = i === 0 ? result.stack[0] : x.in[0]; if (top !== undefined) used[x.at + "/" + top] = true; }); });
      var h = ["<details class='sm-box'><summary><b>Label tables</b> of the routers (the labels used by the packet are highlighted)</summary><div class='sm-cards'>"];
      sim.routers.forEach(function (x) {
        h.push("<div class='sm-card'><b>" + esc(x) + "</b> <span class='rt-small'>SRGB " + sim.srgb[x].start + "–" + (sim.srgb[x].start + sim.srgb[x].size - 1) + "</span><table class='sm-t'><tr><th>label</th><th>meaning</th><th>action</th></tr>");
        ilm(sim, x).forEach(function (row) {
          var acts = row.ops.map(function (o) { return o.op === "next" ? "NEXT: pop (endpoint)" : o.op === "pop" ? "pop, to " + esc(o.nh) + " (PHP)" : o.op === "swap" ? "swap → " + o.out + ", to " + esc(o.nh) : "pop, to " + esc(o.nh) + " (adjacency)"; }).join("<br>");
          h.push("<tr class='" + (used[x + "/" + row.label] ? "sm-hit" : "") + "'><td>" + lab(row.label) + "</td><td>" + (row.kind === "node" ? "Node-SID " + esc(row.target) + " (index " + row.index + ")" : "Adj-SID " + esc(x) + "→" + esc(row.target)) + "</td><td>" + (acts || "<i>no route</i>") + "</td></tr>");
        });
        h.push("</table></div>");
      });
      return h.join("") + "</div></details>";
    }
    function refresh() {
      palette();
      result = forward(sim, src, segs);
      res.innerHTML = resultHtml(); sidDiv.innerHTML = sidHtml(); tabDiv.innerHTML = tablesHtml();
      draw();
    }
    srcSel.addEventListener("change", function () { src = srcSel.value; inputs.src.value = src; refresh(); });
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

  ProtoDemo.srMplsMount = mountSR;
  ProtoDemo.protocols["sr-mpls"] = mountSR;
})(typeof window !== "undefined" ? window : this);

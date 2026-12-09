/*
 * Spanning Tree Protocol (IEEE 802.1D-1998) as in the Linux bridge (kernel mode, net/bridge/br_stp*.c), WITHOUT the timers: the user drives the protocol by clicking.
 * (The variant with a clock and all the timers is stp_clock.js, `stp-clock`.)
 *
 * The decision functions are those of the kernel (br_root_selection, br_designated_port_selection, br_port_state_selection, br_make_forwarding / br_make_blocking, br_transmit_config,
 * br_received_config_bpdu, br_supersedes_port_info, br_topology_change_detection, br_stp_enable_port / disable_port, br_stp_set_bridge_priority, ...); the Linux port states are used: blocking,
 * listening, learning, forwarding (and disabled when the link is down).
 *
 * What replaces the timers:
 *   - hello timer: a click on a bridge makes its designated ports send a Config BPDU (a non-root bridge normally only relays the BPDUs it receives on its root port: it is allowed, the message age
 *     is then the one of its root port + 1);
 *   - the BPDUs wait in a queue (they are "in flight") until the user delivers them (one, or all);
 *   - forward delay timer: a click on a listening / learning port (or on a button for all the ports) makes the forward delay expire: listening -> learning -> forwarding;
 *   - message age timer (max age): a button of the port makes the stored information expire (the neighbour stopped sending BPDUs: root or link failed);
 *   - TCN timer: a button transmits a TCN BPDU from the chosen bridge on its root port (a topology change is only detected, the TCN is not sent automatically); the acknowledgement (TCA flag)
 *     is sent at once by the designated bridge, as in the kernel;
 *   - topology change timer: a button of the root makes it expire (the TC flag is cleared; it follows in the BPDUs the root sends later);
 *   - hold timer: not simulated (a BPDU is always sent at once).
 * Point-to-point links only (several links between the same two bridges are allowed). Not simulated: MAC learning and the forwarding of data frames, ageing, RSTP, VLANs, shared segments.
 *
 * Depends on routing.js (injectCss). The logic is in ProtoDemo.stp (tests/stp.js).
 */
(function (global) {
  "use strict";
  var ProtoDemo = global.ProtoDemo || (global.ProtoDemo = { protocols: {} });
  var base = ProtoDemo.routing || {};

  var DEFAULT_LINKS = "B1-B2:19, B1-B3:19, B2-B3:19, B2-B4:19, B3-B5:19, B4-B5:19";
  var DEFAULT_POSITIONS = "B1:100,180; B2:250,70; B3:250,290; B4:450,70; B5:450,290";
  var DEFAULT_COST = 19, DEFAULT_PRIO = 32768, PORT_PRIO = 128, MESSAGE_AGE_INCR = 1;

  function hex(n, w) { var s = n.toString(16); while (s.length < w) s = "0" + s; return s; }
  function bidStr(prio, mac) { return hex(prio, 4) + "." + mac.replace(/:/g, "").toLowerCase(); }
  function portIdStr(id) { return hex(id, 4); }

  // ------------------------------------------------------------------ parsing
  function parseTopology(linksText, posText) {
    var errors = [], links = [], bridges = [];
    String(linksText || "").split(/[,;\n]+/).forEach(function (item) {
      item = item.trim(); if (!item) return;
      var m = /^([A-Za-z][A-Za-z0-9]*)\s*-\s*([A-Za-z][A-Za-z0-9]*)\s*(?::\s*(\d+)\s*(?:\/\s*(\d+))?)?$/.exec(item);
      if (!m) { errors.push("Links: expected 'B1-B2:cost' (cost optional; 'B1-B2:19/100' = cost of the port of B1 / of B2), got '" + item + "'"); return; }
      if (m[1] === m[2]) { errors.push("Links: " + item + " connects a bridge to itself"); return; }
      var c1 = m[3] === undefined ? DEFAULT_COST : parseInt(m[3], 10), c2 = m[4] === undefined ? c1 : parseInt(m[4], 10);
      if (!(c1 >= 1 && c1 <= 65535 && c2 >= 1 && c2 <= 65535)) { errors.push("Links: the path cost of " + m[1] + "-" + m[2] + " must be between 1 and 65535"); return; }
      [m[1], m[2]].forEach(function (b) { if (bridges.indexOf(b) < 0) bridges.push(b); });
      links.push({ a: m[1], b: m[2], c1: c1, c2: c2 });
    });
    if (!links.length && !errors.length) errors.push("Links: give at least one link");
    if (bridges.length > 8) errors.push("At most 8 bridges");
    bridges.sort();
    var pos = {}, ok = false;
    if (posText) {
      ok = true;
      String(posText).split(/;+/).forEach(function (item) {
        item = item.trim(); if (!item) return;
        var m = /^([A-Za-z][A-Za-z0-9]*)\s*:\s*(\d+)\s*,\s*(\d+)$/.exec(item);
        if (!m) { errors.push("Positions: expected 'B1:x,y', got '" + item + "'"); ok = false; return; }
        pos[m[1]] = { x: +m[2], y: +m[3] };
      });
      bridges.forEach(function (b) { if (!pos[b]) ok = false; });
    }
    if (!ok) { pos = {}; bridges.forEach(function (b, k) { var ang = -Math.PI / 2 + 2 * Math.PI * k / bridges.length; pos[b] = { x: Math.round(350 + 250 * Math.cos(ang)), y: Math.round(180 + 130 * Math.sin(ang)) }; }); }
    var cnt = {};
    links.forEach(function (l, k) { var key = l.a < l.b ? l.a + "-" + l.b : l.b + "-" + l.a; l.par = cnt[key] = (cnt[key] === undefined ? 0 : cnt[key] + 1); l.id = k; l.key = key; });
    links.forEach(function (l) { l.npar = cnt[l.key] + 1; });
    return { bridges: bridges, links: links, pos: pos, errors: errors };
  }
  function parseMap(text, what, check) {
    var out = {}, errors = [];
    String(text || "").split(/[;\n]+/).forEach(function (item) {
      item = item.trim(); if (!item) return;
      var m = /^([A-Za-z][A-Za-z0-9]*)\s*:\s*(\S+)$/.exec(item);
      if (!m) { errors.push(what + ": expected 'B1: value', got '" + item + "'"); return; }
      var e = check(m[2]); if (e) { errors.push(what + ": " + m[1] + ": " + e); return; }
      out[m[1]] = m[2];
    });
    return { map: out, errors: errors };
  }

  // ------------------------------------------------------------------ simulation
  function makeSim(o) {
    o = o || {};
    var topo = parseTopology(o.links === undefined ? DEFAULT_LINKS : o.links, o.positions === undefined ? (o.links === undefined ? DEFAULT_POSITIONS : "") : o.positions), errors = topo.errors.slice();
    var pr = parseMap(o.priorities, "Priorities", function (v) { var n = /^\d+$/.test(v) ? parseInt(v, 10) : -1; return n >= 0 && n <= 65535 ? null : "expected a priority between 0 and 65535"; });
    var mc = parseMap(o.macs, "MACs", function (v) { return /^([0-9a-fA-F]{2}:){5}[0-9a-fA-F]{2}$/.test(v) ? null : "expected a MAC address 02:00:00:00:00:01"; });
    errors = errors.concat(pr.errors, mc.errors);
    function num(v, def, lo, hi, name) { if (v === undefined || v === null || v === "") return def; var n = /^\d+$/.test(String(v).trim()) ? parseInt(v, 10) : -1; if (n < lo || n > hi) { errors.push(name + ": expected a number of seconds between " + lo + " and " + hi); return def; } return n; }
    var hello = num(o.hello, 2, 1, 10, "Hello time"), maxAge = num(o.maxAge, 20, 6, 40, "Max age"), fd = num(o.forwardDelay, 15, 2, 30, "Forward delay");
    if (!errors.length) {
      if (2 * (fd - 1) < maxAge) errors.push("Timers: 802.1D requires 2 × (forward delay - 1) ≥ max age (here 2 × " + (fd - 1) + " < " + maxAge + ")");
      if (maxAge < 2 * (hello + 1)) errors.push("Timers: 802.1D requires max age ≥ 2 × (hello time + 1) (here " + maxAge + " < " + 2 * (hello + 1) + ")");
    }
    Object.keys(pr.map).concat(Object.keys(mc.map)).forEach(function (b) { if (topo.bridges.indexOf(b) < 0) errors.push("Unknown bridge " + b); });
    if (errors.length) return { errors: errors, sim: null };
    var sim = { rcv: 0, bridges: {}, order: topo.bridges.slice(), links: topo.links, pos: topo.pos, queue: [], lines: [], bpduId: 0, params: { hello: hello, maxAge: maxAge, forwardDelay: fd } };
    topo.bridges.forEach(function (name, i) {
      var mac = mc.map[name] || "02:00:00:00:00:" + hex(i + 1, 2), prio = pr.map[name] === undefined ? DEFAULT_PRIO : parseInt(pr.map[name], 10), id = bidStr(prio, mac);
      sim.bridges[name] = { name: name, mac: mac.toLowerCase(), prio: prio, bridge_id: id, designated_root: id, root_path_cost: 0, root_port: 0, max_age: maxAge, hello_time: hello, forward_delay: fd,
        bridge_max_age: maxAge, bridge_hello_time: hello, bridge_forward_delay: fd, topology_change: 0, topology_change_detected: 0, tcTimerPending: false, ports: [] };
    });
    topo.links.forEach(function (l) {
      var A = sim.bridges[l.a], B = sim.bridges[l.b];
      function mk(br, no, cost) { return { no: no, name: "eth" + (no - 1), priority: PORT_PRIO, port_id: (PORT_PRIO << 8) | no, path_cost: cost, state: "disabled", designated_root: br.designated_root, designated_cost: 0, designated_bridge: br.bridge_id, designated_port: (PORT_PRIO << 8) | no, topology_change_ack: 0, config_pending: 0, link: l.id, bridge: br.name, up: true, lastBpdu: null, msgAge: 0, msgAgePending: false, fdPending: false, lastRecord: -1 }; }
      var pa = mk(A, A.ports.length + 1, l.c1), pb = mk(B, B.ports.length + 1, l.c2);
      pa.peer = { bridge: B.name, port: pb.no }; pb.peer = { bridge: A.name, port: pa.no };
      A.ports.push(pa); B.ports.push(pb); l.up = true; l.pa = pa.no; l.pb = pb.no;
    });
    sim.order.forEach(function (n) { enableBridge(sim, sim.bridges[n]); });
    return { errors: [], sim: sim };
  }

  // ---- helpers
  function L(sim, kind, b, p, text) { sim.lines.push({ kind: kind, bridge: b ? b.name : null, port: p ? p.name : null, text: text }); }
  function pn(b, p) { return b.name + " " + p.name; }
  function isRoot(b) { return b.bridge_id === b.designated_root; }
  function isDesignatedPort(b, p) { return p.designated_bridge === b.bridge_id && p.designated_port === p.port_id; }
  function isDesignatedForSomePort(b) { return b.ports.some(function (p) { return p.state !== "disabled" && p.designated_bridge === b.bridge_id; }); }
  function portNo(b, no) { return no ? b.ports[no - 1] : null; }
  function setState(sim, b, p, st, why) { var old = p.state; p.state = st; L(sim, "state", b, p, pn(b, p) + ": " + old + " → " + st + (why ? " (" + why + ")" : "")); }

  // ---- BPDUs
  function bpduText(x) {
    if (x.type === "tcn") return "TCN BPDU (topology change notification)";
    var fl = [];
    if (x.tc) fl.push("TC"); if (x.tca) fl.push("TCA");
    return "Config BPDU: root " + x.root + " cost " + x.cost + " bridge " + x.bridge + " port " + portIdStr(x.port) + " age " + x.age + " max-age " + x.max_age + " hello " + x.hello + " fd " + x.fd + " flags " + (fl.length ? fl.join("+") : "none");
  }
  function send(sim, b, p, bpdu) {
    if (p.state === "disabled" || !p.up) return false;
    var peer = sim.bridges[p.peer.bridge];
    bpdu.id = ++sim.bpduId;
    sim.queue.push({ id: bpdu.id, from: { bridge: b.name, port: p.no }, to: { bridge: peer.name, port: p.peer.port }, bpdu: bpdu, link: p.link });
    L(sim, "send", b, p, pn(b, p) + " sends " + bpduText(bpdu) + " to " + peer.name + " " + peer.ports[p.peer.port - 1].name + " (it is in flight).");
    return true;
  }
  function transmitConfig(sim, b, p) {
    var x = { type: "config", root: b.designated_root, cost: b.root_path_cost, bridge: b.bridge_id, port: p.port_id, age: 0, max_age: b.max_age, hello: b.hello_time, fd: b.forward_delay, tc: b.topology_change, tca: p.topology_change_ack };
    if (!isRoot(b)) { var rp = portNo(b, b.root_port); x.age = (rp ? rp.msgAge : 0) + MESSAGE_AGE_INCR; }
    if (x.age < b.max_age) { send(sim, b, p, x); p.topology_change_ack = 0; p.config_pending = 0; }
    else L(sim, "drop", b, p, pn(b, p) + ": the message age (" + x.age + ") reaches the max age (" + b.max_age + "): the BPDU is not sent.");
  }
  function configBpduGeneration(sim, b) { b.ports.forEach(function (p) { if (p.state !== "disabled" && isDesignatedPort(b, p)) transmitConfig(sim, b, p); }); }
  function transmitTcn(sim, b) {
    var p = portNo(b, b.root_port);
    if (!p) return false;
    return send(sim, b, p, { type: "tcn" });
  }

  // ---- information about the root and the designated ports
  function becomeDesignatedPort(b, p) { p.designated_root = b.designated_root; p.designated_cost = b.root_path_cost; p.designated_bridge = b.bridge_id; p.designated_port = p.port_id; }
  function shouldBecomeRootPort(b, p, root_port) {
    if (p.state === "disabled" || isDesignatedPort(b, p)) return false;
    if (b.bridge_id <= p.designated_root) return false;
    if (!root_port) return true;
    var rp = portNo(b, root_port);
    if (p.designated_root < rp.designated_root) return true; else if (p.designated_root > rp.designated_root) return false;
    var a = p.designated_cost + p.path_cost, c = rp.designated_cost + rp.path_cost;
    if (a < c) return true; else if (a > c) return false;
    if (p.designated_bridge < rp.designated_bridge) return true; else if (p.designated_bridge > rp.designated_bridge) return false;
    if (p.designated_port < rp.designated_port) return true; else if (p.designated_port > rp.designated_port) return false;
    return p.port_id < rp.port_id;
  }
  function rootSelection(sim, b) {
    var root_port = 0, oldRp = b.root_port, oldRoot = b.designated_root, oldCost = b.root_path_cost;
    b.ports.forEach(function (p) { if (shouldBecomeRootPort(b, p, root_port)) root_port = p.no; });
    b.root_port = root_port;
    if (!root_port) { b.designated_root = b.bridge_id; b.root_path_cost = 0; }
    else { var p = portNo(b, root_port); b.designated_root = p.designated_root; b.root_path_cost = p.designated_cost + p.path_cost; }
    if (oldRp !== b.root_port || oldRoot !== b.designated_root || oldCost !== b.root_path_cost)
      L(sim, "info", b, null, b.name + ": root selection: " + (root_port ? "root port " + portNo(b, root_port).name + ", root bridge " + b.designated_root + ", root path cost " + b.root_path_cost : "no root port: " + b.name + " is the root bridge (" + b.designated_root + ")") + ".");
  }
  function shouldBecomeDesignatedPort(b, p) {
    if (isDesignatedPort(b, p)) return true;
    if (p.designated_root !== b.designated_root) return true;
    if (b.root_path_cost < p.designated_cost) return true; else if (b.root_path_cost > p.designated_cost) return false;
    if (b.bridge_id < p.designated_bridge) return true; else if (b.bridge_id > p.designated_bridge) return false;
    return p.port_id < p.designated_port;
  }
  function designatedPortSelection(sim, b) {
    b.ports.forEach(function (p) {
      if (p.state !== "disabled" && shouldBecomeDesignatedPort(b, p)) {
        var was = isDesignatedPort(b, p) && p.designated_root === b.designated_root && p.designated_cost === b.root_path_cost;
        becomeDesignatedPort(b, p);
        if (!was) L(sim, "info", b, p, pn(b, p) + " becomes a designated port (designated root " + p.designated_root + ", cost " + p.designated_cost + ").");
      }
    });
  }
  function configurationUpdate(sim, b) { rootSelection(sim, b); designatedPortSelection(sim, b); }

  // ---- port states
  function makeForwarding(sim, b, p) {
    if (p.state !== "blocking") return;
    setState(sim, b, p, "listening", "the forward delay (" + b.forward_delay + " s) has to expire: click the port");
    p.fdPending = true;
  }
  function makeBlocking(sim, b, p) {
    if (p.state !== "disabled" && p.state !== "blocking") {
      if (p.state === "forwarding" || p.state === "learning") topologyChangeDetection(sim, b);
      setState(sim, b, p, "blocking", "neither root port nor designated port");
      p.fdPending = false;
    }
  }
  function portStateSelection(sim, b) {
    b.ports.forEach(function (p) {
      if (p.state === "disabled") return;
      if (p.no === b.root_port) { p.config_pending = 0; p.topology_change_ack = 0; makeForwarding(sim, b, p); }
      else if (isDesignatedPort(b, p)) { p.msgAgePending = false; makeForwarding(sim, b, p); }
      else { p.config_pending = 0; p.topology_change_ack = 0; makeBlocking(sim, b, p); }
    });
  }
  function becomeRootBridge(sim, b) {
    L(sim, "info", b, null, b.name + " becomes the root bridge.");
    b.max_age = b.bridge_max_age; b.hello_time = b.bridge_hello_time; b.forward_delay = b.bridge_forward_delay;
    topologyChangeDetection(sim, b);
    configBpduGeneration(sim, b);
  }

  // ---- topology changes
  function topologyChangeDetection(sim, b) {
    if (isRoot(b)) { b.topology_change = 1; b.tcTimerPending = true; L(sim, "tc", b, null, b.name + ": topology change detected: as the root, " + b.name + " sets the TC flag in its Config BPDUs (until the topology change timer expires)."); }
    else if (!b.topology_change_detected) L(sim, "tc", b, null, b.name + ": topology change detected: a TCN BPDU has to be transmitted towards the root (button \"Transmit a TCN\").");
    b.topology_change_detected = 1;
  }
  function topologyChangeAcknowledged(sim, b) { L(sim, "tc", b, null, b.name + ": the topology change is acknowledged (TCA flag): no more TCN to transmit."); b.topology_change_detected = 0; }
  function topologyChangeAcknowledge(sim, b, p) { p.topology_change_ack = 1; transmitConfig(sim, b, p); }

  // ---- reception
  function supersedes(b, p, x) {
    if (x.root < p.designated_root) return "the root is better"; if (x.root > p.designated_root) return false;
    if (x.cost < p.designated_cost) return "the root path cost is lower"; if (x.cost > p.designated_cost) return false;
    if (x.bridge < p.designated_bridge) return "the designated bridge is better"; if (x.bridge > p.designated_bridge) return false;
    if (x.bridge !== b.bridge_id) return "same designated bridge, from another bridge: it is an update";
    if (x.port <= p.designated_port) return "same designated bridge and port";
    return false;
  }
  function recordConfigInformation(sim, b, p, x) {
    p.designated_root = x.root; p.designated_cost = x.cost; p.designated_bridge = x.bridge; p.designated_port = x.port;
    p.msgAge = x.age; p.msgAgePending = true; p.lastRecord = sim.rcv;
  }
  function recordConfigTimeoutValues(b, x) { b.max_age = x.max_age; b.hello_time = x.hello; b.forward_delay = x.fd; b.topology_change = x.tc ? 1 : 0; }
  function receivedConfigBpdu(sim, b, p, x) {
    var wasRoot = isRoot(b), why = supersedes(b, p, x);
    if (why) {
      L(sim, "info", b, p, pn(b, p) + ": the BPDU supersedes the information of the port (" + why + "): it is recorded (message age " + x.age + ", the information expires after " + (x.max_age - x.age) + " s).");
      recordConfigInformation(sim, b, p, x);
      configurationUpdate(sim, b);
      portStateSelection(sim, b);
      if (!isRoot(b) && wasRoot) {
        b.tcTimerPending = false;
        if (b.topology_change_detected) L(sim, "tc", b, null, b.name + " is no longer the root and has a topology change to report: transmit a TCN (button).");
      }
      if (p.no === b.root_port) {
        recordConfigTimeoutValues(b, x);
        configBpduGeneration(sim, b);
        if (x.tca) topologyChangeAcknowledged(sim, b);
      }
    } else if (isDesignatedPort(b, p)) {
      L(sim, "info", b, p, pn(b, p) + ": the BPDU is inferior to the information of this designated port: " + b.name + " replies with its own BPDU.");
      transmitConfig(sim, b, p);
    } else L(sim, "info", b, p, pn(b, p) + ": the BPDU does not supersede the information of the port (and this is not a designated port): it is ignored.");
  }
  function receivedTcnBpdu(sim, b, p) {
    if (isDesignatedPort(b, p)) { L(sim, "tc", b, p, pn(b, p) + ": TCN BPDU received on a designated port: it is acknowledged at once (Config BPDU with the TCA flag) and the topology change is propagated."); topologyChangeDetection(sim, b); topologyChangeAcknowledge(sim, b, p); }
    else L(sim, "info", b, p, pn(b, p) + ": TCN BPDU received on a port that is not designated: ignored.");
  }
  function rcv(sim, b, p, x) {
    sim.rcv++;
    p.lastBpdu = { bpdu: x, n: sim.rcv };
    L(sim, "recv", b, p, pn(b, p) + " receives " + bpduText(x) + ".");
    if (p.state === "disabled") { L(sim, "drop", b, p, "The port is disabled: the BPDU is ignored."); return; }
    if (x.type === "config") {
      if (x.age >= x.max_age) { L(sim, "drop", b, p, "The message age (" + x.age + ") reaches the max age (" + x.max_age + "): the BPDU is discarded."); return; }
      receivedConfigBpdu(sim, b, p, x);
    } else receivedTcnBpdu(sim, b, p);
  }

  // ---- enabling / disabling
  function initPort(b, p) { becomeDesignatedPort(b, p); p.state = "blocking"; p.topology_change_ack = 0; p.config_pending = 0; p.msgAgePending = false; p.fdPending = false; }
  function enablePort(sim, b, p) {
    L(sim, "info", b, p, pn(b, p) + ": the port is enabled (blocking, designated until a better BPDU is received).");
    initPort(b, p);
    portStateSelection(sim, b);
  }
  function disablePort(sim, b, p) {
    var wasRoot = isRoot(b);
    becomeDesignatedPort(b, p);
    p.state = "disabled"; p.topology_change_ack = 0; p.config_pending = 0; p.msgAgePending = false; p.fdPending = false;
    L(sim, "state", b, p, pn(b, p) + ": the port is disabled (link down).");
    configurationUpdate(sim, b);
    portStateSelection(sim, b);
    if (isRoot(b) && !wasRoot) becomeRootBridge(sim, b);
  }
  function enableBridge(sim, b) { b.ports.forEach(function (p) { if (p.up) enablePort(sim, b, p); }); }

  // ------------------------------------------------------------------ the actions of the user
  function res(sim, start, extra) { var r = { lines: sim.lines.slice(start) }; if (extra) for (var k in extra) r[k] = extra[k]; return r; }
  /** click on a bridge: its hello timer expires, the designated ports send a Config BPDU */
  function hello(sim, name) {
    var b = sim.bridges[name], start = sim.lines.length;
    if (!b) return null;
    L(sim, "info", b, null, b.name + ": the hello timer expires: the designated ports send a Config BPDU" + (isRoot(b) ? "." : " (" + b.name + " is not the root: it normally only relays the BPDU it receives on its root port; message age = that of its root port + 1)."));
    var n = sim.queue.length;
    configBpduGeneration(sim, b);
    if (sim.queue.length === n) L(sim, "info", b, null, b.name + " has no designated port that can send a BPDU.");
    return res(sim, start, { sent: sim.queue.length - n });
  }
  /** delivers the BPDU (the oldest one if id is undefined) */
  function deliver(sim, id) {
    var i = id === undefined ? 0 : sim.queue.map(function (e) { return e.id; }).indexOf(id), start = sim.lines.length;
    if (i < 0 || !sim.queue.length) return null;
    var e = sim.queue.splice(i, 1)[0], b = sim.bridges[e.to.bridge];
    rcv(sim, b, b.ports[e.to.port - 1], e.bpdu);
    return res(sim, start, { ev: e });
  }
  /** delivers all the BPDUs in flight and those they cause (oldest first) */
  function deliverAll(sim) {
    var start = sim.lines.length, n = 0;
    while (sim.queue.length && n < 10000) { deliver(sim, undefined); n++; }
    return res(sim, start, { count: n });
  }
  /** the forward delay timer of the port expires: listening -> learning -> forwarding */
  function forwardDelayExpire(sim, name, no) {
    var b = sim.bridges[name], p = b && b.ports[no - 1], start = sim.lines.length;
    if (!p || !p.fdPending) return null;
    L(sim, "info", b, p, pn(b, p) + ": the forward delay timer expires.");
    if (p.state === "listening") setState(sim, b, p, "learning", "forward delay expired; the next expiry makes it forwarding");
    else if (p.state === "learning") {
      p.fdPending = false;
      setState(sim, b, p, "forwarding", "forward delay expired");
      if (isDesignatedForSomePort(b)) topologyChangeDetection(sim, b);
    }
    return res(sim, start);
  }
  /** the forward delay expires on all the listening and learning ports (a port makes one step) */
  function forwardDelayExpireAll(sim) {
    var start = sim.lines.length, todo = [];
    sim.order.forEach(function (n) { sim.bridges[n].ports.forEach(function (p) { if (p.fdPending) todo.push([n, p.no, p.state]); }); });
    todo.forEach(function (x) { var p = sim.bridges[x[0]].ports[x[1] - 1]; if (p.fdPending && p.state === x[2]) forwardDelayExpire(sim, x[0], x[1]); });
    return res(sim, start, { count: todo.length });
  }
  /** the message age timer (max age) of the port expires: the information received on the port is too old */
  function maxAgeExpire(sim, name, no) {
    var b = sim.bridges[name], p = b && b.ports[no - 1], start = sim.lines.length;
    if (!p || !p.msgAgePending || p.state === "disabled") return null;
    p.msgAgePending = false;
    L(sim, "drop", b, p, pn(b, p) + ": message age timer expired: the information received from " + p.designated_bridge + " (root " + p.designated_root + ") is too old.");
    var wasRoot = isRoot(b);
    becomeDesignatedPort(b, p);
    configurationUpdate(sim, b);
    portStateSelection(sim, b);
    if (isRoot(b) && !wasRoot) becomeRootBridge(sim, b);
    return res(sim, start);
  }
  /** the bridge transmits a TCN BPDU on its root port */
  function sendTcn(sim, name) {
    var b = sim.bridges[name], start = sim.lines.length;
    if (!b) return null;
    if (!transmitTcn(sim, b)) L(sim, "info", b, null, b.name + (isRoot(b) ? " is the root bridge: it has no root port, it sets the TC flag in its Config BPDUs instead of sending a TCN." : " has no root port: no TCN can be sent."));
    else L(sim, "tc", b, null, b.name + ": TCN BPDU transmitted on the root port " + b.ports[b.root_port - 1].name + ".");
    return res(sim, start);
  }
  /** the topology change timer of the root expires: the TC flag is cleared */
  function topologyChangeTimerExpire(sim, name) {
    var b = sim.bridges[name], start = sim.lines.length;
    if (!b) return null;
    if (!b.tcTimerPending) { L(sim, "info", b, null, b.name + " has no topology change timer running (only the root has one)."); return res(sim, start); }
    b.tcTimerPending = false; b.topology_change = 0; b.topology_change_detected = 0;
    L(sim, "tc", b, null, b.name + ": the topology change timer expires: the TC flag is cleared (the other bridges clear it when they receive the next BPDU of the root).");
    return res(sim, start);
  }

  /** the link goes down / up: both ports lose / get the carrier (the BPDUs in flight on the link are lost) */
  function setLinkUp(sim, id, up) {
    var l = sim.links[id], start = sim.lines.length;
    if (!l || !!l.up === !!up) return null;
    l.up = !!up;
    var lost = 0;
    L(sim, up ? "ok" : "drop", null, null, "The link " + l.a + "–" + l.b + (l.npar > 1 ? " (#" + (l.par + 1) + ")" : "") + (up ? " is repaired." : " fails."));
    if (!up) sim.queue = sim.queue.filter(function (e) { if (e.link === id) { lost++; L(sim, "drop", null, null, "The " + bpduText(e.bpdu) + " on the link is lost."); return false; } return true; });
    [[l.a, l.pa], [l.b, l.pb]].forEach(function (x) {
      var b = sim.bridges[x[0]], p = b.ports[x[1] - 1];
      p.up = !!up;
      if (up) enablePort(sim, b, p); else if (p.state !== "disabled") disablePort(sim, b, p);
    });
    return res(sim, start, { lost: lost });
  }
  /** brctl setbridgeprio */
  function setBridgePriority(sim, name, newprio) {
    var b = sim.bridges[name], start = sim.lines.length;
    if (!b || !(newprio >= 0 && newprio <= 65535) || newprio === b.prio) return null;
    var wasRoot = isRoot(b);
    L(sim, "info", b, null, "brctl setbridgeprio " + b.name + " " + newprio + ": the bridge id becomes " + bidStr(newprio, b.mac) + ".");
    b.ports.forEach(function (p) { if (p.state !== "disabled" && isDesignatedPort(b, p)) p.designated_bridge = bidStr(newprio, b.mac); });
    b.prio = newprio; b.bridge_id = bidStr(newprio, b.mac);
    configurationUpdate(sim, b);
    portStateSelection(sim, b);
    if (isRoot(b) && !wasRoot) becomeRootBridge(sim, b);
    return res(sim, start);
  }
  /** brctl setpathcost */
  function setPathCost(sim, name, no, cost) {
    var b = sim.bridges[name], p = b && b.ports[no - 1], start = sim.lines.length;
    if (!p || !(cost >= 1 && cost <= 65535) || cost === p.path_cost) return null;
    L(sim, "info", b, p, "brctl setpathcost " + b.name + " " + p.name + " " + cost + " (was " + p.path_cost + ").");
    p.path_cost = cost;
    configurationUpdate(sim, b);
    portStateSelection(sim, b);
    return res(sim, start);
  }
  /** brctl setportprio */
  function setPortPriority(sim, name, no, prio) {
    var b = sim.bridges[name], p = b && b.ports[no - 1], start = sim.lines.length;
    if (!p || !(prio >= 0 && prio <= 255) || prio === p.priority) return null;
    var nid = (prio << 8) | p.no;
    L(sim, "info", b, p, "brctl setportprio " + b.name + " " + p.name + " " + prio + ": the port id becomes " + portIdStr(nid) + ".");
    if (isDesignatedPort(b, p)) p.designated_port = nid;
    p.port_id = nid; p.priority = prio;
    if (b.bridge_id === p.designated_bridge && p.port_id < p.designated_port) { becomeDesignatedPort(b, p); portStateSelection(sim, b); }
    return res(sim, start);
  }

  // ---- views
  function stable(sim) { return sim.queue.length === 0 && sim.order.every(function (n) { return sim.bridges[n].ports.every(function (p) { return p.state !== "listening" && p.state !== "learning"; }); }); }
  function role(b, p) { return p.state === "disabled" ? "disabled" : p.no === b.root_port ? "root" : isDesignatedPort(b, p) ? "designated" : "alternate"; }
  function timerText(v) { var s = String(v); while (s.length < 4) s = " " + s; return s + ".00"; }
  /** the output of `brctl showstp` (the timers do not count down: a running timer shows its full value, a timer that is not running 0.00) */
  function showStp(sim, name) {
    var b = sim.bridges[name], o = [];
    function pad4(n) { var s = String(n); while (s.length < 4) s = " " + s; return s; }
    o.push(b.name);
    o.push(" bridge id\t\t" + b.bridge_id);
    o.push(" designated root\t" + b.designated_root);
    o.push(" root port\t\t" + pad4(b.root_port) + "\t\t\tpath cost\t\t" + pad4(b.root_path_cost));
    o.push(" max age\t\t" + timerText(b.max_age) + "\t\t\tbridge max age\t\t" + timerText(b.bridge_max_age));
    o.push(" hello time\t\t" + timerText(b.hello_time) + "\t\t\tbridge hello time\t" + timerText(b.bridge_hello_time));
    o.push(" forward delay\t\t" + timerText(b.forward_delay) + "\t\t\tbridge forward delay\t" + timerText(b.bridge_forward_delay));
    o.push(" ageing time\t\t" + timerText(300));
    o.push(" hello timer\t\t" + timerText(0) + "\t\t\ttcn timer\t\t" + timerText(b.topology_change_detected && !isRoot(b) ? b.bridge_hello_time : 0));
    o.push(" topology change timer\t" + timerText(b.tcTimerPending ? b.bridge_forward_delay + b.bridge_max_age : 0) + "\t\t\tgc timer\t\t" + timerText(0));
    o.push(" flags\t\t\t" + (b.topology_change ? "TOPOLOGY_CHANGE " : "") + (b.topology_change_detected ? "TOPOLOGY_CHANGE_DETECTED " : ""));
    o.push("");
    b.ports.forEach(function (p) {
      var st = p.state; while (st.length < 9) st = " " + st;
      o.push("");
      o.push(p.name + " (" + p.no + ")");
      o.push(" port id\t\t" + portIdStr(p.port_id) + "\t\t\tstate\t\t\t" + st);
      o.push(" designated root\t" + p.designated_root + "\tpath cost\t\t" + pad4(p.path_cost));
      o.push(" designated bridge\t" + p.designated_bridge + "\tmessage age timer\t" + timerText(p.msgAgePending ? b.max_age - p.msgAge : 0));
      o.push(" designated port\t" + portIdStr(p.designated_port) + "\t\t\tforward delay timer\t" + timerText(p.fdPending ? b.forward_delay : 0));
      o.push(" designated cost\t" + pad4(p.designated_cost) + "\thold timer\t\t" + timerText(0));
      o.push(" flags\t\t\t" + (p.config_pending ? "CONFIG_PENDING " : "") + (p.topology_change_ack ? "TOPOLOGY_CHANGE_ACK " : ""));
      o.push("");
    });
    return o.join("\n");
  }

  /** the steady state computed directly (for each connected component of the links that are up) */
  function expected(sim) {
    var r = { root: {}, cost: {}, rootPort: {}, state: {} }, seen = {};
    sim.order.forEach(function (n) {
      if (seen[n]) return;
      var comp = [n], q = [n]; seen[n] = 1;
      while (q.length) { var x = q.shift(); sim.bridges[x].ports.forEach(function (p) { if (p.up && !seen[p.peer.bridge]) { seen[p.peer.bridge] = 1; comp.push(p.peer.bridge); q.push(p.peer.bridge); } }); }
      var root = comp.slice().sort(function (a, b) { return sim.bridges[a].bridge_id < sim.bridges[b].bridge_id ? -1 : 1; })[0], cost = {}, done = {};
      comp.forEach(function (c) { cost[c] = Infinity; }); cost[root] = 0;
      for (var k = 0; k < comp.length; k++) {
        var u = null; comp.forEach(function (c) { if (!done[c] && (u === null || cost[c] < cost[u])) u = c; });
        done[u] = 1;
        sim.bridges[u].ports.forEach(function (p) { if (!p.up) return; var v = p.peer.bridge, pc = sim.bridges[v].ports[p.peer.port - 1].path_cost; if (cost[u] + pc < cost[v]) cost[v] = cost[u] + pc; });
      }
      comp.forEach(function (c) {
        var b = sim.bridges[c], best = null;
        r.root[c] = sim.bridges[root].bridge_id; r.cost[c] = cost[c];
        if (c !== root) b.ports.forEach(function (p) {
          if (!p.up) return;
          var u = sim.bridges[p.peer.bridge], up = u.ports[p.peer.port - 1], tot = cost[u.name] + p.path_cost;
          if (tot !== cost[c]) return;
          var key = [u.bridge_id, up.port_id, p.port_id];
          if (!best || key[0] < best.key[0] || (key[0] === best.key[0] && (key[1] < best.key[1] || (key[1] === best.key[1] && key[2] < best.key[2])))) best = { p: p, key: key };
        });
        r.rootPort[c] = best ? best.p.no : 0;
        b.ports.forEach(function (p) {
          if (!p.up) { r.state[c + "/" + p.no] = "disabled"; return; }
          if (best && p.no === best.p.no) { r.state[c + "/" + p.no] = "forwarding"; return; }
          var u = sim.bridges[p.peer.bridge], up = u.ports[p.peer.port - 1];
          var mine = [cost[c], b.bridge_id, p.port_id], theirs = [cost[u.name], u.bridge_id, up.port_id];
          var win = mine[0] !== theirs[0] ? mine[0] < theirs[0] : mine[1] !== theirs[1] ? mine[1] < theirs[1] : mine[2] < theirs[2];
          r.state[c + "/" + p.no] = win ? "forwarding" : "blocking";
        });
      });
    });
    return r;
  }

  ProtoDemo.stp = {
    DEFAULT_LINKS: DEFAULT_LINKS, DEFAULT_POSITIONS: DEFAULT_POSITIONS, DEFAULT_COST: DEFAULT_COST, DEFAULT_PRIO: DEFAULT_PRIO,
    parseTopology: parseTopology, makeSim: makeSim, hello: hello, deliver: deliver, deliverAll: deliverAll, forwardDelayExpire: forwardDelayExpire, forwardDelayExpireAll: forwardDelayExpireAll,
    maxAgeExpire: maxAgeExpire, sendTcn: sendTcn, topologyChangeTimerExpire: topologyChangeTimerExpire, setLinkUp: setLinkUp, setBridgePriority: setBridgePriority, setPathCost: setPathCost, setPortPriority: setPortPriority,
    stable: stable, showStp: showStp, expected: expected, role: role, isRoot: isRoot, isDesignatedPort: isDesignatedPort, bpduText: bpduText, bidStr: bidStr, portIdStr: portIdStr
  };

  // ------------------------------------------------------------------ the page
  function esc(x) { return String(x).replace(/&/g, "&amp;").replace(/</g, "&lt;"); }
  var RADIUS = 26;
  var STATE_COLORS = { forwarding: "#2e9e44", learning: "#f0a000", listening: "#e6d200", blocking: "#d0342c", disabled: "#888888" };
  var STATE_LETTERS = { forwarding: "F", learning: "Ln", listening: "Ls", blocking: "B", disabled: "X" };
  var CSS = [
    ".sp-link .sp-line{stroke:var(--rt-link);stroke-width:3;fill:none}.sp-link{cursor:pointer}.sp-link .rt-hit{stroke:transparent;stroke-width:14}.sp-link.sp-sel .sp-line{stroke-width:6}",
    ".sp-link.sp-active .sp-line{stroke:#2e9e44;stroke-width:6}.sp-link.sp-blocked .sp-line{stroke:#d0342c;stroke-dasharray:8 6}.sp-link.sp-trans .sp-line{stroke:#f0a000;stroke-dasharray:3 5}.sp-link.sp-dead .sp-line{stroke:#888;stroke-dasharray:2 7}",
    ".sp-cost rect{fill:var(--sp-bg,#fff);stroke:var(--rt-link)}.sp-cost text{font-size:10px;fill:currentColor}.rt{--sp-bg:#fff}@media (prefers-color-scheme:dark){.rt{--sp-bg:#222}}",
    ".sp-node{cursor:pointer}.sp-node .rt-circ{fill:var(--sp-bg);stroke:var(--rt-link);stroke-width:3}.sp-node:hover .rt-circ,.sp-node:focus .rt-circ{stroke:var(--rt-msg);stroke-width:6}.sp-node.sp-root .rt-circ{fill:#fde68a}.sp-node .rt-name{font-weight:700;fill:currentColor;font-size:14px}.sp-node .sp-id{font-size:9px;fill:currentColor}.sp-roottag{font-size:10px;font-weight:700;fill:#b45309}",
    ".sp-port circle{stroke:#333;stroke-width:1.5}.sp-port.sp-clickable{cursor:pointer}.sp-port.sp-clickable circle.sp-main{stroke:#000;stroke-width:3;stroke-dasharray:3 2}.sp-port circle.sp-rootring{fill:none;stroke:#1f4fd1;stroke-width:3.5}.sp-port text{font-size:9px;font-weight:700;fill:#000}",
    ".sp-port text.sp-badge{font-size:11px;font-weight:700}.sp-badge.sp-R{fill:#1f4fd1}.sp-badge.sp-D{fill:#1b7a2b}.sp-badge.sp-A{fill:#d0342c}.sp-rarrow{stroke:#1f4fd1;stroke-width:3.5;fill:none;pointer-events:none}",
    ".sp-msg{cursor:pointer}.sp-msg circle{stroke-width:2.5}.sp-msg text{font-size:10px;font-weight:700;fill:#fff}.sp-msg.sp-tcn circle{fill:#d0342c;stroke:#d0342c}.sp-msg.sp-config circle{fill:#1f6fd1;stroke:#1f6fd1}.sp-msg:hover circle{stroke:#000}",
    ".sp-legend{font-size:.85em}.sp-legend span{display:inline-block;margin-right:.9em}.sp-swatch{display:inline-block;width:.9em;height:.9em;border-radius:50%;vertical-align:-1px;margin-right:.25em;border:1px solid #333}",
    ".sp-tcn-panel{margin:.4em 0;padding:.3em .6em;border:1px solid rgba(128,128,128,.45);border-radius:8px}.sp-tcn-panel select{font:inherit}",
    ".sp-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(430px,1fr));gap:.6em}.sp-card{border:1px solid rgba(128,128,128,.45);border-radius:8px;padding:.3em .6em}.sp-card.sp-cur{border-color:var(--rt-msg);border-width:3px}",
    ".sp-pre{font-family:monospace;font-size:.78em;white-space:pre;overflow-x:auto;margin:.2em 0;line-height:1.25}",
    ".sp-t{border-collapse:collapse;font-size:.85em;margin:.2em 0}.sp-t th,.sp-t td{border:1px solid rgba(128,128,128,.35);padding:.1em .45em;text-align:left}.sp-t input{width:5em;font:inherit}.sp-t button{font-size:.85em}",
    ".sp-events{font-size:.85em;margin:.3em 0}.sp-events table{border-collapse:collapse}.sp-events td,.sp-events th{border:1px solid rgba(128,128,128,.35);padding:.1em .45em;text-align:left}",
    ".sp-send{color:#1f6fd1}.sp-recv{font-weight:700;margin-top:.4em}.sp-state{color:#b45309;font-weight:700}.sp-tc{color:#8e24aa}.sp-drop{color:var(--rt-news)}.sp-ok{color:var(--rt-up)}"
  ].join("\n");
  function injectCss() {
    if (base.injectCss) base.injectCss();
    if (typeof document === "undefined" || document.getElementById("sp-css")) return;
    var st = document.createElement("style"); st.id = "sp-css"; st.textContent = CSS; document.head.appendChild(st);
  }
  var FIELDS = [
    { key: "links", label: "Links between the bridges with the path cost of their ports: B1-B2:19, B1-B3:4, … ('B1-B2:19/100': cost of the port of B1 / of B2; parallel links are allowed; at most 8 bridges)", attr: "links", def: DEFAULT_LINKS, wide: 1 },
    { key: "positions", label: "Bridge positions (optional): B1:x,y; B2:x,y … in a 700 × 360 area", attr: "positions", def: null, wide: 1 },
    { key: "priorities", label: "Bridge priorities (default 32768): B1: 4096; B3: 8192", attr: "priorities", def: "" },
    { key: "macs", label: "MAC addresses (default 02:00:00:00:00:NN): B1: 52:54:00:00:00:01", attr: "macs", def: "" },
    { key: "hello", label: "Hello time (s, 1-10; only a parameter carried in the BPDUs)", attr: "hello", def: "2" },
    { key: "maxAge", label: "Max age (s, 6-40)", attr: "max-age", def: "20" },
    { key: "forwardDelay", label: "Forward delay (s, 2-30)", attr: "forward-delay", def: "15" }
  ];
  function lerp(p, q, t, off) { var dx = q.x - p.x, dy = q.y - p.y, len = Math.sqrt(dx * dx + dy * dy) || 1; return { x: p.x + dx * t - dy / len * off, y: p.y + dy * t + dx * off / len }; }
  function linkOff(l) { return (l.par - (l.npar - 1) / 2) * 16; }
  function evDesc(sim, e) { return (e.bpdu.type === "tcn" ? "TCN BPDU " : "Config BPDU ") + e.from.bridge + " " + sim.bridges[e.from.bridge].ports[e.from.port - 1].name + " → " + e.to.bridge + " " + sim.bridges[e.to.bridge].ports[e.to.port - 1].name; }

  function svgOf(sim, cur, sel) {
    var o = ['<svg viewBox="0 0 700 360" width="100%" role="img" aria-label="Network of bridges"><defs><marker id="sp-ar" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="#1f4fd1"/></marker></defs>'];
    sim.links.forEach(function (l) {
      var A = sim.bridges[l.a], B = sim.bridges[l.b], pa = A.ports[l.pa - 1], pb = B.ports[l.pb - 1], p = sim.pos[l.a], q = sim.pos[l.b], off = linkOff(l);
      var cls = !l.up ? "sp-dead" : pa.state === "forwarding" && pb.state === "forwarding" ? "sp-active" : pa.state === "blocking" || pb.state === "blocking" ? "sp-blocked" : "sp-trans";
      var a = lerp(p, q, 0, off), b = lerp(p, q, 1, off), m = lerp(p, q, 0.5, off);
      o.push('<g class="sp-link ' + cls + (sel === l.id ? " sp-sel" : "") + '" data-l="' + l.id + '" tabindex="0" role="button" aria-label="Link ' + esc(l.a) + "-" + esc(l.b) + ': fail or repair it"><line class="rt-hit" x1="' + a.x + '" y1="' + a.y + '" x2="' + b.x + '" y2="' + b.y + '"/><line class="sp-line" x1="' + a.x + '" y1="' + a.y + '" x2="' + b.x + '" y2="' + b.y + '"/>' +
        '<g class="sp-cost"><title>path cost of the ports (' + esc(l.a) + " " + pa.name + ": " + pa.path_cost + ", " + esc(l.b) + " " + pb.name + ": " + pb.path_cost + ')</title><rect x="' + (m.x - 14) + '" y="' + (m.y - 8) + '" width="28" height="16" rx="4"/><text x="' + m.x + '" y="' + (m.y + 4) + '" text-anchor="middle">' + (pa.path_cost === pb.path_cost ? pa.path_cost : pa.path_cost + "/" + pb.path_cost) + "</text></g></g>");
    });
    sim.links.forEach(function (l) {   // the ports
      [[l.a, l.pa, l.b], [l.b, l.pb, l.a]].forEach(function (x) {
        var br = sim.bridges[x[0]], p = br.ports[x[1] - 1], P = sim.pos[x[0]], Q = sim.pos[x[2]], len = Math.sqrt((Q.x - P.x) * (Q.x - P.x) + (Q.y - P.y) * (Q.y - P.y)) || 1, c = lerp(P, Q, (RADIUS + 18) / len, linkOff(l)), r = role(br, p);
        var badge = r === "root" ? "R" : r === "designated" ? "D" : r === "alternate" ? "A" : "";
        o.push('<g class="sp-port' + (p.fdPending ? " sp-clickable" : "") + '" data-port="' + esc(br.name + "/" + p.no) + '" data-role="' + r + '"' + (p.fdPending ? ' tabindex="0" role="button"' : "") + '><title>' + esc(br.name + " " + p.name + " (" + p.no + "): " + p.state + ", " + r + (p.no === br.root_port ? " port (the best path to the root bridge)" : "") + (p.fdPending ? ". Click: the forward delay expires (" + (p.state === "listening" ? "→ learning" : "→ forwarding") + ")" : "")) + '</title>' +
          (r === "root" ? '<circle class="sp-rootring" cx="' + c.x + '" cy="' + c.y + '" r="15"/>' : "") +
          '<circle class="sp-main" cx="' + c.x + '" cy="' + c.y + '" r="11" fill="' + STATE_COLORS[p.state] + '"/><text x="' + c.x + '" y="' + (c.y + 3) + '" text-anchor="middle">' + STATE_LETTERS[p.state] + "</text>" +
          (badge ? '<text class="sp-badge sp-' + badge + '" x="' + c.x + '" y="' + (c.y + 27) + '" text-anchor="middle">' + badge + "</text>" : "") + "</g>");
        if (r === "root") { var a1 = lerp(P, Q, (RADIUS + 36) / len, linkOff(l)), a2 = lerp(P, Q, (RADIUS + 62) / len, linkOff(l)); o.push('<line class="sp-rarrow" data-rarrow="' + esc(br.name + "/" + p.no) + '" x1="' + a1.x + '" y1="' + a1.y + '" x2="' + a2.x + '" y2="' + a2.y + '" marker-end="url(#sp-ar)"/>'); }
      });
    });
    sim.order.forEach(function (n) {
      var b = sim.bridges[n], p = sim.pos[n], root = isRoot(b);
      o.push('<g class="sp-node' + (root ? " sp-root" : "") + (cur === n ? " sp-cur" : "") + '" data-b="' + esc(n) + '" tabindex="0" role="button" aria-label="Bridge ' + esc(n) + ': send its BPDUs"><title>Click: ' + esc(n) + " sends its Config BPDUs on its designated ports</title><circle class=\"rt-circ\" cx=\"" + p.x + '" cy="' + p.y + '" r="' + RADIUS + '"/><text class="rt-name" x="' + p.x + '" y="' + (p.y - 1) + '" text-anchor="middle">' + esc(n) + '</text><text class="sp-id" x="' + p.x + '" y="' + (p.y + 11) + '" text-anchor="middle">' + b.prio + "·" + esc(b.mac.slice(-2)) + "</text>" + (root ? '<text class="sp-roottag" x="' + p.x + '" y="' + (p.y - RADIUS - 5) + '" text-anchor="middle">root</text>' : "") + "</g>");
    });
    var k = {};
    sim.queue.forEach(function (e, n) {
      var l = sim.links[e.link], P = sim.pos[e.from.bridge], Q = sim.pos[e.to.bridge], key = e.link + ">" + e.to.bridge, i = k[key] = (k[key] === undefined ? 0 : k[key] + 1), c = lerp(P, Q, 0.72 - 0.07 * i, linkOff(l) - 14);
      o.push('<g class="sp-msg sp-' + e.bpdu.type + '" data-msg="' + e.id + '" tabindex="0" role="button"><title>' + esc(evDesc(sim, e) + "\n" + bpduText(e.bpdu) + "\nClick: deliver this BPDU") + '</title><circle cx="' + c.x + '" cy="' + c.y + '" r="8"/><text x="' + c.x + '" y="' + (c.y + 3.5) + '" text-anchor="middle">' + (e.bpdu.type === "tcn" ? "T" : "C") + "</text></g>");
    });
    return o.join("") + "</svg>";
  }

  function mountSTP(el, opts) {
    injectCss();
    opts = opts || {};
    var vals = {}, inputs = {};
    FIELDS.forEach(function (f) { var v = opts[f.key]; if (v === undefined) v = opts[f.attr]; if (v === undefined) { var a = el.getAttribute("data-" + f.attr); if (a !== null) v = a; } vals[f.key] = v === undefined ? f.def : v; });
    if (vals.positions === null) vals.positions = vals.links === DEFAULT_LINKS ? DEFAULT_POSITIONS : "";
    el.innerHTML = ""; el.classList.add("rt");
    var controls = document.createElement("div"); controls.className = "rt-controls";
    FIELDS.forEach(function (f) {
      var lab = document.createElement("label"); lab.textContent = f.label; if (f.wide) lab.className = "rt-wide";
      var inp = document.createElement(f.wide || f.key === "priorities" || f.key === "macs" ? "textarea" : "input");
      if (inp.tagName === "TEXTAREA") inp.rows = Math.max(1, Math.min(6, String(vals[f.key] || "").split("\n").length)); else inp.type = "text";
      inp.style.width = "100%"; inp.style.boxSizing = "border-box"; inp.style.font = "inherit"; inp.value = vals[f.key] === null ? "" : vals[f.key];
      lab.appendChild(inp); controls.appendChild(lab); inputs[f.key] = inp; inp.addEventListener("change", reset);
    });
    var det = document.createElement("details"), sum = document.createElement("summary"); sum.textContent = "Network configuration (can be edited)"; det.appendChild(sum); det.appendChild(controls);
    var hint = document.createElement("div"); hint.className = "rt-small";
    hint.innerHTML = "Spanning tree protocol (IEEE 802.1D) as in the <b>Linux bridge</b>, <b>without timers</b>: you drive it. <b>Click a bridge</b> to make it send its Config BPDUs on its designated ports (blue <b>C</b> bubbles). <b>Click a bubble</b> (or use the buttons) to deliver it. " +
      "Ports start <b>listening</b> (<b>Ls</b>); <b>click a listening or learning port</b> (dashed outline) to let its forward delay expire: <b>Ls</b> → <b>Ln</b> → <b>F</b>. A port that is neither root port nor designated port is <b>blocking</b> (<b>B</b>). " +
      "The <i>Max age expires</i> button of a port (in the cards) discards the information stored from a neighbour that stopped sending BPDUs. Use the <b>TCN</b> panel to transmit a topology change notification from a chosen bridge. <b>Click a link</b> to fail or repair it.";
    var err = document.createElement("div"); err.className = "rt-err";
    var buttons = document.createElement("div"); buttons.className = "rt-buttons";
    function btn(t) { var b = document.createElement("button"); b.type = "button"; b.textContent = t; buttons.appendChild(b); return b; }
    var bNext = btn("Deliver next BPDU"), bAll = btn("Deliver all BPDUs"), bFd = btn("Forward delay expires (all ports)"), bReset = btn("Reset");
    var legend = document.createElement("div"); legend.className = "sp-legend";
    legend.innerHTML = ["forwarding", "learning", "listening", "blocking", "disabled"].map(function (s) { return "<span><i class='sp-swatch' style='background:" + STATE_COLORS[s] + "'></i>" + STATE_LETTERS[s] + " " + s + "</span>"; }).join("") + "<span><b style='color:#1f4fd1'>R</b> root port (blue ring and arrow towards the root bridge)</span><span><b style='color:#1b7a2b'>D</b> designated port</span><span><b style='color:#d0342c'>A</b> alternate: neither root nor designated, blocking</span><span>thick green link: both ports forwarding</span><span>dashed red: a port blocks</span>";
    var netDiv = document.createElement("div"), evDiv = document.createElement("div"); evDiv.className = "sp-events";
    var panel = document.createElement("div"); panel.className = "rt-linkedit";
    panel.innerHTML = '<span class="rt-ltitle"></span> <button type="button" class="rt-lfail">Fail the link</button> <button type="button" class="rt-lrestore">Repair the link</button> <button type="button" class="rt-lclose">Close</button>';
    var tcn = document.createElement("div"); tcn.className = "sp-tcn-panel";
    var status = document.createElement("div"); status.className = "rt-status";
    var logDiv = document.createElement("div"); logDiv.className = "rt-log"; var cardsDiv = document.createElement("div");
    [det, hint, err, buttons, legend, netDiv, panel, tcn, evDiv, status, logDiv, cardsDiv].forEach(function (x) { el.appendChild(x); });

    var sim = null, cur = null, sel = null, tcnSel = null;
    function logLines(lines, head) {
      var d = document.createElement("div"); d.className = "rt-entry";
      d.innerHTML = (head ? "<div><b>" + esc(head) + "</b></div>" : "") + lines.map(function (l) { return "<div class='sp-" + l.kind + "'>" + esc(l.text) + "</div>"; }).join("");
      logDiv.appendChild(d); logDiv.scrollTop = logDiv.scrollHeight;
    }
    function cardHtml(n) {
      var b = sim.bridges[n], rp = b.root_port ? b.ports[b.root_port - 1].name : "none";
      var o = ['<details open class="sp-card' + (cur === n ? " sp-cur" : "") + '" data-card="' + esc(n) + '"><summary><b>' + esc(n) + "</b> " + (isRoot(b) ? "(root bridge)" : "root port " + rp + ", root path cost " + b.root_path_cost) + "</summary>"];
      o.push("<div class='rt-small'>brctl setbridgeprio " + esc(n) + " <input type='number' min='0' max='65535' value='" + b.prio + "' data-prio='" + esc(n) + "' style='width:6em' aria-label='Priority of " + esc(n) + "'></div>");
      o.push("<table class='sp-t'><tr><th>port</th><th>state</th><th>role</th><th>path cost</th><th>timers</th></tr>");
      b.ports.forEach(function (p) {
        o.push("<tr data-prow='" + esc(n + "/" + p.no) + "'><td>" + p.name + " (" + p.no + ")</td><td><i class='sp-swatch' style='background:" + STATE_COLORS[p.state] + "'></i>" + p.state + "</td><td>" + role(b, p) + "</td><td><input type='number' min='1' max='65535' value='" + p.path_cost + "' data-cost='" + esc(n + "|" + p.no) + "' aria-label='Path cost of " + esc(n + " " + p.name) + "'></td>" +
          "<td><button type='button' data-maxage='" + esc(n + "|" + p.no) + "'" + (p.msgAgePending && p.state !== "disabled" ? "" : " disabled") + ">Max age expires</button> <button type='button' data-fd='" + esc(n + "|" + p.no) + "'" + (p.fdPending ? "" : " disabled") + ">Forward delay expires</button></td></tr>");
      });
      o.push("</table><div class='rt-small'>brctl showstp " + esc(n) + " (the timers do not count down: a running timer shows its full value)</div><pre class='sp-pre'>" + esc(showStp(sim, n)) + "</pre></details>");
      return o.join("");
    }
    function tcnHtml() {
      if (tcnSel === null || !sim.bridges[tcnSel]) tcnSel = sim.order[sim.order.length - 1];
      var b = sim.bridges[tcnSel];
      return "<b>Topology change</b> — bridge <select data-tcnsel aria-label='Bridge'>" + sim.order.map(function (n) { return "<option" + (n === tcnSel ? " selected" : "") + ">" + esc(n) + "</option>"; }).join("") + "</select> " +
        "<button type='button' data-tcn>Transmit a TCN</button> <button type='button' data-tctimer>Topology change timer expires</button> " +
        "<span class='rt-small'>" + esc(tcnSel) + ": " + (isRoot(b) ? "root bridge (no root port: it has no TCN to send; it sets the TC flag in its BPDUs)" : b.root_port ? "TCN goes out on the root port " + b.ports[b.root_port - 1].name : "no root port") + (b.topology_change_detected ? "; topology change detected" : "") + (b.topology_change ? "; TC flag set" : "") + ".</span>";
    }
    function refresh() {
      netDiv.innerHTML = svgOf(sim, cur, sel);
      var l = sel !== null ? sim.links[sel] : null;
      panel.classList.toggle("rt-open", !!l);
      if (l) { panel.querySelector(".rt-ltitle").innerHTML = "<b>Link " + esc(l.a) + "–" + esc(l.b) + (l.npar > 1 ? " (#" + (l.par + 1) + ")" : "") + "</b>" + (l.up ? "" : ", <span class='rt-news'>failed</span>") + "."; panel.querySelector(".rt-lfail").disabled = !l.up; panel.querySelector(".rt-lrestore").disabled = l.up; }
      tcn.innerHTML = tcnHtml();
      var bp = sim.queue;
      evDiv.innerHTML = "<b>BPDUs in flight</b>: " + (bp.length ? "<table><tr><th>from → to</th><th>BPDU</th></tr>" + bp.map(function (e, i) { return "<tr><td>" + (i === 0 ? "<b>" : "") + esc(evDesc(sim, e).replace(/^(TCN|Config) BPDU /, "")) + (i === 0 ? "</b>" : "") + "</td><td>" + esc(bpduText(e.bpdu)) + "</td></tr>"; }).join("") + "</table>" : "none");
      cardsDiv.innerHTML = '<div class="sp-cards">' + sim.order.map(cardHtml).join("") + "</div>";
      var pend = 0; sim.order.forEach(function (n) { sim.bridges[n].ports.forEach(function (p) { if (p.fdPending) pend++; }); });
      bNext.disabled = !bp.length; bAll.disabled = !bp.length; bFd.disabled = !pend;
      status.textContent = bp.length + " BPDU" + (bp.length === 1 ? "" : "s") + " in flight; " + pend + " port" + (pend === 1 ? "" : "s") + " waiting for the forward delay" + (stable(sim) ? " — stable" : "") + ".";
    }
    function reset() {
      var o = {}; Object.keys(inputs).forEach(function (k) { o[k] = inputs[k].value; });
      var r = makeSim(o);
      if (r.errors.length) { err.textContent = r.errors.join("\n"); return; }
      err.textContent = ""; sim = r.sim; cur = null; sel = null; tcnSel = null; logDiv.innerHTML = "";
      logLines(sim.lines, "Start: the bridges are enabled (brctl stp on)");
      sim.lines = [];
      refresh();
    }
    function after(res, head) { if (res && res.lines && res.lines.length) logLines(res.lines, head); sim.lines = []; refresh(); }
    function doDeliver(id) { var r = deliver(sim, id); if (r) { cur = r.ev.to.bridge; after(r, "Delivered: " + evDesc(sim, r.ev)); } }
    function doHello(n) { cur = n; after(hello(sim, n), "Click on " + n); }
    function doFd(n, no) { var r = forwardDelayExpire(sim, n, no); if (r) { cur = n; after(r, "Forward delay expires on " + n + " " + sim.bridges[n].ports[no - 1].name); } }
    bNext.addEventListener("click", function () { doDeliver(undefined); });
    bAll.addEventListener("click", function () { cur = null; after(deliverAll(sim), "All the BPDUs are delivered"); });
    bFd.addEventListener("click", function () { cur = null; after(forwardDelayExpireAll(sim), "The forward delay expires on all the ports"); });
    bReset.addEventListener("click", reset);
    function up(ev, attr) { var g = ev.target; while (g && g !== netDiv && !(g.getAttribute && g.getAttribute(attr) !== null)) g = g.parentNode; return !g || g === netDiv ? null : g; }
    function netAction(ev) {
      var g;
      if ((g = up(ev, "data-msg"))) { doDeliver(parseInt(g.getAttribute("data-msg"), 10)); return true; }
      if ((g = up(ev, "data-port"))) { var x = g.getAttribute("data-port").split("/"); doFd(x[0], parseInt(x[1], 10)); return true; }
      if ((g = up(ev, "data-b"))) { doHello(g.getAttribute("data-b")); return true; }
      if ((g = up(ev, "data-l"))) { var i = parseInt(g.getAttribute("data-l"), 10); sel = sel === i ? null : i; refresh(); return true; }
      return false;
    }
    netDiv.addEventListener("click", netAction);
    netDiv.addEventListener("keydown", function (ev) { if (ev.key !== "Enter" && ev.key !== " ") return; if (netAction(ev)) ev.preventDefault(); });
    function linkOp(upNow) { var r = setLinkUp(sim, sel, upNow); if (r) { cur = null; after(r, null); } }
    panel.querySelector(".rt-lfail").addEventListener("click", function () { linkOp(false); });
    panel.querySelector(".rt-lrestore").addEventListener("click", function () { linkOp(true); });
    panel.querySelector(".rt-lclose").addEventListener("click", function () { sel = null; refresh(); });
    tcn.addEventListener("change", function (ev) { if (ev.target.getAttribute("data-tcnsel") !== null) { tcnSel = ev.target.value; refresh(); } });
    tcn.addEventListener("click", function (ev) {
      var t = ev.target;
      if (t.getAttribute("data-tcn") !== null) { cur = tcnSel; after(sendTcn(sim, tcnSel), "Transmit a TCN from " + tcnSel); }
      else if (t.getAttribute("data-tctimer") !== null) { cur = tcnSel; after(topologyChangeTimerExpire(sim, tcnSel), "Topology change timer of " + tcnSel + " expires"); }
    });
    cardsDiv.addEventListener("click", function (ev) {
      var t = ev.target, m = t.getAttribute && t.getAttribute("data-maxage"), f = t.getAttribute && t.getAttribute("data-fd");
      if (m) { var x = m.split("|"), r = maxAgeExpire(sim, x[0], parseInt(x[1], 10)); if (r) { cur = x[0]; after(r, "Max age expires on " + x[0] + " " + sim.bridges[x[0]].ports[x[1] - 1].name); } }
      else if (f) { var y = f.split("|"); doFd(y[0], parseInt(y[1], 10)); }
    });
    cardsDiv.addEventListener("change", function (ev) {
      var t = ev.target, v = parseInt(t.value, 10), pb = t.getAttribute && t.getAttribute("data-prio"), pc = t.getAttribute && t.getAttribute("data-cost");
      if (pb) { var r = setBridgePriority(sim, pb, v); cur = pb; after(r, "brctl setbridgeprio " + pb + " " + v); }
      else if (pc) { var x = pc.split("|"), r2 = setPathCost(sim, x[0], parseInt(x[1], 10), v); cur = x[0]; after(r2, "brctl setpathcost " + x[0] + " " + sim.bridges[x[0]].ports[x[1] - 1].name + " " + v); }
    });
    reset();
  }

  ProtoDemo.stpMount = mountSTP;
  ProtoDemo.protocols.stp = mountSTP;
  function autoMount() {
    var nodes = document.querySelectorAll(".protocol-demo[data-protocol]");
    Array.prototype.forEach.call(nodes, function (el) {
      if (el.getAttribute("data-protocol") === "stp" && !el.getAttribute("data-mounted")) { el.setAttribute("data-mounted", "1"); mountSTP(el); }
    });
  }
  if (typeof document !== "undefined") {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", autoMount);
    else autoMount();
  }
})(typeof window !== "undefined" ? window : this);

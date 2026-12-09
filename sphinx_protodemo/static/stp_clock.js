/*
 * Spanning Tree Protocol (IEEE 802.1D-1998), as implemented by the Linux bridge in kernel mode (net/bridge/br_stp*.c; `brctl stp br0 on`, `brctl showstp br0`).
 *
 * The functions follow the kernel ones (br_become_root_bridge, br_root_selection, br_designated_port_selection, br_port_state_selection, br_make_forwarding / br_make_blocking, br_transmit_config,
 * br_received_config_bpdu, br_supersedes_port_info, br_topology_change_detection, the timers hello / tcn / topology change / message age / forward delay / hold, br_stp_enable_port / disable_port,
 * br_stp_set_bridge_priority, ...). The port states are those of Linux: blocking, listening, learning, forwarding (and disabled when the link is down); there are no explicit port roles in Linux: a port is
 * the root port if it is br->root_port, designated if its designated bridge/port are the bridge/port itself, and blocking otherwise.
 *
 * Time is an integer number of seconds (the kernel rounds the timers to whole seconds with round_jiffies): hello time 2 s, max age 20 s, forward delay 15 s, hold time 1 s. A BPDU is delivered at the time
 * it is sent (after the events already scheduled for this second). The simulation is a queue of events (BPDU arrivals and timer expirations) processed one by one.
 * Point-to-point links only (several links between the same two bridges are allowed). Not simulated: the MAC learning and the forwarding of data frames, the bridge ageing / garbage collection, RSTP, VLANs,
 * the bridge MAC address election (each bridge has a fixed MAC), shared segments.
 *
 * Depends on routing.js (injectCss). The logic is in ProtoDemo.stpClock (tests/stp_clock.js). The variant without timers, where the user clicks the bridges to send the BPDUs, is stp.js.
 */
(function (global) {
  "use strict";
  var ProtoDemo = global.ProtoDemo || (global.ProtoDemo = { protocols: {} });
  var base = ProtoDemo.routing || {};

  var DEFAULT_LINKS = "B1-B2:19, B1-B3:19, B2-B3:19, B2-B4:19, B3-B5:19, B4-B5:19";
  var DEFAULT_POSITIONS = "B1:100,180; B2:250,70; B3:250,290; B4:450,70; B5:450,290";
  var DEFAULT_COST = 19, DEFAULT_PRIO = 32768, PORT_PRIO = 128, HOLD_TIME = 1, MESSAGE_AGE_INCR = 1;
  var NOBPDU = "";

  function hex(n, w) { var s = n.toString(16); while (s.length < w) s = "0" + s; return s; }
  function bidStr(prio, mac) { return hex(prio, 4) + "." + mac.replace(/:/g, "").toLowerCase(); }
  function portIdStr(id) { return hex(id, 4); }

  // ------------------------------------------------------------------ parsing
  function parseTopology(linksText, posText) {
    var errors = [], links = [], bridges = [], i;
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
    // the number of a link among the parallel links of the same pair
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
  function newTimer() { return { exp: null, gen: 0 }; }
  function pending(t) { return t.exp !== null; }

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
    topo.bridges.forEach(function (b) { if (pr.map[b] === undefined) return; });
    Object.keys(pr.map).concat(Object.keys(mc.map)).forEach(function (b) { if (topo.bridges.indexOf(b) < 0) errors.push("Unknown bridge " + b); });
    if (errors.length) return { errors: errors, sim: null };
    var sim = { t: 0, seq: 0, events: [], bridges: {}, order: topo.bridges.slice(), links: topo.links, pos: topo.pos, lines: [], bpduId: 0, params: { hello: hello, maxAge: maxAge, forwardDelay: fd } };
    topo.bridges.forEach(function (name, i) {
      var mac = mc.map[name] || "02:00:00:00:00:" + hex(i + 1, 2), prio = pr.map[name] === undefined ? DEFAULT_PRIO : parseInt(pr.map[name], 10), id = bidStr(prio, mac);
      sim.bridges[name] = { name: name, mac: mac.toLowerCase(), prio: prio, bridge_id: id, designated_root: id, root_path_cost: 0, root_port: 0, max_age: maxAge, hello_time: hello, forward_delay: fd,
        bridge_max_age: maxAge, bridge_hello_time: hello, bridge_forward_delay: fd, topology_change: 0, topology_change_detected: 0, hello_timer: newTimer(), tcn_timer: newTimer(), topology_change_timer: newTimer(), ports: [] };
    });
    topo.links.forEach(function (l) {
      var A = sim.bridges[l.a], B = sim.bridges[l.b];
      function mk(br, no, cost) { return { no: no, name: "eth" + (no - 1), priority: PORT_PRIO, port_id: (PORT_PRIO << 8) | no, path_cost: cost, state: "disabled", designated_root: br.designated_root, designated_cost: 0, designated_bridge: br.bridge_id, designated_port: (PORT_PRIO << 8) | no, topology_change_ack: 0, config_pending: 0, message_age_timer: newTimer(), forward_delay_timer: newTimer(), hold_timer: newTimer(), link: l.id, bridge: br.name, up: true, lastBpdu: null }; }
      var pa = mk(A, A.ports.length + 1, l.c1), pb = mk(B, B.ports.length + 1, l.c2);
      pa.peer = { bridge: B.name, port: pb.no }; pb.peer = { bridge: A.name, port: pa.no };
      A.ports.push(pa); B.ports.push(pb); l.up = true; l.pa = pa.no; l.pb = pb.no;
    });
    sim.order.forEach(function (n) { enableBridge(sim, sim.bridges[n]); });
    return { errors: [], sim: sim };
  }

  // ---- helpers
  function L(sim, kind, b, p, text) { sim.lines.push({ t: sim.t, kind: kind, bridge: b ? b.name : null, port: p ? p.name : null, text: text }); }
  function pn(b, p) { return b.name + " " + p.name; }
  function isRoot(b) { return b.bridge_id === b.designated_root; }
  function isDesignatedPort(b, p) { return p.designated_bridge === b.bridge_id && p.designated_port === p.port_id; }
  function isDesignatedForSomePort(b) { return b.ports.some(function (p) { return p.state !== "disabled" && p.designated_bridge === b.bridge_id; }); }
  function portNo(b, no) { return no ? b.ports[no - 1] : null; }
  function modTimer(sim, b, tmr, delay, kind, p) {
    tmr.gen++; tmr.exp = sim.t + delay;
    sim.events.push({ t: tmr.exp, seq: sim.seq++, type: "timer", bridge: b.name, port: p ? p.no : 0, kind: kind, tmr: tmr, gen: tmr.gen });
  }
  function delTimer(tmr) { tmr.gen++; tmr.exp = null; }
  function remaining(sim, tmr) { return tmr.exp === null ? 0 : tmr.exp - sim.t; }
  function setState(sim, b, p, st, why) {
    var old = p.state; p.state = st;
    L(sim, "state", b, p, pn(b, p) + ": " + old + " → " + st + (why ? " (" + why + ")" : ""));
  }

  // ---- BPDUs
  function bpduText(x) {
    if (x.type === "tcn") return "TCN BPDU (topology change notification)";
    var fl = [];
    if (x.tc) fl.push("TC"); if (x.tca) fl.push("TCA");
    return "Config BPDU: root " + x.root + " cost " + x.cost + " bridge " + x.bridge + " port " + portIdStr(x.port) + " age " + x.age + " max-age " + x.max_age + " hello " + x.hello + " fd " + x.fd + " flags " + (fl.length ? fl.join("+") : "none");
  }
  function send(sim, b, p, bpdu) {
    if (p.state === "disabled" || !p.up) return;
    var peer = sim.bridges[p.peer.bridge];
    bpdu.id = ++sim.bpduId;
    sim.events.push({ t: sim.t, seq: sim.seq++, type: "bpdu", from: { bridge: b.name, port: p.no }, to: { bridge: peer.name, port: p.peer.port }, bpdu: bpdu, link: p.link });
    L(sim, "send", b, p, pn(b, p) + " sends " + bpduText(bpdu) + " to " + peer.name + " " + peer.ports[p.peer.port - 1].name + ".");
  }
  function transmitConfig(sim, b, p) {
    if (pending(p.hold_timer)) { p.config_pending = 1; L(sim, "info", b, p, pn(b, p) + ": the hold timer is running: the BPDU is postponed (config pending)."); return; }
    var x = { type: "config", root: b.designated_root, cost: b.root_path_cost, bridge: b.bridge_id, port: p.port_id, age: 0, max_age: b.max_age, hello: b.hello_time, fd: b.forward_delay, tc: b.topology_change, tca: p.topology_change_ack };
    if (!isRoot(b)) { var rp = portNo(b, b.root_port); x.age = b.max_age - remaining(sim, rp.message_age_timer) + MESSAGE_AGE_INCR; }
    if (x.age < b.max_age) {
      send(sim, b, p, x);
      p.topology_change_ack = 0; p.config_pending = 0;
      modTimer(sim, b, p.hold_timer, HOLD_TIME, "hold", p);
    } else L(sim, "drop", b, p, pn(b, p) + ": the message age (" + x.age + ") reaches the max age (" + b.max_age + "): the BPDU is not sent.");
  }
  function configBpduGeneration(sim, b) {
    b.ports.forEach(function (p) { if (p.state !== "disabled" && isDesignatedPort(b, p)) transmitConfig(sim, b, p); });
  }
  function transmitTcn(sim, b) {
    var p = portNo(b, b.root_port);
    if (p) send(sim, b, p, { type: "tcn" });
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
    setState(sim, b, p, "listening", "forward delay timer " + b.forward_delay + " s");
    modTimer(sim, b, p.forward_delay_timer, b.forward_delay, "fwd", p);
  }
  function makeBlocking(sim, b, p) {
    if (p.state !== "disabled" && p.state !== "blocking") {
      if (p.state === "forwarding" || p.state === "learning") topologyChangeDetection(sim, b);
      setState(sim, b, p, "blocking", "neither root port nor designated port");
      delTimer(p.forward_delay_timer);
    }
  }
  function portStateSelection(sim, b) {
    b.ports.forEach(function (p) {
      if (p.state === "disabled") return;
      if (p.no === b.root_port) { p.config_pending = 0; p.topology_change_ack = 0; makeForwarding(sim, b, p); }
      else if (isDesignatedPort(b, p)) { delTimer(p.message_age_timer); makeForwarding(sim, b, p); }
      else { p.config_pending = 0; p.topology_change_ack = 0; makeBlocking(sim, b, p); }
    });
  }
  function becomeRootBridge(sim, b) {
    L(sim, "info", b, null, b.name + " becomes the root bridge.");
    b.max_age = b.bridge_max_age; b.hello_time = b.bridge_hello_time; b.forward_delay = b.bridge_forward_delay;
    topologyChangeDetection(sim, b);
    delTimer(b.tcn_timer);
    configBpduGeneration(sim, b);
    modTimer(sim, b, b.hello_timer, b.hello_time, "hello", null);
  }

  // ---- topology changes
  function topologyChangeDetection(sim, b) {
    var root = isRoot(b);
    L(sim, "tc", b, null, b.name + ": topology change detected, " + (root ? "propagating (TC flag in the BPDUs for forward delay + max age = " + (b.bridge_forward_delay + b.bridge_max_age) + " s)" : "sending a TCN BPDU towards the root") + ".");
    if (root) { b.topology_change = 1; modTimer(sim, b, b.topology_change_timer, b.bridge_forward_delay + b.bridge_max_age, "tc", null); }
    else if (!b.topology_change_detected) { transmitTcn(sim, b); modTimer(sim, b, b.tcn_timer, b.bridge_hello_time, "tcn", null); }
    b.topology_change_detected = 1;
  }
  function topologyChangeAcknowledged(sim, b) { L(sim, "tc", b, null, b.name + ": the topology change is acknowledged: the TCN timer is stopped."); b.topology_change_detected = 0; delTimer(b.tcn_timer); }
  function topologyChangeAcknowledge(sim, b, p) { p.topology_change_ack = 1; transmitConfig(sim, b, p); }

  // ---- reception
  function supersedes(sim, b, p, x) {
    if (x.root < p.designated_root) return "the root is better"; if (x.root > p.designated_root) return false;
    if (x.cost < p.designated_cost) return "the root path cost is lower"; if (x.cost > p.designated_cost) return false;
    if (x.bridge < p.designated_bridge) return "the designated bridge is better"; if (x.bridge > p.designated_bridge) return false;
    if (x.bridge !== b.bridge_id) return "same designated bridge, from another bridge: it is an update";
    if (x.port <= p.designated_port) return "same designated bridge and port";
    return false;
  }
  function recordConfigInformation(sim, b, p, x) {
    p.designated_root = x.root; p.designated_cost = x.cost; p.designated_bridge = x.bridge; p.designated_port = x.port;
    modTimer(sim, b, p.message_age_timer, x.max_age - x.age, "msgage", p);
  }
  function recordConfigTimeoutValues(b, x) { b.max_age = x.max_age; b.hello_time = x.hello; b.forward_delay = x.fd; b.topology_change = x.tc ? 1 : 0; }
  function receivedConfigBpdu(sim, b, p, x) {
    var wasRoot = isRoot(b), why = supersedes(sim, b, p, x);
    if (why) {
      L(sim, "info", b, p, pn(b, p) + ": the BPDU supersedes the information of the port (" + why + "): it is recorded (message age timer " + (x.max_age - x.age) + " s).");
      recordConfigInformation(sim, b, p, x);
      configurationUpdate(sim, b);
      portStateSelection(sim, b);
      if (!isRoot(b) && wasRoot) {
        delTimer(b.hello_timer);
        if (b.topology_change_detected) { delTimer(b.topology_change_timer); transmitTcn(sim, b); modTimer(sim, b, b.tcn_timer, b.bridge_hello_time, "tcn", null); }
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
    if (isDesignatedPort(b, p)) { L(sim, "tc", b, p, pn(b, p) + ": TCN BPDU received on a designated port: it is acknowledged (TCA flag) and the topology change is propagated."); topologyChangeDetection(sim, b); topologyChangeAcknowledge(sim, b, p); }
    else L(sim, "info", b, p, pn(b, p) + ": TCN BPDU received on a port that is not designated: ignored.");
  }
  function rcv(sim, b, p, x) {
    p.lastBpdu = { bpdu: x, t: sim.t };
    L(sim, "recv", b, p, pn(b, p) + " receives " + bpduText(x) + ".");
    if (p.state === "disabled") { L(sim, "drop", b, p, "The port is disabled: the BPDU is ignored."); return; }
    if (x.type === "config") {
      if (x.age >= x.max_age) { L(sim, "drop", b, p, "The message age (" + x.age + ") reaches the max age (" + x.max_age + "): the BPDU is discarded."); return; }
      receivedConfigBpdu(sim, b, p, x);
    } else receivedTcnBpdu(sim, b, p);
  }

  // ---- timers
  function helloTimerExpired(sim, b) { L(sim, "info", b, null, b.name + ": hello timer: the designated ports send a Config BPDU."); configBpduGeneration(sim, b); modTimer(sim, b, b.hello_timer, b.hello_time, "hello", null); }
  function tcnTimerExpired(sim, b) { L(sim, "tc", b, null, b.name + ": TCN timer: the TCN BPDU is sent again (it was not acknowledged)."); transmitTcn(sim, b); modTimer(sim, b, b.tcn_timer, b.bridge_hello_time, "tcn", null); }
  function topologyChangeTimerExpired(sim, b) { L(sim, "tc", b, null, b.name + ": the topology change timer expires: the TC flag is cleared."); b.topology_change_detected = 0; b.topology_change = 0; }
  function messageAgeTimerExpired(sim, b, p) {
    if (p.state === "disabled") return;
    L(sim, "drop", b, p, pn(b, p) + ": message age timer expired: the information received from " + p.designated_bridge + " is too old.");
    var wasRoot = isRoot(b);
    becomeDesignatedPort(b, p);
    configurationUpdate(sim, b);
    portStateSelection(sim, b);
    if (isRoot(b) && !wasRoot) becomeRootBridge(sim, b);
  }
  function forwardDelayTimerExpired(sim, b, p) {
    if (p.state === "listening") { setState(sim, b, p, "learning", "forward delay timer expired"); modTimer(sim, b, p.forward_delay_timer, b.forward_delay, "fwd", p); }
    else if (p.state === "learning") {
      setState(sim, b, p, "forwarding", "forward delay timer expired");
      if (isDesignatedForSomePort(b)) topologyChangeDetection(sim, b);
    }
  }
  function holdTimerExpired(sim, b, p) { if (p.config_pending) { L(sim, "info", b, p, pn(b, p) + ": hold timer expired: the postponed BPDU is sent."); transmitConfig(sim, b, p); } }

  // ---- enabling / disabling
  function initPort(b, p) { becomeDesignatedPort(b, p); p.state = "blocking"; p.topology_change_ack = 0; p.config_pending = 0; }
  function enablePort(sim, b, p) {
    L(sim, "info", b, p, pn(b, p) + ": the port is enabled (blocking, designated until a better BPDU is received).");
    initPort(b, p);
    portStateSelection(sim, b);
  }
  function disablePort(sim, b, p) {
    var wasRoot = isRoot(b);
    becomeDesignatedPort(b, p);
    p.state = "disabled"; p.topology_change_ack = 0; p.config_pending = 0;
    L(sim, "state", b, p, pn(b, p) + ": the port is disabled (link down).");
    delTimer(p.message_age_timer); delTimer(p.forward_delay_timer); delTimer(p.hold_timer);
    configurationUpdate(sim, b);
    portStateSelection(sim, b);
    if (isRoot(b) && !wasRoot) becomeRootBridge(sim, b);
  }
  function enableBridge(sim, b) {
    modTimer(sim, b, b.hello_timer, b.hello_time, "hello", null);
    configBpduGeneration(sim, b);
    b.ports.forEach(function (p) { if (p.up) enablePort(sim, b, p); });
  }

  /** the link goes down / up: both ports lose / get the carrier (the BPDUs in flight on the link are lost) */
  function setLinkUp(sim, id, up) {
    var l = sim.links[id], start = sim.lines.length;
    if (!l || !!l.up === !!up) return null;
    l.up = !!up;
    var lost = 0;
    L(sim, up ? "ok" : "drop", null, null, "The link " + l.a + "–" + l.b + (l.par || l.npar > 1 ? " (#" + (l.par + 1) + ")" : "") + (up ? " is repaired." : " fails."));
    if (!up) sim.events = sim.events.filter(function (e) { if (e.type === "bpdu" && e.link === id) { lost++; L(sim, "drop", null, null, "The " + bpduText(e.bpdu) + " on the link is lost."); return false; } return true; });
    [[l.a, l.pa], [l.b, l.pb]].forEach(function (x) {
      var b = sim.bridges[x[0]], p = b.ports[x[1] - 1];
      p.up = !!up;
      if (up) enablePort(sim, b, p); else if (p.state !== "disabled") disablePort(sim, b, p);
    });
    return { lines: sim.lines.slice(start), lost: lost };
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
    return { lines: sim.lines.slice(start) };
  }
  /** brctl setpathcost */
  function setPathCost(sim, name, no, cost) {
    var b = sim.bridges[name], p = b && b.ports[no - 1], start = sim.lines.length;
    if (!p || !(cost >= 1 && cost <= 65535) || cost === p.path_cost) return null;
    L(sim, "info", b, p, "brctl setpathcost " + b.name + " " + p.name + " " + cost + " (was " + p.path_cost + ").");
    p.path_cost = cost;
    configurationUpdate(sim, b);
    portStateSelection(sim, b);
    return { lines: sim.lines.slice(start) };
  }
  /** brctl setportprio (the priority is a multiple of 16 in 802.1D, the kernel accepts 0..255) */
  function setPortPriority(sim, name, no, prio) {
    var b = sim.bridges[name], p = b && b.ports[no - 1], start = sim.lines.length;
    if (!p || !(prio >= 0 && prio <= 255) || prio === p.priority) return null;
    var nid = (prio << 8) | p.no;
    L(sim, "info", b, p, "brctl setportprio " + b.name + " " + p.name + " " + prio + ": the port id becomes " + portIdStr(nid) + ".");
    if (isDesignatedPort(b, p)) p.designated_port = nid;
    p.port_id = nid; p.priority = prio;
    if (b.bridge_id === p.designated_bridge && p.port_id < p.designated_port) { becomeDesignatedPort(b, p); portStateSelection(sim, b); }
    return { lines: sim.lines.slice(start) };
  }

  // ---- the event loop
  function valid(e) { return e.type === "bpdu" || e.tmr.gen === e.gen; }
  function nextEvent(sim) {
    sim.events = sim.events.filter(valid);
    var best = null;
    sim.events.forEach(function (e) { if (!best || e.t < best.t || (e.t === best.t && e.seq < best.seq)) best = e; });
    return best;
  }
  function upcoming(sim, n) {
    sim.events = sim.events.filter(valid);
    return sim.events.slice().sort(function (a, b) { return a.t - b.t || a.seq - b.seq; }).slice(0, n || 8);
  }
  /** processes the next event (a BPDU arrival or a timer expiration) */
  function step(sim, only) {
    var ev = only || nextEvent(sim);
    if (!ev) return null;
    sim.events.splice(sim.events.indexOf(ev), 1);
    sim.t = ev.t;
    var start = sim.lines.length, b = sim.bridges[ev.type === "bpdu" ? ev.to.bridge : ev.bridge];
    if (ev.type === "bpdu") {
      var p = b.ports[ev.to.port - 1];
      rcv(sim, b, p, ev.bpdu);
    } else {
      var p2 = ev.port ? b.ports[ev.port - 1] : null;
      ev.tmr.exp = null;
      if (ev.kind === "hello") helloTimerExpired(sim, b);
      else if (ev.kind === "tcn") tcnTimerExpired(sim, b);
      else if (ev.kind === "tc") topologyChangeTimerExpired(sim, b);
      else if (ev.kind === "msgage") messageAgeTimerExpired(sim, b, p2);
      else if (ev.kind === "fwd") forwardDelayTimerExpired(sim, b, p2);
      else if (ev.kind === "hold") holdTimerExpired(sim, b, p2);
    }
    return { ev: ev, lines: sim.lines.slice(start) };
  }
  /** delivers the BPDUs that are in flight now (and those they cause), leaving the timers that expire at the same time */
  function deliverInFlight(sim) {
    var lines = [], n = 0, e;
    while ((e = sim.events.filter(function (x) { return x.type === "bpdu" && x.t <= sim.t; }).sort(function (a, b) { return a.seq - b.seq; })[0]) && n++ < 10000) lines = lines.concat(step(sim, e).lines);
    return { lines: lines, events: n };
  }
  /** processes the events of the time interval up to the time t (included) and moves the clock to t */
  function runUntil(sim, t) {
    var start = sim.lines.length, n = 0, e;
    while ((e = nextEvent(sim)) && e.t <= t && n < 100000) { step(sim); n++; }
    if (sim.t < t) sim.t = t;
    return { lines: sim.lines.slice(start), events: n };
  }
  /** the BPDUs that are in flight at the current time */
  function bpdusInFlight(sim) { return sim.events.filter(function (e) { return e.type === "bpdu"; }); }
  function stable(sim) {
    return sim.order.every(function (n) {
      var b = sim.bridges[n];
      return !b.topology_change && !b.topology_change_detected && b.ports.every(function (p) { return p.state !== "listening" && p.state !== "learning"; });
    }) && bpdusInFlight(sim).length === 0;
  }
  /** runs (event by event) until the protocol is stable (all the ports forwarding, blocking or disabled and no topology change) or the time limit */
  function runStable(sim, limit) {
    var start = sim.lines.length, e;
    while (!stable(sim) && (e = nextEvent(sim)) && e.t <= sim.t + (limit || 300)) step(sim);
    return { lines: sim.lines.slice(start), stable: stable(sim) };
  }

  // ---- views
  function role(b, p) { return p.state === "disabled" ? "disabled" : p.no === b.root_port ? "root" : isDesignatedPort(b, p) ? "designated" : "alternate"; }
  function timerText(v) { var s = String(v); while (s.length < 4) s = " " + s; return s + ".00"; }
  /** the output of `brctl showstp` for the bridge */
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
    o.push(" hello timer\t\t" + timerText(remaining(sim, b.hello_timer)) + "\t\t\ttcn timer\t\t" + timerText(remaining(sim, b.tcn_timer)));
    o.push(" topology change timer\t" + timerText(remaining(sim, b.topology_change_timer)) + "\t\t\tgc timer\t\t" + timerText(0));
    o.push(" flags\t\t\t" + (b.topology_change ? "TOPOLOGY_CHANGE " : "") + (b.topology_change_detected ? "TOPOLOGY_CHANGE_DETECTED " : ""));
    o.push("");
    b.ports.forEach(function (p) {
      var st = p.state; while (st.length < 9) st = " " + st;
      o.push("");
      o.push(p.name + " (" + p.no + ")");
      o.push(" port id\t\t" + portIdStr(p.port_id) + "\t\t\tstate\t\t\t" + st);
      o.push(" designated root\t" + p.designated_root + "\tpath cost\t\t" + pad4(p.path_cost));
      o.push(" designated bridge\t" + p.designated_bridge + "\tmessage age timer\t" + timerText(remaining(sim, p.message_age_timer)));
      o.push(" designated port\t" + portIdStr(p.designated_port) + "\t\t\tforward delay timer\t" + timerText(remaining(sim, p.forward_delay_timer)));
      o.push(" designated cost\t" + pad4(p.designated_cost) + "\thold timer\t\t" + timerText(remaining(sim, p.hold_timer)));
      o.push(" flags\t\t\t" + (p.config_pending ? "CONFIG_PENDING " : "") + (p.topology_change_ack ? "TOPOLOGY_CHANGE_ACK " : ""));
      o.push("");
    });
    return o.join("\n");
  }

  /** the steady state computed directly (for each connected component of the links that are up): the root, the root path costs, the root ports and the state of every port */
  function expected(sim) {
    var res = { root: {}, cost: {}, rootPort: {}, state: {} }, seen = {};
    sim.order.forEach(function (n) {
      if (seen[n]) return;
      var comp = [n], q = [n]; seen[n] = 1;
      while (q.length) { var x = q.shift(); sim.bridges[x].ports.forEach(function (p) { if (p.up && !seen[p.peer.bridge]) { seen[p.peer.bridge] = 1; comp.push(p.peer.bridge); q.push(p.peer.bridge); } }); }
      var root = comp.slice().sort(function (a, b) { return sim.bridges[a].bridge_id < sim.bridges[b].bridge_id ? -1 : 1; })[0], cost = {}, done = {};
      comp.forEach(function (c) { cost[c] = Infinity; }); cost[root] = 0;
      for (var k = 0; k < comp.length; k++) {   // Dijkstra
        var u = null; comp.forEach(function (c) { if (!done[c] && (u === null || cost[c] < cost[u])) u = c; });
        done[u] = 1;
        sim.bridges[u].ports.forEach(function (p) { if (!p.up) return; var v = p.peer.bridge, pc = sim.bridges[v].ports[p.peer.port - 1].path_cost; if (cost[u] + pc < cost[v]) cost[v] = cost[u] + pc; });
      }
      comp.forEach(function (c) {
        var b = sim.bridges[c], best = null;
        res.root[c] = sim.bridges[root].bridge_id; res.cost[c] = cost[c];
        if (c !== root) b.ports.forEach(function (p) {
          if (!p.up) return;
          var u = sim.bridges[p.peer.bridge], up = u.ports[p.peer.port - 1], tot = cost[u.name] + p.path_cost;
          if (tot !== cost[c]) return;
          var key = [u.bridge_id, up.port_id, p.port_id];
          if (!best || key[0] < best.key[0] || (key[0] === best.key[0] && (key[1] < best.key[1] || (key[1] === best.key[1] && key[2] < best.key[2])))) best = { p: p, key: key };
        });
        res.rootPort[c] = best ? best.p.no : 0;
        b.ports.forEach(function (p) {
          if (!p.up) { res.state[c + "/" + p.no] = "disabled"; return; }
          if (best && p.no === best.p.no) { res.state[c + "/" + p.no] = "forwarding"; return; }
          var u = sim.bridges[p.peer.bridge], up = u.ports[p.peer.port - 1];
          // designated on this segment if (root path cost, bridge id, port id) is the lowest
          var mine = [cost[c], b.bridge_id, p.port_id], theirs = [cost[u.name], u.bridge_id, up.port_id];
          var win = mine[0] !== theirs[0] ? mine[0] < theirs[0] : mine[1] !== theirs[1] ? mine[1] < theirs[1] : mine[2] < theirs[2];
          res.state[c + "/" + p.no] = win ? "forwarding" : "blocking";
        });
      });
    });
    return res;
  }

  ProtoDemo.stpClock = {
    DEFAULT_LINKS: DEFAULT_LINKS, DEFAULT_POSITIONS: DEFAULT_POSITIONS, DEFAULT_COST: DEFAULT_COST, DEFAULT_PRIO: DEFAULT_PRIO,
    parseTopology: parseTopology, makeSim: makeSim, step: step, deliverInFlight: deliverInFlight, runUntil: runUntil, runStable: runStable, stable: stable, nextEvent: nextEvent, upcoming: upcoming, bpdusInFlight: bpdusInFlight,
    setLinkUp: setLinkUp, setBridgePriority: setBridgePriority, setPathCost: setPathCost, setPortPriority: setPortPriority,
    showStp: showStp, expected: expected, role: role, isRoot: isRoot, isDesignatedPort: isDesignatedPort, bpduText: bpduText, bidStr: bidStr, portIdStr: portIdStr, remaining: remaining
  };

  // ------------------------------------------------------------------ the page
  function esc(x) { return String(x).replace(/&/g, "&amp;").replace(/</g, "&lt;"); }
  var RADIUS = 26;
  var STATE_COLORS = { forwarding: "#2e9e44", learning: "#f0a000", listening: "#e6d200", blocking: "#d0342c", disabled: "#888888" };
  var STATE_LETTERS = { forwarding: "F", learning: "Ln", listening: "Ls", blocking: "B", disabled: "X" };
  var CSS = [
    ".sc-link .sc-line{stroke:var(--rt-link);stroke-width:3;fill:none}.sc-link{cursor:pointer}.sc-link .rt-hit{stroke:transparent;stroke-width:14}.sc-link.sc-sel .sc-line{stroke-width:6}",
    ".sc-link.sc-active .sc-line{stroke:#2e9e44;stroke-width:6}.sc-link.sc-blocked .sc-line{stroke:#d0342c;stroke-dasharray:8 6}.sc-link.sc-trans .sc-line{stroke:#f0a000;stroke-dasharray:3 5}.sc-link.sc-dead .sc-line{stroke:#888;stroke-dasharray:2 7}",
    ".sc-cost rect{fill:var(--sc-bg,#fff);stroke:var(--rt-link)}.sc-cost text{font-size:10px;fill:currentColor}.rt{--sc-bg:#fff}@media (prefers-color-scheme:dark){.rt{--sc-bg:#222}}",
    ".sc-node .rt-circ{fill:var(--sc-bg);stroke:var(--rt-link);stroke-width:3}.sc-node.sc-root .rt-circ{fill:#fde68a}.sc-node.sc-cur .rt-circ{stroke:var(--rt-msg);stroke-width:7}.sc-node .rt-name{font-weight:700;fill:currentColor;font-size:14px}.sc-node .sc-id{font-size:9px;fill:currentColor}.sc-roottag{font-size:10px;font-weight:700;fill:#b45309}",
    ".sc-port circle{stroke:#333;stroke-width:1.5}.sc-port circle.sc-rootring{fill:none;stroke:#1f4fd1;stroke-width:3.5}.sc-port text{font-size:9px;font-weight:700;fill:#000}",
    ".sc-port text.sc-badge{font-size:11px;font-weight:700}.sc-badge.sc-R{fill:#1f4fd1}.sc-badge.sc-D{fill:#1b7a2b}.sc-badge.sc-A{fill:#d0342c}.sc-rarrow{stroke:#1f4fd1;stroke-width:3.5;fill:none;pointer-events:none}",
    ".sc-msg{cursor:help}.sc-msg circle{stroke-width:2.5}.sc-msg text{font-size:10px;font-weight:700;fill:#fff}.sc-msg.sc-tcn circle{fill:#d0342c;stroke:#d0342c}.sc-msg.sc-config circle{fill:#1f6fd1;stroke:#1f6fd1}",
    ".sc-clock{font-size:1.1em;font-weight:700;margin:.3em 0}.sc-legend{font-size:.85em}.sc-legend span{display:inline-block;margin-right:.9em}.sc-swatch{display:inline-block;width:.9em;height:.9em;border-radius:50%;vertical-align:-1px;margin-right:.25em;border:1px solid #333}",
    ".sc-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(430px,1fr));gap:.6em}.sc-card{border:1px solid rgba(128,128,128,.45);border-radius:8px;padding:.3em .6em}.sc-card.sc-cur{border-color:var(--rt-msg);border-width:3px}.sc-card h4{margin:.1em 0}",
    ".sc-pre{font-family:monospace;font-size:.78em;white-space:pre;overflow-x:auto;margin:.2em 0;line-height:1.25}",
    ".sc-t{border-collapse:collapse;font-size:.85em;margin:.2em 0}.sc-t th,.sc-t td{border:1px solid rgba(128,128,128,.35);padding:.1em .45em;text-align:left}.sc-t input{width:5em;font:inherit}",
    ".sc-events{font-size:.85em;margin:.3em 0}.sc-events table{border-collapse:collapse}.sc-events td,.sc-events th{border:1px solid rgba(128,128,128,.35);padding:.1em .45em;text-align:left}",
    ".sc-tl{font-weight:700;margin-top:.5em;border-top:1px solid rgba(128,128,128,.4)}.sc-send{color:#1f6fd1}.sc-recv{font-weight:700}.sc-state{color:#b45309;font-weight:700}.sc-tc{color:#8e24aa}.sc-drop{color:var(--rt-news)}.sc-ok{color:var(--rt-up)}"
  ].join("\n");
  function injectCss() {
    if (base.injectCss) base.injectCss();
    if (typeof document === "undefined" || document.getElementById("sc-css")) return;
    var st = document.createElement("style"); st.id = "sc-css"; st.textContent = CSS; document.head.appendChild(st);
  }
  var FIELDS = [
    { key: "links", label: "Links between the bridges with the path cost of their ports: B1-B2:19, B1-B3:4, … ('B1-B2:19/100': cost of the port of B1 / of B2; parallel links are allowed; at most 8 bridges)", attr: "links", def: DEFAULT_LINKS, wide: 1 },
    { key: "positions", label: "Bridge positions (optional): B1:x,y; B2:x,y … in a 700 × 360 area", attr: "positions", def: null, wide: 1 },
    { key: "priorities", label: "Bridge priorities (default 32768): B1: 4096; B3: 8192", attr: "priorities", def: "" },
    { key: "macs", label: "MAC addresses (default 02:00:00:00:00:NN): B1: 52:54:00:00:00:01", attr: "macs", def: "" },
    { key: "hello", label: "Hello time (s, 1-10)", attr: "hello", def: "2" },
    { key: "maxAge", label: "Max age (s, 6-40)", attr: "max-age", def: "20" },
    { key: "forwardDelay", label: "Forward delay (s, 2-30)", attr: "forward-delay", def: "15" }
  ];
  function lerp(p, q, t, off) { var dx = q.x - p.x, dy = q.y - p.y, len = Math.sqrt(dx * dx + dy * dy) || 1; return { x: p.x + dx * t - dy / len * off, y: p.y + dy * t + dx * off / len }; }
  function linkOff(l) { return (l.par - (l.npar - 1) / 2) * 16; }
  function evDesc(sim, e) {
    if (e.type === "bpdu") return (e.bpdu.type === "tcn" ? "TCN BPDU " : "Config BPDU ") + e.from.bridge + " " + sim.bridges[e.from.bridge].ports[e.from.port - 1].name + " → " + e.to.bridge + " " + sim.bridges[e.to.bridge].ports[e.to.port - 1].name;
    var names = { hello: "hello timer", tcn: "TCN timer", tc: "topology change timer", msgage: "message age timer", fwd: "forward delay timer", hold: "hold timer" };
    return e.bridge + (e.port ? " " + sim.bridges[e.bridge].ports[e.port - 1].name : "") + " " + names[e.kind] + " expires";
  }

  function svgOf(sim, cur, sel) {
    var o = ['<svg viewBox="0 0 700 360" width="100%" role="img" aria-label="Network of bridges"><defs><marker id="sc-ar" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="#1f4fd1"/></marker></defs>'];
    sim.links.forEach(function (l) {
      var A = sim.bridges[l.a], B = sim.bridges[l.b], pa = A.ports[l.pa - 1], pb = B.ports[l.pb - 1], p = sim.pos[l.a], q = sim.pos[l.b], off = linkOff(l);
      var cls = !l.up ? "sc-dead" : pa.state === "forwarding" && pb.state === "forwarding" ? "sc-active" : pa.state === "blocking" || pb.state === "blocking" ? "sc-blocked" : "sc-trans";
      var a = lerp(p, q, 0, off), b = lerp(p, q, 1, off), m = lerp(p, q, 0.5, off);
      o.push('<g class="sc-link ' + cls + (sel === l.id ? " sc-sel" : "") + '" data-l="' + l.id + '" tabindex="0" role="button" aria-label="Link ' + esc(l.a) + "-" + esc(l.b) + ': fail or repair it"><line class="rt-hit" x1="' + a.x + '" y1="' + a.y + '" x2="' + b.x + '" y2="' + b.y + '"/><line class="sc-line" x1="' + a.x + '" y1="' + a.y + '" x2="' + b.x + '" y2="' + b.y + '"/>' +
        '<g class="sc-cost"><title>path cost of the ports (' + esc(l.a) + " " + pa.name + ": " + pa.path_cost + ", " + esc(l.b) + " " + pb.name + ": " + pb.path_cost + ')</title><rect x="' + (m.x - 14) + '" y="' + (m.y - 8) + '" width="28" height="16" rx="4"/><text x="' + m.x + '" y="' + (m.y + 4) + '" text-anchor="middle">' + (pa.path_cost === pb.path_cost ? pa.path_cost : pa.path_cost + "/" + pb.path_cost) + "</text></g></g>");
    });
    sim.links.forEach(function (l) {   // the ports
      [[l.a, l.pa, l.b], [l.b, l.pb, l.a]].forEach(function (x) {
        var br = sim.bridges[x[0]], p = br.ports[x[1] - 1], P = sim.pos[x[0]], Q = sim.pos[x[2]], len = Math.sqrt((Q.x - P.x) * (Q.x - P.x) + (Q.y - P.y) * (Q.y - P.y)) || 1, c = lerp(P, Q, (RADIUS + 18) / len, linkOff(l)), r = T_role(br, p);
        var badge = r === "root" ? "R" : r === "designated" ? "D" : r === "alternate" ? "A" : "";
        o.push('<g class="sc-port" data-port="' + esc(br.name + "/" + p.no) + '" data-role="' + r + '"><title>' + esc(br.name + " " + p.name + " (" + p.no + "): " + p.state + ", " + r + (p.no === br.root_port ? " port (the best path to the root bridge)" : "")) + '</title>' +
          (r === "root" ? '<circle class="sc-rootring" cx="' + c.x + '" cy="' + c.y + '" r="15"/>' : "") +
          '<circle cx="' + c.x + '" cy="' + c.y + '" r="11" fill="' + STATE_COLORS[p.state] + '"/><text x="' + c.x + '" y="' + (c.y + 3) + '" text-anchor="middle">' + STATE_LETTERS[p.state] + "</text>" +
          (badge ? '<text class="sc-badge sc-' + badge + '" x="' + c.x + '" y="' + (c.y + 27) + '" text-anchor="middle">' + badge + "</text>" : "") + "</g>");
        if (r === "root") { var a1 = lerp(P, Q, (RADIUS + 36) / len, linkOff(l)), a2 = lerp(P, Q, (RADIUS + 62) / len, linkOff(l)); o.push('<line class="sc-rarrow" data-rarrow="' + esc(br.name + "/" + p.no) + '" x1="' + a1.x + '" y1="' + a1.y + '" x2="' + a2.x + '" y2="' + a2.y + '" marker-end="url(#sc-ar)"/>'); }
      });
    });
    sim.order.forEach(function (n) {
      var b = sim.bridges[n], p = sim.pos[n], root = isRoot(b);
      o.push('<g class="sc-node' + (root ? " sc-root" : "") + (cur === n ? " sc-cur" : "") + '" data-b="' + esc(n) + '"><circle class="rt-circ" cx="' + p.x + '" cy="' + p.y + '" r="' + RADIUS + '"/><text class="rt-name" x="' + p.x + '" y="' + (p.y - 1) + '" text-anchor="middle">' + esc(n) + '</text><text class="sc-id" x="' + p.x + '" y="' + (p.y + 11) + '" text-anchor="middle">' + b.prio + "·" + esc(b.mac.slice(-2)) + "</text>" + (root ? '<text class="sc-roottag" x="' + p.x + '" y="' + (p.y - RADIUS - 5) + '" text-anchor="middle">root</text>' : "") + "</g>");
    });
    var k = {};
    sim.events.filter(function (e) { return e.type === "bpdu"; }).forEach(function (e) {
      var l = sim.links[e.link], P = sim.pos[e.from.bridge], Q = sim.pos[e.to.bridge], key = e.link + ">" + e.to.bridge, i = k[key] = (k[key] === undefined ? 0 : k[key] + 1), c = lerp(P, Q, 0.72 - 0.07 * i, linkOff(l) - 14);
      o.push('<g class="sc-msg sc-' + e.bpdu.type + '" data-msg="' + e.bpdu.id + '"><title>' + esc(evDesc(sim, e) + "\n" + T_bpduText(e.bpdu)) + '</title><circle cx="' + c.x + '" cy="' + c.y + '" r="8"/><text x="' + c.x + '" y="' + (c.y + 3.5) + '" text-anchor="middle">' + (e.bpdu.type === "tcn" ? "T" : "C") + "</text></g>");
    });
    return o.join("") + "</svg>";
  }
  var T_role = role, T_bpduText = bpduText;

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
    hint.innerHTML = "Spanning tree protocol (IEEE 802.1D) as in the <b>Linux bridge</b> (<code>brctl stp br0 on</code>, <code>brctl showstp</code>). Every bridge starts as the root; its ports are <b>listening</b> (<b>Ls</b>, 15 s), then <b>learning</b> (<b>Ln</b>, 15 s), then <b>forwarding</b> (<b>F</b>); a port that is neither a root port nor a designated port becomes <b>blocking</b> (<b>B</b>). " +
      "Bridges send <b>Config BPDUs</b> (blue <b>C</b>) from their designated ports every hello time (2 s) and the root's information is relayed hop by hop; <b>TCN BPDUs</b> (red <b>T</b>) announce topology changes. <i>Next event</i> processes the next BPDU or timer; the other buttons move the clock. " +
      "<b>Click a link</b> to fail or repair it; change the bridge priority (<code>brctl setbridgeprio</code>) or the path cost of a port (<code>brctl setpathcost</code>) in the cards below. Hover a BPDU or a port for details.";
    var err = document.createElement("div"); err.className = "rt-err";
    var buttons = document.createElement("div"); buttons.className = "rt-buttons";
    function btn(t) { var b = document.createElement("button"); b.type = "button"; b.textContent = t; buttons.appendChild(b); return b; }
    var bNext = btn("Next event"), bFlight = btn("Deliver the BPDUs in flight"), b1 = btn("+1 s"), b10 = btn("+10 s"), bStable = btn("Run until stable"), bPlay = btn("Play"), bReset = btn("Reset");
    var clock = document.createElement("div"); clock.className = "sc-clock";
    var legend = document.createElement("div"); legend.className = "sc-legend";
    legend.innerHTML = ["forwarding", "learning", "listening", "blocking", "disabled"].map(function (s) { return "<span><i class='sc-swatch' style='background:" + STATE_COLORS[s] + "'></i>" + STATE_LETTERS[s] + " " + s + "</span>"; }).join("") + "<span><b style='color:#1f4fd1'>R</b> root port (blue ring and arrow towards the root bridge)</span><span><b style='color:#1b7a2b'>D</b> designated port</span><span><b style='color:#d0342c'>A</b> alternate: neither root nor designated, blocking</span><span>thick green link: both ports forwarding</span><span>dashed red: a port blocks</span>";
    var netDiv = document.createElement("div"), evDiv = document.createElement("div"); evDiv.className = "sc-events";
    var panel = document.createElement("div"); panel.className = "rt-linkedit";
    panel.innerHTML = '<span class="rt-ltitle"></span> <button type="button" class="rt-lfail">Fail the link</button> <button type="button" class="rt-lrestore">Repair the link</button> <button type="button" class="rt-lclose">Close</button>';
    var status = document.createElement("div"); status.className = "rt-status";
    var logDiv = document.createElement("div"); logDiv.className = "rt-log"; var cardsDiv = document.createElement("div");
    [det, hint, err, buttons, clock, legend, netDiv, panel, evDiv, status, logDiv, cardsDiv].forEach(function (x) { el.appendChild(x); });

    var sim = null, cur = null, sel = null, timer = null;
    function stopPlay() { if (timer) { clearInterval(timer); timer = null; } bPlay.textContent = "Play"; }
    function logLines(lines, head) {
      var d = document.createElement("div"), lastT = null, h = head ? "<div><b>" + esc(head) + "</b></div>" : "";
      d.className = "rt-entry";
      var out = [];
      lines.forEach(function (l) {
        if (l.t !== lastT) { out.push("<div class='sc-tl'>t = " + l.t + " s</div>"); lastT = l.t; }
        out.push("<div class='sc-" + l.kind + "'>" + esc(l.text) + "</div>");
      });
      d.innerHTML = h + out.join(""); logDiv.appendChild(d); logDiv.scrollTop = logDiv.scrollHeight;
    }
    function cardHtml(n) {
      var b = sim.bridges[n], rp = b.root_port ? b.ports[b.root_port - 1].name : "none";
      var o = ['<details open class="sc-card' + (cur === n ? " sc-cur" : "") + '" data-card="' + esc(n) + '"><summary><b>' + esc(n) + "</b> " + (isRoot(b) ? "(root bridge)" : "root port " + rp + ", root path cost " + b.root_path_cost) + "</summary>"];
      o.push("<div class='rt-small'>brctl setbridgeprio " + esc(n) + " <input type='number' min='0' max='65535' value='" + b.prio + "' data-prio='" + esc(n) + "' style='width:6em' aria-label='Priority of " + esc(n) + "'></div>");
      o.push("<table class='sc-t'><tr><th>port</th><th>state</th><th>role</th><th>path cost</th></tr>");
      b.ports.forEach(function (p) { o.push("<tr data-prow='" + esc(n + "/" + p.no) + "'><td>" + p.name + " (" + p.no + ")</td><td><i class='sc-swatch' style='background:" + STATE_COLORS[p.state] + "'></i>" + p.state + "</td><td>" + role(b, p) + "</td><td><input type='number' min='1' max='65535' value='" + p.path_cost + "' data-cost='" + esc(n + "|" + p.no) + "' aria-label='Path cost of " + esc(n + " " + p.name) + "'></td></tr>"); });
      o.push("</table><div class='rt-small'>brctl showstp " + esc(n) + "</div><pre class='sc-pre'>" + esc(showStp(sim, n)) + "</pre></details>");
      return o.join("");
    }
    function refresh() {
      netDiv.innerHTML = svgOf(sim, cur, sel);
      var l = sel !== null ? sim.links[sel] : null;
      panel.classList.toggle("rt-open", !!l);
      if (l) { panel.querySelector(".rt-ltitle").innerHTML = "<b>Link " + esc(l.a) + "–" + esc(l.b) + (l.npar > 1 ? " (#" + (l.par + 1) + ")" : "") + "</b>" + (l.up ? "" : ", <span class='rt-news'>failed</span>") + "."; panel.querySelector(".rt-lfail").disabled = !l.up; panel.querySelector(".rt-lrestore").disabled = l.up; }
      clock.textContent = "t = " + sim.t + " s" + (stable(sim) ? " — stable" : "");
      var up = upcoming(sim, 8);
      evDiv.innerHTML = "<b>Next events</b>: " + (up.length ? "<table><tr><th>time</th><th>event</th></tr>" + up.map(function (e, i) { return "<tr><td>" + (e.t === sim.t ? "now" : "t = " + e.t) + "</td><td>" + (i === 0 ? "<b>" : "") + esc(evDesc(sim, e)) + (i === 0 ? "</b>" : "") + "</td></tr>"; }).join("") + "</table>" : "none");
      var bp = bpdusInFlight(sim);
      if (bp.length) evDiv.innerHTML += "<div><b>BPDUs in flight</b>: <table><tr><th>from → to</th><th>BPDU</th></tr>" + bp.map(function (e) { return "<tr><td>" + esc(evDesc(sim, e).replace(/^(TCN|Config) BPDU /, "")) + "</td><td>" + esc(bpduText(e.bpdu)) + "</td></tr>"; }).join("") + "</table></div>";
      cardsDiv.innerHTML = '<div class="sc-cards">' + sim.order.map(cardHtml).join("") + "</div>";
      bNext.disabled = !nextEvent(sim); bFlight.disabled = !bp.length;
      status.textContent = bp.length + " BPDU" + (bp.length === 1 ? "" : "s") + " in flight.";
    }
    function reset() {
      stopPlay();
      var o = {}; Object.keys(inputs).forEach(function (k) { o[k] = inputs[k].value; });
      var r = makeSim(o);
      if (r.errors.length) { err.textContent = r.errors.join("\n"); return; }
      err.textContent = ""; sim = r.sim; cur = null; sel = null; logDiv.innerHTML = "";
      logLines(sim.lines, "Start: the bridges are enabled (brctl stp on)");
      sim.lines = [];
      refresh();
    }
    function after(res, head) { if (res && res.lines && res.lines.length) logLines(res.lines, head); sim.lines = []; refresh(); }
    bNext.addEventListener("click", function () { var r = step(sim); if (r) { cur = r.ev.type === "bpdu" ? r.ev.to.bridge : r.ev.bridge; after(r, evDesc(sim, r.ev)); } });
    bFlight.addEventListener("click", function () {
      var r = deliverInFlight(sim); cur = null;
      after(r, "The BPDUs in flight are delivered");
    });
    b1.addEventListener("click", function () { cur = null; after(runUntil(sim, sim.t + 1), "+1 s"); });
    b10.addEventListener("click", function () { cur = null; after(runUntil(sim, sim.t + 10), "+10 s"); });
    bStable.addEventListener("click", function () { cur = null; var r = runStable(sim, 300); after(r, r.stable ? "Run until stable" : "Run until stable (not stable after 300 s)"); });
    bPlay.addEventListener("click", function () {
      if (timer) { stopPlay(); return; }
      bPlay.textContent = "Pause";
      timer = setInterval(function () { cur = null; after(runUntil(sim, sim.t + 1), null); if (stable(sim)) { stopPlay(); logLines([{ t: sim.t, kind: "ok", text: "The protocol is stable." }]); } }, 350);
    });
    bReset.addEventListener("click", reset);
    netDiv.addEventListener("click", function (ev) { var g = ev.target; while (g && g !== netDiv && !(g.getAttribute && g.getAttribute("data-l") !== null)) g = g.parentNode; if (!g || g === netDiv) return; var i = parseInt(g.getAttribute("data-l"), 10); sel = sel === i ? null : i; refresh(); });
    netDiv.addEventListener("keydown", function (ev) { if (ev.key !== "Enter" && ev.key !== " ") return; var g = ev.target; if (g.getAttribute && g.getAttribute("data-l") !== null) { ev.preventDefault(); var i = parseInt(g.getAttribute("data-l"), 10); sel = sel === i ? null : i; refresh(); } });
    function linkOp(upNow) { var r = setLinkUp(sim, sel, upNow); if (r) { cur = null; after(r, null); } }
    panel.querySelector(".rt-lfail").addEventListener("click", function () { linkOp(false); });
    panel.querySelector(".rt-lrestore").addEventListener("click", function () { linkOp(true); });
    panel.querySelector(".rt-lclose").addEventListener("click", function () { sel = null; refresh(); });
    cardsDiv.addEventListener("change", function (ev) {
      var t = ev.target, v = parseInt(t.value, 10), pb = t.getAttribute && t.getAttribute("data-prio"), pc = t.getAttribute && t.getAttribute("data-cost");
      if (pb) { var r = setBridgePriority(sim, pb, v); cur = pb; after(r, "brctl setbridgeprio " + pb + " " + v); }
      else if (pc) { var x = pc.split("|"), r2 = setPathCost(sim, x[0], parseInt(x[1], 10), v); cur = x[0]; after(r2, "brctl setpathcost " + x[0] + " " + sim.bridges[x[0]].ports[x[1] - 1].name + " " + v); }
    });
    reset();
  }

  ProtoDemo.stpClockMount = mountSTP;
  ProtoDemo.protocols["stp-clock"] = mountSTP;
  function autoMount() {
    var nodes = document.querySelectorAll(".protocol-demo[data-protocol]");
    Array.prototype.forEach.call(nodes, function (el) {
      if (el.getAttribute("data-protocol") === "stp-clock" && !el.getAttribute("data-mounted")) { el.setAttribute("data-mounted", "1"); mountSTP(el); }
    });
  }
  if (typeof document !== "undefined") {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", autoMount);
    else autoMount();
  }
})(typeof window !== "undefined" ? window : this);

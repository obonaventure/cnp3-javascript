/*
 * PIM-SM (RFC 7761), shared tree only: all the traffic goes through the rendez-vous point (RP); the receivers never switch to the shortest path tree.
 *
 * The unicast routing has converged (tables shown, possibly asymmetric costs, links that fail). PCs (sources and receivers) and routers, point-to-point links only.
 *   - the RP is a router known by all the routers (static configuration);
 *   - a receiver joins the group with an IGMP report (check box): its router creates the state (*,G) (iif = the RPF interface towards the RP, oif = the receiver) and sends a Join(*,G) to its RPF
 *     neighbour towards the RP, hop by hop up to the RP: the shared tree (RPT) is rooted at the RP;
 *   - a source sends its data to its first-hop router (the DR). The DR encapsulates every data packet in a Register message, unicast to the RP (hop by hop through the routers); the RP decapsulates the
 *     data and forwards it on the shared tree. Then the RP sends a Join(S,G) towards the source: the routers of the path create the state (S,G) with the oif towards the RP, the DR receives the Join and
 *     starts to send the data natively along this path (iif = the source, oif = towards the RP). When the native data arrives, the RP sends a Register-Stop to the DR, which stops the encapsulation.
 *     A RP without receiver answers a Register with a Register-Stop at once (and does not join the source). The (S,G) state exists only on the path from the source to the RP;
 *   - the traffic always goes through the RP; the last-hop routers do not send Join(S,G) and do not switch to the shortest path tree: the (S,G,rpt) prunes and the inherited oif lists are not needed;
 *   - a click on a router processes ONE pending item of its queue (IGMP report, Join, Prune, data, Register, Register-Stop). "Expire the Register-Stops" makes the DRs register again (null registers).
 * Link failure / repair, asymmetric costs: as in the other multicast simulators (the routers whose RPF neighbour changes join the new neighbour and prune the old one; a state without route is kept without iif).
 * Not done: Join/Prune refresh and hold timers, Register-Stop timer (the button replaces it), Null-Register, Hello, IGMP timers, multi-access LANs (Assert, Prune override, DR election), the switch to the SPT,
 * bootstrap and several RPs (static RP only), BIDIR, SSM.
 *
 * Depends on routing.js and mcast.js (parsers, unicast tables, RPF).
 */
(function (global) {
  "use strict";
  var ProtoDemo = global.ProtoDemo || (global.ProtoDemo = { protocols: {} });
  var base = ProtoDemo.routing || {}, M = ProtoDemo.mcast || {};

  var DEFAULT_RP = "R4", DEFAULT_RECEIVERS = "pc4", DEFAULT_GROUP = "224.1.1.1";
  var INF = M.INF, RADIUS = 22;

  function esc(s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;"); }
  function parseRp(text, routers) {
    var t = String(text || "").trim();
    if (!t) return { rp: null, errors: ["RP: give the router that is the rendez-vous point"] };
    if (routers.indexOf(t) < 0) return { rp: null, errors: ["RP: unknown router " + t] };
    return { rp: t, errors: [] };
  }
  /** an ASM group: 224.0.0.0 - 239.255.255.255 outside the SSM range 232/8 */
  function validGroup(g) { return M.validGroup(g) && !/^232\./.test(g); }

  function makeSim(net, pcs, group, rp, members) {
    var sim = { net: net, pcs: pcs, group: group, rp: rp, dist: M.allPairs(net), state: {}, queue: {}, received: {}, seq: 1, sent: {}, members: {}, steps: 0 };
    net.routers.forEach(function (r) { sim.state[r] = {}; sim.queue[r] = []; });
    pcs.forEach(function (p) { sim.received[p.name] = []; sim.members[p.name] = false; });
    pcs.forEach(function (p) {
      if ((members || []).indexOf(p.name) < 0) return;
      sim.members[p.name] = true; sim.queue[p.router].push({ type: "igmp", op: "report", s: "*", id: 0, from: { kind: "host", name: p.name } });
    });
    return sim;
  }
  var pcBy = M.pcBy, pcsAt = M.pcsAt;
  function entryOf(sim, r, key) { return sim.state[r][key] || null; }
  function same(a, b) { return a.kind === b.kind && a.name === b.name; }
  function pendingTotal(sim) { var n = 0; sim.net.routers.forEach(function (r) { n += sim.queue[r].length; }); return n; }
  function stateRows(sim, r) { return Object.keys(sim.state[r]).sort(function (a, b) { return a === "*" ? -1 : b === "*" ? 1 : a < b ? -1 : 1; }).map(function (k) { return sim.state[r][k]; }); }
  function oifRows(e) { return e.oifs.slice().sort(function (a, b) { return a.kind === b.kind ? (a.name < b.name ? -1 : 1) : (a.kind === "router" ? -1 : 1); }); }
  function iifText(i) { return i.kind === "rp" ? "RP (this router)" : i.kind === "none" ? "none" : i.name; }
  function KT(sim, key) { return "(" + key + ", " + sim.group + ")"; }

  /** the RPF interface of the router for the key: "*" -> towards the RP, a source -> towards the source */
  function rpfFor(sim, r, key) {
    if (key === "*") {
      if (r === sim.rp) return { kind: "rp", name: "RP" };
      var nh = M.nexts(sim, r, sim.rp);
      return nh.length ? { kind: "router", name: nh[0] } : null;
    }
    return M.rpf(sim, r, key);
  }
  function createEntry(sim, r, key, oif) {
    var rp = rpfFor(sim, r, key);
    var e = { key: key, g: sim.group, iif: rp ? { kind: rp.kind, name: rp.name } : { kind: "none", name: "none" }, oifs: oif ? [oif] : [] };
    sim.state[r][key] = e;
    return e;
  }
  function removeOif(e, name) { var n = e.oifs.length; e.oifs = e.oifs.filter(function (o) { return o.name !== name; }); return e.oifs.length !== n; }

  function send(sim, pcName) {
    var p = pcBy(sim, pcName), id = sim.seq++;
    sim.queue[p.router].push({ type: "data", s: pcName, id: id, tree: "host", from: { kind: "host", name: pcName } });
    sim.sent[pcName] = (sim.sent[pcName] || 0) + 1;
    return { id: id, router: p.router, lines: [{ kind: "send", text: pcName + " sends the multicast data packet #" + id + " (" + pcName + ", " + sim.group + ") to its router " + p.router + "; it waits in the queue of " + p.router + "." }] };
  }
  /** a PC joins / leaves the group: an IGMP report that waits in the queue of its router; null if nothing changes */
  function setMember(sim, rcv, on) {
    var p = pcBy(sim, rcv);
    if (!p || !!sim.members[rcv] === on) return null;
    sim.members[rcv] = on;
    sim.queue[p.router].push({ type: "igmp", op: on ? "report" : "leave", s: "*", id: 0, from: { kind: "host", name: rcv } });
    return { lines: [{ kind: "send", text: rcv + " " + (on ? "joins" : "leaves") + " the group " + sim.group + ": IGMP " + (on ? "report" : "leave") + " sent to " + p.router + "; it waits in the queue of " + p.router + "." }] };
  }

  /** process the oldest pending item of the router */
  function step(sim, r) {
    var it = sim.queue[r].shift(), g = sim.group, rp = sim.rp;
    if (!it) return { item: null, lines: [{ kind: "info", text: r + " has nothing to process." }], kind: "idle" };
    sim.steps++;
    var lines = [], res = { item: it, lines: lines, kind: "" }, key = it.s, from = it.from;
    function joinLine(to, k, what) { return { kind: "join", text: r + " sends a Join(" + k + ", " + g + ") to " + to + " (" + what + "); it waits in the queue of " + to + "." }; }
    function pruneLine(to, k, why) { return { kind: "prune", text: r + " sends a Prune(" + k + ", " + g + ") to " + to + " (" + why + "); it waits in the queue of " + to + "." }; }
    function upstream(e, type, what) {
      if (e.iif.kind === "router") {
        sim.queue[e.iif.name].push({ type: type, s: e.key, id: 0, from: { kind: "router", name: r } });
        lines.push(type === "join" ? joinLine(e.iif.name, e.key, what) : pruneLine(e.iif.name, e.key, what));
      } else if (e.iif.kind === "none") lines.push({ kind: "info", text: r + " has no route towards " + (e.key === "*" ? "the RP" : e.key) + ": the state is kept without iif; the Join will be sent when a route appears." });
      else if (e.iif.kind === "rp") lines.push({ kind: "info", text: r + " is the RP: the shared tree ends here, there is no upstream router." });
      else lines.push({ kind: "info", text: "The iif is the link to the source " + e.key + ": there is no upstream router." });
    }
    function unicast(dest, item, what) {   // forward a unicast message (Register, Register-Stop) one hop towards the router dest
      var nh = M.nexts(sim, r, dest);
      if (!nh.length) { lines.push({ kind: "drop", text: r + " has no route towards " + dest + ": the " + what + " is dropped." }); return false; }
      var c = {}; Object.keys(item).forEach(function (k) { c[k] = item[k]; }); c.from = { kind: "router", name: r };
      sim.queue[nh[0]].push(c);
      return nh[0];
    }
    function deliver(o, id, s) {
      if (o.name === s) { lines.push({ kind: "info", text: r + " does not send the packet #" + id + " back to its source " + s + "." }); return; }
      sim.received[o.name].push({ s: s, id: id }); lines.push({ kind: "deliver", text: r + " delivers the packet #" + id + " (" + s + ", " + g + ") to " + o.name + ": it receives the group." }); }
    function forwardShared(s, id, why) {   // the packet goes down the shared tree from this router
      var star = entryOf(sim, r, "*");
      if (!star || !star.oifs.length) { lines.push({ kind: "drop", text: r + " has no (*, " + g + ") oif: nobody wants the packet #" + id + " (" + why + ")." }); return []; }
      var out = [];
      star.oifs.forEach(function (o) {
        if (o.kind === "router") { sim.queue[o.name].push({ type: "data", s: s, id: id, tree: "shared", from: { kind: "router", name: r } }); lines.push({ kind: "ok", text: r + " forwards a copy of the packet #" + id + " on the shared tree to " + o.name + "; it waits in the queue of " + o.name + "." }); }
        else deliver(o, id, s);
        out.push(o.name);
      });
      return out;
    }
    function sendStop(s, why) {
      var dr = pcBy(sim, s).router, ok = unicast(dr, { type: "registerstop", s: s, id: 0 }, "Register-Stop");
      if (ok) lines.push({ kind: "prune", text: r + " sends a Register-Stop(" + s + ", " + g + ") to " + dr + " (" + why + "); it is unicast: it waits in the queue of " + ok + "." });
      return !!ok;
    }
    // ---- IGMP
    if (it.type === "igmp") {
      var rcv = from.name, e0 = entryOf(sim, r, "*");
      if (it.op === "report") {
        lines.push({ kind: "join", text: r + " processes the IGMP report of " + rcv + ": it joins the group " + g + "." });
        if (!e0) {
          e0 = createEntry(sim, r, "*", { kind: "host", name: rcv });
          lines.push({ kind: "ok", text: r + " creates the state (*, " + g + "): iif = " + iifText(e0.iif) + " (the RPF interface towards the RP " + rp + "), oif = " + rcv + "." });
          res.kind = "created"; upstream(e0, "join", "the new state needs the traffic of the group");
        } else if (!e0.oifs.some(function (o) { return o.name === rcv; })) { e0.oifs.push({ kind: "host", name: rcv }); res.kind = "oif"; lines.push({ kind: "ok", text: r + " adds " + rcv + " to the oif list of (*, " + g + "); the state already exists: no Join is sent." }); }
        else { res.kind = "ignored"; lines.push({ kind: "info", text: rcv + " is already in the oif list of (*, " + g + ")." }); }
        return res;
      }
      lines.push({ kind: "prune", text: r + " processes the IGMP leave of " + rcv + " for " + g + "." });
      if (!e0 || !removeOif(e0, rcv)) { res.kind = "ignored"; lines.push({ kind: "info", text: r + " has no (*, " + g + ") state with " + rcv + " as oif: nothing to do." }); return res; }
      lines.push({ kind: "ok", text: r + " removes " + rcv + " from the oif list of (*, " + g + ")." });
      res.kind = "removed";
      if (!e0.oifs.length) { delete sim.state[r]["*"]; lines.push({ kind: "ok", text: "The oif list is empty: " + r + " removes the state (*, " + g + ")." }); upstream(e0, "prune", "nobody downstream any more"); res.kind = "deleted"; }
      return res;
    }
    // ---- Join / Prune
    if (it.type === "join" || it.type === "prune") {
      var y = from.name, e1 = entryOf(sim, r, key);
      lines.push({ kind: it.type, text: r + " processes the " + (it.type === "join" ? "Join" : "Prune") + KT(sim, key) + " received from " + y + "." });
      if (it.type === "join") {
        if (!e1) {
          e1 = createEntry(sim, r, key, { kind: "router", name: y });
          if (e1.iif.kind === "router" && e1.iif.name === y) { delete sim.state[r][key]; lines.push({ kind: "drop", text: "The Join comes from the RPF neighbour of " + r + ": it is ignored." }); res.kind = "ignored"; return res; }
          lines.push({ kind: "ok", text: r + " creates the state " + KT(sim, key) + ": iif = " + iifText(e1.iif) + " (the RPF interface towards " + (key === "*" ? "the RP " + rp : key) + "), oif = " + y + "." });
          res.kind = "created"; upstream(e1, "join", "the new state needs the traffic");
        } else if (!e1.oifs.some(function (o) { return o.name === y; })) { e1.oifs.push({ kind: "router", name: y }); res.kind = "oif"; lines.push({ kind: "ok", text: r + " adds " + y + " to the oif list of " + KT(sim, key) + "; the state already exists: the Join is not propagated." }); }
        else { res.kind = "ignored"; lines.push({ kind: "info", text: y + " is already in the oif list: nothing to do." }); }
        return res;
      }
      if (!e1 || !removeOif(e1, y)) { res.kind = "ignored"; lines.push({ kind: "info", text: r + " has no " + KT(sim, key) + " state with " + y + " as oif: the Prune is ignored." }); return res; }
      lines.push({ kind: "ok", text: r + " removes " + y + " from the oif list of " + KT(sim, key) + "." });
      res.kind = "removed";
      if (!e1.oifs.length && !e1.keep) { delete sim.state[r][key]; lines.push({ kind: "ok", text: "The oif list is empty: " + r + " removes the state " + KT(sim, key) + "." }); upstream(e1, "prune", "nobody downstream any more"); res.kind = "deleted"; }
      return res;
    }
    // ---- Register and Register-Stop (unicast messages)
    if (it.type === "register") {
      if (r !== rp) {
        var nx = unicast(rp, it, "Register");
        if (nx) lines.push({ kind: "data", text: r + " forwards the Register(" + key + ", " + g + ") carrying the data packet #" + it.id + " towards the RP " + rp + " (unicast routing): it waits in the queue of " + nx + "." });
        res.kind = "register-forward"; return res;
      }
      var er = entryOf(sim, r, key), star = entryOf(sim, r, "*"), interested = !!star && star.oifs.length > 0;
      lines.push({ kind: "data", text: r + " (the RP) receives the Register(" + key + ", " + g + ") carrying the data packet #" + it.id + " from " + from.name + "." });
      if (er && er.native) { lines.push({ kind: "info", text: "The data of " + key + " already arrives natively on " + KT(sim, key) + ": the encapsulated packet is dropped." }); sendStop(key, "native data already received"); res.kind = "register-stop"; return res; }
      if (!interested) { lines.push({ kind: "info", text: r + " has no receiver for " + g + ": the encapsulated packet is dropped and the RP does not join the source." }); sendStop(key, "no receiver"); res.kind = "register-stop"; return res; }
      lines.push({ kind: "ok", text: r + " decapsulates the data packet #" + it.id + " and forwards it on the shared tree." });
      res.forwarded = forwardShared(key, it.id, "register");
      res.kind = "register-decap";
      if (!er) {
        er = createEntry(sim, r, key, null); er.keep = true; er.rpside = true;
        lines.push({ kind: "ok", text: r + " creates the state " + KT(sim, key) + ": iif = " + iifText(er.iif) + " (the RPF interface towards " + key + "), no oif (the data goes on the shared tree)." });
        upstream(er, "join", "to receive the data of " + key + " natively and stop the encapsulation");
      }
      return res;
    }
    if (it.type === "registerstop") {
      var dr = pcBy(sim, key).router;
      if (r !== dr) { var nx2 = unicast(dr, it, "Register-Stop"); if (nx2) lines.push({ kind: "prune", text: r + " forwards the Register-Stop(" + key + ", " + g + ") towards " + dr + " (unicast routing): it waits in the queue of " + nx2 + "." }); res.kind = "register-forward"; return res; }
      var ed = entryOf(sim, r, key);
      lines.push({ kind: "prune", text: r + " (the DR of " + key + ") receives the Register-Stop(" + key + ", " + g + ")." });
      if (ed) { ed.registering = false; lines.push({ kind: "ok", text: r + " stops the encapsulation of the data of " + key + "." }); }
      res.kind = "register-stop-done"; return res;
    }
    // ---- data
    lines.push({ kind: "data", text: r + " processes the data packet #" + it.id + " (" + key + ", " + g + ") received from " + from.name + "." });
    if (from.kind === "host") {   // a source: this router is its DR
      if (r === rp) { lines.push({ kind: "ok", text: r + " is both the DR of " + key + " and the RP: no Register is needed." }); res.forwarded = forwardShared(key, it.id, "source at the RP"); res.kind = "forwarded"; return res; }
      var e2 = entryOf(sim, r, key);
      if (!e2) { e2 = createEntry(sim, r, key, null); e2.keep = true; e2.dr = true; e2.registering = true; lines.push({ kind: "ok", text: r + " (the DR) creates the state " + KT(sim, key) + ": iif = " + key + ", no oif yet: the data is registered." }); }
      res.kind = "dr";
      if (e2.registering) {
        var nxr = unicast(rp, { type: "register", s: key, id: it.id }, "Register");
        if (nxr) lines.push({ kind: "data", text: r + " encapsulates the data packet #" + it.id + " in a Register(" + key + ", " + g + ") sent to the RP " + rp + " (unicast routing): it waits in the queue of " + nxr + "." });
      }
      e2.oifs.forEach(function (o) { sim.queue[o.name].push({ type: "data", s: key, id: it.id, tree: "sg", from: { kind: "router", name: r } }); lines.push({ kind: "ok", text: r + " also sends the packet #" + it.id + " natively on " + KT(sim, key) + " to " + o.name + "; it waits in the queue of " + o.name + "." }); });
      if (!e2.registering && !e2.oifs.length) lines.push({ kind: "drop", text: r + " received a Register-Stop and nobody has joined " + KT(sim, key) + ": the packet is dropped." });
      return res;
    }
    if (it.tree === "shared") {
      var e3 = entryOf(sim, r, "*");
      if (!e3) { lines.push({ kind: "drop", text: r + " has no state (*, " + g + "): the packet is dropped." }); res.kind = "nostate"; return res; }
      if (!same(e3.iif, from)) { lines.push({ kind: "drop", text: r + " drops the packet: it was not received on the iif of (*, " + g + ") (" + iifText(e3.iif) + ")." }); res.kind = "dropped"; return res; }
      res.kind = "forwarded"; res.forwarded = [];
      e3.oifs.forEach(function (o) {
        if (o.kind === "router") { sim.queue[o.name].push({ type: "data", s: key, id: it.id, tree: "shared", from: { kind: "router", name: r } }); lines.push({ kind: "ok", text: r + " forwards a copy of the packet #" + it.id + " on the shared tree to " + o.name + "; it waits in the queue of " + o.name + "." }); }
        else deliver(o, it.id, key);
        res.forwarded.push(o.name);
      });
      return res;
    }
    // native data on (S,G)
    var e4 = entryOf(sim, r, key);
    if (!e4) { lines.push({ kind: "drop", text: r + " has no state " + KT(sim, key) + ": the packet is dropped." }); res.kind = "nostate"; return res; }
    if (!same(e4.iif, from)) { lines.push({ kind: "drop", text: r + " drops the packet: it was not received on the iif of " + KT(sim, key) + " (" + iifText(e4.iif) + ")." }); res.kind = "dropped"; return res; }
    if (r === rp) {
      e4.native = true; res.kind = "native";
      lines.push({ kind: "ok", text: r + " (the RP) receives the native data of " + key + " on " + KT(sim, key) + " and forwards it on the shared tree." });
      res.forwarded = forwardShared(key, it.id, "native");
      if (!e4.stopSent) { e4.stopSent = true; sendStop(key, "the native data arrives"); }
      return res;
    }
    res.kind = "forwarded"; res.forwarded = [];
    e4.oifs.forEach(function (o) { sim.queue[o.name].push({ type: "data", s: key, id: it.id, tree: "sg", from: { kind: "router", name: r } }); lines.push({ kind: "ok", text: r + " forwards the packet #" + it.id + " on " + KT(sim, key) + " to " + o.name + " (towards the RP); it waits in the queue of " + o.name + "." }); res.forwarded.push(o.name); });
    return res;
  }
  function runAll(sim, max) {
    var out = [], limit = max || 1000;
    while (pendingTotal(sim) > 0 && out.length < limit) {
      var r = sim.net.routers.filter(function (x) { return sim.queue[x].length; })[0];
      out.push({ router: r, res: step(sim, r) });
    }
    return out;
  }
  function receivedCount(sim, rcv, s) { return sim.received[rcv].filter(function (x) { return s === undefined || x.s === s; }).length; }
  /** the Register-Stop timers expire: the DRs register again (the next data packet is encapsulated); returns the number of DRs */
  function expireRegisterStops(sim) {
    var n = 0;
    sim.net.routers.forEach(function (r) { Object.keys(sim.state[r]).forEach(function (k) { var e = sim.state[r][k]; if (e.dr && !e.registering) { e.registering = true; n++; } if (e.rpside) e.stopSent = false; }); });
    return n;
  }

  /** link failure / repair: as in ssm.js, with the keys "*" (towards the RP) and the sources; the states of the DR and of the RP side of (S,G) are kept even with an empty oif list */
  function setLinkUp(sim, a, b, up) {
    var l = M.findLink(sim.net, a, b), g = sim.group;
    if (!l || !!l.down === !up) return null;
    l.down = !up; sim.dist = M.allPairs(sim.net);
    var res = { up: up, lost: [], removed: [], rehomed: [], deleted: [], lines: [] }, lines = res.lines;
    lines.push({ kind: up ? "ok" : "drop", text: "The link " + a + "–" + b + (up ? " is repaired" : " fails") + ". The unicast routing tables are recomputed (" + a + "→" + b + ": " + l.cost + ", " + b + "→" + a + ": " + l.rcost + ")." });
    function name(it) { return it.type === "data" ? "data packet #" + it.id + " (" + it.s + ")" : it.type === "register" ? "Register(" + it.s + ") with the data #" + it.id : it.type === "registerstop" ? "Register-Stop(" + it.s + ")" : (it.type === "join" ? "Join(" : "Prune(") + it.s + ")"; }
    if (!up) [a, b].forEach(function (r) {
      var o = r === a ? b : a;
      sim.queue[r] = sim.queue[r].filter(function (it) {
        if (it.from.kind === "router" && it.from.name === o) { res.lost.push({ router: r, item: it }); lines.push({ kind: "drop", text: "The " + name(it) + " that " + o + " sent to " + r + " is lost with the link." }); return false; }
        return true;
      });
    });
    function linkUp(x, y) { var k = M.findLink(sim.net, x, y); return !!k && !k.down; }
    sim.net.routers.forEach(function (r) {
      Object.keys(sim.state[r]).sort().forEach(function (key) {
        var e = sim.state[r][key];
        if (!up && (r === a || r === b)) {
          var o = r === a ? b : a;
          if (removeOif(e, o)) {
            res.removed.push({ router: r, key: key, oif: o });
            lines.push({ kind: "drop", text: r + " removes the interface " + o + " from the oif list of " + KT(sim, key) + ": the link is down." });
            if (!e.oifs.length && !e.keep) {
              delete sim.state[r][key]; res.deleted.push({ router: r, key: key });
              lines.push({ kind: "drop", text: r + " removes the state " + KT(sim, key) + ": the oif list is empty." });
              if (e.iif.kind === "router" && linkUp(r, e.iif.name)) { sim.queue[e.iif.name].push({ type: "prune", s: key, id: 0, from: { kind: "router", name: r } }); lines.push({ kind: "prune", text: r + " sends a Prune(" + key + ", " + g + ") to " + e.iif.name + " (nobody downstream any more); it waits in the queue of " + e.iif.name + "." }); }
              return;
            }
          }
        }
        var rp = rpfFor(sim, r, key);
        if (!rp) {
          if (e.iif.kind !== "none") {
            var old0 = e.iif; e.iif = { kind: "none", name: "none" }; res.rehomed.push({ router: r, key: key, from: old0.name, to: null });
            lines.push({ kind: "drop", text: r + " has no route towards " + (key === "*" ? "the RP" : key) + " any more: the state " + KT(sim, key) + " is kept without iif until a route comes back." });
            if (old0.kind === "router" && linkUp(r, old0.name)) { sim.queue[old0.name].push({ type: "prune", s: key, id: 0, from: { kind: "router", name: r } }); lines.push({ kind: "prune", text: r + " sends a Prune(" + key + ", " + g + ") to " + old0.name + " (no route); it waits in the queue of " + old0.name + "." }); }
          }
          return;
        }
        if (same(rp, e.iif)) return;
        var old = e.iif;
        e.iif = { kind: rp.kind, name: rp.name };
        e.oifs = e.oifs.filter(function (o2) { return !(o2.kind === "router" && o2.name === rp.name); });
        res.rehomed.push({ router: r, key: key, from: old.name, to: rp.name });
        lines.push({ kind: "ok", text: r + " changes the iif of " + KT(sim, key) + " from " + old.name + " to " + rp.name + ": " + (old.kind === "none" ? "a route exists again." : "the RPF neighbour changed.") });
        if (!e.oifs.length && !e.keep) { delete sim.state[r][key]; res.deleted.push({ router: r, key: key }); lines.push({ kind: "drop", text: r + " removes the state " + KT(sim, key) + ": the oif list is empty." }); }
        else if (rp.kind === "router") { sim.queue[rp.name].push({ type: "join", s: key, id: 0, from: { kind: "router", name: r } }); lines.push({ kind: "join", text: r + " sends a Join(" + key + ", " + g + ") to " + rp.name + " (the new RPF neighbour); it waits in the queue of " + rp.name + "." }); }
        if (old.kind === "router" && linkUp(r, old.name)) { sim.queue[old.name].push({ type: "prune", s: key, id: 0, from: { kind: "router", name: r } }); lines.push({ kind: "prune", text: r + " sends a Prune(" + key + ", " + g + ") to " + old.name + " (the old RPF neighbour); it waits in the queue of " + old.name + "." }); }
      });
    });
    if (!res.removed.length && !res.rehomed.length && !res.deleted.length && !res.lost.length) lines.push({ kind: "info", text: "No state is affected." });
    return res;
  }

  /** the tree of the key ("*": the shared tree from the RP; a source: the path of the native data from its DR to the RP): the edges really used, and the hosts reached */
  function treeOf(sim, key) {
    var edges = [], routers = [], reached = [], seen = {}, todo;
    if (key === "*") todo = [sim.rp]; else todo = [pcBy(sim, key).router];
    if (!entryOf(sim, todo[0], key)) return { edges: edges, routers: routers, reached: reached };
    seen[todo[0]] = 1;
    while (todo.length) {
      var r = todo.shift(), e = entryOf(sim, r, key);
      routers.push(r);
      e.oifs.forEach(function (o) {
        if (o.kind === "host") { edges.push({ from: r, to: o.name, host: true }); reached.push(o.name); return; }
        var ce = entryOf(sim, o.name, key);
        if (!ce || !(ce.iif.kind === "router" && ce.iif.name === r)) return;
        edges.push({ from: r, to: o.name, host: false });
        if (!seen[o.name]) { seen[o.name] = 1; todo.push(o.name); }
      });
    }
    return { edges: edges, routers: routers, reached: reached.sort() };
  }
  /** the ideal trees: for "*" the union of the paths RP -> routers of the members (reverse of the RPF paths towards the RP); for a source the path source -> RP, once the RP has joined */
  function idealTree(sim, key) {
    var edges = {}, unreachable = [], ok;
    if (key === "*") {
      sim.pcs.forEach(function (m) {
        if (!sim.members[m.name]) return;
        var x = m.router, path = [], g = 0; ok = true;
        while (x !== sim.rp && g++ <= sim.net.routers.length) { var rp = rpfFor(sim, x, "*"); if (!rp || rp.kind !== "router") { ok = false; break; } path.push({ from: rp.name, to: x, host: false }); x = rp.name; }
        if (!ok || x !== sim.rp) { unreachable.push(m.name); return; }
        path.forEach(function (ed) { edges[ed.from + ">" + ed.to] = ed; });
        edges[m.router + ">" + m.name] = { from: m.router, to: m.name, host: true };
      });
    } else {
      var rpEntry = entryOf(sim, sim.rp, key), dr = pcBy(sim, key).router;
      if (rpEntry && sim.rp !== dr) {
        var x2 = sim.rp, g2 = 0; ok = true; var path2 = [];
        while (x2 !== dr && g2++ <= sim.net.routers.length) { var rq = M.rpf(sim, x2, key); if (!rq || rq.kind !== "router") { ok = false; break; } path2.push({ from: rq.name, to: x2, host: false }); x2 = rq.name; }
        if (ok) path2.forEach(function (ed) { edges[ed.from + ">" + ed.to] = ed; });
      }
    }
    return { edges: Object.keys(edges).sort().map(function (k) { return edges[k]; }), unreachable: unreachable };
  }

  ProtoDemo.pimsm = {
    DEFAULT_RP: DEFAULT_RP, DEFAULT_RECEIVERS: DEFAULT_RECEIVERS, DEFAULT_GROUP: DEFAULT_GROUP, parseRp: parseRp, validGroup: validGroup, makeSim: makeSim, send: send, setMember: setMember, step: step, runAll: runAll,
    expireRegisterStops: expireRegisterStops, setLinkUp: setLinkUp, entryOf: entryOf, stateRows: stateRows, oifRows: oifRows, pendingTotal: pendingTotal, receivedCount: receivedCount, treeOf: treeOf, idealTree: idealTree, rpfFor: rpfFor
  };

  // ------------------------------------------------------------------ the page
  var RADIUS_ = RADIUS, SHARED = "#555";
  var CSS = [
    ".pm-link{cursor:pointer}.pm-link .rt-hit{stroke:transparent;stroke-width:14}.pm-link .rt-vis{stroke:var(--rt-link);stroke-width:4}.pm-link.pm-sel .rt-vis{stroke-width:7}.pm-link.pm-dead .rt-vis{stroke:var(--rt-news);stroke-dasharray:7 6}.pm-link .pm-la{stroke-width:3}",
    ".pm-link .rt-cbg{fill:var(--pm-bg,#fff);stroke:var(--rt-link)}.pm-link .rt-cost{font-size:12px;fill:currentColor}.rt{--pm-bg:#fff}@media (prefers-color-scheme:dark){.rt{--pm-bg:#222}}",
    ".pm-hl{stroke:var(--rt-link);stroke-width:3}.pm-node{cursor:pointer}.pm-node .rt-circ{fill:var(--pm-bg);stroke:var(--rt-link);stroke-width:3}.pm-node .rt-name{font-weight:700;fill:currentColor;font-size:14px}.pm-node.pm-pend .rt-circ{stroke:var(--rt-msg);stroke-width:7}.pm-node.pm-rp .rt-circ{fill:#fde68a}.pm-rptag{font-size:11px;font-weight:700;fill:#b45309}",
    ".pm-pc{cursor:pointer}.pm-pc rect{fill:var(--pm-bg);stroke-width:4}.pm-pc text{fill:currentColor;font-size:12px;font-weight:700}.pm-pc .pm-sub{font-weight:400;font-size:10px}",
    ".pm-arrow,.pm-msg,.pm-ideal{pointer-events:none}.pm-arrow{fill:none;stroke-width:3.5}.pm-arrow.pm-tree{stroke-width:4.5}.pm-ideal{fill:none;stroke-width:4;stroke-dasharray:3 6;opacity:.85}",
    ".pm-msg circle{stroke-width:2.5}.pm-msg text{font-size:10px;font-weight:700;fill:#fff}.pm-msg.pm-hollow circle{fill:var(--pm-bg)}.pm-msg.pm-hollow text{fill:currentColor}",
    ".pm-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:.6em}.pm-card{border:1px solid rgba(128,128,128,.45);border-radius:8px;padding:.3em .6em}.pm-card h4{margin:.1em 0}",
    ".pm-t{border-collapse:collapse;font-size:.85em;margin:.2em 0;width:100%}.pm-t th,.pm-t td{border:1px solid rgba(128,128,128,.35);padding:.1em .4em;text-align:left}",
    ".pm-drop{color:var(--rt-news);font-weight:700}.pm-prunel{color:var(--rt-news)}.pm-joinl{color:var(--rt-up);font-weight:700}.pm-okl{color:var(--rt-up)}.pm-deliver{color:var(--rt-up);font-weight:700}.pm-datal{font-weight:700}",
    ".pm-dot{display:inline-block;width:.8em;height:.8em;border-radius:50%;margin-right:.25em;vertical-align:-1px}"
  ].join("\n");
  function injectCss() {
    if (base.injectCss) base.injectCss();
    if (typeof document === "undefined" || document.getElementById("pm-css")) return;
    var st = document.createElement("style"); st.id = "pm-css"; st.textContent = CSS; document.head.appendChild(st);
  }
  var FIELDS = [
    { key: "links", label: "Links between the routers with their cost: R1-R2:1, … (at most 8 routers); R1-R2:2/5 = cost 2 from R1 to R2 and 5 from R2 to R1", attr: "links", def: M.DEFAULT_LINKS, wide: 1 },
    { key: "positions", label: "Router positions (optional): R1:x,y; R2:x,y … in a 700 × 360 area", attr: "positions", def: null, wide: 1 },
    { key: "pcs", label: "PCs (sources and receivers) and their router: pc1: R1, pc2: R3, …", attr: "pcs", def: M.DEFAULT_PCS, wide: 1 },
    { key: "rp", label: "Rendez-vous point (a router)", attr: "rp", def: DEFAULT_RP },
    { key: "receivers", label: "Receivers at the start (can be changed below)", attr: "receivers", def: DEFAULT_RECEIVERS },
    { key: "group", label: "Group (ASM range, not 232/8)", attr: "group", def: DEFAULT_GROUP }
  ];
  function colorOf(sim, k) { return k === "*" ? SHARED : pcBy(sim, k).color; }
  function dotOf(sim, k) { return "<span class='pm-dot' style='background:" + colorOf(sim, k) + "'></span>"; }
  function pcPositions(net, pcs) {
    var pos = {}, cx = 0, cy = 0, by = {};
    net.routers.forEach(function (r) { cx += net.pos[r].x; cy += net.pos[r].y; }); cx /= net.routers.length; cy /= net.routers.length;
    pcs.forEach(function (p) { (by[p.router] = by[p.router] || []).push(p.name); });
    Object.keys(by).forEach(function (r) {
      var q = net.pos[r], dx = q.x - cx, dy = q.y - cy, len = Math.sqrt(dx * dx + dy * dy) || 1, ux = dx / len, uy = dy / len, n = by[r].length;
      by[r].forEach(function (name, k) {
        var off = (k - (n - 1) / 2) * 58, x = q.x + ux * 80 - uy * off, y = q.y + uy * 80 + ux * off;
        pos[name] = { x: Math.max(32, Math.min(668, Math.round(x))), y: Math.max(32, Math.min(328, Math.round(y))) };
      });
    });
    return pos;
  }
  function lerp(p, q, t, off) {
    var dx = q.x - p.x, dy = q.y - p.y, len = Math.sqrt(dx * dx + dy * dy) || 1;
    return { x: p.x + dx * t - dy / len * off, y: p.y + dy * t + dx * off / len };
  }
  var LETTER = { data: "D", join: "J", prune: "P", igmp: "I", register: "R", registerstop: "S" };

  function svgOf(sim, pp) {
    var net = sim.net, keys = ["*"].concat(sim.pcs.map(function (p) { return p.name; })), o = ['<svg viewBox="0 0 700 360" width="100%" role="img" aria-label="Network"><defs>'];
    keys.forEach(function (k, i) {
      var c = colorOf(sim, k);
      o.push('<marker id="pm-t' + i + '" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="15" markerHeight="15" markerUnits="userSpaceOnUse" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="' + c + '"/></marker>');
      o.push('<marker id="pm-a' + i + '" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="' + c + '"/></marker>');
    });
    o.push('<marker id="pm-la" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="context-stroke"/></marker></defs>');
    net.links.forEach(function (l, i) {
      var p = net.pos[l.a], q = net.pos[l.b], asym = l.cost !== l.rcost, len = Math.sqrt((q.x - p.x) * (q.x - p.x) + (q.y - p.y) * (q.y - p.y)) || 1, t0 = (RADIUS_ + 3) / len;
      var h = '<g class="pm-link' + (l.down ? " pm-dead" : "") + (i === sim.selLink ? " pm-sel" : "") + '" data-l="' + i + '" data-e="' + (l.a < l.b ? l.a + "-" + l.b : l.b + "-" + l.a) + '" tabindex="0" role="button" aria-label="Link ' + esc(l.a) + "-" + esc(l.b) + ': fail or repair it"><line class="rt-hit" x1="' + p.x + '" y1="' + p.y + '" x2="' + q.x + '" y2="' + q.y + '"/>';
      function label(pt, v, tip) { return '<rect x="' + (pt.x - 11) + '" y="' + (pt.y - 10) + '" width="22" height="20" rx="4" class="rt-cbg"/><text x="' + pt.x + '" y="' + (pt.y + 4) + '" text-anchor="middle" class="rt-cost"><title>cost ' + esc(tip) + "</title>" + v + "</text>"; }
      if (!asym) h += '<line class="rt-vis" x1="' + p.x + '" y1="' + p.y + '" x2="' + q.x + '" y2="' + q.y + '"/>' + label(lerp(p, q, 0.5, 0), l.cost, "both directions");
      else {
        var a1 = lerp(p, q, t0, 8), b1 = lerp(p, q, 1 - t0, 8), a2 = lerp(q, p, t0, 8), b2 = lerp(q, p, 1 - t0, 8);
        h += '<line class="rt-vis pm-la" x1="' + a1.x + '" y1="' + a1.y + '" x2="' + b1.x + '" y2="' + b1.y + '" marker-end="url(#pm-la)"/><line class="rt-vis pm-la" x1="' + a2.x + '" y1="' + a2.y + '" x2="' + b2.x + '" y2="' + b2.y + '" marker-end="url(#pm-la)"/>' +
          label(lerp(p, q, 0.5, 20), l.cost, l.a + "→" + l.b) + label(lerp(q, p, 0.5, 20), l.rcost, l.b + "→" + l.a);
      }
      o.push(h + "</g>");
    });
    sim.pcs.forEach(function (p) { var r = net.pos[p.router], q = pp[p.name]; o.push('<line class="pm-hl" x1="' + r.x + '" y1="' + r.y + '" x2="' + q.x + '" y2="' + q.y + '"/>'); });
    var tree = sim.showTree ? treeOf(sim, sim.showTree) : null, inTree = {};
    if (tree) {
      tree.edges.forEach(function (x) { inTree[x.from + ">" + x.to] = 1; });
      var ic = colorOf(sim, sim.showTree);
      idealTree(sim, sim.showTree).edges.forEach(function (x) {
        if (inTree[x.from + ">" + x.to]) return;
        var from = net.pos[x.from], to = x.host ? pp[x.to] : net.pos[x.to], a = lerp(from, to, 0.18, 0), b = lerp(from, to, 0.82, 0);
        o.push('<line class="pm-ideal" data-ideal="' + esc(x.from + ">" + x.to) + '" x1="' + a.x + '" y1="' + a.y + '" x2="' + b.x + '" y2="' + b.y + '" stroke="' + ic + '"/>');
      });
    }
    keys.forEach(function (k, i) {
      if (sim.showTree && k !== sim.showTree) return;
      net.routers.forEach(function (r) {
        var e = sim.state[r][k];
        if (!e) return;
        e.oifs.forEach(function (oif) {
          var from = net.pos[r], to = oif.kind === "router" ? net.pos[oif.name] : pp[oif.name], off = (i - (keys.length - 1) / 2) * 6, on = tree && inTree[r + ">" + oif.name], a, b;
          if (on) {
            var dl = Math.sqrt((to.x - from.x) * (to.x - from.x) + (to.y - from.y) * (to.y - from.y)) || 1, ts = (RADIUS_ + 4) / dl, te = 1 - (oif.kind === "host" ? 32 : RADIUS_ + 6) / dl;
            a = lerp(from, to, ts, off); b = lerp(from, to, Math.max(te, ts + 0.05), off);
          } else { a = lerp(from, to, 0.28, off); b = lerp(from, to, 0.62, off); }
          o.push('<line class="pm-arrow' + (on ? " pm-tree" : "") + '" data-arrow="' + esc(r + ">" + oif.name + ":" + k) + '" x1="' + a.x + '" y1="' + a.y + '" x2="' + b.x + '" y2="' + b.y + '" stroke="' + colorOf(sim, k) + '" marker-end="url(#pm-' + (on ? "t" : "a") + i + ')"/>');
        });
      });
    });
    net.routers.forEach(function (r) {
      var p = net.pos[r], n = sim.queue[r].length, isRp = r === sim.rp;
      o.push('<g class="pm-node' + (n ? " pm-pend" : "") + (isRp ? " pm-rp" : "") + '" data-r="' + esc(r) + '" tabindex="0" role="button" aria-label="Router ' + esc(r) + (isRp ? " (RP)" : "") + ': process its next pending item"><circle class="rt-circ" cx="' + p.x + '" cy="' + p.y + '" r="' + RADIUS_ + '"/><text class="rt-name" x="' + p.x + '" y="' + (p.y + 5) + '" text-anchor="middle">' + esc(r) + "</text>" + (isRp ? '<text class="pm-rptag" x="' + p.x + '" y="' + (p.y - RADIUS_ - 5) + '" text-anchor="middle">RP</text>' : "") + "</g>");
    });
    sim.pcs.forEach(function (pc) {
      var q = pp[pc.name];
      o.push('<g class="pm-pc" data-pc="' + esc(pc.name) + '" tabindex="0" role="button" aria-label="PC ' + esc(pc.name) + ': send a multicast packet as a source"><rect x="' + (q.x - 26) + '" y="' + (q.y - 17) + '" width="52" height="34" rx="4" stroke="' + pc.color + '"/><text x="' + q.x + '" y="' + (q.y - 1) + '" text-anchor="middle">' + esc(pc.name) + '</text><text class="pm-sub" x="' + q.x + '" y="' + (q.y + 11) + '" text-anchor="middle">' + (sim.members[pc.name] ? "◀ member" : "") + "</text></g>");
    });
    net.routers.forEach(function (r) {
      sim.queue[r].forEach(function (it, k) {
        var from = it.from.kind === "host" ? pp[it.from.name] : net.pos[it.from.name], c = lerp(from, net.pos[r], 0.75, 0), col = colorOf(sim, it.s);
        var dx = net.pos[r].x - from.x, dy = net.pos[r].y - from.y, len = Math.sqrt(dx * dx + dy * dy) || 1, sh = (k % 3) * 14 - 14, cx = c.x - dx / len * sh, cy = c.y - dy / len * sh;
        var filled = it.type === "join" || it.type === "data" || it.type === "register";
        o.push('<g class="pm-msg' + (filled ? "" : " pm-hollow") + '" data-msg="' + esc(r + ":" + it.type + ":" + it.s + ":" + it.from.name) + '"><circle cx="' + cx + '" cy="' + cy + '" r="8" fill="' + (filled ? col : "") + '" stroke="' + col + '"/><text x="' + cx + '" y="' + (cy + 3.5) + '" text-anchor="middle">' + LETTER[it.type] + "</text></g>");
      });
    });
    o.push("</svg>");
    return o.join("");
  }

  function mountPimsm(el, opts) {
    if (!base.parseTopology || !M.parseNet) { el.textContent = "The PIM-SM demo needs routing.js and mcast.js (load them before pimsm.js)."; return; }
    injectCss();
    opts = opts || {};
    var vals = {}, inputs = {};
    FIELDS.forEach(function (f) {
      var v = opts[f.key];
      if (v === undefined) { var a = el.getAttribute("data-" + f.attr); if (a !== null) v = a; }
      vals[f.key] = v === undefined ? f.def : v;
    });
    if (vals.positions === null) vals.positions = vals.links === M.DEFAULT_LINKS ? M.DEFAULT_POSITIONS : "";
    el.innerHTML = ""; el.classList.add("rt");
    var controls = document.createElement("div"); controls.className = "rt-controls";
    FIELDS.forEach(function (f) {
      var lab = document.createElement("label"); lab.textContent = f.label; if (f.wide) lab.className = "rt-wide";
      var inp = document.createElement("input"); inp.type = "text"; inp.value = vals[f.key] === null ? "" : vals[f.key];
      lab.appendChild(inp); controls.appendChild(lab); inputs[f.key] = inp;
      inp.addEventListener("change", reset);
    });
    var buttons = document.createElement("div"); buttons.className = "rt-buttons";
    var bAll = document.createElement("button"), bExp = document.createElement("button"), bTree = document.createElement("button"), selTree = document.createElement("select"), bReset = document.createElement("button");
    selTree.setAttribute("aria-label", "Tree to show");
    bAll.textContent = "Process everything pending"; bExp.textContent = "Expire the Register-Stops"; bTree.textContent = "Show the tree of"; bReset.textContent = "Reset";
    [bAll, bExp, bTree, selTree, bReset].forEach(function (x) { buttons.appendChild(x); });
    var hint = document.createElement("div"); hint.className = "rt-small";
    hint.innerHTML = "PIM-SM with a rendez-vous point (the <b>RP</b>, yellow). All the traffic goes through the RP; there is no switch to the shortest path tree. A receiver joins with an IGMP report (<b>I</b>, check boxes below): its router creates (*,G) and sends a Join (<b>J</b>) towards the RP, hop by hop: the <b>shared tree</b> (grey arrows). " +
      "<b>Click a PC</b> to make it send data (<b>D</b>): its router (the DR) wraps it in a <b>Register</b> (<b>R</b>) unicast to the RP, which unwraps it onto the shared tree and joins the source (S,G); when the native data arrives, the RP sends a <b>Register-Stop</b> (<b>S</b>). " +
      "<b>Click a router</b> to process one pending item. <b>Click a link</b> to fail or repair it. “Expire the Register-Stops” makes the DRs register again.";
    var err = document.createElement("div"); err.className = "rt-err";
    var netDiv = document.createElement("div"), treeDiv = document.createElement("div"), status = document.createElement("div"); status.className = "rt-status";
    treeDiv.className = "pm-treeinfo rt-small"; treeDiv.style.display = "none";
    var panel = document.createElement("div"); panel.className = "rt-linkedit";
    panel.innerHTML = '<span class="rt-ltitle"></span> <button type="button" class="rt-lfail">Fail the link</button> <button type="button" class="rt-lrestore">Repair the link</button> <button type="button" class="rt-lclose">Close</button>';
    var subsDiv = document.createElement("div"), cardsDiv = document.createElement("div"), logDiv = document.createElement("div"); logDiv.className = "rt-log";
    [controls, hint, buttons, err, netDiv, treeDiv, panel, subsDiv, status, logDiv, cardsDiv].forEach(function (x) { el.appendChild(x); });

    var sim = null, pp = null;
    function log(h) { var d = document.createElement("div"); d.className = "rt-entry"; d.innerHTML = h; logDiv.appendChild(d); logDiv.scrollTop = logDiv.scrollHeight; }
    function linesHtml(lines) { return lines.map(function (l) { return "<div class='pm-" + (l.kind === "drop" ? "drop" : l.kind === "prune" ? "prunel" : l.kind === "join" ? "joinl" : l.kind === "ok" ? "okl" : l.kind === "deliver" ? "deliver" : l.kind === "data" || l.kind === "send" ? "datal" : "infol") + "'>" + esc(l.text) + "</div>"; }).join(""); }
    function uniHtml(r) {
      var o = ["<div class='rt-small'><b>Unicast routing table</b> (converged)</div><table class='pm-t'><tr><th>destination</th><th>next hop</th><th>cost</th></tr>"];
      M.uniTable(sim, r).forEach(function (x) { o.push("<tr><td>" + esc(x.dest) + (x.kind === "pc" ? " <span class='rt-small'>(host)</span>" : "") + "</td><td>" + (x.direct ? "directly connected" : x.next ? esc(x.next) : "<span class='pm-drop'>unreachable</span>") + (x.ties.length ? " <span class='rt-small'>(equal cost via " + x.ties.map(esc).join(", ") + ")</span>" : "") + "</td><td>" + (x.cost >= INF ? "∞" : x.cost) + "</td></tr>"); });
      o.push("</table>");
      return o.join("");
    }
    function mrouteHtml(r) {
      var rows = stateRows(sim, r), o = ["<div class='rt-small'><b>Multicast state</b></div><table class='pm-t'><tr><th>(S,G)</th><th>iif</th><th>oif</th></tr>"];
      rows.forEach(function (e) {
        o.push("<tr><td>(" + dotOf(sim, e.key) + esc(e.key) + ", " + esc(e.g) + ")" + (e.registering ? " <span class='rt-small'>registering</span>" : "") + "</td><td>" + (e.iif.kind === "none" ? "<span class='pm-drop'>none (no route)</span>" : esc(iifText(e.iif))) + "</td><td>" + oifRows(e).map(function (x) { return "<b>" + esc(x.name) + "</b>"; }).join(", ") + "</td></tr>");
      });
      if (!rows.length) o.push("<tr><td colspan='3'>no state</td></tr>");
      o.push("</table>");
      return o.join("");
    }
    function itemText(it) {
      var who = esc(it.from.name), d = dotOf(sim, it.s), g = esc(sim.group);
      if (it.type === "igmp") return d + "IGMP " + it.op + " from " + who;
      if (it.type === "data") return d + "data #" + it.id + " (" + esc(it.s) + ") from " + who;
      if (it.type === "register") return d + "Register(" + esc(it.s) + ", data #" + it.id + ") from " + who;
      if (it.type === "registerstop") return d + "Register-Stop(" + esc(it.s) + ") from " + who;
      return d + (it.type === "join" ? "Join" : "Prune") + "(" + esc(it.s) + ", " + g + ") from " + who;
    }
    function queueHtml(r) {
      var q = sim.queue[r];
      return "<div class='rt-small'><b>Pending</b>: " + (q.length ? q.map(function (it, i) { return (i ? ", " : "") + (i === 0 ? "<b>next → </b>" : "") + itemText(it); }).join("") : "nothing") + "</div>";
    }
    function cardsHtml() {
      var o = ['<div class="pm-cards">'];
      sim.net.routers.forEach(function (r) { o.push('<div class="pm-card" data-card="' + esc(r) + '"><h4>' + esc(r) + (r === sim.rp ? " <span class='rt-small'>(RP)</span>" : "") + (pcsAt(sim, r).length ? " <span class='rt-small'>(hosts: " + pcsAt(sim, r).map(function (p) { return esc(p.name); }).join(", ") + ")</span>" : "") + "</h4>" + queueHtml(r) + mrouteHtml(r) + uniHtml(r) + "</div>"); });
      o.push("</div>");
      return o.join("");
    }
    function subsHtml() {
      return "<div class='rt-small'><b>Receivers of " + esc(sim.group) + "</b> (IGMP): " + sim.pcs.map(function (p) {
        var n = receivedCount(sim, p.name);
        return "<label>" + dotOf(sim, p.name) + "<input type='checkbox' data-mem='" + esc(p.name) + "'" + (sim.members[p.name] ? " checked" : "") + "> " + esc(p.name) + "</label>" + (n ? " <span class='rt-small'>(received " + n + ")</span>" : "");
      }).join(" &nbsp; ") + "</div>";
    }
    function treeHtml() {
      var k0 = sim.showTree, t = treeOf(sim, k0), id = idealTree(sim, k0), key2 = function (x) { return x.from + ">" + x.to; }, ik = {}, rk = {};
      id.edges.forEach(function (x) { ik[key2(x)] = 1; }); t.edges.forEach(function (x) { rk[key2(x)] = 1; });
      var missing = id.edges.filter(function (x) { return !rk[key2(x)]; }), extra = t.edges.filter(function (x) { return !ik[key2(x)]; });
      var txt = function (a) { return a.map(function (x) { return esc(x.from) + "→" + esc(x.to); }).join(", "); };
      var o = ["<b>" + (k0 === "*" ? "Shared tree (*, " + esc(sim.group) + ") from the RP " + esc(sim.rp) : "Native path of (" + dotOf(sim, k0) + esc(k0) + ", " + esc(sim.group) + ") from its DR to the RP") + "</b> in the multicast state (thick arrows): "];
      o.push(t.edges.length ? txt(t.edges) + (k0 === "*" ? "; receivers reached: " + (t.reached.length ? t.reached.map(esc).join(", ") : "none") : "") + "." : "no confirmed state yet.");
      o.push(" Ideal (dashed where the state does not have it yet): " + (id.edges.length ? txt(id.edges) : "none") + (id.unreachable.length ? "; unreachable: " + id.unreachable.map(esc).join(", ") : "") + ".");
      o.push(missing.length || extra.length ? (missing.length ? " Missing: " + txt(missing) + "." : "") + (extra.length ? " Stale: " + txt(extra) + "." : "") : " The state follows the ideal tree.");
      return o.join("");
    }
    function refresh() {
      netDiv.innerHTML = svgOf(sim, pp);
      var l = sim.selLink !== null && sim.selLink !== undefined ? sim.net.links[sim.selLink] : null;
      panel.classList.toggle("rt-open", !!l);
      if (l) { panel.querySelector(".rt-ltitle").innerHTML = "<b>Link " + esc(l.a) + "–" + esc(l.b) + "</b> (" + esc(l.a) + "→" + esc(l.b) + ": " + l.cost + ", " + esc(l.b) + "→" + esc(l.a) + ": " + l.rcost + ")" + (l.down ? ", <span class='rt-news'>failed</span>" : "") + "."; panel.querySelector(".rt-lfail").disabled = !!l.down; panel.querySelector(".rt-lrestore").disabled = !l.down; }
      treeDiv.style.display = sim.showTree ? "" : "none"; treeDiv.innerHTML = sim.showTree ? treeHtml() : "";
      bTree.textContent = sim.showTree ? "Hide the tree" : "Show the tree of";
      subsDiv.innerHTML = subsHtml(); cardsDiv.innerHTML = cardsHtml();
      var n = pendingTotal(sim);
      status.textContent = n ? n + " item" + (n === 1 ? "" : "s") + " pending: click the routers (bubbles)." : "Nothing pending.";
    }
    function reset() {
      var net = M.parseNet(inputs.links.value, inputs.positions.value), errs = net.errors.slice(), pcs = { pcs: [], errors: [] }, rc = { list: [], errors: [] }, rp = { rp: null, errors: [] };
      if (!errs.length) {
        pcs = M.parsePcs(inputs.pcs.value, net.routers);
        rp = parseRp(inputs.rp.value, net.routers);
        if (!pcs.errors.length) rc = M.parseReceivers(inputs.receivers.value, pcs.pcs);
        errs = errs.concat(pcs.errors, rp.errors, rc.errors);
        if (!validGroup(inputs.group.value.trim())) errs.push("Group: expected an ASM multicast address (224.0.0.0 - 239.255.255.255, not 232/8), got '" + inputs.group.value + "'");
      }
      if (errs.length) { err.textContent = errs.join("\n"); return; }
      var sm = makeSim(net, pcs.pcs, inputs.group.value.trim(), rp.rp, rc.list);
      if (!M.connectivity(sm)) { err.textContent = "The network must be connected (the unicast routing has converged)."; return; }
      err.textContent = ""; sim = sm; sim.selLink = null; sim.showTree = null; pp = pcPositions(net, pcs.pcs);
      selTree.innerHTML = "<option value='*'>* (shared tree)</option>" + pcs.pcs.map(function (p) { return "<option value='" + esc(p.name) + "'>" + esc(p.name) + " (source path)</option>"; }).join("");
      logDiv.innerHTML = "";
      log("Ready. The RP is " + esc(sim.rp) + "." + (pendingTotal(sim) ? " The IGMP reports of the receivers wait in the queues of their routers: click the routers to build the shared tree." : " Make a receiver join with the check boxes."));
      refresh();
    }
    function target(ev) {
      var g = ev.target; while (g && g !== netDiv && !(g.getAttribute && (g.getAttribute("data-r") || g.getAttribute("data-pc") || g.getAttribute("data-l") !== null))) g = g.parentNode;
      return g && g !== netDiv ? g : null;
    }
    function activate(g) {
      if (g.getAttribute("data-pc")) { var r0 = send(sim, g.getAttribute("data-pc")); log(linesHtml(r0.lines)); refresh(); return; }
      if (g.getAttribute("data-l") !== null) { var i = parseInt(g.getAttribute("data-l"), 10); sim.selLink = sim.selLink === i ? null : i; refresh(); return; }
      var res = step(sim, g.getAttribute("data-r")); log(linesHtml(res.lines)); refresh();
    }
    function linkOp(up) { var l = sim.net.links[sim.selLink], r = setLinkUp(sim, l.a, l.b, up); if (!r) return; log(linesHtml(r.lines)); refresh(); }
    netDiv.addEventListener("click", function (ev) { var g = target(ev); if (g) activate(g); });
    netDiv.addEventListener("keydown", function (ev) { if (ev.key !== "Enter" && ev.key !== " ") return; var g = target(ev); if (g) { ev.preventDefault(); activate(g); } });
    panel.querySelector(".rt-lfail").addEventListener("click", function () { linkOp(false); });
    panel.querySelector(".rt-lrestore").addEventListener("click", function () { linkOp(true); });
    panel.querySelector(".rt-lclose").addEventListener("click", function () { sim.selLink = null; refresh(); });
    subsDiv.addEventListener("change", function (ev) {
      var c = ev.target; if (!c.getAttribute || !c.getAttribute("data-mem")) return;
      var r = setMember(sim, c.getAttribute("data-mem"), c.checked);
      if (r) log(linesHtml(r.lines));
      refresh();
    });
    bAll.addEventListener("click", function () {
      var rs = runAll(sim);
      if (!rs.length) { log("Nothing is pending."); return; }
      log("<b>Processing " + rs.length + " pending item" + (rs.length === 1 ? "" : "s") + ":</b>" + rs.map(function (x) { return "<div class='rt-entry'>" + linesHtml(x.res.lines) + "</div>"; }).join(""));
      refresh();
    });
    bExp.addEventListener("click", function () { var n = expireRegisterStops(sim); log(n ? "The Register-Stop timers expire: " + n + " DR" + (n === 1 ? "" : "s") + " will register the next data packet again." : "No DR has stopped registering."); refresh(); });
    bTree.addEventListener("click", function () { sim.showTree = sim.showTree ? null : selTree.value; refresh(); });
    selTree.addEventListener("change", function () { if (sim.showTree) { sim.showTree = selTree.value; refresh(); } });
    bReset.addEventListener("click", reset);
    reset();
  }

  ProtoDemo.pimsmMount = mountPimsm;
  ProtoDemo.protocols.pimsm = mountPimsm;
  function autoMount() {
    var nodes = document.querySelectorAll(".protocol-demo[data-protocol]");
    Array.prototype.forEach.call(nodes, function (el) {
      if (el.getAttribute("data-protocol") === "pimsm" && !el.getAttribute("data-mounted")) { el.setAttribute("data-mounted", "1"); mountPimsm(el); }
    });
  }
  if (typeof document !== "undefined") {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", autoMount);
    else autoMount();
  }
})(typeof window !== "undefined" ? window : this);

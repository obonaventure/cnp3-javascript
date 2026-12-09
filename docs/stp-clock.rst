Spanning tree protocol with the timers (Linux bridge)
=====================================================

This page simulates the protocol **with its timers** (a clock, hello timer, forward delay, max age). The page *Spanning tree protocol, step by step* has no timers: the user clicks the bridges to send the BPDUs.

The spanning tree protocol (IEEE 802.1D) removes the loops of an Ethernet network of bridges by blocking some ports. This simulation follows the implementation of the **Linux bridge**
(``net/bridge/br_stp*.c``, enabled with ``brctl stp br0 on``): the bridge identifiers, the Config and TCN BPDUs, the selection of the root bridge, of the root port and of the designated ports,
the port states of Linux (**blocking**, **listening**, **learning**, **forwarding**, and *disabled* when the link is down), the timers (hello 2 s, max age 20 s, forward delay 15 s, hold 1 s, message age, TCN
and topology change timers) and the output of ``brctl showstp``.

How to use it
-------------

* Every bridge starts as the root bridge and all its ports are *listening* (``Ls``, yellow). The first BPDUs are sent when the hello timers expire (t = 2 s).
* **Next event** processes the next event of the list *Next events* (a timer or the arrival of a BPDU); **Deliver the BPDUs in flight** delivers the blue ``C`` (Config BPDU) and red ``T`` (TCN) bubbles;
  **+1 s**, **+10 s**, **Run until stable** and **Play** move the clock. The log tells, for each BPDU, whether it supersedes the information of the port (``br_supersedes_port_info``) and what the bridge
  recomputes (root selection, designated port selection, port state selection).
* A port that is neither the root port of its bridge nor a designated port is *blocking* (red dashed link). The other ports go through *listening* (15 s) and *learning* (15 s) before *forwarding* (green links).
  Linux has no explicit port roles: the role shown (and the table of each card) follows from ``br->root_port`` and ``br_is_designated_port``. The **root port** of each non-root bridge (the port with the best path
  to the root bridge) has a blue ring, an ``R`` and a blue arrow along the link towards the root; the other ports are marked ``D`` (designated) or ``A`` (alternate: neither root nor designated, so blocking).
* Each card shows the output of ``brctl showstp`` of the bridge (the timers count down: message age timer, forward delay timer, hold timer, hello timer, TCN timer, topology change timer, and the flags
  ``TOPOLOGY_CHANGE``, ``TOPOLOGY_CHANGE_DETECTED``, ``CONFIG_PENDING``, ``TOPOLOGY_CHANGE_ACK``).
* **Click a link** to fail or repair it (both ports lose the carrier: ``br_stp_disable_port`` / ``br_stp_enable_port``); the BPDUs on the link are lost. Change the priority of a bridge
  (``brctl setbridgeprio``) or the path cost of a port (``brctl setpathcost``) in its card.

.. protodemo:: stp-clock

   Interactive spanning tree simulation (available in the HTML version).

Things to try
-------------

* Run until stable and read the BPDUs of the first seconds: B1 has the lowest identifier (priority 32768, then the MAC address) and becomes the root; the others learn it hop by hop, and the
  *message age* of the BPDUs grows by one at each bridge.
* Fail a link of the tree: the blocked port is not used immediately, it has to go through *listening* and *learning* (30 s). Fail the link of the root bridge to see the old information being
  aged out (*message age timer*, 20 s) and the election of a new root.
* Watch the topology changes: when a port reaches *forwarding*, a non-root bridge sends a **TCN BPDU** towards the root; the designated bridge acknowledges it with the ``TCA`` flag, the root sets
  the ``TC`` flag in its Config BPDUs for forward delay + max age = 35 s.
* Set the priority of B5 to 0 (``brctl setbridgeprio``): B5 becomes the root and the tree is recomputed.

Priorities, path costs and parallel links
-----------------------------------------

The topology, the costs and the priorities are options of the directive (see below). Here B3 has priority 4096 (so it is the root), the link B1-B2 exists twice (the port identifiers decide which one is used:
the lowest port id of the designated port, then the lowest local port id), one of the ports of B1-B2 has a path cost of 100 and the timers are shorter (hello 1 s, max age 10 s, forward delay 6 s; 802.1D requires
2 × (forward delay - 1) ≥ max age ≥ 2 × (hello time + 1)).

.. protodemo:: stp-clock
   :links: B1-B2:19/100, B2-B3, B1-B3, B1-B2
   :priorities: B3: 4096
   :hello: 1
   :max-age: 10
   :forward-delay: 6

   Interactive spanning tree simulation with parallel links (available in the HTML version).

Options of the directive
------------------------

.. code-block:: rst

   .. protodemo:: stp-clock
      :links: B1-B2:19, B1-B3:4, B2-B3, B2-B4:19/100
      :positions: B1:100,180; B2:250,70; B3:250,290; B4:450,180
      :priorities: B3: 4096; B4: 8192
      :macs: B1: 52:54:00:00:00:01
      :hello: 2
      :max-age: 20
      :forward-delay: 15

``:links:`` the point-to-point links with the path cost of their ports (``B1-B2:19`` for both ports, ``B1-B2:19/100`` for the port of B1 / of B2; default 19, the cost of 100 Mb/s Ethernet);
several links between the same bridges are allowed, at most 8 bridges; ``:positions:`` the positions of the bridges; ``:priorities:`` the bridge priorities (default 32768); ``:macs:`` the
MAC addresses (default ``02:00:00:00:00:NN`` in the alphabetical order of the names); ``:hello:``, ``:max-age:``, ``:forward-delay:`` the timers in seconds.

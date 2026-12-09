Spanning tree protocol, step by step (Linux bridge)
===================================================

The spanning tree protocol (IEEE 802.1D) removes the loops of an Ethernet network of bridges by blocking some ports. This simulation follows the decisions of the **Linux bridge**
(``net/bridge/br_stp*.c``): bridge identifiers, Config and TCN BPDUs, selection of the root bridge, of the root port and of the designated ports, the Linux port states (**blocking**,
**listening**, **learning**, **forwarding**, *disabled* when the link is down) and the output of ``brctl showstp``.

There is **no clock and no timer**: you play the timers. The page *Spanning tree protocol with the timers* simulates the same protocol with a clock.

How to use it
-------------

* **Click a bridge**: its hello timer expires and its designated ports send a Config BPDU (blue ``C`` bubble). A non-root bridge normally only relays the BPDUs it receives on its root port;
  clicking it is allowed (the message age is that of its root port plus one).
* **Click a bubble** (or **Deliver next BPDU**, **Deliver all BPDUs**) to deliver it. The log says whether the BPDU supersedes the information of the port and what the bridge recomputes.
* A port that becomes root or designated starts *listening* (``Ls``). **Click it** (dashed outline) to let its forward delay expire: *listening* → *learning* (``Ln``) → *forwarding* (``F``).
  **Forward delay expires (all ports)** does one step on every port. A port that is neither root nor designated is *blocking* (red dashed link). The **root port** of each non-root bridge has a blue ring,
  an ``R`` and a blue arrow towards the root; the other ports are marked ``D`` (designated) or ``A`` (alternate).
* **Max age expires** (in the cards): the information stored on the port is too old because the neighbour stopped sending BPDUs. Use it after the root or a link has failed.
* **Topology change**: choose a bridge and press **Transmit a TCN**: the TCN BPDU (red ``T``) goes out on its root port; the designated bridge acknowledges it at once with the ``TCA`` flag and the root
  sets ``TC`` in its BPDUs until **Topology change timer expires**. The root has no root port, so it has nothing to transmit. A topology change is only *detected* (``TOPOLOGY_CHANGE_DETECTED``): the
  TCN is not sent automatically.
* **Click a link** to fail or repair it; change a bridge priority (``brctl setbridgeprio``) or a path cost (``brctl setpathcost``) in the cards.
* The ``brctl showstp`` output shows frozen timers: a running timer shows its full value (message age = max age minus the recorded age, forward delay 15.00) and a stopped one 0.00.

.. protodemo:: stp

   Interactive spanning tree simulation (available in the HTML version).

Things to try
-------------

* Click B1, deliver all the BPDUs, then click B2, B3, B4 and B5: observe how the root is learnt hop by hop and the message age grows.
* Make a ring: the blocked port appears as soon as the BPDUs are delivered, before any forward delay; the ports then become forwarding after two clicks.
* Fail a link of the tree: the blocked port becomes the root port at once and listens. Fail the link of the root: nothing changes until you press *Max age expires* on the ports that hold old information.
* Transmit a TCN from a leaf bridge, deliver it, and watch the acknowledgement.

Options of the directive
------------------------

.. code-block:: rst

   .. protodemo:: stp
      :links: B1-B2:19/100, B2-B3, B1-B3, B1-B2
      :positions: B1:100,180; B2:250,70; B3:250,290
      :priorities: B3: 4096
      :macs: B1: 52:54:00:00:00:01
      :hello: 2
      :max-age: 20
      :forward-delay: 15

``links`` (cost per link, ``a/b`` for asymmetric ports, parallel links allowed, at most 8 bridges), ``positions``, ``priorities``, ``macs``, and the three timer values carried in the BPDUs.

Link state routing: transient loops
===================================

A link state protocol floods the news of a topology change to *all* the routers, but the routers do not all update their routing tables at the same instant: the new LSPs reach them at different
times, they wait before running Dijkstra and they take different times to install the result in their forwarding table. While some routers use the new topology and others the old one, their
routing tables are **inconsistent**, and packets can be **lost** or can **loop** until every router has converged.

This simulation separates the two steps. When a link fails, is repaired or changes its cost, the two routers of the link originate a new LSP and it is flooded at once to every router: all the
databases are up to date. **No routing table changes by itself**: *you* choose when each router runs Dijkstra and installs its new table, by clicking it.

How to use it
-------------

* **Click a link** to fail it, repair it or change its cost. The log tells which LSPs were originated. The routers with an out-of-date table have a red outline.
* **Click a router** to update its routing table (Dijkstra on its database). The log lists the routes that changed. **Update all the routing tables** updates the remaining routers, in alphabetical order.
* The **matrix** (rows: source, columns: destination) is always shown and follows every update: it gives the fate of a packet sent from each router to each other router with the routing tables as
  they are: green ``✓`` delivered, red ``✖`` lost (a router on the way has no route, or its next hop is behind the failed link), purple ``↻`` **loop** (a router is visited twice), amber ``–`` no route
  at the source and orange ``◐`` **partly delivered** (see ECMP below). **Click a cell** to draw the paths; a loop is drawn in purple.
* **ECMP** (the default; the option ``:ecmp: 0`` gives one next hop per destination): Dijkstra keeps *all* the equal-cost next hops and the traffic is spread over them. The packets from a router to a
  destination then follow several paths, and **some of the paths can fail while the others deliver**: the cell is ``◐`` with the share of the flows that arrive (equal split at each router). Click the
  cell to see every branch: ``A → F → E → D → C: delivered (50 % of the flows)`` and ``A → F → A: loop (50 % of the flows)``.
* **Asymmetric costs**: ``A-B:1/5`` is a link whose cost is 1 from A to B and 5 from B to A (each router advertises its own cost in its LSP, so the paths from A to B and from B to A can differ).
  The label of the link shows ``1/5`` and the link panel has one field per direction.
* The box *What each router would change* is a spoiler: first predict, then open it.
* **Explore the update orders** tries all the orders in which the out-of-date routers can update (for six routers, 720 orders): it tells how many create a loop at some step, gives the smallest case
  and a loop-free order.

.. protodemo:: ls-transient

   Interactive simulation of the transient loops of link state routing (available in the HTML version).

Things to try
-------------

* Fail the link B–C and click **A** first: A now reaches C through F, but F still sends *half* of its packets for C through A (its old route had two equal-cost next hops, A and E): the packets from A
  to C are **partly delivered**, half of them loop between A and F. Click F and the loop disappears. With ``:ecmp: 0`` the whole flow loops.
* Find an order of updates without any loop (the *Explore* button gives one). Try updating the routers in alphabetical order, then in the reverse order: what is different?
* A loop-free order exists after a link failure: update first the routers that are *farthest* from the failure (their new path does not depend on a router that has not updated yet), and the
  routers close to the failure last. This is the idea of *ordered FIB updates* (RFC 6976), one of the techniques used to avoid transient loops, together with the fast reroute mechanisms of the
  *Fast reroute* pages.
* Repair the link, or increase its cost to 10: the loops do not only happen after a failure.

The topology and the events as options
--------------------------------------

.. code-block:: rst

   .. protodemo:: ls-transient
      :links: A-B:1, B-C:1, C-D:1, D-E:1, E-F:2, F-A:2
      :positions: A:70,180; B:230,60; C:470,60; D:630,180; E:470,300; F:230,300
      :events: B-C
      :ecmp: 1

``links`` are the links with their costs (``A-B:1/5``: asymmetric costs), ``positions`` the optional coordinates, ``events`` an optional list of events applied at the start (``B-C`` makes a link fail,
``D-E:7`` changes its cost, ``D-E:7/2`` changes it asymmetrically) so that a page can start right after the failure, and ``ecmp`` (``1`` by default, ``0`` for one next hop).

.. protodemo:: ls-transient
   :links: A-B:1, B-C:1, C-D:1, A-E:1, E-F:1, F-D:3
   :events: C-D

   Another network: the link C–D has failed, update the routers in different orders (available in the HTML version).

A network with asymmetric costs (the cost of B–D is 1 from B to D and 4 from D to B) and no ECMP:

.. protodemo:: ls-transient
   :links: A-B:1, B-C:1, C-D:1, A-D:3, B-D:1/4
   :ecmp: 0

   Asymmetric link costs (available in the HTML version).

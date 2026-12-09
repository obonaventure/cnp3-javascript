Link state routing
==================

Link state routing: flooding of LSPs
------------------------------------

Click a router: it originates a link state packet (LSP) with a new sequence number and floods it. Click the same router twice to see the
sequence number grow, use *Let time pass* to watch the remaining lifetimes count down until the LSPs are removed, and look at the duplicates in the log. Each router computes its routing table with Dijkstra from its database: click the routers one after the other and watch the tables grow.

.. protodemo:: ls
   :links: A-B:2, A-C:5, B-C:1, C-D:3
   :lifetime: 60

   Interactive simulation of the flooding of link state packets (LSPs) (available in the HTML version).

Link state routing with ECMP
----------------------------

The routers have flooded their LSPs. Dijkstra now keeps *all* the next hops of the shortest paths. Choose a source and a destination, click
*Send flows* to see the flows spread over the equal-cost paths, then click a link to change its cost or make it fail and see the next hops change.

.. protodemo:: ecmp
   :flows: 60

   Interactive simulation of equal-cost multipath routing (available in the HTML version).

Link state routing with several equal-cost next hops
----------------------------------------------------

The ``ecmp`` option of the link state simulator makes Dijkstra keep all the equal-cost next hops. Click *Every router originates its LSP*, then
*Check connectivity* to see which routers can reach which (and click a cell to draw the path).

.. protodemo:: ls
   :links: A-B:1, A-C:1, A-D:2, B-E:2, C-E:2, D-E:1, E-F:1
   :positions: A:70,180; B:250,50; C:250,180; D:250,310; E:470,180; F:640,180
   :ecmp: 1
   :delay: 300

   Interactive link state simulation with ECMP (available in the HTML version).

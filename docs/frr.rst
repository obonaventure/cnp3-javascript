Fast reroute
============

Loop-free alternates (RFC 5286)
-------------------------------

Fast reroute with loop-free alternates (RFC 5286). The routing protocol has converged and uses shortest paths with ECMP. The colour of a link shows whether the
traffic that uses it can be protected when it fails. Click a link, then a destination, to see the conditions checked for each neighbour and the repair path.

.. protodemo:: frr

   Interactive fast-reroute simulation (available in the HTML version).

Link costs may be asymmetric: ``A-B:2/5`` costs 2 from A to B and 5 from B to A. In this ring, D cannot protect the link A-B when the costs are symmetric, but can when D reaches A at cost 5:

.. protodemo:: frr
   :links: A-B:1, B-C:1, C-D:1, A-D:1/5
   :positions: A:100,60; B:500,60; C:500,300; D:100,300

   Interactive fast-reroute simulation with asymmetric costs (available in the HTML version).

Remote LFA (RFC 7490)
---------------------

Remote LFA (RFC 7490). On a ring, no neighbour is a loop-free alternate, but the packets can be tunnelled to a PQ node, a router that the protecting router reaches without
using the failed link (P-space) and that reaches the other end of the link without using it either (Q-space). Click a link, then a direction and a destination.

.. protodemo:: rlfa

   Interactive remote-LFA simulation (available in the HTML version).

TI-LFA (RFC 9855)
-----------------

TI-LFA (RFC 9855). With Segment Routing, the router that detects the failure sends the packets along the post-convergence path, the shortest path of the network without
the failed link or router, encoded as a short list of segments. Here the failure of the router N1 is protected: for D, the list is a Node-SID followed by an Adjacency-SID.

.. protodemo:: tilfa
   :protect: node

   Interactive TI-LFA simulation (available in the HTML version).

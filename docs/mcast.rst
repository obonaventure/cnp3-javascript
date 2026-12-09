PIM dense mode
==============

PIM dense mode (RFC 3973), flood and prune, step by step. All the links are point-to-point. Click pc1: it sends a multicast packet to R1. Then click the routers one after the other: a router
processes one pending packet. A packet that does not arrive from the neighbour on the shortest path towards the source is dropped and the router sends a Prune; the others create the (S,G) state
and are copied to all the other interfaces. The unicast routing tables are shown under each router. Click a link to fail it: the tables are recomputed and the affected (S,G) states are removed.

.. protodemo:: mcast

   Interactive PIM dense mode flood-and-prune simulation (available in the HTML version).

Asymmetric link costs
---------------------

The same simulator with asymmetric link costs (``R1-R2:1/9`` is 1 from R1 to R2 and 9 from R2 to R1): the RPF neighbour of a router is the next hop of its own route towards the source.

.. protodemo:: mcast
   :links: A-B:1/9, B-C:1/9, A-C:4/4, C-D:1
   :pcs: p: A, q: D
   :receivers: q

   Interactive PIM dense mode simulation with asymmetric link costs (available in the HTML version).

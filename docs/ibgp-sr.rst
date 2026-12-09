BGP-free core with Segment Routing
==================================

A BGP-free core with Segment Routing (the BGP Prefix-SID attribute of RFC 8669). C1, C2 and C3 run no BGP: only the border routers and I1 have iBGP sessions. The egress routers
advertise the prefix with a label index; the ingress pushes the Node-SID of the egress and the BGP label. Click the border routers, then a row of the path table. Switch the forwarding to *plain IP*
to see the core drop the packets.

.. protodemo:: ibgp-sr

   Interactive iBGP-SR simulation (available in the HTML version).

EVPN
====

EVPN (RFC 7432). Customers are Ethernet hosts in two EVIs (blue and green) over the same provider network with Segment Routing. At the start every PE advertises a Type 3 route
per EVI (where to flood BUM frames). Click a host and make it send a frame: its PE learns the MAC address and advertises a Type 2 route (MAC, IP, EVI label). Compare a known unicast
frame (one copy, labels Node-SID + EVI label) with an unknown one (flooded by ingress replication). A host can also be moved to another PE (MAC mobility sequence number).

.. protodemo:: evpn

   Interactive EVPN simulation (available in the HTML version).

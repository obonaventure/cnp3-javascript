BIER: Bit Indexed Explicit Replication
======================================

BIER (RFC 8279) forwards multicast packets without any multicast state in the routers of the network. Every router has a BFR-id, the position of its bit in a BitString. The first router
(the BFIR) writes in the BitString of the packet the routers (the BFERs) that must receive it. Each router uses its BIFT, built from the unicast routing table, to send to every neighbour a copy
of the packet with the bits that this neighbour is responsible for (BitString AND F-BM) and clears them from its own BitString. Click a PC to send a packet to the selected group, then click the
routers to process the packets. Change the members with the check boxes, or fail a link: only the BIFTs change, there is no tree to rebuild.

.. protodemo:: bier

   Interactive BIER simulation (available in the HTML version).

With a BitString of 4 bits (instead of the 64 bits or more of the RFC) the six routers need two sets (SI): the BFIR sends one packet per set.

.. protodemo:: bier
   :bsl: 4
   :members: 239.1.1.1: pc2 pc3 pc4

   Interactive BIER simulation with two sets (available in the HTML version).

Segment routing with IPv6: the Segment Routing Header
=====================================================

With **SRv6** (RFC 8402, RFC 8754) the segments are *IPv6 addresses* and the segment list is carried in a **Segment Routing Header** (SRH, routing header type 4). The IGP has converged
in this simulation (**ECMP everywhere**, asymmetric costs allowed). Each router advertises

* a **locator**, an IPv6 prefix ``fc00:0:N::/48``: the shortest paths to the locator lead to the router;
* its **SIDs**, addresses inside the locator: ``End`` (``fc00:0:N::1``, the Node-SID: "go to this router, then continue with the next segment") and ``End.X`` (``fc00:0:N::fK``, an
  Adjacency-SID: "...and send the packet on the link K"). The behaviours are those of RFC 8986;
* an address ``2001:db8:N::1`` (the source and destination of the packets).

Unlike an MPLS label, a SID is a *global* address that every router can route: any segment can follow any other.

The SRH stores the segments in **reverse order**: ``Segment List[0]`` is the last segment. **Segments Left** (SL) is the index of the active segment and the destination address (DA) of the IPv6 header
is always the active segment. The source node writes the SRH either by **insertion** (the SRH is inserted in the packet; ``Segment List[0]`` is the original destination) or by **encapsulation** (the packet is
wrapped in an outer IPv6 header, next header 41, carrying the SRH; the endpoint of the last segment removes the outer header).

A router processes the packet as follows (RFC 8754 section 4):

* if DA is **not** an address of the router (*transit*): the SRH is ignored, the packet is forwarded by the IPv6 table along the shortest paths (all the ECMP branches are drawn);
* if DA is a local SID and SL > 0 (*endpoint*): SL := SL − 1, DA := ``Segment List[SL]``, hop limit − 1; ``End`` then forwards by the table, ``End.X`` sends the packet on its adjacency;
* if SL = 0: the router delivers the packet to the upper layer, or, with encapsulation, removes the outer header and forwards the inner packet.

How to use it
-------------

* **Click a router** to make it the source node and choose the router whose address is the destination.
* Build the **segment list** with the buttons (``C`` is the End SID of C, ``C>F`` the End.X SID of C towards F) or type it: ``C C>F``.
* The network shows all the paths with, on each link, the DA and SL of the packet. Below, a table gives for each router the packet received (DA, SRH with the active segment highlighted), the operation
  and the packet sent. *Locators and SIDs* and *Tables* list the addresses and the tables of the routers.

.. protodemo:: srv6
   :src: A
   :dst: F
   :segments: C C>F

   Interactive SRv6 simulation (available in the HTML version).

Things to try
-------------

* Remove all the segments: plain IPv6, three equal-cost paths from A to F. Add ``C``: the packet goes to C by the shortest path, then C forwards it to F.
* ``D>E E>B B>C C>F``: only End.X segments force the path A-D-E-B-C-F (cost 5, the IGP distance is 3). Notice that A needs no End.X of its own: the first SID is routed to D by the IGP.
* ``E B>C``: after E the packet goes *back* to B: a SID can follow any SID, there is no per-router label space.
* Switch to *encapsulation*: the packet gets an outer header and 80 bytes of overhead instead of 56 for the SRH of ``C C>F``; observe the decapsulation at the router of the last segment.
* Compare the SRH overhead (8 bytes + 16 bytes per segment) with the 4 bytes per label of :doc:`sr-mpls`.

Not simulated: HMAC and other TLVs, PSP/USP flavours, End.DT/End.DX behaviours, the reduced SRH, filtering at the border of the SR domain, ICMPv6 errors, failures and TI-LFA.

Options of the directive
------------------------

.. code-block:: rst

   .. protodemo:: srv6
      :links: A-B:1, B-C:1, D-E:1, E-F:1, A-D:1, B-E:1, C-F:1
      :positions: A:90,90; B:350,90; C:610,90; D:90,270; E:350,270; F:610,270
      :sids: A=1, B=2, C=3, D=4, E=5, F=6
      :mode: insert
      :src: A
      :dst: F
      :segments: C C>F

``links`` (costs may be asymmetric: ``A-B:1/5``), ``positions``, ``sids`` (node numbers used in the locators), ``mode`` (``insert`` or ``encap``), ``src`` (the source node), ``dst`` (the router
whose address is the destination) and ``segments`` (the segment list).

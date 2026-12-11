SRv6 micro-segments (uSID, RFC 9800)
====================================

With classic SRv6 (:doc:`srv6`) every segment is a 128-bit SID, and a list of *n* segments costs 8 + 16 *n* bytes of SRH. :rfc:`9800` (*Compressed SRv6 Segment List Encoding*) compresses the list.
This page simulates its **NEXT-CSID** flavor, the one known as **uSID** (micro-segments).

The idea
--------

All the SIDs of a domain are taken from one **locator block** (here the 32-bit block ``fcbb:bb00``). The rest of a SID is a short **Compressed SID** (C-SID, or uSID) of 16 bits. A 128-bit **container**
holds the block and **six uSIDs** (32 + 6 × 16 = 128), and the container is the destination address of the packet:

::

   fcbb:bb00 : 0002 : 0003 : e032 : 0000 : 0000 : 0000
   block       uN B   uN C   uA C>F  end of the container

The first uSID is the **active** one. The IGP advertises one **/48 locator per router**: the block followed by the *uN* uSID of the router (here its node number). A packet whose destination address starts with
``fcbb:bb00:0003`` is therefore routed to C by the shortest paths, like any IPv6 packet. Two behaviours are used:

* **uN** (the NEXT-CSID flavor of End): the router recognises its locator; if the **next uSID is not 0** it **shifts the uSIDs left by 16 bits** (the next uSID becomes the active one and zeros enter on the right),
  decrements the hop limit and forwards the packet by the FIB lookup of the new first 48 bits. The SRH is not touched.
* **uA** (the NEXT-CSID flavor of End.X): the same shift, but the packet is sent on one **adjacency**, without FIB lookup. A uA uSID (here ``0xe000 + 16 × node + k``) is local to its router and **not advertised
  by the IGP**: it always follows the uN of its router (or a uA that leads to this router), so that the router finds it among its own SIDs.

When the **next uSID is 0** the container is finished: the router applies the normal **End** (or End.X) behaviour of :rfc:`8986`: it decrements Segments Left and copies the next 128-bit container of the SRH into the
destination address. A path of more than six uSIDs therefore uses several containers: the first one is the destination address, the others are in an SRH. When the path fits in **one container** and the packet is encapsulated
there is **no SRH at all**: the 40 bytes of the outer IPv6 header carry the whole path. A router that does not know uSIDs forwards the packet as any IPv6 packet, so uSID can be deployed incrementally.

.. protodemo:: srv6-usid
   :src: A
   :dst: F
   :segments: B C>F F

How to use it
-------------

* Click a router to make it the **source**, choose the **destination**, then build the **segment list** with the buttons (a router is its uN, ``X>Y`` is the uA of X towards Y) or type it. The syntax is the one
  of the SRv6 simulator, so the same list can be compared in both pages.
* The *Encoding* box shows the uSIDs, the containers (the block in grey, the uN in blue, the uA in green, ``0000`` at the end of a container) and the size of the header against classic SRv6.
* In the table of a path, follow the **destination address** hop by hop: the active uSID (highlighted) changes at every router that owns it; the other routers only forward. The chips on the links show the uSIDs
  that are still in the destination address.
* Encapsulation adds an outer IPv6 header; insertion adds an SRH whose first entry is the real destination. The uSID encoding is the same.
* The uN of a router is **not repeated** when it is already implied: ``B B>C`` and ``A>B B>C`` take 2 and 3 uSIDs. The uN that ends a list is kept: this router decapsulates. A list that ends with a uA makes its
  router decapsulate (End.X with Segments Left = 0), exactly as in classic SRv6.

A longer list
-------------

Seven uSIDs do not fit in one container. The first six are in the destination address, the seventh is in the SRH (40 + 8 + 16 = 64 bytes, against 40 + 8 + 16 × 7 = 160 bytes with classic SRv6). When B consumes the sixth uSID of the first container, the next uSID is 0
and B behaves as an End: SL goes from 1 to 0 and the destination address becomes the second container.

.. protodemo:: srv6-usid
   :src: A
   :dst: F
   :segments: B C E D A B C

Things to try
-------------

* Build ``B C>F F`` and write down, hop by hop, the destination address. Where does the number of uSIDs left show on the links?
* Compare the size of ``B C E D A B`` (one full container) and ``B C E D A B C`` (two containers).
* Switch to insertion: the SRH holds the destination (and the second container), the first container is in the destination address.
* Change the node numbers (``sids``): the uSIDs are the node numbers, the packet is routed on the same locators.

Not simulated: the **REPLACE-CSID** flavor (RFC 9800 section 4.2), other block and C-SID sizes, the global/local C-SID split of uA, End.DT/End.DX uSIDs, TLVs, failures and TI-LFA.

.. code-block:: rst

   .. protodemo:: srv6-usid
      :links: A-B:1, B-C:1, D-E:1, E-F:1, A-D:1, B-E:1, C-F:1
      :sids: A=1, B=2
      :mode: encap
      :src: A
      :dst: F
      :segments: B C>F F

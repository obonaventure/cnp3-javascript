Segment routing with MPLS: Node-SID and Adjacency-SID
=====================================================

**Segment routing** (RFC 8402) lets the ingress router of a packet describe the path as a list of *segments*. With the MPLS data plane (RFC 8660) the segment list is a stack of MPLS labels and
the routers need no new protocol to forward it: they swap and pop labels using the identifiers advertised by the IGP. In this simulation the IGP has converged (the routing tables are known, with
**ECMP everywhere** and, if you want, asymmetric costs) and we use the two basic kinds of segments:

* a **Node-SID** identifies a router. It is an *index*; the label of the Node-SID of X is the index plus the start of the **SRGB** (segment routing global block) of the router that uses the label,
  for instance 16000 + 6 = 16006 for the router F with index 6. The SRGB is a local choice: if two routers have different SRGBs, a router **swaps** the label to the one expected by its next hop. A packet
  with the Node-SID of X follows *all the shortest paths* to X (ECMP).
* an **Adjacency-SID** identifies an adjacency of a router (a link and its direction). Its label is local (here 24000, 24001, … at each router): the router that allocated it pops it and sends the packet
  on that link. It is used to force a path that is not a shortest path.

The ingress pushes one label per segment. The label of a segment is the one expected by the router that *processes* the segment, which is the endpoint of the previous segment. A router that
receives a Node-SID label performs **NEXT** (pop) if it is the endpoint, and otherwise forwards along the shortest paths. With **penultimate hop popping** (PHP, the default) the router just before the endpoint
pops the label, so that the endpoint receives the next segment (or the plain packet); without PHP the penultimate router swaps and the endpoint pops.

How to use it
-------------

* **Click a router** to make it the ingress (or use the list).
* Build the **segment list** with the buttons: the buttons of the Node-SIDs show the label that will be pushed, and the Adjacency-SIDs offered are those of the router that will process the next segment.
  You can also type the list: ``C C>F`` is the Node-SID of C followed by the Adjacency-SID of C towards F.
* The network shows all the paths in blue, with the labels on the wire (top label first). Below, for each path (ECMP gives several, with their share of the flows if the load is split evenly at each
  router) a table gives for each router the labels received, the operation (push, swap, pop, NEXT, ECMP choice) and the labels sent.
* *Segment identifiers* lists the SRGB, the Node-SID index and the Adjacency-SIDs of every router; *Label tables* the forwarding table of each router (the labels used are highlighted).
* If you choose a segment that cannot be processed where it is (for instance the Adjacency-SID of B at the ingress A) the packet is **dropped**, and the table says why.

.. protodemo:: sr-mpls

   Interactive segment routing simulation (available in the HTML version).

Things to try
-------------

* Send a packet from A with the single segment ``F``: the Node-SID of F follows the three equal-cost paths. Observe the ECMP choice at A and at B and the penultimate hop popping at the router before F.
* Use ``C C>F``: the Node-SID of C takes the shortest path to C, then the Adjacency-SID of C forces the link C→F. Try ``A>D D>E E>B B>C``: only Adjacency-SIDs, a path of cost 4 while the IGP path A→C costs 2.
* Use ``B F``: the packet goes to B (no ECMP), then the two equal-cost paths from B to F are used.
* Type ``B>E`` at A: the Adjacency-SID of B means nothing at A, the packet is dropped.
* Change the SRGB of E and C (see below): the label of the Node-SID of F changes from hop to hop, and the label of the segment after ``E`` is computed with the SRGB of E.
* Turn PHP off and see which router pops the last label.

Different SRGBs
---------------

Here E uses the SRGB 17000–17999 and C the SRGB 20000–20999 (the other routers use 16000–23999). The label of F is 16006 on A and B, 17006 between B and E, 20006 between B and C.

.. protodemo:: sr-mpls
   :src: A
   :segments: F
   :srgb: E=17000+1000, C=20000+1000

   Segment routing with different SRGBs (available in the HTML version).

Options of the directive
------------------------

.. code-block:: rst

   .. protodemo:: sr-mpls
      :links: A-B:1, B-C:1, D-E:1, E-F:1, A-D:1, B-E:1, C-F:1
      :positions: A:90,90; B:350,90; C:610,90; D:90,270; E:350,270; F:610,270
      :srgb: E=17000+1000, C=20000+1000
      :sids: A=1, B=2, C=3, D=4, E=5, F=6
      :php: yes
      :adjbase: 24000
      :src: A
      :segments: C C>F

``links`` (costs may be asymmetric: ``A-B:1/5``), ``positions``, ``srgb`` (first label + number of labels per router), ``sids`` (Node-SID indices), ``php`` (``yes`` or ``no``), ``adjbase``
(first Adjacency-SID label, outside the SRGBs), ``src`` (the ingress) and ``segments`` (the segment list: a router is its Node-SID, ``X>Y`` the Adjacency-SID of X towards Y).

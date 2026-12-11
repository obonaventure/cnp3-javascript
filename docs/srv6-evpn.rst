EVPN over SRv6: End.DT2U and End.DT2M
=====================================

EVPN (:doc:`evpn`) can also use SRv6 (RFC 9252). The **control plane is unchanged**: one EVI (MAC-VRF) per service, a **Type 3** route per PE and EVI (where to flood) and a **Type 2** route per MAC address, learned in the data
plane and advertised by BGP. The MPLS labels of the routes are replaced by **SRv6 service SIDs** in the locator of the egress PE:

* **End.DT2U** (in the Type 2 routes): the PE removes the outer IPv6 header and looks the destination MAC up in the bridge table of the EVI (unicast);
* **End.DT2M** (in the Type 3 routes): the PE removes the outer header and floods the frame on all the local ports of the EVI (broadcast, unknown unicast, multicast).

The ingress PE encapsulates the Ethernet frame in an outer IPv6 header (next header 143) with **H.Encaps** (full SRH) or **H.Encaps.Red** (reduced SRH); a single segment (just the service SID) needs no SRH. A flooded frame
is replicated by the ingress PE: one copy per remote PE of the EVI (ingress replication), each one with the End.DT2M SID of that PE. The P routers only route the locators and ignore the SRH. As in :doc:`srv6-vpn`, you can add
**steering** segments (End, End.X) before the service SID.

.. protodemo:: srv6-evpn

   Interactive EVPN over SRv6 simulation (available in the HTML version).

Things to try
-------------

* Choose H1 and H2 and look at the result *before* any frame was sent: the MAC address is unknown, the frame is flooded; the copies use the End.DT2M SIDs (``fc00:0:N::bK``) of PE2 and PE3, and only H2 accepts it.
* Click *Send a frame* with H2 as the source: PE2 learns the MAC and advertises a Type 2 route with its End.DT2U SID. Then H1 → H2 is known unicast: one copy, no SRH, 40 bytes.
* Send a broadcast from H1: it reaches H2 and H3 (blue EVI) but not H4 and H5 (green EVI): the EVIs are separate.
* Add ``PE3=P3`` as steering and choose the reduced SRH: compare the 80 bytes of H.Encaps with the 64 bytes of H.Encaps.Red.
* *Age out the MAC* of a host: its PE withdraws the route and the frame is flooded again.

.. protodemo:: srv6-evpn
   :steer: PE3=P3
   :mode: red
   :src: H1
   :dst: ff:ff:ff:ff:ff:ff

   EVPN over SRv6 with steering and a reduced SRH (available in the HTML version).

Options of the directive
------------------------

``links``, ``positions``, ``pe``, ``rr``, ``sessions``, ``evis`` and ``hosts`` are those of :doc:`evpn`. In addition: ``mode`` (``encaps`` or ``red``), ``steer`` (``PE3=P1>P3 P3``), ``src`` (the source host) and
``dst`` (the destination MAC address, ``ff:ff:ff:ff:ff:ff`` for a broadcast).

Not simulated: multihoming (ESI, Ethernet A-D routes), split horizon, DF election, ARP suppression, link failures, MAC mobility from the page (the logic supports it, see ``tests/srv6_evpn.js``).

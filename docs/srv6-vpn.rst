BGP/SRv6 VPN: service SIDs and the SRH
======================================

A BGP VPN (:doc:`vpn`) can use SRv6 instead of MPLS labels (RFC 9252). The **control plane is unchanged**: VRFs, Route Distinguishers, Route Targets and VPN-IPv4 routes carried by iBGP. What changes:

* the egress PE does not advertise a VPN label but an **SRv6 service SID**, an IPv6 address in its locator (``fc00:0:N::/48``): **End.DT4** (one SID per VRF: the PE removes the outer header and looks the IPv4
  destination up in the VRF) or **End.DX4** (one SID per CE: the PE removes the outer header and sends the packet to the CE without any lookup);
* the P routers only route the locators advertised by the IGP. They know nothing about the VPNs and do not look at the SRH;
* the ingress PE looks the destination up in the VRF of the CE, then **encapsulates** the customer IPv4 packet in an outer IPv6 header whose destination address is the service SID. Two headend behaviours (RFC 8986):

  * **H.Encaps**: the SRH contains all the segments (steering segments, then the service SID);
  * **H.Encaps.Red** (reduced SRH): the first segment is only in the destination address and is not repeated in the SRH, which saves 16 bytes.

  With a single segment (just the service SID) no SRH is needed: the outer header costs 40 bytes.
* **Steering** (traffic engineering): you can ask that the traffic towards an egress PE visits some routers first, with End SIDs (go to the router, by the shortest paths) and End.X SIDs (use a given link).
  The segments are placed before the service SID. The insertion mode of the SRH (H.Insert) cannot be used here: the customer packet is IPv4 and cannot carry an SRH.

.. protodemo:: srv6-vpn

   Interactive SRv6 VPN simulation (available in the HTML version).

Things to try
-------------

* Send a packet from CE1 to 10.3.0.1: one segment, no SRH, 40 bytes; the P routers just forward it. At PE3 End.DT4 removes the outer header and looks 10.3.0.1 up in the red VRF.
* From CE4 (blue) to 10.5.0.1 works; from CE4 to 10.2.0.1 fails: the blue VRF does not know the red prefixes. Both VPNs use 10.1.0.0/24: each one reaches its own site.
* Add the steering ``PE3=P3``: the SRH has two segments (80 bytes with H.Encaps), the packet goes to P3 where End decrements SL and sets the DA to the service SID.
  Switch to H.Encaps.Red: the first segment (End of P3) is only in the DA and the SRH is 16 bytes shorter.
* With ``PE3=P1>P3 P3 P3>P2`` the End.X segment forces the expensive link P1-P3 and the packet then crosses P3 twice.
* Choose End.DX4: the SIDs are per CE; click the CE3 box to withdraw its prefixes and see the route disappear.

.. protodemo:: srv6-vpn
   :steer: PE3=P3
   :mode: red
   :src: CE1
   :dst: 10.3.0.1

   SRv6 VPN with a steering segment and a reduced SRH (available in the HTML version).

IPv6 customers
--------------

The customer sites can also use **IPv6 prefixes** (``2001:db8:1::/48``), alone or together with IPv4 prefixes (dual stack) in the same VRF. The control plane is the same (VPN-IPv6 routes: RD + prefix, Route Targets); the egress PE
advertises **End.DT6** (per VRF) or **End.DX6** (per CE) SIDs, ``fc00:0:N::ddK`` and ``fc00:0:N::eeJ``, and the SID that the ingress PE uses depends on the address family of the destination. The inner packet is
IPv6 (next header 41 in the outer header, hop limit instead of TTL). The outer encapsulation, the SRH and the steering are exactly the same as for IPv4.

.. protodemo:: srv6-vpn
   :sites: CE1: PE1 red 2001:db8:1::/48 10.1.0.0/24; CE2: PE2 red 2001:db8:2::/48 10.2.0.0/24; CE3: PE3 red 2001:db8:3::/48; CE4: PE1 blue 2001:db8:1::/48; CE5: PE3 blue 2001:db8:5::/48
   :src: CE1
   :dst: 2001:db8:3::1

   SRv6 VPN with IPv6 customers (available in the HTML version).

Try CE1 → ``2001:db8:3::1`` (End.DT6 of PE3), then CE2 → ``10.1.0.5`` and CE2 → ``2001:db8:1::5``: the same VRF and the same PE1, two different SIDs (``::d1`` and ``::dd1``). The blue VPN reuses
``2001:db8:1::/48`` for CE4: each VPN reaches its own site.

Options of the directive
------------------------

``links``, ``positions``, ``pe``, ``rr``, ``sessions``, ``vrfs`` and ``sites`` are those of :doc:`vpn`. In addition: ``mode`` (``encaps`` or ``red``), ``sid`` (``dt4`` or ``dx4``), ``steer``
(``PE3=P1>P3 P3; PE2=P3``: the segments to visit before the service SID for each egress PE), ``src`` (the source CE) and ``dst`` (the destination IPv4 or IPv6 address).

Not simulated: link failures and IGP changes (see :doc:`vpn`), End.DT46, EVPN (End.DT2U), uSID, HMAC, PSP/USP flavours.

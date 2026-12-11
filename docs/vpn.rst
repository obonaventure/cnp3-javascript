BGP/MPLS IP VPNs
================

BGP/MPLS IP VPNs (RFC 4364). Two customers, red and blue, use the same prefix 10.1.0.0/24. Each colour is a VRF with its own Route Distinguisher and Route Target. Click the sites to make them
advertise their prefixes, then a cell of the reachability table to see the VPN label and the SR Node-SID labels (the core uses Segment Routing, not LDP). PE2 has no blue VRF: it discards the blue VPN-IPv4 routes.

.. protodemo:: vpn

   Interactive BGP/MPLS VPN simulation (available in the HTML version).

Hub and spoke
-------------

Hub and spoke with Route Targets: the spokes import only the hub's Route Target, so two spokes cannot reach each other directly. P1 is a route reflector.

.. protodemo:: vpn
   :links: PE1-P1:1, P1-PE2:1, P1-PE3:1
   :positions: PE1:90,180; P1:350,180; PE2:600,80; PE3:600,290
   :rr: P1
   :vrfs: hub: rd=65000:1 import=65000:2 export=65000:1; spoke: rd=65000:2 import=65000:1 export=65000:2
   :sites: H: PE1 hub 10.0.0.0/16; S1: PE2 spoke 10.1.0.0/24; S2: PE3 spoke 10.2.0.0/24

   Interactive hub-and-spoke VPN simulation (available in the HTML version).

A CE attached to two PEs: same RD or different RDs
---------------------------------------------------

A customer site can be **multihomed**: write its attachments in one entry separated by ``|``, each with its own PE, VRF, prefixes and eBGP attributes
(``CE1: PE1 red 10.1.0.0/24 | PE2 red 10.1.0.0/24 med=10``). The CE is drawn once, with one access link per attachment; **click the CE** to announce or withdraw all its attachments, **click an
access link** to announce or withdraw only that one (the attachments are called ``CE1@PE1`` and ``CE1@PE2``). A CE with several attachments sends its packets through the one you choose in the table.

The interesting question is what the *other* PEs learn when a **route reflector** (P1 here) is used. P1 is closer to PE1 than to PE2 (IGP costs 1 and 3), PE3 hosts the other site.

* **Same RD on both PEs** (one VRF ``red``): the two PEs export the *same* VPN-IPv4 prefix ``65000:1:10.1.0.0/24``. The route reflector receives two routes for one NLRI, runs its decision process and reflects
  **only its best one** (the one of PE1). PE3 learns a single path: no backup and no load balancing; when PE1 loses the attachment, PE3 must wait for the withdrawal and the new advertisement through the route reflector.
  If the second attachment has a worse MED (``med=10``), PE2 even prefers the route of PE1 learned by iBGP to its own eBGP route and **does not advertise its own route at all**: the route reflector never sees it.

.. protodemo:: vpn
   :links: PE1-P1:1, PE2-P1:3, PE3-P1:1
   :positions: PE1:100,100; P1:350,180; PE2:100,280; PE3:600,180
   :pe: PE1, PE2, PE3
   :rr: P1
   :vrfs: red: rd=65000:1 rt=65000:1
   :sites: CE1: PE1 red 10.1.0.0/24 | PE2 red 10.1.0.0/24; CE3: PE3 red 10.3.0.0/24

   Multihomed CE with the same RD on both PEs (available in the HTML version).

* **Different RDs** (two VRFs ``red1`` and ``red2``, same Route Target): the two PEs export two *different* VPN-IPv4 routes (``65000:1:10.1.0.0/24`` and ``65000:11:10.1.0.0/24``). The route reflector
  reflects both, PE3 imports both (same RT) and its VRF decision process picks one as the best route and keeps the other as a backup, which it can use at once if the best path disappears.

.. protodemo:: vpn
   :links: PE1-P1:1, PE2-P1:3, PE3-P1:1
   :positions: PE1:100,100; P1:350,180; PE2:100,280; PE3:600,180
   :pe: PE1, PE2, PE3
   :rr: P1
   :vrfs: red1: rd=65000:1 rt=65000:1; red2: rd=65000:11 rt=65000:1
   :sites: CE1: PE1 red1 10.1.0.0/24 | PE2 red2 10.1.0.0/24; CE3: PE3 red1 10.3.0.0/24

   Multihomed CE with different RDs (available in the HTML version).

Things to try: announce everything, then open the card of P1 and PE3 and compare the VPN-IPv4 routes they hold for 10.1.0.0/24 in the two examples; withdraw ``CE1@PE1`` (click its access link) and
look at the messages in the log and at the path of the table.

Full mesh and hub-and-spoke together
------------------------------------

Full mesh and hub-and-spoke in the same network. Customer ``a`` uses one Route Target for import and export (full mesh); the hub-and-spoke customer has a hub VRF that imports the spoke Route Target
and exports the hub one, while the spokes import only the hub Route Target. The hub announces 10.0.0.0/8, so a packet from S1 to S2 (10.10.2.1) matches only the hub route and is sent to the hub PE (PE1), never directly to PE3. A real hub PE has two VRFs (one that imports the spokes, one that exports the hub routes) to send the packet to the hub site and back to S2; the simulator has a single hub VRF and drops the packet at PE1.

.. protodemo:: vpn
   :vrfs: a: rd=65000:1 rt=65000:1; hub: rd=65000:2 import=65000:3 export=65000:2; spoke: rd=65000:3 import=65000:2 export=65000:3
   :sites: A1: PE1 a 10.1.0.0/24; A2: PE2 a 10.2.0.0/24; H: PE1 hub 10.0.0.0/8; S1: PE2 spoke 10.10.1.0/24; S2: PE3 spoke 10.10.2.0/24

   Interactive full-mesh and hub-and-spoke VPN simulation (available in the HTML version).

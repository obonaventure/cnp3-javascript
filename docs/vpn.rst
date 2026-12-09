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

Full mesh and hub-and-spoke together
------------------------------------

Full mesh and hub-and-spoke in the same network. Customer ``a`` uses one Route Target for import and export (full mesh); the hub-and-spoke customer has a hub VRF that imports the spoke Route Target
and exports the hub one, while the spokes import only the hub Route Target. The hub announces 10.0.0.0/8, so a packet from S1 to S2 (10.10.2.1) matches only the hub route and is sent to the hub PE (PE1), never directly to PE3. A real hub PE has two VRFs (one that imports the spokes, one that exports the hub routes) to send the packet to the hub site and back to S2; the simulator has a single hub VRF and drops the packet at PE1.

.. protodemo:: vpn
   :vrfs: a: rd=65000:1 rt=65000:1; hub: rd=65000:2 import=65000:3 export=65000:2; spoke: rd=65000:3 import=65000:2 export=65000:3
   :sites: A1: PE1 a 10.1.0.0/24; A2: PE2 a 10.2.0.0/24; H: PE1 hub 10.0.0.0/8; S1: PE2 spoke 10.10.1.0/24; S2: PE3 spoke 10.10.2.0/24

   Interactive full-mesh and hub-and-spoke VPN simulation (available in the HTML version).

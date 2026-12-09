Static routing: longest prefix match and traceroute
===================================================

Six routers with **static routing tables**. Each router has connected networks (C) and static routes (S) with prefixes of different lengths: to find where a packet goes, read the table of
each router, keep the entries that match the destination address and use the **longest** prefix. The addresses of the links are generated (``172.16.k.0/30`` in IPv4, ``2001:db8:ffff:k::/64`` in IPv6,
the first router of the link has the first address). Hosts are attached to the LANs; a router has the first address of its LAN +1.

Packets and traceroute (IPv4)
-----------------------------

Choose a source host (click it) and any destination address. *Send a packet* then *Next step* follows the packet hop by hop: the matching entries of the table are in yellow, the one that is used in green,
and every router decrements the TTL. *Traceroute* sends probes with TTL = 1, 2, 3, …: the router where the TTL expires answers with an ICMP message whose source address is the address of its interface
towards the source, and the answers are routed with the tables too (so they can follow another path, or be lost). Try ``10.2.64.1`` (an address that no router really owns: the aggregate route and the
default route make a loop between R4 and R5; traceroute shows the same routers again and again) and ``8.8.8.8`` (a discard route at R5: stars).

.. protodemo:: static-routing

   Interactive static routing and traceroute simulation (available in the HTML version).

IPv6
----

The same network and the same prefix lengths, with IPv6 addresses (try ``2001:db8:2:4000::1`` and ``2001:4860:4860::8888``).

.. protodemo:: static-routing
   :family: ipv6

   Interactive static routing and traceroute simulation in IPv6 (available in the HTML version).

Predict the path (IPv4)
-----------------------

For each question, read the tables, click the routers visited by the packet in order and say what happens, then press *Check*: the real path and the lookup of every router are shown.

.. protodemo:: static-routing
   :mode: quiz

   Interactive quiz on static routing (available in the HTML version).

Predict the path (IPv6)
-----------------------

.. protodemo:: static-routing
   :family: ipv6
   :mode: quiz
   :questions: A > 2001:db8:2:c800::40; A > 2001:db8:2:4000::1; D > 2001:db8:1:1::10; D > 2001:db8:1:1::11; B > 2001:db8:2:3::30

   Interactive quiz on static routing in IPv6 (available in the HTML version).

Your own network and your own tables
------------------------------------

The topology, the addresses and the routing tables are parameters of the directive. Every option is optional; without ``:links:`` the network above is used. A value can be written on several lines
(indent the following lines more than the option name), the sections are separated by ``;`` or by a new line:

.. code-block:: rst

   .. protodemo:: static-routing
      :family: ipv6
      :mode: quiz
      :links: R1-R2, R2-R3, R2-R4, R3-R4
      :positions: R1:90,180; R2:250,180; R3:420,290; R4:420,70
      :lans:
         R1: 2001:db8:a::/48
         R3: 2001:db8:b::/49
         R4: 2001:db8:b:8000::/49
      :hosts:
         A: R1 2001:db8:a::10
         B: R3 2001:db8:b::20
         C: R4 2001:db8:b:8000::30
      :routes:
         R1: 2001:db8:b::/48 via R2, default via R2
         R2: 2001:db8:a::/48 via R1, 2001:db8:b::/48 via R3, 2001:db8:b:8000::/49 via R4, default discard
         R3: 2001:db8:a::/48 via R4, 2001:db8:b:8000::/49 via R4, default via R2
         R4: 2001:db8:a::/48 via R3, 2001:db8:b::/49 via R3, default via R2
      :questions:
         A > 2001:db8:b:8000::30
         A > 2001:db8:b:4000::1
         B > 2001:db8:a::10
         A > 2001:db8:c::1

* ``:links:`` the point-to-point links between the routers (``R1-R2, R2-R3``). Their addresses are generated: the first router of the link gets ``172.16.k.1`` (IPv4) or ``2001:db8:ffff:k::1`` (IPv6)
  and the second one ``…2``. ``:positions:`` places the routers in a 700 × 360 area (optional).
* ``:lans:`` one prefix per router that has hosts (``R1: 10.1.0.0/24``); the router has the first address of the prefix + 1. The prefixes must not overlap.
* ``:hosts:`` the hosts (``A: R1 10.1.0.10``): a name, the router and an address inside the LAN of the router.
* ``:routes:`` the static routes of each router: ``prefix via next-hop``. The next hop is a neighbouring router (``via R3``) or its address on the link (``via 172.16.2.2``); ``default`` is
  ``0.0.0.0/0`` or ``::/0``; ``prefix discard`` drops the packets. The connected networks (links, LAN) are added automatically. The host bits of a prefix must be 0 (``10.1.0.5/16`` is an error).
* ``:questions:`` (quiz only) ``A > address``: the host that sends the packet and the destination; without it, random questions are generated. Without ``:mode: quiz`` the page is the free simulation
  with *Send a packet* and *Traceroute*.

Errors in the description (unknown router, next hop that is not a neighbour, overlapping prefixes, …) are written above the diagram.

A quiz on its own IPv6 network
------------------------------

Here R3 and R4 each send the ``2001:db8:a::/48`` prefix to the other one; read the tables carefully, and think about the prefix lengths in the right part of the network.

.. protodemo:: static-routing
   :family: ipv6
   :mode: quiz
   :links: R1-R2, R2-R3, R2-R4, R3-R4
   :positions: R1:90,180; R2:250,180; R3:420,290; R4:420,70
   :lans:
      R1: 2001:db8:a::/48
      R3: 2001:db8:b::/49
      R4: 2001:db8:b:8000::/49
   :hosts:
      A: R1 2001:db8:a::10
      B: R3 2001:db8:b::20
      C: R4 2001:db8:b:8000::30
   :routes:
      R1: 2001:db8:b::/48 via R2, default via R2
      R2: 2001:db8:a::/48 via R1, 2001:db8:b::/48 via R3, 2001:db8:b:8000::/49 via R4, default discard
      R3: 2001:db8:a::/48 via R4, 2001:db8:b:8000::/49 via R4, default via R2
      R4: 2001:db8:a::/48 via R3, 2001:db8:b::/49 via R3, default via R2
   :questions:
      A > 2001:db8:b:8000::30
      A > 2001:db8:b:4000::1
      B > 2001:db8:a::10
      A > 2001:db8:c::1
      C > 2001:db8:b:c000::1
      B > 2001:db8:b:8000::31

   Interactive quiz on static routing in IPv6 (available in the HTML version).

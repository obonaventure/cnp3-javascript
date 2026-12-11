A big dumb network: SRv6 source routing in a fat-tree
=====================================================

Large AI training clusters use a deliberately **simple network** (Handley et al., *Resilient AI Supercomputer Networking using MRC and SRv6*, and the talk *Big dumb networks*). All the intelligence is in the
sending hosts. The switches have **static routes** that are loaded once and never changed: no BGP, no SDN controller, no ECMP hashing, no dynamic load balancing, no reaction to a failure.
The topology is redundant (a fat-tree or a two-tier Clos, possibly with several planes), and the **sender chooses the path of every packet with SRv6**.

How the path is written in the address
--------------------------------------

The destination address of the outer IPv6 header (the RDMA packet is encapsulated, IPv6 in IPv6) is a 32-bit **locator** block (``fcbb:bb00``) followed by 16-bit **uSIDs**: the uSID of each switch of the path,
then the number of the destination port (the *downlink number*). A path T0 → T1 → T2 → T1 → T0 → host needs six uSIDs, which exactly fills the 96 bits that follow the locator.

::

   fcbb:bb00 : 0101 : 0201 : 0301 : 0207 : 0108 : 0002
   locator     E1.1   A1.1   C1.1   A4.1   E4.2   port 2 of E4.2

A switch does the following (the **uN** behaviour, *shift-and-forward*):

1. it compares the first 48 bits of the destination address (locator + one uSID) with its own locator and uSID;
2. it shifts the uSIDs left by 16 bits: the uSID of the next hop is now in the first 48 bits;
3. it looks these 48 bits up in its **static table**. The table only contains the neighbours of the switch: **one entry per port**. The entry gives the output port.

No SRH is needed (the path is in the destination address), whereas classic SRv6 with one 128-bit SID per switch would add an SRH of 8 + 16 × *n* bytes. Since a packet sent on a failed link is simply lost,
the *sender* must avoid the failure. It builds **one address for each path** (an *entropy value*, EV: there are (k/2)² paths between two pods of a fat-tree) and **sprays** its packets, round robin, over all the paths.
When a packet is lost the sender retires the EV, replaces it by a backup path and sends the packet again; it probes the bad paths to bring them back.

.. protodemo:: srv6-dc

   Interactive SRv6 datacenter simulation (available in the HTML version).

How to use it
-------------

* **Click two hosts** (source, then destination). The table lists all the equal-cost paths with the destination address of each one; **click a path** to follow a packet: at each switch you see the address received,
  the shift, the static lookup and the address sent. **Click a switch** to see its static table.
* *Show all the paths* draws the whole ECMP set. *Send 100 packets (spraying)* sends them round robin over the active paths; the number of packets per link is shown on the network and in the list.
* **Click a link** to fail it: the switches do not know it. Send packets again: the sender loses one packet on each path that uses the link, retires those EVs and continues on the other paths.
  Repair the link and use *Probe the bad paths*: after two successful probes a path is usable again.
* *Load: permutation traffic*: every host sends a flow to the host half way around the network. With **SRv6 spraying** every flow uses all its paths and the links are almost perfectly balanced
  (ratio of the busiest link to the average close to 1). With **ECMP hashing** each flow is stuck on one path and flows collide: some links carry two or three times the average.

.. protodemo:: srv6-dc
   :kind: clos
   :leaves: 4
   :spines: 4
   :hosts: 2
   :planes: 2
   :src: H1
   :dst: H8

   A multi-plane two-tier Clos (available in the HTML version).

Things to try
-------------

* With ``k = 4`` count the entries of a switch (5 for 4 ports). What is the size of the table of a switch when ``k = 6``? Does it depend on the number of hosts of the datacenter?
* Fail two of the four links on the paths of H1 → H16. How many packets are lost before the sender settles on the good paths? Set the active set to 2 paths (``evs``) to see the backup list at work.
* In the two-plane Clos, fail the link between H1 and its leaf in plane 1: the 4 paths of the plane are retired and all the traffic uses the other plane.
* Compare the busiest link with spraying and with hashing for several seeds.

Options of the directive
------------------------

.. code-block:: rst

   .. protodemo:: srv6-dc
      :kind: fattree
      :k: 4
      :evs: 0
      :packets: 64
      :seed: 1
      :src: H1
      :dst: H16

``kind`` is ``fattree`` (``k`` = 2, 4 or 6) or ``clos`` (``leaves``, ``spines``, ``hosts`` per leaf, ``planes`` = 1 or 2), ``evs`` the number of paths in the active set of the sender (0 = all of them),
``packets`` the number of packets per flow of the load experiment, ``seed`` the seed of the random choices, ``src`` and ``dst`` the hosts.

Only the use of SRv6 is simulated: the transport protocol (congestion control, trimming, selective retransmission), the clustermapper and the ECN-based balancing are not.

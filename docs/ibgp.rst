BGP traffic engineering: border routers, the IGP and the decision process
=======================================================================

The routers of one AS. Three border routers learn the same prefix from external neighbours (the boxes: AS path, MED, LOCAL_PREF). Click a border router to make it
receive its route, then follow the iBGP messages (green curved arrows are the sessions) and compare the BGP table of each router with its IGP routing table.
Click a link to change its IGP cost and see the hot-potato effect.

.. protodemo:: ibgp
   :delay: 400

   Interactive iBGP simulation (available in the HTML version).

Route reflectors
----------------

Without a full mesh: R2 is a route reflector for its client R3, so R3 learns the route of R1; R3 is not a route reflector, so R4 does not learn it
(iBGP split horizon). Set ``:nexthopself: no`` to see that the routes become unusable when the external next hop is not reachable in the IGP.

.. protodemo:: ibgp
   :links: R1-R2:1, R2-R3:1, R3-R4:1
   :sessions: R1~R2, R2>R3, R3~R4
   :external: R1: 100 900
   :nexthopself: yes

   Interactive iBGP simulation with a route reflector (available in the HTML version).

Describing the network and routing loops
----------------------------------------

The whole network is given by the options of the directive: ``:links:`` (the internal links and their IGP costs), ``:positions:`` (where the routers are drawn,
in a 700 x 360 area), ``:sessions:`` (``mesh``, ``R1~R2`` for a session or ``R1>R2`` for a route reflector and its client) and ``:external:`` (the routes
learned by the border routers: AS path, ``med=``, ``lp=``, ``origin=``). Here, a loop: X only knows the route of E2 and Y only the route of E1, so the packets for
the prefix bounce between X and Y (click both border routers, then *Show the paths to the destination*).

.. protodemo:: ibgp
   :links: E1-X:1, X-Y:1, Y-E2:1
   :positions: E1:80,180; X:260,180; Y:440,180; E2:620,180
   :sessions: X~E2, Y~E1
   :external: E1: 100 900; E2: 100 900
   :delay: 400

   Interactive iBGP simulation of a forwarding loop (available in the HTML version).

More specific prefixes
----------------------

The routes of ``:external:`` can carry a prefix (``R1: 10.0.0.0/9 100 900``), and the same border router can announce several prefixes. The prefixes are independent in BGP
(one set of tables per prefix) but a packet is forwarded with the *longest prefix match*: each router uses the most specific prefix that contains the destination and for which it has
a route. Here R3 announces 10.0.0.0/8 and R1 announces 10.0.0.0/9: click the border routers (or *Every border router receives its route*), then send packets from any router with the box above the network
(10.0.0.1 is in the /9 and in the /8, 10.255.255.254 only in the /8), or use *Show the paths to the destination* for all the routers at once.

.. protodemo:: ibgp
   :external: R3: 10.0.0.0/8 200 900; R1: 10.0.0.0/9 100 900
   :delay: 300

   Interactive iBGP simulation with a /8 and a more specific /9 (available in the HTML version).

The more specific route must be known by the routers on the path. Here R2 only learns the /8 of R4 and sends the packets for 10.0.0.1 to R3, which knows the /9 of R1 and sends them back
to R2: a forwarding loop, although every router has a route.

.. protodemo:: ibgp
   :links: R1-R2:1, R2-R3:1, R3-R4:1
   :positions: R1:80,180; R2:260,180; R3:440,180; R4:620,180
   :sessions: R1~R3, R3~R4, R2~R4
   :external: R1: 10.0.0.0/9 100 900; R4: 10.0.0.0/8 100 900
   :delay: 300

   Interactive iBGP simulation of a loop with a more specific prefix (available in the HTML version).

MED oscillation
---------------

A MED oscillation (the *MED-EVIL* system of Griffin and Wilfong, *Analysis of the MED Oscillation Problem in BGP*, ICNP 2002). A and B are route reflectors, C and D
are clients of A, E is a client of B. C learns a route from AS 3, D and E learn routes from AS 4 with MED 1 and 0. Click the three border routers, then
*Deliver everything*: the simulation never converges. A prefers D's route to C's (IGP cost) but E's route beats D's (MED, same neighbouring AS) while C's beats E's (IGP cost):
the preferences are not a ranking, so A and B keep changing their best route.

.. protodemo:: ibgp
   :links: A-B:1, A-C:2, A-D:1, B-E:4
   :positions: A:250,110; B:450,110; C:100,250; D:300,250; E:600,250
   :sessions: A>C, A>D, B>E, A~B
   :external: C: 3 0; D: 4 0 med=1; E: 4 0 med=0
   :delay: 300

   Interactive iBGP simulation of a MED oscillation (available in the HTML version).

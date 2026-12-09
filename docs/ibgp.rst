iBGP: border routers, the IGP and the decision process
======================================================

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

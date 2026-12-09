Distance vector routing
=======================

Click a router to make it send its distance vector to its neighbours.

.. protodemo:: dv

   Interactive simulation of distance vector routing (available in the HTML version).

A smaller network with triggered updates (a router that changes its table sends its new vector at once):

.. protodemo:: dv
   :links: A-B:1, B-C:1, A-C:5, C-D:2
   :auto: 1

   Interactive simulation of distance vector routing (available in the HTML version).

Distance vector routing: link failure and count to infinity
===========================================================

Click a link to change its cost or make it fail, and use *Check connectivity* to see which packets are delivered, lost in a blackhole or caught in a loop. Try this on a chain of three routers: click *Run until nothing changes*, then make the
link B–C fail; B knows at once that C is unreachable, A does not. Click A (it tells B that C costs 2), then B (it tells A that
C costs 3), then A again, and so on: the cost of C keeps growing until it reaches 16, which is infinity.

.. protodemo:: dv
   :links: A-B:1, B-C:1
   :positions: A:150,180; B:350,180; C:550,180

   Interactive simulation of the count to infinity of distance vector routing (available in the HTML version).

Distance vector routing: split horizon and poisoned reverse
===========================================================

The same chain with the *Loop avoidance* option set to split horizon with poisoned reverse. Repeat the experiment (fail B–C, then click A, then B):
B tells A that C is unreachable in the same vector, so the cost of C no longer counts up. Select *split horizon* alone or *none* to compare.
In a triangle with a router behind it (``A-B:1, B-C:1, A-C:1, C-D:1``), failing C–D still makes the three routers count to infinity with every
setting: these techniques only break loops between two routers.

.. protodemo:: dv
   :links: A-B:1, B-C:1
   :positions: A:150,180; B:350,180; C:550,180
   :horizon: poison

   Interactive simulation of split horizon and poisoned reverse (available in the HTML version).

BGP: policies, the decision process and route leaks
===================================================

One router per AS. ``A>B`` means that A is the provider of B, ``A=B`` is a shared-cost link. Click an AS to make it announce its prefix, then read the log:
LOCAL_PREF depends on the relationship (customers, then shared-cost peers, then providers) and comes before the AS path length. Click a link to fail it.

.. protodemo:: bgp
   :delay: 400

   Interactive BGP simulation (available in the HTML version).

A route leak: D is a customer of both A and B and forwards to B the route it learned from A. With the OTC attribute of RFC 9234 (the default) B discards the leaked route;
set ``:rfc9234: none`` to see B prefer it, since it comes from a customer.

.. protodemo:: bgp
   :links: A>D, B>D, A=B, A>X, B>Y
   :positions: A:200,80; B:500,80; D:350,230; X:70,230; Y:630,230
   :leakers: D
   :delay: 400

   Interactive BGP route leak simulation (available in the HTML version).

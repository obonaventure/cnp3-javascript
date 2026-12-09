DNS exercises: errors in the configuration
==========================================

In each exercise the name servers are configured with **one mistake**. Run the simulation, follow the messages
(the log below the tree tells what each server answered, and warns about timeouts and lame servers), find out
what is wrong and why, then fix the configuration in the editor (*Configuration of the name servers*) and run it again.
*Restore the configuration* brings back the faulty version. In all exercises the laptop talks to a resolver without cache;
the tree shows the servers that really exist (a server drawn in a box *no server configured* does not exist).
The solutions are at the end of the page.

Exercise 1: nobody answers
--------------------------

The laptop looks up ``www.example.org``. Which server does not answer, which addresses does the resolver try,
and why does the resolution end with ``SERVFAIL``?

.. protodemo:: dns
   :config-file: dns-exercises/exercise1.conf
   :queries: www.example.org A
   :cache: 0

   Interactive exercise (available in the HTML version).

Exercise 2: slow but working
----------------------------

The resolution succeeds, but one query is lost. What does the delay of the answer depend on? Set *Resolver tries first*
to IPv6 and compare.

.. protodemo:: dns
   :config-file: dns-exercises/exercise2.conf
   :queries: www.example.org A
   :cache: 0

   Interactive exercise (available in the HTML version).

Exercise 3: the servers of example.org cannot be found
-------------------------------------------------------

The ``.org`` servers answer, but the resolution fails. Look at the referral they send and at the extra
queries the resolver sends afterwards.

.. protodemo:: dns
   :config-file: dns-exercises/exercise3.conf
   :queries: www.example.org A
   :cache: 0

   Interactive exercise (available in the HTML version).

Exercise 4: a server that does not know the zone
-------------------------------------------------

The laptop looks up ``www.example.net``. A server answers, but with an error. Which server, what does the error
mean, and who is responsible for the mistake: the ``example.net`` administrator or the ``.net`` registry?

.. protodemo:: dns
   :config-file: dns-exercises/exercise4.conf
   :queries: www.example.net A
   :cache: 0

   Interactive exercise (available in the HTML version).

Exercise 5: the name servers depend on themselves
--------------------------------------------------

Why can the resolver never reach the servers of ``example.org``? How many messages does it send before it gives up,
and which record would solve the problem?

.. protodemo:: dns
   :config-file: dns-exercises/exercise5.conf
   :queries: www.example.org A
   :cache: 0

   Interactive exercise (available in the HTML version).

Exercise 6: the name does not exist
------------------------------------

``www.example.org`` exists (the zone file of ``example.org`` defines it), yet the resolver is told it does not.
Which server says so? Why does this server not send a referral?

.. protodemo:: dns
   :config-file: dns-exercises/exercise6.conf
   :queries: www.example.org A
   :cache: 0

   Interactive exercise (available in the HTML version).

Exercise 7: two answers for one name
-------------------------------------

Run the simulation with the resolver trying IPv4 first, then IPv6 first. Which address does the laptop get?
Which of the two servers of ``example.org`` is wrong, and how could users be affected in practice?

.. protodemo:: dns
   :config-file: dns-exercises/exercise7.conf
   :queries: www.example.org A
   :cache: 0

   Interactive exercise (available in the HTML version).

Exercise 8: mail cannot be delivered
-------------------------------------

A mail server delivers a message to ``user@example.org``. After the ``MX`` query, it looks up the address of each
exchange, in order of preference: add these queries (separated by ``;``). What happens for the exchange with
the lowest preference value, and what does the mail server do next?

.. protodemo:: dns
   :config-file: dns-exercises/exercise8.conf
   :queries: example.org MX
   :cache: 0

   Interactive exercise (available in the HTML version).

Solutions
---------

1. The glue of the two name servers of ``example.org`` in the ``.org`` zone has wrong addresses
   (``192.0.2.35`` instead of ``192.0.2.53``, ``2001:db8:53::22`` instead of ``2001:db8:53::2``). Nothing answers
   at these addresses, the resolver waits for its timeout twice, then gives up. Fix the two glue records.
2. Same mistake on the IPv4 glue only. The resolver tries IPv4 first, waits for the timeout, then tries the IPv6 address
   and succeeds: the answer is delayed by the timeout. With IPv6 first, no query is lost.
3. The ``.org`` zone delegates to ``ns1.exmaple.org`` and ``ns2.exmaple.org`` (typo) and has glue only for the correct
   spelling. The resolver cannot use the glue, tries to resolve the misspelled names, and ``.org`` answers
   ``NXDOMAIN``: no name server address, ``SERVFAIL``.
4. The glue of ``ns.example.net`` in the ``.net`` zone points to ``192.0.2.53``, a server of ``example.org``. It
   answers ``REFUSED`` (lame delegation: not authoritative for ``example.net``). The mistake is in the ``.net`` zone, so
   the registry data (or the request sent to the registry) is wrong.
5. The ``.org`` zone has no glue for ``ns1.example.org`` and ``ns2.example.org``, which are inside the zone they serve.
   To find the address of ``ns1.example.org`` the resolver has to ask ``ns1.example.org``. Add the glue records
   to the ``.org`` zone.
6. The ``.org`` zone has no ``NS`` records for ``example.org``: it does not delegate, so as far as it knows
   ``www.example.org`` does not exist and answers ``NXDOMAIN``.
7. The two servers of ``example.org`` do not have the same data: the one at ``2001:db8:53::2`` has an old
   address (``192.0.2.81``). The answer depends on which server the resolver picks; users get an old address
   for as long as the TTL, and sometimes the new one. Zone transfers between the servers were not done.
8. The ``MX`` record with the best preference (10) names ``mail.exmaple.org`` (typo). The lookup of its address
   returns ``NXDOMAIN``; the mail server then tries the next exchange (preference 20, ``relay.example.net``), which
   is why delivery still works, but slowly and through the backup server.

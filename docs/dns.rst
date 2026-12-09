DNS
===

DNS resolution
--------------

.. protodemo:: dns
   :queries: www.example.org A; www.example.net AAAA; www.example.org A
   :down: 198.41.0.4

   Interactive simulation of a DNS resolution (available in the HTML version).

DNS resolution without resolver
-------------------------------

.. protodemo:: dns
   :resolver: 0
   :cache: 0
   :queries: www.example.org A

   Interactive simulation of a DNS resolution done by the laptop itself (available in the HTML version).

DNS resolution with another configuration
-----------------------------------------

The configuration of all name servers comes from a file, relative to this document.

.. protodemo:: dns
   :config-file: dns-no-glue.conf
   :queries: www.example.net A

   Interactive simulation of a DNS resolution (available in the HTML version).

DNS: a name with many levels
----------------------------

``www.cs.uni.be.eu.example.org`` is six zones below the root, each delegated to its own server (some with
IPv6 addresses only). The configuration is in ``dns-deep.conf``.

.. protodemo:: dns
   :config-file: dns-deep.conf
   :queries: www.cs.uni.be.eu.example.org A; www.cs.uni.be.eu.example.org AAAA; mail.example.org A

   Interactive simulation of a DNS resolution through many delegations (available in the HTML version).

DNS: mail exchangers (MX records)
---------------------------------

A mail server first asks for the ``MX`` records of the domain, then for the addresses of the exchanges.
The backup exchange of ``example.org`` is in another domain, so its address is found through ``.net``.

.. protodemo:: dns
   :queries: example.org MX; mail.example.org A; relay.example.net A

   Interactive simulation of the lookups needed to deliver a mail (available in the HTML version).

.. toctree::
   :maxdepth: 1

   dns-exercises

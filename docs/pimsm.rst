PIM-SM: shared tree via the RP
==============================

PIM-SM (sparse mode, shared tree only). All the traffic goes through the rendez-vous point (the RP, in yellow); the switch to the shortest path tree is not simulated. A receiver joins with an IGMP
report: its router creates (\*,G) and sends a Join towards the RP, hop by hop. A source's first router (the DR) wraps the data in a Register sent to the RP, which forwards it on the shared tree and joins
the source; when the native data arrives, the RP sends a Register-Stop. Click the routers to process the pending items, click a PC to send data, click a link to fail it.

.. protodemo:: pimsm

   Interactive PIM-SM simulation (available in the HTML version).

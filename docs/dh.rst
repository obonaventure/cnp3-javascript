Diffie-Hellman
==============

Without man in the middle
-------------------------

Eve listens to the channel. Alice and Bob obtain the same key; with such a small ``p`` Eve finds it too, by brute force.

.. protodemo:: dh
   :p: 23
   :g: 5
   :alice-secret: 6
   :bob-secret: 15
   :eve: passive
   :message: Hello Bob

   Interactive simulation of a Diffie-Hellman exchange with an eavesdropper (available in the HTML version).


With a man in the middle
------------------------

Same parameters, but Eve replaces the public values by her own: Alice and Bob end with different keys, each shared with Eve.

.. protodemo:: dh
   :p: 23
   :g: 5
   :alice-secret: 6
   :bob-secret: 15
   :eve: mitm
   :eve-secret: 13
   :message: Hello Bob

   Interactive simulation of a Diffie-Hellman exchange with a man in the middle (available in the HTML version).

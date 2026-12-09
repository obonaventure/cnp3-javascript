CRC-16 and the Internet checksum
================================

Click the bits of the received frame to create errors, or use the buttons: some errors are detected by the CRC and not by the
checksum (two words swapped), others the other way round (a multiple of the generator polynomial).

.. protodemo:: checksum
   :message: Hello!
   :poly: ccitt

   Interactive simulation of the detection of transmission errors (available in the HTML version).

The same with the other CRC-16 generator, hexadecimal data and two bits flipped from the start (bit numbers count from the first data bit):

.. protodemo:: checksum
   :message: 48 65 6C 6C 6F 21 00 00
   :format: hex
   :poly: ibm
   :flip: 3, 19

   Interactive simulation of the detection of transmission errors (available in the HTML version).

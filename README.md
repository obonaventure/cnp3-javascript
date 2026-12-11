# Protocol demos

Interactive JavaScript simulations of networking protocols, for web pages and
Sphinx documents. Currently available: the **alternating bit protocol** (ABP), **go-back-n** (GBN),
**selective repeat** (SR), **TCP** (three-way handshake, transfer of a string from
the server, connection release with FIN and FIN+ACK; congestion control and client data
are still to do) and **DNS** (iterative resolution through a tree of name servers with
configurable zones, cache, MX records, a deep-tree example and exercises with errors in the configuration) and **RSA**
(key generation for Alice and Bob with small primes, encryption, signature, and both) and **Diffie-Hellman**
(key agreement with small numbers, a passive eavesdropper that brute-forces it, and a man in the middle) and **error detection** (CRC-16 and the Internet checksum on a frame of bits that
the user can corrupt) and **routing** (basic distance vector on a small network, a router sends its vector when
clicked).

## Contents

| Path | Purpose |
|------|---------|
| `sphinx_protodemo/static/abp.js` | The reliable-transfer and TCP simulations (no dependencies). Single source of truth. |
| `sphinx_protodemo/static/dns.js` | The DNS simulation (no dependencies) |
| `sphinx_protodemo/static/rsa.js` | The RSA simulation (no dependencies) |
| `sphinx_protodemo/static/dh.js` | The Diffie-Hellman simulation (no dependencies) |
| `sphinx_protodemo/static/checksum.js` | The CRC-16 / Internet checksum simulation (no dependencies) |
| `sphinx_protodemo/static/routing.js` | The routing simulations (no dependencies); for now distance vector (`dv`) |
| `sphinx_protodemo/__init__.py` | Sphinx extension: the generic `protodemo` directive |
| `index.html` | Standalone page with the ABP simulation |
| `quiz.html` | Standalone page with the ABP quiz |
| `gbn.html`, `sr.html` | Standalone pages with the go-back-n and selective repeat simulations |
| `tcp.html` | Standalone page with the TCP simulation (handshake, data, release) |
| `dns.html` | Standalone page with the DNS simulation |
| `rsa.html` | Standalone page with the RSA simulation |
| `dh.html` | Standalone page with the Diffie-Hellman simulation |
| `checksum.html` | Standalone page with the CRC-16 / Internet checksum simulation |
| `dv.html` | Standalone page with the distance vector simulation |
| `dh-passive.html`, `dh-mitm.html` | Two Diffie-Hellman examples with the same parameters (p = 23, g = 5, a = 6, b = 15): without man in the middle (Eve only listens) and with a man in the middle; the same pair is in `docs/dh.rst` |
| `dns-simple.html` | Simple DNS example: the laptop resolves one name by itself, no resolver, no cache |
| `gbn-quiz.html`, `sr-quiz.html` | Standalone pages with the go-back-n and selective repeat quizzes |
| `docs/` | Sphinx project demonstrating the extension: `index.rst` is the table of contents, with one page per protocol (`abp.rst`, `gbn.rst`, `sr.rst`, `tcp.rst`, `dns.rst` and `dns-exercises.rst`, `rsa.rst`, `dh.rst`, `checksum.rst`, `distance-vector.rst`, `link-state.rst`, `bgp.rst`, `ibgp.rst`, `frr.rst`, `ibgp-sr.rst`, `vpn.rst`, `evpn.rst`, `mcast.rst`, `ssm.rst`, `pimsm.rst`, `bier.rst`, `bierte.rst`), grouped by topic |
| `docs/dns-exercises.rst` | Eight DNS exercises with a mistake in the configuration, with solutions |
| `docs/dns-exercises/exercise1.conf` … `exercise8.conf` | Server configurations of the exercises (generated) |
| `docs/dns-deep.conf`, `docs/dns-no-glue.conf` | Other DNS configurations: a name with six levels, and a delegation without glue (generated) |
| `docs/make_dns_configs.py` | Generates these configuration files from the default tree in `dns.js` |
| `sphinx_protodemo/static/stp.js`, `stp_clock.js` | The spanning tree simulations: `stp` (no timers, driven by clicks) and `stp-clock` (with a clock); pages `stp.html`, `stp-clock.html` |
| `sphinx_protodemo/static/ls_transient.js` | Transient loops of link state routing (`ls-transient`, uses `routing.js`); page `ls-transient.html` |
| `sphinx_protodemo/static/sr_mpls.js` | Segment routing with MPLS (`sr-mpls`, uses `routing.js` and `frr.js`); page `sr-mpls.html` |
| `sphinx_protodemo/static/srv6.js` | Segment routing over IPv6 (`srv6`, RFC 8402 + RFC 8754, uses `routing.js` and `frr.js`); page `srv6.html` |
| `sphinx_protodemo/static/srv6_vpn.js` | BGP/SRv6 VPN (`srv6-vpn`, RFC 9252: service SIDs End.DT4/End.DX4, H.Encaps / H.Encaps.Red; uses `vpn.js` and `srv6.js`); page `srv6-vpn.html` |
| `sphinx_protodemo/static/srv6_evpn.js` | EVPN over SRv6 (`srv6-evpn`, RFC 9252: End.DT2U / End.DT2M; uses `evpn.js`, `srv6.js`, `srv6_vpn.js`); page `srv6-evpn.html` |
| `sphinx_protodemo/static/srv6_dc.js` | "Big dumb network": fat-tree / multi-plane Clos with static routes and SRv6 uN source routing (`srv6-dc`, standalone: only needs `routing.js`); page `srv6-dc.html` |
| `sphinx_protodemo/static/srv6_usid.js` | SRv6 micro-segments, RFC 9800 NEXT-CSID (`srv6-usid`; needs `routing.js`, `frr.js`, `srv6.js`); page `srv6-usid.html` |
| `tests/` | Simulator tests, run with `jsc` (see Testing) |

## The simulations

### `abp` — simulation

Simulates the transfer of *n* packets over a channel with a fixed one-way delay
and random losses of both data segments and acks, and draws a time-sequence
diagram (time flows downwards, sender on the left, receiver on the right).

Parameters: the message to send (one character per packet; `data-packets` generates
the letters a, b, c, ... instead), one-way delay (ms), data loss probability, ack
loss probability, retransmission timer (default 2 x delay + 20 ms), random seed.
The same seed gives the same run; "New random seed" draws another one.

Protocol model:

* the sender sends one packet at a time, tagged with bit 0 or 1 (`packet number mod 2`)
  and arms a retransmission timer;
* on timeout it retransmits; an ack whose bit differs from the current one is
  ignored (shown faded);
* the receiver delivers a segment only if its bit is the expected one, then
  flips the expected bit; it always acknowledges the bit it received.

The diagram also shows the service interface:

* **sender**: at the time a packet is first sent, a horizontal arrow into the sender
  line labelled `data.request("c")` with the
  character taken from the message; to its left, a rectangle with the characters
  still waiting in the sender's buffer;
* **receiver**: a horizontal arrow out of the receiver line labelled
  `data.indication("c")` (instead of "deliver #n") when a character is delivered
  to the application; when a blue arrow arrives, *expects seq num n*
  is written above the `data.indication` arrow (or above "duplicate, discard"): the
  sequence number the receiver is waiting for at that moment
  (so a duplicate shows `D(0)` arriving at a receiver that expects 1).

Diagram legend: blue = data `D(bit) "c"` (sequence bit and the character carried; GBN/SR show `#packet` instead), green = ack `A(bit)`, dashed with a
red cross = lost, circle on a lifeline = timeout (sender), delivery or
discarded duplicate (receiver). A summary line gives transmissions,
retransmissions, losses and completion time. Timers shorter than the round-trip
time are allowed and show the duplicates they cause.

### `abp-quiz` — predict the duration

Instead of probabilities, the user gives two **lists of packet numbers**, e.g.
`1,7,9` (numbers start at 1): the packets whose first data segment is lost and the
packets whose first ack is lost. "Random losses" fills the lists with random packets.
The user predicts, in ms, the time until the sender receives the ack of the last packet, then clicks *Check*:
the page says whether the answer is right, explains it, and shows the diagram.

Each loss costs exactly one retransmission timer, so

    duration = packets x 2 x delay + (lost data + lost acks) x timer

The timer must be at least 2 x delay (otherwise premature retransmissions make
the answer ill-defined), and packet numbers must be valid and not repeated.

### `gbn` and `sr` — windowed protocols

Same diagram, message and loss model as `abp` (the message is typed in, one
character per packet; `data-packets` generates letters), with a pipelined sender.
Extra parameters:

| Parameter | Meaning |
|-----------|---------|
| sender window (`window`) | maximum number of unacknowledged packets |
| receiver window (`recv-window`, SR only) | number of packets the receiver accepts ahead of the next expected one (GBN's receiver window is always 1) |
| sequence number bits (`bits`) | sequence numbers are carried modulo 2^bits |
| time between segments (`interval`) | ms between two consecutive transmissions by the sender, so that a window is sent as a burst |

Sequence numbers really are taken modulo 2^bits in the simulation. If the
windows are too large for the sequence number space the protocol fails visibly
(a red "WRONG DATA ... accepted" mark, a count in the summary line, and a
warning under the controls) instead of being silently correct. The limits are:

* GBN: sender window + 1 <= 2^bits;
* SR: sender window + max(sender window, receiver window) <= 2^bits (the
  familiar "sum of the windows <= 2^bits" when both windows are equal; when the
  receiver window is smaller, the receiver cannot tell an unexpected new segment
  from an old retransmission whose ack was lost unless twice the sender window fits).

**Go-back-n**: the receiver delivers only the next expected segment and
discards everything else; it acks every segment (and every out-of-order one)
with a *cumulative* ack carrying the number of the last in-order segment.
The sender has one timer, for the oldest unacknowledged segment; on timeout it
goes back and resends the whole window.

**Selective repeat**: acks are *selective* (ack k acknowledges only segment k),
each segment has its own timer and only the timed-out segment is resent. The
receiver buffers out-of-order segments inside its window, delivers in order, and
re-acks old segments (whose ack was lost) so the sender can advance.

The default retransmission timer is 2 x delay + window x interval + 20 ms.

**Service interface and windows.** The diagram uses the same conventions as `abp`
(data arrows carry the character: `D(seq) "c"`; `data.request("c")` and
`data.indication("c")` are horizontal arrows; *expects seq num n* is written above
the indication or the discard note). Left of the sender, going outwards from the
sender line, each time a packet is first sent:

* the **sender window**, a rectangle of cells showing the characters it holds:
  blue = sent, not yet acknowledged; green = acknowledged (SR only, since GBN acks
  are cumulative); grey dashed = in the window, not sent yet; the packet just placed
  has a thick border;
* the `data.request("c")` arrow, pointing at the window;
* the **buffer** of characters the application has not yet handed over.

Right of the receiver: the `data.indication("c")` arrow. When several characters
are delivered at once (SR, after a missing segment arrives) the arrows are drawn
one `interval` apart. When a segment arrives out of order, the **receiver window**
is drawn: SR shows the whole window (green = received and buffered, with its
character; red `?` = missing); GBN, whose receiver window is 1, shows a single red
`?` for the segment it is waiting for. A "WRONG: data.indication" in red marks a
wrong character delivered because the windows are too large for the sequence
numbers. The snapshots are produced by the simulators (`mark.win`, `mark.buf`),
not computed by the drawing code.

### `gbn-quiz` and `sr-quiz` — predict the duration

Same idea as `abp-quiz`, for the windowed protocols: the user sets the packets,
delay, interval, window(s), sequence number bits and timer, and **lists of lost
packets** ("Lost data segments: 1,7,9" — the first transmission of those packets;
"Lost acks: 3,4" — the first ack sent in reaction to those packets; numbers start
at 1). "Random losses" fills the lists with random packets. The page repeats
the scenario: "the first transmission of segment(s) #2, #5 and the first ack
sent in reaction to segment(s) #3". It also states the sender rules (one segment
at most every `interval` ms, first one at t = 0, immediate acks; GBN's single
timer is restarted whenever an ack acknowledges new data; SR's per-segment
timers). The user predicts the time at which the sender receives the ack of the
last packet (exact to 0.5 ms), then the diagram is revealed with the real value
and the number of retransmissions.

Refused configurations: timer below 2 x delay + window x interval, invalid or
repeated packet numbers, and windows too large for the sequence number space.

### `tcp` — connection establishment, data transfer and release

Client on the left, server on the right. After the three-way handshake the server
sends a string to the client (client to server data is not simulated yet), then
closes the connection.

Parameters:

| Parameter | Meaning |
|-----------|---------|
| string sent by the server | the bytes to transfer; empty = handshake only |
| one-way delay, interval | delay (ms); time between two segments sent by the server |
| client / server MSS | the MSS option each end announces: **the largest segment it accepts to receive**. There is no negotiation: the server sends segments of at most the client's MSS (down to 1 byte for simple experiments) |
| client / server window | the window each end advertises (bytes); the server may have at most the client's window unacknowledged. No congestion control |
| segments lost | list of segment numbers, e.g. `1,7` (see below) |
| random loss probabilities | per direction, 0 by default |
| initial retransmission timer, **backoff factor** | the timer is multiplied by the factor after each retransmission (2 = exponential backoff, 1 = constant timer); used for the SYN, the SYN+ACK and the data |
| maximum retransmissions | of the SYN, of the SYN+ACK, of the data and of the FINs (then the connection is aborted / `CLOSED`) |
| fast retransmit | number of duplicate ACKs that trigger a retransmission before the timer expires (0 = off) |
| server closes | 1: the server calls `close()` once all its data is acknowledged (0: no release) |
| client `close()` delay | ms between the client receiving the FIN and its application calling `close()`; **0 = at once, so the ACK of the FIN and the client's FIN are a single FIN+ACK segment** |
| TIME_WAIT duration | ms the server stays in `TIME_WAIT` (2 x MSL) |
| relative / absolute numbers | `tcpdump` default, or `tcpdump -S` |
| seed | initial sequence numbers (and random losses) |

**Labels as printed by tcpdump.**
`Flags [S], seq 2693262067, win 12, options [mss 4], length 0`,
`Flags [S.], seq 11749833, ack 2693262068, win 65535, options [mss 1460], length 0`,
`Flags [.], ack 1, win 12, length 0`, data: `Flags [.], seq 1:5, ack 1, win 65535, length 4`
(the last segment of the string carries `P`). As in tcpdump, the SYN and the SYN+ACK
show absolute numbers, later segments numbers relative to the initial sequence
numbers, and a segment without data has no `seq`. The tcpdump addresses/ports and
timestamps are left out (the lifelines and the time axis carry them).

**Losing segments.** Segments are numbered `#1`, `#2`, ... in order of
transmission over both directions, retransmissions included; the number is drawn
under the start of each arrow. `1,7` loses the 1st and the 7th segment sent. With
the defaults the first SYN is lost and retransmitted after 1000 ms, and the third
data segment is lost: the client buffers the segments that follow, sends duplicate
ACKs, and the server retransmits when its timer expires (or after the third
duplicate ACK if more segments follow).

**Handshake.** `connect()` and `listen()` are arrows into the lifelines, and the
states (`SYN_SENT`, `LISTEN`, `SYN_RCVD`, `ESTABLISHED`, `CLOSED`) are written on
them. The client retransmits the SYN on timeout and gives up after the maximum
number of retransmissions (`connect()` fails). The server answers a SYN with a
SYN+ACK, retransmits it on timeout and returns to `LISTEN` after the maximum; a
duplicate SYN in `SYN_RCVD` triggers an immediate SYN+ACK, in `ESTABLISHED` an ACK.
A client that receives a duplicate SYN+ACK (its third segment was lost)
acknowledges it again.

**Data transfer.** When the server enters `ESTABLISHED` its application calls
`send("...")` (arrow into the server line; hover for the whole string). The sender
is limited by the client's advertised window, uses a single retransmission timer on
the oldest unacknowledged byte (restarted when new data is acknowledged, multiplied
by the backoff factor at each timeout, and reset to its initial value when new data
is acknowledged) and retransmits only that segment. The client acknowledges every
segment cumulatively (`ack` = next byte expected, so out-of-order segments produce
duplicate ACKs), keeps out-of-order bytes inside its window and ignores bytes
outside it; its application reads the bytes as soon as they are in order
(`read("...")`, arrow out of the client line).

**Release.** The server is the active closer. Once its data is acknowledged its
application calls `close()` (the FIN is not piggybacked on the last data segment, to
keep the trace readable): the server sends a FIN, which tcpdump prints `[F.]`
(FIN with ACK; it consumes one sequence number, `seq 18`) and enters `FIN_WAIT_1`.
The client reads end of stream and, depending on the delay of its `close()`:

* delay 0 (default): it sends one **FIN+ACK** (`[F.]`, `seq 1, ack 19`: its own FIN
  and the acknowledgement of the server's FIN) and goes `ESTABLISHED` →
  `LAST_ACK`; the server, in `FIN_WAIT_1`, sees its FIN acknowledged and the
  client's FIN, goes straight to `TIME_WAIT` and sends the last ACK
  (`[.]`, `ack 2`); the client is `CLOSED` when it receives it. Three segments:
  FIN, FIN+ACK, ACK;
* delay > 0: the client acknowledges the FIN at once (`[.]`, `ack 19`, state
  `CLOSE_WAIT`; the server goes to `FIN_WAIT_2`), then its application calls
  `close()` and it sends its FIN (`LAST_ACK`). Four segments.

The server leaves `TIME_WAIT` (`CLOSED`) when its timer expires. Losses are
recovered with the same timer and backoff as before: a lost FIN is retransmitted by
the server, a lost FIN+ACK makes the server retransmit its FIN and the client send
its FIN+ACK again, a lost last ACK makes the client retransmit its FIN+ACK, which the
server (still in `TIME_WAIT`) acknowledges again and restarts its timer. Keep the
`TIME_WAIT` duration larger than the retransmission timer, otherwise the server may
be `CLOSED` when the client retransmits.

**Windows.** Next to the server (right), each time it sends a segment: the sending
window, one cell per byte, with the segment just sent (or retransmitted) in a thick
border: blue = sent and not yet acknowledged, dashed = the client's window allows it
but it is not sent yet, and, after it, the bytes still in the send buffer. Next to
the client (left), each time a data segment arrives, before the data is read: the
receive window: green = byte received, red `?` = hole before bytes that were
received, dashed = nothing yet. Cells show the character (`·` is a space); a caption
gives the window as `first:last+1` sequence numbers (relative or absolute like the
labels). Cells are limited in number and width, so large windows show only the
bytes of the string, with the text hidden when a cell is too small.

The diagram is wider than the others (it scrolls horizontally in narrow pages) and
is scaled so that segments one `interval` apart do not overlap, within a bounded
height; the animation takes at most about 12 s.

### `dns` — DNS resolution (`dns.js`)

A laptop asks a recursive resolver, which resolves the name iteratively: it knows the addresses of two
root servers (root hints), the root servers refer it to the `.org` / `.net` servers, which refer it to the
servers of `example.org` / `example.net`. Name servers are identified by their **IP address** (IPv4 or IPv6).

The page shows the **tree of servers** (one box per zone, one line per delegation) with the numbered queries,
referrals and answers drawn between the resolver and the servers, and a **log** of the messages below it.
Use *Step*, *Play* or *Show all*; clicking a line of the log jumps to that message; clicking a server shows its records.

Each server is configured with a small text (editable under *Configuration of the name servers*):

    server 198.41.0.4 170.247.170.2      # one server per address, same configuration
    zone .
    org.        NS    a.nic.org.
    a.nic.org.  A     192.0.2.1          # glue

Records: `name A|AAAA|NS value` and `name MX preference exchange` (`@` is the zone name; trailing dots are optional). A server answers authoritatively
for names in its zone, answers with a **referral** (NS records plus glue) for names below a delegation, and with
`NXDOMAIN`, an empty answer (NODATA) or `REFUSED` otherwise. Names outside the zone of a block are rejected.
If a referral has no glue, the resolver first resolves the name of the name server (try removing the
glue of `example.net`).

**Resolver behaviour** (what the log and the exercises show):

* It starts at the closest delegation in its cache, otherwise at the root hints (tried in configuration order, or
  shuffled by `seed`, the preferred address family first).
* It follows referrals (the zone must get closer to the name, otherwise "delegation loop") and caches the NS records and the
  glue (`ns-ttl`), and the final A / AAAA / NS / MX answer (`ttl`). Negative answers are not cached.
* A server that does not answer (listed in `down`, or no server configured at that address) costs one `timeout`; one that
  answers `REFUSED` (lame delegation) is skipped at once. The resolver then tries the next address.
* If all servers of a zone fail: `SERVFAIL`, with the reason in the log and in the answer to the laptop. A name server
  whose address can only be found through itself is detected as a circular dependency. Lookups of name servers can be
  nested at most 5 levels.
* Servers do not recurse and do not cache; the laptop sends one query at a time, the gap between queries counts for the TTLs.

In the picture: a zone box with a red outline is "no server configured"; a server drawn with a dashed red outline and
*down* is in the `down` list; the arrow numbers are those of the log. Buttons: *Run*, *Restore the configuration*
(reloads the configuration given to the page, discarding the edits), *Step*, *Play* / *Pause*, *Show all*.
The simulation is deterministic: the same parameters always give the same trace.

| Parameter (`data-` attribute / directive option) | Default | Meaning |
|---|---|---|
| `queries` | `www.example.org A; www.example.net AAAA; www.example.org A` | queries of the laptop, `name [A\|AAAA\|NS\|MX]` separated by `;` |
| `resolver` | 1 | 1 = the laptop asks a recursive resolver; 0 = the laptop does the iterative resolution itself (no resolver, no cache; see `dns-simple.html`) |
| `roots` | `198.41.0.4, 170.247.170.2` | root hints of the resolver |
| `down` | empty | servers that never answer: the resolver waits for its timeout and tries the next address |
| `prefer` | 4 | address family tried first (4 or 6) |
| `seed` | 0 | 0 = servers tried in configuration order, otherwise shuffled with this seed |
| `delay`, `client-delay` | 40, 5 ms | one-way delay resolver ↔ server, laptop ↔ resolver |
| `timeout` | 500 ms | resolver timeout |
| `cache`, `ttl`, `ns-ttl`, `gap` | 1, 300 s, 3600 s, 10 s | resolver cache on/off, TTL of A/AAAA, TTL of NS records and glue, time between two queries |
| `config` | the default tree | server configuration (`data-config`, or `opts.config` when mounting from JavaScript) |

**Configuration in a Sphinx document.** The configuration of all servers can be given to the directive, so one
extension serves many examples with different trees:

    .. protodemo:: dns
       :config-file: dns-no-glue.conf
       :queries: www.example.net A

* `:config-file:` reads a file when the document is built; the path is relative to the document (a leading `/` means
  relative to the source directory). Sphinx rebuilds the page when the file changes. Several examples can share
  one file and differ by their other options (`queries`, `down`, `cache`, `resolver`, ...). `docs/dns-no-glue.conf` is an example.
* `:config:` gives the text inline; continue it on the following lines, indented more than the option name.
* Without either, the default tree is used. The two options cannot be combined.

**MX records.** An `MX` answer carries the addresses the server knows for the exchanges in its *additional* section;
the mail server then asks for the `A`/`AAAA` of each exchange (add these queries). In the default tree the backup exchange
of `example.org` is `relay.example.net`, so its address is found through `.net`.

**Deep trees.** Any number of delegation levels works; the tree gets narrower columns when it is deep.
`docs/dns-deep.conf` delegates `eu.example.org`, `be.eu.example.org`, `uni.be.eu.example.org` and
`cs.uni.be.eu.example.org` to servers of their own (one with an IPv6 address only): `www.cs.uni.be.eu.example.org` takes 7 queries.

**Exercises with errors in the configuration.** `docs/dns-exercises.rst` has eight exercises, each with a configuration with
one mistake that students find by reading the messages and fix in the editor: wrong glue address (both servers, or only one: a timeout),
misspelled name server (no usable address), lame delegation (`REFUSED`), missing glue for a server inside its own zone
(circular dependency, detected by the resolver), missing delegation (`NXDOMAIN`), two servers with different data, and an `MX`
pointing to a misspelled name. The resolver tries the next server after a timeout or a `REFUSED`, and a `SERVFAIL` says why it failed.
The configuration files are generated from the default tree by `docs/make_dns_configs.py` (run it again after changing the default).
The syntax of the configuration is checked (an IP address that is not valid is reported with its line number); the exercises
use mistakes that are valid syntax but wrong for DNS.

The cache is what the sequence of queries shows: the second query for the same name needs no message to any server;
a query for another name of `example.org` skips the root and `.org` servers; with a TTL shorter than the gap the
A record is asked again but the delegation is still cached. The tree of servers, which is the default configuration,
uses addresses of the documentation ranges (`192.0.2.0/24`, `198.51.100.0/24`, `2001:db8::/32`) except for the root servers
(a and b root), which use their real addresses.

### `rsa` — RSA with small numbers (`rsa.js`)

Alice and Bob each generate an RSA key pair from two small primes, every step shown, then Alice sends Bob an encrypted message,
a signed message, or a signed and then encrypted message, one number at a time. "Textbook" RSA on purpose: each character code
is encrypted or signed alone, without padding or hash, so that the arithmetic can be followed by hand.

* **Key generation** (one card per user): primes *p*, *q*; *n* = *p*·*q*; φ(*n*) = (*p*−1)(*q*−1); *e* with gcd(*e*, φ(*n*)) = 1
  (by default the smallest valid value, or chosen); *d* = *e*⁻¹ mod φ(*n*), computed with the extended Euclid algorithm
  (table under *How d is computed*) and checked by *e*·*d* mod φ(*n*) = 1. Public key (*e*, *n*) in green, private key (*d*, *n*) in red.
* **Encrypt** (confidentiality): Alice computes *c* = *m*^*e* mod *n* with **Bob's public** key; Bob computes *c*^*d* mod *n* with his **private** key.
* **Sign** (authenticity): Alice computes *s* = *m*^*d* mod *n* with **her private** key and sends (*m*, *s*); Bob checks *s*^*e* mod *n* = *m* with
  **Alice's public** key, character by character (✓ / ✗).
* **Sign, then encrypt**: both, in that order. The signature must be smaller than Bob's *n*, so Alice's *n* must be smaller than Bob's
  (otherwise an error explains it; the default primes satisfy it). Without a hash or redundancy, Bob only notices tampering because the
  decoded text looks wrong; real systems sign a hash of the message.
* A **diagram** shows the keys of both users and the numbers on the wire (what Eve sees); a **table** gives every operation
  with its numbers (`72^11 mod 899 = …`); a **worked example** shows square-and-multiply for the first number, bit by bit;
  a note shows how Eve factors the small *n* by trial division (and why a 2048-bit *n* resists).
* *Eve changes the first number sent by 1* (`tamper`): encrypted message → that character decrypts to garbage; signed message → verification fails for it.

| Parameter (`data-` attribute / directive option) | Default | Meaning |
|---|---|---|
| `alice`, `bob` | `17, 23`, `29, 31` | the two (distinct) primes of each user, each at most 3000 (all numbers stay exact in JavaScript) |
| `alice-e`, `bob-e` | 0 | public exponent; 0 = smallest valid; an *e* with a common factor with φ(*n*) is reported |
| `mode` | `encrypt` | `encrypt`, `sign` or `both` |
| `format` | `text` | `text` (character codes) or `numbers` (e.g. `65, 66, 67`) |
| `message` | `Hi Bob!` | every number must be smaller than the *n* used (an error says which); character codes need *n* > 127 for ASCII |
| `tamper` | 0 | 1 = Eve changes the first number sent by 1 |

With the defaults: Alice *n* = 391, φ = 352, *e* = 3, *d* = 235; Bob *n* = 899, φ = 840, *e* = 11, *d* = 611.

### `dh` — Diffie-Hellman key exchange (`dh.js`)

Alice and Bob agree on a secret over a channel that Eve can read. Small numbers, so that every value can be checked by hand.
With the defaults (*p* = 23, *g* = 5, *a* = 6, *b* = 15): *A* = 5⁶ mod 23 = 8, *B* = 5¹⁵ mod 23 = 19, and both compute the key 2.

1. **Public parameters**: *p* (checked prime, at most 1,000,000) and *g*; the order of *g* modulo *p* is computed, with a warning
   when *g* is not a generator (primitive root): the key then has fewer possible values. The powers of *g* are listed (first 40).
2. **The exchange**: a diagram (secrets in red, public values in green, keys in amber, what travels on the channel in blue) and a table:
   Alice computes *A* = *g*^*a* mod *p* and sends it, Bob computes *B* = *g*^*b* mod *p*; Alice computes *B*^*a*, Bob *A*^*b*, which are both *g*^*ab*.
   A worked square-and-multiply example shows how the power is computed.
3. **Eve**, chosen with `eve`:
   * `passive` — she knows *p*, *g*, *A*, *B* and finds the discrete logarithm of *A* by trying *g*¹, *g*², … (the first attempts are
     tabulated, the number of multiplications is given). She then computes *B*^*x*, the shared key. If *g* is not a generator
     the *x* she finds can differ from *a* but gives the same key. Not feasible for a 2048-bit *p*.
   * `mitm` — she replaces *A* and *B* by her own *E* = *g*^*e* mod *p* (`eve-secret`). Alice and Bob end with different keys
     (*E*^*a* and *E*^*b*), each shared with Eve, so she can decrypt and re-encrypt everything. The size of *p* does not help:
     the public values must be authenticated (signatures, certificates).
4. **Using the key** (`message`): a toy Caesar cipher whose shift is (key mod 25) + 1; shows Bob reading the message, Eve reading it too
   (passive, small *p*) or relaying it (man in the middle), and what Bob would see if Eve did not re-encrypt.

| Parameter (`data-` attribute / directive option) | Default | Meaning |
|---|---|---|
| `p`, `g` | 23, 5 | prime modulus (≤ 1,000,000) and base (2 … *p*−2) |
| `alice-secret`, `bob-secret` | 6, 15 | the secrets *a* and *b* (2 … *p*−2) |
| `eve` | `passive` | `passive` or `mitm` |
| `eve-secret` | 13 | Eve's secret *e* (used by `mitm`) |
| `message` | `Hello Bob` | text Alice encrypts with the key (empty = none) |

### `checksum` — CRC-16 and Internet checksum (`checksum.js`)

The sender computes a **CRC-16** and an **Internet checksum** (RFC 1071) of the data. The frame is drawn as **bits** in rows of 16 (one row
per 16-bit word, then one row for the CRC, one for the checksum). **Click a bit to flip it**: flipped bits are outlined in red and both receivers
are re-evaluated at once. The data is shared; each scheme has its own trailer, so a flip in the data is seen by both receivers, a flip in
the CRC field only by the CRC receiver, and a flip in the checksum field only by the checksum receiver.

* **CRC-16 receiver**: divides the data followed by the CRC by the generator; the remainder must be 0. Shows the remainder, the CRC
  recomputed from the received data and the one received. Textbook CRC (no initial value, no bit reflection, no final xor, i.e. CRC-16/XMODEM
  for CCITT and CRC-16/BUYPASS for IBM): the variants do not change which errors are detected, only the values. Generators
  `ccitt` = x¹⁶+x¹²+x⁵+1 (0x1021) and `ibm` = x¹⁶+x¹⁵+x²+1 (0x8005). The long division is shown (sender and receiver) in collapsible blocks.
* **Internet checksum receiver**: sums the 16-bit words, checksum included, in one's complement (carries added back); the sum must be 0xFFFF.
  The sender's computation is shown word by word with the carries. An odd number of bytes is padded with a zero byte.
* Each receiver says *no error*, *error DETECTED* or **error NOT detected** (the bits were changed but the check passes), with the reason.
* **Buttons** to build errors: *no error*; *1 random bit*; *n random bits*; a *burst of L bits* (first and last bit wrong, the others at random);
  *swap two words* (the checksum cannot see it, the CRC does); *compensating flips in one column* (a bit 0→1 in a word and 1→0 in the same
  column of another word: the sum is unchanged, the CRC detects both flips); *multiple of the generator* (the flips are the bits of the
  generator polynomial: the CRC cannot see it, the checksum usually does).
* Things to try by hand: any single flip, any two flips (CRC always detects), a burst of 16 flips (CRC detects, checksum detects only up to 15),
  a 0x0000 word replaced by 0xFFFF (invisible to the checksum, since both are zero in one's complement), a flip in a trailer.
* Guarantees stated on the page and checked by the tests: the CRC-16 detects every single-bit and double-bit error in a short frame, every odd
  number of bit errors (both generators contain the factor x + 1), every burst of at most 16 bits, and all but 2⁻¹⁶ of the other errors; the Internet
  checksum detects every single-bit error and every burst shorter than 16 bits in the data, but not swapped words or an equal +x / −x.

| Parameter (`data-` attribute / directive option) | Default | Meaning |
|---|---|---|
| `message` | `Hello!` | the data, at most 24 bytes (an odd length is padded with a zero byte) |
| `format` | `text` | `text` (one byte per character, codes up to 255) or `hex` (e.g. `48 65 6C 6C`) |
| `poly` | `ccitt` | CRC-16 generator: `ccitt` or `ibm` |
| `flip` | none | bits flipped at the start, numbered from 0 over data, then CRC, then checksum, e.g. `3, 19` |

Changing the data or the generator removes the flips.

### `dv` — distance vector routing (`routing.js`)

A network of 5–8 routers is drawn with the cost of every link (default: six routers A–F, eight links). Every router starts with an
**empty routing table**. **Click a router** (or focus it and press Enter): it sends its *distance
vector* (itself at cost 0, followed by the routes of its table) to all its neighbours; this is how a neighbour first learns that the router exists; the **content of the vector is shown on the message** travelling along each link (`A=0 B=2 C=5`, four entries per row) and in the log; the vector travels along the links (animated), then each
neighbour applies the Bellman-Ford rule:

> cost to *d* via the sender = cost of the link to the sender + the cost to *d* advertised by the sender;
> the route is **updated** when it is new or cheaper than the current one, or when the sender is the current next hop
> (news from the next hop always counts); otherwise it is kept.

* **Tables**: one table per router (*to*, *cost*, *via*) listing only the routes learned so far (*empty* at the start; no entry for the router itself).
  Entries changed by the last vector received are highlighted in green.
* **Log**: for every vector received, the vector, and per destination the calculation (`A–B 2 + 3 = 5`), the current route, and the decision
  (new route / better / keep).
* A red **●** on a router means its table changed since it last sent its vector (it has news for its neighbours); initially every router has it (it has never sent anything).
* **Status line**: how many entries are still not the shortest path (checked against Dijkstra), vectors sent and in transit; it turns green when all
  tables hold the shortest paths.
* Buttons: *Every router sends* (all send at the same time); *Run until nothing changes* (synchronous rounds, logged per round, until a
  further round would change nothing); *Reset*.
* A cost of 16 or more is unreachable, as in RIP (links cost 1 … 15).
* `auto` = 1: **triggered updates**, a router whose table changed sends its new vector at once. Not shown in the controls and off by default, so that
  the students decide who sends when; it can only be switched on by the document author (`data-auto="1"`, `:auto: 1`).
* **Click a link** to change its cost (1 to 15) or make it **fail** (cost ∞ = 16): a small editor opens under the picture (*Set cost*, *Fail the link*;
  a failed link is drawn dashed, red, with ∞, and the editor offers *Restore with this cost*). What happens:
  * the two routers at the ends of the link notice at once: each route whose next hop is the other end costs (new − old) more, and becomes
    **unreachable** (cost ∞, shown as ∞ in red) when the link fails; a direct route to the other end is used again when the link is restored or cheaper
    (if the router already knew that neighbour). Both routers get the red **●**: they have news to tell;
  * the other routers know nothing until they receive a vector. An unreachable route is **advertised with cost 16**, and a router whose next hop
    advertises a worse cost (or ∞) always follows it; an unreachable destination is never added as a new route;
  * no vector crosses a failed link: a router sends only to its neighbours over links that are up, and a vector **in transit** on a link that fails is
    lost (logged);
  * the log lists every route that changed (`B: to E 3 → 12 via C`, or *unreachable*).
* There is **no split horizon and no poisoned reverse**, and routers keep **only their best route** (not the vectors of each neighbour), so the protocol
  shows its classic weakness: after B–C fails in a chain A–B–C, if A tells B that C costs 2 before B tells A that C is lost, B believes it and the cost of
  C grows by 2 at each exchange (3, 4, 5, …) until it reaches 16: **count to infinity**. Also, after a route got worse a router cannot switch to
  an alternative until a neighbour advertises it again: click the routers (or *Every router sends*) to repair the tables; this is why real
  protocols send periodic updates. `docs/distance-vector.rst` has the chain as an example.
* **Loop avoidance** (select, option `horizon` / `data-horizon`: `none` (default), `split`, `poison`). With `split`, the vector sent to a neighbour leaves out
  the routes whose next hop is that neighbour; with `poison` those routes are advertised with cost ∞ (16). So a router now sends a **different vector to each
  neighbour**; the log groups neighbours that get the same one. Received poisoned routes are handled by the normal rule (followed if from the next hop, else ignored).
  What the simulator shows (all tested): on the chain A–B–C the count to infinity disappears with both modes; with a triangle plus a router behind it it
  still happens with every mode (they only break two-router loops); **split horizon alone can leave stale loops** (D and E keep routes to a dead destination
  through each other, nothing expires them) that poisoned reverse clears.
* Planned next: periodic updates / route timeout, link state.

| Parameter (`data-` attribute / directive option) | Default | Meaning |
|---|---|---|
| `links` | `A-B:2, A-C:5, B-C:1, B-D:3, C-E:2, D-E:1, D-F:4, E-F:2` | the links `X-Y:cost` (cost optional, default 1); the routers are the names that appear (letters or digits, at most 8) |
| `positions` | the layout of the default network | `A:x,y; B:x,y; …` in a 700 × 360 area; if missing or incomplete the routers are placed on a circle |
| `delay` | 700 | time a vector takes to cross a link (ms); 0 = delivered at once |
| `auto` | 0 | 1 = triggered updates; **no control on the page**, only this attribute / option |

Changing a field resets the simulation (the costs changed by clicking links are lost). The logic (`parseTopology`, `makeSim`, `send`, `deliver`, `setLinkCost`, `round`, `converge`, `shortest`) is separate from the
drawing and exported as `ProtoDemo.routing`, so that it is tested without a browser.

### Standalone use

Open `index.html`, `quiz.html`, `gbn.html`, `sr.html`, `gbn-quiz.html` or
`sr-quiz.html` in a browser. In any page:

```html
<div class="protocol-demo" data-protocol="abp" data-packets="5" data-delay="100"></div>
<script src="sphinx_protodemo/static/abp.js"></script>
```

`data-protocol` is `tcp`, `abp`, `abp-quiz`, `gbn`, `sr`, `gbn-quiz` or `sr-quiz`. Options are `data-packets`,
`data-delay`, `data-timeout`, `data-seed`, plus `data-loss-data`,
`data-loss-ack`, `data-animate="false"` (abp) or `data-lost-data`,
`data-lost-ack` (quizzes, a list such as `"1,7,9"`); `gbn` and `sr` also take `data-interval`,
`data-window` and `data-bits`, and `sr` takes `data-recv-window`. Programmatically:
`ProtoDemo.mount("abp", element, {packets: 5})`.

The content of the `<div>` is replaced when the script runs, so it doubles as a
no-JavaScript fallback.

### Code structure (`abp.js`)

* `simulate(p)` (ABP), `simulateGBN(p)`, `simulateSR(p)` — event-driven simulations producing the list of transmissions
  and marks; losses come from the seeded PRNG, or from `p.dropData` / `p.dropAck`
  (packet numbers whose first data/ack is lost) in quiz mode.
* `drawDiagram(sim, p)` — renders the result as SVG (events, lifelines, window rectangles).
* `animateReveal` — progressive reveal (one one-way delay per 250 ms).
* `simulateTCP(p)` and `tcpdump(seg, p, ackBase, seqBase)` — handshake, data transfer and the
  tcpdump-style labels; segments are created with `net.segment` and arrive as `seg` events.
* `mountProtocol(cfg, el, opts)` — builds controls, runs and draws; `CONFIGS` holds
  the field list, simulator and default timer of `abp`, `gbn` and `sr`.
* `mountQuiz(q, el, opts)` — the quizzes; `QUIZ` holds, per protocol, the fields, the
  scenario text, the explanation and the minimum timer.
* `dns.js` (separate file, no dependency on `abp.js`): `parseConfig(text)` (server blocks → servers by address, errors with line
  numbers), `serverAnswer(srv, qname, qtype)` (authoritative answer, referral with glue, NXDOMAIN, NODATA, REFUSED),
  `simulateDNS(p)` (resolver with cache, timeouts, failover, nested lookups, `inflight` loop detection; returns the messages
  and a chronological log with notes), `layoutTree(sim)` (zones → columns by depth, narrower when deep), `draw` / `drawLog`
  (SVG tree with numbered arrows, log table), `mountDNS`. `ProtoDemo.simulateDNS`, `parseDNSConfig`, `renderDNS`,
  `DNS_DEFAULT_CONFIG` are exported for the tests.
* New protocols register with `ProtoDemo.protocols["name"] = mountFunction`
  and are mounted automatically from `data-protocol`.

## Sphinx extension

Enable it in `conf.py` (the directory containing `sphinx_protodemo` must be on
`sys.path`):

```python
import os, sys
sys.path.insert(0, os.path.abspath(".."))
extensions = ["sphinx_protodemo"]
```

One directive, `protodemo`, serves every simulation. Its argument is the name of
the simulation as registered by the JavaScript (`abp`, `abp-quiz`, `gbn`,
`gbn-quiz`, `sr`, `sr-quiz`, `tcp`, `dns`, `rsa`, `dh`, `checksum`, `dv`), and **every option is passed unchanged to the
simulation** as the `data-<option>` attribute it reads, so the options are exactly
the parameters described in the sections above (all optional):

```rst
.. protodemo:: abp
   :message: hello
   :delay: 100
   :loss-data: 0.2
   :loss-ack: 0.2

   Text shown where JavaScript is not available (PDF, EPUB, ...).

.. protodemo:: abp-quiz
   :packets: 5
   :lost-data: 2,5
   :lost-ack: 3

.. protodemo:: gbn
   :message: abcdefghijkl
   :interval: 20
   :window: 4
   :bits: 3

.. protodemo:: sr
   :window: 4
   :recv-window: 4
   :bits: 3

.. protodemo:: tcp
   :message: Hello, TCP world!
   :client-mss: 4
   :client-window: 12
   :lost-segments: 1,7
   :backoff: 2
   :client-close-delay: 0
```

The options of each simulation are the `data-` attributes listed in its section
(`data-lost-segments` is `:lost-segments:`, and so on); values are not checked by
Sphinx but by the JavaScript, which shows an error under its controls. Lists are
written as in the page, e.g. `1,7,9`. `:animate: false` is understood by the
demos. The directive content is the fallback text.

A **new simulation needs no change to the extension**: register it in the
JavaScript (`ProtoDemo.protocols["name"] = mountFunction`) and write
`.. protodemo:: name`. Names the extension does not know give a warning; list them in
`conf.py` to silence it:

```python
protodemo_protocols = ["abp", "abp-quiz", "gbn", "gbn-quiz", "sr", "sr-quiz", "tcp", "dns", "rsa", "dh", "checksum", "dv", "mydemo"]
```

(The earlier directives `abp-demo`, `abp-quiz`, `gbn-demo`, `gbn-quiz`, `sr-demo`,
`sr-quiz` and `tcp-demo` were replaced by `protodemo`; the options are unchanged.)

* HTML builders: a `protocol-demo` div is emitted and `abp.js`, `dns.js`, `rsa.js`, `dh.js`, `checksum.js` and `routing.js` are copied to
  `_static` and loaded (each file registers its simulations; all are always loaded).
* Multi-line values (such as a DNS configuration) are kept in the attribute; docutils would flatten them, so the extension writes
  the `div` tag itself. Two options are handled by the extension rather than passed as they are: `:config-file: path` is read at
  build time (relative to the document; `/` = source directory; the page is rebuilt when the file changes) and passed as
  `data-config`; `:config:` gives the text inline. They cannot be combined (see the `dns` section).
* EPUB: the div is emitted but the script is **not** loaded (most readers do
  not run JavaScript), so the fallback text is shown.
* LaTeX/PDF, text, man, texinfo: only the directive content (or a default
  sentence) is output.

Build the example: `sphinx-build -b html docs docs/_build/html`.

## Testing

The Sphinx extension is tested with `python tests/test_sphinx_extension.py` (Python of the
virtual environment that has Sphinx): options passed through, unknown names warned,
fallbacks in the text/LaTeX/EPUB builders, no script in EPUB, `dns.js`, `rsa.js`, `dh.js`, `checksum.js` and `routing.js` shipped, `:config-file:` and multi-line `:config:` (newlines and quotes kept in the attribute).

No JavaScript test framework is set up. The simulators are checked outside a browser with
macOS's `jsc` (JavaScriptCore); run from the repository root:

    /System/Library/Frameworks/JavaScriptCore.framework/Versions/A/Helpers/jsc tests/abp_random.js

| Script | Checks |
|--------|--------|
| `tests/test_sphinx_extension.py` | the extension, with the Sphinx of the virtual environment (see below) |
| `tests/abp_random.js` | random losses, ABP |
| `tests/abp_message.js` | ABP: `data.request` / `data.indication` spell the message, sender buffer contents |
| `tests/dns_resolution.js` | DNS: path root → TLD → authoritative, cache and TTLs, IPv6 preference, down servers and timeouts, NXDOMAIN / NODATA, missing glue, MX answers and lookups, configuration errors, the outcome of each of the eight exercises (timeouts, `REFUSED`, circular dependency, ...), the deep tree (7 queries) and the generated configuration files, rendering sanity (no `NaN`/`undefined`, ghost server box, no resolver box) |
| `tests/rsa.js` | RSA: key values worked out by hand, *e*·*d* ≡ 1 and decrypt∘encrypt / verify∘sign = identity for every *m* < *n* over 42 prime pairs, the three modes, tampering, error cases, rendering sanity |
| `tests/dh.js` | Diffie-Hellman: the classic example, both sides agree and Eve's brute force finds the key for 300+ parameter sets, generator detection against the order, man in the middle, Caesar cipher, error cases, rendering |
| `tests/checksum.js` | CRC/checksum: published check values (CRC-16/XMODEM `0x31C3`, CRC-16/BUYPASS `0xFEE8`, RFC 1071 example), long division, and over random frames for both generators: all single flips, double flips, bursts ≤ 16 and odd-weight errors detected by the CRC; bursts ≤ 15 and single flips detected by the checksum; multiples of the generator missed by the CRC; swapped words, compensating flips and 0x0000↔0xFFFF missed by the checksum; trailer flips; presets; rendering |
| `tests/routing.js` | distance vector: topology parsing and errors, the update rule worked out by hand on the default network from empty tables (B's vector [B=0] to A, C and D, then A's and C's vectors, then a better route), per-destination decisions, starting from empty tables, convergence to Dijkstra's costs and loop-free next hops on 200 random graphs, triggered updates, costs ≥ 16 unreachable, disconnected network, link cost changes by hand (B–C 1 → 10), failures and restores (vectors over a failed link dropped, routes ∞ and advertised as 16), the count to infinity sequence on a chain (3, 4, 5 … 16), triggered updates after a failure, 600 random cost changes / failures that reconverge to the shortest paths, split horizon and poisoned reverse (vectors per neighbour, chain fixed, triangle still counts, stale loop with split horizon only, 900 random changes), rendering |
| `tests/dv_ui.html`, `tests/run_dv_ui.sh` | the distance vector **page itself in headless Google Chrome** (macOS, `./tests/run_dv_ui.sh`, prints `RESULT: ok`): real click events on routers and links, the link editor (invalid cost, fail, restore), links drawn dashed with ∞, no delivery across a failed link, reset, run until stable, and a vector lost in transit when its link fails. (The page needs a `requestAnimationFrame` shim in that mode.) |
| `tests/tcp_handshake.js` | TCP handshake: tcpdump labels, backoff factor, forced losses, window/MSS in the labels, giving up |
| `tests/tcp_release.js` | TCP release: FIN / FIN+ACK / ACK labels and states, 4-segment variant, losses of each release segment, random losses |
| `tests/tcp_data.js` | TCP data: string read in order under random losses, segment size = client's MSS, tcpdump data labels, fast retransmit, backoff on the data timer |
| `tests/stp.js`, `tests/stp_clock.js`, `tests/stp_ui.html`, `tests/stp_clock_ui.html` | spanning tree (`stp`, `stp-clock`): core vs. an independent oracle on random networks, and the pages in headless Chrome (`./tests/run_dv_ui.sh stp_ui`) |
| `tests/ls_transient.js`, `tests/ls_transient_ui.html` | `ls-transient`: converged start, flooding without update, loops, explore vs brute force, page in headless Chrome |
| `tests/sr_mpls.js`, `tests/sr_mpls_ui.html` | `sr-mpls`: labels, ECMP, adjacency steering, drops, SRGBs, PHP, random networks; the page in headless Chrome |
| `tests/srv6.js`, `tests/srv6_ui.html` | `srv6`: address plan, SRH (insertion and encapsulation), End/End.X, transit, ECMP, decapsulation, random networks; the page in headless Chrome |
| `tests/srv6_vpn.js`, `tests/srv6_vpn_ui.html` | `srv6-vpn`: service SIDs, encapsulation, reduced SRH, steering, VPN isolation, ECMP; the page in headless Chrome |
| `tests/srv6_evpn.js`, `tests/srv6_evpn_ui.html` | `srv6-evpn`: DT2U/DT2M, flooding by ingress replication, learning, steering, reduced SRH, ECMP, mobility, ageing; the page in headless Chrome |
| `tests/srv6_dc.js`, `tests/srv6_dc_ui.html` | `srv6-dc`: topologies, uSIDs, paths (ECMP sets), uN forwarding, failures, spraying sender, probes, load with spraying vs hashing, planes; the page in headless Chrome |
| `tests/srv6_usid.js`, `tests/srv6_usid_ui.html` | `srv6-usid`: identifiers, encoding into containers, uN/uA shift-and-forward, End at the end of a container, sizes, equivalence with classic SRv6 on 300 random networks; the page in headless Chrome |
| `tests/windowed_message.js` | GBN/SR: same checks, plus the character carried by each segment |
| `tests/abp_forced_losses.js` | ABP duration formula |
| `tests/quiz_scenarios.js` | GBN/SR forced losses |
| `tests/window_limits.js` | GBN/SR window limits |

Results:

* 900 random runs (40 % loss on data and acks, timers of 50, 220 and 400 ms):
  every packet delivered exactly once and in order;
* 5680 forced-loss scenarios: completion time always equals the formula above;
* GBN and SR quiz scenarios (2880 forced-loss runs): always complete, with exactly
  the requested data losses;
* GBN and SR: for every sequence-number size from 1 to 4 bits and every window
  combination (370 configurations, 60 seeds each, 30 % loss), the transfer is
  correct exactly when the window limits above hold; otherwise wrong data is
  delivered.

DNS (`tests/dns_resolution.js`): the resolution path, cache/TTL behaviour, failover and the failure modes of the eight exercises are checked on
the simulation results; run `python3 docs/make_dns_configs.py` first if the default tree changed.

The rendering (SVG, window rectangles, animation, controls, quiz input
parsing, the DNS tree and its layout) is not covered by tests beyond well-formedness and has only been checked by eye in a browser.

## Ideas / not done

* Static SVG diagrams for EPUB/PDF (would need the drawing code ported to Python
  or run through a JS engine at build time).
* Other protocols (HTTP, congestion control for TCP, ...).
* **Routing**: link failure / cost change, count to infinity and its fixes (split horizon, poisoned reverse), link state (flooding + Dijkstra), BGP-style policy.
* **Link state: transient loops** (done: see `ls-transient`; the text below describes the original limitation of `ls` and `ecmp`): the link state simulator (`ls`, `ecmp`) does **not** show transient loops. The databases are only ever synchronised by flooding LSPs and the links never change, so the routing
  tables never disagree in a way that creates a loop (the connectivity check can only find "no route" or, with partial databases, a blackhole). Real link state protocols do have transient loops after a
  topology change, when routers have received the new LSP at different times (one still uses the old topology while its neighbour already uses the new one). We should find a way to **explain them later**: link
  changes in `ls` that trigger new LSPs, a per-link flooding delay so that the order of arrival can be controlled or observed, the connectivity check running while the LSP is still in transit, a replay that shows each
  router's database version and the loop forming and disappearing, and the usual remedies (ordered FIB updates, loop-free convergence, delaying the SPF computation).
* **iBGP: MED oscillation**: the *MED-EVIL* system of the paper (Griffin & Wilfong, ICNP 2002, Figure 3) is reproduced (docs example; `tests/ibgp.js`): `links A-B:1, A-C:2, A-D:1, B-E:4`, `sessions A>C, A>D, B>E, A~B`,
  `external C: 3 0; D: 4 0 med=1; E: 4 0 med=0`. It does not converge for any of the 6 injection orders (the run stops after 3000 messages) and converges when the MEDs are equal. Still to do: a step-by-step explanation in the page of which router changes
  its best route and why, and the remedies. The paper's other examples (MASHED-POTATO, BAKED-POTATO: oscillations without route reflectors, over several ASes) need several routers per AS or a multi-AS model and are not reproduced.
* **RSA / Diffie-Hellman**: padding and a hash for the signature, authenticated Diffie-Hellman (signing the public values, which stops the man in the middle), a third user (Eve) who forges or replays, certificates, elliptic curves.
* **DNS**: an option to extend the default tree (default configuration plus a few changes) instead of supplying a full file;
  CNAME, negative caching, recursion in the servers, DNSSEC; random packet loss with retransmission by the resolver;
  several laptops or resolvers sharing a cache; a diagnostic view (which record is wrong) for the exercises.
* **Protocol variants** (suggested, not started): flags changing one rule of a
  protocol, to compare a variant with the standard version.
  * ABP: receiver does not re-ack duplicates; sender retransmits at once on a wrong
    ack (sorcerer's apprentice); no timer or a timer shorter than the RTT; no
    sequence bit.
  * GBN: ack = next expected instead of last received; one timer per segment;
    timer not restarted on a new ack.
  * SR: receiver does not re-ack old segments; different sender/receiver windows.
  * Impact: same seed on the standard protocol and the variant, side by side, and
    ~500 random seeds compared on completion time, retransmissions, completion and
    correctness of the delivered data.
  * Later, possibly for ABP only: the protocol as an editable table (state, event,
    guard, actions) run by a small interpreter, with a state diagram.

## Link state routing: flooding (`ls`)

Same file (`routing.js`) and same drawing as `dv`; the links are fixed (not clickable) in this first version. Options: `links`, `positions`, `delay` (ms per hop, 0 = instant),
`lifetime` (seconds, default 60). Standalone page: `ls.html`.

* Every router starts with an **empty database**. **Click a router**: it originates a link state packet (LSP): origin, **sequence number** (+1 each time),
  **remaining lifetime** (IS-IS style: it counts **down** from `lifetime` to 0), list of its links `(neighbour:cost)`; it stores it and sends it to its neighbours (animated chip `LSP A / seq 2 life 59 / B:2 C:5`).
* **Flooding rule** on reception: no copy → *new*, higher sequence number → *newer*: install, remaining lifetime = received lifetime − 1 (one second per hop, a simplification so that copies differ; real IS-IS only counts down while the copy is held) and forward to all neighbours
  **except the sender**; same number → *duplicate*, lower → *older*: discarded; an LSP whose remaining lifetime would reach 0 → discarded. The log says which case applied and where the LSP was flooded.
  Duplicates appear wherever the flood meets itself (cycles); they are counted in the status line. With delay > 0 an old copy can arrive after a newer one through a longer path.
* Each router card shows its **database**: origin, seq, lifetime (red below 25 % of the full lifetime), links; green rows = changed by the last LSP received.
* **Let time pass: N s** makes every remaining lifetime shrink; copies reaching 0 are removed from that database (so a router must refresh its LSP by originating a new one).
* **Routing table (Dijkstra)**: under its database each router shows the routing table (to, cost, via) it computes from its database with Dijkstra's algorithm, recomputed
  whenever the database changes; changed rows are green and the log lists the routes that appeared, changed or were lost (`Dijkstra on the database: B new route to C 3 via C, …`).
  A link is used only if the LSPs of **both** ends list it (the two-way check), so a router whose LSP has not arrived is not reachable, and a router without its own LSP in its
  database has an empty table. Each time a router's database changes, the log says that it runs Dijkstra, recalls the **two-way check** and names the links it **ignored** (`C–D (the LSP of D is not in the database)` or `… does not list …`). Equal-cost paths: the smallest first-hop name. When a copy expires, the routes that depended on it disappear.
* Status: routing tables correct (compared with the shortest paths of the real network) or the number of missing / non-shortest routes; databases complete or the number of missing/outdated entries, time, LSPs sent, duplicates discarded.
* Logic (pure functions in `ProtoDemo.routing`): `makeLsSim`, `lsOriginate`, `lsDeliver`, `lsFlood`, `lsAdvance`, `lsStale`, `lsSpf`, `lsUpdateRoutes`, `lsWrongRoutes`. Tests: `jsc tests/linkstate.js` (lifetime 60, 59, 58, 57 along a chain, seq replacement,
  older/duplicate, triangle duplicates, never back to the sender, overtaking, countdown and refresh, 150 random graphs with message bounds; Dijkstra tables: two-way check, ties, expiry, 150 random graphs) and `./tests/run_dv_ui.sh ls_ui` (page in headless Chrome; `dv_ui` is the default).
* Not yet (see also the TODO *Link state: transient loops* in *Ideas / not done*): link changes triggering new LSPs, purging an expired LSP (zero-lifetime LSP flooded) and the LSP checksum, acknowledgements/retransmission, reacting to link changes (new LSP, recomputed tables).

## Link state with ECMP (`ecmp`)

Standalone page `ecmp.html`; code in `routing.js` (shares the link state packets, databases and Dijkstra code of `ls`). Options: `links` (default `A-B:1, A-C:1, A-D:2, B-E:2, C-E:2, D-E:1, E-F:1`:
A reaches E and F through B, C or D at equal cost), `positions`, `flows` (flows sent by one click, default 30).

* Starts **synchronised**: every router originated its LSP (seq 1) and it was flooded, every database is complete (the databases are not drawn; the focus is the routing tables).
* **Dijkstra with ECMP** (`lsSpfAll`): each routing table entry is `to, cost, via` where *via* lists **all** next hops of all shortest paths (the union, over the predecessors on shortest paths,
  of their first hops). The single-path `lsSpf` of `ls` is unchanged.
* **Source / destination**: two selects (or click two routers in turn). The links used by the shortest paths (following the routing tables hop by hop, `ecmpPaths`) are drawn thick blue;
  a table lists the paths with their cost.
* **Send flows**: flow numbers 1, 2, 3, …; each router sends a flow to the next hop number `hash(flow, router) mod k` among its k equal-cost next hops (`ecmpHash`, `ecmpFlowPath`): a flow always follows
  the same path, different flows are spread (about one third each on 3 paths; with two successive ECMP stages the flows use all 2 × 2 paths); the paths table shows the number and percentage of flows per path.
* **Click a link** to change its cost (1–15) or fail it (∞): its two routers originate new LSPs (seq + 1) and flood them at once (`lsSetLinkCost`), every router recomputes. The log gives the number of packets and
  the routing table entries that changed, including changes of the next hops with the same cost (`to E 3 via B, C, D → 3 via C, D`).
* Status: shortest paths check against the real network, number of routes with several next hops, LSPs flooded.
* Tests: `jsc tests/ecmp.js` (diamond, default network, union of next hops, same cost fewer next hops, failures and restore, hashing: stable per flow and balanced over 3 paths, two stages,
  200 random graphs against brute force, 400 random link changes) and `./tests/run_dv_ui.sh ecmp_ui` (page in headless Chrome).
* Not modelled: unequal-cost multipath, weighted splitting, per-packet round robin, link bundles, hash polarisation (each router uses its name as hash seed, which avoids it).

## Connectivity check (`dv` and `ls`)

A **Check connectivity** button in the distance vector and the link state simulators shows what would happen if every router sent a packet to every other router, with the tables as they are at that moment
(`traceRoute`, `connectivity` in `routing.js`; each packet is forwarded hop by hop with the routing tables).

* A **matrix** (rows: source, columns: destination), kept **up to date** while the tables change (it is recomputed after every event; the button hides it again). Cells:
  * green `✓` **delivered**;
  * amber `–` **no route at the source**: the source has no route (or cost ∞), the packet is not even sent;
  * red `✖` **blackhole**: the packet is lost inside the network, either at a router on the way that has no route (typical after a failure: A still believes it reaches C through B, B knows C is gone) or because the next hop is behind a failed link;
  * purple `↻` **loop**: a router is visited twice (the transient loops of the count to infinity); the packet would circulate until its TTL expires.
  Counts of each kind are given under the matrix.
* **Click a cell** to see the path: the links used are drawn in blue, a loop in purple, the router where the packet is lost has a red ring, and a sentence describes it (`A → B: lost at B, which has no route to C`, `the packet goes round A → B → A`).
* Try on `dv`: converge, fail a link (B–C of the chain `A-B:1, B-C:1`) and watch A→C become a blackhole, then click A so that B learns the route back through A: loop. Poisoned reverse (`horizon`) avoids this one.
* Tests: `tests/routing.js` (empty tables, converged, blackhole at B, loop A–B–A after a vector, failed link, non-neighbour), `tests/linkstate.js` (unsynchronised databases), `dv_ui.html` and `ls_ui.html` (cells, path drawing, the rt-drop ring).
* With ECMP the check follows the first next hop only.

## ECMP option in the link state simulator (`ls`)

`ls` now has the option `ecmp` (`data-ecmp="1"` / `:ecmp: 1`, also a select on the page): Dijkstra keeps **all** equal-cost next hops (`lsSpfAll`), the routing tables show them in the *via* column (`B, C, D`) and the log of
the Dijkstra runs names them. Default: one next hop (the smallest name), as before. Use it with `:links: A-B:1, A-C:1, A-D:2, B-E:2, C-E:2, D-E:1, E-F:1`. The separate **`ecmp`** simulator (flows hashed over the paths, link changes) is unchanged.

## BGP (`bgp`)

File `bgp.js` (needs `routing.js` loaded first, for the drawing styles); standalone page `bgp.html`; Sphinx: `.. protodemo:: bgp`. **One router per AS** (an AS is a router; ASes are named like routers, up to 8).

* **Links** (`links`): `A>B` = A is the **provider** of B (B is its customer and pays: drawn as an arrow from the customer to the provider); `A=B` = **shared-cost** link (settlement-free peering, drawn dashed).
  These are the roles of RFC 9234 (Provider, Customer, Peer). Default: `A=B, A>C, B>D, C=D, C>E, D>F, C>G, D>G` (two tier-1 ASes, two regional ASes that peer, stubs, G multihomed).
* **Prefixes** (`prefixes`, optional `A:10.1.0.0/16, …`; default one per AS, `10.<i>.0.0/16`). **Click an AS** to originate its prefix (click again: withdraw); *Every AS announces its prefix*; *Deliver everything (until stable)*
  delivers the messages in flight and what they trigger. **Click a link** to fail or restore the session (routes learned over it are removed, messages in flight on it are lost).
* **Messages**: UPDATE (prefix, AS_PATH, OTC) and WITHDRAW, animated (`delay` ms per hop, 0 = instant, in order). Each AS keeps the received routes per neighbour (Adj-RIB-In), picks one (Loc-RIB) and only sends changes.
  A route whose AS_PATH contains the receiving AS is ineligible (loop). A route is not sent back to the AS it was learned from.
* **Tables** (one per AS): all the candidate routes per prefix, `>` = best; columns prefix, AS_PATH, from (and its role), LOCAL_PREF, OTC; ineligible routes in red with `✗` (hover: reason); green = changed by the last message.
* **Decision process** (`decide`, all the steps; the log lists the steps that eliminated routes, then the decision): locally originated; highest **LOCAL_PREF**; shortest **AS_PATH**; lowest ORIGIN; lowest **MED** (only between routes from the same
  neighbouring AS); eBGP over iBGP; lowest IGP cost to the next hop; lowest **router ID** (here the neighbour's AS name, compared as a number if numeric). With one router per AS and one link per neighbour, ORIGIN, MED, iBGP and IGP cost never
  discriminate (they are in the code and tested on synthetic routes, ready for several routers per AS). LOCAL_PREF comes from the relationship: customers 300, peers 200, providers 100 (`lpcustomer`, `lppeer`, `lpprovider`).
* **Export rules / RFC 9234** (`rfc9234`: `all` (default), `none` or a list of the ASes that implement it): with OTC, *ingress*: a route received from a provider or peer without OTC gets OTC = the neighbour; a route with OTC from a customer is a
  **leak** (ineligible); a route with OTC from a peer whose value is not that peer is a leak. *Egress*: a route with OTC is not sent to providers and peers; when sent to a customer or peer without OTC, OTC = own AS is added.
  Without OTC the usual valley-free filter is used (routes from providers and peers go to customers only): the routes selected are the same (tested).
* **Route leaks** (`leakers`, e.g. `D`): the AS ignores the export rules. Default network of the docs: `A>D, B>D, A=B, A>X, B>Y`, leaker D: with RFC 9234 B discards the route leaked by its customer D (OTC = A received from a customer); with `rfc9234=none`
  B prefers it (customer, LOCAL_PREF 300) and sends X's traffic through D; with only one side implementing OTC, or D not setting it, the leak is not detected.
* **Draw the best routes towards** a prefix: arrows from every AS to its next hop. Status: how many ASes have a route to each announced prefix.
* Tests: `jsc tests/bgp.js` (parsing, each decision step, valley-free export, LOCAL_PREF before AS_PATH, failure and restore, in-flight messages dropped, leaks with/without/partial OTC, 120 random hierarchies: same routes with and without OTC,
  valley-free, loop-free, reachable iff a valley-free path exists, best LOCAL_PREF; 320 random failures/restorations) and `./tests/run_dv_ui.sh bgp_ui` (page in headless Chrome).
* Not yet: several routers per AS (iBGP, IGP cost, MED, router IDs, route reflectors), communities, prepending / local-pref policies per neighbour, MRAI, route flap damping, multiple prefixes with aggregation, Gao-Rexford violations that oscillate (dispute wheels, wedgies), a connectivity check as in `dv`/`ls`.

## iBGP (`ibgp`)

File `ibgp.js` (needs `routing.js` and `bgp.js` loaded first); standalone page `ibgp.html`; Sphinx: `.. protodemo:: ibgp`. The routers of **one AS**.

* **Internal network** (`links`: `R1-R4:2, …`): the IGP links with their costs (1–15, up to 8 routers). Each router has an **IGP routing table** (IS-IS / OSPF: Dijkstra, equal-cost first hops all kept: `via R2, R5`)
  shown in its card; the row of the BGP next hop is marked `← BGP next hop`. **Click a link** to change its cost: the IGP tables are recomputed and every router runs its decision again (**hot potato**).
* **Border routers** (`external`: `R1: 100 900 med=20 lp=100 origin=e; R2: …`): the route (AS path, MED, LOCAL_PREF set by the import policy, ORIGIN) that an external neighbour advertises, drawn as a box next to the router.
  **Click the border router** (or its box) to make it receive that route first (click again: withdraw). *Every border router receives its route* does it for all of them; the order of the clicks matters.
* **iBGP sessions** (`sessions`: `mesh` (default) or `R1~R2` (session) and `R1>R2` (R1 is a **route reflector** and R2 its client)): drawn as **green curved arrows** (arrow towards the client for a reflector; failed session: red dashed).
  **Click an internal link** and use *Fail the link* / *Restore the link*: the IGP tables are recomputed without it, an iBGP session whose two routers can no longer reach each other (IGP partition) goes down by itself and comes back when they reach each other again (not if you had failed it yourself), and every router re-runs its decision (`setLinkUp`; the *paths* panel shows the resulting blackholes or loops). Standalone page with the MED example: `ibgp_med.html`.
  **Route reflection (RFC 4456)**: every router has a *router ID* (`routerids`, default its name; dotted addresses compare numerically) and every route reflector a *cluster ID* (`clusters`, default its router ID; reflectors of the same cluster share it).
  A reflector sets ORIGINATOR_ID (router ID of the router that sent the route into the AS) once and prepends its cluster ID to the CLUSTER_LIST; it does not reflect a route back to the router named by ORIGINATOR_ID; a router discards a route whose ORIGINATOR_ID is its own router ID, and a
  reflector one whose CLUSTER_LIST holds its cluster ID (non-reflectors do not check it). The decision process uses ORIGINATOR_ID instead of the neighbour's router ID, then the shortest CLUSTER_LIST, then the lowest peer address. The cards show both attributes of every candidate.
  **Click a session** to fail or restore it (messages in flight on it are lost). The button **Hide / Show the iBGP sessions** removes the green curves from the drawing (full meshes are cluttered); it only changes the drawing: the sessions stay up and keep carrying the messages, and the choice survives a reset. The UPDATEs travel along the curves. `RR` is written above a route reflector.
* **Rules**: a router advertises **only its best route**. A route learned over iBGP is **not advertised to other iBGP peers** (split horizon) unless the router is a **route reflector** (RFC 4456): a route from a client goes to
  all clients and non-clients, a route from a non-client to the clients only; the reflected route carries ORIGINATOR_ID and CLUSTER_LIST (loop prevention). LOCAL_PREF, MED, AS_PATH are carried unchanged.
  The log gives the reason when a route is not advertised to a peer.
* **next-hop-self** (`nexthopself`: `yes` (default) / `no`): with *yes* a border router sets itself as the next hop; with *no* the next hop stays the external address, which is **not reachable in the IGP**: the other routers mark the route ineligible
  (red row, reason in the tooltip and in the log).
* **Decision process** (`decide` from `bgp.js`): locally originated; LOCAL_PREF; AS_PATH length; ORIGIN; **MED, compared only between routes received from the same neighbouring AS** (RFC 4271; there is no always-compare-med option);
  eBGP over iBGP; lowest **IGP cost to the next hop** (from the IGP table); lowest router ID (the originator, or the peer). Each candidate row shows the step where it **lost** (`lost at`), and the log lists the steps. With full-mesh iBGP and MEDs left
  aside the routers choose what the decision process picks over all the external routes (tested); with MED, a router that prefers another route hides its own from the others, so routers can see different candidate sets.
* **Show the paths to the destination** (button, live): for every router, the path of the packets for the prefix, forwarded **hop by hop** (each router looks up its own BGP best route and sends the packet to the IGP next
  hop towards that route's egress; the first one if the IGP has equal-cost paths). Blue arrows show the next hop of each router; click a row to draw its path. Problems are identified and the routers involved are ringed:
  `✓` leaves the AS where the source chose; `⇄` **deflection** (a router on the way has a different best exit than the previous one, e.g. S chose E1 but M sends the packets to E2: the packets leave elsewhere than intended; ringed orange);
  `✖` **blackhole** (a transit router has no BGP route and drops the packets, e.g. a router in the middle without an iBGP session to the border router; ringed red); `↻` **loop** (routers that send the packets to each other, e.g. X only knows the exit E2 and Y only the exit E1,
  with crossing IGP paths; purple); `–` no route at the source. Tests: `tracePath`/`tracePaths` (the four situations built by hand, 200 random partial meshes).
* **In a Sphinx document** the whole network comes from the options of the directive (any option becomes a `data-` attribute): `:links:` (internal links and IGP costs), `:positions:` (router positions in a 700 × 360 area),
  `:sessions:` (`mesh`, `R1~R2`, `R1>R2`), `:external:` (`R1: 100 900 med=5 lp=100 origin=i; R3: …`), `:nexthopself:` (`yes`/`no`), `:delay:`; the page has editable fields with the same content. The extension test checks that these options reach the page and that
  `routing.js`, `bgp.js`, `ibgp.js` are shipped in this order.
* A status line shows how many routers have a route; each card also says where the traffic is sent (the IGP first hop(s) towards the egress).
* MED oscillation example: see the docs and *Ideas / not done*.
* *Deliver everything (until stable)*: stops after 3000 messages and says that the routing does not converge (MED oscillation is possible with route reflectors; I did not find an example with a random search over small cases, so none is provided).
* Tests: `jsc tests/ibgp.js` (parsing, the IGP table with ECMP, split horizon, route reflection rules, ORIGINATOR_ID / CLUSTER_LIST, hot potato and IGP cost change, MED within one AS only, LOCAL_PREF, AS_PATH, router ID, next-hop-self,
  sessions down/up, in-flight messages, 150 random full meshes) and `./tests/run_dv_ui.sh ibgp_ui` (page in headless Chrome).
* Not yet: several prefixes, MED oscillation example (RFC 3345), confederations, multiple route reflector clusters with cluster IDs different from the router name, add-path, an IGP that fails (only costs change), eBGP between the border routers and their neighbours
  (the external route is simply injected), BGP communities.

* **Several prefixes and longest prefix match**: a route of `:external:` can carry a prefix token (`R1: 10.0.0.0/9 100 900 med=5`), the same border router can announce several prefixes (one item per prefix; without a token the prefix is 10.0.0.0/8 as before). Each prefix runs its own BGP (own tables, own UPDATEs, shown with their prefix) over the SAME links and iBGP sessions, so a link or session failure and a cost change hit all of them (`makeMulti`, `injectM`, `deliverM`, `runM`, `setLinkUpM`, `setSessionM`, `setIgpCostM`: wrappers over the unchanged single-prefix engine, which `vpn`, `evpn` and `ibgp-sr` keep using). Forwarding combines them: every router looks up the destination address and uses the most specific prefix for which it has a route (`lookup`, `forwardingD`, `tracePathD`/`tracePathsD`). With several prefixes the page shows one badge per route (click it to receive or withdraw that route; a click on the router does all its routes), one BGP table per prefix and a *forwarding table* in each router card, a *Send a packet from [router] to the address [...]* box above the network (with suggestions: the first and last host of each prefix; the packet is forwarded hop by hop with an animated **P** chip, and the log gives the path with the prefix used at each router and the result; the address also selects the destination of the paths panel; the text under the routers that showed the exit was removed in favour of this), and the prefix length used at each hop (`R2[/9] → R4[/9]`); deflections and loops (a router that only knows the /8 and a router on the way that knows the /9) are reported as before. See `ibgp_prefixes.html` and the two examples of `docs/ibgp.rst`. Tests: `tests/ibgp.js` (parsing, sorting, the /8 and the /9, withdrawal, shared failures, 150 random networks: the longest-match prefix and the path agree with the single-prefix engine), `tests/ibgp_ui.html`.

## Fast reroute: loop-free alternates (`frr`, RFC 5286)

`.. protodemo:: frr` (standalone page `frr.html`, file `sphinx_protodemo/static/frr.js`, depends on `routing.js`). The network has converged on shortest paths (symmetric costs, **ECMP taken into account**). Options: `:links:`, `:positions:`, `:prefer:` (`node`: node-protecting
alternates first, then ECMP, then lowest cost; `cost`: ECMP, then lowest cost, then node-protecting).

* For a router S, a link S-E and every destination D whose shortest paths from S use E (as one of several next hops with ECMP), S looks for an alternate neighbour N ≠ E. The conditions of RFC 5286 are shown with their numbers for each neighbour:
  loop-free `D(N,D) < D(N,S) + D(S,D)`, node-protecting `D(N,D) < D(N,E) + D(E,D)` (not applicable when D = E), downstream `D(N,D) < D(S,D)`.
* **ECMP**: when D has several equal-cost primary next hops, the other ones are alternates already (always loop-free) and are preferred over the non-ECMP alternates, except that the `node` preference picks a node-protecting non-ECMP alternate when the ECMP ones only protect the link.
* The links are coloured: green (every destination that uses the link is protected), orange (some), red (none); a table gives the coverage of each direction of each link. Click a link for the details, a destination for the neighbours checked and the drawing of the primary path (blue) and the repair path (orange, dashed).
* Tests: `jsc tests/frr.js` (hand-made cases: triangle, ring, ECMP, node protection; 300 random graphs where the inequalities are checked against an explicit search of all the shortest paths, and where the repair paths are followed), `./tests/run_dv_ui.sh frr_ui`.
* **Asymmetric weights**: `A-B:2/5` is a link with cost 2 from A to B and 5 from B to A (`A-B:2` is symmetric); a link fails in both directions. The distances, the shortest paths (and ECMP), the inequalities (`D(N,S)` is the distance from N to S, which differs from `D(S,N)`) and the cost of the alternate path use the cost of the right direction. The graph draws an asymmetric link as two parallel arrows, each with the cost of its direction.
* Simplifications: single failures of one link (no shared risk groups), no broadcast links, only the first next hop is followed when drawing the paths.
* Next: other techniques (not-via, ...). TI-LFA: see the `tilfa` section.

## Fast reroute: remote LFA (`rlfa`, RFC 7490)

`.. protodemo:: rlfa` (standalone page `rlfa.html`, file `sphinx_protodemo/static/rlfa.js`, depends on `routing.js` and `frr.js`). Same network model as `frr` (converged shortest paths, **ECMP**, **asymmetric weights** `A-B:2/5`, all distances directed). Options: `:links:`, `:positions:`, `:extended:` (`no`/`yes`).

* For the protected link S-E: **P-space** of S (routers X with `D(S,X) < cost(S,E) + D(E,X)`: S reaches X by shortest paths that never use the link, ECMP paths included), **Q-space** of E (routers Y with `D(Y,E) < D(Y,S) + cost(S,E)`), **PQ nodes** = P ∩ Q.
  The packets are tunnelled along S's shortest path to a PQ node X, which then forwards them along its shortest path to the destination D; the simulator also checks, for each destination, that X does not send them back through S (`D(X,D) < D(X,S) + D(S,D)`). The cheapest usable PQ node (tunnel cost + `D(X,D)`) is chosen.
* RFC 7490 complements RFC 5286: ECMP and local LFAs (computed by `frr.js`) are kept; a remote LFA is looked for only for the destinations that have none. The coverage table counts ECMP/local and remote alternates separately.
* **Extended P-space** (option): also the P-space of the neighbours N of S (`D(N,X) < D(N,S) + cost(S,E) + D(E,X)`): S sends the packets to N, which tunnels them to X (directed forwarding).
* Page: links coloured by protection (as `frr`); click a link, then a direction (draws the P-space with a blue ring, the Q-space with a purple ring, PQ nodes with both) or a destination (primary path in blue, tunnel in orange dashed, path from the PQ node to D in orange dotted, and a table listing for every router the three inequalities with the numbers).
* Tests: `jsc tests/rlfa.js` (rings of 5 and 6, extended P-space, ECMP and local LFA kept, asymmetric ring; 300 random graphs, half of the links asymmetric, with and without the extended P-space: P and Q agree with an explicit search of all the shortest paths, the tunnel never uses the failed link, X never sends the packets back through S, the choice is the cheapest, the extended P-space never protects less), `./tests/run_dv_ui.sh rlfa_ui`.
* Simplifications: single link failures, the tunnel follows the first ECMP next hop when drawn, no node protection analysis of the remote LFA (RFC 7490 section on node protection), no tunnel encapsulation details (LDP targeted sessions, MPLS labels), the P-space check treats equal-cost paths conservatively (a path that could use the link is excluded).

## Fast reroute: TI-LFA (`tilfa`, RFC 9855)

`.. protodemo:: tilfa` (standalone page `tilfa.html`, file `sphinx_protodemo/static/tilfa.js`, depends on `routing.js` and `frr.js`). Segment Routing, converged IGP, ECMP, **asymmetric weights**. Options: `:links:`, `:positions:`, `:protect:` (`link`: the link S-E fails, `node`: the router E fails), `:msd:` (Maximum SID Depth, default 3).

* The PLR S protects every destination D whose old shortest paths use E. The repair path is the **post-convergence path**: the shortest path from S to D in the network without the failed link (or router and its links); all the post-convergence ECMP paths are tried and the shortest encoding is kept.
* **Encoding** (RFC 9855 sections 3-5; the RFC leaves the optimisation to the implementation, our choice is documented here): the outgoing interface is a neighbour on the path (no segment: section 5.1) or the first hop of a **Node-SID**; a Node-SID(Y) processed at router A is usable only if none of A's *pre-convergence* shortest paths to Y (ECMP splits included)
  transits the failed resource (Y in the P-space of A); otherwise an **Adjacency-SID** forces one link. The list ends at a router of the **Q-space** of D (its old shortest paths to D avoid the failure), the original Node-SID of D takes over. The list is minimal: fewest segments, then fewest Adjacency-SIDs (dynamic programming along the path).
  Section of the RFC shown: 0 segments = 5.1 (neighbour, LFA-like), 1 = 5.2 (PQ node, remote-LFA-like), 2 = 5.3, 3 or more = 5.4 (the RFC's Appendix B uses the same grouping).
* The page shows, for a link, both directions; for a destination the primary path, the post-convergence path, the repair list, the P-space, the extended P-space, the Q-space, a table telling for each router of the path whether its Node-SID is usable from S and whether it reaches D without the failure, the packet's journey, and a **verification** (every ECMP choice avoids the failure and costs exactly the post-convergence cost). Links are green/orange/red according to the destinations repaired within the MSD; a table counts the repairs by number of segments.
* Tests: `jsc tests/tilfa.js` (the default network, triangle, rings of 5 and 6, a bridge, ECMP, asymmetric costs; 250 random graphs with asymmetric links, link and node protection: each repair is forwarded hop by hop with the old FIBs and must avoid the failure and cost the post-convergence cost; 400 **minimality checks** by exhaustive search of all shorter segment lists), `./tests/run_dv_ui.sh tilfa_ui`.
* Not done: SRLG protection, the micro-loop avoidance and local convergence delay (RFC 8333, RFC 9855 section 1), TI-LFA with Flex-Algo (section 8), the packet processing of sections 6 and 7 (a transit Adj-SID, PHP/SRGB details), cascaded failures of Adj-SIDs (section 9: we implicitly use unprotected adjacencies), and the maximum-depth optimisations (only the MSD check).

## iBGP with Segment Routing: a BGP-free core (`ibgp-sr`, RFC 8669)

`.. protodemo:: ibgp-sr` (standalone page `ibgp_sr.html`, file `sphinx_protodemo/static/ibgp_sr.js`, depends on `routing.js`, `bgp.js` and `ibgp.js`, which is **not modified**: the decision process, route reflection, IGP tables and failures are those of `ibgp`).
Options: `:links:`, `:positions:`, `:core:` (the BGP-free routers), `:sessions:` (between the routers that run BGP only; `mesh` means those), `:external:`, `:srgb:` (`R1=16000+8000`, default 16000+8000), `:nodesids:` (`R1=5`, default 1, 2, 3, ...),
`:prefixsid:` (label index of the prefix: `100`, or `E1=100, E2=none, E3=9000`), `:originatorsrgb:` (`yes`/`no`), `:forwarding:` (`sr`/`ip`). Next-hop-self is always on (the BGP next hop is the egress router).

* **BGP-free routers** have no session, no BGP table, never learn the prefix; they only run the IGP and SR. The card shows their SRGB, Node-SID index and the label forwarding table (swap / pop for every Node-SID).
* **BGP Prefix-SID (RFC 8669)**: the egress border router advertises the prefix (labeled unicast, RFC 8277) with a **Label-Index TLV** and optionally an **Originator SRGB TLV** (section 3.2); the label is `SRGB.start + index` with the SRGB of the originator; an index outside the SRGB is *conflicting* (section 4.1): the label is dynamic,
  the attribute is still propagated unchanged (section 5); `none`: no attribute, dynamic label. The NLRI label is the label programmed by the egress (section 5.1). Each router has its own SRGB (a local property), so the label an ingress would derive from the index differs from the NLRI label: the page shows both and checks the Originator SRGB.
* **Forwarding**: the ingress looks up the BGP route (next hop = egress) and pushes `[Node-SID(egress), BGP label]`; the Node-SID label on a link is the SRGB start of the *receiving* router + the index of the egress, so it changes at every hop (swap); the penultimate hop pops it; the egress pops the BGP label and forwards to its external neighbour.
  The path table shows, for the selected router, the stack on each link. With `ip` forwarding (hop by hop BGP lookups) the same network blackholes the traffic at the first BGP-free router.
* Page: the graph (dashed circles: BGP-free routers; click border routers or their boxes; links: cost and failure; sessions: failure), the paths from every BGP router (live), the cards, a log (each UPDATE with its Prefix-SID attribute).
* Tests: `jsc tests/ibgp_sr.js` (parsing, SRGB-dependent labels, conflicting/absent attributes, the label stacks, penultimate hop popping, plain IP blackhole, route reflector, IGP failure and partition, 150 random BGP-free cores), `./tests/run_dv_ui.sh ibgp_sr_ui`.
* What RFC 8669 does **not** say (read in full for this work): it does not discuss BGP-free cores, iBGP next hops or route reflectors with the attribute; the transport through the core is plain SR (RFC 8402) and the combination is ours. Not done: several prefixes (label-index collisions between prefixes), BGP-LS, SR policies / the use of the Originator SRGB to build a stack across different SRGBs beyond the consistency check, malformed attributes (attribute discard, section 6), eBGP boundaries (the attribute is removed at the edge of the SR domain), the animation of the UPDATEs (messages are delivered immediately and logged).

## BGP/MPLS IP VPNs (`vpn`, RFC 4364)

`.. protodemo:: vpn` (standalone page `vpn.html`, file `sphinx_protodemo/static/vpn.js`, depends on `routing.js`, `bgp.js` and `ibgp.js`, which are not modified; `ibgp-sr` is unchanged). Options: `:links:` (the provider IGP links), `:positions:` (provider routers and optionally CEs), `:pe:` (PE routers = the routers with VRFs; the other provider routers are P routers: no BGP),
`:rr:` (route reflectors: provider routers that are not PEs), `:sessions:` (`auto`: mesh of the PEs, or each RR with the PEs as clients; or an explicit list, see `ibgp`), `:srgb:` (SR-MPLS: `16000` or `16000, P2=20000`), `:vrfs:` (`red: rd=65000:1 rt=65000:1; blue: rd=65000:2 import=65000:2+65000:9 export=65000:2`; `rt=` sets both lists; default RT = RD; default RD = 65000:n),
`:sites:` (`CE1: PE1 red 10.1.0.0/24 10.9.0.0/16 as=65001 med=0 lp=100; CE2: ...`: the CE, its PE, its VRF, its prefixes and the attributes of its eBGP routes).
  A CE can be **multihomed**: attachments separated by `|` (`CE1: PE1 red 10.1.0.0/24 | PE2 red2 10.1.0.0/24 med=10`). `parseSites` returns one entry per attachment (`ce` = name, `id` = `CE1@PE1`, `att` = number of attachments; `id` = `ce` when there is a single attachment); `originate`, `vpn.on` and the table rows use the `id`; `trace`/`siteOf` accept an id or a name (the first attachment that is up). Click the CE = all its attachments, click an access link = one. With the **same RD** on both PEs the route reflector reflects only its best route (PE3 has one path; with a worse MED at PE2 the route is not even advertised); with **different RDs** both routes are reflected and PE3 keeps a backup (tests in `tests/vpn.js`, examples in `docs/vpn.rst`).

* **VPN-IPv4 routes**: each (RD, prefix) is an independent BGP route (an instance of the iBGP core: decision process, route reflection, IGP cost, failures), so two customers can use the same prefix: `65000:1:10.1.0.0/24` and `65000:2:10.1.0.0/24`. The route carries the export Route Targets, a VPN label allocated by the egress PE (per VRF) and the next hop = the egress PE.
  Two VRFs with the same RD and the same prefix on different PEs end up in the same NLRI and compete in the decision process (why the RD must differ); on the same PE this is rejected.
* **Route Targets**: a PE (not a route reflector) discards a VPN-IPv4 route when none of its VRFs imports one of its RTs (RFC 4364 4.3.2; the card shows the discarded routes); a route reflector keeps every route. Each VRF then selects among the routes with the same IPv4 prefix whatever their RD (BGP decision process: LOCAL_PREF from the CE, AS path, MED, eBGP over iBGP, IGP cost, router ID).
  Hub-and-spoke, full mesh, extranet (shared services VRF) and multihomed sites all come from the RT configuration; examples in the docs and in `tests/vpn.js`.
* **Forwarding**: the CE sends the packet to its PE; the VRF of the CE is looked up (longest prefix match); the PE pushes the VPN label and the **Node-SID of the egress PE** (Segment Routing, SR-MPLS: label = SRGB start of the receiving router + index of the PE; the same label end to end when the SRGBs are equal, swapped when they differ, popped by the penultimate hop; there is no LDP and no RSVP-TE); the egress PE pops the VPN label, which selects the VRF, and forwards to the CE.
  The reachability table shows for each site the result of a packet to the first address of each prefix (overlapping prefixes go to the right customer; a VRF never reaches another VPN); a cell shows the path and the label stack on every link. P routers have no BGP state at all.
* The graph: provider links (cost, failure), iBGP sessions (failure, can be hidden), CEs coloured by VRF (click: advertise / withdraw). Every change is logged, with the VPN-IPv4 UPDATEs and the PEs that discard them.
* Tests: `jsc tests/vpn.js` (parsing, overlapping prefixes, isolation, RT filtering, labels and stacks, IGP failure, route reflector, hub-and-spoke, extranet, shared RD, multihoming, LOCAL_PREF, longest prefix match, 300 random VPN networks checked against the RT semantics), `./tests/run_dv_ui.sh vpn_ui`.
* Not done: CE-PE routing protocols other than a static eBGP route per CE (no AS_PATH loop handling such as allowas-in), PE-CE links failures, a VRF-specific RD per PE, RT constraint (RFC 4684) for route reflectors, inter-AS options (RFC 4364 section 10), carrier's carrier, per-prefix labels, SR policies / traffic engineering and TI-LFA protection of the transport (see the `tilfa` simulator), Node-SID indexes other than the position of the router, a multi-VRF CE, BGP route refresh, and the animation of the UPDATEs (they are delivered immediately and logged).

## EVPN (`evpn`, RFC 7432)

`.. protodemo:: evpn` (standalone page `evpn.html`, file `sphinx_protodemo/static/evpn.js`; depends on `routing.js`, `bgp.js`, `ibgp.js` and `vpn.js` (it reuses its parsers and its SR Node-SID labels); `vpn.js`, `ibgp.js` and `ibgp_sr.js` are not modified). Same provider network as `vpn`: `:links:`, `:positions:`, `:pe:`, `:rr:`, `:sessions:`, `:srgb:`
(IGP with SR-MPLS Node-SIDs as transport, P routers without BGP, optional route reflectors). New options: `:evis:` (`blue: evi=100 rt=65000:100 pes=PE1+PE2; green: evi=200 import=65000:200 export=65000:200`; `pes=` adds PEs that have the EVI but no host at the start, so that a host can move there) and
`:hosts:` (`H1: PE1 blue 00:11:22:33:44:01 ip=10.0.0.1; ...`: host, PE, EVI, MAC, optional IP; without a MAC the host gets 02:00:00:00:00:<n>).

* **Type 3, Inclusive Multicast Ethernet Tag (RFC 7432 7.3)**: every PE advertises one per EVI at the start: RD (`10.0.0.<PE number>:<EVI>`), Ethernet tag 0, the originating router, the export Route Target and the PMSI Tunnel attribute (ingress replication, with the flood label of the PE for the EVI). The log and the cards show them.
* **Type 2, MAC/IP Advertisement (RFC 7432 7.2)**: when a host sends a frame (button or *Every host sends a frame*), its PE learns the MAC address on the port (data-plane learning, the only learning from frames) and advertises RD, ESI 0, Ethernet tag 0, MAC, the IP (if the host has one), label1 (the EVI label) and the RT. The other PEs learn remote MACs only from these routes.
  Each route is an independent BGP route (an instance of the iBGP core); a PE discards a route that none of its EVIs imports (RT), a route reflector keeps all of them. The same MAC (or the same IP) can be used in two EVIs.
* **MAC mobility (RFC 7432 15)**: *Move to* puts the host on another PE; nothing happens in BGP, the old PE keeps the stale entry and frames for the host are lost. When the host sends a frame the new PE advertises the MAC with sequence number = the highest known + 1; the MAC-VRFs prefer the highest sequence number (then the BGP decision process); the old PE receives the route and withdraws its own. *Age out the MAC* withdraws a route.
* **Forwarding (RFC 7432 8, 9)**: the frame of a host is looked up in the MAC-VRF of its EVI. Local MAC: switched locally. Known remote MAC: one copy with the labels [Node-SID of the egress PE, EVI label] (the penultimate hop pops the Node-SID; the egress PE pops the EVI label, which selects the MAC-VRF). Broadcast or unknown unicast: flooded to the local ports and, by ingress replication, one copy per PE of the Type 3 routes imported by the EVI, with the labels [Node-SID, label of that Type 3 route].
  ARP suppression (RFC 7432 10): the detail of a frame says whether an ARP request for the destination IP would be answered by the PE from the Type 2 MAC/IP routes or flooded.
* The graph, IGP link failure / cost changes, iBGP session failure, hide button and tables as in `vpn`; the reachability table is host to host (✓ unicast, ✓ flood, ✗); a cell shows the labels on every link, and the copies for a flooded frame.
* Tests: `jsc tests/evpn.js` (parsing, Type 3 / Type 2, MAC-VRFs, RT filtering, labels, flooding, ARP suppression, aging, mobility with sequence numbers, IGP and session failures, route reflector, SRGBs, 150 random networks checked against the RT semantics), `./tests/run_dv_ui.sh evpn_ui`.
* Not done: multihoming (Ethernet segments, ESI, Ethernet A-D routes type 1, Ethernet Segment routes type 4, designated forwarder election, aliasing, split horizon labels), type 5 routes (RFC 9136), VLAN-aware bundles and Ethernet tags other than 0, MAC duplicate detection (the move counter), P2MP trees instead of ingress replication, the MAC mobility sticky flag, per-MAC-VRF-and-PE RD choices (RD is automatic), Ethernet interfaces / switches behind the PE (one host per MAC), and the delay of the messages (delivered immediately and logged).

## PIM dense mode: flood and prune (`mcast`, RFC 3973)

`.. protodemo:: mcast` (standalone page `mcast.html`, file `sphinx_protodemo/static/mcast.js`, depends only on `routing.js` for the parser of the links). Options: `:links:` (router-router links with their cost), `:positions:`, `:pcs:` (`pc1: R1, pc2: R3`), `:receivers:` (the PCs that are members of the group, can be changed with the check boxes), `:group:` (224.0.0.0-239.255.255.255).
All the links are **point-to-point**, including the link between a PC and its router (no LAN: no Assert, no Prune Override, no designated router). The unicast routing has converged: its tables are computed (shortest paths, among equal-cost next hops the lowest name is used) and shown under each router.

* **Step by step**: a click on a PC queues a multicast data packet (S = the PC, G = the group) at its router (a **D** bubble on the link); a click on a router processes ONE pending item of its queue (the oldest); *Process everything pending* runs until the queues are empty. Every step is written in the log.
* **RPF check**: a data packet that does not come from the RPF neighbour (the next hop of the unicast route towards S; the source PC for the router it is attached to) is dropped and logged; the router sends a Prune(S,G) to the neighbour (a **P** bubble), as PIM-DM does on a point-to-point link. No state is created.
* **Flood**: a packet from the RPF neighbour creates (S,G) with iif = the incoming interface and oif = all the other interfaces (the links to PCs that are not members are in the state but pruned: "no member"); a copy is queued at every neighbour of the oif list and delivered to the member PCs.
* **Prune**: a router whose oif list is empty sends a Prune(S,G) upstream; the upstream router removes the interface from its oif list and prunes in turn when its list becomes empty (nothing to prune when the iif is the source PC). The state is shown on the graph (an arrow per oif with the colour of the source, ✕ for a pruned interface) and in the tables (iif, oif with the pruned ones struck through, with the reason).
* **Asymmetric costs**: `R1-R2:2/5` is cost 2 from R1 to R2 and 5 from R2 to R1 (the graph draws such a link as two arrows, one per direction, each with the cost of its direction; a symmetric link is a single line). Each router computes its own shortest paths with the costs of its own direction, so the RPF neighbour of a router towards S can differ from the neighbour that the data packets of S naturally come from: the copy of the other neighbour is dropped and pruned, and the tree is made of the reverse shortest paths.
* **Link failure**: a click on a link opens a panel (fail / repair). On a failure the unicast tables are recomputed (a router can become unreachable: no route, so everything from that source is dropped), the packets and Prunes that were waiting on the link are lost, every (S,G) state whose iif is no longer the RPF interface (the link was the iif, or the route towards S moved to another neighbour, or disappeared) is **removed**, the failed interface is removed from the oif lists of the two routers, and a router whose oif list becomes empty prunes upstream. The next packet creates the new state along the new shortest paths; the prunes that were sent on the new paths stay until they expire (no Graft), so use *Expire the prunes* to flood again. On a repair the tables are recomputed, the states whose RPF interface changes are removed and the new neighbour is added to the oif lists.
* **Show the multicast tree of a source**: the button with the source selector (next to *Expire the prunes*) draws only the (S,G) state of the chosen PC, with the edges that are really used (the parent has the child in its oif list and the child has the parent as iif) as thick arrows, and the edges of the *ideal tree* (union of the reverse shortest paths from the source to the routers of the members) that the state does not have yet as dashed lines. A text under the graph lists the edges, the members reached, what is missing and what is still flooding (not in the ideal tree: it will be pruned). The view follows every step, failure and expiry.
* *Expire the prunes* puts the pruned interfaces back (the prune timer), to see the re-flooding. The default network (a triangle and a square, a tie between R4 and R5 for R6) shows drops on non-RPF links, prunes and the final tree R1-R2-R4-R6.
* Tests: `jsc tests/mcast.js` (parsing, unicast tables, the first packet step by step, the pruned tree, expiry, a second source, 300 random networks with asymmetric costs: every member gets exactly one copy of every packet, the second packet is processed exactly by the routers of the union of the reverse shortest paths to the members, and after a random link failure and the expiry of the prunes every member gets exactly one copy again, with no stale iif and no oif over a failed link), `./tests/run_dv_ui.sh mcast_ui`.
* Not done: Graft (a member that joins after a prune: use *Expire the prunes*), real prune timers (hold time, State Refresh), Hello / neighbour discovery, IGMP (membership is a flag), Prune on a multi-access LAN, Assert, several groups, PIM sparse mode (RP, shared tree, SPT switchover), bidirectional PIM and the multicast data of several PCs at once beyond independent (S,G) states.

## PIM-SSM: source trees (`ssm`, RFC 4607 / RFC 7761)

`.. protodemo:: ssm` (standalone page `ssm.html`, file `sphinx_protodemo/static/ssm.js`; depends on `routing.js` and `mcast.js`, which it reuses for the parsers, the unicast tables (asymmetric costs `R1-R2:2/5`, ties to the lowest name) and the RPF; `mcast.js` is unchanged except for one export). Options: `:links:`, `:positions:`, `:pcs:` (`pc1: R1, pc2: R3`; every PC can be a source and a receiver),
`:subscriptions:` (`pc4: pc1 pc2; pc3: pc1`: the receivers and the sources they subscribe to at the start), `:group:` (SSM range 232.0.0.0/8, default 232.1.1.1). All the links are point-to-point.

* **No flooding, no RP**: the tree is built from the receivers. A subscription is an IGMPv3 INCLUDE report (an **I** bubble, the check boxes of the subscription table); *click a router* processes ONE pending item. A report or a **Join**(S,G) creates the (S,G) state if needed (iif = the RPF interface towards S, oif = the interface of the downstream) and, for a new state, sends a Join(S,G) to the RPF neighbour (a **J** bubble); if the state exists the interface is added to the oif list and the Join is not propagated. The Joins stop at the router of the source (iif = the link to the source PC).
* **Data**: a click on a PC sends a data packet (S = the PC) (a **D** bubble). A router with no (S,G) state drops it (nothing asked for this channel: PIM-SSM never floods), a router drops a packet that does not come from its iif (RPF check), otherwise the packet is copied on the oif list.
* **Leave / Prune**: unsubscribing sends an IGMP leave; a router that removes the last interface of an oif list removes the state and sends a **Prune**(S,G) to its RPF neighbour, up to the first router that has another branch.
* **Failures and asymmetric costs**: a click on a link fails or repairs it; the unicast tables are recomputed; the packets and messages in flight on the failed link are lost; the failed interface leaves the oif lists (an empty list removes the state and prunes upstream); for each state whose RPF neighbour changed, the router changes its iif, sends a Join to the new RPF neighbour and a Prune to the old one (if the link to it is up); a router that has no route towards S keeps its state without iif (no data accepted) and joins again when a route comes back. The costs can differ in the two directions (two arrows): each router uses its own route towards S.
* **Show the multicast tree** of a source (button + selector), as in `mcast`: thick arrows for the tree of the states, dashed for what the ideal tree (union of the reverse shortest paths from the source to the routers of its subscribers) has and the state does not have yet, with a text of the differences.
* Tests: `jsc tests/ssm.js` (parsing, the Joins step by step, the second receiver, the branch, the leaves and the Prunes, the RPF check, two sources with the same group, failure, re-homing and repair, partitions, and 250 random networks with 2000 random operations (subscribe, leave, link failure and repair, data): after the queues are empty the states exist exactly on the routers of the ideal trees, the trees are the ideal ones and every subscriber receives exactly one copy of each packet), `./tests/run_dv_ui.sh ssm_ui`.
* Not done: Join/Prune refresh and hold timers (the state never expires, the messages are never lost except on a failed link), Hello and neighbour discovery, IGMP queries and timers, multi-access LANs (Prune override, Assert, designated router), ASM (PIM-SM with an RP, Register, shared tree and SPT switchover), PIM-DM interworking, BIDIR, MSDP.

## BIER: Bit Indexed Explicit Replication (`bier`, RFC 8279)

`.. protodemo:: bier` (standalone page `bier.html`, file `sphinx_protodemo/static/bier.js`, built from `ssm.js`; depends on `routing.js` and `mcast.js` for the parsers, the unicast tables (asymmetric costs `R1-R2:2/5`, ties to the lowest name) and the links). Options: `:links:`, `:positions:`, `:pcs:`, `:members:` (`239.1.1.1: pc2 pc3; 239.1.1.2: pc4`: the groups, at most 4, and the PCs that are members at the start), `:bsl:` (BitString length: 4, 8, 16, 32 or 64, default 8; deliberately shorter than the 64 bits and more of the RFC so that the bits can be drawn), `:bfr-ids:` (`R1:1; R2:2`, default 1, 2, ... in the order of the routers). Point-to-point links only.

* **No state per group**: every router is a BFR with a BFR-id (SI = (id-1) div BSL, bit = (id-1) mod BSL + 1, bit 1 rightmost) and a **BIFT** computed from its unicast table: for each BFR-id the BFR-NBR and the F-BM (the bits of the same SI reached through the same neighbour). The BIFT is shown on every router card.
* **Sending**: a click on a PC sends a native packet (**M** bubble) for the group chosen in the selector. The BFIR (its router) finds the BFERs of the group (the overlay signalling is not simulated: membership is known at once, the check boxes change it) and sends one BIER packet (**B** bubble, BitString written next to it) per SI that has BFERs.
* **Forwarding** (RFC 8279, 6.5): a click on a router processes ONE packet; for each set bit, lowest first: local entry, decapsulate and deliver to the member PCs (not to the source); otherwise copy with BitString AND F-BM to the BFR-NBR and clear the F-BM in the original. A bit with no route is cleared.
* **Failures**: a click on a link fails or repairs it; the BIFTs follow the unicast tables, the packets in flight on the link are lost, there is nothing else to repair.
* **Show the BIER tree** of a source for the selected group: a dry run of the forwarding procedure with the BitString of each copy on its edge, compared with the union of the unicast paths from the BFIR to the BFERs.
* Tests: `jsc tests/bier.js` (parsing, SI and bit arithmetic, BIFTs, a packet step by step, groups, membership changes, two SIs, link failure, partition, and 300 random networks with random BFR-ids and BSLs: every member gets exactly one copy, the others none, the tree is the union of the unicast paths, and the same holds after a random link failure), `./tests/run_dv_ui.sh bier_ui`.
* Not done: advertisement of the BFR-ids and BIFT construction by IS-IS/OSPF/BGP, the overlay (MVPN, IGMP/PIM at the edge), sub-domains, BIER-TE, FRR, encapsulation fields (TTL, entropy, OAM), ECMP (the first equal-cost next hop is used).

## BIER-TE: Tree Engineering (`bierte`, RFC 9262)

`.. protodemo:: bierte` (standalone page `bierte.html`, file `sphinx_protodemo/static/bierte.js`, built from `bier.js`; depends on `routing.js` and `mcast.js`). Options: `:links:`, `:positions:`, `:pcs:`, `:members:` (as in `bier`), `:bsl:` (16, 32, 64 or 128, default 32; one bit per link direction and one per router with PCs are needed: the page says how many if the BitString is too short). Point-to-point links only, one BitString (no SI).

* **A bit is an adjacency**: the controller numbers them 1, 2, 3, ... router by router (the numbers are drawn along the links, one per direction; green and bold when the installed tree uses them). Each router has a **BIFT-TE** with only its own adjacencies: *forward_connected* (the link to a neighbour) and *local_decap* (deliver to the local members). No unicast routing is used to forward.
* **The controller owns the tree**: for each flow (source, group) it computes the tree and installs its BitString in the BFIR: by default the union of the unicast shortest paths (what `bier` does) or an **engineered** tree: *Show the BIER-TE tree*, click a link and *Toggle the link in the tree* (the tree is the spanning tree of the chosen links from the BFIR, pruned of the branches without member). *Controller: recompute the tree* and *Controller: shortest-path tree* reinstall it.
* **Forwarding** (RFC 9262, 4.3.2): a click on a PC sends a native packet (**M**); the BFIR adds the BitString of the flow (installed at the first packet if needed); a click on a router processes ONE packet (**T**, with its bits): one copy per bit that is a bit of one of its adjacencies, the copies carry the BitString with all the bits of that router reset, the other bits are ignored.
* **Nothing is automatic**: a link failure (the IGP changes, the BitString does not) makes the copies that need the link be dropped where the adjacency is down; a member that joins does not get the packets, a member that leaves is just not delivered to, until the controller recomputes; the page says when the installed tree is out of date.
* Tests: `jsc tests/bierte.js` (bit assignment, BIFT-TE, the default tree, engineering and pruning, failures and members, and 300 random networks: the shortest-path tree delivers exactly once, a random engineered tree delivers once to the members it reaches and only routers of the tree process the packet, never more than one copy after a failure), `./tests/run_dv_ui.sh bierte_ui`.
* Not done: forward_routed adjacencies (loose hops), ECMP adjacencies, bit reuse between routers, several sets (SI), sub-domains, FRR for BIER-TE, the controller protocol (instant), multi-access links.

## PIM-SM: shared tree via the RP (`pimsm`, RFC 7761)

`.. protodemo:: pimsm` (standalone page `pimsm.html`, file `sphinx_protodemo/static/pimsm.js`; depends on `routing.js` and `mcast.js`, which it reuses for the parsers, the unicast tables (asymmetric costs `R1-R2:2/5`) and the RPF). Options: `:links:`, `:positions:`, `:pcs:`, `:rp:` (the rendez-vous point, a router, default `R4`), `:receivers:` (PCs that have joined at the start, default `pc4`), `:group:` (ASM range, not 232/8, default 224.1.1.1). Point-to-point links only.

All the traffic goes through the RP; the switch to the shortest path tree is **not** simulated.

* **Shared tree (\*,G)**: a receiver joins with an IGMP report (**I** bubble, check boxes); its router creates (\*,G) (iif = RPF interface towards the RP, oif = the receiver) and sends a **Join**(\*,G) (**J**) to its RPF neighbour towards the RP, hop by hop; a router that already has the state just adds the oif. The RP has iif "RP".
* **Register**: a click on a PC sends data (**D**) to its router, the DR. The DR creates (S,G) (iif = the source), encapsulates the data in a **Register** (**R**) unicast to the RP, forwarded router by router with the unicast tables (no state on the way). The RP decapsulates and forwards on the shared tree, then sends a Join(S,G) towards the source: the routers create (S,G) with the oif towards the RP. Once the DR has the oif it also sends the data natively (during the transition a receiver can get a packet twice, as in real PIM).
* **Register-Stop**: when the native data reaches the RP it sends a **Register-Stop** (**S**, unicast) to the DR, which stops encapsulating; the data then flows natively source → RP, then on the shared tree. An RP with no receiver answers a Register with an immediate Register-Stop and does not join the source. The Register-Stop timer is replaced by the button *Expire the Register-Stops* (the DRs register again).
* **Leave**: unsubscribing sends an IGMP leave; an empty oif list removes the state and sends a Prune(\*,G) upstream, up to the first router with another branch.
* **Failures and asymmetric costs**: as in `ssm` (click a link; in-flight messages on it are lost; the failed interface leaves the oif lists; a router whose RPF neighbour changes joins the new one and prunes the old one; a router with no route keeps its state without iif). Asymmetric links are drawn as two arrows.
* **Show the tree** (button + selector): the shared tree from the RP, or the native path of one source (DR → RP), as thick arrows, with the ideal tree dashed where the state does not have it yet. Shared tree arrows are grey, the source paths use the colour of the source.
* Tests: `jsc tests/pimsm.js` (parsing, the shared tree and the Register step by step, the transition and the Register-Stop, second receiver, leave, no receiver, source at the RP, RPF check, asymmetric costs, link failures, and 250 random networks with 8 random operations: after quiescence the shared tree is the ideal one and every member gets exactly one copy of each packet), `./tests/run_dv_ui.sh pimsm_ui`.
* Not done: the switch to the SPT ((S,G) at the last-hop routers, (S,G,rpt) prunes), Join/Prune refresh and hold timers, Null-Register and the Register-Stop timer, Hello, IGMP timers, multi-access LANs (Assert, Prune override, DR election), several RPs and bootstrap (static RP only), BIDIR, SSM (see `ssm`).

## Static routing, longest prefix match and traceroute (`static-routing`)

`.. protodemo:: static-routing` (standalone page `static-routing.html` with IPv4, IPv6 and a quiz; file `sphinx_protodemo/static/static_routing.js`; depends on `routing.js` only for `parseTopology` and the CSS). Static routing tables with prefixes of different lengths: the students must read the tables to predict the path. Options:

* `:family:` `ipv4` (default) or `ipv6`; `:links:` (`R1-R2, R1-R3, …`, at most 8 routers; no costs: the routing is static), `:positions:`;
* `:lans:` (`R1: 10.1.0.0/24; R3: 10.1.64.0/18`: one prefix per router, the router has the first address + 1), `:hosts:` (`A: R1 10.1.0.10; B: R3 10.1.64.20`: name, router, address inside its LAN);
* `:routes:` (`R1: 10.1.64.0/18 via R3, 10.2.0.0/16 via R2, default via R3; R2: …`: the next hop is a neighbouring router (its address on the link is used) or the address of a neighbour; `discard` drops the packets silently; `default` = `0.0.0.0/0` or `::/0`; the sections are separated by `;` or a new line). The prefixes are checked (host bits must be 0, no duplicates, no route equal to a connected network, the next hop must be directly connected);
* `:mode:` `explore` (default) or `quiz`; `:questions:` (quiz only: `A > 10.2.64.1; B > 8.8.8.8`, random questions if absent) and `:seed:`.

When `:links:` is not given, the default network of the docs is used (six routers; IPv4 and IPv6 tables with the same structure): /16 aggregates with more specific /17 and /18 exceptions, a /32 host route, default routes, a discard default route at R5, and an address (`10.2.64.1`, `2001:db8:2:4000::1`) that makes an aggregate route and a default route loop between R4 and R5.
The addresses of the links are generated: IPv4 `172.16.k.0/30` (the first router of the link has `.1`), IPv6 `2001:db8:ffff:k::/64` (`::1`); the tables show the connected networks (C) and the static routes (S), sorted by address as `ip route` does (not by prefix length).

* **Send a packet / Next step**: the packet goes through the routers hop by hop; the log gives, for each router, the entries that match (yellow in the table), the longest prefix (green), the next hop, and the TTL; the TTL is decremented by each router and a packet that arrives with TTL 1 at a router that must forward it is dropped (so a path through n routers needs TTL > n). Outcomes: delivered to a host or to a router address, no route, discard route, no host with this address on the last network (the neighbour discovery fails), TTL expired (a loop).
* **Traceroute** (graphical, hop by hop): probes with TTL = 1, 2, 3 … (one probe per TTL, up to the maximum TTL). *Next step* shows the probe going through the routers (blue arrows), the router where the TTL expires answering with an ICMP time exceeded from the address of the interface on which the probe arrived, and the answer going back (green arrows) with the routing tables of the routers (it can use another path than the probe, or be lost: a star). *Finish this probe* and *Run to the end* skip steps. The destination answers: the traceroute stops; a router without route answers destination unreachable (`!N`; `!H` if no host has the address on the last network); a discard route is silent (stars; the simulation stops after three timeouts in a row, a real traceroute goes on up to 30 hops); a loop shows the same routers again and again.
* **Quiz mode**: a question gives a host and a destination address (TTL 64); the student clicks the routers visited, in order, chooses the outcome (delivered, no route, discard, no host, loop) and presses *Check*; the real path and the lookup of each router are shown, with a score. For a loop the path stops at the first router visited twice. The random questions include deliveries, loops and discards (deterministic for a seed).
* Tests: `jsc tests/static_routing.js` (IPv4 and IPv6 address parsing and formatting with round trips, the configuration errors, the longest prefix match, the 20 host pairs of the default network in IPv4 and IPv6, the loop, discard, TTL, traceroute with asymmetric answers, lost answers, the questions, and 120 random networks whose lookups are compared with a brute-force longest prefix match), `./tests/run_dv_ui.sh static_routing_ui`.
* Not done: equal-cost routes and several routes with the same prefix, metrics and administrative distance, recursive next hops, ICMP rate limits, fragmentation and MTU, ARP/neighbour discovery details, source-based or policy routing, traceroute with 3 probes per TTL.

## Segment routing with MPLS (`sr-mpls`, RFC 8402 + RFC 8660)

`.. protodemo:: sr-mpls` (standalone page `sr-mpls.html`, file `sphinx_protodemo/static/sr_mpls.js`, docs page `docs/sr-mpls.rst`; **needs `routing.js` and `frr.js`** first: `frr.js` gives `parseNet` (asymmetric costs `A-B:1/5`), `spfAll` (ECMP shortest-path trees) and the drawing). Known unicast routing tables (the IGP has converged), **ECMP everywhere**. First version: **Node-SIDs and Adjacency-SIDs**; anycast SIDs are the next extension (the SID table is an index -> router map, to become index -> set of routers).

* Configuration: each router has an **SRGB** (`srgb: E=17000+1000`, default 16000+8000) and a Node-SID **index** (`sids`, default 1, 2, … alphabetical); the Node-SID label of X as seen by R is `SRGB(R).start + index(X)`. Each adjacency gets an **Adjacency-SID** (local label `adjbase + k`, default 24000, k = rank of the neighbour at that router; they must be outside every SRGB). Checks: indices must fit in every SRGB, no duplicate index, no overlap with the adjacency labels.
* **Forwarding** (`forward`, following RFC 8660 section 2.1): the ingress pushes one label per segment; the label of segment k is the one expected by the router that processes it (the endpoint of segment k-1; for k = 0 the first hop). Top label at R: Node-SID of R -> **NEXT** (pop, process the next label); Node-SID of X -> ECMP over the shortest-path next hops of R towards X, one packet copy per next hop (equal split: each branch carries its share of the flows): **PHP** (default, `php: no` to turn it off): the router whose next hop is X pops, otherwise **swap** to `SRGB(next hop).start + index`; Adjacency-SID of R -> pop and send on the adjacency; anything else (a label that is no SID of R, e.g. the Adjacency-SID of another router) -> **dropped**, with the reason. An empty stack: delivered.
* Page: click a router (or the select) = ingress; the **segment list** is built with buttons (Node-SIDs, labelled with the label that will be pushed; the Adjacency-SIDs offered are those of the router that will process the next segment) or typed (`C C>F`); the network shows every path with the labels on the wire (chips); for each path a table (router, labels received, operation, labels sent, next hop) with the ECMP choices, the cost and the share of the flows; comparison with the IGP distance (a list can steer the packet off the shortest path); tables of the SIDs and the label table of each router (the labels used are highlighted).
* Default network: a 2×3 grid `A-B:1, B-C:1, D-E:1, E-F:1, A-D:1, B-E:1, C-F:1` (A → F has three equal-cost paths).
* Not simulated yet: anycast SIDs, prefix SIDs of external prefixes, binding SIDs, SRLB, the NP-flag and explicit null, failures and TI-LFA (see `tilfa`), TTL, entropy labels, flow hashing (every ECMP branch is shown instead).
* Tests: `jsc tests/sr_mpls.js` (configuration errors, label tables, ECMP and the probabilities, adjacency steering, a longer-than-shortest path, drops, different SRGBs with the swap, no PHP, asymmetric costs, and 120 random networks with random SRGBs, PHP or not, node and adjacency segments: every branch is delivered at the endpoint with the sum of the IGP costs and the number of branches equals the number of ECMP paths counted independently) and `./tests/run_dv_ui.sh sr_mpls_ui`. Extension test: 18 demos.

## Segment routing over IPv6 (`srv6`, RFC 8402 + RFC 8754)

`.. protodemo:: srv6` (standalone page `srv6.html`, file `sphinx_protodemo/static/srv6.js`, docs page `docs/srv6.rst`; **needs `routing.js` and `frr.js`** first). Derived from `sr-mpls`.

* Address plan: locator `fc00:0:N::/48`, End SID `fc00:0:N::1`, End.X SIDs `fc00:0:N::fK` (K = index of the neighbour in alphabetical order), router address `2001:db8:N::1`; N = node number (`sids`, default 1, 2, ... alphabetical).
* `buildPacket`: SRH with the segments in reverse order, SL = index of the active segment, DA = active segment; `mode: insert` (Segment List[0] = the destination) or `encap` (outer header + SRH, inner packet). `overhead` = 8 + 16 per segment (+ 40 when encapsulated).
* `forward` (RFC 8754 4.3): DA not local = transit (SRH ignored, FIB, ECMP followed, hop limit -1); local End/End.X with SL > 0 = SL--, DA := Segment List[SL] (End: FIB, End.X: the adjacency); SL = 0 = delivery or decapsulation. Any SID can follow any other.
* Page: click a router = source, select the destination, build the segment list with buttons or by typing (`C C>F`); each link shows `DA ... SL=n`; the table shows the packet (DA, SRH, active segment) at each hop; SID and FIB tables.
* Not simulated: HMAC/TLVs, PSP/USP, End.DT/DX, reduced SRH, SR domain filtering, ICMPv6, failures, TI-LFA.
* Tests: `jsc tests/srv6.js`; UI: `./tests/run_dv_ui.sh srv6_ui`.

## BGP/SRv6 VPN (`srv6-vpn`, RFC 9252 + RFC 8986)

`.. protodemo:: srv6-vpn` (page `srv6-vpn.html`, file `sphinx_protodemo/static/srv6_vpn.js`, docs `docs/srv6-vpn.rst`; **needs** `routing.js`, `bgp.js`, `ibgp.js`, `frr.js`, `vpn.js`, `srv6.js`). `vpn.js` exports `originAt`, `svgOf`, `cePositions`, `injectCss`, `FIELDS` for it.

* Control plane = `vpn.js` (all CEs advertise at start; click a CE to withdraw). The egress PE advertises a **service SID**: End.DT4 `fc00:0:N::dK` (per VRF) or End.DX4 `fc00:0:N::eJ` (per CE).
* `send(d, ce, addr)`: VRF lookup at the ingress PE, **H.Encaps** (SRH with all the segments) or **H.Encaps.Red** (first segment only in the DA), one segment = no SRH; transit routers ignore the SRH, End/End.X as in `srv6`, End.DT4 = decapsulate + VRF lookup, End.DX4 = decapsulate + send to the CE. ECMP branches are all followed.
* **IPv6 customers**: `vpn.js` accepts IPv4 and IPv6 prefixes in `sites` (`parseAddr`, `fmtAddr`, `validAddr`, `family`, `addrCmp`; `inPrefix`/`sampleAddr` work for both); the SIDs are End.DT6 `fc00:0:N::ddK` / End.DX6 `fc00:0:N::eeJ`, the inner packet is IPv6 (next header 41, hop limit). Standalone page `srv6-vpn6.html`.
* `steer: PE3=P1>P3 P3` adds End/End.X segments before the service SID for the traffic towards PE3.
* Tests: `jsc tests/srv6_vpn.js`; UI: `./tests/run_dv_ui.sh srv6_vpn_ui`.

## EVPN over SRv6 (`srv6-evpn`, RFC 9252 + RFC 8986)

`.. protodemo:: srv6-evpn` (page `srv6-evpn.html`, file `sphinx_protodemo/static/srv6_evpn.js`, docs `docs/srv6-evpn.rst`; **needs** `routing.js`, `bgp.js`, `ibgp.js`, `frr.js`, `vpn.js`, `evpn.js`, `srv6.js`, `srv6_vpn.js`). `evpn.js` exports `svgOf`, `hostPositions`, `injectCss`, `FIELDS` for it.

* Control plane = `evpn.js` (Type 3 at start, Type 2 when a host sends a frame, `learn`, `ageOut`, `moveHost`). Service SIDs: **End.DT2U** `fc00:0:N::cK` (Type 2) and **End.DT2M** `fc00:0:N::bK` (Type 3), K = index of the EVI.
* `send(d, host, dstMac)`: known unicast = one encapsulated copy (H.Encaps / H.Encaps.Red, one segment = no SRH) to the egress PE of the Type 2 route; otherwise flooded: local ports + one copy per PE of the Type 3 routes. DT2U = bridge table lookup, DT2M = flood on the local ports. `walk` follows every ECMP branch.
* Page: source host (click it), destination MAC, "Send a frame" (the PE learns the MAC), "Every host sends a frame", "Age out"; table of all host pairs; SIDs and bridge tables.
* Tests: `jsc tests/srv6_evpn.js`; UI: `./tests/run_dv_ui.sh srv6_evpn_ui`.

## A big dumb network (`srv6-dc`, SRv6 uN source routing in a fat-tree)

`.. protodemo:: srv6-dc` (page `srv6-dc.html`, file `sphinx_protodemo/static/srv6_dc.js`, docs `docs/srv6-dc.rst`; needs only `routing.js` for the page styles). Based on "Resilient AI Supercomputer Networking using MRC and SRv6" (Handley et al.) and the talk "Big dumb networks" (IRTF Open, IETF 127); only the use of SRv6 is simulated.

* Topologies (`build`): fat-tree `kind: fattree` with `k` = 2, 4, 6 (edge/aggregation/core, hosts below the edges) or two-tier Clos `kind: clos` (`leaves`, `spines`, `hosts`, `planes` 1-2, one NIC port per plane). Switch uSIDs: 0x01xx tier 0, 0x02xx tier 1, 0x03xx tier 2.
* Address = 32-bit block `fcbb:bb00` + six 16-bit uSIDs (switches of the path, then the downlink number of the destination NIC). `paths(net, src, dst)`: **all the shortest paths** (the ECMP set, one SRv6 address per path = one EV): (k/2)² between pods, k/2 in a pod, 1 under an edge switch; one set per plane.
* `forward`: uN shift-and-forward. The switch checks that the first 48 bits are its locator + uSID, shifts left by 16 bits, decrements the hop limit and looks the new first 48 bits up in its **static table (one entry per port, never changed)**. A failed link is not known: the packet is lost. A DA that does not name the switch, or a uSID of a non-neighbour: dropped.
* `makeSender` / `sendPackets` / `probe`: a minimal MRC-like sender: active EV set + backup list + bad list; a lost packet retires its EV, takes a backup EV and is sent again; two successful probes bring a path back.
* `load`: permutation traffic with `spray` (every flow round robin over all its paths) or `hash` (one path per flow): max / average load of the fabric links.
* Page: click two hosts, a path of the table (trace of a packet with the address at each hop), a switch (its static table), a link (fail / repair); buttons: all the paths, send 100 packets, probe, load experiments (links coloured and labelled by load).
* Tests: `jsc tests/srv6_dc.js`; UI: `./tests/run_dv_ui.sh srv6_dc_ui`.

## SRv6 micro-segments (`srv6-usid`, RFC 9800 NEXT-CSID)

`.. protodemo:: srv6-usid` (page `srv6-usid.html`, file `sphinx_protodemo/static/srv6_usid.js`, docs `docs/srv6-usid.rst`; loads after `srv6.js`, whose network, segment syntax and shortest paths it reuses).

* Block `fcbb:bb00::/32`, 16-bit uSIDs, a 128-bit container = the block + six uSIDs. uN uSID = node number (the IGP advertises the /48 locator block + uN); uA uSID = `0xe000 + 16 n + k` (local to its router, not advertised).
* `encode`: End X -> uN X; End.X X>Y -> uN X, uA X>Y (a uN is not repeated after its own uN or a uA that leads to it); containers of 6 uSIDs. `buildPacket`: encapsulation (DA = container 1, reduced SRH with the other containers, no SRH for one container) or insertion (SRH = [destination, other containers]).
* `forward`: uN / uA: if the next uSID is not 0, shift left by 16 bits, hop limit - 1, then FIB lookup (uN) or adjacency (uA); if it is 0, End / End.X of RFC 8986 (SL--, DA := next container; SL = 0: decapsulation or delivery). Transit routers forward by the /48 locator. ECMP followed with probabilities, as in `srv6`.
* `sizes`: header bytes with uSIDs against classic SRv6. Test: the same paths, costs and status as `srv6.forward` for 300 random networks and lists (up to 9 segments), both modes.
* Tests: `jsc tests/srv6_usid.js`; UI: `./tests/run_dv_ui.sh srv6_usid_ui`. Not simulated: REPLACE-CSID, other block / C-SID sizes, End.DT uSIDs.

## Transient loops in link state routing (`ls-transient`)

`.. protodemo:: ls-transient` (standalone page `ls-transient.html`, file `sphinx_protodemo/static/ls_transient.js`, docs page `docs/ls-transient.rst`; **needs `routing.js`** loaded first, it reuses its link state database, flooding, Dijkstra with the two-way check, drawing and connectivity matrix). It fulfils the TODO *Link state: transient loops*.

* The network starts converged. **Click a link** (panel: new cost, fail, repair): the two routers of the link originate a new LSP (`lsOriginate`), flooded to every router at once (`lsFlood`, then a database synchronisation across the links that are up, so that a repaired partition catches up); **no routing table changes**.
* **Click a router**: it runs Dijkstra (`lsSpf`) on its database and installs the table (the log lists the changed routes and the matrix summary, with the loops found). Routers whose installed table differs from what Dijkstra would give have a red outline and a "out of date" label; **Update all the routing tables** updates the rest alphabetically; a spoiler box lists what each router would change.
* The **connectivity matrix** (the one of `dv` / `ls`, `makeConn`, now exported by `routing.js`) is always shown and recomputed after every update: delivered, lost (blackhole), loop, no route; click a cell to draw the path (loops in purple).
* **Explore the update orders**: for the m routers whose table is out of date, tests the 2^m sets of updated routers (a set creates a loop if the matrix with the new tables of that set and the old ones of the others has a loop) and counts the m! orders without a loop by dynamic programming over the subsets; reports the number of orders with a loop, the smallest set that creates one, and a loop-free order (found by backtracking; farthest routers from the failure first). Brute-force checked in the tests.
* **ECMP** (default, option `ecmp: 0` turns it off): Dijkstra is `lsSpfAll` (all the equal-cost next hops, `nexts`). `traceAll` follows **every branch** of a packet (equal split at each router: 1/k) and classifies the pair as ok (all branches deliver), **partial** (some deliver, others loop or are lost: the cell is orange `◐` with the delivered share), loop / blackhole (no branch delivers; loop if one loops) or noroute; `loopy` counts the pairs with at least one looping branch (used by Explore). The matrix is specific to `ls-transient` (`makeMatrix`); clicking a cell draws all the branches and lists them with their share of the flows. A router that updates changes its `nexts` list as well as the cost.
* **Asymmetric costs**: `A-B:1/5` (cost from A to B / from B to A; `parseNet` strips the `/5` and sets `l.rcost`; `lspLinks` in `routing.js` now advertises `l.rcost` for the `b` end when present, a no-op for the other simulators). A failure is in both directions; repairing restores both costs (`orig`, `rorig`); the link panel has one field per direction (empty second field = symmetric); `events` accept `D-E:7/2`.
* Options: `links`, `positions`, `events` (applied at the start: `B-C` fails a link, `D-E:7` changes a cost, `D-E:7/2` asymmetrically), `ecmp`. Default network: a ring of six routers `A-B:1, B-C:1, C-D:1, D-E:1, E-F:2, F-A:2`.
* Not simulated: the delay of the flooding (the LSPs arrive everywhere at once; the lab `ls` simulator shows the flooding), SPF delays and FIB installation times, micro-loops with ECMP, TTL (a looping packet is just reported).
* Tests: `jsc tests/ls_transient.js` (converged start, LSP flooding without table update, the loop A → F → A after A updates alone, repair and cost change, events option, explore against a brute force over all the permutations on 60 random networks with asymmetric costs, with and without ECMP, partial failures with ECMP (half of the flows A → C loop after A updates alone), a branch behind a failed link, replay of the loop-free order, partitions) and `./tests/run_dv_ui.sh ls_transient_ui` (clicks on links and routers, matrix cells, explore, errors). Extension test: 17 demos.

## Spanning tree protocol with timers, as in the Linux bridge (`stp-clock`, IEEE 802.1D)

`.. protodemo:: stp-clock` (standalone page `stp-clock.html`, file `sphinx_protodemo/static/stp_clock.js`; this is the variant **with a clock and all the timers**; the variant without timers, driven by clicks, is `stp`; depends on `routing.js` only for the CSS). The code follows the Linux kernel bridge in kernel STP mode (`net/bridge/br_stp.c`, `br_stp_bpdu.c`, `br_stp_if.c`, `br_stp_timer.c`), function by function: `br_root_selection`,
`br_should_become_root_port`, `br_designated_port_selection`, `br_port_state_selection`, `br_make_forwarding` / `br_make_blocking`, `br_transmit_config` (with the hold timer and `config_pending`), `br_received_config_bpdu`,
`br_supersedes_port_info`, `br_record_config_information`, `br_topology_change_detection` / `acknowledge`, `br_become_root_bridge`, the timers, `br_stp_enable_port` / `disable_port`, `br_stp_set_bridge_priority`, `br_stp_set_path_cost`, `br_stp_set_port_priority`.
The kernel sources were not available when this was written: the functions were ported from memory of the kernel and checked against the 802.1D behaviour (see the tests).
Options: `:links:` (`B1-B2:19`; `B1-B2:19/100` = cost of the port of B1 / of B2, default 19; parallel links allowed; at most 8 bridges), `:positions:`, `:priorities:` (`B3: 4096`, default 32768), `:macs:` (default `02:00:00:00:00:NN`), `:hello:` (2), `:max-age:` (20), `:forward-delay:` (15), checked against the 802.1D constraints (2 × (forward delay - 1) ≥ max age ≥ 2 × (hello + 1)).

* **Linux model**: a bridge id is `priority.MAC` (`8000.020000000001`), a port id is `0x80 << 8 | port number` (`8001`; ports `eth0`, `eth1`, … are numbered in the order of the links). Port states: `disabled`, `blocking`, `listening`, `learning`, `forwarding` (there is no *discarding* and no port role in Linux: the role shown in the tables is derived). At start every port is designated and *blocking*, then *listening* at once (`br_stp_enable_port` → `br_port_state_selection` → `br_make_forwarding`), *learning* after the forward delay, *forwarding* after two forward delays unless it becomes blocking.
* **Events**: a queue of events (BPDU arrivals and timer expirations); the time is an integer number of seconds (the kernel uses `round_jiffies`); a BPDU is delivered at the time it is sent, after the events already scheduled for that second. *Next event* processes one event, *Deliver the BPDUs in flight* delivers the bubbles, *+1 s*, *+10 s*, *Run until stable* (all the ports forwarding, blocking or disabled, no topology change, no BPDU in flight) and *Play* move the clock.
* **BPDUs**: Config BPDUs (root, root path cost, bridge id, port id, message age, max age, hello time, forward delay, flags TC and TCA; the message age is incremented by 1 per bridge, a BPDU whose message age reaches the max age is discarded) and TCN BPDUs; the log tells whether a received BPDU supersedes the port information and the root / designated / state selections that follow. **Topology changes**: a port that goes to forwarding (or from learning / forwarding to blocking) makes a non-root bridge send a TCN to the root every hello time until it is acknowledged (TCA flag); the root sets the TC flag for forward delay + max age.
* **Graphics**: the ports are coloured circles (`F` forwarding green, `Ln` learning orange, `Ls` listening yellow, `B` blocking red, `X` disabled); links of the tree (both ports forwarding) are thick and green, links with a blocking port dashed and red; the root bridge is yellow; the **root port** of each non-root bridge has a blue ring, an `R` badge and a blue arrow along the link towards the root bridge, the other ports have a `D` (designated) or `A` (alternate) badge (derived roles, as Linux has none); the blue `C` and red `T` bubbles are the BPDUs in flight (hover for the fields); the card of each bridge shows the exact format of `brctl showstp` (bridge id, designated root, root port, path cost, timers and flags, then each port) with counting-down timers; the *gc timer* is always 0.00 and the ageing time 300 (the forwarding database is not simulated).
* **Operations**: a click on a link fails / repairs it (both ports lose the carrier, the BPDUs in flight on the link are lost); `brctl setbridgeprio` and `brctl setpathcost` are the fields of the cards (`setPortPriority` exists in the API but not in the interface).
* Tests: `jsc tests/stp_clock.js` (parsing, the two-bridge start step by step with the exact timings (BPDU at 2 s, learning at 15 s, forwarding at 30 s, TC flag until 65 s), `showstp` format, the triangle, link failure, root failure and ageing, priority, path cost, parallel links and port priority, and 120 random networks with random failures, priority and path cost changes: after each operation the result of the simulation (root, root path cost, root port and state of every port, for each connected component) is compared with a direct computation, the forwarding ports never form a loop, every port state transition is a legal one and no port forwards earlier than two forward delays after it started listening), `./tests/run_dv_ui.sh stp_clock_ui`.
* Not done: MAC learning and forwarding of data frames (*learning* only has the timing role), ageing and the topology change fast ageing, shared segments (hubs), RSTP / MSTP, VLANs, the election of the bridge MAC address among the ports, BPDU guard / root guard / port fast, `brctl stp off`, the 1/256 second resolution of the timers.

## Spanning tree protocol without timers (`stp`, IEEE 802.1D)

`.. protodemo:: stp` (standalone page `stp.html`, file `sphinx_protodemo/static/stp.js`, docs page `docs/stp.rst`; depends on `routing.js` only for the CSS). It was added after `stp-clock`, which was kept unchanged (renamed from the former `stp`: `stp_clock.js`, `ProtoDemo.stpClock`, CSS prefix `sc-`, tests `stp_clock.js` / `stp_clock_ui.html`, page `stp-clock.html`, docs `stp-clock.rst`). `stp` has the prefix `sp-` and `ProtoDemo.stp`; both can be on the same page.

The decision functions are the same as in `stp-clock` (the Linux kernel `br_stp*.c`: root, root port and designated port selection, port state selection, `br_supersedes_port_info`, `br_become_root_bridge`, topology change detection / acknowledge, `brctl setbridgeprio` / `setpathcost` / `setportprio`), but **there is no clock and no timer**: the user plays them.

* **Click a bridge**: its hello timer expires and its designated ports send a Config BPDU (a non-root bridge may send too; message age = that of its root port + 1). BPDUs wait in a FIFO queue ("in flight", blue `C` and red `T` bubbles).
* **Delivery**: click a bubble, or *Deliver next BPDU*, or *Deliver all BPDUs* (also delivers those caused by the delivery, oldest first). A non-root bridge relays the BPDU received on its root port on its designated ports.
* **Forward delay**: a port that becomes root or designated is *listening*; clicking it (dashed outline) makes the forward delay expire: listening → learning → forwarding (a bridge that has a designated port detects a topology change when a port reaches forwarding). *Forward delay expires (all ports)* does one step on every waiting port (the ports are snapshotted first).
* **Max age**: the *Max age expires* button of a port (in the cards, enabled when the port holds recorded information) discards the information stored from the neighbour, as if it stopped sending BPDUs (needed after a root or link failure).
* **Topology changes**: a panel with a bridge `<select>`, *Transmit a TCN* (`br_transmit_tcn` on the root port; the root has no root port, so it only explains that it sets the TC flag) and *Topology change timer expires* (clears the TC flag of the root). Detecting a topology change on a non-root bridge only sets `TOPOLOGY_CHANGE_DETECTED` (the log hints that a TCN may be sent): the TCN is **not** sent automatically. A TCN received on a designated port is acknowledged at once (Config BPDU with TCA) and the change is propagated; on other ports it is ignored.
* Kept from `stp-clock`: link failure / repair (BPDUs in flight on the link are lost), the `brctl showstp` view with **frozen timers** (a running timer shows its full value: message age = max age - recorded age, forward delay timer = forward delay; stopped timers 0.00), root-port ring, arrow and R / D / A badges, and the options `links`, `positions`, `priorities`, `macs`, `hello`, `max-age`, `forward-delay` (the timer values are only parameters carried in the BPDUs and checked against the 802.1D constraints).
* Not simulated: the hold timer (a BPDU is always sent at once), MAC learning and data frames, ageing, shared segments, RSTP.
* Tests: `jsc tests/stp.js` (parsing, two-bridge start by clicks, TCN chain, triangle, root failure with max age, priority / path cost / parallel links, and 120 random networks with random link failures, priority and cost changes, compared with `expected()`; the `round()` helper emulates a protocol period: roots send, deliver all, the information not refreshed expires, forward delay expires; legal port state transitions and absence of forwarding loops are checked; "settled" means three consecutive rounds that match, because stale information can still age out after a change) and `./tests/run_dv_ui.sh stp_ui` (clicks on bridges, bubbles, ports, the TCN panel, max age, links, fields). Extension test: 16 demos.

## Possible future extensions

* **Rapid spanning tree (RSTP, 802.1w / 802.1D-2004)**, as a companion of `stp-clock` / `stp`. The Linux kernel bridge only implements the classic STP, RSTP on Linux is the user-space daemon `mstpd` (`mstpctl`), so a simulator would model `mstpd`: explicit port roles (root, designated, alternate, backup), three states (discarding, learning, forwarding), version 2 BPDUs sent by every bridge each hello time with the role, proposal, agreement, learning and forwarding flags, the proposal/agreement handshake with sync on point-to-point links, edge ports, failure detection after three missed hellos, immediate takeover by an alternate port and topology change flooding without TCN. The event queue, timers, link failures and graphics of `stp_clock.js` can be reused; the tests would add "no forwarding loop at any instant" and "convergence in a few seconds", and a page could compare STP and RSTP on the same topology.
* PIM-DM Graft, the switch to the shortest path tree in PIM-SM, equal-cost routes and three probes per TTL in `static-routing`, a step-by-step MED-EVIL explanation in `ibgp`.

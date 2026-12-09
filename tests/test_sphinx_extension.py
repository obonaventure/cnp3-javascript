"""Tests of the generic `protodemo` directive.

Run from the repository root with the Python of the virtual environment that has
Sphinx:  python tests/test_sphinx_extension.py
"""
import os
import re
import subprocess
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

CONF = """
import sys
sys.path.insert(0, %r)
extensions = ["sphinx_protodemo"]
protodemo_protocols = ["abp", "tcp", "mydemo"]
html_theme = "alabaster"
""" % ROOT

INDEX = """
Test
====

.. protodemo:: tcp
   :lost-segments: 1, 7
   :client-mss: 4
   :message: Hello, TCP world!

   Fallback for tcp.

.. protodemo:: mydemo
   :some-new-option: 3

.. protodemo:: abp
   :message: hello
   :animate: false

.. protodemo:: other-demo

.. protodemo:: dns
   :config-file: servers.conf
   :queries: www.example.org A

.. protodemo:: dns
   :config: server 1.2.3.4
      zone .
      a. A 5.6.7.8

.. protodemo:: ibgp
   :links: R1-R2:3, R2-R3:2
   :positions: R1:80,180; R2:350,60; R3:620,180
   :sessions: R1~R2, R2>R3
   :external: R1: 100 900 med=5; R3: 200 900
   :nexthopself: no
   :delay: 300

.. protodemo:: ibgp-sr
   :core: C1, C2
   :prefixsid: E1=100, E2=none
   :srgb: C1=20000+8000

.. protodemo:: vpn
   :rr: P1
   :vrfs: red: rd=65000:1 rt=65000:1
   :sites: A: PE1 red 10.1.0.0/24

.. protodemo:: evpn
   :rr: P1
   :evis: blue: evi=100 rt=65000:100
   :hosts: H1: PE1 blue 00:11:22:33:44:01 ip=10.0.0.1

.. protodemo:: mcast
   :links: R1-R2:1, R2-R3:1
   :pcs: a: R1, b: R3
   :receivers: b
   :group: 239.1.2.3

.. protodemo:: ssm
   :links: R1-R2:1/3, R2-R3:1
   :pcs: a: R1, b: R3
   :subscriptions: b: a
   :group: 232.9.9.9

.. protodemo:: pimsm
   :links: R1-R2:1/3, R2-R3:1
   :pcs: a: R1, b: R3
   :rp: R2
   :receivers: b
   :group: 239.1.2.3

.. protodemo:: static-routing
   :family: ipv6
   :mode: quiz
   :questions: A > 2001:db8:2:4000::1

.. protodemo:: stp-clock
   :links: B1-B2:19/100, B2-B3, B1-B3, B1-B2
   :priorities: B3: 4096
   :forward-delay: 6
   :max-age: 10
   :hello: 1

.. protodemo:: stp
   :links: B1-B2, B2-B3, B1-B3
   :priorities: B2: 4096
   :forward-delay: 6
   :max-age: 10

.. protodemo:: ls-transient
   :links: A-B, B-C, A-C:3
   :events: B-C

.. protodemo:: sr-mpls
   :src: A
   :segments: C C>F
   :srgb: E=17000+1000
"""


def build(builder, srcdir, outdir):
    return subprocess.run([sys.executable, "-m", "sphinx", "-q", "-E", "-b", builder, srcdir, outdir],
                          capture_output=True, text=True)


def main():
    failures = []

    def check(cond, msg):
        if not cond:
            failures.append(msg)
            print("FAIL", msg)

    with tempfile.TemporaryDirectory() as tmp:
        src, out = os.path.join(tmp, "src"), os.path.join(tmp, "html")
        os.makedirs(src)
        open(os.path.join(src, "conf.py"), "w").write(CONF)
        open(os.path.join(src, "index.rst"), "w").write(INDEX)
        open(os.path.join(src, "servers.conf"), "w").write('server 1.2.3.4\nzone .\na. A "5.6.7.8"\n')

        r = build("html", src, out)
        html = open(os.path.join(out, "index.html")).read()
        divs = re.findall(r'<div class="protocol-demo"[^>]*>', html)
        check(len(divs) == 18, "eighteen demos emitted, got %d" % len(divs))
        tcp = divs[0]
        for attr in ('data-protocol="tcp"', 'data-lost-segments="1, 7"', 'data-client-mss="4"',
                     'data-message="Hello, TCP world!"'):
            check(attr in tcp, "%s in %s" % (attr, tcp))
        check('data-protocol="mydemo"' in divs[1] and 'data-some-new-option="3"' in divs[1],
              "unknown options are passed through: " + divs[1])
        check('data-animate="false"' in divs[2], "animate passed through")
        check('data-config="server 1.2.3.4&#10;zone .&#10;a. A &quot;5.6.7.8&quot;&#10;"' in divs[4],
              "config-file read, newlines and quotes kept: " + divs[4])
        check('data-config="server 1.2.3.4&#10;zone .&#10;a. A 5.6.7.8"' in divs[5], "multi-line config option: " + divs[5])
        for attr in ('data-protocol="ibgp"', 'data-links="R1-R2:3, R2-R3:2"', 'data-positions="R1:80,180; R2:350,60; R3:620,180"',
                     'data-sessions="R1~R2, R2&gt;R3"', 'data-external="R1: 100 900 med=5; R3: 200 900"', 'data-nexthopself="no"', 'data-delay="300"'):
            check(attr in divs[6], "%s in %s" % (attr, divs[6]))
        for attr in ('data-protocol="ibgp-sr"', 'data-core="C1, C2"', 'data-prefixsid="E1=100, E2=none"', 'data-srgb="C1=20000+8000"'):
            check(attr in divs[7], "%s in %s" % (attr, divs[7]))
        check("ibgp_sr.js" in html and os.path.exists(os.path.join(out, "_static", "ibgp_sr.js")), "ibgp_sr.js shipped")
        for attr in ('data-protocol="vpn"', 'data-rr="P1"', 'data-vrfs="red: rd=65000:1 rt=65000:1"', 'data-sites="A: PE1 red 10.1.0.0/24"'):
            check(attr in divs[8], "%s in %s" % (attr, divs[8]))
        for attr in ('data-protocol="evpn"', 'data-rr="P1"', 'data-evis="blue: evi=100 rt=65000:100"', 'data-hosts="H1: PE1 blue 00:11:22:33:44:01 ip=10.0.0.1"'):
            check(attr in divs[9], "%s in %s" % (attr, divs[9]))
        check("evpn.js" in html and os.path.exists(os.path.join(out, "_static", "evpn.js")), "evpn.js shipped")
        check("evpn.js" in html and html.index("vpn.js") < html.index("evpn.js"), "vpn.js is loaded before evpn.js")
        for attr in ('data-protocol="mcast"', 'data-pcs="a: R1, b: R3"', 'data-receivers="b"', 'data-group="239.1.2.3"'):
            check(attr in divs[10], "%s in %s" % (attr, divs[10]))
        check("mcast.js" in html and os.path.exists(os.path.join(out, "_static", "mcast.js")), "mcast.js shipped")
        for attr in ('data-protocol="ssm"', 'data-links="R1-R2:1/3, R2-R3:1"', 'data-subscriptions="b: a"', 'data-group="232.9.9.9"'):
            check(attr in divs[11], "%s in %s" % (attr, divs[11]))
        for attr in ('data-protocol="pimsm"', 'data-rp="R2"', 'data-receivers="b"', 'data-group="239.1.2.3"'):
            check(attr in divs[12], "%s in %s" % (attr, divs[12]))
        for attr in ('data-protocol="static-routing"', 'data-family="ipv6"', 'data-mode="quiz"', 'data-questions="A &gt; 2001:db8:2:4000::1"'):
            check(attr in divs[13], "%s in %s" % (attr, divs[13]))
        for attr in ('data-protocol="stp-clock"', 'data-links="B1-B2:19/100, B2-B3, B1-B3, B1-B2"', 'data-priorities="B3: 4096"', 'data-forward-delay="6"', 'data-max-age="10"', 'data-hello="1"'):
            check(attr in divs[14], "%s in %s" % (attr, divs[14]))
        for attr in ('data-protocol="stp"', 'data-links="B1-B2, B2-B3, B1-B3"', 'data-priorities="B2: 4096"', 'data-forward-delay="6"', 'data-max-age="10"'):
            check(attr in divs[15], "%s in %s" % (attr, divs[15]))
        for attr in ('data-protocol="ls-transient"', 'data-links="A-B, B-C, A-C:3"', 'data-events="B-C"'):
            check(attr in divs[16], "%s in %s" % (attr, divs[16]))
        for attr in ('data-protocol="sr-mpls"', 'data-src="A"', 'data-segments="C C&gt;F"', 'data-srgb="E=17000+1000"'):
            check(attr in divs[17], "%s in %s" % (attr, divs[17]))
        check("sr_mpls.js" in html and os.path.exists(os.path.join(out, "_static", "sr_mpls.js")), "sr_mpls.js shipped")
        check("frr.js" in html and html.index("frr.js") < html.index("sr_mpls.js"), "frr.js is loaded before sr_mpls.js")
        check("ls_transient.js" in html and os.path.exists(os.path.join(out, "_static", "ls_transient.js")), "ls_transient.js shipped")
        check("routing.js" in html and html.index("routing.js") < html.index("ls_transient.js"), "routing.js is loaded before ls_transient.js")
        check("stp.js" in html and os.path.exists(os.path.join(out, "_static", "stp.js")), "stp.js shipped")
        check("stp_clock.js" in html and os.path.exists(os.path.join(out, "_static", "stp_clock.js")), "stp_clock.js shipped")
        check("static_routing.js" in html and os.path.exists(os.path.join(out, "_static", "static_routing.js")), "static_routing.js shipped")
        check("pimsm.js" in html and os.path.exists(os.path.join(out, "_static", "pimsm.js")), "pimsm.js shipped")
        check("pimsm.js" in html and html.index("ssm.js") < html.index("pimsm.js"), "ssm.js is loaded before pimsm.js")
        check("ssm.js" in html and os.path.exists(os.path.join(out, "_static", "ssm.js")), "ssm.js shipped")
        check("ssm.js" in html and html.index("mcast.js") < html.index("ssm.js"), "mcast.js is loaded before ssm.js")
        check("vpn.js" in html and os.path.exists(os.path.join(out, "_static", "vpn.js")), "vpn.js shipped")
        order = [html.find("_static/" + n) for n in ("routing.js", "bgp.js", "ibgp.js")]
        check(all(i >= 0 for i in order) and order == sorted(order), "routing.js, bgp.js, ibgp.js shipped and loaded in this order: %s" % order)
        for n in ("bgp.js", "ibgp.js"):
            check(os.path.exists(os.path.join(out, "_static", n)), n + " copied")
        check("Fallback for tcp." in html, "directive content kept as fallback")
        check("requires the HTML version" in html, "default fallback text")
        check('abp.js' in html and os.path.exists(os.path.join(out, "_static", "abp.js")), "script shipped")
        check('dns.js' in html and os.path.exists(os.path.join(out, "_static", "dns.js")), "dns script shipped")
        check('rsa.js' in html and os.path.exists(os.path.join(out, "_static", "rsa.js")), "rsa script shipped")
        check('dh.js' in html and os.path.exists(os.path.join(out, "_static", "dh.js")), "dh script shipped")
        check('checksum.js' in html and os.path.exists(os.path.join(out, "_static", "checksum.js")), "checksum script shipped")
        check('routing.js' in html and os.path.exists(os.path.join(out, "_static", "routing.js")), "routing script shipped")
        check("unknown simulation 'other-demo'" in r.stderr, "warning for an unknown name: " + r.stderr)
        check("unknown simulation 'mydemo'" not in r.stderr and "unknown simulation 'tcp'" not in r.stderr,
              "no warning for names in protodemo_protocols")

        for builder in ("text", "latex", "epub"):
            o = os.path.join(tmp, builder)
            rb = build(builder, src, o)
            check(rb.returncode == 0, "%s build: %s" % (builder, rb.stderr[-300:]))
        txt = open(os.path.join(tmp, "text", "index.txt")).read()
        check("Fallback for tcp." in txt, "text builder shows the fallback")
        epub = open(os.path.join(tmp, "epub", "index.xhtml")).read()
        check("abp.js" not in epub and "protocol-demo" in epub, "epub: no script, div with fallback")

        bad = os.path.join(tmp, "bad")
        os.makedirs(bad)
        open(os.path.join(bad, "conf.py"), "w").write(CONF)
        open(os.path.join(bad, "index.rst"), "w").write("T\n=\n\n.. protodemo:: tcp\n   :Bad_Name: 1\n")
        rb = build("html", bad, os.path.join(tmp, "badout"))
        check("invalid option name" in rb.stderr or "Bad_Name" in rb.stderr or "bad_name" in rb.stderr.lower(),
              "invalid option names are reported: " + rb.stderr)

    print("sphinx extension tests:", "FAILED" if failures else "ok")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())

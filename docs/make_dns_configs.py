"""Generates the DNS configuration files of the examples and exercises from the default
configuration in sphinx_protodemo/static/dns.js.   Run: python3 docs/make_dns_configs.py"""
import json
import os
import re

HERE = os.path.dirname(os.path.abspath(__file__))
JS = open(os.path.join(HERE, "..", "sphinx_protodemo", "static", "dns.js"), encoding="utf-8").read()
body = JS.split("var DEFAULT_CONFIG = [", 1)[1].split("].join", 1)[0]
DEFAULT = "\n".join(json.loads(m) for m in re.findall(r'^\s*("(?:[^"\\]|\\.)*"),?\s*$', body, re.M)) + "\n"


def once(s, a, b):
    assert a in s, a
    return s.replace(a, b, 1)


def drop(s, a):
    return once(s, a + "\n", "")


def write(name, text, header=""):
    with open(os.path.join(HERE, name), "w", encoding="utf-8") as f:
        f.write(header + text)


NS1 = "ns1.example.org.  A     192.0.2.53"
NS2 = "ns2.example.org.  AAAA  2001:db8:53::2"

# --- example: five levels of subdomains -------------------------------------------------
deep = DEFAULT
deep = once(deep, "mail.example.org. A     192.0.2.25\n",
            "mail.example.org. A     192.0.2.25\neu.example.org.   NS    ns.eu.example.org.\nns.eu.example.org. A    203.0.113.1\n")
chain = [("eu.example.org", "203.0.113.1", "A", "be.eu.example.org", "ns.be.eu.example.org", "203.0.113.2"),
         ("be.eu.example.org", "203.0.113.2", "A", "uni.be.eu.example.org", "ns.uni.be.eu.example.org", "2001:db8:3::53"),
         ("uni.be.eu.example.org", "2001:db8:3::53", "AAAA", "cs.uni.be.eu.example.org", "ns.cs.uni.be.eu.example.org", "203.0.113.4"),
         ("cs.uni.be.eu.example.org", "203.0.113.4", "A", None, None, None)]
blocks = ""
for zone, ip, typ, child, child_ns, child_ip in chain:
    ns = "ns." + zone + "."
    blocks += "; ---- servers of %s\nserver %s\nzone %s.\n" % (zone, ip, zone)
    blocks += "@ NS %s\n%s %s %s\n" % (ns, ns, typ, ip)
    if child:
        blocks += "%s. NS %s.\n%s. %s %s\n" % (child, child_ns, child_ns, "AAAA" if ":" in child_ip else "A", child_ip)
    else:
        blocks += "www.%s. A 203.0.113.80\nwww.%s. AAAA 2001:db8:3:80::1\n" % (zone, zone)
    blocks += "\n"
deep = once(deep, "; ---- authoritative server of example.net", blocks + "; ---- authoritative server of example.net")
write("dns-deep.conf", deep)

# --- exercises (no hint in the files) ----------------------------------------------------
ex = {}
ex[1] = once(once(DEFAULT, NS1, "ns1.example.org.  A     192.0.2.35"), NS2, "ns2.example.org.  AAAA  2001:db8:53::22")
ex[2] = once(DEFAULT, NS1, "ns1.example.org.  A     192.0.2.35")
ex[3] = once(once(DEFAULT, "example.org.      NS    ns1.example.org.", "example.org.      NS    ns1.exmaple.org."),
             "example.org.      NS    ns2.example.org.", "example.org.      NS    ns2.exmaple.org.")
ex[4] = once(DEFAULT, "ns.example.net.   A     198.51.100.53", "ns.example.net.   A     192.0.2.53")
ex[5] = drop(drop(DEFAULT, NS1), NS2)
ex[6] = drop(drop(DEFAULT, "example.org.      NS    ns1.example.org."), "example.org.      NS    ns2.example.org.")
i = DEFAULT.index("; ---- authoritative servers of example.org")
j = DEFAULT.index("; ---- authoritative server of example.net")
blk = DEFAULT[i:j]
blk1 = blk.replace("server 192.0.2.53 2001:db8:53::2", "server 192.0.2.53")
blk2 = blk.replace("server 192.0.2.53 2001:db8:53::2", "server 2001:db8:53::2").replace(
    "www.example.org.  A     192.0.2.80", "www.example.org.  A     192.0.2.81").split("\n", 1)[1]
ex[7] = DEFAULT[:i] + blk1 + blk2 + DEFAULT[j:]
ex[8] = once(DEFAULT, "example.org.      MX    10 mail.example.org.", "example.org.      MX    10 mail.exmaple.org.")
os.makedirs(os.path.join(HERE, "dns-exercises"), exist_ok=True)
for k, v in ex.items():
    write("dns-exercises/exercise%d.conf" % k, v)

# --- another configuration for the documentation: no glue ------------------------------
ng = once(DEFAULT, "example.net.      NS    ns.example.net.", "example.net.      NS    ns3.example.org.")
ng = once(ng, "ns.example.net.   A     198.51.100.53\n", "")
ng = once(ng, "server 198.51.100.53", "server 192.0.2.99")
ng = once(ng, "mail.example.org. A     192.0.2.25", "mail.example.org. A     192.0.2.25\nns3.example.org.  A     192.0.2.99")
write("dns-no-glue.conf", ng, "; Same tree as the default one, but example.net is delegated to ns3.example.org\n"
      "; (no glue in the .net zone): the resolver has to look up the name of the server first.\n")
print("written")

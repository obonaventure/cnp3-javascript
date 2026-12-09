// run: jsc tests/dns_resolution.js  (from the repository root)
load("sphinx_protodemo/static/dns.js");
var D = ProtoDemo, fails = 0;
function check(c, m) { if (!c) { fails++; print("FAIL: " + m); } }
function base(o) {
  var p = { config: D.DNS_DEFAULT_CONFIG, queries: "www.example.org A", roots: ["198.41.0.4", "170.247.170.2"], down: [],
    prefer: 4, delay: 40, cdelay: 5, timeout: 500, cache: 1, ttl: 300, nsttl: 3600, gap: 10, seed: 0 };
  for (var k in o) p[k] = o[k];
  return p;
}
function path0(s) { return s.msgs.filter(function (m) { return m.dir === "q"; }).map(function (m) { return m.to; }); }
function path(s) { return s.msgs.filter(function (m) { return m.dir === "q" && m.from === "resolver"; }).map(function (m) { return m.to; }); }

var c = D.parseDNSConfig(D.DNS_DEFAULT_CONFIG);
check(c.errors.length === 0, "default config parses: " + c.errors);
check(c.order.length === 9, "9 servers, got " + c.order.length);

// full resolution: root -> org -> example.org
var s = D.simulateDNS(base());
check(path(s).join() === "198.41.0.4,192.0.2.1,192.0.2.53", "path " + path(s));
check(s.results[0].answer[0].value === "192.0.2.80", "answer");
check(s.msgs.length === 8, "8 messages, got " + s.msgs.length);
check(s.msgs[2].kind === "referral" && s.msgs[4].kind === "referral" && s.msgs[6].kind === "answer", "kinds");

// cache: second query for the same name needs no server; sibling name starts at example.org
s = D.simulateDNS(base({ queries: "www.example.org A; www.example.org A; mail.example.org A" }));
var per = s.results.length; check(per === 3, "3 results");
check(s.results[1].cached, "second query cached");
check(path(s).join() === "198.41.0.4,192.0.2.1,192.0.2.53,192.0.2.53", "cache skips root and tld: " + path(s));
// TTL expiry (A ttl 5 s, gap 10 s): asks example.org again, but not the root
s = D.simulateDNS(base({ queries: "www.example.org A; www.example.org A", ttl: 5 }));
check(path(s).join() === "198.41.0.4,192.0.2.1,192.0.2.53,192.0.2.53", "A expired, NS kept: " + path(s));
// cache off
s = D.simulateDNS(base({ queries: "www.example.org A; www.example.org A", cache: 0 }));
check(path(s).length === 6, "no cache: 6 queries, got " + path(s).length);
// NS ttl expiry
s = D.simulateDNS(base({ queries: "www.example.org A; mail.example.org A", nsttl: 5 }));
check(path(s).length === 6, "NS expired: " + path(s));

// IPv6 destination and AAAA, example.net
s = D.simulateDNS(base({ queries: "www.example.net AAAA" }));
check(s.results[0].answer[0].value === "2001:db8:100:80::1", "aaaa answer");
check(path(s).join() === "198.41.0.4,198.51.100.1,198.51.100.53", "net path " + path(s));
var cfg6 = D.DNS_DEFAULT_CONFIG.replace("server 198.41.0.4 170.247.170.2", "server 198.41.0.4 2001:503:ba3e::2:30");
s = D.simulateDNS(base({ config: cfg6, queries: "www.example.net AAAA", prefer: 6, roots: ["198.41.0.4", "2001:503:ba3e::2:30"] }));
check(path(s)[0] === "2001:503:ba3e::2:30", "prefer IPv6 root");
check(path(s)[1] === "2001:db8:100::1", "prefer IPv6 for .net: " + path(s));

// root server down: second root is used after a timeout
s = D.simulateDNS(base({ down: ["198.41.0.4"] }));
check(path(s).slice(0, 2).join() === "198.41.0.4,170.247.170.2", "fallback root: " + path(s));
check(s.msgs[0].kind === "query" && s.msgs[1].kind === "lost" && s.stats.timeouts === 1, "timeout recorded");
check(s.results[0].answer.length === 1, "still resolved");
// all roots down -> SERVFAIL
s = D.simulateDNS(base({ down: ["198.41.0.4", "170.247.170.2"] }));
check(s.results[0].rcode === "SERVFAIL", "servfail");

// negative answers
s = D.simulateDNS(base({ queries: "nothing.example.org A" }));
check(s.results[0].rcode === "NXDOMAIN", "nxdomain");
s = D.simulateDNS(base({ queries: "www.example.com A" }));
check(s.results[0].rcode === "NXDOMAIN" && path(s).length === 1, "no .com: root says NXDOMAIN");
s = D.simulateDNS(base({ queries: "mail.example.org AAAA" }));
check(s.results[0].rcode === "NOERROR" && s.results[0].answer.length === 0, "nodata");
s = D.simulateDNS(base({ queries: "example.org NS" }));
check(s.results[0].answer.length === 2, "NS answer from the example.org servers: " + JSON.stringify(s.results[0]));

// glue missing: the resolver resolves the name server name first
var cfg2 = D.DNS_DEFAULT_CONFIG
  .replace("example.net.      NS    ns.example.net.", "example.net.      NS    ns3.example.org.")
  .replace("ns.example.net.   A     198.51.100.53\n", "")
  .replace("server 198.51.100.53", "server 192.0.2.99")
  .replace("mail.example.org. A     192.0.2.25", "mail.example.org. A     192.0.2.25\nns3.example.org.  A     192.0.2.99");
s = D.simulateDNS(base({ config: cfg2, queries: "www.example.net A" }));
check(!s.errors && s.results[0].answer.length === 1 && s.results[0].answer[0].value === "198.51.100.80", "no glue: " + JSON.stringify(s.errors || s.results[0]));
check(path(s).join() === "198.41.0.4,198.51.100.1,198.41.0.4,192.0.2.1,192.0.2.53,192.0.2.99", "ns name resolved first: " + path(s));

// no resolver: the laptop talks to the servers itself, no cache
s = D.simulateDNS(base({ resolver: 0, queries: "www.example.org A; www.example.org A" }));
check(s.msgs.every(function (m) { return m.from !== "resolver" && m.to !== "resolver"; }), "no resolver in messages");
check(path0(s).length === 6 && s.msgs[0].from === "laptop" && s.msgs[0].to === "198.41.0.4", "laptop walks the tree twice (no cache): " + path0(s));
check(s.results[1].answer[0].value === "192.0.2.80" && !s.results[1].cached, "answer without cache");
var g0 = D.renderDNS(s, s.msgs.length); check(g0.indexOf("Recursive resolver") < 0 && g0.indexOf("NaN") < 0, "no resolver box");
// MX: answer with the addresses of the exchanges in the additional section; the exchange is then looked up
s = D.simulateDNS(base({ queries: "example.org MX; mail.example.org A; relay.example.net A" }));
check(s.results[0].answer.length === 2 && s.results[0].answer[0].value === "10 mail.example.org", "MX answer: " + JSON.stringify(s.results[0].answer));
check(s.msgs[6].text.indexOf("10 mail.example.org.") > 0 && s.msgs[6].text.indexOf("additional: mail.example.org. A 192.0.2.25") > 0, "MX text and additional: " + s.msgs[6].text);
check(s.results[1].answer[0].value === "192.0.2.25" && s.results[2].answer[0].value === "198.51.100.25", "exchange addresses");
check(path(s).slice(-3).join() === "198.41.0.4,198.51.100.1,198.51.100.53", "backup exchange in another zone goes through .net: " + path(s));
check(D.simulateDNS(base({ config: "server 1.2.3.4\nzone .\n. MX x a.", queries: "a MX" })).errors.length > 0, "MX preference must be a number");
check(D.simulateDNS(base({ config: "server 1.2.3.4\nzone .\n. MX 10", queries: "a MX" })).errors.length > 0, "MX needs an exchange");
// errors
check(D.simulateDNS(base({ config: "zone .\nfoo A 1.2.3.4" })).errors.length > 0, "block without server");
check(D.simulateDNS(base({ config: "server 1.2.3.4\nzone org.\nwww.example.com A 1.2.3.4" })).errors.length > 0, "record outside zone");
check(D.simulateDNS(base({ config: "server 1.2.3.4\nzone .\nx. A ::1" })).errors.length > 0, "A with IPv6");
check(D.simulateDNS(base({ queries: "x TXT" })).errors.length > 0, "unsupported type");
["::1", "2001:db8::1", "2001:503:ba3e::2:30", "1:2:3:4:5:6:7:8"].forEach(function (a) { });
// timing is monotonic
s = D.simulateDNS(base({ queries: "www.example.org A; www.example.net A" }));
for (var i = 1; i < s.msgs.length; i++) check(s.msgs[i].t >= s.msgs[i - 1].t, "time monotonic at " + i);
// rendering: no exceptions, balanced markup, ghost node for an unconfigured root hint
var svgs = [];
[base(), base({ down: ["198.41.0.4"], queries: "www.example.org A; www.example.net AAAA; nothing.example.org A" }),
 base({ roots: ["203.0.113.9", "198.41.0.4"] }), base({ cfg: 0, cache: 0, queries: "www.example.org A; www.example.org A" })].forEach(function (p) {
  var sm = D.simulateDNS(p);
  for (var st = 0; st <= sm.msgs.length; st++) {
    var g = D.renderDNS(sm, st), lg = D.renderDNSLog(sm, st);
    check(g.indexOf("<svg") === 0 && g.slice(-6) === "</svg>" && g.indexOf("NaN") < 0 && g.indexOf("undefined") < 0, "svg sane at step " + st);
    check(lg.indexOf("undefined") < 0, "log sane");
    if (st === sm.msgs.length) svgs.push(g);
  }
});
check(svgs[2].indexOf("no server configured") > 0, "ghost zone drawn");
if (typeof writeFile === "function") {}
// generated example and exercise configurations (docs/make_dns_configs.py)
function ex(f, o) { return D.simulateDNS(base(Object.assign({ config: read("docs/" + f), cache: 0, resolver: 0 }, o))); }
function res(s, i) { return s.results[i || 0]; }
var e;
e = ex("dns-exercises/exercise1.conf"); check(res(e).rcode === "SERVFAIL" && e.stats.timeouts === 2, "ex1 two timeouts, SERVFAIL");
e = ex("dns-exercises/exercise2.conf"); check(res(e).rcode === "NOERROR" && e.stats.timeouts === 1, "ex2 one timeout, success");
e = ex("dns-exercises/exercise2.conf", { prefer: 6 }); check(res(e).rcode === "NOERROR" && e.stats.timeouts === 0, "ex2 IPv6 first: no timeout");
e = ex("dns-exercises/exercise3.conf"); check(res(e).rcode === "SERVFAIL" && /no address/.test(res(e).why || ""), "ex3 no address for the name servers");
e = ex("dns-exercises/exercise4.conf", { queries: "www.example.net A" }); check(res(e).rcode === "SERVFAIL" && e.msgs.some(function (m) { return /REFUSED/.test(m.text); }), "ex4 lame: REFUSED");
e = ex("dns-exercises/exercise5.conf"); check(res(e).rcode === "SERVFAIL" && e.msgs.length < 40 && /circular/.test(e.log.map(function (x) { return x.note || ""; }).join()), "ex5 circular dependency detected: " + e.msgs.length);
e = ex("dns-exercises/exercise6.conf"); check(res(e).rcode === "NXDOMAIN" && e.msgs.length === 4, "ex6 NXDOMAIN from .org");
e = ex("dns-exercises/exercise7.conf"); check(res(e).answer[0].value === "192.0.2.80", "ex7 IPv4 first: right address");
e = ex("dns-exercises/exercise7.conf", { prefer: 6 }); check(res(e).answer[0].value === "192.0.2.81", "ex7 IPv6 first: stale address");
e = ex("dns-exercises/exercise8.conf", { queries: "example.org MX; mail.exmaple.org A; relay.example.net A" });
check(res(e, 0).answer[0].value === "10 mail.exmaple.org" && res(e, 1).rcode === "NXDOMAIN" && res(e, 2).answer[0].value === "198.51.100.25", "ex8 first exchange does not exist, backup works");
e = ex("dns-deep.conf", { queries: "www.cs.uni.be.eu.example.org A" });
check(res(e).answer[0].value === "203.0.113.80" && path0(e).length === 7, "deep: 7 queries, got " + path0(e).length);
check(ProtoDemo.renderDNS(e, e.msgs.length).indexOf('viewBox="0 0 1510') > 0, "deep tree: narrow columns, 1510 wide");
e = ex("dns-no-glue.conf", { queries: "www.example.net A" }); check(res(e).answer[0].value === "198.51.100.80", "no-glue config resolves");
print(fails ? "dns tests: " + fails + " FAILED" : "dns tests: ok");

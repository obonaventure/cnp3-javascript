"""Sphinx extension embedding the interactive protocol simulations.

One directive serves every simulation: its argument is the name under which the
JavaScript registers the simulation (``ProtoDemo.protocols[name]`` in abp.js, dns.js, rsa.js, dh.js, checksum.js or routing.js), and
every option is handed to the simulation as the ``data-<option>`` attribute it
reads, so the options are those of that simulation::

    .. protodemo:: tcp
       :delay: 100
       :client-mss: 4
       :lost-segments: 1,7

       Text shown where JavaScript is not available (PDF, EPUB, ...).

Adding a simulation therefore needs no change here: register it in the JavaScript
and use its name. Names the extension does not know produce a warning, which
``protodemo_protocols`` (a list in conf.py) silences.
"""
import html
import os
import re

from docutils import nodes
from docutils.parsers.rst import Directive, directives
from sphinx.util import logging

__version__ = "0.2"

logger = logging.getLogger(__name__)

STATIC_DIR = os.path.join(os.path.dirname(__file__), "static")
SCRIPTS = ["abp.js", "dns.js", "rsa.js", "dh.js", "checksum.js", "routing.js", "bgp.js", "ibgp.js", "frr.js", "rlfa.js", "tilfa.js", "ibgp_sr.js", "vpn.js", "evpn.js", "mcast.js", "ssm.js", "pimsm.js", "bier.js", "bierte.js", "static_routing.js", "stp_clock.js", "stp.js", "ls_transient.js", "sr_mpls.js", "srv6.js", "srv6_vpn.js", "srv6_evpn.js", "srv6_dc.js", "srv6_usid.js"]

# simulations registered by the JavaScript shipped with the extension
KNOWN_PROTOCOLS = ["abp", "abp-quiz", "gbn", "gbn-quiz", "sr", "sr-quiz", "tcp", "dns", "rsa", "dh", "checksum", "dv", "ls", "ecmp", "bgp", "ibgp", "frr", "rlfa", "tilfa", "ibgp-sr", "vpn", "evpn", "mcast", "ssm", "pimsm", "bier", "bierte", "static-routing", "stp-clock", "stp", "ls-transient", "sr-mpls", "srv6", "srv6-vpn", "srv6-evpn", "srv6-dc", "srv6-usid"]

OPTION_NAME = re.compile(r"^[a-z][a-z0-9-]*$")
FALLBACK = ("This interactive simulation requires the HTML version of the document "
            "and JavaScript.")


class protodemo(nodes.General, nodes.Element):
    """Container for a simulation; its children are the no-JavaScript fallback."""


class _AnyOption(dict):
    """option_spec accepting any option name; values are kept as text."""

    def __missing__(self, key):
        return directives.unchanged


class ProtoDemoDirective(Directive):
    required_arguments = 1          # the name of the simulation
    optional_arguments = 0
    has_content = True
    option_spec = _AnyOption(animate=directives.unchanged)

    def run(self):
        name = self.arguments[0].strip()
        env = self.state.document.settings.env
        known = env.config.protodemo_protocols
        if name not in known:
            logger.warning("unknown simulation '%s' (known: %s); add it to protodemo_protocols "
                           "if the JavaScript registers it", name, ", ".join(known),
                           location=(env.docname, self.lineno))
        attrs = {}
        for key, value in self.options.items():
            if not OPTION_NAME.match(key):
                raise self.error("invalid option name '%s'" % key)
            attrs[key] = value.strip()
        # ``config-file``: the file is read when the document is built (path relative to the
        # document, or to the source directory if it starts with "/") and passed as ``config``
        if "config-file" in attrs:
            if "config" in attrs:
                raise self.error("use either :config: or :config-file:, not both")
            rel, path = env.relfn2path(attrs.pop("config-file"), env.docname)
            try:
                with open(path, encoding="utf-8") as fh:
                    attrs["config"] = fh.read()
            except OSError as exc:
                raise self.error("cannot read config file %s: %s" % (rel, exc))
            env.note_dependency(path)
        node = protodemo()
        node["protocol"] = name
        node["attrs"] = attrs
        if self.content:
            self.state.nested_parse(self.content, self.content_offset, node)
        else:
            node += nodes.paragraph(text=FALLBACK)
        return [node]


def visit_html(self, node):
    # written by hand: docutils' attval() turns newlines into spaces, which would
    # destroy multi-line values such as a DNS server configuration
    attrs = [("data-protocol", node["protocol"])] + [("data-" + k, v) for k, v in node["attrs"].items()]
    self.body.append('<div class="protocol-demo"%s>' % "".join(
        ' %s="%s"' % (k, html.escape(v, quote=True).replace("\n", "&#10;")) for k, v in attrs))


def depart_html(self, node):
    self.body.append("</div>\n")


def visit_other(self, node):
    pass


def depart_other(self, node):
    pass


def builder_inited(app):
    # JavaScript is only shipped for browser output; EPUB readers mostly lack it.
    if app.builder.format == "html" and not app.builder.name.startswith("epub"):
        app.config.html_static_path.append(STATIC_DIR)
        for script in SCRIPTS:
            app.add_js_file(script)


def setup(app):
    app.add_config_value("protodemo_protocols", list(KNOWN_PROTOCOLS), "env")
    app.add_node(protodemo,
                 html=(visit_html, depart_html),
                 epub=(visit_html, depart_html),
                 latex=(visit_other, depart_other),
                 text=(visit_other, depart_other),
                 man=(visit_other, depart_other),
                 texinfo=(visit_other, depart_other))
    app.add_directive("protodemo", ProtoDemoDirective)
    app.connect("builder-inited", builder_inited)
    return {"version": __version__, "parallel_read_safe": True, "parallel_write_safe": True}

import os
import sys

sys.path.insert(0, os.path.abspath(".."))

project = "Protocol demos"
extensions = ["sphinx_protodemo"]
html_theme = "alabaster"

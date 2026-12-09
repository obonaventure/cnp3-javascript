#!/bin/sh
# Usage: run_dv_ui.sh [dv_ui|ls_ui]  (default dv_ui).
# Runs tests/dv_ui.html (the distance vector page: clicks on routers and links, link failure,
# a vector lost in transit) in headless Chrome and prints its verdict. Needs Google Chrome on macOS.
cd "$(dirname "$0")/.." || exit 1
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
"$CHROME" --headless=new --disable-gpu --allow-file-access-from-files --virtual-time-budget=5000 --dump-dom "file://$PWD/tests/${1:-dv_ui}.html" 2>/dev/null |
python3 -c '
import html, re, sys
m = re.search(r"<pre id=\"result\">(.*?)</pre>", sys.stdin.read(), re.S)
text = html.unescape(m.group(1)) if m else "RESULT: FAILED (no output)"
print(text)
sys.exit(0 if text.strip() == "RESULT: ok" else 1)
'

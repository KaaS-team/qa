#!/bin/sh
# Prints each tool's version. The images workflow runs this inside the built runner image; a missing tool fails it.
set -eu
node --version
playwright --version
k6 version
hurl --version
st --version
python3 /zap/zap-baseline.py --help >/dev/null 2>&1 || test -x /zap/zap-baseline.py
echo "zap-baseline.py present, ZAP $(ls /zap | grep -c zap.sh) launcher"
promptfoo --version
odiff --version
maestro --version
test -x "$(command -v mobile-mcp)" && echo "mobile-mcp present"

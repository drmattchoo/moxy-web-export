#!/bin/bash
# One-time setup on a Mac (or Linux): a private Python environment with
# pyserial, for moxy_dump.py and tools/moxy_probe.py.
# Run from anywhere:  bash tools/setup-mac.sh
set -e
cd "$(dirname "$0")/.."
if ! command -v python3 >/dev/null; then
  echo "Python 3 is missing. Install it from https://www.python.org/downloads/ and run this again."
  exit 1
fi
python3 -m venv .venv
.venv/bin/python -m pip install --quiet --upgrade pip pyserial
echo
echo "Ready. Plug in the Moxy with a data cable, close GoldenCheetah, then run:"
echo "  .venv/bin/python tools/moxy_probe.py --list     # the sensor should be listed"
echo "  .venv/bin/python tools/moxy_probe.py            # read-only diagnostic download"

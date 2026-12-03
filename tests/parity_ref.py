"""Reference output from moxy_dump.py v1.0 for the compatibility test (T3).

Usage: python3 -I tests/parity_ref.py <raw file> <year> <today YYYY-MM-DD> <firmware> <tool>

Imports parse_line and split_sessions from moxy_dump.py (repository root)
and follows its main(): ASCII decode with replacement, splitlines, parse,
split, keep sessions of at least 30 rows, write each CSV with the same
f-strings. Prints JSON: every row the script keeps, and its session files.
pyserial is not needed: a stand-in module is used if it is missing.
"""
import json
import pathlib
import sys
import types
from datetime import date

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
try:
    import serial  # noqa: F401
except ImportError:
    serial = types.ModuleType("serial")
    serial.Serial = object
    serial.tools = types.ModuleType("serial.tools")
    serial.tools.list_ports = types.ModuleType("serial.tools.list_ports")
    sys.modules.update({"serial": serial, "serial.tools": serial.tools,
                        "serial.tools.list_ports": serial.tools.list_ports})

from moxy_dump import parse_line, split_sessions, CSV_HEADER  # noqa: E402

raw_path, year, today, firmware, tool = sys.argv[1:6]
today = date.fromisoformat(today)
text = pathlib.Path(raw_path).read_bytes().decode("ascii", errors="replace")
rows = [r for r in (parse_line(l, int(year), today) for l in text.splitlines()) if r]
kept_rows = [f"{ts:%Y-%m-%d},{ts:%H:%M:%S}," + ",".join(fields) for ts, fields in rows]
sessions = [s for s in split_sessions(rows, 30.0) if len(s) >= 30]
files = {}
for s in sessions:
    start = s[0][0]
    out = "# " + firmware.replace("\n", " | ") + f" | {tool}\n"
    out += "# year assumed from --year / today's date; device log stores mm-dd only\n"
    out += ",".join(CSV_HEADER) + "\n"
    for ts, fields in s:
        out += f"{ts:%Y-%m-%d},{ts:%H:%M:%S}," + ",".join(fields) + "\n"
    files[f"session_{start:%Y-%m-%d_%H%M%S}.csv"] = out
print(json.dumps({"rows": kept_rows, "files": files}))

#!/usr/bin/env python3
"""
moxy_probe.py - read-only diagnostic download from a USB Moxy sensor.

Finds out why a download returns fewer sessions than expected. It speaks
the same protocol as the web app and moxy_dump.py, but it does NOT stop
when those tools would: it keeps listening until the sensor has been
silent for --listen seconds, records the time of every chunk, and then
reports what each stop rule would have kept.

It only ever sends: CR (wake), ver, time, batt, um, gd, exit.
It never erases, and never sets anything on the sensor.

Usage (from the repository root, with the sensor plugged in):
  python3 tools/moxy_probe.py                 # auto-detect port
  python3 tools/moxy_probe.py --port /dev/cu.usbmodem14101
  python3 tools/moxy_probe.py --list          # list serial ports
  python3 tools/moxy_probe.py --raw FILE      # analyse a saved raw_gd_*.txt
  python3 tools/moxy_probe.py --analyse DIR   # re-analyse a probe folder

Output: probe_<YYYYMMDD_HHMMSS>/ with raw_gd_full.bin, chunks.csv,
info.json and report.txt. Send the whole folder to the maintainer.
"""

import argparse
import csv
import datetime as dt
import json
import re
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

try:
    import serial
    from serial.tools import list_ports
except ImportError:
    sys.exit("pyserial is missing. Run tools/setup-mac.sh, or: python3 -m pip install pyserial")

from moxy_dump import parse_line, split_sessions  # noqa: E402

BAUD = 115200
ALLOWED = {"", "ver", "time", "batt", "um", "gd", "exit"}   # never "cd"
STOP_TAIL = 64          # moxy_dump.py / web app: prompt within the last 64 bytes
STOP_IDLE = 5.0         # moxy_dump.py / web app: 5 s silence once data started
STOP_FIRST = 10.0       # moxy_dump.py / web app: 10 s with no data at all


# ----------------------------------------------------------------------------
# serial side
# ----------------------------------------------------------------------------
class Console:
    def __init__(self, ser):
        self.ser = ser
        self.log = []                       # (seconds since start, kind, text)
        self.t0 = time.monotonic()

    def note(self, kind, text):
        self.log.append((round(time.monotonic() - self.t0, 3), kind, text))

    def send(self, cmd):
        if cmd not in ALLOWED:
            raise RuntimeError(f"refusing to send {cmd!r}")
        time.sleep(0.1)
        stale = self.ser.read(self.ser.in_waiting or 0)
        if stale:
            self.note("unrequested", stale.decode("ascii", "replace"))
        self.ser.write(cmd.encode("ascii") + b"\r")
        self.ser.flush()
        self.note("sent", cmd + "\\r")

    def read_until_prompt(self, idle):
        buf = bytearray()
        deadline = time.monotonic() + idle
        while time.monotonic() < deadline:
            chunk = self.ser.read(256)
            if chunk:
                buf += chunk
                deadline = time.monotonic() + idle
                if buf.rstrip().endswith(b">"):
                    break
        self.note("received", bytes(buf).decode("ascii", "replace"))
        return bytes(buf)

    def wake(self):
        for _ in range(5):
            self.send("")
            if self.read_until_prompt(2.0).rstrip().endswith(b">"):
                return True
        return False

    def command(self, cmd, idle=3.0):
        self.send(cmd)
        raw = self.read_until_prompt(idle)
        txt = raw.decode("ascii", "replace")
        return txt.replace(cmd, "", 1).rstrip(">").strip()

    def download(self, listen, max_total):
        """Send gd and keep every byte until `listen` s of silence."""
        self.send("gd")
        raw = bytearray()
        chunks = []                          # (seconds since gd, offset, length)
        start = last = time.monotonic()
        while True:
            now = time.monotonic()
            if now - start > max_total:
                self.note("note", f"stopped after --max-total {max_total} s")
                break
            if now - last > listen and (raw or now - start > max(listen, STOP_FIRST)):
                break
            chunk = self.ser.read(4096)
            if chunk:
                t = time.monotonic()
                chunks.append((round(t - start, 3), len(raw), len(chunk)))
                raw += chunk
                last = t
                sys.stdout.write(f"\r  {len(raw):,} bytes, {t - start:5.1f} s")
                sys.stdout.flush()
        print()
        self.note("received", f"{len(raw)} bytes after gd in {len(chunks)} chunks")
        return bytes(raw), chunks


def find_port():
    ports = list(list_ports.comports())
    cands = [p for p in ports if re.search(r"usbmodem|usbserial|ttyACM|ttyUSB|COM\d", p.device, re.I)]
    if len(cands) == 1:
        return cands[0].device
    if not cands:
        sys.exit("No USB serial port found. Plug in the Moxy (data cable), wait 5 s, then run --list.")
    print("Several USB serial ports found - pick one with --port:")
    for p in cands:
        print(f"  {p.device}   {p.description}   {p.hwid}")
    sys.exit(1)


def capture(port, listen, max_total):
    info = {"port": port, "started": dt.datetime.now().isoformat(timespec="seconds")}
    with serial.Serial(port, BAUD, timeout=0.05) as ser:
        con = Console(ser)
        ser.reset_input_buffer()
        if not con.wake():
            sys.exit("No '>' prompt from the sensor. Unplug it, press its button once, plug it back in "
                     "and try again. Use a data cable, not a charge-only cable.")
        info["firmware"] = con.command("ver")
        info["device_clock"] = con.command("time")
        info["computer_clock"] = dt.datetime.now().isoformat(timespec="milliseconds")
        info["battery"] = con.command("batt")
        info["update_mode"] = con.command("um")
        print("Downloading (gd), listening until the sensor is silent for", listen, "s ...")
        raw, chunks = con.download(listen, max_total)
        con.command("exit", 1.0)
        info["console"] = con.log
    return info, raw, chunks


# ----------------------------------------------------------------------------
# analysis
# ----------------------------------------------------------------------------
def esc(b):
    return b.decode("ascii", "replace").encode("unicode_escape").decode("ascii")


def stop_point(raw, chunks):
    """Where moxy_dump.py and the web app would have stopped, and why."""
    if not chunks:
        return 0, "no data within 10 s"
    if chunks[0][0] > STOP_FIRST:
        return 0, f"no data within {STOP_FIRST:.0f} s (first byte after {chunks[0][0]} s)"
    prev_t = chunks[0][0]
    for t, off, n in chunks:
        if t - prev_t > STOP_IDLE:
            return off, f"{t - prev_t:.1f} s of silence at byte {off:,} (limit {STOP_IDLE:.0f} s)"
        end = off + n
        tail = raw[max(0, end - STOP_TAIL):end]
        if tail.rstrip().endswith(b">") and b"\r\n" in tail:
            return end, f"end prompt '>' at byte {end:,}"
        prev_t = t
    return len(raw), "data ended without either stop rule firing"


def parse_rows(raw, year, today):
    text = raw.decode("ascii", errors="replace")
    rows, rejected = [], []
    for line in text.splitlines():
        r = parse_line(line, year, today)
        if r:
            rows.append(r)
        elif line.strip() and set(line.strip()) - {",", " "}:
            rejected.append(line)
    return rows, rejected


def parse_clock(text, now):
    pats = [
        (r"(\d{4})-(\d{1,2})-(\d{1,2})[ ,T]+(\d{1,2}):(\d{1,2}):(\d{1,2})", "ymd"),
        (r"(\d{1,2})/(\d{1,2})/(\d{2,4})[ ,T]+(\d{1,2}):(\d{1,2}):(\d{1,2})", "mdy"),
        (r"(\d{1,2})-(\d{1,2})[ ,T]+(\d{1,2}):(\d{1,2}):(\d{1,2})", "md"),
    ]
    for pat, kind in pats:
        m = re.search(pat, text or "")
        if not m:
            continue
        g = [int(x) for x in m.groups()]
        try:
            if kind == "ymd":
                return dt.datetime(*g)
            if kind == "mdy":
                mo, d, y, hh, mi, ss = g
                return dt.datetime(y + 2000 if y < 100 else y, mo, d, hh, mi, ss)
            mo, d, hh, mi, ss = g
            c = dt.datetime(now.year, mo, d, hh, mi, ss)
            return c.replace(year=now.year - 1) if c.date() > now.date() else c
        except ValueError:
            return None
    return None


def describe(sessions, min_rows):
    out = []
    for i, s in enumerate(sessions, 1):
        keep = "kept   " if len(s) >= min_rows else "DROPPED"
        dur = s[-1][0] - s[0][0]
        out.append(f"  {i:3d}  {keep}  {s[0][0]:%Y-%m-%d %H:%M:%S} -> {s[-1][0]:%Y-%m-%d %H:%M:%S}"
                   f"  {str(dur):>9s}  {len(s):6d} rows")
    return out


def analyse(raw, chunks, info, year, today, gap, min_rows):
    L = []
    w = L.append
    w(f"moxy_probe report  ({dt.datetime.now():%Y-%m-%d %H:%M:%S})")
    w(f"settings: year {year}, today {today}, gap {gap} min, minimum rows {min_rows}")
    w("")

    if info:
        w("== Sensor ==")
        for k in ("port", "firmware", "device_clock", "battery", "update_mode"):
            w(f"{k:13s}: {str(info.get(k, '')).replace(chr(13), '').replace(chr(10), ' | ')}")
        pc = info.get("computer_clock")
        if pc:
            pc_t = dt.datetime.fromisoformat(pc)
            sensor = parse_clock(info.get("device_clock", ""), pc_t)
            w(f"computer     : {pc_t:%Y-%m-%d %H:%M:%S}")
            if sensor:
                off = (sensor - pc_t).total_seconds()
                w(f"clock offset : {off:+.0f} s ({off / 60:+.1f} min, sensor minus computer)"
                  + ("   ** more than 2 minutes **" if abs(off) > 120 else ""))
            else:
                w("clock offset : could not read the sensor clock format (see device_clock above)")
        w("")

    w("== Download ==")
    w(f"bytes received : {len(raw):,}")
    if chunks:
        w(f"chunks         : {len(chunks):,}, first after {chunks[0][0]} s, last at {chunks[-1][0]} s")
        gaps = [(chunks[i][0] - chunks[i - 1][0], chunks[i][1]) for i in range(1, len(chunks))]
        long_gaps = [g for g in gaps if g[0] > 1.0]
        w(f"pauses > 1 s   : {len(long_gaps)}" + (f" (longest {max(long_gaps)[0]:.1f} s)" if long_gaps else ""))
        for g, off in sorted(long_gaps, reverse=True)[:10]:
            w(f"    {g:6.1f} s before byte {off:,}")
        stop_off, why = stop_point(raw, chunks)
        w(f"app would stop : {why}")
        if stop_off < len(raw):
            w(f"  ** the app and moxy_dump.py would MISS the last {len(raw) - stop_off:,} bytes **")
    else:
        stop_off = len(raw)
        w("chunks         : (no timing: analysing a saved raw file)")
    prompts = [m.start() for m in re.finditer(rb">", raw)]
    w(f"'>' characters : {len(prompts)}")
    for p in prompts[:12]:
        w(f"    at byte {p:,}: ...{esc(raw[max(0, p - 50):p])}[>]{esc(raw[p + 1:p + 30])}...")
    w("")

    rows, rejected = parse_rows(raw, year, today)
    w("== Lines ==")
    w(f"data rows      : {len(rows):,}")
    w(f"other lines    : {len(rejected):,} (not log rows; first 10 below)")
    for line in rejected[:10]:
        w(f"    {esc(line.encode('latin-1', 'replace'))[:120]}")
    if rows:
        ts = sorted(r[0] for r in rows)
        w(f"date range     : {ts[0]:%Y-%m-%d %H:%M:%S} -> {ts[-1]:%Y-%m-%d %H:%M:%S}")
    w("")

    sessions = split_sessions(list(rows), gap)
    kept = [s for s in sessions if len(s) >= min_rows]
    w(f"== Sessions in the FULL download: {len(kept)} kept, {len(sessions) - len(kept)} dropped (< {min_rows} rows) ==")
    L.extend(describe(sessions, min_rows))
    if sessions:
        near = []
        allrows = sorted(rows, key=lambda r: r[0])
        for a, b in zip(allrows, allrows[1:]):
            d = (b[0] - a[0]).total_seconds() / 60
            if 2 <= d <= gap:
                near.append((a[0], d))
        if near:
            w(f"  pauses of 2-{gap:g} min INSIDE sessions (separate recordings merged into one?): {len(near)}")
            for t, d in near[:10]:
                w(f"    {d:5.1f} min after {t:%Y-%m-%d %H:%M:%S}")
    w("")

    if stop_off < len(raw):
        trows, _ = parse_rows(raw[:stop_off], year, today)
        tsess = [s for s in split_sessions(list(trows), gap) if len(s) >= min_rows]
        w(f"== Sessions the app would have saved (bytes 0-{stop_off:,}): {len(tsess)} ==")
        L.extend(describe(tsess, min_rows))
        w("")

    w("== Verdict ==")
    if stop_off < len(raw):
        w("The download stops too early: the stop rule fires before the sensor has sent everything.")
    elif len(sessions) > len(kept):
        w("Everything was downloaded. Some recordings are shorter than the minimum rows and are dropped.")
    else:
        w("Everything was downloaded and every session is kept. If recordings are still missing, they are")
        w("either merged (pauses inside sessions, above) or no longer on the sensor (memory overwritten).")
    return "\n".join(L) + "\n"


# ----------------------------------------------------------------------------
def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--port")
    ap.add_argument("--list", action="store_true")
    ap.add_argument("--raw", help="analyse a saved raw_gd_*.txt instead of reading the sensor")
    ap.add_argument("--analyse", help="re-analyse an existing probe_* folder")
    ap.add_argument("--out", default=".", help="where to create the probe_* folder")
    ap.add_argument("--listen", type=float, default=30.0, help="stop after this many seconds of silence")
    ap.add_argument("--max-total", type=float, default=1800.0, help="give up after this many seconds")
    ap.add_argument("--year", type=int, default=dt.date.today().year)
    ap.add_argument("--today", help="YYYY-MM-DD (default: today)")
    ap.add_argument("--gap", type=float, default=30.0)
    ap.add_argument("--min-rows", type=int, default=30)
    args = ap.parse_args()
    today = dt.date.fromisoformat(args.today) if args.today else dt.date.today()

    if args.list:
        for p in list_ports.comports():
            print(f"{p.device:28s} {p.description}   {p.hwid}")
        return

    if args.raw:
        report = analyse(Path(args.raw).read_bytes(), [], None, args.year, today, args.gap, args.min_rows)
        print(report)
        return

    if args.analyse:
        d = Path(args.analyse)
        raw = (d / "raw_gd_full.bin").read_bytes()
        with (d / "chunks.csv").open() as f:
            chunks = [(float(r["t"]), int(r["offset"]), int(r["length"])) for r in csv.DictReader(f)]
        info = json.loads((d / "info.json").read_text())
    else:
        port = args.port or find_port()
        print(f"moxy_probe.py - opening {port} @ {BAUD} (read-only) ...")
        info, raw, chunks = capture(port, args.listen, args.max_total)
        d = Path(args.out).expanduser() / f"probe_{dt.datetime.now():%Y%m%d_%H%M%S}"
        d.mkdir(parents=True)
        (d / "raw_gd_full.bin").write_bytes(raw)
        with (d / "chunks.csv").open("w", newline="") as f:
            wr = csv.writer(f)
            wr.writerow(["t", "offset", "length"])
            wr.writerows(chunks)
        (d / "info.json").write_text(json.dumps(info, indent=2))

    report = analyse(raw, chunks, info, args.year, today, args.gap, args.min_rows)
    (d / "report.txt").write_text(report)
    print(report)
    print(f"Saved in {d}")


if __name__ == "__main__":
    main()

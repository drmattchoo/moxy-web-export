"""Tests for tools/moxy_probe.py against a simulated sensor.

Run from the repository root:  python3 -m unittest tests/test_probe.py
"""
import datetime as dt
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tests"))
from fake_moxy import FakeMoxy  # noqa: E402

GD = (ROOT / "tests" / "fixtures" / "ringbuffer.txt").read_bytes()


def probe(port, out, listen="3", *extra):
    cmd = [sys.executable, str(ROOT / "tools" / "moxy_probe.py"), "--port", port, "--out", out,
           "--listen", listen, "--year", "2026", "--today", "2026-10-29", *extra]
    res = subprocess.run(cmd, capture_output=True, text=True, timeout=120)
    if res.returncode:
        raise AssertionError(res.stdout + res.stderr)
    folder = next(Path(out).glob("probe_*"))
    return folder, (folder / "report.txt").read_text()


class ProbeTest(unittest.TestCase):
    def run_scenario(self, scenario, listen="3"):
        fake = FakeMoxy(GD, scenario).start()
        try:
            with tempfile.TemporaryDirectory() as out:
                folder, report = probe(fake.port, out, listen)
                raw = (folder / "raw_gd_full.bin").read_bytes()
        finally:
            fake.stop()
        self.assertEqual(set(fake.sent), {"", "ver", "time", "batt", "um", "gd", "exit"}, "read-only commands")
        return raw, report

    def test_normal_download_is_complete(self):
        raw, report = self.run_scenario("normal")
        self.assertEqual(raw, GD)
        self.assertIn("Sessions in the FULL download: 4 kept, 1 dropped", report)
        self.assertIn("app would stop : end prompt '>' at byte 7,765", report)
        self.assertNotIn("MISS", report)
        self.assertIn("Everything was downloaded", report)

    def test_pause_is_reported_as_early_stop(self):
        raw, report = self.run_scenario("pause", listen="10")
        self.assertEqual(raw, GD)
        self.assertRegex(report, r"app would stop : \d\.\d s of silence at byte")
        self.assertIn("would MISS the last", report)
        self.assertIn("The download stops too early", report)

    def test_mid_prompt_is_reported_as_early_stop(self):
        raw, report = self.run_scenario("midprompt")
        self.assertEqual(len(raw), len(GD) + 3)
        self.assertIn("would MISS the last", report)
        self.assertIn("'>' characters : 2", report)

    def test_clock_offset(self):
        now = dt.datetime.now()
        slow = now - dt.timedelta(minutes=5)
        clock = f"{slow.month}-{slow.day},{slow.hour}:{slow.minute}:{slow.second}"
        fake = FakeMoxy(GD, "normal", clock=clock).start()
        try:
            with tempfile.TemporaryDirectory() as out:
                _, report = probe(fake.port, out)
        finally:
            fake.stop()
        self.assertRegex(report, r"clock offset : -3\d\d s \(-5\.\d min.*more than 2 minutes")

    def test_never_sends_erase(self):
        import importlib.util
        spec = importlib.util.spec_from_file_location("moxy_probe", ROOT / "tools" / "moxy_probe.py")
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        self.assertNotIn("cd", mod.ALLOWED)
        con = mod.Console(ser=None)
        with self.assertRaises(RuntimeError):
            con.send("cd")

if __name__ == "__main__":
    unittest.main()

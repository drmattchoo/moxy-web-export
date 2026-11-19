"""A simulated Moxy console on a pseudo-terminal, for testing serial tools.

    fake = FakeMoxy(gd_bytes, scenario="pause")
    fake.start()          # fake.port is a device path pyserial can open
    ...
    fake.stop()

Scenarios for the gd reply:
  normal     - the whole dump, then silence
  pause      - half the dump, 7 s of silence, the rest
  midprompt  - half the dump, an extra CRLF ">" , 1 s, the rest
"""
import os
import threading
import time
import tty


class FakeMoxy:
    def __init__(self, gd, scenario="normal", clock="11-19,9:58:3"):
        self.gd, self.scenario, self.clock = gd, scenario, clock
        self.sent = []
        self.master, slave = os.openpty()
        tty.setraw(slave)
        self.port = os.ttyname(slave)
        self._slave = slave
        self._run = True
        self._thread = threading.Thread(target=self._loop, daemon=True)

    def start(self):
        self._thread.start()
        return self

    def stop(self):
        self._run = False
        self._thread.join(2)
        os.close(self.master)
        os.close(self._slave)

    def _write(self, data, chunk=512, delay=0.01):
        for i in range(0, len(data), chunk):
            os.write(self.master, data[i:i + chunk])
            time.sleep(delay)

    def _reply(self, cmd, body):
        self._write(f"{cmd}\r\n{body}\r\n>".encode() if body else f"{cmd}\r\n>".encode())

    def _loop(self):
        line = b""
        while self._run:
            try:
                b = os.read(self.master, 1)
            except OSError:
                return
            if b != b"\r":
                line += b
                continue
            cmd, line = line.decode().strip(), b""
            self.sent.append(cmd)
            if cmd == "":
                self._write(b"\r\n>")
            elif cmd == "ver":
                self._reply(cmd, "Moxy FW 2.1.7\r\nSN 00000")
            elif cmd == "time":
                self._reply(cmd, self.clock)
            elif cmd == "batt":
                self._reply(cmd, "3.94 V")
            elif cmd == "um":
                self._reply(cmd, "1")
            elif cmd == "gd":
                half = self.gd.rfind(b"\r\n", 0, len(self.gd) // 2) + 2
                if self.scenario == "pause":
                    self._write(self.gd[:half]); time.sleep(7); self._write(self.gd[half:])
                elif self.scenario == "midprompt":
                    self._write(self.gd[:half] + b"\r\n>"); time.sleep(1); self._write(self.gd[half:])
                else:
                    self._write(self.gd)
            elif cmd == "exit":
                self._write(b"exit\r\n")
            else:
                self._reply(cmd, "?")

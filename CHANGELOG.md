# Changelog

## v1.1 — 2026-11-19

- Sensor clock: `device_info` records `computer_clock` and `clock_offset_seconds`; the session table adds a "Start, corrected" column when the clock is more than 2 minutes off. The user manual has a new section 4 with the clock rule and resync process.
- The session table says how many short recordings (under the minimum rows) were left out, and shows same-day end times without the date so the table fits laptop screens.
- `tools/moxy_probe.py`: read-only diagnostic download for troubleshooting on a computer with the sensor, with `tools/setup-mac.sh` and tests against a simulated sensor.
- User manual (`docs/Moxy-Data-Export-User-Manual.pdf`) with screenshots and a printable checklist, built from `docs/manual.html` by `npm run manual`.

## v1.0 — 2026-10-29

First release.

- Single-page app (`index.html`) that downloads the Moxy on-board log over Web Serial and writes it with the File System Access API. Works offline once loaded, with no install.
- Writes the same files as `moxy_dump.py` v1.0: `raw_gd_<stamp>.txt`, `device_info_<stamp>.txt` and one `session_<date>_<time>.csv` per session.
- Session details form with code validation and a live folder name. Refuses to use an existing folder and never overwrites a file.
- Shows firmware, sensor clock beside computer clock (flagged when more than 2 minutes apart), battery and update mode.
- Guarded erase: available only after this page saved a complete download with at least one session, needs `erase` typed, and checks the firmware reply matches the downloaded sensor.
- Advanced settings for session gap and minimum rows; timestamped console log that can be saved.
- Demo mode (`?demo=1`) with a simulated sensor.
- Tests: byte-for-byte parser parity against `moxy_dump.py` v1.0 (included), and a Playwright run of the whole demo flow.

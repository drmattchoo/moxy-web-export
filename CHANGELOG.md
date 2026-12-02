# Changelog

## v2.0.0, 2 December 2026

Rewritten from scratch against `REQUIREMENTS.md` (2 December 2026). Replaces v1.1, which copied `moxy_dump.py`'s filtering.

- **Nothing dropped silently.** Every line of the raw download is classified (data, could not be read, other text, delimiter, echo, prompt, blank). Lines that look like data but cannot be read are listed on screen and in the check report with line number, text and reason.
- **Short sessions are exported** (`session_…_short.csv`) and listed. v1.x and `moxy_dump.py` dropped sessions under 30 rows: the likely cause of the missing 28 October export (not yet confirmed on the real file).
- **More tolerant reading:** spaces and quotes around the date and time, a stray `>`, missing fields, extra fields (kept in the all-rows file).
- **All-rows file** with every row, its session and its raw-file line.
- **Accounting check** after every export, using row counts read back from the saved files; rows per calendar day; written to `check_report_<stamp>.txt` with the SHA-256 of the raw file.
- **Download end rule:** ends only after the end prompt and a quiet period; data after an apparent end is kept and reported; incomplete downloads are saved and flagged.
- **Year rule** allows for a sensor clock ahead of the computer; rows moved to the previous year are counted; 29 February in a non-leap year is reported, never dropped.
- **Erase** additionally reads the sensor again and erases only if it holds exactly the saved rows.
- **Open a saved raw file**: re-process an earlier download without the sensor into a new folder.
- **Command-line checker** `tools/check-raw.mjs` for real raw files.
- Messages for IT-policy blocks; warning before closing the page with unsaved data; "Stop download" button.
- New tests: unit, compatibility with `moxy_dump.py`, protocol against a simulated sensor, end-to-end in Chromium including layout at 1280/400 px light and dark. New user manual.
- Removed: `moxy-core.js`, `tools/moxy_probe.py` (diagnostic download; superseded by the raw file, console log and `tools/check-raw.mjs`).

# Changelog

## v2.1.1, 3 December 2026

- **Connecting:** if the port will not open, the page tries twice more, one second apart (the computer can hold the port for a moment after the sensor is plugged back in). A port this page itself left open is closed and reopened instead of being reported as in use.
- The "in use by another program" message now adds what to try next, and says when the chosen port is not a USB port (so probably not the Moxy). The browser's own error and the chosen port's USB ids are written to the console log.

## v2.1.0, 3 December 2026

Builds on v2.0.1. Checked against a second real download from the lab's sensor (20 November 2026, made with moxy-web v1.2; the file is study data and is not in the repository): 609 lines, 605 data rows, accounting check passed, rows identical to `moxy_dump.py` and to v1.2.

- Gaps inside sessions (no rows stored for longer than twice the usual 2 s) are counted on screen and listed in the check report. The 20 November download had 36.
- The check report shows the sensor's column header line.
- Clock differences over an hour are shown in hours.
- The simulated sensor and the demo data follow the real layout: no echo, leading CR LF, column header line, five fields with Session Ct, the real `time`, `batt` and `um` reply layouts, gaps inside recordings.
- New synthetic fixture `tests/fixtures/realformat.txt` with the real file's structure, and `tests/real.test.mjs`, which checks every real download placed in the git-ignored `tests/real/` folder.
- Known issue: the two real clock readings disagree on the order of day and month (see README, "Seen in real downloads").

## v2.0.1, 3 December 2026

Fixes from the first download from the lab's sensor (firmware 2000195 v1.3, on a Mac).

- **Column header line no longer fails the check.** The sensor sends `mm-dd,hh:mm:ss,SmO2 Live,SmO2 Averaged,THb,Lap,Session Ct` before the rows. It was listed as a line that could not be read, so every real download failed the accounting check and said not to erase. It is now counted as a column header line.
- **Reset sensor clock.** A clock that reads 1970 (counting from power-up) is reported as reset. No "Start, corrected" times are given, because today's offset says nothing about the clock when earlier sessions were recorded. Before, every session was "corrected" to 2083.
- **Sensor clock reply read as year-day-month** when the sensor labels it `yyyy-dd-mm` (as the lab unit does).
- **Battery reply no longer truncated** ("ery value: 964"). The echoed command is removed only when it is the first line of the reply. Same fix in `moxy_dump.py`.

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

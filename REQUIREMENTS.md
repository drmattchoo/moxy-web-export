# Moxy Data Export: requirements

A requirements specification for a tool that exports **all** stored data from a USB Moxy muscle-oxygen sensor. It describes what the tool must do, not how to build it. It is written to be handed to a developer starting from scratch.

Version of this document: 2 December 2026.

---

## 1. Purpose

The physiology lab uses older **USB Moxy muscle-oxygen (NIRS) sensors**. Each sensor stores its recordings in internal memory. Staff need to copy **every stored reading** off the sensor onto a computer as CSV files, then store them under the study's data protocol.

The single most important requirement:

> **Every data row the sensor sends must end up in the exported CSV files, or be reported on screen by line and date. No row may ever be dropped silently.**

Everything else is secondary to this.

## 2. Users

- Research assistants and students in a university physiology lab. They are not technical.
- The tool is part of a faculty data-handling protocol, so correctness, traceability and plain wording matter more than features.
- Users may be on a lab laptop at arm's length, possibly at the end of a long testing session.

## 3. Platform and delivery

| # | Requirement |
|---|---|
| P1 | Runs on **Mac** (Apple Silicon and Intel) and **Windows 10/11** computers. Tablets and phones are not required. |
| P2 | **Nothing to install** for everyday users. A web page in **Google Chrome or Microsoft Edge** (desktop) is the expected form, using the browser's serial-port and folder-saving features. If either feature is missing, the page shows only: "Open this page in Google Chrome or Microsoft Edge on a computer." No broken interface. |
| P3 | Hosted on **GitHub Pages** (repository `drmattchoo/moxy-web-export`). Works **offline** once loaded. Sensor data never leaves the computer; nothing is uploaded. |
| P4 | One self-contained page is preferred, so it can also be saved and opened locally. |
| P5 | No pop-up dialogs (`alert`, `confirm`, `prompt`). All confirmations are part of the page. |
| P6 | University-managed PCs may block serial access or folder saving by policy. The tool must say so in plain words when that happens, not show a misleading message. |

## 4. The sensor (interface facts)

These facts come from the lab's reference Python script `moxy_dump.py` v1.0 and the open-source GoldenCheetah Moxy driver (`MoxyDevice.cpp`). **On the lab's own sensor they are confirmed only as far as real downloads have produced raw files.** Check each against a real download early (section 15).

### 4.1 Connection
- USB virtual serial (COM) port, **115200 baud, 8 data bits, no parity, 1 stop bit**. DTR and RTS set on after opening (pyserial's defaults).
- Only one program can use the port at a time. GoldenCheetah, the Python script, or a virtual machine holding the port blocks the tool.

### 4.2 Console
- Plain-text console. Commands end with a carriage return (`\r`) only. Each reply ends with the prompt character `>`.
- The sensor echoes the command at the start of its reply.
- **Wake:** send `\r` and wait for a reply ending in `>` (ignoring trailing whitespace), or 2 s of silence. Try up to 5 times.
- About 100 ms pause before each command.

### 4.3 Commands the tool may send

| Command | Purpose |
|---|---|
| `\r` | Wake / get prompt |
| `ver` | Firmware version (may span several lines) |
| `time` | Sensor clock (format not yet confirmed on the lab's unit) |
| `batt` | Battery |
| `um` | Update mode |
| `gd` | **Get data**: streams the whole stored log |
| `exit` | Leave the console. Send before closing the port. |
| `cd` | **Erases all stored data.** Only through the guarded erase flow (section 11). |

**No other command may be sent.** No documented command sets the sensor clock.

### 4.4 The download (`gd`)
- The reply is every stored line, then a final `>` prompt. GoldenCheetah treats a line **starting** with `>` as the end; `moxy_dump.py` stops when the last bytes end with `>`, or after 5 s of silence.
- Whether the sensor ever pauses or sends `>` before the true end has **not been observed**. The tool must not stop early: keep reading until the end prompt **and** a short quiet period. Treat any data arriving after an apparent end as part of the download, and report it.
- **Every byte received must be saved unchanged** as the raw file (section 8).

### 4.5 The stored log format
- Each data line: `M-D,h:m:s,SmO2_live,SmO2_avg,THb,lap[,extra]`, for example `10-27,9:5:3,61,62,12.31,0`.
  - **Month-day only, no year.** Date and time parts are **not zero-padded**.
  - Usually 4 fields after the time, sometimes 5 (`extra`), possibly more.
  - Fields may carry spaces or double quotes around them.
- The log also contains non-data lines: the echoed `gd`, delimiter lines of only commas and spaces (`,,,,,` and ` ,,,,,`), the final `>`, and possibly other text.
- The memory is a **ring buffer**: lines arrive out of time order (newest data may come before oldest). Rows must be sorted by time.
- Line endings are normally CRLF. Bytes outside ASCII may occur.
- **Known gap:** the real lines from the lab's sensor have not yet been compared with this description (see section 14).

## 5. Core requirement: complete extraction

| # | Requirement |
|---|---|
| C1 | Save the raw download unchanged, every byte (section 8). |
| C2 | Every line in the raw file is accounted for and classified: data row, delimiter, echo, prompt, blank, or **unrecognised**. |
| C3 | Every data row is written to at least one CSV file. |
| C4 | A line that looks like data but cannot be read (for example a damaged date or an unexpected layout) is **never skipped silently**. It is listed on screen and in a saved report, with its line number and text. |
| C5 | After every export, the page shows an **accounting check**: data rows in the raw file = rows written to CSV files, plus rejected lines listed. Any mismatch is shown in red and blocks erasing. |
| C6 | The page shows **rows per calendar day** found in the raw file, so the user can see at a glance that, for example, 27 Oct, 28 Oct and 18 Nov are all present. |
| C7 | The same check must be possible on a raw file already saved on the computer, without the sensor (section 9). |

## 6. Turning lines into rows

| # | Requirement |
|---|---|
| R1 | Accept the data line format in 4.5, tolerating: leading/trailing whitespace; spaces around commas; quotes around fields; a stray `>` before a line; non-padded numbers; missing or extra fields. |
| R2 | Keep field text exactly as the sensor wrote it, after trimming whitespace and surrounding quotes. Do not convert or round numbers. |
| R3 | Rows with an impossible date or time (e.g. 2-30, 13-01, 25:00:00) are reported as rejected, with line number. |
| R4 | Duplicate timestamps are kept, in raw-file order. |

## 7. Dates, years and sessions

### 7.1 Year
- The user enters **Year of recording** (default: current year).
- If that year makes a row's date later than "today", the row gets the previous year. "Today" must allow for a sensor clock that is ahead of the computer, so recent rows are not pushed back a year.
- 29 February in a non-leap assumed year: report it, never drop it silently.
- Every row moved to the previous year is counted and shown.

### 7.2 Sessions
- Splitting the log into sessions is a **convenience for the user, not a filter**.
- A new session starts when consecutive rows are more than **30 minutes** apart (setting under Advanced).
- **Short sessions** (under a minimum row count, default 30, setting under Advanced) must **still be exported**, either as their own clearly named files or in the same way as other sessions with a "short" label. They are listed in the session table. They are never discarded.
- In addition to per-session files, export **one file with every row** (all sessions, sorted by time), so nothing depends on the session split.

## 8. Output files

### 8.1 Folder
- The user picks a parent folder once. The tool remembers it and asks for permission again on later visits.
- Each export creates a new subfolder **`YYYY-MM-DD_STUDY_PARTICIPANT`** from the form (section 10).
- If that folder already exists, refuse and ask for a different participant code or date. **Never overwrite** any file or folder.

### 8.2 Files in the subfolder

`<stamp>` = local time of the download, `YYYYMMDD_HHMMSS`.

| File | Contents |
|---|---|
| `raw_gd_<stamp>.txt` | Exact bytes received after `gd`, unmodified. |
| `device_info_<stamp>.txt` | Lines, in this order: `firmware: …`, `device_clock: …`, `battery: …`, `update_mode: …`, `port: <USB vendor/product id>`, `script: <tool name and version>`, `downloaded_at: <local ISO time>`, `computer_clock: <local ISO time when the sensor answered "time">`, `clock_offset_seconds: <sensor minus computer, signed, or "unknown">`. The first seven lines match `moxy_dump.py`. |
| `session_<YYYY-MM-DD>_<HHMMSS>.csv` | One per session, named by its first row's date and time. |
| Short-session files (or labelled sessions) | As 7.2. |
| All-rows file | Every row, sorted by time. |
| Check report | The accounting check (C5), rows per day (C6), rejected lines (C4), rows moved a year back, settings used, tool version. |

### 8.3 Session CSV format (compatible with `moxy_dump.py`)

```
# <firmware, line breaks replaced by " | "> | <tool name and version>
# year assumed from --year / today's date; device log stores mm-dd only
date,time,smo2_live,smo2_avg,thb,lap,extra
2026-10-27,09:05:01,62,62,12.33,0,
```
- Dates `YYYY-MM-DD`, times `HH:MM:SS`, zero-padded. Line endings `\n`. UTF-8.
- The second comment line is kept word for word so files from either tool are read the same way.
- Times are the **sensor's** times, never shifted (section 12).
- **Compatibility means the same format, not the same filtering.** `moxy_dump.py` silently drops lines it cannot parse and sessions under 30 rows. The new tool must not copy that behaviour.

## 9. Re-process a saved raw file

- The page offers **"Open a saved raw file"**. It runs the same row extraction, checks and session split on a `raw_gd_*.txt` already on the computer, without the sensor, and writes a new export folder.
- This lets staff re-export old downloads after a fix, and lets anyone check a download without the hardware.

## 10. User flow (one screen, top to bottom)

Each step is visibly locked until the one before it is done.

1. **Session details.** Session date (default today), study code, participant code, year of recording (default current year). Codes: letters, numbers and hyphens only. Under the form: "Use codes only. No names or hospital numbers." Show the folder name live.
2. **Save folder.** Choose once; afterwards show the remembered folder with a "Change" link, and "Allow access" if permission is needed again.
3. **Connect sensor.** Opens the browser's port picker. On success show firmware, sensor clock, computer clock, the difference (section 12), battery and update mode.
4. **Download.** Live byte count. Then the session table (start, end, duration, rows, first and last SmO2, short label), the rows-per-day summary and the accounting check. Then save the files.
5. **Result.** "Saved N sessions (M rows) to <folder>", the list of files, and a reminder: compare start times and durations with the paper session log, then copy the folder to study storage.
6. **Erase sensor** (collapsed, warning style; section 11).
7. **Advanced** (collapsed). Session gap, minimum rows for "short", quiet time that ends a download, and a read-only **console log** of every command and reply with timestamps, which can be saved as `console_<stamp>.txt`.

Disconnect cleanly when the page closes or the sensor is unplugged. Warn before closing the page during a download or before files are saved.

## 11. Erase (guarded)

Erase is enabled only when **all** of these hold, in the same page session:
- a download has been saved successfully;
- the download ended with the sensor's end prompt;
- the accounting check passed with no rejected lines and no mismatch;
- at least one session was found.

Then:
- The user must type `erase` into a box before the button activates.
- Before sending `cd`, the tool confirms it is the same sensor (same firmware reply), and ideally that it still holds exactly the rows that were saved. If not, it erases nothing.
- Sequence: wake, `cd`, read reply, wait 3 s, `exit`. Report the result.
- After one erase, the button locks again.

## 12. Sensor clock

- The sensor stamps rows with its **own clock**, which drifts and may be minutes or hours off.
- On every connect: read `time`, record the computer's clock at the same moment, show both, and show the difference in minutes ("sensor is 3.2 minutes behind the computer").
- **Rule:** a difference of **2 minutes or less** is fine. **More than 2 minutes** is shown in red with what to do. If the reply cannot be read, say so, show the raw reply, and ask the user to compare by eye.
- Record `computer_clock` and `clock_offset_seconds` in `device_info` (8.2).
- When the difference is over 2 minutes, the session table adds a "Start, corrected (approx.)" column: sensor start minus offset.
- **Never change times in the CSV files.** Corrections belong in analysis: computer time ≈ sensor time − `clock_offset_seconds`, valid only if the clock was not reset between recording and download.
- **The tool does not set the sensor clock** (no documented command). The process for staff (to appear in the manual):
  1. Keep the computer's clock on "Set time automatically".
  2. Check the sensor clock at the start of each testing day (connect only).
  3. Download **before** resetting the clock, so the offset is saved with those recordings.
  4. Reset the clock with Moxy's own set-up software, then connect again to confirm.

## 13. Messages (plain words, with what to do next)

| Situation | Message |
|---|---|
| Browser lacks serial or folder access | Open this page in Google Chrome or Microsoft Edge on a computer. |
| User closes the port picker | No sensor selected. Click Connect sensor and choose the Moxy. |
| Port busy / cannot open | The sensor is in use by another program. Close GoldenCheetah or any virtual machine, then try again. |
| No prompt after wake | The sensor did not answer. Unplug it, press its button once, plug it back in and try again. Use a data cable, not a charge-only cable. |
| Sensor unplugged | The sensor was unplugged. Plug it back in and click Connect sensor. |
| Download ended without the end prompt | The download stopped before the sensor said it had finished. The files were saved, but do not erase the sensor. Connect and download again. |
| Accounting check fails | Some lines could not be read. They are listed below and in the check report. Do not erase the sensor; send the folder to the maintainer. |
| 0 sessions | No recordings were found. The raw file was saved; send it to the maintainer. Do not erase the sensor. |
| Folder exists | A folder with this name already exists. Change the participant code or date. |
| Folder permission lost | Allow access to the save folder again. |
| Serial or folder access blocked by IT policy | Your computer's settings block this page from using the sensor (or saving files). Ask IT to allow it for this site. |

## 14. Known problem this rewrite must solve

On the lab's real sensor (November 2026):
- The **raw file contains rows for 28 October**, but **no CSV was produced for 28 October**. Rows for 27 October and 18 November were exported. This happened in v1.1 and in a colleague's v1.2.
- The cause was not established, because the raw file was never analysed. Candidates: the 28 October lines differ in format from the expected pattern and are skipped; the recording has fewer than 30 rows and was dropped as "short"; the rows were assigned another year or merged into another session.
- Earlier, a screenshot appearing to show "only four sessions" came from **demo mode**, not the sensor (section 16).

**Acceptance for the rewrite:** using that real `raw_gd_*.txt` file, every row dated 28 October appears in the exported CSV files, and the accounting check shows zero unaccounted rows.

## 15. Testing and acceptance

| # | Requirement |
|---|---|
| T1 | **Before building the row extraction, obtain real raw files from the lab's sensor** (the one in section 14, plus any others) and design against them. Do not rely only on invented test data. |
| T2 | For every real raw file: data rows in raw = rows across exported CSVs; rows per day match the paper session log. |
| T3 | Compatibility test against `moxy_dump.py` v1.0 (in the repository): for every row both tools keep, the CSV rows are identical. Rows the script drops must still appear in the new tool's output. |
| T4 | Synthetic test files covering: out-of-order ring buffer; delimiter lines; non-padded times; 4, 5 and more fields; quotes and spaces; a stray `>`; dates later than today (year rollover) and a session crossing New Year; two sessions more than 30 minutes apart; a short session; impossible dates; garbage and non-ASCII lines. |
| T5 | Simulated sensor for testing without hardware: answers the full command sequence, sends bytes in irregular chunks with delays, and can simulate a mid-download pause, an early `>`, and an unplug. |
| T6 | End-to-end browser test of the whole flow with the simulated sensor, including erase locking and every message in section 13. |
| T7 | Layout check at 1280 px and 400 px wide, light and dark mode, no horizontal page scroll. |
| T8 | **Real-sensor test on a Mac and on Windows** before the page replaces the current one: full download, compare with `moxy_dump.py` on the same sensor, confirm the `time` reply format and the clock difference. |

## 16. Demo mode

- A demo mode (e.g. `?demo=1`) with a simulated sensor, for training and testing without hardware.
- It must be **impossible to mistake for real data**:
  - a banner "Demo mode: simulated sensor" that stays visible while scrolling;
  - export folders named `DEMO_YYYY-MM-DD_STUDY_PARTICIPANT`;
  - "Simulated sensor" shown in place of the firmware, and in every file's first line;
  - erase disabled.
- The port picker never opens in demo mode; the page says so.

## 17. Privacy and data handling

- Codes only in all fields and file names: no participant names or hospital numbers.
- No data is sent anywhere; no analytics.
- The tool never deletes or overwrites files on the computer.
- Remind users that Desktop or Documents folders may be synced to cloud storage (e.g. OneDrive, iCloud); the study protocol decides where exports may be saved.

## 18. Design and accessibility

- Calm, clinical, readable at arm's length. One accent colour (deep haemoglobin red, about `#8e1c2b`; a lighter tone in dark mode). Light and dark mode follow the system setting.
- Atkinson Hyperlegible for text, IBM Plex Mono for data, embedded so the page works offline, with system fallbacks.
- Large primary buttons; locked steps visibly locked; full keyboard use with visible focus; respect reduced-motion settings; no emoji.
- Header: "Moxy Data Export", version label, one-line description. Footer: version and a link to the README.

## 19. Documentation to deliver

- README: what it is, supported browsers, deployment to GitHub Pages (Settings → Pages → deploy from branch `main`, root), how to run tests, demo mode, the sensor facts in section 4.
- User manual (PDF) for research assistants: each step with screenshots, checking and storing files, the clock rule and process, erasing, every message, demo mode, and a one-page printable checklist.
- CHANGELOG starting at the new version.

## 20. Open questions to settle early

1. What do the 28 October lines in the real raw file look like, compared with lines that export correctly? (Section 14.)
2. What is the exact format of the sensor's `time` reply?
3. How many rows per second or minute does the sensor store in the lab's update mode, so the "short session" threshold makes sense?
4. Can the sensor be read twice in one connection (a second `gd`) safely, for a read-twice comparison?
5. Does the lab's Moxy firmware offer any console command to set the clock? (Only to be tested with the maintainer's agreement.)
6. Should exports of the same participant on the same day (a second download) be allowed under a suffix such as `-R2`?

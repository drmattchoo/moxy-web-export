# Moxy Data Export

A web page that copies **every** stored reading from an older **USB Moxy muscle-oxygen (NIRS) sensor** into CSV files on the computer. Nothing to install, nothing uploaded. Version 2.1.0, rewritten from scratch against [`REQUIREMENTS.md`](REQUIREMENTS.md).

The rule it is built around: every data line the sensor sends ends up in the CSV files, or is listed on screen and in a saved check report by line number. Nothing is dropped without being counted and shown.

- **User manual** (research assistants): [`docs/Moxy-Data-Export-User-Manual.pdf`](docs/Moxy-Data-Export-User-Manual.pdf), with a one-page checklist.
- **Changes:** [`CHANGELOG.md`](CHANGELOG.md).

## Supported browsers

**Google Chrome or Microsoft Edge on a desktop computer** (Mac, Apple Silicon or Intel; Windows 10/11). The page uses Web Serial and the File System Access API, which only these browsers have, over HTTPS or `localhost` (or opened as a local file). In any other browser the page shows only: "Open this page in Google Chrome or Microsoft Edge on a computer."

`index.html` is self-contained (code, fonts, demo data), so it works offline once loaded and can be saved and opened locally. On university-managed PCs, IT policy may block serial access or folder saving; the page says so in plain words.

## Deploy to GitHub Pages

1. Push to `main` of `drmattchoo/moxy-web-export`.
2. On GitHub: **Settings → Pages → Build and deployment → Source: Deploy from a branch**, branch **`main`**, folder **`/ (root)`**, **Save**.
3. After a minute the page is at `https://drmattchoo.github.io/moxy-web-export/`.

Only `index.html` is used at runtime.

## What the page does

One screen, seven steps; each is locked until the one before is done.

1. **Session details**: session date, study code, participant code (letters, numbers, hyphens), year of recording. Shows the folder name `YYYY-MM-DD_STUDY_PARTICIPANT`.
2. **Save folder**: chosen once, remembered (IndexedDB); "Allow access" when the browser asks again.
3. **Connect sensor**: firmware, sensor clock beside computer clock and the difference, battery, update mode. Also **Open a saved raw file** (re-process without the sensor).
4. **Download**: live byte count; then the accounting check, the session table and rows per day; files saved.
5. **Result**: "Saved N sessions (M rows) to …", the file list, and the reminder to compare with the paper log.
6. **Erase sensor** (guarded, see below).
7. **Advanced**: session gap, minimum rows for "short", download quiet time and silence limit, console log.

### Files written

A new folder per export (never overwritten; refused if it exists). `<stamp>` is the local download time `YYYYMMDD_HHMMSS`.

| File | Contents |
|---|---|
| `raw_gd_<stamp>.txt` | Every byte received after `gd`, unchanged. Written first. |
| `device_info_<stamp>.txt` | `firmware`, `device_clock`, `battery`, `update_mode`, `port` (USB vendor/product id), `script`, `downloaded_at` (same order as `moxy_dump.py`), then `computer_clock`, `clock_offset_seconds` (sensor minus computer, signed, or `unknown`). |
| `session_<YYYY-MM-DD>_<HHMMSS>.csv` | One per session, same format as `moxy_dump.py`. |
| `session_<…>_short.csv` | A session under the minimum rows (default 30). Exported, never dropped. |
| `all_rows_<stamp>.csv` | Every row sorted by time, same columns plus `more_fields` (fields beyond the fifth, joined with `;`), `session`, `raw_line`. |
| `check_report_<stamp>.txt` | Accounting check, rows per day, sessions, every line that could not be read, rows given the previous year, download timing, settings, SHA-256 of the raw file. |
| `console_<stamp>.txt` | Every command and reply with timestamps. |

Session CSV format:

```
# <firmware, line breaks replaced by " | "> | Moxy Data Export v2.1.0
# year assumed from --year / today's date; device log stores mm-dd only
date,time,smo2_live,smo2_avg,thb,lap,extra
2026-10-27,09:05:01,62,62,12.33,0,
```

Times are the sensor's own clock times and are never shifted.

### How lines become rows

Every line of the raw file (split where Python's `str.splitlines()` splits, as `moxy_dump.py` does) is classified as one of: **data**, **could not be read**, **other text** (no digits), **column header** (the sensor's `mm-dd,hh:mm:ss,SmO2 Live,…` line), **delimiter** (only commas and spaces), **echo** (`gd`), **prompt** (`>`), **blank**. The counts must add up to the line count.

- A data line is `M-D,h:m:s,…`. Accepted: surrounding whitespace, spaces around commas, quotes around fields (including date and time), a stray leading `>`, no zero padding, missing fields, extra fields. Field text is kept as written after trimming whitespace and then double quotes (exactly as `moxy_dump.py`).
- A line containing digits that is not readable data (no month-day date, no h:m:s time, impossible date such as `2-30` or `13-1`, impossible time such as `25:0:0`, 29 February in a non-leap year) is **listed as could not be read** with its line number, text and reason. The accounting check then fails and erase is blocked.
- **Year:** the year of recording, unless that makes the date later than the download date plus an allowance (one day, more if the sensor clock is ahead of the computer); then the year before. Every such row is counted and listed by line.
- Rows are sorted by time (stable, so duplicate timestamps stay in file order). A gap of more than 30 minutes starts a new session.
- Gaps inside a session (spacing over twice the usual interval, 2 s on the lab's sensor) are counted on screen and listed in the check report: times for which the sensor holds no rows.

### Accounting check

Shown after every export and written to the check report. It passes only if all lines are classified, every data row is in a session, no line was unreadable, and the session files and the all-rows file **read back from disk** each hold every data row, and the raw file reads back byte for byte. A failure is shown in red and blocks erasing.

### Erase

Enabled only after, in the same page visit, a sensor download was saved, ended with the sensor's end prompt, passed the accounting check, and found at least one session; and the sensor is still connected. The user types `erase`. The page then wakes the sensor, checks the `ver` reply matches, **reads the sensor again (`gd`) and checks it holds exactly the same data lines**, then sends `cd`, reads the reply, waits 3 s and sends `exit`. Any difference: nothing is erased. The button locks after one erase. Erase is off in demo mode.

### Sensor clock

On every connect: `time` is read, the computer clock noted at the moment of the reply, both shown with the difference. More than 2 minutes is red, and the session table adds "Start, corrected (approx.)" = sensor start − offset. An unreadable reply is shown raw with a request to compare by eye. The page never sets the clock. The staff process is in section 5 of the manual.

## Demo mode

`index.html?demo=1`: a simulated sensor serves `src/demo-log.txt` (five recordings including a 24-row recording on 28 October; sensor clock 3 min 10 s slow). A sticky banner "Demo mode: simulated sensor", folders named `DEMO_…`, "Simulated sensor" in place of the firmware and in the first line of every file, no port picker, erase off.

Scenarios for training and testing: `&scenario=` `damaged` (unreadable lines), `empty` (0 sessions), `pause` (6 s pause mid-download), `early` (early `>`), `unplug`, `busy`, `silent`, `nopick`, `policy`, `clockok`, `clockbad` (unreadable clock reply).

## Checking real raw files from the command line

```
node tools/check-raw.mjs raw_gd_20261120_101500.txt                  # print the check report
node tools/check-raw.mjs raw_gd_20261120_101500.txt --lines 28       # every line dated *-28 with its kind
node tools/check-raw.mjs raw.txt --date 2026-11-20 --year 2026 --info device_info_20261120_101500.txt --out new-folder
```

Same code as the page. Exit code 0 if the accounting check passes. Put real files in `tests/real/` (ignored by git: participant data must not be committed).

## Development

```
src/core.js       lines -> rows -> sessions -> files; accounting check; check report (pure functions)
src/sensor.js     console protocol over Web Serial; command whitelist
src/sim.js        simulated sensor and port (demo mode and tests)
src/app.js        the page
src/page.html, src/styles.css, src/demo-log.txt
tools/build.mjs   builds index.html from src/ (fonts in tools/fonts, SIL OFL)
tools/make-fixtures.mjs   synthetic test downloads in tests/fixtures/ and src/demo-log.txt
tools/check-raw.mjs       command-line checker
tools/build-manual.mjs    screenshots and docs/Moxy-Data-Export-User-Manual.pdf from docs/manual.html
moxy_dump.py      the lab's reference script v1.0, used by the compatibility test
```

After editing anything in `src/`, run `node tools/build.mjs` and commit `index.html` too (the tests fail if it is out of date).

### Tests

Needs Node 18+, Python 3 (no pyserial needed) and Playwright with Chromium (`npm install && npx playwright install chromium`).

```
npm test          # build check, then all tests
npm run test:unit # without the browser
```

- `tests/core.test.mjs` (T4): ring buffer order, delimiters, non-padded times, 4/5/more fields, quotes and spaces, stray `>`, year rollover and a session across New Year, the clock allowance, 29 February, gaps, short sessions, impossible dates, garbage and non-ASCII bytes, the accounting check, the report, file formats.
- `tests/parity.test.mjs` (T3): runs `moxy_dump.py`'s own parser on every fixture; every row it keeps is identical here, its session files are byte-identical where both tools keep the same rows, and nothing it drops is lost here. It also shows the script dropping the short 28 October recording that this tool keeps.
- `tests/sensor.test.mjs` (T5): the protocol against the simulated sensor: 8N1 + DTR/RTS, wake retries, irregular chunks, early `>`, pauses, no end prompt, unplug, stop, busy port, the command whitelist, the erase sequence.
- `tests/real.test.mjs` (T1, T2): every `raw_gd_*.txt` in `tests/real/` (git-ignored; real recordings are study data and are never committed) must have no unreadable lines, pass the accounting check, and keep every row `moxy_dump.py` keeps. Skipped when the folder is empty.
- `tests/e2e.test.mjs` (T6, T7): the whole page in headless Chromium, in demo mode and in normal mode with a simulated port: files written and compared with the core, erase locking and the second-read guard, every message in requirements section 13, re-processing a saved file, and no horizontal scroll at 1280 and 400 px in light and dark mode.

## Sensor interface (requirements section 4)

From `moxy_dump.py` v1.0 and GoldenCheetah's `MoxyDevice.cpp`, checked against one real download from the lab's sensor (20 November 2026, made with moxy-web v1.2).

- USB virtual COM port, 115200 baud, 8 data bits, no parity, 1 stop bit; DTR and RTS on after opening. One program at a time.
- Plain-text console; commands end with CR only; replies end with the prompt `>`. The specification says commands are echoed; the real sensor does not echo (see below), and the tool handles both.
- Wake: send CR, read until the reply (trailing whitespace stripped) ends with `>` or 2 s of silence; up to 5 tries. About 100 ms before each command.
- Commands sent: CR, `ver`, `time`, `batt`, `um`, `gd`, `exit`; `cd` (erase) only from the guarded erase step. Nothing else can be sent (`src/sensor.js` refuses it).
- `gd`: every byte is kept. The download ends when the data so far ends with `>` **and** then 3 s pass with nothing new (Advanced), or after 20 s of silence without a `>` (reported as incomplete), or on unplug, or Stop. Data arriving after an apparent end is kept and reported. Pauses over 1 s are reported.
- Log lines: `M-D,h:m:s,SmO2_live,SmO2_avg,THb,lap[,extra]`, month-day only, not zero-padded; a ring buffer, so out of time order.

### Seen in real downloads (20 November and 3 December 2026)

- Firmware reply: `FW Part Number: 2000195 v1.3` / ` LUT Part Number: SN0705 v0.0.4` (two lines). USB vendor 0x0403, product 0x6015 (an FTDI USB-serial chip).
- **No echo.** The `gd` reply starts with CR LF, then a **column header line** `mm-dd,hh:mm:ss,SmO2 Live,SmO2 Averaged,THb,Lap,Session Ct`, then the data lines (CR LF), a blank line and `>`. Other replies are not echoed either: `moxy_dump.py` cut "batt" out of `battery value: …` and wrote `ery value: …` (fixed in v2.0.1, also in `moxy_dump.py`).
- Five fields after the time: SmO2 Live, SmO2 Averaged (equal to Live in update mode 2, "No Smooth"), THb, Lap, **Session Ct**. In the CSV files the fifth is the `extra` column.
- `batt`: `battery value: …` / `battery state: …` (BATTERY_GOOD, BATTERY_OK). `um`: `Update Mode: 2 (No Smooth)`.
- Rows are 2 s apart, in time order, with gaps of seconds to minutes inside recordings (36 gaps in 605 rows on 20 November). v1.2 read the sensor twice in that connection and got identical bytes, so the gaps are in the sensor's memory, and a second `gd` in one connection worked (open question 4).
- **`time` reply, and a conflict.** The reply is a label line `yyyy-dd-mm hour:min:sec`, then the date and time, not zero-padded. A reset clock reads from `1970-1-1`.
  - On 3 December it read `2026-3-12 13:37:50`: year-**day-month**, as labelled (10 s off the computer).
  - On 20 November it read `2026-11-20 8:56:16`: year-**month-day** (that was the download date), which is not a date when read as labelled.
  - The tool reads the clock as labelled (year-day-month) and treats the 20 November form as unreadable, showing the raw reply. Between the two readings the clock was reset and set again, so the day and month may have been stored the other way round. The data rows of 20 November are month-day (`11-18`), like the November clock. **If rows recorded after the clock was set on 3 December come out day-month (`3-12` for 3 December), they would be dated wrongly (12 March), and nothing in the file would show it.** Check with a short test recording (see Known gaps).

## Known gaps

- **Day and month order after the 3 December clock setting is unconfirmed** (see above). Before testing participants: make a short test recording, download it, and check that the rows per day show today's date. If they show a date with day and month swapped, reset the sensor clock and tell the maintainer; do not use the export.
- **Two real downloads checked.** The 20 November download: 609 lines, 605 data rows, all accounted for, rows identical to `moxy_dump.py` and to moxy-web v1.2. It holds **no rows dated 28 October** (27 October: 70 rows; 18 November: 535 rows), so the section 14 acceptance test needs the download that did contain 28 October rows, if there was one.
- Erase has not been tried on the real sensor with this version, and real-sensor tests with this version on Windows (T8) have not been done.
- Any line in the download that contains digits but is not a readable data row or the column header blocks erase until the tool learns that line.

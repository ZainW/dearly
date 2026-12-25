# Dearly

A little puzzle page, just for you.

Dearly is a personal games app: a daily crossword, a daily sudoku, and more little games later. It runs entirely in the browser, needs no account or server, and keeps every letter and timer local to the device.

The game, its rules, its UI, and its save format are written in [Blood](https://blood-lang.org/) (v0.0.22). The browser host is Blood's own `pkg/ui/web` adapter, vendored with a few small Dearly patches.

## Run it

The built app is in `dist/`. To serve it on the tailnet:

```sh
scripts/serve.sh          # http://artemis-1.taile6a2ff.ts.net:4173/
```

or build and serve in one step:

```sh
scripts/dev.sh
```

`scripts/serve.sh` uses `scripts/serve.js`, a small `Bun.serve` static server that negotiates gzip (about 64% fewer bytes for `surface.wasm`), serves `application/wasm`, sends `Cache-Control: no-cache` with an `ETag` (so return visits get `304` and rebuilds still show up on refresh), and serves the manifest/icons. Bun 1.4 is already installed at `~/.bun/bin/bun`; the script finds it even when `~/.bun/bin` is not on `PATH`.

## What she gets

- **Today's crossword** — a proper 15×15 American-style crossword with 72 entries and ~36 clues in each direction, chosen by the local date from 7 original full-size puzzles. It cycles through the set, so there is always one waiting, with no feed or server to maintain.
- **Earlier this week** — the last few days' full-size puzzles, still playable.
- **All puzzles** — every bundled crossword, any time, grouped into Full crosswords (15×15), Midi (7×7), and Mini (5×5), with status (Today, Ready, In progress, Solved). The 12 minis and 2 midis are there as quick warm-ups; the 15×15s are the main event.
- **A real crossword** — typing auto-advances, skips filled squares, and wraps to the first blank if you reach the end of a partly empty entry; Backspace and Check word follow the entry you just typed until you deliberately move the cursor; arrows skip black squares; click the active square or direction chip to switch Across/Down; Tab / Shift+Tab jump clues. Check marks wrong letters and names the entry; Reveal fills the current word or the whole puzzle and marks the solve as assisted. Solved grids stay viewable, and replaying asks first. On a 15×15 the clue lists follow the current clue and scroll independently.
- **A gentle timer** — starts on the first letter, pauses when asked, stops on a solve.
- **Saved progress** — letters, cursor, marks, timer, and results save after every change and restore on reload. Damaged records are repaired on load, an older tab won’t overwrite newer progress, rejected saves are kept under `dearly.save.bad`, and blocked storage shows a notice instead of failing silently.
- **A completion moment** — a warm note, time, check count, and clean/assisted stat.
- **Laptop first, phone and tablet too** — designed around a 1280–1440px laptop screen. The 15×15 grid is about 573px at 1280×720, 618px at 1366×768, and 708px at 1440×900. Touch tablets and phones get an on-screen keyboard (touch tablets keep the grid beside clues, actions and keys); below 1040px on a fine pointer the clue list moves into a sheet. Short or highly zoomed windows scroll instead of clipping.
- **Today's Sudoku** — a 9×9 daily sudoku picked by the local date from a bundled 366-day bank (every puzzle checked for one solution and 180° symmetry): keyboard or touch entry, pencil notes, erase, conflicts, check, reveal square, timer, pause, completion, and saved progress. Erasing a digit brings its notes back.
- **The shelf** — Sudoku lives in the shelf card as today's playable puzzle; more little games later.

No NYT content or accounts are used. All clues and grids are original to this project.

## Make it hers

Open `src/puzzle.blood` and change one line:

```blood
pub const BELOVED: str = "Emily"
```

It is set to Emily now. Change it to a nickname, then run `scripts/build.sh`. The greeting becomes “Good morning, Emily.” (or whatever you choose). Puzzle notes live in `puzzles.json`; edit and regenerate with `python3 scripts/gen_blood_puzzles.py`.

## Develop

```sh
scripts/build.sh          # compile src/*.blood to dist/surface.wasm and copy the web shell
scripts/build.sh test     # run the Blood tests (calendar, rules, model flow, data validation, wrapping)
```

Requirements on this machine are already vendored or installed:

- Blood v0.0.22 at `~/.blood/bin/blood` (installer: `https://github.com/anomalyco/blood`).
- Blood's `std`, `pkg/ui`, `pkg/verify`, and `pkg/abi` from the `v0.0.22` tag under `vendor/blood/`.
- LLD 23 at `.toolchain/lld23/wasm-ld` (Clang 23 emits LLVM 23 bitcode; older `wasm-ld` refuses it).
- Clang 23 with the wasm32 target, Bun 1.4 (`~/.bun/bin/bun`) for serving, Node (for the browser harness), Python 3 (puzzle scripts).

`scripts/build.sh` stages a small Blood workspace in `.build/blood`, compiles `preview` to `wasm32-unknown-unknown` as a cdylib, and copies the result plus `web/` into `dist/`. No npm dependencies are needed to run the app.

### Project layout

| Path | What it is |
| --- | --- |
| `src/puzzle.blood` | Grid builder, numbering, clue matching, calendar, daily rotation, pure game rules |
| `src/puzzles.blood` | Generated Blood data for the bundled crosswords (from `puzzles.json`) |
| `src/model.blood` | App state, messages, timer/toast/solve flow |
| `src/app.blood` | Root view and keyboard bindings |
| `src/theme.blood` | Palette, type slots, button helpers, manual line wrapping |
| `src/home.blood` | Home page, today card, archive, shelf |
| `src/solve.blood` | Solve page, grid, clue bar/list, action bar, on-screen keyboard |
| `src/overlays.blood` | Help, library, pause, confirms, menu, clues sheet, completion, toast |
| `src/frame.blood` | Wasm exports, save/restore format |
| `src/app_tests.blood` | Blood tests |
| `src/sudoku.blood`, `src/sudoku_ui.blood` | Sudoku rules/model integration and screen/overlays |
| `scripts/sudoku_bank.json` | 366 verified 9×9 sudoku puzzles (solution, given mask, grade) |
| `scripts/gen_sudoku_blood.py`, `src/sudokus.blood` | Sudoku bank generator and generated Blood data |
| `web/index.html`, `web/styles.css`, `web/app.js` | Page shell, local fonts, loading handoff |
| `web/host/` | Vendored Blood web host (`pkg/ui/web/js`) with Dearly patches |
| `web/fonts/` | Fraunces and Instrument Sans WOFF2 (SIL Open Font License) |
| `puzzles.json`, `scripts/small_puzzles.json` | Authored puzzle source (7 Large + 14 small) |
| `scripts/gen_puzzles.py` | Generator/validator for the 5×5 and 7×7 puzzles (draft only; `finalize_large.py` owns the merged output) |
| `scripts/large_fills.json`, `scripts/large_puzzles.json` | The seven chosen 15×15 fills and the built 15×15 puzzles |
| `scripts/gen_large.py`, `scripts/finalize_large.py`, `scripts/large_clue_overrides.json` | 15×15 pattern generator/filler, clue-merge/validator, per-puzzle clue fixes |
| `scripts/clue_data.txt`, `clues5.txt`, `large_clues.txt`, `large_clues_extra.txt`, `clues678_extra.txt`, `large_missing_clues.txt` | Curated clue banks (3–10 letters) |
| `scripts/gen_blood_puzzles.py` | JSON → `src/puzzles.blood` |
| `scripts/build.sh`, `scripts/serve.sh`, `scripts/serve.js`, `scripts/dev.sh` | Build, Bun gzip static server, rebuild-and-serve |
| `scripts/shot.js`, `scripts/e2e.js`, `scripts/perf.js` | Dev-only Playwright screenshot, end-to-end, and performance harnesses |
| `scripts/lexicon5.txt`, `scripts/lexicon6.txt` | Filler lexicons used by `gen_puzzles.py` |
| `vendor/blood/` | Blood `std`, `pkg/ui`, `pkg/verify`, `pkg/abi` at v0.0.22 |
| `dist/` | Ready-to-serve build |

### Dearly's patches to Blood's web host

The vendored host lives in `web/host/`. Changes are intentionally small and marked `Dearly patch` in the source:

- `host.js`: forwards arrows, Tab, Enter, Space, Backspace, Delete, F1/F2/F4, `.` (More), `?` (Help), and printable keys; sends a one-shot boot hotkey so a saved timer resumes after reload; passes the local date/hour (or `?day=YYYYMMDD&hour=H` for testing); restores and persists the Blood-produced save in `localStorage` under `dearly.save.v1` (skipping identical writes); exposes `window.__dearly` for the dev harness; wires dialog roles/labels, live announcements, two-thumb touch, Delete hold-repeat, live resize relayout, hidden-tab auto-pause, and pinch-zoom-friendly touch handling.
- `window.js`: passes the date/hour into `open_surface`; adds `saveState()` / `loadState()` that copy bytes between Blood and Wasm memory.
- `render.js`: maps type faces to Dearly's local Fraunces and Instrument Sans fonts.

Game state, serialization, daily selection, puzzle validation, and every screen remain in Blood.

### Save format

`dearly_save_state` writes a small versioned binary blob: a 9-byte header (magic `DRLY`, version 3, puzzle count, screen, selected puzzle, clue tab) and 690 bytes per puzzle (flags, elapsed ms, checks, reveals, cursor, direction, 225 letters, 225 revealed marks, 225 wrong marks). `dearly_load_state` validates the magic, version, count, and length before touching state. The browser host only base64-encodes those bytes into `localStorage`; it never interprets the game state. Saves from an older layout are rejected safely and the app starts fresh.

### Dev browser harness

`scripts/shot.js` drives the built app with Playwright and `/usr/bin/chromium`:

```sh
node scripts/shot.js 'http://127.0.0.1:4173/?day=20261224&hour=19' /tmp/out.png 1440 900 \
  '[{"type":"clickText","text":"Start solving"},{"type":"type","text":"abc"},{"type":"wait","ms":300}]'
```

It can click by button aria-label, press keys, type, wait, take intermediate screenshots, and evaluate JS. `node scripts/e2e.js` runs 49 browser checks covering typing, timer, reload persistence, pause/resume, check, library, help, reveal/clear confirms, completion, daily rotation, mobile keyboard, and reduced motion. `node scripts/sweep-verify.js` runs 37 additional checks for fresh-load focus, accessible square/dialog names, keyboard-only Reveal word, clock behavior under dialogs/hidden tabs, live announcements, Tab through all 21 library puzzles, two-thumb typing, wobbly taps, Delete hold-repeat, clue-sheet direction, landscape layout, and live resize/rotate. `node scripts/regression.js` adds checks for last-edit Backspace/Check word, completion hold/solved view/replay confirm, touch tablets, short/zoomed windows, corrupt/rejected saves, stale tabs, blocked storage, manifest/icons, live date rollover, mid-visit reduced motion, screen-reader summary, and failed-boot recovery. `node scripts/sudoku-e2e.js` runs 45 Sudoku checks across laptop, phone, landscape and tablet: entry, notes, erase restoring notes, conflicts, check, reveal, pause, reload save, completion hold, solved view, replay confirm, Help and Clear. `node scripts/perf.js` records cold load/transfer, typing CPU, Wasm step cost, save cost, and memory. All are development aids and are not shipped in `dist/`.

### Clue quality

Every answer in the seven 15×15s has a hand-written clue from a curated bank (3–10 letters). The clues aim for modern NYT style: a mix of straight definitions with a twist, fill-in-the-blanks, mild misdirection, common phrases, and fair everyday trivia. Names and places are clued by widely known references (for example “Menlo Park inventor” for EDISON, “Stoker’s count” for DRACULA, and “David who directed four Harry Potter films” for YATES). No clue is copied from the NYT or another puzzle, and no clue contains its own answer. `scripts/finalize_large.py` rejects a grid if a clue names another answer in the same grid, repeats a word root, or breaks the grid/clue rules. Titles and notes are checked so they don't give away an answer in their own grid, repeated Large clues are rejected, and `scripts/finalize_large.py` refuses to write outputs on any validation error. A few less-cozy but valid entries remain in the fill (for example OBESE, ABUSES, and SARACEN); they are clued neutrally and flagged for a future swap. Small grids p04 and p07 use refreshed letters.

## Limits

- Blood is early pre-alpha; pin the compiler/source pair (`v0.0.22`) if you rebuild later.
- Progress is per-browser `localStorage`; there is no sync between laptop and phone, and it belongs to the exact address (scheme, host and port), so settle the URL before playing.
- The seven 15×15s repeat weekly; solved grids can be viewed and replayed (with a confirmation).
- Adding or removing a puzzle changes the bundle count: a mismatched save is preserved as `dearly.save.bad` rather than migrated yet.
- The web host paints with Canvas 2D when WebGPU is unavailable (common in headless and some Linux browsers). Dearly avoids canvas-stroke art so both paths look the same.
- The web host draws one canvas run per text node, so Dearly wraps prose itself (`wrap_lines` / `text_block` in `theme.blood`).
- Fonts are bundled; no network requests are made at runtime.

Made with love, for Emily.

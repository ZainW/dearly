#!/usr/bin/env python3
"""Generate and validate the Dearly puzzle set.

The generator uses a curated clue bank (clue_data.txt), two clean filler
lexicons for five- and six-letter crossing words, symmetric block patterns,
and a deterministic MRV + forward-checking backtracking filler.

Run from anywhere:
    python3 scripts/gen_puzzles.py            # write small_puzzles.draft.json
    python3 scripts/gen_puzzles.py --check    # validate small_puzzles.json only

small_puzzles.json holds hand-edited clues and fills, so the generator never
overwrites it or ../puzzles.json. It writes a draft to copy from, validates every
hard requirement, and prints a compact summary of each puzzle.
"""

from __future__ import annotations

import json
import os
import random
import re
import sys
from collections import defaultdict
from pathlib import Path

import gen_large

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
CLUE_FILE = HERE / "clue_data.txt"
LEX5_FILE = HERE / "lexicon5.txt"
LEX6_FILE = HERE / "lexicon6.txt"
SHIPPED_FILE = HERE / "small_puzzles.json"
OUT_FILE = HERE / "small_puzzles.draft.json"

# ---------------------------------------------------------------------------
# Curated data loading
# ---------------------------------------------------------------------------

# These 5-letter clues were added after the fills were selected.  Keeping the
# original warm 116-word set separate makes the deterministic filler reproduce
# the exact selected fills while still giving every final answer a clue.
ADDED_5 = {
    "USHER", "STEAM", "OTHER", "STEAD", "BRAVO", "EAGER", "WAGON", "FABLE",
    "SMASH", "ALLEY", "SHOVE", "OVERT", "ADORE", "DIVOT", "TACIT", "DECOR",
    "SPIRE", "GLOVE", "RAMEN", "SPACE", "ALPHA", "VALOR", "KNOLL", "CANAL",
    "AROSE", "MELEE", "AWARE", "METRO", "SHALE", "SCRAP", "NAIVE", "OFTEN",
}

# Six-letter words that are valid dictionary entries but feel awkward, obscure,
# or too proper for a cozy mini/midi.  They are excluded from the midi filler.
BAD6 = {
    "PLUSHY", "LANCER", "RANSOM", "SCARCE", "TERROR", "SALIVA", "RECITE",
    "STUCCO", "PENNON", "TEETHE", "SCATHE", "SPLINE", "SPEW", "WART", "PELT",
    "WELT", "WIGHT",
}


def load_clues() -> dict[str, str]:
    clues: dict[str, str] = {}
    for raw in CLUE_FILE.read_text(encoding="utf-8").splitlines():
        raw = raw.strip()
        if not raw:
            continue
        if "|" not in raw:
            raise ValueError(f"Malformed clue line: {raw!r}")
        word, clue = raw.split("|", 1)
        word, clue = word.strip().upper(), clue.strip()
        if not word.isalpha() or not clue:
            raise ValueError(f"Bad clue entry: {raw!r}")
        if word in clues:
            raise ValueError(f"Duplicate clue for {word}")
        clues[word] = clue
    return clues


CLUES = load_clues()
CLUE5 = sorted(w for w in CLUES if len(w) == 5)
WARM5 = sorted(set(CLUE5) - ADDED_5)
LEX5 = sorted(set(LEX5_FILE.read_text(encoding="utf-8").split()) | set(WARM5))
LEX6 = sorted(w for w in LEX6_FILE.read_text(encoding="utf-8").split() if w not in BAD6)

MINI_BANK = {
    3: sorted(w for w in CLUES if len(w) == 3),
    4: sorted(w for w in CLUES if len(w) == 4),
    5: LEX5,
}
MIDI_BANK = {
    3: sorted(w for w in CLUES if len(w) == 3),
    4: sorted(w for w in CLUES if len(w) == 4),
    5: WARM5,
    6: LEX6,
}
MINI_PREF = {3: set(MINI_BANK[3]), 4: set(MINI_BANK[4]), 5: set(WARM5)}
MIDI_PREF = {3: set(MIDI_BANK[3]), 4: set(MIDI_BANK[4]), 5: set(WARM5), 6: set()}

# ---------------------------------------------------------------------------
# Block patterns ('.' = block, '#' = white cell)
# ---------------------------------------------------------------------------

PATTERNS: dict[str, list[str]] = {
    # 5x5 Minis -- all 180-degree rotationally symmetric and connected.
    "A1": [".####", "#####", "#####", "#####", "####."],
    "A2": ["####.", "#####", "#####", "#####", ".####"],
    "B1": ["..###", "#####", "#####", "#####", "###.."],
    "B2": ["###..", "#####", "#####", "#####", "..###"],
    "C1": [".####", ".####", "#####", "####.", "####."],
    "C2": ["####.", "####.", "#####", ".####", ".####"],
    "D": [".###.", "#####", "#####", "#####", ".###."],
    # 7x7 Midis -- 11 blocks, 16 entries (eight 6s, four 4s, four 3s).
    "M1": ["...####", ".######", ".######", "###.###", "######.", "######.", "####..."],
    "M2": ["####...", "######.", "######.", "###.###", ".######", ".######", "...####"],
}

# ---------------------------------------------------------------------------
# Deterministic CSP filler (MRV + forward checking + all-different by length)
# ---------------------------------------------------------------------------


def build_slots(grid: list[str]) -> list[dict]:
    n = len(grid)
    slots: list[dict] = []

    def add_run(direction: str, fixed: int, start: int, length: int) -> None:
        if direction == "A":
            cells = [(fixed, start + i) for i in range(length)]
        else:
            cells = [(start + i, fixed) for i in range(length)]
        slots.append({"dir": direction, "line": fixed, "start": start,
                      "len": length, "cells": cells})

    for r in range(n):
        c = 0
        while c < n:
            if grid[r][c] == ".":
                c += 1
                continue
            s = c
            while c < n and grid[r][c] != ".":
                c += 1
            add_run("A", r, s, c - s)
    for c in range(n):
        r = 0
        while r < n:
            if grid[r][c] == ".":
                r += 1
                continue
            s = r
            while r < n and grid[r][c] != ".":
                r += 1
            add_run("D", c, s, r - s)

    by_cell: dict[tuple[int, int], list[tuple[int, int]]] = defaultdict(list)
    for i, sl in enumerate(slots):
        for p, cell in enumerate(sl["cells"]):
            by_cell[cell].append((i, p))
    for i, sl in enumerate(slots):
        sl["cross"] = []
    for cell, occ in by_cell.items():
        if len(occ) != 2:
            raise ValueError(f"Cell {cell} belongs to {len(occ)} runs, expected 2")
        (i, p), (j, q) = occ
        slots[i]["cross"].append((p, j, q))
        slots[j]["cross"].append((q, i, p))
    return slots


class Filler:
    def __init__(self, bank: dict[int, list[str]], seed: int = 0):
        self.bank = bank
        self.rng = random.Random(seed)
        self.masks: dict[int, list[list[int]]] = {}
        for length, words in bank.items():
            m = len(words)
            arr = [[0] * 26 for _ in range(length)]
            for i, w in enumerate(words):
                for p, ch in enumerate(w):
                    arr[p][ord(ch) - 65] |= 1 << i
            self.masks[length] = arr

    def solve(self, grid: list[str], bank: dict[int, list[str]] | None = None,
              required: list[tuple[int, str]] | None = None,
              prefer: dict[int, set[str]] | None = None,
              max_nodes: int = 60000, rngseed: int = 0):
        """Return (solution_words, nodes, slots) or (None, nodes, slots)."""
        if bank is not None:
            self.__init__(bank, seed=rngseed)
        self.rng = random.Random(rngseed)
        slots = build_slots(grid)
        rng = self.rng
        n = len(slots)
        domains: list[int] = []
        for sl in slots:
            L = sl["len"]
            if L not in self.bank:
                return None, 0, slots
            domains.append((1 << len(self.bank[L])) - 1)
        if required:
            for si, word in required:
                L = slots[si]["len"]
                if word not in self.bank[L]:
                    return None, 0, slots
                wi = self.bank[L].index(word)
                domains[si] &= 1 << wi
                if domains[si] == 0:
                    return None, 0, slots
        assigned = [False] * n
        nodes = 0
        sol: list[str | None] = [None] * n
        pref = prefer or {}

        def rec(dom: list[int], done: list[bool]) -> bool:
            nonlocal nodes
            nodes += 1
            if nodes > max_nodes:
                raise TimeoutError
            best = -1
            bestc = 10**9
            for i in range(n):
                if not done[i]:
                    c = dom[i].bit_count()
                    if c == 0:
                        return False
                    if c < bestc:
                        bestc, best = c, i
                        if c == 1:
                            break
            if best == -1:
                return True
            si = best
            L = slots[si]["len"]
            ws = self.bank[L]
            d = dom[si]
            cands: list[int] = []
            pset = pref.get(L, set())
            while d:
                b = d & -d
                cands.append(b.bit_length() - 1)
                d ^= b
            rng.shuffle(cands)
            cands.sort(key=lambda wi: 0 if ws[wi] in pset else 1)
            for wi in cands:
                w = ws[wi]
                nd = dom.copy()
                na = done.copy()
                na[si] = True
                ok = True
                bit = 1 << wi
                for j, sl in enumerate(slots):
                    if j != si and not na[j] and sl["len"] == L:
                        nd[j] &= ~bit
                        if nd[j] == 0:
                            ok = False
                            break
                if not ok:
                    continue
                for p, t, q in slots[si]["cross"]:
                    if not na[t]:
                        nd[t] &= self.masks[slots[t]["len"]][q][ord(w[p]) - 65]
                        if nd[t] == 0:
                            ok = False
                            break
                if not ok:
                    continue
                sol[si] = w
                if rec(nd, na):
                    return True
                sol[si] = None
            return False

        try:
            ok = rec(domains, assigned)
        except TimeoutError:
            return None, nodes, slots
        if not ok:
            return None, nodes, slots
        return [w for w in sol], nodes, slots


# ---------------------------------------------------------------------------
# Puzzle specifications
# ---------------------------------------------------------------------------
# Each mini has a small thematic anchor placed in a chosen slot.  Midis are
# filled from the clean 6-letter lexicon plus the warm 3/4/5 clue banks.
PUZZLE_SPECS = [
    {"id": "p01", "title": "Slow Morning", "kind": "Mini", "pattern": "A1",
     "seed": 0, "required": [(1, "LATTE")], "tone": 0, "difficulty": 1,
     "par_minutes": 3, "note": "For the slow first cup of the day."},
    {"id": "p02", "title": "Rain on the Window", "kind": "Mini", "pattern": "B1",
     "seed": 0, "required": [(3, "STORM")], "tone": 1, "difficulty": 1,
     "par_minutes": 3, "note": "A soft soundtrack for staying in."},
    {"id": "p03", "title": "Pass the Butter", "kind": "Mini", "pattern": "C1",
     "seed": 0, "required": [(7, "TABLE")], "tone": 2, "difficulty": 1,
     "par_minutes": 3, "note": "Where the day's best talks happen."},
    {"id": "p04", "title": "Book Nook", "kind": "Mini", "pattern": "C1",
     "seed": 0, "required": [(2, "NOVEL")], "tone": 3, "difficulty": 2,
     "par_minutes": 4, "note": "One more chapter, then bed. Maybe."},
    {"id": "p05", "title": "Road Trip", "kind": "Mini", "pattern": "B1",
     "seed": 2, "required": [(1, "DRIVE")], "tone": 4, "difficulty": 1,
     "par_minutes": 3, "note": "Snacks packed, playlist ready."},
    {"id": "p06", "title": "Movie Night", "kind": "Mini", "pattern": "C2",
     "seed": 0, "required": [(6, "DRAMA")], "tone": 0, "difficulty": 1,
     "par_minutes": 4, "note": "Blanket fort, popcorn, lights low."},
    {"id": "p07", "title": "Garden Notes", "kind": "Mini", "pattern": "B1",
     "seed": 0, "required": [(5, "GROW")], "tone": 1, "difficulty": 2,
     "par_minutes": 4, "note": "Dirt under our nails, sun on our backs."},
    {"id": "p08", "title": "Sunday Pancakes", "kind": "Mini", "pattern": "C1",
     "seed": 0, "required": [(2, "MAPLE")], "tone": 2, "difficulty": 1,
     "par_minutes": 3, "note": "The good kind of slow start."},
    {"id": "p09", "title": "Little Adventures", "kind": "Mini", "pattern": "C1",
     "seed": 0, "required": [(0, "CAMP")], "tone": 3, "difficulty": 2,
     "par_minutes": 4, "note": "Wandering together, no map required."},
    {"id": "p10", "title": "Home Sweet Home", "kind": "Mini", "pattern": "C1",
     "seed": 0, "required": [(2, "HAVEN")], "tone": 4, "difficulty": 1,
     "par_minutes": 4, "note": "No place we'd rather be, and no one we'd rather be with."},
    {"id": "p11", "title": "Beach Bag", "kind": "Mini", "pattern": "B1",
     "seed": 4, "required": [(2, "OCEAN")], "tone": 0, "difficulty": 1,
     "par_minutes": 4, "note": "Sunscreen, paperback, nowhere to be."},
    {"id": "p12", "title": "Letters to You", "kind": "Mini", "pattern": "B1",
     "seed": 0, "required": [(7, "WRITE")], "tone": 1, "difficulty": 2,
     "par_minutes": 4, "note": "Small notes, tucked where you'll find them."},
    {"id": "p13", "title": "Slow Boat", "kind": "Midi", "pattern": "M1",
     "seed": 18, "required": [], "tone": 2, "difficulty": 2,
     "par_minutes": 8, "note": "A small escape, no passport needed."},
    {"id": "p14", "title": "Evening Unwind", "kind": "Midi", "pattern": "M1",
     "seed": 11, "required": [], "tone": 3, "difficulty": 3,
     "par_minutes": 8, "note": "Kick off your shoes and stay awhile."},
]


# ---------------------------------------------------------------------------
# Generation
# ---------------------------------------------------------------------------


def make_puzzle(spec: dict) -> dict:
    kind = spec["kind"]
    pattern = PATTERNS[spec["pattern"]]
    size = len(pattern)
    bank = MINI_BANK if kind == "Mini" else MIDI_BANK
    prefer = MINI_PREF if kind == "Mini" else MIDI_PREF
    grid = [list(row) for row in pattern]
    filler = Filler(bank, seed=spec["seed"])
    sol, nodes, slots = filler.solve(
        grid, bank=bank, required=spec["required"], prefer=prefer,
        max_nodes=80000, rngseed=spec["seed"],
    )
    if sol is None:
        raise RuntimeError(f"Could not fill {spec['id']} ({spec['title']})")

    rows = [["." if grid[r][c] == "." else " " for c in range(size)] for r in range(size)]
    clues: list[dict] = []
    for sl, word in zip(slots, sol):
        for (r, c), ch in zip(sl["cells"], word):
            rows[r][c] = ch
        if word not in CLUES:
            raise RuntimeError(f"{spec['id']}: missing clue for answer {word}")
        clues.append({"dir": sl["dir"], "answer": word, "text": CLUES[word]})

    # Sort clues: Across first (by row, then column), then Down (by column, then row).
    def clue_key(item: dict) -> tuple:
        # Recover coordinates from the slot with the same dir/answer (answers are unique).
        sl = next(s for s, w in zip(slots, sol) if w == item["answer"])
        if item["dir"] == "A":
            return (0, sl["line"], sl["start"])
        return (1, sl["line"], sl["start"])

    clues.sort(key=clue_key)
    return {
        "id": spec["id"],
        "title": spec["title"],
        "kind": kind,
        "size": size,
        "tone": spec["tone"],
        "difficulty": spec["difficulty"],
        "par_minutes": spec["par_minutes"],
        "note": spec["note"],
        "rows": ["".join(row) for row in rows],
        "clues": clues,
    }


# ---------------------------------------------------------------------------
# Independent validation
# ---------------------------------------------------------------------------


def compute_runs(rows: list[str]) -> list[tuple[str, int, int, int, str]]:
    """Return (dir, line, start, length, answer) for every maximal white run."""
    n = len(rows)
    out: list[tuple[str, int, int, int, str]] = []
    for r in range(n):
        c = 0
        while c < n:
            if rows[r][c] == ".":
                c += 1
                continue
            s = c
            while c < n and rows[r][c] != ".":
                c += 1
            out.append(("A", r, s, c - s, rows[r][s:c]))
    for c in range(n):
        r = 0
        while r < n:
            if rows[r][c] == ".":
                r += 1
                continue
            s = r
            while r < n and rows[r][c] != ".":
                r += 1
            out.append(("D", c, s, r - s, "".join(rows[s + i][c] for i in range(r - s))))
    return out


def validate_puzzle(p: dict, index: int) -> list[str]:
    errs: list[str] = []

    def check(cond: bool, msg: str) -> None:
        if not cond:
            errs.append(f"{p.get('id', '?')}: {msg}")

    required_keys = {"id", "title", "kind", "size", "tone", "difficulty",
                     "par_minutes", "note", "rows", "clues"}
    check(set(p.keys()) == required_keys, f"keys mismatch: {sorted(p.keys())}")
    kind = p.get("kind")
    check(kind in ("Mini", "Midi"), f"bad kind {kind!r}")
    expected_size = 5 if kind == "Mini" else 7
    n = p.get("size")
    check(n == expected_size, f"size {n} does not match kind {kind}")
    rows = p.get("rows")
    check(isinstance(rows, list) and len(rows) == n, "rows length mismatch")
    if not (isinstance(rows, list) and len(rows) == n):
        return errs
    for r, row in enumerate(rows):
        check(isinstance(row, str) and len(row) == n, f"row {r} length mismatch")
        check(all(ch == "." or ("A" <= ch <= "Z") for ch in row), f"row {r} has invalid characters")

    check(isinstance(p.get("tone"), int) and 0 <= p["tone"] <= 4, "tone out of range")
    check(isinstance(p.get("difficulty"), int) and 1 <= p["difficulty"] <= 3, "difficulty out of range")
    check(isinstance(p.get("par_minutes"), int) and 2 <= p["par_minutes"] <= 15, "par_minutes out of range")
    check(isinstance(p.get("note"), str) and 0 < len(p["note"]) <= 60, "note missing/too long")

    # 180-degree rotational symmetry of blocks.
    for r in range(n):
        for c in range(n):
            check((rows[r][c] == ".") == (rows[n - 1 - r][n - 1 - c] == "."),
                  f"grid is not 180-degree symmetric at {(r, c)}")

    # Connected white cells.
    whites = {(r, c) for r in range(n) for c in range(n) if rows[r][c] != "."}
    check(bool(whites), "no white cells")
    if whites:
        start = next(iter(whites))
        seen = {start}
        stack = [start]
        while stack:
            r, c = stack.pop()
            for dr, dc in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                q = (r + dr, c + dc)
                if q in whites and q not in seen:
                    seen.add(q)
                    stack.append(q)
        check(seen == whites, "white cells are not connected")

    # Runs and clues.
    runs = compute_runs(rows)
    check(all(length >= 3 for *_, length, _ in runs), "entry shorter than 3 letters")
    check(not any(row == "." * n for row in rows), "all-block row")
    for c in range(n):
        check(not all(rows[r][c] == "." for r in range(n)), f"all-block column {c}")

    across_runs = [(d, line, start, length, ans) for d, line, start, length, ans in runs if d == "A"]
    down_runs = [(d, line, start, length, ans) for d, line, start, length, ans in runs if d == "D"]
    check(1 <= len(across_runs), "no across runs")
    check(1 <= len(down_runs), "no down runs")

    # Every white cell belongs to both an across and a down run.
    for r, c in whites:
        in_a = any(d == "A" and line == r and start <= c < start + length for d, line, start, length, _ in runs)
        in_d = any(d == "D" and line == c and start <= r < start + length for d, line, start, length, _ in runs)
        check(in_a and in_d, f"white cell {(r, c)} lacks across/down membership")

    entries = [ans for *_, ans in runs]
    check(len(entries) == len(set(entries)), "duplicate entry in puzzle")
    check(len(entries) == len(runs), "internal run count mismatch")

    blocks = sum(row.count(".") for row in rows)
    if kind == "Mini":
        check(8 <= len(runs) <= 12, f"mini has {len(runs)} entries, expected 8-12")
        check(2 <= blocks <= 5, f"mini has {blocks} blocks, expected 2-5")
    else:
        check(16 <= len(runs) <= 24, f"midi has {len(runs)} entries, expected 16-24")
        check(6 <= blocks <= 12, f"midi has {blocks} blocks, expected 6-12")
    three_count = sum(1 for *_, length, _ in runs if length == 3)
    check(three_count <= 4, f"too many 3-letter entries ({three_count})")

    clues = p.get("clues")
    check(isinstance(clues, list) and len(clues) == len(runs), "clue count does not match run count")
    if isinstance(clues, list):
        seen_pairs = set()
        answers_seen = set()
        for cl in clues:
            check(isinstance(cl, dict) and set(cl.keys()) == {"dir", "answer", "text"}, f"bad clue object {cl!r}")
            if not isinstance(cl, dict):
                continue
            d, ans, text = cl.get("dir"), cl.get("answer"), cl.get("text")
            check(d in ("A", "D"), f"bad clue dir {d!r}")
            check(isinstance(ans, str) and ans.isalpha() and ans.isupper(), f"bad clue answer {ans!r}")
            check(isinstance(text, str) and bool(text.strip()), f"empty clue for {ans}")
            pair = (d, ans)
            check(pair not in seen_pairs, f"duplicate clue for {pair}")
            seen_pairs.add(pair)
            check(ans not in answers_seen, f"duplicate answer across directions: {ans}")
            answers_seen.add(ans)
            if isinstance(text, str) and isinstance(ans, str) and ans:
                check(re.search(r"(?<![A-Za-z])" + re.escape(ans) + r"(?![A-Za-z])", text, re.I) is None,
                      f"clue for {ans} contains the answer: {text!r}")
                check(ans.lower() not in text.lower(), f"clue for {ans} contains answer as substring: {text!r}")
        run_pairs = {(d, ans) for d, _, _, _, ans in runs}
        check(seen_pairs == run_pairs,
              f"clue/run mismatch; missing={sorted(run_pairs - seen_pairs)}, extra={sorted(seen_pairs - run_pairs)}")
        # Every clue answer must match exactly one run (already implied by set equality + no duplicate entries).
        for d, ans in seen_pairs:
            count = sum(1 for rd, _, _, _, ra in runs if rd == d and ra == ans)
            check(count == 1, f"answer {ans} ({d}) matches {count} runs, expected 1")

    # Originality / style guards: common crosswordese should not appear.
    banned = {"ESNE", "ETUI", "OLEO", "ERE", "ALA", "THY", "YEA", "YEW", "NIL", "IMP", "ION", "ORB", "ODE"}
    for ans in entries:
        check(ans not in banned, f"crosswordese entry {ans}")
    for cl in clues if isinstance(clues, list) else []:
        if isinstance(cl, dict) and isinstance(cl.get("text"), str):
            words = set(re.findall(r"[A-Za-z]+", cl["text"].upper()))
            check(not (words & banned), f"clue uses crosswordese word: {cl['text']!r}")
    return errs


def validate_all(puzzles: list[dict]) -> list[str]:
    errs: list[str] = []
    if len(puzzles) != 14:
        errs.append(f"expected 14 puzzles, got {len(puzzles)}")
    ids = [p.get("id") for p in puzzles]
    titles = [p.get("title") for p in puzzles]
    if len(ids) != len(set(ids)):
        errs.append("duplicate puzzle ids")
    if len(titles) != len(set(titles)):
        errs.append("duplicate puzzle titles")
    for i, p in enumerate(puzzles):
        errs.extend(validate_puzzle(p, i))

    # Cross-puzzle reuse is allowed (each puzzle itself has no duplicate entries);
    # every puzzle still has a distinct title, note, tone, and anchor vocabulary.

    # Mix and tone distribution.
    minis = sum(1 for p in puzzles if p.get("kind") == "Mini")
    midis = sum(1 for p in puzzles if p.get("kind") == "Midi")
    if not (11 <= minis <= 12 and 2 <= midis <= 3 and minis + midis == 14):
        errs.append(f"bad mix: {minis} Minis, {midis} Midis")
    tones = [p.get("tone") for p in puzzles]
    counts = {t: tones.count(t) for t in range(5)}
    if min(counts.values()) < 2 or max(counts.values()) - min(counts.values()) > 1:
        errs.append(f"tone distribution not roughly even: {counts}")
    return errs


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------


def print_review_pairs(puzzles: list[dict]) -> None:
    pairs = [line for p in puzzles for line in gen_large.review_pairs(p)]
    print(f"look-alike pairs to eyeball ({len(pairs)}):", ", ".join(pairs))


def main() -> int:
    if "--check" in sys.argv:
        shipped = json.loads(SHIPPED_FILE.read_text(encoding="utf-8"))
        errs = validate_all(shipped)
        for p in shipped:
            errs.extend(gen_large.title_leaks(p))
            errs.extend(gen_large.mention_errors(p))
        print("validation errors:", len(errs))
        for e in errs:
            print(" -", e)
        print_review_pairs(shipped)
        return 1 if errs else 0

    puzzles = [make_puzzle(spec) for spec in PUZZLE_SPECS]
    errs = validate_all(puzzles)
    if errs:
        print("VALIDATION FAILED BEFORE WRITE:")
        for e in errs:
            print(" -", e)
        return 1
    tmp = OUT_FILE.with_name(OUT_FILE.name + ".tmp")
    tmp.write_text(json.dumps(puzzles, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    os.replace(tmp, OUT_FILE)

    # Reload from disk and validate again, independently of in-memory objects.
    loaded = json.loads(OUT_FILE.read_text(encoding="utf-8"))
    errs = validate_all(loaded)
    if errs:
        print("VALIDATION FAILED AFTER RELOAD:")
        for e in errs:
            print(" -", e)
        return 1

    print(f"Wrote {OUT_FILE} with {len(loaded)} puzzles; validation passed.\n")
    print_review_pairs(loaded)
    for p in loaded:
        words = [cl["answer"] for cl in p["clues"]]
        across = [cl["answer"] for cl in p["clues"] if cl["dir"] == "A"]
        down = [cl["answer"] for cl in p["clues"] if cl["dir"] == "D"]
        blocks = sum(row.count(".") for row in p["rows"])
        print(f"{p['id']}  {p['kind']:<4} {p['size']}x{p['size']}  tone={p['tone']} diff={p['difficulty']}  "
              f"entries={len(words)} blocks={blocks}  {p['title']!r}")
        print(f"     note: {p['note']}")
        print(f"     A: {' '.join(across)}")
        print(f"     D: {' '.join(down)}")
        print()
    return 0


if __name__ == "__main__":
    sys.exit(main())

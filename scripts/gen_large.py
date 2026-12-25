#!/usr/bin/env python3
"""Generate Dearly's 15x15 crosswords from curated clue banks.

Every answer comes from one of the hand-curated clue files:
  clue_data.txt         3-5 letter clues (the original warm set)
  large_clues.txt       6-10 letter clues (NYT-style)
  clues5.txt            5 letter clues (NYT-style)
  large_clues_extra.txt additional 6-8 letter clues

No auto-generated clue is ever shipped. If a fill would need a word without a
curated clue, that fill is not considered.

Usage:
    python3 scripts/gen_large.py            # search, validate, write large_puzzles.json
    python3 scripts/gen_large.py --check    # validate large_puzzles.json only
"""
from __future__ import annotations

import json
import os
import random
import re
import sys
import time
from collections import Counter, defaultdict
from multiprocessing import Pool
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
OUT = ROOT / "large_puzzles.json"

# ---------------------------------------------------------------------------
# Clue banks
# ---------------------------------------------------------------------------

CLUE_FILES = [
    HERE / "clue_data.txt",
    HERE / "large_clues.txt",
    HERE / "clues5.txt",
    HERE / "large_clues_extra.txt",
    HERE / "clues678_extra.txt",
    HERE / "large_missing_clues.txt",
]


def load_clues() -> dict[str, str]:
    clues: dict[str, str] = {}
    for path in CLUE_FILES:
        if not path.exists():
            continue
        for raw in path.read_text(encoding="utf-8").splitlines():
            raw = raw.strip()
            if not raw or "|" not in raw:
                continue
            word, clue = raw.split("|", 1)
            word, clue = word.strip().upper(), clue.strip()
            if not re.fullmatch(r"[A-Z]+", word) or not clue:
                continue
            # First definition wins; duplicates across files are skipped.
            clues.setdefault(word, clue)
    return clues


# Words that should never appear in a cozy Dearly fill.
UNWANTED = set("""
SPASTIC MIDGET IDIOT IDIOTS STUPID DUMB MORON CREEP CREEPY WEIRDO FREAK LOSER
CARNAL SENILE SEPTUM STERILE SALIVA UTERUS OVARIES UTERINE PELVIS LABIA ANAL ASS
SCUM DIAPERS DIAPER URINE URINAL FECES VOMIT PUKE TOILETS TOILET SMOKES SMOKER
SMOKING STENCH RUTTED REAPED HORRID GREEDY CRISIS NUISANCE TIRING WRETCHED POORLY
HISSES BARRING DULLED IMPEACH MUTILATE ASININE GROPING BOYCOTT CLAMMY TEASED
ASSAULT ABUSE ABUSED RAPED RAPE RAPIST MURDER KILL KILLER SUICIDE CANCER TUMOR
CORPSE COFFIN FUNERAL HEARSE GUN GUNS BOMB BOMBS WAR WARS HATE HATRED RACIST
RACISM SLAVE SLAVES TORTURE PRISON PRISONS CRIME CRIMINAL THIEF STEAL STOLE
FRAUD SCAM MAFIA THUG DRUNK ALCOHOL CIGARETTE COCAINE HEROIN MARIJUANA
PREGNANT ABORTION ABORTED PROSTITUTE HOOKER PIMP NAKED NUDE SADIST SADISM
LUSTFUL EROTIC PORN SEX SEXY SEXUAL HORNY KINKY FETISH BIGOT SLUR PROFANITY
OBSCENE VULGAR CRUDE RUDE EVIL SIN SINNER GUILT SHAME REGRET REMORSE GRIEF
MOURN WIDOW ORPHAN ORPHANS HOMELESS STARVE STARVING POVERTY ENVY SPITE MALICE
VENOM VIPERS SNAKE SNAKES SPIDER ROACH PARASITE MAGGOT WORM WORMS ROTTEN DECAY
DECAYED CORRUPT SCANDAL TYRANT DICTATOR REGIME PROPAGANDA INVASION ARGUMENT
QUARREL CONFLICT SHOOTING KILLING MASOCHIST PERVERT COWARD TRAITOR TREASON
SPY SPIES FAILURE FAILED FAIL PROBLEM PROBLEMS TROUBLE WRONG BAD WORSE WORST
ANGRY MAD RAGE FURY JEALOUS SELFISH MESS WASTE WASTED TRASH GARBAGE BROKEN
DAMAGE DANGER DANGEROUS VIOLENCE VIOLENT ATTACK ATTACKED SHOOT SHOT STAB
STABBED SWORD KNIFE POISON TOXIC NUCLEAR WEAPON WEAPONS ARMY NAVY BATTLE
SOLDIER SOLDIERS ENEMY ENEMIES TERRORIST HOSTAGE KIDNAP RANSOM SLAVERY
OPPRESS OPPRESSION CRUEL CRUELTY
""".split())

# Off-tone for new fills, but still present in shipped grids, so validate() does
# not reject them. Only the search leaves them out.
AVOID_IN_NEW_FILLS = {"ABUSES", "APNEA", "BLEEDER", "OBESE", "SARACEN", "SMASH", "STAB"}

# ---------------------------------------------------------------------------
# 15x15 block patterns. '#' = white, '.' = block.
# All are 180-degree symmetric, connected, and every entry has length >= 3.
# ---------------------------------------------------------------------------

Q6 = [
    "....#...##.....",
    "....#...##.....",
    "....#...##.....",
    "........#......",
    "...#.......#...",
    ".....#....#....",
    "#.....#......##",
    "###....#....###",
    "##......#.....#",
    "....#....#.....",
    "...#.......#...",
    "......#........",
    ".....##...#....",
    ".....##...#....",
    ".....##...#....",
]


def rot(g: list[str]) -> list[str]:
    return ["".join(g[14 - c][r] for c in range(15)) for r in range(15)]


def flip(g: list[str]) -> list[str]:
    return [row[::-1] for row in g]


def transforms(g: list[str]) -> list[list[str]]:
    out, seen = [], set()
    for f in (False, True):
        cur = flip(g) if f else g
        for _ in range(4):
            key = tuple(cur)
            if key not in seen:
                seen.add(key)
                out.append(cur)
            cur = rot(cur)
    return out


# Six extra symmetric 15x15 patterns with 42-44 blocks and 70-72 entries.
EXTRA_PATTERNS = [
    [".....###.......", ".....###.......", "......##.......", ".......#.......",
     "...#......#####", "###.....#......", "....#....#.....", ".......#.......",
     ".....#....#....", "......#.....###", "#####......#...", ".......#.......",
     ".......##......", ".......###.....", ".......###....."],
    ["#.....##.....##", ".......#......#", ".......#.......", "....#......#...",
     "...##....#.....", ".....#....#....", "##......#......", "###....#....###",
     "......#......##", "....#....#.....", ".....#....##...", "...#......#....",
     ".......#.......", "#......#.......", "##.....##.....#"],
    ["#####.....#....", "....#.....#....", "....#.....#....", "....#....#.....",
     "....#...#......", "......##.......", ".....#.....#...", "####.......####",
     "...#.....#.....", ".......##......", "......#...#....", ".....#....#....",
     "....#.....#....", "....#.....#....", "....#.....#####"],
    [".......##......", ".......##......", ".......##......", ".....####......",
     "###.....#......", "...#.......####", "....#....#.....", "....#.....#....",
     ".....#....#....", "####.......#...", "......#.....###", "......####.....",
     "......##.......", "......##.......", "......##......."],
    ["....#.....##...", "....#.....#....", "....#.....#....", "....#.....#....",
     "......#...#....", ".......##......", "####.....#.....", "##...#...#...##",
     ".....#.....####", "......##.......", "....#...#......", "....#.....#....",
     "....#.....#....", "....#.....#....", "...##.....#...."],
    [".....###.......", ".....###.......", "......##.......", ".......#.......",
     "...#......#####", "###.....#......", "....#....#.....", ".......#.......",
     ".....#....#....", "......#.....###", "#####......#...", ".......#.......",
     ".......##......", ".......###.....", ".......###....."],
    ["#.....##.....##", ".......#......#", ".......#.......", "....#......#...",
     "...##....#.....", ".....#....#....", "##......#......", "###....#....###",
     "......#......##", "....#....#.....", ".....#....##...", "...#......#....",
     ".......#.......", "#......#.......", "##.....##.....#"],
    ["#####.....#....", "....#.....#....", "....#.....#....", "....#....#.....",
     "....#...#......", "......##.......", ".....#.....#...", "####.......####",
     "...#.....#.....", ".......##......", "......#...#....", ".....#....#....",
     "....#.....#....", "....#.....#....", "....#.....#####"],
    [".......##......", ".......##......", ".......##......", ".....####......",
     "###.....#......", "...#.......####", "....#....#.....", "....#.....#....",
     ".....#....#....", "####.......#...", "......#.....###", "......####.....",
     "......##.......", "......##.......", "......##......."],
    ["....#...##.....", "....#...##.....", "....#...##.....", "........#......",
     "...#.......#...", ".....#....#....", "#.....#......##", "###....#....###",
     "##......#.....#", "....#....#.....", "...#.......#...", "......#........",
     ".....##...#....", ".....##...#....", ".....##...#...."],
]


def _runs_of_blocks(blocks: set[tuple[int, int]]):
    runs = []
    for r in range(15):
        c = 0
        while c < 15:
            if (r, c) in blocks:
                c += 1
                continue
            s = c
            while c < 15 and (r, c) not in blocks:
                c += 1
            runs.append(c - s)
    for c in range(15):
        r = 0
        while r < 15:
            if (r, c) in blocks:
                r += 1
                continue
            s = r
            while r < 15 and (r, c) not in blocks:
                r += 1
            runs.append(r - s)
    return runs


def _connected_blocks(blocks: set[tuple[int, int]]) -> bool:
    whites = [(r, c) for r in range(15) for c in range(15) if (r, c) not in blocks]
    if not whites:
        return False
    seen, stack = {whites[0]}, [whites[0]]
    while stack:
        r, c = stack.pop()
        for dr, dc in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            q = (r + dr, c + dc)
            if 0 <= q[0] < 15 and 0 <= q[1] < 15 and q not in blocks and q not in seen:
                seen.add(q)
                stack.append(q)
    return len(seen) == len(whites)


def generated_patterns(limit: int = 28) -> list[list[str]]:
    """Symmetric 15x15 layouts with a 42-45 block, 70-72 entry rhythm."""
    import math
    target = {3: 10, 4: 18, 5: 16, 6: 16, 7: 10, 8: 2}
    pairs = []
    for r in range(15):
        for c in range(15):
            a, b = (r, c), (14 - r, 14 - c)
            if a < b:
                pairs.append((a, b))
            elif a == b:
                pairs.append((a,))

    def energy(blocks):
        runs = _runs_of_blocks(blocks)
        counts = Counter(runs)
        e = 0.0
        for l in runs:
            if l < 3:
                e += 1000 * (3 - l)
            elif l >= 9:
                e += 40
        for l, t in target.items():
            e += abs(counts[l] - t) * 3.0
        e += abs(len(blocks) - 43) * 3.0
        e += abs(len(runs) - 72) * 3.0
        return e

    out, seen = [], set()
    seed = 0
    while len(out) < limit and seed < 4000:
        rng = random.Random(1000 + seed)
        seed += 1
        blocks: set[tuple[int, int]] = set()
        for p in pairs:
            if len(blocks) + len(p) <= 43 and rng.random() < 0.48:
                blocks.update(p)
        e = energy(blocks)
        best_e, best = e, set(blocks)
        steps = 18000
        for step in range(steps):
            t = max(0.2, 40.0 * (1 - step / steps) ** 1.4)
            p = rng.choice(pairs)
            nb = set(blocks)
            if all(x in nb for x in p):
                for x in p:
                    nb.remove(x)
            else:
                for x in p:
                    nb.add(x)
            ne = energy(nb)
            if ne <= e or rng.random() < math.exp((e - ne) / t):
                blocks, e = nb, ne
                if e < best_e:
                    best_e, best = e, set(blocks)
        runs = _runs_of_blocks(best)
        counts = Counter(runs)
        if not (40 <= len(best) <= 46 and 66 <= len(runs) <= 76 and counts[3] <= 13
                and 13 <= counts[4] <= 24 and 11 <= counts[5] <= 21 and 11 <= counts[6] <= 21
                and 5 <= counts[7] <= 15 and counts[8] <= 4
                and sum(counts[l] for l in range(9, 16)) == 0):
            continue
        if not _connected_blocks(best):
            continue
        g = ["".join("." if (r, c) in best else "#" for c in range(15)) for r in range(15)]
        if tuple(g) in seen:
            continue
        seen.add(tuple(g))
        out.append(g)
    return out


def all_patterns() -> list[tuple[str, list[str]]]:
    out, seen = [], set()
    for i, g in enumerate(transforms(Q6)):
        if tuple(g) not in seen:
            seen.add(tuple(g))
            out.append((f"Q6-{i}", g))
    for i, g in enumerate(EXTRA_PATTERNS + generated_patterns()):
        for tag, gg in (("", g), ("r", rot(rot(g)))):
            if tuple(gg) not in seen:
                seen.add(tuple(gg))
                out.append((f"X{i}{tag}", gg))
    return out


# ---------------------------------------------------------------------------
# CSP filler (MRV + forward checking + all-different by length)
# ---------------------------------------------------------------------------


def build_slots(grid: list[str]) -> list[dict]:
    n = len(grid)
    slots: list[dict] = []

    def add_run(direction: str, fixed: int, start: int, length: int) -> None:
        cells = ([(fixed, start + i) for i in range(length)] if direction == "A"
                 else [(start + i, fixed) for i in range(length)])
        slots.append({"dir": direction, "line": fixed, "start": start,
                      "len": length, "cells": cells, "cross": []})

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
    for cell, occ in by_cell.items():
        if len(occ) != 2:
            raise ValueError(f"Cell {cell} belongs to {len(occ)} runs")
        (i, p), (j, q) = occ
        slots[i]["cross"].append((p, j, q))
        slots[j]["cross"].append((q, i, p))
    return slots


class Filler:
    def __init__(self, bank: dict[int, dict[str, str]], seed: int = 0):
        self.bank = {L: sorted(bank[L]) for L in bank}
        self.rng = random.Random(seed)
        self.masks: dict[int, list[list[int]]] = {}
        for L, words in self.bank.items():
            arr = [[0] * 26 for _ in range(L)]
            for i, w in enumerate(words):
                for p, ch in enumerate(w):
                    arr[p][ord(ch) - 65] |= 1 << i
            self.masks[L] = arr

    def solve(self, grid: list[str], prefer: dict[int, set[str]],
              max_nodes: int = 50000, rngseed: int = 0, seconds: float = 8.0):
        self.rng = random.Random(rngseed)
        slots = build_slots(grid)
        n = len(slots)
        domains: list[int] = []
        for sl in slots:
            L = sl["len"]
            if L not in self.bank:
                return None, 0, slots
            domains.append((1 << len(self.bank[L])) - 1)
        done = [False] * n
        sol: list[str | None] = [None] * n
        nodes = 0
        t0 = time.time()

        def rec(dom: list[int], done: list[bool]) -> bool:
            nonlocal nodes
            nodes += 1
            if nodes > max_nodes or time.time() - t0 > seconds:
                raise TimeoutError
            best, bestc = -1, 10**9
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
            while d:
                b = d & -d
                cands.append(b.bit_length() - 1)
                d ^= b
            self.rng.shuffle(cands)
            pset = prefer.get(L, set())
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
            ok = rec(domains, done)
        except TimeoutError:
            return None, nodes, slots
        return ([w for w in sol] if ok else None), nodes, slots


# ---------------------------------------------------------------------------
# Validation
# ---------------------------------------------------------------------------


def compute_runs(rows: list[str]):
    n = len(rows)
    out = []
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


def validate(p: dict, clues: dict[str, str]) -> list[str]:
    errs: list[str] = []

    def chk(cond: bool, msg: str) -> None:
        if not cond:
            errs.append(f"{p.get('id', '?')}: {msg}")

    rows = p.get("rows", [])
    n = p.get("size")
    chk(p.get("kind") == "Large" and n == 15, "must be a Large 15x15")
    chk(len(rows) == 15 and all(len(r) == 15 for r in rows), "grid must be 15x15")
    if errs:
        return errs
    for r, row in enumerate(rows):
        chk(all(ch == "." or "A" <= ch <= "Z" for ch in row), f"bad characters in row {r}")
    for r in range(15):
        for c in range(15):
            chk((rows[r][c] == ".") == (rows[14 - r][14 - c] == "."), f"not symmetric at {(r, c)}")
    whites = {(r, c) for r in range(15) for c in range(15) if rows[r][c] != "."}
    chk(bool(whites), "no white cells")
    if whites:
        start = next(iter(whites))
        seen, stack = {start}, [start]
        while stack:
            r, c = stack.pop()
            for dr, dc in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                q = (r + dr, c + dc)
                if q in whites and q not in seen:
                    seen.add(q)
                    stack.append(q)
        chk(seen == whites, "white cells are not connected")
    runs = compute_runs(rows)
    chk(all(l >= 3 for *_, l, _ in runs), "entry shorter than 3 letters")
    chk(len(runs) >= 60, f"only {len(runs)} entries")
    entries = [a for *_, a in runs]
    chk(len(entries) == len(set(entries)), "duplicate entry in puzzle")
    chk(not any(a in UNWANTED for a in entries), "unwanted word in fill")
    # every cell in both an across and down entry
    for r, c in whites:
        in_a = any(d == "A" and line == r and s <= c < s + l for d, line, s, l, _ in runs)
        in_d = any(d == "D" and line == c and s <= r < s + l for d, line, s, l, _ in runs)
        chk(in_a and in_d, f"cell {(r, c)} lacks across/down membership")
    # clues
    cl = p.get("clues", [])
    chk(len(cl) == len(runs), "clue count mismatch")
    pairs = [(c.get("dir"), c.get("answer")) for c in cl]
    chk(set(pairs) == {(d, a) for d, _, _, _, a in runs}, "clue/run mismatch")
    for c in cl:
        ans, text = c.get("answer", ""), c.get("text", "")
        chk(bool(text.strip()), f"empty clue for {ans}")
        chk(ans.lower() not in text.lower(), f"clue contains its answer: {ans}")
        chk(text == clues.get(ans), f"clue for {ans} differs from curated bank")
    for i in range(len(entries)):
        for j in range(i + 1, len(entries)):
            a, b = entries[i], entries[j]
            if len(a) >= 5 and len(b) >= 5 and a[:5] == b[:5]:
                errs.append(f"{p.get('id', '?')}: same-root pair {a}/{b}")
    errs += mention_errors(p)
    return errs


def mention_errors(p: dict) -> list[str]:
    """No clue may use another answer in its grid as a whole word."""
    entries = [c["answer"] for c in p.get("clues", [])]
    errs = []
    for c in p.get("clues", []):
        words = set(re.findall(r"[a-z]+", c["text"].lower()))
        errs += [f"{p.get('id', '?')}: clue for {c['answer']} mentions {a}"
                 for a in entries if a != c["answer"] and a.lower() in words]
    return errs


def title_leaks(p: dict) -> list[str]:
    """A title or note must not give away an answer in its own grid."""
    shown = f"{p.get('title', '')} {p.get('note', '')}".lower()
    words = set(re.findall(r"[a-z]+", shown))
    return [f"{p.get('id', '?')}: title/note gives away {c['answer']}"
            for c in p.get("clues", [])
            if len(c["answer"]) >= 3 and c["answer"].lower() in words]


def content_errors(puzzles: list[dict]) -> list[str]:
    """Checks that need the whole set."""
    errs: list[str] = []
    for key in ("id", "title"):
        for value, n in Counter(p.get(key) for p in puzzles).items():
            if n > 1:
                errs.append(f"duplicate puzzle {key}: {value}")
    seen: dict[tuple[str, str], str] = {}
    for p in puzzles:
        errs += title_leaks(p)
        if p.get("kind") != "Large":
            continue
        for c in p.get("clues", []):
            pair = (c["answer"], c["text"])
            if pair in seen:
                errs.append(f"{p['id']}: repeats {seen[pair]}'s clue for {c['answer']}")
            seen.setdefault(pair, p["id"])
    return errs


def _edit_distance(a: str, b: str) -> int:
    row = list(range(len(b) + 1))
    for i, x in enumerate(a, 1):
        prev, row[0] = row[0], i
        for j, y in enumerate(b, 1):
            prev, row[j] = row[j], min(row[j] + 1, row[j - 1] + 1, prev + (x != y))
    return row[-1]


def review_pairs(p: dict) -> list[str]:
    """Look-alike entries in one grid, for a person to read. Not an error: STEAM/STEAD is fine."""
    entries = sorted(c["answer"] for c in p.get("clues", []))
    out = []
    for i, a in enumerate(entries):
        for b in entries[i + 1:]:
            short, long = sorted((a, b), key=len)
            if len(short) < 4:
                continue
            if (short in long
                    or (len(short) >= 5 and (a[:4] == b[:4] or a[-4:] == b[-4:]))
                    or (len(short) >= 5 and a[:2] == b[:2] and _edit_distance(a, b) <= 2)):
                out.append(f"{p.get('id', '?')}: {a}/{b}")
    return out


# ---------------------------------------------------------------------------
# Search
# ---------------------------------------------------------------------------

PREFERRED_ORDER = ["clue_data.txt", "large_clues.txt", "clues5.txt", "large_clues_extra.txt"]


def quality(sol: list[str], slots: list[dict], clues: dict[str, str]) -> float:
    score = 0.0
    longs = [w for w, sl in zip(sol, slots) if len(w) >= 6]
    for w in longs:
        if len(w) >= 8:
            score += 1.5
        elif len(w) == 7:
            score += 0.7
        else:
            score += 0.2
        if w in UNWANTED:
            score -= 100
    # cross-reference penalty
    for w in sol:
        text = clues.get(w, "").lower()
        for other in sol:
            if other != w and len(other) >= 4 and re.search(r"(?<![a-z])" + re.escape(other.lower()) + r"(?![a-z])", text):
                score -= 3
    # same-root penalty
    for i in range(len(sol)):
        for j in range(i + 1, len(sol)):
            if len(sol[i]) >= 5 and len(sol[j]) >= 5 and sol[i][:5] == sol[j][:5]:
                score -= 8
    return score


def _worker(args):
    pi, name, grid, fs, bank, prefer, clues = args
    f = Filler(bank, seed=fs)
    sol, nodes, slots = f.solve(grid, prefer=prefer, max_nodes=30000, rngseed=fs, seconds=6.0)
    if sol is None:
        return None
    sc = quality(sol, slots, clues)
    return (sc, pi, name, fs, grid, sol, slots, nodes)


def make_puzzle(meta: dict, grid: list[str], sol: list[str], slots: list[dict], clues: dict[str, str]) -> dict:
    rows = [["." if grid[r][c] == "." else " " for c in range(15)] for r in range(15)]
    for sl, w in zip(slots, sol):
        for (r, c), ch in zip(sl["cells"], w):
            rows[r][c] = ch
    out_clues = []
    for sl, w in zip(slots, sol):
        out_clues.append({"dir": sl["dir"], "answer": w, "text": clues[w]})
    out_clues.sort(key=lambda c: (0 if c["dir"] == "A" else 1,
                                  next(sl["line"] for sl, w in zip(slots, sol) if w == c["answer"]),
                                  next(sl["start"] for sl, w in zip(slots, sol) if w == c["answer"])))
    return {
        "id": meta["id"], "title": meta["title"], "kind": "Large", "size": 15,
        "tone": meta["tone"], "difficulty": meta["difficulty"], "par_minutes": meta["par_minutes"],
        "note": meta["note"], "rows": ["".join(r) for r in rows], "clues": out_clues,
    }


# Titles/notes are assigned after fills are chosen; these are the fallback metadata.
DEFAULT_META = [
    {"id": "L01", "title": "Slow Morning", "tone": 0, "difficulty": 2, "par_minutes": 12,
     "note": "For the slow first cup of the day."},
    {"id": "L02", "title": "Rain on the Window", "tone": 1, "difficulty": 2, "par_minutes": 12,
     "note": "A soft soundtrack for staying in."},
    {"id": "L03", "title": "Kitchen Table", "tone": 2, "difficulty": 2, "par_minutes": 12,
     "note": "Where the day's best talks happen."},
    {"id": "L04", "title": "Book Nook", "tone": 3, "difficulty": 2, "par_minutes": 13,
     "note": "One more chapter, then bed. Maybe."},
    {"id": "L05", "title": "Road Trip", "tone": 4, "difficulty": 2, "par_minutes": 13,
     "note": "Snacks packed, playlist ready."},
    {"id": "L06", "title": "Movie Night", "tone": 0, "difficulty": 2, "par_minutes": 13,
     "note": "Blanket fort, popcorn, lights low."},
    {"id": "L07", "title": "Garden Notes", "tone": 1, "difficulty": 2, "par_minutes": 13,
     "note": "Dirt under our nails, sun on our backs."},
]


def main() -> int:
    clues = load_clues()
    bank: dict[int, dict[str, str]] = {L: {} for L in range(3, 11)}
    for w, c in clues.items():
        if 3 <= len(w) <= 10 and w not in UNWANTED and w not in AVOID_IN_NEW_FILLS:
            bank[len(w)][w] = c
    prefer = {L: set(bank[L].keys()) for L in bank}
    print("clue bank:", {L: len(bank[L]) for L in sorted(bank)}, flush=True)
    if "--check" in sys.argv:
        data = json.loads(OUT.read_text())
        overrides = json.loads((HERE / "large_clue_overrides.json").read_text()) if (HERE / "large_clue_overrides.json").exists() else {}
        errs = []
        for p in data:
            local = dict(clues)
            local.update(overrides.get(p.get("id", ""), {}))
            errs += validate(p, local)
        errs += content_errors(data)
        print("validation errors:", len(errs))
        for e in errs[:40]:
            print(" ", e)
        return 1 if errs else 0

    pats = all_patterns()
    print("patterns:", len(pats), flush=True)
    tasks = []
    for pi, (name, g) in enumerate(pats):
        for fs in range(48):
            tasks.append((pi, name, g, fs, bank, prefer, clues))
    t0 = time.time()
    results = []
    with Pool(processes=min(12, os.cpu_count() or 4)) as pool:
        for r in pool.imap_unordered(_worker, tasks, chunksize=1):
            if r is not None:
                results.append(r)
    results.sort(key=lambda r: -r[0])
    print(f"solutions: {len(results)} in {time.time() - t0:.1f}s", flush=True)
    # Keep one fill per distinct grid, best first.
    chosen, used_grids = [], set()
    for r in results:
        sc, pi, name, fs, grid, sol, slots, nodes = r
        key = tuple(grid)
        if key in used_grids:
            continue
        p = make_puzzle(DEFAULT_META[len(chosen)], grid, sol, slots, clues)
        errs = validate(p, clues)
        if errs:
            print("skip", name, fs, errs[:3], flush=True)
            continue
        used_grids.add(key)
        chosen.append((sc, name, fs, p, [w for w, sl in zip(sol, slots) if len(w) >= 6]))
        print(f"pick {len(chosen)}: {name} seed={fs} score={sc:.1f} longs={chosen[-1][4]}", flush=True)
        if len(chosen) >= 7:
            break
    if len(chosen) < 7:
        print(f"only found {len(chosen)} clean fills; {OUT.name} left unchanged", file=sys.stderr)
        return 1
    out = []
    for i, (sc, name, fs, p, longs) in enumerate(chosen):
        out.append(p)
    OUT.write_text(json.dumps(out, indent=2) + "\n")
    print("wrote", OUT)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

#!/usr/bin/env python3
"""Build large_puzzles.json from scripts/large_fills.json + curated clue banks,
validate every puzzle, and merge the 15x15s ahead of the small puzzles into puzzles.json.

Nothing is written unless every check passes."""
from __future__ import annotations
import json, os, sys
from pathlib import Path
HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(HERE))
import gen_large as gl
import gen_puzzles as gp

# Titles and notes that replace the ones recorded in large_fills.json.
META = {
    "L01": {"title": "Dig Here", "note": "A little mystery, a good map, and nowhere to be."},
    "L02": {"title": "Lights Left On", "note": "A cozy little haunting. Blanket recommended."},
    "L03": {"title": "Night-Light", "note": "Soft glow, big pillow."},
    "L04": {"title": "Look Up", "note": "The sky is putting on a show."},
    "L05": {"title": "Pull Up a Log", "note": "The fire is just getting good."},
    "L06": {"title": "Something Ripe", "note": "Fill a basket. Stay for the afternoon."},
    "L07": {"title": "House Lights Down", "note": "Good seats, big voices, phones away."},
}


def write_atomic(path: Path, data: list) -> None:
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps(data, indent=2) + "\n")
    os.replace(tmp, path)


def main() -> int:
    clues = gl.load_clues()
    # extra final clue file
    extra = HERE / "large_missing_clues.txt"
    if extra.exists():
        for raw in extra.read_text(encoding="utf-8").splitlines():
            raw = raw.strip()
            if not raw or "|" not in raw:
                continue
            w, c = raw.split("|", 1)
            clues.setdefault(w.strip().upper(), c.strip())
    overrides = json.loads((HERE / "large_clue_overrides.json").read_text()) if (HERE / "large_clue_overrides.json").exists() else {}
    fills = json.loads((HERE / "large_fills.json").read_text())
    large = []
    errors = []
    answers_by_id = {f["id"]: set(f["sol"]) for f in fills}
    for pid, mapping in overrides.items():
        for word in mapping:
            if word not in answers_by_id.get(pid, set()):
                errors.append(f"{pid}: override for {word}, which is not in that grid")
    for f in fills:
        grid, sol, slots = f["grid"], f["sol"], f["slots"]
        local = dict(clues)
        local.update(overrides.get(f["id"], {}))
        miss = [w for w in sol if w not in local]
        errors += [f"{f['id']}: missing clue for {w}" for w in miss]
        rows = [["." if grid[r][c] == "." else " " for c in range(15)] for r in range(15)]
        for sl, w in zip(slots, sol):
            for (r, c), ch in zip(sl["cells"], w):
                rows[r][c] = ch
        out_clues = []
        for sl, w in zip(slots, sol):
            if w in local:
                out_clues.append({"dir": sl["dir"], "answer": w, "text": local[w]})
        def key(c):
            sl = next(sl for sl, w in zip(slots, sol) if w == c["answer"])
            return (0 if c["dir"] == "A" else 1, sl["line"], sl["start"])
        out_clues.sort(key=key)
        meta = {**f, **META.get(f["id"], {})}
        p = {"id": f["id"], "title": meta["title"], "kind": "Large", "size": 15,
             "tone": f["tone"], "difficulty": f["difficulty"], "par_minutes": f["par_minutes"],
             "note": meta["note"], "rows": ["".join(r) for r in rows], "clues": out_clues}
        if not miss:
            errors += gl.validate(p, local)
        large.append(p)

    small = json.loads((HERE / "small_puzzles.json").read_text(encoding="utf-8"))
    errors += gp.validate_all(small)
    for p in small:
        errors += gl.mention_errors(p)

    merged = large + [p for p in small if p.get("kind") != "Large"]
    errors += gl.content_errors(merged)
    if errors:
        print(f"{len(errors)} validation errors; nothing written:", file=sys.stderr)
        for e in errors:
            print(" ", e, file=sys.stderr)
        return 1

    pairs = [line for p in merged for line in gl.review_pairs(p)]
    print(f"look-alike pairs to eyeball ({len(pairs)}):", ", ".join(pairs))
    write_atomic(ROOT / "large_puzzles.json", large)
    write_atomic(ROOT / "puzzles.json", merged)
    print(f"wrote puzzles.json: {len(large)} Large + {len(merged)-len(large)} small")
    return 0

if __name__ == "__main__":
    raise SystemExit(main())

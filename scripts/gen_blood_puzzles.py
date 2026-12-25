#!/usr/bin/env python3
"""Turn the validated puzzles.json into Blood source for Dearly."""
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
src = ROOT / "puzzles.json"
out = ROOT / "src" / "puzzles.blood"


def blood_str(s: str) -> str:
    s = s.replace("\\", "\\\\").replace('"', '\\"').replace("$", "$$")
    s = s.replace("\n", " ").replace("\r", " ")
    return f'"{s}"'


def main() -> int:
    data = json.loads(src.read_text())
    if not isinstance(data, list) or not data:
        print("puzzles.json must be a non-empty list", file=sys.stderr)
        return 1
    lines = [
        "/// Dearly's bundled crosswords, authored for one person and kept close.",
        "/// Generated from puzzles.json by scripts/gen_blood_puzzles.py; edit the JSON, not this file.",
        "namespace dearly.puzzles",
        "",
        "pub fn build_all() -> Vec<dearly.Puzzle> {",
        "    let out: Vec<dearly.Puzzle> = []",
    ]
    for p in data:
        size = int(p["size"])
        rows = p["rows"]
        assert len(rows) == size and all(len(r) == size for r in rows), p["id"]
        lines.append("    out.push(dearly.build_puzzle(")
        lines.append(
            "        %s, %s, %s, %s,"
            % (blood_str(p["id"]), blood_str(p["title"]), blood_str(p["kind"]), blood_str(p["note"]))
        )
        lines.append(
            "        %du8, %du8, %du8, %du8, %s,"
            % (size, int(p["tone"]), int(p["difficulty"]), int(p["par_minutes"]), blood_str("/".join(rows)))
        )
        lines.append("        [")
        for c in p["clues"]:
            d = 0 if c["dir"] == "A" else 1
            lines.append(
                "            dearly.ClueSeed { dir: %du8, answer: %s, text: %s },"
                % (d, blood_str(c["answer"]), blood_str(c["text"]))
            )
        lines.append("        ],")
        lines.append("    ))")
    lines += ["    move out", "}", ""]
    out.write_text("\n".join(lines))
    print(f"wrote {out} with {len(data)} puzzles")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

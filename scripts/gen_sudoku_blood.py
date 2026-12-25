#!/usr/bin/env python3
"""Generate src/sudokus.blood from scripts/sudoku_bank.json (366 unique-solution 9x9 puzzles)."""
import json
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
bank = json.loads((HERE / "sudoku_bank.json").read_text())
assert len(bank) == 366
data = ""
for sol, mask, grade, givens in bank:
    assert len(sol) == 81 and len(mask) == 81 and grade in (0, 1)
    assert givens == mask.count("1")
    data += sol + mask + str(grade)
assert len(data) == 366 * 163
out = f'''/// Dearly's bundled daily sudokus, kept close.
/// Generated from scripts/sudoku_bank.json by scripts/gen_sudoku_blood.py; edit the JSON, not this file.
/// Each record is 81 solution digits, 81 given-mask digits, and a difficulty digit.
namespace dearly.sudokus

pub const COUNT: u64 = 366u64
const RECORD: u64 = 163u64
const DATA: str = "{data}"

/// (solution, given mask, grade) for a zero-based sudoku index.
pub fn seed_for(ix: u64) -> (str, str, u8) {{
    let i = ix % COUNT
    let at = i * RECORD
    let solution = DATA[at..at + 81u64]
    let mask = DATA[at + 81u64..at + 162u64]
    let grade = DATA.byte(at + 162u64) - '0'
    (solution, mask, grade)
}}
'''
(ROOT / "src" / "sudokus.blood").write_text(out)
print(f"wrote src/sudokus.blood with {len(bank)} sudokus ({len(data)} bytes)")

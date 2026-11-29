# Cube Solver — Rubik's Cube solver

A Kociemba two-phase solver for the make.fun bounty
"Build the best Rubik's Cube solver, 29 November 2026"
(`rubiks-cube-solver-01-run-20261129`).

## What it does

One program, `main.ts` at the repo root, answers all 10 cubes of a set
in a single run. It reads `/input/<id>/cube.txt` (54-letter facelet
string, Kociemba order U,R,F,D,L,B) and writes
`/output/<id>/solution.txt` — a space-separated move string in the
half-turn metric — for every instance.

## Method

Cubie model (`cp`/`co`/`ep`/`eo`) with a two-phase search:

- **Tables, generated deterministically at startup** by breadth-first
  search (no clock, no randomness anywhere): move tables for the
  twist (2187), flip (2048) and slice (495) coordinates, corner/edge
  permutation tables (40320 each), and four combined pruning tables —
  flip+slice, twist+slice, corner-perm+slice-perm+parity, and
  UD-edge-perm+slice-perm+parity.
- **Phase 1** reaches the G1 subgroup (corners oriented, edges
  oriented, middle-slice edges in the slice) with a depth-first search
  in fixed move order, skipping same-face repeats and commuting
  opposite-face pairs (after U no D, after R no L, after F no B).
- **Phase 2** solves inside G1 with the ten G1 moves, guided by the
  phase-2 pruning tables, moves ordered by heuristic.
- **Total-length search:** total lengths are tried from short to long
  (16, 17, …, 22); the first length with a solution wins. Each
  phase-2 attempt is node-capped so one bad G1 state cannot eat the
  budget, and a cumulative node guard switches late cubes to a cheap
  L=22-only search if the run ever approaches the wall budget.
- **Determinism:** the search is budgeted purely by node count.
  Two executions write byte-identical outputs.

## Results (practice set, kit's `grade-local` scorer)

| instance | moves | points |
|----------|-------|--------|
| i001 | 20 | 592,000 |
| i002 | 21 | 608,163 |
| i003 | 20 | 592,000 |
| i004 | 21 | 555,556 |
| i005 | 20 | 712,000 |
| i006 | 20 | 592,000 |
| i007 | 20 | 592,000 |
| i008 | 19 | 698,615 |
| i009 | 20 | 712,000 |
| i010 | 21 | 608,163 |

**Practice score: 626,250** (house baseline two-phase 1.0.0: 564,967).
All 10 instances answered, two runs byte-identical, ~12 s wall for the
whole set (limit 60 s).

## Run it

```sh
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Node 22, no dependencies, nothing installed. MIT licensed.

# Rubik's Cube solver

[![make.fun · rubiks-cube-solver-01-run-20261206](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/Daniel5733/rubiks-solver/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206/leaderboard)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/Daniel5733/rubiks-solver/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)

An entry for the make.fun bounty [Build the best Rubik's Cube solver, 6 December 2026](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206).

`main.ts` reads each `/input/<id>/cube.txt` and writes `/output/<id>/solution.txt`. It needs Node 22 and nothing else.
There are no dependencies and no network access, and all tables are built at startup.

## Approach

This is Kociemba's two-phase algorithm, set up to look for short solutions rather than fast ones.

- **Six views per cube.** The cube is searched as given, turned bodily about the two other axes, and as the inverse of
  each of those. A solution found in any view is mapped back to the original cube and checked by replaying it.
- **Phase-1 distance table.** The table holds the distance to the subgroup ⟨U, D, R2, L2, F2, B2⟩ for twist × flip ×
  slice positions (2.2G states). It is stored once per class of (slice positions, flip) under the 16 symmetries that
  keep the U–D axis, which gives 64,430 classes × 2,187 twists. It is filled breadth-first up to distance 8 in about
  a second, and every other state reads as "at least 9". The self-test (`SOLVER_SELFTEST=1`) checks the table against
  the published counts of phase-1 distances.
- **Lower bounds on the full distance.** During phase 1, a branch is cut when it cannot beat the best solution so far.
  Two bounds are used for this: the phase-1 distance seen along the two other axes, and an exact corner pattern
  database. The corner database covers 88M states, stored as 2,768 symmetry classes × 2,187 twists, and the self-test
  checks it against the published counts.
- **Phase 2.** Phase 2 searches with IDA* using two tables: corner permutation × slice permutation, and edge
  permutation × slice permutation.
- **Deterministic budget.** All work is counted in search nodes, and the clock is never read. Each cube's search can be
  paused and resumed per (phase-1 length, view) task. Every cube first gets 30% ÷ 10 of the 230M-node budget. The rest
  goes, one task at a time, to the cube whose best solution is longest. Every scramble has at most 18 moves, so a best
  of 19 or more can surely be improved. Two runs give byte-identical output.

Peak memory is about 255 MB, well under the 512 MB limit.

Environment knobs for development: `SOLVER_NODES` (total budget), `SOLVER_FIRST` (first-pass share), `SOLVER_P1CAP`,
`SOLVER_LOG=1` and `SOLVER_SELFTEST=1`. `tools/eval.mjs <kit> <set>` runs the solver on a set and scores it with the
kit's scorer.

## Results

Scores are out of 1,000,000. "Practice" is the kit's practice set. s1–s3 are extra sets that I drew with the kit's own
generator from seeds of my own. Times were measured on this development machine.

| version | change | practice | s1 | s2 | s3 | time (10 cubes) |
|---|---|---|---|---|---|---|
| house baseline (two-phase 1.0.0) | | 585,405 | 621,931 | 576,382 | 551,423 | 2.7 s (Docker) |
| v1 `c0edc38` | plain two-phase, six views, pair pruning tables, 5M nodes/cube | 700,906 | | | | 2.5 s |
| v1 | same, 50M nodes/cube | 716,323 | | | | 29 s |
| v2 `0e9209b` | symmetry-reduced phase-1 table, corner database, three-axis bounds, 20M nodes/cube | 736,744 | | | | 14 s |
| v2 | same, 60M nodes/cube | 787,292 | | | | 43 s |
| v3 `d5a5fe2` | resumable searches; spare budget goes to the longest solutions (200M total) | 743,222 | 818,134 | 766,602 | 745,957 | 14.6 s |
| v4 `9aca409` | peak memory 429 → 255 MB; 260M total | 743,222 | | | | 22.2 s (Docker) |
| v5 (current) | 230M total | **743,222** | **830,989** | **766,602** | **753,612** | 19.4 s (Docker, slower of 2 runs) |

Here is the current version graded with the kit's grader
(`node cli/makefun.mjs grade-local --kit . --bot <repo> --driver docker`):
score 743,222, all 10 answered, executions of 18.8 s and 19.4 s, reproduced byte for byte.

On practice the current version scores 743,222 against the baseline's 585,405, and its solution lengths are
19, 18, 18, 19, 18, 19, 19, 18, 19 and 16 moves. The scrambles were 16–18 moves long.

Things I tried that did not help:
- Fewer views searched deeper (2 or 4 instead of 6) scored lower.
- Storing the phase-1 table as residues mod 3 (35 MB instead of 141 MB) gave the same results and was slightly slower
  on this machine.
- Raising the table cap to 10 makes the build roughly ten times slower, which does not fit the time budget.

## License

MIT, see [LICENSE](LICENSE).

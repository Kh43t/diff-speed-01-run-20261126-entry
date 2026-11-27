# diff-speed-01-run-20261126-entry

[![make.fun · diff-speed-01-run-20261126](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/Kh43t/diff-speed-01-run-20261126-entry/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/Kh43t/diff-speed-01-run-20261126-entry/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)

A fast drop-in for makefun-diff 1.0.0, built for the make.fun competition
"Diff two texts faster, 27 November 2026" (`diff-speed-01-run-20261126`).

`solve.js` exports `run(input)`, which returns exactly the answer
makefun-diff 1.0.0 returns for `{ old, new }` — same patch format, same
Myers greedy search with the same deletion tie-break, same hunks, same
trailing-newline `%` marker — but faster: lines are interned to integer
ids, and the search keeps its state in one flat `Int32Array` instead of
one linked-list path object per step, so the hot loop allocates nothing.
`main.ts` is the harness driver: it reads `/input/cases.json` and writes
`/output/answers.json`.

Run locally against the practice set with the competition kit:

```
node cli/makefun.mjs grade-local --kit . --bot <this repository> --driver process
```

MIT licensed.

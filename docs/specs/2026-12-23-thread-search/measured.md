# Thread search: measured on 2026-12-23

The numbers behind [the thread search design](../2026-12-23-thread-search-design.md),
section 2. Every number is from one laptop and synthetic data. None is a promise for another
machine.

## What was run

- **Machine:** Windows 11, 12 logical processors, 16 GB, the database files on the internal SSD
  and in the OS cache. Node 26.15.1, whose bundled SQLite is 3.54.1 with `ENABLE_FTS5`.
  The repository requires Node 24; its v24 line bundles the same SQLite 3.54.1 with the same FTS5
  flag (see the design's Sources). Node 24 itself was not run.
- **Data:** [bench.mjs](bench.mjs) builds a hub database from this repository's migration 001 (plus
  `status_for` from 005) and fills it with synthetic threads and messages, whose text comes from
  [bench-text.mjs](bench-text.mjs): 12 agents, 2 participants per thread, about 10 messages per
  thread (3 to 17), bodies of 40 to 200 words from 130 common English words, a long tail of 6,100
  domain words and 14 code-like tokens. 80% of threads closed, one in ten a task, one in 37 an event
  whose messages are external. A fixed seed makes every run the same data.
- **The index:** the design's migration (two FTS5 tables with external content, insert
  triggers, `rebuild`), run in one transaction after the data is loaded.
- **Searches:** each search runs the design's Q1, Q2 and Q3 together 25 times; the middle and
  the 24th of the 25, sorted, are reported as p50 and p95. Two forms of Q2 are timed: the design's
  (newest 500 matches, then the filters, counted per thread) and the dropped one (filters inside
  the scan, ranked with `bm25()`).
- **Inserts:** 500 bodies, one transaction each, with the trigger and then without it.
- **Worst cases, after the review:** [adversarial.mjs](adversarial.mjs),
  on the 1,000,000-message database: a term taken as a phrase against the same input taken as
  words; the whole-index walk for words that are common but rarely together; and, with filters,
  the newest 500 matches first against a wider first scan (the newest 5,000, then 500 that pass),
  and subjects over the whole index against the newest 5,000. Seven runs each (one for the slow
  phrases); the middle and the slowest are reported. [plans.mjs](plans.mjs)
  prints the final Q1 and Q2's query plans and times.
- **Alternatives:** [probe.mjs](probe.mjs) builds other indexes on a copy
  of the 200,000-message database (the subject in every message row, body only without stemming,
  `detail='column'`, trigram) and times the parts of a search and a `LIKE` scan.

Run it again:

```
MIGRATION_001=<repo>/apps/hub/src/db/migrations/001-init.ts node bench.mjs <scratch dir> 20000 10 porter
```

Never point it at a real database: it deletes the file it is about to create.

After the runs, five of the synthetic vocabulary's words and one code-like token were swapped for
others, the scripts were formatted, and the text generator moved to a file of its own. No measured
search uses a swapped word. A rerun of bench.mjs at 200,000 messages on 2026-12-24, after those
changes, gave the same match counts and the same query plans on every line of run-200k.txt. Its
timings, on a laptop busy with other work, were 1.3 to 2.9 times the recorded ones, and 4.3
times for the search for "the" (5.0 ms against 1.2 ms).

## Raw output

- [run-200k.txt](run-200k.txt): 20,000 threads, 199,754 messages.
- [run-1m.txt](run-1m.txt): 100,000 threads, 1,002,809 messages.
- [probe-200k.txt](probe-200k.txt): the alternatives.
- [adv-1m.txt](adv-1m.txt): the worst cases, on a fresh build of the
  1,000,000-message database (same script and seed).
- [plans-1m.txt](plans-1m.txt): the final Q1 and Q2.

run-1m.txt timed each term as a phrase and Q1 over all subjects, the forms first designed. The
design now takes words only and caps Q1; adv-1m.txt and plans-1m.txt time those.

The design's 1,000,000-message column is run-1m.txt itself. Its 200,000-message column and its
alternatives come from first runs done earlier the same day with the same script and seed;
run-200k.txt and probe-200k.txt are second runs kept as the record, so their timings differ a
little. Sizes are the same in both. The `LIKE` scan varied most: 394 to 944 ms in the first run, 265 to
583 ms in the second.

## Not measured

Node 24 itself; Linux and the hub's container; a cold file cache; many searches at once; the cost
of `heldBy` (at most 20 calls of the owner reader per search).

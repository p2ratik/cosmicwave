// Adversarial searches on a database bench.mjs built. Scratch data only.
// Run: node adversarial.mjs db/hub-100000-10-porter.sqlite
import { DatabaseSync } from 'node:sqlite';

const db = new DatabaseSync(process.argv[2], { readOnly: true });
const time = (fn, n = 7) => {
  const runs = [];
  let out;
  for (let i = 0; i < n; i++) {
    const s = process.hrtime.bigint();
    out = fn();
    runs.push(Number(process.hrtime.bigint() - s) / 1e6);
  }
  runs.sort((a, b) => a - b);
  return { p50: +runs[n >> 1].toFixed(1), max: +runs[n - 1].toFixed(1), rows: out.length };
};
// The phrase form (each term one quoted string) and the word form the design now uses.
const phrase = (w) =>
  w
    .split(/\s+/)
    .map((x) => `"${x.replaceAll('"', '""')}"`)
    .join(' ');
const words = (w) =>
  [...new Set(w.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])]
    .slice(0, 8)
    .map((x) => `"${x}"`)
    .join(' ');
const filters = `($kind IS NULL OR t.kind = $kind) AND ($participant IS NULL OR EXISTS (SELECT 1 FROM thread_participants tp
  WHERE tp.thread_id = t.id AND tp.participant_id = $participant))`;
const scan = db.prepare(
  'SELECT rowid FROM message_search WHERE message_search MATCH $q ORDER BY rowid DESC LIMIT 501',
);
const full = db.prepare('SELECT COUNT(*) AS n FROM message_search WHERE message_search MATCH $q');
const capFirst =
  db.prepare(`WITH hits AS (SELECT rowid AS seq FROM message_search WHERE message_search MATCH $q ORDER BY rowid DESC LIMIT 501)
  SELECT m.thread_id, COUNT(*) n, MAX(h.seq) seq FROM hits h JOIN messages m ON m.seq = h.seq JOIN threads t ON t.id = m.thread_id
  WHERE ${filters} GROUP BY m.thread_id ORDER BY n DESC, seq DESC LIMIT 20`);
const twoTier =
  db.prepare(`WITH scanned AS (SELECT rowid AS seq FROM message_search WHERE message_search MATCH $q ORDER BY rowid DESC LIMIT 5001),
  hits AS (SELECT s.seq, m.thread_id FROM scanned s JOIN messages m ON m.seq = s.seq JOIN threads t ON t.id = m.thread_id
    WHERE ${filters} ORDER BY s.seq DESC LIMIT 501)
  SELECT thread_id, COUNT(*) n, MAX(seq) seq FROM hits GROUP BY thread_id ORDER BY n DESC, seq DESC LIMIT 20`);
const subjUncapped = db.prepare(`SELECT t.id FROM thread_search s JOIN threads t ON t.id = s.rowid
  WHERE thread_search MATCH $q AND ${filters} ORDER BY s.rowid DESC LIMIT 20`);
const subjCapped =
  db.prepare(`WITH s AS (SELECT rowid AS id FROM thread_search WHERE thread_search MATCH $q ORDER BY rowid DESC LIMIT 5001)
  SELECT t.id FROM s JOIN threads t ON t.id = s.id WHERE ${filters} ORDER BY t.id DESC LIMIT 20`);
const run16 = 'the-'.repeat(16).slice(0, 64);
const log = (o) => console.log(JSON.stringify(o));

// 1. Phrases: one run each is enough to show the cost.
for (const [label, w] of [
  ['phrase: one 64-char run of "the-"', run16],
  ['phrase: two such runs', `${run16} ${run16}`],
  ['phrase: "the-of" (two common words, rarely adjacent)', 'the-of'],
  ['phrase: "relay-window"', 'relay-window'],
]) {
  log({ label, form: 'phrase', ...time(() => scan.all({ q: phrase(w) }), 1) });
}
// 2. The same input in the word form.
for (const [label, w] of [
  ['words: eight 64-char runs of "the-"', Array(8).fill(run16).join(' ')],
  ['words: "the-of"', 'the-of'],
  ['words: route-input.ts', 'route-input.ts'],
  ['words: eight common words', 'the hub relay window session thread nats work'],
]) {
  log({
    label,
    form: 'words',
    q: words(w),
    newest501: time(() => scan.all({ q: words(w) })),
    wholeIndexCount: time(() => [full.get({ q: words(w) })], 3),
    matching: full.get({ q: words(w) }).n,
  });
}
// 3. Filters: the newest 500 first, or the newest 5,000 then 500 that pass.
for (const [label, w, f] of [
  ['"the" + participant nobody has', 'the', { participant: 'nobody' }],
  ['"relay window" + participant agent-3', 'relay window', { participant: 'agent-3' }],
  ['"the" + kind event', 'the', { kind: 'event' }],
  [
    'eight common words + participant agent-3',
    'the hub relay window session thread nats work',
    { participant: 'agent-3' },
  ],
]) {
  const p = { q: words(w), kind: f.kind ?? null, participant: f.participant ?? null };
  log({
    label,
    capFirst500: time(() => capFirst.all(p)),
    twoTier5000then500: time(() => twoTier.all(p)),
    subjectsUncapped: time(() => subjUncapped.all(p)),
    subjectsCapped5000: time(() => subjCapped.all(p)),
  });
}

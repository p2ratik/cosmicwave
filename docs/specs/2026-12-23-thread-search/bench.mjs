// Thread search benchmark on a synthetic hub database. Scratch only: never run on real data.
// Usage: node bench.mjs <dir> <threads> <messagesPerThread> <tokenizer: porter|trigram>

import { mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { body, domain, rare, rnd } from './bench-text.mjs';

const [dir, threadsArg, perArg, tok = 'porter'] = process.argv.slice(2);
const THREADS = Number(threadsArg);
const PER = Number(perArg);
mkdirSync(dir, { recursive: true });
const file = join(dir, `hub-${THREADS}-${PER}-${tok}.sqlite`);
for (const f of [file, `${file}-wal`, `${file}-shm`]) rmSync(f, { force: true });

const db = new DatabaseSync(file);
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

// The hub's own tables, copied from migration 001 (+ status_for from 005).
const init = readFileSync(process.env.MIGRATION_001, 'utf8').match(
  /MIGRATION_001 = `([\s\S]*)`/,
)[1];
db.exec(init);
db.exec("ALTER TABLE messages ADD COLUMN status_for TEXT NOT NULL DEFAULT '[]'");

const agents = Array.from({ length: 12 }, (_, i) => `agent-${i}`);
const t0 = Date.now();
const insThread =
  db.prepare(`INSERT INTO threads (kind, subject, created_by, created_at, updated_at, status, message_count)
  VALUES ($kind, $subject, $by, $at, $at, $status, $n)`);
const insPart = db.prepare(
  'INSERT INTO thread_participants (thread_id, participant_id, joined_at) VALUES (?, ?, ?)',
);
const insMsg =
  db.prepare(`INSERT INTO messages (id, thread_id, sender_id, kind, body, body_hash, trust, recipients, created_at)
  VALUES ($id, $thread, $from, $kind, $body, 'h', $trust, '[]', $at)`);
const start = Date.parse('2025-12-01T00:00:00Z');
let msgId = 0;
db.exec('BEGIN');
for (let t = 1; t <= THREADS; t++) {
  const at = new Date(start + t * 60_000).toISOString();
  const a = agents[t % agents.length];
  const b = agents[(t * 7 + 3) % agents.length];
  const n = Math.max(1, Math.round(PER * (0.3 + rnd() * 1.4)));
  const first = body();
  const kind = t % 10 === 0 ? 'task' : t % 37 === 0 ? 'event' : 'conversation';
  insThread.run({
    kind,
    subject: first.slice(0, 80),
    by: a,
    at,
    status: rnd() < 0.8 ? 'closed' : 'open',
    n,
  });
  insPart.run(t, a, at);
  insPart.run(t, b, at);
  for (let i = 0; i < n; i++) {
    insMsg.run({
      id: `m${++msgId}`,
      thread: t,
      from: i % 2 ? b : a,
      kind: i ? 'reply' : 'ask',
      body: i ? body() : first,
      trust: kind === 'event' ? 'external' : 'team',
      at,
    });
  }
  if (t % 5000 === 0) {
    db.exec('COMMIT');
    db.exec('BEGIN');
  }
}
db.exec('COMMIT');
db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
const baseBytes = statSync(file).size;
console.log(
  JSON.stringify({
    tok,
    threads: THREADS,
    messages: msgId,
    baseMB: +(baseBytes / 1e6).toFixed(1),
    loadS: (Date.now() - t0) / 1000,
  }),
);

// ---- The migration under test ----
const tokenize = tok === 'trigram' ? "'trigram'" : "'porter unicode61 remove_diacritics 2'";
const MIGRATION = `
CREATE VIRTUAL TABLE message_search USING fts5(
  body, content='messages', content_rowid='seq', tokenize=${tokenize});
CREATE VIRTUAL TABLE thread_search USING fts5(
  subject, content='threads', content_rowid='id', tokenize=${tokenize});
CREATE TRIGGER message_search_insert AFTER INSERT ON messages BEGIN
  INSERT INTO message_search(rowid, body) VALUES (new.seq, new.body);
END;
CREATE TRIGGER thread_search_insert AFTER INSERT ON threads BEGIN
  INSERT INTO thread_search(rowid, subject) VALUES (new.id, new.subject);
END;
INSERT INTO message_search(message_search) VALUES ('rebuild');
INSERT INTO thread_search(thread_search) VALUES ('rebuild');
`;
const m0 = Date.now();
db.exec('BEGIN IMMEDIATE');
db.exec(MIGRATION);
db.exec('COMMIT');
const migrateS = (Date.now() - m0) / 1000;
db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
const afterBytes = statSync(file).size;
const mb = (like) =>
  db.prepare('SELECT SUM(pgsize) AS b FROM dbstat WHERE name LIKE ?').get(like).b / 1e6;
const tables =
  db.prepare("SELECT SUM(pgsize) AS b FROM dbstat WHERE name IN ('messages','threads')").get().b /
  1e6;
console.log(
  JSON.stringify({
    migrateAndBackfillS: migrateS,
    fileBeforeMB: +(baseBytes / 1e6).toFixed(1),
    fileAfterMB: +(afterBytes / 1e6).toFixed(1),
    messagesAndThreadsMB: +tables.toFixed(1),
    messageIndexMB: +mb('message_search%').toFixed(1),
    threadIndexMB: +mb('thread_search%').toFixed(2),
  }),
);

// ---- Queries ----
// Caller text never reaches MATCH syntax: each term becomes a quoted FTS5 string, "" escaped.
const toMatch = (text) =>
  text
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 8)
    .map((w) => `"${w.replaceAll('"', '""')}"`)
    .join(' ');
const SCAN_CAP = 500;
// Body matches: the newest SCAN_CAP matching messages that pass the filters, best per thread.
// The bare seq column takes the row of MIN(score) (SQLite's min/max bare-column rule).
const BODY = `
WITH hits AS (
  SELECT f.rowid AS seq, m.thread_id AS thread_id, bm25(message_search) AS score
  FROM message_search f
  JOIN messages m ON m.seq = f.rowid
  JOIN threads t ON t.id = m.thread_id
  WHERE message_search MATCH $q
    AND ($kind IS NULL OR t.kind = $kind)
    AND ($openOnly = 0 OR t.status = 'open')
    AND ($participant IS NULL OR EXISTS (SELECT 1 FROM thread_participants tp
          WHERE tp.thread_id = m.thread_id AND tp.participant_id = $participant))
  ORDER BY f.rowid DESC LIMIT $cap
)
SELECT thread_id, MIN(score) AS score, seq FROM hits GROUP BY thread_id ORDER BY score LIMIT $limit`;
// The cheaper form: the newest $cap matching messages (no ranking function, so FTS5 walks its
// doclist from the newest row and stops), then filters, then per thread: how many matched, newest.
const BODY_FAST = `
WITH hits AS (
  SELECT rowid AS seq FROM message_search WHERE message_search MATCH $q ORDER BY rowid DESC LIMIT $cap
)
SELECT m.thread_id AS thread_id, COUNT(*) AS matches, MAX(h.seq) AS seq
FROM hits h
JOIN messages m ON m.seq = h.seq
JOIN threads t ON t.id = m.thread_id
WHERE ($kind IS NULL OR t.kind = $kind)
  AND ($openOnly = 0 OR t.status = 'open')
  AND ($participant IS NULL OR EXISTS (SELECT 1 FROM thread_participants tp
        WHERE tp.thread_id = m.thread_id AND tp.participant_id = $participant))
GROUP BY m.thread_id ORDER BY matches DESC, seq DESC LIMIT $limit`;
const SUBJECT = `
SELECT t.id AS thread_id FROM thread_search s JOIN threads t ON t.id = s.rowid
WHERE thread_search MATCH $q
  AND ($kind IS NULL OR t.kind = $kind)
  AND ($openOnly = 0 OR t.status = 'open')
  AND ($participant IS NULL OR EXISTS (SELECT 1 FROM thread_participants tp
        WHERE tp.thread_id = t.id AND tp.participant_id = $participant))
ORDER BY s.rowid DESC LIMIT $limit`;
const EXCERPT = `
SELECT rowid AS seq, snippet(message_search, 0, '[', ']', '…', 24) AS excerpt
FROM message_search WHERE message_search MATCH $q AND rowid IN (SELECT value FROM json_each($seqs))`;

const plan = (sql, params) =>
  db
    .prepare(`EXPLAIN QUERY PLAN ${sql}`)
    .all(params)
    .map((r) => `${'  '.repeat(r.parent ? 1 : 0)}${r.detail}`);
const q = (text, extra = {}) => ({
  q: toMatch(text),
  kind: null,
  openOnly: 0,
  participant: null,
  limit: 10,
  ...extra,
});
console.log('PLAN body\n' + plan(BODY, { ...q('relay window'), cap: SCAN_CAP }).join('\n'));
console.log(
  'PLAN body fast\n' + plan(BODY_FAST, { ...q('relay window'), cap: SCAN_CAP }).join('\n'),
);
console.log('PLAN subject\n' + plan(SUBJECT, q('relay window')).join('\n'));
console.log('PLAN excerpt\n' + plan(EXCERPT, { q: toMatch('relay'), seqs: '[1,2]' }).join('\n'));

const bodies_ = { bm25: db.prepare(BODY), fast: db.prepare(BODY_FAST) };
let body_ = bodies_.bm25;
const subj = db.prepare(SUBJECT),
  ex = db.prepare(EXCERPT);
function time(label, text, extra = {}) {
  const params = q(text, extra);
  const runs = [];
  let rows = [];
  for (let i = 0; i < 25; i++) {
    const s = process.hrtime.bigint();
    const bySubject = subj.all(params);
    rows = body_.all({ ...params, cap: SCAN_CAP });
    ex.all({ q: params.q, seqs: JSON.stringify(rows.map((r) => r.seq)) });
    runs.push(Number(process.hrtime.bigint() - s) / 1e6);
    rows = [...bySubject, ...rows];
  }
  runs.sort((a, b) => a - b);
  const hits = db
    .prepare('SELECT COUNT(*) AS n FROM message_search WHERE message_search MATCH ?')
    .get(params.q).n;
  console.log(
    JSON.stringify({
      label,
      text,
      matchingMessages: hits,
      p50ms: +runs[12].toFixed(2),
      p95ms: +runs[23].toFixed(2),
      maxms: +runs[24].toFixed(2),
    }),
  );
}
for (const [name, stmt] of Object.entries(bodies_)) {
  body_ = stmt;
  console.log(`-- body ranking: ${name}`);
  time('rare word', rare[5]);
  time('mid-tail word', domain[300]);
  time('two topic words', 'relay window');
  time('code token', 'assertCanPost');
  time('path phrase', 'route-input.ts');
  time('very common word', 'the');
  time('three common words', 'the and work');
  time('eight words', 'the hub relay window session thread nats work');
  time('no match', 'zzzznotaword');
  time('open only', 'nats callout', { openOnly: 1 });
  time('one participant', 'relay window', { participant: 'agent-3' });
  time('kind=task', 'relay window', { kind: 'task' });
  time('kind=event (rare kind)', 'the', { kind: 'event' });
}

// Insert cost with the trigger, in the hub's transaction shape (one message per transaction).
const ins =
  db.prepare(`INSERT INTO messages (id, thread_id, sender_id, kind, body, body_hash, trust, recipients, created_at)
  VALUES (?, 1, 'agent-0', 'reply', ?, 'h', 'team', '[]', '2026-12-23T00:00:00Z')`);
const bodies = Array.from({ length: 500 }, body);
const s = process.hrtime.bigint();
for (let i = 0; i < bodies.length; i++) {
  db.exec('BEGIN IMMEDIATE');
  ins.run(`x${i}`, bodies[i]);
  db.exec('COMMIT');
}
const withTrigger = Number(process.hrtime.bigint() - s) / 1e6 / bodies.length;
db.exec("INSERT INTO message_search(message_search, rank) VALUES ('integrity-check', 1)");
db.exec("INSERT INTO thread_search(thread_search, rank) VALUES ('integrity-check', 1)");
console.log('integrity-check against the content passed after trigger inserts');
db.exec('DROP TRIGGER message_search_insert');
const s2 = process.hrtime.bigint();
for (let i = 0; i < bodies.length; i++) {
  db.exec('BEGIN IMMEDIATE');
  ins.run(`y${i}`, bodies[i]);
  db.exec('COMMIT');
}
const without = Number(process.hrtime.bigint() - s2) / 1e6 / bodies.length;
console.log(
  JSON.stringify({
    insertMsWithIndex: +withTrigger.toFixed(3),
    insertMsWithout: +without.toFixed(3),
  }),
);
const check = db
  .prepare('SELECT COUNT(*) AS n FROM message_search WHERE message_search MATCH ?')
  .get(toMatch(bodies[0].split(' ')[3])).n;
console.log(JSON.stringify({ triggerIndexedNewRows: check > 0 }));
db.close();

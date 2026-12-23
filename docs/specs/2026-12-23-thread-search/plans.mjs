// EXPLAIN QUERY PLAN for the design's final Q1 and Q2. Scratch data only.
import { DatabaseSync } from 'node:sqlite';

const db = new DatabaseSync(process.argv[2], { readOnly: true });
const f = (id) => `($kind IS NULL OR t.kind = $kind) AND ($openOnly = 0 OR t.status = 'open')
  AND ($participant IS NULL OR EXISTS (SELECT 1 FROM thread_participants tp WHERE tp.thread_id = ${id} AND tp.participant_id = $participant))`;
const Q1 = `WITH s AS (SELECT rowid AS id FROM thread_search WHERE thread_search MATCH $q ORDER BY rowid DESC LIMIT 5001)
SELECT t.id AS thread_id FROM s JOIN threads t ON t.id = s.id WHERE ${f('t.id')} ORDER BY t.id DESC LIMIT $limit`;
const Q2 = `WITH hits AS (SELECT rowid AS seq FROM message_search WHERE message_search MATCH $q ORDER BY rowid DESC LIMIT 501)
SELECT m.thread_id AS thread_id, COUNT(*) AS matches, MAX(h.seq) AS seq, (SELECT COUNT(*) FROM hits) AS scanned
FROM hits h JOIN messages m ON m.seq = h.seq JOIN threads t ON t.id = m.thread_id WHERE ${f('m.thread_id')}
GROUP BY m.thread_id ORDER BY matches DESC, seq DESC LIMIT $limit`;
const p = { q: '"relay" "window"', kind: null, openOnly: 0, participant: null, limit: 20 };
const time = (sql) => {
  const st = db.prepare(sql);
  const r = [];
  for (let i = 0; i < 9; i++) {
    const s = process.hrtime.bigint();
    st.all(p);
    r.push(Number(process.hrtime.bigint() - s) / 1e6);
  }
  r.sort((a, b) => a - b);
  return r[4].toFixed(1);
};
for (const [n, sql] of [
  ['Q1', Q1],
  ['Q2', Q2],
]) {
  console.log(n, 'p50', time(sql), 'ms');
  for (const row of db.prepare('EXPLAIN QUERY PLAN ' + sql).all(p))
    console.log('  ', row.id, row.parent, row.detail);
}

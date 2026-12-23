// Probes on a fresh copy of a database bench.mjs built: split timings, and the size of alternative indexes.
import { DatabaseSync } from 'node:sqlite';

const db = new DatabaseSync(process.argv[2]);
const size = (prefix) =>
  +(
    db.prepare('SELECT SUM(pgsize) AS b FROM dbstat WHERE name LIKE ?').get(`${prefix}%`).b / 1e6
  ).toFixed(1);
const t = (fn) => {
  const runs = [];
  for (let i = 0; i < 25; i++) {
    const s = process.hrtime.bigint();
    fn();
    runs.push(Number(process.hrtime.bigint() - s) / 1e6);
  }
  runs.sort((a, b) => a - b);
  return { p50: +runs[12].toFixed(2), p95: +runs[23].toFixed(2) };
};
const q = (w) =>
  w
    .split(/\s+/)
    .map((x) => `"${x.replaceAll('"', '""')}"`)
    .join(' ');

const HITS = `SELECT f.rowid AS seq, m.thread_id, bm25(message_search) AS score
  FROM message_search f JOIN messages m ON m.seq = f.rowid JOIN threads t ON t.id = m.thread_id
  WHERE message_search MATCH $q ORDER BY f.rowid DESC LIMIT $cap`;
const HITS_NO_RANK = `SELECT f.rowid AS seq FROM message_search f WHERE message_search MATCH $q ORDER BY f.rowid DESC LIMIT $cap`;
const EXCERPT = `SELECT rowid, snippet(message_search, 0, '[', ']', '…', 24) AS x FROM message_search
  WHERE message_search MATCH $q AND rowid IN (SELECT value FROM json_each($seqs))`;
const hits = db.prepare(HITS),
  bare = db.prepare(HITS_NO_RANK),
  ex = db.prepare(EXCERPT);
for (const w of ['dw4bp', 'dw60', 'relay window', 'the and work', 'route-input.ts']) {
  const rows = hits.all({ q: q(w), cap: 500 });
  const seqs = JSON.stringify(rows.slice(0, 10).map((r) => r.seq));
  console.log(
    JSON.stringify({
      w,
      hitsWithRank: t(() => hits.all({ q: q(w), cap: 500 })),
      hitsNoRankNoJoin: t(() => bare.all({ q: q(w), cap: 500 })),
      cap100: t(() => hits.all({ q: q(w), cap: 100 })),
      excerpts10: t(() => ex.all({ q: q(w), seqs })),
    }),
  );
}
db.exec("INSERT INTO message_search(message_search) VALUES ('optimize')");
console.log(
  'after optimize',
  JSON.stringify({
    indexMB: size('message_search'),
    rare: t(() => hits.all({ q: q('dw4bp'), cap: 500 })),
    common3: t(() => hits.all({ q: q('the and work'), cap: 500 })),
  }),
);

const build = (name, cols, tokenize, extra = '') => {
  const s = Date.now();
  db.exec(`CREATE VIRTUAL TABLE ${name} USING fts5(${cols}, content='messages', content_rowid='seq', tokenize=${tokenize}${extra});
    INSERT INTO ${name}(${name}) VALUES ('rebuild');`);
  return { name, MB: size(name), buildS: (Date.now() - s) / 1000 };
};
// D: the subject copied into every message row, through a view as external content.
{
  const s = Date.now();
  db.exec(`CREATE VIEW alt_d_source AS SELECT m.seq AS seq, t.subject AS subject, m.body AS body
      FROM messages m JOIN threads t ON t.id = m.thread_id;
    CREATE VIRTUAL TABLE alt_d USING fts5(subject, body, content='alt_d_source', content_rowid='seq',
      tokenize='porter unicode61 remove_diacritics 2');
    INSERT INTO alt_d(alt_d) VALUES ('rebuild');`);
  console.log(
    JSON.stringify({
      name: 'alt_d_subject_in_every_row',
      MB: size('alt_d'),
      buildS: (Date.now() - s) / 1000,
    }),
  );
}
console.log(
  JSON.stringify(build('alt_body_porter', 'body', "'porter unicode61 remove_diacritics 2'")),
);
console.log(JSON.stringify(build('alt_body_plain', 'body', "'unicode61 remove_diacritics 2'")));
console.log(
  JSON.stringify(
    build(
      'alt_body_detail_col',
      'body',
      "'porter unicode61 remove_diacritics 2'",
      ", detail='column'",
    ),
  ),
);
console.log(JSON.stringify(build('alt_body_trigram', 'body', "'trigram'")));
const tri = db.prepare(
  `SELECT rowid FROM alt_body_trigram WHERE alt_body_trigram MATCH $q ORDER BY rowid DESC LIMIT 500`,
);
console.log(
  JSON.stringify({
    trigram: {
      rare: t(() => tri.all({ q: q('dw4bp') })),
      common3: t(() => tri.all({ q: q('the and work') })),
    },
  }),
);
// LIKE scan for comparison: the no-index approach.
const like = db.prepare(`SELECT seq FROM messages WHERE body LIKE $p ORDER BY seq DESC LIMIT 500`);
console.log(
  JSON.stringify({
    likeScan: {
      rare: t(() => like.all({ p: '%dw4bp%' })),
      none: t(() => like.all({ p: '%zzzznotaword%' })),
    },
  }),
);
const tsize = db
  .prepare("SELECT SUM(pgsize) AS b FROM dbstat WHERE name IN ('messages','threads')")
  .get().b;
console.log(JSON.stringify({ messagesAndThreadsMB: +(tsize / 1e6).toFixed(1) }));

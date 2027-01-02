import { describe, expect, it } from 'vitest';
import { Db } from './database';
import { migrate } from './migrate';
import { MIGRATION_001 } from './migrations/001-init';
import { MIGRATION_002 } from './migrations/002-idempotency-withheld';
import { MIGRATION_003 } from './migrations/003-enrollment';
import { MIGRATION_004 } from './migrations/004-sessions';
import { MIGRATION_005 } from './migrations/005-delivery-class';
import { MIGRATION_006 } from './migrations/006-session-delivery';
import { MIGRATION_007 } from './migrations/007-mesh-window';
import { MIGRATION_008 } from './migrations/008-relay';
import { MIGRATION_009 } from './migrations/009-events';
import { MIGRATION_013 } from './migrations/013-thread-search';
import { MIGRATION_014 } from './migrations/014-hand-overs';

const BEFORE: [number, string][] = [
  [1, MIGRATION_001],
  [2, MIGRATION_002],
  [3, MIGRATION_003],
  [4, MIGRATION_004],
  [5, MIGRATION_005],
  [6, MIGRATION_006],
  [7, MIGRATION_007],
  [8, MIGRATION_008],
  [9, MIGRATION_009],
  [13, MIGRATION_013],
  [14, MIGRATION_014],
];
const AT = '2026-12-30T09:00:00.000Z';

/** A database as version 14 left it. */
function atVersion14(): Db {
  const db = new Db(':memory:');
  db.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
  for (const [version, sql] of BEFORE) {
    db.exec(sql);
    db.run('INSERT INTO schema_migrations VALUES ($version, $at)', { version, at: AT });
  }
  return db;
}

/** One question handed over and answered, and the next one still open. */
function addRows(db: Db): void {
  const threadId = db.run(
    `INSERT INTO threads (kind, subject, created_by, created_at, updated_at)
     VALUES ('conversation', 'x', 'alice-agent', $at, $at)`,
    { at: AT },
  ).lastInsertRowid;
  for (const [n, ended] of [[1, 'answered'] as const, [2, null] as const]) {
    const seq = db.run(
      `INSERT INTO messages (id, thread_id, sender_id, kind, body, body_hash, trust, recipients, created_at)
       VALUES ($id, $threadId, 'alice-agent', 'ask', 'q', 'h', 'team', '[]', $at)`,
      { id: `msg-${n}`, threadId, at: AT },
    ).lastInsertRowid;
    db.run(
      `INSERT INTO hand_overs
         (agent_id, thread_id, message_seq, session_id, passed_by, created_at, due_at, ended_at, ended)
       VALUES ('bob-agent', $threadId, $seq, 's-private', 'window', $at, $at, $endedAt, $ended)`,
      { threadId, seq, at: AT, endedAt: ended && AT, ended },
    );
  }
}

const rows = (db: Db) => db.all<Record<string, unknown>>('SELECT * FROM hand_overs ORDER BY id');
const NEW = { task_id: null, taken_at: null, pointer_seq: null };

describe('the columns of a task that is handed over', () => {
  it('a database at version 14 gains them empty, and keeps its rows', () => {
    const db = atVersion14();
    addRows(db);
    const before = rows(db);
    expect(before).toMatchObject([{ ended: 'answered' }, { ended: null }]);
    expect(migrate(db)).toBe(1);
    expect(rows(db)).toEqual(before.map((row) => ({ ...row, ...NEW })));
    expect(migrate(db)).toBe(0);
  });

  it('a new database has them', () => {
    const db = new Db(':memory:');
    migrate(db);
    addRows(db);
    expect(rows(db)).toMatchObject([NEW, NEW]);
  });
});

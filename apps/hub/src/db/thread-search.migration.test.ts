import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RpcParams } from '@cosmicwave/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CallContext } from '../contracts';
import type { MessagingServiceImpl } from '../modules/messaging/messaging.service';
import { sendHandlers } from '../modules/messaging/send.handlers';
import { createServiceHarness } from '../testing/services';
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

const BEFORE = [
  MIGRATION_001,
  MIGRATION_002,
  MIGRATION_003,
  MIGRATION_004,
  MIGRATION_005,
  MIGRATION_006,
  MIGRATION_007,
  MIGRATION_008,
  MIGRATION_009,
];

const AT = '2026-10-16T09:00:00.000Z';

function addThread(db: Db, subject: string): number {
  return db.run(
    `INSERT INTO threads (kind, subject, created_by, created_at, updated_at)
     VALUES ('conversation', $subject, 'alice-agent', $at, $at)`,
    { subject, at: AT },
  ).lastInsertRowid;
}

let n = 0;
function addMessage(db: Db, threadId: number, body: string): number {
  return db.run(
    `INSERT INTO messages (id, thread_id, sender_id, kind, body, body_hash, trust, recipients, created_at)
     VALUES ($id, $threadId, 'alice-agent', 'ask', $body, 'h', 'team', '[]', $at)`,
    { id: `msg-${++n}`, threadId, body, at: AT },
  ).lastInsertRowid;
}

const search = (table: 'message_search' | 'thread_search') => (db: Db, words: string) => {
  const q = words
    .split(' ')
    .map((w) => `"${w}"`)
    .join(' ');
  return db
    .all<{ id: number }>(`SELECT rowid AS id FROM ${table} WHERE ${table} MATCH $q`, { q })
    .map((r) => r.id);
};
const bodies = search('message_search');
const subjects = search('thread_search');

/** Compares the index with the text it was built from; throws when they disagree. */
const intact = (db: Db, table: 'message_search' | 'thread_search') =>
  db.exec(`INSERT INTO ${table}(${table}, rank) VALUES ('integrity-check', 1)`);

describe('the thread search index', () => {
  let dir: string;
  let db: Db;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'thread-search-'));
    db = new Db(join(dir, 'hub.sqlite'));
  });
  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('finds what was stored before the upgrade', () => {
    for (const sql of BEFORE) db.exec(sql);
    db.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT)');
    BEFORE.forEach((_, i) => {
      db.run('INSERT INTO schema_migrations VALUES ($version, $at)', { version: i + 1, at: AT });
    });
    const thread = addThread(db, 'Payout retries');
    const message = addMessage(db, thread, 'the ledger drops a row');
    expect(migrate(db)).toBe(1);
    expect(bodies(db, 'ledger')).toEqual([message]);
    expect(subjects(db, 'payout')).toEqual([thread]);
    intact(db, 'message_search');
    intact(db, 'thread_search');
  });

  it('follows a deleted and an edited message', () => {
    migrate(db);
    const thread = addThread(db, 'x');
    const gone = addMessage(db, thread, 'walrus');
    const edited = addMessage(db, thread, 'giraffe');
    db.run('DELETE FROM messages WHERE seq = $gone', { gone });
    db.run("UPDATE messages SET body = 'zebra' WHERE seq = $edited", { edited });
    intact(db, 'message_search');
    expect([bodies(db, 'walrus'), bodies(db, 'giraffe')]).toEqual([[], []]);
    expect(bodies(db, 'zebra')).toEqual([edited]);
  });

  it('follows a deleted and a renamed thread', () => {
    migrate(db);
    const gone = addThread(db, 'walrus');
    const renamed = addThread(db, 'giraffe');
    db.run('DELETE FROM threads WHERE id = $gone', { gone });
    db.run("UPDATE threads SET subject = 'zebra' WHERE id = $renamed", { renamed });
    intact(db, 'thread_search');
    expect([subjects(db, 'walrus'), subjects(db, 'giraffe')]).toEqual([[], []]);
    expect(subjects(db, 'zebra')).toEqual([renamed]);
  });

  it('is not written when a row changes but its text does not', () => {
    migrate(db);
    const thread = addThread(db, 'walrus');
    const message = addMessage(db, thread, 'giraffe');
    const writes = () => db.get<{ n: number }>('SELECT total_changes() AS n')?.n ?? 0;
    const before = writes();
    db.run("UPDATE threads SET status = 'closed' WHERE id = $thread", { thread });
    db.run("UPDATE messages SET status = 'info' WHERE seq = $message", { message });
    expect(writes() - before).toBe(2); // the two rows themselves, nothing in the index
    expect([subjects(db, 'walrus'), bodies(db, 'giraffe')]).toEqual([[thread], [message]]);
  });

  it.each([
    ['limits', 'raise the limit', 'stems English words'],
    ['cafe', 'the Café list', 'ignores accents and case'],
    ['viet', 'Việt', 'ignores two accents on one letter'],
    ['route input ts', 'see route-input.ts', 'splits a file name into words'],
  ])('finds %j in %j (%s)', (words, text) => {
    migrate(db);
    const thread = addThread(db, text);
    const message = addMessage(db, thread, text);
    expect(bodies(db, words)).toEqual([message]);
    expect(subjects(db, words)).toEqual([thread]);
  });
});

describe('the index and the hub’s own posts', () => {
  const setup = () => {
    const h = createServiceHarness();
    const { db } = h.ctx;
    const alice = { id: 'alice-agent', kind: 'agent' as const, roles: [] };
    const call = (method: CallContext['method']): CallContext => ({
      actor: alice,
      caller: alice,
      method,
      session: null,
      notes: [],
    });
    const thread = () =>
      h.messaging.createThread({
        kind: 'conversation',
        subject: 'x',
        createdBy: 'alice-agent',
        participants: ['bob-agent'],
      }).id;
    return { h, db, call, thread, send: sendHandlers(h.messaging as MessagingServiceImpl) };
  };

  it('a post that is rolled back leaves nothing to find; one that commits is found at once', () => {
    const { h, db, thread } = setup();
    const threadId = thread();
    const post = (body: string) =>
      h.messaging.post({ threadId, senderId: 'alice-agent', kind: 'ask', body });
    expect(() =>
      db.transaction(() => {
        post('walrus');
        expect(bodies(db, 'walrus')).toHaveLength(1);
        throw new Error('rolled back');
      }),
    ).toThrow('rolled back');
    expect(bodies(db, 'walrus')).toEqual([]);
    post('giraffe');
    expect(bodies(db, 'giraffe')).toHaveLength(1);
  });

  it('indexes a sent message, a system post and an escalation', async () => {
    const { h, db, call, thread, send } = setup();
    const ask: RpcParams<'message.send'> = { kind: 'ask', to: ['bob-agent'], body: 'walrus' };
    await send['message.send'](ask, call('message.send'));
    h.messaging.post({
      threadId: thread(),
      senderId: h.messaging.hubId,
      kind: 'event',
      body: 'giraffe',
      system: true,
    });
    await send.escalate({ question: 'zebra?', urgent: false }, call('escalate'));
    for (const word of ['walrus', 'giraffe', 'zebra']) expect(bodies(db, word)).toHaveLength(1);
    // The subject the hub made from a first line is found too.
    expect(subjects(db, 'walrus')).toHaveLength(1);
  });
});

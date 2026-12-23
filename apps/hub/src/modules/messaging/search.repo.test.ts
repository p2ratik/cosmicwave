import type { ThreadKind, Trust } from '@cosmicwave/protocol';
import { describe, expect, it } from 'vitest';
import { Db } from '../../db/database';
import { migrate } from '../../db/migrate';
import { searchWords, toMatchQuery } from './search';
import {
  BODIES_SQL,
  EXCERPTS_SQL,
  FIRST_TRUST_SQL,
  MESSAGE_SCAN,
  type SearchFilter,
  SearchRepo,
  SUBJECT_SCAN,
  SUBJECTS_SQL,
} from './search.repo';

const AT = '2026-10-16T09:00:00.000Z';

function setup() {
  const db = new Db(':memory:');
  migrate(db);
  let n = 0;
  const thread = (
    subject: string,
    {
      kind = 'conversation',
      status = 'open',
      members = ['alice-agent'],
    }: {
      kind?: ThreadKind;
      status?: 'open' | 'closed';
      members?: string[];
    } = {},
  ): number => {
    const id = db.run(
      `INSERT INTO threads (kind, subject, created_by, created_at, updated_at, status)
       VALUES ($kind, $subject, 'alice-agent', $at, $at, $status)`,
      { kind, subject, status, at: AT },
    ).lastInsertRowid;
    for (const member of members) {
      db.run(
        `INSERT INTO thread_participants (thread_id, participant_id, joined_at)
         VALUES ($id, $member, $at)`,
        { id, member, at: AT },
      );
    }
    return id;
  };
  const message = (threadId: number, body: string, trust: Trust = 'team'): number =>
    db.run(
      `INSERT INTO messages (id, thread_id, sender_id, kind, body, body_hash, trust, recipients, created_at)
       VALUES ($id, $threadId, 'alice-agent', 'ask', $body, 'h', $trust, '[]', $at)`,
      { id: `msg-${++n}`, threadId, body, trust, at: AT },
    ).lastInsertRowid;
  const filter = (query: string, more: Partial<SearchFilter> = {}): SearchFilter => ({
    q: toMatchQuery(searchWords(query)),
    kind: null,
    openOnly: false,
    participant: null,
    limit: 20,
    ...more,
  });
  return { db, repo: new SearchRepo(db), thread, message, filter };
}

describe('SearchRepo.subjects', () => {
  it('finds the subjects that hold every word, newest first', () => {
    const { repo, thread, filter } = setup();
    const older = thread('relay pointers in the window');
    thread('relay only');
    const newer = thread('The window relay');
    expect(repo.subjects(filter('relay window'))).toEqual({ ids: [newer, older], capped: false });
  });

  it('filters by kind, open and participant, and stops at the limit', () => {
    const { repo, thread, filter } = setup();
    const plain = thread('relay');
    const task = thread('relay', { kind: 'task' });
    const closed = thread('relay', { status: 'closed' });
    const bobs = thread('relay', { members: ['bob-agent'] });
    const ids = (more: Partial<SearchFilter>) => repo.subjects(filter('relay', more)).ids;
    expect(ids({ kind: 'task' })).toEqual([task]);
    expect(ids({ openOnly: true })).toEqual([bobs, task, plain]);
    expect(ids({ participant: 'bob-agent' })).toEqual([bobs]);
    expect(ids({ limit: 2 })).toEqual([bobs, closed]);
  });
});

describe('SearchRepo.bodies', () => {
  it('counts matching messages per thread: most first, then the newest match', () => {
    const { repo, thread, message, filter } = setup();
    const [once, twice, later] = [thread('a'), thread('b'), thread('c')];
    message(twice, 'relay window');
    const b = message(twice, 'the window and the relay');
    const a = message(once, 'relay window');
    message(once, 'relay, but not the other word');
    const c = message(later, 'window relay');
    expect(repo.bodies(filter('relay window'))).toEqual({
      hits: [
        { threadId: twice, matches: 2, seq: b },
        { threadId: later, matches: 1, seq: c },
        { threadId: once, matches: 1, seq: a },
      ],
      capped: false,
    });
  });

  it('filters by kind, open and participant, and stops at the limit', () => {
    const { repo, thread, message, filter } = setup();
    const plain = thread('a');
    const task = thread('b', { kind: 'task' });
    const closed = thread('c', { status: 'closed' });
    const bobs = thread('d', { members: ['bob-agent'] });
    for (const id of [plain, task, closed, bobs]) message(id, 'relay');
    const ids = (more: Partial<SearchFilter>) =>
      repo.bodies(filter('relay', more)).hits.map((h) => h.threadId);
    expect(ids({ kind: 'task' })).toEqual([task]);
    expect(ids({ openOnly: true })).toEqual([bobs, task, plain]);
    expect(ids({ participant: 'bob-agent' })).toEqual([bobs]);
    expect(ids({ limit: 2 })).toEqual([bobs, closed]);
  });

  it('looks at the newest matches only, whatever the filter, and says so', () => {
    const { db, repo, thread, message, filter } = setup();
    db.transaction(() => {
      message(thread('old', { kind: 'task' }), 'relay');
      const busy = thread('busy');
      for (let i = 0; i < 600; i++) message(busy, 'relay');
    });
    expect(repo.bodies(filter('relay', { kind: 'task' }))).toEqual({ hits: [], capped: true });
    expect(repo.bodies(filter('relay')).capped).toBe(true);
  });

  it('says so for subjects too, even when no newest match passes the filter', () => {
    const { db, repo, thread, filter } = setup();
    db.transaction(() => {
      thread('relay', { kind: 'task' });
      for (let i = 0; i <= SUBJECT_SCAN; i++) thread('relay');
    });
    expect(repo.subjects(filter('relay', { kind: 'task' }))).toEqual({ ids: [], capped: true });
    expect(repo.subjects(filter('relay', { limit: 1 })).capped).toBe(true);
  });

  it('keeps the threads with the most matches when the limit cuts', () => {
    const { repo, thread, message, filter } = setup();
    const [twice, newer] = [thread('a'), thread('b')];
    message(twice, 'relay');
    message(twice, 'relay');
    message(newer, 'relay');
    expect(repo.bodies(filter('relay', { limit: 1 })).hits[0]?.threadId).toBe(twice);
  });

  it('looks at 500 messages and 5,000 subjects', () => {
    expect([MESSAGE_SCAN, SUBJECT_SCAN]).toEqual([500, 5000]);
  });

  it('is not capped when exactly the cap matches', () => {
    const { db, repo, thread, message, filter } = setup();
    db.transaction(() => {
      for (let i = 1; i < SUBJECT_SCAN; i++) thread('relay');
      thread('relay');
      const busy = thread('busy');
      for (let i = 0; i < MESSAGE_SCAN; i++) message(busy, 'relay');
    });
    const { hits, capped } = repo.bodies(filter('relay'));
    expect([hits[0]?.matches, capped]).toEqual([MESSAGE_SCAN, false]);
    expect(repo.subjects(filter('relay')).capped).toBe(false);
  });
});

describe('SearchRepo.excerpts and firstTrust', () => {
  it('cuts about 16 words around the match and marks the matched words', () => {
    const { repo, thread, message, filter } = setup();
    const filler = Array.from({ length: 40 }, (_, i) => `w${i}`).join(' ');
    const seq = message(thread('a'), `${filler} the relay window ${filler}`);
    const text = repo.excerpts(filter('relay window').q, [seq]).get(seq) ?? '';
    expect(text).toContain('[relay] [window]');
    expect(text.replaceAll('…', '').trim().split(/\s+/).length).toBeLessThanOrEqual(16);
    expect(repo.excerpts(filter('relay').q, [])).toEqual(new Map());
  });

  it('cuts only the messages it is asked for', () => {
    const { repo, thread, message, filter } = setup();
    const id = thread('a');
    const [first, , third] = [
      message(id, 'relay one'),
      message(id, 'relay two'),
      message(id, 'relay three'),
    ];
    expect(repo.excerpts(filter('relay').q, [first, third])).toEqual(
      new Map([
        [first, '[relay] one'],
        [third, '[relay] three'],
      ]),
    );
  });

  it("tells each thread's first message's trust", () => {
    const { repo, thread, message } = setup();
    const [event, talk, empty] = [thread('a'), thread('b'), thread('c')];
    message(event, 'x', 'external');
    message(event, 'y');
    message(talk, 'x');
    message(talk, 'y', 'external');
    expect(repo.firstTrust([event, talk, empty])).toEqual(
      new Map([
        [event, 'external'],
        [talk, 'team'],
      ]),
    );
  });
});

describe('a query cannot reach the match syntax', () => {
  const HOSTILE = [
    ...['"', '*', '^', ':', '(', ')', 'NEAR(', 'AND', 'OR', 'NOT', 'body:', 'subject:', '\u0000'],
    ...['""', "'", 'a"b', '-relay', '{body}', '+', 'x'.repeat(200), "'; DROP TABLE messages; --"],
  ];
  it.each(HOSTILE)('%j, alone or beside a word', (text) => {
    const { repo, thread, message, filter } = setup();
    const literal = thread('and or not near body subject relay');
    message(literal, 'and or not near body subject relay');
    const other = thread('walrus');
    message(other, 'walrus');
    for (const query of [text, `relay ${text}`, `${text} relay`]) {
      let f: SearchFilter;
      try {
        f = filter(query);
      } catch (error) {
        // No word in it: refused before any SQL.
        expect(error).toMatchObject({ code: 'invalid_request' });
        continue;
      }
      const found = [...repo.subjects(f).ids, ...repo.bodies(f).hits.map((h) => h.threadId)];
      expect(found).not.toContain(other);
      if (query.split(' ').every((w) => ['relay', 'AND', 'OR', 'NOT', 'NEAR('].includes(w))) {
        expect(found).toEqual([literal, literal]);
      }
    }
  });

  it.each([
    ['\u0437\u0430\u0301\u043c\u043e\u043a', '\u0437\u0430\u043c\u043e\u043a'],
    ['re\u0301sume\u0301', 'R\u00e9sum\u00e9'],
    ['\u1112\u1161\u11ab', '\u1112\u1161\u11ab'],
  ])('finds %j in %j', (query, stored) => {
    const { repo, thread, filter } = setup();
    const id = thread(stored);
    expect(repo.subjects(filter(query)).ids).toEqual([id]);
  });

  it('reads an operator as a word: every one must be there', () => {
    const { repo, thread, filter } = setup();
    const literal = thread('relay and window');
    thread('relay window');
    expect(repo.subjects(filter('relay AND window')).ids).toEqual([literal]);
  });
});

describe('query plans', () => {
  it.each([
    ['subjects', SUBJECTS_SQL, 'thread_search'],
    ['bodies', BODIES_SQL, 'message_search'],
    ['excerpts', EXCERPTS_SQL, 'message_search'],
    ['firstTrust', FIRST_TRUST_SQL, 'j'],
  ])('%s scans nothing but its index and its capped hits', (_name, sql, index) => {
    const { db, thread, message } = setup();
    // With rows and statistics the planner has more to choose from than on an empty database.
    db.transaction(() => {
      for (let i = 0; i < 50; i++) message(thread('relay'), 'relay');
    });
    db.exec('ANALYZE');
    const plan = db.all<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`).map((row) => row.detail);
    const scans = plan.filter((d) => d.startsWith('SCAN')).map((d) => d.split(' ')[1]);
    expect(scans[0]).toBe(index);
    for (const s of scans)
      expect([index, 's', 'h', 'hits', 'counted', 'found', 'json_each']).toContain(s);
    // Every other table is reached by its key.
    for (const d of plan.filter((d) => d.startsWith('SEARCH'))) {
      expect(d).toMatch(/USING (INTEGER PRIMARY KEY|COVERING INDEX|INDEX messages_thread)/);
    }
  });
});

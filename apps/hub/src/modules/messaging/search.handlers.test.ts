import type { RpcResult } from '@cosmicwave/protocol';
import { describe, expect, it } from 'vitest';
import { internalId } from '../../core/ids';
import { ids, startSearch } from './search.fixture';

describe('thread.search', () => {
  it('finds a thread between two other agents, with what thread.get says of it and who wrote the match', async () => {
    const { h, bob, thread, search } = await startSearch();
    const id = thread('Payout retries', 'the ledger drops a row when the relay restarts');
    const { threads, olderMatchesSkipped } = await search({ query: 'ledger relay' });
    const read = (await h.dispatch(
      { caller: 'bob-agent', method: 'thread.get', session: bob },
      { threadId: `thr-${id}` },
    )) as RpcResult<'thread.get'>;
    expect(threads).toEqual([
      {
        thread: read.thread,
        subjectTrust: 'team',
        matchedSubject: false,
        matches: 1,
        excerpt: {
          messageId: read.messages[0]?.id,
          from: 'alice-agent',
          createdAt: '2026-10-16T09:00:00.000Z',
          trust: 'team',
          text: 'the [ledger] drops a row when the [relay] restarts',
        },
        heldBy: null,
      },
    ]);
    expect(olderMatchesSkipped).toBe(false);
  });

  it('has no excerpt for a thread only its subject matches, and puts it first', async () => {
    const { thread, search } = await startSearch();
    const subject = thread('ledger', 'nothing here');
    const body = thread('other', 'the ledger');
    const result = await search({ query: 'ledger' });
    expect(ids(result)).toEqual([subject, body]);
    expect(result.threads[0]).toMatchObject({ matchedSubject: true, matches: 0, excerpt: null });
  });

  it("counts a subject match's messages even when busier threads fill the limit", async () => {
    const { thread, messaging, search } = await startSearch({ perThreadPerHour: 1000 });
    const named = thread('ledger', 'the ledger');
    const busy = thread('busy', 'one ledger');
    messaging.post({ threadId: busy, senderId: 'carol-agent', kind: 'reply', body: 'two ledger' });
    const result = await search({ query: 'ledger', limit: 1 });
    expect(ids(result)).toEqual([named]);
    expect(result.threads[0]).toMatchObject({ matchedSubject: true, matches: 1 });
    expect(result.threads[0]?.excerpt?.text).toBe('the [ledger]');
  });

  it('takes `me` for the caller, and searches everyone by default', async () => {
    const { thread, messaging, search } = await startSearch();
    const others = thread('ledger');
    const mine = thread('ledger');
    messaging.addParticipants(mine, ['bob-agent']);
    expect(ids(await search({ query: 'ledger' }))).toEqual([mine, others]);
    expect(ids(await search({ query: 'ledger', participant: 'me' }))).toEqual([mine]);
    expect(ids(await search({ query: 'ledger', participant: 'carol-agent' }))).toHaveLength(2);
  });

  it('finds closed threads unless asked for open ones only', async () => {
    const { thread, messaging, search } = await startSearch();
    const id = thread('ledger');
    messaging.closeThread(id, 'alice-agent');
    expect(ids(await search({ query: 'ledger' }))).toEqual([id]);
    expect(ids(await search({ query: 'ledger', openOnly: true }))).toEqual([]);
  });

  it('filters by kind', async () => {
    const { h, thread, search } = await startSearch();
    const talk = thread('ledger');
    const { threadId } = h.services.tasks.create(
      { title: 'ledger', description: '', priority: 'normal', labels: [], dependsOn: [] },
      { id: 'alice-agent', kind: 'agent', roles: [] },
    );
    expect(ids(await search({ query: 'ledger', kind: 'conversation' }))).toEqual([talk]);
    expect(ids(await search({ query: 'ledger', kind: 'task' }))).toEqual([
      internalId('thread', threadId),
    ]);
  });

  it('says when older matches were not looked at', async () => {
    const { h, thread, search } = await startSearch();
    const id = thread('busy');
    h.context.db.transaction(() => {
      for (let i = 0; i <= 500; i++) {
        h.context.db.run(
          `INSERT INTO messages (id, thread_id, sender_id, kind, body, body_hash, created_at)
           VALUES ($key, $id, 'alice-agent', 'reply', 'ledger', 'h', '2026-10-16T09:00:00.000Z')`,
          { key: `msg-${i}`, id },
        );
      }
    });
    expect((await search({ query: 'ledger' })).olderMatchesSkipped).toBe(true);
  });

  it('labels external text, in the subject and in the excerpt', async () => {
    const { messaging, search } = await startSearch();
    const { id } = messaging.createThread({
      kind: 'event',
      subject: 'CI failed on agents',
      createdBy: messaging.hubId,
      participants: ['alice-agent'],
    });
    const post = (body: string, trust: 'team' | 'external') =>
      messaging.post({
        ...{ threadId: id, senderId: messaging.hubId, kind: 'event', body, system: true },
        trust,
      });
    post('ledger job red', 'external');
    const [found] = (await search({ query: 'ledger' })).threads;
    expect(found).toMatchObject({ subjectTrust: 'external', excerpt: { trust: 'external' } });
    // A later team message does not make the outside subject the team's.
    post('looking at the walrus', 'team');
    const [later] = (await search({ query: 'walrus' })).threads;
    expect(later).toMatchObject({ subjectTrust: 'external', excerpt: { trust: 'team' } });
  });

  it("labels a task made from outside text, its subject and the hub's note alike", async () => {
    const { h, search } = await startSearch();
    const task = { title: 'ledger down', description: 'the ledger', priority: 'normal' as const };
    h.services.tasks.create(
      { ...task, labels: [], dependsOn: [], trust: 'external' },
      { id: 'hermes', kind: 'service', roles: [] },
    );
    const { threads } = await search({ query: 'ledger' });
    expect(threads).toHaveLength(1);
    expect(threads[0]).toMatchObject({ matchedSubject: true, subjectTrust: 'external' });
  });

  it('keeps an excerpt short whatever stands between its words', async () => {
    const { thread, search } = await startSearch();
    thread('x', `${'-'.repeat(15_000)} ledger ${'-'.repeat(15_000)}`);
    const text = (await search({ query: 'ledger' })).threads[0]?.excerpt?.text ?? '';
    expect(text).toContain('[ledger]');
    expect([...text].length).toBeLessThanOrEqual(400);
  });

  it('answers no match with no threads', async () => {
    const { search } = await startSearch();
    expect(await search({ query: 'walrus' })).toEqual({ threads: [], olderMatchesSkipped: false });
  });
});

describe('thread.search: which of your sessions holds a thread', () => {
  it("names the caller's own sessions only, private or not, live or away", async () => {
    const { thread, messaging, sessions, open, bob, search } = await startSearch();
    const held = (session: string, agent = 'bob-agent') => {
      const id = thread('ledger');
      messaging.addParticipants(id, ['bob-agent']);
      sessions.take(agent, session, id);
      return id;
    };
    const [priv, active, away, alices] = [
      open('bob-agent'),
      open('bob-agent'),
      open('bob-agent'),
      open('alice-agent'),
    ];
    sessions.activate('bob-agent', active, 'window');
    const expected = new Map<number, unknown>([
      [held(bob), { sessionId: bob, you: true, private: true, liveness: 'live' }],
      [held(priv), { sessionId: priv, you: false, private: true, liveness: 'live' }],
      [held(active), { sessionId: active, you: false, private: false, liveness: 'live' }],
      [held(away), { sessionId: away, you: false, private: true, liveness: 'away' }],
      [held(alices, 'alice-agent'), null],
    ]);
    sessions.unreachable(away);
    const result = await search({ query: 'ledger' });
    expect(new Map(ids(result).map((id, i) => [id, result.threads[i]?.heldBy]))).toEqual(expected);
    expect(JSON.stringify(result)).not.toContain(alices);
  });

  it('names the session that holds a thread through its parent, as routing does', async () => {
    const { thread, messaging, sessions, bob, search } = await startSearch();
    const parent = thread('x');
    messaging.addParticipants(parent, ['bob-agent']);
    sessions.activate('bob-agent', bob, 'window');
    sessions.take('bob-agent', bob, parent);
    messaging.createThread({
      kind: 'conversation',
      subject: 'ledger',
      createdBy: 'alice-agent',
      participants: ['bob-agent'],
      parentThreadId: parent,
    });
    const { threads } = await search({ query: 'ledger' });
    expect(threads[0]?.heldBy).toMatchObject({ sessionId: bob, you: true, private: false });
  });

  it("names the private session a teammate's question under its thread waits for", async () => {
    const { thread, messaging, sessions, bob, searchAs } = await startSearch();
    const parent = thread('x');
    messaging.addParticipants(parent, ['bob-agent']);
    sessions.take('bob-agent', bob, parent);
    const window = sessions.open('bob-agent', { clientVersion: '0.8.0', meshWindow: true });
    sessions.activate('bob-agent', window.session.id, 'window');
    const { id } = messaging.createThread({
      kind: 'conversation',
      subject: 'ledger',
      createdBy: 'alice-agent',
      participants: ['bob-agent'],
      parentThreadId: parent,
    });
    messaging.post({ threadId: id, senderId: 'alice-agent', kind: 'ask', body: 'which one?' });
    const { threads } = await searchAs('bob-agent', window.session.id, { query: 'ledger' });
    const holder = { sessionId: bob, you: false, private: true, liveness: 'live' };
    expect(threads[0]?.heldBy).toEqual(holder);
  });

  it('marks nothing read and claims nothing', async () => {
    const { thread, messaging, sessions, bob, search } = await startSearch();
    const id = thread('ledger', null);
    messaging.addParticipants(id, ['bob-agent']);
    messaging.post({ threadId: id, senderId: 'alice-agent', kind: 'ask', body: 'the ledger?' });
    sessions.activate('bob-agent', bob, 'window');
    expect((await search({ query: 'ledger' })).threads).toHaveLength(1);
    expect(messaging.unreadThreadCount('bob-agent')).toBe(1);
    expect(sessions.ownerOf(id, 'bob-agent')).toBeNull();
  });
});

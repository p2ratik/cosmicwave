import { type Logger, ManualClock } from '@cosmicwave/common';
import type { RpcParamsInput, RpcResult } from '@cosmicwave/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import { createHub, type Hub } from '../../app';
import { internalId } from '../../core/ids';
import { MemoryPorts } from '../../ports';
import { testTeamConfig } from '../../testing/fixtures';

type Params = RpcParamsInput<'thread.search'>;
type Result = RpcResult<'thread.search'>;

let hub: Hub | null = null;
afterEach(async () => {
  await hub?.stop();
  hub = null;
});

/** The whole hub in memory, without NATS: real registration, router, sessions and limits. */
async function start(limits: Record<string, number> = {}) {
  const logged: unknown[] = [];
  const record = (...args: unknown[]) => logged.push(args);
  const logger = {
    ...{ trace: record, debug: record, info: record, warn: record, error: record, fatal: record },
    child: () => logger,
  } as unknown as Logger;
  const ports = new MemoryPorts();
  const h = await createHub({
    loaded: testTeamConfig({ hub: { http: { enabled: false } }, limits }),
    dataDir: ':memory:',
    nats: null,
    ports: { delivery: ports, events: ports },
    clock: new ManualClock('2026-10-16T09:00:00.000Z'),
    logger,
  });
  hub = h;
  const { messaging, sessions } = h.services;
  const open = (agent: string) =>
    sessions.open(agent, { clientVersion: '0.8.0', repo: 'acme/api' }).session.id;
  const thread = (subject: string, body: string | null = null, from = 'alice-agent') => {
    const other = from === 'carol-agent' ? 'alice-agent' : 'carol-agent';
    const { id } = messaging.createThread({
      kind: 'conversation',
      subject,
      createdBy: from,
      participants: [other],
    });
    if (body !== null) messaging.post({ threadId: id, senderId: from, kind: 'ask', body });
    return id;
  };
  const searchAs = (caller: string, session: string | null, params: Params, actAs?: string) =>
    h.dispatch(
      {
        caller,
        method: 'thread.search',
        ...(session ? { session } : {}),
        ...(actAs ? { actAs } : {}),
      },
      params,
    ) as Promise<Result>;
  const bob = open('bob-agent');
  const search = (params: Params) => searchAs('bob-agent', bob, params);
  return { h, messaging, sessions, logged, open, thread, bob, search, searchAs };
}

const ids = (r: Result) => r.threads.map((t) => internalId('thread', t.thread.id));

describe('thread.search', () => {
  it('finds a thread between two other agents, with what thread.get says of it and who wrote the match', async () => {
    const { h, bob, thread, search } = await start();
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
    const { thread, search } = await start();
    const subject = thread('ledger', 'nothing here');
    const body = thread('other', 'the ledger');
    const result = await search({ query: 'ledger' });
    expect(ids(result)).toEqual([subject, body]);
    expect(result.threads[0]).toMatchObject({ matchedSubject: true, matches: 0, excerpt: null });
  });

  it("counts a subject match's messages even when busier threads fill the limit", async () => {
    const { thread, messaging, search } = await start({ perThreadPerHour: 1000 });
    const named = thread('ledger', 'the ledger');
    const busy = thread('busy', 'one ledger');
    messaging.post({ threadId: busy, senderId: 'carol-agent', kind: 'reply', body: 'two ledger' });
    const result = await search({ query: 'ledger', limit: 1 });
    expect(ids(result)).toEqual([named]);
    expect(result.threads[0]).toMatchObject({ matchedSubject: true, matches: 1 });
    expect(result.threads[0]?.excerpt?.text).toBe('the [ledger]');
  });

  it('takes `me` for the caller, and searches everyone by default', async () => {
    const { thread, messaging, search } = await start();
    const others = thread('ledger');
    const mine = thread('ledger');
    messaging.addParticipants(mine, ['bob-agent']);
    expect(ids(await search({ query: 'ledger' }))).toEqual([mine, others]);
    expect(ids(await search({ query: 'ledger', participant: 'me' }))).toEqual([mine]);
    expect(ids(await search({ query: 'ledger', participant: 'carol-agent' }))).toHaveLength(2);
  });

  it('finds closed threads unless asked for open ones only', async () => {
    const { thread, messaging, search } = await start();
    const id = thread('ledger');
    messaging.closeThread(id, 'alice-agent');
    expect(ids(await search({ query: 'ledger' }))).toEqual([id]);
    expect(ids(await search({ query: 'ledger', openOnly: true }))).toEqual([]);
  });

  it('labels external text, in the subject and in the excerpt', async () => {
    const { messaging, search } = await start();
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

  it('keeps an excerpt short whatever stands between its words', async () => {
    const { thread, search } = await start();
    thread('x', `${'-'.repeat(15_000)} ledger ${'-'.repeat(15_000)}`);
    const text = (await search({ query: 'ledger' })).threads[0]?.excerpt?.text ?? '';
    expect(text).toContain('[ledger]');
    expect([...text].length).toBeLessThanOrEqual(400);
  });

  it('answers no match with no threads', async () => {
    const { search } = await start();
    expect(await search({ query: 'walrus' })).toEqual({ threads: [], olderMatchesSkipped: false });
  });
});

describe('thread.search: which of your sessions holds a thread', () => {
  it("names the caller's own sessions only, private or not, live or away", async () => {
    const { thread, messaging, sessions, open, bob, search } = await start();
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

  it('marks nothing read and claims nothing', async () => {
    const { thread, messaging, sessions, bob, search } = await start();
    const id = thread('ledger', null);
    messaging.addParticipants(id, ['bob-agent']);
    messaging.post({ threadId: id, senderId: 'alice-agent', kind: 'ask', body: 'the ledger?' });
    sessions.activate('bob-agent', bob, 'window');
    expect((await search({ query: 'ledger' })).threads).toHaveLength(1);
    expect(messaging.unreadThreadCount('bob-agent')).toBe(1);
    expect(sessions.ownerOf(id, 'bob-agent')).toBeNull();
  });
});

describe('thread.search: who may call it, and what it leaves behind', () => {
  it('refuses humans and services, and an agent without its own session', async () => {
    const { open, searchAs } = await start();
    const query = { query: 'ledger' };
    await expect(searchAs('discord-bridge', null, query, 'alice')).rejects.toMatchObject({
      code: 'forbidden',
    });
    await expect(searchAs('discord-bridge', null, query)).rejects.toMatchObject({
      code: 'forbidden',
    });
    await expect(searchAs('bob-agent', null, query)).rejects.toMatchObject({
      code: 'invalid_request',
    });
    await expect(searchAs('bob-agent', open('alice-agent'), query)).rejects.toMatchObject({
      code: 'not_found',
    });
  });

  it('refuses a query with no word, or one that is too long', async () => {
    const { search } = await start();
    await expect(search({ query: '🎉 -- "' })).rejects.toMatchObject({
      code: 'invalid_request',
      message: 'Search needs at least one word or number',
    });
    await expect(search({ query: 'x'.repeat(201) })).rejects.toMatchObject({
      code: 'invalid_request',
    });
  });

  it('costs a token like any other call', async () => {
    const { search } = await start({ rpcBurst: 2 });
    await search({ query: 'ledger' });
    await search({ query: 'ledger' });
    await expect(search({ query: 'ledger' })).rejects.toMatchObject({ code: 'rate_limited' });
  });

  it('never logs or records the words, whether it works or fails', async () => {
    const { h, logged, search } = await start();
    const word = 'zanzibar';
    const refusals: unknown[] = [];
    const attempt = (params: Params) => search(params).catch((e) => refusals.push(e));
    await attempt({ query: word });
    await attempt({ query: word.repeat(30) });
    h.context.db.exec('DROP TABLE message_search');
    await attempt({ query: word });
    expect(refusals).toHaveLength(2);
    h.context.events.flush();
    const events = h.context.db.all<{ body: string }>('SELECT body FROM events');
    // The failures were recorded, by code: the check below is not looking at nothing.
    expect(JSON.stringify(events)).toContain('thread.search');
    const said = refusals.map((e) => `${e} ${JSON.stringify(e)}`);
    expect(JSON.stringify([logged, events, said])).not.toContain(word);
  });
});

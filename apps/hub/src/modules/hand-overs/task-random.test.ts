import { MINUTE_MS } from '@cosmicwave/common';
import type { HandOverLevel } from '@cosmicwave/common/hand-over';
import type { RpcMethodName } from '@cosmicwave/protocol';
import { describe, expect, it } from 'vitest';
import type { CallContext, PostInput } from '../../contracts';
import { testTeamConfig } from '../../testing/fixtures';
import { PR } from '../../testing/hand-over-working';
import { createDispatchHarness } from '../../testing/services';
import { agent, baseTask, human } from '../../testing/tasks';
import type { MessagingServiceImpl } from '../messaging/messaging.service';
import { sendHandlers } from '../messaging/send.handlers';
import { threadHandlers } from '../messaging/thread.handlers';
import { HandOversRepo } from './hand-overs.repo';
import type { HandOversService } from './service';

const BOB = agent('bob-agent');
const CONVERSATIONS = ['1', '2', '3'].map((n) => `0b6c1a52-3e9f-4d2a-9c11-5f2e8a7d4b1${n}`);

/** The same numbers for the same seed (mulberry32). */
function random(seed: number) {
  let a = seed;
  return (n: number): number => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % n;
  };
}

type Seen = { cameBack: number; underWay: number; activated: number };

/** bob-agent's window, three conversations of its human and two tasks, in a random order of events. */
async function play(seed: number, steps: number, seen: Seen) {
  const pick = random(seed);
  const config = (level: HandOverLevel) => {
    const limits = { perThreadPerHour: 10_000, perSenderPerDay: 10_000 };
    return testTeamConfig({ handOver: { level }, limits });
  };
  let level: HandOverLevel = 'work';
  let hub = createDispatchHarness(config(level));
  const { clock } = hub;
  const { db } = hub.ctx;
  const repo = new HandOversRepo(db);
  const pushed = new Set<string>();
  const log: string[] = [];

  const call = (session: string, method: RpcMethodName, params: object) => {
    const messaging = hub.messaging as MessagingServiceImpl;
    const handlers = {
      ...sendHandlers(messaging),
      ...threadHandlers(messaging),
      ...hub.tasks.handlers,
    } as Partial<Record<RpcMethodName, (params: object, call: CallContext) => unknown>>;
    return db.transaction(() => {
      const ctx: CallContext = { actor: BOB, caller: BOB, method, session, notes: [] };
      const result = handlers[method]?.(params, ctx);
      hub.sessions.recordClaims(ctx, method, params, result);
      return result;
    });
  };
  const hello = (more: object) =>
    hub.sessions.open('bob-agent', { clientVersion: '0.11.0', ...more }).session.id;
  const openWindow = () => {
    const id = hello({ meshWindow: true });
    hub.sessions.activate('bob-agent', id, 'mesh window');
    return id;
  };
  let w = openWindow();
  const ids = new Map(CONVERSATIONS.map((c) => [c, hello({ claudeSessionId: c })] as const));
  const isLive = (id: string | undefined) =>
    hub.sessions.openSessions('bob-agent').some((s) => s.id === id && s.liveness === 'live');
  const settle = async () => {
    for (let i = 0; i < 3; i += 1) {
      await hub.outbox.flush();
      for (let k = 0; k < 4; k += 1) await new Promise((done) => setImmediate(done));
    }
    for (const { ids: sent } of hub.transport.sends.splice(0))
      for (const id of sent) pushed.add(id);
  };
  const tasks = [0, 1].map(() => {
    const input = { ...baseTask, assignee: 'bob-agent' };
    const made = hub.tasks.service.create(input, agent('alice-agent'));
    return { id: Number(made.id.slice(5)), t: Number(made.threadId.slice(4)) };
  });
  await settle();
  const words: string[] = [];
  /** The threads where somebody else did something since their session closed. */
  const touched = new Set<number>();
  const note = (t: number, session: string, last = repo.last('bob-agent', t)) => {
    if (last?.ended === 'gone' && last.session_id !== session) touched.add(t);
  };

  const post = (threadId: number, senderId: string, more: Partial<PostInput>) => {
    const body = `word ${words.length}`;
    const { message } = hub.messaging.post({ threadId, senderId, kind: 'reply', body, ...more });
    words.push(message.id);
  };

  /** The session that has the thread's task, if it is not the window. */
  const doerOf = (t: number) => {
    const has = repo.open('bob-agent', t)?.session_id ?? hub.sessions.ownerOf(t, 'bob-agent');
    return has === w ? null : has;
  };

  const step = async () => {
    const conversation = CONVERSATIONS[pick(3)] ?? '';
    const s = ids.get(conversation) ?? '';
    const who = pick(4) === 0 ? w : s;
    const { id, t } = tasks[pick(2)] ?? { id: 0, t: 0 };
    const doer = doerOf(t) ?? s;
    const task = { taskId: `task-${id}` };
    const thread = { threadId: `thr-${t}` };
    const act = (actor: string, action: string, more: object = {}) => {
      call(actor, 'task.act', { ...task, action, ...more });
      note(t, actor);
    };
    const word = (from: string, more: Partial<PostInput> = {}) => post(t, from, more);
    const events: Record<string, () => unknown> = {
      word: () => word('alice-agent'),
      owner: () => word('bob'),
      outside: () => pick(3) === 0 && word('hermes', { trust: 'external' }),
      handOver: () =>
        (hub.handOvers as HandOversService).pass({
          ...{ agentId: 'bob-agent', callerId: w, threadId: t, targetId: s, atMost: undefined },
        }),
      read: () => {
        const holds = hub.sessions.effectiveOwner(t, 'bob-agent') === s;
        const page = call(s, 'thread.get', { ...thread, limit: 200 }) as {
          messages: Array<{ id: string }>;
        };
        if (holds) for (const m of page.messages) pushed.add(m.id);
      },
      accept: () => act(s, 'accept'),
      windowAccepts: () => act(w, 'accept'),
      block: () => act(who, 'block', { note: 'x' }),
      unblock: () => hub.tasks.service.act(id, 'unblock', {}, human('alice')),
      submit: () => act(who, 'submit', { prUrl: PR }),
      say: () => {
        const status = (['working', 'declined', 'done', undefined] as const)[pick(4)];
        call(who, 'message.send', { kind: 'reply', body: `mine ${log.length}`, ...thread, status });
        note(t, who);
      },
      close: () => hub.sessions.close('bob-agent', s),
      sleep: () => hub.sessions.unreachable(s),
      reopen: () => {
        const left = CONVERSATIONS.find((c) => !isLive(ids.get(c)));
        if (left) ids.set(left, hello({ claudeSessionId: left }));
      },
      take: () => {
        const last = repo.last('bob-agent', t);
        const atMost = (['answer', 'work', undefined] as const)[pick(3)];
        hub.sessions.take('bob-agent', who, t, atMost);
        note(t, who, last);
      },
      deactivate: () => hub.sessions.deactivate('bob-agent', doer),
      activate: () => hub.sessions.activate('bob-agent', doer, 'active'),
      closesAtWork: () => hub.sessions.close('bob-agent', doer),
      assign: () => {
        const to = pick(4) === 0 ? 'carol-agent' : 'bob-agent';
        hub.tasks.service.act(id, 'assign', { to }, human('alice'));
      },
      restart: () => {
        level = (['off', 'answer', 'work', 'work', 'work'] as const)[pick(5)] ?? 'work';
        hub = createDispatchHarness(config(level), { db, clock });
      },
      windowRestarts: () => {
        hub.sessions.close('bob-agent', w);
        w = openWindow();
      },
      time: () => {
        clock.advance((pick(4) + 1) * 12 * MINUTE_MS);
        for (const open of [w, ...ids.values()]) hub.sessions.touch('bob-agent', open);
        hub.sessions.expire(clock.now());
        (hub.handOvers as HandOversService).tick();
      },
    };
    const often = ['handOver', 'accept', 'reopen', 'read', 'word', 'say', 'close', 'time'];
    const names = [...Object.keys(events), ...often, ...often];
    const name = names[pick(names.length)] ?? '';
    const before = tasks.map((x) => repo.last('bob-agent', x.t));
    log.push(`${name} ${t}`);
    if (name === 'restart') await settle();
    clock.advance(1000);
    try {
      events[name]?.();
    } catch {
      // Refused, as it would be on a laptop.
    }
    tasks.forEach((x, i) => {
      const [was, now] = [before[i], repo.last('bob-agent', x.t)];
      if (was?.ended === 'gone' && now?.id === was.id && now.ended === null) {
        seen.cameBack += 1;
        expect(touched.has(x.t), `began twice: ${seed} ${log.join(', ')}`).toBe(false);
      }
      if (now?.ended === null) touched.delete(x.t);
    });
    if (pick(3) > 0) await settle();
    for (const x of tasks) {
      onlyOne(x);
      seenTo(x);
    }
  };
  /** Whoever took a task on is the only session of the agent that may act on it. */
  const onlyOne = ({ id, t }: { id: number; t: number }) => {
    const row = repo.open('bob-agent', t);
    const facts = hub.tasks.service.handOverFacts(id);
    if (!row?.taken_at || level !== 'work') return;
    if (facts?.terminal || facts?.assignee !== 'bob-agent') return;
    const may = hub.sessions
      .openSessions('bob-agent')
      .map((s) => s.id)
      .filter((s) => hub.handOvers.mayAct('bob-agent', s, t) === null);
    seen.underWay += 1;
    expect(may, `who may act: ${seed} ${log.join(', ')}`).toEqual([row.session_id]);
  };

  /** The window was told since then that the task is its own again, or got it anew. */
  const told = (t: number, since: string) =>
    db.get(
      `SELECT 1 FROM messages WHERE thread_id = $t AND created_at >= $since
         AND recipients = '["bob-agent"]'
         AND (body LIKE 'This thread needs you again%' OR json_extract(refs, '$.action') = 'assign')`,
      { t, since },
    ) !== undefined;
  /** That session is open and may act on the thread's task. */
  const mayGoOn = (t: number, session: string | null) =>
    hub.sessions.openSessions('bob-agent').some((s) => s.id === session) &&
    hub.handOvers.mayAct('bob-agent', session ?? '', t) === null;
  /**
   * A task whose session stopped, and that nobody took since, is with an open session that may act on it,
   * or the window was told after that.
   */
  const seenTo = ({ id, t }: { id: number; t: number }) => {
    const facts = hub.tasks.service.handOverFacts(id);
    const last = repo.last('bob-agent', t);
    if (!last?.taken_at || facts?.terminal || facts?.assignee !== 'bob-agent') return;
    const activated = last.ended === 'taken' && !last.stopped;
    if (last.ended !== null && last.ended !== 'gone' && !activated) return;
    const has = last.ended === null ? last.session_id : hub.sessions.ownerOf(t, 'bob-agent');
    if (activated) seen.activated += 1;
    const ok = mayGoOn(t, has) || told(t, last.ended_at ?? '');
    expect(ok, `waits unseen: ${seed} ${log.join(', ')}`).toBe(true);
  };

  const [first] = tasks;
  const [s1] = ids.values();
  if (first && s1 && seed % 3 > 0) {
    const call1 = { agentId: 'bob-agent', callerId: w, threadId: first.t, targetId: s1 };
    (hub.handOvers as HandOversService).pass({ ...call1, atMost: undefined });
    // By a word the task stays where a person can assign it.
    if (seed % 3 === 1) call(s1, 'task.act', { taskId: `task-${first.id}`, action: 'accept' });
    else call(s1, 'message.send', { kind: 'reply', body: 'mine', threadId: `thr-${first.t}` });
  }
  for (let i = 0; i < steps; i += 1) await step();
  // Every laptop but the window's closes for good.
  for (const { id } of hub.sessions.openSessions('bob-agent')) {
    if (id !== w) hub.sessions.close('bob-agent', id);
  }
  (hub.handOvers as HandOversService).tick();
  await settle();
  for (const x of tasks) seenTo(x);
  const lost = words.filter((id) => !pushed.has(id));
  expect(lost, `lost: ${seed} ${log.join(', ')}`).toEqual([]);
}

describe('whatever happens to the sessions of an agent', () => {
  it.each([1, 3, 4, 5, 6, 7, 8, 9, 11])(
    'no two may act on a task that one of them took on, and no message is lost (%i)',
    async (seed) => {
      // How often what this test is about happened.
      const seen = { cameBack: 0, underWay: 0, activated: 0 };
      for (let game = 0; game < 12; game += 1) await play(seed * 1000 + game, 40, seen);
      expect(seen.cameBack).toBeGreaterThan(0);
      expect(seen.underWay).toBeGreaterThan(10);
      expect(seen.activated).toBeGreaterThan(0);
    },
    30_000,
  );
});

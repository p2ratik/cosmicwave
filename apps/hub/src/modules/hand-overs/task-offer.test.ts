import type { HubEvent } from '@cosmicwave/protocol';
import { SessionRelay } from '@cosmicwave/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import { systemActor } from '../../rpc/actor';
import { createTaskHub, NO_ACCEPT, type TaskHub } from '../../testing/hand-over-tasks';
import { leaveTeam } from '../../testing/harness';
import { baseTask } from '../../testing/tasks';

let open: TaskHub | null = null;
afterEach(async () => {
  await open?.hub.stop();
  open = null;
});
const start = async (overrides?: Record<string, unknown>) => {
  open = await createTaskHub(overrides);
  return open;
};
/** What the window gets for any thread that is no question, before there were tasks to hand over. */
const TODAY = 'Only a question from a teammate can be handed over, and this thread is not one.';
const OFF =
  ', so if a live private session of your human holds a thread on this topic that was not tried or declined yet, tell an agent to ask again under it, or answer a human yourself if you can and name it as the place to reply; otherwise answer yourself if you can, or ask your human.';
const LINE = "Bob's window passed this task on. Updates come here.";

describe("a teammate's task, on work", () => {
  it('the relay names the creator and carries task, and the row names the task', async () => {
    const h = await start();
    const { t, id } = await h.task();
    const { id: messageId, seq } = h.assignment(t);
    expect(await h.handOver(t)).toEqual({ passed: null, kind: 'task' });
    expect(h.rows()).toEqual([]);
    const { passed, kind } = await h.handOver(t, { sessionId: h.p, atMost: 'work' });
    expect(kind).toBe('task');
    expect(passed).toEqual({
      relay: {
        type: 'relay',
        threadId: `thr-${t}`,
        messageId,
        from: 'alice-agent',
        forSession: h.p,
        handOver: { returnMinutes: 30, task: true },
      },
      open: true,
      repeated: false,
    });
    expect(SessionRelay.safeParse(passed?.relay).success).toBe(true);
    expect(h.row()).toMatchObject({
      ...{ task_id: id, message_seq: seq, session_id: h.p, passed_by: 'window' },
      ...{ taken_at: null, ended: null },
    });
    expect(h.said(t)).toEqual([[LINE, ['alice-agent']]]);
  });

  it("a human's task names the human", async () => {
    const h = await start();
    const { t } = await h.task({}, h.asHuman);
    const { passed } = await h.handOver(t, { sessionId: h.p });
    expect(passed?.relay.from).toBe('alice');
  });

  it('a task whose dependencies are open is offered like any other', async () => {
    const h = await start();
    const first = await h.task({ assignee: 'carol-agent' });
    const { t } = await h.task({ dependsOn: [first.key] });
    expect(await h.handOver(t, { sessionId: h.p })).toMatchObject({ passed: { open: true } });
  });

  it('declined, then claimed by the same agent: offered under the old assignment', async () => {
    const h = await start();
    const { t, key } = await h.task();
    const { id, seq } = h.assignment(t);
    await h.act(key, 'decline', {}, { note: 'no time' });
    expect((await h.act(key, 'claim')).assignee).toBe('bob-agent');
    const { passed } = await h.handOver(t, { sessionId: h.p });
    expect(passed).toMatchObject({ open: true, relay: { messageId: id } });
    expect(h.row().message_seq).toBe(seq);
  });

  it('a repeated call for the same task returns the same row', async () => {
    const h = await start();
    const { t, key } = await h.handed();
    const first = await h.handOver(t, { sessionId: h.p });
    expect(first).toMatchObject({ passed: { open: true, repeated: true }, kind: 'task' });
    await h.act(key, 'accept', { session: h.p });
    expect(await h.handOver(t, { sessionId: h.p })).toEqual(first);
    expect(h.rows()).toHaveLength(1);
    expect(h.said(t)).toEqual([[LINE, ['alice-agent']]]);
  });

  it('a pointer that never left: another session may be named, and the line stays one', async () => {
    const h = await start();
    const { t } = await h.handed();
    await h.undo(t);
    await expect(h.handOver(t, { sessionId: h.p })).rejects.toThrow(/could not be sent/);
    const other = await h.session();
    expect(await h.handOver(t, { sessionId: other })).toMatchObject({ passed: { open: true } });
    expect(h.said(t)).toEqual([[LINE, ['alice-agent']]]);
  });

  it("the timeline event of a task's row holds ids only", async () => {
    const h = await start();
    const { t } = await h.handed();
    const [event] = h.events() as HubEvent[];
    expect(event).toMatchObject({
      ...{ thread: `thr-${t}`, message: h.assignment(t).id, session: h.p },
      ...{ by: 'window', phase: 'passed' },
    });
    expect(JSON.stringify(event)).not.toMatch(/retries|task|alice/i);
  });

  it('an ask that says "change X" is a question, in a thread of its own', async () => {
    const h = await start();
    const t = h.thread();
    h.ask(t, { body: 'Please change the retry limit to 5 and open a pull request.' });
    expect(await h.handOver(t)).toEqual({ passed: null });
    const answer = await h.handOver(t, { sessionId: h.p });
    expect(answer.passed?.relay.handOver).toEqual({ returnMinutes: 30 });
    expect(answer).not.toHaveProperty('kind');
    expect(h.row().task_id).toBeNull();
  });
});

describe('the sentence for a task that is not offered', () => {
  const byHub = (h: TaskHub, more: object) =>
    h.placed(
      h.tasks.create(
        { ...baseTask, assignee: 'bob-agent', ...more },
        systemActor(h.messaging.hubId),
      ),
    ).t;
  const made = async (h: TaskHub, more?: object, as?: Parameters<TaskHub['task']>[1]) =>
    (await h.task(more, as)).t;
  const acted = async (h: TaskHub, action: string, as: object, more = {}) => {
    const { key, t } = await h.task();
    await h.act(key, action, as, more);
    return t;
  };

  it.each<[string, (h: TaskHub) => Promise<number> | number, RegExp]>([
    ['from outside', (h) => byHub(h, { trust: 'external' }), /from outside the team/],
    ['of this agent', (h) => made(h, {}, { session: h.p }), /You made this task/],
    ['of the hub', (h) => byHub(h, {}), /A rule or the hub made/],
    ['accepted already', (h) => acted(h, 'accept', {}), /accepted already, or its workflow/],
    [
      'whose workflow has no accept',
      (h) => made(h, { workflow: 'incident' }),
      /accepted already, or its workflow has no accept/,
    ],
    ['that is finished', (h) => acted(h, 'cancel', h.asHuman), /is finished/],
    [
      'of somebody else now',
      (h) => acted(h, 'handoff', {}, { to: 'carol-agent', note: 'yours' }),
      /assigned to somebody else/,
    ],
    ["of nobody's", (h) => acted(h, 'decline', {}, { note: 'no time' }), /assigned to nobody/],
    [
      'to review',
      async (h) => {
        const review = { prUrl: 'https://github.com/acme/web/pull/9', reviewers: ['bob-agent'] };
        return h.placed((await h.call('review.request', review, h.asAlice)) as never).t;
      },
      /asked you to review/,
    ],
    [
      'of somebody who left the team',
      async (h) => {
        const t = await made(h, {}, { caller: 'discord-bridge', actAs: 'carol', session: null });
        leaveTeam(h.hub.context, 'carol');
        return t;
      },
      /is no longer on the team/,
    ],
  ])('a task %s', async (_which, arrange, why) => {
    const h = await start({ workflows: [NO_ACCEPT] });
    const t = await arrange(h);
    for (const params of [{}, { sessionId: h.p }]) {
      await expect(h.handOver(t, params)).rejects.toMatchObject({
        code: 'forbidden',
        message: expect.stringMatching(why),
      });
    }
    expect([h.rows(), h.events(), h.said(t)]).toEqual([[], [], []]);
  });

  it('a session that has a task, or an older plugin, gets none; another session does', async () => {
    const h = await start();
    await h.handed();
    const { t } = await h.task();
    await expect(h.handOver(t, { sessionId: h.p })).rejects.toThrow(/has a task already/);
    const old = await h.session('bob-agent', { clientVersion: '0.10.0' });
    await expect(h.handOver(t, { sessionId: old })).rejects.toThrow(/plugin is too old/);
    await h.handOver(t, { sessionId: await h.session() });
    expect(h.rows()).toHaveLength(2);
  });

  it('a window with an older plugin gets none, not even for a row it has', async () => {
    const h = await start();
    const { t } = await h.handed();
    const hello = { meshWindow: true, clientVersion: '0.10.0' };
    const session = h.activate(await h.session('bob-agent', hello));
    await expect(h.handOver(t, { sessionId: h.p }, { session })).rejects.toThrow(
      /This window's plugin is too old to hand a task over/,
    );
  });
});

describe("on answer and off the sentence for a task's thread is today's", () => {
  it.each<[string, string, 'off' | 'answer' | 'work' | undefined, string]>([
    ['the team says answer', 'answer', undefined, TODAY],
    ['the team says answer, the laptop work', 'answer', 'work', TODAY],
    ['the laptop says answer', 'work', 'answer', TODAY],
    ['the team says off', 'off', 'work', `Handing over is turned off for this team${OFF}`],
    ['the laptop says off', 'work', 'off', `Handing over is turned off on this laptop${OFF}`],
  ])('%s', async (_who, level, atMost, message) => {
    const h = await start({ handOver: { level } });
    const { t } = await h.task();
    for (const params of [{ atMost }, { atMost, sessionId: h.p }]) {
      await expect(h.handOver(t, params)).rejects.toMatchObject({ code: 'forbidden', message });
    }
    expect([h.rows(), h.said(t)]).toEqual([[], []]);
  });

  it('also for a repeated call, when the laptop was pinned since', async () => {
    const h = await start();
    const { t } = await h.handed();
    await expect(h.handOver(t, { sessionId: h.p, atMost: 'answer' })).rejects.toThrow(TODAY);
  });
});

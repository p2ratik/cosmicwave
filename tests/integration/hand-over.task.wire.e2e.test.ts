import { describe, expect, it, vi } from 'vitest';
import { SessionInbound as Released } from '../../packages/protocol/src/released-0.10.0.fixture';
import { NATS, TASK_PASSED_ON } from './hand-over-support';
import { PR, taskWire } from './hand-over-tasks';

/**
 * A teammate's task handed over, as the hub and NATS see it on any system: real NATS (no auth) and
 * the hub, with raw clients in the place of the plugin, whose own part runs on Windows only
 * (hand-over.task.e2e.test.ts). Bob has a mesh window and two private sessions; alice-agent makes
 * the task. What closes or restarts in the middle is in hand-over.task.restarts.wire.e2e.test.ts.
 * Needs COSMICWAVE_TEST_NATS=nats://… with JetStream.
 */
describe.skipIf(!NATS)(
  'a task handed over, with raw clients for the plugin (needs COSMICWAVE_TEST_NATS)',
  () => {
    const wire = taskWire(`hot${Date.now().toString(36)}`);
    const { session, mesh, assigned, handed, begun, settled, hears, as } = wire;

    it('from the offer to the end: one session does it and hears everything, the window nothing', async () => {
      const { alice, win, priv, other, threadId, assignment, act, state, review } = await begun();
      const heard = (event: () => Promise<unknown>) => hears(win, priv, threadId, event);
      const body = 'Before noon, please.';
      expect(await heard(() => alice.reply(threadId, 'Mind the cursor.'))).toMatchObject({
        ...{ from: 'alice-agent', body: 'Mind the cursor.' },
      });
      expect(
        await heard(() => as('alice')('message.send', { kind: 'reply', threadId, body })),
      ).toMatchObject({ from: 'alice', body });
      expect(await priv.read(threadId)).toMatchObject({ handedTask: true });

      await act(priv, 'submit', { prUrl: PR });
      expect(await heard(() => review('request_changes'))).toMatchObject({
        ...{ from: 'hub', action: 'request_changes' },
      });
      await act(priv, 'submit', { prUrl: PR });
      expect(await heard(() => review('approve'))).toMatchObject({
        ...{ from: 'hub', action: 'approve' },
      });
      await act(priv, 'complete');
      await settled(alice, win, priv, other);
      expect(await state()).toBe('done');
      expect(alice.told(threadId)).toContain(TASK_PASSED_ON);
      expect(win.told(threadId)).toEqual(assignment);
      expect(win.relays).toHaveLength(4);
      expect([...priv.got, ...other.got, ...priv.relays, ...other.relays]).toEqual([]);
      expect((await win.call('inbox.peek', {})).threads).toBe(0);
    }, 30_000);

    it.each([
      ['cancelled', 'cancel', {}],
      ['reassigned', 'assign', { to: 'carol-agent' }],
    ])(
      '%s in the middle: the session is told, once',
      async (_what, action, more) => {
        const { alice, win, priv, taskId, threadId, assignment, act } = await handed();
        // A person may assign only a task that nobody has accepted: there a word takes it on.
        if (action === 'cancel') await act(priv, 'accept');
        else await priv.reply(threadId, 'I have it.');
        const told = await hears(win, priv, threadId, () =>
          as('alice')('task.act', { taskId, action, ...more }),
        );
        expect(told.action).toBe(action);
        await settled(alice, win, priv);
        expect(win.relays).toHaveLength(1);
        expect(win.told(threadId)).toEqual(assignment);
        expect((await priv.call('inbox.peek', {})).threads).toBe(0);
      },
      30_000,
    );

    it('the owner\'s "stop" from Discord goes at once, though an earlier pointer is unread', async () => {
      const { alice, win, priv, threadId, assignment } = await begun();
      const first = await alice.reply(threadId, 'Another thing.');
      await vi.waitUntil(() => win.relays.length === 1, { timeout: 10_000 });
      // A teammate's next word waits until the session has read that.
      await alice.reply(threadId, 'And another.');
      await settled(alice, win, priv);
      expect(win.relays.map((r) => r.messageId)).toEqual([first.messageId]);
      const told = await hears(win, priv, threadId, () =>
        as('bob')('message.send', { kind: 'reply', threadId, body: 'Stop.' }),
      );
      expect(told).toMatchObject({ from: 'bob', body: 'Stop.', decidesFor: ['bob-agent'] });
      expect(win.withdrawn.at(-1)).toBe(first.messageId);
      await settled(alice, win, priv);
      expect([win.relays.length, win.told(threadId)]).toEqual([2, assignment]);
    }, 30_000);

    it('/cmw:take: in another private session, then in the window', async () => {
      const { alice, win, priv, other, taskId, threadId, act } = await begun();
      await other.call('session.take', { taskId });
      await expect(act(priv, 'submit', { prUrl: PR })).rejects.toThrow(
        `Your session ${other.id} is doing this task.`,
      );
      const told = await hears(win, other, threadId, () => alice.reply(threadId, 'Who has it?'));
      expect(told.body).toBe('Who has it?');
      await win.call('session.take', { taskId });
      for (const s of [priv, other]) {
        await expect(act(s, 'submit', { prUrl: PR })).rejects.toThrow(
          'This task is no longer with this session.',
        );
      }
      await alice.reply(threadId, 'And now?');
      await win.gets('And now?');
      expect((await act(win, 'submit', { prUrl: PR })).state).toBe('in_review');
      await settled(alice, win, priv, other);
      expect(win.relays).toHaveLength(1);
      expect(win.told(threadId)).not.toContain('Who has it?');
    }, 30_000);

    it('a window or a session that says it is 0.10.0: the task stays with the window', async () => {
      const old = { clientVersion: '0.10.0' };
      const oldWin = await mesh(old, Released);
      const [oldPriv, priv] = [await session('bob-agent', old), await session()];
      const first = await assigned(oldWin);
      await expect(oldWin.handOver(first.threadId, priv.id)).rejects.toMatchObject({
        code: 'forbidden',
        message: expect.stringContaining("This window's plugin is too old to hand a task over"),
      });
      await oldWin.close();

      const win = await mesh();
      const { alice, threadId, act } = await assigned(win);
      await expect(win.handOver(threadId, oldPriv.id)).rejects.toMatchObject({
        code: 'forbidden',
        message: expect.stringContaining("That session's plugin is too old to be handed a task"),
      });
      await act(win, 'accept');
      await alice.reply(threadId, 'Mind the cursor.');
      await win.gets('Mind the cursor.');
      await settled(alice, win, priv, oldPriv);
      expect([...oldWin.relays, ...win.relays, ...priv.got, ...oldPriv.got]).toEqual([]);
      expect(alice.told(threadId)).not.toContain(TASK_PASSED_ON);
    }, 30_000);
  },
);

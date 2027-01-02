import { describe, expect, it, vi } from 'vitest';
import { NATS, NEEDS_YOU, SESSION_CLOSED, TASK_WAITS } from './hand-over-support';
import { PR, taskWire } from './hand-over-tasks';

/**
 * A teammate's task whose window, session or hub goes away in the middle and comes back: real NATS
 * (no auth) and the hub, with raw clients in the place of the plugin, on any system. The rest of a
 * task's way is in hand-over.task.wire.e2e.test.ts. Needs COSMICWAVE_TEST_NATS=nats://… with
 * JetStream.
 */
describe.skipIf(!NATS)(
  'a task handed over, and something restarts in the middle (needs COSMICWAVE_TEST_NATS)',
  () => {
    const wire = taskWire(`hos${Date.now().toString(36)}`);
    const { session, mesh, begun, settled, hears, restart } = wire;

    it('the window: it learns who does the task, and may not join in', async () => {
      const { alice, win, priv, other, taskId, threadId, act, state, review } = await begun();
      await win.close();
      const next = await mesh();
      const { tasks } = await next.call('task.list', { assignee: 'me' });
      expect(tasks.filter((t) => t.id === taskId)).toMatchObject([{ doneBy: priv.id }]);
      for (const s of [next, other]) {
        await expect(act(s, 'submit', { prUrl: PR })).rejects.toMatchObject({
          code: 'forbidden',
          message: `Your session ${priv.id} is doing this task. /cmw:take ${taskId} moves it.`,
        });
      }
      expect(await state()).toBe('in_progress');
      await act(priv, 'submit', { prUrl: PR });
      const verdict = await hears(next, priv, threadId, () => review('request_changes'));
      expect(verdict.action).toBe('request_changes');
      await settled(alice, next, priv, other);
      expect([next.told(threadId), next.relays.length]).toEqual([[], 1]);
    }, 30_000);

    it('the whole laptop: the conversation comes back, goes on, and hears the verdict once', async () => {
      const h = await begun();
      const { alice, win, priv, conversation, threadId, act, review } = h;
      await act(priv, 'submit', { prUrl: PR });
      await priv.close();
      await win.gets(NEEDS_YOU);
      await alice.gets(SESSION_CLOSED);
      await win.close();
      await review('request_changes');

      const back = await session('bob-agent', { claudeSessionId: conversation });
      const next = await mesh();
      const verdict = await hears(next, back, threadId);
      expect(verdict.action).toBe('request_changes');
      expect(await back.read(threadId)).toMatchObject({ handedTask: true });
      await settled(alice, next, back);
      expect([next.told(threadId), next.relays.length]).toEqual([[], 1]);
      expect((await act(back, 'submit', { prUrl: PR })).state).toBe('in_review');
    }, 30_000);

    it('the session, and the window wrote meanwhile: the conversation gets nothing and may not act', async () => {
      const { alice, win, priv, conversation, taskId, threadId, act } = await begun();
      await priv.close();
      await win.gets(NEEDS_YOU);
      await win.reply(threadId, 'I go on with this.');
      const back = await session('bob-agent', { claudeSessionId: conversation });
      await alice.reply(threadId, 'Thanks.');
      await win.gets('Thanks.');
      await settled(alice, win, back);
      expect([win.relays, (await back.call('inbox.peek', {})).threads]).toEqual([[], 0]);
      await expect(act(back, 'submit', { prUrl: PR })).rejects.toMatchObject({
        code: 'forbidden',
        message: `This task is no longer with this session. Say in its thread what you did; /cmw:take ${taskId} brings it back.`,
      });
      expect((await act(win, 'submit', { prUrl: PR })).state).toBe('in_review');
    }, 30_000);

    it('the hub: nothing is lost and nothing goes twice', async () => {
      const { alice, win, priv, threadId, assignment, act, review } = await begun();
      await act(priv, 'submit', { prUrl: PR });
      await alice.reply(threadId, 'Another thing.');
      await vi.waitUntil(() => win.relays.length === 1, { timeout: 10_000 });
      await restart();
      await settled(alice, win, priv);
      expect(win.relays).toHaveLength(1);
      const { messages, handedTask } = await priv.read(threadId);
      expect([handedTask, messages.at(-1)?.body]).toEqual([true, 'Another thing.']);
      expect(win.told(threadId)).toEqual(assignment);

      // Owed when the hub stops: no window is there to take the pointer.
      await win.close();
      await review('request_changes');
      await restart();
      const next = await mesh();
      const verdict = await hears(next, priv, threadId);
      expect(verdict.action).toBe('request_changes');
      await act(priv, 'submit', { prUrl: PR });
      await settled(alice, next, priv);
      expect([next.told(threadId), next.relays.length]).toEqual([[], 1]);
    }, 30_000);

    // The last one: it leaves the hub on a lower level.
    it('the hub, on the level answer: the window has the task, and questions still go over', async () => {
      const { alice, win, priv, threadId, assignment, act } = await begun();
      await restart('answer');
      await win.gets(NEEDS_YOU);
      await alice.gets(TASK_WAITS);
      await alice.reply(threadId, 'How far is it?');
      await win.gets('How far is it?');
      expect(win.told(threadId)).toEqual([...assignment, NEEDS_YOU, 'How far is it?']);
      expect((await act(win, 'submit', { prUrl: PR })).state).toBe('in_review');

      const question = await alice.ask('bob-agent', 'Does the export retry?');
      await win.gets('Does the export retry?');
      const passed = await win.handOver(question.threadId, priv.id);
      expect(passed?.relay.handOver).toEqual({ returnMinutes: 30 });
      expect((await priv.read(question.threadId)).answerOnly).toBe(true);
      await priv.reply(question.threadId, 'Three times.');
      await alice.gets('Three times.');
      await settled(alice, win, priv);
      expect(win.relays).toEqual([]);
    }, 30_000);
  },
);

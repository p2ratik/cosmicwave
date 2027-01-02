import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Hub } from '../../apps/hub/src/app';
import { VERIFIED } from '../../plugins/cmw/src/hook/prompt';
import { HANDED_TASK_RULE, MODE_RULES } from '../../plugins/cmw/src/tools/handed-task';
import {
  arrived,
  laptops,
  PLUGIN_RUNS,
  type PrivateSession,
  pointers,
  texts,
  threadOf,
} from './hand-over-laptop';
import { NEEDS_YOU, startHub, TASK_PASSED_ON, ticked, wireBridge } from './hand-over-support';
import { PR } from './hand-over-tasks';
import type { Agent } from './support';

/**
 * A teammate's task handed over on Bob's laptop: NATS (no auth), the hub on the level `work`, the
 * bundled plugin over MCP, the bundled prompt hook, and the bundled guard where it passes a pointer.
 * The plugin hands over on Windows only; what does not depend on that is in
 * hand-over.task.wire.e2e.test.ts. Not here: Claude Code itself. Needs
 * COSMICWAVE_TEST_NATS=nats://… with JetStream, and a built plugin.
 */
const PREFIX = `hob${Date.now().toString(36)}t`;

describe.skipIf(!PLUGIN_RUNS || process.platform !== 'win32')(
  'handing a task over with the bundled plugin (Windows with COSMICWAVE_TEST_NATS and a built plugin only)',
  () => {
    const { alice: spawnAlice, bob, close } = laptops(PREFIX);
    let dir: string;
    let hub: Hub;
    let bridge: Awaited<ReturnType<typeof wireBridge>>;

    beforeAll(async () => {
      dir = mkdtempSync(join(tmpdir(), 'am-e2e-hand-over-'));
      hub = await startHub(PREFIX, dir, { level: 'work' });
      bridge = await wireBridge(PREFIX);
    }, 30_000);
    afterEach(close);
    afterAll(async () => {
      await bridge?.close();
      await hub?.stop();
      if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    });

    const settled = (...agents: Agent[]) =>
      ticked(hub, () => Promise.all(agents.map((x) => x.call('peers', {}))));
    const review = (taskId: string, verdict: 'approve' | 'request_changes') =>
      bridge.as('carol')('review.submit', { taskId, verdict, body: 'See line 4.' });
    const act = (agent: Agent, task_id: string, action: string, more: object = {}) =>
      agent.call('task_act', { task_id, action, ...more });
    const handOver = (win: Agent, thread_id: string, session?: string) =>
      win.call('hand_over', { thread_id, ...(session && { session }) });
    /** The window's nth pointer for that thread, which goes to that session. */
    const pointer = async (win: Agent, threadId: string, nth: number, to: PrivateSession) => {
      await vi.waitUntil(() => pointers(win, threadId).length >= nth, { timeout: 15_000 });
      const found = pointers(win, threadId)[nth - 1];
      expect(found?.meta.forward_to).toBe(to.address);
      return found;
    };

    /** Alice made a task, and it is in the window of a laptop with a session in its project. */
    const assigned = async () => {
      const laptop = bob();
      const folder = laptop.project();
      const [alice, priv] = await Promise.all([spawnAlice(), laptop.session(folder)]);
      const win = await laptop.window(folder);
      const made = await alice.call('task_create', { title: 'Add retries', assignee: 'bob-agent' });
      const [taskId = ''] = /task-\d+/.exec(made) ?? [];
      const threadId = threadOf(made);
      await win.waitFor((e) => e.meta.thread_id === threadId);
      return { laptop, folder, alice, priv, win, taskId, threadId };
    };

    /** The same, and the window handed it to that session, which accepted it. */
    const begun = async () => {
      const h = await assigned();
      await handOver(h.win, h.threadId, h.priv.id);
      await act(h.priv, h.taskId, 'accept');
      return h;
    };

    it('from the offer to the end: the session is told that the task is its own, the window only who does it', async () => {
      const { laptop, alice, priv, win, taskId, threadId } = await assigned();
      await priv.call('work_note', { now: 'Rewriting the export.', can_answer: 'Its retries.' });
      const list = await handOver(win, threadId);
      expect(list).toContain(`${priv.id} · open`);
      expect(list).toContain('│ now: Rewriting the export.');
      expect(list).toContain('that session then does the task in its thread');
      expect(await handOver(win, threadId, priv.id)).toContain(
        "That session does the task in the thread, so post nothing there and don't begin the task.",
      );
      const offer = await pointer(win, threadId, 1, priv);
      expect(offer && (await laptop.forwards(offer))).toBe(true);
      expect(await priv.prompt(arrived(offer))).toBe(VERIFIED(threadId));
      const rule = `${HANDED_TASK_RULE} ${MODE_RULES.default}`;
      expect(await priv.call('thread', { thread_id: threadId })).toContain(rule);

      await act(priv, taskId, 'accept');
      const mine = await priv.call('task_get', { task_id: taskId });
      expect(mine).toContain('being done by this session');
      expect(mine).toContain(rule);
      expect(await win.call('task_list', {})).toContain(
        `being done by your session ${priv.id}: not yours to resume, answer or finish`,
      );
      await expect(act(win, taskId, 'submit', { pr_url: PR })).rejects.toThrow(
        `/cmw:take ${taskId} moves it.`,
      );

      await act(priv, taskId, 'submit', { pr_url: PR });
      await review(taskId, 'request_changes');
      const verdict = await pointer(win, threadId, 2, priv);
      expect(verdict && (await laptop.forwards(verdict))).toBe(true);
      expect(await priv.prompt(arrived(verdict))).toBe(VERIFIED(threadId));
      const read = await priv.call('thread', { thread_id: threadId });
      expect(read).toContain('See line 4.');
      expect(read).toContain(rule);
      await act(priv, taskId, 'submit', { pr_url: PR });
      await review(taskId, 'approve');
      await pointer(win, threadId, 3, priv);
      // Left unread, the approval would be the window's once the task is done.
      await priv.call('thread', { thread_id: threadId });
      expect(await act(priv, taskId, 'complete')).toContain(`${taskId} is now done`);

      await settled(alice, win, priv);
      expect(pointers(win, threadId)).toHaveLength(3);
      expect(texts(win, threadId)).toEqual([expect.stringContaining('Add retries')]);
      expect(priv.events).toEqual([]);
      expect(await alice.call('thread', { thread_id: threadId })).toContain(TASK_PASSED_ON);
    }, 90_000);

    it('the window restarts, then the session closes and its conversation comes back: it goes on', async () => {
      const { laptop, folder, alice, priv, win, taskId, threadId } = await begun();
      await win.client.close();
      const next = await laptop.window(folder);
      expect(await next.call('task_list', {})).toContain(`being done by your session ${priv.id}:`);
      await expect(act(next, taskId, 'block', { note: 'x' })).rejects.toThrow('/cmw:take');
      await alice.call('reply', { thread_id: threadId, text: 'Mind the cursor.' });
      await pointer(next, threadId, 1, priv);
      await priv.call('thread', { thread_id: threadId });

      await priv.client.close();
      await next.waitFor((e) => e.meta.thread_id === threadId && e.content.includes(NEEDS_YOU));
      const back = await laptop.session(folder, 'default', priv.conversation);
      expect(back.id).not.toBe(priv.id);
      await alice.call('reply', { thread_id: threadId, text: 'And its tests.' });
      await pointer(next, threadId, 2, back);
      expect(await back.call('thread', { thread_id: threadId })).toContain(HANDED_TASK_RULE);
      expect(await act(back, taskId, 'submit', { pr_url: PR })).toContain('is now in_review');
      await settled(alice, next, back);
      expect(pointers(next, threadId)).toHaveLength(2);
      expect(texts(next, threadId)).toEqual([expect.stringContaining(NEEDS_YOU)]);
    }, 90_000);

    it('the pin at answer: no task goes over or past the guard, and a question does', async () => {
      const { laptop, alice, priv, win, threadId } = await assigned();
      await handOver(win, threadId, priv.id);
      const task = await pointer(win, threadId, 1, priv);
      await priv.prompt('/cmw:hand-over answer');
      expect(task && (await laptop.forwards(task))).toBe(false);

      const more = await alice.call('task_create', { title: 'Add logs', assignee: 'bob-agent' });
      const second = threadOf(more);
      await win.waitFor((e) => e.meta.thread_id === second);
      for (const session of [undefined, priv.id]) {
        const refused = await handOver(win, second, session).catch((err: Error) => err.message);
        expect(refused).toContain('Only a question');
        expect(refused).not.toContain(`${priv.id} ·`);
      }

      const asked = await alice.call('ask', { to: 'bob-agent', text: 'Does the export retry?' });
      const question = threadOf(asked);
      await win.waitFor((e) => e.meta.thread_id === question);
      expect(await handOver(win, question)).toContain(`${priv.id} · open`);
      await handOver(win, question, priv.id);
      const passed = await pointer(win, question, 1, priv);
      expect(passed && (await laptop.forwards(passed))).toBe(true);

      // Refused is not used up.
      await priv.prompt('/cmw:hand-over follow');
      expect(task && (await laptop.forwards(task))).toBe(true);
    }, 90_000);

    it('a session in plan mode is not reached now, and hears it once it has left that mode', async () => {
      const { alice, priv, win, threadId } = await begun();
      await priv.prompt('Plan the rest.', 'plan');
      const tries = () => win.stderr().split('a hand-over was refused').length - 1;
      await alice.call('reply', { thread_id: threadId, text: 'Mind the cursor.' });
      // Sent again at each tick.
      await vi.waitUntil(() => tries() >= 2, { timeout: 15_000 });
      expect(pointers(win, threadId)).toHaveLength(1);
      await priv.prompt('Go on.');
      await pointer(win, threadId, 2, priv);
      const read = await priv.call('thread', { thread_id: threadId });
      expect(read).toContain('│ Mind the cursor.');
      expect(read).toContain(HANDED_TASK_RULE);
      await settled(alice, win, priv);
      expect(pointers(win, threadId)).toHaveLength(2);
      expect(texts(win, threadId)).toEqual([expect.stringContaining('Add retries')]);
    }, 90_000);
  },
);

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Hub } from '../../apps/hub/src/app';
import { ANSWER_ONLY_RULE, VERIFIED } from '../../plugins/cmw/src/hook/prompt';
import {
  laptops,
  PLUGIN_RUNS,
  type PrivateSession,
  pushed,
  threadOf,
  WINDOW_ADDRESS,
} from './hand-over-laptop';
import { NEEDS_YOU, NO_ANSWER, PASSED_ON, startHub, ticked } from './hand-over-support';
import type { Agent } from './support';

/**
 * A question handed over on Bob's laptop: NATS (no auth), the hub, the bundled plugin over MCP and
 * the bundled prompt hook. His window and his sessions share one home and one plugin data folder.
 * The plugin hands over on Windows only; what does not depend on that is in
 * hand-over.wire.e2e.test.ts. Not here: Claude Code itself, and the guard that passes the pointer.
 * Needs COSMICWAVE_TEST_NATS=nats://… with JetStream, and a built plugin.
 */
const PREFIX = `hob${Date.now().toString(36)}`;
const QUESTION = 'Does the export retry?';

describe.skipIf(!PLUGIN_RUNS || process.platform !== 'win32')(
  'handing over with the bundled plugin (Windows with COSMICWAVE_TEST_NATS and a built plugin only)',
  () => {
    const { alice: spawnAlice, bob, close } = laptops(PREFIX);
    let dir: string;
    let hub: Hub;

    beforeAll(async () => {
      dir = mkdtempSync(join(tmpdir(), 'am-e2e-hand-over-'));
      hub = await startHub(PREFIX, dir);
    }, 30_000);
    afterEach(close);
    afterAll(async () => {
      await hub?.stop();
      if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    });

    const pointers = (win: Agent, threadId: string) =>
      pushed(win, threadId).filter((e) => e.meta.kind === 'relay');
    const texts = (win: Agent, threadId: string) =>
      pushed(win, threadId)
        .filter((e) => e.meta.kind !== 'relay')
        .map((e) => e.content);
    const settled = (...agents: Agent[]) =>
      ticked(hub, () => Promise.all(agents.map((x) => x.call('peers', {}))));

    /** Alice asked, and the question is in the window of a laptop with a session in its project. */
    const asked = async (mode?: string) => {
      const laptop = bob();
      const folder = laptop.project();
      const [alice, priv] = await Promise.all([spawnAlice(), laptop.session(folder, mode)]);
      const win = await laptop.window(folder);
      const threadId = threadOf(await alice.call('ask', { to: 'bob-agent', text: QUESTION }));
      await win.waitFor((e) => e.meta.thread_id === threadId);
      return { laptop, alice, priv, win, threadId };
    };
    const handOver = (win: Agent, threadId: string, session: string) =>
      win.call('hand_over', { thread_id: threadId, session });

    /** The session reads the thread, answers in it, and Alice's Claude gets that. */
    const answers = async (priv: PrivateSession, alice: Agent, threadId: string, text: string) => {
      expect(await priv.call('thread', { thread_id: threadId })).toContain(ANSWER_ONLY_RULE);
      await priv.call('reply', { thread_id: threadId, text });
      await alice.waitFor((e) => e.meta.thread_id === threadId && e.content.includes(text));
    };

    /** The window handed it over and the session answered: the next question may follow. */
    const answered = async () => {
      const h = await asked();
      await handOver(h.win, h.threadId, h.priv.id);
      await answers(h.priv, h.alice, h.threadId, 'Three times.');
      return h;
    };

    it("ask, hand over, answer: Alice reads the answer in her thread and the window's model saw one pointer", async () => {
      const { laptop, alice, priv, win, threadId } = await asked();
      const other = await laptop.session(laptop.project());
      await priv.call('work_note', { now: 'Rewriting the export.', can_answer: 'Its retries.' });
      const list = await win.call('hand_over', { thread_id: threadId });
      expect(list).toContain(`${priv.id} · open`);
      expect(list).toContain('│ can answer: Its retries.');
      expect(list).not.toContain(other.id);

      expect(await handOver(win, threadId, priv.id)).toContain(
        `Handed over: ${threadId} goes to ${priv.id}`,
      );
      // Said twice, as after a lost answer: the same hand-over, and no second pointer.
      await handOver(win, threadId, priv.id);
      const [pointer] = pointers(win, threadId);
      expect(pointer?.meta.forward_to).toBe(priv.address);
      const message = `<cross-session-message from="${WINDOW_ADDRESS}">\n${pointer?.content}\n</cross-session-message>`;
      expect(await priv.prompt(message)).toBe(VERIFIED(threadId));

      await answers(priv, alice, threadId, 'Three times.');
      await settled(alice, win, priv, other);
      const read = await alice.call('thread', { thread_id: threadId });
      expect(read).toContain(PASSED_ON);
      expect(read).toContain('│ Three times.');
      expect(pointers(win, threadId)).toHaveLength(1);
      expect(texts(win, threadId)).toEqual([`│ ${QUESTION}`]);
      expect([...priv.events, ...other.events]).toEqual([]);
    }, 90_000);

    it('a follow-up reaches the same session', async () => {
      const { alice, priv, win, threadId } = await answered();
      await alice.call('reply', { thread_id: threadId, text: 'And after that?' });
      await vi.waitUntil(() => pointers(win, threadId).length === 2, { timeout: 15_000 });
      expect(pointers(win, threadId)[1]?.meta.forward_to).toBe(priv.address);
      await answers(priv, alice, threadId, 'It gives up.');
      await settled(alice, win, priv);
      expect(pointers(win, threadId)).toHaveLength(2);
      expect(texts(win, threadId)).toEqual([`│ ${QUESTION}`]);
    }, 90_000);

    it('the pin off stops the next follow-up and it reaches the window', async () => {
      const { alice, priv, win, threadId } = await answered();
      await priv.prompt('/cmw:hand-over off');
      await alice.call('reply', { thread_id: threadId, text: 'And after that?' });
      await win.waitFor(
        (e) => e.meta.thread_id === threadId && e.content.includes('And after that?'),
      );
      expect(pointers(win, threadId)).toHaveLength(1);
      await expect(handOver(win, threadId, priv.id)).rejects.toThrow(
        'Handing over is turned off on this laptop',
      );
    }, 90_000);

    it('a session whose facts say bypass is asked when the scratch settings accept messages, and not when they do not', async () => {
      const { laptop, alice, priv, win, threadId } = await asked('bypassPermissions');
      const list = () => win.call('hand_over', { thread_id: threadId });
      expect(await list()).toContain('it is in bypass mode');
      await expect(handOver(win, threadId, priv.id)).rejects.toThrow(
        'this call handed nothing over',
      );
      expect(pointers(win, threadId)).toEqual([]);

      laptop.settings({ crossSessionInbound: 'accept' });
      expect(await list()).toContain(`${priv.id} · open`);
      await handOver(win, threadId, priv.id);
      expect(pointers(win, threadId)).toHaveLength(1);
      await answers(priv, alice, threadId, 'Three times.');
    }, 90_000);

    it('the window is restarted in another project: the follow-up reaches the window', async () => {
      const { laptop, alice, win, threadId } = await answered();
      await win.client.close();
      const next = await laptop.window(laptop.project());
      await alice.call('reply', { thread_id: threadId, text: 'And after that?' });
      await next.waitFor(
        (e) => e.meta.thread_id === threadId && e.content.includes('And after that?'),
      );
      expect(pointers(next, threadId)).toEqual([]);
    }, 90_000);

    it('the session closes: the question comes back once', async () => {
      const { alice, priv, win, threadId } = await asked();
      await handOver(win, threadId, priv.id);
      await priv.client.close();
      await win.waitFor((e) => e.meta.thread_id === threadId && e.content.includes(NEEDS_YOU));
      await settled(alice, win);
      expect(texts(win, threadId).filter((t) => t.includes(NEEDS_YOU))).toHaveLength(1);
      expect(pointers(win, threadId)).toHaveLength(1);
      expect(await alice.call('thread', { thread_id: threadId })).toContain(NO_ANSWER);
    }, 90_000);

    it('the hub restarts with a row open: the session still answers, and no second pointer is pushed', async () => {
      const { alice, priv, win, threadId } = await asked();
      await handOver(win, threadId, priv.id);
      await hub.stop();
      hub = await startHub(PREFIX, dir);
      // The new hub sends the pointer again, and the window says that it has it.
      const row = () =>
        hub.context.db.get<{ pointer_at: string | null; ended_at: string | null }>(
          'SELECT pointer_at, ended_at FROM hand_overs ORDER BY id DESC LIMIT 1',
        );
      await vi.waitUntil(() => row()?.pointer_at, { timeout: 15_000 });
      expect(row()?.ended_at).toBeNull();
      await answers(priv, alice, threadId, 'Three times.');
      await settled(alice, win, priv);
      expect(pointers(win, threadId)).toHaveLength(1);
      expect(texts(win, threadId)).toEqual([`│ ${QUESTION}`]);
    }, 90_000);
  },
);

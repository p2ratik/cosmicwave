import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Hub } from '../../apps/hub/src/app';
import { SessionInbound as ReleasedInbound } from '../../packages/protocol/src/released-0.9.0.fixture';
import {
  NATS,
  NEEDS_YOU,
  NO_ANSWER,
  PASSED_ON,
  startHub,
  ticked,
  type WireSession,
  wireSession,
} from './hand-over-support';

/**
 * A question handed over, as the hub and NATS see it on any system: real NATS (no auth) and the hub,
 * with raw clients in the place of the plugin, whose own part runs on Windows only
 * (hand-over.e2e.test.ts). Bob has a mesh window and two private sessions; alice-agent asks. Needs
 * COSMICWAVE_TEST_NATS=nats://… with JetStream.
 */
const PREFIX = `how${Date.now().toString(36)}`;
const QUESTION = 'Does the export retry?';

describe.skipIf(!NATS)(
  'a question handed over, with raw clients for the plugin (needs COSMICWAVE_TEST_NATS)',
  () => {
    let dir: string;
    let hub: Hub;
    let open: WireSession[] = [];

    const session = async (...args: Parameters<typeof wireSession>) => {
      const s = await wireSession(...args);
      open.push(s);
      return s;
    };
    const active = async (...args: Parameters<typeof wireSession>) => {
      const s = await session(...args);
      await s.activate();
      return s;
    };

    /** alice-agent asked Bob's window a question, and it arrived there. */
    const asked = async (win: WireSession) => {
      const alice = await active(PREFIX, 'alice-agent');
      const { threadId, messageId } = await alice.ask('bob-agent', QUESTION);
      await win.gets(QUESTION);
      return { alice, threadId, messageId };
    };

    /** The same, and the window handed it to the first of Bob's two private sessions. */
    const handed = async () => {
      const [win, priv, other] = await Promise.all([
        active(PREFIX, 'bob-agent', { meshWindow: true }),
        session(PREFIX, 'bob-agent'),
        session(PREFIX, 'bob-agent'),
      ]);
      const q = await asked(win);
      const passed = await win.handOver(q.threadId, priv.id);
      return { win, priv, other, passed, ...q };
    };

    /** The same, and that session answered it. */
    const answered = async () => {
      const h = await handed();
      await h.priv.read(h.threadId);
      await h.priv.reply(h.threadId, 'Three times.');
      await h.alice.gets('Three times.');
      return h;
    };

    const settled = (...sessions: WireSession[]) =>
      ticked(hub, () => Promise.all(sessions.map((s) => s.call('inbox.peek', {}))));

    const pointerTo = (forSession: string, threadId: string, messageId: string) => ({
      type: 'relay',
      ...{ threadId, messageId, from: 'alice-agent', forSession },
      handOver: { returnMinutes: 30 },
    });

    beforeAll(async () => {
      dir = mkdtempSync(join(tmpdir(), 'am-e2e-hand-over-'));
      hub = await startHub(PREFIX, dir);
    }, 30_000);

    // A bye closes the session: each test starts from none.
    afterEach(async () => {
      await Promise.all(open.map((s) => s.close()));
      open = [];
    });

    afterAll(async () => {
      await hub?.stop();
      if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    });

    it('ask, hand over, answer: Alice reads the answer in her thread, and one pointer went', async () => {
      const { alice, win, priv, other, passed, threadId, messageId } = await handed();
      expect(passed).toEqual({
        relay: pointerTo(priv.id, threadId, messageId),
        open: true,
        repeated: false,
      });
      // The window has its pointer from the answer to its call: the hub sends no second one.
      await settled(win);
      expect(win.relays).toEqual([]);
      const shown = await priv.read(threadId);
      expect(shown.answerOnly).toBe(true);
      expect(shown.messages.map((m) => m.body)).toContain(QUESTION);
      await priv.reply(threadId, 'Three times.');
      await alice.gets('Three times.');
      await settled(alice, win, priv, other);
      expect(alice.told(threadId)).toEqual([PASSED_ON, 'Three times.']);
      const { messages } = await alice.read(threadId);
      expect(messages.map((m) => [m.from.id, m.body]).at(-1)).toEqual([
        'bob-agent',
        'Three times.',
      ]);
      expect(win.relays).toEqual([]);
      expect(win.told(threadId)).toEqual([QUESTION]);
      expect([...priv.got, ...other.got, ...priv.relays, ...other.relays]).toEqual([]);
    }, 30_000);

    it('a follow-up reaches the same session, and the window gets only its pointer', async () => {
      const { alice, win, priv, other, threadId } = await answered();
      const { messageId } = await alice.reply(threadId, 'And after that?');
      await vi.waitUntil(() => win.relays.length > 0, { timeout: 10_000 });
      await settled(alice, win, priv, other);
      expect(win.relays).toEqual([pointerTo(priv.id, threadId, messageId)]);
      expect(win.told(threadId)).toEqual([QUESTION]);
      const shown = await priv.read(threadId);
      expect([shown.answerOnly, shown.messages.at(-1)?.body]).toEqual([true, 'And after that?']);
      await priv.reply(threadId, 'It gives up.');
      await alice.gets('It gives up.');
    }, 30_000);

    it('the session closes: the question comes back once', async () => {
      const { alice, win, priv, other, threadId, messageId } = await handed();
      await priv.close();
      await win.gets(NEEDS_YOU);
      await alice.gets(NO_ANSWER);
      await settled(alice, win, other);
      expect(win.told(threadId)).toEqual([QUESTION, NEEDS_YOU]);
      expect(alice.told(threadId)).toEqual([PASSED_ON, NO_ANSWER]);
      expect(win.withdrawn).toEqual([messageId]);
      await expect(win.handOver(threadId, other.id)).rejects.toMatchObject({
        code: 'forbidden',
        message: expect.stringContaining('You already chose a session for this message once'),
      });
      await win.reply(threadId, 'I will find out.');
      await alice.gets('I will find out.');
    }, 30_000);

    it('the hub restarts with a row open: its pointer goes again, and the answer still arrives', async () => {
      const { alice, win, priv, other, threadId, messageId } = await handed();
      await hub.stop();
      hub = await startHub(PREFIX, dir);
      await vi.waitUntil(() => win.relays.length > 0, { timeout: 10_000 });
      await settled(alice, win, priv, other);
      expect(win.relays).toEqual([pointerTo(priv.id, threadId, messageId)]);
      expect((await priv.read(threadId)).answerOnly).toBe(true);
      await priv.reply(threadId, 'Three times.');
      await alice.gets('Three times.');
      await settled(alice, win, priv, other);
      expect(alice.told(threadId)).toEqual([PASSED_ON, 'Three times.']);
      expect(win.told(threadId)).toEqual([QUESTION]);
    }, 30_000);

    it('a window that says it is 0.9.0 is told why it hands nothing over, and gets its questions as before', async () => {
      const old = { clientVersion: '0.9.0', meshWindow: true };
      const win = await active(PREFIX, 'bob-agent', old, ReleasedInbound);
      const priv = await session(PREFIX, 'bob-agent');
      const { alice, threadId } = await asked(win);
      await expect(win.handOver(threadId, priv.id)).rejects.toMatchObject({
        code: 'forbidden',
        message: expect.stringContaining("This window's plugin is too old to hand over"),
      });
      await win.reply(threadId, 'Three times.');
      await alice.gets('Three times.');
      await alice.reply(threadId, 'And after that?');
      await win.gets('And after that?');
      await settled(alice, win, priv);
      expect(alice.told(threadId)).toEqual(['Three times.']);
      expect([...win.relays, ...win.withdrawn, ...priv.got]).toEqual([]);
    }, 30_000);
  },
);

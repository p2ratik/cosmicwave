import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HandOverLevel } from '@cosmicwave/common/hand-over';
import { afterAll, afterEach, beforeAll, expect, vi } from 'vitest';
import type { Hub } from '../../apps/hub/src/app';
import { startHub, ticked, type WireSession, wireBridge, wireSession } from './hand-over-support';
import { untilConnected } from './support';

export const PR = 'https://github.com/acme/web/pull/9';
const VERSION = '0.11.0';

type Hello = Parameters<typeof wireSession>[2];
type Inbound = Parameters<typeof wireSession>[3];

/**
 * A hub on the level `work` and raw clients: alice-agent makes tasks for Bob's agent, and humans
 * speak through the bridge. Called once in a `describe`; it starts and ends all of it itself.
 */
export function taskWire(prefix: string) {
  let dir: string;
  let hub: Hub;
  let bridge: Awaited<ReturnType<typeof wireBridge>>;
  let open: WireSession[] = [];

  const session = async (agent = 'bob-agent', hello: Hello = {}, inbound?: Inbound) => {
    const s = await wireSession(prefix, agent, { clientVersion: VERSION, ...hello }, inbound);
    open.push(s);
    return s;
  };
  const active = async (...args: Parameters<typeof session>) => {
    const s = await session(...args);
    await s.activate();
    return s;
  };
  const mesh = (hello: Hello = {}, inbound?: Inbound) =>
    active('bob-agent', { meshWindow: true, ...hello }, inbound);

  /** alice-agent made a task for Bob's agent, and it arrived in his window. */
  const assigned = async (win: WireSession) => {
    const alice = await active('alice-agent');
    const made = await alice.call('task.create', { title: 'Add retries', assignee: 'bob-agent' });
    const { id: taskId, threadId } = made;
    await vi.waitUntil(() => win.told(threadId).length > 0, { timeout: 10_000 });
    const act = (by: WireSession, action: string, more: object = {}) =>
      by.call('task.act', { taskId, action, ...more });
    const state = async () => (await alice.call('task.get', { taskId })).state;
    const review = (verdict: 'approve' | 'request_changes') =>
      as('carol')('review.submit', { taskId, verdict, body: 'See line 4.' });
    return { alice, taskId, threadId, assignment: win.told(threadId), act, state, review };
  };

  /** The same, and the window handed it to the first of Bob's two private sessions. */
  const handed = async () => {
    const conversation = randomUUID();
    const [win, priv, other] = await Promise.all([
      mesh(),
      session('bob-agent', { claudeSessionId: conversation }),
      session(),
    ]);
    const task = await assigned(win);
    const passed = await win.handOver(task.threadId, priv.id);
    expect(passed?.relay).toMatchObject({ forSession: priv.id, handOver: { task: true } });
    await priv.read(task.threadId);
    return { win, priv, other, conversation, ...task };
  };

  /** The same, and that session accepted it. */
  const begun = async () => {
    const h = await handed();
    await h.act(h.priv, 'accept');
    return h;
  };

  const settled = (...sessions: WireSession[]) =>
    ticked(hub, () => Promise.all(sessions.map((s) => s.call('inbox.peek', {}))));

  /**
   * The message that the window's one new pointer names, once the session it goes to has read it.
   * Without `event` it is the window's first: it may be there already.
   */
  const hears = async (
    win: WireSession,
    reader: WireSession,
    threadId: string,
    event?: () => Promise<unknown>,
  ) => {
    const before = event ? win.relays.length : 0;
    await event?.();
    await vi.waitUntil(() => win.relays.length > before, { timeout: 10_000 });
    // Counted before the read: once it is read, nothing would be sent again anyway.
    await settled(win);
    expect(win.relays).toHaveLength(before + 1);
    const pointer = win.relays[before];
    expect(pointer).toMatchObject({
      ...{ threadId, forSession: reader.id },
      handOver: { returnMinutes: 30, task: true },
    });
    const { messages } = await reader.read(threadId);
    const message = messages.find((m) => m.id === pointer?.messageId);
    expect(message?.from.id).toBe(pointer?.from);
    return { from: message?.from.id, body: message?.body, ...message?.refs };
  };

  const as = (human: string) => bridge.as(human);

  const restart = async (level: HandOverLevel = 'work') => {
    await hub.stop();
    hub = await startHub(prefix, dir, { level });
    // Its subscriptions may reach NATS after the next call from another connection.
    await untilConnected(() => as('alice')('peers.list', {}));
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'am-e2e-hand-over-'));
    hub = await startHub(prefix, dir, { level: 'work' });
    bridge = await wireBridge(prefix);
  }, 30_000);
  // A bye closes the session: each test starts from none.
  afterEach(async () => {
    await Promise.all(open.map((s) => s.close()));
    open = [];
  });
  afterAll(async () => {
    await bridge?.close();
    await hub?.stop();
    if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  });

  return { session, mesh, assigned, handed, begun, settled, hears, restart, as };
}

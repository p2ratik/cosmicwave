import { describe, expect, it } from 'vitest';
import { createBobDispatchHarness } from '../../testing/services';

/**
 * A private session `p` (never activated) that took `parent`; alice-agent asks in `child` under
 * it. The hold lasts only while bob-agent has a mesh window that can relay its pointer.
 */
function setup() {
  const h = createBobDispatchHarness();
  const p = h.sessions.open('bob-agent', { clientVersion: '0.6.0' }).session.id;
  const parent = h.thread();
  h.sessions.take('bob-agent', p, parent);
  const child = h.messaging.createThread({
    kind: 'conversation',
    subject: 'the same topic',
    createdBy: 'alice-agent',
    participants: ['bob-agent'],
    parentThreadId: parent,
  }).id;
  const pushedTo = (sessionId: string) =>
    h.transport.sends.filter((s) => s.sessionId === sessionId).flatMap((s) => s.ids);
  const holder = () => h.sessions.effectiveOwner(child, 'bob-agent');
  return { ...h, p, child, pushedTo, holder };
}

describe('a held question needs a mesh window that can relay its pointer', () => {
  it('with no mesh window, an active session takes the question at once', async () => {
    const h = setup();
    const a = h.active();
    const q = h.ask(h.child);
    await h.outbox.flush();
    expect(h.pushedTo(a)).toContain(q.id);
    expect(h.holder()).toBe(a);
  });

  it('a mesh window older than 0.6.0 takes the question at once', async () => {
    const h = setup();
    const w = h.meshWindow('0.5.0');
    const q = h.ask(h.child);
    await h.outbox.flush();
    expect(h.pushedTo(w)).toContain(q.id);
    expect(h.transport.relays).toEqual([]);
  });

  it('a 0.6.0 window: the question waits for the private session', async () => {
    const h = setup();
    h.meshWindow();
    const q = h.ask(h.child);
    await h.outbox.flush();
    expect(h.pending()).toEqual([q.id]);
    expect(h.holder()).toBe(h.p);
  });

  it('the window closes while the question waits: the next routing gives it to an active session', async () => {
    const h = setup();
    const w = h.meshWindow();
    const a = h.active();
    const q = h.ask(h.child);
    await h.outbox.flush();
    expect(h.pending()).toEqual([q.id]);
    h.sessions.close('bob-agent', w);
    await h.outbox.flush();
    expect(h.pushedTo(a)).toContain(q.id);
    expect(h.pending()).toEqual([]);
  });

  it('the window closes and a new one starts before anyone took it: held again, no second pointer', async () => {
    const h = setup();
    const w = h.meshWindow();
    const q = h.ask(h.child);
    await h.outbox.flush();
    h.sessions.close('bob-agent', w);
    await h.outbox.flush();
    expect(h.holder()).toBeNull();
    h.meshWindow();
    await h.outbox.flush();
    expect(h.holder()).toBe(h.p);
    expect(h.pending()).toEqual([q.id]);
    expect(h.transport.relays.map((r) => r.relay.messageId)).toEqual([q.id]);
  });
});

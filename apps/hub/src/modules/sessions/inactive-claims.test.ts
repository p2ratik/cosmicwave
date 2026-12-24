import { describe, expect, it } from 'vitest';
import type { CallContext } from '../../contracts';
import { createBobDispatchHarness } from '../../testing/services';

const setup = () => {
  const h = createBobDispatchHarness();
  const priv = () => h.sessions.open('bob-agent', { clientVersion: '0.2.0' }).session.id;
  const callAs = (session: string): CallContext => {
    const actor = { id: 'bob-agent', kind: 'agent' as const, roles: [] };
    return { actor, caller: actor, method: 'message.send', session, notes: [] };
  };
  return { ...h, priv, callAs };
};

describe('claims by an inactive (private) session', () => {
  it('a private session owns the conversation it asks in', () => {
    const { priv, thread, sessions, callAs } = setup();
    const s = priv();
    const t = thread();
    sessions.recordClaims(callAs(s), 'message.send', {}, { threadId: `thr-${t}` });
    expect(sessions.ownerOf(t, 'bob-agent')).toBe(s);
  });

  it('a private session that escalates in a conversation owns it', () => {
    const { priv, thread, sessions, callAs } = setup();
    const s = priv();
    const t = thread();
    sessions.recordClaims(callAs(s), 'escalate', {}, { threadId: `thr-${t}` });
    expect(sessions.ownerOf(t, 'bob-agent')).toBe(s);
  });

  it('a private session does not own a task it creates', () => {
    const { priv, thread, sessions, callAs } = setup();
    const s = priv();
    const t = thread();
    sessions.recordClaims(callAs(s), 'task.create', {}, { threadId: `thr-${t}` });
    expect(sessions.ownerOf(t, 'bob-agent')).toBeNull();
  });

  it('an active session still owns the task it creates', () => {
    const { active, thread, sessions, callAs } = setup();
    const s = active();
    const t = thread();
    sessions.recordClaims(callAs(s), 'task.create', {}, { threadId: `thr-${t}` });
    expect(sessions.ownerOf(t, 'bob-agent')).toBe(s);
  });

  it('a private session replying in a task thread does not own it', () => {
    const { priv, messaging, sessions, callAs } = setup();
    const s = priv();
    const t = messaging.createThread({
      kind: 'task',
      subject: 'x',
      createdBy: 'alice-agent',
      participants: ['bob-agent'],
    }).id;
    sessions.recordClaims(callAs(s), 'message.send', {}, { threadId: `thr-${t}` });
    expect(sessions.ownerOf(t, 'bob-agent')).toBeNull();
  });

  /** A private session owning a conversation, an active session, and a child thread of `kind`. */
  const underPrivate = (kind: 'conversation' | 'task') => {
    const h = setup();
    const s = h.priv();
    const parent = h.thread();
    h.sessions.recordClaims(h.callAs(s), 'message.send', {}, { threadId: `thr-${parent}` });
    const s2 = h.active();
    const child = h.messaging.createThread({
      kind,
      subject: 'y',
      createdBy: 'alice-agent',
      participants: ['bob-agent'],
      parentThreadId: parent,
    }).id;
    return { ...h, s, s2, child };
  };

  it("a teammate's question under a private session's conversation waits for it while it is live and a 0.6.0 window runs", () => {
    const { sessions, ask, s, child, meshWindow } = underPrivate('conversation');
    meshWindow(); // the hold needs a window that can relay the pointer
    expect(sessions.route('bob-agent', ask(child))).toEqual({
      kind: 'wait',
      reason: `held for ${s} (inactive)`,
    });
    expect(sessions.effectiveOwner(child, 'bob-agent')).toBe(s);
  });

  it('a task created under it still goes to an active session', () => {
    const { sessions, ask, s2, child } = underPrivate('task');
    expect(sessions.route('bob-agent', ask(child))).toMatchObject({
      kind: 'deliver',
      sessionId: s2,
    });
    expect(sessions.effectiveOwner(child, 'bob-agent')).toBeNull();
  });

  it('the hold is per agent: another recipient of the question routes as before', () => {
    const { sessions, messaging, ask, child } = underPrivate('conversation');
    messaging.addParticipants(child, ['carol-agent']);
    const q = ask(child);
    expect(sessions.route('carol-agent', q)).toEqual({
      kind: 'wait',
      reason: 'no active push session',
    });
    expect(sessions.effectiveOwner(child, 'carol-agent')).toBeNull();
  });
});

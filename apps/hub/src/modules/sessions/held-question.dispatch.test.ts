import type { RpcParams, RpcResult } from '@cosmicwave/protocol';
import { describe, expect, it } from 'vitest';
import type { CallContext } from '../../contracts';
import { internalId } from '../../core/ids';
import { createBobDispatchHarness } from '../../testing/services';
import type { MessagingServiceImpl } from '../messaging/messaging.service';
import { sendHandlers } from '../messaging/send.handlers';
import { threadHandlers } from '../messaging/thread.handlers';

/**
 * Bob's 0.6.0 mesh window `w` and a private session `p` (never activated) that took `parent`;
 * alice-agent opens `child` under it. Calls run their handler and `recordClaims` in one
 * transaction, as the router does.
 */
function setup(kind: 'conversation' | 'task' = 'conversation') {
  const h = createBobDispatchHarness();
  const w = h.meshWindow();
  const p = h.sessions.open('bob-agent', { clientVersion: '0.6.0' }).session.id;
  const parent = h.thread();
  h.sessions.take('bob-agent', p, parent);
  const child = h.messaging.createThread({
    kind,
    subject: 'the same topic',
    createdBy: 'alice-agent',
    participants: ['bob-agent'],
    parentThreadId: parent,
  }).id;
  const messaging = h.messaging as MessagingServiceImpl;
  const bob = { id: 'bob-agent', kind: 'agent' as const, roles: [] };
  const call = (method: CallContext['method'], session: string): CallContext => ({
    actor: bob,
    caller: bob,
    method,
    session,
    notes: [],
  });
  const read = (session = p, threadId = `thr-${child}`) =>
    threadHandlers(messaging)['thread.get'](
      { threadId, limit: 50 },
      call('thread.get', session),
    ) as RpcResult<'thread.get'>;
  const inbox = (session = p) =>
    h.ctx.db.transaction(() => {
      const params = { limit: 20, perThread: 5 };
      const c = call('inbox.get', session);
      const result = threadHandlers(messaging)['inbox.get'](params, c);
      h.sessions.recordClaims(c, 'inbox.get', params, result);
      return result as RpcResult<'inbox.get'>;
    });
  const send = (params: RpcParams<'message.send'>, session = p) =>
    h.ctx.db.transaction(() => {
      const c = call('message.send', session);
      const result = sendHandlers(messaging)['message.send'](params, c);
      h.sessions.recordClaims(c, 'message.send', params, result);
      return result as RpcResult<'message.send'>;
    });
  const answer = (session = p) =>
    send({ kind: 'reply', body: 'here is the answer', threadId: `thr-${child}` }, session);
  const escalate = (session = p) =>
    h.ctx.db.transaction(() => {
      const params = { question: 'should I answer this?', threadId: `thr-${child}`, urgent: false };
      const c = call('escalate', session);
      const result = sendHandlers(messaging).escalate(params, c);
      h.sessions.recordClaims(c, 'escalate', params, result);
      return result;
    });
  const pushedTo = (sessionId: string) =>
    h.transport.sends.filter((s) => s.sessionId === sessionId).flatMap((s) => s.ids);
  const pointers = () => h.transport.relays.map((r) => [r.relay.messageId, r.relay.forSession]);
  return { ...h, w, p, parent, child, read, inbox, send, answer, escalate, pushedTo, pointers };
}

describe("a teammate's question under a thread a private session holds", () => {
  it('waits for that session; the window gets one pointer and not the question', async () => {
    const h = setup();
    const q = h.ask(h.child);
    await h.outbox.flush();
    await h.outbox.flush();
    expect(h.pointers()).toEqual([[q.id, h.p]]);
    expect(h.transport.relays[0]?.sessionId).toBe(h.w);
    expect(h.pending()).toEqual([q.id]);
    expect(h.pushedTo(h.w)).not.toContain(q.id);
  });

  it("the private session's read, by thread or inbox, leaves the question unread", async () => {
    const h = setup();
    const q = h.ask(h.child);
    await h.outbox.flush();
    expect(h.read().messages.map((m) => m.id)).toEqual([q.id]);
    expect(h.inbox().threads.map((t) => t.thread.id)).toEqual([`thr-${h.child}`]);
    expect(h.messaging.isRead('bob-agent', q.id)).toBe(false);
    await h.outbox.flush();
    expect(h.pending()).toEqual([q.id]);
    expect(h.pointers()).toHaveLength(1);
  });

  it("its reply claims the thread and marks the question read; the asker's next reply relays", async () => {
    const h = setup();
    const q = h.ask(h.child);
    await h.outbox.flush();
    h.read();
    const answer = h.answer();
    expect(h.sessions.ownerOf(h.child, 'bob-agent')).toBe(h.p);
    expect(h.messaging.isRead('bob-agent', q.id)).toBe(true);
    await h.outbox.flush();
    // Only the answer waits, for alice-agent, who has no session here.
    expect(h.pending()).toEqual([answer.messageId]);
    const r = h.reply(h.child);
    await h.outbox.flush();
    expect(h.pointers()).toEqual([
      [q.id, h.p],
      [r.id, h.p],
    ]);
    expect(h.pushedTo(h.w)).toEqual([]);
  });

  // The session has not seen a follow-up sent after its read, so its reply must not mark it.
  it('a follow-up sent after the read stays unread after the reply, and gets its own pointer', async () => {
    const h = setup();
    const q = h.ask(h.child);
    await h.outbox.flush();
    h.read();
    const followUp = h.reply(h.child);
    await h.outbox.flush();
    h.answer();
    expect(h.messaging.isRead('bob-agent', q.id)).toBe(true);
    expect(h.messaging.isRead('bob-agent', followUp.id)).toBe(false);
    await h.outbox.flush();
    expect(h.pending()).toContain(followUp.id);
    expect(h.pointers()).toEqual([
      [q.id, h.p],
      [followUp.id, h.p],
    ]);
  });

  it('a message after "working" gets a pointer; read and answered, it does not go to the window', async () => {
    const h = setup();
    const q = h.ask(h.child);
    await h.outbox.flush();
    h.read();
    h.send({ kind: 'reply', body: 'on it', threadId: `thr-${h.child}`, status: 'working' });
    await h.outbox.flush();
    const more = h.reply(h.child);
    await h.outbox.flush();
    expect(h.pointers()).toEqual([
      [q.id, h.p],
      [more.id, h.p],
    ]);
    h.read();
    h.answer();
    h.sessions.close('bob-agent', h.p);
    await h.outbox.flush();
    expect(h.pushedTo(h.w)).toEqual([]);
  });

  // It looks like a held question once the session owns the parent, but nobody waits for its answer.
  it("the session's own question, under a thread it owns only later: its read marks the answer", async () => {
    const h = setup();
    const parent = h.thread();
    const { threadId } = h.send({
      kind: 'ask',
      body: 'mine',
      to: ['alice-agent'],
      parentThreadId: `thr-${parent}`,
    });
    h.sessions.take('bob-agent', h.p, parent);
    const own = internalId('thread', threadId);
    const answer = h.reply(own);
    await h.outbox.flush();
    h.read(h.p, threadId);
    expect(h.messaging.isRead('bob-agent', answer.id)).toBe(true);
    const next = h.reply(own);
    await h.outbox.flush();
    await h.outbox.flush();
    expect(h.pointers()).toEqual([
      [answer.id, h.p],
      [next.id, h.p],
    ]);
  });

  // The reply's read mark must not depend on the window still running.
  it('the window closes between the read and the reply: the reply still marks the question read', async () => {
    const h = setup();
    const q = h.ask(h.child);
    await h.outbox.flush();
    h.read();
    h.sessions.close('bob-agent', h.w);
    await h.outbox.flush();
    const answer = h.answer();
    expect(h.messaging.isRead('bob-agent', q.id)).toBe(true);
    await h.outbox.flush();
    expect(h.pending()).toEqual([answer.messageId]);
  });

  // An escalation in the thread is not an answer to the teammate.
  it('an escalation in the thread leaves the question unread: closing then gives it to the window', async () => {
    const h = setup();
    const q = h.ask(h.child);
    await h.outbox.flush();
    h.read();
    h.escalate();
    expect(h.messaging.isRead('bob-agent', q.id)).toBe(false);
    h.sessions.close('bob-agent', h.p);
    await h.outbox.flush();
    expect(h.pushedTo(h.w)).toContain(q.id);
  });

  it('a reply after an escalation still marks the question read: closing gives the window nothing', async () => {
    const h = setup();
    const q = h.ask(h.child);
    await h.outbox.flush();
    h.read();
    h.escalate();
    h.answer();
    expect(h.messaging.isRead('bob-agent', q.id)).toBe(true);
    h.sessions.close('bob-agent', h.p);
    await h.outbox.flush();
    expect(h.pushedTo(h.w)).not.toContain(q.id);
  });

  it('a reply into a thread another open session owns does not mark the question read', async () => {
    const h = setup();
    const q = h.ask(h.child);
    const other = h.sessions.open('bob-agent', { clientVersion: '0.6.0' }).session.id;
    h.sessions.take('bob-agent', other, h.child);
    h.answer();
    expect(h.messaging.isRead('bob-agent', q.id)).toBe(false);
  });

  it('read, then closed without a reply: the next flush gives the question to the window', async () => {
    const h = setup();
    const q = h.ask(h.child);
    await h.outbox.flush();
    h.read();
    h.sessions.close('bob-agent', h.p);
    await h.outbox.flush();
    expect(h.pushedTo(h.w)).toContain(q.id);
    expect(h.pending()).toEqual([]);
    expect(h.sessions.ownerOf(h.child, 'bob-agent')).toBe(h.w);
  });

  it('the private session goes away while the question waits: the next routing gives it to the window', async () => {
    const h = setup();
    const q = h.ask(h.child);
    await h.outbox.flush();
    expect(h.pending()).toEqual([q.id]);
    h.sessions.unreachable(h.p);
    await h.outbox.flush();
    expect(h.pushedTo(h.w)).toContain(q.id);
    expect(h.pending()).toEqual([]);
  });

  it('a task thread under the same parent goes to the window, with no pointer', async () => {
    const h = setup('task');
    const q = h.ask(h.child);
    await h.outbox.flush();
    expect(h.pushedTo(h.w)).toContain(q.id);
    expect(h.transport.relays).toEqual([]);
  });

  it('a question with external trust under the same parent goes to the window', async () => {
    const h = setup();
    const e = h.messaging.post({
      threadId: h.child,
      senderId: 'alice-agent',
      kind: 'ask',
      body: 'from outside',
      trust: 'external',
    }).message;
    await h.outbox.flush();
    expect(h.pushedTo(h.w)).toContain(e.id);
    expect(h.transport.relays).toEqual([]);
  });
});

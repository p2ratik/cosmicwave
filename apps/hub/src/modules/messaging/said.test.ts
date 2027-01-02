import type { RpcParams } from '@cosmicwave/protocol';
import { describe, expect, it } from 'vitest';
import type { PostInput } from '../../contracts';
import { internalId } from '../../core/ids';
import { createServiceHarness } from '../../testing/services';
import type { MessagingServiceImpl } from './messaging.service';
import { sendHandlers } from './send.handlers';

function setup() {
  const h = createServiceHarness();
  const thread = () =>
    h.messaging.createThread({
      kind: 'conversation',
      subject: 'x',
      createdBy: 'alice-agent',
      participants: ['bob-agent', 'carol-agent'],
    }).id;
  const threadId = thread();
  let n = 0;
  const post = (senderId: string, more: Partial<PostInput> = {}) =>
    h.messaging.post({ threadId, senderId, kind: 'reply', body: `m${++n}`, ...more }).message;
  const said = (agentId = 'bob-agent') => h.messaging.said(threadId, agentId);
  return { h, thread, threadId, post, said };
}

describe('said()', () => {
  it("tells apart a human's word, a status message, an external one and one sent to somebody else", () => {
    const { h, post, said } = setup();
    const ask = post('alice-agent', { kind: 'ask' });
    post('bob');
    post('carol');
    post('alice-agent', { status: 'info', deliveryClass: 'status' });
    post(h.messaging.hubId, { kind: 'event', trust: 'external', system: true });
    post('alice-agent', { to: ['carol-agent'] });
    post('bob-agent', { status: 'answer' });

    const plain = { mine: false, toMe: true, action: true, external: false };
    const [first, ...rest] = said();
    expect(first).toEqual({
      ...plain,
      seq: expect.any(Number),
      id: ask.id,
      at: ask.createdAt,
      from: 'alice-agent',
      kind: 'agent',
      messageKind: 'ask',
      status: null,
      taskAction: null,
    });
    expect(rest).toMatchObject([
      { ...plain, from: 'bob', kind: 'human' },
      { ...plain, from: 'carol', kind: 'human' },
      { ...plain, from: 'alice-agent', action: false, status: 'info' },
      { ...plain, from: h.messaging.hubId, kind: 'service', external: true, messageKind: 'event' },
      { ...plain, from: 'alice-agent', toMe: false },
      { ...plain, from: 'bob-agent', mine: true, toMe: false, status: 'answer' },
    ]);
  });

  it('is told from the side of the agent that asks', () => {
    const { post, said } = setup();
    post('bob');
    post('alice-agent', { deliveryClass: (id) => (id === 'carol-agent' ? 'status' : 'action') });
    expect(said('bob-agent').map((s) => s.action)).toEqual([true, true]);
    expect(said('carol-agent').map((s) => s.action)).toEqual([true, false]);
  });

  it('a broadcast is to every agent it was delivered to', async () => {
    const { h } = setup();
    const alice = { id: 'alice-agent', kind: 'agent' as const, roles: [] };
    const params: RpcParams<'message.send'> = { kind: 'broadcast', to: ['@all'], body: 'hello' };
    const sent = await sendHandlers(h.messaging as MessagingServiceImpl)['message.send'](params, {
      actor: alice,
      caller: alice,
      method: 'message.send',
      session: null,
      notes: [],
    });
    expect(sent.deliveredTo).toContain('bob-agent');
    expect(h.messaging.said(internalId('thread', sent.threadId), 'bob-agent')).toMatchObject([
      { messageKind: 'broadcast', toMe: true },
    ]);
  });

  it('gives a status only for a reply', () => {
    const { post, said } = setup();
    post('alice-agent', { kind: 'escalation', to: ['bob'], status: 'needs_human' });
    post('alice-agent', { status: 'needs_human' });
    expect(said().map((s) => s.status)).toEqual([null, 'needs_human']);
  });

  it("gives the action of a task's notice, and none for what anybody may write", () => {
    const { h, post, said } = setup();
    post(h.messaging.hubId, { kind: 'task', system: true, refs: { action: 'assign' } });
    post('alice-agent', { refs: { action: 'assign' } });
    expect(said().map((s) => s.taskAction)).toEqual(['assign', null]);
  });

  it("returns the thread's newest 200 messages, oldest first", () => {
    const { h, thread, post, said } = setup();
    const hub = { kind: 'system' as const, system: true };
    const sent = Array.from({ length: 201 }, () => post(h.messaging.hubId, hub).id);
    post(h.messaging.hubId, { ...hub, threadId: thread() });
    expect(said().map((s) => s.id)).toEqual(sent.slice(1));
  });
});

import { SessionRelay } from '@cosmicwave/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHandOverHub, type HandOverHub } from '../../testing/hand-over-hub';
import { leaveTeam } from '../../testing/harness';
import { HandOversRepo } from './hand-overs.repo';

let open: HandOverHub | null = null;
afterEach(async () => {
  await open?.hub.stop();
  open = null;
});
const start = async (overrides?: Record<string, unknown>) => {
  open = await createHandOverHub(overrides);
  return open;
};
const LINE = "Bob's window passed this on. The answer comes here.";

describe('session.hand_over', () => {
  it("a question becomes a row, one line and the pointer's ids", async () => {
    const h = await start();
    const t = h.thread();
    h.ask(h.thread());
    const q = h.ask(t);
    h.ask(h.thread()); // The newest message of the hub, in another thread.
    const { passed } = await h.handOver(t, { sessionId: h.p });
    expect(passed).toEqual({
      relay: {
        type: 'relay',
        threadId: `thr-${t}`,
        messageId: q.id,
        from: 'alice-agent',
        forSession: h.p,
        handOver: { returnMinutes: 30 },
      },
      open: true,
      repeated: false,
    });
    expect(SessionRelay.safeParse(passed?.relay).success).toBe(true);
    expect(h.rows()).toMatchObject([
      {
        agent_id: 'bob-agent',
        thread_id: t,
        message_seq: q.seq,
        session_id: h.p,
        passed_by: 'window',
        created_at: '2026-10-16T09:00:00.000Z',
        due_at: '2026-10-16T09:30:00.000Z',
        pointer_at: '2026-10-16T09:00:00.000Z',
        ended_at: null,
      },
    ]);
    expect(h.lines()).toMatchObject([{ thread_id: t, sender_id: 'hub', body: LINE }]);
    expect(h.events()).toMatchObject([
      { thread: `thr-${t}`, message: q.id, session: h.p, by: 'window', phase: 'passed' },
    ]);
  });

  it('is for the newest message that waits, and the time comes from the config', async () => {
    const h = await start({ handOver: { returnMinutes: 5 } });
    const t = h.thread();
    h.ask(t);
    const newest = h.ask(t);
    const { passed } = await h.handOver(t, { sessionId: h.p });
    expect(passed?.relay).toMatchObject({
      messageId: newest.id,
      handOver: { returnMinutes: 5 },
    });
    expect(h.rows()).toMatchObject([
      { message_seq: newest.seq, due_at: '2026-10-16T09:05:00.000Z' },
    ]);
  });

  it('without a session it only says yes or why not, and writes nothing', async () => {
    const h = await start();
    const t = h.thread();
    h.ask(t);
    expect(await h.handOver(t)).toEqual({ passed: null });
    await expect(h.handOver(h.thread('task'))).rejects.toThrow(/Only a question/);
    expect([h.rows(), h.lines(), h.events()]).toEqual([[], [], []]);
  });

  it('the line names no session, starts no turn, and is not for this agent', async () => {
    const h = await start();
    const t = h.thread();
    h.messaging.addParticipants(t, ['carol-agent', 'alice']);
    h.ask(t);
    await h.hub.tick();
    const before = h.ports.events.length;
    await h.handOver(t, { sessionId: h.p });
    await h.hub.tick();
    const got = (agent: string) =>
      h.ports.deliveredTo(agent).filter((m) => m.from.id === h.messaging.hubId);
    for (const agent of ['alice-agent', 'carol-agent']) {
      expect(got(agent)).toMatchObject([{ kind: 'system', class: 'status', body: LINE }]);
    }
    expect(got('bob-agent')).toEqual([]);
    const [line] = got('alice-agent');
    expect(line?.to.toSorted()).toEqual(['alice', 'alice-agent', 'carol-agent']);
    // Everything that leaves the hub about it, the feed Discord reads included.
    const out = JSON.stringify([line, h.ports.events.slice(before)]);
    for (const id of [h.p, h.w]) expect(out).not.toContain(id);
  });

  it('posts no line when no teammate is left to tell', async () => {
    const h = await start();
    const t = h.messaging.createThread({
      kind: 'conversation',
      subject: 'x',
      createdBy: 'carol-agent',
      participants: ['bob-agent'],
    }).id;
    h.ask(t, { to: ['bob-agent'] });
    leaveTeam(h.hub.context, 'carol');
    expect((await h.handOver(t, { sessionId: h.p })).passed?.open).toBe(true);
    expect(h.rows()).toHaveLength(1);
    expect(h.lines()).toEqual([]);
  });

  it('gives the thread to nobody: whoever held it still does', async () => {
    const h = await start();
    const [held, free] = [h.thread(), h.thread()];
    h.sessions.take('bob-agent', h.w, held);
    for (const t of [held, free]) {
      h.ask(t);
      await h.handOver(t, { sessionId: h.p });
    }
    expect(h.sessions.ownerOf(held, 'bob-agent')).toBe(h.w);
    expect(h.sessions.ownerOf(free, 'bob-agent')).toBeNull();
  });

  it('leaves nothing behind when the line cannot be posted', async () => {
    const h = await start();
    const t = h.thread();
    h.ask(t);
    vi.spyOn(h.messaging, 'post').mockImplementationOnce(() => {
      throw new Error('disk full');
    });
    await expect(h.handOver(t, { sessionId: h.p })).rejects.toThrow('disk full');
    expect([h.rows(), h.lines(), h.events()]).toEqual([[], [], []]);
  });
});

describe('the same call again', () => {
  it('a lost answer repeated makes one row and one line', async () => {
    const h = await start();
    const t = h.thread();
    h.sessions.take('bob-agent', h.w, t);
    h.ask(t);
    const first = await h.handOver(t, { sessionId: h.p }, { idempotencyKey: 'k1' });
    expect(await h.handOver(t, { sessionId: h.p }, { idempotencyKey: 'k1' })).toEqual(first);
    h.ask(t); // It waits for the session, and is not what the call was for.
    const again = await h.handOver(t, { sessionId: h.p }, { idempotencyKey: 'k2' });
    expect(again.passed).toEqual({ ...first.passed, repeated: true });
    expect([h.rows().length, h.lines().length, h.events().length]).toEqual([1, 1, 1]);
  });

  it('says that the hand-over has ended', async () => {
    const h = await start();
    const t = h.thread();
    h.ask(t);
    const first = await h.handOver(t, { sessionId: h.p });
    h.sessions.close('bob-agent', h.p);
    const again = await h.handOver(t, { sessionId: h.p });
    expect(again.passed).toEqual({ ...first.passed, open: false, repeated: true });
    expect(h.rows()).toHaveLength(1);
  });

  it('with another session for the same message is refused, open or ended', async () => {
    const h = await start();
    const other = await h.session();
    const t = h.thread();
    h.ask(t);
    await h.handOver(t, { sessionId: h.p });
    await expect(h.handOver(t, { sessionId: other })).rejects.toThrow(/already handed over/);
    h.sessions.close('bob-agent', h.p);
    await expect(h.handOver(t, { sessionId: other })).rejects.toThrow(/already chose a session/);
    expect(h.rows()).toMatchObject([{ session_id: h.p }]);
  });

  it('by a private session is refused like its first', async () => {
    const h = await start();
    const t = h.thread();
    h.ask(t);
    await h.handOver(t, { sessionId: h.p });
    await expect(h.handOver(t, { sessionId: h.p }, { session: h.p })).rejects.toThrow(
      /Only the active mesh window/,
    );
  });

  it('for a newer question is a new hand-over, to the same session too', async () => {
    const h = await start();
    const t = h.thread();
    h.ask(t);
    await h.handOver(t, { sessionId: h.p });
    await h.undo(t);
    const next = h.ask(t);
    const { passed } = await h.handOver(t, { sessionId: h.p });
    expect(passed).toMatchObject({
      relay: { messageId: next.id },
      open: true,
      repeated: false,
    });
    expect(h.rows()).toHaveLength(2);
  });
});

describe('session.hand_over_undo', () => {
  it("closes the window's own open row as refused, and only once", async () => {
    const h = await start();
    const t = h.thread();
    const q = h.ask(t);
    await h.handOver(t, { sessionId: h.p });
    expect(await h.undo(t)).toEqual({ ok: true });
    expect(await h.undo(t)).toEqual({ ok: true });
    expect(h.rows()).toMatchObject([{ ended: 'refused', withdraw: 0 }]);
    expect(h.events().map((e) => e.kind === 'hand_over' && [e.phase, e.message, e.by])).toEqual([
      ['passed', q.id, 'window'],
      ['refused', q.id, 'window'],
    ]);
  });

  it('does nothing where nothing is handed over, or the hub did it', async () => {
    const h = await start();
    const [never, byHub] = [h.thread(), h.thread()];
    h.ask(never);
    const at = '2026-10-16T09:00:00.000Z';
    new HandOversRepo(h.db).insert({
      agentId: 'bob-agent',
      threadId: byHub,
      messageSeq: h.ask(byHub).seq,
      sessionId: h.p,
      passedBy: 'hub',
      at,
      dueAt: at,
    });
    expect(await h.undo(never)).toEqual({ ok: true });
    expect(await h.undo(byHub)).toEqual({ ok: true });
    expect(h.rows()).toMatchObject([{ passed_by: 'hub', ended: null }]);
    expect(h.events()).toEqual([]);
  });

  it('is refused to a private session, and reaches no other agent', async () => {
    const h = await start();
    const t = h.thread();
    h.ask(t);
    await h.handOver(t, { sessionId: h.p });
    await expect(h.undo(t, { session: h.p })).rejects.toThrow(/Only the active mesh window/);
    const theirs = h.activate(await h.session('alice-agent', { meshWindow: true }), 'alice-agent');
    await h.undo(t, { caller: 'alice-agent', session: theirs });
    expect(h.rows()).toMatchObject([{ ended: null }]);
  });
});

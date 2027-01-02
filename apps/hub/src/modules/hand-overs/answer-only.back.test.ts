import { MINUTE_MS } from '@cosmicwave/common';
import { describe, expect, it, vi } from 'vitest';
import type { OpenInput } from '../../contracts';
import { createHandOverDispatch } from '../../testing/hand-over-dispatch';

const CONVERSATION = '0b6c1a52-3e9f-4d2a-9c11-5f2e8a7d4b10';

/** The question of thread `t` was handed to `p`, whose conversation the hub knows. */
const setup = async () => {
  const h = createHandOverDispatch();
  const hello = (input: Partial<OpenInput> = {}, agent = 'bob-agent') =>
    h.sessions.open(agent, { clientVersion: '0.10.0', ...input }).session.id;
  hello({ previousSessionId: h.p, claudeSessionId: CONVERSATION });
  const { t } = await h.handed();
  const marked = (session: string) => h.read(session, t).answerOnly;
  const givenTo = () => h.row(t).session_id;
  return { ...h, t, hello, marked, givenTo };
};
type Setup = Awaited<ReturnType<typeof setup>>;

const sleep = async (h: Setup) => {
  h.clock.advance(80_000);
  await h.tick();
  h.clock.advance(125 * MINUTE_MS);
  await h.tick();
};
const evict = async (h: Setup) => {
  h.ctx.loaded.config.limits.maxSessionsPerAgent = 2;
  h.clock.advance(1000);
  h.sessions.touch('bob-agent', h.w);
  h.hello();
};
const bye = async (h: Setup) => h.sessions.close('bob-agent', h.p);

describe('a session that comes back under a new id', () => {
  it.each<[string, (h: Setup) => Promise<void>, (h: Setup) => Partial<OpenInput>]>([
    ['its laptop slept for 2 h 5 min', sleep, (h) => ({ previousSessionId: h.p })],
    ['the hub closed it to make room', evict, (h) => ({ previousSessionId: h.p })],
    ['its conversation was resumed', bye, () => ({ claudeSessionId: CONVERSATION })],
  ])('%s: it still only answers, and its answer counts as late', async (_what, leave, back) => {
    const h = await setup();
    await leave(h);
    expect(h.sessions.openSessions('bob-agent').map((s) => s.id)).not.toContain(h.p);
    const id = h.hello(back(h));
    expect(h.marked(id)).toBe(true);
    expect(h.row(h.t)).toMatchObject({ session_id: id, ended: 'gone', stopped: 1 });
    const { messageId } = h.say(id, h.t);
    expect(h.row(h.t).answer_seq).toBe(h.place(messageId));
    expect(h.marked(id)).toBeUndefined();
  });

  it('resumed twice: the last one has it', async () => {
    const h = await setup();
    await bye(h);
    const second = h.hello({ claudeSessionId: CONVERSATION });
    h.clock.advance(1000);
    h.sessions.close('bob-agent', second);
    const third = h.hello({ claudeSessionId: CONVERSATION });
    expect(h.marked(third)).toBe(true);
    expect(h.givenTo()).toBe(third);
  });

  it('nothing more follows to it, though its last answer was minutes ago', async () => {
    const h = await setup();
    h.read(h.p, h.t);
    h.say(h.p, h.t);
    await h.kicked();
    await bye(h);
    const id = h.hello({ previousSessionId: h.p });
    const next = h.reply(h.t).id;
    await h.outbox.flush();
    expect(h.pushedTo(h.w)).toContain(next);
    expect(h.pointed()).toEqual([]);
    expect(h.marked(id)).toBe(true);
  });

  it('just after a hub start its hand-over may still be open: that ends first', async () => {
    const h = await setup();
    const hub = await h.restart(10 * MINUTE_MS);
    hub.sessions.expire(h.clock.now());
    expect(h.row(h.t).ended).toBeNull();
    const input = { clientVersion: '0.10.0', claudeSessionId: CONVERSATION };
    const { id } = hub.sessions.open('bob-agent', input).session;
    expect(h.row(h.t)).toMatchObject({ session_id: id, ended: 'gone', stopped: 1 });
  });
});

describe('what was handed to a session stays with its id', () => {
  it("when another agent's hello names it, or its conversation", async () => {
    const h = await setup();
    await bye(h);
    h.hello({ previousSessionId: h.p, claudeSessionId: CONVERSATION }, 'alice-agent');
    expect(h.row(h.t)).toMatchObject({ session_id: h.p, stopped: 0 });
  });

  it('when a hello names neither', async () => {
    const h = await setup();
    await bye(h);
    expect(h.marked(h.hello())).toBeUndefined();
    expect(h.givenTo()).toBe(h.p);
  });

  it('when it was active at the end, or comes back as a mesh window', async () => {
    const h = await setup();
    h.sessions.activate('bob-agent', h.p, 'web client');
    await bye(h);
    h.hello({ previousSessionId: h.p, claudeSessionId: CONVERSATION });
    expect(h.givenTo()).toBe(h.p);
    const g = await setup();
    await bye(g);
    g.hello({ previousSessionId: g.p, claudeSessionId: CONVERSATION, meshWindow: true });
    expect(g.givenTo()).toBe(g.p);
  });

  it('when the session that names its conversation is active by then', async () => {
    const h = await setup();
    await bye(h);
    const id = h.hello();
    h.sessions.activate('bob-agent', id, 'web client');
    h.hello({ previousSessionId: id, claudeSessionId: CONVERSATION });
    expect(h.givenTo()).toBe(h.p);
  });
});

it('for a window or an active session no message is looked at', async () => {
  const h = await setup();
  const said = vi.spyOn(h.messaging, 'said');
  expect(h.marked(h.w)).toBeUndefined();
  expect(said).not.toHaveBeenCalled();
  expect(h.marked(h.p)).toBe(true);
  expect(said).toHaveBeenCalled();
});

it('a row that could not be ended is not moved: the next tick ends it for the session it names', async () => {
  const h = await setup();
  h.repo.move('bob-agent', h.p, 's-back');
  expect(h.row(h.t)).toMatchObject({ session_id: h.p, ended: null, stopped: 0 });
});

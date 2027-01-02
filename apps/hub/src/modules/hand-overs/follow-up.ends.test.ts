import { MINUTE_MS } from '@cosmicwave/common';
import { describe, expect, it } from 'vitest';
import { testTeamConfig } from '../../testing/fixtures';
import { createHandOverDispatch } from '../../testing/hand-over-dispatch';

type Harness = ReturnType<typeof createHandOverDispatch>;

const answered = async () => {
  const h = createHandOverDispatch();
  const { t, q } = await h.answered();
  return { ...h, t, q };
};
const beat = (h: Harness) => {
  for (const id of [h.w, h.p]) h.sessions.touch('bob-agent', id);
};
const rows = (h: Harness, t: number) =>
  h.repo.of('bob-agent', t).map((r) => [r.passed_by, r.ended]);

describe('then the next message goes to the window', () => {
  /** After an answered question a second one, which the hub passed on. */
  it.each<[string, string, (h: Harness, t: number) => void]>([
    [
      'nobody answered in time',
      'returned',
      (h) => {
        h.clock.advance(30 * MINUTE_MS);
        beat(h);
      },
    ],
    [
      'the session said it is not its work',
      'declined',
      (h, t) => {
        h.read(h.p, t);
        h.say(h.p, t, { status: 'declined' });
      },
    ],
    ['the owner wrote while it was open', 'owner', (h, t) => h.owner(t)],
    ['something external came while it was open', 'external', (h, t) => h.outside(t)],
  ])('%s', async (_what, ended, end) => {
    const h = await answered();
    const second = h.reply(h.t).id;
    await h.outbox.flush();
    end(h, h.t);
    await h.tick();
    await h.outbox.flush();
    expect(rows(h, h.t)).toEqual([
      ['window', 'answered'],
      ['hub', ended],
    ]);
    const third = h.reply(h.t).id;
    await h.outbox.flush();
    expect(h.pushedTo(h.w)).toEqual(expect.arrayContaining([h.q.id, second, third]));
    expect(h.pointed()).toEqual([[second, h.p]]);
    expect(h.repo.of('bob-agent', h.t)).toHaveLength(2);
    expect(h.waiting()).toEqual([]);
  });

  it('its pointer was refused on the laptop: this message too, and nobody is told', async () => {
    const h = await answered();
    h.transport.relayAnswer = { forwarded: false, reason: 'not allowed on this laptop' };
    const before = h.messaging.said(h.t, 'bob-agent').length;
    const [second] = [h.reply(h.t).id];
    await h.outbox.flush();
    await h.kicked();
    const third = h.reply(h.t).id;
    await h.outbox.flush();
    expect(h.pushedTo(h.w)).toEqual([h.q.id, second, third]);
    expect(h.pointed()).toHaveLength(1);
    expect(h.messaging.said(h.t, 'bob-agent')).toHaveLength(before + 2);
  });

  it.each<[string, (h: Harness, t: number) => void]>([
    ['the window replied there', (h, t) => h.say(h.w, t)],
    ['another private session replied there', (h, t) => h.say(h.privateSession(), t)],
    ['something external came after the answer', (h, t) => h.outside(t)],
    [
      'the owner took the thread somewhere, though the window has it back',
      (h, t) => {
        h.sessions.take('bob-agent', h.privateSession(), t);
        h.sessions.take('bob-agent', h.w, t);
      },
    ],
    [
      'more than two hours went by',
      (h) => {
        h.clock.advance(120 * MINUTE_MS + 1);
        beat(h);
      },
    ],
    ['the session closed', (h) => h.sessions.close('bob-agent', h.p)],
    ['the session went away', (h) => h.sessions.unreachable(h.p)],
    ['the session was activated', (h) => h.sessions.activate('bob-agent', h.p, 'web client')],
  ])('%s', async (_what, change) => {
    const h = await answered();
    change(h, h.t);
    await h.outbox.flush();
    const next = h.reply(h.t).id;
    await h.outbox.flush();
    expect(h.pushedTo(h.w)).toContain(next);
    expect(h.pointed()).toEqual([]);
    expect(rows(h, h.t)).toEqual([['window', 'answered']]);
    expect(h.waiting()).toEqual([]);
  });

  it('the thread was closed with a message waiting', async () => {
    const h = await answered();
    const next = h.reply(h.t).id;
    h.messaging.closeThread(h.t, 'alice');
    await h.outbox.flush();
    expect(h.pushedTo(h.w)).toEqual([h.q.id, next]);
    expect(h.pointed()).toEqual([]);
  });

  it('off between two follow-ups', async () => {
    const h = await answered();
    h.reply(h.t);
    await h.outbox.flush();
    h.read(h.p, h.t);
    h.say(h.p, h.t);
    await h.kicked();
    const hub = await h.restart(1000, testTeamConfig({ handOver: { level: 'off' } }));
    const next = h.reply(h.t).id;
    await hub.outbox.flush();
    expect(hub.transport.sends.map((s) => [s.sessionId, s.ids])).toEqual([[h.w, [next]]]);
    expect(hub.transport.relays).toEqual([]);
  });

  it('the window is on an older plugin: to the window', async () => {
    const h = await answered();
    h.sessions.close('bob-agent', h.w);
    const old = h.meshWindow('0.9.0');
    const next = h.reply(h.t).id;
    await h.outbox.flush();
    expect(h.pushedTo(old)).toEqual([next]);
    expect(rows(h, h.t)).toEqual([['window', 'answered']]);
  });

  it('the window came back older before the pointer went: to the window, not in 30 minutes', async () => {
    const h = await answered();
    h.transport.relayAnswer = () => Promise.reject(new Error('timeout'));
    const next = h.reply(h.t).id;
    await h.outbox.flush();
    await h.kicked();
    h.sessions.close('bob-agent', h.w);
    const old = h.meshWindow('0.9.0');
    await h.outbox.flush();
    expect(h.pushedTo(old)).toEqual([next]);
    expect(h.row(h.t)).toMatchObject({ passed_by: 'hub', ended: 'refused', withdraw: 1 });
  });
});

it('an older window that comes while the pointer is still on its way gets the message after that', async () => {
  const h = await answered();
  const { promise, reject } = Promise.withResolvers<never>();
  h.transport.relayAnswer = () => promise;
  const next = h.reply(h.t).id;
  await h.outbox.flush();
  h.sessions.close('bob-agent', h.w);
  const old = h.meshWindow('0.9.0');
  await h.outbox.flush();
  expect(h.row(h.t).ended).toBeNull();
  reject(new Error('timeout'));
  await h.kicked();
  await h.outbox.flush();
  expect(h.row(h.t).ended).toBe('refused');
  expect(h.pushedTo(old)).toEqual([next]);
});

it('something external came, further back than the hub looks: to the window', async () => {
  const h = await answered();
  h.outside(h.t);
  await h.outbox.flush();
  for (let i = 0; i < 210; i += 1) {
    h.post(h.t, 'alice-agent', { to: ['carol-agent'], system: true });
  }
  const next = h.post(h.t, 'alice-agent', { to: ['bob-agent'], system: true }).id;
  await h.outbox.flush();
  expect(h.pushedTo(h.w)).toContain(next);
  expect(h.pointed()).toEqual([]);
});

it('a window that is not heard yet after a restart is waited for, though another session is active', async () => {
  const h = await answered();
  h.transport.relayAnswer = () => Promise.reject(new Error('timeout'));
  const other = h.active();
  const next = h.reply(h.t).id;
  await h.outbox.flush();
  await h.kicked();
  const hub = await h.restart(120 * MINUTE_MS);
  await h.tick(hub);
  hub.sessions.touch('bob-agent', other);
  await hub.outbox.flush();
  expect(h.row(h.t)).toMatchObject({ passed_by: 'hub', ended: null });
  for (const id of [h.w, h.p]) hub.sessions.touch('bob-agent', id);
  await h.tick(hub);
  expect(hub.transport.relays.map(({ relay }) => relay.messageId)).toEqual([next]);
  expect(hub.transport.sends).toEqual([]);
});

it('another session holds the thread: the message waits for that one, as ever', async () => {
  const h = await answered();
  const other = h.privateSession();
  h.sessions.take('bob-agent', other, h.t);
  const next = h.reply(h.t).id;
  await h.outbox.flush();
  expect(h.pointed()).toEqual([[next, other]]);
  expect(h.transport.relays[0]?.relay.handOver).toBeUndefined();
  expect(rows(h, h.t)).toEqual([['window', 'answered']]);
});

it("the owner's word after an answer goes to the window; what a teammate says next follows still", async () => {
  const h = await answered();
  const word = h.owner(h.t).id;
  await h.outbox.flush();
  expect(h.pushedTo(h.w)).toEqual([h.q.id, word]);
  const next = h.reply(h.t).id;
  await h.outbox.flush();
  expect(h.pointed()).toEqual([[next, h.p]]);
});

it("the owner's word is known by its own mark, not by who owns the agent now", async () => {
  const h = createHandOverDispatch();
  const { t } = await h.handed();
  const word = h.owner(t);
  expect(word.refs.decidesFor).toEqual(['bob-agent']);
  h.ctx.db.run("UPDATE deliveries SET payload = json_remove(payload, '$.refs.decidesFor')");
  await h.outbox.flush();
  expect(h.row(t).ended).toBeNull();
  h.ctx.db.run('UPDATE deliveries SET payload = $payload WHERE message_id = $id', {
    payload: JSON.stringify({ ...word, from: { ...word.from, id: 'somebody' } }),
    id: word.id,
  });
  await h.outbox.flush();
  expect(h.row(t).ended).toBe('owner');
});

describe('a session that read more than teammates wrote before it answered', () => {
  it.each<[string, (h: Harness, t: number) => { id: string }]>([
    ["the owner's", (h, t) => h.owner(t)],
    ['an external', (h, t) => h.outside(t)],
  ])('%s message still reaches the window, with what came after it', async (_whose, write) => {
    const h = await answered();
    const second = h.reply(h.t).id;
    await h.outbox.flush();
    // No flush in between: a slow window holds one up for seconds.
    const word = write(h, h.t).id;
    const third = h.reply(h.t).id;
    h.read(h.p, h.t);
    h.say(h.p, h.t);
    expect(h.row(h.t).ended).toBe('answered');
    await h.kicked();
    expect(h.pushedTo(h.w)).toEqual([h.q.id, word, third]);
    expect(h.pointed()).toEqual([[second, h.p]]);
    expect(h.waiting()).toEqual([]);
  });
});

it('the window may hand a message over itself only once the last pointer for it is gone', async () => {
  const h = await answered();
  h.reply(h.t);
  await h.outbox.flush();
  h.transport.withdrawAnswer = false;
  h.clock.advance(30 * MINUTE_MS);
  beat(h);
  await h.tick();
  expect(h.row(h.t)).toMatchObject({ passed_by: 'hub', ended: 'returned', withdraw: 1 });
  expect(() => h.handOver(h.t)).toThrow(
    'The last hand-over of this message is still being taken back, so try again in a moment.',
  );
  h.transport.withdrawAnswer = true;
  await h.tick();
  expect(h.handOver(h.t)).toMatchObject({ passed_by: 'window', ended: null });
});

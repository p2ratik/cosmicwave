import { MINUTE_MS } from '@cosmicwave/common';
import { describe, expect, it } from 'vitest';
import { createWorkingHub, PR, type WorkingHub } from '../../testing/hand-over-working';
import { human } from '../../testing/tasks';

const alice = human('alice');
const assign = (h: WorkingHub, id: number, to: string) => h.byOther(alice, id, 'assign', { to });
/** `p` began a task by a word; then a person gave it to carol-agent, and `p` has not read that. */
const left = async () => {
  const h = createWorkingHub();
  const first = await h.offered();
  h.say(h.p, first.t);
  await h.outbox.flush();
  h.transport.sends.length = 0;
  const word = h.reply(first.t);
  assign(h, first.id, 'carol-agent');
  return { h, first, word };
};

describe('a task that leaves its session and comes back', () => {
  it('the session has another one by then: it goes to the window, with all that waits', async () => {
    const { h, first, word } = await left();
    const second = await h.offered();
    expect(h.row(first.t).ended).toBeNull();
    assign(h, first.id, 'bob-agent');
    await h.kicked();
    expect(h.row(first.t).ended).toBe('over');
    expect(h.windowGot(first.t)).toEqual([word.body, 'assign', 'assign']);
    await expect(async () => h.act(h.p, first.id, 'accept')).rejects.toThrow(
      /no longer with this session/,
    );
    expect(h.act(h.w, first.id, 'accept').state).toBe('in_progress');
    expect(h.act(h.p, second.id, 'accept').state).toBe('in_progress');
    await h.after(MINUTE_MS);
    expect([h.row(second.t).ended, h.waiting()]).toEqual([null, []]);
    expect(h.lines(first.t)).toHaveLength(1);
  });

  it('the session has no other: it stays there', async () => {
    const { h, first } = await left();
    assign(h, first.id, 'bob-agent');
    await h.after(MINUTE_MS);
    expect(h.row(first.t)).toMatchObject({ session_id: h.p, ended: null });
    expect(h.windowGot(first.t)).toEqual([]);
    expect(h.act(h.p, first.id, 'accept').state).toBe('in_progress');
  });

  it('two tasks that one session took are both its own', async () => {
    const h = createWorkingHub();
    const [one, two] = [await h.begun(), await h.task()];
    h.handOver(two.t, h.privateSession());
    h.sessions.take('bob-agent', h.p, two.t);
    h.act(h.p, one.id, 'submit', { prUrl: PR });
    h.act(h.p, two.id, 'accept');
    await h.after(MINUTE_MS);
    for (const { t } of [one, two]) {
      expect(h.row(t)).toMatchObject({ session_id: h.p, ended: null });
    }
  });
});

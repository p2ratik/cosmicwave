import { MINUTE_MS } from '@cosmicwave/common';
import { describe, expect, it } from 'vitest';
import { testTeamConfig } from '../../testing/fixtures';
import { createHandOverDispatch } from '../../testing/hand-over-dispatch';

const AT = '2026-10-16T09:00:00.000Z';

/** A row of a task handed to `p`, whose pointer the hub owes a window with that plugin. */
function owed(version: string) {
  const h = createHandOverDispatch(testTeamConfig({ handOver: { level: 'work' } }));
  h.sessions.close('bob-agent', h.w);
  h.meshWindow(version);
  const t = h.thread();
  const row = h.repo.insert({
    ...{ agentId: 'bob-agent', threadId: t, messageSeq: h.place(h.ask(t).id), sessionId: h.p },
    ...{ passedBy: 'window', at: AT, taskId: 7 },
    dueAt: new Date(h.clock.now().getTime() + 30 * MINUTE_MS).toISOString(),
  });
  if (!row) throw new Error('no row');
  return { ...h, t, id: row.id };
}

describe("the hub's own pointer to a task", () => {
  it('says that it is a task', async () => {
    const h = owed('0.11.0');
    await h.tick();
    expect(h.transport.relays.map((r) => r.relay.handOver)).toEqual([
      { returnMinutes: 30, task: true },
    ]);
    expect(h.row(h.t).pointer_at).not.toBeNull();
  });

  it('does not go to an older window, which would call it a question', async () => {
    const h = owed('0.10.0');
    await h.tick();
    expect(h.transport.relays).toEqual([]);
    expect(h.row(h.t)).toMatchObject({ ended: null, pointer_at: null });
  });

  it('refused by the window after the session took the task on by an earlier one: nothing ends', async () => {
    const h = owed('0.11.0');
    h.transport.relayAnswer = async () => {
      h.repo.takeOn(h.id, AT);
      return { forwarded: false, reason: 'not allowed on this laptop' };
    };
    await h.tick();
    expect(h.row(h.t)).toMatchObject({ ended: null, taken_at: AT });
    await h.tick();
    expect(h.transport.relays).toHaveLength(1);
  });
});

describe('a hub that starts with a lower level', () => {
  it('ends the row of a task, and leaves the one of a question', async () => {
    const h = owed('0.11.0');
    const t = h.thread();
    h.insert(t, h.ask(t).id, 'window');
    await h.restart(0, testTeamConfig({ handOver: { level: 'answer' } }));
    expect([h.row(h.t).ended, h.row(t).ended]).toEqual(['level', null]);
  });
});

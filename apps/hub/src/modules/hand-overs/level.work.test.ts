import { afterEach, describe, expect, it } from 'vitest';
import { createHandOverHub, type HandOverHub } from '../../testing/hand-over-hub';

let open: HandOverHub | null = null;
afterEach(async () => {
  await open?.hub.stop();
  open = null;
});
const start = async (level: string) => {
  open = await createHandOverHub({ handOver: { level } });
  return open;
};

describe.each(['answer', 'work'])('with handOver.level %s', (level) => {
  it.each([undefined, 'answer', 'work'] as const)(
    'a question is handed over, when the laptop says atMost: %s',
    async (atMost) => {
      const h = await start(level);
      const t = h.thread();
      const q = h.ask(t);
      expect(await h.handOver(t, { atMost })).toEqual({ passed: null });
      expect(await h.handOver(t, { sessionId: h.p, atMost })).toEqual({
        passed: {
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
        },
      });
      expect(h.rows()).toMatchObject([{ session_id: h.p, ended: null }]);
    },
  );

  it('a thread of the kind task that belongs to no task is not handed over', async () => {
    const h = await start(level);
    const t = h.thread('task');
    h.ask(t, { kind: 'task' });
    for (const params of [{}, { sessionId: h.p }, { sessionId: h.p, atMost: 'work' as const }]) {
      await expect(h.handOver(t, params)).rejects.toMatchObject({
        code: 'forbidden',
        message: 'Only a question from a teammate can be handed over, and this thread is not one.',
      });
    }
    expect(h.rows()).toEqual([]);
  });
});

it('a laptop that allows more does not lift a team level of off', async () => {
  const h = await start('off');
  const t = h.thread();
  h.ask(t);
  await expect(h.handOver(t, { sessionId: h.p, atMost: 'work' })).rejects.toThrow(
    'Handing over is turned off for this team',
  );
  expect(h.rows()).toEqual([]);
});

import { afterEach, describe, expect, it } from 'vitest';
import { createHandOverDispatch } from '../../testing/hand-over-dispatch';
import { createHandOverHub, type HandOverHub } from '../../testing/hand-over-hub';

describe('with handOver.level off', () => {
  it('no thread is marked: neither one handed over before nor a question under its own', async () => {
    const h = createHandOverDispatch();
    const { t } = await h.handed();
    const parentThreadId = h.thread();
    h.sessions.take('bob-agent', h.p, parentThreadId);
    const under = h.messaging.createThread({
      kind: 'conversation',
      subject: 'the same topic',
      createdBy: 'alice-agent',
      participants: ['bob-agent'],
      parentThreadId,
    }).id;
    h.post(under, 'alice-agent', { kind: 'ask' });
    const marks = () => [t, under].map((id) => h.read(h.p, id).answerOnly);
    expect(marks()).toEqual([true, true]);
    h.ctx.loaded.config.handOver.level = 'off';
    expect(marks()).toEqual([undefined, undefined]);
    h.ctx.loaded.config.handOver.level = 'answer';
    expect(marks()).toEqual([true, true]);
  });

  describe('through the whole hub', () => {
    let hub: HandOverHub['hub'] | null = null;
    afterEach(async () => {
      await hub?.stop();
      hub = null;
    });

    it.each(['answer', 'off'] as const)(
      'on %s a question under its thread still reaches the session, by thread.get and inbox.get',
      async (level) => {
        const h = await createHandOverHub({ handOver: { level } });
        hub = h.hub;
        const parent = h.thread();
        h.sessions.take('bob-agent', h.p, parent);
        const t = h.thread('conversation', parent);
        h.ask(t);
        const as = { session: h.p };
        const mark = level === 'answer' ? { answerOnly: true } : {};
        const inbox = (await h.call('inbox.get', { limit: 10, perThread: 5 }, as)) as {
          threads: Array<{ thread: { id: string }; answerOnly?: true }>;
        };
        const listed = inbox.threads.map(({ thread, ...rest }) => ({
          id: thread.id,
          ...('answerOnly' in rest ? { answerOnly: rest.answerOnly } : {}),
        }));
        expect(listed).toEqual([{ id: `thr-${t}`, ...mark }]);
        const read = (await h.call('thread.get', { threadId: `thr-${t}`, limit: 5 }, as)) as {
          messages: unknown[];
        };
        expect(read.messages).toHaveLength(1);
        expect('answerOnly' in read).toBe(level === 'answer');
      },
    );
  });
});

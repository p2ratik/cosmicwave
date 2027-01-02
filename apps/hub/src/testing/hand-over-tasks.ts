import type { TaskDetail } from '@cosmicwave/protocol';
import { internalId } from '../core/ids';
import { type As, createHandOverHub } from './hand-over-hub';

/** An assignment is not accepted here: whoever has the task starts at once. */
export const NO_ACCEPT = {
  id: 'incident',
  initial: 'triage',
  states: {
    triage: { label: 'Triage' },
    fixing: { label: 'Fixing', onEnter: ['notify_assignee'] },
    done: { label: 'Done', terminal: true },
  },
  transitions: [
    { action: 'assign', from: ['triage'], to: 'fixing', by: ['system'], requires: ['to'] },
    { action: 'complete', from: ['fixing'], to: 'done', by: ['assignee'] },
  ],
};

/** `createHandOverHub` on the level `work`, with plugins that know tasks, and alice-agent's tasks. */
export async function createTaskHub(overrides: Record<string, unknown> = {}) {
  const h = await createHandOverHub({ handOver: { level: 'work' }, ...overrides }, '0.11.0');
  const asAlice: As = { caller: 'alice-agent', session: await h.session('alice-agent') };
  const asHuman: As = { caller: 'discord-bridge', actAs: 'alice', session: null };

  const placed = (made: TaskDetail) => {
    const t = internalId('thread', made.threadId);
    return { key: made.id, id: internalId('task', made.id), t };
  };
  /** A task for bob-agent, by default alice-agent's. */
  const task = async (more: object = {}, as: As = asAlice) => {
    const params = { title: 'Add retries', assignee: 'bob-agent', ...more };
    return placed((await h.call('task.create', params, as)) as TaskDetail);
  };
  const act = (key: string, action: string, as?: As, more: object = {}) =>
    h.call('task.act', { taskId: key, action, ...more }, as) as Promise<TaskDetail>;
  /** The newest message that assigns the thread's task to bob-agent. */
  const assignment = (t: number) => {
    const found = h.db.get<{ id: string; seq: number }>(
      `SELECT id, seq FROM messages WHERE thread_id = $t AND kind = 'task'
         AND sender_id = $hub AND recipients = '["bob-agent"]'
         AND json_extract(refs, '$.action') IN ('assign', 'handoff')
       ORDER BY seq DESC LIMIT 1`,
      { t, hub: h.messaging.hubId },
    );
    if (!found) throw new Error('no assignment');
    return found;
  };
  let n = 0;
  /** A word of bob-agent in the thread, written by that session. */
  const say = (session: string, t: number, status?: string) =>
    h.call(
      'message.send',
      { kind: 'reply', threadId: `thr-${t}`, body: `word ${++n}`, ...(status ? { status } : {}) },
      { session },
    );
  const read = (session: string, t: number) =>
    h.call('thread.get', { threadId: `thr-${t}` }, { session }) as Promise<{
      answerOnly?: true;
      handedTask?: true;
    }>;
  /** Time passes, and both sessions of bob-agent stay connected. */
  const after = async (ms: number) => {
    h.clock.advance(ms);
    for (const id of [h.w, h.p]) h.sessions.touch('bob-agent', id);
    await h.hub.tick();
  };
  /** A task the window handed to `p`. */
  const handed = async () => {
    const made = await task();
    await h.handOver(made.t, { sessionId: h.p });
    return made;
  };
  const row = () => {
    const last = h.rows().at(-1);
    if (!last) throw new Error('no row');
    return last;
  };
  /** What the hub said in the thread, and to whom. */
  const said = (t: number) =>
    h
      .lines()
      .filter((l) => l.thread_id === t)
      .map((l) => [l.body, JSON.parse(l.recipients)] as const);
  const { tasks } = h.hub.services;
  return {
    ...h,
    ...{ asAlice, asHuman, tasks, placed, task, act, assignment, say, read, after, handed },
    ...{ row, said },
  };
}

export type TaskHub = Awaited<ReturnType<typeof createTaskHub>>;

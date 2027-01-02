import { MINUTE_MS } from '@cosmicwave/common';
import type { RpcMethodName, RpcParams, RpcResult } from '@cosmicwave/protocol';
import type { Actor, CallContext, OpenInput, RpcHandlerMap } from '../contracts';
import type { HandOversService } from '../modules/hand-overs/service';
import { testTeamConfig } from './fixtures';
import { createHandOverDispatch } from './hand-over-dispatch';
import { agent, baseTask, human } from './tasks';

/** The conversation of `p`, once `known` told the hub. */
const CONVERSATION = '0b6c1a52-3e9f-4d2a-9c11-5f2e8a7d4b10';
export const PR = 'https://github.com/acme/web/pull/9';

/**
 * `createHandOverDispatch` on the level `work`, with plugins that know tasks and the real task module:
 * alice-agent's tasks, and which session of bob-agent hears of them.
 */
export function createWorkingHub(overrides: Record<string, unknown> = {}) {
  const loaded = testTeamConfig({ handOver: { level: 'work' }, ...overrides });
  const h = createHandOverDispatch(loaded, '0.11.0');
  const alice = agent('alice-agent');

  const handler = <M extends RpcMethodName>(method: M) => {
    const found = (h.tasks.handlers as Partial<RpcHandlerMap>)[method];
    if (!found) throw new Error(`no handler for ${method}`);
    return found;
  };
  /** An action of that session of bob-agent on a task. */
  const act = (session: string, id: number, action: string, more: object = {}) => {
    const params = { taskId: `task-${id}`, action, ...more } as RpcParams<'task.act'>;
    return h.run(session, 'task.act', handler('task.act'), params);
  };
  /** An action of somebody else on a task. */
  const byOther = (actor: Actor, id: number, action: string, more: object = {}) => {
    const call: CallContext = {
      actor,
      caller: actor,
      method: 'task.act',
      session: null,
      notes: [],
    };
    const params = { taskId: `task-${id}`, action, ...more } as RpcParams<'task.act'>;
    return handler('task.act')(params, call);
  };
  const review = (id: number, verdict: 'approve' | 'request_changes' | 'comment') => {
    const actor = human('carol');
    const method = 'review.submit';
    const call: CallContext = { actor, caller: actor, method, session: null, notes: [] };
    return handler(method)({ taskId: `task-${id}`, verdict, body: 'see line 4' }, call);
  };
  /** A task alice-agent made for bob-agent, which the window has got. */
  const task = async (more: object = {}) => {
    const made = h.tasks.service.create({ ...baseTask, assignee: 'bob-agent', ...more }, alice);
    await h.outbox.flush();
    return { id: Number(made.id.slice(5)), t: Number(made.threadId.slice(4)) };
  };
  /** The same, handed to `p`, which has read its thread. */
  const offered = async (more: object = {}) => {
    const made = await task(more);
    h.handOver(made.t);
    h.read(h.p, made.t);
    return made;
  };
  /** The same, and `p` accepted it. What the window got so far is forgotten. */
  const begun = async (more: object = {}) => {
    const made = await offered(more);
    act(h.p, made.id, 'accept');
    await h.outbox.flush();
    h.transport.sends.length = 0;
    return made;
  };
  /** The same, and its pull request waits for a review. */
  const inReview = async (more: object = {}) => {
    const made = await begun(more);
    act(h.p, made.id, 'submit', { prUrl: PR });
    await h.kicked();
    return made;
  };
  /** A task of `p` whose dependency carol-agent then finished: the hub's notice of that is unread. */
  const unheld = async () => {
    const carol = agent('carol-agent');
    const first = await task({ assignee: carol.id });
    const made = await begun({ dependsOn: [first.id] });
    byOther(carol, first.id, 'accept');
    byOther(carol, first.id, 'submit', { prUrl: PR });
    review(first.id, 'approve');
    byOther(human('alice'), first.id, 'complete');
    return made;
  };
  /** Time passes, and these sessions of bob-agent stay connected. */
  const after = async (ms: number, connected = [h.w, h.p]) => {
    h.clock.advance(ms);
    for (const id of connected) h.sessions.touch('bob-agent', id);
    await h.outbox.flush();
    await h.tick();
  };
  /** The messages of the thread that bob-agent was sent: what each says of the task, or its text. */
  const heard = (t: number, ids?: readonly string[]) =>
    h.messaging
      .said(t, 'bob-agent')
      .filter((m) => m.toMe && (!ids || ids.includes(m.id)))
      .map((m) => m.taskAction ?? h.messaging.messageAt(m.seq)?.body);
  /** The pointers the window got for `p`, by what the message they name says. */
  const pointers = (t: number) => h.pointed().flatMap(([id]) => heard(t, [id]));
  /** What the window was given of the thread. */
  const windowGot = (t: number) => heard(t, h.pushedTo(h.w));
  /** What `p` was not shown yet, by its own inbox; reads nothing. */
  const counted = () => h.peek(h.p);
  const inboxOf = (session = h.p): RpcResult<'inbox.get'> => h.inbox(session);
  const service = h.handOvers as HandOversService;
  /** What the hub said in the thread, in its own words. */
  const lines = (t: number) =>
    h.ctx.db
      .all<{ body: string }>(
        "SELECT body FROM messages WHERE thread_id = $t AND kind = 'system' ORDER BY seq",
        { t },
      )
      .map((m) => m.body);
  const hello = (more: Partial<OpenInput> = {}) =>
    h.sessions.open('bob-agent', { clientVersion: '0.11.0', ...more }).session.id;
  /** The hub learns which conversation `p` is. */
  const known = () => hello({ previousSessionId: h.p, claudeSessionId: CONVERSATION });
  /** A new process with the conversation of `p`; its session. */
  const reopened = () => hello({ claudeSessionId: CONVERSATION });
  return {
    ...h,
    ...{ loaded, alice, act, byOther, review, task, offered, begun, inReview, unheld, after },
    ...{ heard, pointers, windowGot, counted, inboxOf, service },
    ...{ lines, hello, known, reopened },
  };
}

export type WorkingHub = ReturnType<typeof createWorkingHub>;
export const RETURN_MS = 30 * MINUTE_MS;

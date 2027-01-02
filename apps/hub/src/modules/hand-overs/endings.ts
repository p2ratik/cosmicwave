/** What the hub says in a thread about a hand-over, and to whom. */
import type { HandOverEnding } from '@cosmicwave/protocol';
import type { HubContext } from '../../context';
import type { MessagingService, SessionsService } from '../../contracts';
import { asks } from './answers';
import type { HandOverRow } from './hand-overs.repo';

interface Deps {
  messaging: MessagingService;
  sessions: SessionsService;
}

/** Fixed words: a teammate must not learn from them what the owner is working on. */
export const passedOn = (owner: string) =>
  `${owner}'s window passed this on. The answer comes here.`;
const noAnswerYet = (owner: string) => `No answer yet; this waits for ${owner}.`;
/** A task's own: it is done rather than answered, and may have been begun when it comes back. */
export const taskPassedOn = (owner: string) =>
  `${owner}'s window passed this task on. Updates come here.`;
const taskWaits = (owner: string) => `This task waits for ${owner} now.`;
/** Its work may be half done, on the disk of the laptop where it ran. */
const closedAtWork = (owner: string) =>
  `The session doing this has closed; this waits for ${owner}.`;

/** One agent's side of a thread. */
export interface Side {
  agentId: string;
  threadId: number;
}

/**
 * Whether it ended with a question that both sides still believe to be with the session the window
 * chose. What the hub passed on the window never saw: it gets that now, as any new message. A task
 * that a session took (`take`) the window knows.
 */
export const leftOpen = (
  row: Pick<HandOverRow, 'passed_by' | 'task_id'>,
  ended: HandOverEnding,
): boolean =>
  (row.passed_by === 'window' || row.task_id !== null) &&
  (ended === 'returned' || ended === 'gone' || ended === 'level');

/**
 * Endings after which a session has nothing more to do with a task it took (`take`), so its thread is
 * let go too. After any other, what its owner typed holds, as where tasks aren't handed over.
 */
export const LETS_GO: ReadonlySet<HandOverEnding> = new Set<HandOverEnding>([
  'declined',
  'external',
  'gone',
  'over',
]);

/** What the others read then. */
function waitsNow({ sessions }: Deps, row: HandOverRow, ended: HandOverEnding) {
  if (row.task_id === null) return noAnswerYet;
  const open = sessions.openSessions(row.agent_id).some((s) => s.id === row.session_id);
  return ended === 'gone' && row.taken_at !== null && !open ? closedAtWork : taskWaits;
}

/**
 * For whoever holds this agent's side. That is its window, where the line starts a turn, or a
 * private session, whose prompt line then counts the thread: no pointer goes for the hub's own
 * words, and a teammate's message that waits there says as much already. Nobody is told while the
 * thread is handed over. Everyone in it can read the words, so they say nothing about sessions.
 */
export function tellAgent({ messaging, sessions }: Deps, { agentId, threadId }: Side): void {
  const held = sessions.holder(threadId, agentId);
  if (held?.handedOver) return;
  const holder = sessions.openSessions(agentId).find((s) => s.id === held?.sessionId);
  const waits = () =>
    messaging.said(threadId, agentId).some((m) => asks(m) && !messaging.isRead(agentId, m.id));
  if (holder && !holder.active && !holder.meshWindow && waits()) return;
  messaging.post({
    threadId,
    senderId: messaging.hubId,
    kind: 'system',
    system: true,
    deliveryClass: 'action',
    to: [agentId],
    body: 'This thread needs you again. Read it before you answer.',
  });
}

/** A status line for the others in the thread, if any are left; `say` gets this agent's human. */
export function tellOthers(
  { index }: HubContext,
  { messaging }: Pick<Deps, 'messaging'>,
  { agentId, threadId }: Side,
  say: (owner: string) => string,
): void {
  const others = messaging
    .participants(threadId)
    .filter((id) => id !== agentId && index.kindOf(id) !== undefined);
  if (others.length === 0) return;
  messaging.post({
    threadId,
    senderId: messaging.hubId,
    kind: 'system',
    system: true,
    deliveryClass: 'status',
    to: others,
    body: say(index.displayName(index.agent(agentId)?.owner ?? agentId)),
  });
}

/** Whoever must hear that the row ended; `tell`: this agent in any case. */
export function tellEnded(
  ctx: HubContext,
  deps: Deps,
  row: HandOverRow,
  ended: HandOverEnding,
  tell: boolean,
): void {
  const side = { agentId: row.agent_id, threadId: row.thread_id };
  const keeps = deps.sessions.ownerOf(row.thread_id, row.agent_id) === row.session_id;
  // Nobody is left to answer for an agent that was removed from the team.
  const left = ctx.index.agent(row.agent_id) === undefined;
  const open = leftOpen(row, ended) && !keeps && !left;
  if (open || tell) tellAgent(deps, side);
  if (open) tellOthers(ctx, deps, side, waitsNow(deps, row, ended));
}

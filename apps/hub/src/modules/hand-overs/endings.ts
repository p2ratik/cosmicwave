/** What the hub says in a thread about a hand-over, and to whom. */
import type { HandOverEnding } from '@cosmicwave/protocol';
import type { HubContext } from '../../context';
import type { MessagingService, SessionsService } from '../../contracts';
import type { HandOverRow } from './hand-overs.repo';

interface Deps {
  messaging: MessagingService;
  sessions: SessionsService;
}

/** One agent's side of a thread. */
export interface Side {
  agentId: string;
  threadId: number;
}

/**
 * Whether it ended with a question that both sides still believe to be with the session the window
 * chose. What the hub passed on the window never saw: it gets that now, as any new message.
 */
export const leftOpen = (row: Pick<HandOverRow, 'passed_by'>, ended: HandOverEnding): boolean =>
  row.passed_by === 'window' && (ended === 'returned' || ended === 'gone' || ended === 'level');

/**
 * Starts a turn for whoever holds this agent's side, which is its window. Not while a private
 * session holds it: the line would wait there, and nobody would point the session to it. Everyone
 * in the thread can read the words, so they say nothing about sessions.
 */
export function tellAgent({ messaging, sessions }: Deps, { agentId, threadId }: Side): void {
  const holderId = sessions.effectiveOwner(threadId, agentId);
  const holder = sessions.openSessions(agentId).find((s) => s.id === holderId);
  if (holder && !holder.active && !holder.meshWindow) return;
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

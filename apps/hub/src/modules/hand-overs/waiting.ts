/** What waits for an agent in a thread, and which of it no private session is given. */
import type { MeshMessage } from '@cosmicwave/protocol';
import type { MessagingService, Said } from '../../contracts';

/**
 * How a message ends the hand-over of its thread; null when it does not. By the marks it was stored
 * with: the agent may have another owner by now.
 */
export function overtakes(
  m: Pick<MeshMessage, 'refs' | 'trust'>,
  agentId: string,
): 'owner' | 'external' | null {
  if (m.trust === 'external') return 'external';
  return m.refs.decidesFor?.includes(agentId) ? 'owner' : null;
}

/** The messages to this agent past its read position, which only ever moves forward. */
export function unread(messaging: MessagingService, agentId: string, said: readonly Said[]) {
  const from = said.findLastIndex((m) => messaging.isRead(agentId, m.id)) + 1;
  return said.slice(from).filter((m) => m.toMe && !m.mine);
}

/**
 * The message up to which a private session's answer marks the thread read, when it had read as far
 * as `seq`. It stops before a word for the window alone: marked read, that would never get there.
 */
export function answeredUpTo(
  messaging: MessagingService,
  agentId: string,
  said: readonly Said[],
  seq: number,
): Pick<Said, 'id'> | null {
  const kept = unread(messaging, agentId, said).find((m) => {
    const message = m.seq <= seq ? messaging.messageAt(m.seq) : null;
    return message !== null && overtakes(message, agentId) !== null;
  });
  if (!kept) return messaging.messageAt(seq);
  return said.findLast((m) => m.seq < kept.seq) ?? null;
}

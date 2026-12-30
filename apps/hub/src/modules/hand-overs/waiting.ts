/** What of the messages that wait for an agent no private session is given. */
import type { MeshMessage } from '@cosmicwave/protocol';
import type { MessagingService, Said } from '../../contracts';
import type { Side } from './endings';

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

/**
 * The message up to which a private session's answer marks the thread read, when it had read as far
 * as `seq`. It stops before a word for the window alone: marked read, that would never get there.
 */
export function answeredUpTo(
  messaging: MessagingService,
  { agentId, threadId }: Side,
  said: readonly Said[],
  seq: number,
): Pick<Said, 'id'> | null {
  const kept = messaging.unread(threadId, agentId).find((m) => overtakes(m, agentId) !== null);
  // Not among `said`: older than all of it.
  const place = kept ? (said.find((m) => m.id === kept.id)?.seq ?? 0) : seq + 1;
  if (place > seq) return messaging.messageAt(seq);
  return said.findLast((m) => m.seq < place) ?? null;
}

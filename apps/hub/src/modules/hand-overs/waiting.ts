/** What of the messages that wait for an agent no private session is given. */
import type { MeshMessage } from '@cosmicwave/protocol';
import type { MessagingService, Said } from '../../contracts';
import type { Side } from './endings';

/** Outside text goes to the window, and so does all that waits behind it. */
export const isOutside = (m: Pick<MeshMessage, 'trust'>): boolean => m.trust === 'external';

/**
 * How a message ends the hand-over of its thread; null when it does not. By the marks it was stored
 * with: the agent may have another owner by now.
 */
export function overtakes(
  m: Pick<MeshMessage, 'refs' | 'trust'>,
  agentId: string,
): 'owner' | 'external' | null {
  if (isOutside(m)) return 'external';
  return m.refs.decidesFor?.includes(agentId) ? 'owner' : null;
}

/**
 * The message up to which a private session's answer marks the thread read, when it had read as far
 * as `seq`. It stops before a word for the window alone (`forWindow`): marked read, that would never
 * get there.
 */
export function answeredUpTo(
  messaging: MessagingService,
  { agentId, threadId }: Side,
  said: readonly Said[],
  seq: number,
  forWindow = (m: MeshMessage): boolean => overtakes(m, agentId) !== null,
): Pick<Said, 'id'> | null {
  const kept = messaging.unread(threadId, agentId).find(forWindow);
  // Not among `said`: older than all of it.
  const place = kept ? (said.find((m) => m.id === kept.id)?.seq ?? 0) : seq + 1;
  if (place > seq) return messaging.messageAt(seq);
  return said.findLast((m) => m.seq < place) ?? null;
}

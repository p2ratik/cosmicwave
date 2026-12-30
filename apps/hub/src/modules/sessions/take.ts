import { MeshError } from '@cosmicwave/common';
import { threadKey } from '../../core/ids';
import type { SessionsRepo } from './sessions.repo';
import type { SessionsDeps } from './sessions.service';

/**
 * Moves a thread the agent takes part in to this session (the owner and release lists at once), and
 * returns its previous owner. DB only; the caller checked the session and runs the transaction.
 */
export function takeThread(
  repo: SessionsRepo,
  { messaging, handOvers }: SessionsDeps,
  by: { agentId: string; sessionId: string; threadId: number; at: string },
): string | null {
  const { agentId, sessionId, threadId, at } = by;
  messaging.thread(threadId);
  if (!messaging.participants(threadId).includes(agentId)) {
    throw new MeshError('forbidden', `You are not a participant of ${threadKey(threadId)}`);
  }
  const owner = repo.owner(threadId, agentId);
  if (owner !== sessionId) repo.setOwner(threadId, agentId, sessionId, at);
  handOvers?.()?.taken(agentId, threadId);
  return owner;
}

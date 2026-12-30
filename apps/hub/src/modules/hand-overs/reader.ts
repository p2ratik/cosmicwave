/** Asks the rule about a session that reads a thread, with what the hub knows about both. */
import type { MessagingService, SessionsService } from '../../contracts';
import { heldQuestion } from '../sessions/held-question';
import { answerOnly, isBound } from './answer-only';
import type { Side } from './endings';
import type { HandOversRepo } from './hand-overs.repo';
import { overtakes } from './waiting';

interface Deps {
  messaging: MessagingService;
  sessions: SessionsService;
}

export function readerAnswersOnly(
  { messaging, sessions }: Deps,
  repo: HandOversRepo,
  { agentId, threadId }: Side,
  sessionId: string,
): boolean {
  const session = sessions.openSessions(agentId).find((s) => s.id === sessionId);
  const ownsIt = (id: number | null) => id !== null && sessions.ownerOf(id, agentId) === sessionId;
  const reader = { session, owns: ownsIt(threadId) };
  // The rule asks this too; asked first, it saves every window and active session the thread's rows
  // and up to 200 of its messages.
  if (!isBound(reader)) return false;
  const thread = messaging.thread(threadId);
  const opening = messaging.opening(threadId);
  const said = messaging.said(threadId, agentId);
  return answerOnly({
    ...reader,
    underOwn: opening !== null && heldQuestion(thread, opening) && ownsIt(thread.parentId),
    said,
    rows: repo.of(agentId, threadId),
    cut: said[0]?.id !== opening?.id,
    decides: (m) => {
      const message = messaging.messageAt(m.seq);
      return message !== null && overtakes(message, agentId) === 'owner';
    },
  });
}

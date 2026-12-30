/** What the hub knows about a session that reads a thread. */
import type { MessagingService, SessionsService } from '../../contracts';
import { heldQuestion } from '../sessions/held-question';
import type { ReaderFacts } from './answer-only';
import type { Side } from './endings';
import type { HandOverRow } from './hand-overs.repo';
import { overtakes } from './waiting';

interface Deps {
  messaging: MessagingService;
  sessions: SessionsService;
}

export function readerFacts(
  { messaging, sessions }: Deps,
  { agentId, threadId }: Side,
  sessionId: string,
  rows: readonly HandOverRow[],
): ReaderFacts {
  const thread = messaging.thread(threadId);
  const opening = messaging.opening(threadId);
  const said = messaging.said(threadId, agentId);
  const ownsIt = (id: number | null) => id !== null && sessions.ownerOf(id, agentId) === sessionId;
  return {
    session: sessions.openSessions(agentId).find((s) => s.id === sessionId),
    owns: ownsIt(threadId),
    underOwn: opening !== null && heldQuestion(thread, opening) && ownsIt(thread.parentId),
    said,
    rows,
    cut: said[0]?.id !== opening?.id,
    decides: (m) => {
      const message = messaging.messageAt(m.seq);
      return message !== null && overtakes(message, agentId) === 'owner';
    },
  };
}

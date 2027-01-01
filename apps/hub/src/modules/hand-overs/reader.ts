/** What the hand-overs note and say when a session reads a thread. */
import type { Below, MessagingService, SessionsService } from '../../contracts';
import { heldQuestion } from '../sessions/held-question';
import { answerOnly, isBound } from './answer-only';
import type { Side } from './endings';
import type { HandOverRow, HandOversRepo } from './hand-overs.repo';
import { leavesNoGap } from './pages';
import { isOutside } from './task-messages';
import { answeredUpTo, overtakes } from './waiting';

interface Deps {
  messaging: MessagingService;
  sessions: SessionsService;
}

/**
 * What the session was shown of a task it took on counts as read: there may be no reply to count it by.
 * Never past outside text, which the window must still get, and all behind it.
 */
export function markShown(messaging: MessagingService, row: HandOverRow): void {
  const side = { agentId: row.agent_id, threadId: row.thread_id };
  const said = messaging.said(side.threadId, side.agentId);
  const read = answeredUpTo(messaging, side, said, row.read_seq, isOutside);
  if (read) messaging.markRead(side.agentId, [read.id]);
}

/**
 * Noted on the session's last row there, ended or not: it may read late, and still answer. Never
 * once a word of this agent is on the row: that would seem to answer what was read only after it.
 * Nor when something below the page still waits (`leavesNoGap`). `marks`: for a task under way this read
 * is what marks the messages.
 */
export function noteRead(
  messaging: MessagingService,
  repo: HandOversRepo,
  agentId: string,
  sessionId: string,
  threadId: number,
  seq: number,
  below: Below | null,
  marks: boolean,
): void {
  const rows = repo.of(agentId, threadId);
  const row = rows.findLast((r) => r.session_id === sessionId);
  if (row?.answer_seq !== null) return;
  const said = messaging.said(threadId, agentId);
  if (!leavesNoGap(below, row, said, rows)) return;
  repo.setRead(row.id, seq);
  const now = repo.open(agentId, threadId);
  if (marks && now?.id === row.id && now.taken_at !== null) markShown(messaging, now);
}

/** Asks the rule about the session, with what the hub knows about it and the thread. */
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

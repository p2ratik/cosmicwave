/** Whether a page of a thread that a private session read may count as read. Pure: no I/O. */
import type { Below, Said } from '../../contracts';
import { SAID_NEWEST } from '../messaging/said';
import { answeredTo, unanswered } from './answers';
import type { HandOverRow } from './hand-overs.repo';

/**
 * A read is one place in the thread, so noting a page's newest message says that everything under it
 * was dealt with too. So nothing below the page that the session was not shown before (`read_seq`)
 * may still wait: not to be delivered (this agent has read as far), nor for this agent's answer,
 * because the session's answer would then also answer a question that only the window had seen.
 * What others said to each other there, or what was answered, is no gap. Nor is what waits for an answer
 * in the thread of a task under way: a reply there answers nothing, so that would be for good.
 */
export function leavesNoGap(
  below: Below | null,
  row: Pick<HandOverRow, 'read_seq' | 'taken_at'>,
  said: readonly Said[],
  rows: readonly HandOverRow[],
): boolean {
  if (below === null || below.seq <= row.read_seq) return true;
  const seen = Math.max(below.readTo, row.read_seq);
  const oldest = said.length < SAID_NEWEST ? 0 : (said[0]?.seq ?? 0);
  // Older than `said`, a message this agent was never given could be hidden.
  if (seen < oldest && below.seq > seen) return false;
  if (said.some((m) => m.toMe && !m.mine && m.seq > seen && m.seq <= below.seq)) return false;
  if (row.taken_at !== null) return true;
  const answered = answeredTo(said, rows);
  // An open question older than `said` could be hidden: then only what was answered is no gap.
  if (answered < oldest) return below.seq <= answered;
  return !unanswered(said, rows).some((m) => m.seq > row.read_seq && m.seq <= below.seq);
}

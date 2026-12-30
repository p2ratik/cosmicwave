/** Whether a page of a thread that a private session read may count as read. Pure: no I/O. */
import type { Below, Said } from '../../contracts';
import type { HandOverRow } from './hand-overs.repo';
import { answeredTo } from './rules';

/**
 * A read is one place in the thread, so noting a page's newest message says that everything under it
 * was shown too. That holds only if the newest message below the page either was shown to the
 * session before (`read_seq`), or neither waits to be delivered (this agent has read as far) nor
 * waits for an answer (this agent has answered as far). Reading alone is not enough: the session's
 * answer would then also answer an older question that only the window had seen.
 */
export function leavesNoGap(
  below: Below | undefined,
  row: Pick<HandOverRow, 'read_seq'>,
  said: readonly Said[],
  rows: readonly HandOverRow[],
): boolean {
  if (!below || below.seq <= row.read_seq) return true;
  return below.read && below.seq <= answeredTo(said, rows);
}

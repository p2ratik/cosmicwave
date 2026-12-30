/** What a message of this agent does to the hand-overs of the thread it is posted in. Pure: no I/O. */
import type { HandOverEnding } from '@cosmicwave/protocol';
import type { Said } from '../../contracts';
import type { HandOverRow } from './hand-overs.repo';
import { isAnswer } from './rules';

export interface WordEffect {
  /** How it ends the thread's open row; null when it does not, or none is open. */
  ends: 'answered' | 'declined' | 'window' | null;
  /** The row that had ended without its session's answer: this is that answer, come late. */
  late: HandOverRow | null;
  /** Another session spoke: nothing more follows to the one the thread was handed to. */
  stops: boolean;
}

/**
 * Endings after which the session may still answer the question it was given. Not `taken`: whoever
 * took the thread speaks there as its owner.
 */
const WITHOUT_ANSWER: ReadonlySet<HandOverEnding | null> = new Set<HandOverEnding>([
  'returned',
  'gone',
  'refused',
  'owner',
  'external',
  'level',
]);

const hasRead = (row: HandOverRow): boolean => row.read_seq >= row.message_seq;

/** The newest question the session had read and not answered; if it read none, the newest it got. */
function lateRow(rows: readonly HandOverRow[], sessionId: string): HandOverRow | null {
  const own = rows.filter((r) => r.session_id === sessionId);
  const since = own.findLastIndex((r) => r.answer_seq !== null) + 1;
  const without = own.slice(since).filter((r) => WITHOUT_ANSWER.has(r.ended));
  return without.findLast(hasRead) ?? without.at(-1) ?? null;
}

/**
 * `word` is what `sessionId` just posted, `rows` the thread's rows, oldest first; an open one is
 * the last. A session answers only what it had read, so its late word on one question leaves the
 * next one open, whether that went to itself or to another session.
 */
export function effectOf(rows: readonly HandOverRow[], sessionId: string, word: Said): WordEffect {
  const last = rows.at(-1);
  if (!last || !isAnswer(word)) return { ends: null, late: null, stops: false };
  const open = last.ended_at === null;
  const own = last.session_id === sessionId;
  if (open && own && hasRead(last)) {
    const ends = word.status === 'declined' ? 'declined' : 'answered';
    return { ends, late: null, stops: false };
  }
  const late = lateRow(rows, sessionId);
  return { ends: open && !own && !late ? 'window' : null, late, stops: !own };
}

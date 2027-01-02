/** What a message of this agent does to the hand-overs of the thread it is posted in. Pure: no I/O. */
import type { HandOverEnding } from '@cosmicwave/protocol';
import type { Said } from '../../contracts';
import { isAnswer } from './answers';
import type { HandOverRow } from './hand-overs.repo';

export interface WordEffect {
  /** How it ends the thread's open row; null when it does not, or none is open. */
  ends: 'answered' | 'declined' | 'window' | null;
  /** The row that had ended without its session's answer: this is that answer, come late. */
  late: HandOverRow | null;
  /** The session takes on the task it was offered, or goes on with it. */
  takes?: true;
  /** Another session of the agent spoke: nothing more follows to the one it was handed to. */
  stops: boolean;
}

/** Endings after which the session may still answer the question it was given. */
const WITHOUT_ANSWER: ReadonlySet<HandOverEnding | null> = new Set<HandOverEnding>([
  'returned',
  'gone',
  'refused',
  'owner',
  'external',
  'level',
  'taken',
]);

/** Who accepted a task that was only offered to the session may not know what that had begun. */
const withoutAnswer = ({ ended, task_id }: HandOverRow): boolean =>
  WITHOUT_ANSWER.has(ended) || (ended === 'window' && task_id !== null);

/** The session that posted. */
export interface Writer {
  id: string;
  active: boolean;
  /** It owns the thread now. */
  owns: boolean;
}

const hasRead = (row: HandOverRow): boolean => row.read_seq >= row.message_seq;

/**
 * The newest question the session had read and not answered; if it read none, the newest it got.
 * In a thread that was taken, its present owner speaks for itself.
 */
function lateRow(rows: readonly HandOverRow[], writer: Writer): HandOverRow | null {
  const own = rows.filter((r) => r.session_id === writer.id);
  const since = own.findLastIndex((r) => r.answer_seq !== null) + 1;
  const without = own
    .slice(since)
    .filter((r) => withoutAnswer(r) && !(r.ended === 'taken' && writer.owns));
  return without.findLast(hasRead) ?? without.at(-1) ?? null;
}

/**
 * `word` is what `writer` just posted, `rows` the thread's rows, oldest first; an open one is the
 * last. A session answers only what it had read, so its late word on one question leaves the next
 * one open. Only an active session takes an open question back from the one it went to: a private
 * one never had it, and ending the row would count it as answered with nobody told.
 * A task is not answered: a word of its session takes it on, `declined` gives it back at any time, read
 * or not, and what other sessions write there ends nothing: two would then do the same work.
 */
export function effectOf(rows: readonly HandOverRow[], writer: Writer, word: Said): WordEffect {
  const last = rows.at(-1);
  if (!last || !isAnswer(word)) return { ends: null, late: null, stops: false };
  const open = last.ended_at === null;
  const own = last.session_id === writer.id;
  const task = last.task_id !== null;
  if (open && own && task) {
    const none = { late: null, stops: false };
    // Also `done` or `blocked`: the session has begun, and the window must not begin again.
    return word.status === 'declined'
      ? { ends: 'declined', ...none }
      : { ends: null, ...none, takes: true };
  }
  if (open && own && hasRead(last)) {
    const ends = word.status === 'declined' ? 'declined' : 'answered';
    return { ends, late: null, stops: false };
  }
  const ends = open && !own && !task && writer.active ? 'window' : null;
  return { ends, late: lateRow(rows, writer), stops: !own };
}

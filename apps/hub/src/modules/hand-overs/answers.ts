/** What waits for this agent's answer in a thread, and what its words there answered. Pure: no I/O. */
import type { Said } from '../../contracts';
import { ASSIGN_TO_ACTIONS } from '../tasks/workflow/conventions';
import type { HandOverRow } from './hand-overs.repo';

/** What the agent said that can answer something: no progress report, no question to its human. */
export const isAnswer = (m: Said): boolean =>
  m.mine && m.messageKind !== 'escalation' && m.status !== 'working' && m.status !== 'info';

/** Unknown for a message older than `said`. */
const statusAt = (said: readonly Said[], seq: number) => said.find((m) => m.seq === seq)?.status;

/**
 * How far the message in `answer_seq` answers: the one that closed the row, or the session's late
 * reply after the row had ended without one. Never further than its writer is known to have seen.
 */
function reach(row: HandOverRow, said: readonly Said[]): number {
  if (row.answer_seq === null) return 0;
  switch (row.ended) {
    case 'answered':
      // A read noted after the answer must not stretch it over what came later.
      return Math.min(row.read_seq, row.answer_seq);
    case 'declined':
    case 'window':
      // The window had seen the message it handed over. No window has seen what the hub passed on,
      // nor, in either case, what waited for the private session meanwhile.
      return row.passed_by === 'window' ? row.message_seq : 0;
    default:
      // Late: at most the question it was given, and only when it had read that. To decline what the
      // hub passed on is no answer, late or not.
      if (row.passed_by === 'hub' && statusAt(said, row.answer_seq) === 'declined') return 0;
      return Math.min(row.message_seq, row.read_seq);
  }
}

/** Whether `answer_seq` closed the row; after any other ending it is a late reply. */
const closedByWord = (row: HandOverRow): boolean =>
  row.ended === 'answered' || row.ended === 'declined' || row.ended === 'window';

/**
 * Whether the agent wrote `m` while the row was open. It opened, for this, with its message and not
 * at its own time: a row is made for a message nobody has answered, so a word written just before
 * the row did not answer it.
 */
const during = (row: HandOverRow, m: Said): boolean =>
  m.seq > row.message_seq &&
  (closedByWord(row) && row.answer_seq !== null
    ? m.seq < row.answer_seq
    : row.ended_at === null || Date.parse(m.at) < Date.parse(row.ended_at));

/**
 * The place in the thread up to which this agent has answered; 0 for nowhere. A message recorded on
 * a row reaches as far as `reach` says. One written while a row was open, and that did not close it,
 * is an afterthought and answers nothing. Any other answer reaches its own place.
 * Known limit: for that last kind the hub cannot tell what its writer had seen. When the window
 * answers one question and has not noticed the next, both count as answered.
 */
export function answeredTo(said: readonly Said[], rows: readonly HandOverRow[]): number {
  const recorded = new Set(rows.map((r) => r.answer_seq));
  const free = said.filter(
    (m) => isAnswer(m) && !recorded.has(m.seq) && !rows.some((r) => during(r, m)),
  );
  return Math.max(0, ...rows.map((r) => reach(r, said)), ...free.map((m) => m.seq));
}

/** An agent or a human asks this agent for something. Never the hub's own lines, nor outside text. */
export const asks = (m: Said): boolean =>
  !m.mine && m.toMe && m.action && !m.external && (m.kind === 'agent' || m.kind === 'human');

/** An announcement to several is never handed over, though it waits for an answer like the rest. */
export const canPass = (m: Said): boolean => asks(m) && m.messageKind !== 'broadcast';

/** What still waits for this agent's answer, oldest first; its owner's own word is among it. */
export function unanswered(said: readonly Said[], rows: readonly HandOverRow[]): Said[] {
  const upTo = answeredTo(said, rows);
  return said.filter((m) => asks(m) && m.seq > upTo);
}

/** What the window hands over now: the newest message that still waits; its row covers the rest. */
export const toPass = (said: readonly Said[], rows: readonly HandOverRow[]): Said | undefined =>
  unanswered(said, rows).filter(canPass).at(-1);

/** `assigned`: the task was made with its assignee. Who claims a task gets no message. */
const ASSIGNS = new Set([...ASSIGN_TO_ACTIONS, 'assigned']);

/** The hub's newest brief to this agent about one of these actions, no line that only rides along. */
const brief = (said: readonly Said[], actions: ReadonlySet<string>): Said | undefined =>
  said.findLast(
    (m) =>
      m.kind === 'service' &&
      m.messageKind === 'task' &&
      m.toMe &&
      m.action &&
      actions.has(m.taskAction ?? ''),
  );

/** The hub's newest message that gave this agent the thread's task, none of its other notices. */
export const assignment = (said: readonly Said[]): Said | undefined => brief(said, ASSIGNS);

const CANCELS = new Set(['cancel']);

/** What told this agent that the thread's task was cancelled; not every workflow does. */
export const cancelNotice = (said: readonly Said[]): Said | undefined => brief(said, CANCELS);

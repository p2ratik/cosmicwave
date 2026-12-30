/**
 * What the mesh window may hand to a private session of the same agent, what counts as an answer,
 * what follows to that session, and when a hand-over ends. Pure: no I/O, and the clock comes in.
 */
import type { HandOverLevel } from '@cosmicwave/common/hand-over';
import { HAND_OVER_MIN_VERSION, isAtLeast } from '@cosmicwave/common/version';
import type { HandOverEnding, MeshMessage } from '@cosmicwave/protocol';
import type { Said, ThreadRecord } from '../../contracts';
import { heldQuestion } from '../sessions/held-question';
import { type RouteSession, ready } from '../sessions/routing';
import type { HandOverRow } from './hand-overs.repo';

/** After this long without a word, the window decides anew who should answer. */
export const QUIET_MS = 2 * 3_600_000;

/** What the agent said that can answer something: no progress report, no question to its human. */
export const isAnswer = (m: Said): boolean =>
  m.mine && m.messageKind !== 'escalation' && m.status !== 'working' && m.status !== 'info';

/** Unknown for a message older than `said`. */
const statusAt = (said: readonly Said[], seq: number) => said.find((m) => m.seq === seq)?.status;

/**
 * How far the message in `answer_seq` answers: the one that closed the row, or the session's late
 * reply after the row had ended without one. Never further than its writer is known to have seen.
 */
function reach(row: HandOverRow, said: readonly Said[] = []): number {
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
const canPass = (m: Said): boolean => asks(m) && m.messageKind !== 'broadcast';

/** What still waits for this agent's answer, oldest first; its owner's own word is among it. */
export function unanswered(said: readonly Said[], rows: readonly HandOverRow[]): Said[] {
  const upTo = answeredTo(said, rows);
  return said.filter((m) => asks(m) && m.seq > upTo);
}

/** What the window hands over now: the newest message that still waits; its row covers the rest. */
export const toPass = (said: readonly Said[], rows: readonly HandOverRow[]): Said | undefined =>
  unanswered(said, rows).filter(canPass).at(-1);

export interface QuestionFacts {
  /** The agent whose window and sessions these are. */
  agentId: string;
  thread: Pick<ThreadRecord, 'kind' | 'status'>;
  /** The thread's first message. */
  opening: Pick<MeshMessage, 'kind' | 'from' | 'trust'> | null;
}

/** Why the thread is not an open question to this agent, or null. */
function notAQuestion({ agentId, thread, opening }: QuestionFacts): string | null {
  if (thread.status === 'closed') {
    return 'This thread is closed, so there is nothing left to hand over.';
  }
  if (!opening || !heldQuestion(thread, opening)) {
    return 'Only a question from a teammate can be handed over, and this thread is not one.';
  }
  // The session that asked waits for this answer, and a closed one has its own way back to the window.
  if (opening.from.id === agentId) {
    return 'You opened this thread, so its answer belongs to the session that asked and is not handed over.';
  }
  return null;
}

/** A session a thread can go to: its human's own, open and reachable, and taking no team work. */
const isPrivate = (s: RouteSession): boolean => !s.meshWindow && !s.active && s.liveness === 'live';

export interface HandOverFacts extends QuestionFacts {
  /** The session that calls. */
  callerId: string;
  /** The session it names; null when it only asks whether the thread may be handed over. */
  targetId: string | null;
  /** The agent's own sessions that are not closed: an id of anybody else's is not among them. */
  sessions: readonly RouteSession[];
  /** The session that holds the thread for this agent, itself or through its parent. */
  holder: string | null;
  /** The team's level. */
  level: HandOverLevel;
  /** The most the caller's laptop allows, when it says. */
  atMost: HandOverLevel | undefined;
  paused: boolean;
  /** The thread as this agent sees it, and this agent's rows there; both oldest first. */
  said: readonly Said[];
  rows: readonly HandOverRow[];
}

/** The agent's active mesh window: no other session may call. */
export const isWindow = (caller: RouteSession | undefined): caller is RouteSession =>
  caller?.active === true && caller.meshWindow;

export const NOT_THE_WINDOW =
  'Only the active mesh window can hand a thread over, so leave this thread to it or ask your human.';

function turnedOff({ level, atMost }: HandOverFacts): string | null {
  if (level === 'off') {
    return 'Handing over is turned off for this team, so answer yourself or ask your human.';
  }
  return atMost === 'off'
    ? 'Handing over is turned off on this laptop, so answer yourself or ask your human.'
    : null;
}

function notNow({ paused }: HandOverFacts, caller: RouteSession): string | null {
  if (!isAtLeast(caller.clientVersion, HAND_OVER_MIN_VERSION)) {
    return "This window's plugin is too old to hand over, so ask your human to update it and restart the window.";
  }
  return paused
    ? 'The mesh is paused, so nothing can be handed over until a human resumes it.'
    : null;
}

/**
 * Why no pointer may go now, whatever the message: all that can refuse a call `repeated` knows,
 * because its message was judged when the row was made.
 */
export function refusedNow(facts: HandOverFacts): string | null {
  const caller = facts.sessions.find((s) => s.id === facts.callerId);
  return isWindow(caller) ? (turnedOff(facts) ?? notNow(facts, caller)) : NOT_THE_WINDOW;
}

/**
 * The row an earlier call of the window made for just this: the same session, and nothing newer to
 * hand over. The window calls again when an answer got lost, and must not be told no for that.
 */
export function repeated(facts: HandOverFacts): HandOverRow | null {
  const { sessions, callerId, targetId, said, rows } = facts;
  if (!isWindow(sessions.find((s) => s.id === callerId))) return null;
  const last = rows.findLast((r) => r.passed_by === 'window');
  if (!last || last.session_id !== targetId) return null;
  const newest = toPass(said, rows);
  return last.ended_at === null || !newest || newest.seq <= last.message_seq ? last : null;
}

/**
 * Why the window may not hand this over, as the sentence its model reads; null when it may. What the
 * caller can do least about comes first, so that nobody clears one hurdle only to meet a fixed one.
 * A repeat of a call that already made a row is recognised by `repeated`, before this is asked.
 */
export function refusal(facts: HandOverFacts): string | null {
  const { sessions, holder, said, rows } = facts;
  const caller = sessions.find((s) => s.id === facts.callerId);
  if (!isWindow(caller)) return NOT_THE_WINDOW;
  const fixed = turnedOff(facts) ?? notAQuestion(facts);
  if (fixed) return fixed;
  if (rows.some((r) => r.ended_at === null)) {
    return 'This thread is already handed over and still waits for its answer, so post nothing there.';
  }
  if (holder !== null && holder !== caller.id) {
    return 'Another open session of your human holds this thread, so leave the answer to that session.';
  }
  const newest = toPass(said, rows);
  if (!newest) {
    return 'The hub finds no message here that can still be handed over, so answer anything that is still open yourself or ask your human.';
  }
  if (rows.some((r) => r.passed_by === 'window' && r.message_seq === newest.seq)) {
    return 'You already chose a session for this message once, so now answer it yourself or ask your human.';
  }
  const now = notNow(facts, caller);
  if (now) return now;
  // A withdrawal names only the message, so it would drop the window's new pointer as well.
  if (rows.some((r) => r.withdraw === 1 && r.message_seq === newest.seq)) {
    return 'The last hand-over of this message is still being taken back, so try again in a moment.';
  }
  return facts.targetId === null ? null : badTarget(sessions.find((s) => s.id === facts.targetId));
}

function badTarget(target: RouteSession | undefined): string | null {
  if (!target) {
    return 'No open session of your human has that id, so look at the list again and choose one from it.';
  }
  if (isPrivate(target)) return null;
  if (target.meshWindow) {
    return 'A mesh window cannot be handed a thread, so choose a private session.';
  }
  return target.active
    ? 'That session is active on the mesh, so choose a private one.'
    : 'That session cannot be reached now, so choose another or ask your human.';
}

/** A window that can carry a pointer and drop it again. */
export const carries = (s: RouteSession): boolean =>
  s.meshWindow && ready(s) && isAtLeast(s.clientVersion, HAND_OVER_MIN_VERSION);

export interface FollowUpFacts extends QuestionFacts {
  /** The thread's newest row for this agent. */
  last: HandOverRow;
  /** What waits for delivery to this agent in the thread now, oldest first. */
  batch: readonly Said[];
  /**
   * Something in the batch is a decision of this agent's owner, by the mark it was stored with.
   * `Said.owner` says who owns the agent today, which may be somebody else by now.
   */
  ownerWaiting: boolean;
  /** Anything external was posted after `last`'s message, or still waits, wherever it stands. */
  externalSince: boolean;
  /** The agent's own sessions that are not closed. */
  sessions: readonly RouteSession[];
  /** The session that holds the thread for this agent, itself or through its parent. */
  holder: string | null;
  /** The team's level. */
  level: HandOverLevel;
}

/**
 * The message a new row is for when what waits goes to the session that answered last (the newest of
 * them; the row covers the rest); null when it goes to the window. Every doubt means the window.
 */
export function followUp(facts: FollowUpFacts): Said | null {
  const { last, sessions, holder } = facts;
  if (last.ended !== 'answered' || last.ended_at === null || last.stopped) return null;
  if (facts.level === 'off' || facts.ownerWaiting || facts.externalSince) return null;
  if (notAQuestion(facts)) return null;
  if (!sessions.some((s) => s.id === last.session_id && isPrivate(s))) return null;
  // Its window holds the thread if anyone does.
  if (!sessions.some((s) => carries(s) && (holder === null || holder === s.id))) return null;

  const open = facts.batch.filter((m) => canPass(m) && m.seq > reach(last));
  const [oldest] = open;
  if (!oldest) return null;
  // At exactly QUIET_MS it still follows.
  if (Date.parse(oldest.at) - Date.parse(last.ended_at) > QUIET_MS) return null;
  return open.at(-1) ?? null;
}

export interface EndFacts {
  now: string;
  thread: Pick<ThreadRecord, 'status'>;
  /** The agent's own sessions that are not closed. */
  sessions: readonly RouteSession[];
  /** The team's level. */
  level: HandOverLevel;
}

/** Whether the session it was handed to can no longer answer for the window. */
export const gone = (row: HandOverRow, sessions: readonly RouteSession[]): boolean =>
  !sessions.some((s) => s.id === row.session_id && isPrivate(s));

/**
 * How an open row ends when nobody wrote anything; null while it goes on. At exactly its due time it
 * ends. Of several, the closed thread wins, because then nobody is told; then the ending that says
 * most about why no answer came: the team's decision, the session, and last the clock.
 */
export function endOf(row: HandOverRow, facts: EndFacts): HandOverEnding | null {
  if (facts.thread.status === 'closed') return 'over';
  if (facts.level === 'off') return 'level';
  if (gone(row, facts.sessions)) return 'gone';
  return Date.parse(facts.now) >= Date.parse(row.due_at) ? 'returned' : null;
}

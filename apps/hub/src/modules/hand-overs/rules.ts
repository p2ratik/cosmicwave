/**
 * What the mesh window may hand to a private session of the same agent, what follows to that
 * session, and when a hand-over ends. Pure: no I/O, and the clock comes in.
 */
import { allows, type HandOverLevel } from '@cosmicwave/common/hand-over';
import {
  HAND_OVER_MIN_VERSION,
  isAtLeast,
  TASK_HAND_OVER_MIN_VERSION,
} from '@cosmicwave/common/version';
import type { HandOverEnding, MeshMessage, ParticipantKind } from '@cosmicwave/protocol';
import type { Said, TaskHandOverFacts, ThreadRecord } from '../../contracts';
import { heldQuestion } from '../sessions/held-question';
import { type RouteSession, ready } from '../sessions/routing';
import { answeredTo, assignment, canPass, toPass } from './answers';
import type { HandOverRow } from './hand-overs.repo';
import { pointedTo } from './task-messages';

/** After this long without a word, the window decides anew who should answer. */
export const QUIET_MS = 2 * 3_600_000;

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

export interface TaskToOffer extends TaskHandOverFacts {
  /** Who made it; undefined once they left the team, and a service for a rule or the hub. */
  maker: ParticipantKind | undefined;
  /** The agent's sessions that have a task now. */
  busy: readonly string[];
}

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
  /** The thread's task, when the team's level and the laptop allow tasks; `task-rules.ts`. */
  task: TaskToOffer | null;
}

/** What the window hands over now: the task's newest assignment, or what waits for an answer. */
export const newestOf = ({
  task,
  said,
  rows,
}: Pick<HandOverFacts, 'task' | 'said' | 'rows'>): Said | undefined =>
  task ? assignment(said) : toPass(said, rows);

/** The agent's active mesh window: no other session may call. */
export const isWindow = (caller: RouteSession | undefined): caller is RouteSession =>
  caller?.active === true && caller.meshWindow;

export const NOT_THE_WINDOW =
  'Only the active mesh window can hand a thread over, so leave this thread to it or ask your human.';

/** The order the window's rules give for a question that can't be handed over. */
const INSTEAD =
  'if a live private session of your human holds a thread on this topic that was not tried or declined yet, tell an agent to ask again under it, or answer a human yourself if you can and name it as the place to reply; otherwise answer yourself if you can, or ask your human.';

function turnedOff({ level, atMost }: HandOverFacts): string | null {
  if (level === 'off') {
    return `Handing over is turned off for this team, so ${INSTEAD}`;
  }
  return atMost === 'off' ? `Handing over is turned off on this laptop, so ${INSTEAD}` : null;
}

export function notNow({ paused, task }: HandOverFacts, caller: RouteSession): string | null {
  if (!isAtLeast(caller.clientVersion, HAND_OVER_MIN_VERSION)) {
    return "This window's plugin is too old to hand over, so ask your human to update it and restart the window.";
  }
  // It would drop the mark of a task and tell the session that it got a question.
  if (task && !isAtLeast(caller.clientVersion, TASK_HAND_OVER_MIN_VERSION)) {
    return "This window's plugin is too old to hand a task over, so do it yourself as usual and ask your human to update the plugin and restart the window.";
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
 * Whether no pointer of the window's own row ever left its laptop: the window had it once, and said
 * that the push failed. Given again, by the hub or to a repeated call, an earlier one may be with the
 * session, and the hub never hears of a push that went.
 */
export const neverLeft = (row: HandOverRow): boolean =>
  row.passed_by === 'window' && row.ended === 'refused' && row.resent === 0;

/**
 * The row an earlier call of the window made for just this: the same session, and nothing newer to
 * hand over. The window calls again when an answer got lost, and must not be told no for that. A row
 * whose pointer never left is over: `refusal` says so, and that another session may be chosen.
 */
export function repeated(facts: HandOverFacts): HandOverRow | null {
  const { sessions, callerId, targetId, rows } = facts;
  if (!isWindow(sessions.find((s) => s.id === callerId))) return null;
  const last = rows.findLast((r) => r.passed_by === 'window');
  if (!last || last.session_id !== targetId || neverLeft(last)) return null;
  // On a level without tasks the window hears what it hears there for any task.
  if (last.task_id !== null && !facts.task) return null;
  const newest = newestOf(facts);
  return last.ended_at === null || !newest || newest.seq <= last.message_seq ? last : null;
}

/** Another open session of the agent holds the thread. */
export const heldElsewhere = ({ holder }: HandOverFacts, caller: RouteSession): string | null =>
  holder !== null && holder !== caller.id
    ? 'Another open session of your human holds this thread, so leave the answer to that session, or ask your human if it is gone.'
    : null;

/** The sessions the window chose for this message before, and whether that was its one choice. */
export function chosenBefore(rows: readonly HandOverRow[], message: Said) {
  const tries = rows.filter((r) => r.passed_by === 'window' && r.message_seq === message.seq);
  return { tries, used: !tries.every(neverLeft) };
}

/** A withdrawal names only the message, so it would drop the window's new pointer as well. */
export const beingWithdrawn = (rows: readonly HandOverRow[], message: Said): string | null =>
  rows.some((r) => r.withdraw === 1 && pointedTo(r) === message.seq)
    ? 'The last hand-over of this message is still being taken back, so try again in a moment.'
    : null;

/**
 * Why the window may not hand this over, as the sentence its model reads; null when it may. What the
 * caller can do least about comes first, so that nobody clears one hurdle only to meet a fixed one.
 * A repeat of a call that already made a row is recognised by `repeated`, before this is asked.
 */
export function refusal(facts: HandOverFacts): string | null {
  const { sessions, targetId, said, rows } = facts;
  const caller = sessions.find((s) => s.id === facts.callerId);
  if (!isWindow(caller)) return NOT_THE_WINDOW;
  const fixed = turnedOff(facts) ?? notAQuestion(facts);
  if (fixed) return fixed;
  if (rows.some((r) => r.ended_at === null)) {
    return 'This thread is already handed over and still waits for its answer, so post nothing there.';
  }
  const held = heldElsewhere(facts, caller);
  if (held) return held;
  const newest = toPass(said, rows);
  if (!newest) {
    return 'The hub finds no message here that can still be handed over, so answer anything that is still open yourself or ask your human.';
  }
  const { tries, used } = chosenBefore(rows, newest);
  if (used) {
    return 'You already chose a session for this message once, so now answer it yourself or ask your human.';
  }
  const now = notNow(facts, caller) ?? beingWithdrawn(rows, newest);
  if (now) return now;
  if (tries.some((r) => r.session_id === targetId)) {
    return `A pointer for this message could not be sent to that session, which is not tried again, so choose another from the list whose note plainly covers the question; without one, ${INSTEAD}`;
  }
  return badTarget(facts);
}

/** Why the session that is named can be handed nothing. */
export function badTarget({ sessions, targetId }: HandOverFacts): string | null {
  if (targetId === null) return null;
  const target = sessions.find((s) => s.id === targetId);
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
  /** The thread as this agent sees it, and this agent's rows there; both oldest first. */
  said: readonly Said[];
  rows: readonly HandOverRow[];
  /** What waits for delivery to this agent in the thread now, oldest first. */
  batch: readonly Said[];
  /**
   * Something in the batch is a decision of this agent's owner, by the mark it was stored with:
   * the agent may have another owner by now.
   */
  ownerWaiting: boolean;
  /** Anything external was posted after the newest row's message, or still waits, wherever. */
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
  const { said, rows, sessions, holder } = facts;
  const last = rows.at(-1);
  if (last?.ended !== 'answered' || last.ended_at === null || last.stopped) return null;
  if (facts.level === 'off' || facts.ownerWaiting || facts.externalSince) return null;
  if (notAQuestion(facts)) return null;
  if (!sessions.some((s) => s.id === last.session_id && isPrivate(s))) return null;
  // Its window holds the thread if anyone does.
  if (!sessions.some((s) => carries(s) && (holder === null || holder === s.id))) return null;

  // The session may have answered more since: it can read the thread again at any time.
  const upTo = answeredTo(said, rows);
  const open = facts.batch.filter((m) => canPass(m) && m.seq > upTo);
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

/** Whether a pointer can reach the session it was handed to. */
export const reachable = (row: HandOverRow, sessions: readonly RouteSession[]): boolean =>
  sessions.some((s) => s.id === row.session_id && isPrivate(s));

/** Whether the session can no longer answer for the window. A closed lid ends no work that was begun. */
export const gone = (row: HandOverRow, sessions: readonly RouteSession[]): boolean =>
  !sessions.some(
    (s) =>
      s.id === row.session_id && isPrivate(row.taken_at === null ? s : { ...s, liveness: 'live' }),
  );

/** Whether the team's level no longer allows what the row handed over. */
export const levelEnds = (row: HandOverRow, level: HandOverLevel): boolean =>
  !allows(level, row.task_id === null ? 'question' : 'task');

/**
 * How an open row ends when nobody wrote anything; null while it goes on. At exactly its due time it
 * ends. Of several, the closed thread wins, because then nobody is told; then the ending that says
 * most about why no answer came: the team's decision, the session, and last the clock.
 */
export function endOf(row: HandOverRow, facts: EndFacts): HandOverEnding | null {
  if (facts.thread.status === 'closed') return 'over';
  if (levelEnds(row, facts.level)) return 'level';
  if (gone(row, facts.sessions)) return 'gone';
  // Work can take hours.
  if (row.taken_at !== null) return null;
  return Date.parse(facts.now) >= Date.parse(row.due_at) ? 'returned' : null;
}

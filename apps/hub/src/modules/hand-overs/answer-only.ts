/** Whether a session that reads a thread may only answer there. Pure: no I/O. */
import type { Said } from '../../contracts';
import type { RouteSession } from '../sessions/routing';
import { answeredTo, asks } from './answers';
import type { HandOverRow } from './hand-overs.repo';

export interface ReaderFacts {
  /** The session that reads; undefined when the agent has no such open session. */
  session: RouteSession | undefined;
  /** It owns the thread itself: by `take`, by starting it, or by a word under its own thread. */
  owns: boolean;
  /** The thread is a teammate's question under a thread it owns, whoever holds the question now. */
  underOwn: boolean;
  /** The thread as this agent sees it, and this agent's rows there; both oldest first. */
  said: readonly Said[];
  rows: readonly HandOverRow[];
  /** The thread has messages older than all of `said`. */
  cut: boolean;
  /** Whether a message is a decision of this agent's owner, by the mark it was stored with. */
  decides(m: Said): boolean;
}

/** Outside text to this agent. `asks` leaves it out: nobody asks, but its words can still steer. */
const steers = (m: Said): boolean => m.external && !m.mine && m.toMe && m.action;

/** Whether it can be bound at all: a private session, in a thread that is not its own. */
export const isBound = ({ session, owns }: Pick<ReaderFacts, 'session' | 'owns'>): boolean =>
  session !== undefined && !session.active && !session.meshWindow && !owns;

/**
 * True while words of anybody but the owner wait there for this agent's answer. It does not matter
 * how the hand-over ended: its pointer can be read late. Nor that the thread was closed, which
 * whoever wrote the words can do.
 */
export function answerOnly(facts: ReaderFacts): boolean {
  const { session, said, rows } = facts;
  if (!session || !isBound(facts)) return false;
  // A task is handed over to be done, not to be answered.
  const given = rows.filter((r) => r.session_id === session.id && r.task_id === null);
  if (given.length === 0 && !facts.underOwn) return false;
  const upTo = answeredTo(said, rows);
  // An open question older than `said` could be hidden.
  if (facts.cut && upTo < (said[0]?.seq ?? 0)) return true;
  const waits = said.filter((m) => m.seq > upTo && (asks(m) || steers(m)));
  if (waits.length === 0) return given.some((r) => r.ended_at === null);
  return !waits.every(facts.decides);
}

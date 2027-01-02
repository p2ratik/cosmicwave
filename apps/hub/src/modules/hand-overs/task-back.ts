/** Whether a task goes on with the session its conversation came back as. Pure: no I/O. */
import type { HandOverLevel } from '@cosmicwave/common/hand-over';
import type { Said } from '../../contracts';
import { assignment } from './answers';
import type { HandOverRow } from './hand-overs.repo';
import { levelEnds } from './rules';
import { isOver, type TaskNow } from './task-messages';

export interface BackFacts {
  /** The newest of this agent's rows in the thread. */
  last: HandOverRow | null;
  /** Null when there is no such task. */
  task: TaskNow;
  /** The team's level. */
  level: HandOverLevel;
  /** The thread as this agent sees it, oldest first. */
  said: readonly Said[];
}

/**
 * For a task the session had taken on. Still open, its hand-over simply goes on. Ended because the
 * session closed, or was activated and did it as its own (`taken`) until it closed, only while nobody
 * else may have begun the work since: another session of the agent spoke, acted or took the thread
 * (`stopped`), or the task was given to this agent anew. Nor once outside text came: that would have
 * ended it, and never goes before a private session.
 */
export function goesOn(row: HandOverRow, { last, task, level, said }: BackFacts): boolean {
  if (row.ended_at === null) return true;
  if (row.ended !== 'gone' && row.ended !== 'taken') return false;
  if (row.stopped || last?.id !== row.id) return false;
  if (!task || isOver(row, task) || levelEnds(row, level)) return false;
  if ((assignment(said)?.seq ?? 0) > row.message_seq) return false;
  const since = Date.parse(row.created_at);
  return !said.some((m) => m.external && m.toMe && Date.parse(m.at) >= since);
}

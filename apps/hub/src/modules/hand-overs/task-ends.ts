/** How a task's open hand-over ends when nobody wrote anything. Pure: no I/O. */
import { MINUTE_MS } from '@cosmicwave/common';
import type { HandOverEnding } from '@cosmicwave/protocol';
import type { Said, TaskHandOverFacts } from '../../contracts';
import { cancelNotice } from './answers';
import type { HandOverRow } from './hand-overs.repo';
import { type EndFacts, endOf, gone, levelEnds } from './rules';

export interface TaskEndFacts extends EndFacts {
  /** Null when there is no such task. */
  task: Pick<TaskHandOverFacts, 'assignee' | 'terminal'> | null;
  /** The thread as this agent sees it, oldest first; needed only when the task is finished. */
  said: readonly Said[];
  returnMinutes: number;
}

/**
 * `endOf` for a task's row. It goes by the task, never by its thread: a workflow may leave that open at
 * the end, and anybody in it may close it while the work goes on.
 * While the task goes on and stays this agent's, the row does too, even where it can be accepted once
 * more: its session knows the work, and the window would start it over. A cancelled one waits for its
 * session to read the notice: nothing else tells it to stop.
 */
export function taskEndOf(row: HandOverRow, facts: TaskEndFacts): HandOverEnding | null {
  const { task, said, now, returnMinutes } = facts;
  if (task && task.assignee !== row.agent_id) return 'over';
  if (!task?.terminal) return endOf(row, { ...facts, thread: { status: 'open' } });
  const notice = cancelNotice(said);
  if (!notice || row.read_seq >= notice.seq) return 'over';
  if (gone(row, facts.sessions) || levelEnds(row, facts.level)) return 'over';
  return Date.parse(now) >= Date.parse(notice.at) + returnMinutes * MINUTE_MS ? 'over' : null;
}

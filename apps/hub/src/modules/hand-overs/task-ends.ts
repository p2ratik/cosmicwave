/** How a task's open hand-over ends when nobody wrote anything. Pure: no I/O. */
import { MINUTE_MS } from '@cosmicwave/common';
import type { HandOverEnding } from '@cosmicwave/protocol';
import type { Said, TaskHandOverFacts } from '../../contracts';
import type { HandOverRow } from './hand-overs.repo';
import { type EndFacts, endOf, gone, levelEnds } from './rules';
import { endNotice, isOver, pointedTo } from './task-messages';

export interface TaskEndFacts extends EndFacts {
  /** Null when there is no such task. */
  task: Pick<TaskHandOverFacts, 'assignee' | 'terminal'> | null;
  /** The thread as this agent sees it, oldest first; needed only when the task is over (`isOver`). */
  said: readonly Said[];
  returnMinutes: number;
}

/**
 * `endOf` for a task's row. It goes by the task, never by its thread: a workflow may leave that open at
 * the end, and anybody in it may close it while the work goes on.
 * While the task goes on and stays this agent's, the row does too, even where it can be accepted once
 * more: its session knows the work, and the window would start it over. One that somebody else ended or
 * gave away waits for its session to read that: nothing else tells it to stop. So the time of one that was
 * taken on counts from the pointer that reached the line, however long that could not go.
 * One that left and comes back to a session with another task by then (`stopped`) is the window's.
 */
export function taskEndOf(row: HandOverRow, facts: TaskEndFacts): HandOverEnding | null {
  const { task, said, now, returnMinutes } = facts;
  if (!isOver(row, task)) {
    if (row.stopped) return 'over';
    return endOf(row, { ...facts, thread: { status: 'open' } });
  }
  const notice = endNotice(row, said, task);
  if (!notice || row.read_seq >= notice.seq) return 'over';
  if (gone(row, facts.sessions) || levelEnds(row, facts.level)) return 'over';
  const told = pointedTo(row) >= notice.seq ? row.pointer_at : null;
  const since = row.taken_at === null ? notice.at : told;
  if (since === null) return null;
  return Date.parse(now) >= Date.parse(since) + returnMinutes * MINUTE_MS ? 'over' : null;
}

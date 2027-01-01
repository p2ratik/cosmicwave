/** Why a session may not act on a task that was handed over. Pure: no I/O. */
import { allows, type HandOverLevel } from '@cosmicwave/common/hand-over';
import type { TaskHandOverFacts } from '../../contracts';
import { taskKey } from '../../core/ids';
import type { RouteSession } from '../sessions/routing';
import type { HandOverRow } from './hand-overs.repo';

export interface ActFacts {
  agentId: string;
  /** The session of that agent that acts. */
  session: Pick<RouteSession, 'id' | 'active' | 'meshWindow'>;
  /** It owns the task's thread itself: by `take`. */
  owns: boolean;
  task: Pick<TaskHandOverFacts, 'assignee' | 'terminal'>;
  /** This agent's newest hand-over of the task. */
  last: HandOverRow | undefined;
  /** The team's level. */
  level: HandOverLevel;
}

/**
 * One session of the agent at a time does a task that was handed over: to everybody else they are one
 * agent, and two would do the same work. The sentence its model reads, or null when it may act.
 */
export function mayAct(facts: ActFacts): string | null {
  const { agentId, session, owns, task, last, level } = facts;
  if (!last || last.task_id === null || !allows(level, 'task')) return null;
  // Its workflow refuses this by itself, and neither sentence here would be true.
  if (task.terminal || (task.assignee !== null && task.assignee !== agentId)) return null;
  const key = taskKey(last.task_id);
  const isPrivate = !session.active && !session.meshWindow;
  if (last.ended_at !== null) {
    return !isPrivate || owns
      ? null
      : `This task went back to your mesh window. Say in its thread what you did; /cmw:take ${key} brings it back.`;
  }
  // Until the session takes it on, the window may still do it itself; another private one may not.
  if (session.id === last.session_id || (last.taken_at === null && !isPrivate)) return null;
  return `Your session ${last.session_id} is doing this task. /cmw:take ${key} moves it.`;
}

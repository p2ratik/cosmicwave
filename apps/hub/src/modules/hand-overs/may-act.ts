/** Why a session may not act on a task that was handed over. Pure: no I/O. */
import { allows, type HandOverLevel } from '@cosmicwave/common/hand-over';
import type { Said, TaskHandOverFacts } from '../../contracts';
import { taskKey } from '../../core/ids';
import type { RouteSession } from '../sessions/routing';
import type { HandOverRow } from './hand-overs.repo';
import { neverLeft } from './rules';

export interface ActFacts {
  agentId: string;
  /** The session of that agent that acts. */
  session: Pick<RouteSession, 'id' | 'active' | 'meshWindow'>;
  /** It owns the task's thread itself: by `take`. */
  owns: boolean;
  task: Pick<TaskHandOverFacts, 'assignee' | 'terminal'>;
  /** This agent's hand-overs of the task, and the task's thread as this agent sees it. */
  rows: readonly HandOverRow[];
  said: readonly Said[];
  /** The team's level. */
  level: HandOverLevel;
}

/**
 * The session had the task and has it no more. Not when its pointer never left the window, nor when this
 * agent claimed the task from the board since: that is a new start. The hub does not keep which of the
 * agent's sessions claimed it, and in doubt nobody is refused.
 */
function hadIt({ session, rows, said }: ActFacts): boolean {
  const own = rows.filter((r) => r.session_id === session.id && !neverLeft(r));
  if (own.some((r) => r.ended_at === null)) return false;
  const claim = said.findLast(
    (m) => m.mine && m.messageKind === 'task' && m.taskAction === 'claim',
  );
  const since = claim ? Date.parse(claim.at) : 0;
  return own.some((r) => r.ended_at !== null && Date.parse(r.ended_at) > since);
}

/**
 * The sentence its model reads, or null when it may act. To everybody else the agent's sessions are one,
 * and two would do the same work. So nobody joins the session that took the task on, and a private one
 * that lost it does not go on. Everything else is as for a task that was never handed over.
 */
export function mayAct(facts: ActFacts): string | null {
  const { agentId, session, owns, task, rows, level } = facts;
  // Finished, on the board or somebody else's: its workflow decides, and neither sentence would be true.
  if (task.terminal || task.assignee !== agentId || !allows(level, 'task')) return null;
  const taken = rows.find((r) => r.ended_at === null && r.taken_at !== null);
  const taskId = rows.at(-1)?.task_id ?? null;
  if (taskId === null) return null;
  if (taken && taken.session_id !== session.id) {
    return `Your session ${taken.session_id} is doing this task. /cmw:take ${taskKey(taskId)} moves it.`;
  }
  if (session.active || session.meshWindow || owns || !hadIt(facts)) return null;
  return `This task is no longer with this session. Say in its thread what you did; /cmw:take ${taskKey(taskId)} brings it back.`;
}

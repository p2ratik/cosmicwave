/** Why the mesh window may not offer a task to a private session of the same agent. Pure: no I/O. */
import { isAtLeast, TASK_HAND_OVER_MIN_VERSION } from '@cosmicwave/common/version';
import { assignment } from './answers';
import {
  badTarget,
  beingWithdrawn,
  chosenBefore,
  type HandOverFacts,
  heldElsewhere,
  isWindow,
  NOT_THE_WINDOW,
  notNow,
  refusal,
  type TaskToOffer,
} from './rules';

const MYSELF = 'do it yourself as usual';
const ANOTHER = `so choose another from the list whose note plainly covers the task; without one, ${MYSELF}.`;

/** What no choice of a session changes. */
function notThisOne(task: TaskToOffer, { agentId, thread, said }: HandOverFacts): string | null {
  if (task.terminal) return 'This task is finished, so there is nothing left to hand over.';
  if (thread.status === 'closed') {
    return `This task's thread is closed, so it is not handed over: ${MYSELF}.`;
  }
  if (task.assignee !== agentId) {
    if (said.some((m) => m.toMe && m.taskAction === 'review_requested')) {
      return 'This task only asked you to review it, and a review is not handed over: do it yourself as usual.';
    }
    return task.assignee === null
      ? 'This task is assigned to nobody, so it is not yours to hand over: claim it if it fits you, or leave it on the board.'
      : 'This task is assigned to somebody else, so it is not yours to hand over: leave it to them.';
  }
  if (task.trust === 'external') {
    return `This task came from outside the team, so it is not handed over: ${MYSELF}.`;
  }
  if (task.createdBy === agentId) {
    return `You made this task, so it is not handed over: ${MYSELF}.`;
  }
  if (!task.byTeam) {
    return `A rule or the hub made this task, not a teammate, so it is not handed over: ${MYSELF}.`;
  }
  if (!task.mayAccept) {
    return 'This task was accepted already, or its workflow has no accept in this state, so it is not handed over: go on with it yourself as usual.';
  }
  return task.waiting
    ? 'This task still waits for other tasks, so it is not handed over yet: wait until the hub says that they are done, then you may ask again.'
    : null;
}

/** What only a task asks of the session that is named. */
function cannotTake({ sessions, targetId }: HandOverFacts, { busy }: TaskToOffer): string | null {
  const target = sessions.find((s) => s.id === targetId);
  if (!target) return null;
  if (busy.includes(target.id)) return `That session has a task already, ${ANOTHER}`;
  return isAtLeast(target.clientVersion, TASK_HAND_OVER_MIN_VERSION)
    ? null
    : `That session's plugin is too old to be handed a task, ${ANOTHER}`;
}

/**
 * Why the window may not hand this over, as the sentence its model reads; null when it may. Whatever
 * is no task that the level allows is judged as a question. A task that is not offered stays with
 * the window, which does it itself.
 */
export function offerable(facts: HandOverFacts): string | null {
  const { task, sessions, rows, targetId } = facts;
  if (!task) return refusal(facts);
  const caller = sessions.find((s) => s.id === facts.callerId);
  if (!isWindow(caller)) return NOT_THE_WINDOW;
  // First: the session may have accepted it, and the window would go on with the same work.
  if (rows.some((r) => r.ended_at === null)) {
    return 'This task is already handed over, so leave it to that session and post nothing there.';
  }
  const fixed = notThisOne(task, facts);
  if (fixed) return fixed;
  const newest = assignment(facts.said);
  if (!newest) {
    return `The hub finds no message that assigned this task to you, so it is not handed over: ${MYSELF}.`;
  }
  const held = heldElsewhere(facts, caller);
  if (held) return held;
  const { tries, used } = chosenBefore(rows, newest);
  if (used) return `You already chose a session for this task once, so now ${MYSELF}.`;
  const now = notNow(facts, caller) ?? beingWithdrawn(rows, newest);
  if (now) return now;
  if (tries.some((r) => r.session_id === targetId)) {
    return `A pointer for this task could not be sent to that session, which is not tried again, ${ANOTHER}`;
  }
  return badTarget(facts) ?? cannotTake(facts, task);
}

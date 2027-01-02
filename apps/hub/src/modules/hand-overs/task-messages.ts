/** What a session that took a task on is told of it, and what the agent has read of it. Pure: no I/O. */
import { MINUTE_MS } from '@cosmicwave/common';
import type { MeshMessage } from '@cosmicwave/protocol';
import type { Said, TaskHandOverFacts } from '../../contracts';
import { ASSIGNING_ACTIONS } from '../tasks/workflow/conventions';
import { cancelNotice } from './answers';
import type { HandOverRow } from './hand-overs.repo';
import { isOutside, overtakes } from './waiting';

/** The task's part of the facts; null when there is no such task. */
export type TaskNow = Pick<TaskHandOverFacts, 'assignee' | 'terminal'> | null;

/** The newest message whose pointer the window was given: at first the one it was handed over for. */
export const pointedTo = (row: Pick<HandOverRow, 'pointer_seq' | 'message_seq'>): number =>
  row.pointer_seq ?? row.message_seq;

/** Whether the task is finished, or is not this agent's any more. */
export const isOver = (row: HandOverRow, task: TaskNow): boolean =>
  task !== null && (task.terminal || task.assignee !== row.agent_id);

/**
 * What told this agent that the task is over for it; none when it ended the task itself. Somebody
 * else's work on it goes on in the thread, so there it is the line that took the task away. A session
 * that was only offered the task waits for nothing but the hub's notice that it was cancelled.
 */
export function endNotice(row: HandOverRow, said: readonly Said[], task: TaskNow) {
  if (!task || !isOver(row, task)) return undefined;
  const moved = task.assignee !== row.agent_id;
  if (row.taken_at === null) return moved ? undefined : cancelNotice(said);
  const told = (m: Said) => m.toMe && !m.mine && m.messageKind === 'task';
  if (moved) {
    return said.findLast(
      (m) =>
        told(m) && m.action && m.seq > row.message_seq && ASSIGNING_ACTIONS.has(m.taskAction ?? ''),
    );
  }
  const last = said.findLast((m) => m.messageKind === 'task');
  return said.findLast((m) => told(m) && m.taskAction === last?.taskAction);
}

export interface PointerFacts {
  /** The thread as this agent sees it, oldest first. */
  said: readonly Said[];
  /** What waits for this agent there, however far back. */
  unread: readonly Pick<MeshMessage, 'id' | 'trust' | 'refs'>[];
  task: TaskNow;
  now: string;
  returnMinutes: number;
}

/**
 * The message the next pointer names, for a task that was taken on; null when none goes now. Only what
 * asks something of the session starts a turn there, and the line that says the task is over: nothing
 * else tells it to stop. `drop`: the window must first drop the last pointer, or two could be on their
 * way, and its plugin takes a repeat for one it has passed on already. Without an answer to the last
 * one that is just what is wanted. A newer word of the owner's ("stop") does not wait for the last to be
 * read; once, because the pointer that goes then reaches it.
 */
export function nextPointer(
  row: HandOverRow,
  { said, unread, task, now, returnMinutes }: PointerFacts,
): { message: Said; drop: boolean } | null {
  if (unread.some(isOutside)) return null;
  // Who took the task on knows what it was handed.
  const read = Math.max(row.read_seq, row.message_seq);
  const waits = new Set(unread.map((m) => m.id));
  const over = endNotice(row, said, task);
  const message = said.findLast(
    (m) => waits.has(m.id) && m.seq > read && (m.action || m.seq === over?.seq),
  );
  if (!message) return null;
  const last = pointedTo(row);
  if (row.pointer_at === null) return { message, drop: last !== message.seq };
  const due = Date.parse(now) >= Date.parse(row.pointer_at) + returnMinutes * MINUTE_MS;
  // Once it was pointed to the end of its task, that time ends the row instead (`taskEndOf`).
  const again = due && !(over && last >= over.seq);
  const owners = new Set(
    unread.filter((m) => overtakes(m, row.agent_id) === 'owner').map((m) => m.id),
  );
  const replaces = said.some((m) => m.action && m.seq > last && owners.has(m.id));
  return last <= read || replaces || again ? { message, drop: true } : null;
}

/**
 * The last of the hub's lines about a task that is over which nobody needs any more ("all dependencies are
 * done"): all that wait, up to its last word (`notice`) or to anything else. What a person or an agent
 * wrote is never among them, nor is a review.
 */
export function outOfDate<M extends Pick<MeshMessage, 'id' | 'kind' | 'trust' | 'from'>>(
  unread: readonly M[],
  notice: string | null,
): M | undefined {
  const stays = (m: M) =>
    m.id === notice || isOutside(m) || m.kind !== 'task' || m.from.kind !== 'service';
  const end = unread.findIndex(stays);
  return end < 0 ? unread.at(-1) : unread[end - 1];
}

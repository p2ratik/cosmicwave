/** What the hub knows when a window asks to hand a thread over. */
import { allows, type HandOverLevel } from '@cosmicwave/common/hand-over';
import type { HubContext } from '../../context';
import type { ThreadRecord } from '../../contracts';
import type { HandOversRepo } from './hand-overs.repo';
import type { PointersDeps } from './pointers';
import type { HandOverFacts, TaskToOffer } from './rules';
import { isOver } from './task-messages';

/** What `session.hand_over` asks, with the ids the router verified. */
export interface HandOverCall {
  agentId: string;
  /** The calling session. */
  callerId: string;
  threadId: number;
  /** The session it names, if any. */
  targetId: string | null;
  atMost: HandOverLevel | undefined;
}

/** Null unless the thread is a task's and both the team's level and the laptop allow tasks. */
function taskToOffer(
  { loaded, index }: HubContext,
  { taskFacts, messaging }: PointersDeps,
  { agentId, atMost }: HandOverCall,
  { taskId }: ThreadRecord,
  repo: HandOversRepo,
): TaskToOffer | null {
  const levels = [loaded.config.handOver.level, atMost ?? 'work'] as const;
  if (taskId === null || !levels.every((level) => allows(level, 'task'))) return null;
  const facts = taskFacts(taskId);
  if (!facts) return null;
  // The row of a task that is over stays open until its session has read that; it has nothing to do there.
  const busy = repo
    .openTasks(agentId)
    .filter((r) => r.task_id !== null && !isOver(r, taskFacts(r.task_id)))
    .map((r) => r.session_id);
  // The config doesn't know the hub itself.
  const byHub = facts.createdBy === messaging.hubId;
  return { ...facts, maker: byHub ? 'service' : index.kindOf(facts.createdBy), busy };
}

export function handOverFacts(
  ctx: HubContext,
  deps: PointersDeps,
  repo: HandOversRepo,
  call: HandOverCall,
): HandOverFacts {
  const { messaging, sessions, control } = deps;
  const { agentId, threadId } = call;
  const thread = messaging.thread(threadId);
  return {
    ...call,
    thread,
    opening: messaging.opening(threadId),
    sessions: sessions.openSessions(agentId),
    holder: sessions.effectiveOwner(threadId, agentId),
    level: ctx.loaded.config.handOver.level,
    paused: control.isPaused(),
    said: messaging.said(threadId, agentId),
    rows: repo.of(agentId, threadId),
    task: taskToOffer(ctx, deps, call, thread, repo),
  };
}

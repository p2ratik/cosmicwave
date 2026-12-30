/** What the hub knows when a window asks to hand a thread over. */
import type { HandOverLevel } from '@cosmicwave/common/hand-over';
import type { HubContext } from '../../context';
import type { HandOverRow } from './hand-overs.repo';
import type { PointersDeps } from './pointers';
import type { HandOverFacts } from './rules';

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

export function handOverFacts(
  { loaded }: HubContext,
  { messaging, sessions, control }: PointersDeps,
  call: HandOverCall,
  rows: readonly HandOverRow[],
): HandOverFacts {
  const { agentId, threadId } = call;
  return {
    ...call,
    thread: messaging.thread(threadId),
    opening: messaging.opening(threadId),
    sessions: sessions.openSessions(agentId),
    holder: sessions.effectiveOwner(threadId, agentId),
    level: loaded.config.handOver.level,
    paused: control.isPaused(),
    said: messaging.said(threadId, agentId),
    rows,
  };
}

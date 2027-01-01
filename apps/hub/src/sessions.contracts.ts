/** The sessions module's contract (re-exported from `contracts.ts`). */
import type { HandOverLevel } from '@cosmicwave/common/hand-over';
import type {
  DeliveryMode,
  MeshMessage,
  ReleasedMarker,
  RpcMethodName,
  SessionDelivery,
  SessionSummary,
  SessionView,
} from '@cosmicwave/protocol';
import type { CallContext } from './contracts';
import type { RelayTarget } from './modules/sessions/relay';
import type { Route, RouteSession } from './modules/sessions/routing';

export interface SessionRecord {
  id: string;
  agentId: string;
  active: boolean;
  liveness: 'live' | 'away' | 'closed';
  delivery: DeliveryMode;
  description: string | null;
  repo: string | null;
  branch: string | null;
  createdAt: string;
  activatedAt: string | null;
  lastSeen: string;
}

/** The session that owns an agent's side of a thread (owners are never closed). */
export interface ThreadOwner {
  sessionId: string;
  /** False for a private session. */
  active: boolean;
  liveness: 'live' | 'away';
  /**
   * An inactive session holds it only through its parent, as a teammate's question (decision 2):
   * its read leaves the question unread; its reply claims the thread and marks it read. Also true
   * for a thread handed to a session that does not own it, whose read leaves it unread too.
   */
  question: boolean;
  /** The session holds the thread because it was handed to it. */
  handedOver?: boolean;
}

/** What `session.hello` hands `open`. */
export interface OpenInput {
  clientVersion: string;
  repo?: string;
  branch?: string;
  previousSessionId?: string;
  /** Set at insert only: a process keeps its marker. */
  meshWindow?: boolean;
  /** Claude Code's conversation id; the first one a session reports resumes that conversation. */
  claudeSessionId?: string;
}

/** One Claude Code session per plugin process; each thread is owned per agent by one session. */
export interface SessionsService {
  open(agentId: string, input: OpenInput): { session: SessionRecord; reclaimed: number[] };
  /** True if the agent has this session at any liveness (closed included); ids are per agent. */
  owns(agentId: string, sessionId: string): boolean;
  /** The agent's non-closed session, else not_found "Unknown or closed session <id>; reconnect". */
  verify(agentId: string, sessionId: string): SessionRecord;
  /**
   * `pull`: active, but never delivered to; it reads with `inbox` (ADR 0008). Default push.
   * `tookOver`: the threads a mesh window took from the agent's away windows (thread keys).
   */
  activate(
    agentId: string,
    sessionId: string,
    description: string,
    delivery?: DeliveryMode,
  ): SessionRecord & { tookOver: string[] };
  /** A clean stop: releases everything the session owns at once (spec §3). */
  deactivate(agentId: string, sessionId: string): SessionRecord;
  describe(agentId: string, sessionId: string, description: string): SessionRecord;
  /** session.bye: releases ownership and records it for a reconnect to reclaim. */
  close(agentId: string, sessionId: string): void;
  /** Heartbeat: an away session comes back live, ownership intact; closed or foreign is unknown. */
  touch(
    agentId: string,
    sessionId: string,
    git?: { repo?: string; branch?: string },
  ): 'ok' | 'unknown';
  /** Marks the session away now (its delivery could not reach it). */
  unreachable(sessionId: string): void;
  /** Where a message for this agent goes now, by the routing rules. DB reads only. */
  route(agentId: string, message: MeshMessage): Route;
  /** For a waiting reply to an inactive private session: the mesh window to point. DB reads only. */
  relay(agentId: string, message: SessionDelivery): RelayTarget | null;
  /** After the session acked the message: a claiming route makes it own the thread. DB only. */
  delivered(agentId: string, sessionId: string, message: MeshMessage, route: Route): void;
  /**
   * A 0.6.0 mesh window's read of a thread whose private asker closed: the marker its push would
   * carry, and that push's orphan bookkeeping for the action items the read `handed` over.
   * Null for any other read.
   */
  readReleased(
    agentId: string,
    sessionId: string,
    threadId: number,
    handed: MeshMessage[],
  ): ReleasedMarker | null;
  /** The agent dealt with what a closed private asker left in the thread: its owner is not pinged. */
  decided(agentId: string, threadId: number): void;
  /** Tick: silent live sessions go away; away ones past the grace period close and release. */
  expire(now: Date): { away: number; closed: number };
  /** `atMost`: the most the session's laptop allows to be handed over, when it says. */
  take(
    agentId: string,
    sessionId: string,
    threadId: number,
    atMost?: HandOverLevel,
  ): { previous: string | null };
  /** The session's hand-over of a task ended, and with it its hold on the thread, if it took that. */
  letGo(agentId: string, sessionId: string, threadId: number): void;
  /** After a successful RPC: the calling session owns what it acted on, unless another does. */
  recordClaims(call: CallContext, method: RpcMethodName, params: unknown, result: unknown): void;
  view(sessionId: string): SessionView;
  activeSessions(agentId: string): SessionSummary[];
  /** The agent's non-closed sessions as routing sees them, private ones included. */
  openSessions(agentId: string): RouteSession[];
  hasLiveSession(agentId: string): boolean;
  /** Whether any session of the agent is active, live and push, so routing could deliver now. */
  hasReadySession(agentId: string): boolean;
  /** How work reaches the agent now: an active, live push session, else a pull one, else null. */
  reach(agentId: string): DeliveryMode | null;
  ownerOf(threadId: number, agentId: string): string | null;
  /**
   * The session routing treats as owning the thread's work: the one it is handed to, its owner, its
   * parent's, then its task's.
   */
  effectiveOwner(threadId: number, agentId: string): string | null;
  /** `effectiveOwner`, and whether that session holds the thread by a hand-over. */
  holder(threadId: number, agentId: string): { sessionId: string; handedOver: boolean } | null;
}

/**
 * Contracts between hub modules. Modules depend on these interfaces, never on
 * each other's internals or tables. Internal ids are integers; protocol ids
 * (`thr-12`, `task-42`, `plan-7`) are produced only at the edges.
 */
import type { HandOverLevel } from '@cosmicwave/common/hand-over';
import type {
  DeliveryMode,
  HubEvent,
  IngestEvent,
  MemberRecord,
  ParticipantKind,
  PeerInfo,
  Plan,
  PresenceStatus,
  RpcMethodName,
  RpcParams,
  RpcResult,
  SessionSummary,
  TaskDetail,
  Trust,
} from '@cosmicwave/protocol';

/** Hand-overs, messaging, sessions and the outbox have their own files, to keep this one small. */
export type { Below, HandOvers, ReadHandOvers } from './hand-overs.contracts';
export type {
  CreateThreadInput,
  MessagingService,
  PostInput,
  PostResult,
  Said,
  ThreadRecord,
} from './messaging.contracts';
export type { Outbox } from './outbox.contracts';
export type { OpenInput, SessionRecord, SessionsService, ThreadOwner } from './sessions.contracts';

/** Who is acting. For bridge calls with `actAs`, this is the human, not the bridge. */
export interface Actor {
  id: string;
  kind: ParticipantKind;
  roles: string[];
  /** Set when a trusted service relays on behalf of a human. */
  viaService?: string;
}

// ---------------------------------------------------------------- RPC

export interface CallContext {
  actor: Actor;
  /** The authenticated NATS identity (the bridge, for relayed human calls). */
  caller: Actor;
  method: RpcMethodName;
  /** The calling agent's session, verified by the router; null otherwise. */
  session: string | null;
  /** Advisory notes returned with the result (handlers and claims append). */
  notes: string[];
}

export type RpcHandler<M extends RpcMethodName> = (
  params: RpcParams<M>,
  call: CallContext,
) => RpcResult<M> | Promise<RpcResult<M>>;

export type RpcHandlerMap = { [M in RpcMethodName]: RpcHandler<M> };

// ---------------------------------------------------------------- lifecycle

export interface TickJob {
  name: string;
  run(now: Date): void | Promise<void>;
}

/** The hub's own behaviour events, written to the event store. No-op when observability is off; never throws. */
export interface EventSink {
  /** Queues the event; the queue is written in one transaction once the current task yields. */
  record(agent: string, event: HubEvent): void;
  /** Writes what is queued now (on stop, and for tests that read the table at once). Never throws. */
  flush(): void;
}

/** What every module factory returns. `app.ts` wires them together. */
export interface HubModule<S> {
  service: S;
  handlers: Partial<RpcHandlerMap>;
  ticks?: TickJob[];
  start?(): Promise<void>;
  stop?(): Promise<void>;
}

// ---------------------------------------------------------------- control

export interface KeptLevel {
  level: HandOverLevel;
  /** The id of the message that told the agents of this level; null when none did. */
  notice: string | null;
}

export interface ControlService {
  isPaused(): boolean;
  pausedReason(): string | null;
  pause(by: string, reason: string | null): void;
  /** Returns how many held deliveries were released. */
  resume(by: string): number;
  /** The hand-over level the hub last ran with; null when none was kept. */
  handOverLevel(): KeptLevel | null;
  setHandOverLevel(kept: KeptLevel): void;
  setRef(system: string, entityType: string, entityId: string, ref: string): void;
  getRef(system: string, entityType: string, entityId: string): string | null;
  findRef(system: string, ref: string): { entityType: string; entityId: string } | null;
}

// ---------------------------------------------------------------- presence

export interface PresenceService {
  /** Re-reads participants from `ctx.index` (after members join or leave). */
  syncFromConfig(): void;
  /** Mark online and refresh last-seen (heartbeats and every RPC call). */
  touch(participantId: string, info?: { repo?: string; branch?: string }): void;
  setDeclared(participantId: string, status: 'online' | 'busy' | 'away', note: string | null): void;
  markOffline(participantId: string): void;
  /** Heartbeating; an agent also needs an active, live session (work reaches it only there). */
  isOnline(participantId: string): boolean;
  /**
   * Online, and work reaches it at once: an agent needs an active, live push session (a pull-only
   * one reads on its next prompt). Routing prefers these among online agents, never requires it.
   */
  reachesInstantly(participantId: string): boolean;
  status(participantId: string): PresenceStatus;
  peer(participantId: string): PeerInfo;
  peers(kind?: ParticipantKind | 'all'): PeerInfo[];
  lastAssignedAt(participantId: string): string | null;
  markAssigned(participantId: string, at: Date): void;
  /** Wired by app.ts once the task module exists (avoids a module cycle). */
  setLoadReader(reader: () => Map<string, number>): void;
  /** Wired once the sessions module exists: an agent's active sessions for `PeerInfo`. */
  setSessionReader(reader: (agentId: string) => SessionSummary[]): void;
  /** Wired once the sessions module exists: how work reaches an agent now (`reach`). */
  setReadyReader(reader: (agentId: string) => DeliveryMode | null): void;
}

// ---------------------------------------------------------------- leases

export interface LeaseService {
  releaseForTask(taskId: number): number;
  releaseAll(holder: string): number;
}

// ---------------------------------------------------------------- tasks

export interface TaskCreateInput {
  title: string;
  description: string;
  repo?: string | undefined;
  area?: string | undefined;
  assignee?: string | undefined;
  priority: 'low' | 'normal' | 'high' | 'urgent';
  labels: string[];
  doneWhen?: string | undefined;
  /** Internal task ids. */
  dependsOn: number[];
  baseBranch?: string | undefined;
  /** The PR's branch (`review.request`). */
  branch?: string | undefined;
  workflow?: string | undefined;
  parentThreadId?: number | undefined;
  planId?: number | undefined;
  prUrl?: string | undefined;
  /** Explicit reviewers (review workflow). */
  reviewers?: string[] | undefined;
  trust?: Trust;
}

export interface TaskActInput {
  note?: string | undefined;
  prUrl?: string | undefined;
  branch?: string | undefined;
  to?: string | undefined;
}

/** What handing a task to a session of its assignee depends on. */
export interface TaskHandOverFacts {
  assignee: string | null;
  createdBy: string;
  trust: Trust;
  /** Its assignee may `accept` it in the state it is in. */
  mayAccept: boolean;
  /** Tasks it depends on are not done. */
  waiting: boolean;
  /** It is finished. */
  terminal: boolean;
}

export interface TaskService {
  create(input: TaskCreateInput, actor: Actor): TaskDetail;
  act(taskId: number, action: string, input: TaskActInput, actor: Actor): TaskDetail;
  get(taskId: number, actor: Actor): TaskDetail;
  /** Load per agent: number of non-terminal tasks assigned to it. */
  activeLoad(): Map<string, number>;
  openCount(): number;
  locate(taskId: number): { threadId: number; repo: string | null } | null;
  /** Null when there is no such task. */
  handOverFacts(taskId: number): TaskHandOverFacts | null;
}

// ---------------------------------------------------------------- planning

export interface PlanningService {
  get(planId: number): Plan;
  activeCount(): number;
  threadOf(planId: number): number | null;
}

// ---------------------------------------------------------------- enrollment

/** What the auth callout passes on from a connecting laptop's invite code and key. */
export interface RedeemInput {
  inviteId: string;
  secret: string;
  /** The public nkey the laptop proved it holds (the callout verifies the signature). */
  nkey: string;
}

export interface EnrollmentService {
  /**
   * Single use: marks the invite used, adds the member and emits `member.joined`.
   * Any problem is refused as `unauthenticated` with no detail.
   */
  redeem(input: RedeemInput): Promise<MemberRecord>;
  /** Every member, active and revoked. */
  list(): MemberRecord[];
}

// ---------------------------------------------------------------- ingest

export interface IngestService {
  /** Stores (dedup by id), evaluates rules, runs actions. */
  accept(source: string, event: IngestEvent): Promise<{ id: string; duplicate: boolean }>;
}

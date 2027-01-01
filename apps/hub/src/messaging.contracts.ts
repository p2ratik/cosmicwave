/** The messaging module's contract (re-exported from `contracts.ts`). */
import type {
  DeliveryClass,
  MeshMessage,
  MessageKind,
  MessageRefs,
  ParticipantKind,
  ReplyStatus,
  SessionDelivery,
  ThreadKind,
  ThreadSummary,
  Trust,
} from '@cosmicwave/protocol';
import type { ReadHandOvers } from './hand-overs.contracts';
import type { SessionsService, ThreadOwner } from './sessions.contracts';

export interface ThreadRecord {
  id: number;
  kind: ThreadKind;
  subject: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  depth: number;
  parentId: number | null;
  taskId: number | null;
  planId: number | null;
  status: 'open' | 'closed';
  messageCount: number;
}

export interface CreateThreadInput {
  kind: ThreadKind;
  subject: string;
  createdBy: string;
  participants: string[];
  parentThreadId?: number | null;
  taskId?: number | null;
  planId?: number | null;
}

export interface PostInput {
  threadId: number;
  /** Participant id, or the hub's own service id for system notices. */
  senderId: string;
  kind: MessageKind;
  body: string;
  status?: ReplyStatus | null;
  trust?: Trust;
  refs?: MessageRefs;
  /**
   * Recipients. Omitted: every thread participant except the sender.
   * An explicit empty array stores the message (history, feed) but delivers to nobody.
   */
  to?: string[];
  /** Whether explicit recipients join the thread (default true). Board announcements pass false. */
  addToThread?: boolean;
  /** Hub-generated messages skip rate limits and dedup. */
  system?: boolean;
  /** One class for every recipient, or a function picking each one's; default `action`. */
  deliveryClass?: DeliveryClass | ((recipientId: string) => DeliveryClass);
}

export interface PostResult {
  message: MeshMessage;
  deliveredTo: string[];
  held: boolean;
}

/** One message of a thread as one agent sees it: whose word it is and what it asks, not its text. */
export interface Said {
  seq: number;
  id: string;
  at: string;
  from: string;
  kind: ParticipantKind;
  /** This agent wrote it. */
  mine: boolean;
  /** It was delivered to this agent; a broadcast is, to every agent it was expanded to. */
  toMe: boolean;
  /** Its class for this agent is action, not status. */
  action: boolean;
  external: boolean;
  messageKind: MessageKind;
  /** A reply's status; null for every other kind. */
  status: ReplyStatus | null;
  /** What a notice about a task says (`assign`, `review_requested`…), by its refs; else null. */
  taskAction: string | null;
}

export interface MessagingService {
  /** The hub's own sender id for system messages. */
  readonly hubId: string;
  createThread(input: CreateThreadInput): ThreadRecord;
  /** Stores, redacts, enforces limits, enqueues deliveries and the feed event. Sync (DB only). */
  post(input: PostInput): PostResult;
  addParticipants(threadId: number, participantIds: string[]): void;
  participants(threadId: number): string[];
  closeThread(threadId: number, by: string): ThreadSummary;
  thread(threadId: number): ThreadRecord;
  /** The thread's first message, null while it has none. */
  opening(threadId: number): MeshMessage | null;
  /** The message at this place (`Said.seq`), however old; null when there is none. */
  messageAt(seq: number): MeshMessage | null;
  /** The thread's newest 200 messages as `agentId` sees them, oldest first. */
  said(threadId: number, agentId: string): Said[];
  summary(threadId: number): ThreadSummary;
  linkThread(threadId: number, link: { taskId?: number; planId?: number }): void;
  /** Threads with unread messages for this participant. */
  unreadThreadCount(participantId: string): number;
  /** Advances the participant's read cursor past each message (unknown ids are skipped). */
  markRead(participantId: string, messageIds: string[]): void;
  /**
   * Out of date: whoever has not got the message yet no longer does. It stays in its thread. Returns
   * those participants.
   */
  retire(messageId: string): string[];
  /** Whether the participant's read cursor is at or past the message (seen through inbox or thread). */
  isRead(participantId: string, messageId: string): boolean;
  /** Client-driven: marks read only the messages addressed to the agent; other ids are ignored. */
  markSeen(agentId: string, messageIds: string[]): void;
  /** What the agent was sent in the thread and has not read, oldest first, however far back. */
  unread(threadId: number, agentId: string): MeshMessage[];
  unreadStatusBefore(agentId: string, messageId: string, limit: number): SessionDelivery[];
  /** The class the message was stored with for this participant (`action` unless status). */
  classFor(messageId: string, participantId: string): DeliveryClass;
  /** Wired once the sessions module exists: the thread's effective owner session, or null. */
  setOwnerReader(reader: (threadId: number, agentId: string) => ThreadOwner | null): void;
  /** Wired likewise: what a session's inbox or thread read shows of a closed asker's thread. */
  setReleasedReader(reader: SessionsService['readReleased']): void;
  /** Wired likewise: what a session's reads tell the hand-overs, and ask them. */
  setHandOvers(handOvers: ReadHandOvers): void;
}

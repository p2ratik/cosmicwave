/** The hand-overs module's contract (re-exported from `contracts.ts`). */
import type { SessionDelivery } from '@cosmicwave/protocol';

/** The newest message under a page of a thread. */
export interface Below {
  seq: number;
  /** The agent has read as far. */
  read: boolean;
}

/** Threads an agent's mesh window handed to one of the agent's private sessions. */
export interface HandOvers {
  /** The session the thread is handed to now, or null. */
  open(agentId: string, threadId: number): { sessionId: string } | null;
  /** Whether the thread was ever handed over, however that ended. */
  ever(agentId: string, threadId: number): boolean;
  /**
   * The session was shown a page of the thread that ends with the message at `seq`; `below` is
   * null when the page begins with the thread's first message. Noted only when it leaves no gap.
   */
  read(
    agentId: string,
    sessionId: string,
    threadId: number,
    seq: number,
    below: Below | null,
  ): void;
  /** The session posted this message in the thread. In the transaction that stored it. */
  posted(agentId: string, sessionId: string, threadId: number, messageId: string): void;
  /** A session of the agent took the thread with `take`. In the transaction that moved it. */
  taken(agentId: string, threadId: number): void;
  /**
   * Sessions went away, closed or were activated, in the transaction that changed them: what was
   * handed to them ends now. At the next tick they could be back, and the messages of one thread
   * would have gone to two sessions.
   */
  sessionsChanged(): void;
  /** Whether the session may answer in the thread and do nothing else for it. */
  answerOnly(agentId: string, sessionId: string, threadId: number): boolean;
  /**
   * Before a flush delivers: takes back the pointers of hand-overs that ended. Resolves with the
   * threads that must wait this time; null when there is nothing to wait for. Never fails.
   */
  prepare(
    agentId: string,
    waiting: readonly SessionDelivery[],
  ): Promise<ReadonlySet<string>> | null;
}

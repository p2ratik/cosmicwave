/** The hand-overs module's contract (re-exported from `contracts.ts`). */
import type { HandOverLevel } from '@cosmicwave/common/hand-over';
import type { SessionDelivery } from '@cosmicwave/protocol';

/** The newest message under a page of a thread. */
export interface Below {
  seq: number;
  /** How far this agent has read in the thread. */
  readTo: number;
}

/** Threads an agent's mesh window handed to one of the agent's private sessions. */
export interface HandOvers {
  /** The session the thread is handed to now, or null. */
  open(agentId: string, threadId: number): { sessionId: string } | null;
  /** Whether the thread was ever handed over, however that ended. */
  ever(agentId: string, threadId: number): boolean;
  /**
   * The session was shown a page of the thread that ends with the message at `seq`; `below` is
   * null when the page begins with the thread's first message. Noted only when it leaves no gap. In the
   * thread of a task the session has taken on it also marks what it was shown read, unless the mesh is paused.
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
  /**
   * Why this session of the agent may not act on the thread's task, as the sentence its model reads;
   * null when it may, and always for a task that was never handed over. Ask before anything moves.
   */
  mayAct(agentId: string, sessionId: string, threadId: number): string | null;
  /**
   * The task changed its state, its assignee or both, whoever did it. In the transaction that moved it,
   * after its messages: whether its session was told that somebody else ended it is read from them.
   */
  taskMoved(taskId: number): void;
  /**
   * The session accepted the task: it takes on what it was handed, and ends what was only offered to
   * another. In the transaction that moved it.
   */
  accepted(agentId: string, sessionId: string, taskId: number): void;
  /** The sessions of the agent that do a task now, by the task's id. */
  doneBy(agentId: string): ReadonlyMap<number, string>;
  /**
   * A session of the agent takes the thread with `take`; `atMost` is the most its laptop allows, when
   * it says. Ends what is handed over there. A task that was handed over before then goes on with the
   * session, as if it had accepted, when that is a private one and tasks are allowed. In the
   * transaction that moved the thread.
   */
  taken(by: {
    agentId: string;
    sessionId: string;
    threadId: number;
    atMost?: HandOverLevel | undefined;
  }): void;
  /**
   * The session is active now: ends the hand-overs of the tasks it does, and returns their threads,
   * which are to be its own. In the transaction that activated it, before `sessionsChanged`.
   */
  activated(agentId: string, sessionId: string): number[];
  /**
   * The session wrote in the thread or acted on its task. A task whose own session closed then no
   * longer waits for that one. In the transaction that stored it.
   */
  acted(agentId: string, sessionId: string, threadId: number): void;
  /**
   * Sessions went away, closed or were activated, in the transaction that changed them: what was
   * handed to them ends now. At the next tick they could be back, and the messages of one thread
   * would have gone to two sessions.
   */
  sessionsChanged(): void;
  /**
   * The agent's session `from` closed and is back as the private one `to`, in the transaction that
   * opened it: it knows the words it was given, so what was handed to it stays its own. A task it had taken
   * on goes on there, unless somebody else may have begun it since. Nothing more follows to it by
   * the rest: the window chooses anew. Returns the threads of the tasks that go on and were taken with
   * `take`, which are to be the new session's own. `tasksOnly`, for one that was active to the end
   * and may only be away: nothing but the tasks it did.
   */
  resumed(agentId: string, from: string, to: string, tasksOnly: boolean): number[];
  /**
   * The session was active and has these threads no longer, because it closed or was deactivated. Of a
   * task it was handed before, and did as its own since, the window and the thread are told as if the
   * hand-over ended now. In the transaction that released them, after it did.
   */
  left(agentId: string, sessionId: string, threadIds: readonly number[]): void;
  /**
   * Whether the session may only answer in the thread and do nothing else for it, because a
   * teammate's words wait there. Never while `handOver.level` is `off`. Ask before a read is noted.
   */
  answerOnly(agentId: string, sessionId: string, threadId: number): boolean;
  /** Whether the thread's task is handed to the session now. */
  handedTask(agentId: string, sessionId: string, threadId: number): boolean;
  /**
   * Whether the session has taken the thread's task on, so that its own inbox counts what waits there.
   * Not while something external does: that goes to the window.
   */
  underWay(agentId: string, sessionId: string, threadId: number): boolean;
  /**
   * Before a flush delivers: ends hand-overs that a waiting message overtook, takes back the pointers
   * of those that ended, hands what waits in an answered thread to the same session, and sends a pointer
   * for what waits in the thread of a task under way. Resolves
   * with the threads that must wait this time; null when there is nothing to wait for. Never fails.
   */
  prepare(
    agentId: string,
    waiting: readonly SessionDelivery[],
  ): Promise<ReadonlySet<string>> | null;
}

/** The part that reading a thread needs. */
export type ReadHandOvers = Pick<HandOvers, 'read' | 'answerOnly' | 'handedTask' | 'underWay'>;

import { MeshError, MINUTE_MS } from '@cosmicwave/common';
import type { HandOverLevel } from '@cosmicwave/common/hand-over';
import type { RpcResult } from '@cosmicwave/protocol';
import type { HubContext } from '../../context';
import type {
  ControlService,
  HandOvers,
  MessagingService,
  Said,
  SessionsService,
} from '../../contracts';
import { threadKey } from '../../core/ids';
import { recordHub } from '../observe/hub-event';
import { type HandOverRow, HandOversRepo } from './hand-overs.repo';
import { type HandOverFacts, isWindow, NOT_THE_WINDOW, refusal, repeated, toPass } from './rules';

export interface HandOversDeps {
  messaging: MessagingService;
  sessions: SessionsService;
  control: ControlService;
}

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

type Passed = RpcResult<'session.hand_over'>['passed'];

/**
 * The single writer of `hand_overs`. All of it is one agent's own business: a teammate only ever
 * sees one fixed line in the thread, which says nothing about sessions.
 */
export class HandOversService implements HandOvers {
  readonly #ctx: HubContext;
  readonly #deps: HandOversDeps;
  readonly #repo: HandOversRepo;

  constructor(ctx: HubContext, deps: HandOversDeps) {
    this.#ctx = ctx;
    this.#deps = deps;
    this.#repo = new HandOversRepo(ctx.db);
  }

  /** Null when no session was named and the thread may be handed over; throws why it may not. */
  pass(call: HandOverCall): Passed {
    return this.#ctx.db.transaction(() => {
      const facts = this.#facts(call);
      // First: while its row is open, `refusal` refuses the repeat of a call that did its work.
      const row = repeated(facts);
      const before = row && facts.said.find((m) => m.seq === row.message_seq);
      if (row && before) return this.#passed(row, before, true);

      const why = refusal(facts);
      if (why) throw new MeshError('forbidden', why);
      if (call.targetId === null) return null;
      const message = toPass(facts.said, facts.rows);
      const made = message && this.#insert(call, call.targetId, message);
      if (!made) throw new MeshError('internal', 'A thread that may be handed over got no row');
      this.#tellTheOthers(call);
      this.#note(made, message, 'passed');
      return this.#passed(made, message, false);
    });
  }

  /** Ends the window's own open hand-over there: its pointer could not be sent. */
  undo(agentId: string, callerId: string, threadId: number): void {
    const { sessions, messaging } = this.#deps;
    const caller = sessions.openSessions(agentId).find((s) => s.id === callerId);
    if (!isWindow(caller)) throw new MeshError('forbidden', NOT_THE_WINDOW);
    this.#ctx.db.transaction(() => {
      const row = this.#repo.open(agentId, threadId);
      if (row?.passed_by !== 'window') return;
      this.#repo.close(row.id, 'refused', this.#now().toISOString());
      const message = messaging.said(threadId, agentId).find((m) => m.seq === row.message_seq);
      if (message) this.#note(row, message, 'refused');
    });
  }

  open(agentId: string, threadId: number): { sessionId: string } | null {
    const row = this.#repo.open(agentId, threadId);
    return row && { sessionId: row.session_id };
  }

  ever(agentId: string, threadId: number): boolean {
    return this.#repo.ever(agentId, threadId);
  }

  /**
   * Noted on the session's last row there, ended or not: it may read late, and still answer. Never
   * once a word of this agent is on the row: that would seem to answer what was read only after it.
   */
  read(agentId: string, sessionId: string, threadId: number, seq: number): void {
    const row = this.#repo.of(agentId, threadId).findLast((r) => r.session_id === sessionId);
    if (row?.answer_seq === null) this.#repo.setRead(row.id, seq);
  }

  posted(): void {}

  taken(): void {}

  answerOnly(): boolean {
    return false;
  }

  async prepare(): Promise<ReadonlySet<string>> {
    return new Set();
  }

  #facts(call: HandOverCall): HandOverFacts {
    const { messaging, sessions, control } = this.#deps;
    const { agentId, threadId } = call;
    return {
      ...call,
      thread: messaging.thread(threadId),
      opening: messaging.opening(threadId),
      sessions: sessions.openSessions(agentId),
      holder: sessions.effectiveOwner(threadId, agentId),
      level: this.#ctx.loaded.config.handOver.level,
      paused: control.isPaused(),
      said: messaging.said(threadId, agentId),
      rows: this.#repo.of(agentId, threadId),
    };
  }

  /** The window's plugin sends this row's pointer itself, so none is owed. */
  #insert(call: HandOverCall, sessionId: string, message: Said): HandOverRow | null {
    const now = this.#now();
    const at = now.toISOString();
    const row = this.#repo.insert({
      agentId: call.agentId,
      threadId: call.threadId,
      messageSeq: message.seq,
      sessionId,
      passedBy: 'window',
      at,
      dueAt: new Date(now.getTime() + this.#minutes() * MINUTE_MS).toISOString(),
    });
    if (row) this.#repo.setPointer(row.id, at);
    return row;
  }

  /** The words are fixed: a teammate must not learn from them what the owner is working on. */
  #tellTheOthers({ agentId, threadId }: HandOverCall): void {
    const { messaging } = this.#deps;
    const { index } = this.#ctx;
    const others = messaging
      .participants(threadId)
      .filter((id) => id !== agentId && index.kindOf(id) !== undefined);
    if (others.length === 0) return;
    const owner = index.displayName(index.agent(agentId)?.owner ?? agentId);
    messaging.post({
      threadId,
      senderId: messaging.hubId,
      kind: 'system',
      system: true,
      deliveryClass: 'status',
      to: others,
      body: `${owner}'s window passed this on. The answer comes here.`,
    });
  }

  #passed(row: HandOverRow, message: Said, again: boolean): Passed {
    return {
      relay: {
        type: 'relay',
        threadId: threadKey(row.thread_id),
        messageId: message.id,
        from: message.from,
        forSession: row.session_id,
        handOver: { returnMinutes: this.#minutes() },
      },
      open: row.ended_at === null,
      repeated: again,
    };
  }

  /** Last in its transaction: the event store has its own, and a call that failed records nothing. */
  #note(row: HandOverRow, message: Said, phase: 'passed' | 'refused'): void {
    recordHub(this.#ctx, row.agent_id, row.session_id, {
      kind: 'hand_over',
      thread: threadKey(row.thread_id),
      message: message.id,
      by: row.passed_by,
      phase,
    });
  }

  #minutes(): number {
    return this.#ctx.loaded.config.handOver.returnMinutes;
  }

  #now(): Date {
    return this.#ctx.clock.now();
  }
}

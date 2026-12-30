import { MeshError, MINUTE_MS } from '@cosmicwave/common';
import type { HandOverLevel } from '@cosmicwave/common/hand-over';
import type { HandOverEnding, MeshMessage, RpcResult } from '@cosmicwave/protocol';
import type { HubContext } from '../../context';
import type {
  Below,
  ControlService,
  HandOvers,
  MessagingService,
  Said,
  SessionsService,
} from '../../contracts';
import { threadKey } from '../../core/ids';
import { recordHub } from '../observe/hub-event';
import type { RouteSession } from '../sessions/routing';
import { leftOpen, noAnswerYet, passedOn, tellAgent, tellOthers } from './endings';
import { type HandOverRow, HandOversRepo } from './hand-overs.repo';
import { leavesNoGap } from './pages';
import { effectOf } from './posted';
import {
  endOf,
  gone,
  type HandOverFacts,
  isWindow,
  NOT_THE_WINDOW,
  refusal,
  refusedNow,
  repeated,
  toPass,
} from './rules';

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
  readonly #since: number;

  constructor(ctx: HubContext, deps: HandOversDeps) {
    this.#ctx = ctx;
    this.#deps = deps;
    this.#repo = new HandOversRepo(ctx.db);
    this.#since = this.#now().getTime();
  }

  /** Null when no session was named and the thread may be handed over; throws why it may not. */
  pass(call: HandOverCall): Passed {
    return this.#ctx.db.transaction(() => {
      const facts = this.#facts(call);
      // While its row is open, `refusal` would refuse the repeat of a call that did its work.
      const row = repeated(facts);
      const why = row ? refusedNow(facts) : refusal(facts);
      if (why) throw new MeshError('forbidden', why);
      if (row) return this.#passed(row, facts, true);
      if (call.targetId === null) return null;
      const message = toPass(facts.said, facts.rows);
      const made = message && this.#insert(call, call.targetId, message);
      if (!made) throw new MeshError('internal', 'A thread that may be handed over got no row');
      tellOthers(this.#ctx, this.#deps, call, passedOn);
      this.#deps.sessions.decided(call.agentId, call.threadId);
      this.#note(made, 'passed');
      return this.#passed(made, facts, false);
    });
  }

  /** Ends the window's own open hand-over there: its pointer could not be sent. */
  undo(agentId: string, callerId: string, threadId: number): void {
    const caller = this.#deps.sessions.openSessions(agentId).find((s) => s.id === callerId);
    if (!isWindow(caller)) throw new MeshError('forbidden', NOT_THE_WINDOW);
    this.#ctx.db.transaction(() => {
      const row = this.#repo.open(agentId, threadId);
      if (row?.passed_by === 'window') this.#end(row, 'refused');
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
   * Nor when something below the page still waits (`leavesNoGap`).
   */
  read(
    agentId: string,
    sessionId: string,
    threadId: number,
    seq: number,
    below: Below | null,
  ): void {
    const rows = this.#repo.of(agentId, threadId);
    const row = rows.findLast((r) => r.session_id === sessionId);
    if (row?.answer_seq !== null) return;
    const said = this.#deps.messaging.said(threadId, agentId);
    if (leavesNoGap(below, row, said, rows)) this.#repo.setRead(row.id, seq);
  }

  posted(agentId: string, sessionId: string, threadId: number, messageId: string): void {
    const rows = this.#repo.of(agentId, threadId);
    const last = rows.at(-1);
    if (!last) return;
    const { messaging, sessions } = this.#deps;
    const word = messaging.said(threadId, agentId).find((m) => m.id === messageId);
    if (!word) return;
    const { active } = sessions.verify(agentId, sessionId);
    const owns = sessions.ownerOf(threadId, agentId) === sessionId;
    const { ends, late, stops } = effectOf(rows, { id: sessionId, active, owns }, word);
    if (stops) this.#repo.stop(agentId, threadId);
    if (late) this.#repo.answerLate(late.id, word.seq);
    if (ends === 'answered') {
      // Only what the session had read: anything newer still has to reach the window.
      const read = messaging.messageAt(Math.min(last.read_seq, word.seq));
      if (read) messaging.markRead(agentId, [read.id]);
      sessions.decided(agentId, threadId);
    }
    // The window may be answering that question itself by now.
    const tell = late !== null && !owns;
    if (ends) this.#end(last, ends, word.seq, tell);
    else if (tell) tellAgent(this.#deps, { agentId, threadId });
  }

  taken(agentId: string, threadId: number): void {
    this.#repo.stop(agentId, threadId);
    const row = this.#repo.open(agentId, threadId);
    if (row) this.#end(row, 'taken');
  }

  /** Ends what ran out; while paused the clock stands still. */
  tick(): void {
    if (this.#deps.control.isPaused()) this.refresh();
    else this.#sweep(() => true);
  }

  /** Every open row gets its full time again, and its pointer is owed again. */
  refresh(): void {
    this.#repo.refresh(this.#due(this.#now()));
  }

  sessionsChanged(): void {
    this.#sweep((row, sessions) => gone(row, sessions));
  }

  answerOnly(): boolean {
    return false;
  }

  async prepare(): Promise<ReadonlySet<string>> {
    return new Set();
  }

  /** Each row in its own transaction: one that fails stays open for the next tick, alone. */
  #sweep(picks: (row: HandOverRow, sessions: readonly RouteSession[]) => boolean): void {
    const now = this.#now().toISOString();
    const { level } = this.#ctx.loaded.config.handOver;
    for (const row of this.#repo.allOpen()) {
      try {
        this.#ctx.db.transaction(() => {
          const sessions = this.#heard(this.#deps.sessions.openSessions(row.agent_id));
          if (!picks(row, sessions)) return;
          const thread = this.#deps.messaging.thread(row.thread_id);
          const ended = endOf(row, { now, thread, sessions, level });
          if (ended) this.#end(row, ended);
        });
      } catch (err) {
        const log = { err, thread: threadKey(row.thread_id), agent: row.agent_id };
        this.#ctx.logger.error(log, 'a hand-over could not be ended; the next tick tries again');
      }
    }
  }

  /** A hub that has just started takes an away session for one it has not heard yet. */
  #heard(sessions: readonly RouteSession[]): readonly RouteSession[] {
    const { offlineAfterSeconds } = this.#ctx.loaded.config.presence;
    if (this.#now().getTime() - this.#since >= offlineAfterSeconds * 1000) return sessions;
    return sessions.map((s) => ({ ...s, liveness: 'live' }));
  }

  /** Last in its transaction, for `#note`. What waited for the session is routed again after it. */
  #end(row: HandOverRow, ended: HandOverEnding, answerSeq: number | null = null, tell = false) {
    if (!this.#repo.close(row.id, ended, this.#now().toISOString(), answerSeq)) return;
    const side = { agentId: row.agent_id, threadId: row.thread_id };
    const open = leftOpen(row, ended);
    if (open || tell) tellAgent(this.#deps, side);
    if (open) tellOthers(this.#ctx, this.#deps, side, noAnswerYet);
    this.#note(row, ended);
    this.#ctx.outbox.kick();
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
      dueAt: this.#due(now),
    });
    if (row) this.#repo.setPointer(row.id, at);
    return row;
  }

  /** `open` by what holds now: an ending that nothing has recorded yet is an ending too. */
  #passed(row: HandOverRow, facts: HandOverFacts, again: boolean): Passed {
    const message = this.#message(row);
    const sessions = this.#heard(facts.sessions);
    const now = this.#now().toISOString();
    return {
      relay: {
        type: 'relay',
        threadId: threadKey(row.thread_id),
        messageId: message.id,
        from: message.from.id,
        forSession: row.session_id,
        handOver: { returnMinutes: this.#minutes() },
      },
      open: row.ended_at === null && endOf(row, { ...facts, sessions, now }) === null,
      repeated: again,
    };
  }

  #message(row: HandOverRow): MeshMessage {
    const message = this.#deps.messaging.messageAt(row.message_seq);
    if (!message) throw new MeshError('internal', 'A hand-over names a message that is gone');
    return message;
  }

  /** Last in its transaction: the event store has its own, and a call that failed records nothing. */
  #note(row: HandOverRow, phase: 'passed' | HandOverEnding): void {
    recordHub(this.#ctx, row.agent_id, row.session_id, {
      kind: 'hand_over',
      thread: threadKey(row.thread_id),
      message: this.#message(row).id,
      by: row.passed_by,
      phase,
    });
  }

  #due(from: Date): string {
    return new Date(from.getTime() + this.#minutes() * MINUTE_MS).toISOString();
  }

  #minutes(): number {
    return this.#ctx.loaded.config.handOver.returnMinutes;
  }

  #now(): Date {
    return this.#ctx.clock.now();
  }
}

import type { HandOverEnding, SessionDelivery } from '@cosmicwave/protocol';
import type { HubContext } from '../../context';
import type { Said } from '../../contracts';
import { internalId, threadKey } from '../../core/ids';
import { SAID_NEWEST } from '../messaging/said';
import type { RouteSession } from '../sessions/routing';
import { asks } from './answers';
import type { Side } from './endings';
import type { HandOverRow, HandOversRepo } from './hand-overs.repo';
import type { Pointers, PointersDeps } from './pointers';
import { followUp } from './rules';
import { isOutside } from './task-messages';
import { overtakes } from './waiting';

/** What the single writer of the rows does for this class, each in the caller's transaction. */
export interface Rows {
  /** Null when this message was passed on before. */
  passOn(side: Side, sessionId: string, message: Said): HandOverRow | null;
  end(row: HandOverRow, ended: HandOverEnding): void;
  /** The agent's open sessions; just after a start, those not heard yet count as live. */
  heard(agentId: string): readonly RouteSession[];
}

/**
 * Decides, before a flush routes anything, what later messages do to a hand-over: a teammate's go to
 * the session that answered last, and one of the owner's or from outside ends it, so that all that
 * waits goes to the window in order. A task under way keeps its session, which hears its owner too;
 * only outside text ends that. Whatever it cannot tell, the window gets.
 */
export class FollowUps {
  readonly #ctx: HubContext;
  readonly #deps: PointersDeps;
  readonly #repo: HandOversRepo;
  readonly #pointers: Pointers;
  readonly #rows: Rows;

  constructor(
    ctx: HubContext,
    deps: PointersDeps,
    repo: HandOversRepo,
    pointers: Pointers,
    rows: Rows,
  ) {
    this.#ctx = ctx;
    this.#deps = deps;
    this.#repo = repo;
    this.#pointers = pointers;
    this.#rows = rows;
  }

  /** `HandOvers.prepare`: first what ends, then the withdrawals, and only then what follows. */
  prepare(
    agentId: string,
    waiting: readonly SessionDelivery[],
  ): Promise<ReadonlySet<string>> | null {
    const handed = this.#endOvertaken(agentId, waiting);
    const clearing = this.#pointers.prepare(agentId, waiting);
    if (!clearing) {
      this.#follow(agentId, handed);
      return null;
    }
    return clearing.then((held) => {
      this.#follow(
        agentId,
        handed.filter((threadId) => !held.has(threadKey(threadId))),
      );
      return held;
    });
  }

  /** The threads with something waiting that were ever handed over: one lookup for each thread. */
  #endOvertaken(agentId: string, waiting: readonly SessionDelivery[]): number[] {
    const handed: number[] = [];
    if (this.#deps.control.isPaused()) return handed;
    for (const [thread, messages] of Map.groupBy(waiting, (m) => m.threadId)) {
      this.#alone(agentId, thread, () => {
        const threadId = internalId('thread', thread);
        const last = this.#repo.last(agentId, threadId);
        if (!last) return;
        handed.push(threadId);
        const ended = last.ended_at === null ? this.#overtaken(last, messages) : null;
        if (!ended) return;
        this.#ctx.db.transaction(() => {
          this.#rows.end(last, ended);
          // An earlier try, before a pause or a restart, may have got there.
          if (ended === 'refused') this.#repo.oweWithdrawal(last.id);
        });
      });
    }
    return handed;
  }

  #overtaken(row: HandOverRow, messages: readonly SessionDelivery[]): HandOverEnding | null {
    if (row.taken_at !== null) {
      // The one doing the work must hear its owner's "stop"; the window is not doing it. However far back
      // outside text waits, nothing else would end the row for it.
      const waits = this.#deps.messaging.unread(row.thread_id, row.agent_id);
      return waits.some(isOutside) ? 'external' : null;
    }
    for (const m of messages) {
      const ended = overtakes(m, row.agent_id);
      if (ended) return ended;
    }
    // A window came that cannot take the pointer: nobody would tell the session until it is due.
    return this.#pointers.stranded(row, this.#rows.heard(row.agent_id)) ? 'refused' : null;
  }

  #follow(agentId: string, threads: readonly number[]): void {
    if (threads.length === 0 || this.#deps.control.isPaused()) return;
    for (const threadId of threads) {
      const thread = threadKey(threadId);
      const decided = this.#alone(agentId, thread, () => {
        const last = this.#repo.last(agentId, threadId);
        // What waits for a task under way is its session's already, and needs no new hand-over.
        if (last?.ended_at === null && last.taken_at !== null) return this.#pointers.send(last);
        const row = this.#ctx.db.transaction(() => this.#next(agentId, threadId));
        if (row) this.#pointers.send(row);
      });
      // The window gets what waits there, so what comes next is the window's too.
      if (!decided) this.#alone(agentId, thread, () => this.#repo.stop(agentId, threadId));
    }
  }

  /** Reads everything again: the flush may have waited for the window since it took its messages. */
  #next(agentId: string, threadId: number): HandOverRow | null {
    const last = this.#repo.last(agentId, threadId);
    // `followUp` says so too; asked first, it saves reading the thread.
    if (last?.ended !== 'answered' || last.stopped) return null;
    const { messaging, sessions } = this.#deps;
    const said = messaging.said(threadId, agentId);
    const waiting = new Map(
      messaging.unread(threadId, agentId).map((m) => [m.id, overtakes(m, agentId)]),
    );
    const forWindow = [...waiting.values()];
    const batch = said.filter((m) => waiting.has(m.id));
    // Something external may lie where `said` does not reach.
    const cut = said.length >= SAID_NEWEST && (said[0]?.seq ?? 0) > last.message_seq;
    const message = followUp({
      agentId,
      thread: messaging.thread(threadId),
      opening: messaging.opening(threadId),
      said,
      rows: this.#repo.of(agentId, threadId),
      batch,
      ownerWaiting: forWindow.includes('owner'),
      externalSince:
        cut ||
        forWindow.includes('external') ||
        said.some((m) => m.external && m.seq > last.message_seq),
      sessions: sessions.openSessions(agentId),
      holder: sessions.effectiveOwner(threadId, agentId),
      level: this.#ctx.loaded.config.handOver.level,
    });
    const row = message && this.#rows.passOn({ agentId, threadId }, last.session_id, message);
    // The window has a teammate's question now. Were the next one to follow, both might answer.
    if (!row && batch.some((m) => asks(m) && !waiting.get(m.id))) {
      this.#repo.stop(agentId, threadId);
    }
    return row;
  }

  /** False when it failed: that thread is left as it is, and stops no other. */
  #alone(agentId: string, thread: string, decide: () => void): boolean {
    try {
      decide();
      return true;
    } catch (err) {
      this.#ctx.logger.error({ err, agent: agentId, thread }, 'could not decide on a follow-up');
      return false;
    }
  }
}

/** Ends the open hand-overs that nobody's word ended: each tick, at a start, when sessions change. */
import type { HandOverEnding } from '@cosmicwave/protocol';
import type { HubContext } from '../../context';
import { threadKey } from '../../core/ids';
import type { RouteSession } from '../sessions/routing';
import type { HandOverRow, HandOversRepo } from './hand-overs.repo';
import type { PointersDeps } from './pointers';
import { endOf } from './rules';
import { taskEndOf } from './task-ends';
import { isOver } from './task-messages';

export class Sweep {
  readonly #ctx: HubContext;
  readonly #deps: PointersDeps;
  readonly #repo: HandOversRepo;
  readonly #end: (row: HandOverRow, ended: HandOverEnding) => void;
  readonly #since: number;

  /** `end` closes a row, in the transaction that looked at it. */
  constructor(
    ctx: HubContext,
    deps: PointersDeps,
    repo: HandOversRepo,
    end: (row: HandOverRow, ended: HandOverEnding) => void,
  ) {
    this.#ctx = ctx;
    this.#deps = deps;
    this.#repo = repo;
    this.#end = end;
    this.#since = ctx.clock.now().getTime();
  }

  /** Each row in its own transaction: one that fails stays open for the next tick, alone. */
  run(picks: (row: HandOverRow, sessions: readonly RouteSession[]) => boolean): void {
    for (const row of this.#repo.allOpen()) {
      try {
        this.#ctx.db.transaction(() => {
          const sessions = this.heard(this.#deps.sessions.openSessions(row.agent_id));
          if (!picks(row, sessions)) return;
          const ended = this.endingOf(row, sessions);
          if (ended) this.#end(row, ended);
        });
      } catch (err) {
        const log = { err, thread: threadKey(row.thread_id), agent: row.agent_id };
        this.#ctx.logger.error(log, 'a hand-over could not be ended; the next tick tries again');
      }
    }
  }

  /** How an open row ends by what holds now, if nobody has written anything; null while it goes on. */
  endingOf(row: HandOverRow, sessions: readonly RouteSession[]): HandOverEnding | null {
    const { messaging, taskFacts } = this.#deps;
    const { level, returnMinutes } = this.#ctx.loaded.config.handOver;
    const now = this.#ctx.clock.now().toISOString();
    const facts = { now, thread: messaging.thread(row.thread_id), sessions, level };
    if (row.task_id === null) return endOf(row, facts);
    const task = taskFacts(row.task_id);
    // Up to 200 messages, for every open row at every tick.
    const said = isOver(row, task) ? messaging.said(row.thread_id, row.agent_id) : [];
    return taskEndOf(row, { ...facts, task, said, returnMinutes });
  }

  /** A hub that has just started takes an away session for one it has not heard yet. */
  heard(sessions: readonly RouteSession[]): readonly RouteSession[] {
    const { offlineAfterSeconds } = this.#ctx.loaded.config.presence;
    if (this.#ctx.clock.now().getTime() - this.#since >= offlineAfterSeconds * 1000)
      return sessions;
    return sessions.map((s) => ({ ...s, liveness: 'live' }));
  }
}

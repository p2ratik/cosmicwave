/** Ends the open hand-overs that nobody's word ended: each tick, at a start, when sessions change. */
import type { HandOverEnding } from '@cosmicwave/protocol';
import type { HubContext } from '../../context';
import { threadKey } from '../../core/ids';
import type { RouteSession } from '../sessions/routing';
import type { HandOverRow, HandOversRepo } from './hand-overs.repo';
import type { PointersDeps } from './pointers';
import { endOf } from './rules';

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
    const now = this.#ctx.clock.now().toISOString();
    const { level } = this.#ctx.loaded.config.handOver;
    for (const row of this.#repo.allOpen()) {
      try {
        this.#ctx.db.transaction(() => {
          const sessions = this.heard(this.#deps.sessions.openSessions(row.agent_id));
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
  heard(sessions: readonly RouteSession[]): readonly RouteSession[] {
    const { offlineAfterSeconds } = this.#ctx.loaded.config.presence;
    if (this.#ctx.clock.now().getTime() - this.#since >= offlineAfterSeconds * 1000)
      return sessions;
    return sessions.map((s) => ({ ...s, liveness: 'live' }));
  }
}

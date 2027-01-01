/** The pointers for what happens to a task under way: one at a time. */
import type { HubContext } from '../../context';
import { threadKey } from '../../core/ids';
import type { HandOverRow, HandOversRepo } from './hand-overs.repo';
import { messageOf } from './pointer';
import type { PointersDeps } from './pointers';
import { nextPointer, pointedTo } from './task-messages';

export class TaskPointers {
  readonly #ctx: HubContext;
  readonly #deps: PointersDeps;
  readonly #repo: HandOversRepo;

  constructor(ctx: HubContext, deps: PointersDeps, repo: HandOversRepo) {
    this.#ctx = ctx;
    this.#deps = deps;
    this.#repo = repo;
  }

  /**
   * The row with the message its next pointer names, once the window has dropped the last one; null when
   * none goes now, `later` when the window did not drop it. Never rejects.
   */
  async next(row: HandOverRow, windowId: string): Promise<HandOverRow | 'later' | null> {
    const { agent_id: agentId, thread_id: threadId } = row;
    const { messaging, control, transport } = this.#deps;
    try {
      const next = this.#next(row);
      if (!next?.drop) return next && this.#point(row, next.message.seq);
      const last = messageOf(messaging, pointedTo(row)).id;
      if (!(await transport?.withdraw(agentId, windowId, [last]))) return 'later';
      this.#repo.setPointer(row.id, null);
      // Meanwhile the session may have read, the row ended or the mesh been paused.
      const now = this.#repo.open(agentId, threadId);
      if (now?.id !== row.id) {
        // The flush that follows has the window drop its pointers, then delivers what waits.
        this.#ctx.outbox.kick();
        return null;
      }
      const after = control.isPaused() ? null : this.#next(now);
      return after && this.#point(now, after.message.seq);
    } catch (err) {
      const log = { err, agent: agentId, window: windowId, thread: threadKey(threadId) };
      this.#ctx.logger.warn(log, 'the next pointer of a task failed; the next tick tries again');
      return 'later';
    }
  }

  /** Noted before it goes: without an answer, the window may have it all the same. */
  #point(row: HandOverRow, seq: number): HandOverRow {
    this.#repo.point(row.id, seq);
    return { ...row, pointer_seq: seq, pointer_at: null };
  }

  #next(row: HandOverRow) {
    const { messaging, taskFacts } = this.#deps;
    const unread = messaging.unread(row.thread_id, row.agent_id);
    // Most of the time. It saves reading up to 200 messages at each tick.
    if (unread.length === 0) return null;
    return nextPointer(row, {
      unread,
      said: messaging.said(row.thread_id, row.agent_id),
      task: row.task_id === null ? null : taskFacts(row.task_id),
      now: this.#ctx.clock.now().toISOString(),
      returnMinutes: this.#ctx.loaded.config.handOver.returnMinutes,
    });
  }
}

/** The pointers for what happens to a task under way: one at a time. */
import { MINUTE_MS } from '@cosmicwave/common';
import type { HubContext } from '../../context';
import { threadKey } from '../../core/ids';
import type { HandOverRow, HandOversRepo } from './hand-overs.repo';
import { messageOf } from './pointer';
import type { PointersDeps } from './pointers';
import { isOver, nextPointer, pointedTo } from './task-messages';

/** A row may go on with another session. */
const keyOf = (row: HandOverRow) => `${row.id} ${row.session_id}`;

export class TaskPointers {
  readonly #ctx: HubContext;
  readonly #deps: PointersDeps;
  readonly #repo: HandOversRepo;
  /**
   * For how long the window has said "not now" to the pointer of a task that is over, and when it last
   * did (null once it or the session was away since), by row and session. In memory: after a hub
   * restart the time is a full one again.
   */
  readonly #notNow = new Map<string, { spent: number; last: number | null }>();

  constructor(ctx: HubContext, deps: PointersDeps, repo: HandOversRepo) {
    this.#ctx = ctx;
    this.#deps = deps;
    this.#repo = repo;
  }

  /**
   * Whether a pointer that could not be passed on just now is tried again. While the task goes on,
   * always. Once it is over, its session must still hear that, but not for ever: what waits there is
   * then the window's.
   */
  again(row: HandOverRow): boolean {
    if (!this.#isOver(row)) return true;
    const now = this.#ctx.clock.now().getTime();
    const before = this.#notNow.get(keyOf(row));
    const spent = (before?.spent ?? 0) + (now - (before?.last ?? now));
    this.#notNow.set(keyOf(row), { spent, last: now });
    return spent < this.#ctx.loaded.config.handOver.returnMinutes * MINUTE_MS;
  }

  /** Its window or its session is away: that time doesn't count, and what was counted stays. */
  away(row: HandOverRow): void {
    const before = this.#notNow.get(keyOf(row));
    if (before) before.last = null;
  }

  /** The pointer went, or the row ended: the next "not now" is a first one. */
  forget(row: HandOverRow): void {
    this.#notNow.delete(keyOf(row));
  }

  /** At each tick, with the open rows; with none during a pause, which doesn't count. */
  forgetOthers(open: readonly HandOverRow[]): void {
    for (const key of this.#notNow.keys()) {
      const row = open.find((r) => keyOf(r) === key);
      // It may have been given back to this agent since.
      if (!row || !this.#isOver(row)) this.#notNow.delete(key);
    }
  }

  #isOver(row: HandOverRow): boolean {
    return row.task_id !== null && isOver(row, this.#deps.taskFacts(row.task_id));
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
      // Meanwhile the session may have read or come back as another, the row ended, the mesh been paused.
      const now = this.#repo.still(row);
      if (!now) {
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

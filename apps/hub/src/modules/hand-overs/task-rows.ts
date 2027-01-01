/** What a session does with a task it was offered. */
import type { Clock } from '@cosmicwave/common';
import type { HandOverRow, HandOversRepo } from './hand-overs.repo';

/** Each call in the caller's transaction. */
export class TaskRows {
  readonly #repo: HandOversRepo;
  readonly #clock: Clock;

  constructor(repo: HandOversRepo, clock: Clock) {
    this.#repo = repo;
    this.#clock = clock;
  }

  accepted(agentId: string, sessionId: string, taskId: number): void {
    const row = this.#repo.openTasks(agentId).find((r) => r.task_id === taskId);
    if (row?.session_id === sessionId) this.takeOn(row);
  }

  /** From now on no time limit ends it. */
  takeOn(row: HandOverRow): void {
    this.#repo.takeOn(row.id, this.#clock.now().toISOString());
  }

  /** `HandOvers.handedTask`. */
  handed(agentId: string, sessionId: string, threadId: number): boolean {
    const row = this.#repo.open(agentId, threadId);
    return row !== null && row.task_id !== null && row.session_id === sessionId;
  }
}

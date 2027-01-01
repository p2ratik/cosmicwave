/** What a session does with a task it was offered, and what the task's own moves do to the offer. */
import type { HandOverEnding } from '@cosmicwave/protocol';
import type { HubContext } from '../../context';
import type { HandOverRow, HandOversRepo } from './hand-overs.repo';
import { mayAct } from './may-act';
import type { PointersDeps } from './pointers';
import type { Sweep } from './sweep';

/** Each call in the caller's transaction. */
export class TaskRows {
  readonly #ctx: HubContext;
  readonly #deps: PointersDeps;
  readonly #repo: HandOversRepo;
  readonly #sweep: Sweep;
  readonly #end: (row: HandOverRow, ended: HandOverEnding) => void;

  constructor(
    ctx: HubContext,
    deps: PointersDeps,
    repo: HandOversRepo,
    sweep: Sweep,
    end: (row: HandOverRow, ended: HandOverEnding) => void,
  ) {
    this.#ctx = ctx;
    this.#deps = deps;
    this.#repo = repo;
    this.#sweep = sweep;
    this.#end = end;
  }

  /** `HandOvers.mayAct`. */
  mayAct(agentId: string, sessionId: string, threadId: number): string | null {
    const rows = this.#repo.of(agentId, threadId);
    const taskId = rows.at(-1)?.task_id ?? null;
    if (taskId === null) return null;
    const { messaging, sessions, taskFacts } = this.#deps;
    const session = sessions.openSessions(agentId).find((s) => s.id === sessionId);
    const task = taskFacts(taskId);
    if (!session || !task) return null;
    const owns = sessions.ownerOf(threadId, agentId) === sessionId;
    const { level } = this.#ctx.loaded.config.handOver;
    const said = messaging.said(threadId, agentId);
    return mayAct({ agentId, session, owns, task, rows, said, level });
  }

  /** `HandOvers.accepted`. */
  accepted(agentId: string, sessionId: string, taskId: number): void {
    const row = this.#repo.openTasks(agentId).find((r) => r.task_id === taskId);
    if (!row) return;
    if (row.session_id === sessionId) this.takeOn(row);
    else this.#end(row, 'window');
  }

  /** `HandOvers.taskMoved`. Only what the move ended; the rest is for the next tick, as always. */
  moved(taskId: number): void {
    for (const row of this.#repo.allOpen().filter((r) => r.task_id === taskId)) {
      const sessions = this.#sweep.heard(this.#deps.sessions.openSessions(row.agent_id));
      if (this.#sweep.endingOf(row, sessions) === 'over') this.#end(row, 'over');
    }
  }

  /** From now on no time limit ends it. */
  takeOn(row: HandOverRow): void {
    this.#repo.takeOn(row.id, this.#ctx.clock.now().toISOString());
  }

  /** `HandOvers.handedTask`. */
  handed(agentId: string, sessionId: string, threadId: number): boolean {
    const row = this.#repo.open(agentId, threadId);
    return row !== null && row.task_id !== null && row.session_id === sessionId;
  }
}

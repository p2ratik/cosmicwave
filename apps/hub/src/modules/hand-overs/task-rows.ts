/** What a session does with a task it was offered, and what the task's own moves do to the offer. */
import type { HandOverEnding } from '@cosmicwave/protocol';
import type { HubContext } from '../../context';
import type { HandOverRow, HandOversRepo } from './hand-overs.repo';
import { mayAct } from './may-act';
import type { PointersDeps } from './pointers';
import { markShown } from './reader';
import type { Sweep } from './sweep';
import { endNotice, isOver, outOfDate } from './task-messages';
import { isOutside } from './waiting';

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

  /**
   * `HandOvers.taskMoved`. Only what the move ended; the rest is for the next tick, as always: also a
   * row that waits for its session to read that somebody else moved the task.
   */
  moved(taskId: number): void {
    for (const row of this.#repo.allOpen().filter((r) => r.task_id === taskId)) {
      const sessions = this.#sweep.heard(this.#deps.sessions.openSessions(row.agent_id));
      if (this.#sweep.endingOf(row, sessions) === 'over') this.#end(row, 'over');
    }
  }

  /** From now on no time limit ends it, and what waits there is its session's. */
  takeOn(row: HandOverRow): void {
    this.#repo.takeOn(row.id, this.#ctx.clock.now().toISOString());
    markShown(this.#deps.messaging, row);
  }

  /**
   * Once a task's row ended: what its session has read, in a pause too, is not news to the window, and
   * neither are the notices about a task that is over by now. From one it was only offered, the session
   * keeps nothing from the window but the notice that it was cancelled.
   */
  ended({ agent_id: agentId, thread_id: threadId }: HandOverRow): void {
    const row = this.#repo.last(agentId, threadId);
    if (!row) return;
    const { messaging, taskFacts } = this.#deps;
    const task = row.task_id === null ? null : taskFacts(row.task_id);
    const notice = endNotice(row, messaging.said(threadId, agentId), task);
    const taken = row.taken_at !== null;
    if (taken || (notice && row.read_seq >= notice.seq)) markShown(messaging, row);
    if (!taken || !isOver(row, task)) return;
    const old = outOfDate(messaging.unread(threadId, agentId), notice?.id ?? null);
    if (old) messaging.markRead(agentId, [old.id]);
  }

  /** Whether the row's task is finished or somebody else's, so that nobody of this agent need see to it. */
  over(row: HandOverRow): boolean {
    return row.task_id !== null && isOver(row, this.#deps.taskFacts(row.task_id));
  }

  /** `HandOvers.doneBy`. */
  doneBy(agentId: string): ReadonlyMap<number, string> {
    const rows = this.#repo.openTasks(agentId).filter((r) => r.taken_at !== null);
    return new Map(rows.map((r) => [r.task_id ?? 0, r.session_id]));
  }

  /** `HandOvers.handedTask`. Not once the task is somebody else's. */
  handed(agentId: string, sessionId: string, threadId: number): boolean {
    const row = this.#repo.open(agentId, threadId);
    if (row === null || row.task_id === null || row.session_id !== sessionId) return false;
    const task = this.#deps.taskFacts(row.task_id);
    return task === null || task.assignee === agentId;
  }

  /** `HandOvers.underWay`. */
  underWay(agentId: string, sessionId: string, threadId: number): boolean {
    const row = this.#repo.open(agentId, threadId);
    if (row === null || row.taken_at === null || row.session_id !== sessionId) return false;
    return !this.#deps.messaging.unread(threadId, agentId).some(isOutside);
  }
}

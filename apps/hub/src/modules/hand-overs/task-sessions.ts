/** Which session has a task as the agent's sessions close, come back, are activated or take it. */
import { allows, type HandOverLevel } from '@cosmicwave/common/hand-over';
import { isAtLeast, TASK_HAND_OVER_MIN_VERSION } from '@cosmicwave/common/version';
import type { HubContext } from '../../context';
import type { Said } from '../../contracts';
import { threadKey } from '../../core/ids';
import { assignment } from './answers';
import { type Side, tellEnded } from './endings';
import type { HandOverRow, HandOversRepo, PassedBy } from './hand-overs.repo';
import type { PointersDeps } from './pointers';
import { goesOn } from './task-back';
import { isOver } from './task-messages';

/** What the single writer of the rows does for this class, each in the caller's transaction. */
export interface TaskWriter {
  insert(
    side: Side,
    sessionId: string,
    message: Pick<Said, 'seq'>,
    passedBy: PassedBy,
  ): HandOverRow | null;
  takeOn(row: HandOverRow): void;
  end(row: HandOverRow, ended: 'taken'): void;
  note(row: HandOverRow, phase: 'passed'): void;
  /** Ends the hand-overs of sessions that are there no more. */
  endGone(): void;
}

/** Each call in the caller's transaction. */
export class TaskSessions {
  readonly #ctx: HubContext;
  readonly #deps: PointersDeps;
  readonly #repo: HandOversRepo;
  readonly #rows: TaskWriter;

  constructor(ctx: HubContext, deps: PointersDeps, repo: HandOversRepo, rows: TaskWriter) {
    this.#ctx = ctx;
    this.#deps = deps;
    this.#repo = repo;
    this.#rows = rows;
  }

  /** `HandOvers.taken`. */
  taken(side: Side, sessionId: string, atMost: HandOverLevel | undefined): void {
    const { agentId, threadId } = side;
    const last = this.#repo.last(agentId, threadId);
    if (!last) return;
    const open = last.ended_at === null;
    const gets = this.#getsTask(last, sessionId, atMost);
    if (gets && open && last.session_id === sessionId) {
      this.#rows.takeOn(last);
      return;
    }
    if (open) this.#rows.end(last, 'taken');
    this.#repo.stop(agentId, threadId);
    if (!gets) return;
    // What came before the task was given to this agent is no news to whoever takes it.
    const given = assignment(this.#deps.messaging.said(threadId, agentId));
    const row = this.#rows.insert(side, sessionId, given ?? { seq: last.message_seq }, 'hub');
    if (!row) return;
    this.#rows.takeOn(row);
    this.#rows.note(row, 'passed');
  }

  /** Whether the thread is that of a task handed over before, which a private session may do now. */
  #getsTask(last: HandOverRow, sessionId: string, atMost: HandOverLevel = 'work'): boolean {
    const { sessions, taskFacts } = this.#deps;
    const { level } = this.#ctx.loaded.config.handOver;
    const session = sessions.openSessions(last.agent_id).find((s) => s.id === sessionId);
    if (last.task_id === null || !session || session.active || session.meshWindow) return false;
    if (!isAtLeast(session.clientVersion, TASK_HAND_OVER_MIN_VERSION)) return false;
    const task = taskFacts(last.task_id);
    return allows(level, 'task') && allows(atMost, 'task') && !!task && !isOver(last, task);
  }

  /** `HandOvers.activated`. */
  activated(agentId: string, sessionId: string): number[] {
    const rows = this.#repo.takenOn(agentId, sessionId).filter((r) => r.ended_at === null);
    for (const row of rows) this.#rows.end(row, 'taken');
    return rows.map((r) => r.thread_id);
  }

  /**
   * Before what is left of `from` ends: one that closed in the same step never stopped its work. Returns
   * the threads of those that `take` had made, which the session owned.
   */
  #cameBack(agentId: string, from: string, to: string): number[] {
    const { messaging, sessions, taskFacts } = this.#deps;
    const taken: number[] = [];
    for (const row of this.#repo.takenOn(agentId, from)) {
      const facts = {
        last: this.#repo.last(agentId, row.thread_id),
        task: row.task_id === null ? null : taskFacts(row.task_id),
        level: this.#ctx.loaded.config.handOver.level,
        said: messaging.said(row.thread_id, agentId),
      };
      if (!goesOn(row, facts)) continue;
      this.#repo.goOn(row.id, to);
      // An active one that only went away still has it.
      sessions.letGo(agentId, from, row.thread_id);
      if (row.passed_by === 'hub') taken.push(row.thread_id);
      this.#rows.note({ ...row, session_id: to }, 'passed');
      this.#ctx.outbox.kick();
    }
    return taken;
  }

  /** `HandOvers.resumed`. */
  resumed(agentId: string, from: string, to: string, tasksOnly: boolean): number[] {
    const taken = this.#cameBack(agentId, from, to);
    // Moved while open, a row would go on with a session that has not been told.
    this.#rows.endGone();
    // One that is only away keeps what did not go on.
    if (!this.#isOpen(agentId, from)) this.#repo.move(agentId, from, to, tasksOnly);
    return taken;
  }

  #isOpen(agentId: string, sessionId: string): boolean {
    return this.#deps.sessions.openSessions(agentId).some((s) => s.id === sessionId);
  }

  /** `HandOvers.left`. What fails for one thread must not keep the session from closing. */
  left(agentId: string, sessionId: string, threadIds: readonly number[]): void {
    for (const threadId of threadIds) {
      try {
        this.#ctx.db.transaction(() => this.#leftOne(agentId, sessionId, threadId));
      } catch (err) {
        const log = { err, thread: threadKey(threadId), agent: agentId };
        this.#ctx.logger.error(log, 'could not tell that a task waits');
      }
    }
  }

  #leftOne(agentId: string, sessionId: string, threadId: number): void {
    const last = this.#repo.last(agentId, threadId);
    if (!last || last.task_id === null || last.taken_at === null) return;
    if (last.session_id !== sessionId || last.ended_at === null) return;
    // Its owner took it off the mesh: reopening it later is no wish to go on.
    if (this.#isOpen(agentId, sessionId)) this.#repo.stop(agentId, threadId);
    if (isOver(last, this.#deps.taskFacts(last.task_id))) return;
    tellEnded(this.#ctx, this.#deps, last, 'gone', false);
  }

  /** `HandOvers.acted`. Questions have rules of their own (`posted.ts`). */
  acted(agentId: string, sessionId: string, threadId: number): void {
    const last = this.#repo.last(agentId, threadId);
    if (!last || last.task_id === null || last.ended_at === null) return;
    if (last.session_id !== sessionId) this.#repo.stop(agentId, threadId);
  }

  /** What its session was handed before and has left since does not come back to it beside this one. */
  setAside(row: HandOverRow): void {
    for (const other of this.#repo.takenOn(row.agent_id, row.session_id)) {
      if (other.ended_at !== null || other.task_id === null || other.id === row.id) continue;
      if (isOver(other, this.#deps.taskFacts(other.task_id))) this.#repo.setAside(other.id);
    }
  }
}

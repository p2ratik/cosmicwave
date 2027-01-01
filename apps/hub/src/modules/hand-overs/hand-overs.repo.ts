import { type HAND_OVER_BY, HAND_OVER_ENDINGS, type HandOverEnding } from '@cosmicwave/protocol';
import type { Db } from '../../db/database';

export type PassedBy = (typeof HAND_OVER_BY)[number];

export interface HandOverRow {
  id: number;
  agent_id: string;
  thread_id: number;
  /** The message it was handed over for. */
  message_seq: number;
  /** May name a session that was pruned since. */
  session_id: string;
  passed_by: PassedBy;
  created_at: string;
  due_at: string;
  /** Null while the window is still owed this row's pointer. */
  pointer_at: string | null;
  /** The newest message of the thread the session has read. */
  read_seq: number;
  /** This agent's message that closed the row, whichever of its sessions wrote it. */
  answer_seq: number | null;
  ended_at: string | null;
  ended: HandOverEnding | null;
  /** 1: nothing more follows this row to its session, nor does its task come back to it. */
  stopped: number;
  /** 1: the window must still drop this row's pointer. */
  withdraw: number;
  /** 1: the window was given this row's pointer more than once. */
  resent: number;
  /** The task that was handed over; null for a question. */
  task_id: number | null;
  /** When the session took the task on. */
  taken_at: string | null;
  /** The newest message of a task under way that the window was given a pointer to. */
  pointer_seq: number | null;
}

export interface NewHandOver {
  agentId: string;
  threadId: number;
  messageSeq: number;
  sessionId: string;
  passedBy: PassedBy;
  at: string;
  dueAt: string;
  /** Set when the thread is a task's. */
  taskId?: number | null;
}

/**
 * Data access for `hand_overs`. No business rules. The table only grows, and SQLite would read all
 * of it to list the few open rows in id order: INDEXED BY keeps those lists on their partial index.
 */
export class HandOversRepo {
  readonly #db: Db;

  constructor(db: Db) {
    this.#db = db;
  }

  /**
   * Null when the thread has an open row, or this message was already handed over by the same one
   * (`hand_overs_choice`).
   * ON CONFLICT rather than OR IGNORE, which would also hide a value the table refuses.
   */
  insert(row: NewHandOver): HandOverRow | null {
    const { changes, lastInsertRowid } = this.#db.run(
      `INSERT INTO hand_overs
         (agent_id, thread_id, message_seq, session_id, passed_by, created_at, due_at, task_id)
       VALUES ($agentId, $threadId, $messageSeq, $sessionId, $passedBy, $at, $dueAt, $taskId)
       ON CONFLICT DO NOTHING`,
      { ...row, taskId: row.taskId ?? null },
    );
    return changes > 0 ? this.#one('id = $id', { id: lastInsertRowid }) : null;
  }

  open(agentId: string, threadId: number): HandOverRow | null {
    return this.#one('agent_id = $agentId AND thread_id = $threadId AND ended_at IS NULL', {
      agentId,
      threadId,
    });
  }

  /** The row as it is by now; null once it ended or went on with another session. */
  still({ id, session_id: sessionId }: HandOverRow): HandOverRow | null {
    return this.#one('id = $id AND session_id = $sessionId AND ended_at IS NULL', {
      id,
      sessionId,
    });
  }

  /** The thread's newest row, open or closed. */
  last(agentId: string, threadId: number): HandOverRow | null {
    return this.#one('agent_id = $agentId AND thread_id = $threadId ORDER BY id DESC LIMIT 1', {
      agentId,
      threadId,
    });
  }

  /** Every agent's open rows, oldest first. */
  allOpen(): HandOverRow[] {
    return this.#db.all<HandOverRow>(
      'SELECT * FROM hand_overs INDEXED BY hand_overs_open WHERE ended_at IS NULL ORDER BY id',
    );
  }

  /** The agent's open rows that are a task's. */
  openTasks(agentId: string): HandOverRow[] {
    return this.#db.all<HandOverRow>(
      `SELECT * FROM hand_overs INDEXED BY hand_overs_open
       WHERE agent_id = $agentId AND ended_at IS NULL AND task_id IS NOT NULL`,
      { agentId },
    );
  }

  /** The rows of the tasks the session took on, open and closed, oldest first. */
  takenOn(agentId: string, sessionId: string): HandOverRow[] {
    return this.#db.all<HandOverRow>(
      `SELECT * FROM hand_overs
       WHERE agent_id = $agentId AND session_id = $sessionId AND taken_at IS NOT NULL ORDER BY id`,
      { agentId, sessionId },
    );
  }

  /**
   * The row of a task under way is that session's, open again if it had closed. The window must drop
   * the pointer to the former one before any other goes.
   */
  goOn(id: number, sessionId: string): void {
    this.#db.run(
      `UPDATE hand_overs SET session_id = $sessionId, ended = NULL, ended_at = NULL,
         pointer_at = NULL, withdraw = 1
       WHERE id = $id`,
      { id, sessionId },
    );
  }

  /** Only the first time counts. */
  takeOn(id: number, at: string): void {
    this.#db.run(
      `UPDATE hand_overs SET taken_at = $at
       WHERE id = $id AND ended_at IS NULL AND taken_at IS NULL`,
      { id, at },
    );
  }

  ever(agentId: string, threadId: number): boolean {
    return (
      this.#db.get(
        'SELECT 1 FROM hand_overs WHERE agent_id = $agentId AND thread_id = $threadId LIMIT 1',
        { agentId, threadId },
      ) !== undefined
    );
  }

  /** The thread's rows, oldest first. */
  of(agentId: string, threadId: number): HandOverRow[] {
    return this.#db.all<HandOverRow>(
      'SELECT * FROM hand_overs WHERE agent_id = $agentId AND thread_id = $threadId ORDER BY id',
      { agentId, threadId },
    );
  }

  /**
   * True when this closed the row; an earlier ending stays. The window must then drop its pointer,
   * unless that pointer never went (`refused`).
   */
  close(id: number, ended: HandOverEnding, at: string, answerSeq: number | null = null): boolean {
    if (!HAND_OVER_ENDINGS.includes(ended)) throw new Error(`Unknown hand-over ending: ${ended}`);
    return (
      this.#db.run(
        `UPDATE hand_overs SET ended = $ended, ended_at = $at, answer_seq = $answerSeq,
           withdraw = $ended <> 'refused'
         WHERE id = $id AND ended_at IS NULL`,
        { id, ended, at, answerSeq },
      ).changes > 0
    );
  }

  /** The session answered after the row had ended without that. Only the first counts. */
  answerLate(id: number, seq: number): void {
    this.#db.run(
      `UPDATE hand_overs SET answer_seq = $seq
       WHERE id = $id AND ended_at IS NOT NULL AND answer_seq IS NULL`,
      { id, seq },
    );
  }

  /** Moves forward only. */
  setRead(id: number, seq: number): void {
    this.#db.run('UPDATE hand_overs SET read_seq = MAX(read_seq, $seq) WHERE id = $id', {
      id,
      seq,
    });
  }

  /** When its pointer went; null owes it again. */
  setPointer(id: number, at: string | null): void {
    this.#db.run('UPDATE hand_overs SET pointer_at = $at WHERE id = $id', { id, at });
  }

  /** The pointer to this message goes next: owed until the window has it. */
  point(id: number, seq: number): void {
    this.#db.run('UPDATE hand_overs SET pointer_seq = $seq, pointer_at = NULL WHERE id = $id', {
      id,
      seq,
    });
  }

  /** The window gets the pointer of this row once more: one of them may get there. */
  givenAgain(id: number): void {
    this.#db.run('UPDATE hand_overs SET resent = 1 WHERE id = $id', { id });
  }

  /**
   * Marks the thread's rows so far; a later row starts unmarked. Not an open one of a task: nothing
   * follows that, and `setAside` marks it.
   */
  stop(agentId: string, threadId: number): void {
    this.#db.run(
      `UPDATE hand_overs SET stopped = 1 WHERE agent_id = $agentId AND thread_id = $threadId
         AND (task_id IS NULL OR ended_at IS NOT NULL)`,
      { agentId, threadId },
    );
  }

  /** The open row of a task that left its session: it ends if the task comes back (`taskEndOf`). */
  setAside(id: number): void {
    this.#db.run('UPDATE hand_overs SET stopped = 1 WHERE id = $id', { id });
  }

  /** The closed rows of one session, or only those of the tasks it did, become another's, as by `stop`. */
  move(agentId: string, from: string, to: string, tasksOnly = false): void {
    this.#db.run(
      `UPDATE hand_overs SET session_id = $to, stopped = 1
       WHERE agent_id = $agentId AND session_id = $from AND ended_at IS NOT NULL
         AND ($all = 1 OR taken_at IS NOT NULL)`,
      { agentId, from, to, all: tasksOnly ? 0 : 1 },
    );
  }

  /** Rows whose pointer the window (of this agent, or of any) must still drop, oldest first. */
  toWithdraw(agentId: string | null = null): HandOverRow[] {
    return this.#db.all<HandOverRow>(
      `SELECT * FROM hand_overs INDEXED BY hand_overs_withdraw
       WHERE withdraw = 1 AND ($agentId IS NULL OR agent_id = $agentId) ORDER BY id`,
      { agentId },
    );
  }

  /** For a closed row whose pointer may have got there, whatever its ending says. */
  oweWithdrawal(id: number): void {
    this.#db.run('UPDATE hand_overs SET withdraw = 1 WHERE id = $id AND ended_at IS NOT NULL', {
      id,
    });
  }

  /** The window dropped these rows' pointers. */
  withdrawn(ids: number[]): void {
    this.#db.run(
      'UPDATE hand_overs SET withdraw = 0 WHERE id IN (SELECT value FROM json_each($ids))',
      { ids: JSON.stringify(ids) },
    );
  }

  /**
   * Every open row: a new due time, and its pointer owed again. A task that was taken on needs neither:
   * its session got there.
   */
  refresh(dueAt: string): void {
    this.#db.run(
      `UPDATE hand_overs SET due_at = $dueAt, pointer_at = NULL, resent = 1
       WHERE ended_at IS NULL AND taken_at IS NULL`,
      { dueAt },
    );
  }

  /** The last pointer of each task under way gets its full time to be read again. */
  keepPointers(now: string): void {
    this.#db.run(
      `UPDATE hand_overs SET pointer_at = $now
       WHERE ended_at IS NULL AND taken_at IS NOT NULL AND pointer_at IS NOT NULL`,
      { now },
    );
  }

  #one(where: string, params: Record<string, string | number>): HandOverRow | null {
    return this.#db.get<HandOverRow>(`SELECT * FROM hand_overs WHERE ${where}`, params) ?? null;
  }
}

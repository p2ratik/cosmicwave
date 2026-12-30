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
  /** 1: nothing more follows this row to its session. */
  stopped: number;
  /** 1: the window must still drop this row's pointer. */
  withdraw: number;
}

export interface NewHandOver {
  agentId: string;
  threadId: number;
  messageSeq: number;
  sessionId: string;
  passedBy: PassedBy;
  at: string;
  dueAt: string;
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
   * Null when the thread has an open row, or this message was already handed over by the same one.
   * ON CONFLICT rather than OR IGNORE, which would also hide a value the table refuses.
   */
  insert(row: NewHandOver): HandOverRow | null {
    const { changes, lastInsertRowid } = this.#db.run(
      `INSERT INTO hand_overs
         (agent_id, thread_id, message_seq, session_id, passed_by, created_at, due_at)
       VALUES ($agentId, $threadId, $messageSeq, $sessionId, $passedBy, $at, $dueAt)
       ON CONFLICT DO NOTHING`,
      { ...row },
    );
    return changes > 0 ? this.#one('id = $id', { id: lastInsertRowid }) : null;
  }

  open(agentId: string, threadId: number): HandOverRow | null {
    return this.#one('agent_id = $agentId AND thread_id = $threadId AND ended_at IS NULL', {
      agentId,
      threadId,
    });
  }

  /** The thread's newest row, open or closed. */
  last(agentId: string, threadId: number): HandOverRow | null {
    return this.#one('agent_id = $agentId AND thread_id = $threadId ORDER BY id DESC LIMIT 1', {
      agentId,
      threadId,
    });
  }

  byMessage(agentId: string, messageSeq: number, passedBy: PassedBy): HandOverRow | null {
    return this.#one(
      'agent_id = $agentId AND message_seq = $messageSeq AND passed_by = $passedBy',
      { agentId, messageSeq, passedBy },
    );
  }

  /** Every agent's open rows, oldest first. */
  allOpen(): HandOverRow[] {
    return this.#db.all<HandOverRow>(
      'SELECT * FROM hand_overs INDEXED BY hand_overs_open WHERE ended_at IS NULL ORDER BY id',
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

  everTo(agentId: string, threadId: number, sessionId: string): boolean {
    return (
      this.#db.get(
        `SELECT 1 FROM hand_overs WHERE agent_id = $agentId AND thread_id = $threadId
           AND session_id = $sessionId LIMIT 1`,
        { agentId, threadId, sessionId },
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

  /** Marks the thread's rows so far; a later row starts unmarked. */
  stop(agentId: string, threadId: number): void {
    this.#db.run(
      'UPDATE hand_overs SET stopped = 1 WHERE agent_id = $agentId AND thread_id = $threadId',
      { agentId, threadId },
    );
  }

  /** The closed rows of one session become another's, marked as by `stop`. */
  move(agentId: string, from: string, to: string): void {
    this.#db.run(
      `UPDATE hand_overs SET session_id = $to, stopped = 1
       WHERE agent_id = $agentId AND session_id = $from AND ended_at IS NOT NULL`,
      { agentId, from, to },
    );
  }

  /** Closed rows whose pointer the window (of this agent, or of any) must still drop, oldest first. */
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

  /** Every open row: a new due time, and its pointer owed again. */
  refresh(dueAt: string): void {
    this.#db.run(
      'UPDATE hand_overs SET due_at = $dueAt, pointer_at = NULL WHERE ended_at IS NULL',
      { dueAt },
    );
  }

  #one(where: string, params: Record<string, string | number>): HandOverRow | null {
    return this.#db.get<HandOverRow>(`SELECT * FROM hand_overs WHERE ${where}`, params) ?? null;
  }
}

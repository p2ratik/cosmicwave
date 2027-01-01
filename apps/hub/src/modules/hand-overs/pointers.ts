import { MeshError } from '@cosmicwave/common';
import { isAtLeast, TASK_HAND_OVER_MIN_VERSION } from '@cosmicwave/common/version';
import type { MeshMessage, RelayAnswer, SessionDelivery, SessionRelay } from '@cosmicwave/protocol';
import type { HubContext } from '../../context';
import type {
  ControlService,
  MessagingService,
  SessionsService,
  TaskService,
} from '../../contracts';
import { threadKey } from '../../core/ids';
import { hubRecorder, type RecordHub } from '../observe/hub-event';
import type { SessionTransport } from '../sessions/dispatcher';
import { longestActive, type RouteSession } from '../sessions/routing';
import type { HandOverRow, HandOversRepo } from './hand-overs.repo';
import { carries, gone } from './rules';

/** The most messages one `withdraw` names. */
const BATCH = 100;

export interface PointersDeps {
  messaging: MessagingService;
  sessions: SessionsService;
  control: ControlService;
  /** What handing a task over depends on; null when there is no such task. */
  taskFacts: TaskService['handOverFacts'];
  /** Null without NATS: then no pointer goes, and nothing waits for one. */
  transport: Pick<SessionTransport, 'relay' | 'withdraw'> | null;
}

export function messageOf(messaging: MessagingService, row: HandOverRow): MeshMessage {
  const message = messaging.messageAt(row.message_seq);
  if (!message) throw new MeshError('internal', 'A hand-over names a message that is gone');
  return message;
}

/** The pointer the window forwards to the session the thread was handed to. */
export function pointerOf(
  { messaging, taskFacts }: Pick<PointersDeps, 'messaging' | 'taskFacts'>,
  row: HandOverRow,
  returnMinutes: number,
): SessionRelay {
  const message = messageOf(messaging, row);
  const task = row.task_id === null ? null : taskFacts(row.task_id);
  return {
    type: 'relay',
    threadId: threadKey(row.thread_id),
    messageId: message.id,
    // The hub writes the message that assigns a task, whoever made the task.
    from: task?.createdBy ?? message.from.id,
    forSession: row.session_id,
    handOver: { returnMinutes, ...(row.task_id !== null && { task: true }) },
  };
}

/** The window that forwards an agent's pointers and drops them again. */
const carrier = (sessions: readonly RouteSession[]): RouteSession | undefined =>
  longestActive(sessions.filter(carries));

/**
 * Sends the mesh window the pointers it is owed, and takes back those of hand-overs that ended. A
 * pointer the window still holds would send a private session to a closed question, so until the
 * window confirms that it dropped one, that thread gets no other pointer and no delivery. This
 * holds only while there is a window to ask.
 */
export class Pointers {
  readonly #ctx: HubContext;
  readonly #deps: PointersDeps;
  readonly #repo: HandOversRepo;
  readonly #refused: (row: HandOverRow) => void;
  readonly #record: RecordHub;
  /** Rows whose pointer is on its way: neither sent again nor withdrawn before that settles. */
  readonly #sending = new Set<number>();
  /** Rows whose pointer the window could not drop: only the next tick asks again, not every flush. */
  readonly #inUse = new Set<number>();
  /** The withdrawal on its way to each agent's window. */
  readonly #asking = new Map<string, Promise<boolean>>();

  /** `refused` ends an open row whose pointer the window would not take. */
  constructor(
    ctx: HubContext,
    deps: PointersDeps,
    repo: HandOversRepo,
    refused: (row: HandOverRow) => void,
  ) {
    this.#ctx = ctx;
    this.#deps = deps;
    this.#repo = repo;
    this.#refused = refused;
    this.#record = hubRecorder(ctx);
  }

  /**
   * Waits for no window: several closed laptops would hold up every other scheduled job. A pause
   * stops the pointers, not the withdrawals: taking one back starts nothing, and leaving it would.
   */
  tick(): void {
    // Also of an agent whose window is being asked: this tick skips it, and its next flush asks.
    this.#inUse.clear();
    const due = this.#repo.toWithdraw().filter((r) => !this.#asking.has(r.agent_id));
    for (const agentId of new Set(due.map((r) => r.agent_id))) {
      void this.#withdraw(agentId).then((dropped) => {
        if (dropped) this.#ctx.outbox.kick();
      });
    }
    if (this.#deps.control.isPaused()) return;
    for (const row of this.#repo.allOpen()) if (row.pointer_at === null) this.send(row);
  }

  /** `HandOvers.prepare`. */
  prepare(
    agentId: string,
    waiting: readonly SessionDelivery[],
  ): Promise<ReadonlySet<string>> | null {
    try {
      const rows = this.#repo.toWithdraw(agentId);
      return rows.length > 0 ? this.#cleared(agentId, rows, waiting) : null;
    } catch (err) {
      this.#ctx.logger.error({ err, agent: agentId }, 'could not look for pointers to withdraw');
      return null;
    }
  }

  /** The threads whose pointer the window may still hold, after asking it to drop them. */
  async #cleared(
    agentId: string,
    rows: HandOverRow[],
    waiting: readonly SessionDelivery[],
  ): Promise<ReadonlySet<string>> {
    let held = rows;
    try {
      // An older window cannot drop one, and a closed one may not come back: wait for neither.
      if (!this.#window(agentId)) return new Set();
      await this.#asking.get(agentId);
      await this.#withdraw(agentId);
      if (this.#deps.control.isPaused()) return new Set(waiting.map((m) => m.threadId));
      // Also those that ended during the wait.
      held = this.#repo.toWithdraw(agentId);
    } catch (err) {
      this.#ctx.logger.error({ err, agent: agentId }, 'withdrawing failed; those threads wait');
    }
    return new Set(held.map((r) => threadKey(r.thread_id)));
  }

  #window(agentId: string): RouteSession | undefined {
    return this.#deps.transport ? carrier(this.#deps.sessions.openSessions(agentId)) : undefined;
  }

  /** Never rejects. Whether the window dropped any. */
  #withdraw(agentId: string): Promise<boolean> {
    const asking = this.#ask(agentId)
      .catch((err) => {
        this.#ctx.logger.error({ err, agent: agentId }, 'a withdrawal could not be noted');
        return false;
      })
      .finally(() => this.#asking.delete(agentId));
    this.#asking.set(agentId, asking);
    return asking;
  }

  /** All batches at once, so a window that is gone costs one timeout. */
  async #ask(agentId: string): Promise<boolean> {
    const rows = this.#repo
      .toWithdraw(agentId)
      .filter((r) => !this.#sending.has(r.id) && !this.#inUse.has(r.id));
    const window = this.#window(agentId);
    const { transport, messaging, sessions } = this.#deps;
    if (!window || !transport) return false;
    let silent = false;
    const ask = async (batch: HandOverRow[]): Promise<boolean> => {
      const ids = batch.map((r) => messageOf(messaging, r).id);
      try {
        return await transport.withdraw(agentId, window.id, ids);
      } catch (err) {
        if (!silent) {
          this.#ctx.logger.warn({ err, agent: agentId, session: window.id }, 'window unreachable');
          sessions.unreachable(window.id);
        }
        silent = true;
        return false;
      }
    };
    const drop = async (batch: HandOverRow[]): Promise<boolean> => {
      if (await ask(batch)) {
        this.#repo.withdrawn(batch.map((r) => r.id));
        return true;
      }
      if (silent) return false;
      if (batch.length === 1) {
        for (const row of batch) this.#inUse.add(row.id);
        return false;
      }
      // The answer does not say which file was in use, and the other threads need not wait for it.
      return (await Promise.all(batch.map((r) => drop([r])))).includes(true);
    };
    const batches = Array.from({ length: Math.ceil(rows.length / BATCH) }, (_, i) =>
      rows.slice(i * BATCH, (i + 1) * BATCH),
    );
    return (await Promise.all(batches.map(drop))).includes(true);
  }

  /** Whether what the hub passed on waits for a pointer that none of these sessions can take. */
  stranded(row: HandOverRow, sessions: readonly RouteSession[]): boolean {
    const owed = row.passed_by === 'hub' && row.pointer_at === null && !this.#sending.has(row.id);
    return owed && carrier(sessions) === undefined;
  }

  /** The pointer of an open row that is owed one, if it can go now; the next tick tries again. */
  send(row: HandOverRow): void {
    const { agent_id: agentId, thread_id: threadId } = row;
    const { sessions } = this.#deps;
    // Taken on, a task needs no offer, however its pointer came to be owed.
    if (row.taken_at !== null) return;
    const window = this.#window(agentId);
    if (!window || this.#sending.has(row.id)) return;
    // An older window would pass a task on as a question.
    if (row.task_id !== null && !isAtLeast(window.clientVersion, TASK_HAND_OVER_MIN_VERSION))
      return;
    // Just after a start the session may not be heard yet, and the window would refuse.
    if (gone(row, sessions.openSessions(agentId))) return;
    // A withdrawal names a message, perhaps this one: it would drop the new pointer too.
    if (this.#repo.toWithdraw(agentId).some((r) => r.thread_id === threadId)) return;
    const { returnMinutes } = this.#ctx.loaded.config.handOver;
    void this.#relay(row, window.id, pointerOf(this.#deps, row, returnMinutes));
  }

  /** Never rejects. */
  async #relay(row: HandOverRow, windowId: string, relay: SessionRelay): Promise<void> {
    const { messageId: message, threadId: thread } = relay;
    const log = { agent: row.agent_id, window: windowId, thread, message };
    const at = { kind: 'relay', message, thread } as const;
    this.#sending.add(row.id);
    try {
      this.#record(row.agent_id, windowId, { ...at, stage: 'sent' });
      const answer = await this.#deps.transport
        ?.relay(row.agent_id, windowId, relay)
        .catch((err) => {
          this.#ctx.logger.warn(
            { ...log, err },
            'relay pointer failed; the next tick sends it again',
          );
        });
      this.#settle(row, answer ?? null);
      if (!answer) return;
      this.#ctx.logger.info({ ...log, ...answer }, 'relay answered');
      const stage = answer.forwarded ? 'forwarded' : 'not_forwarded';
      this.#record(row.agent_id, windowId, { ...at, stage });
    } catch (err) {
      this.#ctx.logger.error({ ...log, err }, "a relay's answer could not be noted");
    } finally {
      this.#sending.delete(row.id);
    }
  }

  /** Null: no answer. The window may have the pointer all the same. */
  #settle(row: HandOverRow, answer: RelayAnswer | null): void {
    this.#ctx.db.transaction(() => {
      const now = this.#repo.open(row.agent_id, row.thread_id);
      const open = now?.id === row.id;
      if (open && !answer) return;
      // A session that took the task on got an earlier one: the row goes on without this.
      if (open && (answer?.forwarded || now.taken_at !== null)) {
        this.#repo.setPointer(row.id, this.#ctx.clock.now().toISOString());
        return;
      }
      if (open) this.#refused(row);
      // However it ended, and even when this try was refused: an earlier one may have got there.
      this.#repo.oweWithdrawal(row.id);
      this.#ctx.outbox.kick();
    });
  }
}

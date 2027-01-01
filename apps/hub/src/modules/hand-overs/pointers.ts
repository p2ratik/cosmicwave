import { isAtLeast, TASK_HAND_OVER_MIN_VERSION } from '@cosmicwave/common/version';
import type { RelayAnswer, SessionDelivery } from '@cosmicwave/protocol';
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
import { messageOf, pointerOf } from './pointer';
import { carries, reachable } from './rules';
import { isOver, pointedTo } from './task-messages';
import { TaskPointers } from './task-pointers';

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
  readonly #tasks: TaskPointers;
  /** Rows whose pointer is on its way: neither sent again nor withdrawn before that settles. */
  readonly #sending = new Set<number>();
  /**
   * Rows that only the next tick tries again, not every flush: the window could not drop their pointer,
   * or could not pass on the one of a task under way.
   */
  readonly #nextTick = new Set<number>();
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
    this.#tasks = new TaskPointers(ctx, deps, repo);
  }

  /**
   * Waits for no window: several closed laptops would hold up every other scheduled job. A pause
   * stops the pointers, not the withdrawals: taking one back starts nothing, and leaving it would.
   */
  tick(): void {
    // Also of an agent whose window is being asked: this tick skips it, and its next flush asks.
    this.#nextTick.clear();
    const due = this.#repo.toWithdraw().filter((r) => !this.#asking.has(r.agent_id));
    for (const agentId of new Set(due.map((r) => r.agent_id))) {
      void this.#withdraw(agentId).then((dropped) => {
        if (dropped) this.#ctx.outbox.kick();
      });
    }
    if (this.#deps.control.isPaused()) return;
    for (const row of this.#repo.allOpen()) {
      if (row.pointer_at === null || row.taken_at !== null) this.send(row);
    }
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
      .filter((r) => !this.#sending.has(r.id) && !this.#nextTick.has(r.id));
    const window = this.#window(agentId);
    const { transport, messaging, sessions } = this.#deps;
    if (!window || !transport) return false;
    let silent = false;
    const ask = async (batch: HandOverRow[]): Promise<boolean> => {
      const ids = batch.map((r) => messageOf(messaging, pointedTo(r)).id);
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
        for (const row of batch) this.#nextTick.add(row.id);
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

  /**
   * The pointer of an open row that is owed one, or the next of a task under way, if it can go now; the
   * next tick tries again.
   */
  send(row: HandOverRow): void {
    const { agent_id: agentId, thread_id: threadId } = row;
    const { sessions, taskFacts } = this.#deps;
    if (this.#sending.has(row.id)) return;
    // Just after a start the session may not be heard yet, and the window would refuse.
    if (!reachable(row, sessions.openSessions(agentId))) {
      // The laptop may have slept with the pointer unsent: owed again, it goes once more as it is, and a
      // window that did pass it on says so.
      if (row.taken_at !== null) this.#repo.setPointer(row.id, null);
      return;
    }
    const window = this.#window(agentId);
    if (!window) return;
    // An older window would pass a task on as a question.
    if (row.task_id !== null && !isAtLeast(window.clientVersion, TASK_HAND_OVER_MIN_VERSION))
      return;
    // A withdrawal names a message, perhaps this one: it would drop the new pointer too.
    if (this.#repo.toWithdraw(agentId).some((r) => r.thread_id === threadId)) return;
    if (row.taken_at !== null) {
      if (!this.#nextTick.has(row.id)) void this.#sendNext(row, window.id);
      return;
    }
    // There is nothing left to offer: only its notice still waits to be read.
    if (row.task_id !== null && taskFacts(row.task_id)?.terminal) return;
    void this.#relay(row, window.id);
  }

  /** Never rejects. */
  async #sendNext(row: HandOverRow, windowId: string): Promise<void> {
    this.#sending.add(row.id);
    const next = await this.#tasks.next(row, windowId);
    this.#sending.delete(row.id);
    if (next === 'later') this.#nextTick.add(row.id);
    else if (next) await this.#relay(next, windowId);
  }

  /** Never rejects. */
  async #relay(row: HandOverRow, windowId: string): Promise<void> {
    const thread = threadKey(row.thread_id);
    const log = { agent: row.agent_id, window: windowId, thread };
    this.#sending.add(row.id);
    try {
      const { returnMinutes } = this.#ctx.loaded.config.handOver;
      const relay = pointerOf(this.#deps, row, returnMinutes);
      const { messageId: message } = relay;
      const at = { kind: 'relay', message, thread } as const;
      this.#record(row.agent_id, windowId, { ...at, stage: 'sent' });
      const answer = await this.#deps.transport
        ?.relay(row.agent_id, windowId, relay)
        .catch((err) => {
          this.#ctx.logger.warn(
            { ...log, message, err },
            'relay pointer failed; the next tick sends it again',
          );
        });
      const again = this.#settle(row, answer ?? null);
      // Said again at each tick, it would fill the timeline.
      if (!answer || again) return;
      this.#ctx.logger.info({ ...log, message, ...answer }, 'relay answered');
      const stage = answer.forwarded ? 'forwarded' : 'not_forwarded';
      this.#record(row.agent_id, windowId, { ...at, stage });
    } catch (err) {
      if (row.taken_at !== null) this.#nextTick.add(row.id);
      this.#ctx.logger.error(
        { ...log, err },
        'a pointer could not be made or its answer not noted',
      );
    } finally {
      this.#sending.delete(row.id);
    }
  }

  /**
   * Null: no answer. The window may have the pointer all the same. Whether this one is tried again:
   * `notNow` keeps a task under way for its session, but not one that is over, whose messages would wait
   * for as long as the session can't be reached.
   */
  #settle(row: HandOverRow, answer: RelayAnswer | null): boolean {
    return this.#ctx.db.transaction(() => {
      const now = this.#repo.still(row);
      const open = now !== null;
      const working = row.taken_at !== null;
      if (open && (!answer || (working && answer.notNow && !this.#isOver(row)))) {
        if (working) this.#nextTick.add(row.id);
        return true;
      }
      // A session that took the task on since got an earlier one: the row goes on without this.
      if (open && (answer?.forwarded || (now.taken_at !== null && !working))) {
        this.#repo.setPointer(row.id, this.#ctx.clock.now().toISOString());
        return false;
      }
      if (open) this.#refused(row);
      // However it ended, and even when this try was refused: an earlier one may have got there.
      this.#repo.oweWithdrawal(row.id);
      this.#ctx.outbox.kick();
      return false;
    });
  }

  #isOver(row: HandOverRow): boolean {
    return row.task_id !== null && isOver(row, this.#deps.taskFacts(row.task_id));
  }
}

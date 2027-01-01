import { MeshError, MINUTE_MS } from '@cosmicwave/common';
import type { HandOverEnding, RpcResult, SessionDelivery } from '@cosmicwave/protocol';
import type { HubContext } from '../../context';
import type { HandOvers, Said } from '../../contracts';
import { threadKey } from '../../core/ids';
import { recordHub } from '../observe/hub-event';
import { LETS_GO, passedOn, type Side, taskPassedOn, tellEnded, tellOthers } from './endings';
import { type HandOverCall, handOverFacts } from './facts';
import { FollowUps } from './follow-ups';
import { type HandOverRow, HandOversRepo, type PassedBy } from './hand-overs.repo';
import { messageOf, pointerOf } from './pointer';
import { Pointers, type PointersDeps } from './pointers';
import { noteRead, readerAnswersOnly } from './reader';
import {
  chosenBefore,
  gone,
  type HandOverFacts,
  isWindow,
  levelEnds,
  NOT_THE_WINDOW,
  newestOf,
  refusedNow,
  repeated,
} from './rules';
import { Sweep } from './sweep';
import { TaskRows } from './task-rows';
import { offerable } from './task-rules';
import { TaskSessions } from './task-sessions';
import { noteWritten } from './written';

export type HandOversDeps = PointersDeps;

type Answer = RpcResult<'session.hand_over'>;
type Passed = Answer['passed'];

/**
 * The single writer of `hand_overs`. All of it is one agent's own business: a teammate only ever
 * sees one fixed line in the thread, which says nothing about sessions.
 */
export class HandOversService implements HandOvers {
  readonly #ctx: HubContext;
  readonly #deps: HandOversDeps;
  readonly #repo: HandOversRepo;
  readonly #pointers: Pointers;
  readonly #followUps: FollowUps;
  readonly #tasks: TaskRows;
  readonly #taskSessions: TaskSessions;
  readonly #sweep: Sweep;

  constructor(ctx: HubContext, deps: HandOversDeps) {
    this.#ctx = ctx;
    this.#deps = deps;
    this.#repo = new HandOversRepo(ctx.db);
    const end = (row: HandOverRow, ended: HandOverEnding) => this.#end(row, ended);
    this.#sweep = new Sweep(ctx, deps, this.#repo, end);
    this.#tasks = new TaskRows(ctx, deps, this.#repo, this.#sweep, end);
    this.#taskSessions = new TaskSessions(ctx, deps, this.#repo, {
      insert: (...row) => this.#insert(...row),
      takeOn: (row) => this.#tasks.takeOn(row),
      end,
      note: (row, phase) => this.#note(row, phase),
    });
    // Nothing else tells a window that handed the thread over that its pointer did not go.
    this.#pointers = new Pointers(ctx, deps, this.#repo, (row) =>
      this.#end(row, 'refused', null, row.passed_by === 'window'),
    );
    this.#followUps = new FollowUps(ctx, deps, this.#repo, this.#pointers, {
      passOn: (side, sessionId, message) => {
        const row = this.#insert(side, sessionId, message, 'hub');
        if (row) this.#note(row, 'passed');
        return row;
      },
      end,
      heard: (agentId) => this.#sweep.heard(deps.sessions.openSessions(agentId)),
    });
  }

  /** `passed` is null when no session was named and the thread may go; throws why it may not. */
  pass(call: HandOverCall): Answer {
    return this.#ctx.db.transaction(() => {
      const facts = handOverFacts(this.#ctx, this.#deps, this.#repo, call);
      // While its row is open, `offerable` would refuse the repeat of a call that did its work.
      const row = repeated(facts);
      const why = row ? refusedNow(facts) : offerable(facts);
      if (why) throw new MeshError('forbidden', why);
      const passed = row ? this.#again(row, facts) : this.#choose(call, facts);
      return facts.task ? { passed, kind: 'task' } : { passed };
    });
  }

  /** Ends the window's own open hand-over there: its pointer could not be sent. */
  undo(agentId: string, callerId: string, threadId: number): void {
    const caller = this.#deps.sessions.openSessions(agentId).find((s) => s.id === callerId);
    if (!isWindow(caller)) throw new MeshError('forbidden', NOT_THE_WINDOW);
    this.#ctx.db.transaction(() => {
      const row = this.#repo.open(agentId, threadId);
      // A session that took the task on did get a pointer.
      if (row?.passed_by !== 'window' || row.taken_at !== null) return;
      this.#end(row, 'refused');
      // Given to the window again since, one may have got there. Given once, there is nothing to take
      // back, and the next choice must not wait for it.
      if (row.resent) this.#repo.oweWithdrawal(row.id);
    });
  }

  open(agentId: string, threadId: number): { sessionId: string } | null {
    const row = this.#repo.open(agentId, threadId);
    return row && { sessionId: row.session_id };
  }

  ever(agentId: string, threadId: number): boolean {
    return this.#repo.ever(agentId, threadId);
  }

  read(...page: Parameters<HandOvers['read']>): void {
    noteRead(this.#deps.messaging, this.#repo, ...page, !this.#deps.control.isPaused());
  }

  posted(agentId: string, sessionId: string, threadId: number, messageId: string): void {
    const writer = {
      ...{ deps: this.#deps, repo: this.#repo, tasks: this.#tasks },
      end: (...row: [HandOverRow, HandOverEnding, number, boolean]) => this.#end(...row),
    };
    noteWritten(writer, { agentId, threadId }, sessionId, messageId);
  }

  mayAct(agentId: string, sessionId: string, threadId: number): string | null {
    return this.#tasks.mayAct(agentId, sessionId, threadId);
  }

  taskMoved(taskId: number): void {
    this.#tasks.moved(taskId);
  }

  accepted(agentId: string, sessionId: string, taskId: number): void {
    this.#tasks.accepted(agentId, sessionId, taskId);
  }

  handedTask(agentId: string, sessionId: string, threadId: number): boolean {
    return this.#tasks.handed(agentId, sessionId, threadId);
  }

  underWay(agentId: string, sessionId: string, threadId: number): boolean {
    return this.#tasks.underWay(agentId, sessionId, threadId);
  }

  doneBy(agentId: string): ReadonlyMap<number, string> {
    return this.#tasks.doneBy(agentId);
  }

  taken({ agentId, threadId, sessionId, atMost }: Parameters<HandOvers['taken']>[0]): void {
    this.#taskSessions.taken({ agentId, threadId }, sessionId, atMost);
  }

  activated(agentId: string, sessionId: string): number[] {
    return this.#taskSessions.activated(agentId, sessionId);
  }

  acted(agentId: string, sessionId: string, threadId: number): void {
    this.#taskSessions.acted(agentId, sessionId, threadId);
  }

  /** Ends what ran out; while paused the clock stands still. */
  tick(): void {
    if (this.#deps.control.isPaused()) this.refresh();
    else this.#sweep.run(() => true);
    this.#pointers.tick();
  }

  /** A hub has just started: nobody could answer while it was down, and the level may be lower now. */
  restarted(): void {
    // What the level no longer allows ends, whatever else holds.
    this.#sweep.run((row) => levelEnds(row, this.#ctx.loaded.config.handOver.level));
    this.refresh();
  }

  /** Every open row gets its full time again, and its pointer is owed again unless it is a task under way. */
  refresh(): void {
    const now = this.#now();
    this.#repo.refresh(this.#due(now));
    this.#repo.keepPointers(now.toISOString());
  }

  sessionsChanged(): void {
    this.#sweep.run((row, sessions) => gone(row, sessions));
  }

  answerOnly(agentId: string, sessionId: string, threadId: number): boolean {
    if (this.#ctx.loaded.config.handOver.level === 'off') return false;
    return readerAnswersOnly(this.#deps, this.#repo, { agentId, threadId }, sessionId);
  }

  resumed(agentId: string, from: string, to: string): void {
    this.#taskSessions.cameBack(agentId, from, to);
    // Moved while open, a row would go on with a session that has not been told.
    this.sessionsChanged();
    this.#repo.move(agentId, from, to);
  }

  prepare(agentId: string, waiting: readonly SessionDelivery[]) {
    return this.#followUps.prepare(agentId, waiting);
  }

  /** What waited for the session is routed again once the transaction is done. */
  #end(row: HandOverRow, ended: HandOverEnding, answerSeq: number | null = null, tell = false) {
    if (!this.#repo.close(row.id, ended, this.#now().toISOString(), answerSeq)) return;
    if (row.task_id !== null) {
      if (LETS_GO.has(ended)) {
        this.#deps.sessions.letGo(row.agent_id, row.session_id, row.thread_id);
      }
      this.#tasks.ended(row);
    }
    if (!this.#tasks.over(row)) tellEnded(this.#ctx, this.#deps, row, ended, tell);
    this.#note(row, ended);
    this.#ctx.outbox.kick();
  }

  /** The window's choice of a session for what `facts` lets it hand over. */
  #choose(call: HandOverCall, facts: HandOverFacts): Passed {
    if (call.targetId === null) return null;
    const message = newestOf(facts);
    const made = message && this.#insert(call, call.targetId, message, 'window');
    if (!made) throw new MeshError('internal', 'A thread that may be handed over got no row');
    // Once for a message, however many sessions were tried for it.
    if (chosenBefore(facts.rows, message).tries.length === 0) {
      tellOthers(this.#ctx, this.#deps, call, facts.task ? taskPassedOn : passedOn);
    }
    this.#deps.sessions.decided(call.agentId, call.threadId);
    this.#note(made, 'passed');
    return this.#passed(made, facts, false);
  }

  #insert(
    side: Side,
    sessionId: string,
    message: Pick<Said, 'seq'>,
    passedBy: PassedBy,
  ): HandOverRow | null {
    const now = this.#now();
    const at = now.toISOString();
    const row = this.#repo.insert({
      agentId: side.agentId,
      threadId: side.threadId,
      messageSeq: message.seq,
      sessionId,
      passedBy,
      at,
      dueAt: this.#due(now),
      taskId: this.#deps.messaging.thread(side.threadId).taskId,
    });
    // The window's plugin sends its own row's pointer itself, so none is owed.
    if (row && passedBy === 'window') this.#repo.setPointer(row.id, at);
    if (row && row.task_id !== null) this.#taskSessions.setAside(row);
    return row;
  }

  /** The pointer once more, for a window whose call may have been answered before. */
  #again(row: HandOverRow, facts: HandOverFacts): Passed {
    const passed = this.#passed(row, facts, true);
    if (passed?.open) this.#repo.givenAgain(row.id);
    return passed;
  }

  /** `open` by what holds now: an ending that nothing has recorded yet is an ending too. */
  #passed(row: HandOverRow, facts: HandOverFacts, again: boolean): Passed {
    const sessions = this.#sweep.heard(facts.sessions);
    return {
      relay: pointerOf(this.#deps, row, this.#minutes()),
      open: row.ended_at === null && this.#sweep.endingOf(row, sessions) === null,
      repeated: again,
    };
  }

  /** Once all is committed: the event store has its own transaction, and a call that failed records nothing. */
  #note(row: HandOverRow, phase: 'passed' | HandOverEnding): void {
    const message = messageOf(this.#deps.messaging, row.message_seq).id;
    const thread = threadKey(row.thread_id);
    this.#ctx.db.afterCommit(() =>
      recordHub(this.#ctx, row.agent_id, row.session_id, {
        ...{ kind: 'hand_over', thread, message, by: row.passed_by, phase },
      }),
    );
  }

  #due(from: Date): string {
    return new Date(from.getTime() + this.#minutes() * MINUTE_MS).toISOString();
  }

  #minutes(): number {
    return this.#ctx.loaded.config.handOver.returnMinutes;
  }

  #now(): Date {
    return this.#ctx.clock.now();
  }
}

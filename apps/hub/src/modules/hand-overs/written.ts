/** What a message of this agent does to the hand-overs of its thread, in the transaction that stored it. */
import type { HandOverEnding } from '@cosmicwave/protocol';
import { type Side, tellAgent } from './endings';
import type { HandOverRow, HandOversRepo } from './hand-overs.repo';
import type { PointersDeps } from './pointers';
import { effectOf } from './posted';
import type { TaskRows } from './task-rows';
import { answeredUpTo } from './waiting';

interface Writer {
  deps: PointersDeps;
  repo: HandOversRepo;
  tasks: Pick<TaskRows, 'takeOn' | 'over'>;
  /** `tell`: the window hears that the thread needs it, however the row ended. */
  end(row: HandOverRow, ended: HandOverEnding, answerSeq: number, tell: boolean): void;
}

/** `HandOvers.posted`. */
export function noteWritten(
  { deps, repo, tasks, end }: Writer,
  side: Side,
  sessionId: string,
  messageId: string,
): void {
  const { agentId, threadId } = side;
  const rows = repo.of(agentId, threadId);
  const last = rows.at(-1);
  if (!last) return;
  const { messaging, sessions } = deps;
  const said = messaging.said(threadId, agentId);
  const word = said.find((m) => m.id === messageId);
  if (!word) return;
  const { active } = sessions.verify(agentId, sessionId);
  const owns = sessions.ownerOf(threadId, agentId) === sessionId;
  const { ends, late, stops, takes } = effectOf(rows, { id: sessionId, active, owns }, word);
  if (takes) tasks.takeOn(last);
  if (stops) repo.stop(agentId, threadId);
  if (late) repo.answerLate(late.id, word.seq);
  if (ends === 'answered') {
    // Only what the session had read: anything newer still has to reach the window.
    const read = answeredUpTo(messaging, side, said, Math.min(last.read_seq, word.seq));
    if (read) messaging.markRead(agentId, [read.id]);
    sessions.decided(agentId, threadId);
  }
  // The window may be answering that question itself by now.
  const tell = late !== null && !owns && !tasks.over(last);
  // Nobody does a declined task until the window knows.
  if (ends) end(last, ends, word.seq, tell || last.task_id !== null);
  else if (tell) tellAgent(deps, side);
}

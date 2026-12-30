import type { MeshMessage, RpcMethodName, RpcParams, RpcResult } from '@cosmicwave/protocol';
import type { CallContext } from '../../contracts';
import { internalId } from '../../core/ids';
import { isAnswer } from '../hand-overs/answers';
import { claimsWhenInactive, claimTargets } from './claims';
import { heldQuestion } from './held-question';
import { claimedThread, claimThread } from './ownership';
import type { SessionsRepo } from './sessions.repo';
import type { SessionsDeps } from './sessions.service';

/**
 * Agent callers with a verified session only. Never moves work another open session owns. The claims
 * come first, then what the message does to a hand-over, all in the call's own transaction.
 */
export function recordClaims(
  repo: SessionsRepo,
  deps: SessionsDeps,
  at: string,
  call: CallContext,
  method: RpcMethodName,
  params: unknown,
  result: unknown,
): void {
  const { session: sessionId } = call;
  if (call.caller.kind !== 'agent' || !sessionId) return;
  const inactive = repo.get(sessionId)?.active !== 1;
  for (const target of claimTargets(method, params, result)) {
    const threadId = claimedThread(target, deps);
    if (threadId === null) continue;
    if (inactive && !claimsWhenInactive(method, deps.messaging.thread(threadId).kind)) continue;
    const by = { agentId: call.caller.id, sessionId, threadId, at };
    claim(repo, deps, call, by, inactive);
    if (inactive && method === 'message.send') {
      markAnswered(repo, deps, by, params as RpcParams<'message.send'>);
    }
  }
  if (method === 'message.send') {
    const { threadId, messageId } = result as RpcResult<'message.send'>;
    const thread = internalId('thread', threadId);
    deps.handOvers?.()?.posted(call.caller.id, sessionId, thread, messageId);
  }
}

type By = { agentId: string; sessionId: string; threadId: number; at: string };

/**
 * In a thread that was ever handed over, a private session claims nothing, whichever session it was
 * handed to: it answers there for the window. Only `take` makes such a thread its own, or that the
 * thread is a question it holds anyway.
 */
function claim(
  repo: SessionsRepo,
  deps: SessionsDeps,
  call: CallContext,
  by: By,
  inactive: boolean,
): void {
  const { agentId, threadId } = by;
  const handOvers = deps.handOvers?.();
  if (!inactive || !handOvers?.ever(agentId, threadId) || holdsAnyway(repo, deps, by)) {
    const note = claimThread(repo, by);
    if (note) call.notes.push(note);
  }
}

/**
 * Marks a teammate's question read once this session answered it. Not for a progress report: when
 * the session then closed, the question would reach nobody. Only in a thread the session now owns
 * (claimThread never moves it from another open session), and only the opening, not a follow-up the
 * session may not have seen.
 */
function markAnswered(
  repo: SessionsRepo,
  deps: SessionsDeps,
  by: By,
  { kind, status }: RpcParams<'message.send'>,
): void {
  if (repo.owner(by.threadId, by.agentId) !== by.sessionId) return;
  const word = {
    mine: true,
    messageKind: kind,
    status: kind === 'reply' ? (status ?? null) : null,
  };
  if (!isAnswer(word)) return;
  const question = questionUnder(repo, deps, by);
  if (question) deps.messaging.markRead(by.agentId, [question.id]);
}

/** The thread waits for this session as the owner of its parent, handed over before or not. */
function holdsAnyway(repo: SessionsRepo, deps: SessionsDeps, by: By): boolean {
  return (
    repo.owner(by.threadId, by.agentId) === null &&
    !deps.handOvers?.()?.open(by.agentId, by.threadId) &&
    questionUnder(repo, deps, by) !== null
  );
}

/**
 * The opening of a teammate's question under a thread this session owns. A private session that
 * claims such a question, by answering in it, marks it read: its reads left it unread (ADR 0018).
 * Decided here, not by the routing chain, so it holds even if the mesh window went away since the
 * session read the question.
 */
function questionUnder(repo: SessionsRepo, deps: SessionsDeps, by: By): MeshMessage | null {
  const thread = deps.messaging.thread(by.threadId);
  if (thread.parentId === null) return null;
  if (repo.owner(thread.parentId, by.agentId) !== by.sessionId) return null;
  const opening = deps.messaging.opening(by.threadId);
  return opening && heldQuestion(thread, opening) ? opening : null;
}

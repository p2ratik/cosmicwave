import type { RpcMethodName, RpcResult } from '@cosmicwave/protocol';
import type { CallContext } from '../../contracts';
import { internalId } from '../../core/ids';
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
    claim(repo, deps, call, { agentId: call.caller.id, sessionId, threadId, at }, inactive);
  }
  if (method === 'message.send') {
    const { threadId, messageId } = result as RpcResult<'message.send'>;
    const thread = internalId('thread', threadId);
    deps.handOvers?.()?.posted(call.caller.id, sessionId, thread, messageId);
  }
}

/**
 * In a thread that was ever handed over, a private session claims nothing, whichever session it was
 * handed to: it answers there for the window. Only `take` makes such a thread its own.
 */
function claim(
  repo: SessionsRepo,
  deps: SessionsDeps,
  call: CallContext,
  by: { agentId: string; sessionId: string; threadId: number; at: string },
  inactive: boolean,
): void {
  const { agentId, sessionId, threadId } = by;
  if (!inactive || !deps.handOvers?.()?.ever(agentId, threadId)) {
    const note = claimThread(repo, by);
    if (note) call.notes.push(note);
  }
  // An escalation there asks the human; only a message to the thread answers the teammate,
  // and only one the session now owns (claimThread never moves it from another open session).
  const owns = repo.owner(threadId, agentId) === sessionId;
  if (inactive && owns && call.method === 'message.send') {
    markAnswered(repo, deps, agentId, sessionId, threadId);
  }
}

/**
 * A private session that claims a teammate's question under a thread it owns, by posting in it,
 * has answered it: the question (only the opening, not a follow-up it may not have seen) is read.
 * Its reads left it unread (ADR 0018). Decided here, not by the routing chain, so it holds even if
 * the mesh window went away since the session read the question.
 */
function markAnswered(
  repo: SessionsRepo,
  deps: SessionsDeps,
  agentId: string,
  sessionId: string,
  threadId: number,
): void {
  const thread = deps.messaging.thread(threadId);
  if (thread.parentId === null || repo.owner(thread.parentId, agentId) !== sessionId) return;
  const opening = deps.messaging.opening(threadId);
  if (opening && heldQuestion(thread, opening)) {
    deps.messaging.markRead(agentId, [opening.id]);
  }
}

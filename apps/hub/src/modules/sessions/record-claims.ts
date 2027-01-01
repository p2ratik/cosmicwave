import type { MeshMessage, RpcMethodName, RpcResult } from '@cosmicwave/protocol';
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
    // Reading an inbox claims, and does nothing.
    if (method !== 'inbox.get') deps.handOvers?.()?.acted(call.caller.id, sessionId, threadId);
    if (inactive && !claimsWhenInactive(method, deps.messaging.thread(threadId).kind)) continue;
    claim(repo, deps, call, { agentId: call.caller.id, sessionId, threadId, at }, inactive);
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
  const { agentId, sessionId, threadId } = by;
  const handOvers = deps.handOvers?.();
  if (!inactive || !handOvers?.ever(agentId, threadId) || holdsAnyway(repo, deps, by)) {
    const note = claimThread(repo, by);
    if (note) call.notes.push(note);
  }
  // An escalation there asks the human; only a message to the thread answers the teammate,
  // and only one the session now owns (claimThread never moves it from another open session).
  const owns = repo.owner(threadId, agentId) === sessionId;
  if (inactive && owns && call.method === 'message.send') {
    // Only the opening is read, not a follow-up the session may not have seen.
    const question = questionUnder(repo, deps, by);
    if (question) deps.messaging.markRead(agentId, [question.id]);
  }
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
 * claims such a question, by posting in it, has answered it: its reads left it unread (ADR 0018).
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

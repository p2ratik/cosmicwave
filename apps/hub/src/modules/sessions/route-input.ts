import type { ReleasedMarker } from '@cosmicwave/protocol';
import type { ThreadHolder } from '../../contracts';
import { heldQuestion } from './held-question';
import { toRouteSession } from './mappers';
import { chainOwner, handedSession, type RouteInput, takesReleased } from './routing';
import type { SessionsRepo } from './sessions.repo';
import type { SessionsDeps } from './sessions.service';

/**
 * Routing's view of a thread: the agent's open sessions and the owner chain; no sender pick and
 * no `released` marker (`releasedMarker` adds it when routing a delivery).
 */
export function routeInput(
  repo: SessionsRepo,
  deps: SessionsDeps,
  agentId: string,
  threadId: number,
  taskId: number | null,
): RouteInput {
  const owner = (id: number | null) => (id === null ? null : repo.owner(id, agentId));
  const task = taskId === null ? null : deps.locate(taskId);
  const thread = deps.messaging.thread(threadId);
  const parentOwner = owner(thread.parentId);
  // Read only when it can matter: with a parent owner to hold the question.
  const opening = parentOwner === null ? null : deps.messaging.opening(threadId);
  const sessions = repo.listLive(agentId).map(toRouteSession);
  return {
    sessions,
    // Asked only when it can matter: with a private session that could hold it.
    handedTo: sessions.some((s) => !s.active)
      ? (deps.handOvers?.()?.open(agentId, threadId)?.sessionId ?? null)
      : null,
    threadOwner: owner(threadId),
    parentOwner,
    taskOwner: task && task.threadId !== threadId ? owner(task.threadId) : null,
    picked: null,
    repo: task?.repo ?? null,
    released: null,
    heldQuestion: opening !== null && heldQuestion(thread, opening),
  };
}

/**
 * The session that holds the thread for the agent now, whether by a hand-over, and whether its read
 * leaves the thread unread: a private session that does not own the thread, or that owns it by a
 * word that did not answer the question asked under its own thread.
 */
export function threadHolder(
  repo: SessionsRepo,
  deps: SessionsDeps,
  agentId: string,
  threadId: number,
): ThreadHolder | null {
  const input = routeInput(repo, deps, agentId, threadId, deps.messaging.thread(threadId).taskId);
  const session = chainOwner(input)?.session;
  if (!session) return null;
  const unanswered = () => {
    if (!input.heldQuestion || input.parentOwner !== session.id) return false;
    const opening = deps.messaging.opening(threadId);
    return opening !== null && !deps.messaging.isRead(agentId, opening.id);
  };
  return {
    sessionId: session.id,
    // The session it is handed to comes first in the chain, so if there is one, it is this one.
    handedOver: handedSession(input) !== undefined,
    question: !session.active && (input.threadOwner !== session.id || unanswered()),
  };
}

/** Only an unowned thread whose latest releaser closed private had an asker that's gone. */
export function releasedMarker(
  repo: SessionsRepo,
  agentId: string,
  threadId: number,
  threadOwner: string | null,
): ReleasedMarker | null {
  const by = threadOwner === null ? repo.releasedBy(agentId, threadId) : undefined;
  if (by?.private_at_close !== 1) return null;
  return { bySession: by.id, closedAt: by.closed_at, claudeSessionId: by.claude_session_id };
}

/**
 * The marker a read of the thread by `sessionId` shows, as its push carries it: only for an
 * active 0.6.0 mesh window (push or pull), and only while no session holds the thread.
 */
export function releasedForRead(
  repo: SessionsRepo,
  deps: SessionsDeps,
  agentId: string,
  sessionId: string,
  threadId: number,
): ReleasedMarker | null {
  const input = routeInput(repo, deps, agentId, threadId, deps.messaging.thread(threadId).taskId);
  const self = input.sessions.find((s) => s.id === sessionId);
  if (!self?.active || !takesReleased(self) || chainOwner(input)) return null;
  return releasedMarker(repo, agentId, threadId, input.threadOwner);
}

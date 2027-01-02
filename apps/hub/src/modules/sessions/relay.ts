import { parseId } from '@cosmicwave/common';
import type { SessionDelivery } from '@cosmicwave/protocol';
import { internalId } from '../../core/ids';
import { routeInput } from './route-input';
import { chainOwner, handedSession, type RouteSession, relayWindow } from './routing';
import type { SessionsRepo } from './sessions.repo';
import type { SessionsDeps } from './sessions.service';

export interface RelayInput {
  message: Pick<SessionDelivery, 'kind' | 'trust' | 'class' | 'from'>;
  /** The session the routing chain says holds the thread (`chainOwner`), if any. */
  holder: string | null;
  /** `RouteInput.heldQuestion`: a teammate's question under a held parent, whose `ask` relays too. */
  heldQuestion: boolean;
  /** The agent's non-closed sessions. */
  sessions: RouteSession[];
}

export interface RelayTarget {
  windowId: string;
  forSession: string;
  reason: string;
}

/**
 * Whether a waiting message wakes the private session holding its thread through the mesh window
 * (spec §4.1): an action reply, or the ask of a held question (decision 2), from a teammate or a
 * human, not external, for a thread held by an inactive, live session, with a ready push mesh
 * window on RELAY_MIN_VERSION or later (the longest-active one). Pure.
 */
export function relayTarget({
  message,
  holder,
  heldQuestion,
  sessions,
}: RelayInput): RelayTarget | null {
  const { kind, class: cls, trust, from } = message;
  if (kind !== 'reply' && !(kind === 'ask' && heldQuestion)) return null;
  if (cls !== 'action' || trust === 'external') return null;
  if (from.kind !== 'agent' && from.kind !== 'human') return null;
  const owner = sessions.find((s) => s.id === holder);
  if (!owner || owner.active || owner.liveness !== 'live') return null;
  const win = relayWindow(sessions);
  if (!win) return null;
  return {
    windowId: win.id,
    forSession: owner.id,
    reason: `relay to ${win.id} for inactive ${owner.id}`,
  };
}

/**
 * `relayTarget` over the thread as routing sees it now (the same task ref as `route`). None for a
 * thread that waits for the session it is handed to: a hand-over has its own pointer, and a second
 * would repeat it.
 */
export function relayFor(
  repo: SessionsRepo,
  deps: SessionsDeps,
  agentId: string,
  message: SessionDelivery,
): RelayTarget | null {
  const taskId = message.refs.taskId ? parseId('task', message.refs.taskId) : null;
  const input = routeInput(repo, deps, agentId, internalId('thread', message.threadId), taskId);
  if (handedSession(input)) return null;
  return relayTarget({
    message,
    holder: chainOwner(input)?.session.id ?? null,
    heldQuestion: input.heldQuestion,
    sessions: input.sessions,
  });
}

const markKey = (agentId: string, threadId: string) => `${agentId} ${threadId}`;

/**
 * The pointers sent per (agent, thread, asking session), so the window is told once until the
 * owner reads the thread.
 */
// ponytail: in memory; a hub restart may send one duplicate pointer per pending thread (the read is idempotent). A table if that ever matters.
export class RelayMarks {
  readonly #sent = new Map<string, Set<string>>();

  has(agentId: string, threadId: string, sessionId: string): boolean {
    return this.#sent.get(markKey(agentId, threadId))?.has(sessionId) ?? false;
  }

  set(agentId: string, threadId: string, sessionId: string): void {
    const key = markKey(agentId, threadId);
    this.#sent.set(key, (this.#sent.get(key) ?? new Set()).add(sessionId));
  }

  /** One session's mark only: its request failed, so the next flush sends it again. */
  delete(agentId: string, threadId: string, sessionId: string): void {
    this.#sent.get(markKey(agentId, threadId))?.delete(sessionId);
  }

  clearThread(agentId: string, threadId: string): void {
    this.#sent.delete(markKey(agentId, threadId));
  }
}

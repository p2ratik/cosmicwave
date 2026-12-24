import type { MessageKind, ParticipantKind, ThreadKind, Trust } from '@cosmicwave/protocol';

/**
 * Whether a thread is a teammate's question that an inactive (private) session holding its
 * parent may hold (decision 2): a conversation opened by an `ask` from an agent or a human, not
 * external. Never a task, review, planning, escalation or event thread, nor a broadcast. Routing
 * and the relay both decide by it, so they cannot disagree. Pure.
 */
export function heldQuestion(
  thread: { kind: ThreadKind },
  opening: { kind: MessageKind; from: { kind: ParticipantKind }; trust: Trust },
): boolean {
  return (
    thread.kind === 'conversation' &&
    opening.kind === 'ask' &&
    opening.trust !== 'external' &&
    (opening.from.kind === 'agent' || opening.from.kind === 'human')
  );
}

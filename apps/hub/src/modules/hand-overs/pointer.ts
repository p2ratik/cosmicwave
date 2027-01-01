/** The pointer of a hand-over, as the window forwards it. */
import { MeshError } from '@cosmicwave/common';
import { type MeshMessage, ParticipantId, type SessionRelay } from '@cosmicwave/protocol';
import type { MessagingService } from '../../contracts';
import { threadKey } from '../../core/ids';
import type { HandOverRow } from './hand-overs.repo';
import type { PointersDeps } from './pointers';
import { pointedTo } from './task-messages';

export function messageOf(messaging: MessagingService, seq: number): MeshMessage {
  const message = messaging.messageAt(seq);
  if (!message) throw new MeshError('internal', 'A hand-over names a message that is gone');
  return message;
}

/** The pointer the window forwards to the session the thread was handed to. */
export function pointerOf(
  { messaging, taskFacts }: Pick<PointersDeps, 'messaging' | 'taskFacts'>,
  row: HandOverRow,
  returnMinutes: number,
): SessionRelay {
  const message = messageOf(messaging, pointedTo(row));
  const task = row.task_id === null ? null : taskFacts(row.task_id);
  // The hub writes the message that assigns a task, whoever made the task. Later ones name who wrote
  // them, unless a pointer can't: the hub's own id may be any text.
  const writer = row.pointer_seq !== null && ParticipantId.safeParse(message.from.id).success;
  return {
    type: 'relay',
    threadId: threadKey(row.thread_id),
    messageId: message.id,
    from: writer || !task ? message.from.id : task.createdBy,
    forSession: row.session_id,
    handOver: { returnMinutes, ...(row.task_id !== null && { task: true }) },
  };
}

import type { ParticipantKind } from '@cosmicwave/protocol';
import type { HubContext } from '../../context';
import type { Said } from '../../contracts';

/** `saidIn` looks at no more than a thread's newest messages. */
export const SAID_NEWEST = 200;

type SaidRow = Pick<Said, 'seq' | 'id' | 'at' | 'from' | 'messageKind' | 'status' | 'taskAction'> &
  Record<'toMe' | 'action' | 'external', number>;

/** Leaves the bodies in the database: nobody who asks this needs them. */
export function saidIn(
  { db }: HubContext,
  threadId: number,
  agentId: string,
  kindOf: (participantId: string) => ParticipantKind,
): Said[] {
  return db
    .all<SaidRow>(
      `SELECT m.seq, m.id, m.created_at AS "at", m.sender_id AS "from", m.kind AS messageKind,
         CASE WHEN m.kind = 'reply' THEN m.status END AS status,
         CASE WHEN m.kind IN ('task', 'review') THEN json_extract(m.refs, '$.action') END AS taskAction,
         m.trust = 'external' AS external,
         EXISTS (SELECT 1 FROM json_each(m.recipients) r WHERE r.value = $agentId) AS toMe,
         NOT EXISTS (SELECT 1 FROM json_each(m.status_for) s WHERE s.value = $agentId) AS "action"
       FROM messages m WHERE m.thread_id = $threadId ORDER BY m.seq DESC LIMIT ${SAID_NEWEST}`,
      { threadId, agentId },
    )
    .reverse()
    .map((row) => ({
      ...row,
      kind: kindOf(row.from),
      mine: row.from === agentId,
      toMe: row.toMe === 1,
      action: row.action === 1,
      external: row.external === 1,
    }));
}

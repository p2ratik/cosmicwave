/**
 * What `hand_overs` keeps about a task that was handed over. All empty in the rows from before:
 * - `task_id`: the task; empty for a question.
 * - `taken_at`: when the session took the task on. From then on `due_at` no longer counts.
 * - `pointer_seq`: the newest message the session got a pointer to.
 * `hand_overs_choice` leaves out the hub's rows of a task: one for each private session that took it.
 */
export const MIGRATION_017 = `
ALTER TABLE hand_overs ADD COLUMN task_id INTEGER;
ALTER TABLE hand_overs ADD COLUMN taken_at TEXT;
ALTER TABLE hand_overs ADD COLUMN pointer_seq INTEGER;
DROP INDEX hand_overs_choice;
CREATE UNIQUE INDEX hand_overs_choice ON hand_overs(agent_id, message_seq, passed_by)
  WHERE (passed_by = 'hub' AND task_id IS NULL)
    OR (passed_by = 'window' AND (ended IS NOT 'refused' OR resent = 1));
`;

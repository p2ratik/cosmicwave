/**
 * What `hand_overs` keeps about a task that was handed over. All empty in the rows from before:
 * - `task_id`: the task; empty for a question.
 * - `taken_at`: when the session took the task on. From then on `due_at` no longer counts.
 * - `pointer_seq`: the newest message the session got a pointer to.
 */
export const MIGRATION_017 = `
ALTER TABLE hand_overs ADD COLUMN task_id INTEGER;
ALTER TABLE hand_overs ADD COLUMN taken_at TEXT;
ALTER TABLE hand_overs ADD COLUMN pointer_seq INTEGER;
`;

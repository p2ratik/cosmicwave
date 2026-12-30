/**
 * Threads an agent's mesh window (or the hub, for what came after) handed to one of the agent's
 * private sessions: one row per message handed over, at most one of them open per thread and agent.
 * - `session_id` has no foreign key: closed sessions are pruned, and a row outlives its session so
 *   that "was this thread ever handed over" keeps its answer.
 * - `ended` has no CHECK: SQLite cannot change one without building the table again. The repo
 *   refuses an ending that is not in HAND_OVER_ENDINGS.
 * - `pointer_at` empty: the window is still owed this row's pointer. `withdraw`: it must drop one.
 * - `read_seq` is how far the session has read, `answer_seq` this agent's message that closed the row.
 * - `stopped`: this agent spoke or took the thread elsewhere since, so nothing more follows this row.
 */
export const MIGRATION_014 = `
CREATE TABLE hand_overs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_id TEXT NOT NULL,
  thread_id INTEGER NOT NULL REFERENCES threads(id),
  message_seq INTEGER NOT NULL REFERENCES messages(seq),
  session_id TEXT NOT NULL,
  passed_by TEXT NOT NULL CHECK (passed_by IN ('window', 'hub')),
  created_at TEXT NOT NULL,
  due_at TEXT NOT NULL,
  pointer_at TEXT,
  read_seq INTEGER NOT NULL DEFAULT 0,
  answer_seq INTEGER,
  ended_at TEXT,
  ended TEXT,
  stopped INTEGER NOT NULL DEFAULT 0 CHECK (stopped IN (0, 1)),
  withdraw INTEGER NOT NULL DEFAULT 0 CHECK (withdraw IN (0, 1)),
  UNIQUE (agent_id, message_seq, passed_by),
  CHECK ((ended_at IS NULL) = (ended IS NULL))
);
CREATE UNIQUE INDEX hand_overs_open ON hand_overs(agent_id, thread_id) WHERE ended_at IS NULL;
CREATE INDEX hand_overs_thread ON hand_overs(agent_id, thread_id, id);
CREATE INDEX hand_overs_withdraw ON hand_overs(agent_id) WHERE withdraw = 1;
`;

import type { Said } from '../contracts';
import type { HandOverRow } from '../modules/hand-overs/hand-overs.repo';
import type { RouteSession } from '../modules/sessions/routing';

/** Minutes after 09:00, as the database stores a time. */
export const minute = (n: number): string => new Date(Date.UTC(2026, 9, 16, 9, n)).toISOString();

/** alice-agent's word to bob-agent, said in minute `seq`. */
export const theirs = (seq: number, more: Partial<Said> = {}): Said => ({
  seq,
  id: `msg-${seq}`,
  at: minute(seq),
  from: 'alice-agent',
  kind: 'agent',
  mine: false,
  toMe: true,
  action: true,
  external: false,
  messageKind: 'reply',
  status: null,
  taskAction: null,
  ...more,
});

/** bob-agent's own word, whichever of its sessions wrote it. */
export const ours = (seq: number, more: Partial<Said> = {}): Said =>
  theirs(seq, { from: 'bob-agent', mine: true, toMe: false, ...more });

/** An open row for message 1, handed to `s-private` by the window in that minute. */
export const handOver = (more: Partial<HandOverRow> = {}): HandOverRow => ({
  id: 1,
  agent_id: 'bob-agent',
  thread_id: 1,
  message_seq: 1,
  session_id: 's-private',
  passed_by: 'window',
  created_at: minute(1),
  due_at: minute(31),
  pointer_at: minute(1),
  read_seq: 0,
  answer_seq: null,
  ended_at: null,
  ended: null,
  stopped: 0,
  withdraw: 0,
  resent: 0,
  task_id: null,
  taken_at: null,
  pointer_seq: null,
  ...more,
});

export const privateSession = (more: Partial<RouteSession> = {}): RouteSession => ({
  id: 's-private',
  active: false,
  liveness: 'live',
  delivery: 'push',
  repo: null,
  activatedAt: null,
  meshWindow: false,
  clientVersion: '0.10.0',
  ...more,
});

export const windowSession = (more: Partial<RouteSession> = {}): RouteSession =>
  privateSession({
    id: 's-window',
    active: true,
    activatedAt: minute(0),
    meshWindow: true,
    ...more,
  });

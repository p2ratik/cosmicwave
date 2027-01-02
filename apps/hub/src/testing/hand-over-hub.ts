import { createLogger, ManualClock } from '@cosmicwave/common';
import type { HubEvent, RpcParams, RpcResult, ThreadKind } from '@cosmicwave/protocol';
import { createHub } from '../app';
import type { PostInput } from '../contracts';
import type { HandOverRow } from '../modules/hand-overs/hand-overs.repo';
import { MemoryPorts } from '../ports';
import { testTeamConfig } from './fixtures';

/** Who calls, when it is not bob's mesh window as itself. */
export interface As {
  caller?: string;
  actAs?: string;
  /** Null sends none. */
  session?: string | null;
  idempotencyKey?: string;
}

/**
 * The whole hub without NATS, called through its router: bob-agent has a mesh window `w` and a
 * private session `p`, and alice-agent asks. Every session has the plugin `version` unless it says
 * otherwise. The caller stops `hub`.
 */
export async function createHandOverHub(
  overrides: Record<string, unknown> = {},
  version = '0.10.0',
) {
  const ports = new MemoryPorts();
  const clock = new ManualClock('2026-10-16T09:00:00.000Z');
  const hub = await createHub({
    loaded: testTeamConfig({ hub: { http: { enabled: false } }, ...overrides }),
    dataDir: ':memory:',
    nats: null,
    ports: { delivery: ports, events: ports },
    clock,
    logger: createLogger('hub-test', { level: 'silent', destination: 'stderr' }),
  });
  await hub.start();
  const { messaging, sessions } = hub.services;
  const { db } = hub.context;

  const session = async (agent = 'bob-agent', hello: Partial<RpcParams<'session.hello'>> = {}) => {
    const params = { clientVersion: version, ...hello };
    const said = await hub.dispatch({ caller: agent, method: 'session.hello' }, params);
    return (said as RpcResult<'session.hello'>).sessionId;
  };
  const activate = (id: string, agent = 'bob-agent') => {
    sessions.activate(agent, id, 'a topic');
    return id;
  };
  const w = activate(await session('bob-agent', { meshWindow: true }));
  const p = await session();

  const thread = (kind: ThreadKind = 'conversation', parentThreadId: number | null = null) =>
    messaging.createThread({
      kind,
      subject: 'x',
      createdBy: 'alice-agent',
      participants: ['bob-agent'],
      parentThreadId,
    }).id;
  let n = 0;
  /** Posts a question from alice-agent; the message and its place among all messages. */
  const ask = (threadId: number, more: Partial<PostInput> = {}) => {
    const { message } = messaging.post({
      threadId,
      senderId: 'alice-agent',
      kind: 'ask',
      body: `q${++n}`,
      ...more,
    });
    const seq = db.get<{ seq: number }>('SELECT seq FROM messages WHERE id = $id', {
      id: message.id,
    })?.seq;
    return { ...message, seq: seq ?? 0 };
  };

  const call = (method: string, params: unknown, as: As = {}) => {
    const from = as.session === undefined ? w : as.session;
    return hub.dispatch(
      {
        caller: as.caller ?? 'bob-agent',
        method,
        ...(from === null ? {} : { session: from }),
        ...(as.actAs ? { actAs: as.actAs } : {}),
        ...(as.idempotencyKey ? { idempotencyKey: as.idempotencyKey } : {}),
      },
      params,
    );
  };
  type Params = Omit<RpcParams<'session.hand_over'>, 'threadId'>;
  const handOver = (threadId: number, params: Params = {}, as?: As) =>
    call('session.hand_over', { threadId: `thr-${threadId}`, ...params }, as) as Promise<
      RpcResult<'session.hand_over'>
    >;
  const undo = (threadId: number, as?: As) =>
    call('session.hand_over_undo', { threadId: `thr-${threadId}` }, as);

  const rows = () => db.all<HandOverRow>('SELECT * FROM hand_overs ORDER BY id');
  const lines = () =>
    db.all<{ thread_id: number; sender_id: string; body: string; recipients: string }>(
      "SELECT * FROM messages WHERE kind = 'system' ORDER BY seq",
    );
  const events = () => {
    hub.context.events.flush();
    return db
      .all<{ body: string }>('SELECT body FROM events ORDER BY rowid')
      .map((r) => JSON.parse(r.body) as HubEvent)
      .filter((e) => e.kind === 'hand_over');
  };
  return {
    hub,
    ports,
    clock,
    db,
    messaging,
    sessions,
    w,
    p,
    session,
    activate,
    thread,
    ask,
    call,
    handOver,
    undo,
    rows,
    lines,
    events,
  };
}

export type HandOverHub = Awaited<ReturnType<typeof createHandOverHub>>;

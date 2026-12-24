import { type Logger, ManualClock } from '@cosmicwave/common';
import type { RpcParamsInput, RpcResult } from '@cosmicwave/protocol';
import { afterEach } from 'vitest';
import { createHub, type Hub } from '../../app';
import { internalId } from '../../core/ids';
import { MemoryPorts } from '../../ports';
import { testTeamConfig } from '../../testing/fixtures';

export type Params = RpcParamsInput<'thread.search'>;
type Result = RpcResult<'thread.search'>;

let hub: Hub | null = null;
afterEach(async () => {
  await hub?.stop();
  hub = null;
});

/** The whole hub in memory, without NATS: real registration, router, sessions and limits. */
export async function startSearch(limits: Record<string, number> = {}) {
  const logged: unknown[] = [];
  const record = (...args: unknown[]) => logged.push(args);
  const logger = {
    ...{ trace: record, debug: record, info: record, warn: record, error: record, fatal: record },
    child: () => logger,
  } as unknown as Logger;
  const ports = new MemoryPorts();
  const h = await createHub({
    loaded: testTeamConfig({ hub: { http: { enabled: false } }, limits }),
    dataDir: ':memory:',
    nats: null,
    ports: { delivery: ports, events: ports },
    clock: new ManualClock('2026-10-16T09:00:00.000Z'),
    logger,
  });
  hub = h;
  const { messaging, sessions } = h.services;
  const open = (agent: string) =>
    sessions.open(agent, { clientVersion: '0.8.0', repo: 'acme/api' }).session.id;
  const thread = (subject: string, body: string | null = null, from = 'alice-agent') => {
    const other = from === 'carol-agent' ? 'alice-agent' : 'carol-agent';
    const { id } = messaging.createThread({
      kind: 'conversation',
      subject,
      createdBy: from,
      participants: [other],
    });
    if (body !== null) messaging.post({ threadId: id, senderId: from, kind: 'ask', body });
    return id;
  };
  const searchAs = (
    caller: string,
    session: string | null,
    params: Params,
    more: { actAs?: string; idempotencyKey?: string } = {},
  ) =>
    h.dispatch(
      { caller, method: 'thread.search', ...(session ? { session } : {}), ...more },
      params,
    ) as Promise<Result>;
  const bob = open('bob-agent');
  const search = (params: Params) => searchAs('bob-agent', bob, params);
  return { h, messaging, sessions, logged, open, thread, bob, search, searchAs };
}

export const ids = (r: Result) => r.threads.map((t) => internalId('thread', t.thread.id));

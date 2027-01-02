import { randomUUID } from 'node:crypto';
import { connectBus, RpcClient } from '@cosmicwave/bus';
import { createLogger, type Logger } from '@cosmicwave/common';
import type { HandOverLevel } from '@cosmicwave/common/hand-over';
import {
  inboxPrefix,
  type RpcMethodName,
  type RpcParams,
  type RpcParamsInput,
  type RpcResult,
  type SessionAck,
  type SessionDelivery,
  SessionInbound,
  type SessionRelay,
  subjects,
} from '@cosmicwave/protocol';
import { vi } from 'vitest';
import { actAs } from '../../apps/discord-bridge/src/rpc';
import { createHub, type Hub } from '../../apps/hub/src/app';
import { testTeamConfig } from '../../apps/hub/src/testing/fixtures';

/** Helpers for the hand-over e2e files: the hub over a folder it can restart on, and raw clients. */

export const NATS = process.env.COSMICWAVE_TEST_NATS ?? '';

/** The hub's fixed words in a thread (apps/hub/src/modules/hand-overs/endings.ts), for Bob. */
export const PASSED_ON = "Bob's window passed this on. The answer comes here.";
export const NO_ANSWER = 'No answer yet; this waits for Bob.';
export const TASK_PASSED_ON = "Bob's window passed this task on. Updates come here.";
export const SESSION_CLOSED = 'The session doing this has closed; this waits for Bob.';
export const TASK_WAITS = 'This task waits for Bob now.';
export const NEEDS_YOU = 'This thread needs you again. Read it before you answer.';

/** A hub that ticks each second; over the same `dataDir` it is the next one after a restart. */
export async function startHub(
  prefix: string,
  dataDir: string,
  { level = 'answer', logger }: { level?: HandOverLevel; logger?: Logger } = {},
): Promise<Hub> {
  const hub = await createHub({
    loaded: testTeamConfig({
      mesh: { name: 'hand-over-e2e', prefix },
      hub: { http: { enabled: false }, tickSeconds: 1 },
      handOver: { level },
      // A file runs dozens of sessions of one agent within a minute.
      limits: { rpcBurst: 1000 },
    }),
    dataDir,
    nats: { servers: [NATS] },
    logger: logger ?? createLogger('hand-over-hub', { level: 'error', destination: 'stderr' }),
  });
  await hub.start();
  return hub;
}

/** A schema for what the hub sends a session: this version's, or an older plugin's. */
interface InboundSchema {
  parse(value: unknown): unknown;
}

/**
 * One plugin process as the hub sees it, without the plugin: a connection, a hub session and its
 * subject. It takes every delivery, says yes to every pointer and withdrawal, and keeps them all.
 */
export async function wireSession(
  prefix: string,
  agentId: string,
  hello: Partial<RpcParams<'session.hello'>> = {},
  inbound: InboundSchema = SessionInbound,
) {
  const nc = await connectBus({
    servers: [NATS],
    name: `wire-${agentId}`,
    inboxPrefix: inboxPrefix(agentId),
  });
  const rpc = new RpcClient(nc, prefix, agentId, 10_000);
  const { sessionId: id } = await rpc.call('session.hello', { clientVersion: '0.10.0', ...hello });
  const got: SessionDelivery[] = [];
  const relays: SessionRelay[] = [];
  const withdrawn: string[] = [];
  let code = '';
  const take = (message: SessionInbound): SessionAck => {
    if (message.type === 'relay') {
      relays.push(message);
      return { delivered: [], forwarded: true, reason: 'forwarded' };
    }
    if (message.type === 'withdraw') {
      withdrawn.push(...message.messageIds);
      return { delivered: [], withdrawn: true };
    }
    if (message.type === 'check') code = message.code;
    if (message.type !== 'deliver') return { delivered: [] };
    // Until a plugin says it showed a status line, that rides along again with later messages.
    const known = (m: SessionDelivery) => m.class === 'status' && got.some((g) => g.id === m.id);
    got.push(...message.messages.filter((m) => !known(m)));
    return { delivered: message.messages.map((m) => m.id) };
  };
  nc.subscribe(subjects(prefix).session(agentId, id), {
    callback: (err, msg) => {
      if (err) throw err;
      // An older plugin's schema decides what it can read; the shape it accepts is this version's.
      msg.respond(JSON.stringify(take(inbound.parse(msg.json()) as SessionInbound)));
    },
  });
  await nc.flush();

  const call = <M extends RpcMethodName>(
    method: M,
    params: RpcParamsInput<M>,
  ): Promise<RpcResult<M>> => rpc.call(method, params, { session: id });
  return {
    id,
    got,
    relays,
    withdrawn,
    call,
    /** The messages it was given in that thread, as text. */
    told: (threadId: string) => got.filter((m) => m.threadId === threadId).map((m) => m.body),
    async activate() {
      await call('session.check', {});
      await call('session.activate', { code, description: 'e2e' });
    },
    ask: (to: string, body: string) => call('message.send', { kind: 'ask', to: [to], body }),
    reply: (threadId: string, body: string) =>
      call('message.send', { kind: 'reply', threadId, body }),
    read: (threadId: string) => call('thread.get', { threadId }),
    handOver: async (threadId: string, sessionId?: string) =>
      (await call('session.hand_over', { threadId, ...(sessionId && { sessionId }) })).passed,
    /** Resolves once a message with that text was delivered here. */
    gets: (body: string) =>
      vi.waitUntil(() => got.find((m) => m.body === body), { timeout: 10_000, interval: 20 }),
    /** Closes the session as an exiting plugin does; safe to repeat. */
    async close() {
      if (nc.isClosed()) return;
      await rpc.call('session.bye', {}, { session: id }).catch(() => undefined);
      await nc.close();
    },
  };
}

/** The Discord bridge, through which the humans speak and act. */
export async function wireBridge(prefix: string) {
  const id = 'discord-bridge';
  const nc = await connectBus({ servers: [NATS], name: id, inboxPrefix: inboxPrefix(id) });
  const rpc = new RpcClient(nc, prefix, id, 10_000);
  return {
    /** That human, in one Discord action of theirs. */
    as: (human: string) => actAs(rpc, human, randomUUID()),
    close: () => nc.close(),
  };
}

export type WireSession = Awaited<ReturnType<typeof wireSession>>;

/**
 * Resolves once the hub has done all it had to do, so that a test can say what did not come. The
 * first tick may be one already under way; what the next one ends, the last one delivers. `calls`
 * asks the hub something as each session: the answer comes after all that the hub sent it before.
 */
export async function ticked(hub: Hub, calls: () => Promise<unknown>): Promise<void> {
  for (let i = 0; i < 3; i++) {
    await hub.tick();
    await calls();
  }
}

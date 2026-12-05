import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connectBus, type NatsConnection } from '@cosmicwave/bus';
import { createLogger } from '@cosmicwave/common';
import { describe, expect, it, vi } from 'vitest';
import { resolveConfig } from './config';
import { HubClient } from './hub';

const missingFile = join(tmpdir(), 'cosmicwave-does-not-exist.json');

vi.mock('@cosmicwave/bus', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@cosmicwave/bus')>()),
  connectBus: vi.fn(),
}));

/** A connected HubClient whose hub answers from `replies`, in order; records request envelopes. */
async function connected(replies: unknown[]) {
  const envelopes: Array<Record<string, unknown>> = [];
  const nc = {
    getServer: () => 'nats://hub.test:4222',
    request: async (_subject: string, data: string) => {
      envelopes.push(JSON.parse(data));
      const reply = replies.shift();
      return { json: () => reply };
    },
  } as unknown as NatsConnection;
  vi.mocked(connectBus).mockResolvedValue(nc);
  const logger = createLogger('test', { level: 'silent', destination: 'stderr' });
  const warn = vi.spyOn(logger, 'warn');
  const config = { agentId: 'alice-agent', servers: [], prefix: 'mesh', heartbeatSeconds: 30 };
  const hub = new HubClient(config, logger);
  hub.connect();
  await hub.whenConnected();
  return { hub, envelopes, warn };
}

const ok = (notes?: string[]) => ({ ok: true, result: { ok: true }, ...(notes ? { notes } : {}) });

describe('HubClient', () => {
  it('puts the hub notes of a call into that call’s sink only', async () => {
    const { hub, envelopes } = await connected([ok(['owned by s-1']), ok(['dropped']), ok()]);
    hub.sessionId = 's-aaaaaaaaaaaa';
    const first: string[] = [];
    const third: string[] = [];
    await hub.call('session.bye', {}, {}, first);
    await hub.call('session.bye', {});
    await hub.call('session.bye', {}, {}, third);
    expect(envelopes.map((e) => e.session)).toEqual(Array(3).fill('s-aaaaaaaaaaaa'));
    expect(first).toEqual(['owned by s-1']);
    expect(third).toEqual([]);
  });

  it('a call made before the hello lands waits for it and carries the session', async () => {
    const { hub, envelopes } = await connected([ok()]);
    const hello = Promise.withResolvers<void>();
    hub.sayHello = () => hello.promise;
    const calling = hub.call('session.bye', {});
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(envelopes).toEqual([]);
    hub.sessionId = 's-aaaaaaaaaaaa';
    hello.resolve();
    await calling;
    expect(envelopes.map((e) => e.session)).toEqual(['s-aaaaaaaaaaaa']);
  });

  it('reports shown messages as seen and only warns when that fails', async () => {
    const { hub, envelopes, warn } = await connected([
      ok(),
      { ok: false, error: { code: 'internal', message: 'disk full' } },
    ]);
    hub.reportSeen(['m1', 'm2']);
    hub.reportSeen([]);
    hub.reportSeen(['m3']);
    await vi.waitFor(() => expect(warn).toHaveBeenCalledOnce());
    expect(envelopes.map((e) => e.params)).toEqual([
      { messageIds: ['m1', 'm2'] },
      { messageIds: ['m3'] },
    ]);
  });

  it('reports a session the hub no longer knows, and still fails the call', async () => {
    const { hub } = await connected([
      {
        ok: false,
        error: { code: 'not_found', message: 'Unknown or closed session s-x; reconnect' },
      },
    ]);
    hub.sessionId = 's-aaaaaaaaaaaa';
    const lost = vi.fn();
    hub.onSessionLost = lost;
    await expect(hub.call('session.bye', {})).rejects.toThrow('Unknown or closed session');
    expect(lost).toHaveBeenCalledOnce();
  });

  // A bye for a session this process already left must not open a session to carry it.
  it('a call naming its session never says hello first, and its loss is not this session’s', async () => {
    const gone = {
      ok: false,
      error: { code: 'not_found', message: 'Unknown or closed session s-x; reconnect' },
    };
    const { hub, envelopes } = await connected([gone, gone]);
    const hello = vi.fn(async () => undefined);
    const lost = vi.fn();
    hub.sayHello = hello;
    hub.onSessionLost = lost;
    const bye = () => hub.call('session.bye', {}, { session: 's-aaaaaaaaaaaa' });
    await expect(bye()).rejects.toThrow('Unknown or closed session');
    expect(hello).not.toHaveBeenCalled();
    // Task 9: with a session of its own, the named one's loss must still not count as this one's.
    hub.sessionId = 's-bbbbbbbbbbbb';
    await expect(bye()).rejects.toThrow('Unknown or closed session');
    expect(envelopes.map((e) => e.session)).toEqual(['s-aaaaaaaaaaaa', 's-aaaaaaaaaaaa']);
    expect(lost).not.toHaveBeenCalled();
  });
});

describe('HubClient.connect, from the settings', () => {
  const enrolled = {
    COSMICWAVE_AGENT_ID: 'alice-agent',
    COSMICWAVE_NATS_URL: 'tls://hub:4222',
    COSMICWAVE_NKEY_SEED: '/keys/alice.nk',
  };

  /** The options the plugin connects with, and the subject of its first call. */
  async function connectWith(env: { COSMICWAVE_ORG?: string }) {
    const subjects: string[] = [];
    const nc = {
      getServer: () => 'tls://hub:4222',
      request: async (subject: string) => {
        subjects.push(subject);
        return { json: () => ok() };
      },
    } as unknown as NatsConnection;
    vi.mocked(connectBus).mockClear().mockResolvedValue(nc);
    const resolved = resolveConfig({ ...enrolled, ...env }, missingFile);
    if (!resolved.ok) throw new Error(resolved.problems.join('; '));
    const logger = createLogger('test', { level: 'silent', destination: 'stderr' });
    const hub = new HubClient(resolved.config, logger);
    hub.connect();
    await hub.whenConnected();
    hub.sessionId = 's-aaaaaaaaaaaa';
    await hub.call('session.bye', {});
    expect(connectBus).toHaveBeenCalledOnce();
    const call = vi.mocked(connectBus).mock.calls[0]?.[0];
    if (!call) throw new Error('the plugin never connected');
    const { logger: _logger, onStatus: _onStatus, ...options } = call;
    return { options, subject: subjects[0] };
  }

  it('connects as it always has when COSMICWAVE_ORG is unset or empty', async () => {
    for (const env of [{}, { COSMICWAVE_ORG: '' }]) {
      expect(await connectWith(env)).toEqual({
        options: {
          servers: ['tls://hub:4222'],
          name: 'cosmicwave-plugin:alice-agent',
          inboxPrefix: '_INBOX_alice-agent',
          credentials: { nkeySeed: '/keys/alice.nk' },
        },
        subject: 'mesh.rpc.alice-agent.session.bye',
      });
    }
  });

  it('with COSMICWAVE_ORG, changes the prefix, the token and the reply address together', async () => {
    expect(await connectWith({ COSMICWAVE_ORG: 'acme' })).toEqual({
      options: {
        servers: ['tls://hub:4222'],
        name: 'cosmicwave-plugin:alice-agent',
        inboxPrefix: '_INBOX.acme.alice-agent',
        credentials: { nkeySeed: '/keys/alice.nk', token: 'org:acme' },
      },
      subject: 'acme.rpc.alice-agent.session.bye',
    });
  });
});

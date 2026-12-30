import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openSession, startSession } from '../session';
import { config, fakeHub, fakeServer, logger } from '../session.fixture';
import { ID, NAME, writeHandOver } from './hand-over.fixture';
import { relayDeps } from './relay-deps';

vi.mock('@cosmicwave/bus', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@cosmicwave/bus')>()),
  connectBus: vi.fn(),
}));

let data: string;
beforeEach(() => {
  data = mkdtempSync(join(tmpdir(), 'cw-relay-deps-'));
  vi.stubEnv('CLAUDE_PLUGIN_DATA', data);
  vi.stubEnv('COSMICWAVE_MESH_WINDOW', '');
  vi.stubEnv('CLAUDE_CONFIG_DIR', '');
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(data, { recursive: true, force: true });
});

const SUBJECT = 'mesh.session.alice-agent.s-aaaaaaaaaaaa';

it("takes the window's own Claude folder: CLAUDE_CONFIG_DIR, else ~/.claude", async () => {
  fakeHub(['s-aaaaaaaaaaaa']);
  const session = await openSession(config, logger);
  session.activation.guardVersion = '0.10.0';
  const push = async () => undefined;
  expect(relayDeps(session, push, logger)).toMatchObject({
    ...{ ownSession: 's-aaaaaaaaaaaa', guardVersion: '0.10.0', home: homedir() },
    configDir: join(homedir(), '.claude'),
  });
  vi.stubEnv('CLAUDE_CONFIG_DIR', data);
  expect(relayDeps(session, push, logger).configDir).toBe(data);
});

/** A running session, and what it answers to a message on its subject. */
async function running() {
  const { listeners } = fakeHub(['s-aaaaaaaaaaaa']);
  const session = await openSession(config, logger);
  const stop = startSession(fakeServer().server, session, logger, 0);
  await vi.waitFor(() => expect(listeners.has(SUBJECT)).toBe(true));
  const ask = (body: unknown) =>
    new Promise<unknown>((resolve) =>
      listeners.get(SUBJECT)?.(null, {
        ...{ subject: SUBJECT, json: () => body },
        respond: (text: string) => resolve(JSON.parse(text)),
      }),
    );
  return { ask, stop };
}

it('a session drops the pointers the hub withdraws, and answers without its folder too', async () => {
  const { ask, stop } = await running();
  const done = { delivered: [], withdrawn: true };
  writeHandOver(data);
  expect(await ask({ type: 'withdraw', messageIds: [ID] })).toEqual(done);
  expect(existsSync(join(data, NAME))).toBe(false);
  rmSync(data, { recursive: true, force: true });
  expect(await ask({ type: 'withdraw', messageIds: [ID] })).toEqual(done);
  await stop();
});

it('a session that is not the window forwards nothing', async () => {
  const { ask, stop } = await running();
  const relay = { type: 'relay', threadId: 'thr-12', messageId: ID, from: 'bob-agent' };
  expect(
    await ask({ ...relay, forSession: 's-bbbbbbbbbbbb', handOver: { returnMinutes: 30 } }),
  ).toEqual({ delivered: [], forwarded: false, reason: 'not the mesh window' });
  await stop();
});

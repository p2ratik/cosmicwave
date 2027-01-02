import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MeshError } from '@cosmicwave/common';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Hub } from '../../apps/hub/src/app';
import {
  HelloResult,
  InboxGetResult,
  ThreadGetResult,
} from '../../packages/protocol/src/released-0.9.0.fixture';
import { laptops, PLUGIN_RUNS, pushed, threadOf } from './hand-over-laptop';
import { startHub } from './hand-over-support';
import type { Agent } from './support';

/**
 * Handing over between this version and 0.9.0, which knows nothing of it: a question then goes to
 * the window and is answered there, as before. NATS (no auth), a hub and bundled plugins over MCP.
 * Needs COSMICWAVE_TEST_NATS=nats://… with JetStream, and a built plugin.
 */
const PREFIX = `hor${Date.now().toString(36)}`;
const QUESTION = 'Does the export retry?';

/** The plugin's bundle as 0.9.0 shipped it, or null without that tag, as in a shallow checkout. */
function releasedServer(): string | null {
  try {
    return execFileSync('git', ['show', 'v0.9.0:plugins/cmw/dist/server.js'], {
      cwd: import.meta.dirname,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    return null;
  }
}
const released = PLUGIN_RUNS ? releasedServer() : null;

const hubIs = vi.hoisted(() => ({ old: false }));

/** While `hubIs.old`, calls are answered as 0.9.0 does: no such method, and none of the new fields. */
vi.mock('@cosmicwave/bus', async (original) => {
  const bus = await original<typeof import('@cosmicwave/bus')>();
  const answers = new Map<string, { parse(value: unknown): unknown }>([
    ['session.hello', HelloResult],
    ['thread.get', ThreadGetResult],
    ['inbox.get', InboxGetResult],
  ]);
  const serveRpc: typeof bus.serveRpc = (nc, dispatch, options) => {
    const old: typeof dispatch = async (ctx, params) => {
      if (ctx.method.startsWith('session.hand_over')) {
        throw new MeshError('not_found', `Unknown method "${ctx.method}"`);
      }
      const result = await dispatch(ctx, params);
      return answers.get(ctx.method)?.parse(result) ?? result;
    };
    return bus.serveRpc(nc, (...call) => (hubIs.old ? old : dispatch)(...call), options);
  };
  return { ...bus, serveRpc };
});

describe.skipIf(!PLUGIN_RUNS)(
  'a question between this version and 0.9.0 (needs COSMICWAVE_TEST_NATS and a built plugin)',
  () => {
    const { alice: spawnAlice, bob, close } = laptops(PREFIX);
    let dir: string;
    let hub: Hub;

    beforeAll(async () => {
      dir = mkdtempSync(join(tmpdir(), 'am-e2e-hand-over-'));
      hub = await startHub(PREFIX, dir);
    }, 30_000);
    afterEach(async () => {
      await close();
      hubIs.old = false;
    });
    afterAll(async () => {
      await hub?.stop();
      if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    });

    /** Alice asks twice, and both times the window gets the question itself and answers it. */
    const asBefore = async (
      alice: Agent,
      win: Agent,
      between: (threadId: string) => Promise<void>,
    ) => {
      const threadId = threadOf(await alice.call('ask', { to: 'bob-agent', text: QUESTION }));
      await win.waitFor((e) => e.content.includes(QUESTION));
      await between(threadId);
      await win.call('reply', { thread_id: threadId, text: 'Three times.' });
      await alice.waitFor((e) => e.content.includes('Three times.'));
      await alice.call('reply', { thread_id: threadId, text: 'And after that?' });
      await win.waitFor((e) => e.content.includes('And after that?'));
      expect(pushed(win, threadId).map((e) => e.meta.kind)).toEqual(['ask', 'reply']);
      expect(hub.context.db.all('SELECT * FROM hand_overs')).toEqual([]);
    };

    it.skipIf(!released)(
      "the released 0.9.0 plugin's window against this hub (needs the tag v0.9.0: skipped in a shallow checkout)",
      async () => {
        const server = join(dir, 'server-0.9.0.mjs');
        writeFileSync(server, released ?? '');
        const laptop = bob();
        const folder = laptop.project();
        const [alice, priv] = await Promise.all([spawnAlice(), laptop.session(folder)]);
        const win = await laptop.window(folder, { server, version: '0.9.0' });
        expect(win.client.getServerVersion()?.version).toBe('0.9.0');
        await asBefore(alice, win, async () => {
          const { tools } = await win.client.listTools();
          expect(tools.map((t) => t.name)).not.toContain('hand_over');
        });
        expect(priv.events).toEqual([]);
      },
      60_000,
    );

    it('this plugin against this hub without the hand-over method and fields, as in 0.9.0', async () => {
      hubIs.old = true;
      const laptop = bob();
      const folder = laptop.project();
      const [alice, priv] = await Promise.all([spawnAlice(), laptop.session(folder)]);
      const win = await laptop.window(folder);
      const refused =
        process.platform === 'win32'
          ? 'This hub cannot hand over yet'
          : 'Handing over runs on Windows only for now';
      await asBefore(alice, win, async (threadId) => {
        await expect(win.call('hand_over', { thread_id: threadId })).rejects.toThrow(refused);
      });
      expect(priv.events).toEqual([]);
    }, 60_000);
  },
);

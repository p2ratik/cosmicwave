import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Hub } from '../../apps/hub/src/app';
import { NATS, startHub, type WireSession, wireSession } from './hand-over-support';
import { type Agent, PLUGIN, spawnAgent, untilConnected } from './support';

/**
 * The version that Claude Code names in the MCP handshake decides whether skills may load while a
 * question is open: from there to the hold file the guard reads. NATS (no auth), the hub and the
 * bundled plugin; raw clients ask, and hand the question over. Not here: Claude Code itself.
 */
const PREFIX = `hov${Date.now().toString(36)}`;

describe.skipIf(!NATS || !existsSync(PLUGIN))(
  'the answer hold and Claude Code’s version (needs COSMICWAVE_TEST_NATS and a built plugin)',
  () => {
    let dir: string;
    let hub: Hub;
    let wires: WireSession[] = [];
    let plugin: Agent | undefined;

    beforeAll(async () => {
      dir = mkdtempSync(join(tmpdir(), 'am-e2e-hold-'));
      hub = await startHub(PREFIX, dir);
    }, 30_000);
    afterEach(async () => {
      await plugin?.client.close();
      await Promise.all(wires.map((w) => w.close()));
      wires = [];
    });
    afterAll(async () => {
      await hub?.stop();
      if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    });

    it.each([
      ['2.1.332', true],
      ['2.1.331', false],
    ])(
      'a client that says %s: skills may load is %s',
      async (clientVersion, checksSkills) => {
        const agent = await spawnAgent({
          ...{ agentId: 'bob-agent', natsUrl: NATS, prefix: PREFIX, clientVersion },
        });
        plugin = agent;
        const description = `on ${clientVersion}`;
        await untilConnected(() => agent.call('describe_session', { description }));
        const row = hub.context.db.get<{ id: string }>(
          'SELECT id FROM sessions WHERE description = ?',
          [description],
        );
        const win = await wireSession(PREFIX, 'bob-agent', { meshWindow: true });
        const alice = await wireSession(PREFIX, 'alice-agent');
        wires = [win, alice];
        await Promise.all(wires.map((w) => w.activate()));
        const { threadId } = await alice.ask('bob-agent', 'Does the export retry?');
        await win.handOver(threadId, row?.id);

        await agent.call('thread', { thread_id: threadId });
        const holds = readdirSync(agent.dataDir).filter((name) => name.startsWith('hold-'));
        expect(holds).toEqual([`hold-${process.pid}.json`]);
        const hold = JSON.parse(readFileSync(join(agent.dataDir, holds[0] ?? ''), 'utf8'));
        expect(hold).toMatchObject({ threads: [threadId], checksSkills });
      },
      60_000,
    );
  },
);

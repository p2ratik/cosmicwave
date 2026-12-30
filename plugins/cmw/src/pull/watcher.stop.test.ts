import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { rename, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLogger } from '@cosmicwave/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HubClient } from '../hub';
import { newActivationState } from '../tools/activation';
import { PullWatcher } from './watcher';

vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>();
  return { ...real, writeFile: vi.fn(real.writeFile), rename: vi.fn(real.rename) };
});

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cosmicwave-pull-stop-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function watcher() {
  const hub = { sessionId: 's-aaaaaaaaaaaa', call: async () => ({}) };
  return new PullWatcher({
    hub: hub as unknown as Pick<HubClient, 'call' | 'sessionId'>,
    activation: newActivationState(),
    agentId: 'alice-agent',
    prefix: 'mesh',
    dir,
    projectDir: '/work/api',
    meshWindow: false,
    marked: false,
    uds: null,
    claudePid: 4242,
    claudeSessionId: () => null,
    relay: true,
    logger: createLogger('test', { level: 'silent', destination: 'stderr' }),
  });
}

const STEPS = { writeFile, rename };

/** Holds the next call of `step` open, before or after it did its work, until `go`. */
async function holdOpen(step: 'writeFile' | 'rename', when: 'before' | 'after') {
  const real = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  const [reached, gate] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  const run = real[step] as (...args: unknown[]) => Promise<void>;
  vi.mocked(STEPS[step] as (...args: unknown[]) => Promise<void>).mockImplementationOnce(
    async (...args) => {
      if (when === 'after') await run(...args);
      reached.resolve();
      await gate.promise;
      if (when === 'before') await run(...args);
    },
  );
  return { reached: reached.promise, go: gate.resolve };
}

describe('a watcher that stops while it writes its file', () => {
  it.each([
    ['writeFile', 'before'],
    ['writeFile', 'after'],
    ['rename', 'before'],
    ['rename', 'after'],
  ] as const)('leaves nothing behind (%s, held %s)', async (step, when) => {
    const w = watcher();
    const held = await holdOpen(step, when);
    const refreshing = w.refresh();
    await held.reached;
    void w.refresh(); // One more is due once this one ends.
    const stopped = w.stop();
    held.go();
    await stopped;
    expect(readdirSync(dir)).toEqual([]);
    await refreshing;
    await w.refresh();
    expect(readdirSync(dir)).toEqual([]);
  });

  it('clears what is there at once, and waits only so long for a write that hangs', async () => {
    const w = watcher();
    await w.refresh();
    expect(readdirSync(dir)).toHaveLength(1);
    const held = await holdOpen('writeFile', 'before');
    const refreshing = w.refresh();
    await held.reached;
    const stopped = w.stop();
    expect(readdirSync(dir)).toEqual([]);
    await stopped;
    held.go();
    await refreshing;
    expect(readdirSync(dir)).toEqual([]);
  });
});

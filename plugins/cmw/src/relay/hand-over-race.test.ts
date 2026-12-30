// A guard that takes a hand-over's record while the window takes it back.
import { once } from 'node:events';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { claimForward, forwardedBefore, withdrawForwards } from './forward-record';
import { HEX, ID, NAME, writeHandOver } from './hand-over.fixture';

/** Runs once, just before the next file is deleted. */
const disk = vi.hoisted(() => ({ beforeUnlink: null as (() => void) | null }));
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();
  const unlinkSync = (path: string) => {
    const step = disk.beforeUnlink;
    disk.beforeUnlink = null;
    step?.();
    fs.unlinkSync(path);
  };
  return { ...fs, unlinkSync };
});

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cmw-hand-race-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** Handed over again, the message is pushed again and passes once. */
function passesOnceAgain(at = dir): void {
  expect(forwardedBefore(at, HEX, NAME, Date.now())).toBe(false);
  writeHandOver(at);
  expect([claimForward(at, NAME), claimForward(at, NAME)]).toEqual([true, false]);
}

describe('a guard and a withdrawal at the same moment', () => {
  it('withdrawn after the guard made its marker: the guard refuses', () => {
    writeHandOver(dir);
    let withdrawn: boolean | undefined;
    disk.beforeUnlink = () => {
      expect(readdirSync(dir).sort()).toEqual([NAME, `${NAME}.claimed`]);
      withdrawn = withdrawForwards(dir, [ID]);
    };
    expect(claimForward(dir, NAME)).toBe(false);
    expect(withdrawn).toBe(true);
    expect(readdirSync(dir)).toEqual([]);
    passesOnceAgain();
  });

  it('claimed after the withdrawal listed the folder: it passed, and nothing is left', () => {
    writeHandOver(dir);
    let passed: boolean | undefined;
    disk.beforeUnlink = () => {
      passed = claimForward(dir, NAME);
    };
    expect(withdrawForwards(dir, [ID])).toBe(true);
    expect(passed).toBe(true);
    expect(readdirSync(dir)).toEqual([]);
    passesOnceAgain();
  });

  it('claimed after the withdrawal, by a guard that read the record before: refused', () => {
    writeHandOver(dir);
    expect(withdrawForwards(dir, [ID])).toBe(true);
    expect(claimForward(dir, NAME)).toBe(false);
    expect(readdirSync(dir)).toEqual([]);
    passesOnceAgain();
  });

  // Threads on real files: some claim the round's record, one withdraws it.
  it('at most one of many claims wins, and the withdrawal leaves nothing', async () => {
    const [rounds, claimers] = [60, 4];
    for (let r = 1; r <= rounds; r++) writeHandOver(join(dir, `${r}`));
    const go = new Int32Array(new SharedArrayBuffer(4));
    const tsx = createRequire(import.meta.url).resolve('tsx/esm/api');
    const mod = new URL('./forward-record.ts', import.meta.url).href;
    const workers = Array.from({ length: claimers + 1 }, (_, i) => {
      const workerData = { tsx, mod, dir, name: NAME, id: ID, rounds, go: go.buffer, claim: i > 0 };
      return new Worker(RACER, { eval: true, workerData });
    });
    try {
      await Promise.all(workers.map((w) => once(w, 'message')));
      for (let r = 1; r <= rounds; r++) {
        const answers = workers.map((w) => once(w, 'message').then(([a]) => a as boolean));
        Atomics.store(go, 0, r);
        Atomics.notify(go, 0);
        const [withdrawn, ...claims] = await Promise.all(answers);
        const at = join(dir, `${r}`);
        expect(claims.filter(Boolean).length).toBeLessThanOrEqual(1);
        // Not withdrawn: a file was in use for a moment, and asking again settles it.
        if (!withdrawn) expect(withdrawForwards(at, [ID])).toBe(true);
        expect(readdirSync(at)).toEqual([]);
        passesOnceAgain(at);
      }
    } finally {
      await Promise.all(workers.map((w) => w.terminate()));
    }
  }, 60_000);
});

const RACER = `
const { parentPort, workerData: d } = require('node:worker_threads');
const { join } = require('node:path');
(async () => {
  const { claimForward, withdrawForwards } = await require(d.tsx).tsImport(d.mod, d.mod);
  const go = new Int32Array(d.go);
  parentPort.postMessage('ready');
  for (let r = 1; r <= d.rounds; r++) {
    for (let v = Atomics.load(go, 0); v < r; v = Atomics.load(go, 0)) Atomics.wait(go, 0, v);
    const at = join(d.dir, String(r));
    parentPort.postMessage(d.claim ? claimForward(at, d.name) : withdrawForwards(at, [d.id]));
  }
})();`;

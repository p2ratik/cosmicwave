import { spawnSync } from 'node:child_process';
import { afterEach, expect, it, vi } from 'vitest';
import { isAlive } from './alive';

afterEach(() => vi.restoreAllMocks());

it('a running process is alive, and one that has exited is not', () => {
  expect(isAlive(process.pid)).toBe(true);
  expect(isAlive(spawnSync(process.execPath, ['-e', '']).pid)).toBe(false);
}, 30_000);

it('sends no signal, and a process it may not signal is alive', () => {
  const kill = vi.spyOn(process, 'kill').mockImplementation(() => {
    throw Object.assign(new Error('no'), { code: 'EPERM' });
  });
  expect(isAlive(4242)).toBe(true);
  expect(kill).toHaveBeenCalledExactlyOnceWith(4242, 0);
});

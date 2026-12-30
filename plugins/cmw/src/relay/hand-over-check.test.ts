// The folder rule on real folders, on every platform (the relay itself runs on Windows only).
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { mesh } from '../guard/paths.fixture';
import { checkout } from '../work/project.fixture';
import { handOverRefusal } from './hand-over-check';
import { type Laptop, laptop } from './hand-over-relay.fixture';

let l: Laptop;
beforeEach(() => {
  l = laptop();
});
afterEach(() => l.remove());

/** What the check says of a session in `session`, for a window in `window`. */
function check(window: string, session: string) {
  l.writeFacts({ folder: session });
  const deps = l.deps();
  return handOverRefusal(l.record({ projectDir: session }), {
    ...deps,
    window: { ...deps.window, folder: window },
  });
}

it('the checkout, a folder in it and a worktree of it are one project', () => {
  const src = join(l.repo, 'src');
  const worktree = mesh(l.repo, 'mesh-a', 'agent/bob/a');
  for (const folder of [l.repo, src, worktree]) {
    expect(check(l.repo, folder), folder).toBeNull();
    expect(check(folder, l.repo), folder).toBeNull();
  }
});

it('another checkout is another project, beside it or inside it', () => {
  for (const other of [checkout(l.base, 'web'), checkout(l.repo, 'vendor', 'lib')]) {
    expect(check(l.repo, other), other).toBe('project');
    expect(check(other, l.repo), other).toBe('project');
  }
});

it('a window in a folder without a checkout matches a session started in exactly that folder', () => {
  const plain = join(l.base, 'plain');
  const below = join(plain, 'below');
  mkdirSync(below, { recursive: true });
  expect(check(plain, plain)).toBeNull();
  expect(check(plain, below)).toBe('project');
  expect(check(below, plain)).toBe('project');
  expect(check(l.base, l.repo)).toBe('project');
});

it('home, and a folder that is gone, are no project, so nothing matches there', () => {
  expect(check(l.home, l.repo)).toBe('project');
  expect(check(join(l.base, 'gone'), l.repo)).toBe('project');
  l.writeFacts();
  const inHome = { projectDir: l.home };
  const deps = l.deps();
  const window = { ...deps.window, folder: l.home };
  expect(handOverRefusal(l.record(inHome), { ...deps, window })).toBe('facts');
});

it('facts that name a folder outside the project they are filed under change nothing', () => {
  const other = checkout(l.base, 'web');
  // The session is in the window's project by its record alone.
  l.writeFacts({ folder: other }, l.repo);
  expect(handOverRefusal(l.record(), l.deps())).toBe('project');
  // By its facts alone: filed under the record's project, naming the window's.
  l.writeFacts({ folder: l.repo }, other);
  expect(handOverRefusal(l.record({ projectDir: other }), l.deps())).toBe('project');
});

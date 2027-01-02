// The folder rule on real folders, on every platform (the relay itself runs on Windows only).
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { link, mesh } from '../guard/paths.fixture';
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

it("another checkout is asked when it lies inside the window's, never beside or around it", () => {
  const beside = checkout(l.base, 'web');
  const inside = checkout(l.repo, 'vendor', 'lib');
  expect(check(l.repo, inside)).toBeNull();
  expect(check(inside, l.repo)).toBe('project');
  expect(check(l.repo, beside)).toBe('project');
  expect(check(beside, l.repo)).toBe('project');
});

it('a window in a folder without a checkout matches it and all below it, and nothing else', () => {
  const plain = join(l.base, 'plain');
  const below = join(plain, 'below');
  mkdirSync(below, { recursive: true });
  const app = checkout(plain, 'app');
  for (const folder of [plain, below, app]) expect(check(plain, folder), folder).toBeNull();
  for (const window of [below, app]) expect(check(window, plain), window).toBe('project');
  expect(check(below, app)).toBe('project');
  expect(check(plain, checkout(l.base, 'plain2'))).toBe('project');
  // The folder that holds the home folder is too wide.
  expect(check(l.base, l.repo)).toBe('project');
});

it('a link is judged by where it leads when the pointer goes, not when the session was listed', () => {
  const plain = join(l.base, 'plain');
  const app = checkout(plain, 'app');
  const outside = checkout(l.base, 'web');
  const at = join(plain, 'link');
  link(app, at);
  expect(check(plain, at)).toBeNull();
  rmSync(at, { recursive: true });
  link(outside, at);
  const now = (record: object) => {
    const deps = l.deps();
    const window = { ...deps.window, folder: plain };
    return handOverRefusal(l.record(record), { ...deps, window });
  };
  // It leads outside now, whether or not something is filed under the project there.
  expect(now({ projectDir: at })).toBe('project');
  l.writeFacts({ folder: at });
  expect(now({ projectDir: at })).toBe('project');
  // A record that names the old folder doesn't make the facts' folder count.
  l.writeFacts({ folder: at }, app);
  expect(now({ projectDir: app })).toBe('project');
});

it('a record and facts in two repositories below the window are not one session', () => {
  const plain = join(l.base, 'plain');
  const [app, web] = [checkout(plain, 'app'), checkout(plain, 'web')];
  l.writeFacts({ folder: web }, app);
  const deps = l.deps();
  const window = { ...deps.window, folder: plain };
  expect(handOverRefusal(l.record({ projectDir: app }), { ...deps, window })).toBe('project');
});

it('home, and a folder that is gone, are no project, so nothing matches there, facts or none', () => {
  expect(check(l.home, l.repo)).toBe('project');
  expect(check(join(l.base, 'gone'), l.repo)).toBe('project');
  l.writeFacts();
  const inHome = { projectDir: l.home };
  const deps = l.deps();
  const window = { ...deps.window, folder: l.home };
  expect(handOverRefusal(l.record(inHome), { ...deps, window })).toBe('project');
  expect(handOverRefusal(l.record(inHome), deps)).toBe('project');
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

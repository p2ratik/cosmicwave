import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PathOptions } from '../guard/paths';
import { admin, fixture, folds, put, slash, win32 } from '../guard/paths.fixture';
import { projectOf, rootWithin } from './project';
import { checkout, pointTo, worktree } from './project.fixture';

let base: string;
let repo: string;
let o: PathOptions;

beforeEach(() => {
  ({ base, repo, o } = fixture());
  mkdirSync(o.home);
});

afterEach(() => rmSync(base, { recursive: true, force: true }));

function sameProject(window: string, session: string): boolean {
  const root = projectOf(window, o);
  return root !== null && root === projectOf(session, o);
}

/** The root of the session's own project when it counts for a window started in `window`. */
const within = (window: string, session: string) => rootWithin(projectOf(window, o), session, o);

/** `at` is a project, and nobody else's: it holds itself only. */
function ownRoot(at: string) {
  expect(projectOf(at, o)).toBe(at);
}

describe('one folder, spelled in two ways', () => {
  it.runIf(folds)('a worktree whose two records are spelled in another case', () => {
    const wt = worktree(repo, 'x', join(repo, 'wt'));
    pointTo(wt, slash(admin(join(base, 'REPO'), 'X')));
    put(join(admin(repo, 'x'), 'gitdir'), `${slash(join(base, 'Repo', 'WT', '.git'))}\n`);
    expect(sameProject(repo, wt)).toBe(true);
    expect(within(repo, wt)).toBe(repo);
  });

  it.runIf(folds)('the same folder in another case, where the disk folds case', () => {
    expect(sameProject(join(base, 'REPO'), repo)).toBe(true);
    if (win32) expect(sameProject(`${repo.toLowerCase()}\\`, repo)).toBe(true); // the drive too
    const lib = checkout(repo, 'lib');
    expect(within(join(base, 'REPO'), join(base, 'Repo', 'LIB'))).toBe(lib);
  });
});

describe('two folders whose names are alike', () => {
  // Pairs JavaScript folds to one name and the disk keeps apart. macOS is left out: it may fold them.
  it.skipIf(process.platform === 'darwin')('two projects whose names only look alike', () => {
    for (const [a, b] of [
      ['wor\u212a', 'work'],
      ['\u212bre', '\u00e5re'],
      ['\u2126x', '\u03c9x'],
      ['stra\u1e9ee', 'stra\u00dfe'],
    ] as const) {
      expect(sameProject(checkout(base, a), checkout(base, b)), b).toBe(false);
      ownRoot(join(base, a));
      // a repository below the one is not below the other
      const lib = checkout(base, a, 'lib');
      expect([within(join(base, a), lib), within(join(base, b), lib)], b).toEqual([lib, null]);
      // a worktree of the one, kept below the other
      const wt = worktree(join(base, b), 'x', join(base, a, 'wt'));
      expect(sameProject(join(base, b), wt), b).toBe(false);
      ownRoot(wt);
    }
  });

  it.skipIf(folds)('two projects whose names differ only in case are two on Linux', () => {
    expect(sameProject(checkout(base, 'Web'), checkout(base, 'web'))).toBe(false);
    expect(within(join(base, 'web'), checkout(base, 'Web', 'lib'))).toBeNull();
  });

  // The guard compares names in upper case, where ß is SS.
  it.runIf(win32)(
    'a copy of a worktree in a folder that only looks like its own is its own root',
    () => {
      const wt = worktree(repo, 'x', join(repo, 'stra\u00dfe'));
      const copy = join(repo, 'strasse');
      pointTo(copy, slash(admin(repo, 'x')));
      ownRoot(copy);
      expect(sameProject(repo, wt)).toBe(true);
    },
  );

  it.runIf(win32)(
    'two projects side by side in a case-sensitive folder, named alike but for case, are two',
    (ctx) => {
      const around = join(repo, 'Cased');
      mkdirSync(around);
      try {
        const args = ['file', 'setCaseSensitiveInfo', around, 'enable'];
        execFileSync('fsutil.exe', args, { stdio: 'ignore' });
      } catch {
        return ctx.skip('this machine cannot make a case-sensitive folder');
      }
      for (const name of ['Web', 'web']) {
        put(join(around, name, '.git', 'HEAD'), 'ref: refs/heads/main\n');
      }
      for (const name of ['Web', 'web']) {
        expect(projectOf(join(around, name), o)).toBe(join(around, name));
      }
      const lib = checkout(around, 'Web', 'lib');
      expect([within(join(around, 'Web'), lib), within(join(around, 'web'), lib)]).toEqual([
        lib,
        null,
      ]);
    },
  );
});

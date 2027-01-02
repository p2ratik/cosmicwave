// Which folders count for a window: its own project's root, and everything whose real folder lies
// below it. The links, short names and drives are in project.links.test.ts, names that only look
// alike in project.names.test.ts.
import { lstatSync, mkdirSync, realpathSync, rmSync } from 'node:fs';
import { dirname, join, parse } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PathOptions } from '../guard/paths';
import { admin, fixture, put, slash, win32 } from '../guard/paths.fixture';
import { projectOf, rootWithin } from './project';
import { checkout, pointTo, worktree } from './project.fixture';

// The real file system; single tests make one call fail.
vi.mock('node:fs', async (importActual) => {
  const fs = await importActual<typeof import('node:fs')>();
  return { ...fs, lstatSync: vi.fn(fs.lstatSync) };
});

let base: string;
let repo: string;
let work: string;
let o: PathOptions;

beforeEach(() => {
  ({ base, repo, o } = fixture());
  mkdirSync(o.home);
  work = folder(base, 'work');
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(base, { recursive: true, force: true });
});

function folder(...parts: string[]): string {
  const at = join(...parts);
  mkdirSync(at, { recursive: true });
  return at;
}

/** The root of the session's own project when it counts for a window started in `window`. */
const within = (window: string, session: string) => rootWithin(projectOf(window, o), session, o);

describe('a folder of several repositories', () => {
  it('has the sessions of every repository below it, each with its own root', () => {
    const [web, api] = [checkout(work, 'web'), checkout(work, 'teams', 'api')];
    expect(within(work, web)).toBe(web);
    expect(within(work, folder(web, 'apps', 'site'))).toBe(web);
    expect(within(work, api)).toBe(api);
  });

  it('has itself, and a folder below it with no .git', () => {
    expect(within(work, work)).toBe(work);
    expect(within(work, `${work}${win32 ? '\\' : '/'}`)).toBe(work);
    const notes = folder(work, 'notes', 'june');
    expect(within(work, notes)).toBe(notes);
  });

  it('has nothing beside it, whatever the names begin with, and nothing above it', () => {
    for (const name of ['work2', 'work-old', 'work.old', 'wor']) {
      expect(within(work, folder(base, name)), name).toBeNull();
      expect(within(work, checkout(base, name, 'web')), name).toBeNull();
    }
    const teams = folder(work, 'teams');
    expect(within(teams, work)).toBeNull();
    expect(within(teams, checkout(work, 'web'))).toBeNull();
  });
});

describe('a checkout', () => {
  it('has its folders, and the worktrees inside it as its own', () => {
    const wt = worktree(repo, 'x', join(repo, '.claude', 'worktrees', 'x'));
    for (const at of [repo, folder(repo, 'apps', 'web'), wt, folder(wt, 'apps')]) {
      expect(within(repo, at), at).toBe(repo);
    }
  });

  it('has a repository, a submodule and a clone of itself inside it, each with its own root', () => {
    const lib = checkout(repo, 'vendor', 'lib');
    const sub = folder(repo, 'libs', 'sub');
    pointTo(sub, '../../.git/modules/sub');
    for (const at of [lib, sub, checkout(repo, 'copy')]) {
      expect(within(repo, at), at).toBe(at);
      expect(within(at, repo), at).toBeNull();
    }
  });

  it('a worktree kept outside it is not in it, and counts where its files lie', () => {
    const web = checkout(work, 'web');
    const wt = worktree(web, 'x', join(work, 'web-x'));
    expect(within(web, wt)).toBeNull();
    expect(within(wt, web)).toBeNull();
    expect(within(work, wt)).toBe(wt);
    const far = worktree(web, 'far', join(base, 'far'));
    expect(within(work, far)).toBeNull();
  });

  it('a window started in a folder of it, or in a worktree inside it, has all of it and no more', () => {
    const web = checkout(work, 'web');
    const src = folder(web, 'src');
    const wt = worktree(web, 'x', join(web, 'wt'));
    for (const window of [src, wt]) {
      for (const at of [web, folder(web, 'docs'), wt, src]) {
        expect(within(window, at), at).toBe(web);
      }
      expect(within(window, checkout(work, 'api'))).toBeNull();
      expect(within(window, work)).toBeNull();
    }
  });

  it('a .git file that points to no worktree makes a project of its own, below as before', () => {
    const odd = folder(repo, 'odd');
    for (const text of ['', 'hello\n', `gitdir: ${slash(admin(repo, 'x'))}\n`]) {
      put(join(odd, '.git'), text);
      expect(within(repo, odd), text).toBe(odd);
    }
  });
});

it('of two windows, one above the other, the upper has both and the lower only its own', () => {
  const [web, api] = [checkout(work, 'web'), checkout(work, 'api')];
  expect([within(work, web), within(work, api)]).toEqual([web, api]);
  expect([within(web, web), within(web, api)]).toEqual([web, null]);
});

describe('no folder counts', () => {
  it('for a window in the home folder, a folder above it or the root of the drive', () => {
    const notes = folder(o.home, 'notes');
    for (const window of [o.home, base, dirname(base), parse(base).root]) {
      for (const at of [window, repo, work, notes]) {
        expect(within(window, at), `${window} ${at}`).toBeNull();
      }
    }
    expect(within(notes, notes)).toBe(notes);
  });

  it('when home is a repository, below which only another checkout is a project', () => {
    checkout(o.home);
    const notes = folder(o.home, 'notes');
    const web = checkout(o.home, 'web');
    expect(within(notes, notes)).toBeNull();
    expect(within(notes, folder(notes, 'june'))).toBeNull();
    expect(within(web, web)).toBe(web);
    // Its files are below the window; its project is the home folder, which is none.
    expect(within(web, worktree(o.home, 'x', join(web, 'wt')))).toBeNull();
  });

  it('that is gone, whether below the window or the window itself', () => {
    const gone = join(work, 'gone');
    expect(within(work, gone)).toBeNull();
    expect(within(gone, gone)).toBeNull();
    expect(within(gone, work)).toBeNull();
  });

  it('that is named in a way that is refused before the disk is asked', () => {
    const real = vi.spyOn(realpathSync, 'native');
    const windows = { home: 'C:\\Users\\riya', platform: 'win32' as const };
    for (const at of [
      '\\\\server\\share\\web',
      '//server/share/web',
      '\\\\?\\C:\\work\\web',
      '\\\\.\\C:\\work\\web',
      'C:\\work\\web.',
      'C:\\work\\web:stream',
      'C:\\work\\other\\..\\web',
      'C:web',
      'web',
      '',
    ]) {
      expect(rootWithin('C:\\work', at, windows), at).toBeNull();
    }
    expect(real).not.toHaveBeenCalled();
  });

  // Mapping a drive needs a server, so its answer is made up.
  it.runIf(win32)('on a mapped drive, or below the window through a junction to a share', () => {
    const { native } = realpathSync;
    vi.spyOn(realpathSync, 'native').mockImplementation(((at: string) => {
      if (at.startsWith('Z:')) return at.replace('Z:', '\\\\server\\share');
      return at === join(work, 'share') ? '\\\\server\\share\\web' : native(at);
    }) as never);
    expect(within('Z:\\', 'Z:\\web')).toBeNull();
    expect(within(work, 'Z:\\web')).toBeNull();
    expect(within(work, join(work, 'share'))).toBeNull();
    expect(within(work, checkout(work, 'web'))).toBe(join(work, 'web'));
  });

  it('while its .git cannot be read', async () => {
    const actual = await vi.importActual<typeof import('node:fs')>('node:fs');
    const web = checkout(work, 'web');
    vi.mocked(lstatSync).mockImplementation(((file: string) => {
      if (String(file) === join(web, '.git')) {
        throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
      }
      return actual.lstatSync(file);
    }) as never);
    expect(within(work, web)).toBeNull();
    vi.mocked(lstatSync).mockImplementation(actual.lstatSync);
    expect(within(work, web)).toBe(web);
  });
});

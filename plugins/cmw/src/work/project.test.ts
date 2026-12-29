import { lstatSync, mkdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { dirname, join, parse } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PathOptions } from '../guard/paths';
import { admin, fixture, folds, mesh, put, slash, win32 } from '../guard/paths.fixture';
import { projectKey, projectOf } from './project';

// The real file system; single tests make one call fail, or count the calls.
vi.mock('node:fs', async (importActual) => {
  const fs = await importActual<typeof import('node:fs')>();
  return { ...fs, lstatSync: vi.fn(fs.lstatSync), readFileSync: vi.fn(fs.readFileSync) };
});

let base: string;
let repo: string;
let o: PathOptions;

beforeEach(() => {
  ({ base, repo, o } = fixture());
  mkdirSync(o.home);
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(base, { recursive: true, force: true });
});

/** The root as compared: lower case on Windows. */
const spelled = (folder: string) => (win32 ? folder.toLowerCase() : folder);

function folder(...parts: string[]): string {
  const at = join(...parts);
  mkdirSync(at, { recursive: true });
  return at;
}

/** Another checkout, with a real `.git` folder. */
function checkout(...parts: string[]): string {
  put(join(...parts, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  return join(...parts);
}

const pointTo = (at: string, target: string) => put(join(at, '.git'), `gitdir: ${target}\n`);

/** What `git worktree add <at>` leaves: the pointer in `at`, and the checkout's record of it. */
function worktree(of: string, name: string, at: string): string {
  put(join(admin(of, name), 'commondir'), '../..\n');
  put(join(admin(of, name), 'gitdir'), `${slash(join(at, '.git'))}\n`);
  pointTo(at, slash(admin(of, name)));
  return at;
}

function sameProject(window: string, session: string): boolean {
  const root = projectOf(window, o);
  return root !== null && root === projectOf(session, o);
}

/** `at` is a project, and nobody else's: it holds itself only. */
function ownRoot(at: string) {
  expect(projectOf(at, o)).toBe(spelled(at));
}

describe('a window and a session in one project', () => {
  it('a folder inside the project', () => {
    expect(sameProject(repo, folder(repo, 'apps', 'web'))).toBe(true);
    expect(projectOf(repo, o)).toBe(spelled(repo));
  });

  it('a worktree of it kept below it, and a folder in that worktree', () => {
    const wt = worktree(repo, 'x', join(repo, '.claude', 'worktrees', 'x'));
    expect(sameProject(repo, wt)).toBe(true);
    expect(sameProject(repo, folder(wt, 'apps', 'web'))).toBe(true);
  });

  it('a worktree whose two records are relative, as git can write them', () => {
    const wt = worktree(repo, 'x', join(repo, 'wt', 'x'));
    pointTo(wt, '../../.git/worktrees/x');
    put(join(admin(repo, 'x'), 'gitdir'), '../../../wt/x/.git\n');
    expect(sameProject(repo, wt)).toBe(true);
  });

  it('the same folder with a trailing separator', () => {
    expect(sameProject(`${repo}${win32 ? '\\' : '/'}`, repo)).toBe(true);
  });

  it.runIf(folds)('the same folder in another case, where the disk folds case', () => {
    expect(sameProject(join(base, 'REPO'), repo)).toBe(true);
  });
});

describe('a window and a session in two projects', () => {
  it('another project', () => {
    expect(sameProject(repo, checkout(base, 'other'))).toBe(false);
  });

  it('a second clone of the same repository elsewhere', () => {
    const origin = '[remote "origin"]\n\turl = git@github.com:acme/web.git\n';
    const clone = checkout(base, 'clones', 'repo');
    for (const at of [repo, clone]) put(join(at, '.git', 'config'), origin);
    expect(sameProject(repo, clone)).toBe(false);
  });

  it('a worktree of it kept outside it', () => {
    const wt = worktree(repo, 'x', join(base, 'repo-x'));
    expect(sameProject(repo, wt)).toBe(false);
    ownRoot(wt);
  });

  it('a folder inside it with its own .git', () => {
    const lib = checkout(repo, 'vendor', 'lib');
    expect(sameProject(repo, lib)).toBe(false);
    ownRoot(lib);
  });

  it('the folder that holds the projects, and a project below it', () => {
    const projects = folder(base, 'projects');
    expect(sameProject(projects, checkout(projects, 'web'))).toBe(false);
    ownRoot(projects);
  });

  it('two folders with no .git above, one inside the other', () => {
    const notes = folder(base, 'notes');
    expect(sameProject(notes, folder(notes, 'june'))).toBe(false);
    ownRoot(notes);
  });

  it.skipIf(folds)('two projects whose names differ only in case are two on Linux', () => {
    expect(sameProject(checkout(base, 'Web'), checkout(base, 'web'))).toBe(false);
  });
});

describe('a .git file that is no worktree of a checkout above it', () => {
  it("a hand-written .git file naming another project's worktree is its own root, with and without the back-pointer", () => {
    mesh(repo, 'mesh-a', 'agent/riya/a');
    const outside = join(base, 'outside');
    pointTo(outside, slash(admin(repo, 'mesh-a')));
    ownRoot(outside); // the record names the real worktree
    put(join(admin(repo, 'mesh-a'), 'gitdir'), `${slash(join(outside, '.git'))}\n`);
    ownRoot(outside); // it names this folder, which is not below the checkout
    const inside = join(repo, 'packages', 'inside');
    pointTo(inside, slash(admin(repo, 'mesh-a')));
    ownRoot(inside); // below the checkout, which does not name it
    rmSync(join(admin(repo, 'mesh-a'), 'gitdir'));
    ownRoot(inside);
  });

  it('a submodule is its own root', () => {
    const sub = join(repo, 'libs', 'sub');
    put(join(repo, '.git', 'modules', 'sub', 'HEAD'), 'ref: refs/heads/main\n');
    pointTo(sub, '../../.git/modules/sub');
    ownRoot(sub);
    // a worktree kept inside the submodule belongs to neither
    const gitDir = join(repo, '.git', 'modules', 'sub', 'worktrees', 'x');
    const wt = join(sub, 'wt');
    put(join(gitDir, 'commondir'), '../..\n');
    put(join(gitDir, 'gitdir'), `${slash(join(wt, '.git'))}\n`);
    pointTo(wt, slash(gitDir));
    ownRoot(wt);
  });

  it('a .git file that is empty, or says something else, is its own root', () => {
    const at = join(repo, 'odd');
    for (const text of ['', 'hello\n', 'gitdir: \n', `gitdir: ${slash(repo)}/.git\n`]) {
      put(join(at, '.git'), text);
      ownRoot(at);
    }
  });

  it('a .git file or a record over 4 KB is not read', () => {
    const wt = worktree(repo, 'x', join(repo, 'wt'));
    const record = join(admin(repo, 'x'), 'gitdir');
    const pad = '\n'.repeat(4096);
    for (const file of [record, join(wt, '.git')]) {
      const text = readFileSync(file, 'utf8');
      put(file, text + pad);
      vi.mocked(readFileSync).mockClear();
      ownRoot(wt);
      expect(vi.mocked(readFileSync).mock.calls.map(([f]) => f)).not.toContain(file);
      put(file, text);
      expect(sameProject(repo, wt)).toBe(true);
    }
  });
});

describe('no project', () => {
  it('a UNC path, a device path, a trailing dot and ".." are no project and touch no disk', () => {
    const real = vi.spyOn(realpathSync, 'native');
    vi.mocked(lstatSync).mockClear();
    vi.mocked(readFileSync).mockClear();
    const windows = { home: 'C:\\Users\\riya', platform: 'win32' as const };
    for (const path of [
      '\\\\server\\share\\web',
      '//server/share/web',
      '\\\\?\\C:\\Projects\\web',
      '\\\\.\\C:\\Projects\\web',
      '\\??\\C:\\Projects\\web',
      'C:\\Projects\\web.',
      'C:\\Projects\\web ',
      'C:\\Projects\\web:stream',
      'C:\\Projects\\nul',
      'C:\\Projects\\other\\..\\web',
      'C:web',
      'web',
      '',
    ]) {
      expect(projectOf(path, windows), path).toBeNull();
    }
    const linux = { home: '/home/riya', platform: 'linux' as const };
    for (const path of ['/projects/other/../web', '/projects/./web', 'web', '']) {
      expect(projectOf(path, linux), path).toBeNull();
    }
    expect(real).not.toHaveBeenCalled();
    expect(lstatSync).not.toHaveBeenCalled();
    expect(readFileSync).not.toHaveBeenCalled();
  });

  // A mapped drive resolves to its share. Mapping one needs a server, so that one answer is made up.
  it.runIf(win32)(
    'a mapped or substituted drive with a network path behind it, never opened',
    () => {
      const { native } = realpathSync;
      vi.spyOn(realpathSync, 'native').mockImplementation(((at: string) =>
        at.startsWith('Z:') ? at.replace('Z:', '\\\\server\\share') : native(at)) as never);
      vi.mocked(lstatSync).mockClear();
      expect(projectOf('Z:\\web', o)).toBeNull();
      expect(lstatSync).not.toHaveBeenCalled();
      ownRoot(repo); // home still resolves: it is not what was refused
    },
  );

  it('a folder that is not there, which is also equal to nothing', () => {
    const gone = join(repo, 'gone');
    expect(projectOf(gone, o)).toBeNull();
    expect(sameProject(gone, gone)).toBe(false);
  });

  it('home, a folder above it and the root of the drive', () => {
    for (const at of [o.home, base, dirname(base), parse(base).root]) {
      expect(projectOf(at, o), at).toBeNull();
    }
  });

  it('a home folder that is a repository joins nothing below it', () => {
    checkout(o.home);
    const wt = worktree(o.home, 'x', join(o.home, '.claude', 'worktrees', 'x'));
    for (const at of [o.home, folder(o.home, 'notes'), folder(o.home, 'a', 'b'), wt]) {
      expect(projectOf(at, o), at).toBeNull();
    }
    ownRoot(checkout(o.home, 'web'));
  });

  it('nothing is a project while home cannot be resolved: what is too wide is unknown', () => {
    expect(projectOf(repo, { ...o, home: join(base, 'gone') })).toBeNull();
    expect(projectOf(repo, { ...o, home: '' })).toBeNull();
  });

  it('an unreadable .git is no project', async () => {
    const actual = await vi.importActual<typeof import('node:fs')>('node:fs');
    const lib = join(repo, 'vendor', 'lib');
    pointTo(lib, '../../.git/modules/lib');
    ownRoot(lib);
    const refuse = (code: string) => {
      throw Object.assign(new Error(code), { code });
    };
    const isDotGit = (file: unknown) => String(file) === join(lib, '.git');
    vi.mocked(readFileSync).mockImplementation(((file: string, enc: 'utf8') =>
      isDotGit(file) ? refuse('EACCES') : actual.readFileSync(file, enc)) as never);
    expect(projectOf(lib, o)).toBeNull();
    vi.mocked(readFileSync).mockImplementation(actual.readFileSync);
    ownRoot(lib);
    for (const code of ['EACCES', 'EPERM', 'EIO']) {
      vi.mocked(lstatSync).mockImplementation(((file: string) =>
        isDotGit(file) ? refuse(code) : actual.lstatSync(file)) as never);
      expect(projectOf(lib, o), code).toBeNull();
    }
    vi.mocked(lstatSync).mockImplementation(actual.lstatSync);
  });
});

describe('projectKey', () => {
  it('is the first 16 hex characters of the sha256 of the root', () => {
    // printf '/projects/web' | sha256sum
    expect(projectKey('/projects/web')).toBe('911d65d6f79a61b5');
  });
});

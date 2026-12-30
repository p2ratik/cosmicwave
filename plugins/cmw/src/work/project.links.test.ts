import { execFileSync, execSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, symlinkSync } from 'node:fs';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PathOptions } from '../guard/paths';
import { admin, canLinkFiles, fixture, link, put, slash, win32 } from '../guard/paths.fixture';
import { projectOf, rootWithin } from './project';

let base: string;
let repo: string;
let other: string;
let o: PathOptions;

beforeEach(() => {
  ({ base, repo, o } = fixture());
  mkdirSync(o.home);
  other = join(base, 'other');
  put(join(other, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  put(join(other, 'lib', 'b.ts'));
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

/** The root of the session's own project when it counts for a window started in `window`. */
const within = (window: string, session: string) => rootWithin(projectOf(window, o), session, o);

/** A folder of two repositories, with no .git of its own. */
function workFolder() {
  const work = join(base, 'work');
  for (const name of ['web', 'api'])
    put(join(work, name, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  return { work, web: join(work, 'web') };
}

describe('a folder reached through a link', () => {
  it('a junction into the project from outside, and out of it, resolve to where they lead', () => {
    link(join(repo, 'src'), join(base, 'in'));
    expect(projectOf(join(base, 'in'), o)).toBe(repo);
    link(join(other, 'lib'), join(repo, 'out'));
    expect(projectOf(join(repo, 'out'), o)).toBe(other);
    link(repo, join(other, 'root'));
    expect(projectOf(join(other, 'root', 'src'), o)).toBe(repo);
  });

  it('a symbolic link does too', (ctx) => {
    ctx.skip(!canLinkFiles, 'symbolic links need a privilege this account lacks');
    symlinkSync(join(repo, 'src'), join(base, 'in'), 'dir');
    expect(projectOf(join(base, 'in'), o)).toBe(repo);
    symlinkSync(join(other, 'lib'), join(repo, 'out'), 'dir');
    expect(projectOf(join(repo, 'out'), o)).toBe(other);
  });

  it('below a window it counts by where it leads: out of its folder is outside, into it inside', () => {
    const { work, web } = workFolder();
    link(other, join(work, 'out'));
    expect(within(work, join(work, 'out'))).toBeNull();
    expect(within(work, join(work, 'out', 'lib'))).toBeNull();
    link(web, join(other, 'in'));
    expect(within(work, join(other, 'in'))).toBe(web);
    expect(within(other, join(other, 'in'))).toBeNull();
    // and the window's own folder too
    link(work, join(base, 'also-work'));
    expect(within(join(base, 'also-work'), web)).toBe(web);
    expect(within(work, join(base, 'also-work', 'web'))).toBe(web);
  });

  it('a symbolic link below a window does too', (ctx) => {
    ctx.skip(!canLinkFiles, 'symbolic links need a privilege this account lacks');
    const { work, web } = workFolder();
    symlinkSync(other, join(work, 'out'), 'dir');
    expect(within(work, join(work, 'out'))).toBeNull();
    symlinkSync(web, join(other, 'in'), 'dir');
    expect(within(work, join(other, 'in'))).toBe(web);
  });

  it('a link that leads nowhere is no project', () => {
    mkdirSync(join(base, 'gone'));
    link(join(base, 'gone'), join(repo, 'dangling'));
    rmSync(join(base, 'gone'), { recursive: true });
    expect(projectOf(join(repo, 'dangling'), o)).toBeNull();
    expect(within(repo, join(repo, 'dangling'))).toBeNull();
  });
});

describe('a .git that is a link', () => {
  it("to another project's .git folder: the folder holding it is its own root", () => {
    const at = join(base, 'linked');
    mkdirSync(at);
    link(join(repo, '.git'), join(at, '.git'));
    expect(projectOf(at, o)).toBe(at);
    expect(within(repo, at)).toBeNull();
    // The folder counts, not what its .git names.
    const { work } = workFolder();
    mkdirSync(join(work, 'linked'));
    link(join(repo, '.git'), join(work, 'linked', '.git'));
    expect(within(work, join(work, 'linked'))).toBe(join(work, 'linked'));
  });

  it('to a .git file: the folder holding it is its own root', (ctx) => {
    ctx.skip(!canLinkFiles, 'file links need a privilege this account lacks');
    const at = join(repo, 'wt');
    put(join(admin(repo, 'x'), 'commondir'), '../..\n');
    put(join(repo, 'pointer'), `gitdir: ${slash(admin(repo, 'x'))}\n`);
    put(join(admin(repo, 'x'), 'gitdir'), `${slash(join(repo, 'pointer'))}\n`);
    mkdirSync(at);
    symlinkSync(join(repo, 'pointer'), join(at, '.git'), 'file');
    expect(projectOf(at, o)).toBe(at);
    expect(within(repo, at)).toBe(at);
  });

  it('a worktree whose record is reached through one is its own root', () => {
    const holder = join(base, 'holder');
    const wt = join(holder, 'wt');
    put(join(wt, '.git'), `gitdir: ${slash(admin(holder, 'x'))}\n`);
    link(join(repo, '.git'), join(holder, '.git'));
    put(join(admin(repo, 'x'), 'commondir'), '../..\n');
    put(join(admin(repo, 'x'), 'gitdir'), `${slash(join(wt, '.git'))}\n`);
    expect(projectOf(wt, o)).toBe(wt);
    expect([within(repo, wt), within(holder, wt)]).toEqual([null, wt]);
  });
});

describe('a home folder spelled through a link', () => {
  it('that is a repository still joins nothing below it', () => {
    put(join(o.home, '.git', 'HEAD'), 'ref: refs/heads/main\n');
    mkdirSync(join(o.home, 'notes'));
    link(o.home, join(base, 'homelink'));
    const home = join(base, 'homelink');
    for (const at of [home, join(home, 'notes'), join(o.home, 'notes')]) {
      expect(projectOf(at, { ...o, home }), at).toBeNull();
      expect(rootWithin(home, at, { ...o, home }), at).toBeNull();
    }
  });

  it('leaves the folder that holds the link too wide', () => {
    const users = join(base, 'users');
    mkdirSync(users);
    link(o.home, join(users, 'riya'));
    expect(projectOf(users, { ...o, home: join(users, 'riya') })).toBeNull();
  });
});

describe.runIf(win32)('Windows spellings', () => {
  it('an 8.3 short name is the long one', (ctx) => {
    const long = join(base, 'a long project name');
    put(join(long, '.git', 'HEAD'), 'ref: refs/heads/main\n');
    const names = execSync(`for %I in ("${long}") do @echo %~sI`, { encoding: 'utf8' });
    const short = names.trim();
    ctx.skip(!basename(short).includes('~'), 'this volume makes no 8.3 names');
    expect(projectOf(short, o)).toBe(long);
    const src = join(long, 'src');
    mkdirSync(src);
    expect([within(short, src), within(long, join(short, 'src'))]).toEqual([long, long]);
  });

  it('a substituted drive is the folder behind it', (ctx) => {
    const drive = substitute(repo);
    if (!drive) return ctx.skip('no free drive letter to substitute');
    try {
      expect(projectOf(`${drive}\\`, o)).toBe(repo);
      expect(projectOf(`${drive}\\src`, o)).toBe(repo);
    } finally {
      execFileSync('subst.exe', [drive, '/D']);
    }
  });

  it('below a window too, a substituted drive counts as the folder behind it', (ctx) => {
    const { work, web } = workFolder();
    const drive = substitute(work);
    if (!drive) return ctx.skip('no free drive letter to substitute');
    try {
      expect(within(`${drive}\\`, web)).toBe(web);
      expect(within(work, `${drive}\\web`)).toBe(web);
      expect(within(web, `${drive}\\api`)).toBeNull();
      expect(within(`${drive}\\`, other)).toBeNull();
    } finally {
      execFileSync('subst.exe', [drive, '/D']);
    }
  });
});

/** Substitutes a free drive letter for `folder`; null when none can be had. */
function substitute(folder: string): string | null {
  for (const letter of 'ZYXWVUTSRQPONM') {
    const drive = `${letter}:`;
    if (existsSync(`${drive}\\`)) continue;
    try {
      execFileSync('subst.exe', [drive, folder], { stdio: 'ignore' });
      return drive;
    } catch {
      // the letter is taken by a drive that is not ready
    }
  }
  return null;
}

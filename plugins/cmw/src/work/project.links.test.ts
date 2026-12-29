import { execFileSync, execSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, symlinkSync } from 'node:fs';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PathOptions } from '../guard/paths';
import { admin, canLinkFiles, fixture, link, put, slash, win32 } from '../guard/paths.fixture';
import { projectOf } from './project';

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

/** The root as compared: lower case on Windows. */
const spelled = (folder: string) => (win32 ? folder.toLowerCase() : folder);

describe('a folder reached through a link', () => {
  it('a junction into the project from outside, and out of it, resolve to where they lead', () => {
    link(join(repo, 'src'), join(base, 'in'));
    expect(projectOf(join(base, 'in'), o)).toBe(spelled(repo));
    link(join(other, 'lib'), join(repo, 'out'));
    expect(projectOf(join(repo, 'out'), o)).toBe(spelled(other));
    link(repo, join(other, 'root'));
    expect(projectOf(join(other, 'root', 'src'), o)).toBe(spelled(repo));
  });

  it('a symbolic link does too', (ctx) => {
    ctx.skip(!canLinkFiles, 'symbolic links need a privilege this account lacks');
    symlinkSync(join(repo, 'src'), join(base, 'in'), 'dir');
    expect(projectOf(join(base, 'in'), o)).toBe(spelled(repo));
    symlinkSync(join(other, 'lib'), join(repo, 'out'), 'dir');
    expect(projectOf(join(repo, 'out'), o)).toBe(spelled(other));
  });

  it('a link that leads nowhere is no project', () => {
    mkdirSync(join(base, 'gone'));
    link(join(base, 'gone'), join(repo, 'dangling'));
    rmSync(join(base, 'gone'), { recursive: true });
    expect(projectOf(join(repo, 'dangling'), o)).toBeNull();
  });
});

describe('a .git that is a link', () => {
  it("to another project's .git folder: the folder holding it is its own root", () => {
    const at = join(base, 'linked');
    mkdirSync(at);
    link(join(repo, '.git'), join(at, '.git'));
    expect(projectOf(at, o)).toBe(spelled(at));
  });

  it('to a .git file: the folder holding it is its own root', (ctx) => {
    ctx.skip(!canLinkFiles, 'file links need a privilege this account lacks');
    const at = join(repo, 'wt');
    put(join(admin(repo, 'x'), 'commondir'), '../..\n');
    put(join(repo, 'pointer'), `gitdir: ${slash(admin(repo, 'x'))}\n`);
    put(join(admin(repo, 'x'), 'gitdir'), `${slash(join(repo, 'pointer'))}\n`);
    mkdirSync(at);
    symlinkSync(join(repo, 'pointer'), join(at, '.git'), 'file');
    expect(projectOf(at, o)).toBe(spelled(at));
  });

  it('a worktree whose record is reached through one is its own root', () => {
    const holder = join(base, 'holder');
    const wt = join(holder, 'wt');
    put(join(wt, '.git'), `gitdir: ${slash(admin(holder, 'x'))}\n`);
    link(join(repo, '.git'), join(holder, '.git'));
    put(join(admin(repo, 'x'), 'commondir'), '../..\n');
    put(join(admin(repo, 'x'), 'gitdir'), `${slash(join(wt, '.git'))}\n`);
    expect(projectOf(wt, o)).toBe(spelled(wt));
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
    expect(projectOf(short, o)).toBe(spelled(long));
  });

  it('a substituted drive is the folder behind it', (ctx) => {
    const drive = substitute(repo);
    if (!drive) return ctx.skip('no free drive letter to substitute');
    try {
      expect(projectOf(`${drive}\\`, o)).toBe(spelled(repo));
      expect(projectOf(`${drive}\\src`, o)).toBe(spelled(repo));
    } finally {
      execFileSync('subst.exe', [drive, '/D']);
    }
  });

  it('a project in a case-sensitive folder is found by its real spelling, not joined to the one around it', (ctx) => {
    const around = join(repo, 'Cased');
    mkdirSync(around);
    try {
      const args = ['file', 'setCaseSensitiveInfo', around, 'enable'];
      execFileSync('fsutil.exe', args, { stdio: 'ignore' });
    } catch {
      return ctx.skip('this machine cannot make a case-sensitive folder');
    }
    put(join(around, 'Web', '.git', 'HEAD'), 'ref: refs/heads/main\n');
    expect(projectOf(join(around, 'Web'), o)).toBe(spelled(join(around, 'Web')));
    expect(existsSync(join(around, 'web'))).toBe(false);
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

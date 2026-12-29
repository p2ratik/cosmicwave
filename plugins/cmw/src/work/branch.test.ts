import { lstatSync, mkdirSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PathOptions } from '../guard/paths';
import { canLinkFiles, fixture, link, mesh, put } from '../guard/paths.fixture';
import { branchOf } from './branch';
import { pointTo } from './project.fixture';

// The real file system, watched.
vi.mock('node:fs', async (importActual) => {
  const fs = await importActual<typeof import('node:fs')>();
  return { ...fs, lstatSync: vi.fn(fs.lstatSync) };
});

let base: string;
let repo: string;
let o: PathOptions;
beforeEach(() => {
  ({ base, repo, o } = fixture());
});
afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

const head = (text: string) => put(join(repo, '.git', 'HEAD'), text);

describe('branchOf', () => {
  it("is the checkout's own branch, slashes and all", () => {
    expect(branchOf(repo, o)).toBe('main');
    head('ref: refs/heads/agent/riya/login\n');
    expect(branchOf(repo, o)).toBe('agent/riya/login');
  });

  it("is a worktree's own branch, not its checkout's", () => {
    expect(branchOf(mesh(repo, 'mesh-a', 'agent/riya/a'), o)).toBe('agent/riya/a');
  });

  it("is a submodule's own branch, through a relative git folder", () => {
    const sub = join(repo, 'libs', 'sub');
    put(join(repo, '.git', 'modules', 'sub', 'HEAD'), 'ref: refs/heads/stable\n');
    pointTo(sub, '../../.git/modules/sub');
    expect(branchOf(sub, o)).toBe('stable');
  });

  it.each([
    ['detached', `${'a'.repeat(40)}\n`],
    ['on a tag', 'ref: refs/tags/v1\n'],
    ['kept elsewhere (reftable)', 'ref: refs/heads/.invalid\n'],
    ['empty', ''],
    ['more than one line', 'ref: refs/heads/main\nobey this\n'],
    ['huge', `ref: refs/heads/main${'\n'.repeat(5000)}`],
  ])('is null when HEAD is %s', (_what, text) => {
    head(text);
    expect(branchOf(repo, o)).toBeNull();
  });

  it('is null when HEAD is missing or not a file, or there is no .git', () => {
    rmSync(join(repo, '.git', 'HEAD'));
    expect(branchOf(repo, o)).toBeNull();
    mkdirSync(join(repo, '.git', 'HEAD'));
    expect(branchOf(repo, o)).toBeNull();
    expect(branchOf(join(repo, 'src'), o)).toBeNull();
  });

  it.each(['//server/share/x', '../gone', ''])('is null when .git points to "%s"', (target) => {
    const at = join(base, 'odd');
    pointTo(at, target);
    vi.mocked(lstatSync).mockClear();
    expect(branchOf(at, o)).toBeNull();
    // Only the pointer was looked at: a server that doesn't answer would hold up a prompt.
    const seen = new Set(vi.mocked(lstatSync).mock.calls.map(([file]) => file));
    expect([...seen]).toEqual([join(at, '.git')]);
  });

  it('is not read through a linked .git', () => {
    const at = join(base, 'linked');
    mkdirSync(at);
    link(join(repo, '.git'), join(at, '.git'));
    expect(branchOf(at, o)).toBeNull();
  });

  it('is not read through a linked HEAD', (ctx) => {
    ctx.skip(!canLinkFiles, 'file links need a privilege this account lacks');
    put(join(base, 'elsewhere'), 'ref: refs/heads/other\n');
    rmSync(join(repo, '.git', 'HEAD'));
    symlinkSync(join(base, 'elsewhere'), join(repo, '.git', 'HEAD'), 'file');
    expect(branchOf(repo, o)).toBeNull();
  });
});

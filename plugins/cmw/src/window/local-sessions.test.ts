import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { LocalSession } from '../relay/local-session';
import { worktree } from '../work/project.fixture';
import { localSessionsLine } from './local-sessions';

const now = Date.parse('2026-11-05T10:00:00Z');
let root: string;
let data: string;
let n = 0;

beforeEach(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'am-local-sessions-')));
  data = join(root, 'data');
  mkdirSync(data);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function checkout(name: string, url: string): string {
  const dir = join(root, name);
  mkdirSync(join(dir, '.git'), { recursive: true });
  writeFileSync(join(dir, '.git', 'config'), `[remote "origin"]\n\turl = ${url}\n`);
  return dir;
}

/** A private session's record (relay/local-session.ts), written where the window reads it. */
function record(projectDir: string, over: Partial<LocalSession> = {}) {
  n += 1;
  const s: LocalSession = {
    agentId: 'bob-agent',
    prefix: 'mesh',
    hubSessionId: `s-${String(n).padStart(12, '0')}`,
    uds: null,
    claudePid: 100 + n,
    claudeSessionId: null,
    projectDir,
    relay: true,
    used: true,
    threads: 0,
    from: [],
    updatedAt: new Date(now - 10_000).toISOString(),
    ...over,
  };
  const name = `sess-${s.prefix}-${s.agentId}-${s.hubSessionId}.json`;
  writeFileSync(join(data, name), JSON.stringify(s));
}

const deps = (project: string | null) => ({
  dataDir: data,
  prefix: 'mesh',
  agentId: 'bob-agent',
  now,
  project,
  platform: process.platform,
  home: join(root, 'home'),
});
beforeEach(() => mkdirSync(join(root, 'home')));

const NONE =
  "local sessions: none of your sessions in or below this window's folder are in this repo.";
const TWO =
  'local sessions: 2 of your sessions are in this repo (0 with unread mesh replies); tell your human, never message them.';
const ONE =
  'local sessions: 1 of your sessions is in this repo (0 with unread mesh replies); tell your human, never message them.';

describe('localSessionsLine', () => {
  it('counts your fresh sessions in the repo, a worktree too, and those with unread replies', () => {
    const web = checkout('web', 'git@github.com:Acme/Web.git');
    record(web);
    record(worktree(web, 'wt', join(web, '.claude', 'worktrees', 'wt')), { threads: 1 });
    record(web, { updatedAt: new Date(now - 3 * 60_000).toISOString() });
    record(web, { agentId: 'carol-agent' });
    record(web, { prefix: 'other' });
    expect(localSessionsLine('acme/web.git', deps(web))).toBe(
      'local sessions: 2 of your sessions are in this repo (1 with unread mesh replies); tell your human, never message them.',
    );
  });

  it('says "is" for one session', () => {
    const web = checkout('web', 'git@github.com:Acme/Web.git');
    record(web);
    expect(localSessionsLine('acme/web', deps(web))).toBe(ONE);
  });

  it('counts a session in a subfolder of the project, or of a worktree inside it', () => {
    const web = checkout('web', 'git@github.com:Acme/Web.git');
    const wt = worktree(web, 'wt', join(web, '.claude', 'worktrees', 'wt'));
    for (const top of [web, wt]) {
      const site = join(top, 'apps', 'site');
      mkdirSync(site, { recursive: true });
      record(site);
    }
    expect(localSessionsLine('acme/web', deps(web))).toBe(TWO);
    expect(localSessionsLine('acme/api', deps(web))).toBe(NONE);
  });

  it('does not count a session of the same repository in another clone or an outside worktree', () => {
    const web = checkout('web', 'git@github.com:Acme/Web.git');
    const clone = checkout('web-2', 'git@github.com:Acme/Web.git');
    const outside = worktree(web, 'wt', join(root, 'web-wt'));
    for (const folder of [web, clone, outside]) record(folder);
    expect(localSessionsLine('acme/web', deps(web))).toBe(ONE);
    expect(localSessionsLine('acme/web', deps(clone))).toBe(ONE);
  });

  it('in a folder of repositories, counts by the origin each session itself is in', () => {
    const web = checkout('work/web', 'git@github.com:Acme/Web.git');
    const api = checkout('work/api', 'git@github.com:Acme/Api.git');
    const site = join(web, 'apps', 'site');
    const notes = join(root, 'work', 'notes');
    for (const at of [site, notes]) mkdirSync(at, { recursive: true });
    for (const folder of [site, api, notes]) record(folder);
    record(checkout('work2', 'git@github.com:Acme/Web.git'));
    const work = join(root, 'work');
    expect(localSessionsLine('acme/web', deps(work))).toBe(ONE);
    expect(localSessionsLine('acme/api', deps(work))).toBe(ONE);
    expect(localSessionsLine('acme/docs', deps(work))).toBe(NONE);
    // A worktree beside its checkout, and a second clone: of the same repository, and below.
    record(worktree(web, 'wt', join(work, 'web-wt')));
    expect(localSessionsLine('acme/web', deps(work))).toBe(TWO);
  });

  it("a repository inside the window's checkout is counted as its own, not as the checkout's", () => {
    const web = checkout('web', 'git@github.com:Acme/Web.git');
    record(checkout('web/vendor/lib', 'git@github.com:Acme/Lib.git'));
    expect(localSessionsLine('acme/web', deps(web))).toBe(NONE);
    expect(localSessionsLine('acme/lib', deps(web))).toBe(ONE);
  });

  it('compares folders exactly, never folding their case', () => {
    const web = checkout('web', 'git@github.com:Acme/Web.git');
    record(web);
    expect(localSessionsLine('acme/web', deps(join(root, 'WEB')))).toBe(NONE);
  });

  it('says none when no session of the window is in the repo, or there are no records', () => {
    const api = checkout('api', 'git@github.com:Acme/Api.git');
    record(api);
    expect(localSessionsLine('acme/web', deps(api))).toBe(NONE);
    expect(localSessionsLine('acme/api', { ...deps(api), dataDir: join(root, 'missing') })).toBe(
      NONE,
    );
  });

  it('says unknown when the window is in no project', () => {
    record(checkout('web', 'git@github.com:Acme/Web.git'));
    expect(localSessionsLine('acme/web', deps(null))).toBe(
      "local sessions: unknown. This window's folder is too wide or can't be read (your home folder, one above it, a drive's root or a network folder); started in a checkout, or in the folder that holds your team's repositories, it counts your sessions there.",
    );
  });
});

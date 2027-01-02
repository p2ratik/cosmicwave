import * as fs from 'node:fs';
import { join } from 'node:path';
import { HOME_DIR } from '@cosmicwave/common/mesh-home';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fixture, mesh } from '../guard/paths.fixture';
import { setUpWindow } from '../hook.fixture';
import { keepFacts } from './keep-facts';
import { projectKey } from './project';
import type { Place } from './records';
import { AGENT, CONVERSATION, DAY, facts, note, TOKEN } from './records.fixture';
import { readFactsOf, readNote, writeFacts, writeNote } from './store';

// The real file system, except that a test can fill the disk.
vi.mock('node:fs', async (importActual) => {
  const actual = await importActual<typeof import('node:fs')>();
  return { ...actual, writeFileSync: vi.fn(actual.writeFileSync) };
});

const SECRET = 'my plan to move the login';
const TIME = expect.any(String);
let base: string;
let repo: string;
let home: string;
let place: Place;
let env: NodeJS.ProcessEnv;
beforeEach(() => {
  let o: { home: string };
  ({ base, repo, o } = fixture());
  home = o.home;
  fs.mkdirSync(home);
  place = { dir: join(home, HOME_DIR, 'run', 'work'), agentId: AGENT };
  env = { CLAUDE_PLUGIN_OPTION_AGENT_ID: AGENT, CLAUDE_PID: '4242', CLAUDE_PROJECT_DIR: repo };
});
afterEach(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

const input = (hook_event_name: string, change: object = {}) => ({
  ...{ hook_event_name, session_id: CONVERSATION, cwd: repo },
  ...(hook_event_name === 'UserPromptSubmit' ? { prompt: SECRET, permission_mode: 'auto' } : {}),
  ...change,
});
const start = (change?: object) => input('SessionStart', change);
const prompt = (change?: object) => input('UserPromptSubmit', change);
const kept = () => readFactsOf(place, projectKey(repo), CONVERSATION);
const written = () => fs.existsSync(place.dir) && fs.readdirSync(place.dir);

describe('keepFacts', () => {
  it('writes what a start, a prompt and the end say, and never the text of a prompt', () => {
    const first = facts({
      ...{ project: projectKey(repo), folder: repo, branch: 'main', startedAt: TIME },
      ...{ lastPromptAt: null, prompts: 0, mode: null, modePid: null },
    });
    keepFacts(start(), env, home);
    expect(kept()).toEqual(first);
    keepFacts(prompt(), env, home);
    const second = { ...first, lastPromptAt: TIME, prompts: 1, mode: 'auto', modePid: 4242 };
    expect(kept()).toEqual(second);
    keepFacts(input('SessionEnd'), env, home);
    expect(kept()).toEqual({ ...second, endedAt: TIME });
    const files = fs.readdirSync(place.dir);
    expect(files).toHaveLength(1);
    expect(fs.readFileSync(join(place.dir, files[0] ?? ''), 'utf8')).not.toContain(SECRET);
  });

  it("a worktree's session has its checkout's project and its own branch", () => {
    const folder = mesh(repo, 'mesh-a', 'agent/riya/a');
    keepFacts(prompt(), { ...env, CLAUDE_PROJECT_DIR: folder }, home);
    expect(kept()).toMatchObject({ folder, branch: 'agent/riya/a' });
  });

  it('takes the folder Claude Code started in, and `cwd` without one', () => {
    const cwd = join(repo, 'src');
    keepFacts(prompt({ cwd }), env, home);
    expect(kept()?.folder).toBe(repo);
    keepFacts(prompt({ cwd }), { ...env, CLAUDE_PROJECT_DIR: undefined }, home);
    expect(kept()).toMatchObject({ folder: cwd, branch: 'main', prompts: 2 });
  });

  it('does not count a message from another session', () => {
    const text = '<cross-session-message from="uds:x">\nhi\n</cross-session-message>';
    keepFacts(prompt({ prompt: text }), env, home);
    expect(kept()).toMatchObject({ prompts: 0, mode: 'auto' });
  });

  it.each<[string, unknown, NodeJS.ProcessEnv]>([
    ['the mesh window', prompt(), { COSMICWAVE_MESH_WINDOW: 'x' }],
    ['no agent', prompt(), { CLAUDE_PLUGIN_OPTION_AGENT_ID: '' }],
    ['a folder that is not there', prompt(), { CLAUDE_PROJECT_DIR: '/gone' }],
    ['no folder', prompt({ cwd: undefined }), { CLAUDE_PROJECT_DIR: undefined }],
    ['no process id', prompt(), { CLAUDE_PID: undefined }],
    ['process id 0', prompt(), { CLAUDE_PID: '0' }],
    ['a process id that is no plain number', prompt(), { CLAUDE_PID: '1e3' }],
    ['no conversation', prompt({ session_id: undefined }), {}],
    ['a conversation that is no id', prompt({ session_id: '../../x' }), {}],
    ['an input that could not be read', null, {}],
    ['another event', input('PreToolUse'), {}],
    ['an end without facts', input('SessionEnd'), {}],
  ])('writes nothing for %s', (_what, value, change) => {
    keepFacts(value, { ...env, ...change }, home);
    expect(written()).toBe(false);
  });

  it('writes nothing for home itself, which is no project', () => {
    keepFacts(prompt(), { ...env, CLAUDE_PROJECT_DIR: home }, home);
    expect(written()).toBe(false);
  });

  it('a start deletes what is old first, so a conversation resumed after a month begins anew', () => {
    const project = projectKey(repo);
    const at = new Date(Date.now() - 31 * DAY).toISOString();
    writeFacts(place, facts({ project, startedAt: at, lastPromptAt: at }));
    writeNote(place, note({ project, at }));
    keepFacts(start(), env, home);
    expect(kept()).toMatchObject({ prompts: 0, lastPromptAt: null });
    expect(kept()?.startedAt).not.toBe(at);
    expect(readNote(place, project, CONVERSATION)).toBeNull();
  });

  it('so does one resumed when the start has no time for old files, and its new facts stay', () => {
    const project = projectKey(repo);
    const at = new Date(Date.now() - 31 * DAY).toISOString();
    const other = CONVERSATION.replace('0b', '0a');
    writeFacts(place, facts({ project, startedAt: at, lastPromptAt: at }));
    writeNote(place, note({ project, at }));
    writeFacts(place, facts({ project, conversation: other, startedAt: at, lastPromptAt: at }));
    let clock = 0;
    const slow = vi.spyOn(performance, 'now').mockImplementation(() => {
      clock += 600;
      return clock;
    });
    keepFacts(start(), env, home);
    slow.mockRestore();
    expect(readFactsOf(place, project, other)).not.toBeNull();
    expect(kept()).toMatchObject({ prompts: 0, lastPromptAt: null });
    expect(readNote(place, project, CONVERSATION)).toBeNull();
    keepFacts(start({ session_id: other }), env, home);
    expect(kept()).not.toBeNull();
  });

  it('a full disk is no error, and the facts stay as they were', () => {
    keepFacts(start(), env, home);
    const before = kept();
    vi.mocked(fs.writeFileSync).mockImplementationOnce(() => {
      throw new Error('ENOSPC');
    });
    expect(() => keepFacts(prompt(), env, home)).not.toThrow();
    expect(kept()).toEqual(before);
  });
});

describe('asking for the work note', () => {
  const MISSING = expect.stringContaining('your work note is missing');
  const prompts = (n: number, change?: object) =>
    Array.from({ length: n }, () => keepFacts(prompt(change), env, home));
  const fullDisk = () =>
    vi.mocked(fs.writeFileSync).mockImplementationOnce(() => {
      throw new Error('ENOSPC');
    });

  it('asks at the third prompt and the thirteenth, and the facts say when', () => {
    setUpWindow(home, AGENT);
    expect(keepFacts(start(), env, home)).toBeNull();
    expect(prompts(3)).toEqual([null, null, MISSING]);
    expect(kept()).toMatchObject({ prompts: 3, askedAt: 3 });
    expect(prompts(10)).toEqual([...Array(9).fill(null), MISSING]);
    expect(kept()).toMatchObject({ prompts: 13, askedAt: 13 });
  });

  it('writes the facts once a prompt, the asking included', () => {
    setUpWindow(home, AGENT);
    prompts(2);
    vi.mocked(fs.writeFileSync).mockClear();
    expect(prompts(1)).toEqual([MISSING]);
    expect(fs.writeFileSync).toHaveBeenCalledOnce();
  });

  it('leaves a session whose note is fine alone', () => {
    setUpWindow(home, AGENT);
    prompts(2);
    const at = new Date().toISOString();
    writeNote(place, note({ project: projectKey(repo), branch: 'main', prompts: 2, at }));
    expect(prompts(12)).toEqual(Array(12).fill(null));
    expect(kept()?.askedAt).toBeNull();
  });

  it('never on a pointer from the window, nor any message from another session', () => {
    setUpWindow(home, AGENT);
    writeFacts(place, facts({ project: projectKey(repo), prompts: 5 }));
    const text = '<cross-session-message from="uds:x">\nhi\n</cross-session-message>';
    expect(prompts(1, { prompt: text })).toEqual([null]);
    expect(prompts(1)).toEqual([MISSING]);
  });

  it("asks nothing where the window is another agent's, or there is none", () => {
    expect(prompts(4)).toEqual(Array(4).fill(null));
    setUpWindow(home, 'alice-agent');
    expect(prompts(1)).toEqual([null]);
    expect(kept()?.askedAt).toBeNull();
  });

  it('does not ask while the facts cannot be written, or every prompt would', () => {
    setUpWindow(home, AGENT);
    prompts(2);
    fullDisk();
    expect(prompts(2)).toEqual([null, MISSING]);
  });

  it("a branch whose name the note's file has cleaned is still the same branch", () => {
    setUpWindow(home, AGENT);
    const folder = mesh(repo, 'mesh-a', `fix/${TOKEN}`);
    env = { ...env, CLAUDE_PROJECT_DIR: folder };
    prompts(2);
    const branch = kept()?.branch ?? null;
    expect(branch).toBe('fix/[REDACTED]');
    const at = new Date().toISOString();
    writeNote(place, note({ project: projectKey(repo), branch, prompts: 2, at }));
    expect(prompts(1)).toEqual([null]);
    mesh(repo, 'mesh-a', 'fix/other');
    expect(prompts(1)).toEqual([expect.stringContaining('your work note is old')]);
  });
});

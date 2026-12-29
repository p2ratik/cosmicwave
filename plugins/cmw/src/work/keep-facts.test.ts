import * as fs from 'node:fs';
import { join } from 'node:path';
import { HOME_DIR } from '@cosmicwave/common/mesh-home';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fixture, mesh } from '../guard/paths.fixture';
import { keepFacts } from './keep-facts';
import { projectKey } from './project';
import type { Place } from './records';
import { AGENT, CONVERSATION, DAY, facts, note } from './records.fixture';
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

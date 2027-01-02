import { spawnSync } from 'node:child_process';
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Logger } from '@cosmicwave/common';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { holdThread } from './guard/hold';
import { answerHold } from './tools/answer-hold';
import { meshWindowContext } from './window/context';
import { writePin } from './work/pin';

// The hold from end to end, on the committed bundles with plain node: the MCP server's part sets it,
// the guard refuses, the prompt hook ends it. Home and data are temp folders, never the real ones.
const DIST = fileURLToPath(new URL('../dist/', import.meta.url));
const MARK = '0123456789abcdef0123456789abcdef';
const REASON =
  "Cosmicwave: this session has a teammate's question open (thr-41). Answer it with reply, or say it is not yours, then carry on.";
/** What hooks.json passes for the tools of its second list. */
const SIDE = 'side-door';

let base: string;
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'am-hold-entry-'));
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

const data = () => join(base, 'data');
const home = () => join(base, 'home');
type Env = Record<string, string>;

function run(bundle: 'guard' | 'hook', stdin: string | number, env: Env, ...args: string[]) {
  const clean = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !/^(CLAUDE_|COSMICWAVE_)/i.test(k)),
  );
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    [join(DIST, `${bundle}.js`), ...args],
    {
      ...(typeof stdin === 'string' ? { input: stdin } : { stdio: [stdin, 'pipe', 'pipe'] }),
      env: { ...clean, HOME: home(), USERPROFILE: home(), CLAUDE_PLUGIN_DATA: data(), ...env },
      encoding: 'utf8',
      timeout: 20_000,
    },
  );
  return { status, stdout, stderr };
}

const OWN: Env = { CLAUDE_PID: '4242' };
const QUIET = { status: 0, stdout: '', stderr: '' };

const call = (tool_name: string, tool_input: object = {}, permission_mode = 'default') =>
  JSON.stringify({ hook_event_name: 'PreToolUse', tool_name, tool_input, permission_mode });
const guard = (input: string, env: Env = OWN, ...args: string[]) =>
  run('guard', input, env, ...args);
const refused = (r: { status: number | null; stdout: string }) => {
  expect(r.status).toBe(0);
  const { hookEventName, permissionDecision, permissionDecisionReason } = JSON.parse(
    r.stdout,
  ).hookSpecificOutput;
  expect([hookEventName, permissionDecision]).toEqual(['PreToolUse', 'deny']);
  return permissionDecisionReason;
};
const prompt = (text: unknown) =>
  run('hook', JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt: text }), OWN);
const hold = () => holdThread(data(), 4242, 'thr-41', new Date());
const isHeld = () => existsSync(join(data(), 'hold-4242.json'));

/** A stdin nobody can read: a file opened only for writing. */
function unreadable<T>(then: (fd: number) => T): T {
  const fd = openSync(join(base, 'write-only'), 'w');
  try {
    return then(fd);
  } finally {
    closeSync(fd);
  }
}

describe('a session with a teammate’s question open', () => {
  it('is refused edits, commands and side doors, in bypass too, and is left to read and answer', () => {
    hold();
    expect(refused(guard(call('Bash', { command: 'ls' })))).toBe(REASON);
    // the mode switched to bypass while a question is open: still held
    expect(refused(guard(call('Edit', { file_path: 'a' }, 'bypassPermissions')))).toBe(REASON);
    const terminal = call('mcp__terminal__run_in_terminal', {}, 'bypassPermissions');
    expect(refused(guard(terminal, OWN, SIDE))).toBe(REASON);
    for (const tool of ['Read', 'mcp__plugin_cmw_mesh__reply', 'WebFetch', 'ListAgents'])
      expect(guard(call(tool)), tool).toEqual(QUIET);
    const answering = call('Skill', { skill: 'cmw:mesh-collaboration' });
    expect(guard(answering, OWN, SIDE)).toEqual(QUIET);
    expect(existsSync(home())).toBe(false);
  }, 60_000);

  it('leaves an event for each refusal, with the tool and the code only, and none for what passes', () => {
    const events = () =>
      readdirSync(data())
        .filter((name) => name.startsWith('events-'))
        .flatMap((name) => readFileSync(join(data(), name), 'utf8').trim().split('\n'))
        .map((line) => JSON.parse(line));
    guard(call('Bash', { command: 'MARK' }));
    expect(existsSync(data())).toBe(false);
    hold();
    guard(call('Read', { file_path: 'MARK' }));
    expect(events()).toEqual([]);
    refused(guard(call('Bash', { command: 'MARK' })));
    expect(events()).toEqual([
      {
        id: expect.any(String),
        at: expect.any(String),
        session: null,
        source: 'guard',
        kind: 'guard',
        tool: 'Bash',
        decision: 'deny',
        reason: 'hold.question',
      },
    ]);
  }, 60_000);

  it('is refused a 5 MB Write', () => {
    hold();
    const big = call('Write', { file_path: 'a', content: 'é'.repeat(2_500_000) });
    expect(refused(guard(big))).toBe(REASON);
  }, 30_000);

  it('is held by the file its own MCP server writes, with two Claude folders on the laptop', () => {
    const accounts = ['.claude', '.claude-work'].map((a) => join(home(), a, 'plugins', 'data'));
    const [mine = '', other = ''] = accounts;
    const of = (env: Env) => meshWindowContext(env, home(), process.platform, base, 'alice-agent');
    const logger = {} as Logger;
    for (const env of [{ CLAUDE_PLUGIN_DATA: mine }, { CLAUDE_PLUGIN_DATA: '' }] as Env[]) {
      const { dataDir: dir, state } = of(env);
      const marked = state !== 'none';
      const no = () => false;
      const asked = { pinnedOff: no, ownersTurn: no, checksSkills: no };
      answerHold({ dir, pid: 4242, marked, ...asked, logger }).open(['thr-41']);
      expect(refused(guard(call('Bash'), { ...OWN, ...env }))).toBe(REASON);
    }
    expect(guard(call('Bash'), { ...OWN, CLAUDE_PLUGIN_DATA: other })).toEqual(QUIET);
  }, 60_000);

  it('is not held any more once its owner types a prompt, and only then', () => {
    const cross = (body: string) =>
      `<cross-session-message from="uds:x" from-name="y">\n${body}\n</cross-session-message>`;
    hold();
    // the pointer's own prompt does not lift it, nor do other prompts Claude Code submits
    for (const text of [
      cross('Cosmicwave: read it'),
      '<channel source="x">hi</channel>',
      undefined,
    ])
      expect(prompt(text), text).toEqual(QUIET);
    // an input over the hook's limit can't be read
    expect(prompt('a'.repeat(1_100_000))).toEqual(QUIET);
    expect(isHeld()).toBe(true);
    expect(prompt('go on')).toEqual(QUIET);
    expect(isHeld()).toBe(false);
    expect(guard(call('Bash'))).toEqual(QUIET);
    // a hold that can't be removed costs the prompt nothing
    mkdirSync(join(data(), 'hold-4242.json'));
    expect(prompt('go on')).toEqual(QUIET);
  }, 60_000);
});

describe("this laptop's hand-over pin", () => {
  const mesh = () => join(home(), '.cosmicwave');
  const pinned = (text: string) => writeFileSync(join(mesh(), 'hand-over.json'), text);

  it('on off, a hold set before it refuses nothing; after follow it does again', () => {
    hold();
    writePin(mesh(), 'off');
    expect(guard(call('Bash'))).toEqual(QUIET);
    expect(guard(call('CronCreate'), OWN, SIDE)).toEqual(QUIET);
    expect(readdirSync(data())).toEqual(['hold-4242.json']);
    writePin(mesh(), 'follow');
    expect(refused(guard(call('Bash')))).toBe(REASON);
  }, 60_000);

  it('on answer, or in a file that is broken, too large or of another version, it refuses', () => {
    hold();
    writePin(mesh(), 'answer');
    expect(refused(guard(call('Bash')))).toBe(REASON);
    const off = '{"version":1,"level":"off"}';
    for (const text of [off.slice(0, -1), off.padEnd(5_000), off.replace('1', '2'), '']) {
      pinned(text);
      expect(refused(guard(call('Bash'))), text.trim()).toBe(REASON);
    }
  }, 60_000);

  it('in a link to a file that says off, it refuses', (ctx) => {
    hold();
    mkdirSync(mesh(), { recursive: true });
    writeFileSync(join(base, 'target.json'), '{"version":1,"level":"off"}');
    try {
      symlinkSync(join(base, 'target.json'), join(mesh(), 'hand-over.json'));
    } catch {
      ctx.skip('this machine cannot make a link');
    }
    expect(refused(guard(call('Bash')))).toBe(REASON);
  }, 30_000);
});

describe('a session with none', () => {
  it('is refused nothing: no file, no process id, another process, a broken or an old file', () => {
    const bash = call('Bash', { command: 'ls' });
    expect(guard(bash)).toEqual(QUIET);
    expect(guard(call('CronCreate'), OWN, SIDE)).toEqual(QUIET);
    expect(existsSync(data())).toBe(false);
    hold();
    expect(guard(bash, {})).toEqual(QUIET);
    expect(guard(bash, { CLAUDE_PID: '4243' })).toEqual(QUIET);
    writeFileSync(join(data(), 'hold-4242.json'), '{"version":1,');
    expect(guard(bash)).toEqual(QUIET);
    holdThread(data(), 4242, 'thr-41', new Date(Date.now() - 601_000));
    expect(guard(bash)).toEqual(QUIET);
  }, 60_000);

  it('a call the guard cannot read passes, held or not', () => {
    hold();
    expect(guard('{"tool_name":"Bash",')).toEqual(QUIET);
    expect(unreadable((fd) => run('guard', fd, OWN))).toEqual(QUIET);
  }, 30_000);
});

describe('the mesh window', () => {
  const WINDOW = { ...OWN, COSMICWAVE_MESH_WINDOW: MARK };

  it('is never held, and its guard passes the side doors as if it had not been asked', () => {
    hold();
    for (const args of [[SIDE], []]) {
      const r = guard(call('mcp__ccd_pr__set_auto_merge'), WINDOW, ...args);
      expect(r).toEqual(QUIET);
    }
    expect(guard(call('Agent', { prompt: 'x' }), WINDOW)).toEqual(QUIET);
    expect(readdirSync(data())).toEqual(['hold-4242.json']);
  }, 30_000);

  it('a guard error on a side door lets it through, and on an edit still blocks it', () => {
    expect(unreadable((fd) => run('guard', fd, WINDOW, SIDE))).toEqual(QUIET);
    expect(guard('{"tool_name":"CronCreate",', WINDOW, SIDE)).toEqual(QUIET);
    const failed = 'mesh window: the guard failed on this call, so it is refused';
    const edit = unreadable((fd) => run('guard', fd, WINDOW));
    expect(edit).toEqual({ status: 2, stdout: '', stderr: failed });
    expect(guard('{"tool_name":"Edit",', WINDOW).status).toBe(2);
  }, 30_000);
});

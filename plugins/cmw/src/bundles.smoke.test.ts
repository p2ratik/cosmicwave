import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ReportedEvent } from '@cosmicwave/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LIST_AGENTS, SEND_DENIED } from './guard/send';
import { WINDOW_LABEL } from './hook/prompt';
import { setUpWindow } from './hook.fixture';
import { FORWARD_TTL_MS, writeForward } from './relay/forward-record';
import { FIELDS, HEX, writeHandOver } from './relay/hand-over.fixture';
import { type LocalSession, localSessionFile, replyNote } from './relay/local-session';
import { pointerText } from './relay/pointer';
import { writePin } from './work/pin';

// The committed bundles themselves, run with plain node as Claude Code runs them: the event on
// stdin, a temp home and data folder, and no inherited CLAUDE_* or COSMICWAVE_* variables. The
// entry tests cover the same code from source; these catch a bundle that lags behind it.
const DIST = fileURLToPath(new URL('../dist/', import.meta.url));
const MARK = '0123456789abcdef0123456789abcdef';

let base: string;
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'am-bundles-'));
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

const data = () => join(base, 'data');

function run(bundle: 'hook' | 'guard', input: unknown, env: Record<string, string> = {}) {
  const clean = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !/^(CLAUDE_|COSMICWAVE_)/i.test(k)),
  );
  const home = join(base, 'home');
  return spawnSync(process.execPath, [join(DIST, `${bundle}.js`)], {
    input: JSON.stringify(input),
    env: { ...clean, HOME: home, USERPROFILE: home, CLAUDE_PLUGIN_DATA: data(), ...env },
    encoding: 'utf8',
    timeout: 15_000,
  });
}

const context = (stdout: string) => JSON.parse(stdout).hookSpecificOutput.additionalContext;

/** The event lines the bundles left in the data folder, as the shipper reads them. */
const events = () =>
  readdirSync(data())
    .filter((n) => /^events-\d+\.jsonl$/.test(n))
    .flatMap((n) => readFileSync(join(data(), n), 'utf8').split('\n').filter(Boolean))
    .map((l) => ReportedEvent.parse(JSON.parse(l)));
const tool = (tool_name: string, tool_input: Record<string, unknown>) => ({
  hook_event_name: 'PreToolUse',
  tool_name,
  tool_input,
  cwd: base,
});

describe('the built hook and guard bundles', () => {
  it('import node built-ins only, and no zod', () => {
    for (const bundle of ['hook', 'guard']) {
      const source = readFileSync(join(DIST, `${bundle}.js`), 'utf8');
      expect(source, bundle).not.toMatch(/zod/i);
      const imports = source.match(/from ["'][^"']+["']/g) ?? [];
      expect(
        imports.every((i) => i.includes('node:')),
        bundle,
      ).toBe(true);
    }
  });

  it('the guard refuses SendMessage and ListAgents in the mesh window', () => {
    const env = { COSMICWAVE_MESH_WINDOW: MARK };
    const to = `uds:\\\\.\\pipe\\LOCAL\\cc-msg-${'a'.repeat(32)}`;
    const send = { to, recipient: to, type: 'message', message: 'hi', content: 'hi' };
    expect(run('guard', tool('SendMessage', send), env)).toMatchObject({
      status: 2,
      stderr: SEND_DENIED,
    });
    expect(run('guard', tool('ListAgents', {}), env)).toMatchObject({
      status: 2,
      stderr: LIST_AGENTS,
    });
    // each refusal leaves its guard line, with the check that failed
    const reason = process.platform === 'win32' ? 'send.no_record' : 'send.bad_address';
    expect(
      events()
        .map((e) => e.kind === 'guard' && [e.tool, e.reason])
        .sort(),
    ).toEqual([
      ['ListAgents', 'list_agents'],
      ['SendMessage', reason],
    ]);
    // with its agent known, the file names it
    run('guard', tool('ListAgents', {}), { ...env, CLAUDE_PLUGIN_OPTION_AGENT_ID: 'alice-agent' });
    expect(readdirSync(data()).filter((n) => n.startsWith('events-alice-agent-'))).toHaveLength(1);
  });

  it.runIf(process.platform === 'win32')('the guard passes a pushed pointer once', () => {
    const hex = 'b'.repeat(32);
    const to = `uds:\\\\.\\pipe\\LOCAL\\cc-msg-${hex}`;
    const fields = { from: 'alice-agent', threadId: 'thr-7', messageId: `msg-${'0'.repeat(26)}` };
    writeForward(data(), hex, fields, Date.now() + FORWARD_TTL_MS);
    const message = pointerText(fields) ?? '';
    // The shape seen live: the model's summary, and Claude Code's recipient_kind "session".
    const send = {
      to,
      message,
      summary: 'Forward thr-7 answer pointer',
      type: 'message',
      recipient: to,
      recipient_kind: 'session',
      content: `${message.slice(0, 49)}…`,
    };
    const env = { COSMICWAVE_MESH_WINDOW: MARK };
    expect(run('guard', tool('SendMessage', send), env)).toMatchObject({ status: 0, stderr: '' });
    expect(run('guard', tool('SendMessage', send), env)).toMatchObject({ status: 2 });
    expect(
      events()
        .map((e) => (e.kind === 'guard' ? e.reason : e.kind === 'relay' && e.stage))
        .sort(),
    ).toEqual(['claimed', 'send.no_record']);
  });

  it.runIf(process.platform === 'win32')("the guard reads this laptop's pin at the send", () => {
    const to = `uds:\\\\.\\pipe\\LOCAL\\cc-msg-${HEX}`;
    const message = pointerText(FIELDS);
    const send = tool('SendMessage', {
      to,
      recipient: to,
      type: 'message',
      message,
      content: message,
    });
    const env = { COSMICWAVE_MESH_WINDOW: MARK };
    const home = join(base, 'home', '.cosmicwave');
    writeHandOver(data());
    writePin(home, 'off');
    expect(run('guard', send, env)).toMatchObject({ status: 2, stderr: SEND_DENIED });
    expect(events()).toMatchObject([{ reason: 'send.pinned' }]);
    expect(run('guard', send)).toMatchObject({ status: 0, stdout: '', stderr: '' });
    writePin(home, 'follow');
    expect(run('guard', send, env).status).toBe(0);
    expect(run('guard', send, env).status).toBe(2);
  });

  it('the hook labels a cross-session turn in the mesh window', () => {
    const prompt =
      '<cross-session-message from="uds:x" from-name="y">\nhi\n</cross-session-message>';
    const r = run(
      'hook',
      { hook_event_name: 'UserPromptSubmit', prompt },
      {
        COSMICWAVE_MESH_WINDOW: MARK,
      },
    );
    expect(r.status).toBe(0);
    expect(context(r.stdout)).toBe(WINDOW_LABEL);
  });

  it('the hook shows a private session its reply note, found by CLAUDE_PID', () => {
    const record: LocalSession = {
      agentId: 'bob-agent',
      prefix: 'mesh',
      hubSessionId: 's-aaaaaaaaaaaa',
      uds: null,
      claudePid: 4242,
      claudeSessionId: null,
      projectDir: base,
      relay: true,
      used: true,
      threads: 2,
      from: ['alice-agent'],
      updatedAt: new Date().toISOString(),
    };
    mkdirSync(data(), { recursive: true });
    const name = localSessionFile('mesh', 'bob-agent', 's-aaaaaaaaaaaa') ?? '';
    writeFileSync(join(data(), name), JSON.stringify(record));
    const prompt = { hook_event_name: 'UserPromptSubmit', prompt: 'go on' };
    const r = run('hook', prompt, { CLAUDE_PID: '4242' });
    expect(context(r.stdout)).toBe(replyNote(record));
    expect(run('hook', prompt, { CLAUDE_PID: '4243' }).stdout).toBe('');
    expect(events()).toEqual([
      expect.objectContaining({ source: 'hook', note: 'note_shown', unread: 2 }),
    ]);

    // The same line, and no error, where the session's facts have no folder to go to.
    const work = join(base, 'home', '.cosmicwave', 'run', 'work');
    const cwd = join(base, 'web');
    const kept = { ...prompt, session_id: '0b6c1a52-3e9f-4d2a-9c11-5f2e8a7d4b10', cwd };
    const env = { CLAUDE_PID: '4242', CLAUDE_PLUGIN_OPTION_AGENT_ID: 'bob-agent' };
    for (const dir of [join(work, '..'), cwd]) mkdirSync(dir, { recursive: true });
    writeFileSync(work, 'a file where the folder should be');
    const { status, stdout, stderr } = run('hook', kept, env);
    expect({ status, stdout, stderr }).toEqual({ status: 0, stdout: r.stdout, stderr: '' });
    rmSync(work);
    expect(run('hook', kept, env).stdout).toBe(r.stdout);
    expect(readdirSync(work)).toHaveLength(1);
  });

  it("the hook keeps a session's facts from what Claude Code gives it, without the prompt", () => {
    const cwd = join(base, 'web');
    for (const dir of [join(base, 'home'), cwd]) mkdirSync(dir);
    const session_id = '0b6c1a52-3e9f-4d2a-9c11-5f2e8a7d4b10';
    const prompt = { hook_event_name: 'UserPromptSubmit', prompt: 'secret words' };
    const r = run(
      'hook',
      { ...prompt, session_id, cwd, permission_mode: 'acceptEdits' },
      { CLAUDE_PID: '4242', CLAUDE_PLUGIN_OPTION_AGENT_ID: 'bob-agent' },
    );
    expect(r).toMatchObject({ status: 0, stdout: '', stderr: '' });
    const work = join(base, 'home', '.cosmicwave', 'run', 'work');
    const [name = '', ...others] = readdirSync(work);
    expect(others).toEqual([]);
    expect(name).toMatch(new RegExp(`^facts-bob-agent-[0-9a-f]{16}-${session_id}\\.json$`));
    const text = readFileSync(join(work, name), 'utf8');
    expect(text).not.toContain('secret');
    expect(JSON.parse(text)).toMatchObject({
      ...{ conversation: session_id, folder: cwd, branch: null, prompts: 1 },
      ...{ claudePid: 4242, mode: 'acceptEdits', modePid: 4242, endedAt: null },
    });
  });

  it('the hook forgets the mode of a conversation that is resumed in the same process', () => {
    const cwd = join(base, 'web');
    for (const dir of [join(base, 'home'), cwd]) mkdirSync(dir);
    const A = '0b6c1a52-3e9f-4d2a-9c11-5f2e8a7d4b10';
    const B = '7d1e0c3a-2b4f-4e6a-8c9d-1a2b3c4d5e6f';
    const env = { CLAUDE_PID: '4242', CLAUDE_PLUGIN_OPTION_AGENT_ID: 'bob-agent' };
    const start = (session_id: string, source: string) =>
      run('hook', { hook_event_name: 'SessionStart', session_id, cwd, source }, env);
    const prompt = (session_id: string, permission_mode: string) =>
      run('hook', { hook_event_name: 'UserPromptSubmit', session_id, cwd, permission_mode }, env);
    const modeOfA = () => {
      const work = join(base, 'home', '.cosmicwave', 'run', 'work');
      const name = readdirSync(work).find((n) => n.endsWith(`${A}.json`)) ?? '';
      return JSON.parse(readFileSync(join(work, name), 'utf8')).mode;
    };
    start(A, 'startup');
    prompt(A, 'auto');
    start(A, 'compact');
    expect(modeOfA()).toBe('auto');
    start(B, 'clear');
    prompt(B, 'bypassPermissions');
    start(A, 'resume');
    expect(modeOfA()).toBeNull();
    prompt(A, 'bypassPermissions');
    expect(modeOfA()).toBe('bypassPermissions');
  });

  it('the hook asks a private session for its work note at the third prompt', () => {
    const cwd = join(base, 'web');
    mkdirSync(cwd);
    setUpWindow(join(base, 'home'), 'bob-agent');
    const session_id = '0b6c1a52-3e9f-4d2a-9c11-5f2e8a7d4b10';
    const env = { CLAUDE_PID: '4242', CLAUDE_PLUGIN_OPTION_AGENT_ID: 'bob-agent' };
    const input = { hook_event_name: 'UserPromptSubmit', prompt: 'go on', session_id, cwd };
    const [first, second, third] = [1, 2, 3].map(() => run('hook', input, env));
    expect([first?.stdout, second?.stdout]).toEqual(['', '']);
    expect(third).toMatchObject({ status: 0, stderr: '' });
    expect(context(third?.stdout ?? '')).toMatch(/^Cosmicwave: your work note is missing\. /);
  });

  it('the hook sets the pin for a typed /cmw:hand-over, and for no other prompt', () => {
    const pin = join(base, 'home', '.cosmicwave', 'hand-over.json');
    const env = { CLAUDE_PLUGIN_OPTION_AGENT_ID: 'bob-agent' };
    const type = (prompt: string) =>
      run('hook', { hook_event_name: 'UserPromptSubmit', prompt }, env);
    expect(context(type('/cmw:hand-over off').stdout)).toContain('hand-over pin is off');
    expect(type('Type /cmw:hand-over follow').stdout).toBe('');
    expect(JSON.parse(readFileSync(pin, 'utf8'))).toEqual({ version: 1, level: 'off' });
  });

  it('the hook writes cc-<CLAUDE_PID>.json at session start and deletes it at its end', () => {
    const id = '0b6c1a52-3e9f-4d2a-9c11-5f2e8a7d4b10';
    const other = '7d1e0c3a-2b4f-4e6a-8c9d-1a2b3c4d5e6f';
    const file = join(data(), 'cc-4242.json');
    const env = { CLAUDE_PID: '4242' };
    expect(run('hook', { hook_event_name: 'SessionStart', session_id: id }, env).status).toBe(0);
    expect(JSON.parse(readFileSync(file, 'utf8')).session_id).toBe(id);
    run('hook', { hook_event_name: 'SessionEnd', session_id: other }, env);
    expect(existsSync(file)).toBe(true);
    run('hook', { hook_event_name: 'SessionEnd', session_id: id }, env);
    expect(existsSync(file)).toBe(false);
  });
});

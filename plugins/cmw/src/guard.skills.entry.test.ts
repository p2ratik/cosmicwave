import { spawn } from 'node:child_process';
import { closeSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { holdThread } from './guard/hold';
import { writePin } from './work/pin';

// Skills and the answer hold on the committed guard bundle, run with plain node as hooks.json does.
// Home and data are temp folders, never the real ones.
const GUARD = fileURLToPath(new URL('../dist/guard.js', import.meta.url));
const hooks = JSON.parse(readFileSync(new URL('../hooks/hooks.json', import.meta.url), 'utf8'));
/** What hooks.json passes for the event, after the bundle's path. */
const ARGS: string[] = hooks.hooks.PreSkillShellCommand?.[0]?.hooks[0].args.slice(1) ?? [];
const QUIET = { status: 0, stdout: '', stderr: '' };
const WINDOW = { COSMICWAVE_MESH_WINDOW: '0123456789abcdef0123456789abcdef' };

let base: string;
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'am-skills-entry-'));
});
afterEach(() => rmSync(base, { recursive: true, force: true }));
const data = () => join(base, 'data');
const home = () => join(base, 'home');

type Result = { status: number | null; stdout: string; stderr: string };

/** `input` null: a stdin that never closes. A number: that file. */
function run(input: string | number | null, env: Record<string, string> = {}, args = ARGS) {
  const clean = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !/^(CLAUDE_|COSMICWAVE_)/i.test(k)),
  );
  const child = spawn(process.execPath, [GUARD, ...args], {
    stdio: [typeof input === 'number' ? input : 'pipe', 'pipe', 'pipe'],
    env: {
      ...{ ...clean, HOME: home(), USERPROFILE: home() },
      ...{ CLAUDE_PLUGIN_DATA: data(), CLAUDE_PID: '4242', ...env },
    },
  });
  let stdout = '';
  let stderr = '';
  child.stdout?.on('data', (d) => (stdout += d));
  child.stderr?.on('data', (d) => (stderr += d));
  if (typeof input === 'string') child.stdin?.end(input);
  return new Promise<Result>((resolve) =>
    child.on('close', (status) => resolve({ status, stdout, stderr })),
  );
}

const command = (more: object = {}) =>
  JSON.stringify({
    ...{ hook_event_name: 'PreSkillShellCommand', tool_name: 'Bash' },
    ...{ tool_input: { command: 'echo WALRUS' }, command_name: 'x:deploy' },
    ...{ command_source: 'plugin', invoked_by: 'claude', permission_mode: 'default', ...more },
  });
const skill = (name: string) =>
  JSON.stringify({
    ...{ hook_event_name: 'PreToolUse', tool_name: 'Skill', tool_input: { skill: name } },
  });
const hold = (checksSkills: boolean) =>
  holdThread(data(), 4242, 'thr-41', new Date(), checksSkills);
/** The reason, when the answer is a refusal in the documented form; else null. */
const reason = ({ status, stdout }: Result) => {
  if (stdout === '') return null;
  const out = JSON.parse(stdout).hookSpecificOutput;
  expect([status, out.hookEventName, out.permissionDecision]).toEqual([0, 'PreToolUse', 'deny']);
  return out.permissionDecisionReason;
};

describe('while a question is open', () => {
  it('a skill loads where its own commands are checked, and those are refused', async () => {
    hold(true);
    expect(await run(skill('x:deploy'), {}, ['side-door'])).toEqual(QUIET);
    for (const more of [{}, { permission_mode: 'bypassPermissions', tool_name: 'PowerShell' }])
      expect(reason(await run(command(more)))).toContain("a teammate's question open (thr-41)");
    expect(await run(command({ invoked_by: 'user' }))).toEqual(QUIET);
  }, 60_000);

  it('a skill is refused where they are not, as before, and the answering one loads', async () => {
    hold(false);
    expect(reason(await run(skill('x:deploy'), {}, ['side-door']))).toContain('thr-41');
    expect(await run(skill('cmw:mesh-collaboration'), {}, ['side-door'])).toEqual(QUIET);
  }, 60_000);

  it('the refusal leaves one event, with the tool and the code only', async () => {
    hold(true);
    await run(command());
    const [name, ...more] = readdirSync(data()).filter((n) => n.startsWith('events-'));
    const text = readFileSync(join(data(), name ?? ''), 'utf8');
    expect(more).toEqual([]);
    expect(JSON.parse(text)).toEqual({
      ...{ id: expect.any(String), at: expect.any(String), session: null, source: 'guard' },
      ...{ kind: 'guard', tool: 'Bash', decision: 'deny', reason: 'hold.question' },
    });
  }, 60_000);

  it('a command the guard cannot read runs', async () => {
    hold(true);
    expect(await run('{"tool_name":"Bash",')).toEqual(QUIET);
    const fd = openSync(join(base, 'write-only'), 'w');
    expect(await run(fd)).toEqual(QUIET);
    closeSync(fd);
  }, 60_000);

  it('with the pin on off, nothing is refused', async () => {
    hold(true);
    writePin(join(home(), '.cosmicwave'), 'off');
    expect(await run(command())).toEqual(QUIET);
  }, 60_000);
});

it('without one the command runs, also when stdin never closes, and nothing is written', async () => {
  expect(await run(command())).toEqual(QUIET);
  expect(await run(null)).toEqual(QUIET);
  expect(readdirSync(base)).toEqual([]);
}, 60_000);

it('in the mesh window nothing changes, not even when the guard fails', async () => {
  hold(true);
  expect(await run(command(), WINDOW)).toEqual(QUIET);
  expect(await run('{"tool_name":"Bash",', WINDOW)).toEqual(QUIET);
  expect(await run(null, WINDOW)).toEqual(QUIET);
  const fd = openSync(join(base, 'write-only'), 'w');
  expect(await run(fd, WINDOW)).toEqual(QUIET);
  closeSync(fd);
  expect(readdirSync(data())).toEqual(['hold-4242.json']);
}, 60_000);

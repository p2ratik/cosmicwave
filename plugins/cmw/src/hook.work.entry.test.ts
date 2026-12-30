import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ReportedEvent } from '@cosmicwave/protocol';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { WINDOW_LABEL } from './hook/prompt';
import { runHook, setUpWindow } from './hook.fixture';
import { replyNote } from './relay/local-session';

const AGENT = 'bob-agent';
const SESSION = 's-aaaaaaaaaaaa';
const MISSING =
  'Cosmicwave: your work note is missing. Call work_note with what this session does now and what it can answer about; the note stays on this laptop, for your own mesh window.';

let base: string;
let data: string;
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'am-hook-work-'));
  data = join(base, 'data');
  for (const dir of [data, join(base, 'web')]) mkdirSync(dir);
  setUpWindow(join(base, 'home'), AGENT);
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

/** Kills the hook when it first lists the kept notes and facts, as its time limit may. */
const KILLED_AT_PRUNE = `
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const list = fs.readdirSync;
fs.readdirSync = (dir, ...rest) =>
  /run.work$/.test(String(dir)) ? process.kill(process.pid, 'SIGKILL') : list(dir, ...rest);
syncBuiltinESMExports();
`;

it('a session start has printed its line before it looks through old files', async () => {
  const cwd = join(base, 'web');
  const session_id = '0b6c1a52-3e9f-4d2a-9c11-5f2e8a7d4b10';
  const input = { hook_event_name: 'SessionStart', source: 'startup', session_id, cwd };
  const env = { CLAUDE_PLUGIN_OPTION_AGENT_ID: AGENT, CLAUDE_PID: '4242', CLAUDE_PROJECT_DIR: cwd };
  const start = (more = {}) => runHook(base, JSON.stringify(input), { ...env, ...more });
  const whole = await start();
  expect(whole.status).toBe(0);
  expect(JSON.parse(whole.stdout).systemMessage).toBeTruthy();
  expect(readdirSync(join(base, 'home', '.cosmicwave', 'run', 'work'))).toHaveLength(1);

  const preload = join(base, 'killed-at-prune.mjs');
  writeFileSync(preload, KILLED_AT_PRUNE);
  const killed = await start({ NODE_OPTIONS: `--import ${pathToFileURL(preload).href}` });
  expect(killed.status).not.toBe(0);
  expect(killed.stdout).toBe(whole.stdout);
}, 30_000);

/** What a prompt of one private session adds to its context, or null. */
async function prompt(text = 'secret words', more: Record<string, string> = {}) {
  const cwd = join(base, 'web');
  const session_id = '0b6c1a52-3e9f-4d2a-9c11-5f2e8a7d4b10';
  const input = { hook_event_name: 'UserPromptSubmit', session_id, cwd, prompt: text };
  const env = { CLAUDE_PLUGIN_OPTION_AGENT_ID: AGENT, CLAUDE_PID: '4242', CLAUDE_PROJECT_DIR: cwd };
  const r = await runHook(base, JSON.stringify(input), { ...env, ...more });
  expect(r.status).toBe(0);
  return r.stdout && JSON.parse(r.stdout).hookSpecificOutput.additionalContext;
}

const events = () =>
  readdirSync(data)
    .filter((n) => n.startsWith(`events-${AGENT}-`))
    .flatMap((n) => readFileSync(join(data, n), 'utf8').split('\n').filter(Boolean))
    .map((l) => ReportedEvent.parse(JSON.parse(l)));

const stamp = { id: expect.any(String), at: expect.any(String), source: 'hook', kind: 'hook' };

it('the line comes with the pull line and the unread line, not instead of them', async () => {
  await prompt();
  await prompt();
  expect(events()).toEqual([]);
  const updatedAt = new Date().toISOString();
  const pull = {
    ...{ agentId: AGENT, sessionId: 's-bbbbbbbbbbbb', threads: 4, actions: 1 },
    ...{ from: ['alice-agent'], external: false, updatedAt },
  };
  writeFileSync(join(data, `pull-mesh-${AGENT}-s-bbbbbbbbbbbb.json`), JSON.stringify(pull));
  const own = {
    ...{ agentId: AGENT, prefix: 'mesh', hubSessionId: SESSION, uds: null, claudePid: 4242 },
    ...{ claudeSessionId: null, projectDir: base, relay: true, used: true, threads: 3 },
    ...{ from: ['alice-agent'], updatedAt },
  };
  writeFileSync(join(data, `sess-mesh-${AGENT}-${SESSION}.json`), JSON.stringify(own));
  const lines = (await prompt()).split('\n');
  expect(lines).toEqual([expect.stringContaining('4 unread'), replyNote(own), MISSING]);
  const left = events();
  expect(left).toHaveLength(3);
  // Exactly these fields: nothing of the note, nor why it was asked for.
  expect(left).toContainEqual({ ...stamp, session: SESSION, note: 'work_note_asked' });
  expect(left.map((e) => e.kind === 'hook' && e.note).sort()).toEqual([
    ...['note_shown', 'pull_shown', 'work_note_asked'],
  ]);
}, 30_000);

it('comes alone in a session that never used the mesh, and never in the window', async () => {
  const window = { COSMICWAVE_MESH_WINDOW: 'x' };
  for (let i = 0; i < 4; i++) expect(await prompt('hi', window)).toBe('');
  const message = '<cross-session-message from="uds:x">\nhi\n</cross-session-message>';
  expect(await prompt(message, window)).toBe(WINDOW_LABEL);
  expect([await prompt(), await prompt(), await prompt(), await prompt()]).toEqual([
    ...['', '', MISSING, ''],
  ]);
  const asked = events().filter((e) => e.kind === 'hook' && e.note === 'work_note_asked');
  expect(asked).toEqual([{ ...stamp, session: null, note: 'work_note_asked' }]);
}, 60_000);

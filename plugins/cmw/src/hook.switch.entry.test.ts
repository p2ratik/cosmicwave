import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { runHook } from './hook.fixture';

const A = '0b6c1a52-3e9f-4d2a-9c11-5f2e8a7d4b10';
const B = '0c6c1a52-3e9f-4d2a-9c11-5f2e8a7d4b10';

let base: string;
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'am-hook-switch-'));
  for (const dir of ['home', 'web']) mkdirSync(join(base, dir));
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

async function run(hook_event_name: string, session_id: string, more: object, pid = '4242') {
  const cwd = join(base, 'web');
  const env = { CLAUDE_PLUGIN_OPTION_AGENT_ID: 'bob-agent', CLAUDE_PID: pid };
  const input = JSON.stringify({ hook_event_name, session_id, cwd, ...more });
  const { status } = await runHook(base, input, { ...env, CLAUDE_PROJECT_DIR: cwd });
  expect(status).toBe(0);
}
const facts = (conversation: string) => {
  const work = join(base, 'home', '.cosmicwave', 'run', 'work');
  const name = readdirSync(work).find((n) => n.includes(conversation)) ?? '';
  return JSON.parse(readFileSync(join(work, name), 'utf8'));
};

const end = (reason: string) => run('SessionEnd', A, { reason });
const start = (source: string) => run('SessionStart', B, { source });

it.each<[string, string, (how: string) => Promise<unknown>]>([
  ['/clear', 'ran before its start', (how) => end(how).then(() => start(how))],
  ['/clear', 'ran after its start', (how) => start(how).then(() => end(how))],
  ['/resume', 'ran together with its start', (how) => Promise.all([start(how), end(how)])],
  ['/resume', 'was cut off', start],
])(
  'after %s the new conversation has the mode of the old, whose end %s',
  async (typed, _w, go) => {
    await run('UserPromptSubmit', A, { prompt: 'hi', permission_mode: 'acceptEdits' });
    const server = {
      ...{ agentId: 'bob-agent', prefix: 'mesh', hubSessionId: 's-aaaaaaaaaaaa', uds: null },
      ...{ claudePid: 4242, claudeSessionId: A, projectDir: base, relay: true, used: false },
      ...{ threads: 0, from: [], updatedAt: new Date().toISOString() },
    };
    const file = join(base, 'data', 'sess-mesh-bob-agent-s-aaaaaaaaaaaa.json');
    if (typed === '/resume') {
      writeFileSync(file, JSON.stringify(server));
      await run('UserPromptSubmit', B, { prompt: 'hi', permission_mode: 'default' }, '77');
    }
    await go(typed.slice(1));
    const record = JSON.parse(readFileSync(join(base, 'data', 'cc-4242.json'), 'utf8'));
    expect(record).toMatchObject({ session_id: B, owner: false });
    expect(facts(B)).toMatchObject({ mode: 'acceptEdits', modePid: 4242, endedAt: null });
  },
  60_000,
);

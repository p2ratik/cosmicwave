import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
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

async function run(hook_event_name: string, session_id: string, more: object) {
  const cwd = join(base, 'web');
  const env = { CLAUDE_PLUGIN_OPTION_AGENT_ID: 'bob-agent', CLAUDE_PID: '4242' };
  const input = JSON.stringify({ hook_event_name, session_id, cwd, ...more });
  const { status } = await runHook(base, input, { ...env, CLAUDE_PROJECT_DIR: cwd });
  expect(status).toBe(0);
}
const facts = (conversation: string) => {
  const work = join(base, 'home', '.cosmicwave', 'run', 'work');
  const name = readdirSync(work).find((n) => n.includes(conversation)) ?? '';
  return JSON.parse(readFileSync(join(work, name), 'utf8'));
};

const end = () => run('SessionEnd', A, { reason: 'clear' });
const start = () => run('SessionStart', B, { source: 'clear' });

it.each<[string, () => Promise<unknown>]>([
  ['before its start', () => end().then(start)],
  ['after its start', () => start().then(end)],
  ['together with it', () => Promise.all([start(), end()])],
])(
  'after /clear the new conversation has the mode of the old, whose end ran %s',
  async (_w, go) => {
    await run('UserPromptSubmit', A, { prompt: 'hi', permission_mode: 'acceptEdits' });
    await go();
    expect(facts(A)).toMatchObject({ endedAt: expect.any(String), wentOn: true });
    const record = JSON.parse(readFileSync(join(base, 'data', 'cc-4242.json'), 'utf8'));
    // Both at once: an end that wins finds the record still its own, and the start sees that end.
    expect(record).toMatchObject({ session_id: B, left: A, owner: false });
    expect(facts(B)).toMatchObject({ mode: 'acceptEdits', modePid: 4242, endedAt: null });
  },
  60_000,
);

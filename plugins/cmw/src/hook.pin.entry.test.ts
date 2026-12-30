import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ReportedEvent } from '@cosmicwave/protocol';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { runHook, setUpWindow } from './hook.fixture';

const AGENT = 'bob-agent';
const FOLLOW = '/cmw:hand-over follow';

let base: string;
let pin: string;
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'cmw-hook-pin-'));
  pin = join(base, 'home', '.cosmicwave', 'hand-over.json');
  for (const dir of ['data', 'web']) mkdirSync(join(base, dir));
  setUpWindow(join(base, 'home'), AGENT);
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

/** What a prompt of one private session adds to its context, or ''. */
async function prompt(text: string, more: Record<string, string> = {}): Promise<string> {
  const cwd = join(base, 'web');
  const session_id = '0b6c1a52-3e9f-4d2a-9c11-5f2e8a7d4b10';
  const input = { hook_event_name: 'UserPromptSubmit', session_id, cwd, prompt: text };
  const env = { CLAUDE_PLUGIN_OPTION_AGENT_ID: AGENT, CLAUDE_PID: '4242', CLAUDE_PROJECT_DIR: cwd };
  const r = await runHook(base, JSON.stringify(input), { ...env, ...more });
  expect(r.status).toBe(0);
  return r.stdout && JSON.parse(r.stdout).hookSpecificOutput.additionalContext;
}

const events = () =>
  readdirSync(join(base, 'data'))
    .filter((n) => n.startsWith(`events-${AGENT}-`))
    .flatMap((n) =>
      readFileSync(join(base, 'data', n), 'utf8')
        .split('\n')
        .filter(Boolean),
    )
    .map((l) => ReportedEvent.parse(JSON.parse(l)));

it('/cmw:hand-over off, typed alone, writes the pin, says so and leaves one event', async () => {
  const line = await prompt('/cmw:hand-over off');
  expect(line).toMatch(/^Cosmicwave: this laptop's hand-over pin is off: [^\n]+$/);
  expect(JSON.parse(readFileSync(pin, 'utf8'))).toEqual({ version: 1, level: 'off' });
  // Exactly these fields: not the level.
  expect(events()).toEqual([
    {
      ...{ id: expect.any(String), at: expect.any(String), source: 'hook', kind: 'hook' },
      ...{ session: null, note: 'pin_set' },
    },
  ]);
}, 30_000);

it('leaves the file untouched for a message, a longer prompt and the window', async () => {
  const kept = '{"version":1,"level":"off"}';
  writeFileSync(pin, kept);
  const message = `<cross-session-message from="uds:x">\n${FOLLOW}\n</cross-session-message>`;
  expect(await prompt(message)).toBe('');
  expect(await prompt(`${FOLLOW} now`)).toBe('');
  expect(await prompt(FOLLOW, { COSMICWAVE_MESH_WINDOW: 'x' })).toContain('was not changed');
  expect(readFileSync(pin, 'utf8')).toBe(kept);
  expect(events().filter((e) => e.kind === 'hook' && e.note === 'pin_set')).toEqual([]);
}, 60_000);

it('on off, no prompt asks for a work note, the one that sets it included', async () => {
  await prompt('one');
  await prompt('two');
  expect(await prompt('/cmw:hand-over off')).not.toContain('work note');
  expect(await prompt('four')).toBe('');
  expect(await prompt(FOLLOW)).toContain('your work note is missing');
}, 60_000);

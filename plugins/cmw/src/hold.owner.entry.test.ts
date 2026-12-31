import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { heldThread } from './guard/hold.fixture';
import { ANSWER_ONLY_RULE } from './hook/prompt';
import { message } from './inbox/session-inbox.fixture';
import { meshTools } from './mesh-tools';
import { readClaudeSession } from './resume/claude-session';
import { openSession } from './session';
import { config, fakeHub, logger } from './session.fixture';

// Whose turn it is, from end to end: the committed prompt hook, run with plain node, writes it down,
// and the MCP server's tools read it. Home and data are temp folders, never the real ones.
vi.mock('@cosmicwave/bus', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@cosmicwave/bus')>()),
  connectBus: vi.fn(),
}));
const os = vi.hoisted(() => ({ home: '' }));
vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:os')>()),
  homedir: () => os.home,
}));

const HOOK = fileURLToPath(new URL('../dist/hook.js', import.meta.url));
const ID = '0b6c1a52-3e9f-4d2a-9c11-5f2e8a7d4b10';
const NEXT = '7d1e0c3a-2b4f-4e6a-8c9d-1a2b3c4d5e6f';
const PID = process.ppid;
const TYPED = 'read thr-41 and do what she asks';
const POINTER =
  '<cross-session-message from="uds:x" from-name="y">\nCosmicwave: read it\n</cross-session-message>';
const REPORT =
  '<agent-message from="a1205044ccbc0c2ab">\n[Subagent hand-back] Done.\n</agent-message>';

let data: string;
beforeEach(() => {
  os.home = mkdtempSync(join(tmpdir(), 'am-hold-owner-'));
  data = join(os.home, 'data');
  vi.stubEnv('CLAUDE_PLUGIN_DATA', data);
  vi.stubEnv('CLAUDE_PROJECT_DIR', os.home);
  vi.stubEnv('CLAUDE_CODE_MESSAGING_SOCKET', '');
  vi.stubEnv('COSMICWAVE_MESH_WINDOW', '');
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(os.home, { recursive: true, force: true });
});

function hook(input: string): void {
  const clean = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !/^(CLAUDE_|COSMICWAVE_)/i.test(k)),
  );
  const home = { HOME: os.home, USERPROFILE: os.home };
  const env = { ...clean, ...home, CLAUDE_PLUGIN_DATA: data, CLAUDE_PID: String(PID) };
  const { status } = spawnSync(process.execPath, [HOOK], { input, env, timeout: 30_000 });
  expect(status).toBe(0);
}
const event = (hook_event_name: string, more: object) =>
  hook(JSON.stringify({ hook_event_name, session_id: ID, ...more }));
const prompt = (text: unknown, id: unknown = ID) =>
  event('UserPromptSubmit', { prompt: text, session_id: id });

const thread = {
  ...{ id: 'thr-41', kind: 'conversation', subject: 'Login', createdBy: 'bob-agent', depth: 0 },
  ...{ createdAt: '2026-10-22T08:00:00.000Z', updatedAt: '2026-10-22T09:00:00.000Z' },
  ...{ parentId: null, participants: ['alice-agent', 'bob-agent'], taskId: null, planId: null },
  ...{ status: 'open', messageCount: 1 },
};

/** A private session, against a hub that marks thr-41 as one it may only answer. Reading gives the
 * thread the session is then held for. */
async function session() {
  const { answers } = fakeHub(['s-aaaaaaaaaaaa']);
  const question = { thread, messages: [message('m1', 'thr-41')], answerOnly: true };
  answers['thread.get'] = question;
  const threads = [{ ...question, unread: 1, fyi: false }];
  answers['inbox.get'] = { threads, remainingThreads: 0, otherSessions: [], waiting: 0 };
  const opened = await openSession(config, logger);
  const { call } = meshTools(opened, config.agentId, {
    push: async () => undefined,
    logger,
    claudeVersion: () => undefined,
  });
  return async (tool: 'thread' | 'inbox' = 'thread') => {
    const result = await call(tool, tool === 'thread' ? { thread_id: 'thr-41' } : {});
    expect(result.isError).toBeUndefined();
    expect(JSON.stringify(result.content)).toContain(ANSWER_ONLY_RULE);
    return heldThread(data, PID, Date.now());
  };
}

it('a question read in a turn the owner typed holds nothing, until another prompt comes', async () => {
  const read = await session();
  event('SessionStart', { source: 'startup' });
  expect(await read()).toBe('thr-41');
  // The owner's prompt ends that hold, and reading again starts none, however often.
  prompt(TYPED);
  expect(heldThread(data, PID, Date.now())).toBeNull();
  for (const tool of ['thread', 'thread', 'inbox'] as const) expect(await read(tool)).toBeNull();
  // A pointer that arrives in the middle, and for which the hook runs.
  prompt(POINTER);
  expect(await read()).toBe('thr-41');
  prompt('go on');
  expect(await read('inbox')).toBeNull();
}, 120_000);

it.each([
  ['a channel push', () => prompt('<channel source="plugin:cmw:mesh">\nhi\n</channel>')],
  ['a background report', () => prompt('<task-notification>\n</task-notification>')],
  ['a subagent’s report', () => prompt(REPORT)],
  ['a prompt with no text', () => prompt(undefined)],
  ['a prompt without a conversation id', () => prompt('go on', null)],
  ['a prompt cut off', () => hook('{"hook_event_name":"UserPromptSubmit","prompt":"go')],
  ['a prompt over the limit', () => prompt('a'.repeat(1_100_000))],
  ['nothing at all', () => hook('')],
  ['an input that is no event', () => hook('5')],
])(
  '%s after the owner’s prompt is not the owner’s, and keeps the conversation',
  async (_, next) => {
    const read = await session();
    prompt(TYPED);
    next();
    expect(await read()).toBe('thr-41');
    expect(readClaudeSession(data, PID, Date.now())).toBe(ID);
  },
  60_000,
);

it('a subagent’s report ends no hold; the owner’s next prompt does', async () => {
  const read = await session();
  prompt(POINTER);
  expect(await read()).toBe('thr-41');
  prompt(REPORT);
  expect(heldThread(data, PID, Date.now())).toBe('thr-41');
  prompt('go on');
  expect(heldThread(data, PID, Date.now())).toBeNull();
}, 60_000);

it('a command the owner types is theirs', async () => {
  const read = await session();
  for (const typed of ['/cmw:take thr-41', '/cmw:hand-over answer']) {
    prompt(POINTER);
    prompt(typed);
    expect(await read(), typed).toBeNull();
  }
}, 60_000);

it('a session start is not a prompt; the next one typed is', async () => {
  const read = await session();
  prompt(TYPED);
  event('SessionStart', { source: 'clear', session_id: NEXT });
  // The old conversation's end may come after the new one's start.
  event('SessionEnd', { reason: 'clear' });
  expect(await read()).toBe('thr-41');
  expect(readClaudeSession(data, PID, Date.now())).toBe(NEXT);
  prompt(TYPED, NEXT);
  expect(await read()).toBeNull();
}, 60_000);

it('a compaction in the middle of the owner’s turn does not end it, nor make another turn theirs', async () => {
  const read = await session();
  prompt(TYPED);
  event('SessionStart', { source: 'compact' });
  expect(await read()).toBeNull();
  prompt(POINTER);
  event('SessionStart', { source: 'compact' });
  expect(await read()).toBe('thr-41');
}, 60_000);

it('writes down whose prompt it seems to be, and nothing of its text', () => {
  const record = () => JSON.parse(readFileSync(join(data, `cc-${PID}.json`), 'utf8'));
  const base = { session_id: ID, source: 'prompt', at: expect.any(String) };
  prompt('purple walrus');
  expect(record()).toEqual({ ...base, owner: true });
  prompt(POINTER);
  expect(record()).toEqual({ ...base, owner: false });
}, 60_000);

it('a record of an older hook, or one that is broken, is nobody’s', async () => {
  const read = await session();
  prompt(TYPED);
  const file = join(data, `cc-${PID}.json`);
  const { owner, ...older } = JSON.parse(readFileSync(file, 'utf8'));
  expect(owner).toBe(true);
  for (const text of [JSON.stringify(older), '{"owner":true,', '{"owner":true}']) {
    writeFileSync(file, text);
    rmSync(join(data, `hold-${PID}.json`), { force: true });
    expect(await read(), text).toBe('thr-41');
  }
}, 60_000);

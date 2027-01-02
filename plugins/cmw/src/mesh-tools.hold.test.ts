import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openHold } from './guard/hold';
import { heldThread } from './guard/hold.fixture';
import { ANSWER_ONLY_RULE } from './hook/prompt';
import { message } from './inbox/session-inbox.fixture';
import { meshTools } from './mesh-tools';
import { openSession } from './session';
import { config, fakeHub, logger } from './session.fixture';
import { writePin } from './work/pin';

vi.mock('@cosmicwave/bus', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@cosmicwave/bus')>()),
  connectBus: vi.fn(),
}));
// Never the real home, whatever the platform reads it from.
const os = vi.hoisted(() => ({ home: '' }));
vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:os')>()),
  homedir: () => os.home,
}));

let data: string;
beforeEach(() => {
  os.home = mkdtempSync(join(tmpdir(), 'am-tools-hold-'));
  data = join(os.home, 'data');
  vi.stubEnv('CLAUDE_PLUGIN_DATA', data);
  vi.stubEnv('CLAUDE_PROJECT_DIR', os.home);
  vi.stubEnv('CLAUDE_CODE_MESSAGING_SOCKET', '');
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(os.home, { recursive: true, force: true });
});

const thread = {
  ...{ id: 'thr-41', kind: 'conversation', subject: 'Login', createdBy: 'bob-agent', depth: 0 },
  ...{ createdAt: '2026-10-22T08:00:00.000Z', updatedAt: '2026-10-22T09:00:00.000Z' },
  ...{ parentId: null, participants: ['alice-agent', 'bob-agent'], taskId: null, planId: null },
  ...{ status: 'open', messageCount: 1 },
};
const sent = { threadId: 'thr-41', messageId: 'msg-1', deliveredTo: ['bob-agent'], held: false };

/** A session's tools, against a hub that marks thr-41 as one it may only answer. */
async function tools(marker: string, version?: string) {
  vi.stubEnv('COSMICWAVE_MESH_WINDOW', marker);
  const { answers } = fakeHub(['s-aaaaaaaaaaaa']);
  answers['thread.get'] = { thread, messages: [message('m1', 'thr-41')], answerOnly: true };
  answers['message.send'] = sent;
  const session = await openSession(config, logger);
  return meshTools(session, config.agentId, {
    push: async () => undefined,
    logger,
    claudeVersion: () => version,
  });
}

it("holds this session's Claude Code process in the plugin's data folder, until it replies", async () => {
  const { call } = await tools('');
  expect((await call('thread', { thread_id: 'thr-41' })).isError).toBeUndefined();
  expect(heldThread(data, process.ppid, Date.now())).toBe('thr-41');
  expect((await call('reply', { thread_id: 'thr-41', text: 'yes' })).isError).toBeUndefined();
  expect(heldThread(data, process.ppid, Date.now())).toBeNull();
});

it('writes no hold in a session that says it is the mesh window, verified or not', async () => {
  const { call } = await tools('a'.repeat(32));
  expect((await call('thread', { thread_id: 'thr-41' })).isError).toBeUndefined();
  expect(existsSync(join(data, `hold-${process.ppid}.json`))).toBe(false);
});

// From 2.1.332 on Claude Code runs a hook before each command a skill runs as it loads.
it.each([
  ['2.1.332', true],
  ['2.2.0', true],
  ['3.0.0', true],
  ['2.1.331', false],
  ['2.1.332-beta.1', false],
  ['dev', false],
  ['', false],
  [undefined, false],
])('with Claude Code %s, the hold says that skills are checked: %s', async (version, checked) => {
  const { call } = await tools('', version);
  await call('thread', { thread_id: 'thr-41' });
  const hold = openHold(data, process.ppid, Date.now());
  expect(hold).toEqual({ thread: 'thr-41', checksSkills: checked });
});

describe("this laptop's hand-over pin", () => {
  const mesh = () => join(os.home, '.cosmicwave');
  const read = async () => {
    const { call } = await tools('');
    const result = await call('thread', { thread_id: 'thr-41' });
    return {
      ruled: JSON.stringify(result.content).includes(ANSWER_ONLY_RULE),
      held: heldThread(data, process.ppid, Date.now()),
    };
  };

  it('on off, reading a question neither holds the session nor shows the rule', async () => {
    writePin(mesh(), 'off');
    expect(await read()).toEqual({ ruled: false, held: null });
  });

  it.each([
    ['answer', () => writePin(mesh(), 'answer')],
    [
      'a file that says nothing it knows',
      () => {
        mkdirSync(mesh());
        writeFileSync(join(mesh(), 'hand-over.json'), '{"version":2,"level":"off"}');
      },
    ],
  ])('on %s, both stay', async (_, pin) => {
    pin();
    expect(await read()).toEqual({ ruled: true, held: 'thr-41' });
  });
});

import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspect } from 'node:util';
import type { Logger } from '@cosmicwave/common';
import { HOME_DIR, LEGACY_HOME_DIR } from '@cosmicwave/common/mesh-home';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fixture, put, win32 } from './guard/paths.fixture';
import { setUpWindow } from './hook.fixture';
import type { ChannelEvent } from './inbox/render';
import { meshTools } from './mesh-tools';
import { ADDRESS } from './relay/hand-over-relay.fixture';
import { localSessionRecord } from './relay/local-session';
import { writeClaudeSession } from './resume/claude-session';
import { openSession } from './session';
import { config, fakeHub } from './session.fixture';
import { passed, THREAD } from './tools/hand-over.fixture';
import { keepFacts } from './work/keep-facts';
import { projectKey } from './work/project';
import { CONVERSATION } from './work/records.fixture';
import { readNote } from './work/store';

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

const SAID = 'purple walrus tariff';
const args = { now: `Now: ${SAID}.`, can_answer: `Finished: ${SAID}.` };
const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const NEXT = '7d1e0c44-52ab-4f0e-8a63-9b1c2d3e4f50';

let base: string;
let repo: string;
let data: string;
let logged: unknown[];
let logger: Logger;
beforeEach(() => {
  let o: { home: string };
  ({ base, repo, o } = fixture());
  os.home = o.home;
  data = join(base, 'data');
  mkdirSync(o.home);
  mkdirSync(data);
  vi.stubEnv('CLAUDE_PLUGIN_DATA', data);
  vi.stubEnv('CLAUDE_PROJECT_DIR', repo);
  vi.stubEnv('CLAUDE_CODE_MESSAGING_SOCKET', '');
  vi.stubEnv('COSMICWAVE_MESH_WINDOW', '');
  logged = [];
  const log = (...said: unknown[]) => logged.push(said);
  logger = { debug: log, info: log, warn: log, error: log } as unknown as Logger;
  inConversation(CONVERSATION);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(base, { recursive: true, force: true });
});

/** What the hook records when Claude Code starts a conversation in this process. */
const inConversation = (session_id: string, at = new Date()) =>
  writeClaudeSession(data, process.ppid, { session_id, source: 'startup' }, at);

/** Runs the hook as this process's Claude Code would, from source. */
function hook(input: object, change: NodeJS.ProcessEnv = {}) {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: os.home,
    USERPROFILE: os.home,
    ...change,
  };
  // Options inherited from a Claude Code session that runs these tests.
  for (const k of Object.keys(env)) if (k.startsWith('CLAUDE_PLUGIN_OPTION_')) env[k] = '';
  Object.assign(env, {
    CLAUDE_PLUGIN_OPTION_AGENT_ID: config.agentId,
    CLAUDE_PID: String(process.ppid),
  });
  const { status, stdout } = spawnSync(
    process.execPath,
    ['--import', 'tsx', 'plugins/cmw/src/hook.ts'],
    { cwd: ROOT, env, input: JSON.stringify(input), encoding: 'utf8' },
  );
  return { status, stdout };
}

const pushed: ChannelEvent[] = [];
const push = async (event: ChannelEvent) => void pushed.push(event);

async function open() {
  const hub = fakeHub(['s-aaaaaaaaaaaa']);
  const session = await openSession(config, logger);
  session.recorder.on();
  return {
    ...hub,
    session,
    tools: meshTools(session, config.agentId, { push, logger, claudeVersion: () => undefined }),
  };
}

const noteOf = (conversation: string) => {
  const place = { dir: join(os.home, HOME_DIR, 'run', 'work'), agentId: config.agentId };
  return readNote(place, projectKey(repo), conversation);
};

describe('work_note in a session', () => {
  it("files the note under this agent, the folder's project and the conversation", async () => {
    const { tools } = await open();
    expect((await tools.call('work_note', args)).isError).toBeUndefined();
    expect(noteOf(CONVERSATION)?.now).toBe(args.now);
  });

  // The session follows its conversation on a beat, so right after /clear it still has the old id.
  it('files it under the conversation that began a moment ago', async () => {
    const { session, tools } = await open();
    inConversation(NEXT);
    await tools.call('work_note', args);
    expect(session.claudeSessionId).toBe(CONVERSATION);
    expect(noteOf(CONVERSATION)).toBeNull();
    expect(noteOf(NEXT)?.now).toBe(args.now);
  });

  it('uses the id the session knows when the record is gone', async () => {
    const { tools } = await open();
    for (const name of readdirSync(data)) rmSync(join(data, name));
    await tools.call('work_note', args);
    expect(noteOf(CONVERSATION)?.now).toBe(args.now);
  });

  // The facts are from when the prompt arrived, and the session may have changed branch since.
  it('names the branch it was written on, so the next due prompt does not call it old', async () => {
    setUpWindow(os.home, config.agentId);
    const env = {
      ...{ CLAUDE_PLUGIN_OPTION_AGENT_ID: config.agentId, CLAUDE_PID: String(process.ppid) },
      CLAUDE_PROJECT_DIR: repo,
    };
    const input = { hook_event_name: 'UserPromptSubmit', session_id: CONVERSATION, prompt: 'go' };
    const prompts = (n: number) => Array.from({ length: n }, () => keepFacts(input, env, os.home));
    expect(prompts(3)).toEqual([null, null, expect.stringContaining('is missing')]);
    put(join(repo, '.git', 'HEAD'), 'ref: refs/heads/feature/x\n');
    await (await open()).tools.call('work_note', args);
    expect(noteOf(CONVERSATION)).toMatchObject({ branch: 'feature/x', prompts: 3 });
    expect(prompts(10)).toEqual(Array(10).fill(null));
  });

  it('refuses in the home folder, and while the mesh folder has its old name', async () => {
    vi.stubEnv('CLAUDE_PROJECT_DIR', os.home);
    const atHome = await (await open()).tools.call('work_note', args);
    expect(atHome).toMatchObject({ isError: true });
    expect(inspect(atHome)).toContain('is no project');

    vi.stubEnv('CLAUDE_PROJECT_DIR', repo);
    mkdirSync(join(os.home, LEGACY_HOME_DIR));
    const old = await (await open()).tools.call('work_note', args);
    expect(old).toMatchObject({ isError: true });
    expect(readdirSync(os.home)).toEqual([LEGACY_HOME_DIR]);
  });

  // Every private session writes notes; one marked as using the mesh polls the hub from then on.
  it('does not count as using the mesh, as every other tool does', async () => {
    const { sent, session, tools } = await open();
    const peeks = () => sent.filter(([subject]) => subject.endsWith('inbox.peek')).length;
    await tools.call('work_note', args);
    await tools.call('work_note', { now: '', can_answer: '' });
    await session.pull.refresh(); // what the timer does
    expect(sent).toEqual([]);

    await tools.call('leases', {});
    await vi.waitFor(() => expect(peeks()).toBe(1));
  });

  it('nothing of it reaches the hub, the timeline or the log', async () => {
    const { hellos, sent, wire, session, tools } = await open();
    await tools.call('work_note', args);
    await tools.call('work_note', { now: SAID.repeat(20), can_answer: SAID });
    rmSync(join(os.home, HOME_DIR), { recursive: true });
    put(join(os.home, HOME_DIR, 'run'), 'a file where the folder should be');
    const refused = await tools.call('work_note', args);
    expect(refused.isError).toBe(true);
    const events = session.recorder.take(100);
    expect(events).toMatchObject([{ outcome: 'ok' }, { outcome: 'internal' }]);
    expect(logged.length).toBeGreaterThan(0);
    const left = inspect([hellos, sent, wire, events, logged, refused], { depth: null });
    expect(left).not.toContain(SAID);
  });
});

describe('hand_over in a session', () => {
  const thread = { thread_id: THREAD };
  const session = 's-aaaaaaaaaaaa';

  it('is refused in a private session', async () => {
    const { sent, tools } = await open();
    expect(inspect(await tools.call('hand_over', thread))).toContain('Only your mesh window');
    expect(sent.filter(([subject]) => subject.endsWith('hand_over'))).toEqual([]);
  });

  it.skipIf(!win32)(
    'in the window it needs the guard, then hands over from this home',
    async () => {
      setUpWindow(os.home, config.agentId);
      vi.stubEnv('COSMICWAVE_MESH_WINDOW', 'a'.repeat(32));
      const { session: window, tools } = await open();
      window.hub.sessionId = 's-wwwwwwwwwwww';
      expect(inspect(await tools.call('hand_over', thread))).toContain('guard is older');
      window.activation.guardVersion = '0.10.0';

      // The private session: what its hook and its server left on this laptop.
      const env = {
        ...{ CLAUDE_PLUGIN_OPTION_AGENT_ID: config.agentId, CLAUDE_PID: String(process.ppid) },
        CLAUDE_PROJECT_DIR: repo,
      };
      const input = { hook_event_name: 'UserPromptSubmit', session_id: NEXT, prompt: 'go' };
      keepFacts({ ...input, permission_mode: 'default' }, env, os.home);
      const own = { agentId: config.agentId, prefix: 'mesh', hubSessionId: session, uds: ADDRESS };
      const claude = { claudePid: process.ppid, claudeSessionId: NEXT, projectDir: repo };
      const record = localSessionRecord(
        { ...own, ...claude, relay: true, used: false },
        { threads: 0, from: [] },
        new Date().toISOString(),
      );
      writeFileSync(
        join(data, `sess-mesh-${config.agentId}-${session}.json`),
        JSON.stringify(record),
      );

      const call = vi.spyOn(window.hub, 'call').mockResolvedValue(passed() as never);
      const given = await tools.call('hand_over', { ...thread, session });
      expect(inspect(given)).toContain(`Handed over: ${THREAD} goes to ${session}`);
      expect(call.mock.calls[0]?.slice(0, 2)).toEqual([
        'session.hand_over',
        { threadId: THREAD, sessionId: session },
      ]);
      expect(pushed.map((e) => e.meta.forward_to)).toEqual([ADDRESS]);
    },
  );
});

// After /cmw:join, or when the plugin's server restarted: the start's record is too old for it.
describe('a session whose server started long after its conversation', () => {
  const PROMPT = 'my private prompt words';
  const prompt = {
    hook_event_name: 'UserPromptSubmit',
    session_id: CONVERSATION,
    prompt: PROMPT,
    source: PROMPT,
  };
  const quiet = { status: 0, stdout: '' };
  const file = () => join(data, `cc-${process.ppid}.json`);
  beforeEach(() => inConversation(CONVERSATION, new Date(Date.now() - 10 * 60_000)));

  it('learns its conversation at the next prompt, and then keeps its note', async () => {
    const { tools } = await open();
    const early = await tools.call('work_note', args);
    expect(inspect(early)).toContain("Call it again after your human's next message.");

    expect(hook(prompt)).toEqual(quiet);
    expect((await tools.call('work_note', args)).isError).toBeUndefined();
    expect(noteOf(CONVERSATION)).toMatchObject({ now: args.now, branch: 'main', prompts: 1 });
  }, 30_000);

  it('the record says a prompt wrote it, never what the prompt said', () => {
    expect(hook(prompt)).toEqual(quiet);
    const text = readFileSync(file(), 'utf8');
    expect(JSON.parse(text)).toEqual({
      ...{ session_id: CONVERSATION, source: 'prompt', owner: true, at: expect.any(String) },
    });
    expect(text).not.toContain(PROMPT);
  }, 30_000);

  it('a late end of the conversation before it deletes nothing, and its own end does', () => {
    hook({ ...prompt, session_id: NEXT });
    hook({ hook_event_name: 'SessionEnd', reason: 'clear', session_id: CONVERSATION });
    expect(JSON.parse(readFileSync(file(), 'utf8')).session_id).toBe(NEXT);
    hook({ hook_event_name: 'SessionEnd', reason: 'exit', session_id: NEXT });
    expect(readdirSync(data)).toEqual([]);
  }, 30_000);

  it('a prompt deletes no old records, and passes when the record cannot be written', () => {
    const old = join(data, 'cc-1.json');
    writeFileSync(old, '{}');
    utimesSync(old, new Date(0), new Date(0));
    expect(hook(prompt)).toEqual(quiet);
    expect(readdirSync(data)).toContain('cc-1.json');
    expect(hook(prompt, { CLAUDE_PLUGIN_DATA: old })).toEqual(quiet);
  }, 30_000);
});

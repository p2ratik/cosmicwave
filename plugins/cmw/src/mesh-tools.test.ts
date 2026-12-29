import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { inspect } from 'node:util';
import type { Logger } from '@cosmicwave/common';
import { HOME_DIR, LEGACY_HOME_DIR } from '@cosmicwave/common/mesh-home';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fixture, put } from './guard/paths.fixture';
import { meshTools } from './mesh-tools';
import { writeClaudeSession } from './resume/claude-session';
import { openSession } from './session';
import { config, fakeHub } from './session.fixture';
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
const inConversation = (session_id: string) =>
  writeClaudeSession(data, process.ppid, { session_id, source: 'startup' }, new Date());

async function open() {
  const hub = fakeHub(['s-aaaaaaaaaaaa']);
  const session = await openSession(config, logger);
  session.recorder.on();
  return { ...hub, session, tools: meshTools(session, config.agentId) };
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

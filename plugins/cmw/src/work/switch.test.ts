// `/clear` and `/resume` in a running Claude Code: the conversation it goes to has the mode of the one
// it left. The steps are the hook's own: the conversation's record first, then the facts.
import * as fs from 'node:fs';
import { join } from 'node:path';
import { HOME_DIR } from '@cosmicwave/common/mesh-home';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fixture } from '../guard/paths.fixture';
import { deleteClaudeSession, writeClaudeSession } from '../resume/claude-session';
import { keepFacts } from './keep-facts';
import { projectKey } from './project';
import { type Facts, modeOf } from './records';
import { AGENT, ago, CONVERSATION, DAY, facts } from './records.fixture';
import { readFactsOf, writeFacts } from './store';
import { stateOf } from './target';

// The real file system, except that a test can step in before a write.
vi.mock('node:fs', async (importActual) => {
  const actual = await importActual<typeof import('node:fs')>();
  return { ...actual, writeFileSync: vi.fn(actual.writeFileSync) };
});

const A = CONVERSATION;
const B = A.replace('0b', '0c');
const C = A.replace('0b', '0d');
const P = 4242;

type Run = { pid: number; folder: string; agent: string };

let base: string;
let repo: string;
let home: string;
let data: string;
beforeEach(() => {
  let o: { home: string };
  ({ base, repo, o } = fixture());
  home = o.home;
  data = join(base, 'data');
  for (const dir of [home, data]) fs.mkdirSync(dir);
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

const place = (agentId = AGENT) => ({ dir: join(home, HOME_DIR, 'run', 'work'), agentId });
const of = (conversation: string, { folder = repo, agent = AGENT }: Partial<Run> = {}) =>
  readFactsOf(place(agent), projectKey(folder), conversation);
const mode = (conversation: string, run?: Partial<Run>) => {
  const f = of(conversation, run);
  return f && modeOf(f);
};

const record = (session_id: string, source: string, { pid = P }: Partial<Run> = {}) =>
  writeClaudeSession(data, pid, { session_id, source }, new Date());
function keep(hook_event_name: string, session_id: string, more: object, run: Partial<Run> = {}) {
  const { pid = P, folder = repo, agent = AGENT } = run;
  const env = {
    ...{ CLAUDE_PLUGIN_OPTION_AGENT_ID: agent, CLAUDE_PLUGIN_DATA: data },
    ...{ CLAUDE_PID: String(pid), CLAUDE_PROJECT_DIR: folder },
  };
  keepFacts({ hook_event_name, session_id, cwd: folder, ...more }, env, home);
}
const start = (conversation: string, source: string, run?: Partial<Run>) => {
  record(conversation, source, run);
  keep('SessionStart', conversation, { source }, run);
};
const prompt = (conversation: string, permission_mode: unknown, run?: Partial<Run>) => {
  record(conversation, 'prompt', run);
  keep('UserPromptSubmit', conversation, { prompt: 'hi', permission_mode }, run);
};
const end = (conversation: string, reason: string, run: Partial<Run> = {}) => {
  deleteClaudeSession(data, run.pid ?? P, conversation, reason);
  keep('SessionEnd', conversation, { reason }, run);
};
const daysAgo = (conversation: string, change: Partial<Facts> = {}) => {
  const at = new Date(Date.now() - 3 * DAY).toISOString();
  const old = { project: projectKey(repo), folder: repo, startedAt: at, lastPromptAt: at };
  writeFacts(place(), facts({ ...old, conversation, claudePid: P, modePid: P, ...change }));
};

const ORDERS = ['end first', 'start first'] as const;
type Order = (typeof ORDERS)[number];
const EACH = ORDERS.flatMap((order) => ['clear', 'resume'].map((how) => ({ order, how })));

/** One process goes from a conversation to another. */
function go(from: string, to: string, how: string, order: Order, run?: Partial<Run>, there = run) {
  if (order === 'end first') end(from, how, run);
  start(to, how, there);
  if (order === 'start first') end(from, how, run);
}

describe.each(EACH)('$how in a running Claude Code, $order', ({ order, how }) => {
  const state = (conversation: string, accepts = false) => {
    const f = of(conversation);
    if (!f) throw new Error('no facts');
    const session = {
      ...{ agentId: AGENT, prefix: 'mesh', hubSessionId: 's-aaaaaaaaaaaa', uds: 'uds:x' },
      ...{ claudePid: P, claudeSessionId: conversation, projectDir: repo, relay: true },
      ...{ used: false, threads: 0, from: [], updatedAt: ago(0) },
    };
    return stateOf(f, session, { alive: true, accepts }).state;
  };

  it('the session can be asked at once, with the mode of the conversation it left', () => {
    start(A, 'startup');
    prompt(A, 'acceptEdits');
    go(A, B, how, order);
    expect(of(B)).toMatchObject({ mode: 'acceptEdits', modePid: P, prompts: 0, endedAt: null });
    expect([state(A), state(B)]).toEqual(['closed', 'open']);
  });

  it('in bypass mode only where messages are accepted, in plan mode never', () => {
    prompt(A, 'bypassPermissions');
    go(A, B, how, order);
    expect([state(B), state(B, true)]).toEqual(['unreachable', 'open']);
    prompt(B, 'plan');
    go(B, C, how, order);
    expect(mode(C)).toBe('plan');
    expect([state(C), state(C, true)]).toEqual(['unreachable', 'unreachable']);
  });

  it('never the mode the other conversation had days ago', () => {
    daysAgo(B, { mode: 'auto', endedAt: new Date(Date.now() - 2 * DAY).toISOString() });
    prompt(A, 'plan');
    go(A, B, how, order);
    expect(mode(B)).toBe('plan');
    expect(of(B)).toMatchObject({ prompts: 4, endedAt: null });
  });

  it('the first prompt then sets the mode, as always', () => {
    prompt(A, 'auto');
    go(A, B, how, order);
    prompt(B, 'default');
    expect(mode(B)).toBe('default');
    prompt(B, 7);
    expect(mode(B)).toBeNull();
  });

  it('unknown when the conversation it left had no prompt in this process', () => {
    daysAgo(A, { mode: 'auto' });
    start(A, 'resume');
    go(A, B, how, order);
    expect(mode(B)).toBeNull();
  });

  it('again and again without a prompt, over a compaction and back: the mode goes along', () => {
    prompt(A, 'auto');
    go(A, B, how, order);
    start(B, 'compact');
    expect(mode(B)).toBe('auto');
    go(B, C, how, order);
    expect(mode(C)).toBe('auto');
    go(C, A, how, order);
    expect(mode(A)).toBe('auto');
    expect(of(A)?.endedAt).toBeNull();
  });

  it('two processes at once: each has its own', () => {
    const Q = { pid: 77 };
    const D = A.replace('0b', '0e');
    prompt(A, 'plan');
    prompt(B, 'auto', Q);
    go(A, C, how, order);
    go(B, D, how, order, Q);
    expect([mode(C), mode(D)]).toEqual(['plan', 'auto']);
  });

  it('to another project: its facts say the new folder, and no mode until the first prompt', () => {
    const web = join(base, 'web');
    fs.mkdirSync(web);
    prompt(A, 'auto');
    go(A, B, how, order, {}, { folder: web });
    expect(of(B, { folder: web })).toMatchObject({ folder: web, mode: null, modePid: null });
    // Nor as another agent.
    prompt(A, 'auto');
    go(A, C, how, order, {}, { agent: 'riya-agent' });
    expect(of(C, { agent: 'riya-agent' })).toMatchObject({ mode: null });
    expect([of(B), of(C)]).toEqual([null, null]);
  });
});

describe('the two events at the same time', () => {
  it("the whole end runs between the start's record and its facts", () => {
    prompt(A, 'auto');
    daysAgo(B, { mode: 'plan', endedAt: ago(0) });
    record(B, 'resume');
    end(A, 'resume');
    keep('SessionStart', B, { source: 'resume' });
    expect(mode(B)).toBe('auto');
  });

  it('the whole end runs just before the start writes its facts', async () => {
    const { writeFileSync } = await vi.importActual<typeof import('node:fs')>('node:fs');
    prompt(A, 'auto');
    record(B, 'clear');
    vi.mocked(fs.writeFileSync).mockImplementationOnce((...args) => {
      end(A, 'clear');
      writeFileSync(...args);
    });
    keep('SessionStart', B, { source: 'clear' });
    expect(mode(B)).toBe('auto');
  });

  it('an end that comes after a prompt changes nothing, whatever that prompt said', () => {
    for (const said of ['plan', undefined]) {
      prompt(A, 'auto');
      start(B, 'clear');
      prompt(B, said);
      const before = of(B);
      end(A, 'clear');
      expect(of(B)).toEqual(before);
      end(B, 'other');
    }
  });

  it('two starts before the first end: unknown, never the wrong one', () => {
    prompt(A, 'auto');
    start(B, 'clear');
    prompt(B, 'plan');
    start(C, 'clear');
    end(A, 'clear');
    expect(mode(C)).toBeNull();
    end(B, 'clear');
    expect(mode(C)).toBe('plan');
  });
});

describe('a new process with the id of one that is gone', () => {
  it.each<[string, () => void]>([
    ['was killed', () => undefined],
    ['ended in another way', () => end(A, 'prompt_input_exit')],
    ['ended without a reason', () => keep('SessionEnd', A, {})],
  ])('unknown until the first prompt: the old one %s', (_what, gone) => {
    for (const next of [B, A]) {
      prompt(A, 'auto');
      gone();
      start(next, 'resume');
      expect(mode(next)).toBeNull();
    }
  });

  it('unknown when the old one had just gone to another conversation, and was killed there', () => {
    for (const order of ORDERS) {
      prompt(A, 'auto');
      go(A, B, 'clear', order);
      expect(mode(B)).toBe('auto');
      start(C, 'resume');
      expect(mode(C), order).toBeNull();
    }
  });

  it('unknown when the old one was killed between its end and its next start, over a minute ago', () => {
    prompt(A, 'auto');
    end(A, 'clear');
    const left = of(A);
    if (!left) throw new Error('no facts');
    writeFacts(place(), { ...left, endedAt: new Date(Date.now() - 61_000).toISOString() });
    start(B, 'resume');
    expect(mode(B)).toBeNull();
  });

  it('visits the dead one and goes on, without a prompt: unknown', () => {
    for (const order of ORDERS) {
      prompt(A, 'auto');
      start(B, 'resume');
      go(B, A, 'resume', order);
      go(A, C, 'resume', order);
      expect(mode(C), order).toBeNull();
    }
  });

  it.each(['startup', 'fork', 'something new'])(
    'a start with source %s takes no mode',
    (source) => {
      prompt(A, 'auto');
      end(A, 'clear');
      start(B, source);
      expect(mode(B)).toBeNull();
    },
  );
});

it('the end of a conversation that runs on in another process gives nothing', () => {
  prompt(A, 'auto');
  prompt(A, 'plan', { pid: 77 });
  go(A, B, 'clear', 'end first');
  expect(mode(B)).toBeNull();
  expect(of(A)).toMatchObject({ claudePid: 77, endedAt: null });
});

it('what the clean-up at a start deletes gives no mode, and what it leaves does', () => {
  const at = new Date(Date.now() - 31 * DAY).toISOString();
  prompt(A, 'auto');
  const old = of(A);
  if (!old) throw new Error('no facts');
  writeFacts(place(), { ...old, startedAt: at, lastPromptAt: at });
  daysAgo(C, { startedAt: at, lastPromptAt: at });
  go(A, B, 'clear', 'end first');
  expect([of(A), of(C)]).toEqual([null, null]);
  expect(mode(B)).toBeNull();
});

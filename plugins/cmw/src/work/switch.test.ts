// `/clear` and `/resume` in a running Claude Code: the conversation it goes to has the mode of the one
// it left. The steps are the hook's own: whom it left, the conversation's record, then the facts.
import * as fs from 'node:fs';
import { join } from 'node:path';
import { HOME_DIR } from '@cosmicwave/common/mesh-home';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fixture } from '../guard/paths.fixture';
import type { LocalSession } from '../relay/local-session';
import {
  deleteClaudeSession,
  leftConversation,
  writeClaudeSession,
} from '../resume/claude-session';
import { keepFacts } from './keep-facts';
import { projectKey } from './project';
import { type Facts, modeOf } from './records';
import { AGENT, CONVERSATION, DAY, facts } from './records.fixture';
import { readFactsOf, writeFacts } from './store';
import { stateOf } from './target';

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
function keep(
  hook_event_name: string,
  session_id: string,
  more: object,
  run: Partial<Run> = {},
  left: string | null = null,
) {
  const { pid = P, folder = repo, agent = AGENT } = run;
  const env = {
    ...{ CLAUDE_PLUGIN_OPTION_AGENT_ID: agent, CLAUDE_PLUGIN_DATA: data },
    ...{ CLAUDE_PID: String(pid), CLAUDE_PROJECT_DIR: folder },
  };
  keepFacts({ hook_event_name, session_id, cwd: folder, ...more }, env, home, left);
}
const start = (conversation: string, source: string, run?: Partial<Run>) => {
  const left = leftConversation(data, String(run?.pid ?? P), source, Date.now());
  record(conversation, source, run);
  keep('SessionStart', conversation, { source }, run, left);
};
const prompt = (conversation: string, permission_mode: unknown, run?: Partial<Run>) => {
  record(conversation, 'prompt', run);
  keep('UserPromptSubmit', conversation, { prompt: 'hi', permission_mode }, run);
};
const end = (conversation: string, reason: string, run: Partial<Run> = {}) => {
  deleteClaudeSession(data, run.pid ?? P, conversation, reason);
  keep('SessionEnd', conversation, { reason }, run);
};
const session = (change: Partial<LocalSession> = {}): LocalSession => ({
  ...{ agentId: AGENT, prefix: 'mesh', hubSessionId: 's-aaaaaaaaaaaa', uds: 'uds:x' },
  ...{ claudePid: P, claudeSessionId: A, projectDir: repo, relay: true, used: false },
  ...{ threads: 0, from: [], updatedAt: new Date().toISOString(), ...change },
});
/** The record the MCP server of a process keeps, as it follows a conversation. */
const serve = (change: Partial<LocalSession>) => {
  const s = session({
    hubSessionId: `s-${String(change.claudePid ?? P).padStart(12, '0')}`,
    ...change,
  });
  fs.writeFileSync(join(data, `sess-mesh-${AGENT}-${s.hubSessionId}.json`), JSON.stringify(s));
};
const daysAgo = (conversation: string, change: Partial<Facts> = {}) => {
  const at = new Date(Date.now() - 3 * DAY).toISOString();
  const old = { project: projectKey(repo), folder: repo, startedAt: at, lastPromptAt: at };
  writeFacts(place(), facts({ ...old, conversation, claudePid: P, modePid: P, ...change }));
};

/** Claude Code may cut the end off, too. */
const ORDERS = ['end first', 'start first', 'no end'] as const;
type Order = (typeof ORDERS)[number];
const EACH = ORDERS.flatMap((order) => ['clear', 'resume'].map((how) => ({ order, how })));

/** One process, whose server followed the first conversation, goes to another. `/clear` needs no server. */
function go(from: string, to: string, how: string, order: Order, run?: Partial<Run>, there = run) {
  if (how === 'resume') serve({ claudePid: run?.pid ?? P, claudeSessionId: from });
  if (order === 'end first') end(from, how, run);
  start(to, how, there);
  if (order === 'start first') end(from, how, run);
}

describe.each(EACH)('$how in a running Claude Code, $order', ({ order, how }) => {
  const state = (conversation: string, accepts = false) => {
    const f = of(conversation);
    if (!f) throw new Error('no facts');
    return stateOf(f, session({ claudeSessionId: conversation }), { alive: true, accepts }).state;
  };

  it('the session can be asked at once, with the mode of the conversation it left', () => {
    start(A, 'startup');
    prompt(A, 'acceptEdits');
    go(A, B, how, order);
    expect(of(B)).toMatchObject({ mode: 'acceptEdits', modePid: P, prompts: 0, endedAt: null });
    expect(state(B)).toBe('open');
    expect(of(A)?.endedAt === null).toBe(order === 'no end');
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

it('an end that comes late changes nothing about the conversation that started', () => {
  prompt(A, 'auto');
  start(B, 'clear');
  prompt(B, 'plan');
  start(C, 'clear');
  const before = [of(B), of(C)];
  end(A, 'clear');
  expect([of(B), of(C)]).toEqual(before);
  expect(mode(C)).toBe('plan');
});

it("a first prompt whose hook ran before the start's: its mode stays after /clear", () => {
  prompt(A, 'auto');
  prompt(B, 'plan');
  start(B, 'clear');
  expect(mode(B)).toBe('plan');
});

describe('a start by a resume proves nothing alone', () => {
  const old = (ms: number) => new Date(Date.now() - ms).toISOString();

  it.each<[string, (() => void) | null, string | null]>([
    ['its server followed the conversation it left', () => serve({}), 'auto'],
    ['so it did a moment under two minutes ago', () => serve({ updatedAt: old(110_000) }), 'auto'],
    ['there is no record of a server', null, null],
    ['the record is over two minutes old', () => serve({ updatedAt: old(121_000) }), null],
    ["the record is another process's", () => serve({ claudePid: 77 }), null],
    ['the record names another conversation', () => serve({ claudeSessionId: C }), null],
    ['the record names the one it goes to', () => serve({ claudeSessionId: B }), null],
    ['the record names none', () => serve({ claudeSessionId: null }), null],
    [
      'a newer record of the process names none',
      () => {
        serve({ updatedAt: old(30_000) });
        serve({ hubSessionId: 's-bbbbbbbbbbbb', claudeSessionId: null });
      },
      null,
    ],
  ])('%s', (_what, server, expected) => {
    daysAgo(B, { mode: 'plan' });
    prompt(A, 'auto');
    server?.();
    start(B, 'resume');
    expect(mode(B)).toBe(expected);
  });

  it('a fresh one with a process id used before, of the conversation itself: unknown', () => {
    prompt(A, 'auto');
    start(A, 'resume');
    expect(mode(A)).toBeNull();
    // Nor does it bring the dead one's mode along when it goes on.
    go(A, B, 'resume', 'no end');
    go(B, C, 'clear', 'no end');
    expect([mode(B), mode(C)]).toEqual([null, null]);
  });

  it('unknown after an end for another reason, which takes the record of the conversation', () => {
    prompt(A, 'auto');
    serve({});
    end(A, 'prompt_input_exit');
    start(B, 'resume');
    expect(mode(B)).toBeNull();
  });
});

it.each(['startup', 'fork', 'something new'])('a start with source %s takes no mode', (source) => {
  prompt(A, 'auto');
  serve({});
  start(B, source);
  expect(mode(B)).toBeNull();
});

it('a conversation that went on in another process gives nothing', () => {
  prompt(A, 'auto');
  prompt(A, 'plan', { pid: 77 });
  start(B, 'clear');
  expect(mode(B)).toBeNull();
});

it('what the clean-up at a start deletes gives no mode', () => {
  const at = new Date(Date.now() - 31 * DAY).toISOString();
  daysAgo(A, { mode: 'auto', startedAt: at, lastPromptAt: at });
  record(A, 'prompt');
  start(B, 'clear');
  expect([of(A), mode(B)]).toEqual([null, null]);
});

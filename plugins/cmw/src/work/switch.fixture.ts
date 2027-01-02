// One laptop with a project and Claude Code processes that go from conversation to conversation, for the
// tests of what `/clear` and `/resume` bring along. The steps are the hook's own: whom it left, the
// conversation's record, then the facts. Importing it gives each test a new laptop.
import * as fs from 'node:fs';
import { join } from 'node:path';
import { HOME_DIR } from '@cosmicwave/common/mesh-home';
import { afterEach, beforeEach } from 'vitest';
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

export const A = CONVERSATION;
export const B = A.replace('0b', '0c');
export const C = A.replace('0b', '0d');
export const P = 4242;

type Run = { pid: number; folder: string; agent: string };

export let base: string;
export let repo: string;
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
export const of = (conversation: string, { folder = repo, agent = AGENT }: Partial<Run> = {}) =>
  readFactsOf(place(agent), projectKey(folder), conversation);
export const mode = (conversation: string, run?: Partial<Run>) => {
  const f = of(conversation, run);
  return f && modeOf(f);
};

export const record = (session_id: string, source: string, { pid = P }: Partial<Run> = {}) =>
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
export const start = (conversation: string, source: string, run?: Partial<Run>) => {
  const left = leftConversation(data, String(run?.pid ?? P), source, Date.now());
  record(conversation, source, run);
  keep('SessionStart', conversation, { source }, run, left);
};
export const prompt = (conversation: string, permission_mode: unknown, run?: Partial<Run>) => {
  record(conversation, 'prompt', run);
  keep('UserPromptSubmit', conversation, { prompt: 'hi', permission_mode }, run);
};
export const end = (conversation: string, reason: string, run: Partial<Run> = {}) => {
  deleteClaudeSession(data, run.pid ?? P, conversation, reason);
  keep('SessionEnd', conversation, { reason }, run);
};
export const session = (change: Partial<LocalSession> = {}): LocalSession => ({
  ...{ agentId: AGENT, prefix: 'mesh', hubSessionId: 's-aaaaaaaaaaaa', uds: 'uds:x' },
  ...{ claudePid: P, claudeSessionId: A, projectDir: repo, relay: true, used: false },
  ...{ threads: 0, from: [], updatedAt: new Date().toISOString(), ...change },
});
/** The record the MCP server of a process keeps, as it follows a conversation. */
export const serve = (change: Partial<LocalSession>) => {
  const s = session({
    hubSessionId: `s-${String(change.claudePid ?? P).padStart(12, '0')}`,
    ...change,
  });
  fs.writeFileSync(join(data, `sess-mesh-${AGENT}-${s.hubSessionId}.json`), JSON.stringify(s));
};
/** Facts another process left. */
export const daysAgo = (
  conversation: string,
  change: Partial<Facts> = {},
  run: Partial<Run> = {},
) => {
  const { folder = repo, agent = AGENT } = run;
  const at = new Date(Date.now() - 3 * DAY).toISOString();
  const old = { project: projectKey(folder), folder, agent, startedAt: at, lastPromptAt: at };
  writeFacts(place(agent), facts({ ...old, conversation, claudePid: 9, modePid: 9, ...change }));
};

/** Claude Code may cut the end off, too. */
export const ORDERS = ['end first', 'start first', 'no end'] as const;
type Order = (typeof ORDERS)[number];

/** One process, whose server followed the first conversation, goes to another. `/clear` needs no server. */
export function go(
  from: string,
  to: string,
  how: string,
  order: Order,
  run?: Partial<Run>,
  there = run,
) {
  if (how === 'resume') {
    serve({ claudePid: run?.pid ?? P, claudeSessionId: from });
    if (!of(to, there)) daysAgo(to, { mode: 'default' }, there);
  }
  if (order === 'end first') end(from, how, run);
  start(to, how, there);
  if (order === 'start first') end(from, how, run);
}

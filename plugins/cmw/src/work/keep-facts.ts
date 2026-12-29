// The hook's part of what a laptop keeps about a conversation. Built-ins only: the hook's bundle
// imports this.
import { hookAgentId } from '../agent-id';
import { tagged } from '../hook/prompt';
import { branchOf } from './branch';
import { type FactsEvent, nextFacts } from './facts';
import { projectAt, projectKey } from './project';
import { pruneWork, readFactsOf, workPlace, writeFacts } from './store';

/** The fields read from the hook's input; of `prompt`, only how it starts. */
interface Input {
  hook_event_name?: unknown;
  session_id?: unknown;
  cwd?: unknown;
  permission_mode?: unknown;
  prompt?: unknown;
  source?: unknown;
}

const KINDS = new Map<unknown, FactsEvent['kind']>([
  ['SessionStart', 'start'],
  ['UserPromptSubmit', 'prompt'],
  ['SessionEnd', 'end'],
]);

function keep(input: Input | null, env: NodeJS.ProcessEnv, home: string): void {
  const kind = KINDS.get(input?.hook_event_name);
  const conversation = input?.session_id;
  // The same folder as the MCP server's, or the two would file one session under two projects.
  const folder = env.CLAUDE_PROJECT_DIR ?? input?.cwd;
  const pid = /^[1-9]\d{0,9}$/.exec(env.CLAUDE_PID ?? '')?.[0];
  if (!kind || !pid || env.COSMICWAVE_MESH_WINDOW) return;
  // The store refuses a conversation that is no id.
  if (typeof folder !== 'string' || typeof conversation !== 'string') return;
  const place = workPlace(home, hookAgentId(env, home));
  if (!place) return;
  const o = { platform: process.platform, home };
  const at = projectAt(folder, o);
  if (!at) return;

  const now = new Date();
  // Before the old facts are read: a conversation resumed after they expired begins anew, and what
  // is written now is not deleted.
  if (kind === 'start') pruneWork(place, now.getTime());
  const project = projectKey(at.root);
  const facts = nextFacts(
    readFactsOf(place, project, conversation),
    {
      ...{ kind, agent: place.agentId, project, conversation, folder },
      branch: at.checkout && branchOf(at.checkout, o),
      claudePid: Number(pid),
      mode: input?.permission_mode,
      fromSession: tagged(input?.prompt),
      source: input?.source,
    },
    now,
  );
  if (facts) writeFacts(place, facts);
}

/** Records what this run of the hook says about its session. Never throws: a full disk or a locked
 * folder must not cost a prompt anything. */
export function keepFacts(input: unknown, env: NodeJS.ProcessEnv, home: string): void {
  try {
    keep(input as Input | null, env, home);
  } catch {
    // The next prompt tries again.
  }
}

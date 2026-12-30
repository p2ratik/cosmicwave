// The hook's part of what a laptop keeps about a conversation. Built-ins only: the hook's bundle
// imports this.
import { meshHome } from '@cosmicwave/common/mesh-home';
import { hookAgentId } from '../agent-id';
import { tagged } from '../hook/prompt';
import { windowStartState } from '../window/start-state';
import { branchOf } from './branch';
import { type FactsEvent, nextFacts, withModeOf } from './facts';
import { readPin } from './pin';
import { projectAt, projectKey } from './project';
import { askForNote } from './remind';
import { pruneOwn, pruneWork, readFactsOf, readNote, workPlace, writeFacts } from './store';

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

function keep(
  input: Input | null,
  env: NodeJS.ProcessEnv,
  home: string,
  left: string,
): string | null {
  const kind = KINDS.get(input?.hook_event_name);
  const conversation = input?.session_id;
  // The same folder as the MCP server's, or the two would file one session under two projects.
  const folder = env.CLAUDE_PROJECT_DIR ?? input?.cwd;
  const pid = /^[1-9]\d{0,9}$/.exec(env.CLAUDE_PID ?? '')?.[0];
  if (!kind || !pid || env.COSMICWAVE_MESH_WINDOW) return null;
  // The store refuses a conversation that is no id.
  if (typeof folder !== 'string' || typeof conversation !== 'string') return null;
  const place = workPlace(home, hookAgentId(env, home));
  if (!place) return null;
  const { platform } = process;
  const o = { platform, home };
  const at = projectAt(folder, o);
  if (!at) return null;

  const now = new Date();
  const project = projectKey(at.root);
  // Before the old facts are read: a conversation resumed after they expired begins anew, and what
  // is written now is not deleted. Its own files first, since the prune may run out of time.
  if (kind === 'start') {
    pruneOwn(place, project, conversation, now.getTime());
    pruneWork(place, now.getTime());
  }
  const fromSession = tagged(input?.prompt);
  const old = readFactsOf(place, project, conversation);
  const next = nextFacts(
    old,
    {
      ...{ kind, agent: place.agentId, project, conversation, folder },
      branch: at.checkout && branchOf(at.checkout, o),
      claudePid: Number(pid),
      mode: input?.permission_mode,
      fromSession,
      source: input?.source,
    },
    now,
  );
  if (!next) return null;
  // Read before anything is written, since a conversation can be resumed from itself; and under this
  // agent and project only, so nothing comes along from another one.
  const facts = withModeOf(readFactsOf(place, project, left), old, next, input?.source);
  const line =
    kind === 'prompt' && !fromSession
      ? askForNote({
          facts,
          note: readNote(place, project, conversation),
          windowSetUp: () => windowStartState(env, place.agentId, home, platform).setUp,
          pin: () => readPin(meshHome(home)),
          nowMs: now.getTime(),
        })
      : null;
  // Asked only if that is written down too, or the line would come on every prompt.
  const wrote = writeFacts(place, line ? { ...facts, askedAt: facts.prompts } : facts);
  return wrote ? line : null;
}

/** Records what this run of the hook says about its session, and returns the line that asks for its
 * work note when that is due. `left` is the conversation a start's process left (`leftConversation`).
 * Never throws: a full disk or a locked folder must not cost a prompt anything. */
export function keepFacts(
  input: unknown,
  env: NodeJS.ProcessEnv,
  home: string,
  left: string | null = null,
): string | null {
  try {
    // The store has nothing for what is no id.
    return keep(input as Input | null, env, home, left ?? '');
  } catch {
    return null; // The next prompt tries again.
  }
}

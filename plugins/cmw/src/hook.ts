import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { meshHome } from '@cosmicwave/common/mesh-home';
import { hookAgentId } from './agent-id';
import { clearHold } from './guard/hold';
import { byOwner, type PromptLine, promptContext, unreadInput } from './hook/prompt';
import {
  announce,
  isStateFile,
  type PullState,
  pullStateDirs,
  readJsonFiles,
  selectStates,
} from './pull/state';
import { type LocalSession, ownLocalSession, readLocalSessions } from './relay/local-session';
import {
  deleteClaudeSession,
  leftConversation,
  pruneSessionRecords,
  writeClaudeSession,
} from './resume/claude-session';
import { leaveEvent } from './telemetry/events-file';
import { anyFresh, isHeartbeatFile, windowAddresses } from './window/heartbeat';
import { sessionStartOutput } from './window/session-start';
import { windowStartState } from './window/start-state';
import { keepFacts } from './work/keep-facts';
import { setPin } from './work/set-pin';

/**
 * The plugin's UserPromptSubmit / SessionStart / SessionEnd hook (dist/hook.js, ADR 0008):
 * when a pull-only session in this project has unread mesh work, it adds one line
 * of context saying so. A private session gets its reply note, or on a cross-session turn a label
 * saying whether it is a verified pointer from its mesh window (one that never used the mesh gets
 * only the label of a verified pointer). Session start and each prompt record the conversation id
 * for the MCP server, with whether the prompt may be the owner's, and session end deletes it, except on
 * `/clear` and `/resume`, where the next start replaces it. Each
 * run also keeps a few facts about any session but the mesh window in a file on the laptop
 * (work/keep-facts.ts), never the prompt's text, and now and then a prompt there gets a line that asks
 * for the session's work note. A prompt that is exactly `/cmw:hand-over off`, `answer` or `follow` sets
 * this laptop's pin (work/pin.ts). A prompt its owner may have typed ends the hold of a session with a
 * teammate's question open (guard/hold.ts). It prints nothing otherwise, never fails the prompt and
 * always exits 0. A line it adds leaves a timeline event (which line and a count, never the prompt).
 * Node built-ins only: it runs on every prompt.
 */

const EVENTS = new Set(['UserPromptSubmit', 'SessionStart', 'SessionEnd']);
const STDIN_WAIT_MS = 1000;
const MAX_STDIN = 1_000_000;

/** Claude Code writes the event as JSON and closes stdin; never wait on it for long. */
function readStdin(): Promise<string> {
  return new Promise((resolve) => {
    let data = '';
    const done = () => {
      clearTimeout(timer);
      process.stdin.destroy();
      resolve(data);
    };
    const timer = setTimeout(done, STDIN_WAIT_MS);
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk: string) => {
      data += chunk;
      if (data.length > MAX_STDIN) done();
    });
    process.stdin.on('end', done);
    process.stdin.on('error', done);
  });
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** SessionStart: the window's rules, or a one-time hint that nothing is listening. */
function sessionStart(source: unknown): {
  additionalContext: string | null;
  systemMessage: string | null;
} {
  const env = process.env;
  const home = homedir();
  const { policy, setUp, stale } = windowStartState(
    env,
    hookAgentId(env, home),
    home,
    process.platform,
  );
  const dir = pullStateDirs(env, home)[0];
  return sessionStartOutput({
    source: typeof source === 'string' ? source : undefined,
    marked: !!env.COSMICWAVE_MESH_WINDOW,
    policy,
    enrolled: existsSync(join(meshHome(home), 'agent.json')) || !!env.CLAUDE_PLUGIN_OPTION_AGENT_ID,
    hintOff: env.COSMICWAVE_MESH_WINDOW_HINT === 'off',
    listening: !!dir && anyFresh(readJsonFiles(dir, isHeartbeatFile), Date.now()),
    setUp,
    stale,
  });
}

/** This private session's own fresh record (matched by `CLAUDE_PID`), if it has one. */
function ownSession(dirs: readonly string[], now: number): LocalSession | null {
  const sessions = dirs.flatMap((d) => readLocalSessions(d, now));
  return ownLocalSession(sessions, Number(process.env.CLAUDE_PID), now);
}

/** A line for this prompt, and the hub session of the private session it is for, if known. */
type Added = { line: PromptLine; session: string | null };

const added = (line: PromptLine | null, own: LocalSession | null): Added | null =>
  line && { line, session: own?.hubSessionId ?? null };

/**
 * An input cut at MAX_STDIN or the wait, or not JSON: a sender controls a cross-session turn's
 * length, so the mesh window, and a private session that used the mesh, still get their label.
 */
function unreadLine(text: string, dirs: readonly string[]): Added | null {
  const marked = !!process.env.COSMICWAVE_MESH_WINDOW;
  const own = marked ? null : ownSession(dirs, Date.now());
  return added(unreadInput(text, marked, own?.used === true), own);
}

/** UserPromptSubmit: a private session's reply note, or the label of a cross-session turn. */
function promptLine(prompt: unknown, dirs: readonly string[]): Added | null {
  const marked = !!process.env.COSMICWAVE_MESH_WINDOW;
  const now = Date.now();
  const own = marked ? null : ownSession(dirs, now);
  const beats = own ? dirs.flatMap((d) => readJsonFiles(d, isHeartbeatFile)) : [];
  const addresses = own ? windowAddresses(beats, own.prefix, own.agentId, now) : [];
  return added(promptContext({ prompt, marked, own, windowAddresses: addresses }), own);
}

/**
 * The conversation id by `CLAUDE_PID`, for this process's MCP server; best effort. Written at each
 * prompt too: a server that started late (a join, a restart) takes the start's record for a dead
 * process's, and the hook can't tell when that server started. A prompt also says whether it may be
 * the owner's; a start, or an input that can't be read, never does. A compaction is no new turn: it
 * leaves its conversation's record as the last prompt wrote it. Returns the conversation this process
 * left, at a start that follows one.
 */
function recordConversation(dir: string, input: Input | null): string | null {
  const pid = process.env.CLAUDE_PID;
  const event = input?.hook_event_name;
  let left: string | null = null;
  try {
    if (event === 'SessionEnd') {
      deleteClaudeSession(dir, pid, input?.session_id, input?.reason);
      return null;
    }
    const prompt = event === 'UserPromptSubmit';
    if (event === 'SessionStart') {
      left = leftConversation(dir, pid, input?.source, Date.now());
      pruneSessionRecords(dir, Date.now());
    }
    const source = prompt ? 'prompt' : input?.source;
    const owner = prompt && byOwner(input?.prompt);
    writeClaudeSession(dir, pid, { session_id: input?.session_id, source, owner }, new Date());
  } catch {
    // A full disk or a locked folder must not cost the session its context.
  }
  return left;
}

type Input = {
  hook_event_name?: unknown;
  source?: unknown;
  reason?: unknown;
  prompt?: unknown;
  session_id?: unknown;
};

/**
 * The pull-only session's line (ADR 0008), recorded as pull_shown with the unread threads it
 * names. Any session in the project shows it, so the event names the session the hook ran in (by
 * the reply note's rule), never the pull session the line is about.
 */
function pullLine(states: readonly PullState[], dirs: readonly string[]): string | null {
  const line = announce(states);
  if (!line) return null;
  const unread = states.reduce((n, s) => n + s.threads, 0);
  const own = process.env.COSMICWAVE_MESH_WINDOW ? null : ownSession(dirs, Date.now());
  const session = own?.hubSessionId ?? null;
  leaveEvent('hook', session, () => ({ kind: 'hook', note: 'pull_shown', unread }));
  return line;
}

/** UserPromptSubmit: the line that answers `/cmw:hand-over`, once its pin is written. */
function pinLine(prompt: unknown, dirs: readonly string[]): Added | null {
  const line = setPin(prompt, process.env, homedir());
  return line && added(line, ownSession(dirs, Date.now()));
}

/** The line that asks a session for its work note. */
function askLine(text: string | null, dirs: readonly string[]): Added | null {
  return text ? added({ text, note: 'work_note_asked' }, ownSession(dirs, Date.now())) : null;
}

/** UserPromptSubmit's output, then each line's timeline event (its note and count only). */
function prompted(event: string, pull: string | null, all: readonly (Added | null)[]): void {
  const lines = all.filter((a) => a !== null);
  const context = [pull, ...lines.map((a) => a.line.text)].filter(Boolean).join('\n');
  if (context) {
    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: { hookEventName: event, additionalContext: context },
      }),
    );
  }
  for (const { line, session } of lines) {
    const { note, unread } = line;
    if (!note) continue;
    leaveEvent('hook', session, () => ({ kind: 'hook', note, unread }));
  }
}

/** Prints the hook's answer, and is done once it has left the process: a write to a pipe may wait. */
const print = (answer: object) =>
  new Promise<void>((done) => process.stdout.write(JSON.stringify(answer), () => done()));

/** SessionStart's output: the pull-only line, the window's rules or the hint. */
async function started(source: unknown, pull: string | null): Promise<void> {
  const start = sessionStart(source);
  const context = [pull, start.additionalContext].filter(Boolean).join('\n');
  if (!context && !start.systemMessage) return;
  await print({
    ...(start.systemMessage ? { systemMessage: start.systemMessage } : {}),
    hookSpecificOutput: {
      hookEventName: 'SessionStart',
      ...(context ? { additionalContext: context } : {}),
    },
  });
}

async function main(): Promise<void> {
  const text = await readStdin();
  const input = parse(text) as Input | null;
  const dirs = pullStateDirs(process.env, homedir());
  const [dir] = dirs;
  // First, and for an input that can't be read too: the last prompt's record must not outlive it.
  const left = dir ? recordConversation(dir, input) : null;
  const unread = input === null ? unreadLine(text, dirs) : null;
  const event = unread ? 'UserPromptSubmit' : input?.hook_event_name;
  if (typeof event !== 'string' || !EVENTS.has(event)) return;
  // Whoever types at the session decides there, so a teammate's open question stops holding it. An
  // input that could not be read (input is null) has no prompt, and ends nothing.
  if (dir && event === 'UserPromptSubmit' && byOwner(input?.prompt)) {
    clearHold(dir, process.env.CLAUDE_PID);
  }
  // Before the work note's line, which a pin on `off` stops.
  const pin = event === 'UserPromptSubmit' ? pinLine(input?.prompt, dirs) : null;
  const keep = () => keepFacts(input, process.env, homedir(), left);
  // A prompt's output needs it. A start's does not, and a start tidies old files first.
  const ask = event === 'SessionStart' ? null : keep();
  if (event === 'SessionEnd') return;
  const values = dirs.flatMap((d) => readJsonFiles(d, isStateFile));
  const states = selectStates(
    values,
    process.env.CLAUDE_PROJECT_DIR,
    Date.now(),
    process.platform === 'win32',
  );
  const pull = pullLine(states, dirs);
  if (event !== 'SessionStart') {
    const label = unread ?? promptLine(input?.prompt, dirs);
    prompted(event, pull, [pin, label, askLine(ask, dirs)]);
    return;
  }
  await started(input?.source, pull);
  keep();
}

main()
  .catch(() => leaveEvent('hook', null, () => ({ kind: 'hook', note: 'error' })))
  .finally(() => {
    process.exitCode = 0;
  });

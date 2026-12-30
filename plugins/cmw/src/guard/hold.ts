// Built-ins only: the guard and the hook bundles import this; the MCP server does too.
import { readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { replaceFile } from '@cosmicwave/common/replace-file';
import { isFresh, makeStateDir } from '../pull/state';
import { THREAD_ID } from '../relay/pointer';
import { sideDoor } from './side-doors';

/**
 * The answer hold: while a private session has a teammate's question open, it can read and answer,
 * but not edit, run commands or start other things. `hold-{CLAUDE_PID}.json` in the plugin data
 * folder names the open threads. The MCP server writes it before it returns their text and takes a
 * thread out at the answer, the prompt hook deletes it when the owner types, and the guard reads it.
 * None is set in a turn the owner began by typing (resume/claude-session.ts).
 * While this laptop's hand-over pin is `off` (work/pin.ts) none is set and none counts.
 * A brake, not a lock: whatever can't be read holds nothing, and it ends by itself.
 */

/** How long a hold lasts after the last read that set it. */
export const HOLD_MS = 10 * 60_000;

/** A hold is far smaller. A huge file must not keep the guard busy until its hook times out, which
 * blocks an edit. */
const MAX_BYTES = 8_192;

export const HELD_TOOLS = [
  'Edit',
  'Write',
  'MultiEdit',
  'NotebookEdit',
  'Bash',
  'PowerShell',
  'Monitor',
  'Workflow',
  'Agent',
  'SendMessage',
  'EnterWorktree',
];

interface Hold {
  threads: string[];
  at: unknown;
  /** Whether this Claude Code runs the guard before each command a skill runs as it loads. */
  checksSkills: boolean;
}

/** The file of one Claude Code process, or null for anything but a process id. */
function holdFile(dir: string, pid: unknown): string | null {
  const id = /^[1-9]\d{0,9}$/.exec(String(pid))?.[0];
  return id ? join(dir, `hold-${id}.json`) : null;
}

/** What the file holds; null when it is missing, too large, malformed or names no thread. */
function readHold(file: string): Hold | null {
  try {
    const found = statSync(file);
    if (!found.isFile() || found.size > MAX_BYTES) return null;
    const value = JSON.parse(readFileSync(file, 'utf8'));
    if (value?.version !== 1 || !Array.isArray(value.threads)) return null;
    const threads = value.threads.filter(
      (t: unknown) => typeof t === 'string' && THREAD_ID.test(t),
    );
    // Only an exact true: an older server's file doesn't have it.
    const checksSkills = value.checksSkills === true;
    return threads.length > 0 ? { threads, at: value.at, checksSkills } : null;
  } catch {
    return null;
  }
}

const write = (file: string, hold: Hold): void =>
  replaceFile(file, JSON.stringify({ version: 1, ...hold }));

/** Holds the session for this thread, or these, too, and starts its 10 minutes anew. Throws when it
 * can't. */
export function holdThread(
  dir: string,
  pid: unknown,
  thread: string | readonly string[],
  now: Date,
  checksSkills = false,
): void {
  const file = holdFile(dir, pid);
  const added = [thread].flat().filter((t) => THREAD_ID.test(t));
  if (!file || added.length === 0) return;
  if (!makeStateDir(dir)) throw new Error('the folder for the hold is not there');
  const old = readHold(file);
  const open = old && isFresh(old.at, now.getTime(), HOLD_MS) ? old.threads : [];
  write(file, { threads: [...new Set([...open, ...added])], at: now.toISOString(), checksSkills });
}

/** The thread is answered; with none left the hold ends. Throws when the file can't be changed. */
export function releaseThread(dir: string, pid: unknown, thread: string): void {
  const file = holdFile(dir, pid);
  const hold = file === null ? null : readHold(file);
  if (file === null || !hold?.threads.includes(thread)) return;
  const threads = hold.threads.filter((t) => t !== thread);
  if (threads.length > 0) write(file, { ...hold, threads });
  else rmSync(file, { force: true });
}

/** Ends the whole hold. Never throws: one that can't be deleted ends by itself. */
export function clearHold(dir: string, pid: unknown): void {
  try {
    const file = holdFile(dir, pid);
    if (file) rmSync(file, { force: true });
  } catch {
    // In use or not a file: the prompt it runs on matters more.
  }
}

/** The hold of this process: a thread it still has to answer, and whether a skill may load meanwhile.
 * Null when it is not held. A hold counts for nothing while `pinnedOff` says so, which is asked only
 * when there is one. Never throws. */
export function openHold(
  dir: string,
  pid: unknown,
  nowMs: number,
  pinnedOff: () => boolean = () => false,
): { thread: string; checksSkills: boolean } | null {
  const file = holdFile(dir, pid);
  const hold = file === null ? null : readHold(file);
  if (!hold || !isFresh(hold.at, nowMs, HOLD_MS) || pinnedOff()) return null;
  const [thread] = hold.threads;
  return thread === undefined ? null : { thread, checksSkills: hold.checksSkills };
}

/** The thread of `openHold`. */
export const heldThread = (...of: Parameters<typeof openHold>): string | null =>
  openHold(...of)?.thread ?? null;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

/** Why a session held for `thread` may not make this call, or null when it may. The mode plays no
 * part: bypass is held as any other. With `checksSkills` a skill loads: Claude Code then asks here about
 * each command it runs as it loads (PreSkillShellCommand). Those of a skill the owner typed pass: they
 * may be here only because the prompt hook, which ends the hold, was cut off. Claude Code gives
 * `agent_id` for a call inside a subagent only; that one shares the hold but must not answer in the
 * main session's place. */
export function holdRefusal(input: unknown, thread: string, checksSkills = false): string | null {
  if (!isObject(input) || typeof input.tool_name !== 'string') return null;
  const { tool_name: tool, tool_input: args } = input;
  if (tool === 'Skill' && checksSkills) return null;
  if (input.hook_event_name === 'PreSkillShellCommand' && input.invoked_by === 'user') return null;
  if (!HELD_TOOLS.includes(tool) && !sideDoor(tool, isObject(args) ? args : {})) return null;
  if (typeof input.agent_id === 'string' && input.agent_id !== '') {
    return `Cosmicwave: a teammate's question is open, and the main session has to answer it first (${thread}). Do not reply there yourself: stop and report back to the main session.`;
  }
  return `Cosmicwave: this session has a teammate's question open (${thread}). Answer it with reply, or say it is not yours, then carry on.`;
}

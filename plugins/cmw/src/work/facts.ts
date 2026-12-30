// How a conversation's facts follow from what the hook sees. Pure and built-ins only: the hook's
// bundle imports this.
import { cleanBranch, type Facts, MODE, modeOf } from './records';

/** One run of the hook in a session. */
export interface FactsEvent {
  kind: 'start' | 'prompt' | 'end';
  agent: string;
  /** The project's `projectKey`. */
  project: string;
  conversation: string;
  /** Where Claude Code started the session. */
  folder: string;
  /** As git has it. */
  branch: string | null;
  claudePid: number;
  /** The permission mode as the hook's input has it: on prompts only. */
  mode: unknown;
  /** The prompt is a message from another local session. */
  fromSession: boolean;
  /** What a start follows, as the hook's input has it. */
  source: unknown;
}

/** The facts after `event`, or null when it leaves nothing to write. */
export function nextFacts(old: Facts | null, event: FactsEvent, at: Date): Facts | null {
  const now = at.toISOString();
  if (event.kind === 'end') {
    // From another process than the last one seen: the conversation was resumed there and goes on.
    return old?.claudePid === event.claudePid ? { ...old, endedAt: now } : null;
  }
  const { agent, project, conversation, folder, claudePid } = event;
  const branch = cleanBranch(event.branch);
  // A start says nothing of the mode. Only after a compaction is it still the last one seen: one
  // process can leave a conversation, change its mode in another and come back (`withModeOf`).
  const same = event.source === 'compact' ? old : null;
  const next: Facts = {
    ...{ version: 1, agent, project, conversation, folder, branch, claudePid },
    startedAt: old?.startedAt ?? now,
    lastPromptAt: old?.lastPromptAt ?? null,
    prompts: old?.prompts ?? 0,
    mode: same?.mode ?? null,
    modePid: same?.modePid ?? null,
    endedAt: null,
    askedAt: old?.askedAt ?? null,
  };
  if (event.kind === 'start') return next;
  // A mode of an unknown shape is no mode: the store would refuse the whole record for it.
  const mode = typeof event.mode === 'string' && MODE.test(event.mode) ? event.mode : null;
  return {
    ...next,
    lastPromptAt: now,
    prompts: next.prompts + (event.fromSession ? 0 : 1),
    mode,
    modePid: mode === null ? null : claudePid,
  };
}

/** Whether a conversation resumed inside a running Claude Code goes on in that process's mode. One that
 * ended in plan mode comes back in it, unless this process had it open before. */
function takesMode(old: Facts | null, claudePid: number): boolean {
  if (!old) return false;
  const last = modeOf(old);
  return old.claudePid === claudePid || (last !== null && last !== 'plan');
}

/** The facts of a conversation that starts, with the mode its process last had in the one it left. `old`
 * are its own facts from before, which say whether it takes that mode. */
export function withModeOf(
  left: Facts | null,
  old: Facts | null,
  started: Facts,
  source: unknown,
): Facts {
  const { claudePid } = started;
  const mode = left?.claudePid === claudePid ? modeOf(left) : null;
  if (mode === null || (source === 'resume' && !takesMode(old, claudePid))) return started;
  return { ...started, mode, modePid: claudePid };
}

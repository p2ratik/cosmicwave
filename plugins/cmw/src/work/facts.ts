// How a conversation's facts follow from what the hook sees. Pure and built-ins only: the hook's
// bundle imports this.
import { GOES_ON } from '../resume/claude-session';
import { cleanBranch, type Facts, MODE, modeOf } from './records';

/** A start comes this soon after the end it follows. A later one may be another process, which the
 * system gave the same id. */
const FOLLOWS_MS = 60_000;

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
  /** Why an end came, as the hook's input has it. */
  reason: unknown;
}

/** The facts after `event`, or null when it leaves nothing to write. */
export function nextFacts(old: Facts | null, event: FactsEvent, at: Date): Facts | null {
  const now = at.toISOString();
  if (event.kind === 'end') {
    // From another process than the last one seen: the conversation was resumed there and goes on.
    if (old?.claudePid !== event.claudePid) return null;
    return { ...old, endedAt: now, wentOn: GOES_ON.has(event.reason) };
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
    wentOn: false,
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

/**
 * The facts of a conversation that just started, with the mode its process last had in the one it
 * left for it, or null when that is not known. Only the left one's own end proves that the process
 * went on: a matching process id alone may be another process's.
 */
export function withModeOf(left: Facts | null, started: Facts, at: Date): Facts | null {
  const { claudePid } = started;
  if (!left?.wentOn || left.endedAt === null || left.claudePid !== claudePid) return null;
  if (Math.abs(at.getTime() - Date.parse(left.endedAt)) > FOLLOWS_MS) return null;
  const mode = modeOf(left);
  if (mode === null || started.mode !== null) return null;
  return { ...started, mode, modePid: claudePid };
}

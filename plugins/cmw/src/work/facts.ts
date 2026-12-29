// How a conversation's facts follow from what the hook sees. Pure and built-ins only: the hook's
// bundle imports this.
import { type Facts, MODE } from './records';

/** One run of the hook in a session. */
export interface FactsEvent {
  kind: 'start' | 'prompt' | 'end';
  agent: string;
  /** The project's `projectKey`. */
  project: string;
  conversation: string;
  /** Where Claude Code started the session. */
  folder: string;
  branch: string | null;
  claudePid: number;
  /** The permission mode as the hook's input has it: on prompts only. */
  mode: unknown;
  /** The prompt is a message from another session, not from a person. */
  fromSession: boolean;
}

/** The facts after `event`, or null when it leaves nothing to write. */
export function nextFacts(old: Facts | null, event: FactsEvent, at: Date): Facts | null {
  const now = at.toISOString();
  if (event.kind === 'end') {
    // From another process than the last one seen: the conversation was resumed there and goes on.
    return old?.claudePid === event.claudePid ? { ...old, endedAt: now } : null;
  }
  const { agent, project, conversation, folder, branch, claudePid } = event;
  // A start says nothing of the mode, so it stays with the process it was seen in: `modeOf` then
  // knows it after a compaction, and not after a resume.
  const next: Facts = {
    ...{ version: 1, agent, project, conversation, folder, branch, claudePid },
    startedAt: old?.startedAt ?? now,
    lastPromptAt: old?.lastPromptAt ?? null,
    prompts: old?.prompts ?? 0,
    mode: old?.mode ?? null,
    modePid: old?.modePid ?? null,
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

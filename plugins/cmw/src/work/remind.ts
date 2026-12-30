// When a session is asked for its work note. Pure and built-ins only: the hook's bundle
// imports this, and it runs on every prompt.
import type { HandOverLevel } from '@cosmicwave/common/hand-over';
import type { Facts, Note } from './records';

/** A session's first prompts rarely say what its work is. */
const FIRST_AT = 3;
/** Asked again no sooner, whatever the reason: a line on every prompt is one nobody reads. */
const REPEAT_AFTER = 10;
/** Both must have passed: many quick prompts can be one piece of work, and so can a long break. */
const OLD_PROMPTS = 20;
const OLD_MS = 2 * 3600_000;

/** Whether the note still says what the session does. A detached HEAD (a rebase, say) names no
 * branch, so it never counts as another one. */
export function noteState(
  facts: Facts,
  note: Note | null,
  nowMs: number,
): 'fine' | 'missing' | 'old' {
  if (!note) return 'missing';
  if (facts.branch && note.branch && facts.branch !== note.branch) return 'old';
  const aged = facts.prompts - note.prompts >= OLD_PROMPTS && nowMs - Date.parse(note.at) >= OLD_MS;
  return aged ? 'old' : 'fine';
}

export interface AskInput {
  /** With this prompt counted. */
  facts: Facts;
  note: Note | null;
  /** Whether this agent has a mesh window on this laptop. It reads files, so it is asked last. */
  windowSetUp: () => boolean;
  /** This laptop's own hand-over limit, a file too. On `off` nobody would use the note. */
  pin: () => HandOverLevel | null;
  nowMs: number;
}

/** The line that asks a session for its note, or null when it is not due. */
export function askForNote({ facts, note, windowSetUp, pin, nowMs }: AskInput): string | null {
  const { prompts, askedAt } = facts;
  if (prompts < FIRST_AT) return null;
  if (askedAt !== null && prompts - askedAt < REPEAT_AFTER) return null;
  const state = noteState(facts, note, nowMs);
  if (state === 'fine' || !windowSetUp() || pin() === 'off') return null;
  return `Cosmicwave: your work note is ${state}. Call work_note with what this session does now and what it can answer about; the note stays on this laptop, for your own mesh window.`;
}

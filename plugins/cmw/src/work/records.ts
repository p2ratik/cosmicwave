// What a laptop keeps about a conversation, in two small files: the note its session wrote about
// its own work, and facts the hook knows. A file may be half-written, or written by something else,
// so each is checked field by field and only known fields are kept. Built-ins only: the hook's
// bundle may import this.
import { redactGlued, redactSecrets } from '@cosmicwave/common/redact';
import { PARTICIPANT_ID } from '../pull/state';
import { CLAUDE_SESSION_ID } from '../resume/claude-session';

/** The folder of notes and facts, and the agent whose they are. */
export interface Place {
  dir: string;
  agentId: string;
}

/** Whose a record is. The file's name says the same, and a file that disagrees is ignored. */
interface Owner {
  version: 1;
  agent: string;
  /** The project's `projectKey`. */
  project: string;
  /** Claude Code's conversation id, which survives `claude --resume`. */
  conversation: string;
}

/** What the hook knows. Times are as `toISOString` writes them. */
export interface Facts extends Owner {
  folder: string;
  branch: string | null;
  startedAt: string;
  lastPromptAt: string | null;
  prompts: number;
  claudePid: number;
  mode: string | null;
  /** The Claude Code process `mode` was seen in. */
  modePid: number | null;
  endedAt: string | null;
  /** It ended because its process went on to another conversation (`/clear`, `/resume`). */
  wentOn: boolean;
  /** The prompt count when the note was last asked for. */
  askedAt: number | null;
}

/** What the session says of its own work. */
export interface Note extends Owner {
  /** What it does now. */
  now: string;
  /** What it finished and can answer about. */
  canAnswer: string;
  branch: string | null;
  prompts: number;
  at: string;
}

export const NOW_MAX = 200;
export const CAN_ANSWER_MAX = 300;
/** The longest a file system lets one part of a branch's name be. */
const BRANCH_MAX = 255;

const PROJECT_KEY = /^[0-9a-f]{16}$/;
/** A permission mode, as Claude Code names it. */
export const MODE = /^[A-Za-z]{1,32}$/;

// A letter that could start a token or a secret's name is left: the code before it may be unfinished.
const TERMINAL_CODE =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: the escape that starts a terminal code
  /(?:\u001b\[|\u009b)[0-?]*(?:[C-HJ-LXdfhlmnqru@~]|A(?![KS]IA|[Pp][Ii][_-]?[Kk])|B(?!earer)|P(?![Aa][Ss][Ss])|T(?![Oo][Kk][Ee][Nn])| q)/g;
/** Format characters and others that show nothing, and control characters that are not spaces. */
const UNSEEN = /[\p{Cf}\p{Default_Ignorable_Code_Point}]|(?![\s\u0085])\p{Cc}/gu;

/** Where something unseen was, right before visible text: the two sides may now be one word. */
const JOINED = /\0[!-~]/;

/**
 * `text` as one plain line of at most `max` code points, its secrets redacted. Redacted after the
 * line is plain, because a character that shows nothing hides a token from the patterns; and before
 * the cut, because half a token matches none.
 */
export function cleanLine(text: string, max: number): string {
  const marked = text.replace(TERMINAL_CODE, '\0').replace(UNSEEN, '\0');
  const plain = marked
    .replaceAll('\0', '')
    .replace(/[\s\u0085]+/g, ' ')
    .trim();
  // What is left of a terminal code may touch a token too.
  const joined = text.includes('\u001b') || JOINED.test(marked);
  const redacted = joined ? redactGlued(plain) : redactSecrets(plain);
  return [...redacted].slice(0, max).join('').trimEnd();
}

/** The permission mode, while the process it was seen in is the one that runs the conversation:
 * `claude --resume` may continue it in another mode. */
export function modeOf(facts: Facts): string | null {
  return facts.modePid === facts.claudePid ? facts.mode : null;
}

const matches = (re: RegExp, v: unknown): v is string => typeof v === 'string' && re.test(v);
const isCount = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0;
const isPid = (v: unknown): v is number => isCount(v) && v > 0;
/** Exactly as `toISOString` writes it: `Date.parse` alone lets other text ride along. */
const isTime = (v: unknown): v is string =>
  typeof v === 'string' && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString() === v;
const orNull = <T>(is: (v: unknown) => v is T, v: unknown): v is T | null => v === null || is(v);
const isText = (v: unknown): v is string => typeof v === 'string';
/** A branch as facts and notes have it, so that the two compare. */
export const cleanBranch = (branch: string | null) => branch && cleanLine(branch, BRANCH_MAX);

/** Whether the three parts of a file's name are what they should be, checked before any path is
 * built from them. */
export const isOwner = (agent: unknown, project: unknown, conversation: unknown): boolean =>
  matches(PARTICIPANT_ID, agent) &&
  matches(PROJECT_KEY, project) &&
  matches(CLAUDE_SESSION_ID, conversation);

/** The fields of a record with a good owner, or null. */
function recordOf<T extends Owner>(value: unknown): Record<keyof T, unknown> | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<keyof T, unknown>;
  return v.version === 1 && isOwner(v.agent, v.project, v.conversation) ? v : null;
}

/** Well-formed facts with a clean branch, or null. */
export function parseFacts(value: unknown): Facts | null {
  const v = recordOf<Facts>(value);
  const ok =
    v !== null &&
    isText(v.folder) &&
    orNull(isText, v.branch) &&
    isTime(v.startedAt) &&
    orNull(isTime, v.lastPromptAt) &&
    isCount(v.prompts) &&
    isPid(v.claudePid) &&
    (v.mode === null || matches(MODE, v.mode)) &&
    orNull(isPid, v.modePid) &&
    orNull(isTime, v.endedAt) &&
    orNull(isCount, v.askedAt);
  if (!ok) return null;
  const f = v as unknown as Facts;
  return {
    version: 1,
    agent: f.agent,
    project: f.project,
    conversation: f.conversation,
    folder: f.folder,
    branch: cleanBranch(f.branch),
    startedAt: f.startedAt,
    lastPromptAt: f.lastPromptAt,
    prompts: f.prompts,
    claudePid: f.claudePid,
    mode: f.mode,
    modePid: f.modePid,
    endedAt: f.endedAt,
    // Facts of an older hook have none, which is no doubt about the rest.
    wentOn: f.wentOn === true,
    askedAt: f.askedAt,
  };
}

/** A well-formed note with clean lines, or null. */
export function parseNote(value: unknown): Note | null {
  const v = recordOf<Note>(value);
  const ok =
    v !== null &&
    isText(v.now) &&
    isText(v.canAnswer) &&
    orNull(isText, v.branch) &&
    isCount(v.prompts) &&
    isTime(v.at);
  if (!ok) return null;
  const n = v as unknown as Note;
  return {
    version: 1,
    agent: n.agent,
    project: n.project,
    conversation: n.conversation,
    now: cleanLine(n.now, NOW_MAX),
    canAnswer: cleanLine(n.canAnswer, CAN_ANSWER_MAX),
    branch: cleanBranch(n.branch),
    prompts: n.prompts,
    at: n.at,
  };
}

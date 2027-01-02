// The notes and facts on the laptop's disk: `facts-<agent>-<project>-<conversation>.json`, written by
// the hook, and `note-…`, written by the MCP server, so neither needs a lock. Built-ins only: the
// hook's bundle may import this.
import { lstatSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { HOME_DIR, homeDirName } from '@cosmicwave/common/mesh-home';
import { replaceFile } from '@cosmicwave/common/replace-file';
import { makeStateDir } from '../pull/state';
import { smallLine } from './project';
import { type Facts, isOwner, type Note, type Place, parseFacts, parseNote } from './records';

const DAY_MS = 24 * 3600_000;
/** Both files go this long after the conversation's last prompt. */
const KEEP_MS = 30 * DAY_MS;
/** A staged file this old was left by a crash. */
const STAGED_MS = DAY_MS;
/** Far above any record: a long folder path is most of one. */
const MAX_BYTES = 64 * 1024;
/** A prompt waits for the facts to be written: a busy file may cost it this long, no more. */
const FACTS_GIVE_UP_MS = 200;
/** A start waits for the prune: past the hook's 5 s limit Claude Code throws away even the line it
 * has already printed. */
const PRUNE_GIVE_UP_MS = 500;

type Kind = 'facts' | 'note';

/** Where this agent's notes and facts live. Null with no agent, and while the mesh folder still has
 * its old name: writing would bring that folder back after the move. */
export function workPlace(home: string, agentId: string | null): Place | null {
  if (!agentId || homeDirName(home) !== HOME_DIR) return null;
  return { dir: join(home, HOME_DIR, 'run', 'work'), agentId };
}

/** A record's file, or null for a part outside its pattern. */
function fileOf(kind: Kind, place: Place, project: string, conversation: string): string | null {
  if (!isOwner(place.agentId, project, conversation)) return null;
  return join(place.dir, `${kind}-${place.agentId}-${project}-${conversation}.json`);
}

/** The file's record when it is whole, well formed and the one its name says, else null. */
function read<T extends Facts | Note>(
  kind: Kind,
  parse: (value: unknown) => T | null,
  place: Place,
  project: string,
  conversation: string,
): T | null {
  const file = fileOf(kind, place, project, conversation);
  if (!file) return null;
  try {
    const r = parse(JSON.parse(smallLine(file, MAX_BYTES) ?? ''));
    if (r?.agent !== place.agentId) return null;
    return r.project === project && r.conversation === conversation ? r : null;
  } catch {
    return null;
  }
}

/** Whether it wrote: not for a record that reading would ignore. Throws when the disk refuses. */
function write(kind: Kind, place: Place, record: Facts | Note | null, giveUpMs?: number): boolean {
  if (record?.agent !== place.agentId) return false;
  const file = fileOf(kind, place, record.project, record.conversation);
  if (!file || !makeStateDir(place.dir)) return false;
  replaceFile(file, JSON.stringify(record), giveUpMs);
  return true;
}

export const readFactsOf = (place: Place, project: string, conversation: string): Facts | null =>
  read('facts', parseFacts, place, project, conversation);

export const readNote = (place: Place, project: string, conversation: string): Note | null =>
  read('note', parseNote, place, project, conversation);

export const writeFacts = (place: Place, facts: Facts): boolean =>
  write('facts', place, parseFacts(facts), FACTS_GIVE_UP_MS);

export const writeNote = (place: Place, note: Note): boolean =>
  write('note', place, parseNote(note));

const NAME =
  /^(?<kind>facts|note)-(?<agent>.+)-(?<project>[0-9a-f]{16})-(?<conversation>[0-9a-f-]{36})\.json(?<staged>\.\d+\.tmp)?$/;

interface Listed {
  file: string;
  kind: Kind;
  project: string;
  conversation: string;
  staged: boolean;
}

/** This agent's files, by their names alone. */
function list(place: Place): Listed[] {
  let names: string[];
  try {
    names = readdirSync(place.dir);
  } catch {
    return [];
  }
  return names.flatMap((name) => {
    const { kind, agent, project = '', conversation = '', staged } = NAME.exec(name)?.groups ?? {};
    if (agent !== place.agentId || !isOwner(agent, project, conversation)) return [];
    const file = join(place.dir, name);
    return [{ file, kind: kind as Kind, project, conversation, staged: staged !== undefined }];
  });
}

/** The facts of every conversation of the agent, whatever its project: a file's name has only a hash
 * of that, so the folder is known once it is read. Opens no note. */
export function readFacts(place: Place): Facts[] {
  return list(place)
    .filter((f) => f.kind === 'facts' && !f.staged)
    .map((f) => readFactsOf(place, f.project, f.conversation))
    .filter((facts) => facts !== null);
}

/** Whether a file's time is up: a note goes with its conversation's facts, and by its own time
 * without them. What is no record goes by when it was last changed. */
function isOld(place: Place, f: Listed, nowMs: number): boolean {
  const changed = () => lstatSync(f.file).mtimeMs;
  if (f.staged) return nowMs - changed() > STAGED_MS;
  const facts = readFactsOf(place, f.project, f.conversation);
  const note = facts || f.kind === 'facts' ? null : readNote(place, f.project, f.conversation);
  const last = facts ? (facts.lastPromptAt ?? facts.startedAt) : note?.at;
  return nowMs - (last ? Date.parse(last) : changed()) > KEEP_MS;
}

/** Deletes those of the files whose time is up, and stops judging at `end`. */
function deleteOld(place: Place, files: Listed[], nowMs: number, end: number): void {
  // Judged before any goes, or a note would outlive the facts that say it is old. One that is cut off
  // from its facts by the time limit goes by its own time at a later start.
  const old = files.filter((f) => {
    try {
      return performance.now() < end && isOld(place, f, nowMs);
    } catch {
      return false; // Gone since it was listed.
    }
  });
  for (const { file } of old) {
    try {
      rmSync(file, { force: true });
    } catch {
      // Another program holds it: the next prune tries again.
    }
  }
}

/** Deletes one conversation's own two files if they are old, however long that takes: a start that
 * went on with them would file its new facts under the old time. Best effort: never throws. */
export function pruneOwn(place: Place, project: string, conversation: string, nowMs: number): void {
  const own = (['facts', 'note'] as const).flatMap((kind) => {
    const file = fileOf(kind, place, project, conversation);
    return file ? [{ file, kind, project, conversation, staged: false }] : [];
  });
  deleteOld(place, own, nowMs, Number.POSITIVE_INFINITY);
}

/** Deletes this agent's old files, as many as it finds in its time. Best effort: never throws. */
export function pruneWork(place: Place, nowMs: number): void {
  const files = list(place);
  // From another file each time, so that a later start reaches what this one has no time for.
  const first = Math.floor(Math.random() * files.length);
  const end = performance.now() + PRUNE_GIVE_UP_MS;
  deleteOld(place, [...files.slice(first), ...files.slice(0, first)], nowMs, end);
}

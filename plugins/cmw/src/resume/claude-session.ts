// Built-ins only (the hook bundle imports this).
import { readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { replaceFile } from '@cosmicwave/common/replace-file';
import { makeStateDir, readJsonFiles } from '../pull/state';
import { isLocalSessionFile, ownLocalSession } from '../relay/local-session';

/**
 * Claude Code's conversation id, by process: the hook writes `cc-{CLAUDE_PID}.json` ({ session_id,
 * source, owner, at }) in the plugin data folder at SessionStart and at each prompt (`source` is then
 * `prompt`, else what the start follows), SessionEnd deletes it unless the process goes on, and the MCP
 * server (a child of that process) reads it by its `process.ppid` to follow its conversation. `owner`
 * says whether the last prompt seemed to be the owner's (`byOwner`): no answer hold starts in a turn
 * they began.
 */

/** Why a conversation ends while its process goes on to another, and how that other one starts. */
const GOES_ON: ReadonlySet<unknown> = new Set(['clear', 'resume']);

/** ClaudeSessionId from @cosmicwave/protocol, copied so the hook bundle stays tiny. */
export const CLAUDE_SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * The hook and the MCP server start together, so a record written up to this long before the
 * server started is still its own; an older one may be a dead process's whose PID Windows reused.
 */
export const CLAUDE_SESSION_SLACK_MS = 60_000;

/** Each prompt waits for the write: a file that can't be replaced may cost it this long, no more. */
const GIVE_UP_MS = 500;

/** Records left behind by a crash are deleted after this long. */
const RECORD_MAX_AGE_MS = 24 * 3600_000;
/** These conversation records, the private sessions' own (relay/local-session.ts) and their answer
 * holds (guard/hold.ts). */
const RECORD_FILE = /^(?:cc-\d{1,10}|sess-[a-z0-9_-]+|hold-\d{1,10})\.json(?:(?:\.\d+)?\.tmp)?$/;

/** The record's file name, or null for anything but a process id (checked before any fs call). */
export function claudeSessionFile(pid: unknown): string | null {
  if (typeof pid !== 'string' && typeof pid !== 'number') return null;
  const text = String(pid);
  return /^\d{1,10}$/.test(text) ? `cc-${text}.json` : null;
}

/** Writes the record (0600); nothing for a bad process id. Without a good conversation id, as from an
 * input the hook couldn't read, the old record stays but is no longer the owner's. A compaction runs in
 * the middle of a turn, so its own conversation's record is left alone: rewriting it could undo what a
 * prompt's hook writes beside it, and a new time could revive a record the server had rejected. */
export function writeClaudeSession(
  dir: string,
  pid: unknown,
  input: { session_id: unknown; source: unknown; owner?: boolean },
  now: Date,
): void {
  const name = claudeSessionFile(pid);
  if (!name) return;
  const file = join(dir, name);
  const id = input.session_id;
  if (typeof id !== 'string' || !CLAUDE_SESSION_ID.test(id)) {
    const old = readRecord(file);
    if (old?.owner) replaceFile(file, JSON.stringify({ ...old, owner: false }), GIVE_UP_MS);
    return;
  }
  if (input.source === 'compact' && readRecord(file)?.session_id === id) return;
  const source = typeof input.source === 'string' ? input.source.slice(0, 32) : null;
  const record = { session_id: id, source, owner: input.owner === true, at: now.toISOString() };
  if (makeStateDir(dir)) replaceFile(file, JSON.stringify(record), GIVE_UP_MS);
}

/** A record's parsed contents, or null when it is missing or not JSON. */
function readRecord(file: string): { session_id?: unknown; owner?: unknown; at?: unknown } | null {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * Deletes the record only while it names the conversation that ended: on `/clear`, the old
 * conversation's SessionEnd may run after the new one's SessionStart rewrote it. When the process goes
 * on, the record stays for that start (`leftConversation`), whichever of the two hooks runs first.
 */
export function deleteClaudeSession(
  dir: string,
  pid: unknown,
  sessionId: unknown,
  reason?: unknown,
): void {
  if (GOES_ON.has(reason)) return;
  const name = claudeSessionFile(pid);
  if (!name || typeof sessionId !== 'string' || !CLAUDE_SESSION_ID.test(sessionId)) return;
  const file = join(dir, name);
  // ponytail: read, then remove; a SessionStart landing in between is lost (a microsecond window).
  if (readRecord(file)?.session_id === sessionId) rmSync(file, { force: true });
}

/**
 * The conversation this process left for the one that starts now, or null when there is none or it is
 * in doubt; asked before the start writes its own record. `/clear` comes only from a running process, so
 * the record is this process's. A fresh `claude --resume` starts as `/resume` does, and Windows reuses
 * process ids: there the process's own MCP server must have followed that conversation lately.
 */
export function leftConversation(
  dir: string,
  pid: unknown,
  source: unknown,
  now: number,
): string | null {
  const name = GOES_ON.has(source) ? claudeSessionFile(pid) : null;
  const left = name && readRecord(join(dir, name))?.session_id;
  if (typeof left !== 'string' || !CLAUDE_SESSION_ID.test(left)) return null;
  if (source === 'clear') return left;
  const server = ownLocalSession(readJsonFiles(dir, isLocalSessionFile), Number(pid), now);
  return server?.claudeSessionId === left ? left : null;
}

/**
 * Best effort: deletes all three kinds of record (and leftover temp files) not written for a day,
 * which killed sessions left and every prompt would read. A live session whose laptop slept longer writes
 * its private record again at its next beat.
 */
export function pruneSessionRecords(dir: string, now: number): void {
  let names: string[];
  try {
    names = readdirSync(dir).filter((name) => RECORD_FILE.test(name));
  } catch {
    return;
  }
  for (const name of names) {
    try {
      const file = join(dir, name);
      if (now - statSync(file).mtimeMs > RECORD_MAX_AGE_MS) rmSync(file, { force: true });
    } catch {
      // Another session's hook got there first.
    }
  }
}

/** This process's record, if it was written since `startedAt` (less the slack). */
function ownRecord(dir: string, ppid: number, startedAt: number) {
  const name = claudeSessionFile(ppid);
  if (!name) return null;
  const value = readRecord(join(dir, name));
  const id = value?.session_id;
  const at = typeof value?.at === 'string' ? Date.parse(value.at) : Number.NaN;
  if (typeof id !== 'string' || !CLAUDE_SESSION_ID.test(id)) return null;
  return at >= startedAt - CLAUDE_SESSION_SLACK_MS ? { id, owner: value?.owner === true } : null;
}

/** This process's conversation id. */
export const readClaudeSession = (dir: string, ppid: number, startedAt: number): string | null =>
  ownRecord(dir, ppid, startedAt)?.id ?? null;

/** Whether this process's last prompt seemed to be its owner's; false in any doubt. */
export const ownersTurn = (dir: string, ppid: number, startedAt: number): boolean =>
  ownRecord(dir, ppid, startedAt)?.owner === true;

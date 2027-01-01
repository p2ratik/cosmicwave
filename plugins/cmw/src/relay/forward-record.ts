// Built-ins only (the guard bundle reads these records). The file name holds only the 32-hex part
// of an address, never the address, and the record holds only the pointer's fields.
import {
  closeSync,
  existsSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import type { HandOverKind } from '@cosmicwave/common/hand-over';
import { makeStateDir } from '../pull/state';
import { smallLine } from '../work/project';
import { MESSAGE_ID, type PointerFields, pointerText } from './pointer';

/**
 * How long the window's guard will pass a pushed pointer. Claude Code holds a push until the
 * window can take it, which can be hours (a console frozen by a text selection, a long turn), and
 * nothing pushes it again. The pointer is fixed text to a fixed address, once, so a longer life
 * adds no reach.
 */
export const FORWARD_TTL_MS = 24 * 3_600_000;

const HEX = /^[0-9a-f]{32}$/;
const CLAIMED = '.claimed';
/**
 * The first word of a record's name. A hand-over's pointer obeys this laptop's pin, which a guard
 * older than 0.10.0 doesn't know. Such a guard reads only `fwd-` names, so it finds no record for
 * the pointer and refuses it.
 */
const ORDINARY = 'fwd';
const HAND_OVER = 'hand';
const RECORD = /^(fwd|hand)-([0-9a-f]{32})-(.+)\.json$/;
const MARKER = /^(fwd|hand)-.*\.claimed$/;
/** Far above what a hand-over's record holds. */
const MAX_BYTES = 1024;

/** The record's file name, or null for a hex or message id outside its pattern. */
export function forwardFile(hex: string, messageId: string, handOver = false): string | null {
  const kind = handOver ? HAND_OVER : ORDINARY;
  return HEX.test(hex) && MESSAGE_ID.test(messageId) ? `${kind}-${hex}-${messageId}.json` : null;
}

const wholeMinutes = (v: unknown): v is number => Number.isInteger(v) && (v as number) > 0;

/**
 * The mesh window's note to its guard: it pushed this pointer, to forward to the address whose
 * 32-hex part names the file, until `expiresAt`. The guard passes one exact SendMessage per record.
 * `handOver` marks the pointer of a hand-over, and `task` that of a task; its `expiresAt` is at most
 * `returnMinutes` ahead, or the guard refuses it.
 */
export function writeForward(
  dir: string,
  hex: string,
  fields: PointerFields,
  expiresAt: number,
  handOver?: { returnMinutes: number; task?: true | undefined },
): void {
  const name = forwardFile(hex, fields.messageId, !!handOver);
  const badLife = handOver && !wholeMinutes(handOver.returnMinutes);
  if (!name || !pointerText(fields) || badLife)
    throw new Error('refusing to write an invalid forward record');
  // The relay reports this as a failed write: the guard would refuse a pointer with no record.
  if (!makeStateDir(dir)) throw new Error('the window data folder is gone');
  pruneClaimed(dir, Date.now());
  const file = join(dir, name);
  const { from, threadId, messageId } = fields;
  // Write then rename, so the guard never reads half a file.
  const staged = `${file}.${process.pid}.tmp`;
  const { returnMinutes, task } = handOver ?? {};
  // JSON leaves out what is undefined.
  const record = { from, threadId, messageId, expiresAt, returnMinutes, task };
  writeFileSync(staged, JSON.stringify(record), { mode: 0o600 });
  renameSync(staged, file);
}

export interface ForwardCandidate {
  name: string;
  fields: PointerFields;
  /** What a hand-over's pointer hands over: it goes only while this laptop's pin allows that. */
  handOver?: HandOverKind;
}

interface StoredForward extends ForwardCandidate {
  expiresAt: number;
  /** The furthest ahead `expiresAt` may lie. */
  ttl: number;
}

/** One record, expired or not, if it is valid and its name agrees with its content; else null. */
function readRecord(dir: string, name: string): StoredForward | null {
  const [, kind, hex = ''] = RECORD.exec(name) ?? [];
  if (!kind) return null;
  const handOver = kind === HAND_OVER;
  const file = join(dir, name);
  try {
    // A hand-over's record is a small file of its own, never a link to another.
    const text = handOver ? (smallLine(file, MAX_BYTES) ?? '') : readFileSync(file, 'utf8');
    const v = JSON.parse(text) as Record<string, unknown>;
    const { from, threadId, messageId, expiresAt, returnMinutes, task } = v;
    const fields = { from, threadId, messageId } as PointerFields;
    const ok =
      typeof expiresAt === 'number' &&
      pointerText(fields) !== null &&
      forwardFile(hex, fields.messageId, handOver) === name;
    if (!ok) return null;
    if (!handOver) return { name, fields, expiresAt, ttl: FORWARD_TTL_MS };
    if (!wholeMinutes(returnMinutes) || (task !== undefined && task !== true)) return null;
    const ttl = Math.min(returnMinutes * 60_000, FORWARD_TTL_MS);
    // A plugin before 0.11.0 wrote no word for it, and got questions only.
    return { name, fields, handOver: task ? 'task' : 'question', expiresAt, ttl };
  } catch {
    return null;
  }
}

/** One record, if it is unexpired (and expires within its lifetime) and valid. */
function fresh(dir: string, name: string, now: number): StoredForward | null {
  const record = readRecord(dir, name);
  // Nothing in the file is trusted: a hand-written far-future expiry must not live forever.
  const ok = record && now <= record.expiresAt && record.expiresAt - now <= record.ttl;
  return ok ? record : null;
}

function candidate(dir: string, name: string, now: number): ForwardCandidate[] {
  const record = fresh(dir, name, now);
  if (!record) return [];
  const { fields, handOver } = record;
  return [{ name, fields, ...(handOver && { handOver }) }];
}

/** The unexpired, valid records for the address whose 32-hex part is `hex`. */
export function readForwards(dir: string, hex: string, now: number): ForwardCandidate[] {
  if (!HEX.test(hex)) return [];
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  // ponytail: expired records stay until claimed or removed; sweep them if they ever pile up.
  // Only `.json` names: a `.claimed` marker is never read as a record.
  return names.filter((n) => RECORD.exec(n)?.[2] === hex).flatMap((n) => candidate(dir, n, now));
}

/**
 * Takes a record for one send. Creating its `.claimed` marker is exclusive, so exactly one caller
 * wins; a rename is not on Windows (it opens the source by name, then renames through the handle).
 * The marker stays, so a caller that read the record before it was removed can't claim it again,
 * and a record the window removed first can't be claimed at all.
 *
 * A hand-over's record can also be withdrawn at this moment. Deleting the record decides: a guard
 * that can't delete it refuses, and removes its marker, which would stop the next hand-over.
 */
export function claimForward(dir: string, name: string): boolean {
  try {
    closeSync(openSync(join(dir, `${name}${CLAIMED}`), 'wx', 0o600));
  } catch {
    return false;
  }
  if (name.startsWith(`${HAND_OVER}-`)) {
    if (deleted(join(dir, name)) === 'now') return true;
    removeForward(dir, `${name}${CLAIMED}`);
    return false;
  }
  if (!existsSync(join(dir, name))) return false;
  removeForward(dir, name);
  return true;
}

/** Deletes a file: `now`, or `before` when it was gone (a folder or a link was never a record or a
 * marker), or `busy` when the disk refuses, as Windows does for a file in use. */
function deleted(file: string): 'now' | 'before' | 'busy' {
  try {
    if (!lstatSync(file).isFile()) return 'before';
    unlinkSync(file);
    return 'now';
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'before' : 'busy';
  }
}

/**
 * Takes back the hand-over pointers of these messages, at every address: their records and claim
 * markers. An ordinary reply pointer of the same message stays. True when none is left that could
 * still be sent, so the same message can be handed over again; false when a file is in use, and
 * the caller asks again. A pointer the guard passed already is out: there is nothing to take back,
 * and the answer is true.
 */
export function withdrawForwards(dir: string, messageIds: readonly string[]): boolean {
  const ids = new Set(messageIds.filter((id) => MESSAGE_ID.test(id)));
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT';
  }
  const records = new Set(
    names
      .map((n) => (n.endsWith(CLAIMED) ? n.slice(0, -CLAIMED.length) : n))
      .filter((n) => {
        const [, kind, , id = ''] = RECORD.exec(n) ?? [];
        return kind === HAND_OVER && ids.has(id);
      }),
  );
  let gone = true;
  for (const name of records) {
    // The record first: while it is there, its marker is what stops a second send.
    const busy = deleted(join(dir, name)) === 'busy' && !expired(dir, name);
    // The marker even if none was listed: a guard may have taken the record since.
    if (busy || deleted(join(dir, `${name}${CLAIMED}`)) === 'busy') gone = false;
  }
  return gone;
}

function expired(dir: string, name: string): boolean {
  const record = readRecord(dir, name);
  return record !== null && Date.now() > record.expiresAt;
}

/** Whether the guard passed a hand-over's pointer of this message, at whichever address: it is out. */
export function handedOverBefore(dir: string, messageId: string): boolean {
  try {
    return readdirSync(dir).some((name) => {
      if (!name.endsWith(CLAIMED)) return false;
      const [, kind, , id] = RECORD.exec(name.slice(0, -CLAIMED.length)) ?? [];
      return kind === HAND_OVER && id === messageId;
    });
  } catch {
    return false;
  }
}

/**
 * Where a pointer that may have been pushed before stands: `forwarded` once the guard passed it, and
 * while its record still lets the guard pass it, when that record expires. The record is read first:
 * a guard that takes it in between has made its marker by then.
 */
export function forwardState(dir: string, name: string, now: number): 'forwarded' | number | null {
  const expiresAt = fresh(dir, name, now)?.expiresAt ?? null;
  return existsSync(join(dir, `${name}${CLAIMED}`)) ? 'forwarded' : expiresAt;
}

/** Drops the window's claim markers older than the TTL, best effort: no live record needs them. */
function pruneClaimed(dir: string, now: number): void {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  for (const n of names.filter((f) => MARKER.test(f))) {
    try {
      if (now - statSync(join(dir, n)).mtimeMs > FORWARD_TTL_MS) removeForward(dir, n);
    } catch {
      // Gone already, or unreadable: a later write tries again. The write itself never fails here.
    }
  }
}

/** Removes a record; a file that is already gone, or busy, is left to expire. */
export function removeForward(dir: string, name: string): void {
  try {
    rmSync(join(dir, name), { force: true });
  } catch {
    // A leftover `.claimed` marker is never read as a record; a leftover record expires.
  }
}

/**
 * Takes each record that expired unclaimed (the guard never passed its send), so the caller
 * reports it once: taking is `claimForward`, which only one caller wins, and it removes the record.
 */
export function sweepExpired(dir: string, now: number): PointerFields[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const swept: PointerFields[] = [];
  for (const name of names) {
    // Unreadable or half-written: left for a later sweep.
    const record = readRecord(dir, name);
    if (record && now > record.expiresAt && claimForward(dir, name)) {
      // The pointer never went out: drop the marker too, so a hub resend is forwarded normally.
      removeForward(dir, `${name}${CLAIMED}`);
      swept.push(record.fields);
    }
  }
  return swept;
}

import { join } from 'node:path';
import type { Logger } from '@cosmicwave/common';
import { HAND_OVER_MIN_VERSION, isAtLeast, RELAY_MIN_VERSION } from '@cosmicwave/common/version';
import type { RelayAnswer, SessionRelay } from '@cosmicwave/protocol';
import type { ChannelEvent } from '../inbox/render';
import { recordRelayPushed } from '../telemetry/plugin-events';
import type { Recorder } from '../telemetry/recorder';
import type { MeshWindowContext } from '../window/context';
import type { Refusal } from '../work/target';
import { relayPlatform, udsHex } from './address';
import {
  FORWARD_TTL_MS,
  forwardFile,
  forwardState,
  handedOverBefore,
  removeForward,
  writeForward,
} from './forward-record';
import { handOverRefusal, pinned } from './hand-over-check';
import { type LocalSession, readLocalSession } from './local-session';
import { tellNoRecord } from './no-record-note';
import { pointerText } from './pointer';

export interface WindowRelayDeps {
  window: MeshWindowContext;
  agentId: string;
  prefix: string;
  /** This window's messaging address: local data, never logged or sent to the hub. */
  ownUds: string | null;
  /** This window's hub session. */
  ownSession: string | null;
  /** The guard version activate recorded (`ActivationState.guardVersion`); null when none. */
  guardVersion: string | null;
  platform: NodeJS.Platform;
  home: string;
  /** This window's own Claude folder. */
  configDir: string;
  now: number;
  push(event: ChannelEvent): Promise<void>;
  /** The private sessions this window process has already told its human it has no record of. */
  noted: Set<string>;
  /** Gets ids only, never an address. */
  logger: Logger;
  recorder: Recorder;
}

/**
 * The forward records whose pointers this process pushed, by path, with their expiry: one written
 * anew is a new pointer. A window that restarted never saw the push, and its process has no entry.
 */
const pushedHere = new Map<string, number>();

const NO_RECORD = 'no record for that session';
/** All the hub hears when a hand-over fails here: which check it was would tell of the session. */
const NOT_ALLOWED = 'not allowed on this laptop';
/**
 * The checks that end the hand-over of a task a session has taken on. By any other, the session can't be
 * reached just now, and the task stays its own.
 */
const FINAL: ReadonlySet<string> = new Set<Refusal>(['pin', 'project']);

/** The guard passed the pointer, or this process pushed it, so nothing new was pushed. */
export const ALREADY: RelayAnswer = { forwarded: true, reason: 'already forwarded' };

const no = (reason: string): RelayAnswer => ({ forwarded: false, reason });

/** The private session's record, its address and that one's hex part, or why the window has none. */
function sessionAddress(
  forSession: string,
  deps: WindowRelayDeps,
): { record: LocalSession; to: string; hex: string } | { reason: string } {
  if (forSession === deps.ownSession) return { reason: 'that session is this window' };
  const { window, prefix, agentId, platform, now } = deps;
  const record = readLocalSession(window.dataDir, prefix, agentId, forSession, now);
  if (record === null) return { reason: NO_RECORD };
  if (record === 'stale') return { reason: "that session's record is stale" };
  if (!record.relay) return { reason: 'that session turned relay off' };
  const to = record.uds;
  const hex = udsHex(to, platform);
  if (!hex || to === null) return { reason: 'its address is not a valid local address' };
  if (to === deps.ownUds) return { reason: 'that session is this window' };
  return { record, to, hex };
}

/**
 * The mesh window takes a hub `relay` for one of its human's private sessions: it resolves the
 * session's local record to its address, notes the pointer for its guard, and pushes the pointer
 * with `forward_to` for Claude to send. Each refusal names its reason; a reason never holds an
 * address (the ack goes to the hub). A hand-over also has to pass this laptop's own checks, and
 * once this is a window that can take one, every refusal has the same reason; for a task it also says
 * whether the hub may try again (`notNow`).
 */
export async function forwardRelay(
  relay: SessionRelay,
  deps: WindowRelayDeps,
): Promise<RelayAnswer> {
  const { window, platform, guardVersion } = deps;
  const guard = relay.handOver ? HAND_OVER_MIN_VERSION : RELAY_MIN_VERSION;
  if (window.state !== 'verified') return no('not the mesh window');
  if (!relayPlatform(platform)) return no(`relay is off on ${platform}`);
  if (!guardVersion || !isAtLeast(guardVersion, guard)) {
    return no(`the guard is older than ${guard} or not running`);
  }
  // One that is out can't be taken back. The hub sends every open pointer again after a restart, and
  // a refusal now would give the question back while the session answers it.
  if (relay.handOver && handedOverBefore(window.dataDir, relay.messageId)) return ALREADY;
  const answer = await forwardToSession(relay, deps);
  if (!relay.handOver || answer.forwarded) return answer;
  const { threadId: thread, messageId: message, forSession: session } = relay;
  deps.logger.info({ thread, message, session, check: answer.reason }, 'a hand-over was refused');
  const again = relay.handOver.task && !FINAL.has(answer.reason);
  return { ...no(NOT_ALLOWED), ...(again && { notNow: true }) };
}

/**
 * Has a record ready for a pointer that is pushed now and remembers the push; the answer instead when
 * none is. A resend (a hub restart, a slow ack, the tool called again) pushes nothing new. A pointer
 * another process of the window pushed keeps its record, and that record's end.
 */
function noteForward(
  file: string,
  name: string,
  write: () => number,
  { window, now }: WindowRelayDeps,
): RelayAnswer | null {
  const state = forwardState(window.dataDir, name, now);
  if (state === 'forwarded') return ALREADY;
  if (state !== null && pushedHere.get(file) === state) return ALREADY;
  try {
    pushedHere.set(file, state ?? write());
    return null;
  } catch {
    return no('could not write the guard record');
  }
}

async function forwardToSession(relay: SessionRelay, deps: WindowRelayDeps): Promise<RelayAnswer> {
  const { window, now } = deps;
  const { handOver } = relay;
  // First: what the owner limited ends, also while the session can't be reached.
  if (handOver?.task && pinned('task', deps.home)) return no('pin');
  const address = sessionAddress(relay.forSession, deps);
  if ('reason' in address) {
    if (address.reason === NO_RECORD && !handOver) await tellNoRecord(relay, deps);
    return no(address.reason);
  }
  const { record, to, hex } = address;
  const refusal = handOver ? handOverRefusal(record, deps) : null;
  if (refusal) return no(refusal);
  const fields = { from: relay.from, threadId: relay.threadId, messageId: relay.messageId };
  const text = pointerText(fields);
  const name = forwardFile(hex, relay.messageId, !!handOver);
  if (!text || !name) return no('the pointer fields are invalid');
  const file = join(window.dataDir, name);
  const known = noteForward(
    file,
    name,
    () => {
      const life = Math.min((handOver?.returnMinutes ?? Infinity) * 60_000, FORWARD_TTL_MS);
      writeForward(window.dataDir, hex, fields, now + life, handOver);
      return now + life;
    },
    deps,
  );
  if (known) return known;
  const meta = { kind: 'relay', thread_id: relay.threadId, message_id: relay.messageId };
  try {
    await deps.push({ content: text, meta: { ...meta, forward_to: to } });
  } catch (err) {
    pushedHere.delete(file);
    removeForward(window.dataDir, name);
    const ids = { thread: relay.threadId, message: relay.messageId };
    deps.logger.warn({ err, ...ids }, 'could not push a relay pointer');
    return no('the push failed');
  }
  recordRelayPushed(deps.recorder, deps.ownSession, relay);
  return { forwarded: true, reason: 'forwarded' };
}

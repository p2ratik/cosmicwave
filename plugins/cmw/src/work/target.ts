// Which of its owner's sessions the mesh window may ask. Pure: the caller reads the disk. Every
// doubt is a no.
import type { HandOverLevel } from '@cosmicwave/common/hand-over';
import type { LocalSession } from '../relay/local-session';
import { type Facts, modeOf } from './records';

export type SessionState = 'open' | 'unreachable' | 'closed';

/** Permission modes in which a session is asked as it is. */
export const TARGET_MODES: readonly string[] = ['default', 'acceptEdits', 'auto'];
/** Asked only where the person accepts messages: elsewhere Claude Code holds or drops them. */
export const ACCEPT_ONLY_MODES: readonly string[] = ['bypassPermissions'];

interface StateContext {
  /** Whether the facts' process runs. */
  alive: boolean;
  /** `acceptsMessages` of the window's Claude folder. */
  accepts: boolean;
}

/**
 * What the window can do with a session, from its facts and a fresh record: its own process's, or
 * its conversation's. `why` says, for the person, what keeps an unreachable one from being asked.
 */
export function stateOf(
  facts: Facts,
  record: LocalSession | null,
  ctx: StateContext,
): { state: SessionState; why: string | null } {
  const closed = { state: 'closed', why: null } as const;
  const unreachable = (why: string) => ({ state: 'unreachable', why }) as const;
  if (facts.endedAt !== null || !ctx.alive) return closed;
  if (!record) return unreachable('this window finds no fresh record of it');
  if (record.claudePid !== facts.claudePid) return unreachable('another process has its record');
  if (record.claudeSessionId === null) return unreachable('its conversation is not known yet');
  // The process went on to another conversation, and this one's end was never recorded.
  if (record.claudeSessionId !== facts.conversation) return closed;
  if (!record.relay) return unreachable('its relay is turned off');
  const mode = modeOf(facts);
  if (mode === null) return unreachable('it had no prompt since it was started or resumed');
  if (ACCEPT_ONLY_MODES.includes(mode) && !ctx.accepts) {
    return unreachable('it is in bypass mode, and this laptop does not accept messages there');
  }
  const asked = TARGET_MODES.includes(mode) || ACCEPT_ONLY_MODES.includes(mode);
  return asked ? { state: 'open', why: null } : unreachable('its permission mode is not asked');
}

export interface ReceiveContext extends StateContext {
  /** The root of the window's own project, or null for none. */
  project: string | null;
  /** `projectOf`: both folders are resolved anew, whatever a file's name says. */
  rootOf(folder: string): string | null;
  pin: HandOverLevel | null;
}

/** Which check failed. */
export type Refusal = 'pin' | 'project' | 'closed' | 'unreachable';

/** The first check that keeps the window from asking this session, or null when it may. */
export function refusalOf(facts: Facts, record: LocalSession, ctx: ReceiveContext): Refusal | null {
  if (ctx.pin === 'off') return 'pin';
  const { project, rootOf } = ctx;
  // Exactly the same root: never fold case here (work/project.ts).
  const same = [record.projectDir, facts.folder].every((folder) => rootOf(folder) === project);
  if (project === null || !same) return 'project';
  const { state } = stateOf(facts, record, ctx);
  return state === 'open' ? null : state;
}

export const mayReceive = (facts: Facts, record: LocalSession, ctx: ReceiveContext): boolean =>
  refusalOf(facts, record, ctx) === null;

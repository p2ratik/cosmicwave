import { allows, type HandOverKind } from '@cosmicwave/common/hand-over';
import { meshHome } from '@cosmicwave/common/mesh-home';
import { isAlive } from '../work/alive';
import { acceptsMessages } from '../work/inbound';
import { readPin } from '../work/pin';
import { projectKey, projectOf, rootWithin } from '../work/project';
import { readFactsOf, workPlace } from '../work/store';
import { type Refusal, refusalOf } from '../work/target';
import type { LocalSession } from './local-session';
import type { WindowRelayDeps } from './window-relay';

/** Whether this laptop's pin forbids to hand this over. */
export const pinned = (kind: HandOverKind, home: string): boolean =>
  !allows(readPin(meshHome(home)) ?? 'work', kind);

/**
 * What only this laptop knows about a hand-over to the session of this fresh record: the pin, that
 * its folder counts for the window, and that the session is there in a mode that may be asked. All
 * of it is read now, at each pointer. Null when the pointer may go, else the check that failed.
 */
export function handOverRefusal(
  record: LocalSession,
  deps: Pick<WindowRelayDeps, 'window' | 'agentId' | 'platform' | 'home' | 'configDir'>,
): Refusal | 'facts' | null {
  const { window, agentId, platform, home, configDir } = deps;
  const paths = { platform, home };
  const place = workPlace(home, agentId);
  const root = projectOf(record.projectDir, paths);
  // The record's current conversation decides, however many of its process still look open.
  const { claudeSessionId } = record;
  const known = place && root && claudeSessionId;
  const facts = known ? readFactsOf(place, projectKey(root), claudeSessionId) : null;
  const project = projectOf(window.folder, paths);
  // Facts that come later change nothing for a folder that doesn't count, or is none.
  if (!facts) return rootWithin(project, record.projectDir, paths) ? 'facts' : 'project';
  return refusalOf(facts, record, {
    within: (folder) => rootWithin(project, folder, paths),
    alive: isAlive(facts.claudePid),
    accepts: acceptsMessages(configDir),
    pin: readPin(meshHome(home)),
  });
}

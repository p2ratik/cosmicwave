// Two hooks for one `/clear` or `/resume`: the end of the conversation a process leaves, and the start
// of the one it goes to. Built-ins only: the hook's bundle imports this.
import { pullStateDirs } from '../pull/state';
import { readSwitch } from '../resume/claude-session';
import { withModeOf } from './facts';
import type { Facts, Place } from './records';
import { readFactsOf, writeFacts } from './store';

/**
 * Writes the facts of a start or an end, so that the conversation that starts gets the mode of the one
 * its process left. The two hooks come in either order, or at once: each writes its own facts and then
 * looks at the other's, so the later one sees both.
 */
export function writeSwitch(
  place: Place,
  facts: Facts,
  kind: 'start' | 'end',
  env: NodeJS.ProcessEnv,
  home: string,
): void {
  const { project, conversation, claudePid } = facts;
  const [dir = '.'] = pullStateDirs(env, home); // It always lists one.
  // Under this agent and project only: from another one nothing comes along.
  const other = () => {
    const { from, to } = readSwitch(dir, claudePid) ?? {};
    const [own, id] = kind === 'start' ? [to, from] : [from, to];
    return own === conversation && id ? readFactsOf(place, project, id) : null;
  };
  if (kind === 'end') {
    writeFacts(place, facts);
    const started = facts.wentOn ? other() : null;
    // shortcut: read, then written; a first prompt landing in between is lost (a moment's window).
    const whole = started && withModeOf(facts, started, new Date());
    if (whole) writeFacts(place, whole);
    return;
  }
  // Before it writes too: a conversation can be resumed from itself.
  const whole = withModeOf(other(), facts, new Date());
  writeFacts(place, whole ?? facts);
  const late = whole ? null : withModeOf(other(), facts, new Date());
  if (late) writeFacts(place, late);
}

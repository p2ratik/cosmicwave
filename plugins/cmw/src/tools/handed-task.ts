import { modeOf } from '../work/records';
import { readFactsOf } from '../work/store';
import type { ToolDeps } from './types';

/** For the private session a teammate's task was handed to. The hub's assignment in the same thread
 * is written for a mesh window, before anybody chose a session. Advice: no code holds it to this. */
export const HANDED_TASK_RULE =
  'This is a teammate\'s task, not a question, and it was handed to this session. Until it is finished or cancelled it is yours to do here: in this folder and on the branch you are on, whatever the assignment says about a fresh worktree. Not accepted yet: task_act(accept) when you start, or first ask its creator in this thread. Not yours to do: reply with status "declined" and why, never task_act(decline), which gives it back to the board. The cmw:mesh-collaboration skill has the rest, under "A teammate\'s task".';

/** What follows from the permission mode, where something does. */
export const MODE_RULES = {
  plan: 'At its last prompt this session was in plan mode: read and ask, but accept it only when your human has left that mode.',
  default:
    'At its last prompt this session was in manual mode, where your human approves each edit: say so in this thread before the first one.',
};

/** The mode at this process's last prompt, as the hook kept it; null when that is not known for sure. */
function lastMode(work: ToolDeps['work']): string | null {
  const [place, project, conversation] = [work.place(), work.project(), work.conversation()];
  const facts = place && project && conversation ? readFactsOf(place, project, conversation) : null;
  // The same conversation may be open in another process, whose mode says nothing of this one.
  return facts?.claudePid === process.ppid ? modeOf(facts) : null;
}

/** Ends what is shown of a task that was handed to this session. */
export function handedTaskRule(work: ToolDeps['work']): string {
  const mode = lastMode(work);
  if (mode !== 'plan' && mode !== 'default') return HANDED_TASK_RULE;
  return `${HANDED_TASK_RULE} ${MODE_RULES[mode]}`;
}

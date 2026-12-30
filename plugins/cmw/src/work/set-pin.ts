// The prompt hook's part of the pin. Built-ins only: the hook's bundle imports this.
import type { HandOverLevel } from '@cosmicwave/common/hand-over';
import { HOME_DIR, homeDirName, meshHome } from '@cosmicwave/common/mesh-home';
import { hookAgentId } from '../agent-id';
import type { PromptLine } from '../hook/prompt';
import { pinCommand, readPin, writePin } from './pin';

const SAME =
  'Questions under a thread that a session already holds still reach it, and what was sent already is not called back.';

/** What a pin means, in plain words. */
function holds(pin: HandOverLevel | null): string {
  if (pin === 'off')
    return `this laptop's hand-over pin is off: your mesh window hands no teammate's question or task to your other sessions. ${SAME}`;
  if (pin === 'answer')
    return `this laptop's hand-over pin is answer: your mesh window hands your other sessions questions at most, and only if the team's level allows it. ${SAME}`;
  return "this laptop has no hand-over pin: the team's level decides what your mesh window hands to your other sessions.";
}

/** A line about a pin that stays as it was. The timeline hears nothing of it: no pin was set. */
const unchanged = (why: string): PromptLine => ({
  text: `Cosmicwave: this laptop's hand-over pin was not changed: ${why}`,
  note: null,
});

/** Sets the pin when `prompt` is the typed command, and returns the line that says what now holds.
 * Null for any other prompt. Never throws. */
export function setPin(prompt: unknown, env: NodeJS.ProcessEnv, home: string): PromptLine | null {
  const command = pinCommand(prompt);
  if (!command) return null;
  if (env.COSMICWAVE_MESH_WINDOW)
    return unchanged("the mesh window can't change it. Type the command in another session.");
  // Writing the new folder now would keep the old one from being moved to it.
  const name = homeDirName(home);
  if (name !== HOME_DIR) return unchanged(`its folder is still ~/${name}, not ~/${HOME_DIR}.`);
  if (!hookAgentId(env, home)) return unchanged('no agent is set up here.');
  const dir = meshHome(home);
  try {
    writePin(dir, command);
  } catch {
    return unchanged(`its file could not be changed. What still holds: ${holds(readPin(dir))}`);
  }
  // Read back, so that the line is true of the file.
  return { text: `Cosmicwave: ${holds(readPin(dir))}`, note: 'pin_set' };
}

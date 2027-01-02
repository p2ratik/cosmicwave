// The pin: this laptop's own limit on what its mesh window may hand to its owner's other sessions.
// No mesh tool sets it: the prompt hook does, for a prompt that is the command and nothing else, so a
// teammate's text alone can't. The hook can't tell who submitted a prompt, so a model that such text
// already steers still can (docs/security.md). Built-ins only: the hook's bundle imports this.
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { replaceFile } from '@cosmicwave/common/replace-file';
import { makeStateDir } from '../pull/state';
import { smallLine } from './project';

/**
 * What a pin can say. Not the team's level type, which has more: a level above `answer` is no limit
 * a laptop can set, and must not pass for having no pin.
 */
export type PinLevel = 'off' | 'answer';
/** A pin, or `follow`: no pin, so the team's level counts. */
export type PinCommand = PinLevel | 'follow';

/** The whole prompt, so that the command inside a message, a log or a longer text is no command. */
const COMMAND = /^\/cmw:hand-over (off|answer|follow)[ \r\n]*$/;
/** Far above the one line the file holds. */
const MAX_BYTES = 1024;
/** A prompt waits for the write: a busy file may cost it this long, no more. */
const GIVE_UP_MS = 500;

export function pinCommand(prompt: unknown): PinCommand | null {
  const word = typeof prompt === 'string' ? COMMAND.exec(prompt)?.[1] : undefined;
  return (word as PinCommand | undefined) ?? null;
}

const fileIn = (dir: string) => join(dir, 'hand-over.json');

/** What the pin's file in the mesh's folder `dir` says: null without one, `broken` when it can't be
 * read or says something else. Never throws. */
export function pinFile(dir: string): PinLevel | 'broken' | null {
  try {
    const { version, level } = JSON.parse(smallLine(fileIn(dir), MAX_BYTES) ?? '');
    return version === 1 && (level === 'answer' || level === 'off') ? level : 'broken';
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? null : 'broken';
  }
}

/** The pin that counts for handing over, or null for none. A broken file is `off`: its owner wanted
 * less than the team's level. */
export function readPin(dir: string): PinLevel | null {
  const pin = pinFile(dir);
  return pin === 'broken' ? 'off' : pin;
}

/** Whether the owner set `off`, which ends the answer hold too. A broken file must not end it. */
export const pinnedOff = (dir: string): boolean => pinFile(dir) === 'off';

/** Throws when the disk refuses. */
export function writePin(dir: string, command: PinCommand): void {
  const file = fileIn(dir);
  if (command === 'follow') {
    rmSync(file, { force: true });
    return;
  }
  makeStateDir(dir);
  replaceFile(file, `${JSON.stringify({ version: 1, level: command })}\n`, GIVE_UP_MS);
}

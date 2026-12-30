// The pin: this laptop's own limit on what its mesh window may hand to its owner's other sessions.
// No mesh tool sets it: the prompt hook does, for a prompt that is the command and nothing else, so a
// teammate's text alone can't. The hook can't tell who submitted a prompt, so a model that such text
// already steers still can (docs/security.md). Built-ins only: the hook's bundle imports this.
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import type { HandOverLevel } from '@cosmicwave/common/hand-over';
import { replaceFile } from '@cosmicwave/common/replace-file';
import { makeStateDir } from '../pull/state';
import { smallLine } from './project';

/** A level, or `follow`: no pin, so the team's level counts. */
export type PinCommand = HandOverLevel | 'follow';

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

/** The pin in the mesh's folder `dir`, or null for none. A file that is there but can't be read, or
 * says something else, is `off`: its owner wanted less than the team's level. Never throws. */
export function readPin(dir: string): HandOverLevel | null {
  try {
    const pin = JSON.parse(smallLine(fileIn(dir), MAX_BYTES) ?? '');
    return pin.version === 1 && pin.level === 'answer' ? 'answer' : 'off';
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? null : 'off';
  }
}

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

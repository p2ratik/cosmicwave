import { z } from 'zod';
import type { Db } from '../../db/database';
import { readSetting, writeSetting } from './settings';

/** The kill-switch state, stored as JSON under the `paused` settings key. */
export const PauseState = z.object({
  paused: z.boolean(),
  reason: z.string().nullable(),
  by: z.string(),
  at: z.string(),
});
export type PauseState = z.infer<typeof PauseState>;

const KEY = 'paused';

/** Reads the pause state; a missing or unreadable row means "not paused". */
export const readPauseState = (db: Db): PauseState | null => readSetting(db, KEY, PauseState);

export const writePauseState = (db: Db, state: PauseState): void => writeSetting(db, KEY, state);

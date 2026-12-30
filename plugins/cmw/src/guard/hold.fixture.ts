import { openHold } from './hold';

/** The thread a session is held for, or null: most tests of the hold ask only that. */
export const heldThread = (...of: Parameters<typeof openHold>): string | null =>
  openHold(...of)?.thread ?? null;

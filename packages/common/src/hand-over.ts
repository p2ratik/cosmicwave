// Built-ins only (no imports at all), so any bundle may import it, the guard and hook ones included.

/** What a mesh window may hand to its owner's session that knows the topic, lowest first. */
export const HAND_OVER_LEVELS = ['off', 'answer'] as const;
export type HandOverLevel = (typeof HAND_OVER_LEVELS)[number];

/** The level that allows less. */
export function lowerLevel(a: HandOverLevel, b: HandOverLevel): HandOverLevel {
  return HAND_OVER_LEVELS.indexOf(a) <= HAND_OVER_LEVELS.indexOf(b) ? a : b;
}

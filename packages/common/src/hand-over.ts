// Built-ins only (no imports at all), so any bundle may import it, the guard and hook ones included.

/** What a mesh window may hand to its owner's session that knows the topic, lowest first. */
export const HAND_OVER_LEVELS = ['off', 'answer', 'work'] as const;
export type HandOverLevel = (typeof HAND_OVER_LEVELS)[number];

/** What a teammate's thread asks for: an answer, or the work of a task. */
export type HandOverKind = 'question' | 'task';

/** Whether a level lets a thread of this kind be handed over. Pure. */
export const allows = (level: HandOverLevel, kind: HandOverKind): boolean =>
  level === 'work' || (level === 'answer' && kind === 'question');

import { expect, it } from 'vitest';
import { allows, HAND_OVER_LEVELS, type HandOverKind, type HandOverLevel } from './hand-over';

it.each<[HandOverLevel, Record<HandOverKind, boolean>]>([
  ['off', { question: false, task: false }],
  ['answer', { question: true, task: false }],
  ['work', { question: true, task: true }],
])('the level %s allows %j', (level, allowed) => {
  expect({ question: allows(level, 'question'), task: allows(level, 'task') }).toEqual(allowed);
});

it('the levels come lowest first', () => {
  expect(HAND_OVER_LEVELS).toEqual(['off', 'answer', 'work']);
});

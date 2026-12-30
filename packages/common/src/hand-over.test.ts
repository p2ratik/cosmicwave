import { describe, expect, it } from 'vitest';
import { lowerLevel } from './hand-over';

describe('lowerLevel', () => {
  it('the lower of two', () => {
    expect(lowerLevel('off', 'answer')).toBe('off');
    expect(lowerLevel('answer', 'off')).toBe('off');
    expect(lowerLevel('answer', 'answer')).toBe('answer');
    expect(lowerLevel('off', 'off')).toBe('off');
  });
});

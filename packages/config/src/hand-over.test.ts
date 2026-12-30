import { describe, expect, it } from 'vitest';
import { ConfigError, configFromObject } from './load';

const load = (handOver?: object) =>
  configFromObject({
    version: 1,
    mesh: { name: 'x' },
    humans: [{ id: 'alice', displayName: 'Alice' }],
    ...(handOver ? { handOver } : {}),
  }).config.handOver;

const issuesOf = (handOver: object) => {
  try {
    load(handOver);
  } catch (error) {
    if (error instanceof ConfigError) return error.issues;
    throw error;
  }
  return [];
};

describe('handOver config', () => {
  it('no handOver section is answer and 30', () => {
    expect(load()).toEqual({ level: 'answer', returnMinutes: 30 });
  });

  it('off is accepted, and leaves returnMinutes at its default', () => {
    expect(load({ level: 'off' })).toEqual({ level: 'off', returnMinutes: 30 });
  });

  it('work is refused, and the message says that this version has no such level', () => {
    expect(issuesOf({ level: 'work' })).toEqual([
      {
        path: 'handOver.level',
        message: 'this version has no such level: "work" (the levels it knows: off, answer)',
      },
    ]);
  });

  it('an unknown level is refused with its name', () => {
    expect(issuesOf({ level: 'sometimes' })[0]?.message).toContain('"sometimes"');
  });

  it('returnMinutes is a whole number from 1 to 1440', () => {
    expect(load({ returnMinutes: 1 }).returnMinutes).toBe(1);
    expect(load({ returnMinutes: 1440 }).returnMinutes).toBe(1440);
    for (const returnMinutes of [0, 1441, 1.5])
      expect(issuesOf({ returnMinutes }).map((i) => i.path)).toEqual(['handOver.returnMinutes']);
  });
});

// A start by a resume: when it is `/resume` in a running Claude Code and not a fresh one, and when the
// resumed conversation goes on in the process's mode.
import { describe, expect, it } from 'vitest';
import type { Facts } from './records';
import { A, B, C, daysAgo, end, go, mode, prompt, serve, start } from './switch.fixture';

describe('a start by a resume proves nothing alone', () => {
  const old = (ms: number) => new Date(Date.now() - ms).toISOString();

  it.each<[string, (() => void) | null, string | null]>([
    ['its server followed the conversation it left', () => serve({}), 'auto'],
    ['so it did a moment under two minutes ago', () => serve({ updatedAt: old(110_000) }), 'auto'],
    ['there is no record of a server', null, null],
    ['the record is over two minutes old', () => serve({ updatedAt: old(121_000) }), null],
    ["the record is another process's", () => serve({ claudePid: 77 }), null],
    ['the record names another conversation', () => serve({ claudeSessionId: C }), null],
    ['the record names the one it goes to', () => serve({ claudeSessionId: B }), null],
    ['the record names none', () => serve({ claudeSessionId: null }), null],
    [
      'a newer record of the process names none',
      () => {
        serve({ updatedAt: old(30_000) });
        serve({ hubSessionId: 's-bbbbbbbbbbbb', claudeSessionId: null });
      },
      null,
    ],
  ])('%s', (_what, server, expected) => {
    daysAgo(B, { mode: 'default' });
    prompt(A, 'auto');
    server?.();
    start(B, 'resume');
    expect(mode(B)).toBe(expected);
  });

  it('a fresh one with a process id used before, of the conversation itself: unknown', () => {
    prompt(A, 'auto');
    start(A, 'resume');
    expect(mode(A)).toBeNull();
    // Nor does it bring the dead one's mode along when it goes on.
    go(A, B, 'resume', 'no end');
    go(B, C, 'clear', 'no end');
    expect([mode(B), mode(C)]).toEqual([null, null]);
  });

  it('unknown after an end for another reason, which takes the record of the conversation', () => {
    prompt(A, 'auto');
    serve({});
    end(A, 'prompt_input_exit');
    start(B, 'resume');
    expect(mode(B)).toBeNull();
  });
});

// Claude Code brings plan mode back with a conversation that ended in it, unless it was open before in
// the same run. Any other conversation goes on in the process's mode.
describe('a conversation resumed in a running Claude Code', () => {
  const resumed = (old: Partial<Facts> | null) => {
    if (old) daysAgo(B, old);
    prompt(A, 'auto');
    serve({});
    start(B, 'resume');
    return mode(B);
  };

  it.each(['default', 'acceptEdits', 'bypassPermissions', 'dontAsk'])(
    'that was last in mode %s takes the mode of the process',
    (last) => {
      expect(resumed({ mode: last })).toBe('auto');
    },
  );

  it.each<[string, Partial<Facts> | null]>([
    ['was last in plan mode', { mode: 'plan' }],
    ['has no facts', null],
    ['has no known mode', { mode: null, modePid: null }],
    ['had its mode in a process before its last one', { mode: 'default', modePid: 8 }],
  ])('that %s has none until its first prompt', (_what, old) => {
    expect(resumed(old)).toBeNull();
    start(C, 'clear');
    expect(mode(C)).toBeNull();
    prompt(C, 'plan');
    expect(mode(C)).toBe('plan');
  });

  it('that this process had open takes its mode, even if it was left in plan mode', () => {
    prompt(B, 'plan');
    start(A, 'clear');
    expect(resumed(null)).toBe('auto');
  });
});

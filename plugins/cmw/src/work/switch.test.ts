// `/clear` and `/resume` in a running Claude Code: the conversation it goes to has the mode of the one
// it left.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DAY } from './records.fixture';
import {
  A,
  B,
  base,
  C,
  daysAgo,
  end,
  go,
  mode,
  ORDERS,
  of,
  P,
  prompt,
  record,
  serve,
  session,
  start,
} from './switch.fixture';
import { stateOf } from './target';

const EACH = ORDERS.flatMap((order) => ['clear', 'resume'].map((how) => ({ order, how })));

describe.each(EACH)('$how in a running Claude Code, $order', ({ order, how }) => {
  const state = (conversation: string, accepts = false) => {
    const f = of(conversation);
    if (!f) throw new Error('no facts');
    return stateOf(f, session({ claudeSessionId: conversation }), { alive: true, accepts }).state;
  };

  it('the session can be asked at once, with the mode of the conversation it left', () => {
    start(A, 'startup');
    prompt(A, 'acceptEdits');
    go(A, B, how, order);
    expect(of(B)).toMatchObject({ mode: 'acceptEdits', modePid: P, endedAt: null });
    expect(state(B)).toBe('open');
    expect(of(A)?.endedAt === null).toBe(order === 'no end');
  });

  it('in bypass mode only where messages are accepted, in plan mode never', () => {
    prompt(A, 'bypassPermissions');
    go(A, B, how, order);
    expect([state(B), state(B, true)]).toEqual(['unreachable', 'open']);
    prompt(B, 'plan');
    go(B, C, how, order);
    expect(mode(C)).toBe('plan');
    expect([state(C), state(C, true)]).toEqual(['unreachable', 'unreachable']);
  });

  it('never the mode the other conversation had days ago', () => {
    daysAgo(B, { mode: 'auto', endedAt: new Date(Date.now() - 2 * DAY).toISOString() });
    prompt(A, 'plan');
    go(A, B, how, order);
    expect(mode(B)).toBe('plan');
    expect(of(B)).toMatchObject({ prompts: 4, endedAt: null });
  });

  it('the first prompt then sets the mode, as always', () => {
    prompt(A, 'auto');
    go(A, B, how, order);
    prompt(B, 'default');
    expect(mode(B)).toBe('default');
    prompt(B, 7);
    expect(mode(B)).toBeNull();
  });

  it('unknown when the conversation it left had no prompt in this process', () => {
    daysAgo(A, { mode: 'auto', claudePid: P, modePid: P });
    start(A, 'resume');
    go(A, B, how, order);
    expect(mode(B)).toBeNull();
  });

  it('again and again without a prompt, over a compaction and back: the mode goes along', () => {
    prompt(A, 'auto');
    go(A, B, how, order);
    start(B, 'compact');
    expect(mode(B)).toBe('auto');
    go(B, C, how, order);
    expect(mode(C)).toBe('auto');
    go(C, A, how, order);
    expect(mode(A)).toBe('auto');
    expect(of(A)?.endedAt).toBeNull();
  });

  it('two processes at once: each has its own', () => {
    const Q = { pid: 77 };
    const D = A.replace('0b', '0e');
    prompt(A, 'plan');
    prompt(B, 'auto', Q);
    go(A, C, how, order);
    go(B, D, how, order, Q);
    expect([mode(C), mode(D)]).toEqual(['plan', 'auto']);
  });

  it('to another project: its facts say the new folder, and no mode until the first prompt', () => {
    const web = join(base, 'web');
    mkdirSync(web);
    prompt(A, 'auto');
    go(A, B, how, order, {}, { folder: web });
    expect(of(B, { folder: web })).toMatchObject({ folder: web, mode: null, modePid: null });
    // Nor as another agent.
    prompt(A, 'auto');
    go(A, C, how, order, {}, { agent: 'riya-agent' });
    expect(of(C, { agent: 'riya-agent' })).toMatchObject({ mode: null });
    expect([of(B), of(C)]).toEqual([null, null]);
  });
});

it('an end that comes late changes nothing about the conversation that started', () => {
  prompt(A, 'auto');
  start(B, 'clear');
  prompt(B, 'plan');
  start(C, 'clear');
  const before = [of(B), of(C)];
  end(A, 'clear');
  expect([of(B), of(C)]).toEqual(before);
  expect(mode(C)).toBe('plan');
});

it("a first prompt whose hook ran before the start's: its mode stays after /clear", () => {
  prompt(A, 'auto');
  prompt(B, 'plan');
  start(B, 'clear');
  expect(mode(B)).toBe('plan');
});

it.each(['startup', 'fork', 'something new'])('a start with source %s takes no mode', (source) => {
  prompt(A, 'auto');
  serve({});
  start(B, source);
  expect(mode(B)).toBeNull();
});

it('a conversation that went on in another process gives nothing', () => {
  prompt(A, 'auto');
  prompt(A, 'plan', { pid: 77 });
  start(B, 'clear');
  expect(mode(B)).toBeNull();
});

it('what the clean-up at a start deletes gives no mode', () => {
  const at = new Date(Date.now() - 31 * DAY).toISOString();
  const mine = { claudePid: P, modePid: P };
  daysAgo(A, { ...mine, mode: 'auto', startedAt: at, lastPromptAt: at });
  record(A, 'prompt');
  start(B, 'clear');
  expect([of(A), mode(B)]).toEqual([null, null]);
});

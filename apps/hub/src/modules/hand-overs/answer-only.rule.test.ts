import { describe, expect, it } from 'vitest';
import { handOver, ours, privateSession, theirs, windowSession } from '../../testing/hand-overs';
import { answerOnly, type ReaderFacts } from './answer-only';

/** `s-private` reads a thread whose only question was handed to it and still waits. */
const facts = (more: Partial<ReaderFacts> = {}): ReaderFacts => ({
  session: privateSession(),
  owns: false,
  underOwn: false,
  said: [theirs(1)],
  rows: [handOver()],
  cut: false,
  decides: () => false,
  ...more,
});

describe('whether a session may only answer in a thread', () => {
  it.each<[string, boolean, Partial<ReaderFacts>]>([
    ['its question waits', true, {}],
    ['its row is open, though nothing seems to wait', true, { said: [] }],
    [
      'a window, before it is activated',
      false,
      { session: windowSession({ id: 's-private', active: false }) },
    ],
    ['no open session of this agent', false, { session: undefined }],
    ['it owns the thread, though a row is open', false, { owns: true }],
    ['a thread it has nothing to do with', false, { rows: [] }],
    ['a question under its own thread', true, { rows: [], underOwn: true }],
    ['handed to another session', false, { rows: [handOver({ session_id: 's-other' })] }],
    [
      "a word of today's owner that was stored as nobody's decision",
      true,
      { said: [theirs(1, { kind: 'human', owner: true })] },
    ],
    [
      'only what others said to each other',
      false,
      { rows: [], underOwn: true, said: [theirs(1, { toMe: false, external: true })] },
    ],
  ])('%s: %s', (_what, expected, more) => {
    expect(answerOnly(facts(more))).toBe(expected);
  });

  it('messages out of sight count only until an answer within sight', () => {
    const held = { rows: [], underOwn: true, cut: true };
    const others = theirs(10, { toMe: false });
    expect(answerOnly(facts({ ...held, said: [others] }))).toBe(true);
    expect(answerOnly(facts({ ...held, said: [others], owns: true }))).toBe(false);
    expect(answerOnly(facts({ ...held, said: [others], cut: false }))).toBe(false);
    expect(answerOnly(facts({ ...held, said: [ours(10), theirs(11, { toMe: false })] }))).toBe(
      false,
    );
    // The owner's word in sight says nothing about what is not.
    const decision = { said: [theirs(10, { kind: 'human' })], decides: () => true };
    expect(answerOnly(facts({ ...held, ...decision }))).toBe(true);
    expect(answerOnly(facts({ ...held, ...decision, cut: false }))).toBe(false);
  });
});

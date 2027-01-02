import type { HandOverLevel } from '@cosmicwave/common/hand-over';
import { describe, expect, it, vi } from 'vitest';
import type { Facts, Note } from './records';
import { ago, facts, NOW, note } from './records.fixture';
import { askForNote, noteState } from './remind';

const HOUR = 3600_000;
const line = (state: string) =>
  `Cosmicwave: your work note is ${state}. Call work_note with what this session does now and what it can answer about; the note stays on this laptop, for your own mesh window.`;

/** What a session's prompt gets, on a laptop with a window set up. */
const ask = (
  f: Partial<Facts>,
  n: Note | null,
  windowSetUp = () => true,
  pin: () => HandOverLevel | null = () => null,
) => askForNote({ facts: facts(f), note: n, windowSetUp, pin, nowMs: NOW });

describe('noteState', () => {
  // The note was written at prompt 3.
  it.each<[string, Partial<Facts>, Partial<Note>]>([
    ['fine', { prompts: 22 }, { at: ago(5 * HOUR) }],
    ['fine', { prompts: 23 }, { at: ago(2 * HOUR - 1) }],
    ['old', { prompts: 23 }, { at: ago(2 * HOUR) }],
    ['old', { branch: 'main' }, {}],
    // A detached HEAD (a rebase, say) names no branch, so it is not another one.
    ['fine', { branch: null }, {}],
    ['fine', {}, { branch: null }],
  ])('is %s with facts %j and note %j', (state, f, n) => {
    expect(noteState(facts(f), note(n), NOW)).toBe(state);
  });

  it('is missing without a note', () => {
    expect(noteState(facts(), null, NOW)).toBe('missing');
  });
});

describe('askForNote', () => {
  it('missing: asked at the third prompt, not the second', () => {
    expect(ask({ prompts: 2 }, null)).toBeNull();
    expect(ask({ prompts: 3 }, null)).toBe(line('missing'));
  });

  it('old: another branch at once; else 20 prompts and 2 hours, not one of them alone', () => {
    expect(ask({ branch: 'main' }, note())).toBe(line('old'));
    expect(ask({ prompts: 23 }, note({ at: ago(2 * HOUR) }))).toBe(line('old'));
    expect(ask({ prompts: 23 }, note())).toBeNull();
    expect(ask({ prompts: 22 }, note({ at: ago(2 * HOUR) }))).toBeNull();
  });

  it.each([
    ['missing', null],
    ['old', note({ branch: 'main' })],
  ])('asked again after 10 prompts, not 9: %s', (state, n) => {
    expect(ask({ prompts: 12, askedAt: 3 }, n)).toBeNull();
    expect(ask({ prompts: 13, askedAt: 3 }, n)).toBe(line(state));
  });

  it('never where no window is set up', () => {
    expect(ask({}, null, () => false)).toBeNull();
  });

  it('never while the laptop is pinned to off, which hands no session anything', () => {
    expect(ask({}, null, undefined, () => 'off')).toBeNull();
    expect(ask({}, null, undefined, () => 'answer')).toBe(line('missing'));
  });

  it('looks for a window only when the line would come', () => {
    const setUp = vi.fn(() => true);
    ask({}, note(), setUp);
    ask({ prompts: 2 }, null, setUp);
    ask({ prompts: 12, askedAt: 3 }, null, setUp);
    expect(setUp).not.toHaveBeenCalled();
    ask({}, null, setUp);
    expect(setUp).toHaveBeenCalledOnce();
  });
});

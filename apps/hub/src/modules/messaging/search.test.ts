import { describe, expect, it } from 'vitest';
import { clipExcerpt, MARKS, rankThreads, searchWords, toMatchQuery } from './search';

describe('searchWords', () => {
  it.each([
    ['relay  window', ['relay', 'window']],
    ['route-input.ts', ['route', 'input', 'ts']],
    ['The the THE', ['the']],
    ['a a a a a a a a relay', ['a', 'relay']],
    ['the-'.repeat(50), ['the']],
    ['a"b NEAR(x', ['a', 'b', 'near', 'x']],
    [
      'one two three four five six seven eight nine',
      'one two three four five six seven eight'.split(' '),
    ],
  ])('takes the words of %j', (query, words) => {
    expect(searchWords(query)).toEqual(words);
  });

  it('cuts a word to 64 characters, never inside one', () => {
    expect(searchWords('x'.repeat(65))).toEqual(['x'.repeat(64)]);
    // Outside the BMP: two UTF-16 units a letter.
    expect(searchWords('𝒳'.repeat(65))).toEqual(['𝒳'.repeat(64)]);
    expect(searchWords('é'.repeat(64))).toEqual(['é'.repeat(64)]);
  });

  it.each([
    ['re\u0301sume\u0301', 'accents typed as their own characters'],
    ['\u0437\u0430\u0301\u043c\u043e\u043a', 'an accent with no composed form'],
    ['\u1112\u1161\u11ab', 'a syllable typed as its parts'],
    ['\uf900', 'a character that composing would replace'],
  ])('keeps %j whole and unchanged (%s)', (word) => {
    expect(searchWords(word)).toEqual([word]);
  });

  it.each(['-- ** ""', '🎉 🚀', '   '])('refuses %j, which has no word', (query) => {
    expect(() => searchWords(query)).toThrowError(
      expect.objectContaining({
        code: 'invalid_request',
        message: 'Search needs at least one word or number',
      }),
    );
  });
});

describe('toMatchQuery', () => {
  it('quotes every word, so an operator is only text', () => {
    expect(toMatchQuery(['and', 'near'])).toBe('"and" "near"');
  });
});

describe('rankThreads', () => {
  const hit = (threadId: number, matches: number, seq: number) => ({ threadId, matches, seq });

  it('puts subject matches first in their order, then the most matches, then the newest', () => {
    const ranked = rankThreads([9, 4], [hit(1, 2, 50), hit(2, 5, 10), hit(3, 2, 60)], 10);
    expect(ranked).toEqual([
      { threadId: 9, matchedSubject: true, matches: 0, excerptSeq: null },
      { threadId: 4, matchedSubject: true, matches: 0, excerptSeq: null },
      { threadId: 2, matchedSubject: false, matches: 5, excerptSeq: 10 },
      { threadId: 3, matchedSubject: false, matches: 2, excerptSeq: 60 },
      { threadId: 1, matchedSubject: false, matches: 2, excerptSeq: 50 },
    ]);
  });

  it('lists a thread matched both ways once, first, with its matches', () => {
    expect(rankThreads([4], [hit(1, 9, 90), hit(4, 3, 70)], 10)).toEqual([
      { threadId: 4, matchedSubject: true, matches: 3, excerptSeq: 70 },
      { threadId: 1, matchedSubject: false, matches: 9, excerptSeq: 90 },
    ]);
  });

  it('stops at the limit', () => {
    expect(rankThreads([4, 5], [hit(1, 9, 90)], 2).map((r) => r.threadId)).toEqual([4, 5]);
  });
});

describe('clipExcerpt', () => {
  const [A, B] = MARKS;

  it('shows the matched words in brackets', () => {
    expect(clipExcerpt(`…the ${A}relay${B} window…`)).toBe('…the [relay] window…');
  });

  it('cuts a long one around its first matched word, not around a bracket in the text', () => {
    const link = `[docs](https://x.test/${'y'.repeat(9000)})`;
    const text = clipExcerpt(`see ${link} the ${A}relay${B} ${'🎉'.repeat(9000)}`);
    expect(text).toMatch(/^…y+\) the \[relay\] 🎉+…$/u);
    expect([...text].length).toBeLessThanOrEqual(400);
  });
});

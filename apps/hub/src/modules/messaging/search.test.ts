import { describe, expect, it } from 'vitest';
import { searchWords, toMatchQuery } from './search';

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

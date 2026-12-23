import { MeshError } from '@cosmicwave/common';

/** What one search may ask for: they bound its cost, so they are constants, not settings. */
const MAX_WORDS = 8;
const MAX_WORD_LENGTH = 64;

/**
 * A word as the index's tokenizer (`unicode61`) splits text: letters and digits, with the accents
 * it skips over rather than splits at. Not composed first: that would change letters the index
 * keeps as they were stored.
 */
const WORD =
  /[\p{L}\p{N}](?:[\p{L}\p{N}]|[\u0300-\u0304\u0306-\u030c\u030f\u0311\u031b\u0323-\u0328\u032d\u032e\u0330\u0331])*/gu;

/** The query's words, lower case, each once; cut by code point, so never inside a character. */
export function searchWords(query: string): string[] {
  const words = (query.match(WORD) ?? []).map((word) =>
    [...word.toLowerCase()].slice(0, MAX_WORD_LENGTH).join(''),
  );
  if (words.length === 0) {
    throw new MeshError('invalid_request', 'Search needs at least one word or number');
  }
  return [...new Set(words)].slice(0, MAX_WORDS);
}

/** The words as FTS5 strings, all required. Quoted, so `and` or `near` is text, not an operator. */
export function toMatchQuery(words: readonly string[]): string {
  return words.map((word) => `"${word}"`).join(' ');
}

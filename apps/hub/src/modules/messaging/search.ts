import { MeshError } from '@cosmicwave/common';

/** What one search may ask for: they bound its cost, so they are constants, not settings. */
const MAX_WORDS = 8;
const MAX_WORD_LENGTH = 64;

/**
 * The query's words as the index's tokenizer splits text: runs of letters and digits, each once,
 * lower case. Composed first, so an accent typed as its own character does not split a word; cut
 * by code point, so a character is never split either.
 */
export function searchWords(query: string): string[] {
  const runs = query.normalize('NFC').match(/[\p{L}\p{N}]+/gu) ?? [];
  const words = runs.map((run) => [...run.toLowerCase()].slice(0, MAX_WORD_LENGTH).join(''));
  if (words.length === 0) {
    throw new MeshError('invalid_request', 'Search needs at least one word or number');
  }
  return [...new Set(words)].slice(0, MAX_WORDS);
}

/** The words as FTS5 strings, all required. Quoted, so `and` or `near` is text, not an operator. */
export function toMatchQuery(words: readonly string[]): string {
  return words.map((word) => `"${word}"`).join(' ');
}

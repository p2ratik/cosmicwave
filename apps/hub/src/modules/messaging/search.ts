import { MeshError } from '@cosmicwave/common';
import type { BodyHit } from './search.repo';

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

export interface RankedThread {
  threadId: number;
  matchedSubject: boolean;
  /** How many of the messages looked at matched. */
  matches: number;
  /** The newest matching message, for the excerpt; null when only the subject matched. */
  excerptSeq: number | null;
}

/**
 * Threads whose subject matched first, in the order given (newest first); then those matched in
 * their messages: most matching messages first, then the newest match. Each thread once.
 */
export function rankThreads(
  subjectIds: readonly number[],
  bodyHits: readonly BodyHit[],
  limit: number,
): RankedThread[] {
  const byThread = new Map(bodyHits.map((hit) => [hit.threadId, hit]));
  const bySubject = new Set(subjectIds);
  const rest = bodyHits
    .filter((hit) => !bySubject.has(hit.threadId))
    .sort((a, b) => b.matches - a.matches || b.seq - a.seq);
  return [...bySubject, ...rest.map((hit) => hit.threadId)].slice(0, limit).map((threadId) => {
    const hit = byThread.get(threadId);
    return {
      threadId,
      matchedSubject: bySubject.has(threadId),
      matches: hit?.matches ?? 0,
      excerptSeq: hit?.seq ?? null,
    };
  });
}

const MAX_EXCERPT = 400;
/** How much of a long excerpt comes before its first matched word. */
const LEAD = 100;

/**
 * FTS5 bounds an excerpt by words, not length: a run of punctuation between two words, or one
 * enormous word, can make it as long as the message. Cut around the first `[`.
 */
export function clipExcerpt(text: string): string {
  const chars = [...text];
  if (chars.length <= MAX_EXCERPT) return text;
  const start = Math.max(0, chars.indexOf('[') - LEAD);
  const end = start + MAX_EXCERPT - 2; // room for the two ellipses
  return `${start > 0 ? '…' : ''}${chars.slice(start, end).join('')}${end < chars.length ? '…' : ''}`;
}

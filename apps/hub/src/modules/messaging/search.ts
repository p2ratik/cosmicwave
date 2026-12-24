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

/** What the index puts around a matched word: characters no message is expected to hold. */
export const MARKS = ['\u0002', '\u0003'] as const;

const MAX_EXCERPT = 400;
/** How much of a long excerpt comes before its first matched word. */
const LEAD = 100;

/**
 * An excerpt as readers see it, the matched words in `[` `]`. FTS5 bounds one by words, not length:
 * a run of punctuation between two words, or one enormous word, can make it as long as the message.
 * A long one is cut around its first mark, never a bracket the message wrote itself.
 */
export function clipExcerpt(marked: string): string {
  const chars = [...marked];
  const start = chars.length <= MAX_EXCERPT ? 0 : Math.max(0, chars.indexOf(MARKS[0]) - LEAD);
  const end = chars.length <= MAX_EXCERPT ? chars.length : start + MAX_EXCERPT - 2; // two ellipses
  const text = chars.slice(start, end).join('').replaceAll(MARKS[0], '[').replaceAll(MARKS[1], ']');
  return `${start > 0 ? '…' : ''}${text}${end < chars.length ? '…' : ''}`;
}

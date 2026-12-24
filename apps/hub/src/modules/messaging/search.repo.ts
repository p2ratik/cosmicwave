import type { ThreadKind, Trust } from '@cosmicwave/protocol';
import type { Db } from '../../db/database';
import { clipExcerpt, MARKS } from './search';

/** The newest matches one search looks at. They bound its cost, so they are not settings. */
export const MESSAGE_SCAN = 500;
export const SUBJECT_SCAN = 5000;

export interface SearchFilter {
  /** From `toMatchQuery`: the only way caller text reaches the index, always as one parameter. */
  q: string;
  kind: ThreadKind | null;
  openOnly: boolean;
  participant: string | null;
  /** The most threads to return. For `bodies`, a small one can leave out a subject match's count. */
  limit: number;
}

/** A thread's matching messages among those looked at: how many, and the newest one's `seq`. */
export interface BodyHit {
  threadId: number;
  matches: number;
  seq: number;
}

const PASSES = `($kind IS NULL OR t.kind = $kind)
    AND ($openOnly = 0 OR t.status = 'open')
    AND ($participant IS NULL OR EXISTS (SELECT 1 FROM thread_participants tp
          WHERE tp.thread_id = t.id AND tp.participant_id = $participant))`;

/*
 * In both searches FTS5 returns its matches newest first and stops at the cap (plus one row, which
 * tells a full scan from a cut one); the filters come after, so a filter that rarely passes cannot
 * make it walk the whole index. `scanned` comes back even when no match passes. CROSS JOIN pins the
 * join order: left to choose, SQLite reads all of `messages` or `threads` instead of the few hits.
 */
export const SUBJECTS_SQL = `
  WITH hits AS (
    SELECT rowid AS id FROM thread_search WHERE thread_search MATCH $q
    ORDER BY rowid DESC LIMIT ${SUBJECT_SCAN + 1}
  ), found AS (
    SELECT t.id AS threadId FROM hits h CROSS JOIN threads t ON t.id = h.id
    WHERE ${PASSES}
    ORDER BY t.id DESC LIMIT $limit
  )
  SELECT counted.scanned, found.threadId
  FROM (SELECT COUNT(*) AS scanned FROM hits) counted LEFT JOIN found ON TRUE
  ORDER BY found.threadId DESC`;

export const BODIES_SQL = `
  WITH hits AS (
    SELECT rowid AS seq FROM message_search WHERE message_search MATCH $q
    ORDER BY rowid DESC LIMIT ${MESSAGE_SCAN + 1}
  ), found AS (
    SELECT t.id AS threadId, COUNT(*) AS matches, MAX(h.seq) AS seq
    FROM hits h CROSS JOIN messages m ON m.seq = h.seq CROSS JOIN threads t ON t.id = m.thread_id
    WHERE ${PASSES}
    GROUP BY t.id ORDER BY matches DESC, seq DESC LIMIT $limit
  )
  SELECT counted.scanned, found.threadId, found.matches, found.seq
  FROM (SELECT COUNT(*) AS scanned FROM hits) counted LEFT JOIN found ON TRUE
  ORDER BY found.matches DESC, found.seq DESC`;

export const EXCERPTS_SQL = `
  SELECT rowid AS seq, snippet(message_search, 0, $open, $close, '…', 16) AS excerpt
  FROM message_search
  WHERE message_search MATCH $q AND rowid IN (SELECT value FROM json_each($seqs))`;

export const FIRST_TRUST_SQL = `
  SELECT j.value AS threadId,
         (SELECT m.trust FROM messages m WHERE m.thread_id = j.value ORDER BY m.seq LIMIT 1) AS trust
  FROM json_each($ids) j`;

/** One row with only `scanned` when nothing passed the filters. */
type Counted<T> = { scanned: number } & (T | { threadId: null });

const params = (f: SearchFilter) => ({ ...f, openOnly: f.openOnly ? 1 : 0 });

/** Reads the full-text indexes (migration 013). Changes nothing. */
export class SearchRepo {
  readonly #db: Db;

  constructor(db: Db) {
    this.#db = db;
  }

  /** Threads whose subject holds every word, newest first. */
  subjects(f: SearchFilter): { ids: number[]; capped: boolean } {
    const rows = this.#db.all<Counted<{ threadId: number }>>(SUBJECTS_SQL, params(f));
    return {
      ids: rows.flatMap((r) => (r.threadId === null ? [] : [r.threadId])),
      capped: (rows[0]?.scanned ?? 0) > SUBJECT_SCAN,
    };
  }

  /** Threads with messages that hold every word: most matches first, then the newest match. */
  bodies(f: SearchFilter): { hits: BodyHit[]; capped: boolean } {
    const rows = this.#db.all<Counted<BodyHit>>(BODIES_SQL, params(f));
    return {
      hits: rows.flatMap((r) =>
        r.threadId === null ? [] : [{ threadId: r.threadId, matches: r.matches, seq: r.seq }],
      ),
      capped: (rows[0]?.scanned ?? 0) > MESSAGE_SCAN,
    };
  }

  /** By message `seq`: about 16 words around the match, at most 400 characters. */
  excerpts(q: string, seqs: readonly number[]): Map<number, string> {
    const rows = this.#db.all<{ seq: number; excerpt: string }>(EXCERPTS_SQL, {
      q,
      open: MARKS[0],
      close: MARKS[1],
      seqs: JSON.stringify(seqs),
    });
    return new Map(rows.map((r) => [r.seq, clipExcerpt(r.excerpt)]));
  }

  /** The trust of each thread's first message; a thread without messages is left out. */
  firstTrust(threadIds: readonly number[]): Map<number, Trust> {
    const rows = this.#db.all<{ threadId: number; trust: Trust | null }>(FIRST_TRUST_SQL, {
      ids: JSON.stringify(threadIds),
    });
    return new Map(rows.flatMap((r) => (r.trust === null ? [] : [[r.threadId, r.trust]])));
  }
}

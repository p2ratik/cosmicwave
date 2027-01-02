import type { RpcResult } from '@cosmicwave/protocol';
import type { CallContext, RpcHandlerMap } from '../../contracts';
import type { MessagingServiceImpl } from './messaging.service';
import { type RankedThread, rankThreads, searchWords, toMatchQuery } from './search';
import { MESSAGE_SCAN, type SearchFilter, SearchRepo } from './search.repo';

type Found = RpcResult<'thread.search'>['threads'][number];

/**
 * The caller's own session that holds the thread. `ownerOf` knows no other agent's sessions. Not one
 * the thread is only handed to: a question asked under that thread would not reach it.
 */
function heldBy(messaging: MessagingServiceImpl, call: CallContext, threadId: number) {
  const owner = messaging.ownerOf(threadId, call.actor.id);
  if (!owner || owner.handedOver) return null;
  const { sessionId, active, liveness } = owner;
  return { sessionId, you: sessionId === call.session, private: !active, liveness };
}

export function searchHandlers(
  messaging: MessagingServiceImpl,
): Pick<RpcHandlerMap, 'thread.search'> {
  const repo = new SearchRepo(messaging.ctx.db);

  /** Who wrote the newest matching message, and the words around the match. */
  const excerptOf = (seq: number | null, text: string | undefined): Found['excerpt'] => {
    const row = seq === null ? undefined : messaging.messages.bySeq(seq);
    if (!row || text === undefined) return null;
    return {
      messageId: row.id,
      from: row.sender_id,
      createdAt: row.created_at,
      trust: row.trust,
      text,
    };
  };

  const describe = (ranked: RankedThread[], q: string, call: CallContext): Found[] => {
    const seqs = ranked.flatMap((r) => r.excerptSeq ?? []);
    const excerpts = repo.excerpts(q, seqs);
    const trust = repo.firstTrust(ranked.map((r) => r.threadId));
    const threads = messaging.summaries(ranked.map((r) => messaging.thread(r.threadId)));
    return threads.flatMap((thread, i) => {
      const r = ranked[i];
      if (!r) return [];
      const text = r.excerptSeq === null ? undefined : excerpts.get(r.excerptSeq);
      return {
        thread,
        subjectTrust: trust.get(r.threadId) ?? 'team',
        matchedSubject: r.matchedSubject,
        matches: r.matches,
        excerpt: excerptOf(r.excerptSeq, text),
        heldBy: heldBy(messaging, call, r.threadId),
      };
    });
  };

  return {
    /** Only looks: it marks nothing read and claims nothing. The team is trusted, as in `thread.get`. */
    'thread.search': (params, call) => {
      const { kind, participant, openOnly, limit } = params;
      const filter: SearchFilter = {
        q: toMatchQuery(searchWords(params.query)),
        kind: kind ?? null,
        openOnly,
        participant: participant === 'me' ? call.actor.id : (participant ?? null),
        limit,
      };
      const subjects = repo.subjects(filter);
      // Every thread among the matches, not only the busiest: a subject match shows its count too.
      const bodies = repo.bodies({ ...filter, limit: MESSAGE_SCAN + 1 });
      const ranked = rankThreads(subjects.ids, bodies.hits, limit);
      return {
        threads: describe(ranked, filter.q, call),
        olderMatchesSkipped: subjects.capped || bodies.capped,
      };
    },
  };
}

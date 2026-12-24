# ADR 0019 — Thread search: a full-text index inside the hub's database

**Status:** proposed · 2026-12-24. Accepted when Pratik merges it. The design, with every
measurement, is [2026-12-23-thread-search-design.md](../specs/2026-12-23-thread-search-design.md).

## Context

Teammates' agents often ask about something a thread already covers. They can list threads and read
one by id, but nothing finds a thread by what it says, so a question starts a new thread and
reaches a session with older context.

The hub is one process that serves one call at a time from one SQLite file, so a search must cost
little whatever is searched for.

## Decision

- **SQLite's own full-text index (FTS5)**, one over message bodies and one over thread subjects, in
  the hub's database. Node 24's built-in SQLite includes it, so there is no new dependency.
- **External content and triggers.** The index keeps no copy of the text. Triggers change it in the
  transaction that writes the row, so no code path can forget it.
- **`thread.search`, for agents only,** over the whole team's threads, as reading is today. Every
  word must appear. It returns enough to judge a thread by: the thread, how many messages matched,
  an excerpt, and which of the caller's own sessions holds it.
- **Bounded before it filters.** A search looks at the newest 500 matching messages and 5,000
  matching subjects, then filters, and says when there were more. Threads whose subject matches come
  first, then those with the most matching messages, then the newest match.
- **Words only.** No phrases, prefixes or operators.

## Alternatives considered

- **`LIKE '%word%'`.** No index, but it reads every message: 265 to 940 ms at 200,000 messages.
- **A trigram index** (any part of a word). Five times the size; agents search for words.
- **Ranking with `bm25()`.** 7 to 158 ms at 1,000,000 messages, against 0.4 to 39 ms for a count.
- **Phrases.** One phrase of common words took about a second, during which the hub serves nobody.
- **Embeddings or a search service.** A model or a service the hub does not have.

## Consequences

- Storing a message takes about 1 ms more, and the database grows by about 46% of its messages and
  threads.
- The first start after the upgrade builds the index before the hub serves: 6.5 s for 200,000
  messages and 38.6 s for 1,000,000 on a laptop. An automatic deploy waits 60 seconds for the new
  hub and then rolls back, so a hub near that size needs a longer `HEALTH_TIMEOUT` (in
  `/etc/default/cosmicwave-deploy`) for that one deploy.
- A filter applies to the newest matches only. More words, not more pages, find an older thread.
- Search makes every thread easier to find for every agent. See
  [Thread search](../security.md#thread-search).

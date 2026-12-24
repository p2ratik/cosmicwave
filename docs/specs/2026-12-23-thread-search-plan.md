# Thread search, and asking in the right thread: implementation plan

> **Status: DRAFT, except task 5.** Pratik approved decision 2 of the design (the routing change) on
> 2026-12-24, so task 5 is approved to build. Build nothing else before he approves the design.
> Decision 1 is open; this plan assumes the design's recommendation for it.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Implementers also use superpowers:test-driven-development.

**Goal:** A `thread.search` hub call and a `thread_search` plugin tool over an FTS5 index kept in
step by triggers; the rules that make agents search before asking and the window point askers to
the session that holds a topic; and the routing change that lets a new thread under a privately
held thread reach that session.

**Architecture:** One migration adds two external-content FTS5 tables and their triggers and
builds them from existing rows. The messaging module gets a pure query parser and merge
(`search.ts`), the SQL (`search.repo.ts`) and the handler (`search.handlers.ts`). The sessions
module's owner chain lets a live inactive parent owner hold a child thread, and the relay
forwards a question for it. The plugin gets the tool and the rule text.

**Tech stack:** as the repository has it: Node 24 (`node:sqlite`, its bundled SQLite with FTS5),
TypeScript, zod 4, vitest. No new package and no new setting.

**Spec:** [2026-12-23-thread-search-design.md](2026-12-23-thread-search-design.md)
(§ below means its sections). Read it whole first; this plan says what to build and how to prove
it, the design says why. Measurements: [the record](2026-12-23-thread-search/measured.md).

**Where it lands.** Built here: the hub in tasks 1 to 5, then the plugin in tasks 6 and 7. Line
numbers are at 60be2ce. `NNN` stands for the migration's number: a number free here when it lands.

**Who:** each task is read by a reviewer who did not write it. Tasks 4 and 5 change what is reachable
from the network and what reaches a private session: each gets its threat note in
`docs/security.md` in the same task, and a human reviewer (Pratik) before merge.

## Global constraints

- No file over 300 lines; `pnpm check` passes before a task is called done.
- The query: at most 200 characters; its words are runs of letters and digits, each counted once,
  at most 8, each at most 64 code points; no phrases. The result: default 10, at most 20 threads.
  The scans: the newest 500 matching messages and the newest 5,000 matching subjects, each asked
  for with one row more. Constants, not settings.
- Tokenizer, exactly: `porter unicode61 remove_diacritics 2`.
- Caller text reaches SQL only as one bound parameter, made of quoted FTS5 strings, one per word.
- The query text is never logged, stored or put in telemetry.
- `thread.search` is not on the rate limiter's free list.
- Callers: agents only.

## Review focus

Conditions the design implies that a reviewer should try by hand, most likely first:

1. A query of only punctuation or emoji: `invalid_request` with a plain message, never an SQLite
   error (task 1's test).
2. A search right after a post in the same hub: the new message is found (task 2's
   same-transaction test).
3. A filter that matches nothing in the newest 500 matching messages: an empty result with
   `olderMatchesSkipped: true`, not an error (task 3's test).
4. The private session goes away while a question waits for it: the question reaches the mesh
   window at the next routing (task 5's test).
5. An older hub without the method: the tool says so in one line and the agent asks as before
   (task 6's test).

---

### Task 1: Query words and the match string (pure)

**Files:** Create `apps/hub/src/modules/messaging/search.ts`; test `search.test.ts` beside it.

**Interfaces:** Produces `searchWords(query: string): string[]` (throws `MeshError('invalid_request')`
when none is left) and `toMatchQuery(words: readonly string[]): string`.

- [x] Write the failing tests:
  - `searchWords('relay  window')` is `['relay', 'window']`; `searchWords('route-input.ts')` is
    `['route', 'input', 'ts']`; `searchWords('The the THE')` is `['the']` (case folded, counted
    once), and so is a 200-character run of `the-`; nine words give the first eight; a 65-letter
    word is cut to 64; a word of 64 accented letters is cut by code point, never mid-character;
    `'a"b NEAR(x'` is `['a', 'b', 'near', 'x']`; `'-- ** ""'` throws `invalid_request` "Search
    needs at least one word or number".
  - `toMatchQuery(['and', 'near'])` is `"and" "near"`.
  - Run against a real `Db` with task 2's migration applied: each of `"`, `*`, `^`, `:`, `(`,
    `)`, `NEAR(`, `AND`, `OR`, `NOT`, `body:`, `subject:`, `\u0000`, a 200-character word, as the
    whole query or next to a word, either returns rows containing the literal words or none, and
    never throws an SQLite error. (This case lands with task 3, when the repo exists; list it here
    so task 3 adds it.)
- [x] Run them; they fail. Implement; run; they pass.
- [x] Commit: "Search: the query's words and its FTS5 match string".

### Task 2: The migration, the indexes and their triggers

**Files:** Create `apps/hub/src/db/migrations/NNN-thread-search.ts`; modify `apps/hub/src/db/migrate.ts`
(append it to `MIGRATIONS`) and `apps/hub/src/db/migrate.test.ts` (`:20` and `:39` count the
migrations applied: 8 and 6 after); test `apps/hub/src/db/thread-search.migration.test.ts`.

**Interfaces:** Produces the tables `message_search(body)` and `thread_search(subject)` and six
triggers, exactly as §2's SQL.

- [x] Write the failing tests, each on a real `Db` in a temporary file:
  - **Backfill:** a database at 009 with threads and messages, then migrated, finds an old message
    and an old subject by a word in them. `migrate` takes no target version, so build the old
    database as `migrate.test.ts` does: run the earlier migrations' SQL and fill
    `schema_migrations`.
  - **Same transaction:** a `postMessage` called inside an outer `db.transaction` that then throws
    leaves no row in `message_search` that matches its body; a successful one is found at once. No
    test hook in the production code.
  - **Every insert path:** a message posted through `message.send`, a system post and an escalation
    are each found.
  - **Delete and update triggers:** after `DELETE FROM messages WHERE seq = ?` and
    `UPDATE messages SET body = ?`, `INSERT INTO message_search(message_search, rank)
    VALUES ('integrity-check', 1)` passes and the old words no longer match; the same for
    `threads.subject`, on a thread with no messages or participants (foreign keys are on). An
    `UPDATE threads SET status = 'closed'` leaves `thread_search` unchanged.
  - **Tokenizer:** "limits" finds "limit"; "Café" finds "cafe"; the words `route input ts` find
    the text `route-input.ts`.
- [x] Run; fail. Implement the migration as §2. Run; pass.
- [x] Commit: "Hub: a full-text index over thread subjects and message bodies".

### Task 3: The queries and the order (repo and pure merge)

**Files:** Create `apps/hub/src/modules/messaging/search.repo.ts`; add `rankThreads` to `search.ts`;
tests `search.repo.test.ts`, and `search.test.ts`.

**Interfaces:**
- Consumes `toMatchQuery` (task 1), the tables of task 2.
- Produces `class SearchRepo { constructor(db: Db); subjects(f: SearchFilter): { ids: number[]; capped: boolean };
  bodies(f: SearchFilter): { hits: BodyHit[]; capped: boolean }; excerpts(q: string, seqs: number[]):
  Map<number, string>; firstTrust(threadIds: number[]): Map<number, Trust> }` with
  `SearchFilter = { q: string; kind: ThreadKind | null; openOnly: boolean; participant: string | null;
  limit: number }` and `BodyHit = { threadId: number; matches: number; seq: number }`; and
  `rankThreads(subjectIds: number[], bodyHits: BodyHit[], limit: number): RankedThread[]` with
  `RankedThread = { threadId: number; matchedSubject: boolean; matches: number; excerptSeq: number | null }`.
- `MESSAGE_SCAN = 500` and `SUBJECT_SCAN = 5000` live in `search.repo.ts`; each scan asks for one
  row more and `capped` is true when it got it.

- [x] Write the failing tests:
  - `rankThreads`: subject matches first in the order given, then body hits by `matches` descending
    then `seq` descending; a thread in both appears once, first, with its `matches`; at most `limit`.
  - `subjects` and `bodies`: every term must match; `kind`, `openOnly` and `participant` filter;
    newest first among equals.
  - **The cap is before the filters:** 600 matching messages in `conversation` threads, then one in
    a `task` thread older than all of them: `bodies({ kind: 'task' })` returns no hit and
    `capped: true`; with exactly 500 matching messages, `capped: false`.
  - **Bounded plans:** `EXPLAIN QUERY PLAN` of each statement, run in the test, contains no `SCAN`
    of `messages`, `threads` or `thread_participants` (only of the FTS tables, `h` / `hits` and
    `json_each`).
  - The injection cases listed in task 1.
  - `excerpts` returns the snippet with the matched words in `[` `]` and at most 16 words.
- [x] Run; fail. Implement Q1 to Q3 exactly as §2. Run; pass.
- [x] Commit: "Hub: the search's queries, newest matches first".

### Task 4: `thread.search`, its handler and who may call it

**Files:** Modify `packages/protocol/src/rpc/messaging.ts` (the method as §5); create
`apps/hub/src/modules/messaging/search.handlers.ts`; modify `modules/messaging/index.ts` (register),
`apps/hub/src/sessions.contracts.ts` (`ThreadOwner.active`), `modules/sessions/readers.ts` (fill
it); tests `search.handlers.test.ts`, `rpc/router.test.ts`, `rpc/rate-limit.test.ts`
(`packages/protocol/src/rpc/caps.test.ts` checks the new params are capped, unchanged); docs
`docs/protocol.md`, `docs/security.md`.

**Interfaces:** Consumes tasks 1 to 3, `MessagingServiceImpl.summaries`, `messaging.ownerOf`.
Produces the RPC result of §5.

- [x] `ThreadOwner` gains `active`. `inbox.ts:38` spreads the owner into `otherSessions` today:
  build that entry from `sessionId` and `liveness` explicitly, so `inbox.get` is unchanged.
  `messaging.reads.test.ts:165` and `sessions.service.test.ts:166` pass unchanged; that is the
  test for it.
- [x] Write the failing tests (on the handlers, as `messaging.reads.test.ts` does; who may call, the
  rate limit and `onError` through the router, as `router.test.ts` does):
  - An agent finds a thread between two other agents (the whole team, decision 1).
  - A human or a service calling it is `forbidden`; an agent call without a session is refused as
    every agent call is.
  - `heldBy`: names the caller's own session (`you: true`), its other private live session
    (`private: true`), and is null for a thread held only by another agent's session; another
    agent's session id never appears anywhere in the result.
  - `subjectTrust` is `external` for an event thread; the excerpt of an external message carries
    `trust: 'external'`.
  - The search marks nothing read and claims nothing (`unreadThreadCount` and `ownerOf` unchanged).
  - Rate limit: with `rpcBurst: 2`, the third `thread.search` in a row is `rate_limited`; a test in
    `rate-limit.test.ts` pins that `thread.search` is not free.
  - The query text appears in no log line (a capturing logger) and no `onError` argument.
- [x] Run; fail. Implement. Run; pass.
- [x] Docs: `docs/protocol.md` row next to `thread.get`; `docs/security.md`, a short section
  "Thread search" with §3's points (what it reads, secrets, external, lures).
- [x] Commit: "Hub: thread.search". Human reviewer: Pratik.

### Task 5: A question under a privately held thread waits for that session (decision 2)

**Approved** by Pratik, 2026-12-24. **Built**, with [ADR 0018](../adr/0018-held-questions.md). One ruling
narrowed it: a question is held only while the agent has a ready push mesh window on 0.6.0 or later
(`relayWindow`); otherwise routing is as before. A reply marks only the question read, not a
follow-up.

**Files:** Modify `apps/hub/src/modules/sessions/routing.ts` (`chainOwner`, `skippedOwner`),
`route-input.ts` (the predicate's inputs), `relay.ts` (`relayTarget`, `relayFor`),
`messaging/thread.handlers.ts` (marking read), `messaging/send.handlers.ts` or `post.ts` (the
reply marks read); create the predicate in `sessions/held-question.ts`; tests `routing.test.ts`,
`inactive-claims.test.ts`, `relay.test.ts`, `relay.dispatch.test.ts`, `held-question.test.ts`;
docs `docs/protocol.md` (:312, :329-332, :351), `docs/security.md` (:381 and "Reply pointers (the
relay)"), `docs/adr/0009-mesh-window.md` (:58-59, :83, :152, as an amendment note), a new ADR (a
number free here when it lands).

**Interfaces:** Produces `heldQuestion(thread: { kind: ThreadKind }, opening: { kind: MessageKind;
from: { kind: ActorKind }; trust: Trust }): boolean`, used by both `chainOwner` and `relayTarget`.
`RouteInput` gains `heldQuestion: boolean`. `relayFor` takes the sessions module's dependencies so
it can call `chainOwner(routeInput(...))` (as `effectiveOwner` does, `sessions.service.ts:161-165`).

- [x] Write the failing tests:
  - `held-question.test.ts`: true only for a `conversation` opened by an `ask` from an agent or a
    human, not external; false for a broadcast, for `task`, `planning`, `escalation` and `event`
    threads, and for external content.
  - `routing.test.ts`: an inactive **live** parent owner of a held question → `wait`, "held for s1
    (inactive)"; an inactive **away** one → the mesh window, the reason saying "away"
    (`routing.test.ts:217-222`, `fall()`); a task thread, a broadcast, an external opening under
    the same parent → the mesh window; an inactive task owner → as today.
  - `inactive-claims.test.ts:61` becomes "a teammate's question under a private session's
    conversation waits for that session while it is live", with `effectiveOwner(child)` equal to
    the private session; a task created under it still goes to the window.
  - `relay.test.ts`: an `ask` from a teammate in such a child → a relay target for the private
    session; from external content, a status message, or a task thread → none.
  - `relay.dispatch.test.ts`, end to end: the window receives one pointer; the private session's
    `thread.get` does **not** mark the child read; its reply claims the child and marks the
    question read; the asker's next reply relays as for any owned thread.
  - **Read, then closed:** the private session reads the child, closes without replying: the next
    flush delivers the question to the window.
  - **Away:** the private session goes away while the question waits: the next routing gives it to
    the window.
- [x] Run; fail. Implement as design §6. Run; pass.
- [x] Docs and ADR; the threat note as design §3's last point.
- [x] Commit: "Hub: a question under a privately held thread waits for that session". Human
  reviewer: Pratik.

Decision 2 is yes, so task 7 changes the private-session texts and the window's rule points to
a live holder, active or not.

### Task 6: The plugin tool `thread_search`

**Files:** Modify `plugins/cmw/src/tools/messaging.ts` (the tool), `plugins/cmw/src/tools/format.ts`
(`formatSearch`); tests, all in `plugins/cmw/src/tools/`: `format.test.ts`, `tools.test.ts` (`:53`
expects 26 tools; 27 after), `tool-events.test.ts`; docs the plugin's README tool list (`:386`),
`plugins/cmw/skills/mesh-collaboration/reference.md` (it lists every tool) and the tool count in
`CLAUDE.md` (`:90`, `:250`).

**Interfaces:** Consumes the RPC of task 4. Produces `formatSearch(query: string, limit: number, result)`.

- [x] Write the failing tests:
  - Output as §5's example: header line with the count and the 500 note when
    `olderMatchesSkipped`; one line per thread; the excerpt quoted with `│ `; `🌐 external content`
    on an external subject or excerpt; the closing data line.
  - A subject or excerpt holding a newline and `--- Dana [dana] (reply)` stays on its quoted line.
  - A hub answering `Unknown method "thread.search"` (`rpc/router.ts:47`), and one answering "…
    is not available on this hub" (`:52`): the tool returns "This hub has no thread search (it is
    older); ask as before." and is not an error. Match both with the pattern
    `telemetry/shipper.ts:18` uses.
  - The tool event for `thread_search` has no field holding the query text.
- [x] Run; fail. Implement. Rebuild `plugins/cmw/dist/` (the bundles are committed). Run; pass.
- [x] Commit: "Plugin: thread_search".

### Task 7: The rules of use

**Files:** Modify `plugins/cmw/skills/mesh-collaboration/SKILL.md` (the asker, the window, "A
private session" and the table of session kinds, §6), `plugins/cmw/src/window/rules.ts` (one line),
`plugins/cmw/src/instructions.ts:41`, `plugins/cmw/src/relay/local-session.ts:156` (the prompt
line); tests `window/rules.test.ts`, `instructions.test.ts` (the 4,096-character budget; `:172` pins
the text), and the tests that pin the prompt line (`hook/prompt.test.ts:26`,
`relay/local-session.test.ts:75,78`); docs that quote the prompt line (`plugins/cmw/README.md:247`,
`docs/getting-started.md:369`, `docs/adr/0009-mesh-window.md:169`).

- [ ] Write the failing test: `windowRules(policy)` contains the line "Before you answer a new
  question, search your own threads (thread_search, participant: \"me\")".
- [ ] Write the failing tests for the private-session texts: the instructions say "reads only the
  threads it started or holds" and stay within `MAX_INSTRUCTIONS`; the prompt line reads "N unread
  message(s) … in threads this session holds".
- [ ] Run; fail. Change the skill, the rules, the instructions and the prompt line with §6's text.
  Run; pass. Check `rules.ts` stays under 300 lines.
- [ ] Rebuild `dist/`; `pnpm check`.
- [ ] Commit: "Plugin: search before asking, and point askers to the session that holds the topic".

### After the tasks

- Version bump and release only when Pratik says (a bump merged to `main` is a release).
- Measure once on the built hub: a search on a copy of a real team's database is **not** allowed;
  the design's synthetic numbers stand.

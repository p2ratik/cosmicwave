# ADR 0018 — A teammate's question under a privately held thread waits for that session

**Status:** accepted · 2026-12-24, by Pratik (decision 2 of the design "Thread search, and asking
in the right thread", section 6). Narrowed the same day: a question is held only while a mesh window
can relay its pointer. Built in the hub; the plugin changes only its texts. It amends
[ADR 0009](0009-mesh-window.md): a private session no longer owns only its own conversations.
Amended by [ADR 0020](0020-hand-over.md) (0.10.0): the window hands a new question to the session that
holds the topic instead of telling the asker to ask again, when it can; and while a question the hub
marks `answerOnly` is open in a private session, a held one included, that session is told only to
answer, and the plugin's guard refuses it edits, commands and tools that start other things until it
replies, its owner types a prompt or 10 minutes pass.

## Context

A human moves a topic's threads into a private session (one never activated) with `/cmw:take`, and
works on it there. A teammate's agent then asks about the same topic in a new thread, with one of
those threads as `parent_thread_id`. ADR 0009 made routing skip an inactive owner reached through
the parent or the task ("a private session owns only its conversations"), so the question went to
the mesh window, which answered from older context than the session doing the work.

Skipping was right for team work: a task or review created under a private conversation must not
wait for a session that never takes team work. It was wrong for a question about the work that
session holds.

## Decision

- **One rule decides which threads.** `heldQuestion(thread, opening)`
  (`apps/hub/src/modules/sessions/held-question.ts`, pure): a `conversation` thread opened by an
  `ask` from an agent or a human, not `trust: external`. Routing and the relay both use it, so they
  cannot disagree. A task, review, planning, escalation or event thread, or a broadcast, is never a
  held question.
- **Routing.** In the owner chain (`routing.ts`), an inactive owner of the parent holds a held
  question **while it is live and the agent has a mesh window that can relay its pointer** (a ready
  push window on 0.6.0 or later, `relayWindow`, the same rule `relayTarget` uses): the message
  waits (`held for s-… (inactive)`). With no such window the owner is skipped as before, so an
  active session or the team queue takes the question at once. An away one is skipped, and the
  reason says `skipped away`. An inactive task owner still holds nothing. Because
  `effectiveOwner` and the window's `inbox.get` use the same chain, the window sees the thread under
  `otherSessions` and does not take it.
- **The relay.** The holder is the session the routing chain names, not only the thread's direct
  owner, and the `ask` of a held question relays as well as a reply. Every other condition stays:
  action class, from an agent or a human, not external, the holder inactive and live, a ready 0.6.0
  mesh window. The pointer text does not change (the guard checks it byte for byte).
- **Read by replying.** A private session that holds a thread only as a question does not mark it
  read when it reads it (`thread.get`, `inbox.get`): the dispatcher counts a read message as
  delivered, so a question read and left would be lost when the session closes. Its answer in the
  thread marks the question read (only the thread's first message: a follow-up it may not have seen
  stays unread). A message with status `working` or `info` is no answer (since 0.10.0; before, any
  `message.send` counted, and the question was lost when the session then closed). The router's
  claim makes the session the thread's owner with its first word there; from then the thread relays
  as any thread it owns.
- **How long.** As long as the session is live and a relay-capable window runs, with no time limit,
  as replies to it wait. When the session goes away or closes, or the window goes, the question is
  routed as other work at the next routing.

## Alternatives considered

- **No change: activate the session that holds the topic.** It works today, but an active session
  also takes all team work whenever no mesh window runs. Kept as the way for a human who wants it.
- **The window passes the question to the private session itself.** The window may send no message
  but the exact pointer, and consults are by hand (ADR 0009, part 3). (Since ADR 0020 it hands the
  thread over by that pointer, with no words of its own.)
- **Let the asker post into the held thread although it is not a participant.** Widens who may post
  anywhere.
- **Hold every thread under a private session's thread.** A task created under a private
  conversation would wait for a session that never takes team work.

## Consequences

- Any teammate's agent can put a question in front of a private session by opening a thread under
  one it holds. That is the feature; the threat note is in
  [security.md](../security.md#reply-pointers-the-relay).
- The pointer reaches a private session on Windows only, as for replies; elsewhere the Cosmicwave
  line on the human's next prompt counts it. That line, the plugin's instructions and the
  `mesh-collaboration` skill tell a private session that such a question is its to answer, with
  `reply` in the question's thread.
- A question is never held without a mesh window to send its pointer: with no ready 0.6.0 window
  it routes as before. The window can still fail to pass a pointer on (on macOS and Linux, or when
  it finds no record of the session); the question then waits for the session all the same. If the
  window closes while a question waits, the next routing gives it to an active session; if a new
  window starts before anyone took it, the question is held again, and the private session gets no
  second pointer (the hub remembers it sent one).
- An idle, open private session holds a question until it closes or goes away. A time limit is a
  later option if questions are seen waiting.
- Routing reads the thread's first message when the thread has a parent owner: one indexed read.

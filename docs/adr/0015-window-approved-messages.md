# ADR 0015 — The mesh window messages its owner's own sessions, with the owner's approval

**Status:** proposed (draft) · 2026-12-23. Not built. Waits for the maintainer's approval of
[the design](../specs/2026-12-23-window-approved-messages-design.md) and for its live check
(design §8). It amends [ADR 0009](0009-mesh-window.md) part 3 ("Consults are by hand"; "every
other `SendMessage` is denied").

## Context

The mesh window ([ADR 0009](0009-mesh-window.md)) is the one guarded session per teammate that
takes the team's work; every other session is private. Its guard passes one `SendMessage`, the
reply pointer the plugin pushed, once, and denies every other `SendMessage` and `ListAgents`, so
injected teammate text can't make the window message a private session. Consults are by hand: the
window drafts a question and the human pastes it.

A member asked for the window to message their own sessions when they tell it to, and to run an
orchestrator session. ADR 0009 named the missing piece: a human-approved `SendMessage`, after a
live check that Claude Code shows a prompt for a hook's "ask" on it.

The maintainer decided on 2026-12-23: "yes message passing with approvals then". He rejected free
messaging. Edits outside task worktrees and a window mode with its checks off are not part of this.

## Decision

- **Only on the owner's typed word.** `/cmw:send <session> [thr-N…]` is a user-only skill. The
  window's prompt hook writes a send grant for one message to that session only when the whole
  prompt is that command: nothing from the mesh can type. The grant holds the typed thread ids and
  the window's Claude Code session id and process id, lives 10 minutes unused, and is used up at
  the ask. The guard denies `CronCreate`, `ScheduleWakeup` and `RemoteTrigger` in the window and
  asks before a `claude` command, so its model can't make a prompt that looks typed.
- **Every message is approved.** The guard answers `"ask"` for a `SendMessage` whose text is the
  approved-message frame, to the address of the one fresh local record of the owner's private
  session that matches the frame, made by the window itself (not a subagent), with `content` equal
  to `message` and no `summary`, under an unused grant that matches. Claude Code's permission prompt is expected to show the
  owner the guard's reason (the recipient's session id and recorded folder) and the text; the live
  check confirms that before anything is built. Without a grant, or with any
  mismatch, it denies. It never passes one.
- **Only the owner's own sessions on this laptop.** Recipients come from the plugin's own records:
  the same agent and mesh, fresh, relay on, not the window, a strict local address. `ListAgents`
  stays denied, and a `to` that is a name (which can reach another machine) is refused.
- **The receiver is told what it is.** One fixed first line, built and parsed by one function,
  names the recipient and says the message comes from the window with the owner's approval, is a
  request and not the owner's command, and is never answered. The private session's prompt hook
  labels it, only when the sender is the window's address and the frame names that session, as a
  message from the window's address that *says* the human approved it: the receiver can't verify
  that (any local session could forge the window's heartbeat), so it gets a request's authority
  only.
- **Threads are handed, not retold.** A `Thread:` line hands up to 5 threads; the receiving session
  reads them from the hub itself, with every sender and trust mark. The hub changes nothing;
  ownership moves only by `take`, on the receiving session's own human's word.
- **The relay is unchanged.** Pointers and approved messages have different fixed first lines, and
  each parser requires its whole form, so neither passes as the other.
- **A pointer never asks.** The maintainer, 2026-12-23: "its okay if its a message but what if its a relay ?? If its a relay I dont want any dialog box or warning in either sessions this can be considered only if its a message from another session not a relay ." The pointer path raises no
  prompt, dialog or warning from the plugin in the window or the receiving session. Approval and
  warnings are for approved messages only. Claude Code's own hold in a receiver that bypasses
  permission prompts is outside the plugin's control: no setting accepts one sender only.
- **An opt-in `/cmw:inbound` (decided 2026-12-23).** The maintainer: "we make it a small command which set crossSessionInbound to accept and this will not be a general setting". A
  user-only command sets `crossSessionInbound: accept` in the person's own user settings after a
  plain warning and one typed confirmation, and `/cmw:inbound off` restores the earlier value. It is
  never on by default, never set by the plugin on its own, never offered by join, setup or the
  window, never run in the mesh window, and its write needs a grant only the typed command
  creates. Accepted costs: `accept` is one user-wide value for every local sender into every
  session, including those with permission prompts off; it removes the receiving side's second
  approval of approved messages; remote senders' coverage is not stated; managed, `--settings`,
  project or local values can override it; it is the plugin's first change to a protection
  setting. Design Appendix B; it can ship on its own.

## Consequences

- The owner can consult a private session, or hand an orchestrator up to 5 threads at once, with
  one typed command and one click per message. An orchestrator fed many hand-offs a day costs that
  many commands and clicks.
- A prompt appears only right after the owner's own command, so the window is never left holding
  one while the owner is away.
- A private session acting as an orchestrator reads team threads, including external content,
  without a guard. Trust marks and labels are its defence, as for any reader.
- Residual risks: anything else that can answer a permission prompt in the window (another
  plugin's permission-relay channel, a `PermissionRequest` hook, a mod's `tool.check` without
  managed settings or a Team or Enterprise login, another server's tool that types or clicks); an
  owner who approves without reading; and an injected window in auto mode, which can forge the
  plugin's local files with an obfuscated command and so make a prompt name the wrong folder
  (manual mode closes it). In auto mode the classifier may also review the approved message; it can
  only block.
- A receiver that bypasses permission prompts gets a second approval dialog from Claude Code for
  each message (sender and preview), dropped after five minutes unanswered by default, and the
  window isn't told. Prompting receivers (default, `acceptEdits`, auto, `dontAsk`) get no second
  dialog. The window warns before asking, from a hint the receiver's own hooks record; it never
  touches `crossSessionInbound` (only the person's own `/cmw:inbound` does; see Decision).
- Windows only, with the relay's platform rule.
- The threat note is in [security.md → Approved messages from the mesh
  window](../security.md#approved-messages-from-the-mesh-window) (to be written with the build).

## Open (the maintainer's)

Q1 pre-approved hand-offs (recommended: not in v1), Q2 a grant for more than one message
(recommended: no), Q3 auto mode (recommended: allow, residual documented), Q4 receiver opt-in
(recommended: none beyond `COSMICWAVE_RELAY=off`), Q6 approved messages to receivers that bypass
permission prompts (recommended: send and warn), Q7 a visible signal for a dropped pointer
(recommended: none new). Q8 is decided (above). See design §9. Design Appendix A records a separate finding in
today's relay: pointers to bypassing sessions are held and can expire unseen.

## Amendment to ADR 0009 (to apply with the build)

In part 3, D: "Consults are by hand in 0.6.0" gains: "From the release that ships ADR 0015, the owner can also
type `/cmw:send` in the window and approve each message; see ADR 0015." In "The design's calls, as
built", call 5 gains the same pointer.

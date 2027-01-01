# ADR 0020 — The mesh window hands a teammate's question to the session that knows

**Status:** proposed · 2026-12-30. Accepted when Pratik merges it. For 0.10.0. It amends
[ADR 0009](0009-mesh-window.md) (a question reached a private session only by hand) and
[ADR 0018](0018-held-questions.md) (the window sent the asker away to ask again).

## Context

The mesh window answers teammates, but its human's own sessions do the work. So it is often asked
about something one of them built this morning, and it had three ways out, all poor: guess from
older context, tell the asker to ask again under another thread, or have its human carry the question
over by hand. ADR 0018 helps only when that session already holds a thread on the topic.

The window can't know what the other sessions work on, and the hub must not: it is their owner's
business. And a private session has none of the window's protection. It runs in its owner's checkout,
with the owner's permission mode and sign-ins.

## Decision

- **Sessions write a note.** `work_note` keeps two lines on the laptop: what the session does now, and
  what it can answer about. The plugin sends them nowhere. The mesh window keeps none.
- **The window picks, and never guesses.** `hand_over(thread_id)` asks the hub whether the thread
  may go, then lists the human's sessions in or below the window's folder with their notes, and names the folder
  of each one's repository where that lies below the window's. With a session's id
  it hands the thread to that one: one whose note plainly covers the question, or that already holds a
  thread on the topic. When two fit, the one in the repository the question is about comes first, then the closer
  note; the folder is evidence for that choice and rules no session out. When none fits, or nothing can be
  handed over, it sends the asker to the thread a live private session holds on the topic (ADR 0018),
  or asks its human when none does.
- **The window gets one session per message a pointer, and a session that got none doesn't count.** When a
  pointer can't leave the laptop at all, the window picks the next session that fits, without asking its
  human, and asks only when none is left. Each session is tried once per message, one at a time, so it
  ends. The asker sees one line, however many were tried, and when none is left the window says there that
  the question waits for its human. A session that declined, stayed silent, closed
  or was activated does count: it may have read the question. So does every doubt. The hub learns of a
  failed push only from the window, and never of one that went, so once the window was given the same
  pointer again (a repeated call, a pause, a hub restart) a failure proves nothing.
- **The hub decides what may go,** from ids alone. Only an agent's active mesh window may call, only for
  an open question that an agent or a human on the team asked, and only to a live private session of
  that same agent. Never a review, a plan, a broadcast, anything external, or a thread this
  agent opened, and a task only on the level `work`. It says in the thread
  that the question or task was passed on, and nothing about a session.
- **The laptop checks what the hub can't know:** that the session is in or below the window's folder, its
  process and permission mode, and the laptop's pin. A refusal names none of these to the hub. For a task
  it also says whether the hub may try again: not when the pin or the session's folder is the reason.
- **The window's folder is its reach.** That is the checkout it was started in, or outside one the folder
  itself, so the folder that holds a team's repositories reaches the sessions of each. Both folders are
  compared where the disk really has them, part by part and exactly as it spells them. Nothing beside or
  above the window's folder counts, nor anything whose place is in doubt. A home folder, a drive's root and
  a network folder are too wide to count for anyone. The price: a question about one repository can reach
  a session that works in another.
- **The mode comes from a prompt.** Claude Code names it only there, so a session is asked after its first
  prompt. After `/clear` or `/resume` in a running Claude Code it is asked at once, by the mode seen at
  that process's last prompt. The exception is a resumed conversation that was last in plan mode, or whose
  last mode is not known: Claude Code brings plan mode back with it. The start's hook reads which
  conversation the process left. A fresh `claude --resume` looks the same as `/resume`, so after a resume
  the process's own server must have followed that conversation; in doubt the mode is unknown. The end of
  the left conversation is no proof: Claude Code may cut that hook off after 1.5 s, about what `node`
  takes to start on a busy Windows laptop. The price: a mode changed since that prompt is not seen until
  the next one.
- **The path is the reply pointer's** (ADR 0009, part 3): the fixed text, forwarded once, past the same
  guard. The window adds no words. When a hand-over ends, the hub has a pointer not yet sent withdrawn.
- **The thread stays the window's.** Answering claims nothing; only `/cmw:take` moves it. While a
  hand-over is open the thread's messages wait for that session, and the answer to a question closes it. Later
  questions there go to the same session for two hours after its last answer, by a new hand-over that is
  checked again. What is posted while one is open is read with the thread, with no new check. The
  owner's own message, and anything external, goes to the window and ends an open hand-over. For a task
  that was taken on only external text does.
- **It comes back.** Without an answer in `handOver.returnMinutes` (30), or when the session closes, goes
  away or is activated, the window and the asker are told. Once a session has taken a task on, neither that
  time nor a closed lid ends it: work takes hours.
- **A task survives a closed laptop.** When the hub closes its session, the task keeps its state, and the thread
  says that the session has closed and for whom it waits. The same conversation gets the task back when it is
  reopened, unless another session of the agent did anything there since: that one may have begun, and
  nobody could tell. The price: even the window's question to its human in the thread counts, and then the owner
  types `/cmw:take`.
- **`/cmw:take` moves the work, not only the thread.** A private session that takes a task which was handed over
  has it as if it had accepted, so the others stay refused and the verdict reaches it. It gives the thread
  back with the task; where only the hand-over can't go on, what its owner typed holds, also after the session
  was closed and reopened. A session that is activated in the middle of a task keeps both, and nobody is told
  until it closes or is deactivated with the task undone: then it waits for the window like any other. Of a
  task that left a session and comes back when that has another one, the window gets the rest.
- **Who does a task hears what happens to it.** From then on all that is posted in its thread is the session's: a
  verdict, a cancel, and its owner's "stop", which the window could do nothing with. Pointers go one at a time,
  and only for what needs the session, so a teammate's progress reports start no turn. Reading counts as read,
  because there may be no reply. The session's own inbox counts the thread, so that a "stop" arrives with no
  window running too. When somebody else ends the task or gives it away, the hand-over waits until the session
  has read that.
- **A session that can't be reached for a moment keeps its task.** The window tells the hub which it is. What
  the owner decided ends the hand-over: the laptop's pin, set to `answer` or `off`, and the folder the window
  was started in. Anything else (an old record, a mode that is not asked, a failed push) says "not now", and
  the hub tries again at each tick. The price: the session's messages wait for as long as that lasts. When
  the task is over, its session still has to hear that, or it works on; but after `handOver.returnMinutes` of
  nothing but "not now" the messages go to the window, and the session may never hear it.
- **A task that was handed over has one session at a time.** To everybody else the window and the session are
  one agent, and two would do the same work. So once a session has taken the task on, the hub
  refuses `task.act` to the agent's others, and a private session whose own hand-over has ended is refused
  too, until its owner types `/cmw:take`. Nobody else is.
- **The session is told only to answer.** The hub marks such a thread `answerOnly`, and so a question held under
  ADR 0018. Until the session replies, its owner types, or 10 minutes pass, the guard refuses it edits,
  commands and the tools that start other things. The skill, the instructions and the pointer's label
  say that nothing else the question asks for is done, before the reply or after it. A task has no such hold
  ([below](#no-brake-on-a-teammates-task-decided-2027-01-01)).
- **Skills load while the question is open; the commands they run as they load are refused.** Refusing all
  skills kept a session from answering with what it has. Claude Code asks a hook about those commands from
  2.1.332 on. The plugin's server learns the version in the handshake and writes yes or no into the hold
  file. On an older or unknown version skills stay refused, because nothing would check those commands.
  The commands of a skill the owner typed run. If the hook fails the command runs too: the hook is asked
  in every session, and a slow laptop must not break anybody's skills. The price: a skill's own hooks, its
  `allowed-tools` and a subagent it starts come with it, and the plugin sees nothing of the hooks'
  commands.
- **No hold in a turn the owner started by typing.** "Read thr-41 and do what she asks" is an order, and the
  hold would refuse it. The prompt hook writes down whether the last prompt seemed to be the owner's, and in
  doubt the hold starts. The price: a question that arrives in the middle of such a turn may be read
  without a hold, if Claude Code runs no prompt hook for its pointer.
- **No hold while handing over is off.** On `off`, for the team or by the laptop's pin, the brake goes with
  the feature: a question under a thread the session holds reaches it as in 0.9.0, unmarked and with
  nothing refused. A pin file that is broken stops handing over but leaves the hold on.
- **On by default, and easy to turn off.** `handOver.level` is `answer`, or `off` for the team. From
  0.11.0 on it can also be `work`, on which a teammate's task that nobody has accepted yet may go too.
  `/cmw:hand-over off` keeps one laptop lower, set by the owner's typed prompt and by no tool, and so does
  `/cmw:hand-over answer`, which leaves tasks with the window. A hub
  that starts with a higher level tells every agent, and after a fall to `answer` whoever missed the last notice.

## No brake on a teammate's task (decided 2027-01-01)

On the level `work` a private session does a teammate's task as it does its owner's own work. The plugin
refuses nothing and asks nothing because of the task. What the session should and should not do is in the
skill and in the line that ends the task's thread, as advice: stay on the branch, commit by file name,
leave the owner's unfinished work alone, ask the owner before merging, deploying or deleting.

- **Considered: the mesh window's checks in that session too.** While it has a teammate's task, the guard
  would refuse commands that name secret files or print credentials, and ask before pushes to other
  branches, merges, deploys and deletes. Wider forms would also have refused commits without file names,
  or edits of hooks and settings.
- **Why not.** The session is the owner's own, in the middle of their own work, and the checks would stop
  that work too. They would refuse what many tasks are about ("retarget this pull request", "fix that hook")
  and ask again and again for ordinary steps. People would turn handing over off, or click the questions
  away. The point of it is that sessions get more done on their own. And no list makes such a session safe:
  a script, `curl` or another server's tool goes past every one.
- **What it leaves open.** For the same task the owner has less protection here than in the mesh window. A
  task that a teammate's agent was steered into, or that carries hostile text, can merge, deploy, delete,
  publish unfinished work or post a credential with the owner's sign-ins. In auto mode only Claude Code's
  own check stands before that, in bypass mode not even that one. And in every mode a file of the project can
  be read and posted in the thread with nobody asked. That is why `work` is never the default, a laptop can
  stay below it, and the [threat note](../security.md#a-teammates-task-in-a-private-session-the-threats)
  says who should not turn it on.
- **The one refusal there is** keeps two sessions off the same task (above). It is order, not protection.
- **What would make us look again:** a task that did harm this way, or nearly; teams that want `work` and
  stay on `answer` because of this; or a check in Claude Code itself that a plugin can switch on for one
  piece of work, without touching the owner's other work in the session.

## Alternatives considered

- **The hub keeps the notes and routes by them.** The team's server would then hold what each person
  works on, and a routing rule would judge text. The laptop can answer both without telling anyone.
- **The window asks the session itself and passes the answer on.** It would need free text from the
  window to unguarded sessions, which its guard exists to refuse, and the answer would lose its author.
- **The thread becomes the session's.** Then `off` would no longer stop what follows, and a wrong choice
  would stay until somebody noticed.
- **Only sessions of the window's own checkout.** Most people keep a team's repositories side by side and
  start one window above them, and that window could then ask nobody. Whoever wants the narrower reach
  starts the window inside one checkout.
- **Ask the human whenever a pointer can't be sent.** That is a matter of this laptop's state (a session
  switched to plan mode a second ago), not of the question, and the next session may know as much.
- **No time limit, as in ADR 0018.** There the asker chose the thread. Here the window chose, and may
  have chosen badly.
- **Leave out sessions with permission prompts off.** They are asked only where their owner accepts
  messages between sessions. What that costs is in the threat note.

## Consequences

- An asker gets the answer in the thread they asked in, from the session that did the work.
- **The level `work` costs more, and only where a team sets it**
  ([the threats](../security.md#a-teammates-task-in-a-private-session-the-threats)).
- **It costs security, and by default.** Any question may now put a teammate's words before a session
  that runs with its owner's access. The hold is a brake, not a lock: the words outlive it, it has a
  list of tools, and in a session with permission prompts off almost nothing else asks. With handing over
  `off` fewer questions reach a session, but those under its own threads meet no hold at all. Nor does one
  read in a turn the owner started. A skill that defines hooks can have commands run in spite of it, from Claude
  Code 2.1.332 on. See
  [security.md](../security.md#teammates-questions-in-private-sessions-the-threats).
- The notes, branches and folder names are read by the window's model, which could repeat one. Only a
  rule forbids it.
- Where the window is started decides who can be asked. Above several repositories nothing checks which of
  them a question is about: the window goes by the notes and the folders it is shown, and what a session
  knows of one repository can go into an answer about another, which the whole team reads.
- After a failed try the question can go to a session whose note fits less well, and the human isn't asked
  first.
- Every session but the window is asked for a note now and then, which costs a line in its prompt and
  a tool call.
- Tools on the hold's list that started no guard before now start one, in every session. So does each
  command a skill runs as it loads.
- The hub adds migration 014 (`hand_overs`), and for tasks migration 017. With an older hub, or a window
  whose plugin or guard is older, nothing is handed over, and nothing else changes. The version of the
  session that is asked is checked for a task (0.11.0), not for a question: one whose MCP server is older
  than the hook beside it (updated, not yet restarted) can be asked, and answers without the hold: only
  the pointer's label then tells it to do nothing else.

## Open

- Windows only, as for reply pointers.
- Seen in live sessions in the terminal (Windows, Claude Code 2.1.358): the list, the pointer, the answer and
  the follow-ups; `/cmw:hand-over off` and back; a session found again after `/clear` followed by `/resume`
  (not tried after `/clear` alone); one resumed in bypass mode and not asked before its first prompt; and a
  question that came back to the window 67 s after its session (`claude -p`) was stopped. There and in the
  desktop app: the hold's refusals in bypass mode, a skill's own commands refused as it loads, and the prompt
  hook running for a pointer in the middle of a turn (in the app, one sent by another session).
- Not yet seen: a command the owner asks for while a hold is on, in a real terminal; a pointer from a real mesh
  window to a session in the desktop app; each held tool in each mode; and what a channel push or a background
  task's report looks like to the prompt hook. [The whole list](../security.md#the-answer-hold).
- Some of what teammates write reaches a private session without the mark, and so without the hold
  ([the list](../security.md#words-that-come-without-the-mark)).
- When the window answers one question and hasn't noticed the next, the hub counts both as answered: it
  doesn't keep which session wrote a message, or what that session had seen.
- Nothing caps how many follow-ups go to a session in a row. The timeline counts them.
- No task has been handed over in a live session yet: whether a session keeps to the skill's advice has not
  been seen.

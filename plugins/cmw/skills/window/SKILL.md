---
name: window
description: Set up this laptop's mesh window, the one guarded Claude Code session that takes team work.
argument-hint: "[team folder]"
disable-model-invocation: true
---

Set up the mesh window: one marked, guarded Claude Code session per teammate that takes team work.
You ask a few questions and run one CLI step; the CLI writes the files.

1. Take the agent (`You are <agent>`), the owner (`working for <owner>`, else the agent), and the
   integration branch and branch template (the `Git:` line) from this session's Cosmicwave
   instructions, or from the result of the `join` or `connect` tool in this conversation. If
   neither names them, stop and tell the user to start a new Claude Code session and run
   `/cmw:window` there; if this laptop hasn't joined a mesh yet, `/cmw:join` comes
   first. When you stop here, also say plainly that nothing was written: the existing mesh window
   set-up, if there is one, is unchanged, and `claude-mesh` still starts the old window.
2. The window passes reply pointers only to sessions under its own Claude configuration folder,
   and `window init` records the folder of the session that runs it. Tell the user which Claude
   configuration folder this session uses (`CLAUDE_CONFIG_DIR`, else the default `~/.claude`), and
   ask them to confirm their private sessions use the same one. If they don't, stop: they run
   `/cmw:window` in a session under that folder instead.
3. Ask for the team folder (default "$ARGUMENTS", else the current folder). Say what the choice
   decides: a window hands a teammate's question (or task, on the team's hand-over level `work`) only to the
   user's own sessions in or below its folder,
   and counts only those. Started inside a checkout, that is every session in that checkout. Started in
   the folder that holds all the repos, it is every session in any of them. Say the risk of that too: a
   question about one repo can then reach a session that works in another, and its answer goes to the
   team; whoever wants the repos kept apart starts the window inside one. The home folder, a drive's root
   and a network folder are too wide: there it finds no session. Recommend the project's checkout if
   the team works in one repo, else the folder that holds them. They can start it elsewhere on any day:
   `claude-mesh` starts in the folder they are in.
4. Ask for the exact test command lines. Explain that they run without a prompt on the window's own
   branches and with a prompt on everyone else's. Suggest the repo’s install command (such as
   `pnpm install --frozen-lockfile`) as one of them: a new worktree has no dependencies. Each is
   one plain command run from the repo's root, at most 10: it starts with a letter or digit and
   uses only letters, digits, spaces and `. _ : / = @ -`, so no shell characters (no `cd`, `&&`,
   `./`, quotes or pipes). For a subfolder, suggest its tool's flag, such as
   `npm run lint --prefix frontend` or `pnpm -C web test`. If a command the user gives breaks this,
   say so and ask for a plain form before running anything. Use only
   the commands the user gives; if they give none, leave out `--test`.
5. Run
   `node "${CLAUDE_PLUGIN_ROOT}/dist/cli.js" window init --agent <agent> --owner <owner> --branch-template "<template>" --integration-branch <branch> --test "<test command>" --dir "<folder>"`
   (one `--test` per command line) and show its output. If it prints an error, show the error to
   the user and stop; don't retry with other values. The window starts in Claude Code's auto mode
   by default; add `--mode manual` only when the user has asked to review every command
   themselves. Don't ask about it up front: step 9 tells them.
6. Give the user the line the output prints for starting the window each day in a terminal
   (`Start it each day in any folder: claude-mesh …`), exactly as printed. If the output also
   prints a line saying a folder is not on their PATH, or a `Warning: claude-mesh runs …` line,
   give them that line and the launcher lines after it exactly as printed too. They confirm the development channel, and it activates
   itself; if it does not, they type `/cmw:activate mesh window`.
7. Tell them to deactivate any other session they had activated, and to turn off any inbox poll
   (Claude Desktop).
8. Tell them what reaches their private sessions, and how: answers to their questions, teammates'
   questions under threads those sessions hold, and teammates' questions the window hands over
   to a session that knows the topic. On Windows, the window passes each one a pointer
   through Claude Code's cross-session messaging, which needs Claude Code 2.1.234 or later and
   `crossSessionInbound` unset or `accept`; a private session in bypass mode holds the pointer unless
   it is `accept`. With `hold` or `refuse` in any other mode a question is still handed over, but the
   pointer is held or dropped, so without an answer it comes back to the window after 30 minutes (the
   team's `handOver.returnMinutes`). Only Windows hands over; there and elsewhere a Cosmicwave line on
   the session's next prompt says that one of the other two waits. If the hand-over level is `work` (the
   instructions say so), say also that a teammate's task can go to such a session, which then does it in
   their checkout with their permissions and sign-ins and no extra check by the plugin, and that
   `/cmw:hand-over answer` keeps tasks with the window on this laptop. Say that
   `/cmw:hand-over off`, typed in any session but the window, turns handing over off on this laptop.
   Questions under threads their sessions hold still come then, and the plugin no longer refuses those
   sessions edits and commands while one is open.
9. In your final summary, say which mode the window starts in (the output's `It starts in …`
   line). In auto mode, commands not on the window's list go to auto mode's checks; pushes other
   than its own branch's, merges, rebases, branch deletes, hard resets and infra commands still ask
   them, and where auto mode isn't available (plan, model or an admin setting) it starts in manual
   mode. Secrets and personal data are refused in every mode. A teammate who wants to review every
   command runs `/cmw:window` again and asks for manual mode (`--mode manual`).

Never run the launcher yourself (nor `claude-mesh`), never edit the files it wrote, and never add permission rules.

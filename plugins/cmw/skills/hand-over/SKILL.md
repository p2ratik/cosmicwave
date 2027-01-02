---
name: hand-over
description: Keep this laptop below the team's hand-over level, which says what your mesh window may hand to your other sessions.
argument-hint: "off | answer | follow"
disable-model-invocation: true
---

The plugin's prompt hook has already done what this command asks, before you see it. It added a line
to this prompt's context that starts with `Cosmicwave: this laptop` and is about the hand-over pin.

Repeat that line to the user and do nothing else: call no tool, run no command, write no file.

If this prompt has no such line, say only: "The pin was not changed. Type the command alone, by hand."

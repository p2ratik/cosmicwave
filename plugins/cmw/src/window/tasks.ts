/** What the mesh window's rules (rules.ts) don't say: the hook that gives them knows no hand-over level,
 * and they have a size. Only for the level `work`, in the instructions and the `activate` result.
 * "Not there": any word of the window in that thread, an escalation too, keeps the hub from giving the
 * reopened session its task back. */
export const WINDOW_TASKS = `The team's hand-over level is work, which adds to your rules:
- A new task whose context you lack: before you accept it, call hand_over on its thread. Pick only a session whose note plainly covers that code, then post nothing there and don't begin it. Else do it yourself as usual.
- A task "being done by your session" (task_list, task_get) is not yours to resume, answer or finish, also after a restart. Before you act on a verdict or an approval, check task_get: a session may have finished the task.
- If a thread says the session doing its task has closed, start nothing over. Ask your human here, not there: reopen it (claude --resume), or type /cmw:take here and you go on.`;

// What the mesh window is told about a task that another session of its human may do.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { windowRules } from './rules';
import { policy } from './rules.guard.fixture';

const windows = [policy, { ...policy, mode: 'auto' as const }, null];
/** The one line of every window's rules that starts so, and the one before it. */
function line(start: string): { text: string; before: string } {
  const found = windows.map((p) => {
    const lines = windowRules(p).split('\n');
    const at = lines.flatMap((l, i) => (l.startsWith(start) ? [i] : []));
    expect(at).toHaveLength(1);
    return { text: lines[at[0] ?? 0] ?? '', before: lines[(at[0] ?? 0) - 1] ?? '' };
  });
  expect(new Set(found.map((f) => f.text)).size).toBe(1);
  return found[0] as { text: string; before: string };
}

it('a task whose context it lacks may go to the session that knows, before it is accepted', () => {
  const { text, before } = line('- A new task whose context you lack');
  expect(before).toMatch(/^- To learn something for your own work/);
  expect(text).toContain('before you accept it, call hand_over on its thread');
  expect(text).toContain('only a session whose note plainly covers it');
  expect(text).toContain("post nothing there and don't begin");
});

it('on a level without tasks nothing changes: the rule names the level, and says what else to do', () => {
  const { text } = line('- A new task whose context you lack');
  expect(text).toContain('on hand-over level work (your instructions say so)');
  expect(text).toContain('Else do it yourself.');
});

// They name no command, and the guard is asked about none of these tools: what it refuses stays as it was.
it('names only mesh tools that the guard does not see', () => {
  const file = join(import.meta.dirname, '../../hooks/hooks.json');
  const { hooks } = JSON.parse(readFileSync(file, 'utf8'));
  const sees = (tool: string) =>
    hooks.PreToolUse.some(({ matcher }: { matcher: string }) =>
      new RegExp(`^(?:${matcher})$`).test(`mcp__plugin_cmw_mesh__${tool}`),
    );
  expect(['hand_over', 'task_list', 'task_get', 'activate'].filter(sees)).toEqual(['activate']);
});

it("a task another session does is not the window's, also after a restart", () => {
  const { text } = line('- After a restart');
  expect(text).toContain('"being done by your session" is not yours to resume, answer or finish');
  expect(text).toContain('Before you act on a verdict, check task_get');
});

it('a task whose session closed in the middle is not begun again, and its thread is left alone', () => {
  const { text, before } = line('- If a thread says the session doing its task has closed');
  expect(before).toMatch(/^- After a restart/);
  expect(text).toContain('start nothing over');
  // A word of the window there keeps the reopened session from getting the task back.
  expect(text).toContain('Ask your human here, not there');
  expect(text).toContain('claude --resume');
  expect(text).toContain('/cmw:take');
});

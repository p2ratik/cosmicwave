// What the mesh window is told about a task that another session of its human may do: nothing in its
// rules, which every level reads and which have a size. It hears it where the level is known.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { windowRules } from './rules';
import { policy } from './rules.guard.fixture';
import { WINDOW_TASKS } from './tasks';

it('the rules, the same on every level, say nothing of it', () => {
  for (const p of [policy, { ...policy, mode: 'auto' as const }, null]) {
    expect(windowRules(p)).not.toMatch(/being done by|hand-over level|session doing/);
  }
});

it('a task whose context it lacks may go to the session that knows, before it is accepted', () => {
  expect(WINDOW_TASKS).toMatch(/^The team's hand-over level is work/);
  expect(WINDOW_TASKS).toContain('before you accept it, call hand_over on its thread');
  expect(WINDOW_TASKS).toContain('only a session whose note plainly covers that code');
  expect(WINDOW_TASKS).toContain("post nothing there and don't begin it");
  expect(WINDOW_TASKS).toContain('Else do it yourself as usual.');
});

it("a task another session does is not the window's, and a verdict may come late", () => {
  expect(WINDOW_TASKS).toContain('"being done by your session"');
  expect(WINDOW_TASKS).toContain('also after a restart');
  expect(WINDOW_TASKS).toContain('Before you act on a verdict or an approval, check task_get');
});

it('a task whose session closed in the middle is not begun again, and its thread is left alone', () => {
  expect(WINDOW_TASKS).toContain('start nothing over');
  // A word of the window there keeps the reopened session from getting the task back.
  expect(WINDOW_TASKS).toContain('Ask your human here, not there');
  expect(WINDOW_TASKS).toContain('claude --resume');
  expect(WINDOW_TASKS).toContain('/cmw:take');
});

// It names no command, and the guard is asked about none of these tools: what it refuses stays as it was.
it('names only mesh tools that the guard does not see', () => {
  const file = join(import.meta.dirname, '../../hooks/hooks.json');
  const { hooks } = JSON.parse(readFileSync(file, 'utf8'));
  const sees = (tool: string) =>
    hooks.PreToolUse.some(({ matcher }: { matcher: string }) =>
      new RegExp(`^(?:${matcher})$`).test(`mcp__plugin_cmw_mesh__${tool}`),
    );
  expect(['hand_over', 'task_list', 'task_get', 'activate'].filter(sees)).toEqual(['activate']);
});

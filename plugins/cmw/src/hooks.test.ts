import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SIDE_DOORS } from './guard/side-doors';

interface Hook {
  type: string;
  command: string;
  args: string[];
  timeout: number;
  onFailure?: string;
}
const hooks = JSON.parse(readFileSync(new URL('../hooks/hooks.json', import.meta.url), 'utf8'));
const pre = hooks.hooks.PreToolUse as Array<{ matcher: string; hooks: Hook[] }>;
/** Claude Code fills it in; spelled so it doesn't read as a template placeholder. */
const ROOT = `${'$'}{CLAUDE_PLUGIN_ROOT}`;
const GUARD = { type: 'command', command: 'node', args: [`${ROOT}/dist/guard.js`] };

describe('hooks.json', () => {
  it('runs the worktree guard before the tools it checks, blocking when it fails', () => {
    expect(pre.map((g) => g.matcher)).toEqual([
      'Edit|Write|MultiEdit|NotebookEdit|Bash|PowerShell|Monitor|EnterWorktree|Agent|Workflow|SendMessage|ListAgents',
      'mcp__plugin_cmw_mesh__activate',
      SIDE_DOORS.source,
    ]);
    // A slow laptop (node took ~3 s to start, hooks ~18 s on 2026-11-10) waits rather than blocks.
    expect(pre[0]?.hooks).toEqual([{ ...GUARD, timeout: 60, onFailure: 'block' }]);
    expect(pre[1]?.hooks).toEqual([{ ...GUARD, timeout: 60 }]);
    expect(hooks.description).toMatch(/guard/);
  });

  // A guard that can't start must not take these tools from every session, and `side-door` tells the
  // guard in the mesh window to stay out of the way even when it can't read the call.
  it('runs it before the side doors without blocking when it fails', () => {
    const args = [...GUARD.args, 'side-door'];
    expect(pre[2]?.hooks).toEqual([{ ...GUARD, args, timeout: 60 }]);
    // Claude Code reads a matcher with other characters than these as an unanchored RegExp.
    expect(pre[2]?.matcher).toMatch(/[^\w\- ,|]/);
    expect(hooks.description).toContain("a teammate's question open");
  });

  // Claude Code before 2.1.332 ignores the entry. A guard that fails must not keep any session's skills
  // from loading whole: `continue`, because in Code Mode a time-out blocks unless told otherwise.
  it('runs it before the commands a skill runs as it loads, and lets them run when it fails', () => {
    const args = [...GUARD.args, 'side-door'];
    const hook = { ...GUARD, args, timeout: 60, onFailure: 'continue' };
    expect(hooks.hooks.PreSkillShellCommand).toEqual([{ hooks: [hook] }]);
    expect(hooks.description).toContain('the commands a skill runs as it loads');
  });

  it('says that a prompt can set or remove the hand-over pin', () => {
    expect(hooks.description).toContain("sets or removes this laptop's hand-over pin");
  });

  // On a busy laptop node alone took 2 to 3 s to start, and once over 5.
  it.each([
    ['UserPromptSubmit', 15],
    ['SessionStart', 30],
    ['SessionEnd', 5],
  ])('runs the prompt and session hook on %s, for at most %i s', (event, timeout) => {
    const hook = { type: 'command', command: 'node', args: [`${ROOT}/dist/hook.js`], timeout };
    expect(hooks.hooks[event]).toEqual([{ hooks: [hook] }]);
  });
});

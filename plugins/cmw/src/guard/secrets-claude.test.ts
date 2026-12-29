// What Claude Code keeps about other sessions (transcripts, typed prompts, edited files, records)
// and the plugin's data folder: a command that names one is refused, under `.claude` and under the
// window's own configuration folder. Its neighbours in the same folder are not.
import { describe, expect, it } from 'vitest';
import { secretUse } from './secrets';

const uses = (commands: string[], configDir?: string) =>
  commands.map((c) => [c, secretUse(c, configDir)]);
const all = (commands: string[], code: string | null) => commands.map((c) => [c, code]);

describe("secretUse, other sessions' files", () => {
  it('refuses a transcript, at any depth, quoted, with either slash and any home', () => {
    const commands = [
      'cat ~/.claude/projects/x/y.jsonl',
      'cat ~/.claude/projects/y.jsonl',
      'cat ~/.claude/projects/x/y/subagents/agent-a1.jsonl',
      `cat ~/.claude/projects/${'a/'.repeat(5_000)}y.jsonl`,
      'cat "$HOME/.claude/projects/x/y.jsonl"',
      'cat "$HOME"/.claude/projects/x/y.jsonl',
      'cat "$HOME/.claude"/projects/x/y.jsonl',
      "tail -n 5 '/home/bob/.claude/projects/x/y.jsonl'",
      'type %USERPROFILE%\\.claude\\projects\\x\\y.jsonl',
      'Get-Content C:\\Users\\bob\\.Claude\\Projects\\x\\y.JSONL',
      'cat /c/Users/bob/.claude/projects/x/y.jsonl',
      'cat ~/.claude//projects/./x/y.jsonl',
      `node -e "readFileSync('C:\\\\Users\\\\bob\\\\.claude\\\\projects\\\\x\\\\y.jsonl')"`,
      'cat <~/.claude/projects/x/y.jsonl',
      'git status && cat ~/.claude/projects/x/y.jsonl | head',
      'cat ~/.cla\\\nude/projects/x/y.jsonl',
      'cat \\\n  ~/.claude/projects/x/y.jsonl',
    ];
    expect(uses(commands)).toEqual(all(commands, 'secret.path'));
  });

  it('refuses transcripts named through wildcards or beside their folder', () => {
    const commands = [
      'cat ~/.claude/projects/*/*.jsonl',
      'cat ~/.claude/projects/**/*.jsonl',
      'cat ~/.claude/projects/x/?.jsonl',
      'cat ~/.claude/projects/{x,z}/[a-f]*.jsonl',
      "find ~/.claude/projects -name '*.jsonl'",
      'Get-ChildItem ~\\.claude\\projects -Recurse -Filter *.jsonl',
    ];
    expect(uses(commands)).toEqual(all(commands, 'secret.path'));
  });

  it("refuses the typed prompts, edited files, session records and plugins' data", () => {
    const commands = [
      'tail ~/.claude/history.jsonl',
      'type C:\\Users\\bob\\.claude\\history.jsonl.',
      'ls ~/.claude/file-history',
      'cat ~/.claude/file-history/x/y@v1',
      'cat ~/.claude/sessions/123.json',
      'ls "$HOME/.claude/sessions/"',
      'cat ~/.claude/plugins/data/cmw-cosmicwave/sess-mesh-bob-agent-s-1.json',
      'dir %USERPROFILE%\\.claude\\plugins\\data',
      `node -e "readdirSync('C:\\\\Users\\\\bob\\\\.claude\\\\plugins\\\\data')"`,
    ];
    expect(uses(commands)).toEqual(all(commands, 'secret.path'));
  });

  it("refuses them under the window's own configuration folder, by name or by variable", () => {
    const paths = ['projects/x/y.jsonl', 'history.jsonl', 'sessions/1.json', 'plugins/data/x'];
    const folders = [
      '~/.claude-work/',
      '/home/bob/.claude-work/',
      '/c/Users/bob/.claude-work/',
      '~/.claude/',
      '$CLAUDE_CONFIG_DIR/',
      '"$CLAUDE_CONFIG_DIR"/',
      '$' + '{CLAUDE_CONFIG_DIR:-$HOME/.claude}/',
    ];
    const commands = folders.flatMap((f) => paths.map((p) => `cat ${f}${p}`));
    commands.push(
      'type C:\\Users\\bob\\.claude-work\\history.jsonl',
      'gc $env:CLAUDE_CONFIG_DIR\\history.jsonl',
      'type %CLAUDE_CONFIG_DIR%\\sessions\\1.json',
    );
    for (const configDir of ['/home/bob/.claude-work', 'C:\\Users\\bob\\.claude-work\\']) {
      expect(uses(commands, configDir)).toEqual(all(commands, 'secret.path'));
    }
    expect(secretUse('cat "D:/my accounts/two+/history.jsonl"', 'D:\\my accounts\\two+')).toBe(
      'secret.path',
    );
    // A folder the guard was not given is not known to be Claude's.
    expect(secretUse('cat ~/.claude-work/history.jsonl')).toBeNull();
  });

  it("does not refuse the window's own memory files and saved tool output", () => {
    const commands = [
      'cat ~/.claude/projects/x/memory/MEMORY.md',
      'cat ~/.claude/projects/x/y/tool-results/z.txt',
      'ls ~/.claude/projects/x/memory',
      'cat ~/.claude/projects/x/memory/a.md && wc -l data/train.jsonl',
    ];
    expect(uses(commands)).toEqual(all(commands, null));
  });

  it('does not refuse the same names elsewhere, or their neighbours in the Claude folder', () => {
    const commands = [
      'cat history.jsonl',
      'cat ./data/history.jsonl',
      'cat projects/x/y.jsonl',
      'ls src/sessions/',
      'cat src/sessions/relay.ts',
      'ls plugins/data',
      'cat .claude/worktrees/mesh-x/sessions/a.ts',
      'cat .claude/worktrees/mesh-x/history.jsonl',
      'cat /home/bob/web/.claude/worktrees/mesh-x/projects/a.jsonl',
      'cat .claude/settings.json',
      'cat ~/.claude/plugins/installed_plugins.json',
      'ls ~/.claude/plugins/cache',
      'ls ~/.claude/plugins/data-tools',
      'cat .claude/sessions.md',
      'cat my.claude/history.jsonl',
    ];
    expect(uses(commands)).toEqual(all(commands, null));
    expect(uses(commands, '/home/bob/.claude-work')).toEqual(all(commands, null));
  });

  it('keeps a single wildcard of a listed name within that name', () => {
    expect(uses(['ls .env.d/x', 'ls id_rsa.d/x'])).toEqual(
      all(['ls .env.d/x', 'ls id_rsa.d/x'], null),
    );
  });
});

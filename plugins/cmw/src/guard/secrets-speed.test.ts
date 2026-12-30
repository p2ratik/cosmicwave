// The checks stay linear on a long command, and the environment-dump check refuses exactly what the
// single pattern it replaced refused.
import { describe, expect, it } from 'vitest';
import { dumpsAnywhere, secretUse } from './secrets';

/** The pattern before it was split: `[\s\S]*` between the runtime and its dump backtracked over
 * every later runtime word, so the work grew with the square of the command's length. */
const BEFORE = new RegExp(
  [
    String.raw`(?<![\w-])printenv(?![\w-])`,
    String.raw`\/proc\/[^/\s]+\/environ`,
    String.raw`GetEnvironmentVariables\s*\(`,
    String.raw`(?<![\w-])(?:node|nodejs|bun|deno)(?:\.exe)?\s[\s\S]*process\.env(?![\w.$[])`,
    String.raw`(?<![\w-])(?:python[\d.]*|py)(?:\.exe)?\s[\s\S]*os\.environ(?:\.(?:items|keys|values|copy)\(\s*\))?(?![\w.[])`,
  ].join('|'),
  'i',
);

describe('dumpsAnywhere on a long command', () => {
  // About 400 KB each, with a runtime word and a near miss every few characters. Measured: the old
  // pattern took 13.8 s and 19.4 s on these (it quadrupled with each doubling); the split check
  // takes 1-2 ms, the whole guard check about 30 ms. The 1 s bound is hundreds of times the
  // split check's time, so only the old growth can cross it, not a busy machine.
  const cases = {
    node: 'node process.env.X '.repeat(21_000),
    python: 'py os.environ.x '.repeat(25_000),
  };

  for (const [name, command] of Object.entries(cases)) {
    it(`checks a ${name} command of ${command.length} characters in bounded time`, () => {
      const started = performance.now();
      const dumps = dumpsAnywhere(command);
      const elapsed = performance.now() - started;
      expect(dumps).toBe(false);
      expect(elapsed).toBeLessThan(1_000);
      expect(secretUse(command)).toBeNull();
    });
  }
});

describe("the check for other sessions' files on a long command", () => {
  // About 400 KB each: spellings that a search retried from every folder, slash or dot, or a cap on
  // a path's length, would be slow on or miss.
  const near = {
    'repeated folder': '~/.claude/projects/x/ '.repeat(18_000),
    'repeated folder in one word': '.claude/projects/'.repeat(23_000),
    'near miss at the end': `cat ~/.claude/projects/${'a/'.repeat(200_000)}y.json`,
    'many slashes': `cat ~/.claude${'/'.repeat(400_000)}project`,
    'many slashes, many times': `.claude${'/'.repeat(400)}x `.repeat(980),
    'many dots': `cat ~/.claude/projects${'.'.repeat(400_000)}x`,
    'many quotes': `cat $CLAUDE_CONFIG_DIR${'"'.repeat(400_000)}x`,
    'many commands': `cat ~/.claude/projects/x${';'.repeat(400_000)}y.jsonl`,
  };
  const check = (command: string) => {
    const started = performance.now();
    const use = secretUse(command, '/home/bob/.claude-work');
    return { use, elapsed: performance.now() - started };
  };

  for (const [name, command] of Object.entries(near)) {
    it(`checks ${name} in bounded time`, () => {
      const { use, elapsed } = check(command);
      expect(use).toBeNull();
      expect(elapsed).toBeLessThan(1_000);
    });
  }

  it('refuses a transcript behind a path of any length', () => {
    for (const filler of ['a/', '/', './', 'a']) {
      const long = filler.repeat(400_000 / filler.length);
      const { use, elapsed } = check(`cat ~/.claude/projects/${long}/y.jsonl`);
      expect(use).toBe('secret.path');
      expect(elapsed).toBeLessThan(1_000);
    }
  });
});

describe('dumpsAnywhere refuses what the single pattern refused', () => {
  // Short commands from pieces near each spelling, compared one by one with the old pattern.
  const pieces = [
    ...['node ', 'nodejs ', 'bun.exe ', 'deno\t', 'python3.12 ', 'py ', 'python.exe ', 'x-node '],
    ...[
      'process.env',
      'process.env.X',
      'process.env[',
      'process.env$',
      'os.environ',
      'os.environ.',
    ],
    ...[
      'os.environ.items()',
      'os.environ.keys( )',
      'os.environ[',
      '.copy()',
      'printenv',
      '-printenv',
    ],
    ...[
      '/proc/1/environ',
      'GetEnvironmentVariables (',
      'x',
      ' ',
      '\n',
      ';',
      '"',
      'NODE ',
      'OS.ENVIRON',
    ],
  ];
  // Park-Miller: the products stay below 2^53, so every bit of the seed is exact.
  let seed = 7;
  const next = () => {
    seed = (seed * 48_271) % 2_147_483_647;
    return seed;
  };
  const commands = Array.from({ length: 20_000 }, () =>
    Array.from({ length: 1 + (next() % 6) }, () => pieces[next() % pieces.length]).join(''),
  );

  it('agrees with it on every generated command', () => {
    const differ = commands.filter((c) => dumpsAnywhere(c) !== BEFORE.test(c));
    expect(differ).toEqual([]);
    // Both outcomes occur, so the comparison is not over commands that all pass or all refuse.
    expect(commands.some((c) => BEFORE.test(c))).toBe(true);
    expect(commands.some((c) => !BEFORE.test(c))).toBe(true);
  });
});

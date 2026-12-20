// The stored-credential check stays linear on a long command, and refuses exactly what the single
// pattern it replaced refused.
import { describe, expect, it } from 'vitest';
import { printsCredential, secretUse } from './secrets';

/** The pattern before it was staged: each `(?:.*\s)?` retried its span from every later word, so
 * the work grew with the cube of the piece's length. */
const BEFORE_GH =
  /(?:^|[\s/\\])gh(?:\.exe)?\s(?:.*\s)?auth\s(?:.*\s)?(?:token|status\s(?:.*\s)?(?:--show-token|-t))(?=\s|$)/i;
const BEFORE_GIT =
  /(?:^|[\s/\\])git(?:\.exe)?(?:\s(?:.*\s)?|-)credential(?:-[\w.-]+)?(?:\.exe)?\s(?:.*\s)?(?:fill|get)(?=\s|$)/i;
const before = (piece: string) => BEFORE_GH.test(piece) || BEFORE_GIT.test(piece);

describe('the credential check on a long command', () => {
  // One piece each, a near miss every few characters. Measured on the old pattern: 'gh auth x '
  // took 6.3 s at 10 KB and grew about eightfold for each doubling; 'git credential x ' took
  // 157 ms at 4 KB, the same growth. The staged check takes a few milliseconds on these, so the
  // 1 s bound is far above anything a busy machine adds; only the old growth can cross it.
  const cases = {
    gh: 'gh auth x '.repeat(1_200),
    git: 'git credential x '.repeat(800),
  };

  for (const [name, command] of Object.entries(cases)) {
    it(`checks a ${name} command of ${command.length} characters in bounded time`, () => {
      const started = performance.now();
      const refused = secretUse(command);
      const elapsed = performance.now() - started;
      expect(refused).toBeNull();
      expect(elapsed).toBeLessThan(1_000);
    });
  }
});

describe('printsCredential refuses what the single pattern refused', () => {
  // Pieces have no line breaks (segments splits on them), so neither do these. Each piece follows
  // one spelling's words in order, each word or a near miss, with stray words between and after,
  // joined by a space, a tab, two spaces or nothing.
  const ordered: string[][][] = [
    [
      ['gh', 'GH', 'gh.exe', '/usr/bin/gh', 'x\\gh', 'xgh', 'gh-', 'gh.ex'],
      ['auth', 'AUTH', 'authx', 'xauth', 'auth-'],
      ['token', 'Token', 'tokens', 'xtoken', 'status', 'STATUS', 'status-', 'xstatus'],
      ['--show-token', '-t', '-T', '-tt', '--show-tokens', 'x-t'],
    ],
    [
      ['git', 'Git.exe', 'git-', 'git.exe-', '/git-', 'xgit-', 'git.ex', 'x\\git'],
      ['credential', 'credential-manager', 'credential-store.exe', 'credential.exe'].concat([
        'credential.exex',
        'Credential-',
        'credential-a.b-c',
        'xcredential',
      ]),
      ['fill', 'get', 'GET', 'getx', 'xfill'],
    ],
  ];
  const stray = [...ordered.flat(2), 'x', '-', '/', '\\'];
  const joins = [' ', ' ', ' ', '\t', '  ', ''];
  // Park-Miller: the products stay below 2^53, so every bit of the seed is exact.
  let seed = 11;
  const next = () => {
    seed = (seed * 48_271) % 2_147_483_647;
    return seed;
  };
  const pick = <T>(list: readonly T[]) => list[next() % list.length] as T;
  const commands = Array.from({ length: 20_000 }, () => {
    const parts: string[] = [];
    for (const step of pick(ordered)) {
      for (let n = next() % 3; n > 0; n--) parts.push(pick(stray));
      if (next() % 8 !== 0) parts.push(pick(step));
    }
    for (let n = next() % 5; n > 0; n--) parts.push(pick(stray));
    return parts.map((part, i) => (i === 0 ? part : pick(joins) + part)).join('');
  });

  it('agrees with it on every generated piece', () => {
    const differ = commands.filter((c) => printsCredential(c) !== before(c));
    expect(differ).toEqual([]);
    // Both outcomes occur, for each spelling, so the comparison is not over pieces that all pass.
    expect(commands.filter((c) => BEFORE_GH.test(c)).length).toBeGreaterThan(100);
    expect(commands.filter((c) => BEFORE_GIT.test(c)).length).toBeGreaterThan(100);
    expect(commands.filter((c) => !before(c)).length).toBeGreaterThan(100);
  });

  // Both helper spellings in one piece, which the generator rarely makes: the earlier one counts.
  const known: [string, boolean][] = [
    ['git credential fill git-credential x', true],
    ['git-credential fill git credential x', true],
    ['git credential get /git-credential-store x', true],
    ['/usr/bin/git-credential-store get', true],
    ['git credential-manager.exe get', true],
    ['gh auth status x -t', true],
    ['gh auth x', false],
    ['gh x auth tokens', false],
    ['git credential x fillx git-credential', false],
  ];
  it.each(known)('agrees on %j', (piece, refused) => {
    expect(before(piece)).toBe(refused);
    expect(printsCredential(piece)).toBe(refused);
  });
});

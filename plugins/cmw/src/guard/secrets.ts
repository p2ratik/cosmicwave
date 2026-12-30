// Built-ins only: the worktree guard bundle (dist/guard.js) imports this. Whether a shell command
// would read a secret: name a secret file, print a stored credential, dump the environment or read
// a secret-named variable. In the mesh window that is refused in every mode, before the command
// list. Matching is by pattern over the command text, case-insensitive: a false positive refuses,
// which is the safe side. Other single variables and obfuscated forms are not seen.
import {
  CLAUDE_ACCOUNT_FILES,
  CLAUDE_PRIVATE_PATHS,
  SECRET_HOME_PATHS,
  SECRET_NAMES,
} from '@cosmicwave/common/secret-paths';
import type { ReasonCode } from '@cosmicwave/protocol/observe-codes';

/** Where a command word starts: a piece's start, after a space, or as a path's last name. */
export const AT = String.raw`(?:^|[\s/\\])`;
export const END = String.raw`(?=\s|$)`;

/** A character of a file name: a path token starts and ends next to anything else. */
const NAME = String.raw`[\w.-]`;
/** What separates two names: either slash, also doubled (a string in code) or around a `.`. */
const SLASH = String.raw`(?:\.?[/\\])+`;
const literal = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A deny glob as a token pattern: its folder (`.ssh/**` is `.ssh`), `*` within one name, and a
 * space that may be escaped. */
function token(glob: string): string {
  const parts = glob.replace(/\/\*\*$/, '').split('*');
  const spelled = parts.map((p) =>
    literal(p).replaceAll('/', SLASH).replaceAll(' ', String.raw`\\? `),
  );
  return spelled.join(`${NAME}*`);
}

/** A secret file's name: never `process.env` or `import.meta.env` in code, and never a folder
 * (`.env/` is a virtualenv). A home path may go on into its folder. */
const fileToken = (glob: string) =>
  String.raw`(?!(?:process|(?:import\.)?meta)\.env\b)${token(glob)}(?![\w.\-/\\])`;
const homeToken = (glob: string) => `${token(glob)}(?!${NAME})`;

const SECRET_PATH = new RegExp(
  `(?<!${NAME})(?:${[
    ...[...SECRET_NAMES, ...CLAUDE_ACCOUNT_FILES].map(fileToken),
    ...SECRET_HOME_PATHS.map(homeToken),
  ].join('|')})`,
  'i',
);

/** A private path of the Claude folder as the steps of a search: the folder right before the names up
 * to `**`, then the name anywhere after it, with no separator between them. One pattern would
 * try that span again from every folder it finds. So a path of any length counts, one with wildcards
 * in it, and `find <folder> -name '*.jsonl'`. The folder is `.claude`; `configDir` by its
 * own name, because the path before it can be spelled in many ways (a folder with a common name
 * refuses more than it should); or the variable, in quotes or as `${CLAUDE_CONFIG_DIR:-…}`. */
function privateSteps(configDir: string | null): RegExp[][] {
  const own = configDir?.split(/[/\\]/).findLast(Boolean);
  const folders = ['.claude', ...(own ? [own] : [])].map(token).join('|');
  const folder = `(?:(?<!${NAME})(?:${folders})|CLAUDE_CONFIG_DIR)["'}%]*${SLASH}`;
  return CLAUDE_PRIVATE_PATHS.map((glob) => {
    const [names = '', ...rest] = glob.split('/**/');
    return [
      // Dots at the end of a name are dropped by Windows, so they don't make it another one.
      new RegExp(String.raw`${folder}${token(names)}(?!\.*[\w-])`, 'gi'),
      ...rest.map((name) => new RegExp(token(name.replace(/^\*/, '')), 'gi')),
    ];
  });
}

/** Whether `text` names a private path of the Claude folder. Split at every separator, one in quotes
 * or in `2>&1` too. */
function namesPrivate(text: string, paths: RegExp[][]): boolean {
  return text
    .split(/[;&|\r\n]/)
    .some((piece) => paths.some((steps) => steps.reduce((at, s) => after(s, piece, at), 0) >= 0));
}

const CONTINUATION = /\\\r?\n/g;
/** A line continuation as a space, so the pieces split where the shell's words do. */
export const unfold = (command: string): string => command.replace(CONTINUATION, ' ');

/** What splits a command into the pieces a shell runs on their own (and quoted text). */
const SEPARATORS = /&&|\|\||\$\(|[;&|\n\r()`{}"'<>]/;

/** The command's pieces, trimmed, with runs of whitespace as one space. */
export const segments = (command: string): string[] =>
  unfold(command)
    .split(SEPARATORS)
    .map((s) => s.trim().replace(/\s+/g, ' '))
    .filter(Boolean);

/** A word after a space, as a step of the search below. */
const word = (pattern: string) => new RegExp(String.raw`(?<=\s)${pattern}`, 'gi');
const GH = new RegExp(String.raw`${AT}gh(?:\.exe)?\s`, 'gi');
const AUTH = word(String.raw`auth\s`);
const TOKEN = word(`token${END}`);
const STATUS = word(String.raw`status\s`);
const SHOW_TOKEN = word(`(?:--show-token|-t)${END}`);
const GIT = new RegExp(String.raw`${AT}git(?:\.exe)?\s`, 'gi');
const HELPER = String.raw`credential(?:-[\w.-]+)?(?:\.exe)?\s`;
const GIT_DASH_HELPER = new RegExp(String.raw`(?<=${AT}git(?:\.exe)?-)${HELPER}`, 'gi');
const HELPER_WORD = word(HELPER);
const FILL = word(`(?:fill|get)${END}`);

/** Where the first match of `step` at or after `from` ends, or -1 (also when `from` is -1). */
function after(step: RegExp, text: string, from: number): number {
  if (from < 0) return -1;
  step.lastIndex = from;
  const found = step.exec(text);
  return found === null ? -1 : found.index + found[0].length;
}

/** Whether a piece from `segments` prints a stored credential: `gh ... auth ... token` or
 * `... status ... --show-token|-t`, or `git ... credential[-helper] ... fill|get` (also
 * `git-credential-*`). One search per word, each from where the one before it first ended: the
 * earliest end leaves the most text after it, so this refuses exactly what the single pattern
 * with `(?:.*\s)?` between the words refused (on a piece, which has no line breaks), and that
 * pattern retried each span from every later word: its time grew with the cube of the piece's
 * length. */
export function printsCredential(piece: string): boolean {
  const auth = after(AUTH, piece, after(GH, piece, 0));
  if (after(TOKEN, piece, auth) >= 0) return true;
  if (after(SHOW_TOKEN, piece, after(STATUS, piece, auth)) >= 0) return true;
  const spaced = after(HELPER_WORD, piece, after(GIT, piece, 0));
  const dashed = after(GIT_DASH_HELPER, piece, 0);
  const helper = spaced < 0 || dashed < 0 ? Math.max(spaced, dashed) : Math.min(spaced, dashed);
  return after(FILL, piece, helper) >= 0;
}

/** `printenv` anywhere, a process's environment file and .NET's whole environment. */
const DUMP_ANYWHERE = new RegExp(
  [
    String.raw`(?<![\w-])printenv(?![\w-])`,
    String.raw`\/proc\/[^/\s]+\/environ`,
    String.raw`GetEnvironmentVariables\s*\(`,
  ].join('|'),
  'i',
);
/** A runtime run by name, then anywhere after it its whole environment object. Two searches from
 * the first runtime word: one pattern with `[\s\S]*` between them retried that span from every
 * later runtime word, so a long command took time growing with the square of its length. */
const RUNTIME_DUMPS: readonly (readonly [RegExp, RegExp])[] = [
  [/(?<![\w-])(?:node|nodejs|bun|deno)(?:\.exe)?\s/i, /process\.env(?![\w.$[])/i],
  [
    /(?<![\w-])(?:python[\d.]*|py)(?:\.exe)?\s/i,
    /os\.environ(?:\.(?:items|keys|values|copy)\(\s*\))?(?![\w.[])/i,
  ],
];

/** Whether `text` dumps the environment wherever it says so (not a whole piece, see below). */
export function dumpsAnywhere(text: string): boolean {
  if (DUMP_ANYWHERE.test(text)) return true;
  return RUNTIME_DUMPS.some(([runtime, dump]) => {
    const found = runtime.exec(text);
    return found !== null && dump.test(text.slice(found.index + found[0].length));
  });
}

/** Wrappers that run what follows them. */
const WRAP = String.raw`(?:(?:sudo|doas|exec|nohup|time|builtin)(?: -\S+)* )*`;
/** `env` with nothing to run: only options and assignments, so it prints the environment. Run by
 * name or from a bin folder only: a quoted path that ends in a folder named env is not it. `-u`
 * takes its name, so a run of options parses one way (no runaway backtracking). */
const ENV_ALONE = String.raw`(?:(?:/usr)?/bin/)?env(?:\.exe)?(?: (?:-0|--null|-i|--ignore-environment|-u ?[^\s-]\S*|--unset=\S+|[A-Za-z_]\w*=\S*))*`;
/** A piece that is a whole dump: `env` alone, `export` with none or `-p`, `declare -x|-p`, `set`
 * alone or through cmd, or a PowerShell cmdlet reading the env: drive. */
const DUMP_SEGMENT = new RegExp(
  String.raw`^${WRAP}(?:${ENV_ALONE}|export(?: -p)?|(?:declare|typeset) -[xp]|set|(?:\S*[/\\])?cmd(?:\.exe)? \/[ck] set|(?:get-childitem|gci|ls|dir|get-item|gi|get-content|gc|cat|type)(?: .*)? env:.*)$`,
  'i',
);

/** A single variable read: `$NAME`, `${NAME}`, `$env:NAME`, `%NAME%`, .NET's
 * `GetEnvironmentVariable('NAME')`, and Node's and Python's spellings. */
const VARIABLE =
  /\$\{?(?:env:)?([A-Za-z_]\w*)|%([A-Za-z_]\w*)%|GetEnvironmentVariable\(\s*["']([A-Za-z_]\w*)|(?:process\.env\.|process\.env\[\s*["']|environ\[\s*["']|environ\.get\(\s*["']|getenv\(\s*["'])([A-Za-z_]\w*)/gi;
// AUTH, but not AUTHOR (GIT_AUTHOR_NAME); AUTHORIZATION still counts.
const SECRET_VARIABLE =
  /TOKEN|SECRET|PASSW|API_?KEY|PRIVATE_?KEY|SEED|CREDENTIAL|AUTH(?!OR(?!IZ))/i;
const isSecretVariable = (name: string) =>
  SECRET_VARIABLE.test(name) || name.toUpperCase() === 'COSMICWAVE_MESH_WINDOW';
const readsSecretVariable = (text: string) =>
  [...text.matchAll(VARIABLE)].some((m) => isSecretVariable(m[1] ?? m[2] ?? m[3] ?? m[4] ?? ''));

/** Why `command` must be refused: it names a secret file (also when a line continuation splits
 * the name) or a private path of the Claude folder, prints a stored credential, or dumps the
 * environment or a secret-named variable (the window's own environment holds its marker token). Null
 * when it does none of these. `configDir` is the window's CLAUDE_CONFIG_DIR, when it has one. */
export function secretUse(command: string, configDir: string | null = null): ReasonCode | null {
  const text = unfold(command);
  const paths = privateSteps(configDir);
  const named = (t: string) => SECRET_PATH.test(t) || namesPrivate(t, paths);
  if (named(text) || named(command.replace(CONTINUATION, ''))) return 'secret.path';
  const pieces = segments(command);
  if (pieces.some(printsCredential)) return 'secret.credential';
  const dumps = dumpsAnywhere(text) || pieces.some((s) => DUMP_SEGMENT.test(s));
  return dumps || readsSecretVariable(text) ? 'secret.env_dump' : null;
}

/** What a masked secret is replaced with. */
export const REDACTED = '[REDACTED]';

const AWS_KEY = /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g;
// Anchored on the left: unanchored, a run like `eyJ-eyJ-…` backtracks quadratically.
const JWT = /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g;
/** A JWT with the word it touches: anchored too, at that word, once its three parts are seen. */
const GLUED_JWT =
  /(?<![\w-])(?=[\w-]+\.[\w-]{8,}\.[\w-]{8,})[\w-]*?eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/g;

/**
 * Credentials recognizable by shape, replaced wholesale. Specific prefixes come
 * before generic ones (e.g. `sk-ant-` before `sk-`).
 */
const TOKEN_PATTERNS: readonly RegExp[] = [
  // PEM private keys, including a block truncated before its END line.
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g,
  AWS_KEY,
  /\bgh[pousr]_[A-Za-z0-9]{36,255}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{22,255}\b/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\bsk-ant-[A-Za-z0-9_-]{20,}/g,
  /\bsk-[A-Za-z0-9_-]{32,}/g,
  // Discord bot tokens: base64 user id . timestamp . HMAC.
  /\b[MNO][A-Za-z\d_-]{23,27}\.[A-Za-z\d_-]{6}\.[A-Za-z\d_-]{27,40}\b/g,
  JWT,
  // NATS nkey seeds (user, account, operator).
  /\bS[UAO][A-Z2-7]{56}\b/g,
];

const BEARER = /\b(Bearer\s+)[A-Za-z0-9._~+/-]{16,}=*/g;

const unbounded = (pattern: RegExp) =>
  new RegExp(pattern.source.replaceAll('\\b', ''), pattern.flags);
/** The AWS key last: without its boundaries it matches inside a NATS seed and leaves the rest. */
const GLUED_PATTERNS = [
  ...TOKEN_PATTERNS.filter((p) => p !== AWS_KEY).map((p) => (p === JWT ? GLUED_JWT : unbounded(p))),
  unbounded(AWS_KEY),
];
const GLUED_BEARER = unbounded(BEARER);

/**
 * `password=…`, `api_key: "…"`, `DB_SECRET=…`, `"token": "…"`: keeps the key,
 * masks the value. Values stop at whitespace, separators and `&` (query strings).
 * The key starts where a run of key characters starts and is bounded on both
 * sides of the keyword; unanchored and unbounded, a long run of key characters
 * (`tokentoken…`) backtracked cubically and stalled the hub on one message.
 */
const ASSIGNMENT =
  /(?<![A-Za-z0-9_.-])([A-Za-z0-9_.-]{0,64}?(?:password|passwd|secret|token|api[_-]?key)[A-Za-z0-9_-]{0,64}["']?\s*[=:]\s*)("[^"\n]*"|'[^'\n]*'|[^\s,;'"&]+)/gi;

/** Type annotations and plain settings: `token: string`, `token_type: bearer`, `secret_scanning: enabled`. */
const PLAIN_WORDS = new Set([
  'string',
  'number',
  'boolean',
  'null',
  'undefined',
  'true',
  'false',
  'unknown',
  'any',
  'none',
  'on',
  'off',
  'yes',
  'no',
  'enabled',
  'disabled',
  'required',
  'optional',
  'bearer',
  'basic',
]);

/**
 * Counts, limits and durations: `max_tokens: 1024`, `token_ttl: 3600`, `128k`, also as the last
 * JSON member or keyword argument (`1024}`, `1024)`). At most 10 characters: a digit-only key or
 * session token is longer.
 */
const PLAIN_NUMBER = /^[+-]?\d[\d_.]{0,9}[kmb]?[)\]}]*$/i;
/** Keys whose numbers are secrets anyway: passwords and PINs, one-time codes. */
const NUMERIC_SECRET_KEY = /pass(?:word|wd)|otp|mfa/i;

/**
 * Values that are clearly not secrets: env references (`${X}`, `$X`),
 * placeholders (`<your-token>`), member access in code (`req.headers.token`),
 * plain words and type annotations, short numbers (except a password, PIN or one-time code),
 * AWS ARNs, and values already masked.
 */
export function isNonSecretValue(value: string, key = ''): boolean {
  const bare = value.replace(/^["']|["']$/g, '');
  if (bare === '' || bare === REDACTED) return true;
  if (/^\$\{?[A-Za-z_]/.test(bare) || bare.startsWith('<')) return true;
  if (/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+$/.test(bare)) return true;
  // AWS resource names: `secret_arn: arn:…`, and the `secretsmanager:` service part of an ARN.
  if (bare.startsWith('arn:') || /^secretsmanager:/i.test(key)) return true;
  if (PLAIN_NUMBER.test(bare)) return !NUMERIC_SECRET_KEY.test(key);
  return PLAIN_WORDS.has(bare.toLowerCase());
}

function maskValue(value: string): string {
  const quote = value[0] === '"' || value[0] === "'" ? value[0] : '';
  return `${quote}${REDACTED}${quote}`;
}

function mask(text: string, patterns: readonly RegExp[], bearer: RegExp): string {
  let out = text;
  for (const pattern of patterns) out = out.replace(pattern, REDACTED);
  out = out.replace(bearer, `$1${REDACTED}`);
  return out.replace(ASSIGNMENT, (match, key: string, value: string) =>
    isNonSecretValue(value, key) ? match : `${key}${maskValue(value)}`,
  );
}

/** Masks obvious secrets before a message is stored or published. Idempotent. */
export const redactSecrets = (text: string): string => mask(text, TOKEN_PATTERNS, BEARER);

/**
 * For text that characters showing nothing were taken out of, which may have joined a token to the
 * words beside it: masks a token inside a word too, and so now and then a long name that is none.
 * After redactSecrets, because such a name may be a secret's (`disk-…-password=`), and without it
 * the value would not be recognized.
 */
export const redactGlued = (text: string): string =>
  mask(redactSecrets(text), GLUED_PATTERNS, GLUED_BEARER);

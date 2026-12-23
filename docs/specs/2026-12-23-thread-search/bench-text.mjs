// The synthetic text bench.mjs fills its database with. Never real data.

// Deterministic pseudo-random text: a Zipf-ish vocabulary of English and code words.
let seed = 42;
export const rnd = () => {
  // mulberry32
  seed = (seed + 0x6d2b79f5) | 0;
  let t = seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const common =
  'the a to of and in is it that for on with this be as are was not but at by we you can if or from have will so do an all one would there what about which when out up use my some them then more like no just only also how new other than into could these two may first any way should our time make well need still very after over back where know because good see same work used each much get both down find'.split(
    ' ',
  );
const topic =
  'hub nats session thread window relay plugin route parent owner private inbox reply ask task review lease plan migration sqlite index query search outbox delivery status token limit rate auth callout nkey opt-in deploy docker test release branch merge worktree guard hook config policy schema zod handler router redaction secret trust external discord bridge webhook ingest rule backup vacuum host category member invite laptop avatar quorum slash telemetry timeline event presence heartbeat activation pull push channel compaction subject excerpt snippet ranking bm25 trigram tokenizer'.split(
    ' ',
  );
const code = [
  'route-input.ts',
  'send.handlers.ts',
  'assertCanPost',
  'parentThreadId',
  'thr-1234',
  'task-87',
  'nats.conf',
  'mesh.yaml',
  'pnpm check',
  'HTTP 418',
  'v0.8.0',
  'ECONNRESET',
  'rpc.alice-agent.inbox.get',
  'idempotencyKey',
];
// A long tail of domain words (zipf-like): the topic words first, then 6000 made-up ones.
export const domain = [...topic, ...Array.from({ length: 6000 }, (_, i) => `dw${i.toString(36)}`)];
export const rare = domain.slice(-400);
const pick = (arr, skew) => arr[Math.floor(rnd() ** skew * arr.length)];
export function body() {
  const words = 40 + Math.floor(rnd() * 160); // ~40-200 words, about 250-1300 characters
  const out = [];
  for (let i = 0; i < words; i++) {
    const r = rnd();
    out.push(r < 0.6 ? pick(common, 2) : r < 0.97 ? pick(domain, 3) : pick(code, 1.3));
  }
  return out.join(' ');
}

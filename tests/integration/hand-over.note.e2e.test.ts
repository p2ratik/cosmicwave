import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { connectBus, type NatsConnection } from '@cosmicwave/bus';
import { createLogger, type Logger } from '@cosmicwave/common';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Hub } from '../../apps/hub/src/app';
import { everyFile, laptops, PLUGIN_RUNS, pushed, threadOf } from './hand-over-laptop';
import { NATS, startHub } from './hand-over-support';
import { PR } from './hand-over-tasks';

/**
 * What stays on Bob's laptop, on any system: NATS (no auth), the hub, the bundled plugin over MCP
 * and the bundled prompt hook. Off Windows nothing is handed over and no list shows a note, but a
 * session keeps its note and its facts all the same. Needs COSMICWAVE_TEST_NATS=nats://… with
 * JetStream, and a built plugin.
 */
const PREFIX = `hon${Date.now().toString(36)}`;
const QUESTION = 'Does the export retry?';
/** One lower-case word: the hub's search index would keep it whole. */
const MARKER = 'notemarker7f3a9c';
/**
 * How the marker looks in a longer text, and in base64 of one: there it has three spellings, by where
 * it starts among groups of three bytes, less the characters it shares with its neighbours.
 */
const FORMS = [
  MARKER,
  ...[0, 1, 2].flatMap((before) => {
    const bytes = Buffer.from(' '.repeat(before) + MARKER);
    const own = [Math.ceil((before * 8) / 6), Math.floor((bytes.length * 8) / 6)];
    return [bytes.toString('base64').slice(...own), bytes.toString('base64url').slice(...own)];
  }),
];
const WINDOWS = process.platform === 'win32';

/** Every row of every table, the search index's own tables included, as text. */
function everyRow(file: string): string {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all();
    const rows = tables.flatMap(({ name }) => db.prepare(`SELECT * FROM "${name}"`).all());
    return JSON.stringify(rows, (_key, value) =>
      value instanceof Uint8Array ? Buffer.from(value).toString('latin1') : value,
    );
  } finally {
    db.close();
  }
}

describe.skipIf(!PLUGIN_RUNS)(
  'what stays on the laptop, with the bundled plugin (needs COSMICWAVE_TEST_NATS and a built plugin)',
  () => {
    const { alice: spawnAlice, bob, close } = laptops(PREFIX);
    let dir: string;
    let logger: Logger;
    let hub: Hub | undefined;
    /** Hears everything that crosses NATS, the answers to calls included. */
    let tap: NatsConnection;
    const wire: string[] = [];
    const headers: string[] = [];

    beforeAll(async () => {
      dir = mkdtempSync(join(tmpdir(), 'am-e2e-hand-over-'));
      tap = await connectBus({ servers: [NATS], name: 'tap' });
      tap.subscribe('>', {
        callback: (_err, msg) => {
          wire.push(`${msg.subject} ${msg.string()}`);
          if (msg.headers) headers.push(JSON.stringify([...msg.headers]));
        },
      });
      await tap.flush();
      logger = createLogger('hub', { level: 'debug', destination: { file: join(dir, 'hub.txt') } });
      hub = await startHub(PREFIX, dir, { level: 'work', logger });
    }, 30_000);
    afterEach(close);
    afterAll(async () => {
      await hub?.stop();
      await tap?.close();
      if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    });

    /** Alice asked, and the question is in Bob's window; a session in its project has a note. */
    const asked = async () => {
      const laptop = bob();
      const folder = laptop.project();
      const [alice, priv] = await Promise.all([spawnAlice(), laptop.session(folder)]);
      const win = await laptop.window(folder);
      const kept = await priv.call('work_note', {
        now: `Rewriting the ${MARKER} export.`,
        can_answer: `Why ${MARKER} retries.`,
      });
      expect(kept).toContain('Saved.');
      expect(laptop.notes()).toContain(MARKER);
      const threadId = threadOf(await alice.call('ask', { to: 'bob-agent', text: QUESTION }));
      await win.waitFor((e) => e.meta.thread_id === threadId);
      return { laptop, alice, priv, win, threadId };
    };

    it.skipIf(WINDOWS)(
      'hand_over answers that it runs on Windows only, and nothing is handed over (skipped on Windows)',
      async () => {
        const { alice, priv, win, threadId } = await asked();
        for (const more of [{}, { session: priv.id }]) {
          await expect(win.call('hand_over', { thread_id: threadId, ...more })).rejects.toThrow(
            'Handing over runs on Windows only for now',
          );
        }
        expect(hub?.context.db.all('SELECT * FROM hand_overs')).toEqual([]);
        await win.call('reply', { thread_id: threadId, text: 'Three times.' });
        await alice.waitFor((e) => e.content.includes('Three times.'));
        expect(pushed(win, threadId).map((e) => e.meta.kind)).toEqual(['ask']);
      },
      60_000,
    );

    // The last one: it stops the hub to read all that it kept.
    it('a marker planted in a note is in no message, event, log or table', async () => {
      const { laptop, alice, priv, win, threadId } = await asked();
      const made = await alice.call('task_create', { title: 'Add retries', assignee: 'bob-agent' });
      const [task_id] = /task-\d+/.exec(made) ?? [];
      const threads = [threadId, threadOf(made)];
      await win.waitFor((e) => e.meta.thread_id === threads[1]);
      const worker = WINDOWS ? priv : win;
      for (const thread_id of WINDOWS ? threads : []) {
        // The one place that shows it: the list, to the window's own model.
        expect(await win.call('hand_over', { thread_id })).toContain(MARKER);
        await win.call('hand_over', { thread_id, session: priv.id });
        await priv.call('thread', { thread_id });
      }
      await priv.prompt('Go on.');
      await worker.call('reply', { thread_id: threadId, text: 'Three times.' });
      await alice.waitFor((e) => e.content.includes('Three times.'));
      for (const action of ['accept', 'submit']) {
        await worker.call('task_act', {
          task_id,
          action,
          pr_url: PR,
        });
      }
      await alice.waitFor((e) => e.content.includes('Review requested'));

      const agents = [alice, priv, win];
      const shown = [
        ...agents.flatMap((a) => a.events.map((e) => JSON.stringify(e))),
        ...(await Promise.all(
          agents.flatMap((a) => threads.map((thread_id) => a.call('thread', { thread_id }))),
        )),
        ...(await Promise.all(agents.map((a) => a.call('task_get', { task_id })))),
        ...(await Promise.all(agents.map((a) => a.call('peers', {})))),
      ].join('\n');
      const shared = everyFile(laptop.data);
      // A plugin sends its last events as it closes, and the hub writes its own as it stops.
      await Promise.all(agents.map((a) => a.client.close()));
      await hub?.stop();
      hub = undefined;
      await tap.flush();
      await new Promise<void>((done) => logger.flush(() => done()));

      // What each place must hold shows that it was searched.
      const places: Array<[string, string, string]> = [
        ['what the clients saw', shown, QUESTION],
        ['what they saw of the task', shown, 'Add retries'],
        ['the plugin data folder', shared, 'bob-agent'],
        ['the prompt hook', priv.hookOutput(), 'UserPromptSubmit'],
        ['NATS', wire.join('\n'), QUESTION],
        ["NATS's headers", headers.join('\n'), 'Nats-Msg-Id'],
        ["the hub's database", everyRow(join(dir, 'hub.sqlite')), QUESTION],
        ["the plugins' events there", everyRow(join(dir, 'hub.sqlite')), 'work_note'],
        ["the hub's log", readFileSync(join(dir, 'hub.txt'), 'utf8'), 'delivery routed'],
        ["alice's log", alice.stderr(), 'hub session'],
        ["the session's log", priv.stderr(), 'hub session'],
        ["the window's log", win.stderr(), 'hub session'],
      ];
      const those = (has: (text: string, held: string) => boolean) =>
        places.filter(([, text, held]) => has(text, held)).map(([place]) => place);
      expect(those((text, held) => !text.includes(held))).toEqual([]);
      expect(those((text) => FORMS.some((form) => text.includes(form)))).toEqual([]);
    }, 90_000);
  },
);

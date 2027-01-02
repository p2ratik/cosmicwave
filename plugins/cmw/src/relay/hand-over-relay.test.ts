import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SessionRelay } from '@cosmicwave/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { win32 } from '../guard/paths.fixture';
import { checkout } from '../work/project.fixture';
import { CONVERSATION } from '../work/records.fixture';
import { claimForward, readForwards, withdrawForwards } from './forward-record';
import { FIELDS, HEX, ID, NAME, sendPointer } from './hand-over.fixture';
import { ADDRESS, type Laptop, laptop, SESSION } from './hand-over-relay.fixture';
import { pointerText } from './pointer';
import { forwardRelay } from './window-relay';

const ORDINARY: SessionRelay = { type: 'relay', ...FIELDS, forSession: SESSION };
const RELAY: SessionRelay = { ...ORDINARY, handOver: { returnMinutes: 30 } };
const NOT_ALLOWED = { forwarded: false, reason: 'not allowed on this laptop' };
const FORWARDED = { forwarded: true, reason: 'forwarded' };
const OTHER = CONVERSATION.replace('0b', '0a');
const ACCEPT = '{"crossSessionInbound":"accept"}';

let l: Laptop;
beforeEach(() => {
  l = laptop();
  l.writeRecord();
  l.writeFacts();
});
afterEach(() => l.remove());

const forwards = () => readdirSync(l.dataDir).filter((f) => /^(fwd|hand)-/.test(f));
/** One hand-over that the laptop refuses: which check the plugin's log names. */
async function refused(change: Parameters<Laptop['deps']>[0] = {}) {
  expect(await forwardRelay(RELAY, l.deps(change))).toEqual(NOT_ALLOWED);
  expect(l.pushed).toEqual([]);
  expect(forwards()).toEqual([]);
  expect(l.recorder.take(10)).toEqual([]);
  const ids = { thread: 'thr-12', message: ID, session: SESSION };
  const last = l.logged.at(-1);
  expect(last).toEqual([{ ...ids, check: expect.any(String) }, expect.any(String)]);
  return (last as [{ check: string }])[0].check;
}

// The relay runs on Windows only; the folder rule and the pure rules are tested everywhere.
describe.skipIf(!win32)('a hand-over on this laptop', () => {
  it('goes to a session of the same project, with a record the guard passes once', async () => {
    const now = Date.now();
    expect(await forwardRelay(RELAY, l.deps({ now }))).toEqual(FORWARDED);
    const meta = { kind: 'relay', thread_id: 'thr-12', message_id: ID, forward_to: ADDRESS };
    expect(l.pushed).toEqual([{ content: pointerText(FIELDS), meta }]);
    expect(forwards()).toEqual([NAME]);
    const record = JSON.parse(readFileSync(join(l.dataDir, NAME), 'utf8'));
    expect(record).toMatchObject({ returnMinutes: 30, expiresAt: now + 30 * 60_000 });
    expect(sendPointer(l.dataDir, { pin: () => null }).kind).toBe('pass');
    expect(sendPointer(l.dataDir, { pin: () => null }).kind).toBe('deny');
  });

  it('for longer than a day, its pointer still lives a day, as the guard allows', async () => {
    const relay = { ...RELAY, handOver: { returnMinutes: 100_000 } };
    expect(await forwardRelay(relay, l.deps())).toEqual(FORWARDED);
    expect(readForwards(l.dataDir, HEX, Date.now())).toHaveLength(1);
  });

  it.each<[string, string, () => unknown]>([
    [
      'another project',
      'project',
      () => {
        const folder = checkout(l.base, 'web');
        l.writeRecord({ projectDir: folder });
        l.writeFacts({ folder });
      },
    ],
    ['pin off', 'pin', () => l.pin('off')],
    ['a pin this version does not know', 'pin', () => l.pin('work')],
    [
      'bypass on a laptop that does not accept messages',
      'unreachable',
      () => l.writeFacts({ mode: 'bypassPermissions' }),
    ],
    ['plan', 'unreachable', () => l.writeFacts({ mode: 'plan' })],
    ['dontAsk', 'unreachable', () => l.writeFacts({ mode: 'dontAsk' })],
    ['a mode this plugin does not know', 'unreachable', () => l.writeFacts({ mode: 'yolo' })],
    [
      'resumed with no prompt yet',
      'unreachable',
      () => l.writeFacts({ mode: null, modePid: null }),
    ],
    ['no facts', 'facts', () => l.dropFacts()],
    ['facts of another process', 'unreachable', () => l.writeFacts({ claudePid: process.ppid })],
    ['an ended conversation', 'closed', () => l.writeFacts({ endedAt: new Date().toISOString() })],
    [
      'a process that is gone',
      'closed',
      () => {
        const { pid } = spawnSync(process.execPath, ['-e', '']);
        l.writeRecord({ claudePid: pid });
        l.writeFacts({ claudePid: pid, modePid: pid });
      },
    ],
    [
      'a process that went on to a conversation without facts',
      'facts',
      () => l.writeRecord({ claudeSessionId: OTHER }),
    ],
    ['a conversation not known yet', 'facts', () => l.writeRecord({ claudeSessionId: null })],
    ['no record', 'no record for that session', () => l.dropRecord()],
    [
      'a stale record',
      "that session's record is stale",
      () => l.writeRecord({ updatedAt: new Date(Date.now() - 180_000).toISOString() }),
    ],
    ['relay turned off', 'that session turned relay off', () => l.writeRecord({ relay: false })],
    [
      'an address that is none',
      'its address is not a valid local address',
      () => l.writeRecord({ uds: 'uds:/tmp/x' }),
    ],
    ['the window itself', 'that session is this window', () => ({ ownSession: SESSION })],
    ["the window's own address", 'that session is this window', () => ({ ownUds: ADDRESS })],
    [
      'a push that fails',
      'the push failed',
      () => ({
        push: async () => {
          throw new Error('transport closed');
        },
      }),
    ],
  ])(
    'refused in the one sentence: %s',
    async (_what, check, arrange) => {
      expect(await refused((arrange() as Parameters<typeof refused>[0]) ?? {})).toBe(check);
    },
    30_000,
  );

  it('refused in the one sentence: a guard record that cannot be written', async () => {
    mkdirSync(join(l.dataDir, NAME)); // Renaming the staged file onto a folder fails.
    expect(await forwardRelay(RELAY, l.deps())).toEqual(NOT_ALLOWED);
    expect(l.pushed).toEqual([]);
  });

  it('of two open conversations of one process, only the current one is a session', async () => {
    l.writeFacts({ conversation: OTHER, mode: 'plan' });
    expect(await forwardRelay(RELAY, l.deps())).toEqual(FORWARDED);
    withdrawForwards(l.dataDir, [ID]);
    l.pushed.length = 0;
    l.recorder.take(10);
    l.writeRecord({ claudeSessionId: OTHER });
    expect(await refused()).toBe('unreachable');
  });

  it('bypass where messages are accepted: asked, and so is a follow-up after a switch to bypass', async () => {
    l.settings(ACCEPT);
    expect(await forwardRelay(RELAY, l.deps())).toEqual(FORWARDED);
    l.writeFacts({ mode: 'bypassPermissions' });
    const followUp = { ...RELAY, messageId: ID.replace(/9M$/, '9N') };
    expect(await forwardRelay(followUp, l.deps())).toEqual(FORWARDED);
    expect(l.pushed).toHaveLength(2);
  });

  it.each(['plan', 'dontAsk', 'yolo'])('%s is refused there too', async (mode) => {
    l.settings(ACCEPT);
    l.writeFacts({ mode });
    expect(await refused()).toBe('unreachable');
  });

  it('the log names no folder, branch, mode or setting', async () => {
    const marks = {
      folder: checkout(l.base, 'MARKfolder'),
      branch: 'MARKbranch',
      mode: 'MARKmode',
    };
    for (const text of ['{"env":{"T":"MARKset"}}', '{"env":{"T":"MARKset"', 'MARKset']) {
      l.settings(text);
      l.writeRecord({ projectDir: marks.folder });
      l.writeFacts(marks);
      expect(await refused()).toBe('project');
      const window = { ...l.deps().window, folder: marks.folder };
      expect(await refused({ window })).toBe('unreachable');
      expect(readFileSync(join(l.configDir, 'settings.json'), 'utf8')).toBe(text);
    }
    expect(JSON.stringify(l.logged)).not.toMatch(/MARK|cc-msg|settings/);
  });

  it('sent twice at once, or again after the guard passed it, it is pushed once', async () => {
    const again = { forwarded: true, reason: 'already forwarded' };
    const both = [forwardRelay(RELAY, l.deps()), forwardRelay(RELAY, l.deps())];
    expect(await Promise.all(both)).toEqual([FORWARDED, again]);
    expect(claimForward(l.dataDir, NAME)).toBe(true);
    expect(await forwardRelay(RELAY, l.deps())).toEqual(again);
    expect(l.pushed).toHaveLength(1);
  });

  it('a window that restarted pushes it once more, and the guard passes it once', async () => {
    await forwardRelay(RELAY, l.deps());
    vi.resetModules();
    const restarted = (await import('./window-relay')).forwardRelay;
    expect(await restarted(RELAY, l.deps())).toEqual(FORWARDED);
    expect(l.pushed).toHaveLength(2);
    const sends = [1, 2].map(() => sendPointer(l.dataDir, { pin: () => null }).kind);
    expect(sends).toEqual(['pass', 'deny']);
    // Handed over anew by the restarted window, it is new to the first one as well.
    expect(withdrawForwards(l.dataDir, [ID])).toBe(true);
    const later = l.deps({ now: Date.now() + 1000 });
    expect(await restarted(RELAY, later)).toEqual(FORWARDED);
    expect(await forwardRelay(RELAY, later)).toEqual(FORWARDED);
    expect(l.pushed).toHaveLength(4);
  });

  // A hub that starts again sends every open pointer once more, and a refusal gives the question back.
  it.each<[string, () => unknown]>([
    ['the pin is off', () => l.pin('off')],
    ['the session changed its mode', () => l.writeFacts({ mode: 'plan' })],
    ['the session has no facts', () => l.dropFacts()],
    ["the session's record is gone", () => l.dropRecord()],
    [
      "the session's record is stale",
      () => l.writeRecord({ updatedAt: new Date(Date.now() - 180_000).toISOString() }),
    ],
  ])('one the guard passed is not refused later, when %s', async (_what, arrange) => {
    await forwardRelay(RELAY, l.deps());
    expect(claimForward(l.dataDir, NAME)).toBe(true);
    arrange();
    const again = { forwarded: true, reason: 'already forwarded' };
    expect(await forwardRelay(RELAY, l.deps())).toEqual(again);
    expect(l.pushed).toHaveLength(1);
  });

  it('one still unsent is refused by the checks when it is sent again', async () => {
    await forwardRelay(RELAY, l.deps());
    l.pin('off');
    expect(await forwardRelay(RELAY, l.deps())).toEqual(NOT_ALLOWED);
    expect(l.pushed).toHaveLength(1);
  });

  it('that the guard passed another message, or a reply pointer of this one, changes nothing', async () => {
    const other = { ...RELAY, messageId: ID.replace(/9M$/, '9N') };
    await forwardRelay(other, l.deps());
    expect(claimForward(l.dataDir, NAME.replace(/9M\.json$/, '9N.json'))).toBe(true);
    await forwardRelay(ORDINARY, l.deps());
    expect(claimForward(l.dataDir, `fwd-${HEX}-${ID}.json`)).toBe(true);
    l.pin('off');
    expect(await forwardRelay(RELAY, l.deps())).toEqual(NOT_ALLOWED);
  });

  it('withdrawn, the same message can be handed over anew', async () => {
    await forwardRelay(RELAY, l.deps());
    expect(withdrawForwards(l.dataDir, [ID])).toBe(true);
    expect(sendPointer(l.dataDir, { pin: () => null }).kind).toBe('deny');
    expect(await forwardRelay(RELAY, l.deps())).toEqual(FORWARDED);
    expect(l.pushed).toHaveLength(2);
  });

  it("an old guard refuses hand-overs and keeps today's relays", async () => {
    for (const guardVersion of ['0.6.0', '0.9.0', null]) {
      expect(await forwardRelay(RELAY, l.deps({ guardVersion }))).toEqual({
        forwarded: false,
        reason: 'the guard is older than 0.10.0 or not running',
      });
    }
    expect(l.pushed).toEqual([]);
    expect(await forwardRelay(ORDINARY, l.deps({ guardVersion: '0.6.0' }))).toEqual(FORWARDED);
  });

  it('an ordinary relay to another project still goes, whatever the pin, mode or facts', async () => {
    l.writeRecord({ projectDir: checkout(l.base, 'web') });
    l.dropFacts();
    l.pin('off');
    expect(await forwardRelay(ORDINARY, l.deps())).toEqual(FORWARDED);
    expect(forwards()).toEqual([`fwd-${HEX}-${ID}.json`]);
    // A hand-over of the same message is its own pointer.
    writeFileSync(join(l.home, '.cosmicwave', 'hand-over.json'), '{"version":1,"level":"answer"}');
    l.writeRecord();
    l.writeFacts();
    expect(await forwardRelay(RELAY, l.deps())).toEqual(FORWARDED);
    expect(forwards()).toHaveLength(2);
  });
});

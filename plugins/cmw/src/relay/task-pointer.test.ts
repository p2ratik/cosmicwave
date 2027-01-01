// The window's two answers to a task's pointer, beside the one that a question's gets.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SessionRelay } from '@cosmicwave/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { win32 } from '../guard/paths.fixture';
import { checkout } from '../work/project.fixture';
import { claimForward } from './forward-record';
import { FIELDS, ID, NAME, sendPointer } from './hand-over.fixture';
import { ADDRESS, type Laptop, laptop, SESSION } from './hand-over-relay.fixture';
import { forwardRelay } from './window-relay';

const QUESTION: SessionRelay = {
  ...{ type: 'relay', ...FIELDS, forSession: SESSION },
  handOver: { returnMinutes: 30 },
};
const TASK: SessionRelay = { ...QUESTION, handOver: { returnMinutes: 30, task: true } };
const FORWARDED = { forwarded: true, reason: 'forwarded' };
const ENDS = { forwarded: false, reason: 'not allowed on this laptop' };
const KEEPS = { ...ENDS, notNow: true };
const ACCEPT = '{"crossSessionInbound":"accept"}';
const NEXT = ID.replace(/9M$/, '9N');

let l: Laptop;
beforeEach(() => {
  l = laptop();
  l.writeRecord();
  l.writeFacts();
});
afterEach(() => l.remove());

type Change = Parameters<Laptop['deps']>[0];
type Arrange = () => unknown;
const stale = () => new Date(Date.now() - 180_000).toISOString();
const elsewhere = () => {
  const folder = checkout(l.base, 'web');
  l.writeRecord({ projectDir: folder });
  l.writeFacts({ folder });
};
/** What the window answers on a laptop arranged like this, and that nothing else of it gets out. */
async function answer(relay: SessionRelay, arrange: Arrange) {
  const change = arrange();
  const said = await forwardRelay(relay, l.deps(change ? (change as Change) : {}));
  expect(l.pushed).toHaveLength(said.forwarded ? 1 : 0);
  return said;
}

// The relay runs on Windows only.
describe.skipIf(!win32)('the modes are the same for a task as for a question', () => {
  const mode = (to: string | null) => () =>
    l.writeFacts({ mode: to, ...(to === null && { modePid: null }) });
  it.each<[string, Arrange, boolean]>([
    ['manual', mode('default'), true],
    ['accept edits', mode('acceptEdits'), true],
    ['auto', mode('auto'), true],
    ['bypass', mode('bypassPermissions'), false],
    [
      'bypass where messages are accepted',
      () => {
        l.settings(ACCEPT);
        mode('bypassPermissions')();
      },
      true,
    ],
    ['plan', mode('plan'), false],
    ['dontAsk', mode('dontAsk'), false],
    ['one this plugin does not know', mode('yolo'), false],
    ['not known since it was resumed', mode(null), false],
  ])('%s', async (_mode, arrange, goes) => {
    expect(await answer(QUESTION, arrange)).toEqual(goes ? FORWARDED : ENDS);
    l.pushed.length = 0;
    const task = { ...TASK, messageId: NEXT };
    expect(await answer(task, arrange)).toEqual(goes ? FORWARDED : KEEPS);
  });

  it('changed since the offer: the next pointer waits, and goes when the mode is asked again', async () => {
    expect(await forwardRelay(TASK, l.deps())).toEqual(FORWARDED);
    expect(claimForward(l.dataDir, NAME)).toBe(true);
    const next = { ...TASK, messageId: NEXT };
    l.writeFacts({ mode: 'plan' });
    for (let i = 0; i < 2; i += 1) expect(await forwardRelay(next, l.deps())).toEqual(KEEPS);
    l.writeFacts({ mode: 'auto' });
    expect(await forwardRelay(next, l.deps())).toEqual(FORWARDED);
    expect(l.pushed).toHaveLength(2);
  });
});

describe.skipIf(!win32)(
  'which answer a task gets; a question always gets the one that ends it',
  () => {
    it.each<[string, Arrange]>([
      ['the pin is off', () => l.pin('off')],
      ['the pin cannot be read', () => l.pin('work')],
      ['the session is in another project', elsewhere],
      [
        'the session is in another project, and has no facts',
        () => {
          elsewhere();
          l.dropFacts();
        },
      ],
      ['the session is in the home folder', () => l.writeRecord({ projectDir: l.home })],
      [
        "the session's folder is gone",
        () => l.writeRecord({ projectDir: join(l.repo, 'gone', 'since') }),
      ],
      [
        'the pin is off and its record is stale',
        () => {
          l.pin('off');
          l.writeRecord({ updatedAt: stale() });
        },
      ],
      [
        'the pin is off and it has no facts',
        () => {
          l.dropFacts();
          l.pin('off');
        },
      ],
    ])('ends it: %s', async (_why, arrange) => {
      expect(await answer(TASK, arrange)).toEqual(ENDS);
      expect(await answer(QUESTION, arrange)).toEqual(ENDS);
    });

    it.each<[string, Arrange]>([
      ['no record', () => l.dropRecord()],
      ['a stale record', () => l.writeRecord({ updatedAt: stale() })],
      ['its relay is off', () => l.writeRecord({ relay: false })],
      ['an address that is none', () => l.writeRecord({ uds: 'uds:/tmp/x' })],
      ["the window's own address", () => ({ ownUds: ADDRESS })],
      ['no facts', () => l.dropFacts()],
      ['facts of another process', () => l.writeFacts({ claudePid: process.ppid })],
      ['an ended conversation', () => l.writeFacts({ endedAt: new Date().toISOString() })],
      [
        'a process that is gone',
        () => {
          const { pid } = spawnSync(process.execPath, ['-e', '']);
          l.writeRecord({ claudePid: pid });
          l.writeFacts({ claudePid: pid, modePid: pid });
        },
      ],
      [
        'a guard record that cannot be written',
        () => void mkdirSync(join(l.dataDir, NAME), { recursive: true }),
      ],
      [
        'a push that fails',
        () => ({ push: async () => Promise.reject(new Error('transport closed')) }),
      ],
    ])('keeps it: %s', async (_why, arrange) => {
      expect(await answer(TASK, arrange)).toEqual(KEEPS);
      expect(await answer(QUESTION, arrange)).toEqual(ENDS);
    });

    it('the log names the check, for both answers', async () => {
      await answer(TASK, () => l.pin('off'));
      l.pin('follow');
      await answer(QUESTION, () => l.pin('off'));
      const ids = { thread: 'thr-12', message: ID, session: SESSION };
      expect(l.logged.map(([fields]) => fields)).toEqual(
        ['pin', 'pin'].map((check) => ({ ...ids, check })),
      );
    });

    // A window that can never forward would keep the messages of a task waiting for ever.
    it.each<[string, Change, string]>([
      ['another system', { platform: 'linux' }, 'relay is off on linux'],
      ['an old guard', { guardVersion: '0.9.0' }, 'the guard is older than 0.10.0 or not running'],
      ['no guard', { guardVersion: null }, 'the guard is older than 0.10.0 or not running'],
    ])('ends it, with its own reason: %s', async (_why, change, reason) => {
      for (const relay of [TASK, QUESTION]) {
        expect(await answer(relay, () => change)).toEqual({ forwarded: false, reason });
      }
    });

    it('ends it, with its own reason: a session that is not the mesh window', async () => {
      const window = { ...l.deps().window, state: 'marked' as const };
      const reason = 'not the mesh window';
      expect(await answer(TASK, () => ({ window }))).toEqual({ forwarded: false, reason });
    });
  },
);

describe.skipIf(!win32)('the pin at answer', () => {
  const answerPin = () => l.pin('answer');

  it("a question's pointer goes as before, through the guard too", async () => {
    expect(await answer(QUESTION, answerPin)).toEqual(FORWARDED);
    expect(sendPointer(l.dataDir, { pin: () => 'answer' }).kind).toBe('pass');
  });

  it("a task's is refused, and that ends it, whatever else holds", async () => {
    expect(await answer(TASK, answerPin)).toEqual(ENDS);
    l.dropRecord();
    expect(await answer(TASK, answerPin)).toEqual(ENDS);
  });

  it("set while a task's pointer waits for the send: the guard refuses it, and so does a resend", async () => {
    expect(await forwardRelay(TASK, l.deps())).toEqual(FORWARDED);
    expect(JSON.parse(readFileSync(join(l.dataDir, NAME), 'utf8'))).toMatchObject({ task: true });
    answerPin();
    expect(sendPointer(l.dataDir, { pin: () => 'answer' })).toMatchObject({ code: 'send.pinned' });
    expect(await forwardRelay(TASK, l.deps())).toEqual(ENDS);
  });
});

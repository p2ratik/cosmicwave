// What the tool refuses from the laptop alone, and what of the laptop never leaves it.
import { mkdirSync, readdirSync } from 'node:fs';
import { join, parse } from 'node:path';
import { inspect } from 'node:util';
import { LEGACY_HOME_DIR } from '@cosmicwave/common/mesh-home';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { win32 } from '../guard/paths.fixture';
import { claimForward } from '../relay/forward-record';
import { NAME } from '../relay/hand-over.fixture';
import { type Laptop, laptop, SESSION } from '../relay/hand-over-relay.fixture';
import { NO_WINDOW } from '../window/context';
import { INSTEAD } from '../work/list';
import { checkout } from '../work/project.fixture';
import * as store from '../work/store';
import { ASK, handOverWindow, passed, RELAY, silent, THREAD, UNDO } from './hand-over.fixture';

vi.mock('../work/store', async (importOriginal) => {
  const real = await importOriginal<typeof import('../work/store')>();
  return { ...real, readNote: vi.fn(real.readNote) };
});

let l: Laptop;
beforeEach(() => {
  vi.mocked(store.readNote).mockClear();
  l = laptop();
  l.writeRecord();
  l.writeFacts();
  l.writeNote();
});
afterEach(() => l.remove());

const notesOpened = () => vi.mocked(store.readNote).mock.calls.length;

describe('what the window does instead', () => {
  it('sends an agent to the thread of a session that holds the topic, answers a human, and nobody twice', () => {
    expect(INSTEAD).toContain('to ask again with parent_thread_id: <that thread>');
    expect(INSTEAD).toContain('A human cannot set a parent: answer yourself if you can');
    expect(INSTEAD).toContain('name that thread as the place to reply');
    expect(INSTEAD).toContain('already tried that thread or that session said it is not its work');
    expect(INSTEAD).toContain('ask your human and tell the asker once, with status "info"');
    expect(INSTEAD.length).toBeLessThan(600);
  });
});

// The same message goes to another address: nothing of the first try may stand in its way.
it.skipIf(!win32)('after a push that failed, the pointer to the next session goes', async () => {
  const next = 's-bbbbbbbbbbbb';
  const uds = `uds:\\\\.\\pipe\\LOCAL\\cc-msg-${'c'.repeat(32)}`;
  const w = handOverWindow(l, { [ASK]: passed() });
  w.set({ push: async () => Promise.reject(new Error('closed')) });
  expect(await w.give()).toContain('could not be sent');
  l.dropRecord();
  l.writeRecord({ hubSessionId: next, uds });
  const second = handOverWindow(l, { [ASK]: passed({ relay: { ...RELAY, forSession: next } }) });
  expect(await second.give(next)).toContain(`Handed over: ${THREAD} goes to ${next}`);
  expect(l.pushed.map((e) => e.meta?.forward_to)).toEqual([uds]);
  expect(second.methods()).toEqual([ASK]);
});

describe('hand_over is refused before the hub is asked', () => {
  const window = (change: object) => ({ window: { ...l.deps().window, ...change } });
  it.each<[string, () => object, string]>([
    ['in a private session', () => ({ window: NO_WINDOW }), 'Only your mesh window'],
    [
      'in a window that does not verify',
      () => window({ state: 'marked' }),
      'Only your mesh window',
    ],
    [
      'on another system',
      () => ({ platform: 'linux' }),
      'Handing over runs on Windows only for now',
    ],
    ['behind an old guard', () => ({ guardVersion: '0.9.0' }), 'guard is older than 0.10.0'],
    ['with no guard', () => ({ guardVersion: null }), 'has not run'],
  ])('%s', async (_what, change, words) => {
    // The window's folder is no project either: what cannot be changed here is said first.
    const w = handOverWindow(l, { [ASK]: passed() });
    w.set({ platform: 'win32', ...change() });
    for (const said of [await w.ask(), await w.give()]) {
      expect(said).toContain(words);
      // The window alone talks to the asker.
      expect(said.includes(INSTEAD)).toBe(!words.startsWith('Only your mesh window'));
    }
    expect(w.calls).toEqual([]);
    expect(notesOpened()).toBe(0);
  });

  it.skipIf(!win32).each<[string, () => unknown, string]>([
    ['pinned off', () => l.pin('off'), 'turned off on this laptop'],
    ['a pin that cannot be read', () => l.pin('work'), 'turned off on this laptop'],
    [
      'the home folder',
      () => window({ folder: l.home }),
      "Start the window inside a checkout, or in the folder that holds your team's repositories",
    ],
    ["the drive's root", () => window({ folder: parse(l.home).root }), 'is too wide'],
    [
      'a mesh folder with its old name',
      () => mkdirSync(join(l.home, LEGACY_HOME_DIR)),
      'still has its old name',
    ],
  ])('%s', async (_what, arrange, words) => {
    if (words.includes('old name')) l.dropMeshHome();
    const change = arrange();
    const w = handOverWindow(l, { [ASK]: passed() });
    if (change && typeof change === 'object') w.set(change);
    for (const said of [await w.ask(), await w.give()]) {
      expect(said).toContain(words);
      expect(said).toContain(INSTEAD);
    }
    expect(w.calls).toEqual([]);
    expect(notesOpened()).toBe(0);
  });

  it.each([
    { thread_id: 'the note says: MARK' },
    { thread_id: 'thr-12 MARK' },
    { thread_id: THREAD, session: 'MARK' },
    {},
  ])('arguments that are no ids: %o', async (args) => {
    const w = handOverWindow(l);
    expect(inspect(await w.call(args))).toContain('Invalid arguments for hand_over');
    expect(w.calls).toEqual([]);
  });
});

describe.skipIf(!win32)('what the laptop knows stays there', () => {
  it('the hub gets no note, folder, branch or mode, and neither do the log and the timeline', async () => {
    const work = join(l.base, 'work');
    const folder = checkout(work, 'MARKfolder');
    const marks = { folder, branch: 'MARKbranch' };
    l.writeRecord({ projectDir: folder });
    l.writeFacts({ ...marks, mode: 'acceptEdits' });
    l.writeNote({ now: 'MARKnow', canAnswer: 'MARKcan', branch: 'MARKbranch' }, folder);
    const answers: Record<string, unknown> = {};
    const w = handOverWindow(l, answers);
    const window = { ...l.deps().window, folder: work };
    w.set({ window });
    l.pin('answer');
    const shown = await w.ask();
    expect(shown).toContain('MARKnow');
    expect(shown).toContain('│ folder: MARKfolder\n│ branch: MARKbranch');
    const asked = [...w.calls];

    const second = handOverWindow(l, { [ASK]: passed(), [UNDO]: silent });
    second.set({ window });
    await second.give();
    second.set({ push: async () => Promise.reject(new Error('closed')) });
    claimForward(l.dataDir, NAME);
    for (const f of readdirSync(l.dataDir).filter((n) => n.startsWith('hand-'))) l.dropData(f);
    await second.give();
    l.writeFacts({ ...marks, mode: 'MARKmode' });
    await second.give();

    const calls = [...asked, ...second.calls];
    expect(calls.map((c) => c.params)).toEqual([
      { threadId: THREAD, atMost: 'answer' },
      { threadId: THREAD, atMost: 'answer', sessionId: SESSION },
      { threadId: THREAD, atMost: 'answer', sessionId: SESSION },
      { threadId: THREAD },
    ]);
    const events = [...w.deps.recorder.take(100), ...second.deps.recorder.take(100)];
    expect(events.filter((e) => e.kind === 'tool')).toEqual(
      ['ok', 'ok', 'refused', 'refused'].map((outcome) => ({
        ...{ kind: 'tool', source: 'plugin', session: SESSION, tool: 'hand_over' },
        ...{ outcome, ms: expect.any(Number), thread: THREAD },
        ...{ id: expect.any(String), at: expect.any(String) },
      })),
    );
    expect(l.logged.length).toBeGreaterThan(0);
    const left = inspect([calls, events, l.logged, l.pushed], { depth: null });
    expect(left).not.toMatch(/MARK|acceptEdits/);
  });
});

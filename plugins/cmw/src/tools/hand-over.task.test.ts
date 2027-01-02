// The window hands a teammate's task over: what the tool says of it, and what the hub hears.
import { inspect } from 'node:util';
import { MeshError } from '@cosmicwave/common';
import type { SessionRelay } from '@cosmicwave/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { win32 } from '../guard/paths.fixture';
import { type Laptop, laptop, SESSION } from '../relay/hand-over-relay.fixture';
import * as store from '../work/store';
import { handOverTools } from './hand-over';
import { ASK, handOverWindow, passed, RELAY, THREAD, UNDO } from './hand-over.fixture';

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

const DO_IT = 'Do the task yourself as usual, or ask your human.';
const OF_A_QUESTION = /question|answers in the thread|thread_search|asker/;
const relay: SessionRelay = { ...RELAY, handOver: { returnMinutes: 30, task: true } };
const MAY = { passed: null, kind: 'task' };
const given = (change: object = {}) => ({ ...passed({ relay, ...change }), kind: 'task' });
const notesOpened = () => vi.mocked(store.readNote).mock.calls.length;

// The relay runs on Windows only, and so does the tool.
describe.skipIf(!win32)('hand_over for a task', () => {
  it('lists the sessions with the advice for a task', async () => {
    const list = await handOverWindow(l, { [ASK]: MAY }).ask();
    expect(list).toContain(`${SESSION} · open`);
    expect(list).toContain('Pick one only if its note shows that it works on the code');
    expect(list).toContain(DO_IT);
    expect(list).not.toMatch(OF_A_QUESTION);
  });

  it('with nobody to hand it to: do it yourself', async () => {
    l.dropFacts();
    const words = await handOverWindow(l, { [ASK]: MAY }).ask();
    expect(words).toContain('so there is nobody to hand this to.');
    expect(words).toContain(DO_IT);
    expect(words).not.toMatch(OF_A_QUESTION);
  });

  it('handed over: that session does it, and the window does not begin it', async () => {
    const words = await handOverWindow(l, { [ASK]: given() }).give();
    expect(words).toMatch(new RegExp(`^Handed over: ${THREAD} goes to ${SESSION}`));
    expect(words).toContain('forward it at once, exactly as it says');
    expect(words).toContain(
      "That session does the task in the thread, so post nothing there and don't begin the task. If it has not taken the task on in 30 minutes, the task comes back to you.",
    );
    expect(words).not.toMatch(OF_A_QUESTION);
    expect(l.pushed).toHaveLength(1);
  });

  it('a pointer that cannot go: the next session that works on that code, else do it yourself', async () => {
    const w = handOverWindow(l, { [ASK]: given() });
    w.set({ push: async () => Promise.reject(new Error('closed')) });
    const words = await w.give();
    expect(words).toContain('Nothing was handed over');
    expect(words).toContain(
      `The task is back with you. Without asking your human, call hand_over again with the thread_id alone, for a new list, and pick the next session whose note shows that it works on that code. If none is left that fits, or hand_over refuses: ${DO_IT}`,
    );
    expect(words).not.toMatch(OF_A_QUESTION);
    expect(w.methods()).toEqual([ASK, UNDO]);
  });

  it('a mode changed while the hub answered: the offer is taken back, and the hub hears ids only', async () => {
    const w = handOverWindow(l, { [ASK]: given() });
    w.whileAsked(() => l.writeFacts({ mode: 'plan', branch: 'MARKbranch' }));
    expect(await w.give()).toContain('The task is back with you.');
    expect(l.pushed).toEqual([]);
    expect(w.calls.map((c) => c.params)).toEqual([
      { threadId: THREAD, sessionId: SESSION },
      { threadId: THREAD },
    ]);
    expect(inspect([w.calls, l.logged], { depth: null })).not.toMatch(/MARK|plan|login form/);
  });

  it('a session that is not on the list: a new list, else do it yourself', async () => {
    const w = handOverWindow(l, { [ASK]: MAY });
    await w.ask();
    const words = await w.give('s-bbbbbbbbbbbb');
    expect(words).toContain(
      `First call hand_over with the thread_id alone, for a new list. Only when the session is not there either: ${DO_IT}`,
    );
    expect(words).not.toMatch(OF_A_QUESTION);
    expect(w.methods()).toEqual([ASK]);
    // What the laptop refuses before the hub is asked again knows it too, and only of this thread.
    l.pin('off');
    expect(await w.ask()).toContain(DO_IT);
    const { content } = await w.call({ thread_id: 'thr-13' });
    expect(content[0]?.text).toMatch(OF_A_QUESTION);
  });

  it('one that has ended already: do it yourself if it still waits', async () => {
    const words = await handOverWindow(l, { [ASK]: given({ open: false }) }).give();
    expect(words).toContain('has already ended, so this call sent no pointer');
    expect(words).toContain('if the task still waits for you, do it yourself as usual');
    expect(words).not.toMatch(OF_A_QUESTION);
  });

  it('pinned while the hub answered: no list, and do it yourself', async () => {
    const w = handOverWindow(l, { [ASK]: MAY });
    w.whileAsked(() => l.pin('off'));
    const words = await w.ask();
    expect(words).toContain('turned off on this laptop');
    expect(words).toContain(DO_IT);
    expect(words).not.toMatch(OF_A_QUESTION);
    expect(notesOpened()).toBe(0);
  });

  // What the hub says of a thread that is no question, when the laptop or the team allows no task.
  it('with the pin at answer the hub refuses it, and nothing is listed', async () => {
    l.pin('answer');
    const why = 'Only a question from a teammate can be handed over, and this thread is not one.';
    const w = handOverWindow(l, { [ASK]: new MeshError('forbidden', why) });
    expect(await w.ask()).toBe(`forbidden: ${why}`);
    expect(await w.give()).toBe(`forbidden: ${why}`);
    expect(w.calls.map((c) => c.params)).toEqual([
      { threadId: THREAD, atMost: 'answer' },
      { threadId: THREAD, atMost: 'answer', sessionId: SESSION },
    ]);
    expect([notesOpened(), l.pushed]).toEqual([0, []]);
  });
});

it('the description: a task only when the hub allows it, and else the window does it', () => {
  const [{ description = '' } = {}] = handOverTools;
  expect(description).toContain("or a teammate's task when the hub allows it");
  expect(description).toContain('A task that is not handed over you do yourself as usual.');
});

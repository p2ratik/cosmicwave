// The tool in a window that was started in the folder of several repositories.
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { link, win32 } from '../guard/paths.fixture';
import { type Laptop, laptop, SESSION } from '../relay/hand-over-relay.fixture';
import { checkout } from '../work/project.fixture';
import { CONVERSATION } from '../work/records.fixture';
import * as store from '../work/store';
import { ASK, handOverWindow, passed, THREAD, UNDO } from './hand-over.fixture';

vi.mock('../work/store', async (importOriginal) => {
  const real = await importOriginal<typeof import('../work/store')>();
  return { ...real, readNote: vi.fn(real.readNote) };
});

const API_CONVERSATION = CONVERSATION.replace('0b', '0a');
let l: Laptop;
let work: string;
let web: string;
let api: string;

beforeEach(() => {
  l = laptop();
  work = join(l.base, 'work');
  web = checkout(work, 'web');
  api = checkout(work, 'api');
  l.writeRecord({ projectDir: web });
  l.writeFacts({ folder: web });
  l.writeNote({ now: 'The login form.' }, web);
  vi.mocked(store.readNote).mockClear();
});
afterEach(() => l.remove());

function windowIn(folder: string, answers: Record<string, unknown> = {}) {
  const w = handOverWindow(l, answers);
  w.set({ window: { ...l.deps().window, folder } });
  return w;
}

/** A session that ended: two of them can't run in this one process. */
function closed(folder: string, conversation: string, now: string) {
  l.writeFacts({ folder, conversation, endedAt: new Date().toISOString() });
  l.writeNote({ conversation, now }, folder);
}

// The relay runs on Windows only, and so does the tool.
describe.skipIf(!win32)('hand_over in a folder of several repositories', () => {
  it('lists the sessions of each, and hands over to one', async () => {
    closed(api, API_CONVERSATION, 'The rate limits.');
    const list = await windowIn(work).ask();
    expect(list).toContain(`${SESSION} · open`);
    expect(list).toContain('│ now: The login form.');
    expect(list).toContain('│ now: The rate limits.');
    expect(await windowIn(work, { [ASK]: passed() }).give()).toContain('Handed over');
    expect(l.pushed).toHaveLength(1);
  });

  it('opens the notes of the listed sessions and no other', async () => {
    const beside = checkout(l.base, 'work2');
    closed(beside, API_CONVERSATION, 'MARKother');
    expect(await windowIn(work).ask()).not.toContain('MARKother');
    const opened = vi.mocked(store.readNote).mock.calls.map(([, ...of]) => of);
    expect(opened).toEqual([[l.keyOf(web), CONVERSATION]]);
  });

  it('with no session in or below the folder, says so and not that it is no project', async () => {
    l.dropFacts();
    const words = await windowIn(work).ask();
    expect(words).toContain("no other session of your human in or below this window's folder");
    expect(words).not.toContain('Start the window');
  });

  it('a window in one of them has no session of the other', async () => {
    const w = windowIn(api, { [ASK]: passed() });
    expect(await w.give()).toContain('is not among the sessions that can be asked now');
    expect(w.calls).toEqual([]);
  });

  it('a link that leads elsewhere by the time the pointer goes stops it', async () => {
    const at = join(work, 'link');
    link(web, at);
    l.writeRecord({ projectDir: at, hubSessionId: SESSION });
    l.writeFacts({ folder: at });
    const w = windowIn(work, { [ASK]: passed() });
    w.whileAsked(() => {
      rmSync(at, { recursive: true, force: true });
      link(checkout(l.base, 'outside'), at);
      l.writeFacts({ folder: at });
    });
    expect(await w.give()).toContain('Nothing was handed over');
    expect(l.pushed).toEqual([]);
    expect(w.calls.at(-1)).toMatchObject({ method: UNDO, params: { threadId: THREAD } });
  });
});

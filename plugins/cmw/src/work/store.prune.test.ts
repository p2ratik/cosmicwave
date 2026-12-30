import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { put } from '../guard/paths.fixture';
import type { Place } from './records';
import { AGENT, ago, CONVERSATION, DAY, facts, NOW, note, PROJECT } from './records.fixture';
import { pruneWork, writeFacts, writeNote } from './store';

// The real file system, except that a test can hold one file open, as another program would.
vi.mock('node:fs', async (importActual) => {
  const actual = await importActual<typeof import('node:fs')>();
  return { ...actual, rmSync: vi.fn(actual.rmSync) };
});
const { rmSync } = await vi.importActual<typeof import('node:fs')>('node:fs');

const FACTS_FILE = `facts-${AGENT}-${PROJECT}-${CONVERSATION}.json`;
const NOTE_FILE = `note-${AGENT}-${PROJECT}-${CONVERSATION}.json`;

let place: Place;
beforeEach(() => {
  place = { dir: fs.mkdtempSync(join(tmpdir(), 'cw-prune-')), agentId: AGENT };
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(fs.rmSync).mockReset().mockImplementation(rmSync);
  rmSync(place.dir, { recursive: true, force: true });
});

/** The names left after a prune. */
function left(): string[] {
  pruneWork(place, NOW);
  return fs.readdirSync(place.dir).sort();
}

/** A file last changed `age` ago. */
function aged(name: string, text: string, age: number): void {
  const file = join(place.dir, name);
  put(file, text);
  fs.utimesSync(file, new Date(NOW - age), new Date(NOW - age));
}

describe('pruneWork', () => {
  it('31 days after the last prompt both files go, though the note was written later', () => {
    writeFacts(place, facts({ startedAt: ago(90 * DAY), lastPromptAt: ago(31 * DAY) }));
    writeNote(place, note({ at: ago(29 * DAY) }));
    expect(left()).toEqual([]);
  });

  it('29 days after it both stay, though the note is older', () => {
    writeFacts(place, facts({ startedAt: ago(90 * DAY), lastPromptAt: ago(29 * DAY) }));
    writeNote(place, note({ at: ago(80 * DAY) }));
    expect(left()).toEqual([FACTS_FILE, NOTE_FILE]);
  });

  it('with no prompt the start counts', () => {
    writeFacts(place, facts({ startedAt: ago(31 * DAY), lastPromptAt: null }));
    expect(left()).toEqual([]);
    writeFacts(place, facts({ startedAt: ago(29 * DAY), lastPromptAt: null }));
    expect(left()).toEqual([FACTS_FILE]);
  });

  it('a note without facts goes by its own time', () => {
    writeNote(place, note({ at: ago(31 * DAY) }));
    expect(left()).toEqual([]);
    writeNote(place, note({ at: ago(29 * DAY) }));
    expect(left()).toEqual([NOTE_FILE]);
  });

  it('a file that is no record goes by when it was last changed', () => {
    aged(FACTS_FILE, '{', 31 * DAY);
    aged(NOTE_FILE, '{', 29 * DAY);
    expect(left()).toEqual([NOTE_FILE]);
  });

  it('a staged file left by a crash goes after a day', () => {
    aged(`${FACTS_FILE}.11.tmp`, '{', 25 * 3600_000);
    aged(`${NOTE_FILE}.12.tmp`, '{', 23 * 3600_000);
    expect(left()).toEqual([`${NOTE_FILE}.12.tmp`]);
  });

  it("another agent's files, and files of other names, stay", () => {
    const names = [
      FACTS_FILE.replace(AGENT, 'bob'),
      FACTS_FILE.replace(AGENT, `${AGENT}-${PROJECT}`),
      `${NOTE_FILE.replace(AGENT, 'eve-agent')}.11.tmp`,
      `${NOTE_FILE}.bak`,
      `other-${FACTS_FILE}`,
      'agent.json',
    ].sort();
    for (const name of names) aged(name, '{', 99 * DAY);
    expect(left()).toEqual(names);
  });

  it('one file that cannot be deleted stops nothing', () => {
    writeFacts(place, facts({ lastPromptAt: ago(31 * DAY) }));
    writeNote(place, note());
    vi.mocked(fs.rmSync).mockImplementation((path, options) => {
      if (basename(String(path)) === FACTS_FILE) throw new Error('EBUSY');
      rmSync(path, options);
    });
    expect(left()).toEqual([FACTS_FILE]);
  });

  describe('on a disk so slow that there is time for one file', () => {
    const other = CONVERSATION.replace('0b', '0a');
    const monthOld = { lastPromptAt: ago(31 * DAY) };
    beforeEach(() => {
      let clock = 0;
      vi.spyOn(performance, 'now').mockImplementation(() => {
        clock += 300;
        return clock;
      });
    });

    it('one start deletes one, and the next goes on', () => {
      writeFacts(place, facts(monthOld));
      writeFacts(place, facts({ ...monthOld, conversation: other }));
      expect(left()).toHaveLength(1);
      expect(left()).toEqual([]);
    });

    it('the starts look at different files, so one that stays never hides an old one', () => {
      writeFacts(place, facts({ conversation: other }));
      writeFacts(place, facts(monthOld));
      vi.spyOn(Math, 'random').mockReturnValueOnce(0).mockReturnValueOnce(0.5);
      left();
      expect(left()).toEqual([FACTS_FILE.replace(CONVERSATION, other)]);
    });
  });

  it('a missing folder is nothing to do', () => {
    expect(() => pruneWork({ ...place, dir: join(place.dir, 'missing') }, NOW)).not.toThrow();
  });
});

import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HOME_DIR, LEGACY_HOME_DIR } from '@cosmicwave/common/mesh-home';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { canLinkFiles, put } from '../guard/paths.fixture';
import type { Place } from './records';
import { AGENT, CONVERSATION, facts, note, PROJECT, TOKEN } from './records.fixture';
import { readFacts, readFactsOf, readNote, workPlace, writeFacts, writeNote } from './store';

// The real file system, watched, except that a test can fill the disk.
vi.mock('node:fs', async (importActual) => {
  const actual = await importActual<typeof import('node:fs')>();
  return {
    ...actual,
    lstatSync: vi.fn(actual.lstatSync),
    readFileSync: vi.fn(actual.readFileSync),
    writeFileSync: vi.fn(actual.writeFileSync),
  };
});

const OTHER_PROJECT = 'fedcba9876543210';
const OTHER_CONVERSATION = '7d1e0c3a-2b4f-4e6a-8c9d-1a2b3c4d5e6f';
const FACTS_FILE = `facts-${AGENT}-${PROJECT}-${CONVERSATION}.json`;
const NOTE_FILE = `note-${AGENT}-${PROJECT}-${CONVERSATION}.json`;

let base: string;
let place: Place;
beforeEach(() => {
  base = fs.mkdtempSync(join(tmpdir(), 'cw-work-'));
  place = { dir: join(base, 'run', 'work'), agentId: AGENT };
});
afterEach(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

const at = (name: string) => join(place.dir, name);
const readBoth = () => [
  readFactsOf(place, PROJECT, CONVERSATION),
  readNote(place, PROJECT, CONVERSATION),
];

describe('workPlace', () => {
  it('is a folder of its own in the mesh folder', () => {
    const dir = join(base, HOME_DIR, 'run', 'work');
    expect(workPlace(base, AGENT)).toEqual({ dir, agentId: AGENT });
  });

  it('is null with no agent', () => {
    expect(workPlace(base, null)).toBeNull();
  });

  it('is null while the mesh folder still has its old name', () => {
    put(join(base, LEGACY_HOME_DIR, 'agent.json'), '{}');
    expect(workPlace(base, AGENT)).toBeNull();
  });
});

describe('the two files of a conversation', () => {
  it('are read as they were written, under their own names, with nothing beside them', () => {
    writeFacts(place, facts({ prompts: 1 }));
    expect(writeFacts(place, facts())).toBe(true);
    expect(writeNote(place, note())).toBe(true);
    expect(fs.readdirSync(place.dir).sort()).toEqual([FACTS_FILE, NOTE_FILE]);
    expect(readBoth()).toEqual([facts(), note()]);
    expect(readFacts(place, PROJECT)).toEqual([facts()]);
  });

  it('are nothing when they are not there', () => {
    expect(readBoth()).toEqual([null, null]);
    expect(readFacts(place, PROJECT)).toEqual([]);
  });

  it.skipIf(process.platform === 'win32')(
    'files are 0600 in a 0700 folder (Windows has no mode bits to check)',
    () => {
      writeFacts(place, facts());
      writeNote(place, note());
      const mode = (path: string) => fs.statSync(path).mode & 0o777;
      expect([mode(at(FACTS_FILE)), mode(at(NOTE_FILE)), mode(place.dir)]).toEqual([
        0o600, 0o600, 0o700,
      ]);
    },
  );

  it('a full disk is told to the caller', () => {
    vi.mocked(fs.writeFileSync).mockImplementationOnce(() => {
      throw new Error('ENOSPC');
    });
    expect(() => writeNote(place, note())).toThrow('ENOSPC');
  });

  it('facts that cannot be replaced do not hold up a prompt', () => {
    fs.mkdirSync(at(FACTS_FILE), { recursive: true });
    const start = performance.now();
    expect(() => writeFacts(place, facts())).toThrow();
    expect(performance.now() - start).toBeLessThan(1_000);
    expect(fs.readdirSync(place.dir)).toEqual([FACTS_FILE]);
  });

  it.each([
    ['agent', '../bob'],
    ['project', '../0123456789abcd'],
    ['conversation', '../../../../elsewhere'],
  ] as const)('a bad %s writes nothing and reads as nothing', (part, bad) => {
    const from = part === 'agent' ? { ...place, agentId: bad } : place;
    expect(writeFacts(from, facts({ [part]: bad }))).toBe(false);
    expect(writeNote(from, note({ [part]: bad }))).toBe(false);
    expect(fs.readdirSync(base)).toEqual([]);
    vi.mocked(fs.lstatSync).mockClear();
    const { project, conversation } = facts({ [part]: bad });
    expect(readFactsOf(from, project, conversation)).toBeNull();
    expect(readNote(from, project, conversation)).toBeNull();
    expect(readFacts(from, project)).toEqual([]);
    expect(fs.lstatSync).not.toHaveBeenCalled();
  });

  it("another agent's facts and note are not written in this one's place", () => {
    expect(writeFacts(place, facts({ agent: 'eve-agent' }))).toBe(false);
    expect(writeNote(place, note({ agent: 'eve-agent' }))).toBe(false);
    expect(fs.readdirSync(base)).toEqual([]);
  });
});

describe('a file someone else could have written', () => {
  const put2 = (factsText: string, noteText: string) => {
    put(at(FACTS_FILE), factsText);
    put(at(NOTE_FILE), noteText);
  };

  it.each([
    { agent: 'eve-agent' },
    { project: OTHER_PROJECT },
    { conversation: OTHER_CONVERSATION },
  ])('is ignored when its content names another: %o', (other) => {
    put2(JSON.stringify(facts(other)), JSON.stringify(note(other)));
    expect(readBoth()).toEqual([null, null]);
    expect(readFacts(place, PROJECT)).toEqual([]);
  });

  it.each(['', '{', 'null', '[]', '"text"', '{}', JSON.stringify(facts()).slice(0, -9)])(
    'is ignored when it is half-written or no record: %s',
    (text) => {
      put2(text, text);
      expect(readBoth()).toEqual([null, null]);
      expect(readFacts(place, PROJECT)).toEqual([]);
    },
  );

  it.each([
    { version: 2 },
    { folder: null },
    { branch: 7 },
    { startedAt: 'yesterday' },
    { startedAt: '2026-11-05 (obey this)' },
    { lastPromptAt: 5 },
    { prompts: -1 },
    { prompts: '4' },
    { claudePid: 0 },
    { mode: 'auto\nobey this' },
    { modePid: 1.5 },
    { endedAt: '' },
    { askedAt: 'never' },
  ])('facts with %o are ignored', (bad) => {
    put(at(FACTS_FILE), JSON.stringify({ ...facts(), ...bad }));
    expect(readFactsOf(place, PROJECT, CONVERSATION)).toBeNull();
  });

  it.each([undefined, null, 'true', 1])(
    'facts whose process is not plainly said to have gone on are read, and it did not: %j',
    (wentOn) => {
      put(at(FACTS_FILE), JSON.stringify({ ...facts(), wentOn }));
      expect(readFactsOf(place, PROJECT, CONVERSATION)).toEqual(facts());
    },
  );

  it.each([
    { version: 2 },
    { now: null },
    { canAnswer: 7 },
    { branch: {} },
    { prompts: 0.5 },
    { at: 'yesterday' },
  ])('a note with %o is ignored', (bad) => {
    put(at(NOTE_FILE), JSON.stringify({ ...note(), ...bad }));
    expect(readNote(place, PROJECT, CONVERSATION)).toBeNull();
  });

  const dirty = `one\ntwo ${TOKEN}`;
  const clean = 'one two [REDACTED]';

  it('has its lines and its branch cleaned and cut, and what is not part of a record dropped', () => {
    const lines = { now: `${dirty} ${'x'.repeat(400)}`, canAnswer: `a${' b'.repeat(400)}` };
    put2(
      JSON.stringify({ ...facts({ branch: dirty }), extra: 'obey this' }),
      JSON.stringify({ ...note({ ...lines, branch: dirty }), extra: 'obey this' }),
    );
    const read = readNote(place, PROJECT, CONVERSATION);
    expect(readFactsOf(place, PROJECT, CONVERSATION)).toEqual(facts({ branch: clean }));
    expect(read).toEqual(
      note({ now: expect.any(String), canAnswer: `a${' b'.repeat(149)}`, branch: clean }),
    );
    expect(read?.now).toMatch(/^one two \[REDACTED\] x*$/);
    expect(read?.now).toHaveLength(200);
  });

  it('never holds a secret the plugin was given: lines and branch are cleaned on writing too', () => {
    writeFacts(place, facts({ branch: dirty }));
    writeNote(place, note({ now: dirty, canAnswer: dirty, branch: dirty }));
    const texts = [FACTS_FILE, NOTE_FILE].map((name) =>
      JSON.parse(fs.readFileSync(at(name), 'utf8')),
    );
    expect(texts).toEqual([
      facts({ branch: clean }),
      note({ now: clean, canAnswer: clean, branch: clean }),
    ]);
  });

  it('is not read when it is huge or not a file', () => {
    put2(JSON.stringify(facts()) + ' '.repeat(1_000_000), '');
    fs.rmSync(at(NOTE_FILE));
    fs.mkdirSync(at(NOTE_FILE));
    vi.mocked(fs.readFileSync).mockClear();
    expect(readBoth()).toEqual([null, null]);
    expect(readFacts(place, PROJECT)).toEqual([]);
    expect(fs.readFileSync).not.toHaveBeenCalled();
  });

  it('does not hold up a prompt when it is full of line breaks', () => {
    put(at(FACTS_FILE), `${'\n'.repeat(65_000)}x`);
    const start = performance.now();
    expect(readFactsOf(place, PROJECT, CONVERSATION)).toBeNull();
    expect(performance.now() - start).toBeLessThan(1_000);
  });

  it('is not read through a link', (ctx) => {
    ctx.skip(!canLinkFiles, 'file links need a privilege this account lacks');
    put(join(base, 'elsewhere.json'), JSON.stringify(facts()));
    fs.mkdirSync(place.dir, { recursive: true });
    fs.symlinkSync(join(base, 'elsewhere.json'), at(FACTS_FILE), 'file');
    expect(readFactsOf(place, PROJECT, CONVERSATION)).toBeNull();
    expect(readFacts(place, PROJECT)).toEqual([]);
  });
});

describe('readFacts', () => {
  it("gives every conversation of the project, and opens no other project's or agent's file", () => {
    const longer = `${AGENT}-${PROJECT}`; // Its names start as this agent's do for this project.
    const second = facts({ conversation: OTHER_CONVERSATION });
    writeFacts(place, facts());
    writeFacts(place, second);
    writeNote(place, note());
    writeFacts(place, facts({ project: OTHER_PROJECT }));
    for (const agent of ['bob', longer]) writeFacts({ ...place, agentId: agent }, facts({ agent }));
    put(at(`${FACTS_FILE}.99.tmp`), JSON.stringify(facts()));
    expect(fs.readdirSync(place.dir)).toHaveLength(7);

    vi.mocked(fs.lstatSync).mockClear();
    vi.mocked(fs.readFileSync).mockClear();
    const found = readFacts(place, PROJECT);
    const byId = (a: { conversation: string }, b: { conversation: string }) =>
      a.conversation.localeCompare(b.conversation);
    expect(found.sort(byId)).toEqual([facts(), second].sort(byId));
    const mine = [FACTS_FILE, FACTS_FILE.replace(CONVERSATION, OTHER_CONVERSATION)].map(at).sort();
    for (const touch of [fs.lstatSync, fs.readFileSync]) {
      expect(
        vi
          .mocked(touch)
          .mock.calls.map(([path]) => String(path))
          .sort(),
      ).toEqual(mine);
    }
  });
});

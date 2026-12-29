import { existsSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { inspect } from 'node:util';
import { MeshError } from '@cosmicwave/common';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fixture, put } from '../guard/paths.fixture';
import type { Place } from '../work/records';
import { AGENT, CONVERSATION, facts, PROJECT } from '../work/records.fixture';
import { readNote, writeFacts } from '../work/store';
import { fakeHub, text } from './fake-hub';
import { callTool } from './registry';

/** In both lines, so that finding it anywhere but in the note's file is a leak. */
const SAID = 'purple walrus tariff';
const args = { now: `Now: ${SAID}.`, can_answer: `Finished: ${SAID}.` };

let base: string;
let place: Place;
let deps: ReturnType<typeof fakeHub>['deps'];
let calls: ReturnType<typeof fakeHub>['calls'];
beforeEach(() => {
  ({ base } = fixture());
  place = { dir: join(base, 'work'), agentId: AGENT };
  ({ deps, calls } = fakeHub({}));
  deps.work = {
    ...{ place: () => place, project: () => PROJECT, conversation: () => CONVERSATION },
    branch: () => 'feature/x',
  };
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

const saved = () => readNote(place, PROJECT, CONVERSATION);

describe('work_note', () => {
  it('keeps both lines, with the branch of now and the prompt count of this conversation', async () => {
    writeFacts(place, facts({ branch: 'main', prompts: 7 }));
    const before = Date.now();
    const result = await callTool('work_note', args, deps);
    expect(result.isError).toBeUndefined();
    const note = saved();
    expect(note).toMatchObject({ now: args.now, canAnswer: args.can_answer });
    expect(note).toMatchObject({ branch: 'feature/x', prompts: 7 });
    expect(Date.parse(note?.at ?? '')).toBeGreaterThanOrEqual(before);
  });

  it('knows no prompts without facts, and no branch where none can be read', async () => {
    await callTool('work_note', args, deps);
    expect(saved()).toMatchObject({ branch: 'feature/x', prompts: 0 });
    writeFacts(place, facts({ branch: 'main' }));
    deps.work.branch = () => null;
    await callTool('work_note', args, deps);
    expect(saved()?.branch).toBeNull();
  });

  it('a second call replaces the first', async () => {
    await callTool('work_note', args, deps);
    await callTool('work_note', { now: 'Other work.', can_answer: 'Other answers.' }, deps);
    expect(saved()).toMatchObject({ now: 'Other work.', canAnswer: 'Other answers.' });
    expect(readdirSync(place.dir)).toHaveLength(1);
  });

  it('works with the hub down', async () => {
    const down = new MeshError('unavailable', 'no hub');
    deps.hub = {
      sessionId: null,
      call: () => Promise.reject(down),
      reportSeen: () => {
        throw down;
      },
    };
    expect((await callTool('work_note', args, deps)).isError).toBeUndefined();
    expect(saved()).not.toBeNull();
  });

  it('says where the note stays and whom it is for, and repeats nothing of it', async () => {
    const result = await callTool('work_note', args, deps);
    expect(text(result)).toContain("stays on this laptop, for your human's own mesh window");
    expect(inspect(result)).not.toContain(SAID);
  });

  const window = (state: 'verified' | 'marked') => () => {
    deps.window = { ...deps.window, state };
  };
  it.each<[string, () => void, string]>([
    ['in the mesh window', window('verified'), 'Your mesh window keeps no note.'],
    ['in a window that does not verify', window('marked'), 'Your mesh window keeps no note.'],
    [
      'before the conversation has an id',
      () => {
        deps.work.conversation = () => null;
      },
      "Call it again after your human's next message.",
    ],
    [
      'with no place for notes',
      () => {
        deps.work.place = () => null;
      },
      'mesh folder still has its old name',
    ],
    [
      'outside a project',
      () => {
        deps.work.project = () => null;
      },
      'is no project',
    ],
    [
      'when the store does not write',
      () => {
        deps.work.project = () => 'not a key';
      },
      'could not be kept',
    ],
  ])('refuses %s, and writes nothing', async (_, change, words) => {
    change();
    const result = await callTool('work_note', args, deps);
    expect(result.isError).toBe(true);
    expect(text(result)).toContain(words);
    expect(existsSync(place.dir)).toBe(false);
    expect(deps.recorder.take(10)).toMatchObject([{ tool: 'work_note', outcome: 'refused' }]);
  });

  it.each([
    ['now', { ...args, now: ' \u200b\n' }],
    ['can_answer', { ...args, can_answer: '\u0007 ' }],
  ])('refuses a %s that shows nothing', async (name, empty) => {
    const result = await callTool('work_note', empty, deps);
    expect(result.isError).toBe(true);
    expect(text(result)).toContain(`${name} has no words`);
    expect(existsSync(place.dir)).toBe(false);
  });
});

describe('what a work note says stays in its file', () => {
  /** Everything but the file that the call could have left it in. */
  const elsewhere = (result: unknown) =>
    inspect([result, calls, deps.recorder.take(100), deps.notices], { depth: null });

  it('no hub call is made', async () => {
    await callTool('work_note', args, deps);
    expect(saved()?.now).toContain(SAID);
    expect(calls).toEqual([]);
  });

  it("the timeline has the tool's name and nothing it was given", async () => {
    await callTool('work_note', args, deps);
    const events = deps.recorder.take(100);
    expect(events).toEqual([
      {
        ...{ kind: 'tool', source: 'plugin', session: 's-aaaaaaaaaaaa', tool: 'work_note' },
        ...{ outcome: 'ok', ms: expect.any(Number) },
        ...{ id: expect.any(String), at: expect.any(String) },
      },
    ]);
  });

  it('also when the arguments are refused', async () => {
    const long = { now: SAID.repeat(20), can_answer: SAID.repeat(20) };
    const result = await callTool('work_note', long, deps);
    expect(text(result)).toContain('Invalid arguments for work_note');
    expect(existsSync(place.dir)).toBe(false);
    expect(elsewhere(result)).not.toContain(SAID);
  });

  it('also when the disk refuses, which is never called saved', async () => {
    put(place.dir, 'a file where the folder should be');
    const result = await callTool('work_note', args, deps);
    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/^work_note failed: /);
    expect(elsewhere(result)).not.toContain(SAID);
  });
});

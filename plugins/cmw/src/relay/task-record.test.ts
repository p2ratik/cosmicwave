// The record of a task's pointer, and the guard that reads it.
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { PinLevel } from '../work/pin';
import { readForwards, writeForward } from './forward-record';
import { FIELDS, HEX, LIFE, NAME, sendPointer, writeHandOver } from './hand-over.fixture';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cmw-task-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const task = () =>
  writeForward(dir, HEX, FIELDS, Date.now() + LIFE, { returnMinutes: 30, task: true });
const question = () => writeHandOver(dir);
const kinds = () => readForwards(dir, HEX, Date.now()).map((r) => r.handOver);
const send = (pin: PinLevel | null) => {
  const { kind, ...said } = sendPointer(dir, { pin: () => pin });
  return 'code' in said ? said.code : kind;
};
/** The record as it is, with another word for what it is. */
const reword = (word: unknown) => {
  const record = JSON.parse(readFileSync(join(dir, NAME), 'utf8'));
  writeFileSync(join(dir, NAME), JSON.stringify({ ...record, task: word }));
};

it("a task's is read back as a task's, and one without the word as a question's", () => {
  task();
  expect(kinds()).toEqual(['task']);
  question();
  expect(readFileSync(join(dir, NAME), 'utf8')).not.toContain('task');
  expect(kinds()).toEqual(['question']);
  writeForward(dir, HEX, FIELDS, Date.now() + LIFE);
  expect(kinds().sort()).toEqual(['question', undefined]);
});

it.each([false, null, 'true', 'task', 1, {}])('one that says task: %j is no record', (word) => {
  task();
  reword(word);
  expect(kinds()).toEqual([]);
  expect(send(null)).toBe('send.no_record');
});

it.each(['off', 'answer'] as const)(
  "the pin at %s stops a task's pointer that waits, and does not use it up",
  (pin) => {
    task();
    expect(send(pin)).toBe('send.pinned');
    expect(readdirSync(dir)).toEqual([NAME]);
    expect(send(null)).toBe('pass');
  },
);

it("a question's goes at answer, and not at off", () => {
  question();
  expect(send('off')).toBe('send.pinned');
  expect(send('answer')).toBe('pass');
});

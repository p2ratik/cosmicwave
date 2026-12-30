import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { acceptsMessages } from './inbound';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cw-inbound-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const settings = (text: string) => writeFileSync(join(dir, 'settings.json'), text);

it('true only when the settings say accept, and the file is only read', () => {
  const text = '{ "env": { "X": "1" },\n  "crossSessionInbound": "accept" }\n';
  settings(text);
  expect(acceptsMessages(dir)).toBe(true);
  expect(readFileSync(join(dir, 'settings.json'), 'utf8')).toBe(text);
});

it.each([
  ['hold', '{"crossSessionInbound":"hold"}'],
  ['refuse', '{"crossSessionInbound":"refuse"}'],
  ['another spelling', '{"crossSessionInbound":"Accept"}'],
  ['a list', '{"crossSessionInbound":["accept"]}'],
  ['no such key', '{}'],
  ['the key somewhere below', '{"env":{"crossSessionInbound":"accept"}}'],
  ['null', 'null'],
  ['half a file', '{"crossSessionInbound":"accept"'],
  ['an empty file', ''],
  ['a huge file', `{"crossSessionInbound":"accept"}${' '.repeat(1024 * 1024)}`],
])('false for %s', (_what, text) => {
  settings(text);
  expect(acceptsMessages(dir)).toBe(false);
});

it('false for no file, no folder, and a folder of that name', () => {
  expect(acceptsMessages(dir)).toBe(false);
  expect(acceptsMessages(join(dir, 'gone'))).toBe(false);
  mkdirSync(join(dir, 'settings.json'));
  expect(acceptsMessages(dir)).toBe(false);
});

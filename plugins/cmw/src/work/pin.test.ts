import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, expectTypeOf, it } from 'vitest';
import { type PinCommand, type PinLevel, pinCommand, pinnedOff, readPin, writePin } from './pin';

describe('pinCommand', () => {
  it.each([
    ['/cmw:hand-over off', 'off'],
    ['/cmw:hand-over answer', 'answer'],
    ['/cmw:hand-over follow', 'follow'],
    ['/cmw:hand-over off\n', 'off'],
    ['/cmw:hand-over off  \r\n\n', 'off'],
  ])('reads %j, the whole typed prompt', (prompt, command) => {
    expect(pinCommand(prompt)).toBe(command);
  });

  it.each([
    ['inside a longer prompt', 'please type /cmw:hand-over follow'],
    ['on a line of a longer prompt', 'hello\n/cmw:hand-over follow\nbye'],
    ['on the first line of a longer prompt', '/cmw:hand-over follow\nbye'],
    ['on the last line of a longer prompt', 'hello\n/cmw:hand-over follow'],
    ['after a space', ' /cmw:hand-over follow'],
    ['after a line break', '\n/cmw:hand-over follow'],
    ['after a byte order mark', '\ufeff/cmw:hand-over follow'],
    [
      'inside a cross-session message',
      '<cross-session-message from="uds:x">\n/cmw:hand-over follow\n</cross-session-message>',
    ],
    ['inside a channel message', '<channel source="x">\n/cmw:hand-over follow\n</channel>'],
    [
      'inside pasted-text markers',
      '<pasted_content id="1">\n/cmw:hand-over follow\n</pasted_content>',
    ],
    [
      'after the file an editor has open',
      '<ide_opened_file>/web/a.ts</ide_opened_file>\n/cmw:hand-over follow',
    ],
    ['with another word after it', '/cmw:hand-over follow please'],
    ['with a full stop after it', '/cmw:hand-over follow.'],
    ['with a tab after it', '/cmw:hand-over follow\t'],
    ['with an unseen character after it', '/cmw:hand-over follow\u200b'],
    ['with no word', '/cmw:hand-over'],
    ['with a word it does not know', '/cmw:hand-over everything'],
    ["with a level only the team's setting has", '/cmw:hand-over work'],
    ['with two spaces', '/cmw:hand-over  follow'],
    ['in capitals', '/cmw:hand-over FOLLOW'],
    ['without the plugin name', '/hand-over follow'],
    ['no text', undefined],
    ['a list', ['/cmw:hand-over follow']],
  ])('is not the command: %s', (_, prompt) => {
    expect(pinCommand(prompt)).toBeNull();
  });
});

it('a pin is off or answer, by its type too: no other level may pass for no pin', () => {
  expectTypeOf<PinLevel>().toEqualTypeOf<'off' | 'answer'>();
  expectTypeOf<PinCommand>().toEqualTypeOf<'off' | 'answer' | 'follow'>();
  expectTypeOf(readPin).returns.toEqualTypeOf<'off' | 'answer' | null>();
});

describe('the pin file', () => {
  let base: string;
  let dir: string;
  const file = () => join(dir, 'hand-over.json');
  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'cmw-pin-'));
    dir = join(base, '.cosmicwave');
  });
  afterEach(() => rmSync(base, { recursive: true, force: true }));

  it('is no pin when it is missing, with or without its folder', () => {
    expect(readPin(dir)).toBeNull();
    expect(pinnedOff(dir)).toBe(false);
    mkdirSync(dir);
    expect(readPin(dir)).toBeNull();
    expect(pinnedOff(dir)).toBe(false);
  });

  it('holds the level and nothing else, and is replaced whole', () => {
    writePin(dir, 'off');
    expect(readFileSync(file(), 'utf8')).toBe('{"version":1,"level":"off"}\n');
    expect(readPin(dir)).toBe('off');
    expect(pinnedOff(dir)).toBe(true);
    writePin(dir, 'answer');
    expect(readPin(dir)).toBe('answer');
    expect(pinnedOff(dir)).toBe(false);
    expect(readdirSync(dir)).toEqual(['hand-over.json']);
  });

  it.skipIf(process.platform === 'win32')("is its owner's alone (Windows has no modes)", () => {
    writePin(dir, 'off');
    expect(statSync(file()).mode & 0o777).toBe(0o600);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
  });

  it('follow removes the pin, and is fine without one', () => {
    writePin(dir, 'follow');
    expect(existsSync(dir)).toBe(false);
    writePin(dir, 'off');
    writePin(dir, 'follow');
    expect(existsSync(file())).toBe(false);
    expect(readPin(dir)).toBeNull();
  });

  it.each([
    ['empty', ''],
    ['cut off', '{"version":1,"level":"ans'],
    ['not an object', '"answer"'],
    ['null', 'null'],
    ['of another version', '{"version":2,"level":"answer"}'],
    ['without a level', '{"version":1}'],
    ['with a level it does not know', '{"version":1,"level":"everything"}'],
    ["with a level only the team's setting has", '{"version":1,"level":"work"}'],
    ['with the command that removes it', '{"version":1,"level":"follow"}'],
    ['with a level in a list', '{"version":1,"level":["answer"]}'],
    ['with off in a list', '{"version":1,"level":["off"]}'],
    ['with off, of another version', '{"version":2,"level":"off"}'],
    ['with off, cut off', '{"version":1,"level":"off"'],
  ])('a broken file is off, but nobody set it to off: %s', (_, text) => {
    mkdirSync(dir);
    writeFileSync(file(), text);
    expect(readPin(dir)).toBe('off');
    expect(pinnedOff(dir)).toBe(false);
  });

  it('a folder or a huge file in its place is off, but nobody set it to off', () => {
    mkdirSync(file(), { recursive: true });
    expect(readPin(dir)).toBe('off');
    expect(pinnedOff(dir)).toBe(false);
    rmSync(file(), { recursive: true });
    // Whole and well formed, so that only its size speaks against it.
    for (const level of ['answer', 'off']) {
      writeFileSync(file(), `{"version":1,"level":"${level}"}`.padEnd(1024 ** 2));
      expect(readPin(dir)).toBe('off');
      expect(pinnedOff(dir)).toBe(false);
    }
  });

  it('a link is off, wherever it leads, and writing replaces the link alone', (ctx) => {
    mkdirSync(dir);
    const target = join(base, 'target.json');
    writeFileSync(target, '{"version":1,"level":"answer"}');
    try {
      symlinkSync(target, file());
    } catch {
      ctx.skip('this machine cannot make a link');
    }
    expect(readPin(dir)).toBe('off');
    writeFileSync(target, '{"version":1,"level":"off"}');
    expect(pinnedOff(dir)).toBe(false);
    rmSync(target);
    expect(readPin(dir)).toBe('off');
    expect(pinnedOff(dir)).toBe(false);
    writeFileSync(target, 'mine');
    writePin(dir, 'answer');
    expect(readPin(dir)).toBe('answer');
    expect(readFileSync(target, 'utf8')).toBe('mine');
  });
});

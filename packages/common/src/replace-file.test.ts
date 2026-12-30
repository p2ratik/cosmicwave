import { spawn } from 'node:child_process';
import { once } from 'node:events';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { replaceFile } from './replace-file';

// The real file system, except that a test can make a write or a rename fail: no portable way fills
// a real disk or makes a real rename refuse for a moment.
vi.mock('node:fs', async (importActual) => {
  const actual = await importActual<typeof import('node:fs')>();
  return {
    ...actual,
    renameSync: vi.fn(actual.renameSync),
    writeFileSync: vi.fn(actual.writeFileSync),
  };
});
const { renameSync, writeFileSync } = await vi.importActual<typeof import('node:fs')>('node:fs');
const rename = vi.mocked(fs.renameSync);
const write = vi.mocked(fs.writeFileSync);

const BUSY = new Set(['EPERM', 'EACCES', 'EBUSY']);
const refusal = (code: string) => Object.assign(new Error(`${code}: refused`), { code });

let dir: string;
let file: string;
beforeEach(() => {
  dir = fs.mkdtempSync(join(tmpdir(), 'cw-replace-'));
  file = join(dir, 'state.json');
});
afterEach(() => {
  vi.useRealTimers();
  rename.mockReset().mockImplementation(renameSync);
  write.mockReset().mockImplementation(writeFileSync);
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

describe('replaceFile', () => {
  it('writes a new file, replaces an old one, and leaves nothing beside it', () => {
    replaceFile(file, 'one');
    expect(fs.readFileSync(file, 'utf8')).toBe('one');
    replaceFile(file, 'two');
    expect(fs.readFileSync(file, 'utf8')).toBe('two');
    expect(fs.readdirSync(dir)).toEqual(['state.json']);
  });

  it.skipIf(process.platform === 'win32')(
    'is for the user alone (Windows has no mode bits to check)',
    () => {
      fs.writeFileSync(file, 'old', { mode: 0o644 });
      replaceFile(file, 'new');
      expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    },
  );

  it('a reader never sees half a file', async () => {
    const size = 1_000_000;
    fs.writeFileSync(file, 'a'.repeat(size));
    // Another process, because replaceFile never yields to a reader in its own.
    const script = `
      const { replaceFile } = await import(${JSON.stringify(new URL('./replace-file.ts', import.meta.url).href)});
      const texts = ['a', 'b'].map((c) => c.repeat(${size}));
      for (let i = 1; i <= 31; i++) replaceFile(${JSON.stringify(file)}, texts[i % 2]);`;
    const writer = spawn(process.execPath, ['--input-type=module', '-e', script], {
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    writer.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    const closed = once(writer, 'close');
    const seen = new Set<string>();
    const look = () => {
      try {
        const text = fs.readFileSync(file, 'utf8');
        const whole = text.length === size && text === (text[0] ?? '').repeat(size);
        seen.add(whole ? `whole ${text[0]}` : 'half');
      } catch (error) {
        // Windows may refuse an open during the rename; a refused read is not half a file.
        if (!BUSY.has((error as NodeJS.ErrnoException).code ?? '')) throw error;
      }
    };
    while (writer.exitCode === null && writer.signalCode === null) {
      look();
      await new Promise((resolve) => setImmediate(resolve));
    }
    const [code, signal] = await closed;
    expect({ code, signal, stderr }).toEqual({ code: 0, signal: null, stderr: '' });
    // The last of the odd number of writes is a 'b', however the two processes were scheduled.
    look();
    expect([...seen].sort()).toEqual(['whole a', 'whole b']);
  });

  it.each([...BUSY])('a rename refused for a moment (%s) is tried again', (code) => {
    const refuse = () => {
      throw refusal(code);
    };
    rename.mockImplementationOnce(refuse).mockImplementationOnce(refuse);
    replaceFile(file, 'new');
    expect(fs.readFileSync(file, 'utf8')).toBe('new');
    expect(fs.readdirSync(dir)).toEqual(['state.json']);
  });

  it('the staged file is gone after giving up at 2 seconds, and the old file is untouched', () => {
    fs.writeFileSync(file, 'old');
    vi.useFakeTimers({ toFake: ['Date'], now: 0 });
    const triedAt: number[] = [];
    rename.mockImplementation(() => {
      triedAt.push(Date.now());
      vi.setSystemTime(Date.now() + 999);
      throw refusal('EBUSY');
    });
    expect(() => replaceFile(file, 'new')).toThrow('EBUSY');
    expect(triedAt).toEqual([0, 999, 1998]);
    expect(fs.readdirSync(dir)).toEqual(['state.json']);
    expect(fs.readFileSync(file, 'utf8')).toBe('old');
  });

  it('a caller that cannot wait that long gives up sooner', () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 0 });
    rename.mockImplementation(() => {
      vi.setSystemTime(Date.now() + 60);
      throw refusal('EBUSY');
    });
    rename.mockClear();
    expect(() => replaceFile(file, 'new', 100)).toThrow('EBUSY');
    expect(rename).toHaveBeenCalledTimes(2);
  });

  it('a write that fails halfway leaves no staged file, and the old file is untouched', () => {
    fs.writeFileSync(file, 'old');
    write.mockImplementationOnce((path, _text, options) => {
      writeFileSync(path, 'ne', options);
      throw refusal('ENOSPC');
    });
    expect(() => replaceFile(file, 'new')).toThrow('ENOSPC');
    expect(fs.readdirSync(dir)).toEqual(['state.json']);
    expect(fs.readFileSync(file, 'utf8')).toBe('old');
  });

  it('any other error is thrown at once, and the staged file is gone', () => {
    rename.mockImplementationOnce(() => {
      throw refusal('EXDEV');
    });
    expect(() => replaceFile(file, 'new')).toThrow('EXDEV');
    expect(fs.readdirSync(dir)).toEqual([]);
  });
});

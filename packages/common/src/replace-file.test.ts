import { spawn } from 'node:child_process';
import { once } from 'node:events';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { replaceFile } from './replace-file';

// The real file system, except that a test can make the rename refuse: no portable way makes a
// real one refuse for a moment.
vi.mock('node:fs', async (importActual) => {
  const actual = await importActual<typeof import('node:fs')>();
  return { ...actual, renameSync: vi.fn(actual.renameSync) };
});
const { renameSync } = await vi.importActual<typeof import('node:fs')>('node:fs');
const rename = vi.mocked(fs.renameSync);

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
      for (let i = 1; i <= 30; i++) replaceFile(${JSON.stringify(file)}, texts[i % 2]);`;
    const writer = spawn(process.execPath, ['--input-type=module', '-e', script], {
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    writer.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    const closed = once(writer, 'close');
    const seen = new Set<string>();
    while (writer.exitCode === null) {
      try {
        const text = fs.readFileSync(file, 'utf8');
        const whole = text.length === size && text === (text[0] ?? '').repeat(size);
        seen.add(whole ? `whole ${text[0]}` : 'half');
      } catch (error) {
        // Windows may refuse an open during the rename; a refused read is not half a file.
        if (!BUSY.has((error as NodeJS.ErrnoException).code ?? '')) throw error;
      }
      await new Promise((resolve) => setImmediate(resolve));
    }
    const [code] = await closed;
    expect({ code, stderr }).toEqual({ code: 0, stderr: '' });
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

  it('any other error is thrown at once, and the staged file is gone', () => {
    rename.mockImplementationOnce(() => {
      throw refusal('EXDEV');
    });
    expect(() => replaceFile(file, 'new')).toThrow('EXDEV');
    expect(fs.readdirSync(dir)).toEqual([]);
  });
});

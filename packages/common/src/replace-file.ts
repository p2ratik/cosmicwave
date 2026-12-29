// Replacing a file whole. Built-ins only: the plugin's hook bundle may import this.
import { renameSync, rmSync, writeFileSync } from 'node:fs';

// Windows refuses a rename onto a file that another process has open at that moment (a reader, or a
// writer renaming onto it too) with EPERM, EACCES or EBUSY. It lasts a moment.
const BUSY = new Set(['EPERM', 'EACCES', 'EBUSY']);
const RETRY_MS = 10;
const GIVE_UP_MS = 2_000;

/** Writes `text` beside `file` (0600) and renames it over, so a reader never sees half a file.
 * Throws when `file` is still busy after `giveUpMs`. */
export function replaceFile(file: string, text: string, giveUpMs = GIVE_UP_MS): void {
  // Per process, so two writers never share a staged file.
  const staged = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(staged, text, { mode: 0o600 });
    renameWhenFree(staged, file, giveUpMs);
  } catch (error) {
    // Whatever failed, a full disk included: the text may be private, so no copy stays behind.
    rmSync(staged, { force: true });
    throw error;
  }
}

function renameWhenFree(from: string, to: string, giveUpMs: number): void {
  const deadline = Date.now() + giveUpMs;
  for (;;) {
    try {
      renameSync(from, to);
      return;
    } catch (error) {
      const busy = BUSY.has((error as NodeJS.ErrnoException).code ?? '');
      if (!busy || Date.now() >= deadline) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, RETRY_MS);
    }
  }
}

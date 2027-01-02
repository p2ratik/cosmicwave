import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const MAX_BYTES = 1024 * 1024;

/**
 * Whether the person set `crossSessionInbound: accept` in the settings of this Claude folder.
 * Otherwise Claude Code holds a message to a session in bypass mode, and the desktop app drops it. A
 * stricter value in a project's or in managed settings wins there and is not seen here. The file can
 * hold tokens: only that one key is looked at, and an error, whose text may quote the file, goes
 * nowhere.
 */
export function acceptsMessages(configDir: string): boolean {
  try {
    const file = join(configDir, 'settings.json');
    // Follows a link, since people keep their settings elsewhere; a pipe would hold up the window.
    const stat = statSync(file);
    if (!stat.isFile() || stat.size > MAX_BYTES) return false;
    return JSON.parse(readFileSync(file, 'utf8'))?.crossSessionInbound === 'accept';
  } catch {
    return false;
  }
}

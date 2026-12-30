// Folders compared by path alone, without touching the disk. Built-ins only: the plugin's hook
// bundle may import this.
import { posix, win32 } from 'node:path';

const pathsOf = (platform: NodeJS.Platform) => (platform === 'win32' ? win32 : posix);

/**
 * One spelling per folder: `.` and `..` resolved, no trailing separator, and lower case on Windows.
 * Symbolic links are the caller's to resolve first.
 */
export function normalFolder(path: string, platform: NodeJS.Platform): string {
  const { normalize, parse, sep } = pathsOf(platform);
  let folder = normalize(path);
  if (folder !== parse(folder).root && folder.endsWith(sep)) folder = folder.slice(0, -1);
  return platform === 'win32' ? folder.toLowerCase() : folder;
}

/** The folder and every folder above it, nearest first. */
export function selfAndAbove(folder: string, platform: NodeJS.Platform): string[] {
  const { dirname } = pathsOf(platform);
  const dirs: string[] = [];
  let dir = normalFolder(folder, platform);
  for (;;) {
    dirs.push(dir);
    const up = dirname(dir);
    if (up === dir) return dirs;
    dir = up;
  }
}

/**
 * Whether the folder is the home folder, one above it (`/home`, `C:\Users`), or a drive's or the
 * file system's root: what holds for it would reach every project below it.
 */
export function tooWide(folder: string, home: string, platform: NodeJS.Platform): boolean {
  const place = normalFolder(folder, platform);
  return (
    selfAndAbove(home, platform).includes(place) || place === pathsOf(platform).parse(place).root
  );
}

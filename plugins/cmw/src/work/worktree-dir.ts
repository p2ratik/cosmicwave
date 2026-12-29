// Built-ins only: the hook's bundle may import this.
import path from 'node:path';
import { badInput } from '../guard/paths';

/** A worktree's `.git` file is one line. */
export const MAX_GIT_FILE = 4096;

/**
 * `<X>/.git` for a worktree's `gitdir:` target `<X>/.git/worktrees/<name>`, from the text alone
 * (`..` folded): null for any other target, and for a UNC, device or stream spelling
 * (guard/paths.ts `badInput`), so no UNC or device spelling is opened.
 */
export function worktreeCommonDir(
  dir: string,
  target: string,
  platform: NodeJS.Platform,
): string | null {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const resolved = p.resolve(dir, target);
  if (badInput(resolved, { platform, home: '' })) return null;
  const worktrees = p.dirname(resolved);
  const common = p.dirname(worktrees);
  return p.basename(worktrees) === 'worktrees' && p.basename(common) === '.git' ? common : null;
}

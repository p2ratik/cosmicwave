// Built-ins only: the hook's bundle may import this.
import { lstatSync } from 'node:fs';
import path from 'node:path';
import type { PathOptions } from '../guard/paths';
import { realFolder, smallLine } from './project';

/** `.invalid` stands in HEAD when git keeps its refs in another format (reftable). */
const ON_BRANCH = /^ref: refs\/heads\/(?!\.invalid$)(.+)$/;

/**
 * The branch checked out at `checkout`, the folder that holds the `.git` entry: a worktree's own,
 * never its project's. Null when HEAD is detached or can't be read. Read from git's files, because
 * starting git on every prompt is slow.
 */
export function branchOf(checkout: string, o: PathOptions): string | null {
  try {
    const dotGit = path.join(checkout, '.git');
    const target = lstatSync(dotGit).isDirectory()
      ? dotGit
      : /^gitdir: (.+)$/.exec(smallLine(dotGit) ?? '')?.[1];
    // Resolved as any folder is, so a `.git` file can't send a prompt to a network path.
    const gitDir = target ? realFolder(path.resolve(checkout, target), o) : null;
    const head = gitDir && smallLine(path.join(gitDir, 'HEAD'));
    return ON_BRANCH.exec(head ?? '')?.[1] ?? null;
  } catch {
    return null;
  }
}

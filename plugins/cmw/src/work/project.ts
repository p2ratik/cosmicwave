// Which project a session's folder belongs to. What a session knows may pass only to a session of
// the same project, so every doubt here ends in "no project" or in a project of the folder's own.
// Paths are compared exactly, as the disk spells them: lower case makes one name of two that Windows
// keeps apart (`work` with a Kelvin sign for its k, or any two in a case-sensitive folder).
// Built-ins only: the hook's bundle may import this.
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { tooWide } from '@cosmicwave/common/folders';
import { badInput, linkedWorktree, type PathOptions } from '../guard/paths';
import { MAX_GIT_FILE, worktreeCommonDir } from './worktree-dir';

/** The folder as the disk spells it, with links, short names and substituted drives resolved. Null
 * when it can't be, or when it is a network or device path, before (never opened) or after (a
 * mapped drive). */
export function realFolder(folder: string, o: PathOptions): string | null {
  if (badInput(folder, o)) return null;
  const real = realpathSync.native(folder);
  return badInput(real, o) ? null : real;
}

/** The line of a small regular file, or undefined: a huge file or a pipe would hold up a prompt. */
export function smallLine(file: string, max = MAX_GIT_FILE): string | undefined {
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.size > max) return undefined;
  // The lookbehind keeps a long run of line breaks from being tried again from each of them.
  return readFileSync(file, 'utf8').replace(/(?<![\r\n])[\r\n]+$/, '');
}

/** The checkout that the worktree at `dir` belongs to, when it lies above it and names it back. */
function checkoutAbove(dir: string, o: PathOptions): string | null {
  const linked = linkedWorktree(dir, o, (file) => {
    try {
      return smallLine(file);
    } catch {
      return undefined;
    }
  });
  // From the resolved git folder, not from the text of `.git`, which may lead through a link.
  // Its record must name this very `.git`: the guard's comparison folds more than the disk does.
  if (linked?.back !== path.join(dir, '.git')) return null;
  const common = worktreeCommonDir(dir, linked.gitDir, o.platform);
  if (!common) return null;
  const checkout = path.dirname(common);
  // Not `path.relative`, which ignores case on Windows.
  for (let at = dir; at !== path.dirname(at); at = path.dirname(at)) {
    if (path.dirname(at) === checkout) return checkout;
  }
  return null;
}

/** A project's root, and the nearest folder with a `.git` entry at or above the one asked about:
 * the root itself, or a worktree of it. Null when there is none. */
export interface Project {
  root: string;
  checkout: string | null;
}

/** The nearest folder with a `.git` entry, or the checkout it is a worktree of, is the root;
 * `folder` itself when there is none. Throws when a `.git` is there but can't be read: going on up
 * would join the project around it. */
function rootOf(folder: string, o: PathOptions): Project {
  for (let dir = folder; ; dir = path.dirname(dir)) {
    const dotGit = path.join(dir, '.git');
    try {
      if (!lstatSync(dotGit).isFile()) return { root: dir, checkout: dir };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      if (path.dirname(dir) === dir) return { root: folder, checkout: null };
      continue;
    }
    const above = smallLine(dotGit) === undefined ? null : checkoutAbove(dir, o);
    return { root: above ?? dir, checkout: dir };
  }
}

/**
 * The project `folder` is in, as the disk spells it, or null for no project, which equals nothing.
 * Two sessions are in one project when both roots are the same string: never fold their case.
 */
export function projectAt(folder: string, o: PathOptions): Project | null {
  try {
    const real = realFolder(folder, o);
    if (real === null) return null;
    const project = rootOf(real, o);
    // Home as given and as it resolves: a home reached through a link is too wide under both.
    const home = realFolder(o.home, o);
    if (home === null || [o.home, home].some((h) => tooWide(project.root, h, o.platform)))
      return null;
    return project;
  } catch {
    return null;
  }
}

/** The root alone. */
export const projectOf = (folder: string, o: PathOptions): string | null =>
  projectAt(folder, o)?.root ?? null;

/** A project's root as a file name carries it. */
export function projectKey(root: string): string {
  return createHash('sha256').update(root).digest('hex').slice(0, 16);
}

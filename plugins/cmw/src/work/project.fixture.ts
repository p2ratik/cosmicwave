// Checkouts and worktrees for the project tests, in a real temp folder.
import { join } from 'node:path';
import { admin, put, slash } from '../guard/paths.fixture';

/** Another checkout, with a real `.git` folder. */
export function checkout(...parts: string[]): string {
  put(join(...parts, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  return join(...parts);
}

export const pointTo = (at: string, target: string) => put(join(at, '.git'), `gitdir: ${target}\n`);

/** What `git worktree add <at>` leaves: the pointer in `at`, and the checkout's record of it. */
export function worktree(of: string, name: string, at: string): string {
  put(join(admin(of, name), 'commondir'), '../..\n');
  put(join(admin(of, name), 'gitdir'), `${slash(join(at, '.git'))}\n`);
  pointTo(at, slash(admin(of, name)));
  return at;
}

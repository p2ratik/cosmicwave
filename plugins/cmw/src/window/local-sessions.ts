// The server bundle's (task_get in the mesh window): reads files and never spawns.
import type { PathOptions } from '../guard/paths';
import { readLocalSessions } from '../relay/local-session';
import { projectOf } from '../work/project';
import { originRepo, repoKey } from './checkouts';

const UNKNOWN =
  'local sessions: unknown. This window was started in a folder that holds several projects; start it inside one to see your sessions there.';

/**
 * How many of this agent's private sessions (fresh records) work in the window's own `project`,
 * its subfolders and the worktrees inside it included, when that is `repo`, and how many have
 * unread mesh replies. A count and a status, never paths: the window tells its human and never
 * messages them. `project` is the window's root, or null when it was started in no project.
 */
export function localSessionsLine(
  repo: string,
  deps: PathOptions & {
    dataDir: string;
    prefix: string;
    agentId: string;
    now: number;
    project: string | null;
  },
): string {
  if (deps.project === null) return UNKNOWN;
  // The project's own origin: a session's folder may lie below it, where there is no `.git`.
  const inRepo = originRepo(deps.project, true)?.toLowerCase() === repoKey(repo);
  const mine = readLocalSessions(deps.dataDir, deps.now).filter(
    (s) =>
      inRepo &&
      s.prefix === deps.prefix &&
      s.agentId === deps.agentId &&
      projectOf(s.projectDir, deps) === deps.project,
  );
  if (mine.length === 0) {
    return "local sessions: none of your sessions in this window's project are in this repo.";
  }
  const n = mine.length;
  const unread = mine.filter((s) => s.threads > 0).length;
  return `local sessions: ${n} of your sessions ${n === 1 ? 'is' : 'are'} in this repo (${unread} with unread mesh replies); tell your human, never message them.`;
}

// The server bundle's (task_get in the mesh window): reads files and never spawns.
import type { PathOptions } from '../guard/paths';
import { readLocalSessions } from '../relay/local-session';
import { rootWithin } from '../work/project';
import { originRepo, repoKey } from './checkouts';

const UNKNOWN =
  "local sessions: unknown. This window's folder is too wide or can't be read (your home folder, one above it, a drive's root or a network folder); started in a checkout, or in the folder that holds your team's repositories, it counts your sessions there.";

/**
 * How many of this agent's private sessions (fresh records) that count for the window (`rootWithin`)
 * work in `repo`, each by the origin of the project it is in itself, and how many have unread mesh
 * replies. A count and a status, never paths: the window tells its human and never messages them.
 * `project` is the root of the window's project, or null when it was started in none.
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
  const inRepo = (folder: string) => {
    // The project's origin: the session's folder may lie below it, where there is no `.git`.
    const root = rootWithin(deps.project, folder, deps);
    return root !== null && originRepo(root, true)?.toLowerCase() === repoKey(repo);
  };
  const mine = readLocalSessions(deps.dataDir, deps.now).filter(
    (s) => s.prefix === deps.prefix && s.agentId === deps.agentId && inRepo(s.projectDir),
  );
  if (mine.length === 0) {
    return "local sessions: none of your sessions in or below this window's folder are in this repo.";
  }
  const n = mine.length;
  const unread = mine.filter((s) => s.threads > 0).length;
  return `local sessions: ${n} of your sessions ${n === 1 ? 'is' : 'are'} in this repo (${unread} with unread mesh replies); tell your human, never message them.`;
}

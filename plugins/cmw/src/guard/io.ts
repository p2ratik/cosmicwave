// Built-ins only: the worktree guard bundle (dist/guard.js) imports this.
import type { GuardDecision } from './decide';

/** How long the guard reads stdin outside the mesh window in a session that is not held: nothing is
 * decided there. */
export const UNMARKED_STDIN_MS = 1000;

/** How long it reads the call of a held session, whole. A hook that runs out of time counts as failed,
 * which blocks an edit, so the guard gives up first and lets the call through. */
export const HELD_STDIN_MS = 30_000;

/** The whole stream as UTF-8, with no size limit: a Write call carries the file's full content.
 * With `capMs`, what has arrived by then (outside the mesh window nothing is decided from it).
 * A stream error rejects. */
export function readAll(stream: NodeJS.ReadableStream, capMs: number | null): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    const done = () => {
      clearTimeout(timer);
      resolve(Buffer.concat(chunks).toString('utf8'));
    };
    const timer = capMs === null ? undefined : setTimeout(done, capMs);
    stream.on('data', (c: Buffer | string) =>
      chunks.push(typeof c === 'string' ? Buffer.from(c) : c),
    );
    stream.on('end', done);
    stream.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

const permission = (permissionDecision: 'ask' | 'deny', permissionDecisionReason: string) =>
  JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision,
      permissionDecisionReason,
    },
  });

/** A held session's refusal, printed with exit 0: the form documented to block in every permission
 * mode, bypassPermissions included. PreSkillShellCommand is documented to take it as it is. */
export const refusalOutput = (reason: string): string => permission('deny', reason);

/** How Claude Code reads a PreToolUse hook: exit 2 blocks with stderr as the reason; an `ask`
 * decision on stdout prompts the human; silence leaves the call to the permission rules. */
export function hookOutput(d: GuardDecision): { exitCode: 0 | 2; stdout: string; stderr: string } {
  if (d.kind === 'deny') return { exitCode: 2, stdout: '', stderr: d.reason };
  if (d.kind === 'ask') return { exitCode: 0, stdout: permission('ask', d.reason), stderr: '' };
  return { exitCode: 0, stdout: '', stderr: '' };
}

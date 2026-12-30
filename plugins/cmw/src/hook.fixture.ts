// The prompt hook as Claude Code runs it, for the entry tests: a process with the event on stdin.
// tsx stands in for the bundle; home and plugin data are folders in `base`, never the real ones.
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type WindowPolicy, windowFiles } from '@cosmicwave/common/window';
import { put } from './guard/paths.fixture';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const ARGS = ['--import', 'tsx', 'plugins/cmw/src/hook.ts'];

/** Runs the hook with `stdin`; the hook may stop reading a long one, so a broken pipe is fine. */
export async function runHook(base: string, stdin: string, env: Record<string, string>) {
  const clean = { ...process.env };
  for (const k of [
    'COSMICWAVE_MESH_WINDOW',
    'COSMICWAVE_MESH_WINDOW_HINT',
    'CLAUDE_PLUGIN_DATA',
    'CLAUDE_PID',
  ])
    delete clean[k];
  // Options inherited from a Claude Code session running these tests are stubbed empty.
  for (const k of Object.keys(clean)) if (k.startsWith('CLAUDE_PLUGIN_OPTION_')) clean[k] = '';
  const home = join(base, 'home');
  const child = spawn(process.execPath, ARGS, {
    cwd: ROOT,
    env: {
      ...clean,
      HOME: home,
      USERPROFILE: home,
      CLAUDE_PLUGIN_DATA: join(base, 'data'),
      ...env,
    },
  });
  let stdout = '';
  child.stdout.on('data', (c) => {
    stdout += c;
  });
  child.stdin.on('error', () => undefined);
  child.stdin.end(stdin);
  const status = await new Promise<number | null>((r) => child.on('close', (code) => r(code)));
  return { status, stdout };
}

/** Leaves the policy file of `agentId`'s mesh window in `home`, as `window init` writes it. */
export function setUpWindow(home: string, agentId: string): void {
  const policy: WindowPolicy = {
    version: 1,
    agentId,
    token: 'a'.repeat(32),
    ownBranchPrefix: `agent/${agentId}/`,
    integrationBranch: 'agents',
    testCommands: [],
    mode: 'auto',
  };
  put(windowFiles(home, process.platform).policy, `${JSON.stringify(policy, null, 2)}\n`);
}

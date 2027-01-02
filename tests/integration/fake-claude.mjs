// Stands in for one Claude Code process: `node fake-claude.mjs <hook> <server>` runs the plugin's
// SessionStart hook, then its MCP server on this process's own stdio. The hook and the server know a
// session by the process id they share, so two sessions need two such processes.
import { spawn, spawnSync } from 'node:child_process';

const [hook, server] = process.argv.slice(2);
const started = {
  hook_event_name: 'SessionStart',
  source: 'startup',
  session_id: process.env.E2E_CONVERSATION,
  cwd: process.env.CLAUDE_PROJECT_DIR,
};
spawnSync(process.execPath, [hook], {
  env: { ...process.env, CLAUDE_PID: String(process.pid) },
  input: JSON.stringify(started),
  // Its errors go where the server's log goes, so that a test sees both.
  stdio: ['pipe', 'ignore', 'inherit'],
});
const plugin = spawn(process.execPath, [server], { stdio: 'inherit' });
plugin.on('exit', (code) => process.exit(code ?? 1));

import {
  bothFoldersAdvice,
  createLogger,
  type Logger,
  type MoveResult,
  moveLegacyHome,
} from '@cosmicwave/common';
import type { RpcResult } from '@cosmicwave/protocol';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { type PluginConfig, resolveConfig } from './config';
import type { ChannelEvent } from './inbox/render';
import { buildInstructions } from './instructions';
import { runJoinCli } from './join/cli';
import { CONNECT_TOOL, callConnectTool, connectToolListing } from './join/connect-tool';
import { callJoinTool, JOIN_TOOL, joinToolListing } from './join/tool';
import { meshTools } from './mesh-tools';
import { createMcpServer, pushEvent, type ToolHandler, VERSION } from './server';
import { openSession, startSession } from './session';
import { once, watchSignals } from './shutdown-signals';
import { meshToolHandler } from './tools/registry';

const CHANNEL_READY_MS = 2000;

/** What to run when Claude Code closes the session; replaced once a session starts. */
let cleanup: () => Promise<void> = async () => undefined;

/**
 * Entry point Claude Code spawns over stdio. Never blocks startup on the
 * network: the MCP handshake completes even when the hub is unreachable.
 * stdout belongs to MCP, so every log line goes to stderr or a file.
 * `server.js join` is the terminal path for invites instead.
 */
async function main(): Promise<void> {
  // Before anything reads the laptop folder: ~/.agentmesh becomes ~/.cosmicwave (one rename).
  const moved = moveLegacyHome();
  if (process.argv[2] === 'join') {
    process.exit(await runJoinCli(process.argv.slice(3), VERSION));
  }
  const resolved = resolveConfig();
  const logFile = resolved.ok ? resolved.config.logFile : resolved.logFile;
  const logger = createLogger('cosmicwave-plugin', {
    destination: logFile ? { file: logFile } : 'stderr',
  });
  logMove(logger, moved);
  watchLifecycle(logger);
  if (resolved.ok) {
    for (const warning of resolved.warnings ?? []) logger.warn(warning);
    return runConfigured(resolved.config, logger);
  }
  if (resolved.unenrolled) return runUnenrolled(logger);
  logger.warn({ problems: resolved.problems }, 'plugin is not configured');
  const { problems } = resolved;
  const server = createMcpServer(buildInstructions({ agentId: null, hello: null, problems }), () =>
    meshToolHandler({ problems }),
  );
  await server.connect(new StdioServerTransport());
}

async function runConfigured(config: PluginConfig, logger: Logger): Promise<void> {
  const session = await openSession(config, logger);
  const instructions = buildInstructions({
    agentId: config.agentId,
    hello: session.hello,
    problems: [],
    meshWindow: session.window.state === 'verified',
  });
  const server = createMcpServer(instructions, () => handler);
  const push = (event: ChannelEvent) => pushEvent(server, event);
  const claudeVersion = () => server.getClientVersion()?.version;
  const handler = meshTools(session, config.agentId, { push, logger, claudeVersion });
  // Claude Code subscribes to channel notifications just after the handshake and silently
  // drops earlier ones, so queued messages would be acked into the void at startup.
  server.oninitialized = () => {
    cleanup = startSession(server, session, logger, CHANNEL_READY_MS);
  };
  await server.connect(new StdioServerTransport());
  logger.info({ agent: config.agentId, version: VERSION }, 'cosmicwave plugin ready');
}

/**
 * No mesh configured yet: offer `join`, and `connect` for settings that
 * `cmw setup admin` saved after this session started. Once either
 * succeeds the same session connects, swaps in the mesh tools and tells
 * Claude Code they changed.
 */
async function runUnenrolled(logger: Logger): Promise<void> {
  const notJoined: ToolHandler = {
    list: () => [joinToolListing, connectToolListing],
    call: async (name, args) => {
      if (name === JOIN_TOOL) return callJoinTool(args, { clientVersion: VERSION, onJoined });
      if (name === CONNECT_TOOL) {
        return callConnectTool({ resolve: () => resolveConfig(), onConnected: onJoined });
      }
      return {
        content: [{ type: 'text', text: 'This laptop has not joined a mesh yet; use join.' }],
        isError: true,
      };
    },
  };
  let handler = notJoined;
  const instructions = buildInstructions({
    agentId: null,
    hello: null,
    problems: [],
    unenrolled: true,
  });
  const server = createMcpServer(instructions, () => handler);

  /** Resolves the session's hello, which the join and connect results print. */
  async function onJoined(agentId: string): Promise<RpcResult<'session.hello'> | null> {
    const resolved = resolveConfig();
    if (!resolved.ok)
      throw new Error(
        `joined, but the saved settings do not load: ${resolved.problems.join('; ')}`,
      );
    for (const warning of resolved.warnings ?? []) logger.warn(warning);
    const session = await openSession(resolved.config, logger);
    const push = (event: ChannelEvent) => pushEvent(server, event);
    const claudeVersion = () => server.getClientVersion()?.version;
    handler = meshTools(session, agentId, { push, logger, claudeVersion });
    cleanup = startSession(server, session, logger, 0);
    await server.sendToolListChanged().catch(() => undefined);
    logger.info({ agent: agentId, version: VERSION }, 'joined the mesh');
    return session.hello;
  }

  await server.connect(new StdioServerTransport());
  logger.info({ version: VERSION }, 'cosmicwave plugin waiting for join');
}

function logMove(logger: Logger, moved: MoveResult): void {
  if (moved === 'moved') logger.info('moved ~/.agentmesh to ~/.cosmicwave');
  if (moved === 'failed') logger.warn('could not move ~/.agentmesh yet; using it in place');
  if (moved === 'both') logger.warn(bothFoldersAdvice());
}

/** Exits when Claude Code closes stdin, on signals, or if orphaned. */
function watchLifecycle(logger: Logger): void {
  const shutdown = once((reason: string) => {
    logger.info({ reason }, 'cosmicwave plugin stopping');
    void cleanup().finally(() => process.exit(0));
    setTimeout(() => process.exit(0), 1000).unref();
  });
  process.stdin.on('end', () => shutdown('stdin end'));
  process.stdin.on('close', () => shutdown('stdin close'));
  watchSignals(process.platform, process, shutdown);
  setInterval(() => {
    if (process.stdin.destroyed || process.stdin.readableEnded) shutdown('orphaned');
  }, 5000).unref();
  process.on('unhandledRejection', (err) => logger.error({ err }, 'unhandled rejection'));
}

main().catch((err) => {
  process.stderr.write(
    `cosmicwave plugin failed: ${err instanceof Error ? err.stack : String(err)}\n`,
  );
  process.exit(1);
});

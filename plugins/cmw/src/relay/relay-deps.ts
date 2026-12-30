import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Logger } from '@cosmicwave/common';
import type { Session } from '../session';
import type { WindowRelayDeps } from './window-relay';

/** What `forwardRelay` needs, as this process has it now. */
export function relayDeps(
  session: Session,
  push: WindowRelayDeps['push'],
  logger: Logger,
): WindowRelayDeps {
  const home = homedir();
  return {
    window: session.window,
    agentId: session.config.agentId,
    prefix: session.config.prefix,
    ownUds: session.uds,
    ownSession: session.hub.sessionId,
    guardVersion: session.activation.guardVersion,
    platform: process.platform,
    home,
    configDir: process.env.CLAUDE_CONFIG_DIR || join(home, '.claude'),
    now: Date.now(),
    push,
    noted: session.relayNoted,
    logger,
    recorder: session.recorder,
  };
}

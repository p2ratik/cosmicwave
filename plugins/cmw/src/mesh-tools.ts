import { homedir } from 'node:os';
import type { Logger } from '@cosmicwave/common';
import { meshHome } from '@cosmicwave/common/mesh-home';
import { isAtLeast } from '@cosmicwave/common/version';
import { CLOSED_ASKER_DEFAULT_MINUTES } from '@cosmicwave/protocol';
import { handsTasks } from './instructions';
import { relayDeps } from './relay/relay-deps';
import type { WindowRelayDeps } from './relay/window-relay';
import { ownersTurn, readClaudeSession } from './resume/claude-session';
import type { ToolHandler } from './server';
import type { Session } from './session';
import { answerHold } from './tools/answer-hold';
import { meshToolHandler } from './tools/registry';
import type { ToolDeps } from './tools/types';
import { WORK_NOTE } from './tools/work';
import { branchOf } from './work/branch';
import { pinnedOff } from './work/pin';
import { projectAt, projectKey, projectOf } from './work/project';
import { workPlace } from './work/store';

/** The first Claude Code that runs PreSkillShellCommand hooks. */
const CHECKS_SKILLS_SINCE = '2.1.332';

/** How `hand_over` reaches this session's Claude, which Claude Code that is, and where it logs. */
interface Out {
  push: WindowRelayDeps['push'];
  logger: Logger;
  /** As Claude Code named it in the handshake. */
  claudeVersion: () => string | undefined;
}

/**
 * The mesh tools; after each call the counts may have changed (read, answered), and a private
 * session starts asking the hub for its record's unread counts. A work note does neither: it
 * calls no hub method, and every private session that writes one would poll the hub from then on.
 */
export function meshTools(session: Session, agentId: string, out: Out): ToolHandler {
  const tools = meshToolHandler(toolDeps(session, agentId, out));
  return {
    list: tools.list,
    call: (name, args, signal) =>
      tools.call(name, args, signal).finally(() => {
        if (name === WORK_NOTE) return;
        session.pull.markUsed();
        void session.pull.refresh();
      }),
  };
}

function toolDeps(
  session: Session,
  agentId: string,
  { push, logger, claudeVersion }: Out,
): ToolDeps {
  return {
    hub: session.hub,
    agentId,
    prefix: session.config.prefix,
    activation: session.activation,
    fyi: session.fyi,
    notices: session.notices,
    listening: session.listening.promise,
    window: session.window,
    teamPolicy: () => session.hello?.policy.instructions ?? null,
    handsTasks: () => handsTasks(session.hello),
    closedAskerMinutes: () =>
      session.hello?.policy.closedAskerEscalationMinutes ?? CLOSED_ASKER_DEFAULT_MINUTES,
    hold: answerHold({
      dir: session.window.dataDir,
      pid: process.ppid,
      marked: session.window.state !== 'none',
      pinnedOff: () => pinnedOff(meshHome(homedir())),
      ownersTurn: () => ownersTurn(session.window.dataDir, process.ppid, session.startedAt),
      checksSkills: () => isAtLeast(claudeVersion() ?? '', CHECKS_SKILLS_SINCE),
      logger,
    }),
    recorder: session.recorder,
    work: workOf(session, agentId),
    relay: () => relayDeps(session, push, logger),
  };
}

function workOf(session: Session, agentId: string): ToolDeps['work'] {
  const { folder, dataDir } = session.window;
  const options = () => ({ platform: process.platform, home: homedir() });
  return {
    place: () => workPlace(homedir(), agentId),
    project: () => {
      const root = projectOf(folder, options());
      return root === null ? null : projectKey(root);
    },
    branch: () => {
      const checkout = projectAt(folder, options())?.checkout;
      return checkout ? branchOf(checkout, options()) : null;
    },
    // The record first: the session follows it on a beat, so after /clear it still has the old id.
    conversation: () =>
      readClaudeSession(dataDir, process.ppid, session.startedAt) ?? session.claudeSessionId,
  };
}

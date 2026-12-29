import { homedir } from 'node:os';
import { CLOSED_ASKER_DEFAULT_MINUTES } from '@cosmicwave/protocol';
import { readClaudeSession } from './resume/claude-session';
import type { ToolHandler } from './server';
import type { Session } from './session';
import { meshToolHandler } from './tools/registry';
import type { ToolDeps } from './tools/types';
import { WORK_NOTE } from './tools/work';
import { projectKey, projectOf } from './work/project';
import { workPlace } from './work/store';

/**
 * The mesh tools; after each call the counts may have changed (read, answered), and a private
 * session that used the mesh starts keeping its local record. A work note does neither: it never
 * leaves the laptop, and every private session that writes one would poll the hub from then on.
 */
export function meshTools(session: Session, agentId: string): ToolHandler {
  const tools = meshToolHandler(toolDeps(session, agentId));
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

function toolDeps(session: Session, agentId: string): ToolDeps {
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
    closedAskerMinutes: () =>
      session.hello?.policy.closedAskerEscalationMinutes ?? CLOSED_ASKER_DEFAULT_MINUTES,
    recorder: session.recorder,
    work: workOf(session, agentId),
  };
}

function workOf(session: Session, agentId: string): ToolDeps['work'] {
  const { folder, dataDir } = session.window;
  return {
    place: () => workPlace(homedir(), agentId),
    project: () => {
      const root = projectOf(folder, { platform: process.platform, home: homedir() });
      return root === null ? null : projectKey(root);
    },
    // The record first: the session follows it on a beat, so after /clear it still has the old id.
    conversation: () =>
      readClaudeSession(dataDir, process.ppid, session.startedAt) ?? session.claudeSessionId,
  };
}

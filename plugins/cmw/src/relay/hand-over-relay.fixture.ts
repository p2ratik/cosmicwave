// A laptop with a mesh window and one private session of the same project: its record, its facts,
// the pin and the Claude settings, all in a temp folder.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createLogger } from '@cosmicwave/common';
import { HOME_DIR } from '@cosmicwave/common/mesh-home';
import { vi } from 'vitest';
import { fixture } from '../guard/paths.fixture';
import type { ChannelEvent } from '../inbox/render';
import { Recorder } from '../telemetry/recorder';
import { projectKey, projectOf } from '../work/project';
import type { Facts, Note } from '../work/records';
import { AGENT, facts, note } from '../work/records.fixture';
import { workPlace, writeFacts, writeNote } from '../work/store';
import { HEX } from './hand-over.fixture';
import type { LocalSession } from './local-session';
import type { WindowRelayDeps } from './window-relay';

export const SESSION = 's-aaaaaaaaaaaa';
export const ADDRESS = `uds:\\\\.\\pipe\\LOCAL\\cc-msg-${HEX}`;

export function laptop() {
  const { base, repo, o } = fixture();
  const { home, platform } = o;
  const dataDir = join(base, 'data');
  const configDir = join(base, 'claude');
  for (const dir of [home, dataDir, configDir]) mkdirSync(dir);
  const place = workPlace(home, AGENT);
  if (!place) throw new Error('no place for facts');
  const conversation = facts().conversation;
  const pushed: ChannelEvent[] = [];
  const logger = createLogger('test', { level: 'silent', destination: 'stderr' });
  /** The arguments of every log call, in order. */
  const logged: unknown[][] = [];
  for (const level of ['debug', 'info', 'warn', 'error'] as const) {
    vi.spyOn(logger, level).mockImplementation((...args: unknown[]) => void logged.push(args));
  }
  const recorder = new Recorder({ max: () => 100, on: true });

  /** The record of the session, which runs in this very process. */
  const record = (change: Partial<LocalSession> = {}): LocalSession => ({
    ...{ agentId: AGENT, prefix: 'mesh', hubSessionId: SESSION, uds: ADDRESS },
    ...{ claudePid: process.pid, claudeSessionId: conversation, projectDir: repo },
    ...{ relay: true, used: false, threads: 0, from: [], updatedAt: new Date().toISOString() },
    ...change,
  });
  const recordFile = (session = SESSION) => join(dataDir, `sess-mesh-${AGENT}-${session}.json`);
  const keyOf = (under: string) => projectKey(projectOf(under, o) ?? '');
  return {
    ...{
      base,
      repo,
      home,
      platform,
      dataDir,
      configDir,
      place,
      pushed,
      logged,
      recorder,
      record,
      keyOf,
    },
    writeRecord: (change: Partial<LocalSession> = {}) =>
      writeFileSync(recordFile(change.hubSessionId), JSON.stringify(record(change))),
    dropRecord: () => rmSync(recordFile(), { force: true }),
    /** Facts filed under the project of `under`, as the hook files them under their folder's. */
    writeFacts: (change: Partial<Facts> = {}, under = change.folder ?? repo) => {
      const project = keyOf(under);
      const pids = { claudePid: process.pid, modePid: process.pid };
      if (!writeFacts(place, facts({ folder: repo, mode: 'default', ...pids, project, ...change })))
        throw new Error('no facts written');
    },
    /** The note of a session, filed as its facts are. */
    writeNote: (change: Partial<Note> = {}, under = repo) => {
      if (!writeNote(place, note({ project: keyOf(under), ...change })))
        throw new Error('no note written');
    },
    dropFacts: () => rmSync(place.dir, { recursive: true, force: true }),
    dropMeshHome: () => rmSync(join(home, HOME_DIR), { recursive: true, force: true }),
    dropData: (name: string) => rmSync(join(dataDir, name), { force: true }),
    pin: (level: string) => {
      mkdirSync(join(home, HOME_DIR), { recursive: true });
      const text = JSON.stringify({ version: 1, level });
      writeFileSync(join(home, HOME_DIR, 'hand-over.json'), text);
    },
    settings: (text: string) => writeFileSync(join(configDir, 'settings.json'), text),
    deps: (change: Partial<WindowRelayDeps> = {}): WindowRelayDeps => ({
      window: { state: 'verified', policy: null, setUp: true, dataDir, folder: repo },
      ...{ agentId: AGENT, prefix: 'mesh', guardVersion: '0.10.0', platform, home, configDir },
      ownUds: `uds:\\\\.\\pipe\\LOCAL\\cc-msg-${'b'.repeat(32)}`,
      ownSession: 's-wwwwwwwwwwww',
      now: Date.now(),
      push: async (event) => {
        pushed.push(event);
      },
      ...{ noted: new Set(), logger, recorder },
      ...change,
    }),
    remove: () => rmSync(base, { recursive: true, force: true }),
  };
}
export type Laptop = ReturnType<typeof laptop>;

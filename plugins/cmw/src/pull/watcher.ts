import { rmSync } from 'node:fs';
import { rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Logger } from '@cosmicwave/common';
import type { HubClient } from '../hub';
import { type LocalSession, localSessionFile, localSessionRecord } from '../relay/local-session';
import type { ActivationState } from '../tools/activation';
import { type Heartbeat, heartbeatFile } from '../window/heartbeat';
import { makeStateDir, type PullState, pullStateFile } from './state';

/** How often an active pull session refreshes its state file (the hook ignores files past 2 min). */
export const POLL_MS = 30_000;
/** The longest `stop` waits for a write that is under way; main.ts exits after a second. */
const STOP_WAIT_MS = 500;

export interface PullWatcherDeps {
  hub: Pick<HubClient, 'call' | 'sessionId'>;
  activation: ActivationState;
  agentId: string;
  prefix: string;
  /** Where the state file goes (`pullStateDirs(...)[0]`). */
  dir: string;
  projectDir: string;
  /** Whether this process is the verified mesh window; the heartbeat says so. */
  meshWindow: boolean;
  /**
   * Whether COSMICWAVE_MESH_WINDOW marks this process, verified or not (the hooks' "marked"). A
   * marked session keeps no private record, so the window never forwards a pointer to it.
   */
  marked: boolean;
  /** This session's messaging address: local data, never logged or sent to the hub. */
  uds: string | null;
  /** The Claude Code process (the prompt hook's `CLAUDE_PID`). */
  claudePid: number;
  /** Its current conversation, once the hook's record (each start and prompt) named it. */
  claudeSessionId: () => string | null;
  /** False when the human set COSMICWAVE_RELAY=off. */
  relay: boolean;
  logger: Logger;
}

/**
 * Keeps one local file current for the hooks. An active pull session polls `inbox.peek` and
 * writes the counts (ADR 0008): nothing is pushed in pull mode, so this is how the user's next
 * prompt learns about new work. An active push session (not renewing) keeps a heartbeat, with no
 * hub call, so the SessionStart hook can tell a window is listening; the mesh window's carries
 * its address. An inactive private session keeps its record (its address and the peek counts) for
 * the window's relay and the hook; until it uses the mesh the counts are 0 and nothing asks the
 * hub, so idle sessions add no load there. Otherwise no file.
 */
export class PullWatcher {
  readonly #deps: PullWatcherDeps;
  #file: string | null = null;
  #used = false;
  #running: Promise<void> | null = null;
  #again = false;
  #timer: NodeJS.Timeout | null = null;
  #stopped = false;
  #writing: Promise<void> | null = null;

  constructor(deps: PullWatcherDeps) {
    this.#deps = deps;
  }

  start(): void {
    this.#timer = setInterval(() => void this.refresh(), POLL_MS);
    this.#timer.unref();
  }

  /** A mesh tool ran: from now on, while inactive, this session's record has its unread counts. */
  markUsed(): void {
    this.#used = true;
  }

  /** One refresh at a time; a call during one runs once more after it, so no change is missed. */
  refresh(): Promise<void> {
    if (this.#running) {
      this.#again = true;
      return this.#running;
    }
    this.#running = this.#refresh().finally(() => {
      this.#running = null;
      if (!this.#again) return;
      this.#again = false;
      void this.refresh();
    });
    return this.#running;
  }

  /** Removes this process's file. Synchronous, so it also runs on the way out. */
  clear(): void {
    if (this.#file) this.#remove(this.#file);
    this.#file = null;
  }

  #remove(file: string): void {
    try {
      rmSync(file, { force: true });
    } catch (err) {
      this.#deps.logger.warn({ err }, 'could not remove a state file');
    }
  }

  /** Writes this process's one file, removing the previous one when the name changes. */
  #writeFile(file: string, value: PullState | Heartbeat | LocalSession): Promise<void> {
    this.#writing = this.#write(file, value);
    return this.#writing;
  }

  async #write(file: string, value: PullState | Heartbeat | LocalSession): Promise<void> {
    if (this.#stopped) return;
    if (this.#file !== file) this.clear();
    if (!makeStateDir(this.#deps.dir)) return;
    this.#file = file;
    const staged = `${file}.tmp`;
    try {
      // Write then rename, so the hook never reads half a file.
      await writeFile(staged, JSON.stringify(value), { mode: 0o600 });
      if (!this.#stopped) await rename(staged, file);
    } finally {
      // `stop` ran meanwhile, and its `clear` came too early for this write.
      if (this.#stopped) for (const left of [staged, file]) this.#remove(left);
    }
  }

  async #heartbeat(sessionId: string): Promise<void> {
    const { agentId, prefix, dir, meshWindow, uds } = this.#deps;
    const beat: Heartbeat = {
      agentId,
      prefix,
      sessionId,
      meshWindow,
      uds: meshWindow ? uds : null,
      updatedAt: new Date().toISOString(),
    };
    await this.#writeFile(join(dir, heartbeatFile(prefix, agentId, sessionId)), beat);
  }

  /** An inactive private session's record; once it used the mesh, with its unread threads. */
  async #record(hubSessionId: string): Promise<void> {
    const { hub, activation, agentId, prefix, dir } = this.#deps;
    const name = localSessionFile(prefix, agentId, hubSessionId);
    if (!name) return this.clear();
    const used = this.#used;
    const peek = used ? await hub.call('inbox.peek', {}) : { threads: 0, from: [] };
    // Activated, or a new hub session, while the call was out: the next refresh handles it.
    if (activation.lastDescription !== null || activation.pull) return;
    if (hub.sessionId !== hubSessionId) return;
    const claudeSessionId = this.#deps.claudeSessionId();
    const base = { ...this.#deps, hubSessionId, claudeSessionId, used };
    const record = localSessionRecord(base, peek, new Date().toISOString());
    await this.#writeFile(join(dir, name), record);
  }

  /**
   * For good: nothing is written after it. What is there goes at once, before the first await, so
   * that much also happens on the way out; the promise waits for a write that is under way to end
   * and remove what it left, for at most STOP_WAIT_MS.
   */
  async stop(): Promise<void> {
    this.#stopped = true;
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
    this.clear();
    await Promise.race([
      this.#writing?.catch(() => undefined),
      new Promise((resolve) => setTimeout(resolve, STOP_WAIT_MS).unref()),
    ]);
  }

  async #refresh(): Promise<void> {
    const { hub, activation, logger, meshWindow, marked } = this.#deps;
    const sessionId = hub.sessionId;
    if (!sessionId) return this.clear();
    const inactive = activation.lastDescription === null && !activation.pull;
    if (inactive && !meshWindow && !marked) {
      return this.#record(sessionId).catch((err) =>
        logger.warn({ err }, 'could not refresh the local session record'),
      );
    }
    if (!activation.pull) {
      const listening = activation.lastDescription !== null && activation.renewedFrom === null;
      if (!listening) return this.clear();
      try {
        return await this.#heartbeat(sessionId);
      } catch (err) {
        logger.warn({ err }, 'could not write the heartbeat');
        return;
      }
    }
    try {
      const peek = await hub.call('inbox.peek', {});
      // Deactivated, or a new hub session, while the call was out: the next refresh handles it.
      if (!activation.pull || hub.sessionId !== sessionId) return;
      const { agentId, prefix, dir, projectDir } = this.#deps;
      const state: PullState = {
        agentId,
        sessionId,
        projectDir,
        // Field by field: counts and ids only, whatever else a hub might send.
        threads: peek.threads,
        actions: peek.actions,
        from: peek.from,
        external: peek.external,
        updatedAt: new Date().toISOString(),
      };
      await this.#writeFile(join(dir, pullStateFile(prefix, agentId, sessionId)), state);
    } catch (err) {
      logger.warn({ err }, 'could not refresh the pull state');
    }
  }
}

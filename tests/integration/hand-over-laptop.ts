import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { VERSION } from '@cosmicwave/common/version';
import { MESH_WINDOW_ENV } from '@cosmicwave/common/window';
import { expect, vi } from 'vitest';
import { SEND_DENIED } from '../../plugins/cmw/src/guard/send';
import { readLocalSessions } from '../../plugins/cmw/src/relay/local-session';
import { writeGuardStamp } from '../../plugins/cmw/src/window/guard-stamp';
import { NATS } from './hand-over-support';
import {
  type Agent,
  activate,
  type Channel,
  cleanEnv,
  PLUGIN,
  spawnAgent,
  untilConnected,
  WINDOW_TOKEN,
  windowHome,
} from './support';

const PLUGIN_HOOK = join(import.meta.dirname, '../../plugins/cmw/dist/hook.js');
const PLUGIN_GUARD = join(import.meta.dirname, '../../plugins/cmw/dist/guard.js');
const FAKE_CLAUDE = join(import.meta.dirname, 'fake-claude.mjs');

/** A made-up messaging address: nothing here sends to it. */
const socket = (digit: string) => `\\\\.\\pipe\\LOCAL\\cc-msg-${digit.repeat(32)}`;
const WINDOW_ADDRESS = `uds:${socket('f')}`;

export const threadOf = (sent: string) => /thr-\d+/.exec(sent)?.[0] ?? '';

/** One of Bob's own sessions: its plugin, what the hub calls it, and its prompts. */
export interface PrivateSession extends Agent {
  id: string;
  address: string;
  /** Claude Code's id of its conversation, by which a later process takes it up again. */
  conversation: string;
  /** The human's next prompt there: the hook runs as Claude Code runs it; returns what it adds. */
  prompt(text: string, mode?: string): Promise<string>;
  /** All that the hook printed at those prompts, its errors too. */
  hookOutput(): string;
}

/** Gone, or on its way out: Windows refuses to open a file that is being replaced. */
const VANISHED = ['ENOENT', 'EPERM', 'EBUSY'];

/**
 * The text of every file in the folder whose name begins with `start`, while plugins still write
 * there. One can be renamed between the listing and the read, so then the folder is listed again.
 */
export function everyFile(dir: string, start = ''): string {
  const read: string[] = [];
  for (let pass = 0; pass < 100; pass++) {
    let vanished = false;
    for (const name of readdirSync(dir).filter((n) => n.startsWith(start))) {
      try {
        read.push(readFileSync(join(dir, name), 'utf8'));
      } catch (error) {
        if (!VANISHED.includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
        vanished = true;
      }
    }
    if (!vanished) return read.join('\n');
  }
  throw new Error(`the files in ${dir} never held still`);
}

/**
 * Laptops with the bundled plugin and its prompt hook, as Claude Code runs them, against the hub on
 * `prefix`. `close` ends every process and removes every folder.
 */
export function laptops(prefix: string) {
  const agents: Agent[] = [];
  const temps: string[] = [];
  const temp = (name: string) => {
    const dir = mkdtempSync(join(tmpdir(), `am-e2e-${name}-`));
    temps.push(dir);
    return dir;
  };

  const spawn = async (
    agentId: string,
    home: string,
    more: Partial<Parameters<typeof spawnAgent>[0]>,
  ) => {
    const agent = await spawnAgent({ agentId, natsUrl: NATS, prefix, home, ...more });
    agents.push(agent);
    // Needs the hub session, so it succeeds only once hello is done; it does not activate.
    await untilConnected(() => agent.call('describe_session', { description: 'e2e' }));
    return agent;
  };

  /** alice-agent's one session, on a laptop of her own; active, so that answers are pushed. */
  const alice = async () => {
    const extraEnv = { COSMICWAVE_LOG_LEVEL: 'debug' };
    const agent = await spawn('alice-agent', temp('home'), { extraEnv });
    await activate(agent, 'export');
    return agent;
  };

  /** Bob's laptop: one home, one plugin data folder, and projects. */
  const bob = () => {
    const home = windowHome();
    temps.push(home);
    const data = temp('data');
    let sessions = 0;

    /** A folder with a repository of its own. */
    const project = () => {
      const dir = temp('project');
      mkdirSync(join(dir, '.git'));
      return dir;
    };

    /** Runs one of the plugin's hooks as Claude Code does; rejects when it refuses the call. */
    const runHook = (script: string, env: Record<string, string>, input: object) => {
      const run = promisify(execFile)(process.execPath, [script], {
        env: { ...cleanEnv(), ...{ HOME: home, USERPROFILE: home, ...env } },
      });
      run.child.stdin?.end(JSON.stringify(input));
      return run;
    };

    /** A session in that project, with a first prompt in that permission mode. */
    const session = async (
      folder: string,
      mode = 'default',
      conversation: string = randomUUID(),
    ): Promise<PrivateSession> => {
      const pipe = socket(String(++sessions));
      const extraEnv = {
        CLAUDE_PLUGIN_DATA: data,
        CLAUDE_PROJECT_DIR: folder,
        CLAUDE_PLUGIN_OPTION_AGENT_ID: 'bob-agent',
        CLAUDE_CODE_MESSAGING_SOCKET: pipe,
        COSMICWAVE_LOG_LEVEL: 'debug',
        E2E_CONVERSATION: conversation,
      };
      const args = [FAKE_CLAUDE, PLUGIN_HOOK, PLUGIN];
      const agent = await spawn('bob-agent', home, { args, extraEnv });
      const record = await vi.waitUntil(
        () => readLocalSessions(data, Date.now()).find((s) => s.claudeSessionId === conversation),
        { timeout: 15_000 },
      );
      const printed: string[] = [];
      const prompt = async (text: string, permission_mode = mode) => {
        const input = {
          ...{ hook_event_name: 'UserPromptSubmit', session_id: conversation, cwd: folder },
          ...{ permission_mode, prompt: text },
        };
        const env = { ...extraEnv, CLAUDE_PID: String(record.claudePid) };
        const { stdout, stderr } = await runHook(PLUGIN_HOOK, env, input);
        printed.push(input.hook_event_name, stdout, stderr);
        return stdout ? String(JSON.parse(stdout).hookSpecificOutput.additionalContext) : '';
      };
      await prompt('Start on the export.');
      const hookOutput = () => printed.join('\n');
      const ids = { id: record.hubSessionId, address: `uds:${pipe}`, conversation };
      return { ...agent, ...ids, prompt, hookOutput };
    };

    /** The mesh window, started in that project and activated; `released` runs an older plugin. */
    const window = async (
      folder: string,
      released: { server: string; version: string } = { server: PLUGIN, version: VERSION },
    ): Promise<Agent> => {
      const win = await spawn('bob-agent', home, {
        args: [released.server],
        extraEnv: {
          [MESH_WINDOW_ENV]: WINDOW_TOKEN,
          CLAUDE_PLUGIN_DATA: data,
          CLAUDE_PROJECT_DIR: folder,
          CLAUDE_CODE_MESSAGING_SOCKET: socket('f'),
          COSMICWAVE_LOG_LEVEL: 'debug',
        },
      });
      // As dist/guard.js does on the activate call.
      writeGuardStamp(data, new Date(), released.version);
      expect(await activate(win, 'mesh window')).toContain('It is your mesh window.');
      return win;
    };

    /** The window's Claude forwards that pointer: whether the plugin's guard passes it. */
    const forwards = async ({ content, meta }: Channel): Promise<boolean> => {
      const to = meta.forward_to;
      const message = { to, recipient: to, type: 'message', message: content, content };
      const input = {
        hook_event_name: 'PreToolUse',
        tool_name: 'SendMessage',
        tool_input: message,
      };
      const env = { [MESH_WINDOW_ENV]: WINDOW_TOKEN, CLAUDE_PLUGIN_DATA: data };
      return runHook(PLUGIN_GUARD, env, { ...input, cwd: home }).then(
        () => true,
        (error) => {
          expect(error).toMatchObject({ code: 2, stderr: SEND_DENIED });
          return false;
        },
      );
    };

    /** The Claude settings of this laptop. */
    const settings = (value: object) => {
      mkdirSync(join(home, '.claude'), { recursive: true });
      writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify(value));
    };
    /** The work notes kept on this laptop, as their files have them. */
    const notes = () => everyFile(join(home, '.cosmicwave', 'run', 'work'), 'note-');
    return { data, project, session, window, forwards, settings, notes };
  };

  const close = async () => {
    await Promise.all(agents.splice(0).map((a) => a.client.close().catch(() => undefined)));
    for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  };
  return { alice, bob, close };
}

/** Whether the bundled plugin can run against NATS here at all. */
export const PLUGIN_RUNS = !!NATS && existsSync(PLUGIN) && existsSync(PLUGIN_HOOK);

/** Of what was pushed into a session's Claude, what belongs to that thread. */
export const pushed = (agent: Agent, threadId: string) =>
  agent.events.filter((e) => e.meta.thread_id === threadId);

/** The pointers the window was given to forward for that thread. */
export const pointers = (win: Agent, threadId: string) =>
  pushed(win, threadId).filter((e) => e.meta.kind === 'relay');

/** Everything else of the thread that the window's Claude saw. */
export const texts = (win: Agent, threadId: string) =>
  pushed(win, threadId)
    .filter((e) => e.meta.kind !== 'relay')
    .map((e) => e.content);

/** A pointer as the session's Claude gets it, once the window's has forwarded it. */
export const arrived = (pointer: Channel | undefined) =>
  `<cross-session-message from="${WINDOW_ADDRESS}">\n${pointer?.content}\n</cross-session-message>`;

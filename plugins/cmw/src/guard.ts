import { homedir } from 'node:os';
import { meshHome } from '@cosmicwave/common/mesh-home';
import { VERSION } from '@cosmicwave/common/version';
import { MESH_WINDOW_ENV, readMarker } from '@cosmicwave/common/window';
import { decide } from './guard/decide';
import { guardEvent } from './guard/event';
import { holdRefusal, openHold } from './guard/hold';
import { HELD_STDIN_MS, hookOutput, readAll, refusalOutput, UNMARKED_STDIN_MS } from './guard/io';
import { forwardReader } from './guard/send';
import { pullStateDirs } from './pull/state';
import { leaveEvent } from './telemetry/events-file';
import { writeGuardStamp } from './window/guard-stamp';
import { pinnedOff, readPin } from './work/pin';

/**
 * The worktree guard, the plugin's PreToolUse and PreSkillShellCommand hook (dist/guard.js). It runs in
 * every session. In the mesh window it denies (exit 2) or asks, and writes the liveness stamp on the
 * activate call. Anywhere else it only refuses what a session with a teammate's question open may not
 * do (guard/hold.ts); without one it reads stdin for at most a second. There it exits 0, whatever happens, because
 * `onFailure: "block"` would turn a failure into a blocked edit. Node built-ins only: it runs before
 * every edit, shell call and subagent. Each deny and ask, and each pointer it lets through in the mesh
 * window, leaves a timeline event (codes and ids only) after the decision is out; writing it never
 * throws and never changes the decision.
 */

const FAILED = 'mesh window: the guard failed on this call, so it is refused';

const marked = !!process.env[MESH_WINDOW_ENV];
/** hooks.json passes `side-door` for what only a held session is refused: the tools of
 * guard/side-doors.ts, and the commands a skill runs as it loads.
 * The window is never held, and no failure may take them away there, not even one to read the call. */
const decides = marked && process.argv[2] !== 'side-door';

/** The parsed call, kept for the failure's event; null until it is read. */
let input: unknown = null;

function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** Outside the mesh window: refuses the call if the session is held and this is no way to answer. */
async function elsewhere(): Promise<0> {
  const home = homedir();
  const [dir = '.'] = pullStateDirs(process.env, home);
  const off = () => pinnedOff(meshHome(home));
  const hold = marked ? null : openHold(dir, process.env.CLAUDE_PID, Date.now(), off);
  const text = await readAll(process.stdin, hold ? HELD_STDIN_MS : UNMARKED_STDIN_MS);
  process.stdin.destroy();
  const call = hold && parse(text);
  const reason = hold && holdRefusal(call, hold.thread, hold.checksSkills);
  if (reason) {
    process.stdout.write(refusalOutput(reason));
    leaveEvent('guard', null, () =>
      guardEvent(call, { kind: 'deny', reason, code: 'hold.question' }),
    );
  }
  return 0;
}

async function inWindow(): Promise<0 | 2> {
  const text = await readAll(process.stdin, null);
  process.stdin.destroy();
  const env = process.env;
  const home = homedir();
  const platform = process.platform;
  const { policy } = readMarker(env, home, platform);
  // The window's data folder (MeshWindowContext.dataDir): activate reads the stamp there and the
  // window writes its forward records there. pullStateDirs always lists one.
  const dir = pullStateDirs(env, home)[0] ?? '.';
  const forwards = forwardReader(dir);
  input = parse(text);
  const configDir = env.CLAUDE_CONFIG_DIR;
  const pin = () => readPin(meshHome(home));
  const decision = decide(input, { marked, policy, home, platform, configDir, forwards, pin });
  // The stamp carries this guard's version: the window relays only behind a SendMessage-aware one.
  if (decision.kind === 'stamp') writeGuardStamp(dir, new Date(), VERSION);
  const out = hookOutput(decision);
  process.stdout.write(out.stdout);
  process.stderr.write(out.stderr);
  leaveEvent('guard', null, () => guardEvent(input, decision));
  return out.exitCode;
}

(decides ? inWindow() : elsewhere()).then(
  (code) => {
    process.exitCode = code;
  },
  () => {
    if (decides) process.stderr.write(FAILED);
    process.exitCode = decides ? 2 : 0;
    const failed = { kind: 'deny', reason: FAILED, code: 'guard.error' } as const;
    if (decides) leaveEvent('guard', null, () => guardEvent(input, failed));
  },
);

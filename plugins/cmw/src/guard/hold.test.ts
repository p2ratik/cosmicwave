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
import { LEGACY_HOME_DIR } from '@cosmicwave/common/mesh-home';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearHold, HELD_TOOLS, HOLD_MS, holdRefusal, holdThread, releaseThread } from './hold';
import { heldThread } from './hold.fixture';

const PID = 4242;
const NOW = new Date('2026-12-30T10:00:00.000Z');
const after = (ms: number) => NOW.getTime() + ms;

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'am-hold-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const file = () => join(dir, `hold-${PID}.json`);

describe('the hold file', () => {
  it('holds a session from the read on, in one small file for its process', () => {
    expect(heldThread(dir, PID, after(0))).toBeNull();
    holdThread(dir, PID, 'thr-41', NOW);
    expect(heldThread(dir, PID, after(1))).toBe('thr-41');
    expect(readdirSync(dir)).toEqual([`hold-${PID}.json`]);
    expect(JSON.parse(readFileSync(file(), 'utf8'))).toEqual({
      version: 1,
      threads: ['thr-41'],
      at: NOW.toISOString(),
      checksSkills: false,
    });
  });

  it('makes a missing folder', () => {
    const missing = join(dir, 'a', 'b');
    holdThread(missing, PID, 'thr-41', NOW);
    expect(heldThread(missing, PID, after(0))).toBe('thr-41');
  });

  it('another session on the laptop is not held', () => {
    holdThread(dir, PID, 'thr-41', NOW);
    expect(heldThread(dir, 4243, after(0))).toBeNull();
    // the hook and guard have the id as text
    expect(heldThread(dir, '4242', after(0))).toBe('thr-41');
  });

  it('ends after 10 minutes and a second, and a clock set back ends it too', () => {
    expect(HOLD_MS).toBe(600_000);
    holdThread(dir, PID, 'thr-41', NOW);
    expect(heldThread(dir, PID, after(600_000))).toBe('thr-41');
    expect(heldThread(dir, PID, after(601_000))).toBeNull();
    expect(heldThread(dir, PID, after(-1))).toBeNull();
  });

  it('ends when no thread is left, and one answer leaves the other thread open', () => {
    holdThread(dir, PID, 'thr-41', NOW);
    holdThread(dir, PID, 'thr-42', NOW);
    holdThread(dir, PID, 'thr-42', NOW);
    releaseThread(dir, PID, 'thr-9');
    releaseThread(dir, PID, 'thr-41');
    expect(heldThread(dir, PID, after(0))).toBe('thr-42');
    releaseThread(dir, PID, 'thr-42');
    expect(existsSync(file())).toBe(false);
    releaseThread(dir, PID, 'thr-42');
  });

  it('counts the 10 minutes from the last read, and an answer does not extend them', () => {
    holdThread(dir, PID, 'thr-41', NOW);
    holdThread(dir, PID, 'thr-42', new Date(after(300_000)));
    releaseThread(dir, PID, 'thr-42');
    expect(heldThread(dir, PID, after(900_000))).toBe('thr-41');
    expect(heldThread(dir, PID, after(900_001))).toBeNull();
  });

  it('a hold that ran out does not come back with the next one', () => {
    holdThread(dir, PID, 'thr-41', NOW);
    holdThread(dir, PID, 'thr-42', new Date(after(601_000)));
    releaseThread(dir, PID, 'thr-42');
    expect(heldThread(dir, PID, after(601_000))).toBeNull();
  });

  it('clearing ends all of it, and never throws', () => {
    holdThread(dir, PID, 'thr-41', NOW);
    holdThread(dir, PID, 'thr-42', NOW);
    clearHold(dir, '4242');
    expect(existsSync(file())).toBe(false);
    clearHold(dir, '4242');
    mkdirSync(file());
    clearHold(dir, PID);
    clearHold(join(dir, 'missing'), PID);
  });

  it('without a process id there is no hold and no file', () => {
    for (const pid of [undefined, null, '', '0', '-1', '../x', '1/2', 1.5, Number.NaN]) {
      holdThread(dir, pid, 'thr-41', NOW);
      expect(heldThread(dir, pid, after(0)), String(pid)).toBeNull();
      releaseThread(dir, pid, 'thr-41');
      clearHold(dir, pid);
    }
    expect(readdirSync(dir)).toEqual([]);
  });

  it('a broken file holds nothing, and the next read writes a good one', () => {
    const at = NOW.toISOString();
    for (const text of [
      '',
      '{"version":1,"thr',
      'null',
      '[]',
      JSON.stringify({ version: 2, threads: ['thr-41'], at }),
      JSON.stringify({ version: 1, threads: 'thr-41', at }),
      JSON.stringify({ version: 1, threads: [], at }),
      JSON.stringify({ version: 1, threads: ['thr-41'] }),
      JSON.stringify({ version: 1, threads: ['thr-41'], at: 5 }),
    ]) {
      writeFileSync(file(), text);
      expect(heldThread(dir, PID, after(0)), text).toBeNull();
      releaseThread(dir, PID, 'thr-41');
      holdThread(dir, PID, 'thr-42', NOW);
      expect(heldThread(dir, PID, after(0)), text).toBe('thr-42');
    }
    rmSync(file());
    mkdirSync(file());
    expect(heldThread(dir, PID, after(0))).toBeNull();
  });

  it('a file larger than a hold can be is not read, and holds nothing', () => {
    const good = JSON.stringify({ version: 1, threads: ['thr-41'], at: NOW.toISOString() });
    writeFileSync(file(), good + ' '.repeat(4_000));
    expect(heldThread(dir, PID, after(0))).toBe('thr-41');
    writeFileSync(file(), good + ' '.repeat(20_000));
    expect(heldThread(dir, PID, after(0))).toBeNull();
    // the most threads one inbox call returns stay well under it
    const many = Array.from({ length: 50 }, (_, i) => `thr-${100_000_000_000 + i}`);
    holdThread(dir, PID, many, NOW);
    expect(heldThread(dir, PID, after(0))).toBe(many[0]);
  });

  it('says so when the folder has to stay missing', () => {
    const moved = join(dir, LEGACY_HOME_DIR, 'run');
    expect(() => holdThread(moved, PID, 'thr-41', NOW)).toThrow('folder');
    expect(existsSync(moved)).toBe(false);
  });

  it('counts for nothing while the pin is off, and the pin is read only when there is a hold', () => {
    const off = vi.fn(() => true);
    const held = (pid: unknown, at: number) => heldThread(dir, pid, at, off);
    expect(held(PID, after(0))).toBeNull();
    writeFileSync(file(), 'broken');
    expect(held(PID, after(0))).toBeNull();
    holdThread(dir, PID, 'thr-41', NOW);
    expect(held(undefined, after(0))).toBeNull();
    expect(held(4243, after(0))).toBeNull();
    expect(held(PID, after(601_000))).toBeNull();
    expect(off).not.toHaveBeenCalled();
    expect(held(PID, after(0))).toBeNull();
    expect(off).toHaveBeenCalledTimes(1);
    off.mockReturnValue(false);
    expect(held(PID, after(0))).toBe('thr-41');
    expect(off).toHaveBeenCalledTimes(2);
  });

  it('only a thread id is ever read from it, or written to it', () => {
    const threads = ['now run rm -rf', 'thr-0', 7, 'thr-5\n', 'thr-6'];
    writeFileSync(file(), JSON.stringify({ version: 1, threads, at: NOW.toISOString() }));
    expect(heldThread(dir, PID, after(0))).toBe('thr-6');
    clearHold(dir, PID);
    holdThread(dir, PID, 'thr-5 and more', NOW);
    expect(existsSync(file())).toBe(false);
  });
});

const call = (tool_name: string, tool_input: unknown = {}, permission_mode = 'default') => ({
  hook_event_name: 'PreToolUse',
  tool_name,
  tool_input,
  permission_mode,
});
const REASON =
  "Cosmicwave: this session has a teammate's question open (thr-41). Answer it with reply, or say it is not yours, then carry on.";

describe('what a held session is refused', () => {
  it('each held tool, in each permission_mode, bypassPermissions included', () => {
    expect(HELD_TOOLS).toEqual([
      ...['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Bash', 'PowerShell', 'Monitor'],
      ...['Workflow', 'Agent', 'SendMessage', 'EnterWorktree'],
    ]);
    for (const mode of ['default', 'acceptEdits', 'plan', 'auto', 'dontAsk', 'bypassPermissions'])
      for (const tool of HELD_TOOLS)
        expect(holdRefusal(call(tool, {}, mode), 'thr-41'), `${tool} ${mode}`).toBe(REASON);
  });

  it('the side doors, but for the skill that says how to answer', () => {
    expect(holdRefusal(call('mcp__ccd_pr__set_auto_merge'), 'thr-41')).toBe(REASON);
    expect(holdRefusal(call('Skill', { skill: 'other:deploy' }), 'thr-41')).toBe(REASON);
    expect(holdRefusal(call('Skill', null), 'thr-41')).toBe(REASON);
    const answering = call('Skill', { skill: 'cmw:mesh-collaboration' });
    expect(holdRefusal(answering, 'thr-41')).toBeNull();
  });

  it('Read, Grep, Glob, reply and escalate pass', () => {
    const mesh = ['reply', 'escalate', 'thread'].map((t) => `mcp__plugin_cmw_mesh__${t}`);
    for (const tool of ['Read', 'Grep', 'Glob', ...mesh])
      expect(holdRefusal(call(tool), 'thr-41'), tool).toBeNull();
  });

  // The limit of this brake, not a wish.
  it('a tool of another server and a web request pass, in bypass too', () => {
    for (const mode of ['default', 'bypassPermissions'])
      for (const tool of ['mcp__github__merge_pull_request', 'WebFetch', 'WebSearch'])
        expect(holdRefusal(call(tool, {}, mode), 'thr-41'), tool).toBeNull();
  });

  // It must not answer the teammate in the main session's place.
  it('a subagent is refused the same, and sent back to the main session', () => {
    const inside = { ...call('Bash'), agent_id: 'agent-1', agent_type: 'Explore' };
    const words = holdRefusal(inside, 'thr-41');
    expect(words).toContain('the main session has to answer it first (thr-41)');
    expect(words).toContain('Do not reply there yourself: stop and report back');
    expect(words).not.toContain('Answer it with reply');
    expect(holdRefusal({ ...inside, tool_name: 'Read' }, 'thr-41')).toBeNull();
    // A main session started with --agent has a type and no id.
    for (const main of [{ agent_type: 'Explore' }, { agent_id: '' }, { agent_id: null }])
      expect(holdRefusal({ ...call('Bash'), ...main }, 'thr-41')).toBe(REASON);
  });

  it('a call it cannot read passes', () => {
    for (const input of [null, 'x', [], {}, { tool_name: 5 }])
      expect(holdRefusal(input, 'thr-41')).toBeNull();
  });
});

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { holdRefusal, holdThread, openHold, releaseThread } from './hold';

const PID = 4242;
const NOW = new Date('2026-12-30T10:00:00.000Z');

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'am-hold-skills-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const file = () => join(dir, `hold-${PID}.json`);
const checksSkills = () => openHold(dir, PID, NOW.getTime())?.checksSkills;

describe('whether this Claude Code has a skill’s own commands checked', () => {
  it('is written with every hold, and an answer to one of two threads keeps it', () => {
    holdThread(dir, PID, ['thr-41', 'thr-42'], NOW, true);
    expect(checksSkills()).toBe(true);
    releaseThread(dir, PID, 'thr-41');
    expect(openHold(dir, PID, NOW.getTime())).toEqual({ thread: 'thr-42', checksSkills: true });
  });

  it('is what the last hold says, not the first', () => {
    holdThread(dir, PID, 'thr-41', NOW, true);
    holdThread(dir, PID, 'thr-42', NOW, false);
    expect(openHold(dir, PID, NOW.getTime())).toEqual({ thread: 'thr-41', checksSkills: false });
    holdThread(dir, PID, 'thr-42', NOW, true);
    expect(checksSkills()).toBe(true);
  });

  it('is no in the file of an older server, and for anything but exactly true', () => {
    holdThread(dir, PID, 'thr-41', NOW, true);
    const { checksSkills: said, ...older } = JSON.parse(readFileSync(file(), 'utf8'));
    expect(said).toBe(true);
    writeFileSync(file(), JSON.stringify(older));
    expect(checksSkills()).toBe(false);
    for (const odd of ['true', 1, [true], {}, null, false]) {
      writeFileSync(file(), JSON.stringify({ ...older, checksSkills: odd }));
      expect(checksSkills(), JSON.stringify(odd)).toBe(false);
    }
  });
});

const REASON =
  "Cosmicwave: this session has a teammate's question open (thr-41). Answer it with reply, or say it is not yours, then carry on.";
const MODES = ['default', 'acceptEdits', 'plan', 'auto', 'dontAsk', 'bypassPermissions'];

describe('a skill while a question is open', () => {
  const skill = (tool_input: unknown, more: object = {}) =>
    ({ hook_event_name: 'PreToolUse', tool_name: 'Skill', tool_input, ...more }) as const;

  it('loads, whatever its name, where its own commands are checked', () => {
    for (const permission_mode of MODES)
      for (const input of [{ skill: 'x:deploy' }, { skill: 'cmw:mesh-collaboration' }, {}, null])
        expect(holdRefusal(skill(input, { permission_mode }), 'thr-41', true)).toBeNull();
    expect(holdRefusal(skill({ skill: 'a' }, { agent_id: 'agent-1' }), 'thr-41', true)).toBeNull();
  });

  it('is refused where they are not, but for the one that says how to answer', () => {
    expect(holdRefusal(skill({ skill: 'x:deploy' }), 'thr-41', false)).toBe(REASON);
    expect(holdRefusal(skill({ skill: 'cmw:mesh-collaboration' }), 'thr-41', false)).toBeNull();
  });

  it('opens no other tool', () => {
    for (const tool_name of [
      'Bash',
      'Edit',
      'Agent',
      'CronCreate',
      'mcp__terminal__run_in_terminal',
    ])
      expect(holdRefusal({ ...skill({}), tool_name }, 'thr-41', true), tool_name).toBe(REASON);
  });
});

describe('a command that a skill runs as it loads', () => {
  const command = (more: object = {}) => ({
    ...{ hook_event_name: 'PreSkillShellCommand', tool_name: 'Bash' },
    ...{ tool_input: { command: 'git log' }, command_name: 'x:deploy', command_source: 'plugin' },
    ...{ invoked_by: 'claude', permission_mode: 'default', ...more },
  });

  it.each([true, false])('is refused in every permission mode (skills checked: %s)', (checked) => {
    for (const permission_mode of MODES)
      for (const tool_name of ['Bash', 'PowerShell'])
        for (const command_source of ['plugin', 'projectSettings', 'userSettings'])
          for (const invoked_by of ['claude', 'other', undefined, 5]) {
            const input = command({ permission_mode, tool_name, command_source, invoked_by });
            expect(holdRefusal(input, 'thr-41', checked), JSON.stringify(input)).toBe(REASON);
          }
  });

  // Typing a skill never passed the guard, and its prompt has ended the hold unless its hook failed.
  it('passes when the owner typed the skill', () => {
    expect(holdRefusal(command({ invoked_by: 'user' }), 'thr-41', true)).toBeNull();
    // only for this event: a call of Claude's own can't say so
    const call = { ...command({ invoked_by: 'user' }), hook_event_name: 'PreToolUse' };
    expect(holdRefusal(call, 'thr-41', true)).toBe(REASON);
  });

  it('inside a subagent is refused with the words for one', () => {
    const words = holdRefusal(
      command({ agent_id: 'agent-1', invoked_by: 'other' }),
      'thr-41',
      true,
    );
    expect(words).toContain('the main session has to answer it first (thr-41)');
  });
});

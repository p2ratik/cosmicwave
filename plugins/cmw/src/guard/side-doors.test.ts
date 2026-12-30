import { describe, expect, it } from 'vitest';
import { isSideDoor, sideDoor } from './side-doors';
import { SIDE_CALLS } from './side-doors.fixture';

describe('sideDoor', () => {
  it.each(SIDE_CALLS)('%s %j is one', (tool, args) => {
    expect(sideDoor(tool, args)).toBe(true);
    expect(isSideDoor(tool)).toBe(true);
  });

  it.each([
    // reading the terminal, and the app's own task list
    'mcp__terminal__read_terminal',
    'mcp__terminal__list_terminal_tabs',
    'mcp__ccd_turn__update_tasks',
    // the limit: other servers and web requests, and the rest of the browser
    'mcp__github__merge_pull_request',
    'mcp__other__mcp__terminal__run_in_terminal',
    'mcp__Claude_Browser__navigate',
    'mcp__Claude_Browser__preview_start_log',
    'mcp__plugin_cmw_mesh__reply',
    'WebFetch',
    'Read',
    'CronList',
    'SkillX',
    'Bash',
  ])('%s is none', (tool) => {
    expect(sideDoor(tool, {})).toBe(false);
    expect(isSideDoor(tool)).toBe(false);
  });

  it('a longer name than a passing one is no passing one', () => {
    expect(sideDoor('mcp__terminal__read_terminal_and_run', {})).toBe(true);
    expect(sideDoor('mcp__ccd_turn_x__run', {})).toBe(true);
  });

  it('cmw:mesh-collaboration loads: it says how to answer', () => {
    expect(sideDoor('Skill', { skill: 'cmw:mesh-collaboration' })).toBe(false);
    expect(isSideDoor('Skill')).toBe(true);
  });
});

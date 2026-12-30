import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ALL_TOOLS } from './tools/registry';

const SKILL = readFileSync(join(import.meta.dirname, '../skills/hand-over/SKILL.md'), 'utf8');

describe('the /cmw:hand-over skill', () => {
  it('is user-only and pre-approves no tool', () => {
    const frontmatter = SKILL.split('---')[1] ?? '';
    expect(frontmatter).toContain('disable-model-invocation: true');
    expect(frontmatter).not.toContain('allowed-tools');
  });

  it("only repeats the hook's line, and says what to do when there is none", () => {
    const flat = SKILL.replace(/\s+/g, ' ');
    expect(flat).toContain('Repeat that line to the user and do nothing else');
    expect(flat).toContain('The pin was not changed. Type the command alone, by hand.');
    expect(SKILL).not.toContain('hand-over.json');
  });

  // The hook alone changes the pin: a tool would be something a teammate's text could ask for.
  it('no tool in ALL_TOOLS names it', () => {
    for (const tool of ALL_TOOLS) {
      expect(`${tool.name} ${tool.description}`, tool.name).not.toMatch(
        /\bpin\b|cmw:hand-over|hand-over\.json/i,
      );
    }
  });
});

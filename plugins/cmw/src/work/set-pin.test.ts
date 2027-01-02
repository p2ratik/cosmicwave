import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LEGACY_HOME_DIR } from '@cosmicwave/common/mesh-home';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { setPin } from './set-pin';

let home: string;
const file = () => join(home, '.cosmicwave', 'hand-over.json');
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'cmw-set-pin-'));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const ENV = { CLAUDE_PLUGIN_OPTION_AGENT_ID: 'bob-agent' };
const type = (prompt: string, env: NodeJS.ProcessEnv = ENV) => setPin(prompt, env, home);

const HELD = 'Questions under a thread that a session already holds still reach it.';
const PINNED = `this laptop's hand-over pin is off: your mesh window hands no teammate's question to your other sessions. ${HELD} A question handed over before is stopped if its pointer has not been sent yet; one already sent is not called back.`;
const OFF = `${PINNED} Until the pin is changed, the plugin refuses a session nothing because of a teammate's question.`;
const ANSWER = `this laptop's hand-over pin is answer: your mesh window may hand your other sessions questions, if the team's level allows it, and nothing else. ${HELD}`;
const NONE =
  "this laptop has no hand-over pin: the team's level decides what your mesh window hands to your other sessions.";

it('says what now holds, and what does not change', () => {
  expect(type('/cmw:hand-over off')).toEqual({ text: `Cosmicwave: ${OFF}`, note: 'pin_set' });
  expect(type('/cmw:hand-over answer\n')).toEqual({
    text: `Cosmicwave: ${ANSWER}`,
    note: 'pin_set',
  });
  expect(readFileSync(file(), 'utf8')).toContain('"answer"');
  expect(type('/cmw:hand-over follow')).toEqual({ text: `Cosmicwave: ${NONE}`, note: 'pin_set' });
  expect(existsSync(file())).toBe(false);
});

it('leaves an ordinary prompt alone', () => {
  type('/cmw:hand-over off');
  expect(type('type /cmw:hand-over follow')).toBeNull();
  expect(readFileSync(file(), 'utf8')).toContain('"off"');
});

it('changes nothing in the mesh window, and says so', () => {
  type('/cmw:hand-over off');
  expect(type('/cmw:hand-over follow', { ...ENV, COSMICWAVE_MESH_WINDOW: 'x' })).toEqual({
    text: "Cosmicwave: this laptop's hand-over pin was not changed: the mesh window can't change it. Type the command in another session.",
    note: null,
  });
  expect(readFileSync(file(), 'utf8')).toContain('"off"');
});

it('changes nothing where no agent is set up, and says so', () => {
  expect(type('/cmw:hand-over off', {})).toEqual({
    text: "Cosmicwave: this laptop's hand-over pin was not changed: no agent is set up here.",
    note: null,
  });
  expect(existsSync(join(home, '.cosmicwave'))).toBe(false);
});

it('changes nothing while the folder has its old name, and says so', () => {
  mkdirSync(join(home, LEGACY_HOME_DIR));
  writeFileSync(join(home, LEGACY_HOME_DIR, 'agent.json'), '{"agentId":"bob-agent"}');
  expect(type('/cmw:hand-over off', {})).toEqual({
    text: `Cosmicwave: this laptop's hand-over pin was not changed: its folder is still ~/${LEGACY_HOME_DIR}, not ~/.cosmicwave.`,
    note: null,
  });
  expect(existsSync(join(home, '.cosmicwave'))).toBe(false);
});

it('says so when the disk refuses, and what still holds', () => {
  // A folder in the file's place can neither be replaced nor removed. It counts as off for handing
  // over, but ends no hold.
  mkdirSync(file(), { recursive: true });
  for (const word of ['answer', 'follow']) {
    expect(type(`/cmw:hand-over ${word}`)).toEqual({
      text: `Cosmicwave: this laptop's hand-over pin was not changed: its file could not be changed. What still holds: ${PINNED}`,
      note: null,
    });
  }
});

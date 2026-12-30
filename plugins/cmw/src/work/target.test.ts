import { describe, expect, it } from 'vitest';
import type { LocalSession } from '../relay/local-session';
import type { Facts } from './records';
import { ago, CONVERSATION, facts } from './records.fixture';
import { ACCEPT_ONLY_MODES, mayReceive, refusalOf, stateOf, TARGET_MODES } from './target';

const record = (change: Partial<LocalSession> = {}): LocalSession => ({
  ...{ agentId: 'bob-agent', prefix: 'mesh', hubSessionId: 's-aaaaaaaaaaaa', uds: 'uds:x' },
  ...{ claudePid: 4242, claudeSessionId: CONVERSATION, projectDir: '/work/app' },
  ...{ relay: true, used: false, threads: 0, from: [], updatedAt: ago(10_000) },
  ...change,
});
const OTHER = CONVERSATION.replace('0b', '0a');
const inMode = (mode: string | null) => facts({ mode });

describe('stateOf', () => {
  const at = { alive: true, accepts: false };
  const open = { state: 'open', why: null };
  const closed = { state: 'closed', why: null };
  const unreachable = (why: RegExp) => ({ state: 'unreachable', why: expect.stringMatching(why) });

  it.each(TARGET_MODES)('a session in mode %s is open, wherever messages are accepted', (mode) => {
    expect(stateOf(inMode(mode), record(), at)).toEqual(open);
    expect(stateOf(inMode(mode), record(), { ...at, accepts: true })).toEqual(open);
  });

  it.each(ACCEPT_ONLY_MODES)('one in %s is open only where messages are accepted', (mode) => {
    expect(stateOf(inMode(mode), record(), at)).toEqual(unreachable(/bypass.*accept/));
    expect(stateOf(inMode(mode), record(), { ...at, accepts: true })).toEqual(open);
  });

  it.each([true, false])('any other mode is not asked (messages accepted: %s)', (accepts) => {
    for (const mode of ['plan', 'dontAsk', 'manual', 'Default', 'constructor']) {
      const state = stateOf(inMode(mode), record(), { ...at, accepts });
      expect(state, mode).toEqual(unreachable(/permission mode/));
      expect(state.why).not.toContain(mode);
    }
  });

  it('a mode counts only for the process it was seen in', () => {
    const resumed = facts({ mode: 'default', modePid: 7 });
    expect(stateOf(resumed, record(), at)).toEqual(unreachable(/no prompt/));
    expect(stateOf(inMode(null), record(), at)).toEqual(unreachable(/no prompt/));
  });

  it.each<[string, Partial<Facts>, LocalSession | null, boolean]>([
    ['its end was recorded', { endedAt: ago(1000) }, record(), true],
    ['its end was recorded, and it has no record', { endedAt: ago(1000) }, null, true],
    ['its process is gone', {}, record(), false],
    ['its process went on to another conversation', {}, record({ claudeSessionId: OTHER }), true],
  ])('closed: %s', (_what, change, rec, alive) => {
    expect(stateOf(facts(change), rec, { ...at, alive })).toEqual(closed);
  });

  it.each<[string, LocalSession | null, RegExp]>([
    ['no record', null, /no fresh record/],
    ["another process's record", record({ claudePid: 7 }), /another process/],
    [
      "another process's record, on another conversation",
      record({ claudePid: 7, claudeSessionId: OTHER }),
      /another process/,
    ],
    ['a conversation not known yet', record({ claudeSessionId: null }), /conversation/],
    ['its relay turned off', record({ relay: false }), /relay/],
  ])('cannot be reached: %s', (_what, rec, why) => {
    expect(stateOf(facts(), rec, at)).toEqual(unreachable(why));
  });
});

describe('mayReceive', () => {
  const rootOf = (folder: string) => (folder.startsWith('/work/app') ? '/work/app' : null);
  const ctx = { project: '/work/app', rootOf, alive: true, accepts: false, pin: null };

  it('a session of the same project, wherever in it, with no pin or one that allows answers', () => {
    expect(mayReceive(facts(), record(), ctx)).toBe(true);
    expect(mayReceive(facts(), record(), { ...ctx, pin: 'answer' })).toBe(true);
    const worktree = '/work/app/.claude/worktrees/x';
    expect(mayReceive(facts({ folder: worktree }), record({ projectDir: worktree }), ctx)).toBe(
      true,
    );
  });

  it.each<[string, string, Partial<Facts>, Partial<LocalSession>, Partial<typeof ctx> | object]>([
    ['the pin is off', 'pin', {}, {}, { pin: 'off' }],
    ['the window is in another project', 'project', {}, {}, { project: '/work/web' }],
    ['the window is in no project', 'project', {}, {}, { project: null }],
    ['no folder is in a project', 'project', {}, {}, { project: null, rootOf: () => null }],
    ['the record names another project', 'project', {}, { projectDir: '/work/web' }, {}],
    ['the facts name another project', 'project', { folder: '/work/web' }, {}, {}],
    ['roots that differ in case', 'project', {}, {}, { project: '/work/App' }],
    ['it is closed', 'closed', { endedAt: ago(1000) }, {}, {}],
    ['it cannot be reached', 'unreachable', { mode: 'plan' }, {}, {}],
  ])('not when %s', (_what, check, f, r, c) => {
    const args = [facts(f), record(r), { ...ctx, ...c }] as const;
    expect(refusalOf(...args)).toBe(check);
    expect(mayReceive(...args)).toBe(false);
  });
});

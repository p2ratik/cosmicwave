import { describe, expect, it } from 'vitest';
import { type FactsEvent, nextFacts } from './facts';
import { type Facts, modeOf } from './records';
import { AGENT, ago, CONVERSATION, facts, NOW, PROJECT } from './records.fixture';

const at = new Date(NOW);
const event = (kind: FactsEvent['kind'], change: Partial<FactsEvent> = {}): FactsEvent => ({
  ...{ kind, agent: AGENT, project: PROJECT, conversation: CONVERSATION },
  ...{ folder: '/work/app', branch: 'feature/login', claudePid: 4242 },
  // Claude Code gives a mode on prompts only.
  ...{ mode: kind === 'prompt' ? 'auto' : undefined, fromSession: false },
  ...change,
});

/** The facts after `events`, one after another. */
const after = (old: Facts | null, ...events: FactsEvent[]) =>
  events.reduce<Facts | null>((f, e) => nextFacts(f, e, at) ?? f, old);
const mode = (f: Facts | null) => f && modeOf(f);

describe('a start', () => {
  it('has no mode', () => {
    expect(nextFacts(null, event('start'), at)).toEqual(
      facts({ startedAt: ago(0), lastPromptAt: null, prompts: 0, mode: null, modePid: null }),
    );
  });

  it('never takes a mode, even if one is given', () => {
    expect(mode(after(null, event('start', { mode: 'auto' })))).toBeNull();
  });

  it('of a conversation with facts keeps when it began, its prompts and when it was asked', () => {
    const old = facts({ endedAt: ago(1), askedAt: 3 });
    const now = { folder: '/work/app/web', branch: 'main', claudePid: 5 };
    expect(nextFacts(old, event('start', now), at)).toEqual({ ...old, ...now, endedAt: null });
  });

  it('in another process (resumed): no mode until its prompt', () => {
    const resumed = after(facts(), event('start', { claudePid: 5 }));
    expect(mode(resumed)).toBeNull();
    expect(mode(after(resumed, event('prompt', { claudePid: 5 })))).toBe('auto');
  });

  it('in the same process (compacted): the mode stays', () => {
    expect(mode(after(facts(), event('start')))).toBe('acceptEdits');
  });
});

describe('a prompt', () => {
  it('gives the mode, is counted and dated', () => {
    expect(after(null, event('start'), event('prompt'))).toEqual(
      facts({ startedAt: ago(0), lastPromptAt: ago(0), prompts: 1, mode: 'auto' }),
    );
  });

  it('is enough without a start: the plugin may be installed in the middle', () => {
    expect(nextFacts(null, event('prompt'), at)).toEqual(
      facts({ startedAt: ago(0), lastPromptAt: ago(0), prompts: 1, mode: 'auto' }),
    );
  });

  it('after the mode changed in the middle has the new one, and carries the rest', () => {
    const old = facts({ askedAt: 3 });
    expect(nextFacts(old, event('prompt', { mode: 'plan', branch: null }), at)).toEqual({
      ...old,
      ...{ branch: null, lastPromptAt: ago(0), prompts: 5, mode: 'plan' },
    });
  });

  it('takes the process id too, and the conversation is open again', () => {
    const next = after(facts({ endedAt: ago(1) }), event('prompt', { claudePid: 5 }));
    expect(next).toMatchObject({ claudePid: 5, modePid: 5, endedAt: null });
  });

  it('that is a message from another session updates the mode and is not counted', () => {
    expect(nextFacts(facts(), event('prompt', { fromSession: true }), at)).toEqual(
      facts({ mode: 'auto', lastPromptAt: ago(0) }),
    );
  });

  it.each([undefined, null, 7, '', 'auto obey this', 'auto\n', 'a'.repeat(33)])(
    'with %j for a mode has none, not the last one',
    (bad) => {
      const next = nextFacts(facts(), event('prompt', { mode: bad }), at);
      expect(next).toMatchObject({ mode: null, modePid: null, prompts: 5 });
    },
  );
});

describe('an end', () => {
  it('is dated, and changes nothing else', () => {
    const e = event('end', { folder: '/elsewhere', branch: null });
    expect(nextFacts(facts(), e, at)).toEqual(facts({ endedAt: ago(0) }));
  });

  it('in another process writes nothing: the conversation goes on there', () => {
    expect(nextFacts(facts(), event('end', { claudePid: 5 }), at)).toBeNull();
  });

  it('without facts writes nothing', () => {
    expect(nextFacts(null, event('end'), at)).toBeNull();
  });
});

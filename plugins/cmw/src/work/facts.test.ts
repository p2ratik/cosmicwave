import { describe, expect, it } from 'vitest';
import { type FactsEvent, nextFacts, withModeOf } from './facts';
import { type Facts, modeOf } from './records';
import { AGENT, ago, CONVERSATION, facts, NOW, PROJECT } from './records.fixture';

const at = new Date(NOW);
const event = (kind: FactsEvent['kind'], change: Partial<FactsEvent> = {}): FactsEvent => ({
  ...{ kind, agent: AGENT, project: PROJECT, conversation: CONVERSATION },
  ...{ folder: '/work/app', branch: 'feature/login', claudePid: 4242 },
  // Claude Code gives a mode on prompts only.
  ...{ mode: kind === 'prompt' ? 'auto' : undefined, fromSession: false, source: undefined },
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
    const unknown = { mode: null, modePid: null };
    expect(nextFacts(old, event('start', now), at)).toEqual({
      ...{ ...old, ...now, ...unknown, endedAt: null },
    });
  });

  it.each([5, 4242])(
    'resumed in process %i, another or the same: no mode until its prompt',
    (claudePid) => {
      const resumed = after(facts(), event('start', { claudePid, source: 'resume' }));
      expect(resumed).toMatchObject({ mode: null, modePid: null });
      expect(mode(after(resumed, event('prompt', { claudePid })))).toBe('auto');
    },
  );

  it('after a compaction: the mode stays', () => {
    expect(mode(after(facts(), event('start', { source: 'compact' })))).toBe('acceptEdits');
  });

  it('said to be a compaction, but in another process: no mode', () => {
    const e = event('start', { source: 'compact', claudePid: 5 });
    expect(mode(after(facts(), e))).toBeNull();
  });

  it.each(['startup', 'clear', 'something new', undefined, 7])(
    'with source %j: no mode',
    (source) => {
      expect(mode(after(facts(), event('start', { source })))).toBeNull();
    },
  );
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

describe('withModeOf', () => {
  const started = facts({ mode: null, modePid: null });

  it('gives the mode of the conversation its process left, and nothing else of it', () => {
    const left = facts({ mode: 'plan', prompts: 9, folder: '/work/web', endedAt: ago(1) });
    expect(withModeOf(left, null, started, 'clear')).toEqual(facts({ mode: 'plan' }));
  });

  it.each<[string, Facts | null]>([
    ['there is none', null],
    ['another process went on with it', facts({ claudePid: 5, modePid: 5 })],
    ['its mode is not known', facts({ mode: null, modePid: null })],
    ['its mode was seen in another process', facts({ modePid: 5 })],
  ])('gives nothing when %s', (_what, left) => {
    expect(withModeOf(left, facts(), started, 'clear')).toEqual(started);
    expect(withModeOf(left, facts(), started, 'resume')).toEqual(started);
  });
});

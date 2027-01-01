// What the team's hand-over level changes in the instructions: nothing below `work`.
import type { RpcResult } from '@cosmicwave/protocol';
import { expect, it } from 'vitest';
import { ANSWER_ONLY_RULE } from './hook/prompt';
import { buildInstructions, MAX_INSTRUCTIONS } from './instructions';

const git = {
  ...{ integrationBranch: 'agents', protectedBranches: ['main'] },
  ...{ branchTemplate: 'agent/{owner}/{task}-{slug}', agentsMayMergeInto: ['agents'] },
};

function at(level?: 'off' | 'answer' | 'work', meshWindow = false, instructions = 'Be kind.') {
  const hello = {
    self: { id: 'bob-agent', kind: 'agent', displayName: "Bob's Claude", owner: 'bob' },
    mesh: { name: 'acme', prefix: 'mesh' },
    policy: { instructions, git, ...(level && { handOver: { level } }) },
    ...{ unreadThreads: 2, sessionId: 's-000000000001', reclaimed: [] },
  } as unknown as RpcResult<'session.hello'>;
  return buildInstructions({ agentId: 'bob-agent', hello, problems: [], meshWindow });
}

it('off and answer change nothing', () => {
  for (const meshWindow of [false, true]) {
    for (const level of ['off', 'answer'] as const) {
      expect(at(level, meshWindow)).toBe(at(undefined, meshWindow));
    }
    expect(at('answer', meshWindow)).not.toContain('hand-over level');
  }
});

it('work is named to every session, and a private one hears that a task is its to do', () => {
  for (const meshWindow of [false, true]) {
    const before = at('answer', meshWindow).split('\n');
    const added = at('work', meshWindow)
      .split('\n')
      .filter((l) => !before.includes(l));
    expect(added).toHaveLength(meshWindow ? 1 : 2);
    expect(added.at(-1)).toMatch(/^- A private session \(never activated\) reads/);
    expect(added.at(-1)).toContain(
      "The team's hand-over level is work: the window may also hand it a teammate's task, which it then does itself.",
    );
  }
  const pointer = at('work').split('\n\n')[2];
  expect(pointer).toContain("a teammate's question or a teammate's task");
  expect(pointer).toContain(ANSWER_ONLY_RULE);
  expect(pointer).toContain('A task is yours to do');
});

it('each level leaves the instructions within the limit', () => {
  const long = 'Escalate crucial decisions to dana. '.repeat(300);
  for (const level of ['off', 'answer', 'work'] as const) {
    for (const meshWindow of [false, true]) {
      const text = at(level, meshWindow, long);
      expect(text.length).toBeLessThanOrEqual(MAX_INSTRUCTIONS);
      expect(text).toContain('policy truncated');
    }
  }
});

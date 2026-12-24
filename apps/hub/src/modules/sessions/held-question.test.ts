import { describe, expect, it } from 'vitest';
import { heldQuestion } from './held-question';

const conversation = { kind: 'conversation' } as const;
const ask = { kind: 'ask', from: { kind: 'agent' }, trust: 'team' } as const;

describe('heldQuestion', () => {
  it("is true for a conversation opened by a teammate's or a human's ask", () => {
    expect(heldQuestion(conversation, ask)).toBe(true);
    expect(heldQuestion(conversation, { ...ask, from: { kind: 'human' } })).toBe(true);
  });

  it('is false for a broadcast, a reply or any opening that is not an ask', () => {
    for (const kind of ['broadcast', 'reply', 'task', 'review', 'event', 'system'] as const) {
      expect(heldQuestion(conversation, { ...ask, kind })).toBe(false);
    }
  });

  it('is false for task, planning, escalation and event threads', () => {
    for (const kind of ['task', 'planning', 'escalation', 'event'] as const) {
      expect(heldQuestion({ kind }, ask)).toBe(false);
    }
  });

  it('is false for external content and for a service sender', () => {
    expect(heldQuestion(conversation, { ...ask, trust: 'external' })).toBe(false);
    expect(heldQuestion(conversation, { ...ask, from: { kind: 'service' } })).toBe(false);
  });
});

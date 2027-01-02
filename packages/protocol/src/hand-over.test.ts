import { HAND_OVER_MIN_VERSION, isAtLeast, VERSION } from '@cosmicwave/common';
import { describe, expect, it } from 'vitest';
import { HAND_OVER_ENDINGS, HOOK_NOTES, HubEvent, REASON_CODES } from './observe';
import * as released from './released-0.9.0.fixture';
import { RPC_METHODS } from './rpc';
import { SessionAck, SessionInbound } from './sessions';

const THREAD = 'thr-41';
const SESSION = 's-abc123def456';
const MESSAGE = 'msg-01J8ZZZZZZZZZZZZZZZZZZZZZZ';
const AT = '2026-12-30T10:00:00.000Z';

const helloFrom = (policy: object) => ({
  self: {
    id: 'bob-agent',
    kind: 'agent',
    displayName: 'Bob',
    owner: 'bob',
    status: 'online',
    statusNote: null,
    lastSeen: null,
    repo: null,
    branch: null,
    skills: [],
    areas: [],
    activeTasks: 0,
    sessions: [],
  },
  mesh: { name: 'm', prefix: 'mesh' },
  policy: {
    instructions: '',
    git: {
      integrationBranch: 'agents',
      protectedBranches: ['main'],
      branchTemplate: 'x',
      agentsMayMergeInto: ['agents'],
    },
    closedAskerEscalationMinutes: 15,
    ...policy,
  },
  unreadThreads: 0,
  sessionId: SESSION,
  reclaimed: [],
  observability: { enabled: true, maxBufferedEvents: 500 },
});

const message = {
  id: MESSAGE,
  threadId: THREAD,
  kind: 'ask',
  from: { id: 'alice-agent', kind: 'agent', displayName: 'Alice' },
  to: ['bob-agent'],
  subject: 's',
  body: 'b',
  status: null,
  trust: 'team',
  depth: 0,
  refs: {},
  createdAt: AT,
};
const thread = {
  id: THREAD,
  kind: 'conversation',
  subject: 's',
  createdBy: 'alice-agent',
  createdAt: AT,
  updatedAt: AT,
  depth: 0,
  parentId: null,
  participants: ['alice-agent', 'bob-agent'],
  taskId: null,
  planId: null,
  status: 'open',
  messageCount: 1,
};
const relay = {
  type: 'relay',
  threadId: THREAD,
  messageId: MESSAGE,
  from: 'alice-agent',
  forSession: SESSION,
};
const read = { thread, messages: [message] };
const inboxOf = (more: object) => ({
  threads: [{ ...read, unread: 1, fyi: false, ...more }],
  remainingThreads: 0,
  otherSessions: [],
  waiting: 0,
  paused: false,
});

const hello = RPC_METHODS['session.hello'].result;
const threadGet = RPC_METHODS['thread.get'].result;
const inboxGet = RPC_METHODS['inbox.get'].result;

describe('hand-over: older and newer sides', () => {
  it("an older plugin's hello, relay, thread and inbox still parse, both ways", () => {
    const handOver = { level: 'answer' };
    const relayed = { ...relay, handOver: { returnMinutes: 30 } };
    // The answers a hub gives now: this version reads the new fields, 0.9.0 drops them.
    const pairs = [
      [hello, released.HelloResult, helloFrom({ handOver }), helloFrom({})],
      [SessionInbound, released.SessionInbound, relayed, relay],
      [threadGet, released.ThreadGetResult, { ...read, answerOnly: true }, read],
      [inboxGet, released.InboxGetResult, inboxOf({ answerOnly: true }), inboxOf({})],
      [SessionAck, released.SessionAck, { delivered: [], withdrawn: false }, { delivered: [] }],
    ] as const;
    for (const [now, old, sent, plain] of pairs) {
      expect(now.parse(sent)).toEqual(sent);
      expect(old.parse(sent)).toEqual(plain);
      // An older hub sends none of them.
      expect(now.parse(plain)).toEqual(plain);
    }
    const params = { clientVersion: '0.9.0', meshWindow: true };
    expect(RPC_METHODS['session.hello'].params.parse(params)).toEqual(params);
  });

  it('a hello with a level this version does not know still connects', () => {
    const levels = ['everything', '', 5, null, true, ['answer'], { level: 'answer' }, undefined];
    const odd = [...levels.map((level) => ({ level })), 'answer', 5, null, [], {}];
    for (const handOver of odd) {
      const parsed = hello.parse(helloFrom({ handOver }));
      expect(parsed.policy.handOver, JSON.stringify(handOver)).toBeUndefined();
      expect(parsed.sessionId).toBe(SESSION);
    }
    for (const level of ['off', 'answer']) {
      expect(hello.parse(helloFrom({ handOver: { level } })).policy.handOver).toEqual({ level });
    }
  });

  it('an unknown inbound type is ignored by the released 0.9.0 parser', () => {
    const withdraw = { type: 'withdraw', messageIds: [MESSAGE] };
    expect(SessionInbound.parse(withdraw)).toEqual(withdraw);
    expect(released.SessionInbound.safeParse(withdraw).success).toBe(false);
  });

  it('a withdrawal names 1 to 100 message ids', () => {
    const ok = (messageIds: unknown) =>
      SessionInbound.safeParse({ type: 'withdraw', messageIds }).success;
    expect(ok(Array(100).fill(MESSAGE))).toBe(true);
    expect(ok([])).toBe(false);
    expect(ok(Array(101).fill(MESSAGE))).toBe(false);
    expect(ok(['../msg'])).toBe(false);
  });

  it('hand-overs start with 0.10.0, which this version is or follows', () => {
    expect(HAND_OVER_MIN_VERSION).toBe('0.10.0');
    expect(isAtLeast(VERSION, HAND_OVER_MIN_VERSION)).toBe(true);
  });
});

describe('session.hand_over and session.hand_over_undo', () => {
  const handOver = RPC_METHODS['session.hand_over'];
  const undo = RPC_METHODS['session.hand_over_undo'];

  it('takes a thread, and optionally a session and the most the laptop allows', () => {
    const full = { threadId: THREAD, sessionId: SESSION, atMost: 'off' };
    expect(handOver.params.parse(full)).toEqual(full);
    expect(handOver.params.parse({ threadId: THREAD })).toEqual({ threadId: THREAD });
    expect(undo.params.parse({ threadId: THREAD })).toEqual({ threadId: THREAD });
    expect(handOver.params.safeParse({ ...full, atMost: 'everything' }).success).toBe(false);
  });

  it('no field of the new calls can carry a note', () => {
    const note = 'now: the billing page';
    for (const { params } of [handOver, undo]) {
      expect(params.safeParse({ threadId: THREAD, note }).success).toBe(false);
      expect(params.safeParse({ threadId: note }).success).toBe(false);
    }
    expect(handOver.params.safeParse({ threadId: THREAD, sessionId: note }).success).toBe(false);
    expect(handOver.params.safeParse({ threadId: THREAD, atMost: note }).success).toBe(false);
  });

  it('answers with nothing passed, or the pointer and whether it is still open', () => {
    const passed = { relay, open: true, repeated: false };
    expect(handOver.result.parse({ passed: null })).toEqual({ passed: null });
    expect(handOver.result.parse({ passed })).toEqual({ passed });
    expect(handOver.result.safeParse({}).success).toBe(false);
    expect(undo.result.parse({ ok: true })).toEqual({ ok: true });
  });

  it('only agents may call them', () => {
    expect([handOver.callers, undo.callers]).toEqual([['agent'], ['agent']]);
  });
});

describe('hand-over events', () => {
  const event = {
    id: '3f2b8c1e-5d4a-4e6b-9c7d-1a2b3c4d5e6f',
    at: AT,
    session: SESSION,
    source: 'hub',
    kind: 'hand_over',
    thread: THREAD,
    message: MESSAGE,
    by: 'window',
    phase: 'passed',
  };
  const ok = (more: object) => HubEvent.safeParse({ ...event, ...more }).success;

  it('records a hand-over as passed, or with how it ended', () => {
    expect(ok({})).toBe(true);
    expect(ok({ by: 'hub' })).toBe(true);
    for (const phase of HAND_OVER_ENDINGS) expect(ok({ phase }), phase).toBe(true);
    for (const bad of [{ phase: 'lost' }, { by: 'alice-agent' }, { note: 'x' }]) {
      expect(ok(bad)).toBe(false);
    }
  });

  it('a timeline can be asked for them', () => {
    const { params } = RPC_METHODS['observe.timeline'];
    expect(params.safeParse({ kinds: ['hand_over'] }).success).toBe(true);
  });

  it('the guard and the hook have their codes', () => {
    expect(REASON_CODES).toEqual(expect.arrayContaining(['send.pinned', 'hold.question']));
    expect(HOOK_NOTES).toContain('pin_set');
  });
});

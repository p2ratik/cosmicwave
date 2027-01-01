// The hub's answers about one teammate's question, as the hand-over tests parse them.

export const THREAD = 'thr-41';
export const SESSION = 's-abc123def456';
export const MESSAGE = 'msg-01J8ZZZZZZZZZZZZZZZZZZZZZZ';
export const AT = '2026-12-30T10:00:00.000Z';

export const helloFrom = (policy: object) => ({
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

export const message = {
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
export const thread = {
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
export const relay = {
  type: 'relay',
  threadId: THREAD,
  messageId: MESSAGE,
  from: 'alice-agent',
  forSession: SESSION,
};
export const read = { thread, messages: [message] };
export const inboxOf = (more: object) => ({
  threads: [{ ...read, unread: 1, fyi: false, ...more }],
  remainingThreads: 0,
  otherSessions: [],
  waiting: 0,
  paused: false,
});

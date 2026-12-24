import { describe, expect, it } from 'vitest';
import { type RouteInput, type RouteSession, routeDelivery } from './routing';

const s = (over: Partial<RouteSession> & { id: string }): RouteSession => ({
  active: true,
  liveness: 'live',
  delivery: 'push',
  repo: null,
  activatedAt: '2026-10-21T09:00:00Z',
  meshWindow: false,
  clientVersion: '0.5.0',
  ...over,
});

const input = (over: Partial<RouteInput> = {}): RouteInput => ({
  sessions: [],
  threadOwner: null,
  parentOwner: null,
  taskOwner: null,
  picked: null,
  repo: null,
  released: null,
  heldQuestion: false,
  ...over,
});

describe("a teammate's question under a thread a private session owns (decision 2)", () => {
  const off = s({ id: 's1', active: false });
  // A window that can relay the pointer (0.6.0 or later).
  const w = s({
    id: 's2',
    meshWindow: true,
    activatedAt: '2026-10-21T10:00:00Z',
    clientVersion: '0.6.0',
  });
  const held = (over: Partial<RouteInput> = {}) =>
    input({ sessions: [off, w], parentOwner: 's1', heldQuestion: true, ...over });

  it('waits for the inactive parent owner while it is live', () => {
    expect(routeDelivery(held())).toEqual({ kind: 'wait', reason: 'held for s1 (inactive)' });
  });

  // Hold only while the hub can send the pointer.
  it('with no mesh window, an active session takes the question as before', () => {
    const s3 = s({ id: 's3' });
    expect(routeDelivery(held({ sessions: [off, s3] }))).toEqual({
      kind: 'deliver',
      sessionId: 's3',
      claim: true,
      reason: 'longest-active session; skipped inactive s1 (owns parent thread)',
    });
  });

  it('a mesh window older than 0.6.0 takes the question as before', () => {
    const old = { ...w, clientVersion: '0.5.0' };
    expect(routeDelivery(held({ sessions: [off, old] }))).toEqual({
      kind: 'deliver',
      sessionId: 's2',
      claim: true,
      reason: 'mesh window; skipped inactive s1 (owns parent thread)',
    });
  });

  it('a window that is not ready holds nothing for the private session', () => {
    for (const over of [{ liveness: 'away' }, { delivery: 'pull' }] as const) {
      const route = routeDelivery(held({ sessions: [off, { ...w, ...over }] }));
      expect(route).toEqual({
        kind: 'wait',
        reason: 'no active push session; skipped inactive s1 (owns parent thread)',
      });
    }
  });

  it('goes to the mesh window when that owner is away, and the reason says away', () => {
    const away = s({ id: 's1', active: false, liveness: 'away' });
    expect(routeDelivery(held({ sessions: [away, w] }))).toEqual({
      kind: 'deliver',
      sessionId: 's2',
      claim: true,
      reason: 'mesh window; skipped away s1 (owns parent thread)',
    });
  });

  it('a task, a broadcast or external content under the same parent goes to the window', () => {
    // heldQuestion is false for each of them (held-question.test.ts)
    expect(routeDelivery(held({ heldQuestion: false }))).toMatchObject({
      kind: 'deliver',
      sessionId: 's2',
      reason: 'mesh window; skipped inactive s1 (owns parent thread)',
    });
  });

  it('an inactive task owner still holds nothing', () => {
    expect(routeDelivery(held({ parentOwner: null, taskOwner: 's1' }))).toMatchObject({
      kind: 'deliver',
      sessionId: 's2',
      reason: 'mesh window; skipped inactive s1 (owns task)',
    });
  });

  it("the thread's own owner and an active parent owner come first, as before", () => {
    const s3 = s({ id: 's3' });
    expect(routeDelivery(held({ sessions: [off, w, s3], threadOwner: 's3' }))).toMatchObject({
      kind: 'deliver',
      sessionId: 's3',
      reason: 'owns thread',
    });
    expect(routeDelivery(held({ sessions: [s3, w], parentOwner: 's3' }))).toMatchObject({
      kind: 'deliver',
      sessionId: 's3',
      claim: true,
    });
  });
});

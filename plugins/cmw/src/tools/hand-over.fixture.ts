// The mesh window on the test laptop, with a hub that answers `hand_over` from a table.
import { MeshError } from '@cosmicwave/common';
import type { SessionRelay } from '@cosmicwave/protocol';
import { FIELDS } from '../relay/hand-over.fixture';
import { type Laptop, SESSION } from '../relay/hand-over-relay.fixture';
import type { WindowRelayDeps } from '../relay/window-relay';
import { fakeHub, text } from './fake-hub';
import { callTool } from './registry';

export const THREAD = FIELDS.threadId;
export const ASK = 'session.hand_over';
export const UNDO = 'session.hand_over_undo';
export const RELAY: SessionRelay = {
  ...{ type: 'relay', ...FIELDS, forSession: SESSION },
  handOver: { returnMinutes: 30 },
};
/** The hub's row, as it answers a call that names a session. */
export const passed = (change: object = {}) => ({
  passed: { relay: RELAY, open: true, repeated: false, ...change },
});
export const silent = new MeshError('timeout', 'The mesh hub did not answer in time.');

export function handOverWindow(l: Laptop, answers: Record<string, unknown> = {}) {
  const hub = fakeHub({ [ASK]: { passed: null }, [UNDO]: { ok: true }, ...answers });
  const change: Partial<WindowRelayDeps> = {};
  hub.deps.relay = () => l.deps(change);
  const call = (args: object) => callTool('hand_over', args, hub.deps);
  return {
    ...hub,
    answers,
    /** What the window is, from now on. */
    set: (next: Partial<WindowRelayDeps>) => Object.assign(change, next),
    ask: async () => text(await call({ thread_id: THREAD })),
    give: async (session = SESSION) => text(await call({ thread_id: THREAD, session })),
    call,
    methods: () => hub.calls.map((c) => c.method),
  };
}

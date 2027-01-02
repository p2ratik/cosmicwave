// What `take` tells the hub of this laptop's pin.
import { afterEach, beforeEach, expect, it } from 'vitest';
import { type Laptop, laptop } from '../relay/hand-over-relay.fixture';
import { fakeHub } from './fake-hub';
import { callTool } from './registry';

let l: Laptop;
beforeEach(() => {
  l = laptop();
});
afterEach(() => l.remove());

async function took(args: object) {
  const { deps, calls } = fakeHub({
    'session.take': { threadId: 'thr-9', previousSession: null },
  });
  deps.relay = () => l.deps();
  expect((await callTool('take', args, deps)).isError).toBeUndefined();
  return calls.map((c) => c.params);
}

it.each([
  ['off', { atMost: 'off' }],
  ['answer', { atMost: 'answer' }],
  ['one that cannot be read', { atMost: 'off' }],
  [null, {}],
])('the pin: %s', async (pin, sent) => {
  if (pin) l.pin(pin);
  expect(await took({ task_id: 'task-9' })).toEqual([{ taskId: 'task-9', ...sent }]);
  expect(await took({ thread_id: 'thr-9' })).toEqual([{ threadId: 'thr-9', ...sent }]);
});

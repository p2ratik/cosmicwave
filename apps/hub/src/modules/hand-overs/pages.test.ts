import { expect, it } from 'vitest';
import { handOver, ours, theirs } from '../../testing/hand-overs';
import { SAID_NEWEST } from '../messaging/said';
import { leavesNoGap } from './pages';

it('in a thread longer than the hub looks back, a message this agent never got could be hidden', () => {
  const said = Array.from({ length: SAID_NEWEST }, (_, i) =>
    i === 50 ? ours(100 + i) : theirs(100 + i, { toMe: false }),
  );
  const row = handOver({ message_seq: 299 });
  const read = (readTo: number) => leavesNoGap({ seq: 250, readTo }, row, said, [row]);
  expect(read(10)).toBe(false);
  // From here on it sees every message that could still wait.
  expect(read(100)).toBe(true);
});

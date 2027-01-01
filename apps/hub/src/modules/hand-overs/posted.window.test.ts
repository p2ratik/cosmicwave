import { expect, it } from 'vitest';
import { handOver, minute, ours } from '../../testing/hand-overs';
import { effectOf } from './posted';

it("a late word after the window took over counts for a task's row, not for a question's", () => {
  const writer = { id: 's-private', active: false, owns: false };
  const late = (task_id: number | null) => {
    const row = handOver({ task_id, ended: 'window', ended_at: minute(5) });
    return effectOf([row], writer, ours(9)).late?.task_id;
  };
  expect(late(7)).toBe(7);
  expect(late(null)).toBeUndefined();
});

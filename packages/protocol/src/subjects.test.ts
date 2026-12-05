import { describe, expect, it } from 'vitest';
import { inboxPrefix } from './subjects';

describe('inboxPrefix', () => {
  it("is a participant's own reply address, with the organization in it when there is one", () => {
    expect(inboxPrefix('alice-agent')).toBe('_INBOX_alice-agent');
    expect(inboxPrefix('alice-agent', 'acme')).toBe('_INBOX.acme.alice-agent');
  });

  it('never lets one address start another', () => {
    // A hub checks that a reply starts with the caller's address and a dot.
    const own = `${inboxPrefix('alice', 'acme')}.`;
    for (const other of [
      inboxPrefix('alice-agent', 'acme'),
      inboxPrefix('alice', 'acme-labs'),
      inboxPrefix('alice'),
    ]) {
      expect(`${other}.r1`.startsWith(own), other).toBe(false);
    }
  });
});

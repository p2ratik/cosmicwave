import {
  type RelayAnswer,
  type SessionDelivery,
  SessionInbound,
  SessionRelay,
} from '@cosmicwave/protocol';
import type { SessionTransport } from '../modules/sessions/dispatcher';

/** Records every send and check. A session acks all it gets unless `respond` says otherwise. */
export class FakeTransport implements SessionTransport {
  readonly sends: Array<{ agentId: string; sessionId: string; ids: string[] }> = [];
  /** The messages of each send, in the same order as `sends`. */
  readonly batches: SessionDelivery[][] = [];
  readonly checks: Array<{ agentId: string; sessionId: string; code: string }> = [];
  /** Per session: ack a subset, reject, or hand back a promise the test settles. */
  readonly respond = new Map<string, (messages: SessionDelivery[]) => Promise<string[]>>();
  /** Set to make every check fail, as when nobody listens on the session subject. */
  checkError: Error | null = null;
  readonly relays: Array<{ agentId: string; sessionId: string; relay: SessionRelay }> = [];
  /** What every relay answers; a function can reject or never settle. */
  relayAnswer: RelayAnswer | (() => Promise<RelayAnswer>) = {
    forwarded: true,
    reason: 'forwarded',
  };

  readonly withdrawals: Array<{ agentId: string; sessionId: string; messageIds: string[] }> = [];
  /** What every withdrawal answers; a function can look at the ids, reject or never settle. */
  withdrawAnswer: boolean | ((messageIds: string[]) => Promise<boolean>) = true;

  async withdraw(agentId: string, sessionId: string, messageIds: string[]): Promise<boolean> {
    SessionInbound.parse({ type: 'withdraw', messageIds });
    this.withdrawals.push({ agentId, sessionId, messageIds });
    const answer = this.withdrawAnswer;
    return typeof answer === 'function' ? answer(messageIds) : answer;
  }

  /** Parses with the plugin's schema, so a hub/plugin mismatch fails the hub's tests. */
  async relay(agentId: string, sessionId: string, relay: SessionRelay): Promise<RelayAnswer> {
    this.relays.push({ agentId, sessionId, relay: SessionRelay.parse(relay) });
    const answer = this.relayAnswer;
    return typeof answer === 'function' ? answer() : answer;
  }

  async check(agentId: string, sessionId: string, code: string): Promise<void> {
    this.checks.push({ agentId, sessionId, code });
    if (this.checkError) throw this.checkError;
  }

  send(agentId: string, sessionId: string, messages: SessionDelivery[]): Promise<string[]> {
    this.sends.push({ agentId, sessionId, ids: messages.map((m) => m.id) });
    this.batches.push(messages);
    const respond = this.respond.get(sessionId);
    return respond ? respond(messages) : Promise.resolve(messages.map((m) => m.id));
  }

  expired(): void {}
}

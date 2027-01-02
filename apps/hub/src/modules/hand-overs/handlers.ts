import { MeshError } from '@cosmicwave/common';
import type { CallContext, RpcHandlerMap } from '../../contracts';
import { internalId } from '../../core/ids';
import type { HandOversService } from './service';

type HandOverHandlers = Pick<RpcHandlerMap, 'session.hand_over' | 'session.hand_over_undo'>;

/** The calling session, which the router verified belongs to the caller. */
function own(call: CallContext): string {
  if (!call.session) {
    throw new MeshError('invalid_request', `${call.method} needs the calling session; reconnect`);
  }
  return call.session;
}

export function handOverHandlers(service: HandOversService): HandOverHandlers {
  return {
    'session.hand_over': (params, call) => ({
      passed: service.pass({
        agentId: call.actor.id,
        callerId: own(call),
        threadId: internalId('thread', params.threadId),
        targetId: params.sessionId ?? null,
        atMost: params.atMost,
      }),
    }),
    'session.hand_over_undo': (params, call) => {
      service.undo(call.actor.id, own(call), internalId('thread', params.threadId));
      return { ok: true };
    },
  };
}

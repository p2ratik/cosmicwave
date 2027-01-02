/** What the agents are told when a hub starts with a higher hand-over level than it last ran with. */
import { HAND_OVER_LEVELS, type HandOverLevel } from '@cosmicwave/common/hand-over';
import type { HubContext } from '../../context';
import type { ControlService, MessagingService, PresenceService } from '../../contracts';

export interface LevelDeps {
  control: ControlService;
  messaging: MessagingService;
  presence: PresenceService;
}

/** Null when nobody needs telling. A hub that kept no level handed nothing over: that counts as off. */
export function levelNotice(
  before: HandOverLevel | null,
  now: HandOverLevel,
  fresh: boolean,
): string | null {
  const was = before ?? 'off';
  if (fresh || HAND_OVER_LEVELS.indexOf(now) <= HAND_OVER_LEVELS.indexOf(was)) return null;
  return (
    `The team's hand-over level is now **${now}** (it was ${was}). Your mesh window may now pass ` +
    "teammates' questions to the session of yours in or below its folder that knows the answer. If " +
    'this laptop accepts messages between sessions, that includes sessions with permission prompts ' +
    'off. Questions under a thread that a session already holds reach it as before. To turn the ' +
    'new part off on this laptop, type /cmw:hand-over off in any session but the mesh window. ' +
    'Questions under such a thread still come then, and the plugin no longer refuses that session ' +
    'edits and commands while one is open. ' +
    'Tell your human this.'
  );
}

/**
 * The level is kept in the notice's transaction, so a crash neither loses the notice nor repeats it.
 * An agent that was away gets only the notice that still holds, not one for every earlier rise.
 */
export function tellLevel(ctx: HubContext, { control, messaging, presence }: LevelDeps): void {
  const now = ctx.loaded.config.handOver.level;
  const last = control.handOverLevel();
  const before = last?.level ?? null;
  if (before === now) return;
  // New: no agent has ever connected. Not "has no sessions": closed ones are deleted after a while.
  const fresh = presence.peers('agent').every((agent) => agent.lastSeen === null);
  const body = levelNotice(before, now, fresh);
  ctx.db.transaction(() => {
    if (last?.notice) messaging.retire(last.notice);
    const notice = body === null ? null : announce(ctx, messaging, now, body);
    control.setHandOverLevel({ level: now, notice });
  });
  if (body !== null) ctx.logger.info({ before, now }, 'the hand-over level rose');
}

/** Posts it to every agent in a new thread; returns the message's id. */
function announce(
  { index }: HubContext,
  messaging: MessagingService,
  now: HandOverLevel,
  body: string,
): string {
  const thread = messaging.createThread({
    kind: 'conversation',
    subject: `Hand-over level: ${now}`,
    createdBy: messaging.hubId,
    participants: index.agents().map((agent) => agent.id),
  });
  return messaging.post({
    threadId: thread.id,
    senderId: messaging.hubId,
    kind: 'system',
    system: true,
    deliveryClass: 'action',
    body,
  }).message.id;
}

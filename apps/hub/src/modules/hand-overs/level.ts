/** What the agents are told when a hub starts with another hand-over level than it last ran with. */
import { HAND_OVER_LEVELS, type HandOverLevel } from '@cosmicwave/common/hand-over';
import type { HubContext } from '../../context';
import type { ControlService, MessagingService, PresenceService } from '../../contracts';

export interface LevelDeps {
  control: ControlService;
  messaging: MessagingService;
  presence: PresenceService;
}

const QUESTIONS =
  "Your mesh window may now pass teammates' questions to the session of yours in or below its " +
  'folder that knows the answer. If this laptop accepts messages between sessions, that includes ' +
  'sessions with permission prompts off. Questions under a thread that a session already holds ' +
  'reach it as before. ';
const QUESTIONS_OFF =
  'To turn the new part off on this laptop, type /cmw:hand-over off in any session but the mesh ' +
  'window. Questions under such a thread still come then, and the plugin no longer refuses that ' +
  'session edits and commands while one is open. ';
const TASKS =
  "Your mesh window may now also pass teammates' tasks to the session of yours in or below its " +
  'folder that knows the work. That session does them itself: it changes files in the folder you ' +
  'work in, with your permissions and sign-ins, and the plugin asks nothing extra and refuses ' +
  'nothing extra there. In a session with permission prompts off, almost nothing asks. To keep ' +
  'this laptop lower, type /cmw:hand-over answer (or off) in any session but the mesh window. ';
const TASKS_OFF =
  'With off, questions under a thread that a session holds still come, and the plugin no ' +
  'longer refuses that session edits and commands while one is open. ';

/** What `now`, which is not `off`, allows. `all`: also what somebody on `answer` was told before. */
function words(was: HandOverLevel, now: HandOverLevel, all: boolean): string {
  const tasks = all ? QUESTIONS + TASKS + TASKS_OFF : TASKS;
  return (
    `The team's hand-over level is now **${now}** (it was ${was}). ` +
    (now === 'work' ? tasks : QUESTIONS + QUESTIONS_OFF) +
    'Tell your human this.'
  );
}

/**
 * For a level that rose; null when nobody needs telling. A hub that kept no level handed nothing over:
 * that counts as off. `missed`: some agent never got the last notice.
 */
export function levelNotice(
  before: HandOverLevel | null,
  now: HandOverLevel,
  fresh: boolean,
  missed = false,
): string | null {
  const was = before ?? 'off';
  if (fresh || HAND_OVER_LEVELS.indexOf(now) <= HAND_OVER_LEVELS.indexOf(was)) return null;
  return words(was, now, missed || was === 'off');
}

/**
 * The level is kept in the notice's transaction, so a crash neither loses the notice nor repeats it.
 * An agent that was away gets only the notice that still holds, not one for every earlier rise. After a
 * fall from `work` to `answer` that is one for `answer`: it may never have heard of handing over.
 */
export function tellLevel(ctx: HubContext, { control, messaging, presence }: LevelDeps): void {
  const now = ctx.loaded.config.handOver.level;
  const last = control.handOverLevel();
  const before = last?.level ?? null;
  if (before === now) return;
  // New: no agent has ever connected. Not "has no sessions": closed ones are deleted after a while.
  const fresh = presence.peers('agent').every((agent) => agent.lastSeen === null);
  const everyone = ctx.index.agents().map((agent) => agent.id);
  const rose = ctx.db.transaction(() => {
    const behind = last?.notice ? messaging.retire(last.notice) : [];
    const missed = everyone.filter((id) => behind.includes(id));
    const rise = levelNotice(before, now, fresh, missed.length > 0);
    const to = rise !== null ? everyone : now === 'off' ? [] : missed;
    const body = rise ?? words(before ?? 'off', now, true);
    const notice = to.length === 0 ? null : announce(messaging, now, to, body);
    control.setHandOverLevel({ level: now, notice });
    return rise !== null;
  });
  if (rose) ctx.logger.info({ before, now }, 'the hand-over level rose');
}

/** Posts it to these agents in a new thread; returns the message's id. */
function announce(
  messaging: MessagingService,
  now: HandOverLevel,
  participants: string[],
  body: string,
): string {
  const thread = messaging.createThread({
    kind: 'conversation',
    subject: `Hand-over level: ${now}`,
    createdBy: messaging.hubId,
    participants,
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

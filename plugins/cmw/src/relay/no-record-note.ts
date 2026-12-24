import type { Logger } from '@cosmicwave/common';
import type { SessionRelay } from '@cosmicwave/protocol';
import type { ChannelEvent } from '../inbox/render';
import { HUB_SESSION } from './local-session';
import { THREAD_ID } from './pointer';

/**
 * What the mesh window tells its human when a relay finds no record of the private session: fixed
 * text around two pattern-checked ids, so it names no path, address or teammate text. Null for an
 * id outside its pattern.
 */
export function noRecordNote(threadId: string, forSession: string): string | null {
  if (!THREAD_ID.test(threadId) || !HUB_SESSION.test(forSession)) return null;
  return [
    'Cosmicwave: this note comes from the plugin on this laptop, not from a teammate.',
    `A message in ${threadId} waits for your human's private session ${forSession}, and this mesh window cannot pass the pointer on: it finds no record of that session on this laptop.`,
    'The usual cause: that session runs under another Claude configuration folder (CLAUDE_CONFIG_DIR) than this window, or on another computer.',
    'Tell your human; post nothing in that thread and change nothing yourself. The fix: run /cmw:window in a session that uses the same Claude configuration folder as their private sessions, then start the window again with claude-mesh. The message is not lost: an answer stays unread until that session reads the thread, a question until it replies there.',
    'This note comes once per session while this window runs.',
  ].join(' ');
}

export interface NoRecordDeps {
  /** The private sessions this window process has already told its human about. */
  noted: Set<string>;
  push(event: ChannelEvent): Promise<void>;
  /** Gets ids only. */
  logger: Logger;
}

/** Pushes the note once per private session; a push that fails is tried on the next relay. */
export async function tellNoRecord(relay: SessionRelay, deps: NoRecordDeps): Promise<void> {
  const { threadId, forSession } = relay;
  const content = noRecordNote(threadId, forSession);
  if (!content || deps.noted.has(forSession)) return;
  deps.noted.add(forSession);
  try {
    await deps.push({ content, meta: { kind: 'system', from: 'cosmicwave' } });
  } catch (err) {
    deps.noted.delete(forSession);
    deps.logger.warn(
      { err, thread: threadId, session: forSession },
      'could not tell the human a relay found no record',
    );
  }
}

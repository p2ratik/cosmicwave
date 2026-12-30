import { formatId, isMeshError, type Logger, parseId } from '@cosmicwave/common';
import { holdThread, releaseThread } from '../guard/hold';

/** The MCP server's part of the answer hold (guard/hold.ts). Neither call ever fails a tool. */
export interface AnswerHold {
  /** Called before the text of these threads, which the hub marks as ones to answer only, is
   * returned. In a turn the owner began it holds nothing: what they asked for must get done. False
   * when the mark counts for nothing: this laptop's hand-over pin is `off`. */
  open(threads: readonly string[]): boolean;
  /** Sends a reply. One that is an answer ends the thread's hold, also when the hub refuses it. */
  answering<T>(thread: string, status: string | undefined, send: () => Promise<T>): Promise<T>;
}

/** A closed thread refuses every reply but keeps its mark, so a refusal counts as answered. With no
 * word from the hub the reply may not have gone. */
const refused = (err: unknown): boolean =>
  isMeshError(err) && err.code !== 'timeout' && err.code !== 'unavailable';

/** `pid` is Claude Code's process; `marked` a session that says it is the mesh window. */
export function answerHold(o: {
  dir: string;
  pid: number;
  marked: boolean;
  pinnedOff: () => boolean;
  ownersTurn: () => boolean;
  /** Whether this Claude Code asks the guard about the commands a skill runs as it loads. */
  checksSkills: () => boolean;
  logger: Logger;
}): AnswerHold {
  const attempt = (threads: readonly string[], change: () => void) => {
    try {
      change();
    } catch (err) {
      o.logger.warn({ err, threads }, 'could not change the answer hold');
    }
  };
  const release = (raw: string) => {
    // The hub takes `THR-41` and `41` too.
    const id = parseId('thread', raw);
    const thread = id === null ? raw : formatId('thread', id);
    attempt([thread], () => releaseThread(o.dir, o.pid, thread));
  };
  return {
    open: (threads) => {
      if (threads.length === 0 || o.pinnedOff()) return false;
      if (!o.marked && !o.ownersTurn())
        attempt(threads, () => holdThread(o.dir, o.pid, threads, new Date(), o.checksSkills()));
      return true;
    },
    answering: async (thread, status, send) => {
      const answer = status !== 'working' && status !== 'info';
      try {
        const result = await send();
        if (answer) release(thread);
        return result;
      } catch (err) {
        if (answer && refused(err)) release(thread);
        throw err;
      }
    },
  };
}

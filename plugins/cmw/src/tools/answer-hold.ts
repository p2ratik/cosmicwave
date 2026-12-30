import { formatId, isMeshError, type Logger, parseId } from '@cosmicwave/common';
import { holdThread, releaseThread } from '../guard/hold';

/** The MCP server's part of the answer hold (guard/hold.ts). Neither call ever fails a tool. */
export interface AnswerHold {
  /** Called before the text of these threads, which this session may only answer, is returned. */
  open(threads: readonly string[]): void;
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
  logger: Logger;
}): AnswerHold {
  const attempt = (thread: string, change: () => void) => {
    try {
      change();
    } catch (err) {
      o.logger.warn({ err, thread }, 'could not change the answer hold');
    }
  };
  const release = (raw: string) => {
    // The hub takes `THR-41` and `41` too.
    const id = parseId('thread', raw);
    const thread = id === null ? raw : formatId('thread', id);
    attempt(thread, () => releaseThread(o.dir, o.pid, thread));
  };
  return {
    open: (threads) => {
      if (o.marked) return;
      for (const t of threads) attempt(t, () => holdThread(o.dir, o.pid, t, new Date()));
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

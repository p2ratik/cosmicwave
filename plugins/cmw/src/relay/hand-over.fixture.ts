// A hand-over's pointer in tests: its record, and what the guard says when the window sends it.
import type { HandOverLevel } from '@cosmicwave/common/hand-over';
import { decide } from '../guard/decide';
import { forwardReader } from '../guard/send';
import { forwardFile, writeForward } from './forward-record';
import { pointerText } from './pointer';

export const HEX = 'a'.repeat(32);
export const ID = 'msg-01JC9Z8Q4W6Y7X5V3T2R1P0N9M';
export const FIELDS = { from: 'alice-agent', threadId: 'thr-12', messageId: ID };
export const NAME = forwardFile(HEX, ID, true) as string;
const MINUTES = 30;
export const LIFE = MINUTES * 60_000;

export const writeHandOver = (dir: string, fields = FIELDS, hex = HEX, now = Date.now()) =>
  writeForward(dir, hex, fields, now + LIFE, { returnMinutes: MINUTES });

export interface Send {
  fields?: typeof FIELDS;
  hex?: string;
  now?: number;
  pin?: () => HandOverLevel | null;
  marked?: boolean;
}

/** The window's Claude sends the pointer: what the guard says. */
export function sendPointer(dir: string, o: Send) {
  const to = `uds:\\\\.\\pipe\\LOCAL\\cc-msg-${o.hex ?? HEX}`;
  const text = pointerText(o.fields ?? FIELDS);
  const args = { to, recipient: to, type: 'message', message: text, content: text };
  return decide(
    { tool_name: 'SendMessage', tool_input: args },
    {
      marked: o.marked ?? true,
      policy: null,
      home: dir,
      platform: 'win32',
      forwards: forwardReader(dir),
      pin: o.pin,
      now: o.now ?? Date.now(),
    },
  );
}

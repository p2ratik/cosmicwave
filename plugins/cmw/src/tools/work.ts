import { z } from 'zod';
import { CAN_ANSWER_MAX, cleanLine, NOW_MAX } from '../work/records';
import { readFactsOf, writeNote } from '../work/store';
import { defineTool, ToolRefusal } from './types';

export const WORK_NOTE = 'work_note';

const NO_CONVERSATION =
  "No note was kept: this session does not know its conversation yet. Call it again after your human's next message.";
const NO_PLACE =
  "No note was kept: this laptop's mesh folder still has its old name. Restarting Claude Code renames it, unless both folders exist; the plugin's log then says what to do.";
const NO_PROJECT =
  "No note was kept: this session's folder is no project (your home folder, a drive's root and a network folder are none).";
const NOT_KEPT = 'The note could not be kept on this laptop, so nothing was saved.';

/** A line as the note's file will have it. */
function line(name: string, text: string, max: number): string {
  const clean = cleanLine(text, max);
  if (!clean) throw new ToolRefusal(`No note was kept: ${name} has no words in it.`);
  return clean;
}

/** What a session says of its own work. It stays on the laptop, so no tool here calls the hub. */
export const workTools = [
  defineTool({
    name: WORK_NOTE,
    description:
      "Write down what this session works on, for your human's own mesh window; the note stays on this laptop. Pass now (what it does now) and can_answer (what it finished and can answer about), one line each. Call it when the work has a shape and again when it changes; a new note replaces the last. Never secrets, only what a teammate could be told. The line teammates see is describe_session.",
    input: z.object({
      now: z.string().min(1).max(NOW_MAX),
      can_answer: z.string().min(1).max(CAN_ANSWER_MAX),
    }),
    mutating: false,
    run: async (args, { window, work }) => {
      if (window.state !== 'none') throw new ToolRefusal('Your mesh window keeps no note.');
      const conversation = work.conversation();
      if (!conversation) throw new ToolRefusal(NO_CONVERSATION);
      const place = work.place();
      if (!place) throw new ToolRefusal(NO_PLACE);
      const project = work.project();
      if (!project) throw new ToolRefusal(NO_PROJECT);
      const now = line('now', args.now, NOW_MAX);
      const canAnswer = line('can_answer', args.can_answer, CAN_ANSWER_MAX);
      // The prompt count and the branch of now, so that the hook can tell later how far the work has
      // moved on. Not the facts' branch: this turn may have changed it since its prompt.
      const facts = readFactsOf(place, project, conversation);
      const wrote = writeNote(place, {
        ...{ version: 1, agent: place.agentId, project, conversation, now, canAnswer },
        branch: work.branch(),
        prompts: facts?.prompts ?? 0,
        at: new Date().toISOString(),
      });
      if (!wrote) throw new ToolRefusal(NOT_KEPT);
      return "Saved. The note stays on this laptop, for your human's own mesh window. Call work_note again when the work changes.";
    },
  }),
];

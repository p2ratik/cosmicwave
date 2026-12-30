// Built-ins only: the worktree guard bundle (dist/guard.js) imports this.

/**
 * Tools that run a command, or start something that can, without passing an edit or shell tool: the
 * desktop app's terminal (but for reading it), its own tools (all but its task list, so that a server
 * it adds later counts too), starting a project's preview, control of the whole computer, scheduling,
 * and skills, whose files can carry commands that run as they load. Names as Claude Code gives them to
 * a hook. It is also the matcher in hooks/hooks.json, which Claude Code tests as a RegExp.
 */
export const SIDE_DOORS =
  /^(?:mcp__terminal__(?!(?:read_terminal|list_terminal_tabs)$)|mcp__ccd_(?!turn__)|mcp__computer-use__|mcp__scheduled-tasks__|(?:mcp__Claude_Browser__preview_start|CronCreate|ScheduleWakeup|RemoteTrigger|Skill)$)/;

/** The one skill a held session needs. The whole name: a project's own folder can be called `cmw`. */
const ANSWERING = 'cmw:mesh-collaboration';

/** Whether hooks.json's list for side doors names the tool, whatever its arguments. */
export const isSideDoor = (tool: string): boolean => SIDE_DOORS.test(tool);

/** Whether this call is a way round the edit and shell tools. */
export const sideDoor = (tool: string, args: Record<string, unknown>): boolean =>
  isSideDoor(tool) && !(tool === 'Skill' && args.skill === ANSWERING);

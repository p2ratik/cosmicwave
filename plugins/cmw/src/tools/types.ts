import type { z } from 'zod';
import type { HubClient } from '../hub';
import type { FyiBuffer } from '../inbox/fyi';
import type { WindowRelayDeps } from '../relay/window-relay';
import type { Recorder } from '../telemetry/recorder';
import type { MeshWindowContext } from '../window/context';
import type { Place } from '../work/records';
import type { ActivationState } from './activation';
import type { AnswerHold } from './answer-hold';

export interface ToolDeps {
  /** Hub calls; each tool call gets its own view, so its result carries only its own notes. */
  hub: Pick<HubClient, 'call' | 'reportSeen' | 'sessionId'>;
  agentId: string;
  /** The mesh's subject prefix (`session.config.prefix`); it names the local session records. */
  prefix: string;
  activation: ActivationState;
  /** Status items that ride along at the end of the next tool result. */
  fyi: FyiBuffer;
  /** The session's notices (reclaimed threads), shown once after the next tool result's notes. */
  notices: string[];
  /** Resolves once this session listens on its subject, where the hub sends the activation check. */
  listening: Promise<void>;
  /** Whether this session is the user's mesh window (spec §3). */
  window: MeshWindowContext;
  /** The team policy in full, from the latest hello (the instructions clip it); null without one. */
  teamPolicy(): string | null;
  /** Whether the team's hand-over level, from the latest hello, is `work`. */
  handsTasks(): boolean;
  /** How long the hub waits on a closed asker's answer before it pings the owner (from hello). */
  closedAskerMinutes(): number;
  /** Keeps this session to answering while a teammate's question it read is open. */
  hold: AnswerHold;
  /** Timeline events: each tool call and activation step records its outcome here. */
  recorder: Recorder;
  /** Where this session's work note goes; each is asked at the call, because it can change. */
  work: {
    place(): Place | null;
    /** The `projectKey` of the session's folder, or null when that is no project. */
    project(): string | null;
    /** The branch checked out there now, or null when none can be read. */
    branch(): string | null;
    /** Claude Code's conversation id, or null while it is unknown. */
    conversation(): string | null;
  };
  /** What the mesh window hands a thread over with; asked at the call, because it can change. */
  relay(): WindowRelayDeps;
}

/** A refusal shown to Claude verbatim as an error (no code prefix). */
export class ToolRefusal extends Error {}

/**
 * One MCP tool: a zod input schema (snake_case, Claude-facing) and a runner
 * that maps it to hub RPC calls and returns compact, readable text.
 */
export interface ToolDef<S extends z.ZodType = z.ZodType> {
  name: string;
  description: string;
  input: S;
  /** Whether repeated calls could duplicate work (gets an idempotency key). */
  mutating: boolean;
  run(args: z.output<S>, deps: ToolDeps, idempotencyKey: string | undefined): Promise<string>;
}

export const defineTool = <S extends z.ZodType>(def: ToolDef<S>): ToolDef<S> => def;

/** RPC call options carrying the per-call idempotency key, when there is one. */
export const withKey = (key: string | undefined): { idempotencyKey?: string } =>
  key ? { idempotencyKey: key } : {};

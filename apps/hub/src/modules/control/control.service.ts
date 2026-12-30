import { HAND_OVER_LEVELS } from '@cosmicwave/common/hand-over';
import { z } from 'zod';
import type { HubContext } from '../../context';
import type { ControlService, KeptLevel } from '../../contracts';
import { readPauseState, writePauseState } from './pause-state';
import { RefsRepo } from './refs.repo';
import { readSetting, writeSetting } from './settings';

const LEVEL_KEY = 'hand_over_level';
const Level = z.enum(HAND_OVER_LEVELS);
/** A hub that kept no notice stored the level alone. */
const Kept = z.union([
  z.object({ level: Level, notice: z.string().nullable() }),
  Level.transform((level) => ({ level, notice: null })),
]);

/** Kill switch (pause/resume) and external-id refs for bridges. */
export class ControlServiceImpl implements ControlService {
  readonly #ctx: HubContext;
  readonly #refs: RefsRepo;

  constructor(ctx: HubContext) {
    this.#ctx = ctx;
    this.#refs = new RefsRepo(ctx.db);
  }

  isPaused(): boolean {
    return readPauseState(this.#ctx.db)?.paused ?? false;
  }

  pausedReason(): string | null {
    const state = readPauseState(this.#ctx.db);
    return state?.paused ? state.reason : null;
  }

  /**
   * Holds every delivery: those queued before the pause too, so nothing (and no
   * status riding along) reaches an agent until resume. Pausing again only updates
   * the reason; the event fires on the transition.
   */
  pause(by: string, reason: string | null): void {
    const { db, outbox, clock } = this.#ctx;
    db.transaction(() => {
      const wasPaused = this.isPaused();
      writePauseState(db, { paused: true, reason, by, at: clock.now().toISOString() });
      outbox.holdPending();
      if (!wasPaused) outbox.enqueueEvent('mesh.paused', { by, reason });
    });
    outbox.kick();
  }

  resume(by: string): number {
    const { db, outbox, clock } = this.#ctx;
    const released = db.transaction(() => {
      const wasPaused = this.isPaused();
      writePauseState(db, { paused: false, reason: null, by, at: clock.now().toISOString() });
      const count = outbox.releaseHeld();
      if (wasPaused || count > 0) outbox.enqueueEvent('mesh.resumed', { by, released: count });
      return count;
    });
    outbox.kick();
    return released;
  }

  handOverLevel(): KeptLevel | null {
    return readSetting(this.#ctx.db, LEVEL_KEY, Kept);
  }

  setHandOverLevel(kept: KeptLevel): void {
    writeSetting(this.#ctx.db, LEVEL_KEY, kept);
  }

  setRef(system: string, entityType: string, entityId: string, ref: string): void {
    this.#refs.set(system, entityType, entityId, ref);
  }

  getRef(system: string, entityType: string, entityId: string): string | null {
    return this.#refs.get(system, entityType, entityId);
  }

  findRef(system: string, ref: string): { entityType: string; entityId: string } | null {
    return this.#refs.find(system, ref);
  }
}

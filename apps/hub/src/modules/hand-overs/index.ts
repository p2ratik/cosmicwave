import type { HubContext } from '../../context';
import type { HandOvers, HubModule } from '../../contracts';
import { handOverHandlers } from './handlers';
import { type LevelDeps, tellLevel } from './level';
import { type HandOversDeps, HandOversService } from './service';

/** The mesh window hands a teammate's question to a private session of the same agent. */
export function createHandOversModule(
  ctx: HubContext,
  deps: HandOversDeps & LevelDeps,
): HubModule<HandOvers> {
  const service = new HandOversService(ctx, deps);
  service.restarted();
  return {
    service,
    handlers: handOverHandlers(service),
    ticks: [{ name: 'hand-overs.end', run: () => service.tick() }],
    async start() {
      tellLevel(ctx, deps);
    },
  };
}

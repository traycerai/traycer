import { loggableError } from "@traycer-clients/shared/platform/desktop-state-fault";
import { log } from "../app/logger";
import { drainQuitState } from "../desktop-state/quit-state-drain";
import type { DesktopStateService } from "../desktop-state/desktop-state-service";
import type { DesktopStateStore } from "../windows/desktop-state-store";
import type { QuitGateDeps } from "./quit-gate";

/**
 * What `QuitGate` flushes. Both desktop-state stores are waited for under its
 * time limit only, so a hung disk under either never keeps the app open.
 */
export function quitStateFlushes(deps: {
  readonly windows: Pick<
    DesktopStateStore,
    "flush" | "isDrained" | "changeCount"
  >;
  readonly service: Pick<
    DesktopStateService,
    "flush" | "isDrained" | "unsavedStores"
  >;
  readonly geometry: { flushLatest(): Promise<void> };
  readonly endPicksCopy: () => Promise<void>;
}): Pick<QuitGateDeps, "flushState" | "flushDesktopState" | "onFlushTimeout"> {
  return {
    flushState: () =>
      deps.geometry.flushLatest().catch((error: unknown) => {
        log.warn("[desktop] window-geometry flush failed", {
          error: loggableError(error),
        });
      }),
    flushDesktopState: () =>
      drainQuitState(deps).catch((error: unknown) => {
        log.error("[desktop] desktop state flush failed", {
          error: loggableError(error),
        });
      }),
    onFlushTimeout: () => {
      log.error(
        "[desktop] desktop state flush did not finish - quitting anyway",
        {
          windowStateDrained: deps.windows.isDrained(),
          desktopStateDrained: deps.service.isDrained(),
          desktopStateUnsaved: deps.service.unsavedStores(),
        },
      );
    },
  };
}

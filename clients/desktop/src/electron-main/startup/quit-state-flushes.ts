import { loggableError } from "@traycer-clients/shared/platform/desktop-state-fault";
import { log } from "../app/logger";
import { drainQuitState } from "../desktop-state/quit-state-drain";
import type { DesktopStateService } from "../desktop-state/desktop-state-service";
import type { DesktopStateStore } from "../windows/desktop-state-store";
import type { QuitGateDeps } from "./quit-gate";

/**
 * What `QuitGate` flushes. Both desktop-state stores and the browser forget
 * stores are waited for under its time limit only, so a hung disk under any
 * of them never keeps the app open.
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
  /**
   * Every write the forget ledgers have started, what each home has acked
   * included. Never rejects. An ack still being written at exit is lost, and
   * the next launch sends that home the forgets again.
   */
  readonly flushBrowserForgets: () => Promise<void>;
}): Pick<QuitGateDeps, "flushState" | "flushDesktopState" | "onFlushTimeout"> {
  return {
    flushState: () =>
      deps.geometry.flushLatest().catch((error: unknown) => {
        log.warn("[desktop] window-geometry flush failed", {
          error: loggableError(error),
        });
      }),
    flushDesktopState: async () => {
      try {
        await drainQuitState(deps);
      } catch (error) {
        log.error("[desktop] desktop state flush failed", {
          error: loggableError(error),
        });
      }
      // Last, so an ack a home sent while the desktop state drained is
      // saved too.
      await deps.flushBrowserForgets();
    },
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

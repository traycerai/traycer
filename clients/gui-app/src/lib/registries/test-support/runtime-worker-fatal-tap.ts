/**
 * Fatal triggers for the runtime workers a suite spawns from here on: each
 * wraps the installed worker factory's worker and delivers the `fatal` event a
 * dying worker reports, as the bridge would carry it.
 */
import type { BridgeMessageEventLike } from "@traycer-clients/shared/replica-runtime/worker/bridge-transports";
import {
  __setEpicRuntimeWorkerFactoryForTests,
  getEpicRuntimeWorkerFactoryOverride,
} from "@/lib/registries/epic-runtime-worker-factory-slot";

/** One `fatal` trigger per spawned worker, in spawn order. */
export function tapRuntimeWorkerFatals(): Array<() => void> {
  const spawn = getEpicRuntimeWorkerFactoryOverride();
  if (spawn === null) throw new Error("expected an installed worker factory");
  const fatals: Array<() => void> = [];
  __setEpicRuntimeWorkerFactoryForTests(() => {
    const worker = spawn();
    const listeners = new Set<(event: BridgeMessageEventLike) => void>();
    fatals.push(() => {
      for (const listener of [...listeners]) {
        listener({
          data: {
            frame: "event",
            event: {
              kind: "fatal",
              message: "the runtime worker died",
              stack: null,
            },
          },
        });
      }
    });
    return {
      ...worker,
      addEventListener: (type, listener) => {
        listeners.add(listener);
        worker.addEventListener(type, listener);
      },
      removeEventListener: (type, listener) => {
        listeners.delete(listener);
        worker.removeEventListener(type, listener);
      },
    };
  });
  return fatals;
}

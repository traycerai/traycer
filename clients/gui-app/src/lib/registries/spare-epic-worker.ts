import {
  isDocumentVisible,
  subscribeDocumentVisibility,
} from "@/lib/dom/document-visibility";
import { isOpenInProgress, onOpenPresented } from "@/lib/perf/open-timing";
import {
  currentViewerGeneration,
  subscribeViewerGeneration,
} from "@/stores/auth/viewer-generation";
import {
  createEpicRuntimeWorker,
  prepareEpicRuntimeWorker,
  type RuntimeWorkerLike,
  type PreparedEpicRuntimeWorker,
} from "@/stores/epics/open-epic/runtime/worker/spawn-epic-runtime-worker";
import {
  readProcessMemoryRuntime,
  subscribeProcessMemoryProvisionalCharges,
  subscribeProcessMemorySettlements,
} from "@/stores/replica-memory/process-memory-accountant";
import {
  DESKTOP_RETENTION_PROFILE,
  getRetentionProfile,
} from "@/stores/replica-memory/retention-profile";
import {
  getEpicRuntimeWorkerFactoryOverride,
  onWorkerFactoryOverride,
} from "./epic-runtime-worker-factory-slot";

let installed:
  | {
      take: () => RuntimeWorkerLike | undefined;
      dispose: () => void;
    }
  | undefined;

export function takeEpicRuntimeWorker(): RuntimeWorkerLike {
  return installed?.take() ?? createEpicRuntimeWorker();
}

function overBudget(): boolean {
  const bytes =
    readProcessMemoryRuntime()?.accountant.snapshot().totalChargedBytes ?? 0;
  return bytes > getRetentionProfile().maxManagedDataBytes;
}

// One per renderer. A spare has no bootstrap, reporting client or bridge traffic.
// The next presentation is the only opportunity to retry a failed idle fill.
export function installSpareEpicWorker(
  desktop: boolean,
): (() => void) | undefined {
  installed?.dispose();
  if (!desktop || getRetentionProfile() !== DESKTOP_RETENTION_PROFILE) return;

  let pending: number | undefined;
  let spare: PreparedEpicRuntimeWorker | undefined;
  let generation = currentViewerGeneration();
  let disposed = false;

  function eligible(): boolean {
    return (
      !disposed &&
      generation === currentViewerGeneration() &&
      getRetentionProfile() === DESKTOP_RETENTION_PROFILE &&
      !getEpicRuntimeWorkerFactoryOverride() &&
      isDocumentVisible() &&
      !overBudget()
    );
  }

  function detach() {
    const held = spare;
    spare = undefined;
    held?.worker.removeEventListener("error", failed);
    held?.worker.removeEventListener("messageerror", failed);
    return held;
  }

  function discard() {
    if (pending !== undefined) window.cancelIdleCallback(pending);
    pending = undefined;
    detach()?.worker.terminate();
  }

  function failed(event: Event) {
    if (event.currentTarget === spare?.worker) discard();
  }

  function schedule() {
    if (pending !== undefined || spare || !eligible() || isOpenInProgress())
      return;
    if (typeof window.requestIdleCallback === "function") {
      const request = window.requestIdleCallback((deadline) => {
        if (pending !== request) return;
        pending = undefined;
        if (isOpenInProgress() || !eligible() || deadline.timeRemaining() <= 0)
          return;
        try {
          spare = prepareEpicRuntimeWorker();
          spare.worker.addEventListener("error", failed);
          spare.worker.addEventListener("messageerror", failed);
        } catch {
          // Keep ordinary foreground construction and its failure path intact.
          discard();
        }
      });
      pending = request;
    }
  }

  function take() {
    if (!spare) {
      discard();
      return undefined;
    }
    if (!eligible()) {
      discard();
      return undefined;
    }
    // The spawner installs its own fatal listeners synchronously this turn.
    return detach()?.claim();
  }

  // Coalesce bursts of provisional charges just like the managed data budget.
  let checking = false;
  function checkPressure() {
    if (checking || (!spare && pending === undefined)) return;
    checking = true;
    queueMicrotask(() => {
      checking = false;
      if (!disposed && overBudget()) discard();
    });
  }

  const stops = [
    onOpenPresented(schedule),
    onWorkerFactoryOverride(discard),
    subscribeViewerGeneration(() => {
      discard();
      generation = currentViewerGeneration();
    }),
    subscribeDocumentVisibility(() => {
      if (!isDocumentVisible()) discard();
    }),
    subscribeProcessMemorySettlements(checkPressure),
    subscribeProcessMemoryProvisionalCharges(checkPressure),
  ];
  window.addEventListener("pagehide", dispose);

  function dispose() {
    if (disposed) return;
    disposed = true;
    installed = undefined;
    discard();
    window.removeEventListener("pagehide", dispose);
    for (const stop of stops) stop();
  }
  installed = { take, dispose };
  return dispose;
}

// Production bundle changes replace the page. HMR may preserve the page and
// even the bridge version while replacing the worker implementation.
export function disposeSpareOnBundleChange(): void {
  installed?.dispose();
}
if (import.meta.hot) {
  import.meta.hot.on("vite:beforeUpdate", disposeSpareOnBundleChange);
  import.meta.hot.dispose(disposeSpareOnBundleChange);
}

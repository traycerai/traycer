import type {
  DesktopJsonValue,
  DesktopPerWindowStatePatch,
} from "@/lib/windows/types";

export const DESKTOP_PER_WINDOW_PROJECTION_DEBOUNCE_MS = 100;

export interface DesktopPerWindowProjectionBridge {
  update(patch: DesktopPerWindowStatePatch): Promise<void>;
  flush(): Promise<void>;
  dispose(): void;
}

export interface DesktopCanvasProjectionBridge extends DesktopPerWindowProjectionBridge {
  correctCanvases(
    incoming: Readonly<Record<string, DesktopJsonValue>>,
    filterPending: (canvas: DesktopJsonValue) => DesktopJsonValue,
  ): void;
}

interface DesktopPerWindowProjectionTarget {
  update(patch: DesktopPerWindowStatePatch): Promise<unknown>;
}

let activeProjectionBridge: DesktopPerWindowProjectionBridge | null = null;

export function createDebouncedDesktopPerWindowProjectionBridge(
  target: DesktopPerWindowProjectionTarget,
  debounceMs: number,
): DesktopCanvasProjectionBridge {
  let pendingPatch: DesktopPerWindowStatePatch | null = null;
  let timer: Parameters<typeof clearTimeout>[0] | null = null;
  let disposed = false;
  let writeChain: Promise<void> = Promise.resolve();
  // The detached patch may be queued behind another IPC or still in flight.
  const unsettledCanvases = new Map<
    string,
    { readonly canvas: DesktopJsonValue }
  >();

  const clearTimer = (): void => {
    if (timer === null) return;
    clearTimeout(timer);
    timer = null;
  };

  const flush = (): Promise<void> => {
    clearTimer();
    const patch = pendingPatch;
    pendingPatch = null;
    if (patch === null) return writeChain;
    const settling = Object.keys(patch.canvasByTabId ?? {}).map(
      (id) => [id, unsettledCanvases.get(id)] as const,
    );
    const attempt = writeChain
      .then(() => target.update(patch))
      .then(() => undefined)
      .finally(() => {
        for (const [id, entry] of settling) {
          if (unsettledCanvases.get(id) === entry) unsettledCanvases.delete(id);
        }
      });
    // Ordering has to survive a failed projection. A rejected `writeChain` has
    // no handler, so every later patch would chain off it and be skipped for
    // the rest of the session. Sequence on a recovered chain and hand the
    // caller the real attempt so a flush still reports its own failure.
    writeChain = attempt.catch(() => undefined);
    return attempt;
  };

  const schedule = (): void => {
    clearTimer();
    timer = setTimeout(() => {
      // A timer-driven flush has no caller to observe the rejection; the
      // recovered `writeChain` above keeps the queue alive either way.
      void flush().catch(() => undefined);
    }, debounceMs);
  };

  const enqueue = (patch: DesktopPerWindowStatePatch): void => {
    for (const [id, canvas] of Object.entries(patch.canvasByTabId ?? {})) {
      unsettledCanvases.set(id, { canvas });
    }
    pendingPatch =
      pendingPatch === null
        ? patch
        : mergePerWindowPatches(pendingPatch, patch);
    schedule();
  };

  return {
    update: (patch) => {
      if (!disposed) enqueue(patch);
      return Promise.resolve();
    },
    correctCanvases: (incoming, filterPending) => {
      if (disposed) return;
      const correction = new Map(Object.entries(incoming));
      for (const [id, { canvas }] of unsettledCanvases) {
        const filtered = filterPending(canvas);
        if (correction.has(id) || filtered !== canvas) {
          correction.set(id, filtered);
        }
      }
      if (correction.size > 0) {
        enqueue({ canvasByTabId: Object.fromEntries(correction) });
      }
    },
    flush,
    dispose: () => {
      disposed = true;
      clearTimer();
    },
  };
}

export function setActiveDesktopPerWindowProjectionBridge(
  bridge: DesktopPerWindowProjectionBridge | null,
): void {
  activeProjectionBridge = bridge;
}

export function flushActiveDesktopPerWindowProjection(): Promise<void> {
  return activeProjectionBridge?.flush() ?? Promise.resolve();
}

const SCALAR_PATCH_KEYS = [
  "epicTabs",
  "activeTabId",
  "landingDrafts",
  "activeLandingDraftId",
] as const satisfies ReadonlyArray<keyof DesktopPerWindowStatePatch>;

function mergeScalarKey<K extends keyof DesktopPerWindowStatePatch>(
  merged: DesktopPerWindowStatePatch,
  current: DesktopPerWindowStatePatch,
  next: DesktopPerWindowStatePatch,
  key: K,
): void {
  if (!(key in current) && !(key in next)) return;
  Object.assign(merged, {
    [key]: key in next ? next[key] : current[key],
  });
}

function mergePerWindowPatches(
  current: DesktopPerWindowStatePatch,
  next: DesktopPerWindowStatePatch,
): DesktopPerWindowStatePatch {
  const merged: DesktopPerWindowStatePatch = {};
  for (const key of SCALAR_PATCH_KEYS) {
    mergeScalarKey(merged, current, next, key);
  }
  if ("canvasByTabId" in current || "canvasByTabId" in next) {
    Object.assign(merged, {
      canvasByTabId: {
        ...("canvasByTabId" in current ? current.canvasByTabId : {}),
        ...("canvasByTabId" in next ? next.canvasByTabId : {}),
      },
    });
  }
  return merged;
}

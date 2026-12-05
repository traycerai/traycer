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
  readPendingLocalCanvases(): ReadonlyMap<string, DesktopJsonValue>;
  reconcileCanvases(
    incoming: Readonly<Record<string, DesktopJsonValue>>,
    corrections: Readonly<Record<string, DesktopJsonValue>>,
  ): void;
}

interface DesktopPerWindowProjectionTarget {
  update(patch: DesktopPerWindowStatePatch): Promise<unknown>;
}

interface QueuedCanvas {
  readonly canvas: DesktopJsonValue;
  readonly kind: "local" | "repair";
  /** An older repair already reached IPC, so this tab still needs a write. */
  readonly replacesSentRepair?: true;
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
  const pendingCanvases = new Set<string>();
  const unsettledCanvases = new Map<string, QueuedCanvas>();
  const inFlightCanvases = new Map<string, QueuedCanvas>();
  const detachedBatches = new Set<Map<string, QueuedCanvas>>();
  const acknowledgedLocalCanvases = new WeakSet<QueuedCanvas>();

  const clearTimer = (): void => {
    if (timer === null) return;
    clearTimeout(timer);
    timer = null;
  };

  const flush = (): Promise<void> => {
    clearTimer();
    const patch = pendingPatch;
    pendingPatch = null;
    if (patch === null && pendingCanvases.size === 0) return writeChain;
    const detached = new Map(
      [...pendingCanvases].flatMap((id) => {
        const entry = unsettledCanvases.get(id);
        return entry === undefined ? [] : [[id, entry] as const];
      }),
    );
    pendingCanvases.clear();
    detachedBatches.add(detached);
    const attempt = writeChain.then(async () => {
      detachedBatches.delete(detached);
      // A local canvas is part of the flush's persistence barrier, even
      // when another ordinary edit arrives before the IPC can start.
      const writing = [...detached].filter(([id, entry]) =>
        entry.kind === "local"
          ? !acknowledgedLocalCanvases.has(entry)
          : unsettledCanvases.get(id) === entry,
      );
      if (patch === null && writing.length === 0) return;
      for (const [id, entry] of writing) inFlightCanvases.set(id, entry);
      try {
        await target.update(
          writing.length === 0
            ? (patch ?? {})
            : {
                ...patch,
                canvasByTabId: Object.fromEntries(
                  writing.map(([id, { canvas }]) => [id, canvas]),
                ),
              },
        );
        for (const [, entry] of writing) {
          if (entry.kind === "local") acknowledgedLocalCanvases.add(entry);
        }
      } finally {
        for (const [id, entry] of writing) {
          inFlightCanvases.delete(id);
          if (unsettledCanvases.get(id) === entry) unsettledCanvases.delete(id);
        }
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

  const enqueueCanvas = (id: string, entry: QueuedCanvas): void => {
    unsettledCanvases.set(id, entry);
    pendingCanvases.add(id);
    schedule();
  };

  const correctDetachedLocalCanvases = (
    id: string,
    successor: QueuedCanvas,
  ): void => {
    // A retirement can supersede a detached local canvas before it sends.
    // Keep the barrier, but send the ruled successor instead of reviving it.
    for (const batch of detachedBatches) {
      if (batch.get(id)?.kind === "local") {
        batch.set(id, successor);
      }
    }
  };

  return {
    update: (patch) => {
      if (disposed) return Promise.resolve();
      const { canvasByTabId, ...scalars } = patch;
      for (const [id, canvas] of Object.entries(canvasByTabId ?? {})) {
        enqueueCanvas(id, { kind: "local", canvas });
      }
      if (canvasByTabId === undefined || Object.keys(scalars).length > 0) {
        pendingPatch =
          pendingPatch === null
            ? scalars
            : mergePerWindowPatches(pendingPatch, scalars);
        schedule();
      }
      return Promise.resolve();
    },
    readPendingLocalCanvases: () =>
      new Map(
        [...unsettledCanvases].flatMap(([id, entry]) =>
          entry.kind === "local" ? [[id, entry.canvas] as const] : [],
        ),
      ),
    reconcileCanvases: (incoming, corrections) => {
      if (disposed) return;
      const tabs = new Set([
        ...unsettledCanvases.keys(),
        ...Object.keys(corrections),
      ]);
      for (const id of tabs) {
        const queued = unsettledCanvases.get(id);
        const sent = inFlightCanvases.get(id);
        const corrected = Object.hasOwn(corrections, id)
          ? corrections[id]
          : undefined;
        if (queued?.kind === "local") {
          if (corrected !== undefined) {
            const successor: QueuedCanvas = {
              kind: "local",
              canvas: corrected,
            };
            correctDetachedLocalCanvases(id, successor);
            enqueueCanvas(id, successor);
          } else if (sent === queued) {
            enqueueCanvas(id, { kind: "local", canvas: queued.canvas });
          }
          continue;
        }
        // An unsent correction can be dropped. Once sent, keep the newest
        // desktop winner queued behind it until that winner is written.
        const replacesSentRepair =
          sent !== undefined || queued?.replacesSentRepair === true;
        if (corrected !== undefined || replacesSentRepair) {
          enqueueCanvas(id, {
            kind: "repair",
            canvas:
              corrected === undefined ? (incoming[id] ?? null) : corrected,
            ...(replacesSentRepair ? { replacesSentRepair: true } : {}),
          });
        } else {
          unsettledCanvases.delete(id);
          pendingCanvases.delete(id);
        }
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
  return merged;
}

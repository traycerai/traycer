import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostRemovalState } from "../../../ipc-contracts/host-management-types";

/**
 * **The initial load must never overwrite a completed mutation** (the
 * remove-vs-preflight cache race).
 *
 * `isHostRemovedByUser()` lazily loads the sentinel from disk on first call.
 * That load is async, and `markHostRemovedByUser()` /
 * `clearHostRemovedByUser()` can start AND fully complete while it is still
 * in flight - `removeTraycer` and the launch-time converge preflight run
 * concurrently by design, so this is a real interleaving, not a theoretical
 * one. The load's result is then a PRE-mutation snapshot of the file; caching
 * it unconditionally overwrites the value the mutation just confirmed to
 * disk, and every subsequent gate (`convergeReady`, `respawn`,
 * `recoverIfDown`, `applyStaged`) reads the stale answer from cache until the
 * process restarts. For `mark` that means the app can silently reinstall the
 * host the user just removed - exactly what the sentinel exists to prevent.
 *
 * The store is faked HERE (unlike the sibling sentinel-contract suite, which
 * deliberately uses the real writer): disk-load timing is the
 * nondeterministic boundary under test, and only a controllable load can hold
 * the initial read open while a mutation completes. The fake preserves the
 * real store's contract - `load()` never rejects, `save()` mutates the
 * backing value, mark's readback load sees the post-save value.
 */

// Mutable fake-store state, reset per test. `capturedLoads` holds loads that
// were captured instead of resolving immediately; each entry also snapshots
// the disk value AT CALL TIME, which is what a real slow read would return.
let diskValue: HostRemovalState;
let loadCalls: number;
let deferNextLoad: boolean;
let capturedLoads: Array<{
  gate: PromiseWithResolvers<HostRemovalState>;
  snapshot: HostRemovalState;
}>;
// Called when a load is captured, so a test waits on the load itself.
let onLoadCaptured: (() => void) | null;

vi.mock("electron", () => ({
  app: {
    getPath: vi.fn(() => "/tmp/unused-by-faked-store"),
    isPackaged: false,
    getAppPath: vi.fn(() => "/tmp"),
  },
}));

vi.mock("electron-log", () => ({
  default: {
    transports: { file: { level: "info" }, console: { level: "info" } },
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

vi.mock("../../app/json-file-store", () => ({
  createJsonFileStore: () => ({
    load: (): Promise<HostRemovalState> => {
      loadCalls += 1;
      if (deferNextLoad) {
        deferNextLoad = false;
        const entry = {
          gate: Promise.withResolvers<HostRemovalState>(),
          snapshot: { ...diskValue },
        };
        capturedLoads.push(entry);
        onLoadCaptured?.();
        return entry.gate.promise;
      }
      return Promise.resolve({ ...diskValue });
    },
    save: (value: HostRemovalState): Promise<void> => {
      diskValue = { ...value };
      return Promise.resolve();
    },
    saveStrict: (value: HostRemovalState): Promise<void> => {
      diskValue = { ...value };
      return Promise.resolve();
    },
    flush: (): Promise<void> => Promise.resolve(),
  }),
}));

const {
  __resetHostRemovalStateForTest,
  clearHostRemovedByUser,
  isHostRemovedByUser,
  markHostRemovedByUser,
  onHostRemovalStateChanged,
} = await import("../host-removal-state");

/**
 * Starts a mark and returns it, in an object, once its readback load is held
 * open. (A bare promise returned from an async function would be awaited.)
 */
async function markWithReadbackHeld(): Promise<{
  readonly marking: Promise<void>;
}> {
  const captured = Promise.withResolvers<void>();
  onLoadCaptured = captured.resolve;
  deferNextLoad = true;
  const marking = markHostRemovedByUser();
  await captured.promise;
  return { marking };
}

/** Release captured load N with the disk snapshot it would really have read. */
function releaseCapturedLoad(index: number): void {
  const entry = capturedLoads[index];
  entry.gate.resolve(entry.snapshot);
}

describe("host-removal-state: initial load vs completed mutation", () => {
  beforeEach(() => {
    diskValue = { removedByUser: false };
    loadCalls = 0;
    deferNextLoad = false;
    capturedLoads = [];
    onLoadCaptured = null;
    __resetHostRemovalStateForTest();
  });

  afterEach(() => {
    __resetHostRemovalStateForTest();
  });

  it("a stale initial load cannot overwrite a completed mark", async () => {
    deferNextLoad = true;
    const firstRead = isHostRemovedByUser();

    await markHostRemovedByUser();

    releaseCapturedLoad(0);

    await expect(firstRead).resolves.toBe(true);
    await expect(isHostRemovedByUser()).resolves.toBe(true);
  });

  it("a stale initial load cannot resurrect a cleared sentinel", async () => {
    diskValue = { removedByUser: true };

    deferNextLoad = true;
    const firstRead = isHostRemovedByUser();

    await clearHostRemovedByUser();

    releaseCapturedLoad(0);

    await expect(firstRead).resolves.toBe(false);
    await expect(isHostRemovedByUser()).resolves.toBe(false);
  });

  it("concurrent first reads share one disk load", async () => {
    deferNextLoad = true;
    const a = isHostRemovedByUser();
    const b = isHostRemovedByUser();

    releaseCapturedLoad(0);

    await expect(a).resolves.toBe(false);
    await expect(b).resolves.toBe(false);
    expect(loadCalls).toBe(1);
  });

  it("plain first read still adopts the disk value", async () => {
    diskValue = { removedByUser: true };
    await expect(isHostRemovedByUser()).resolves.toBe(true);
    await expect(isHostRemovedByUser()).resolves.toBe(true);
    expect(loadCalls).toBe(1);
  });

  it("a stale mark readback cannot overwrite a clear that began after the mark did", async () => {
    const { marking } = await markWithReadbackHeld();
    // Called, not awaited: the clear may be queued behind the mark, and the
    // readback is released while it is still pending.
    const clearing = clearHostRemovedByUser();
    releaseCapturedLoad(0);
    await Promise.all([marking, clearing]);

    await expect(isHostRemovedByUser()).resolves.toBe(false);
    expect(diskValue).toEqual({ removedByUser: false });
  });

  it("a mark begun from the clear's change notification is not undone by the clear's own save", async () => {
    await markHostRemovedByUser();
    const reentry: { marking: Promise<void> | null } = { marking: null };
    const stop = onHostRemovalStateChanged(() => {
      // Detached first, so the nested mark's own notification does not recurse.
      stop();
      reentry.marking = markHostRemovedByUser();
    });

    const clearing = clearHostRemovedByUser();
    await Promise.all([clearing, reentry.marking]);

    expect(reentry.marking).not.toBeNull();
    await expect(isHostRemovedByUser()).resolves.toBe(true);
    expect(diskValue).toEqual({ removedByUser: true });
  });

  it("a mark whose readback shows nothing on disk fails, and a clear that began meanwhile stays", async () => {
    const { marking } = await markWithReadbackHeld();
    const clearing = clearHostRemovedByUser();
    // The held readback reports the write was lost.
    capturedLoads[0].gate.resolve({ removedByUser: false });

    await expect(marking).rejects.toThrow(/persist host removal state/);
    await clearing;
    await expect(isHostRemovedByUser()).resolves.toBe(false);
    expect(diskValue).toEqual({ removedByUser: false });
  });
});

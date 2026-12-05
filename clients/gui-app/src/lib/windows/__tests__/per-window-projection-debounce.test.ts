import { describe, expect, it } from "vitest";
import { createDebouncedDesktopPerWindowProjectionBridge } from "@/lib/windows/per-window-projection-debounce";
import type { DesktopPerWindowStatePatch } from "@/lib/windows/types";

/**
 * The debounce interval is parked far past the test so only the explicit
 * `flush()` calls drive the write chain; each test disposes the bridge to drop
 * the trailing timer.
 */
const NEVER_FIRES_MS = 60_000;

function failingOnceTarget(): {
  readonly update: (patch: DesktopPerWindowStatePatch) => Promise<unknown>;
  readonly attempts: readonly DesktopPerWindowStatePatch[];
} {
  const attempts: DesktopPerWindowStatePatch[] = [];
  let failNext = true;
  return {
    attempts,
    update: (patch) => {
      attempts.push(patch);
      if (!failNext) return Promise.resolve();
      failNext = false;
      return Promise.reject(new Error("projection failed"));
    },
  };
}

describe("createDebouncedDesktopPerWindowProjectionBridge", () => {
  it("keeps projecting after a failed write instead of wedging the queue", async () => {
    const target = failingOnceTarget();
    const bridge = createDebouncedDesktopPerWindowProjectionBridge(
      target,
      NEVER_FIRES_MS,
    );

    await bridge.update({ activeTabId: "tab-a" });
    await expect(bridge.flush()).rejects.toThrow("projection failed");

    // Without recovering the chain the rejected promise is what the next patch
    // chains off, so `target.update` is never reached again for the rest of the
    // session and the window silently stops persisting.
    await bridge.update({ activeTabId: "tab-b" });
    await expect(bridge.flush()).resolves.toBeUndefined();

    expect(target.attempts).toEqual([
      { activeTabId: "tab-a" },
      { activeTabId: "tab-b" },
    ]);
    bridge.dispose();
  });

  it("reports the failure to the caller that flushed it", async () => {
    const target = failingOnceTarget();
    const bridge = createDebouncedDesktopPerWindowProjectionBridge(
      target,
      NEVER_FIRES_MS,
    );

    await bridge.update({ activeTabId: "tab-a" });
    await expect(bridge.flush()).rejects.toThrow("projection failed");

    // A flush with nothing pending settles on the recovered chain rather than
    // re-raising an already-reported failure.
    await expect(bridge.flush()).resolves.toBeUndefined();
    bridge.dispose();
  });

  it("reports a rejected canvas write to its caller and still writes the next canvas", async () => {
    const target = failingOnceTarget();
    const bridge = createDebouncedDesktopPerWindowProjectionBridge(
      target,
      NEVER_FIRES_MS,
    );
    try {
      await bridge.update({ canvasByTabId: { tab: { tiles: ["A"] } } });
      await expect(bridge.flush()).rejects.toThrow("projection failed");

      await bridge.update({ canvasByTabId: { tab: { tiles: ["A", "C"] } } });
      await expect(bridge.flush()).resolves.toBeUndefined();

      expect(target.attempts).toEqual([
        { canvasByTabId: { tab: { tiles: ["A"] } } },
        { canvasByTabId: { tab: { tiles: ["A", "C"] } } },
      ]);
    } finally {
      bridge.dispose();
    }
  });

  it("merges queued patches: scalars take the last value, canvases accumulate, explicit nulls stay", async () => {
    const updates: DesktopPerWindowStatePatch[] = [];
    const bridge = createDebouncedDesktopPerWindowProjectionBridge(
      {
        update: (patch) => {
          updates.push(patch);
          return Promise.resolve();
        },
      },
      NEVER_FIRES_MS,
    );
    try {
      await bridge.update({
        activeTabId: "tab-a",
        canvasByTabId: { one: { tiles: ["A"] } },
      });
      await bridge.update({
        activeTabId: "tab-b",
        canvasByTabId: { two: null },
      });
      await bridge.flush();

      expect(updates).toEqual([
        {
          activeTabId: "tab-b",
          canvasByTabId: { one: { tiles: ["A"] }, two: null },
        },
      ]);
    } finally {
      bridge.dispose();
    }
  });

  it("keeps a newer explicit deletion when the preceding write settles", async () => {
    const updates: DesktopPerWindowStatePatch[] = [];
    const first = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    const bridge = createDebouncedDesktopPerWindowProjectionBridge(
      {
        update: (patch) => {
          updates.push(patch);
          if (updates.length > 1) return Promise.resolve();
          started.resolve();
          return first.promise;
        },
      },
      NEVER_FIRES_MS,
    );
    try {
      await bridge.update({ canvasByTabId: { tab: { tile: "C" } } });
      const writing = bridge.flush();
      // The preceding write is on the wire when the deletion supersedes it.
      await started.promise;

      await bridge.update({
        canvasByTabId: { tab: null, other: { tile: "D" } },
      });
      first.resolve();
      await writing;
      await bridge.flush();

      expect(updates).toEqual([
        { canvasByTabId: { tab: { tile: "C" } } },
        { canvasByTabId: { tab: null, other: { tile: "D" } } },
      ]);
    } finally {
      bridge.dispose();
    }
  });

  it("acknowledges the older edit its flush detached while a newer edit stays queued behind an unrelated write", async () => {
    const updates: DesktopPerWindowStatePatch[] = [];
    const held = Promise.withResolvers<void>();
    const bridge = createDebouncedDesktopPerWindowProjectionBridge(
      {
        update: (patch) => {
          updates.push(patch);
          return updates.length === 1 ? held.promise : Promise.resolve();
        },
      },
      NEVER_FIRES_MS,
    );
    try {
      await bridge.update({ activeTabId: "tab-x" });
      const unrelated = bridge.flush();
      await bridge.update({ canvasByTabId: { tab: { tiles: ["A", "C"] } } });
      const detached = bridge.flush();
      // A newer edit of the same tab arrives after the flush detached the older one.
      await bridge.update({
        canvasByTabId: { tab: { tiles: ["A", "C", "D"] } },
      });

      held.resolve();
      await unrelated;
      await detached;

      // The barrier was for the older edit; the newer one is still queued.
      expect(updates).toEqual([
        { activeTabId: "tab-x" },
        { canvasByTabId: { tab: { tiles: ["A", "C"] } } },
      ]);

      await bridge.flush();
      expect(updates).toEqual([
        { activeTabId: "tab-x" },
        { canvasByTabId: { tab: { tiles: ["A", "C"] } } },
        { canvasByTabId: { tab: { tiles: ["A", "C", "D"] } } },
      ]);
    } finally {
      bridge.dispose();
    }
  });
});

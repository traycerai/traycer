import { describe, expect, it } from "vitest";
import { createDebouncedDesktopPerWindowProjectionBridge } from "@/lib/windows/per-window-projection-debounce";
import type {
  DesktopJsonValue,
  DesktopPerWindowStatePatch,
} from "@/lib/windows/types";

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
      bridge.reconcileCanvases({ tab: { tiles: [] } }, {});
      await bridge.flush();

      expect(updates).toEqual([
        { canvasByTabId: { tab: { tile: "C" } } },
        { canvasByTabId: { tab: null, other: { tile: "D" } } },
      ]);
    } finally {
      bridge.dispose();
    }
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

  it("persists the corrected successor, never the retired tile, when the first detached flush resolves after a correction landed on a newer local edit", async () => {
    const OLDER: DesktopJsonValue = { tiles: ["A", "C", "B"] };
    const NEWER: DesktopJsonValue = { tiles: ["A", "C", "D", "B"] };
    const CORRECTED: DesktopJsonValue = { tiles: ["A", "C", "D"] };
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
      // An unrelated write holds the chain.
      await bridge.update({ activeTabId: "tab-x" });
      const unrelated = bridge.flush();

      // The older local canvas is detached by an explicit flush and queued
      // behind it; a newer local edit is then pending beside it.
      await bridge.update({ canvasByTabId: { tab: OLDER } });
      const detached = bridge.flush();
      await bridge.update({ canvasByTabId: { tab: NEWER } });

      // B retires: the ruling for the newer canvas arrives before any of it is sent.
      bridge.reconcileCanvases({ tab: OLDER }, { tab: CORRECTED });
      held.resolve();
      await unrelated;
      await detached;

      // The first detached flush has resolved: the retired tile is never
      // written back, and the corrected successor is already stored. No other
      // flush and no timer has run.
      expect(updates).toEqual([
        { activeTabId: "tab-x" },
        { canvasByTabId: { tab: CORRECTED } },
      ]);
      expect([...bridge.readPendingLocalCanvases()]).toEqual([]);

      // A later barrier has nothing left to write.
      await bridge.flush();
      expect(updates).toHaveLength(2);
    } finally {
      bridge.dispose();
    }
  });

  describe("a correction-only canvas superseded by the desktop's clean canvas", () => {
    const DIRTY: DesktopJsonValue = { tiles: ["A", "B"] };
    const CORRECTION: DesktopJsonValue = { tiles: ["A"] };
    const CLEAN_CASES: ReadonlyArray<
      readonly [
        string,
        Readonly<Record<string, DesktopJsonValue>>,
        DesktopJsonValue,
      ]
    > = [
      ["a clean canvas", { tab: { tiles: ["A", "X"] } }, { tiles: ["A", "X"] }],
      // A tab missing from the incoming record is a deletion, written as an
      // explicit null rather than dropped from the patch.
      ["a deletion", {}, null],
    ];

    /** A bridge that owes the correction [A] for a tab the desktop holds as the dirty [A, B]. */
    function bridgeOwingCorrection(
      update: (patch: DesktopPerWindowStatePatch) => Promise<unknown>,
    ) {
      const bridge = createDebouncedDesktopPerWindowProjectionBridge(
        { update },
        NEVER_FIRES_MS,
      );
      bridge.reconcileCanvases({ tab: DIRTY }, { tab: CORRECTION });
      return bridge;
    }

    it("reports only genuine local intent as pending, never the owed correction", () => {
      const bridge = bridgeOwingCorrection(() => Promise.resolve());
      try {
        void bridge.update({ canvasByTabId: { other: { tiles: ["L"] } } });

        expect([...bridge.readPendingLocalCanvases()]).toEqual([
          ["other", { tiles: ["L"] }],
        ]);
      } finally {
        bridge.dispose();
      }
    });

    it.each(CLEAN_CASES)(
      "writes nothing for the stale correction when %s arrives before the debounce",
      async (_name, incoming) => {
        const updates: DesktopPerWindowStatePatch[] = [];
        const bridge = bridgeOwingCorrection((patch) => {
          updates.push(patch);
          return Promise.resolve();
        });
        try {
          bridge.reconcileCanvases(incoming, {});
          await bridge.flush();

          expect(updates).toEqual([]);
        } finally {
          bridge.dispose();
        }
      },
    );

    it.each(CLEAN_CASES)(
      "skips the stale correction entirely when %s arrives after it was detached but never sent, behind a blocked write",
      async (_name, incoming) => {
        const updates: DesktopPerWindowStatePatch[] = [];
        const blocked = Promise.withResolvers<void>();
        const bridge = createDebouncedDesktopPerWindowProjectionBridge(
          {
            update: (patch) => {
              updates.push(patch);
              return updates.length === 1 ? blocked.promise : Promise.resolve();
            },
          },
          NEVER_FIRES_MS,
        );
        try {
          // An earlier write holds the chain, so the correction detached by the
          // next flush is queued behind it and has not left the renderer.
          await bridge.update({ activeTabId: "tab-x" });
          const first = bridge.flush();
          bridge.reconcileCanvases({ tab: DIRTY }, { tab: CORRECTION });
          const detached = bridge.flush();

          bridge.reconcileCanvases(incoming, {});
          blocked.resolve();
          await first;
          await detached;
          await bridge.flush();

          expect(updates).toEqual([{ activeTabId: "tab-x" }]);
        } finally {
          bridge.dispose();
        }
      },
    );

    it.each(CLEAN_CASES)(
      "writes the desktop's canvas after the stale correction when %s arrives while that correction is still in flight",
      async (_name, incoming, compensation) => {
        const updates: DesktopPerWindowStatePatch[] = [];
        const inFlight = Promise.withResolvers<void>();
        const sent = Promise.withResolvers<void>();
        const bridge = bridgeOwingCorrection((patch) => {
          updates.push(patch);
          if (updates.length > 1) return Promise.resolve();
          sent.resolve();
          return inFlight.promise;
        });
        try {
          const writing = bridge.flush();
          await sent.promise;

          // The snapshot is delivered while the stale correction is unsettled.
          bridge.reconcileCanvases(incoming, {});
          inFlight.resolve();
          await writing;
          await bridge.flush();

          expect(updates).toEqual([
            { canvasByTabId: { tab: CORRECTION } },
            { canvasByTabId: { tab: compensation } },
          ]);
        } finally {
          bridge.dispose();
        }
      },
    );

    it("writes only the latest snapshot's canvas when a second clean snapshot arrives after the stale write settled, while the first compensation is still debounced", async () => {
      const updates: DesktopPerWindowStatePatch[] = [];
      const inFlight = Promise.withResolvers<void>();
      const sent = Promise.withResolvers<void>();
      const bridge = bridgeOwingCorrection((patch) => {
        updates.push(patch);
        if (updates.length > 1) return Promise.resolve();
        sent.resolve();
        return inFlight.promise;
      });
      try {
        const writing = bridge.flush();
        await sent.promise;

        bridge.reconcileCanvases({ tab: { tiles: ["A", "X"] } }, {});
        // The stale write settles while the first compensation is still
        // debounced; the bridge must remember the repair was sent.
        inFlight.resolve();
        await writing;
        bridge.reconcileCanvases({ tab: { tiles: ["A", "X", "Y"] } }, {});
        await bridge.flush();

        expect(updates).toEqual([
          { canvasByTabId: { tab: CORRECTION } },
          { canvasByTabId: { tab: { tiles: ["A", "X", "Y"] } } },
        ]);
      } finally {
        bridge.dispose();
      }
    });
  });
});

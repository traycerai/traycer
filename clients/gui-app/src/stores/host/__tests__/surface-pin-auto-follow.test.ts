import { beforeEach, describe, expect, it } from "vitest";
import type { HostLeaseSnapshot } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import {
  composerSurfaceKey,
  isSurfacePinDeposed,
  isSurfacePinFleetKnown,
  resolvedSurfaceHostId,
  useSurfaceHostSelectionStore,
  type SurfacePinFleetView,
} from "@/stores/host/surface-host-selection-store";

/**
 * Pure-function suite over the per-surface pin's auto-follow / sticky-return
 * rule (redesign, host-lifecycle epic): a pin resolves to its own host while
 * that host can serve, and to `effective` while it cannot - and the pin
 * itself is NEVER cleared by death, which is what makes the return sticky.
 *
 * `isSurfacePinDeposed` is exercised both directly and through
 * `resolvedSurfaceHostId` (which is defined in terms of it), so a regression
 * in either shows up here without standing up React or a fleet-reporting
 * hook.
 */

function readyLease(hostId: string): HostLeaseSnapshot {
  return { hostId, status: "ready", dead: null };
}

function deadLease(hostId: string): HostLeaseSnapshot {
  return { hostId, status: "dead", dead: { reason: "offline" } };
}

function restartingLease(hostId: string): HostLeaseSnapshot {
  return { hostId, status: "restarting-expected", dead: null };
}

function fleet(
  authorityAttached: boolean,
  leases: readonly HostLeaseSnapshot[],
): SurfacePinFleetView {
  return { authorityAttached, leases };
}

function resetStore(): void {
  window.localStorage.clear();
  useSurfaceHostSelectionStore.getState().resetForTests();
}

describe("surface pin auto-follow / sticky return", () => {
  beforeEach(resetStore);

  it("1. unpinned resolves to effective, whatever the fleet says", () => {
    // Even a fleet where the effective host itself reads dead must not change
    // this: `resolvedSurfaceHostId` only consults the fleet when a pin is
    // present (`selection !== null`).
    expect(
      resolvedSurfaceHostId(
        null,
        "host-eff",
        fleet(true, [deadLease("host-eff")]),
      ),
    ).toBe("host-eff");
  });

  it("2. pinned host with a ready lease resolves to the pin", () => {
    expect(
      resolvedSurfaceHostId(
        "host-pin",
        "host-eff",
        fleet(true, [readyLease("host-pin")]),
      ),
    ).toBe("host-pin");
  });

  it("3. pinned host with a dead lease auto-follows to effective", () => {
    expect(
      resolvedSurfaceHostId(
        "host-pin",
        "host-eff",
        fleet(true, [deadLease("host-pin")]),
      ),
    ).toBe("host-eff");
  });

  it("4. sticky return: resolves pin -> effective -> pin across a dead-then-ready cycle, with the stored selection unchanged throughout", () => {
    const surfaceKey = "sticky-return-surface";
    useSurfaceHostSelectionStore
      .getState()
      .setSelection(surfaceKey, "host-pin");
    const selection = (): string | null =>
      useSurfaceHostSelectionStore.getState().selections[surfaceKey] ?? null;

    expect(
      resolvedSurfaceHostId(
        selection(),
        "host-eff",
        fleet(true, [readyLease("host-pin")]),
      ),
    ).toBe("host-pin");
    expect(selection()).toBe("host-pin");

    expect(
      resolvedSurfaceHostId(
        selection(),
        "host-eff",
        fleet(true, [deadLease("host-pin")]),
      ),
    ).toBe("host-eff");
    expect(selection()).toBe("host-pin");

    expect(
      resolvedSurfaceHostId(
        selection(),
        "host-eff",
        fleet(true, [readyLease("host-pin")]),
      ),
    ).toBe("host-pin");
    expect(selection()).toBe("host-pin");
  });

  it("5. pinned host with a restarting-expected lease resolves to the pin (a hold, not a death)", () => {
    // This is the case that distinguishes `status === "dead"` from
    // `!isUsableForSelection`: `restarting-expected` is not usable for
    // candidate selection, but it is also not `dead`. A pin is an incumbent,
    // not a candidate, so it holds through an expected restart exactly like
    // the app-wide failover does.
    expect(
      resolvedSurfaceHostId(
        "host-pin",
        "host-eff",
        fleet(true, [restartingLease("host-pin")]),
      ),
    ).toBe("host-pin");
    expect(
      isSurfacePinDeposed(
        "host-pin",
        fleet(true, [restartingLease("host-pin")]),
      ),
    ).toBe(false);
  });

  it("6. pinned host resolves to the pin when the authority has not attached yet (bootstrap is not death)", () => {
    expect(
      resolvedSurfaceHostId(
        "host-pin",
        "host-eff",
        // Even a dead-looking lease must not matter here: the attach guard
        // short-circuits before the lease set is ever consulted.
        fleet(false, [deadLease("host-pin")]),
      ),
    ).toBe("host-pin");
  });

  it("7. pinned host resolves to the pin when the fleet is attached but empty (empty set is not an answer)", () => {
    expect(resolvedSurfaceHostId("host-pin", "host-eff", fleet(true, []))).toBe(
      "host-pin",
    );
  });

  it("8. pinned host resolves to effective when a non-empty fleet no longer lists it (the host left the fleet)", () => {
    expect(
      resolvedSurfaceHostId(
        "host-pin",
        "host-eff",
        fleet(true, [readyLease("host-other")]),
      ),
    ).toBe("host-eff");
  });

  it("9. isSurfacePinFleetKnown is false when unattached and false when the lease set is empty; true otherwise", () => {
    expect(isSurfacePinFleetKnown(fleet(false, []))).toBe(false);
    expect(isSurfacePinFleetKnown(fleet(false, [readyLease("host-a")]))).toBe(
      false,
    );
    expect(isSurfacePinFleetKnown(fleet(true, []))).toBe(false);
    expect(isSurfacePinFleetKnown(fleet(true, [readyLease("host-a")]))).toBe(
      true,
    );
  });

  it("10. clearPinsForHost removes the keys pinned to that host, but not a composer's, and leaves other hosts' pins untouched", () => {
    const store = useSurfaceHostSelectionStore.getState();
    store.setSelection("surface-1", "host-a");
    store.setSelection("surface-2", "host-a");
    store.setSelection("surface-3", "host-b");
    // A window's composer keeps its pick until the person picks again.
    const composer = composerSurfaceKey("window-1");
    store.setSelection(composer, "host-a");

    useSurfaceHostSelectionStore.getState().clearPinsForHost("host-a");

    const selections = useSurfaceHostSelectionStore.getState().selections;
    expect(selections["surface-1"]).toBeUndefined();
    expect(selections["surface-2"]).toBeUndefined();
    expect(selections["surface-3"]).toBe("host-b");
    expect(selections[composer]).toBe("host-a");
  });

  it("11. clearPinsForHost on a host nobody is pinned to does not change the selections object identity", () => {
    useSurfaceHostSelectionStore.getState().setSelection("surface-1", "host-b");
    const before = useSurfaceHostSelectionStore.getState().selections;

    useSurfaceHostSelectionStore
      .getState()
      .clearPinsForHost("host-nobody-pins");

    expect(useSurfaceHostSelectionStore.getState().selections).toBe(before);
  });

  it("12. latchOnFirstUse does not overwrite an existing pin (keeps the sticky return alive)", () => {
    const store = useSurfaceHostSelectionStore.getState();
    store.setSelection("surface-1", "host-original");

    store.latchOnFirstUse("surface-1", "host-other");

    expect(
      useSurfaceHostSelectionStore.getState().selections["surface-1"],
    ).toBe("host-original");
  });

  it("13. a pin to a sleeping sandbox shows the fallback until its lease is live, then resolves to the sandbox itself", () => {
    // A `pin` pick of a suspended sandbox stores the pin at once and wakes it
    // (`wakeSandboxOnPick`); the sandbox's lease reads dead while it sleeps.
    const surfaceKey = "sleeping-sandbox-pick";
    useSurfaceHostSelectionStore
      .getState()
      .setSelection(surfaceKey, "sbx-host");
    const selection = (): string | null =>
      useSurfaceHostSelectionStore.getState().selections[surfaceKey] ?? null;

    // Asleep: the chip shows the fallback, the pin is kept.
    expect(
      resolvedSurfaceHostId(
        selection(),
        "host-laptop",
        fleet(true, [readyLease("host-laptop"), deadLease("sbx-host")]),
      ),
    ).toBe("host-laptop");
    expect(selection()).toBe("sbx-host");

    // Awake: the same pin answers itself, with no second pick.
    expect(
      resolvedSurfaceHostId(
        selection(),
        "host-laptop",
        fleet(true, [readyLease("host-laptop"), readyLease("sbx-host")]),
      ),
    ).toBe("sbx-host");
    expect(selection()).toBe("sbx-host");
  });
});

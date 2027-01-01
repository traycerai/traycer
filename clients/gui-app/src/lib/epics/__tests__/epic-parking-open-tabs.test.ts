import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  __resetEpicParkingForTests,
  isEpicParked,
  subscribeEpicParking,
} from "@/lib/epics/epic-parking";
import {
  __syncEpicParkingOpenTabsForTests,
  holdEpicSession,
} from "@/lib/epics/epic-parking-open-tabs";
import { setEpicSurfaceVisibility } from "@/lib/browser-view/tiles/surface-host-opened-tab";
import { __resetCrossWindowEpicVisibilityForTests } from "@/lib/epics/cross-window-epic-visibility";
import { PARK_HIDDEN_EPIC_AFTER_MS } from "@/stores/replica-memory/retention-profile";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";

// Derive one entry per epic from openTabOrder, even with several tabs
// for a single epic. A tabsById entry alone need not be open.

function resetCanvasStore(): void {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
}

function openEpicTab(tabId: string, epicId: string): void {
  useEpicCanvasStore.getState().openEpicTabWithId(tabId, epicId, epicId);
}

describe("epic-parking-open-tabs.ts: open-set reconciliation", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    __resetEpicParkingForTests();
    __getOpenEpicRegistryForTests().disposeAll();
    __resetCrossWindowEpicVisibilityForTests();
    resetCanvasStore();
    vi.useRealTimers();
  });

  it("arms a park window for a tab opened through the canvas store, with no explicit sync call", () => {
    // Explicit sync would hide a missing module-level store subscription.
    const EPIC = "epic-open-tabs-live-subscription";
    const TAB = "tab-open-tabs-live-subscription";
    openEpicTab(TAB, EPIC);

    setEpicSurfaceVisibility(EPIC, "view-a", false);
    vi.advanceTimersByTime(PARK_HIDDEN_EPIC_AFTER_MS);

    expect(isEpicParked(EPIC)).toBe(true);
  });

  it("keeps one open-set entry per epic: a second tab on it survives the first tab's close, and only the last close un-parks it", () => {
    const EPIC = "epic-open-tabs-dedup";
    const TAB_A = "tab-open-tabs-dedup-a";
    const TAB_B = "tab-open-tabs-dedup-b";
    openEpicTab(TAB_A, EPIC);
    openEpicTab(TAB_B, EPIC);

    setEpicSurfaceVisibility(EPIC, "view-a", false);
    vi.advanceTimersByTime(PARK_HIDDEN_EPIC_AFTER_MS);
    expect(isEpicParked(EPIC)).toBe(true);

    const notified: string[] = [];
    const unsubscribe = subscribeEpicParking((epicId) => {
      notified.push(epicId);
    });
    try {
      // Closing ONE of two tabs on the epic must not remove its open-set
      // entry: `openEpicIds()` is a SET of epic ids derived from
      // `openTabOrder`, not a per-tab count, so the epic is still open
      // through TAB_B. Its parked state must survive TAB_A closing.
      useEpicCanvasStore.getState().closeTab(TAB_A);
      expect(isEpicParked(EPIC)).toBe(true);
      expect(notified).toEqual([]);

      // The tab closed above still lives in `tabsById` (closed tabs are
      // retained there so their canvases can be restored) but is gone from
      // `openTabOrder` - proving the reconciler reads the order list, the
      // stated authority, and not the record map.
      expect(useEpicCanvasStore.getState().tabsById[TAB_A]).not.toBeUndefined();
      expect(useEpicCanvasStore.getState().openTabOrder).not.toContain(TAB_A);

      useEpicCanvasStore.getState().closeTab(TAB_B);
      expect(isEpicParked(EPIC)).toBe(false);
      expect(notified).toEqual([EPIC]);
    } finally {
      unsubscribe();
    }
  });
});

describe("epic-parking-open-tabs.ts: a task held without a tab", () => {
  const releases: Array<() => void> = [];

  function hold(epicId: string, holderId: string): () => void {
    const release = holdEpicSession(epicId, holderId);
    releases.push(release);
    return release;
  }

  /** A hidden epic parks only while this window counts it as open. */
  function parksWhenHidden(epicId: string): void {
    setEpicSurfaceVisibility(epicId, "view-a", false);
    vi.advanceTimersByTime(PARK_HIDDEN_EPIC_AFTER_MS);
  }

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    for (const release of releases.splice(0)) release();
    __resetEpicParkingForTests();
    __getOpenEpicRegistryForTests().disposeAll();
    __resetCrossWindowEpicVisibilityForTests();
    resetCanvasStore();
    vi.useRealTimers();
  });

  it("counts as open until it is released", () => {
    const release = hold("epic-held", "holder-a");
    parksWhenHidden("epic-held");
    expect(isEpicParked("epic-held")).toBe(true);

    release();

    expect(isEpicParked("epic-held")).toBe(false);
  });

  it("stays open for its tab after the holder is released, and for the holder after the tab closes", () => {
    const EPIC = "epic-held-with-tab";
    openEpicTab("tab-held", EPIC);
    const release = hold(EPIC, "holder-a");
    parksWhenHidden(EPIC);

    useEpicCanvasStore.getState().closeTab("tab-held");
    expect(isEpicParked(EPIC)).toBe(true);

    openEpicTab("tab-held-again", EPIC);
    release();
    expect(isEpicParked(EPIC)).toBe(true);
  });

  it("stays open until the last of two holders is released", () => {
    const first = hold("epic-held-twice", "holder-a");
    const second = hold("epic-held-twice", "holder-b");
    parksWhenHidden("epic-held-twice");

    first();
    expect(isEpicParked("epic-held-twice")).toBe(true);

    second();
    expect(isEpicParked("epic-held-twice")).toBe(false);
  });
});

describe("epic-parking-open-tabs.ts: import-order independence", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetModules();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("captures a tab that was already open before this module's own first import", async () => {
    // The module's doc states the constraint this pins: "the mirror has to
    // be live before any tab opens." Its `syncOpenEpicTabs()` also runs
    // ONCE, eagerly, at import - not only inside the subscription - and that
    // eager call is what has to notice a tab that opened before the module
    // ever loaded, since no subscription existed yet to catch the mutation
    // itself. `vi.resetModules()` plus a fully dynamic import graph is the
    // only way to control that ordering directly: every top-level import in
    // this file already resolved before this test runs, so reaching for
    // them here would silently use the STALE, already-initialized modules
    // and prove nothing about import order.
    const canvasModule = await import("@/stores/epics/canvas/store");
    const EPIC = "epic-open-tabs-import-order";
    const TAB = "tab-open-tabs-import-order";
    canvasModule.useEpicCanvasStore
      .getState()
      .openEpicTabWithId(TAB, EPIC, EPIC);

    // Imported AFTER the tab is already open.
    await import("@/lib/epics/epic-parking-open-tabs");
    const parkingModule = await import("@/lib/epics/epic-parking");
    const surfaceModule =
      await import("@/lib/browser-view/tiles/surface-host-opened-tab");
    const retentionModule =
      await import("@/stores/replica-memory/retention-profile");

    try {
      surfaceModule.setEpicSurfaceVisibility(EPIC, "view-a", false);
      vi.advanceTimersByTime(retentionModule.PARK_HIDDEN_EPIC_AFTER_MS);

      expect(parkingModule.isEpicParked(EPIC)).toBe(true);
    } finally {
      canvasModule.useEpicCanvasStore.getState().closeTab(TAB);
      parkingModule.__resetEpicParkingForTests();
    }
  });
});

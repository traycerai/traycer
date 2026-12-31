import { describe, expect, it } from "vitest";
import type { LandingBrowserTabRef } from "@/stores/home/landing-panel-store";
import type { BrowserSessionsState } from "@/lib/browser-view/sessions/browser-sessions-coordinator";
import {
  independentScope,
  sessionInfo,
  tabInfo,
} from "@/lib/browser-view/sessions/__tests__/browser-session-test-kit";
import {
  LANDING_BROWSER_WATCHED_HOST_CAP,
  landingBrowserWatchedHostIds,
  selectLandingBrowserViewModel,
} from "../landing-browser-presentation";

const HOST_ID = "host-a";

function browserTabRef(
  overrides: Partial<LandingBrowserTabRef>,
): LandingBrowserTabRef {
  return {
    kind: "browser",
    instanceId: "instance-1",
    sessionId: "session-1",
    hostId: HOST_ID,
    tabId: "tab-1",
    name: "Stored Name",
    titleSource: "default",
    ...overrides,
  };
}

function sessionsState(
  overrides: Partial<BrowserSessionsState>,
): BrowserSessionsState {
  return {
    hostId: HOST_ID,
    lifecycle: "live",
    inventoryReady: true,
    canMaterializeElectron: false,
    remoteDesktopAcceptance: null,
    remoteDesktopPlacementPending: false,
    reopenTabHere: null,
    openTabOnWindow: () => Promise.reject(new Error("not used")),
    prepareOpenTabOnWindow: () => {
      throw new Error("not used");
    },
    connectionGeneration: 0,
    items: [],
    viewports: {},
    setViewport: () => Promise.reject(new Error("not used")),
    reportViewport: () => undefined,
    errorMessage: null,
    retry: () => undefined,
    openTab: () => Promise.reject(new Error("not used in this test")),
    prepareOpenTab: () => {
      throw new Error("not used in this test");
    },
    closeTab: () => Promise.reject(new Error("not used in this test")),
    attachTab: () => Promise.reject(new Error("not used in this test")),
    moveTab: () => Promise.reject(new Error("not used in this test")),
    ...overrides,
  };
}

type WatchedArgs = Parameters<typeof landingBrowserWatchedHostIds>[0];

/**
 * A Start Page on screen with its panel open and nothing being opened, which is
 * where every case below stands unless it says otherwise. The two visibility
 * flags are independent inputs and each case sets exactly the ones it is about.
 */
function watched(overrides: Partial<WatchedArgs>): ReadonlyArray<string> {
  return landingBrowserWatchedHostIds({
    targetHostId: "target",
    activeBrowserHostId: null,
    recentlyActivatedHostIds: [],
    tabHostIds: [],
    paneVisible: true,
    panelWatching: true,
    pendingOpenHostIds: [],
    ...overrides,
  });
}

describe("landingBrowserWatchedHostIds", () => {
  it("pins the target and the active tab's host first, ahead of any budget fill", () => {
    const result = watched({
      activeBrowserHostId: "active",
      tabHostIds: ["active", "strip-1"],
    });

    expect(result).toEqual(["target", "active", "strip-1"]);
  });

  it("caps the watched set at LANDING_BROWSER_WATCHED_HOST_CAP even with more tab hosts than budget", () => {
    const result = watched({
      activeBrowserHostId: "active",
      tabHostIds: ["active", "h1", "h2", "h3", "h4", "h5"],
    });

    expect(result).toHaveLength(LANDING_BROWSER_WATCHED_HOST_CAP);
    expect(result).toEqual(["target", "active", "h1", "h2"]);
  });

  it("keeps the target for a COLLAPSED panel on a visible page", () => {
    const result = watched({
      activeBrowserHostId: "active",
      recentlyActivatedHostIds: ["recent-1"],
      tabHostIds: ["h1", "h2"],
      panelWatching: false,
    });

    // A collapsed panel watches only the target because the new-browser action
    // and the chooser's cap count still use it.
    expect(result).toEqual(["target"]);
  });

  it("releases the target for a BACKGROUNDED page, whose chords cannot reach it", () => {
    const result = watched({
      activeBrowserHostId: "active",
      recentlyActivatedHostIds: ["recent-1"],
      tabHostIds: ["h1", "h2"],
      paneVisible: false,
      panelWatching: false,
    });

    // With no pending open, a hidden page frees the target's slot in the
    // window's twelve-stream budget.
    expect(result).toEqual([]);
  });

  it("holds a device with an unanswered open through a background", () => {
    const result = watched({
      paneVisible: false,
      panelWatching: false,
      pendingOpenHostIds: ["opening"],
    });

    // Redden: releasing on visibility alone unmounts the coordinator the open's
    // `mutationFn` reads when it RUNS, so the ask is refused - or lands a tab
    // on the device that this window never rows.
    expect(result).toEqual(["opening"]);
  });

  it("releases a device whose open has settled", () => {
    const result = watched({
      paneVisible: false,
      panelWatching: false,
      pendingOpenHostIds: [],
    });

    expect(result).toEqual([]);
  });

  it("does not duplicate a pending device that is already watched", () => {
    const result = watched({
      activeBrowserHostId: "active",
      tabHostIds: ["active"],
      pendingOpenHostIds: ["target", "active"],
    });

    expect(result).toEqual(["target", "active"]);
  });

  /**
   * An ACCEPTED open is never evicted, not even by the routing target.
   */
  it("keeps every device with an accepted open, dropping the target instead", () => {
    const pending = Array.from(
      { length: LANDING_BROWSER_WATCHED_HOST_CAP },
      (_unused, index) => `open-${index + 1}`,
    );
    const result = watched({
      targetHostId: "target-elsewhere",
      pendingOpenHostIds: pending,
      panelWatching: false,
    });

    for (const hostId of pending) expect(result).toContain(hostId);
    expect(result).not.toContain("target-elsewhere");
    expect(result).toHaveLength(LANDING_BROWSER_WATCHED_HOST_CAP);
  });

  it("never adds a pin past the cap once the budget is spent on holds", () => {
    const result = watched({
      targetHostId: "target-elsewhere",
      activeBrowserHostId: "active-elsewhere",
      recentlyActivatedHostIds: ["r1", "r2"],
      tabHostIds: ["t1", "t2"],
      pendingOpenHostIds: ["open-1", "open-2", "open-3", "open-4"],
    });

    // A full budget leaves no extra slot for the active device.
    expect(result).toHaveLength(LANDING_BROWSER_WATCHED_HOST_CAP);
    expect(result).not.toContain("target-elsewhere");
    expect(result).not.toContain("active-elsewhere");
  });

  /**
   * Handed more holds than the budget allows, this PRESERVES them and gives up
   * a slot instead of dropping one.
   *
   * Enforcing the cap here could strand an accepted tab. The cap
   * now lives where the set is mutated (`reserveLandingBrowserOpen`), so this
   * input is unreachable through the openers - and if it is ever reached, one
   * stream too many is bounded and recoverable where a lost tab is not.
   */
  it("keeps every hold it is handed, even past the budget", () => {
    const pending = [
      "open-1",
      "open-2",
      "open-3",
      "open-4",
      "open-5",
      "open-6",
    ];
    const result = watched({
      targetHostId: null,
      pendingOpenHostIds: pending,
      panelWatching: false,
    });

    for (const hostId of pending) expect(result).toContain(hostId);
  });

  it("fills the remaining budget from recency before falling back to strip order", () => {
    const result = watched({
      recentlyActivatedHostIds: ["recent-1", "recent-2"],
      tabHostIds: ["strip-1", "strip-2", "recent-1"],
    });

    // Redden: filling from `tabHostIds` first (or ignoring recency entirely)
    // would put `strip-1` ahead of `recent-2`, or drop `recent-2` past the cap.
    expect(result).toEqual(["target", "recent-1", "recent-2", "strip-1"]);
  });

  it("never includes a null target", () => {
    const result = watched({
      targetHostId: null,
      activeBrowserHostId: "active",
      tabHostIds: ["active", "h1"],
    });

    expect(result).toEqual(["active", "h1"]);
  });

  it("evicts the least recently activated non-pinned host once the budget is full", () => {
    const result = watched({
      activeBrowserHostId: "active",
      recentlyActivatedHostIds: ["r1", "r2", "r3"],
      tabHostIds: ["active", "r1", "r2", "r3", "new-host"],
    });

    expect(result).toEqual(["target", "active", "r1", "r2"]);
  });
});

describe("selectLandingBrowserViewModel", () => {
  it("reports runtime-unknown with the stored title when sessions is null", () => {
    const tab = browserTabRef({ name: "Stored Title" });

    const result = selectLandingBrowserViewModel({
      tab,
      sessions: null,
      watchedHostIds: [HOST_ID],
    });

    expect(result).toEqual({
      displayTitle: "Stored Title",
      address: null,
      isDormant: false,
      isRuntimeUnknown: true,
      isUnwatched: false,
    });
  });

  it("reports runtime-unknown with the stored title when the inventory is not ready, even with an empty items array", () => {
    const tab = browserTabRef({ name: "Stored Title" });
    const sessions = sessionsState({ inventoryReady: false, items: [] });

    const result = selectLandingBrowserViewModel({
      tab,
      sessions,
      watchedHostIds: [HOST_ID],
    });

    expect(result).toEqual({
      displayTitle: "Stored Title",
      address: null,
      isDormant: false,
      isRuntimeUnknown: true,
      isUnwatched: false,
    });
  });

  it("reads the live title and address once ready and present", () => {
    const tab = browserTabRef({ name: "Stale", titleSource: "default" });
    const session = sessionInfo({
      sessionId: "session-1",
      hostId: HOST_ID,
      scope: independentScope(),
      tabs: [
        tabInfo({
          tabId: "tab-1",
          title: "Live Title",
          url: "https://live.example/",
        }),
      ],
    });
    const sessions = sessionsState({ items: [session] });

    const result = selectLandingBrowserViewModel({
      tab,
      sessions,
      watchedHostIds: [HOST_ID],
    });

    expect(result.displayTitle).toBe("Live Title");
    expect(result.address).toBe("https://live.example/");
    expect(result.isRuntimeUnknown).toBe(false);
  });

  it("keeps the stored manual title over the live one once ready and present", () => {
    const tab = browserTabRef({
      name: "My Manual Title",
      titleSource: "manual",
    });
    const session = sessionInfo({
      sessionId: "session-1",
      hostId: HOST_ID,
      scope: independentScope(),
      tabs: [
        tabInfo({
          tabId: "tab-1",
          title: "Live Title",
          url: "https://live.example/",
        }),
      ],
    });
    const sessions = sessionsState({ items: [session] });

    const result = selectLandingBrowserViewModel({
      tab,
      sessions,
      watchedHostIds: [HOST_ID],
    });

    expect(result.displayTitle).toBe("My Manual Title");
    expect(result.address).toBe("https://live.example/");
    expect(result.isRuntimeUnknown).toBe(false);
  });

  it("reports the stored title with runtime known - not unknown - once the session is gone", () => {
    const tab = browserTabRef({ name: "Stored Name" });
    const sessions = sessionsState({ items: [] });

    const result = selectLandingBrowserViewModel({
      tab,
      sessions,
      watchedHostIds: [HOST_ID],
    });

    expect(result).toEqual({
      displayTitle: "Stored Name",
      address: null,
      isDormant: false,
      isRuntimeUnknown: false,
      isUnwatched: false,
    });
  });

  it("reports the stored title with runtime known - not unknown - once the tab is gone from a present session", () => {
    const tab = browserTabRef({ name: "Stored Name" });
    const session = sessionInfo({
      sessionId: "session-1",
      hostId: HOST_ID,
      scope: independentScope(),
      tabs: [],
    });
    const sessions = sessionsState({ items: [session] });

    const result = selectLandingBrowserViewModel({
      tab,
      sessions,
      watchedHostIds: [HOST_ID],
    });

    expect(result).toEqual({
      displayTitle: "Stored Name",
      address: null,
      isDormant: false,
      isRuntimeUnknown: false,
      isUnwatched: false,
    });
  });

  it("is dormant when the live tab's own status is dormant", () => {
    const tab = browserTabRef({});
    const session = sessionInfo({
      sessionId: "session-1",
      hostId: HOST_ID,
      scope: independentScope(),
      runtime: { kind: "headless", revision: 1 },
      tabs: [tabInfo({ tabId: "tab-1", status: "dormant" })],
    });
    const sessions = sessionsState({ items: [session] });

    const result = selectLandingBrowserViewModel({
      tab,
      sessions,
      watchedHostIds: [HOST_ID],
    });

    expect(result.isDormant).toBe(true);
  });

  it("is dormant when the session's runtime kind is dormant, even though the tab itself reads ready", () => {
    const tab = browserTabRef({});
    const session = sessionInfo({
      sessionId: "session-1",
      hostId: HOST_ID,
      scope: independentScope(),
      runtime: { kind: "dormant", revision: 1 },
      tabs: [tabInfo({ tabId: "tab-1", status: "ready" })],
    });
    const sessions = sessionsState({ items: [session] });

    const result = selectLandingBrowserViewModel({
      tab,
      sessions,
      watchedHostIds: [HOST_ID],
    });

    expect(result.isDormant).toBe(true);
  });

  it("returns the stored name with every other flag false, and isUnwatched true, for a host outside the watched list - even against a fully live inventory that would otherwise win", () => {
    const tab = browserTabRef({ name: "Stored Name" });
    const session = sessionInfo({
      sessionId: "session-1",
      hostId: HOST_ID,
      scope: independentScope(),
      tabs: [
        tabInfo({
          tabId: "tab-1",
          title: "Live Title",
          url: "https://live.example/",
        }),
      ],
    });
    const sessions = sessionsState({ items: [session] });

    const result = selectLandingBrowserViewModel({
      tab,
      sessions,
      watchedHostIds: [],
    });

    // Redden: reading the inventory before the watched check would report the
    // live title and address instead of the stored, unwatched shape.
    expect(result).toEqual({
      displayTitle: "Stored Name",
      address: null,
      isDormant: false,
      isRuntimeUnknown: false,
      isUnwatched: true,
    });
  });
});

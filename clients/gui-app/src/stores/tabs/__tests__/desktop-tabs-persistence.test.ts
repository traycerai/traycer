import { PerWindowState } from "../../../../../desktop/src/electron-main/windows/per-window-state";
import type { VerifiedDesktopAuthSessionSnapshot } from "../../../../../desktop/src/electron-main/auth/desktop-auth-session";
import { rm } from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  DesktopPerWindowSnapshot,
  DesktopPerWindowStatePatch,
  DesktopPerWindowStateUpdateAcknowledgement,
  DesktopWindowsBridge,
} from "@/lib/windows/types";
import {
  clearDesktopTabsPersistence,
  commitAppliedDesktopTabsSnapshot,
  configureBrowserTabsPersistence,
  configureDesktopTabsAuthority,
  flushDesktopTabsPersistence,
  hydrateDesktopTabs,
  installDesktopTabsPersistence,
  noteDesktopStartupNavigation,
  observeDesktopLandingRoute,
  shouldApplyDesktopTabsSnapshot,
  updateDesktopTabsActiveRoute,
} from "@/stores/tabs/desktop-tabs-persistence";
import {
  emptyTabStripLayout,
  flattenLayoutRefs,
  tabItemId,
} from "@/stores/tabs/layout";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import { useTabsStore } from "@/stores/tabs/store";
import { tabCommandCoordinator } from "@/stores/tabs/tab-command-coordinator";
import { getTabSplitCompatibility } from "@/stores/tabs/tab-split-compatibility";
import { SETTINGS_SECTIONS } from "@/lib/settings-sections";

const CAPABILITIES = {
  schemaVersion: 2,
  features: ["tab-strip-layout-v2", "active-route-v1"],
} as const;

type DesktopTabsBridge = Pick<DesktopWindowsBridge, "perWindowState">;

function emptySnapshot(): DesktopPerWindowSnapshot {
  return {
    epicTabs: [],
    activeTabId: null,
    canvasByTabId: {},
    landingDrafts: [],
    activeLandingDraftId: null,
    tabStripLayout: null,
    activeRoute: null,
  };
}

function tabsStorageKey(): string {
  const name = useTabsStore.persist.getOptions().name;
  if (name === undefined)
    throw new Error("tabs persistence storage key missing");
  return name;
}

function acknowledgedBridge(
  updates: DesktopPerWindowStatePatch[],
): DesktopTabsBridge {
  const main = new PerWindowState(null);
  const windowId = "window-1";
  return {
    perWindowState: {
      get: () => Promise.resolve(main.landingProjection(windowId)),
      capabilities: () => Promise.resolve(main.capabilities()),
      update: (patch) => {
        updates.push(patch);
        return main.update(windowId, patch);
      },
      onChange: () => ({ dispose: () => undefined }),
    },
  };
}

function unacknowledgedBridge(): DesktopTabsBridge {
  return {
    perWindowState: {
      get: () => Promise.resolve(emptySnapshot()),
      capabilities: () => Promise.resolve(CAPABILITIES),
      update: (_patch) => Promise.resolve(),
      onChange: () => ({ dispose: () => undefined }),
    },
  };
}

function resetStores(): void {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  useTabsStore.setState({ ...emptyTabStripLayout(), stripOrder: [] });
  useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
  useLayoutStore.getState().setRegionValues("homeTab", { shown: "hidden" });
  tabCommandCoordinator.resetReconciliationForTesting();
}

/**
 * A snapshot with two epic tabs whose layout selection is Home's - a null
 * `activeItemId` over a populated strip, which only means Home while the flag
 * is on and means "unset" while it is off.
 */
function homeSelectedSnapshot(
  tabA: string,
  tabB: string,
  activeRoute: string,
): DesktopPerWindowSnapshot {
  return {
    ...emptySnapshot(),
    revision: 11,
    epicTabs: [
      { id: tabA, epicId: "epic-a", name: "Alpha" },
      { id: tabB, epicId: "epic-b", name: "Beta" },
    ],
    activeTabId: null,
    tabStripLayout: {
      version: 2,
      items: [
        {
          kind: "tab",
          id: tabItemId({ kind: "epic", id: tabA }),
          ref: { kind: "epic", id: tabA },
        },
        {
          kind: "tab",
          id: tabItemId({ kind: "epic", id: tabB }),
          ref: { kind: "epic", id: tabB },
        },
      ],
      activeItemId: null,
      systemTabs: { history: null, settings: null },
    },
    activeRoute,
  };
}

function openTwoEpicTabs(): { readonly tabA: string; readonly tabB: string } {
  const canvas = useEpicCanvasStore.getState();
  return {
    tabA: canvas.openEpicTabWithId("tab-a", "epic-a", "Alpha"),
    tabB: canvas.openEpicTabWithId("tab-b", "epic-b", "Beta"),
  };
}

function holdDraftSubmission(draftId: string): () => void {
  const runtime = draftRuntimeRegistry.attach(draftId);
  if (runtime === null) throw new Error("expected draft runtime");
  const attempt = runtime.startSubmission(
    {
      refKey: `draft:${draftId}`,
      activeItemId: tabItemId({ kind: "draft", id: draftId }),
      focusedRefKey: `draft:${draftId}`,
      layoutRevision: "placement-test",
    },
    null,
  );
  if (attempt === null) throw new Error("expected pending submission");
  return () => {
    draftRuntimeRegistry.complete(attempt);
    draftRuntimeRegistry.detach(draftId);
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  resetStores();
});

afterEach(() => {
  clearDesktopTabsPersistence();
  configureBrowserTabsPersistence();
  resetStores();
  vi.useRealTimers();
});

describe("desktop tabs persistence", () => {
  it("reconstructs legacy single items when a capable main has no v2 layout", () => {
    const tabId = useEpicCanvasStore
      .getState()
      .openEpicTabWithId("tab-a", "epic-a", "Alpha");

    hydrateDesktopTabs(
      {
        ...emptySnapshot(),
        revision: 7,
        epicTabs: [{ id: tabId, epicId: "epic-a", name: "Alpha" }],
        activeTabId: tabId,
      },
      true,
      null,
    );

    expect(flattenLayoutRefs(useTabsStore.getState())).toEqual([
      { kind: "epic", id: tabId },
    ]);
  });

  it("writes the opened-as-tab setting into the desktop layout snapshot", async () => {
    const updates: DesktopPerWindowStatePatch[] = [];
    installDesktopTabsPersistence(acknowledgedBridge(updates), 0);
    useTabsStore.getState().openSystemTab({
      kind: "settings",
      name: "Settings",
      lastPath: "/settings/general",
    });
    useTabsStore.setState((state) => ({
      ...state,
      systemTabs: {
        ...state.systemTabs,
        settings: {
          id: "settings",
          kind: "settings",
          name: "Settings",
          lastPath: "/settings/general",
          openedAsTab: true,
        },
      },
    }));

    updateDesktopTabsActiveRoute("/settings/general");
    await flushDesktopTabsPersistence();

    expect(updates[0]?.tabStripLayout).toMatchObject({
      systemTabs: {
        settings: {
          openedAsTab: true,
          lastPath: "/settings/general",
        },
      },
    });
  });

  it("waits for route and active layout to agree before persisting one projection", async () => {
    const tabA = useEpicCanvasStore
      .getState()
      .openEpicTabWithId("tab-a", "epic-a", "Alpha");
    const tabB = useEpicCanvasStore
      .getState()
      .openEpicTabWithId("tab-b", "epic-b", "Beta");
    useTabsStore.getState().setStripOrder([
      { kind: "epic", id: tabA },
      { kind: "epic", id: tabB },
    ]);
    useTabsStore.getState().focusRef({ kind: "epic", id: tabA });
    const updates: DesktopPerWindowStatePatch[] = [];
    installDesktopTabsPersistence(acknowledgedBridge(updates), 0);

    updateDesktopTabsActiveRoute("/epics/epic-a/tab-a");
    await flushDesktopTabsPersistence();
    useTabsStore.getState().focusRef({ kind: "epic", id: tabB });

    await vi.advanceTimersByTimeAsync(100);
    expect(updates).toHaveLength(1);

    updateDesktopTabsActiveRoute("/epics/epic-b/tab-b");
    await flushDesktopTabsPersistence();

    expect(updates).toHaveLength(2);
    expect(updates[1]).toMatchObject({
      activeRoute: "/epics/epic-b/tab-b",
      tabStripLayout: { activeItemId: "tab:epic:tab-b" },
    });
  });

  it("does not flush a queued projection once the layout has moved past its route", async () => {
    const { tabA, tabB } = openTwoEpicTabs();
    useTabsStore.getState().setStripOrder([
      { kind: "epic", id: tabA },
      { kind: "epic", id: tabB },
    ]);
    useTabsStore.getState().focusRef({ kind: "epic", id: tabA });
    const updates: DesktopPerWindowStatePatch[] = [];
    installDesktopTabsPersistence(acknowledgedBridge(updates), 0);
    updateDesktopTabsActiveRoute("/epics/epic-a/tab-a");
    useTabsStore.getState().focusRef({ kind: "epic", id: tabB });

    await expect(flushDesktopTabsPersistence()).rejects.toThrow(
      "do not agree yet",
    );
    expect(updates).toHaveLength(0);

    updateDesktopTabsActiveRoute("/epics/epic-b/tab-b");
    await flushDesktopTabsPersistence();
    expect(updates).toHaveLength(1);
    expect(updates[0]).toMatchObject({
      activeRoute: "/epics/epic-b/tab-b",
      tabStripLayout: { activeItemId: "tab:epic:tab-b" },
    });
  });

  it("hydrates a saved layout that still carries personal groups, and does not write them back", async () => {
    const tabId = useEpicCanvasStore
      .getState()
      .openEpicTabWithId("tab-a", "epic-a", "Alpha");
    const ref = { kind: "epic", id: tabId } as const;
    const snapshot: DesktopPerWindowSnapshot = {
      ...emptySnapshot(),
      revision: 3,
      activeRoute: "/epics/epic-a/tab-a",
      tabStripLayout: {
        version: 2,
        items: [{ kind: "tab", id: tabItemId(ref), ref }],
        activeItemId: tabItemId(ref),
        systemTabs: { history: null, settings: null },
        customizations: {
          [`epic:${tabId}`]: {
            color: "#ff8bcb",
            icon: null,
            groupId: "work",
            organizationOwnerId: "user-1",
          },
        },
        groups: {
          work: {
            name: "Work",
            color: "#8ab4f8",
            collapsed: true,
            organizationOwnerId: "user-1",
          },
        },
      },
    };

    hydrateDesktopTabs(snapshot, true, null);

    expect(flattenLayoutRefs(useTabsStore.getState())).toEqual([ref]);
    const updates: DesktopPerWindowStatePatch[] = [];
    installDesktopTabsPersistence(acknowledgedBridge(updates), 0);
    updateDesktopTabsActiveRoute("/epics/epic-a/tab-a");
    await flushDesktopTabsPersistence();
    expect(updates[0]?.tabStripLayout).not.toHaveProperty("groups");
    expect(updates[0]?.tabStripLayout).not.toHaveProperty("customizations");
  });

  it("rejects the flush barrier when desktop does not return a durable acknowledgement", async () => {
    const tabId = useEpicCanvasStore
      .getState()
      .openEpicTabWithId("tab-a", "epic-a", "Alpha");
    useTabsStore.getState().setStripOrder([{ kind: "epic", id: tabId }]);
    installDesktopTabsPersistence(unacknowledgedBridge(), 0);
    updateDesktopTabsActiveRoute("/epics/epic-a/tab-a");

    await expect(flushDesktopTabsPersistence()).rejects.toThrow(
      "Desktop did not acknowledge a durable tab projection",
    );
    expect(getTabSplitCompatibility().supported).toBe(false);
    await expect(flushDesktopTabsPersistence()).rejects.toThrow(
      "disabled after a failed write",
    );
  });

  it("keeps saving after main acknowledges an unchanged projection at the same revision", async () => {
    const { tabA, tabB } = openTwoEpicTabs();
    const tabs = useTabsStore.getState();
    const refA = { kind: "epic", id: tabA } as const;
    const refB = { kind: "epic", id: tabB } as const;
    tabs.setStripOrder([refA, refB]);
    tabs.focusRef(refA);
    const updates: DesktopPerWindowStatePatch[] = [];
    const bridge = acknowledgedBridge(updates);
    await bridge.perWindowState.update({
      epicTabs: [
        { id: tabA, epicId: "epic-a", name: "Alpha" },
        { id: tabB, epicId: "epic-b", name: "Beta" },
      ],
      activeTabId: tabA,
    });
    updates.length = 0;
    installDesktopTabsPersistence(bridge, 0);
    updateDesktopTabsActiveRoute("/epics/epic-a/tab-a");
    const first = await flushDesktopTabsPersistence();

    updateDesktopTabsActiveRoute("/epics/epic-a/tab-a");
    await expect(flushDesktopTabsPersistence()).resolves.toEqual(first);
    expect(updates).toEqual([updates[0], updates[0]]);

    tabs.focusRef(refB);
    updateDesktopTabsActiveRoute("/epics/epic-b/tab-b");
    const changed = await flushDesktopTabsPersistence();
    expect(changed.revision).toBeGreaterThan(first.revision);
    await expect(bridge.perWindowState.get()).resolves.toMatchObject({
      activeRoute: "/epics/epic-b/tab-b",
      tabStripLayout: { activeItemId: "tab:epic:tab-b" },
    });
  });

  it("rejects a well-formed acknowledgement older than the negotiated revision", async () => {
    const tabId = useEpicCanvasStore
      .getState()
      .openEpicTabWithId("tab-a", "epic-a", "Alpha");
    useTabsStore.getState().setStripOrder([{ kind: "epic", id: tabId }]);
    const bridge: DesktopTabsBridge = {
      perWindowState: {
        get: () => Promise.resolve(emptySnapshot()),
        capabilities: () => Promise.resolve(CAPABILITIES),
        update: () =>
          Promise.resolve({ capabilities: CAPABILITIES, revision: 4 }),
        onChange: () => ({ dispose: () => undefined }),
      },
    };
    installDesktopTabsPersistence(bridge, 5);
    updateDesktopTabsActiveRoute("/epics/epic-a/tab-a");

    await expect(flushDesktopTabsPersistence()).rejects.toThrow(
      "stale tab projection revision",
    );
    expect(getTabSplitCompatibility().supported).toBe(false);
  });

  it("rejects a write acknowledgement below an already-applied newer main snapshot", async () => {
    const tabA = useEpicCanvasStore
      .getState()
      .openEpicTabWithId("tab-a", "epic-a", "Alpha");
    const tabB = useEpicCanvasStore
      .getState()
      .openEpicTabWithId("tab-b", "epic-b", "Beta");
    useTabsStore.getState().setStripOrder([{ kind: "epic", id: tabA }]);
    let writeCount = 0;
    const bridge: DesktopTabsBridge = {
      perWindowState: {
        get: () => Promise.resolve(emptySnapshot()),
        capabilities: () => Promise.resolve(CAPABILITIES),
        update: () => {
          writeCount += 1;
          return Promise.resolve({
            capabilities: CAPABILITIES,
            revision: writeCount === 1 ? 6 : 7,
          });
        },
        onChange: () => ({ dispose: () => undefined }),
      },
    };
    installDesktopTabsPersistence(bridge, 5);
    updateDesktopTabsActiveRoute("/epics/epic-a/tab-a");
    await expect(flushDesktopTabsPersistence()).resolves.toMatchObject({
      revision: 6,
    });
    const mainSnapshot: DesktopPerWindowSnapshot = {
      ...emptySnapshot(),
      revision: 10,
      tabStripLayout: {
        version: 2,
        items: [
          {
            kind: "tab",
            id: tabItemId({ kind: "epic", id: tabA }),
            ref: { kind: "epic", id: tabA },
          },
          {
            kind: "tab",
            id: tabItemId({ kind: "epic", id: tabB }),
            ref: { kind: "epic", id: tabB },
          },
        ],
        activeItemId: tabItemId({ kind: "epic", id: tabA }),
        systemTabs: { history: null, settings: null },
      },
      activeRoute: "/epics/epic-a/tab-a",
    };

    expect(shouldApplyDesktopTabsSnapshot(mainSnapshot)).toBe(true);
    hydrateDesktopTabs(mainSnapshot, true, null);
    commitAppliedDesktopTabsSnapshot(mainSnapshot);

    await expect(flushDesktopTabsPersistence()).rejects.toThrow(
      "stale tab projection revision",
    );
    expect(getTabSplitCompatibility().supported).toBe(false);
  });

  it("accepts a write acknowledgement newer than a real hydrated main snapshot", async () => {
    const tabA = useEpicCanvasStore
      .getState()
      .openEpicTabWithId("tab-a", "epic-a", "Alpha");
    const tabB = useEpicCanvasStore
      .getState()
      .openEpicTabWithId("tab-b", "epic-b", "Beta");
    useTabsStore.getState().setStripOrder([{ kind: "epic", id: tabA }]);
    let writeCount = 0;
    const bridge: DesktopTabsBridge = {
      perWindowState: {
        get: () => Promise.resolve(emptySnapshot()),
        capabilities: () => Promise.resolve(CAPABILITIES),
        update: () => {
          writeCount += 1;
          return Promise.resolve({
            capabilities: CAPABILITIES,
            revision: writeCount === 1 ? 6 : 11,
          });
        },
        onChange: () => ({ dispose: () => undefined }),
      },
    };
    installDesktopTabsPersistence(bridge, 5);
    updateDesktopTabsActiveRoute("/epics/epic-a/tab-a");
    await expect(flushDesktopTabsPersistence()).resolves.toMatchObject({
      revision: 6,
    });
    const mainSnapshot: DesktopPerWindowSnapshot = {
      ...emptySnapshot(),
      revision: 10,
      tabStripLayout: {
        version: 2,
        items: [
          {
            kind: "tab",
            id: tabItemId({ kind: "epic", id: tabA }),
            ref: { kind: "epic", id: tabA },
          },
          {
            kind: "tab",
            id: tabItemId({ kind: "epic", id: tabB }),
            ref: { kind: "epic", id: tabB },
          },
        ],
        activeItemId: tabItemId({ kind: "epic", id: tabA }),
        systemTabs: { history: null, settings: null },
      },
      activeRoute: "/epics/epic-a/tab-a",
    };

    expect(shouldApplyDesktopTabsSnapshot(mainSnapshot)).toBe(true);
    hydrateDesktopTabs(mainSnapshot, true, null);
    commitAppliedDesktopTabsSnapshot(mainSnapshot);

    await expect(flushDesktopTabsPersistence()).resolves.toMatchObject({
      revision: 11,
    });
    expect(getTabSplitCompatibility().supported).toBe(true);
  });

  it("keeps desktop tab persistence enabled when a newer main snapshot is committed while a write is in flight", async () => {
    const { tabA, tabB } = openTwoEpicTabs();
    const tabs = useTabsStore.getState();
    tabs.setStripOrder([
      { kind: "epic", id: tabA },
      { kind: "epic", id: tabB },
    ]);
    tabs.focusRef({ kind: "epic", id: tabA });
    const firstAck =
      Promise.withResolvers<DesktopPerWindowStateUpdateAcknowledgement>();
    const updateStarted = Promise.withResolvers<void>();
    let calls = 0;
    const bridge: DesktopTabsBridge = {
      perWindowState: {
        get: () => Promise.resolve(emptySnapshot()),
        capabilities: () => Promise.resolve(CAPABILITIES),
        update: () => {
          calls += 1;
          if (calls === 1) {
            updateStarted.resolve();
            return firstAck.promise;
          }
          return Promise.resolve({ capabilities: CAPABILITIES, revision: 11 });
        },
        onChange: () => ({ dispose: () => undefined }),
      },
    };
    installDesktopTabsPersistence(bridge, 5);
    updateDesktopTabsActiveRoute("/epics/epic-a/tab-a");
    const firstFlush = flushDesktopTabsPersistence();

    await updateStarted.promise;
    commitAppliedDesktopTabsSnapshot({ ...emptySnapshot(), revision: 10 });
    firstAck.resolve({ capabilities: CAPABILITIES, revision: 6 });

    await expect(firstFlush).resolves.toMatchObject({ revision: 6 });
    expect(getTabSplitCompatibility().supported).toBe(true);
    expect(
      shouldApplyDesktopTabsSnapshot({ ...emptySnapshot(), revision: 9 }),
    ).toBe(false);

    tabs.focusRef({ kind: "epic", id: tabB });
    updateDesktopTabsActiveRoute("/epics/epic-b/tab-b");
    await expect(flushDesktopTabsPersistence()).resolves.toMatchObject({
      revision: 11,
    });
    expect(getTabSplitCompatibility().supported).toBe(true);
  });

  it("keeps browser tabs persistence enabled while splits are available", () => {
    const storageKey = tabsStorageKey();
    window.localStorage.removeItem(storageKey);
    configureDesktopTabsAuthority(false);
    configureBrowserTabsPersistence();

    useTabsStore.getState().setStripOrder([{ kind: "epic", id: "tab-a" }]);

    expect(getTabSplitCompatibility().supported).toBe(true);
    expect(window.localStorage.getItem(storageKey)).not.toBeNull();
  });

  it("resolves genuine browser-v1 source actives after hydration with strip-order precedence", async () => {
    const epicId = useEpicCanvasStore
      .getState()
      .openEpicTabWithId("tab-a", "epic-a", "Alpha");
    const draftId = useLandingDraftStore.getState().createDraft(null);
    useLandingDraftStore.getState().clearActiveDraft();
    const storageKey = tabsStorageKey();
    const v1Payload = JSON.stringify({
      state: {
        stripOrder: [
          { kind: "epic", id: epicId },
          { kind: "draft", id: draftId },
        ],
      },
      version: 1,
    });

    window.localStorage.setItem(storageKey, v1Payload);
    await useTabsStore.persist.rehydrate();
    tabCommandCoordinator.installSourceReconciliation();
    expect(useTabsStore.getState().activeItemId).toBe("tab:epic:tab-a");

    useLandingDraftStore.getState().setActiveDraft(draftId);
    window.localStorage.setItem(storageKey, v1Payload);
    await useTabsStore.persist.rehydrate();
    tabCommandCoordinator.setReconciliationReadyPromise(Promise.resolve());
    await Promise.resolve();
    await Promise.resolve();
    expect(useTabsStore.getState().activeItemId).toBe(`tab:draft:${draftId}`);
  });

  it("discards browser-v1 active selection when authoritative desktop-v2 focus wins", async () => {
    const tabId = useEpicCanvasStore
      .getState()
      .openEpicTabWithId("tab-a", "epic-a", "Alpha");
    const storageKey = tabsStorageKey();
    window.localStorage.setItem(
      storageKey,
      JSON.stringify({
        state: { stripOrder: [{ kind: "epic", id: tabId }] },
        version: 1,
      }),
    );
    await useTabsStore.persist.rehydrate();

    hydrateDesktopTabs(
      {
        ...emptySnapshot(),
        revision: 9,
        epicTabs: [{ id: tabId, epicId: "epic-a", name: "Alpha" }],
        activeTabId: tabId,
        tabStripLayout: {
          version: 2,
          items: [
            {
              kind: "split",
              id: "split-a",
              left: { kind: "tab", ref: { kind: "epic", id: tabId } },
              right: { kind: "empty" },
              focusedSide: "right",
              routeBackingSide: "left",
              leftRatio: 0.5,
            },
          ],
          activeItemId: "split-a",
          systemTabs: { history: null, settings: null },
        },
        activeRoute: "/epics/epic-a/tab-a",
      },
      true,
      null,
    );
    tabCommandCoordinator.setReconciliationReadyPromise(Promise.resolve());
    await Promise.resolve();

    const item = useTabsStore.getState().items[0];
    expect(item).toMatchObject({
      kind: "split",
      id: "split-a",
      focusedSide: "right",
      routeBackingSide: "left",
    });
  });

  /**
   * The desktop snapshot is the only path where a Home selection has to survive
   * a round trip through code that knows nothing about it: `repairLayout`
   * resolves a null active id to the first item, and every ref-keyed lookup in
   * this module answers `null` for a surface with no ref. Four private helpers
   * carry Home across that boundary, so the only way any of them can regress is
   * silently - hence both halves of the flag for each.
   */
  it("keeps a pending draft's route when no readable row can back the layout yet", () => {
    const snapshot = { ...emptySnapshot(), pendingLandingDraftId: "moved" };
    expect(hydrateDesktopTabs(snapshot, true, "/bot?view=messages").route).toBe(
      "/draft/moved",
    );
  });

  describe("Home selection across the desktop snapshot", () => {
    it("keeps Home selected while restoring an open draft placement", () => {
      useLayoutStore.getState().setRegionValues("homeTab", { shown: "shown" });
      const draftId = useLandingDraftStore.getState().createDraft(null);
      const snapshot: DesktopPerWindowSnapshot = {
        ...emptySnapshot(),
        activeRoute: "/home",
        tabStripLayout: {
          version: 2,
          items: [],
          activeItemId: null,
          systemTabs: { history: null, settings: null },
        },
        landingPlacements: [{ ref: { kind: "draft", id: draftId }, index: 0 }],
      };

      const hydration = hydrateDesktopTabs(snapshot, true, null);

      expect(flattenLayoutRefs(useTabsStore.getState())).toEqual([
        { kind: "draft", id: draftId },
      ]);
      expect(useTabsStore.getState().activeItemId).toBeNull();
      expect(hydration.route).toBe("/home");
    });

    it("keeps a locally closed saved draft out of the restored route and strip", () => {
      useLayoutStore.getState().setRegionValues("homeTab", { shown: "shown" });
      const draftId = useLandingDraftStore.getState().createDraft(null);
      useLandingDraftStore.setState((state) => ({
        drafts: state.drafts.map((draft) =>
          draft.id === draftId ? { ...draft, closedOnThisDevice: true } : draft,
        ),
        activeDraftId: null,
      }));
      const snapshot: DesktopPerWindowSnapshot = {
        ...emptySnapshot(),
        activeLandingDraftId: draftId,
        activeRoute: `/draft/${draftId}`,
        tabStripLayout: {
          version: 2,
          items: [],
          activeItemId: null,
          systemTabs: { history: null, settings: null },
        },
        landingPlacements: [{ ref: { kind: "draft", id: draftId }, index: 0 }],
      };

      const hydration = hydrateDesktopTabs(snapshot, true, null);

      expect(flattenLayoutRefs(useTabsStore.getState())).toEqual([]);
      expect(useTabsStore.getState().activeItemId).toBeNull();
      expect(hydration.route).toBe("/home");
      expect(useLandingDraftStore.getState().drafts).toEqual([
        expect.objectContaining({ id: draftId, closedOnThisDevice: true }),
      ]);
    });

    it("selects the saved draft when another placement is restored later", () => {
      const first = useLandingDraftStore.getState().createDraft(null);
      const releaseFirst = holdDraftSubmission(first);
      try {
        const second = useLandingDraftStore.getState().createDraft(null);
        const snapshot: DesktopPerWindowSnapshot = {
          ...emptySnapshot(),
          activeLandingDraftId: first,
          activeRoute: `/draft/${first}`,
          tabStripLayout: {
            version: 2,
            items: [],
            activeItemId: null,
            systemTabs: { history: null, settings: null },
          },
          landingPlacements: [
            { ref: { kind: "draft", id: first }, index: 0 },
            { ref: { kind: "draft", id: second }, index: 1 },
          ],
        };

        const hydration = hydrateDesktopTabs(snapshot, true, null);

        expect(flattenLayoutRefs(useTabsStore.getState())).toEqual([
          { kind: "draft", id: first },
          { kind: "draft", id: second },
        ]);
        expect(useTabsStore.getState().activeItemId).toBe(
          tabItemId({ kind: "draft", id: first }),
        );
        expect(hydration.route).toBe(`/draft/${first}`);
      } finally {
        releaseFirst();
      }
    });

    it("keeps Settings selected when a draft placement restores its split", () => {
      const draftId = useLandingDraftStore.getState().createDraft(null);
      const settings = { kind: "settings" as const, id: "settings" };
      const snapshot: DesktopPerWindowSnapshot = {
        ...emptySnapshot(),
        activeRoute: "/settings/general",
        tabStripLayout: {
          version: 2,
          items: [{ kind: "tab", id: tabItemId(settings), ref: settings }],
          activeItemId: tabItemId(settings),
          systemTabs: {
            history: null,
            settings: {
              id: "settings",
              kind: "settings",
              name: "Settings",
              lastPath: "/settings/general",
            },
          },
        },
        landingPlacements: [
          {
            ref: { kind: "draft", id: draftId },
            index: 1,
            placement: {
              split: {
                kind: "split",
                id: "settings-draft-split",
                left: { kind: "tab", ref: settings },
                right: { kind: "tab", ref: { kind: "draft", id: draftId } },
                focusedSide: "right",
                routeBackingSide: "right",
                leftRatio: 0.5,
              },
            },
          },
        ],
      };

      const hydration = hydrateDesktopTabs(snapshot, true, null);

      expect(flattenLayoutRefs(useTabsStore.getState())).toEqual([
        settings,
        { kind: "draft", id: draftId },
      ]);
      expect(useTabsStore.getState().activeItemId).toBe("settings-draft-split");
      expect(useTabsStore.getState().items).toContainEqual(
        expect.objectContaining({
          id: "settings-draft-split",
          focusedSide: "left",
          routeBackingSide: "left",
        }),
      );
      expect(hydration.route).toBe("/settings/general");
    });

    function selectSettingsBeforeAdmission() {
      const settings = { kind: "settings" as const, id: "settings" };
      const settingsPage = {
        id: "settings",
        kind: "settings" as const,
        name: "Settings",
        lastPath: "/settings/general",
      };
      const settingsTab = { ...settingsPage, openedAsTab: true as const };
      const neutral: DesktopPerWindowSnapshot = {
        ...emptySnapshot(),
        landingRoutePending: true,
      };
      hydrateDesktopTabs(neutral, true, null);
      observeDesktopLandingRoute(neutral);
      useTabsStore.setState({
        items: [{ kind: "tab", id: tabItemId(settings), ref: settings }],
        activeItemId: tabItemId(settings),
        stripOrder: [],
        systemTabs: { history: null, settings: settingsTab },
      });
      noteDesktopStartupNavigation();
      return { settings, settingsPage, settingsTab };
    }

    it("keeps a saved split whose other side the startup navigation does not show, focused on the navigation's tab", () => {
      const taskId = useEpicCanvasStore
        .getState()
        .openEpicTabWithId("tab-a", "epic-a", "Alpha");
      const task = { kind: "epic" as const, id: taskId };
      const { settings, settingsPage } = selectSettingsBeforeAdmission();
      const history = { kind: "history" as const, id: "history" };
      const historyTab = {
        id: "history",
        kind: "history" as const,
        name: "History",
        lastPath: "/epics",
        openedAsTab: true as const,
      };

      const splitId = "task-settings-split";
      const admitted: DesktopPerWindowSnapshot = {
        ...emptySnapshot(),
        landingAdmissionId: 41,
        epicTabs: [{ id: taskId, epicId: "epic-a", name: "Alpha" }],
        activeRoute: "/settings/general",
        tabStripLayout: {
          version: 2,
          items: [
            { kind: "tab", id: tabItemId(history), ref: history },
            {
              kind: "split",
              id: splitId,
              left: { kind: "tab", ref: task },
              right: { kind: "tab", ref: settings },
              focusedSide: "left",
              routeBackingSide: "left",
              leftRatio: 0.4,
            },
          ],
          activeItemId: splitId,
          systemTabs: { history: historyTab, settings: settingsPage },
        },
      };

      hydrateDesktopTabs(admitted, true, null);

      const tabs = useTabsStore.getState();
      expect(tabs.activeItemId).toBe(splitId);
      expect(tabs.items).toContainEqual(
        expect.objectContaining({
          kind: "split",
          id: splitId,
          left: { kind: "tab", ref: task },
          right: { kind: "tab", ref: settings },
          leftRatio: 0.4,
          focusedSide: "right",
          routeBackingSide: "right",
        }),
      );
      expect(flattenLayoutRefs(tabs)).toContainEqual(history);
      expect(tabs.systemTabs.settings?.openedAsTab).toBe(true);
      expect(tabs.systemTabs.history?.openedAsTab).toBe(true);
    });

    it("keeps the empty pane when startup Settings selects the other side of a saved split", () => {
      const { settings, settingsTab } = selectSettingsBeforeAdmission();
      const splitId = "empty-settings-split";
      const split = {
        kind: "split",
        id: splitId,
        left: { kind: "empty" },
        right: { kind: "tab", ref: settings },
        focusedSide: "left",
        routeBackingSide: "right",
        leftRatio: 0.35,
      } as const;
      const admitted: DesktopPerWindowSnapshot = {
        ...emptySnapshot(),
        landingAdmissionId: 42,
        activeRoute: "/settings/general",
        tabStripLayout: {
          version: 2,
          items: [split],
          activeItemId: splitId,
          systemTabs: { history: null, settings: settingsTab },
        },
      };

      hydrateDesktopTabs(admitted, true, null);

      const tabs = useTabsStore.getState();
      expect(tabs.activeItemId).toBe(splitId);
      expect(tabs.items).toEqual([
        { ...split, focusedSide: "right", routeBackingSide: "right" },
      ]);
      expect(tabs.systemTabs.settings?.openedAsTab).toBe(true);
    });

    it("keeps a saved empty split side focused when its draft backs the route", () => {
      const first = useLandingDraftStore.getState().createDraft(null);
      const releaseFirst = holdDraftSubmission(first);
      try {
        const second = useLandingDraftStore.getState().createDraft(null);
        const draft = { kind: "draft" as const, id: first };
        const snapshot: DesktopPerWindowSnapshot = {
          ...emptySnapshot(),
          activeLandingDraftId: first,
          activeRoute: `/draft/${first}`,
          tabStripLayout: {
            version: 2,
            items: [],
            activeItemId: null,
            systemTabs: { history: null, settings: null },
          },
          landingPlacements: [
            {
              ref: draft,
              index: 0,
              placement: {
                split: {
                  kind: "split",
                  id: "saved-split",
                  left: { kind: "tab", ref: draft },
                  right: { kind: "empty" },
                  focusedSide: "right",
                  routeBackingSide: "left",
                  leftRatio: 0.5,
                },
              },
            },
            { ref: { kind: "draft", id: second }, index: 1 },
          ],
        };

        const hydration = hydrateDesktopTabs(snapshot, true, null);

        expect(useTabsStore.getState().activeItemId).toBe("saved-split");
        expect(useTabsStore.getState().items).toContainEqual(
          expect.objectContaining({
            id: "saved-split",
            focusedSide: "right",
            routeBackingSide: "left",
          }),
        );
        expect(hydration.route).toBe(`/draft/${first}`);
      } finally {
        releaseFirst();
      }
    });

    it("restores a Home-selected snapshot with the null selection, both tabs, and the /home route", () => {
      useLayoutStore.getState().setRegionValues("homeTab", { shown: "shown" });
      const { tabA, tabB } = openTwoEpicTabs();

      const hydration = hydrateDesktopTabs(
        homeSelectedSnapshot(tabA, tabB, "/home"),
        true,
        null,
      );

      expect(useTabsStore.getState().activeItemId).toBeNull();
      expect(flattenLayoutRefs(useTabsStore.getState())).toEqual([
        { kind: "epic", id: tabA },
        { kind: "epic", id: tabB },
      ]);
      expect(hydration.route).toBe("/home");
    });

    it("restores the same snapshot onto the first tab with the flag off", () => {
      const { tabA, tabB } = openTwoEpicTabs();

      const hydration = hydrateDesktopTabs(
        homeSelectedSnapshot(tabA, tabB, "/home"),
        true,
        null,
      );

      // The byte-identical-when-off half: `repairLayout`'s own fallback stands,
      // and `routeRef("/home")` names nothing, so the route follows the layout.
      expect(useTabsStore.getState().activeItemId).toBe(
        tabItemId({ kind: "epic", id: tabA }),
      );
      expect(flattenLayoutRefs(useTabsStore.getState())).toEqual([
        { kind: "epic", id: tabA },
        { kind: "epic", id: tabB },
      ]);
      expect(hydration.route).toBe("/epics/epic-a/tab-a");
    });

    it("schedules a layout write while Home is active only once the route agrees", async () => {
      useLayoutStore.getState().setRegionValues("homeTab", { shown: "shown" });
      const { tabA, tabB } = openTwoEpicTabs();
      useTabsStore.getState().setStripOrder([
        { kind: "epic", id: tabA },
        { kind: "epic", id: tabB },
      ]);
      const updates: DesktopPerWindowStatePatch[] = [];
      installDesktopTabsPersistence(acknowledgedBridge(updates), 0);

      // Home selected, but the URL still says `/` - the state a back-step onto
      // the landing route used to leave behind. Incoherent, so nothing is
      // written, and a layout change made here would be lost on quit.
      updateDesktopTabsActiveRoute("/");
      expect(
        tabCommandCoordinator.activateTab({ kind: "home" }),
      ).not.toBeNull();
      await vi.advanceTimersByTimeAsync(100);
      expect(updates).toHaveLength(0);

      updateDesktopTabsActiveRoute("/home");
      await flushDesktopTabsPersistence();

      expect(updates).toHaveLength(1);
      expect(updates[0]).toMatchObject({
        activeRoute: "/home",
        tabStripLayout: { activeItemId: null },
      });
    });
  });
});

/**
 * RG6: this module's own `legacySystemTabs` consumes the SAME shared
 * `SETTINGS_PATHS` allowlist (`stores/tabs/settings-paths.ts`) that
 * `store.ts` does - deliberately NOT derived from `SETTINGS_SECTIONS`, for
 * the reason stated on that shared constant: sharing removes the
 * repeated-omission mechanism. `hydrateDesktopTabs` reaches
 * `legacySystemTabs` only on the LEGACY path - no persisted v2 layout - via a
 * legacy HISTORY ROUTE, so a settings tab here comes from that route rather
 * than from `systemTabs` in the snapshot.
 */
describe("RG6: desktop-tabs-persistence's own legacySystemTabs recognizes every registered settings route", () => {
  it.each(SETTINGS_SECTIONS.map((section) => section.id))(
    "a legacy history route of /settings/%s hydrates a settings system tab at that route",
    (sectionId) => {
      hydrateDesktopTabs(emptySnapshot(), true, `/settings/${sectionId}`);
      // Falsification: remove any one id from the shared `SETTINGS_PATHS` -
      // exactly that section's case reddens here AND in the sibling sweep in
      // `settings-kind.test.ts`, since both this module's `legacySystemTabs`
      // and `store.ts`'s migration path now read the same constant. Each
      // sweep still pins its own consumer's wiring to it, which is why
      // unifying the DATA didn't make either sweep redundant.
      expect(useTabsStore.getState().systemTabs.settings?.lastPath).toBe(
        `/settings/${sectionId}`,
      );
    },
  );

  it("explicitly covers the three ids the audit found omitted: fallback, app-notifications, link-phone", () => {
    for (const id of ["fallback", "app-notifications", "link-phone"]) {
      hydrateDesktopTabs(emptySnapshot(), true, `/settings/${id}`);
      expect(useTabsStore.getState().systemTabs.settings?.lastPath).toBe(
        `/settings/${id}`,
      );
    }
  });

  it("an unknown settings path falls back rather than being accepted", () => {
    hydrateDesktopTabs(emptySnapshot(), true, "/settings/not-a-section");
    expect(useTabsStore.getState().systemTabs.settings).toBeNull();
  });

  it("the retired 'service' id is still ACCEPTED - a persisted old path must still hydrate", () => {
    hydrateDesktopTabs(emptySnapshot(), true, "/settings/service");
    expect(useTabsStore.getState().systemTabs.settings?.lastPath).toBe(
      "/settings/service",
    );
  });
});

function recordingBridge(
  updates: DesktopPerWindowStatePatch[],
): DesktopTabsBridge {
  let revision = 0;
  return {
    perWindowState: {
      get: () => Promise.resolve(emptySnapshot()),
      capabilities: () => Promise.resolve(CAPABILITIES),
      update: (patch) => {
        updates.push(patch);
        revision += 1;
        return Promise.resolve({ capabilities: CAPABILITIES, revision });
      },
      onChange: () => ({ dispose: () => undefined }),
    },
  };
}

// Each case isolates `preference-storage`, `desktop-tabs-persistence`, and their
// backing stores in a fresh module graph, and tears down its main bridge so
// later cases never observe a closed bridge or a stale desktop admission.
describe("desktop tabs persistence before the landing admission is agreed", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  async function startAdmissionRuntime() {
    vi.useRealTimers();
    vi.resetModules();
    const [
      preferenceStorage,
      tabsPersistence,
      tabsLayout,
      epicCanvasStore,
      landingDraftStore,
      layoutStore,
      tabsStore,
      tabCommandCoordinatorModule,
      authStore,
      testBridge,
    ] = await Promise.all([
      import("@/lib/persist/preference-storage"),
      import("@/stores/tabs/desktop-tabs-persistence"),
      import("@/stores/tabs/layout"),
      import("@/stores/epics/canvas/store"),
      import("@/stores/home/landing-draft-store"),
      import("@/stores/layout/layout-store"),
      import("@/stores/tabs/store"),
      import("@/stores/tabs/tab-command-coordinator"),
      import("@/stores/auth/auth-store"),
      import("@/lib/persist/__tests__/desktop-state-test-bridge"),
    ]);
    epicCanvasStore.useEpicCanvasStore.setState(
      epicCanvasStore.useEpicCanvasStore.getInitialState(),
      true,
    );
    landingDraftStore.useLandingDraftStore.setState({
      drafts: [],
      activeDraftId: null,
    });
    tabsStore.useTabsStore.setState({
      ...tabsLayout.emptyTabStripLayout(),
      stripOrder: [],
    });
    layoutStore.useLayoutStore.setState({
      ...layoutStore.DEFAULT_LAYOUT_SNAPSHOT,
    });
    layoutStore.useLayoutStore
      .getState()
      .setRegionValues("homeTab", { shown: "hidden" });
    tabCommandCoordinatorModule.tabCommandCoordinator.resetReconciliationForTesting();
    vi.useFakeTimers();
    cleanups.push(() => {
      tabsPersistence.clearDesktopTabsPersistence();
      tabsPersistence.configureBrowserTabsPersistence();
    });

    async function admitAccount(accountId: string): Promise<{
      readonly admission: number;
      readonly bind: () => Promise<void>;
    }> {
      const session = new testBridge.DesktopStateTestAuthSession();
      const verifiedSnapshot: VerifiedDesktopAuthSessionSnapshot = {
        status: "signed-in",
        token: "synthetic-verified-session-token",
        profile: {
          userId: accountId,
          userName: "Synthetic account",
          email: "synthetic-identity",
        },
        credentialVersion: 1,
        verified: true,
      };
      session.set(verifiedSnapshot);
      const main =
        await testBridge.DesktopStateTestMain.createWithSession(session);
      const authBefore = authStore.useAuthStore.getState();
      const bindingBefore = preferenceStorage.boundAccountPreferences();
      cleanups.push(async () => {
        preferenceStorage.bindAccountPreferences(bindingBefore);
        authStore.useAuthStore.setState(authBefore, true);
        await main.close();
        await rm(main.directory, { recursive: true, force: true });
      });
      await preferenceStorage.openDesktopPreferences(main.bridge);
      authStore.useAuthStore.setState({
        status: "signed-in",
        profile: {
          userId: accountId,
          userName: "Synthetic account",
          email: "synthetic-identity",
        },
        contextMetadata: { userId: accountId, username: "Synthetic account" },
      });
      await vi.waitFor(() =>
        expect(preferenceStorage.desktopWriteAdmission()).not.toBeNull(),
      );
      const admission = preferenceStorage.desktopWriteAdmission();
      if (admission === null)
        throw new Error("expected a desktop write admission");
      return {
        admission: admission.writeAdmissionId ?? admission.admissionId,
        bind: async () => {
          preferenceStorage.bindAccountPreferences({
            accountId,
            legacyEmail: null,
          });
          await vi.waitFor(() =>
            expect(preferenceStorage.installedAccountPreferences()).toBe(
              accountId,
            ),
          );
        },
      };
    }

    async function bindAdmittedAccount(accountId: string): Promise<number> {
      const { admission, bind } = await admitAccount(accountId);
      await bind();
      return admission;
    }

    function openTwoEpicTabs(): {
      readonly tabA: string;
      readonly tabB: string;
    } {
      const canvas = epicCanvasStore.useEpicCanvasStore.getState();
      return {
        tabA: canvas.openEpicTabWithId("tab-a", "epic-a", "Alpha"),
        tabB: canvas.openEpicTabWithId("tab-b", "epic-b", "Beta"),
      };
    }

    return {
      preferenceStorage,
      tabsPersistence,
      tabsStore,
      admitAccount,
      bindAdmittedAccount,
      openTwoEpicTabs,
    };
  }

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    for (const cleanupFn of cleanups.splice(0).reverse()) {
      await cleanupFn();
    }
    vi.resetModules();
  });

  it("sends no tab write before any admission, and writes it once under the admission applied later", async () => {
    const runtime = await startAdmissionRuntime();
    expect(runtime.preferenceStorage.desktopWriteAdmission()).toBeNull();
    const { tabA, tabB } = runtime.openTwoEpicTabs();
    runtime.tabsStore.useTabsStore.getState().setStripOrder([
      { kind: "epic", id: tabA },
      { kind: "epic", id: tabB },
    ]);
    runtime.tabsStore.useTabsStore
      .getState()
      .focusRef({ kind: "epic", id: tabA });
    const updates: DesktopPerWindowStatePatch[] = [];
    let revision = 0;
    runtime.tabsPersistence.installDesktopTabsPersistence(
      {
        perWindowState: {
          get: () => Promise.resolve(emptySnapshot()),
          capabilities: () => Promise.resolve(CAPABILITIES),
          // As main: a tab write without the window's admission is refused.
          update: (patch) => {
            updates.push(patch);
            if (patch.landingAdmissionId === undefined)
              return Promise.resolve({
                capabilities: CAPABILITIES,
                revision,
                landingRejected: true,
              });
            revision += 1;
            return Promise.resolve({ capabilities: CAPABILITIES, revision });
          },
          onChange: () => ({ dispose: () => undefined }),
        },
      },
      0,
    );
    runtime.tabsPersistence.observeDesktopLandingRoute({
      ...emptySnapshot(),
      landingRoutePending: true,
    });

    runtime.tabsPersistence.updateDesktopTabsActiveRoute("/epics/epic-a/tab-a");
    runtime.tabsStore.useTabsStore
      .getState()
      .focusRef({ kind: "epic", id: tabB });
    runtime.tabsPersistence.updateDesktopTabsActiveRoute("/epics/epic-b/tab-b");
    await vi.advanceTimersByTimeAsync(100);
    expect(updates).toEqual([]);

    const admission = await runtime.bindAdmittedAccount(
      "tabs-admission-account",
    );
    runtime.tabsPersistence.observeDesktopLandingRoute({
      ...emptySnapshot(),
      landingAdmissionId: admission,
    });
    await vi.advanceTimersByTimeAsync(100);

    expect(updates).toHaveLength(1);
    expect(updates[0]).toMatchObject({
      activeRoute: "/epics/epic-b/tab-b",
      tabStripLayout: { activeItemId: "tab:epic:tab-b" },
      landingAdmissionId: admission,
    });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(updates).toHaveLength(1);
  });

  it("writes a change made before the admission was agreed, once, when the agreed admission arrives", async () => {
    const runtime = await startAdmissionRuntime();
    const admission = await runtime.bindAdmittedAccount(
      "tabs-admission-account",
    );
    const { tabA, tabB } = runtime.openTwoEpicTabs();
    runtime.tabsStore.useTabsStore.getState().setStripOrder([
      { kind: "epic", id: tabA },
      { kind: "epic", id: tabB },
    ]);
    runtime.tabsStore.useTabsStore
      .getState()
      .focusRef({ kind: "epic", id: tabA });
    const updates: DesktopPerWindowStatePatch[] = [];
    runtime.tabsPersistence.installDesktopTabsPersistence(
      recordingBridge(updates),
      0,
    );

    runtime.tabsPersistence.updateDesktopTabsActiveRoute("/epics/epic-a/tab-a");
    runtime.tabsStore.useTabsStore
      .getState()
      .focusRef({ kind: "epic", id: tabB });
    runtime.tabsPersistence.updateDesktopTabsActiveRoute("/epics/epic-b/tab-b");
    await vi.advanceTimersByTimeAsync(100);
    expect(updates).toEqual([]);

    runtime.tabsPersistence.observeDesktopLandingRoute({
      ...emptySnapshot(),
      landingAdmissionId: admission,
    });
    await vi.advanceTimersByTimeAsync(100);

    expect(updates).toHaveLength(1);
    expect(updates[0]).toMatchObject({
      activeRoute: "/epics/epic-b/tab-b",
      tabStripLayout: { activeItemId: "tab:epic:tab-b" },
    });
    expect(updates[0]).toMatchObject({ landingAdmissionId: admission });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(updates).toHaveLength(1);
  });

  it("sends nothing when the admission changes and no write was declined", async () => {
    const runtime = await startAdmissionRuntime();
    const admission = await runtime.bindAdmittedAccount(
      "tabs-admission-account",
    );
    const { tabA, tabB } = runtime.openTwoEpicTabs();
    runtime.tabsStore.useTabsStore.getState().setStripOrder([
      { kind: "epic", id: tabA },
      { kind: "epic", id: tabB },
    ]);
    runtime.tabsStore.useTabsStore
      .getState()
      .focusRef({ kind: "epic", id: tabA });
    const updates: DesktopPerWindowStatePatch[] = [];
    runtime.tabsPersistence.installDesktopTabsPersistence(
      recordingBridge(updates),
      0,
    );

    runtime.tabsPersistence.observeDesktopLandingRoute({
      ...emptySnapshot(),
      landingAdmissionId: admission,
    });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(updates).toEqual([]);

    runtime.tabsPersistence.updateDesktopTabsActiveRoute("/epics/epic-a/tab-a");
    await vi.advanceTimersByTimeAsync(100);
    expect(updates).toHaveLength(1);

    runtime.tabsPersistence.observeDesktopLandingRoute({
      ...emptySnapshot(),
      landingAdmissionId: admission + 1,
    });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(updates).toHaveLength(1);
  });

  it("writes a change made before the account's preferences were bound, once, when they are", async () => {
    const runtime = await startAdmissionRuntime();
    const { admission, bind } = await runtime.admitAccount(
      "tabs-admission-account",
    );
    const { tabA, tabB } = runtime.openTwoEpicTabs();
    runtime.tabsStore.useTabsStore.getState().setStripOrder([
      { kind: "epic", id: tabA },
      { kind: "epic", id: tabB },
    ]);
    runtime.tabsStore.useTabsStore
      .getState()
      .focusRef({ kind: "epic", id: tabA });
    const updates: DesktopPerWindowStatePatch[] = [];
    runtime.tabsPersistence.installDesktopTabsPersistence(
      recordingBridge(updates),
      0,
    );
    runtime.tabsPersistence.observeDesktopLandingRoute({
      ...emptySnapshot(),
      landingAdmissionId: admission,
    });

    runtime.tabsPersistence.updateDesktopTabsActiveRoute("/epics/epic-a/tab-a");
    runtime.tabsStore.useTabsStore
      .getState()
      .focusRef({ kind: "epic", id: tabB });
    runtime.tabsPersistence.updateDesktopTabsActiveRoute("/epics/epic-b/tab-b");
    await vi.advanceTimersByTimeAsync(100);
    expect(updates).toEqual([]);

    await bind();
    await vi.advanceTimersByTimeAsync(100);

    expect(updates).toHaveLength(1);
    expect(updates[0]).toMatchObject({
      activeRoute: "/epics/epic-b/tab-b",
      tabStripLayout: { activeItemId: "tab:epic:tab-b" },
    });
    expect(updates[0]).toMatchObject({ landingAdmissionId: admission });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(updates).toHaveLength(1);
  });

  it("stops listening for the account binding once disposed", async () => {
    const runtime = await startAdmissionRuntime();
    const { admission, bind } = await runtime.admitAccount(
      "tabs-admission-account",
    );
    const subscribe = runtime.preferenceStorage.subscribeAccountPreferences;
    let released = 0;
    const spy = vi
      .spyOn(runtime.preferenceStorage, "subscribeAccountPreferences")
      .mockImplementation((listener) => {
        const stop = subscribe(listener);
        return () => {
          released += 1;
          stop();
        };
      });
    const { tabA, tabB } = runtime.openTwoEpicTabs();
    runtime.tabsStore.useTabsStore.getState().setStripOrder([
      { kind: "epic", id: tabA },
      { kind: "epic", id: tabB },
    ]);
    runtime.tabsStore.useTabsStore
      .getState()
      .focusRef({ kind: "epic", id: tabA });
    const updates: DesktopPerWindowStatePatch[] = [];
    runtime.tabsPersistence.installDesktopTabsPersistence(
      recordingBridge(updates),
      0,
    );
    runtime.tabsPersistence.observeDesktopLandingRoute({
      ...emptySnapshot(),
      landingAdmissionId: admission,
    });
    runtime.tabsPersistence.updateDesktopTabsActiveRoute("/epics/epic-a/tab-a");
    runtime.tabsStore.useTabsStore
      .getState()
      .focusRef({ kind: "epic", id: tabB });
    runtime.tabsPersistence.updateDesktopTabsActiveRoute("/epics/epic-b/tab-b");
    await vi.advanceTimersByTimeAsync(100);
    expect(updates).toEqual([]);
    expect(released).toBe(0);

    runtime.tabsPersistence.clearDesktopTabsPersistence();
    expect(released).toBe(1);

    await bind();
    await vi.advanceTimersByTimeAsync(100);
    expect(updates).toEqual([]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(updates).toEqual([]);
    expect(spy).toHaveBeenCalled();
  });

  it("does not permanently disable desktop tab persistence when main returns landingRejected before the renderer drops the admission", async () => {
    const runtime = await startAdmissionRuntime();
    const { getTabSplitCompatibility: readSplitCompatibility } =
      await import("@/stores/tabs/tab-split-compatibility");
    const admission = await runtime.bindAdmittedAccount(
      "tabs-admission-account",
    );
    const { tabA, tabB } = runtime.openTwoEpicTabs();
    runtime.tabsStore.useTabsStore.getState().setStripOrder([
      { kind: "epic", id: tabA },
      { kind: "epic", id: tabB },
    ]);
    runtime.tabsStore.useTabsStore
      .getState()
      .focusRef({ kind: "epic", id: tabA });
    const updates: DesktopPerWindowStatePatch[] = [];
    let calls = 0;
    runtime.tabsPersistence.configureDesktopTabsAuthority(true);
    runtime.tabsPersistence.installDesktopTabsPersistence(
      {
        perWindowState: {
          get: () => Promise.resolve(emptySnapshot()),
          capabilities: () => Promise.resolve(CAPABILITIES),
          update: (patch) => {
            calls += 1;
            updates.push(patch);
            if (calls === 1) {
              return Promise.resolve({
                capabilities: CAPABILITIES,
                revision: 1,
                landingRejected: true,
              });
            }
            return Promise.resolve({ capabilities: CAPABILITIES, revision: 2 });
          },
          onChange: () => ({ dispose: () => undefined }),
        },
      },
      0,
    );
    runtime.tabsPersistence.observeDesktopLandingRoute({
      ...emptySnapshot(),
      landingAdmissionId: admission,
    });
    runtime.tabsPersistence.updateDesktopTabsActiveRoute("/epics/epic-a/tab-a");

    await expect(
      runtime.tabsPersistence.flushDesktopTabsPersistence(),
    ).rejects.toThrow("Desktop did not acknowledge a durable tab projection");
    expect(readSplitCompatibility().supported).toBe(true);

    // A later tab switch still persists instead of being permanently locked out.
    runtime.tabsStore.useTabsStore
      .getState()
      .focusRef({ kind: "epic", id: tabB });
    runtime.tabsPersistence.updateDesktopTabsActiveRoute("/epics/epic-b/tab-b");
    await expect(
      runtime.tabsPersistence.flushDesktopTabsPersistence(),
    ).resolves.toMatchObject({ revision: 2 });
    expect(updates).toHaveLength(2);
    expect(updates[1]).toMatchObject({ activeRoute: "/epics/epic-b/tab-b" });
  });
});

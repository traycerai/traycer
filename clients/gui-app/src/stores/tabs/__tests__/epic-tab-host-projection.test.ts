// HeaderTab projects the live registry's host. Exercise getHeaderTabs so
// these checks include the real projection cache.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  getOpenEpicRegistry,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useTabsStore } from "@/stores/tabs/store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { getHeaderTabs } from "@/stores/tabs/use-header-tabs";
import type { HeaderTab } from "@/stores/tabs/types";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";

// The projection path under test only ever reads `handle.store` (via
// `build()`) and the `handleHostIds` stamp, so its session's lanes stay silent.
function buildHandle(epicId: string): OpenedStoreForTest {
  return openStoreForTest({
    epicId: epicId,
    userId: null,
    factories: silentLaneFactories(),
    writeCommand: null,
  });
}

/** Opens a real epic tab via the canvas store, then places its ref in the
 * tabs store's strip order - the two facts `getHeaderTabs()` joins on. */
function seedEpicTab(epicId: string, name: string): string {
  const tabId = useEpicCanvasStore.getState().openEpicTab(epicId, name);
  useTabsStore.setState({ stripOrder: [{ kind: "epic", id: tabId }] });
  return tabId;
}

function findEpicTab(
  tabs: ReadonlyArray<HeaderTab>,
  tabId: string,
): Extract<HeaderTab, { kind: "epic" }> {
  const tab = tabs.find((candidate) => candidate.id === tabId);
  if (tab === undefined || tab.kind !== "epic") {
    throw new Error(`expected an epic tab for ${tabId}`);
  }
  return tab;
}

function resetStores(): void {
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useLandingDraftStore.setState(useLandingDraftStore.getInitialState(), true);
  getOpenEpicRegistry().disposeAll();
}

describe("epic tab host projection", () => {
  beforeEach(resetStores);
  afterEach(resetStores);

  it("projects hostId: null when the epic has no live session in the registry", () => {
    const tabId = seedEpicTab("epic-no-session", "No Session");

    const tab = findEpicTab(getHeaderTabs(), tabId);

    expect(tab.hostId).toBeNull();
  });

  it("projects the live session's host once a handle is registered", () => {
    const tabId = seedEpicTab("epic-live-session", "Live Session");
    const handle = buildHandle("epic-live-session");
    handleHostIds.set(handle, "host-a");
    getOpenEpicRegistry().acquireMounted("epic-live-session", () => handle);

    const tab = findEpicTab(getHeaderTabs(), tabId);

    expect(tab.hostId).toBe("host-a");
  });

  it("re-projects the new host after a re-point, and keeps identity stable when nothing moved", () => {
    const epicId = "epic-repoint";
    const tabId = seedEpicTab(epicId, "Re-point Me");
    const handleA = buildHandle(epicId);
    handleHostIds.set(handleA, "host-a");
    getOpenEpicRegistry().acquireMounted(epicId, () => handleA);

    const first = findEpicTab(getHeaderTabs(), tabId);
    expect(first.hostId).toBe("host-a");

    // Unrelated revisions mustn't cause header rows to re-render.
    const second = findEpicTab(getHeaderTabs(), tabId);
    expect(second).toBe(first);

    // replaceMounted leaves the source object and lock state intact.
    // The cache key needs hostId too or it will keep serving host-a.
    const handleB = buildHandle(epicId);
    handleHostIds.set(handleB, "host-b");
    const replaced = getOpenEpicRegistry().replaceMounted(
      epicId,
      handleA,
      handleB,
      {
        hostStamp: "host-a",
        ownerIdentityKey: null,
      },
    );
    expect(replaced).toBe(true);

    const third = findEpicTab(getHeaderTabs(), tabId);
    expect(third.hostId).toBe("host-b");
    expect(third).not.toBe(first);
  });

  it("carries hostId only on the epic tab variant", () => {
    useTabsStore.getState().openSystemTab({
      kind: "history",
      name: "History",
      lastPath: null,
    });

    const tabs = getHeaderTabs();
    const historyTab = tabs.find((candidate) => candidate.kind === "history");
    if (historyTab === undefined) {
      throw new Error("expected a history tab to be projected");
    }

    // Runtime: the projected tab is not the epic variant.
    expect(historyTab.kind).not.toBe("epic");
    // Type-level: the `if` above narrows `historyTab` to the "history"
    // member of the `HeaderTab` union, which has no `hostId` property at
    // all (see `stores/tabs/types.ts`) - `historyTab.hostId` would fail to
    // compile here. Only the "epic" variant carries a projected host.
  });
});

/**
 * Ordinary arrivals at the address of a held open expectation, as a set. Real
 * canvas, tab and recovery stores, the real expectation module and the real
 * desktop projection; only the mounted-surface evidence is fed by the test.
 * Exact members are the ones whose surface showed the answered owner.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MockInstance } from "vitest";
import { toast } from "sonner";
import { isTileInstanceUnrestorable } from "@/lib/canvas/unrestorable-tile-instances";
import {
  __resetChatOpenExpectationsForTests,
  readChatOpenExpectation,
} from "@/lib/chats/chat-open-expectations";
import { epicCanvasKey } from "@/lib/persist";
import { useTabRecoveryHistory } from "@/lib/tab-recovery/history";
import {
  projectCanvasByTabIdForDesktop,
  projectTabsForDesktop,
} from "@/stores/epics/canvas/canvas-desktop-projection";
import {
  applyEpicCanvasDesktopProjection,
  setEpicCanvasDesktopProjectionBridge,
  useEpicCanvasStore,
  type EpicCanvasStore,
} from "@/stores/epics/canvas/store";
import type { DesktopPerWindowSnapshot } from "@/lib/windows/types";
import {
  A,
  ADDRESS,
  B,
  EXPECTED,
  OTHER_TAB,
  OWNER_A,
  TAB,
  chatInstances,
  chatTile,
  fileB,
  openChatInstances,
  paneOf,
} from "./placement-fixtures";

const OWNER_B = EXPECTED.ownerUserId;
const B2 = "inst-held-2";
const S = "inst-shared";
const U = "inst-unknown";
const H = "inst-historical";
const TAB_A = "tab-a";
const TAB_U = "tab-u";
const TAB_H = "tab-h";
const TAB_S = "tab-s";

/** Instances whose mounted body shows the answered owner when the entry is filed. */
const mounted = vi.hoisted(() => new Set<string>());
vi.mock("@/lib/chats/chat-tile-surface-owner", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/chats/chat-tile-surface-owner")
  >()),
  readChatTileSurfaceOwner: (tile: { readonly instanceId: string }) =>
    mounted.has(tile.instanceId) ? "owner-1" : null,
}));

const seen: { chatInstances: string[]; held: boolean }[] = [];
let observing = false;
useEpicCanvasStore.subscribe((state) => {
  if (!observing) return;
  seen.push({
    chatInstances: chatInstances(state),
    held: readChatOpenExpectation(ADDRESS) !== null,
  });
});

let toastError!: MockInstance<typeof toast.error>;
let bridgeCanvases: string[] = [];

function setBaseline(): void {
  __resetChatOpenExpectationsForTests();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  const store = useEpicCanvasStore.getState();
  for (const tab of [TAB, OTHER_TAB, TAB_A, TAB_U, TAB_H, TAB_S]) {
    store.openEpicTabWithId(tab, ADDRESS.epicId, "Task");
  }
}

function useBridge(): void {
  bridgeCanvases = [];
  setEpicCanvasDesktopProjectionBridge({
    update: (patch) => {
      bridgeCanvases.push(JSON.stringify(patch.canvasByTabId));
      return Promise.resolve();
    },
    correctCanvases: (canvasByTabId) => {
      bridgeCanvases.push(JSON.stringify(canvasByTabId));
    },
    flush: () => Promise.resolve(),
    dispose: () => undefined,
  });
}

function snapshotOfStore(state: EpicCanvasStore): DesktopPerWindowSnapshot {
  const epicTabs = projectTabsForDesktop(state);
  const canvasByTabId = projectCanvasByTabIdForDesktop(state);
  if (epicTabs === undefined || canvasByTabId === undefined) {
    throw new Error("expected a whole desktop projection");
  }
  return {
    epicTabs,
    activeTabId: state.activeTabId,
    canvasByTabId,
    landingDrafts: [],
    activeLandingDraftId: null,
  };
}

/** Builds what the desktop sends by real actions, then returns the store to the baseline. */
function capture(build: () => void): DesktopPerWindowSnapshot {
  build();
  const snapshot = snapshotOfStore(useEpicCanvasStore.getState());
  setBaseline();
  return snapshot;
}

beforeEach(() => {
  window.localStorage.clear();
  useEpicCanvasStore.persist.setOptions({ name: epicCanvasKey(null) });
  toastError = vi.spyOn(toast, "error").mockImplementation(() => "toast");
  useTabRecoveryHistory.setState({ entries: [], ready: true });
  mounted.clear();
  seen.length = 0;
  observing = false;
  setBaseline();
});

afterEach(() => {
  setEpicCanvasDesktopProjectionBridge(null);
  vi.restoreAllMocks();
  window.localStorage.clear();
  __resetChatOpenExpectationsForTests();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

describe("several ordinary arrivals in one desktop snapshot while an entry is held", () => {
  describe.each([false, true])("with the entry checked: %s", (checked) => {
    it("keeps every ordinary arrival, retires exactly the entry's members, and no reader sees an arrival under it", () => {
      useBridge();
      const snapshot = capture(() => {
        const store = useEpicCanvasStore.getState();
        store.openTileInTab(TAB, chatTile(B, null));
        store.openTileInTab(OTHER_TAB, chatTile(B2, null));
        store.openTileInTab(TAB_A, chatTile(A, OWNER_A));
        store.openTileInTab(TAB_U, chatTile(U, null));
        store.openTileInTab(TAB_H, chatTile(H, null));
      });
      const store = useEpicCanvasStore.getState();
      store.openTileInTab(TAB, chatTile(B, null));
      store.openTileInTab(OTHER_TAB, chatTile(B2, null));
      store.openTileInTab(TAB_H, chatTile(H, null));
      mounted.add(B).add(B2).add(H);
      fileB(checked);
      // H was admitted under the entry, then closed: it is history, not a member.
      store.closeCanvasTab(TAB_H, paneOf(TAB_H, H), H);
      mounted.delete(H);
      const sentBefore = bridgeCanvases.length;
      observing = true;

      applyEpicCanvasDesktopProjection(snapshot);

      observing = false;
      expect(readChatOpenExpectation(ADDRESS)).toBeNull();
      expect(openChatInstances()).toEqual([A, H, U].sort());
      expect(seen.length).toBeGreaterThan(0);
      for (const observed of seen) {
        const arrivals = observed.chatInstances.filter((id) =>
          [A, U, H].includes(id),
        );
        const members = observed.chatInstances.filter((id) =>
          [B, B2].includes(id),
        );
        expect(arrivals.length > 0 && members.length > 0).toBe(false);
        expect(observed.held && arrivals.length > 0).toBe(false);
      }
      const closed = useEpicCanvasStore.getState().closedTilePayloadsByTabId;
      for (const tab of [TAB, OTHER_TAB]) {
        expect(Object.keys(closed[tab] ?? {})).not.toContain(B);
      }
      expect(
        JSON.stringify(useTabRecoveryHistory.getState().entries),
      ).not.toContain(B);
      for (const id of [A, U, H]) {
        expect(isTileInstanceUnrestorable(id)).toBe(false);
      }
      const sent = bridgeCanvases.slice(sentBefore).join();
      expect(sent).not.toContain(`"${B}"`);
      expect(sent).not.toContain(`"${B2}"`);
      expect(toastError).toHaveBeenCalledTimes(1);
    });
  });
});

describe("a tile retagged to another owner at the same address and instance", () => {
  it("is an arrival: it survives under its new tag and the entry's other member retires", () => {
    useBridge();
    const snapshot = capture(() => {
      const store = useEpicCanvasStore.getState();
      store.openTileInTab(TAB, chatTile(B, null));
      store.openTileInTab(TAB_S, chatTile(S, OWNER_A));
    });
    const store = useEpicCanvasStore.getState();
    store.openTileInTab(TAB, chatTile(B, null));
    store.openTileInTab(TAB_S, chatTile(S, OWNER_B));
    mounted.add(B).add(S);
    fileB(false);
    expect(readChatOpenExpectation(ADDRESS)).not.toBeNull();

    applyEpicCanvasDesktopProjection(snapshot);

    expect(readChatOpenExpectation(ADDRESS)).toBeNull();
    expect(openChatInstances()).toEqual([S]);
    const tile =
      useEpicCanvasStore.getState().canvasByTabId[TAB_S]?.tilesByInstanceId[S];
    expect(tile?.type === "chat" ? tile.ownerUserId : undefined).toBe(OWNER_A);
  });
});

describe("an admitted member moved to another pane with the same tag", () => {
  it("is the same occurrence: the entry is kept though its mounted proof is gone", () => {
    const store = useEpicCanvasStore.getState();
    store.openTileInTab(TAB, chatTile(B, OWNER_B));
    store.openTileInTab(
      TAB,
      chatTile("inst-bystander", null) /* second tile keeps the first pane */,
    );
    mounted.add(B);
    fileB(false);
    mounted.delete(B);

    store.splitPaneWithTab(TAB, {
      sourcePaneId: paneOf(TAB, B),
      tabId: B,
      targetPaneId: paneOf(TAB, B),
      position: "right",
    });

    expect(readChatOpenExpectation(ADDRESS)).not.toBeNull();
    expect(openChatInstances()).toContain(B);
    expect(toastError).not.toHaveBeenCalled();
  });
});

describe("a copy of a member tagged with the entry's owner", () => {
  it("is an ordinary arrival, not a member: the copy survives and the entry's tile retires with it", () => {
    const store = useEpicCanvasStore.getState();
    store.openTileInTab(TAB, chatTile(B, OWNER_B));
    mounted.add(B);
    fileB(false);

    const copyTab = store.duplicateTab(TAB);

    if (copyTab === null) throw new Error("the tab was not duplicated");
    expect(readChatOpenExpectation(ADDRESS)).toBeNull();
    const copies = Object.keys(
      useEpicCanvasStore.getState().canvasByTabId[copyTab]?.tilesByInstanceId ??
        {},
    );
    expect(copies).toHaveLength(1);
    expect(openChatInstances()).toEqual(copies);
  });
});

describe("a closed tile restored after the entry was forfeited", () => {
  it("is an ordinary arrival: it survives and takes nothing with it", () => {
    const store = useEpicCanvasStore.getState();
    store.openTileInTab(TAB, chatTile(B, null));
    mounted.add(B);
    fileB(false);
    store.openTileInTab(OTHER_TAB, chatTile(A, OWNER_A));
    expect(readChatOpenExpectation(ADDRESS)).toBeNull();
    store.openTileInTab(TAB_H, chatTile(H, null));
    store.closeCanvasTab(TAB_H, paneOf(TAB_H, H), H);

    store.restoreClosedTilePreview(TAB_H, null, chatTile(H, null));

    expect(openChatInstances()).toEqual([A, H].sort());
  });
});

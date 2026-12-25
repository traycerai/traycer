import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { assistantTaskIdFor } from "@traycer/protocol/host/epic/assistant-task";
import { stubRouter } from "@/components/epic-canvas/canvas/__tests__/pane-opener-test-fixture";
import { tileIntent } from "@/lib/canvas/tile-open/intent";
import {
  commitWithoutNavigation,
  MANUAL_TILE_OPEN,
  openTileWithNavigation,
} from "@/lib/canvas/tile-open/open-tile";
import {
  dispatchAction,
  type KeybindingRouter,
} from "@/lib/keybindings/dispatch";
import { useAuthStore } from "@/stores/auth/auth-store";
import { unsentDraft } from "@/stores/comments/__tests__/anchored-draft-fixtures";
import { useAnchoredDraftStore } from "@/stores/comments/anchored-draft-store";
import {
  CHAT_A,
  SPEC_A,
} from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { tileModalView } from "@/stores/epics/canvas/tile-modal";
import type { EpicCanvasState } from "@/stores/epics/canvas/types";
import {
  resetTabsStoreForTest,
  seedActiveEpicTabInTabsStore,
} from "@/stores/tabs/test-support/tabs-store-fixtures";

const USER_ID = "user-1";
const ASSISTANT_ID = assistantTaskIdFor(USER_ID);
const ORDINARY_ID = "epic-ordinary";

function seedTab(epicId: string): string {
  const store = useEpicCanvasStore.getState();
  const tabId = store.openEpicTab(epicId, "Task");
  store.openTileInTab(tabId, CHAT_A);
  seedActiveEpicTabInTabsStore(tabId);
  return tabId;
}

function routerFor(epicId: string, tabId: string): KeybindingRouter {
  return { ...stubRouter, getPathname: () => `/epics/${epicId}/${tabId}` };
}

function canvasOf(tabId: string): EpicCanvasState {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  if (canvas === undefined) throw new Error("expected a canvas");
  return canvas;
}

function modalOf(tabId: string): EpicCanvasState | undefined {
  return useEpicCanvasStore.getState().modalCanvasByTabId[tabId];
}

function openInModal(tabId: string): void {
  openTileWithNavigation(
    tileIntent(SPEC_A, { tabId }, "explicit", "direct_ui"),
    commitWithoutNavigation,
    { ...MANUAL_TILE_OPEN, provenance: "user" },
  );
}

beforeEach(() => {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  resetTabsStoreForTest();
  useAnchoredDraftStore.getState().clearDrafts();
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: USER_ID, userName: "Person", email: "person@example.test" },
      { userId: USER_ID, username: "Person" },
      [],
    );
});

afterEach(() => {
  useAnchoredDraftStore.getState().clearDrafts();
  useAuthStore.getState().setSignedOut();
});

describe("pane shortcuts on the assistant's tab", () => {
  it("closes the open modal with tab.close and leaves the chat", () => {
    const tabId = seedTab(ASSISTANT_ID);
    openInModal(tabId);
    const before = canvasOf(tabId);
    expect(modalOf(tabId)).toBeDefined();

    expect(dispatchAction("tab.close", routerFor(ASSISTANT_ID, tabId))).toBe(
      true,
    );

    expect(modalOf(tabId)).toBeUndefined();
    expect(canvasOf(tabId)).toBe(before);
  });

  it("keeps the modal on a refused tab.close, and counts the press as handled", () => {
    const tabId = seedTab(ASSISTANT_ID);
    openInModal(tabId);
    const modal = modalOf(tabId);
    const view = tileModalView(modal);
    if (view === null) throw new Error("expected an open modal");
    useAnchoredDraftStore
      .getState()
      .setDraft(ASSISTANT_ID, unsentDraft(view.tile.instanceId));
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    onTestFinished(() => confirm.mockRestore());

    expect(dispatchAction("tab.close", routerFor(ASSISTANT_ID, tabId))).toBe(
      true,
    );

    expect(confirm).toHaveBeenCalledOnce();
    expect(modalOf(tabId)).toBe(modal);
  });

  it.each([
    "tab.close",
    "tab.new",
    "group.split.horizontal",
    "group.split.vertical",
    "group.split-right",
  ] as const)("leaves the canvas as it is on %s", (actionId) => {
    const tabId = seedTab(ASSISTANT_ID);
    const before = canvasOf(tabId);

    expect(dispatchAction(actionId, routerFor(ASSISTANT_ID, tabId))).toBe(
      false,
    );

    expect(canvasOf(tabId)).toBe(before);
  });

  it("still opens a new tab on an ordinary task's tab", () => {
    const tabId = seedTab(ORDINARY_ID);

    expect(dispatchAction("tab.new", routerFor(ORDINARY_ID, tabId))).toBe(true);

    expect(Object.keys(canvasOf(tabId).tilesByInstanceId)).toHaveLength(2);
  });
});

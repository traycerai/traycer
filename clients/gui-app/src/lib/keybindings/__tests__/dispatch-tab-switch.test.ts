import { afterEach, beforeEach, expect, it } from "vitest";
import {
  dispatchAction,
  matchDigitAction,
  registerBaseLeaderScope,
  type KeybindingRouter,
} from "@/lib/keybindings/dispatch";
import { getDefaultBindings } from "@/lib/keybindings/actions";
import {
  notePersonTileOpening,
  takePersonTileOpening,
} from "@/lib/browser-view/tiles/person-tile-opening";
import { findPaneById } from "@/stores/epics/canvas/tile-tree";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useKeybindingStore } from "@/stores/settings/keybinding-store";
import {
  resetTabsStoreForTest,
  seedActiveEpicTabInTabsStore,
} from "@/stores/tabs/test-support/tabs-store-fixtures";
import {
  SPEC_A,
  SPEC_B,
} from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";

const EPIC_ID = "epic-switch";

let unregisterScopes: () => void = () => undefined;

function routerForTab(tabId: string): KeybindingRouter {
  return {
    getPathname: () => `/epics/${EPIC_ID}/${tabId}`,
    navigateHome: () => undefined,
    navigateSettings: () => undefined,
    navigateToEpic: () => undefined,
    navigateToEpicTab: () => undefined,
    navigateToEpicList: () => undefined,
    navigateSettingsSection: () => undefined,
    navigateToTabIntent: () => undefined,
    goBack: () => undefined,
    goForward: () => undefined,
    isHistoryNavAvailable: () => false,
    canGoBack: () => false,
    canGoForward: () => false,
  };
}

/** One pane holding two tiles, the second showing. */
function seedTwoTiles() {
  const store = useEpicCanvasStore.getState();
  const tabId = store.openEpicTab(EPIC_ID, "Epic");
  store.openTileInTab(tabId, SPEC_A);
  store.openTileInTab(tabId, SPEC_B);
  seedActiveEpicTabInTabsStore(tabId);
  const [first, second] = activePane(tabId).tabInstanceIds;
  expect(activePane(tabId).activeTabId).toBe(second);
  return { tabId, router: routerForTab(tabId), first };
}

function activePane(tabId: string) {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  if (canvas === undefined || canvas.activePaneId === null) {
    throw new Error("expected an active pane");
  }
  const pane = findPaneById(canvas.root, canvas.activePaneId);
  if (pane === null) throw new Error("expected a resolvable pane");
  return pane;
}

beforeEach(() => {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  resetTabsStoreForTest();
  useKeybindingStore.setState({ bindings: getDefaultBindings() });
  // Forget an opening an earlier case left behind.
  notePersonTileOpening("reset");
  takePersonTileOpening("reset");
});

afterEach(() => {
  unregisterScopes();
  unregisterScopes = () => undefined;
});

it.each(["tab.next", "tab.prev"] as const)(
  "%s notes the tile it switches to",
  (actionId) => {
    const { tabId, router, first } = seedTwoTiles();

    expect(dispatchAction(actionId, router)).toBe(true);

    expect(activePane(tabId).activeTabId).toBe(first);
    expect(takePersonTileOpening(first)).toBe(true);
  },
);

it("a tab-by-number chord notes the tile it switches to", () => {
  const { tabId, router, first } = seedTwoTiles();
  unregisterScopes = registerBaseLeaderScope(router);

  const match = matchDigitAction(
    new KeyboardEvent("keydown", { code: "Digit1", ctrlKey: true }),
  );
  expect(match?.actionId).toBe("tab.switch.byDigit");
  expect(match?.run()).toBe(true);

  expect(activePane(tabId).activeTabId).toBe(first);
  expect(takePersonTileOpening(first)).toBe(true);
});

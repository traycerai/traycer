/**
 * The virtualised chat tree between a focusable element before it and one
 * after it, for the `chat-tree-keyboard-across-window` and
 * `chat-tree-reveal-and-row-semantics` suites. Only a window of the rows is in
 * the DOM. Import it before anything that imports the tree, so its stubs are
 * registered first.
 */
import { vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { createRef } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { DndContext } from "@dnd-kit/core";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { TileOpenIntent } from "@/lib/canvas/tile-open/intent";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { ChatTreePanelBody } from "@/components/epic-canvas/sidebar/epic-sidebar-chat-tree";
import { CHAT_TREE_MESSAGE_HITS_NONE } from "@/components/epic-canvas/sidebar/epic-sidebar-message-hits-state";
import { SidebarBulkSelectionProvider } from "@/components/epic-canvas/sidebar/epic-sidebar-selection";
import { useChatTreeViewStore } from "@/stores/epics/chat-tree-view-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useEpicSidebarExpansionStore } from "@/stores/epics/epic-sidebar-expansion-store";
import { usePanelHeaderSearchStore } from "@/stores/epics/panel-header-search-store";
import { useSidebarNodeRevealStore } from "@/stores/epics/sidebar-node-reveal-store";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { chatTreeLayout } from "@/__tests__/chat-tree-virtual-layout";
import { setCloudChats } from "./chat-tree-host-mocks";
import {
  type FixtureButtons,
  SelectionProbe,
} from "./chat-tree-selection-probe";
import {
  EPIC_ID,
  TAB_ID,
  openChatSession,
  type SeedChat,
} from "./chat-tree-test-support";

vi.mock("@tanstack/react-virtual", async (importOriginal) =>
  (await import("@/__tests__/chat-tree-virtual-layout")).mockReactVirtual(
    importOriginal,
  ),
);
vi.mock("@/hooks/host/use-host-client-for-host-id", async (importOriginal) =>
  (await import("./chat-tree-host-mocks")).hostClientForHostIdMock(
    importOriginal,
  ),
);
vi.mock(
  "@/hooks/epic/use-task-hosts-view",
  async () => (await import("./chat-tree-host-mocks")).taskHostsViewMock,
);
vi.mock(
  "@/hooks/pr/use-owner-pr-references",
  async () => (await import("./chat-tree-host-mocks")).ownerPrReferencesMock,
);
vi.mock(
  "@/hooks/notifications/use-fleet-notification-indicators",
  async (importOriginal) =>
    (await import("./chat-tree-host-mocks")).notificationIndicatorsMock(
      importOriginal,
    ),
);
vi.mock("@/hooks/agent/use-host-reachability", async (importOriginal) =>
  (await import("./chat-tree-host-mocks")).hostReachabilityMock(importOriginal),
);
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) =>
  (await import("./chat-tree-host-mocks")).cloudChatQueriesMock(importOriginal),
);

const tileNavigation = vi.hoisted(() => ({
  openTile: vi.fn((_intent: TileOpenIntent) => undefined),
}));
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => tileNavigation,
}));

/** The tile the tab shows. The real store has no tab here to read it from. */
const activeTile = vi.hoisted(() => ({ artifactId: null as string | null }));
vi.mock("@/stores/epics/canvas/store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/stores/epics/canvas/store")>()),
  useIsActiveEpicArtifact: (_tabId: string, artifactId: string) =>
    activeTile.artifactId === artifactId,
}));

export { activeTile, tileNavigation };

const VIEWPORT_PX = 280;
export const ROOT_COUNT = 60;
/** The window with this offset holds roots c20..c49 (overscan 10 either side). */
export const MIDDLE_OFFSET_PX = 900;

/** The session the mounted tree reads; `mountTree` opens it. */
export let session: OpenedStoreForTest | null = null;

/** Before each case: the tree's layout put back, with a viewport that draws a window of the rows. */
export function resetChatTreeWindow(): void {
  chatTreeLayout.reset();
  chatTreeLayout.setViewport(VIEWPORT_PX);
  Object.defineProperty(Element.prototype, "scrollIntoView", {
    value: vi.fn(),
    configurable: true,
    writable: true,
  });
}

/** After each case: the tree unmounted, its session closed and every store it wrote put back. */
export function cleanUpChatTreeWindow(): void {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  session?.dispose();
  session = null;
  tileNavigation.openTile.mockClear();
  activeTile.artifactId = null;
  setCloudChats([]);
  useSidebarNodeRevealStore.setState({
    requestsByViewTabId: {},
    visibleByViewTabId: {},
  });
  useEpicCanvasStore.setState({ pendingRootCreatesByEpic: {} });
  useChatTreeViewStore.setState({ viewByTabId: {} });
  usePanelHeaderSearchStore.getState().closeSearch(TAB_ID, "chats");
  useEpicSidebarExpansionStore.setState({
    userExpandedByScope: {},
    userCollapsedByScope: {},
  });
}

/** The panel between a focusable element before it and one after it. */
export function mountTree(chats: readonly SeedChat[]): FixtureButtons {
  session = openChatSession(chats);
  const buttons: FixtureButtons = {
    enterSelectionMode: createRef(),
    selectEveryRow: createRef(),
    beforeTree: createRef(),
    afterTree: createRef(),
  };
  render(
    <QueryClientProvider client={new QueryClient()}>
      <EpicSessionContext.Provider value={session}>
        <DndContext sensors={[]}>
          <TooltipProvider delayDuration={150}>
            <SidebarBulkSelectionProvider panelId="chats">
              <SelectionProbe
                enterSelectionModeRef={buttons.enterSelectionMode}
                selectEveryRowRef={buttons.selectEveryRow}
              />
              <button ref={buttons.beforeTree} type="button">
                Before the tree
              </button>
              <ChatTreePanelBody
                epicId={EPIC_ID}
                tabId={TAB_ID}
                messageHits={CHAT_TREE_MESSAGE_HITS_NONE}
              />
              <button ref={buttons.afterTree} type="button">
                After the tree
              </button>
            </SidebarBulkSelectionProvider>
          </TooltipProvider>
        </DndContext>
      </EpicSessionContext.Provider>
    </QueryClientProvider>,
  );
  return buttons;
}

export function rowButton(chatId: string): HTMLElement {
  return screen.getByTestId(`epic-sidebar-item-${chatId}`);
}

export function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined)
    throw new Error("expected a value");
  return value;
}

export function focus(element: HTMLElement): void {
  act(() => {
    element.focus();
  });
}

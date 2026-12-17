/**
 * The artifacts header's Collapse all closes the folders an active filter
 * holds open, through the production header menu over a real store.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { EpicLeftPanelHost } from "@/components/epic-canvas/sidebar/epic-sidebar";
import { SnapshotLoadingProvider } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { SidebarProvider } from "@/components/ui/sidebar";
import { taskPanelLayout } from "@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout";
import {
  openSeededArtifactStore,
  seededFile,
} from "@/components/epic-canvas/sidebar/test-support/artifact-tree-store-fixture";
import { useArtifactReadStateStore } from "@/stores/epics/artifact-read-state-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useEpicSidebarExpansionStore } from "@/stores/epics/epic-sidebar-expansion-store";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";

vi.mock("@tanstack/react-virtual", async (importOriginal) =>
  (
    await import("@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout")
  ).mockReactVirtual(importOriginal),
);

// The panel rail asks the host about simulators, which this task has none of.
vi.mock(
  "@/components/epic-canvas/sidebar/use-simulator-panel-availability",
  () => ({
    useSimulatorPanelAvailability: () => false,
  }),
);

// The bots rail reads the task column's bots, which this mount has no column for.
vi.mock("@/components/task-bots/task-panel/task-rail-bodies", () => ({
  BotsRailBody: () => null,
  BotsRailCount: () => null,
  BotsRailAdd: () => null,
}));

const EPIC_ID = "epic-artifact-tree-collapse-all";

let handle: OpenedStoreForTest | null = null;
let tabId = "";

function folderItems(): HTMLElement[] {
  return screen.getAllByTestId(/^epic-sidebar-folder-/).map((folder) => {
    const item = folder.closest<HTMLElement>("[role=treeitem]");
    if (item === null) throw new Error("a folder has no row");
    return item;
  });
}

beforeEach(() => {
  taskPanelLayout.reset();
  useEpicSidebarExpansionStore.setState({
    userExpandedByScope: {},
    userCollapsedByScope: {},
    collapseResetOccasionByScope: {},
  });
  useArtifactReadStateStore.setState({
    seedAtByEpic: {},
    lastSeenByArtifact: {},
  });
  useLeftPanelStore.setState({ artifactFilterByEpicId: {} });
  useEpicCanvasStore.setState({ canvasByTabId: {} });
  tabId = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
  useLeftPanelStore.getState().setActivePanelId(tabId, "artifacts");
  handle = openSeededArtifactStore(
    EPIC_ID,
    [
      seededFile("fresh", "scratch/checkout/fresh.txt", 3, null),
      seededFile("old-a", "scratch/old-a.txt", 2, null),
      seededFile("old-b", "docs/old-b.txt", 1, null),
    ],
    null,
  );
  // Everything but `fresh` is read.
  useArtifactReadStateStore.getState().seedEpicArtifacts(EPIC_ID, [
    { id: "old-a", updatedAt: 2 },
    { id: "old-b", updatedAt: 1 },
  ]);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <EpicSessionContext.Provider value={handle}>
        <EpicViewTabContext.Provider value={tabId}>
          <SnapshotLoadingProvider
            value={{ snapshotLoaded: true, snapshotFetchError: null }}
          >
            <SidebarProvider>
              <EpicLeftPanelHost epicId={EPIC_ID} tabId={tabId} />
            </SidebarProvider>
          </SnapshotLoadingProvider>
        </EpicViewTabContext.Provider>
      </EpicSessionContext.Provider>
    </QueryClientProvider>,
  );
});

afterEach(() => {
  cleanup();
  handle?.dispose();
  handle = null;
});

describe("the artifacts header's Collapse all", () => {
  it("closes the folders a filter holds open", async () => {
    act(() => {
      useLeftPanelStore.getState().setArtifactRead(EPIC_ID, "unread");
    });
    // The filter opens every folder above its match.
    expect(screen.queryByTestId("epic-sidebar-item-fresh")).not.toBeNull();
    expect(
      folderItems().map((item) => item.getAttribute("aria-expanded")),
    ).toEqual(["true", "true"]);

    fireEvent.pointerDown(
      screen.getByRole("button", { name: "More artifact actions" }),
      { button: 0, ctrlKey: false },
    );
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Collapse all" }),
    );

    expect(screen.queryByTestId("epic-sidebar-item-fresh")).toBeNull();
    expect(
      folderItems().map((item) => item.getAttribute("aria-expanded")),
    ).toEqual(["false"]);
  });
});

/**
 * Loose files are drawn under display-only folder rows. Mounts the production
 * panel over a real store seeded with records, so `parentId` and
 * `relativePath` reach the panel as the host writes them.
 */
import { Profiler, useEffect } from "react";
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
import {
  ArtifactFolderActivationBridge,
  ArtifactTreePanelBody,
} from "@/components/epic-canvas/sidebar/epic-sidebar-artifact-tree";
import {
  SidebarBulkSelectionProvider,
  useSidebarBulkSelection,
  type SidebarBulkSelectionValue,
} from "@/components/epic-canvas/sidebar/epic-sidebar-selection";
import { useRootArtifactFolderPaths } from "@/components/epic-canvas/sidebar/artifact-tree-rows";
import { taskPanelLayout } from "@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout";
import {
  openSeededArtifactStore,
  seededFile,
  seededSpec,
  stampSeededArtifact,
  type SeededArtifact,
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

const EPIC_ID = "epic-artifact-tree-folders";
const TAB_ID = "tab-artifact-tree-folders";

const opened: OpenedStoreForTest[] = [];
const selection: {
  current: SidebarBulkSelectionValue | null;
} = { current: null };

function SelectionProbe() {
  const value = useSidebarBulkSelection();
  useEffect(() => {
    selection.current = value;
  }, [value]);
  return null;
}

const treeView: { current: TreeView | null } = { current: null };

function mountTree(
  artifacts: readonly SeededArtifact[],
  tabId: string,
): OpenedStoreForTest {
  const handle = openSeededArtifactStore(EPIC_ID, artifacts, null);
  opened.push(handle);
  treeView.current = renderTree(handle, tabId);
  return handle;
}

interface TreeView {
  /** Draws or removes the panel body; the bridge stays, as in the sidebar. */
  readonly showPanel: (shown: boolean) => void;
}

function renderTree(handle: OpenedStoreForTest, tabId: string): TreeView {
  const draw = (panelShown: boolean) => (
    <QueryClientProvider client={queryClient}>
      <EpicSessionContext.Provider value={handle}>
        <SidebarBulkSelectionProvider panelId="artifacts">
          <SelectionProbe />
          <ArtifactFolderActivationBridge tabId={tabId} />
          {panelShown ? (
            <ArtifactTreePanelBody epicId={EPIC_ID} tabId={tabId} />
          ) : null}
        </SidebarBulkSelectionProvider>
      </EpicSessionContext.Provider>
    </QueryClientProvider>
  );
  const queryClient = new QueryClient();
  const view = render(draw(true));
  return {
    showPanel: (shown) => {
      view.rerender(draw(shown));
    },
  };
}

/** Every drawn row, top to bottom: `<level> folder:<path>` or `<level> <id>`. */
function outline(): string[] {
  return screen.getAllByRole("treeitem").map((item) => {
    const level = item.getAttribute("aria-level") ?? "?";
    const folder = item.querySelector<HTMLElement>(
      '[data-testid^="epic-sidebar-folder-"]',
    );
    if (folder !== null) {
      return `${level} folder:${(folder.dataset.testid ?? "").replace("epic-sidebar-folder-", "")}`;
    }
    const row = item.querySelector<HTMLElement>("[data-sidebar-node-id]");
    return `${level} ${row?.dataset.sidebarNodeId ?? "?"}`;
  });
}

function folderRow(path: string): HTMLElement {
  return screen.getByTestId(`epic-sidebar-folder-${path}`);
}

beforeEach(() => {
  taskPanelLayout.reset();
  selection.current = null;
  treeView.current = null;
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
});

afterEach(() => {
  cleanup();
  for (const handle of opened.splice(0)) handle.dispose();
});

interface FolderPathsProbe {
  readonly handle: OpenedStoreForTest;
  renders: number;
  paths: Readonly<Record<string, string>> | null;
}

describe("folder rows in the artifact tree", () => {
  it("draws loose files under a folder row for each directory above them", () => {
    mountTree(
      [
        seededFile("one", "a/b/one.txt", 5, null),
        seededFile("two", "a/b/two.txt", 4, null),
        seededFile("sibling", "a/sibling.txt", 3, null),
      ],
      TAB_ID,
    );
    expect(outline()).toEqual(["1 folder:a"]);
    expect(folderRow("a").textContent).toContain("3");

    fireEvent.click(folderRow("a"));
    expect(outline()).toEqual(["1 folder:a", "2 folder:a/b", "2 sibling"]);

    fireEvent.click(folderRow("a/b"));
    expect(outline()).toEqual([
      "1 folder:a",
      "2 folder:a/b",
      "3 one",
      "3 two",
      "2 sibling",
    ]);
  });

  it("leaves a file with no directory, or no path, at the top level", () => {
    mountTree(
      [
        seededFile("in-root", "readme.md", 3, null),
        {
          ...seededFile("no-path", "x", 2, null),
          relativePath: null,
        },
        seededSpec("plan", 1, null),
      ],
      TAB_ID,
    );

    expect(outline()).toEqual(["1 in-root", "1 no-path", "1 plan"]);
  });

  it("does not regroup an artifact's own supporting file", () => {
    mountTree(
      [
        seededSpec("page", 3, null),
        seededFile("support", "images/x.png", 2, "page"),
        seededFile("loose", "images/y.png", 1, null),
      ],
      TAB_ID,
    );

    // `support` has a parent artifact, so it stays under it whatever its path;
    // the same directory holding a parentless file still groups that one.
    expect(outline()).toEqual(["1 folder:images", "1 page", "2 support"]);
  });

  it("offers a folder row no rename, delete, menu, drag or selection", () => {
    mountTree(
      [seededFile("one", "a/one.txt", 2, null), seededSpec("plan", 1, null)],
      TAB_ID,
    );
    const folder = folderRow("a");
    const folderItem = folder.closest("[role=treeitem]");
    if (folderItem === null) throw new Error("the folder has no row");

    // An artifact row, for contrast, is a drag source with a menu.
    expect(
      screen
        .getByTestId("epic-sidebar-item-plan")
        .getAttribute("aria-roledescription"),
    ).toBe("draggable");
    expect(screen.queryByTestId("epic-sidebar-more-plan")).not.toBeNull();

    expect(folder.getAttribute("aria-roledescription")).toBeNull();
    expect(folder.getAttribute("draggable")).toBeNull();
    expect(folderItem.querySelectorAll("button")).toHaveLength(1);
    expect(
      folderItem.querySelector("[data-testid^=epic-sidebar-more-]"),
    ).toBeNull();
    expect(
      folderItem.querySelector("[data-testid^=epic-sidebar-add-]"),
    ).toBeNull();
    fireEvent.contextMenu(folder);
    expect(screen.queryByRole("menu")).toBeNull();

    act(() => {
      selection.current?.enterSelectionMode();
    });
    expect(screen.queryByTestId("epic-sidebar-select-plan")).not.toBeNull();
    expect(folderItem.querySelector("input")).toBeNull();
    expect(selection.current?.selectableIds).toEqual(["plan"]);
  });

  it("shows only the folder and the file a filter matches", () => {
    useArtifactReadStateStore.getState().seedEpicArtifacts(EPIC_ID, [
      { id: "old-docs", updatedAt: 9 },
      { id: "old-other", updatedAt: 9 },
      { id: "plan", updatedAt: 9 },
    ]);
    mountTree(
      [
        seededFile("old-docs", "docs/old.txt", 9, null),
        seededFile("new-docs", "docs/new.txt", 8, null),
        seededFile("old-other", "other/old.txt", 7, null),
        seededSpec("plan", 1, null),
      ],
      TAB_ID,
    );
    expect(outline()).toEqual(["1 folder:docs", "1 folder:other", "1 plan"]);

    act(() => {
      useLeftPanelStore.getState().setArtifactRead(EPIC_ID, "unread");
    });

    expect(outline()).toEqual(["1 folder:docs", "2 new-docs"]);
  });

  it("marks a collapsed folder that holds an unread artifact, and not once it is open", () => {
    useArtifactReadStateStore.getState().seedEpicArtifacts(EPIC_ID, [
      { id: "seen", updatedAt: 9 },
      { id: "other", updatedAt: 9 },
    ]);
    mountTree(
      [
        seededFile("seen", "docs/seen.txt", 9, null),
        seededFile("fresh", "docs/fresh.txt", 8, null),
        seededFile("other", "other/seen.txt", 7, null),
      ],
      TAB_ID,
    );

    const marker = screen.getByTestId(
      "epic-sidebar-unread-artifact-folder:docs",
    );
    expect(marker.getAttribute("data-unread-marker")).toBe("descendant");
    expect(
      screen.queryByTestId("epic-sidebar-unread-artifact-folder:other"),
    ).toBeNull();

    fireEvent.click(folderRow("docs"));

    expect(
      screen.queryByTestId("epic-sidebar-unread-artifact-folder:docs"),
    ).toBeNull();
    expect(
      screen
        .getByTestId("epic-sidebar-unread-fresh")
        .getAttribute("data-unread-marker"),
    ).toBe("self");
  });

  it("opens the folders above the active artifact", () => {
    const tabId = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
    mountTree(
      [
        seededFile("deep", "scratch/a/deep.txt", 2, null),
        seededFile("elsewhere", "other/x.txt", 1, null),
      ],
      tabId,
    );
    expect(outline()).toEqual(["1 folder:other", "1 folder:scratch"]);

    act(() => {
      useEpicCanvasStore.getState().openTileInTab(tabId, {
        id: "deep",
        instanceId: "tile-deep",
        type: "file",
        name: "deep.txt",
        hostId: "test-host",
      });
    });

    expect(outline()).toEqual([
      "1 folder:other",
      "1 folder:scratch",
      "2 folder:scratch/a",
      "3 deep",
    ]);
  });

  describe("a folder the person closed", () => {
    function seedReadFiles(): void {
      useArtifactReadStateStore.getState().seedEpicArtifacts(EPIC_ID, [
        { id: "old-docs", updatedAt: 9 },
        { id: "old-other", updatedAt: 9 },
      ]);
    }

    const DOCS_FILES = [
      seededFile("old-docs", "docs/old.txt", 9, null),
      seededFile("new-docs", "docs/new.txt", 8, null),
      seededFile("old-other", "other/old.txt", 7, null),
    ];

    it("opens again for a filter whose only match is inside it", () => {
      seedReadFiles();
      mountTree(DOCS_FILES, TAB_ID);
      fireEvent.click(folderRow("docs"));
      fireEvent.click(folderRow("docs"));
      expect(outline()).toEqual(["1 folder:docs", "1 folder:other"]);

      act(() => {
        useLeftPanelStore.getState().setArtifactRead(EPIC_ID, "unread");
      });

      expect(outline()).toEqual(["1 folder:docs", "2 new-docs"]);
    });

    it("opens again for the artifact that becomes active inside it, and stays closed when closed again", () => {
      const tabId = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
      mountTree(
        [
          seededFile("deep", "scratch/deep.txt", 2, null),
          seededFile("elsewhere", "other/x.txt", 1, null),
        ],
        tabId,
      );
      fireEvent.click(folderRow("scratch"));
      fireEvent.click(folderRow("scratch"));
      expect(outline()).toEqual(["1 folder:other", "1 folder:scratch"]);

      act(() => {
        useEpicCanvasStore.getState().openTileInTab(tabId, {
          id: "deep",
          instanceId: "tile-deep",
          type: "file",
          name: "deep.txt",
          hostId: "test-host",
        });
      });
      expect(outline()).toEqual([
        "1 folder:other",
        "1 folder:scratch",
        "2 deep",
      ]);

      // Nothing about the active artifact or the filter changed, so the close
      // the person makes now is theirs to keep.
      fireEvent.click(folderRow("scratch"));
      expect(outline()).toEqual(["1 folder:other", "1 folder:scratch"]);
    });

    it("opens again for an artifact activated while another left panel shows", () => {
      const tabId = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
      mountTree(
        [
          seededFile("deep", "scratch/deep.txt", 2, null),
          seededFile("elsewhere", "other/x.txt", 1, null),
        ],
        tabId,
      );
      const activate = (id: string, name: string) => {
        act(() => {
          useEpicCanvasStore.getState().openTileInTab(tabId, {
            id,
            instanceId: `tile-${id}`,
            type: "file",
            name,
            hostId: "test-host",
          });
        });
      };
      activate("deep", "deep.txt");
      expect(outline()).toContain("2 deep");
      fireEvent.click(folderRow("scratch"));
      expect(outline()).not.toContain("2 deep");

      act(() => {
        treeView.current?.showPanel(false);
      });
      activate("elsewhere", "x.txt");
      activate("deep", "deep.txt");
      act(() => {
        treeView.current?.showPanel(true);
      });

      expect(outline()).toContain("2 deep");
    });

    it("stays closed through a remount of the panel, for the active artifact and for a filter", () => {
      const tabId = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
      useArtifactReadStateStore
        .getState()
        .seedEpicArtifacts(EPIC_ID, [{ id: "old-docs", updatedAt: 9 }]);
      const handle = mountTree(
        [
          seededFile("deep", "scratch/deep.txt", 2, null),
          seededFile("old-docs", "docs/old.txt", 9, null),
          seededFile("new-docs", "docs/new.txt", 8, null),
        ],
        tabId,
      );
      act(() => {
        useEpicCanvasStore.getState().openTileInTab(tabId, {
          id: "deep",
          instanceId: "tile-deep",
          type: "file",
          name: "deep.txt",
          hostId: "test-host",
        });
        useLeftPanelStore.getState().setArtifactRead(EPIC_ID, "unread");
      });
      expect(outline()).toEqual([
        "1 folder:docs",
        "2 new-docs",
        "1 folder:scratch",
        "2 deep",
      ]);
      fireEvent.click(folderRow("docs"));
      fireEvent.click(folderRow("scratch"));
      expect(outline()).toEqual(["1 folder:docs", "1 folder:scratch"]);

      cleanup();
      renderTree(handle, tabId);

      expect(outline()).toEqual(["1 folder:docs", "1 folder:scratch"]);
    });
  });

  describe("a write that only moves updatedAt", () => {
    const FILES = [
      seededFile("file-a", "docs/a.txt", 9, null),
      seededFile("file-b", "docs/b.txt", 8, null),
      seededSpec("plan", 1, null),
    ];

    /** Reads the panel's folder paths, counting renders and keeping the answer. */
    function mountFolderPathsProbe(): FolderPathsProbe {
      const probe: FolderPathsProbe = {
        handle: openSeededArtifactStore(EPIC_ID, FILES, null),
        renders: 0,
        paths: null,
      };
      opened.push(probe.handle);
      function Probe() {
        const paths = useRootArtifactFolderPaths();
        useEffect(() => {
          probe.paths = paths;
        }, [paths]);
        return null;
      }
      render(
        <QueryClientProvider client={new QueryClient()}>
          <EpicSessionContext.Provider value={probe.handle}>
            <Profiler
              id="folder-paths"
              onRender={() => {
                probe.renders += 1;
              }}
            >
              <Probe />
            </Profiler>
            <ArtifactTreePanelBody epicId={EPIC_ID} tabId={TAB_ID} />
          </EpicSessionContext.Provider>
        </QueryClientProvider>,
      );
      return probe;
    }

    function stampFileA(probe: FolderPathsProbe): void {
      act(() => {
        stampSeededArtifact(probe.handle, FILES[0], 100);
      });
      expect(
        probe.handle.store.getState().tree.nodeById["file-a"].updatedAt,
      ).toBe(100);
    }

    it("does not move the panel's folder paths", () => {
      const probe = mountFolderPathsProbe();
      const before = { renders: probe.renders, paths: probe.paths };
      expect(before.paths).toEqual({ "file-a": "docs", "file-b": "docs" });

      stampFileA(probe);

      expect(probe.renders).toBe(before.renders);
      expect(probe.paths).toBe(before.paths);

      // CONTROL: a write that moves a file to another folder does change them.
      act(() => {
        stampSeededArtifact(
          probe.handle,
          { ...FILES[1], relativePath: "other/b.txt" },
          8,
        );
      });
      expect(probe.paths).toEqual({ "file-a": "docs", "file-b": "other" });
    });
  });
});

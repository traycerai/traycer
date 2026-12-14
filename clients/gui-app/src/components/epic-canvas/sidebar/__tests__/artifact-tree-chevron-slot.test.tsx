import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as Y from "yjs";
import type { EpicStreamCallbacks } from "@traycer-clients/shared/host-transport/epic-stream-client";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import type { EpicArtifactKind } from "@traycer/protocol/common/registry";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { ArtifactTreePanelBody } from "@/components/epic-canvas/sidebar/epic-sidebar-artifact-tree";
import {
  SidebarBulkSelectionProvider,
  useSidebarBulkSelection,
} from "@/components/epic-canvas/sidebar/epic-sidebar-selection";
import { SampleWorkspaceSidebar } from "@/components/sample-workspace/sample-workspace-sidebar";
import { SAMPLE_SIDEBAR_ARTIFACTS } from "@/components/sample-workspace/sample-workspace-scene";
import { createAppQueryClient } from "@/lib/query-client";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import { useEpicSidebarExpansionStore } from "@/stores/epics/epic-sidebar-expansion-store";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import { useLayoutEditorStore } from "@/stores/layout/layout-editor-store";
import { type EpicStreamClientFactory } from "@/stores/epics/open-epic/store";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";

const EPIC_ID = "epic-chevron-slot";
const TAB_ID = "tab-chevron-slot";

interface SeedArtifact {
  readonly id: string;
  readonly kind: EpicArtifactKind;
  readonly title: string;
  readonly parentId: string | null;
}

function makeMeta(): SnapshotMetaEpic {
  return {
    schemaVersion: "1.0",
    epicLight: {
      id: EPIC_ID,
      title: "Chevron slot test",
      initialUserPrompt: "",
      ticketCount: 0,
      specCount: 0,
      storyCount: 0,
      reviewCount: 0,
      status: "open",
      createdAt: 0,
      updatedAt: 0,
      createdBy: "user",
      version: "1",
    },
    permissionRole: "editor",
    repos: [],
    workspaces: [],
    repoMapping: [],
    workspaceFolders: [],
    unresolvedRepos: [],
    hostStateVectorBase64: "AA==",
  };
}

function makeArtifactMap(artifact: SeedArtifact): Y.Map<unknown> {
  const entry = new Y.Map<unknown>();
  entry.set("id", artifact.id);
  entry.set("kind", artifact.kind);
  entry.set("title", artifact.title);
  entry.set("parentId", artifact.parentId);
  entry.set("createdAt", 1);
  entry.set("updatedAt", 1);
  return entry;
}

function seedDoc(items: ReadonlyArray<SeedArtifact>): Uint8Array {
  const donor = new Y.Doc();
  const epic = donor.getMap<unknown>("epic");
  const artifacts = new Y.Map<unknown>();
  epic.set("artifacts", artifacts);
  for (const item of items) {
    artifacts.set(item.id, makeArtifactMap(item));
  }
  return Y.encodeStateAsUpdate(donor);
}

function createSession(items: ReadonlyArray<SeedArtifact>): OpenedStoreForTest {
  const captured: { value: EpicStreamCallbacks | null } = { value: null };
  const factory: EpicStreamClientFactory = (_id, callbacks) => {
    captured.value = callbacks;
    return {
      applyUpdate: () => undefined,
      awareness: () => undefined,
      applyArtifactRoomUpdate: () => undefined,
      artifactRoomAwareness: () => undefined,
      retryMigration: () => undefined,
      close: () => undefined,
    };
  };
  const handle = openStoreForTest({
    epicId: EPIC_ID,
    userId: null,
    factories: { streamClientFactory: factory, laneSelection: null },
    writeCommand: null,
  });
  if (captured.value === null) throw new Error("factory not invoked");
  captured.value.onSnapshot(makeMeta(), seedDoc(items));
  return handle;
}

function artifactsMap(handle: OpenedStoreForTest): Y.Map<unknown> {
  const epic = handle.doc.getMap<unknown>("epic");
  const artifacts = epic.get("artifacts");
  if (!(artifacts instanceof Y.Map)) {
    throw new Error("the seeded doc has no artifacts map");
  }
  return artifacts;
}

function isChevronSpacer(element: Element | null): boolean {
  return (
    element !== null &&
    element.tagName === "SPAN" &&
    element.getAttribute("aria-hidden") === "true" &&
    element.childElementCount === 0 &&
    element.classList.contains("size-3")
  );
}

function isChevronToggle(element: Element | null): boolean {
  return (
    element !== null &&
    element.tagName === "SPAN" &&
    element.getAttribute("aria-hidden") === "true" &&
    element.querySelector("svg") !== null &&
    element.classList.contains("size-3")
  );
}

function depthZeroRowStates(
  tree: HTMLElement,
): ReadonlyArray<{ readonly id: string; readonly hasLeadingSlot: boolean }> {
  const directItems = Array.from(tree.children).filter(
    (child): child is HTMLLIElement => child.tagName === "LI",
  );
  return directItems.flatMap((item) => {
    const row = item.querySelector<HTMLElement>(
      '[data-testid^="epic-sidebar-item-"]',
    );
    if (row === null) return [];
    const id = row.getAttribute("data-sidebar-node-id") ?? "";
    const first = row.firstElementChild;
    return [
      {
        id,
        hasLeadingSlot: isChevronSpacer(first) || isChevronToggle(first),
      },
    ];
  });
}

function EnterSelectionModeButton() {
  const { enterSelectionMode } = useSidebarBulkSelection();
  return (
    <button
      type="button"
      data-testid="test-enter-selection-mode"
      onClick={enterSelectionMode}
    >
      Select
    </button>
  );
}

describe("artifact tree chevron slot reservation", () => {
  const opened: OpenedStoreForTest[] = [];

  beforeEach(() => {
    useLeftPanelStore.getState().clearArtifactFilter(EPIC_ID);
    useLeftPanelStore
      .getState()
      .clearLocalRootCreatePending(EPIC_ID, "artifacts");
    useEpicSidebarExpansionStore.setState({
      userExpandedByScope: {},
      userCollapsedByScope: {},
    });
    useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
    useLayoutEditorStore.getState().endSession();
  });

  afterEach(() => {
    for (const handle of opened.splice(0)) handle.dispose();
    cleanup();
    useLeftPanelStore.getState().clearArtifactFilter(EPIC_ID);
    useLeftPanelStore
      .getState()
      .clearLocalRootCreatePending(EPIC_ID, "artifacts");
    useEpicSidebarExpansionStore.setState({
      userExpandedByScope: {},
      userCollapsedByScope: {},
    });
    useLayoutEditorStore.getState().endSession();
  });

  function renderPanel(items: ReadonlyArray<SeedArtifact>): OpenedStoreForTest {
    const handle = createSession(items);
    opened.push(handle);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <EpicSessionContext.Provider value={handle}>
          <SidebarBulkSelectionProvider panelId="artifacts">
            <EnterSelectionModeButton />
            <ArtifactTreePanelBody epicId={EPIC_ID} tabId={TAB_ID} />
          </SidebarBulkSelectionProvider>
        </EpicSessionContext.Provider>
      </QueryClientProvider>,
    );
    return handle;
  }

  it("omits TreeChevronSpacer in a flat list across normal, bulk-selection, pending-create, and rename rows", async () => {
    const user = userEvent.setup();
    renderPanel([
      { id: "spec-1", kind: "spec", title: "Release spec", parentId: null },
      { id: "spec-2", kind: "spec", title: "Migration notes", parentId: null },
      { id: "ticket-1", kind: "ticket", title: "Ship build", parentId: null },
    ]);

    for (const id of ["spec-1", "spec-2", "ticket-1"]) {
      const button = screen.getByTestId(`epic-sidebar-item-${id}`);
      expect(button.tagName).toBe("BUTTON");
      expect(button.children).toHaveLength(1);
      expect(isChevronSpacer(button.firstElementChild)).toBe(false);
    }

    // Pending root create row in a flat list omits TreeChevronSpacer.
    act(() => {
      useLeftPanelStore
        .getState()
        .setLocalRootCreatePending(EPIC_ID, "artifacts", "Draft spec");
    });
    const pendingItem = screen.getByTestId("epic-sidebar-pending-create");
    const pendingRow = pendingItem.firstElementChild;
    expect(pendingRow).not.toBeNull();
    expect(isChevronSpacer(pendingRow?.firstElementChild ?? null)).toBe(false);
    act(() => {
      useLeftPanelStore
        .getState()
        .clearLocalRootCreatePending(EPIC_ID, "artifacts");
    });

    // Inline rename row in a flat list omits TreeChevronSpacer.
    await user.click(screen.getByTestId("epic-sidebar-more-spec-1"));
    const renameMenuItem = await screen.findByTestId(
      "epic-sidebar-rename-spec-1",
    );
    await user.click(renameMenuItem);
    const renameInput = await screen.findByTestId(
      "epic-sidebar-rename-input-spec-1",
    );
    const renameRow = renameInput.parentElement;
    expect(renameRow).not.toBeNull();
    expect(isChevronSpacer(renameRow?.firstElementChild ?? null)).toBe(false);
    fireEvent.keyDown(renameInput, { key: "Escape" });

    // Bulk-selection rows in a flat list omit TreeChevronSpacer.
    await user.click(screen.getByTestId("test-enter-selection-mode"));
    for (const id of ["spec-1", "spec-2", "ticket-1"]) {
      const label = screen.getByTestId(`epic-sidebar-item-${id}`);
      expect(label.tagName).toBe("LABEL");
      expect(label.children).toHaveLength(2);
      expect(isChevronSpacer(label.firstElementChild)).toBe(false);
    }
  });

  it("reserves TreeChevronSpacer for childless, pending-create, and rename rows when any visible parent exists (expanded or collapsed)", async () => {
    const user = userEvent.setup();
    renderPanel([
      { id: "spec-parent", kind: "spec", title: "Parent spec", parentId: null },
      {
        id: "ticket-child",
        kind: "ticket",
        title: "Nested ticket",
        parentId: "spec-parent",
      },
      { id: "spec-leaf", kind: "spec", title: "Sibling spec", parentId: null },
    ]);

    const assertReservedState = (): void => {
      const parentRow = screen.getByTestId("epic-sidebar-item-spec-parent");
      expect(isChevronToggle(parentRow.firstElementChild)).toBe(true);

      const leafRow = screen.getByTestId("epic-sidebar-item-spec-leaf");
      expect(leafRow.children).toHaveLength(2);
      expect(isChevronSpacer(leafRow.firstElementChild)).toBe(true);
    };

    // Expanded parent.
    expect(screen.getByTestId("epic-sidebar-item-ticket-child")).toBeTruthy();
    assertReservedState();

    // Pending root create row reserves the chevron slot.
    act(() => {
      useLeftPanelStore
        .getState()
        .setLocalRootCreatePending(EPIC_ID, "artifacts", "Draft spec");
    });
    const pendingRow = screen.getByTestId(
      "epic-sidebar-pending-create",
    ).firstElementChild;
    expect(isChevronSpacer(pendingRow?.firstElementChild ?? null)).toBe(true);
    act(() => {
      useLeftPanelStore
        .getState()
        .clearLocalRootCreatePending(EPIC_ID, "artifacts");
    });

    // Inline rename row on a childless sibling reserves the chevron slot.
    await user.click(screen.getByTestId("epic-sidebar-more-spec-leaf"));
    const renameMenuItem = await screen.findByTestId(
      "epic-sidebar-rename-spec-leaf",
    );
    await user.click(renameMenuItem);
    const renameInput = await screen.findByTestId(
      "epic-sidebar-rename-input-spec-leaf",
    );
    expect(
      isChevronSpacer(renameInput.parentElement?.firstElementChild ?? null),
    ).toBe(true);
    fireEvent.keyDown(renameInput, { key: "Escape" });

    // Collapsed parent still reserves the chevron slot for the list.
    act(() => {
      useEpicSidebarExpansionStore
        .getState()
        .collapse(TAB_ID, "artifacts", "spec-parent");
    });
    expect(screen.queryByTestId("epic-sidebar-item-ticket-child")).toBeNull();
    assertReservedState();
  });

  it("drops the chevron slot when an active artifact filter hides all children and restores it when cleared", () => {
    renderPanel([
      { id: "spec-parent", kind: "spec", title: "Parent spec", parentId: null },
      {
        id: "ticket-child",
        kind: "ticket",
        title: "Nested ticket",
        parentId: "spec-parent",
      },
      { id: "spec-leaf", kind: "spec", title: "Sibling spec", parentId: null },
    ]);

    expect(
      isChevronSpacer(
        screen.getByTestId("epic-sidebar-item-spec-leaf").firstElementChild,
      ),
    ).toBe(true);

    // Filtering to specs hides the nested ticket so all visible rows are flat.
    act(() => {
      useLeftPanelStore.getState().toggleArtifactKind(EPIC_ID, "spec");
    });
    expect(screen.queryByTestId("epic-sidebar-item-ticket-child")).toBeNull();
    for (const id of ["spec-parent", "spec-leaf"]) {
      const row = screen.getByTestId(`epic-sidebar-item-${id}`);
      expect(row.children).toHaveLength(1);
      expect(isChevronSpacer(row.firstElementChild)).toBe(false);
    }

    // Clearing the filter restores the nested ticket and the chevron slot.
    act(() => {
      useLeftPanelStore.getState().clearArtifactFilter(EPIC_ID);
    });
    expect(screen.getByTestId("epic-sidebar-item-ticket-child")).toBeTruthy();
    expect(
      isChevronToggle(
        screen.getByTestId("epic-sidebar-item-spec-parent").firstElementChild,
      ),
    ).toBe(true);
    expect(
      isChevronSpacer(
        screen.getByTestId("epic-sidebar-item-spec-leaf").firstElementChild,
      ),
    ).toBe(true);
  });

  it("removes the chevron slot from all sibling rows in one commit when the last child is removed", async () => {
    const handle = renderPanel([
      { id: "spec-parent", kind: "spec", title: "Parent spec", parentId: null },
      {
        id: "ticket-child",
        kind: "ticket",
        title: "Last child",
        parentId: "spec-parent",
      },
      { id: "spec-leaf-1", kind: "spec", title: "Sibling one", parentId: null },
      { id: "spec-leaf-2", kind: "spec", title: "Sibling two", parentId: null },
    ]);

    const tree = screen.getByRole("tree", { name: "Task artifacts tree" });
    const observedMixedStates: Array<
      ReadonlyArray<{ readonly id: string; readonly hasLeadingSlot: boolean }>
    > = [];
    const observer = new MutationObserver(() => {
      const states = depthZeroRowStates(tree);
      const unique = new Set(states.map((entry) => entry.hasLeadingSlot));
      if (unique.size > 1) {
        observedMixedStates.push(states);
      }
    });
    observer.observe(tree, { childList: true, subtree: true });

    try {
      act(() => {
        handle.doc.transact(() => {
          artifactsMap(handle).delete("ticket-child");
        });
      });
      await Promise.resolve();
    } finally {
      observer.disconnect();
    }

    expect(observedMixedStates).toEqual([]);
    for (const id of ["spec-parent", "spec-leaf-1", "spec-leaf-2"]) {
      const row = screen.getByTestId(`epic-sidebar-item-${id}`);
      expect(row.children).toHaveLength(1);
      expect(isChevronSpacer(row.firstElementChild)).toBe(false);
    }
  });

  it("adds the chevron slot to all sibling rows in one commit when a flat list gains its first child", async () => {
    const handle = renderPanel([
      { id: "spec-1", kind: "spec", title: "Spec one", parentId: null },
      { id: "spec-2", kind: "spec", title: "Spec two", parentId: null },
      { id: "spec-3", kind: "spec", title: "Spec three", parentId: null },
    ]);

    const tree = screen.getByRole("tree", { name: "Task artifacts tree" });
    for (const id of ["spec-1", "spec-2", "spec-3"]) {
      expect(
        screen.getByTestId(`epic-sidebar-item-${id}`).children,
      ).toHaveLength(1);
    }

    const observedMixedStates: Array<
      ReadonlyArray<{ readonly id: string; readonly hasLeadingSlot: boolean }>
    > = [];
    const observer = new MutationObserver(() => {
      const states = depthZeroRowStates(tree);
      const unique = new Set(states.map((entry) => entry.hasLeadingSlot));
      if (unique.size > 1) {
        observedMixedStates.push(states);
      }
    });
    observer.observe(tree, { childList: true, subtree: true });

    try {
      act(() => {
        handle.doc.transact(() => {
          const entry = artifactsMap(handle).get("spec-2");
          if (entry instanceof Y.Map) {
            entry.set("parentId", "spec-1");
          }
        });
      });
      await Promise.resolve();
    } finally {
      observer.disconnect();
    }

    expect(observedMixedStates).toEqual([]);
    expect(
      isChevronToggle(
        screen.getByTestId("epic-sidebar-item-spec-1").firstElementChild,
      ),
    ).toBe(true);
    expect(
      isChevronSpacer(
        screen.getByTestId("epic-sidebar-item-spec-3").firstElementChild,
      ),
    ).toBe(true);
  });

  it("renders SampleWorkspaceSidebar flat artifact rows without TreeChevronSpacer", () => {
    render(
      <QueryClientProvider client={createAppQueryClient()}>
        <SampleWorkspaceSidebar />
      </QueryClientProvider>,
    );

    const sampleTree = screen.getByRole("tree", { name: "Sample artifacts" });
    const items = within(sampleTree).getAllByRole("treeitem");
    expect(items).toHaveLength(SAMPLE_SIDEBAR_ARTIFACTS.length);

    for (const item of items) {
      const rowWrapper = item.firstElementChild;
      const row = rowWrapper?.firstElementChild ?? null;
      expect(row).not.toBeNull();
      expect(row?.children).toHaveLength(1);
      expect(isChevronSpacer(row?.firstElementChild ?? null)).toBe(false);
    }
  });
});

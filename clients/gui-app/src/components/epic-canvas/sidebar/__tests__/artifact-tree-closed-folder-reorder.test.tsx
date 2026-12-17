/**
 * Over the real store: writes that swap two files inside a closed folder swap
 * their places among the roots, and the panel does not walk its rows again.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen } from "@testing-library/react";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { ArtifactTreePanelBody } from "@/components/epic-canvas/sidebar/epic-sidebar-artifact-tree";
import { taskPanelLayout } from "@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout";
import {
  openSeededArtifactStore,
  seededFile,
  seededSpec,
  stampSeededArtifact,
  type SeededArtifact,
} from "@/components/epic-canvas/sidebar/test-support/artifact-tree-store-fixture";
import { useEpicSidebarExpansionStore } from "@/stores/epics/epic-sidebar-expansion-store";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";

const walks = vi.hoisted(() => ({ count: 0 }));

vi.mock("@tanstack/react-virtual", async (importOriginal) =>
  (
    await import("@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout")
  ).mockReactVirtual(importOriginal),
);

// An open row's children are asked for once per walk of the rows.
vi.mock(
  "@/components/epic-canvas/sidebar/epic-sidebar-filter",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/components/epic-canvas/sidebar/epic-sidebar-filter")
      >();
    return {
      ...actual,
      filterPanelChildIds: (
        ...args: Parameters<typeof actual.filterPanelChildIds>
      ) => {
        walks.count += 1;
        return actual.filterPanelChildIds(...args);
      },
    };
  },
);

const EPIC_ID = "epic-artifact-tree-closed-folder";
const TAB_ID = "tab-artifact-tree-closed-folder";

const FILE_A: SeededArtifact = seededFile("file-a", "docs/a.txt", 5, null);
const FILE_B: SeededArtifact = seededFile("file-b", "docs/b.txt", 4, null);
const ARTIFACTS: readonly SeededArtifact[] = [
  // The walk probe: a visible open row with children.
  seededSpec("parent", 10, null),
  seededSpec("kid", 1, "parent"),
  FILE_A,
  FILE_B,
];

let handle: OpenedStoreForTest | null = null;

function stamp(artifact: SeededArtifact, updatedAt: number): void {
  if (handle === null) throw new Error("no store");
  const open = handle;
  act(() => {
    stampSeededArtifact(open, artifact, updatedAt);
  });
}

function filesInRootOrder(): string[] {
  if (handle === null) throw new Error("no store");
  return handle.store
    .getState()
    .tree.rootIds.filter((id) => id.startsWith("file-"));
}

beforeEach(() => {
  taskPanelLayout.reset();
  walks.count = 0;
  useEpicSidebarExpansionStore.setState({
    userExpandedByScope: {},
    userCollapsedByScope: {},
    collapseResetOccasionByScope: {},
  });
  useLeftPanelStore.setState({
    artifactSortByEpicId: {},
    artifactFilterByEpicId: {},
  });
  handle = openSeededArtifactStore(EPIC_ID, ARTIFACTS, null);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <EpicSessionContext.Provider value={handle}>
        <ArtifactTreePanelBody epicId={EPIC_ID} tabId={TAB_ID} />
      </EpicSessionContext.Provider>
    </QueryClientProvider>,
  );
});

afterEach(() => {
  cleanup();
  handle?.dispose();
  handle = null;
});

describe("stamps that swap two files inside a closed folder", () => {
  it("do not walk the panel's rows again", () => {
    // A tree item's name is its whole content, button labels included.
    expect(screen.getByRole("treeitem", { name: /^Spec kid/ })).toBeDefined();
    expect(screen.queryByRole("treeitem", { name: /a\.txt/ })).toBeNull();
    const walked = walks.count;

    // Each stamp makes the stamped file the newest root, so the two swap.
    stamp(FILE_A, 100);
    expect(filesInRootOrder()).toEqual(["file-a", "file-b"]);
    stamp(FILE_B, 200);
    expect(filesInRootOrder()).toEqual(["file-b", "file-a"]);
    stamp(FILE_A, 300);
    expect(filesInRootOrder()).toEqual(["file-a", "file-b"]);

    expect(walks.count).toBe(walked);
  });
});

/**
 * Under a non-default sort the panel keeps its roots' order through a write
 * that stamps a record, instead of sorting them again.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen } from "@testing-library/react";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { ArtifactTreePanelBody } from "@/components/epic-canvas/sidebar/epic-sidebar-artifact-tree";
import { taskPanelLayout } from "@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout";
import {
  openSeededArtifactStore,
  seededSpec,
  stampSeededArtifact,
  type SeededArtifact,
} from "@/components/epic-canvas/sidebar/test-support/artifact-tree-store-fixture";
import { SORT_FIELD } from "@/lib/epic-sort";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";

const sortCalls = vi.hoisted(() => ({ count: 0 }));

vi.mock("@tanstack/react-virtual", async (importOriginal) =>
  (
    await import("@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout")
  ).mockReactVirtual(importOriginal),
);

vi.mock("@/lib/epic-sort", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/epic-sort")>();
  return {
    ...actual,
    sortNodeIds: (...args: Parameters<typeof actual.sortNodeIds>) => {
      sortCalls.count += 1;
      return actual.sortNodeIds(...args);
    },
  };
});

const EPIC_ID = "epic-artifact-tree-root-sort";
const TAB_ID = "tab-artifact-tree-root-sort";

// The projector's order is newest first: c, b, a. By name, ascending: a, b, c.
const ARTIFACTS: readonly SeededArtifact[] = [
  { ...seededSpec("a", 1, null), title: "a" },
  { ...seededSpec("b", 2, null), title: "b" },
  { ...seededSpec("c", 3, null), title: "c" },
];

let handle: OpenedStoreForTest | null = null;

function drawnIds(): string[] {
  return screen
    .getAllByRole("treeitem")
    .map(
      (item) =>
        item.querySelector<HTMLElement>("[data-sidebar-node-id]")?.dataset
          .sidebarNodeId ?? "?",
    );
}

function write(artifact: SeededArtifact, updatedAt: number): void {
  if (handle === null) throw new Error("no store");
  const open = handle;
  act(() => {
    stampSeededArtifact(open, artifact, updatedAt);
  });
}

beforeEach(() => {
  taskPanelLayout.reset();
  sortCalls.count = 0;
  useLeftPanelStore.setState({ artifactSortByEpicId: {} });
  act(() => {
    useLeftPanelStore.getState().setArtifactSortField(EPIC_ID, SORT_FIELD.Name);
    useLeftPanelStore.getState().toggleArtifactSortDirection(EPIC_ID);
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

describe("the artifact panel's roots under a name sort", () => {
  it("are not sorted again by a stamp, though it moves the projector's own order", () => {
    expect(drawnIds()).toEqual(["a", "b", "c"]);
    const sortedBefore = sortCalls.count;

    // `a` becomes the newest: the projector's order is now a, c, b.
    write(ARTIFACTS[0], 100);

    expect(drawnIds()).toEqual(["a", "b", "c"]);
    expect(sortCalls.count).toBe(sortedBefore);
  });

  it("are sorted again when a rename moves one", () => {
    const sortedBefore = sortCalls.count;

    write({ ...ARTIFACTS[0], title: "z" }, 100);

    expect(drawnIds()).toEqual(["b", "c", "a"]);
    expect(sortCalls.count).toBeGreaterThan(sortedBefore);
  });
});

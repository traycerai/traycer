/**
 * Over the real store: a stamp makes the projector hand a row's child list
 * back reordered, and the panel neither walks its rows again nor loses the
 * row's children.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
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

import { useArtifactReadStateStore } from "@/stores/epics/artifact-read-state-store";
import { useEpicSidebarExpansionStore } from "@/stores/epics/epic-sidebar-expansion-store";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import {
  requestSidebarNodeReveal,
  useSidebarNodeRevealStore,
} from "@/stores/epics/sidebar-node-reveal-store";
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

const EPIC_ID = "epic-artifact-tree-reorder";
const TAB_ID = "tab-artifact-tree-reorder";

// The projector lists a row's children newest first: kid-b, kid-a. By name,
// ascending, they are kid-a, kid-b.
const KID_A: SeededArtifact = {
  ...seededSpec("kid-a", 1, "parent"),
  title: "a",
};
const ARTIFACTS: readonly SeededArtifact[] = [
  seededSpec("parent", 10, null),
  KID_A,
  { ...seededSpec("kid-b", 2, "parent"), title: "b" },
  { ...seededSpec("unrelated", 5, null), title: "z" },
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

function openHandle(): OpenedStoreForTest {
  if (handle === null) throw new Error("no store");
  return handle;
}

function stampKidA(): void {
  const open = openHandle();
  act(() => {
    stampSeededArtifact(open, KID_A, 100);
  });
  // The write reordered the projector's list for the parent.
  expect(open.store.getState().tree.childrenByParent["parent"]).toEqual([
    "kid-a",
    "kid-b",
  ]);
}

beforeEach(() => {
  taskPanelLayout.reset();
  walks.count = 0;
  useArtifactReadStateStore.setState({
    seedAtByEpic: {},
    lastSeenByArtifact: {},
  });
  useEpicSidebarExpansionStore.setState({
    userExpandedByScope: {},
    userCollapsedByScope: {},
    collapseResetOccasionByScope: {},
  });
  useLeftPanelStore.setState({
    artifactSortByEpicId: {},
    artifactFilterByEpicId: {},
  });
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

describe("a stamp that reorders a row's child list under a name sort", () => {
  it("does not walk the rows again when the row is open", () => {
    act(() => {
      useEpicSidebarExpansionStore
        .getState()
        .expand(TAB_ID, "artifacts", "parent");
    });
    expect(drawnIds()).toEqual(["parent", "kid-a", "kid-b", "unrelated"]);
    const walked = walks.count;

    stampKidA();

    expect(drawnIds()).toEqual(["parent", "kid-a", "kid-b", "unrelated"]);
    expect(walks.count).toBe(walked);
  });

  it("keeps a collapsed row's indicator, and opens onto both children", () => {
    // The only row: `aria-expanded` is on it only while it holds children.
    act(() => {
      useEpicSidebarExpansionStore
        .getState()
        .collapse(TAB_ID, "artifacts", "parent");
    });
    const parent = (): HTMLElement => screen.getAllByRole("treeitem")[0];
    expect(parent().getAttribute("aria-expanded")).toBe("false");

    stampKidA();

    expect(parent().getAttribute("aria-expanded")).toBe("false");
    act(() => {
      useEpicSidebarExpansionStore
        .getState()
        .expand(TAB_ID, "artifacts", "parent");
    });
    expect(drawnIds()).toEqual(["parent", "kid-a", "kid-b", "unrelated"]);
  });
});

describe("a stamp while a filter is on and a reveal is up", () => {
  it("does not walk the rows again", async () => {
    // Only `unrelated` is unread: the filter leaves out the reveal's target.
    useArtifactReadStateStore.getState().seedEpicArtifacts(EPIC_ID, [
      { id: "parent", updatedAt: 10 },
      { id: "kid-a", updatedAt: 1 },
      { id: "kid-b", updatedAt: 2 },
    ]);
    act(() => {
      useLeftPanelStore.getState().setArtifactRead(EPIC_ID, "unread");
    });
    expect(drawnIds()).toEqual(["unrelated"]);
    expect(screen.queryByRole("treeitem", { name: /^b/ })).toBeNull();

    act(() => {
      requestSidebarNodeReveal(TAB_ID, "kid-b");
    });
    await waitFor(() => {
      expect(screen.getByRole("treeitem", { name: /^b/ })).toBeDefined();
    });
    await waitFor(() => {
      expect(
        screen
          .getByRole("treeitem", { name: /^b/ })
          .querySelector("[data-sidebar-reveal-highlighted='true']"),
      ).not.toBeNull();
    });
    // The reveal's highlight is still up, which keeps its chain in the visible set.
    expect(
      useSidebarNodeRevealStore.getState().visibleByViewTabId[TAB_ID],
    ).toBeDefined();
    const walked = walks.count;

    // An artifact the reveal has nothing to do with, and still unread.
    act(() => {
      stampSeededArtifact(openHandle(), ARTIFACTS[3], 200);
    });

    expect(walks.count).toBe(walked);
  });
});

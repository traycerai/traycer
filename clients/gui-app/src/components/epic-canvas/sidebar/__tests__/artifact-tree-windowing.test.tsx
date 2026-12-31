/**
 * The sidebar artifact tree is windowed: whatever the task holds, only the rows
 * in and near the viewport are mounted, and a row that must outlive its window
 * (focused, being renamed) does. Mounts the production panel over a real store
 * seeded with records; only the browser's layout is supplied
 * (`taskPanelLayout`), as the task panel's own suites do.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { ArtifactTreePanelBody } from "@/components/epic-canvas/sidebar/epic-sidebar-artifact-tree";
import { taskPanelLayout } from "@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout";
import {
  openSeededArtifactStore,
  seededFile,
  addSeededArtifacts,
  seededSpec,
  type SeededArtifact,
} from "@/components/epic-canvas/sidebar/test-support/artifact-tree-store-fixture";
import { requestSidebarNodeReveal } from "@/stores/epics/sidebar-node-reveal-store";
import { useSidebarNodeRevealStore } from "@/stores/epics/sidebar-node-reveal-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useEpicSidebarExpansionStore } from "@/stores/epics/epic-sidebar-expansion-store";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";

vi.mock("@tanstack/react-virtual", async (importOriginal) =>
  (
    await import("@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout")
  ).mockReactVirtual(importOriginal),
);

const EPIC_ID = "epic-artifact-tree-windowing";
const TAB_ID = "tab-artifact-tree-windowing";
/** The panel estimates a row at this height until the layout measures it. */
const ROW_PX = 30;

const opened: OpenedStoreForTest[] = [];
const initialUiFontSize = useSettingsStore.getState().uiFontSize;

/** `count` root specs, newest first: `root-0` is the first row. */
function rootSpecs(count: number): SeededArtifact[] {
  return Array.from({ length: count }, (_unused, index) =>
    seededSpec(`root-${String(index)}`, count - index, null),
  );
}

function mountTree(artifacts: readonly SeededArtifact[]): OpenedStoreForTest {
  const handle = openSeededArtifactStore(EPIC_ID, artifacts, null);
  opened.push(handle);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <EpicSessionContext.Provider value={handle}>
        <ArtifactTreePanelBody epicId={EPIC_ID} tabId={TAB_ID} />
      </EpicSessionContext.Provider>
    </QueryClientProvider>,
  );
  return handle;
}

function mountedRowIds(): string[] {
  return screen
    .queryAllByTestId(/^epic-sidebar-item-/)
    .map((row) => row.dataset.sidebarNodeId ?? "");
}

function rowButton(id: string): HTMLElement {
  return screen.getByTestId(`epic-sidebar-item-${id}`);
}

/** The key of the row shell the element sits in. */
function rowKeyOf(element: Element | null): string | null {
  return (
    element?.closest<HTMLElement>("[data-row-key]")?.dataset.rowKey ?? null
  );
}

beforeEach(() => {
  taskPanelLayout.reset();
  useSidebarNodeRevealStore.setState(
    { requestsByViewTabId: {}, visibleByViewTabId: {} },
    true,
  );
  useEpicSidebarExpansionStore.setState({
    userExpandedByScope: {},
    userCollapsedByScope: {},
    collapseResetOccasionByScope: {},
  });
});

afterEach(() => {
  useSettingsStore.setState({ uiFontSize: initialUiFontSize });
  vi.restoreAllMocks();
  cleanup();
  for (const handle of opened.splice(0)) handle.dispose();
});

describe("the windowed artifact tree", () => {
  it("mounts a bounded number of rows for 20,000 root artifacts", () => {
    taskPanelLayout.setViewport(ROW_PX * 10);

    mountTree(rootSpecs(20_000));

    const mounted = mountedRowIds();
    expect(mounted.slice(0, 3)).toEqual(["root-0", "root-1", "root-2"]);
    // The viewport's ten rows, the overscan either side and the rows held for
    // focus: far below the 20,000 the task holds.
    expect(mounted.length).toBeGreaterThanOrEqual(10);
    expect(mounted.length).toBeLessThan(40);
    expect(screen.getByRole("tree").getAttribute("aria-label")).toBe(
      "Task artifacts tree",
    );
  });

  it("keeps the mounted count bounded when a node with 5,000 children expands", () => {
    taskPanelLayout.setViewport(ROW_PX * 10);
    // Roots open on their own; the node under test is a collapsed child.
    const children = Array.from({ length: 5_000 }, (_unused, index) =>
      seededSpec(`child-${String(index)}`, 5_000 - index, "branch"),
    );
    mountTree([
      ...rootSpecs(3),
      seededSpec("branch", 1, "root-0"),
      ...children,
    ]);
    expect(mountedRowIds()).toEqual(["root-0", "branch", "root-1", "root-2"]);

    const chevron = rowButton("branch").querySelector<HTMLElement>(
      "span.cursor-pointer",
    );
    if (chevron === null) throw new Error("the parent row has no chevron");
    fireEvent.click(chevron);

    const mounted = mountedRowIds();
    expect(mounted.slice(0, 4)).toEqual([
      "root-0",
      "branch",
      "child-0",
      "child-1",
    ]);
    expect(mounted.length).toBeLessThan(40);
    expect(
      rowButton("child-0")
        .closest("[role=treeitem]")
        ?.getAttribute("aria-level"),
    ).toBe("3");
  });

  it("scrolls an unmounted row into view and highlights it on reveal", async () => {
    taskPanelLayout.setViewport(ROW_PX * 10);
    mountTree(rootSpecs(500));
    expect(screen.queryByTestId("epic-sidebar-item-root-300")).toBeNull();

    act(() => {
      requestSidebarNodeReveal(TAB_ID, "root-300");
    });

    await waitFor(() => {
      expect(rowButton("root-300").dataset.sidebarRevealHighlighted).toBe(
        "true",
      );
    });
    expect(taskPanelLayout.scrollRequests().length).toBeGreaterThan(0);
    expect(taskPanelLayout.scrollOffset()).toBeGreaterThan(ROW_PX * 250);
    expect(mountedRowIds().length).toBeLessThan(40);
    expect(
      useSidebarNodeRevealStore.getState().requestsByViewTabId[TAB_ID],
    ).toBeUndefined();
  });

  it("opens the folders above a revealed file", async () => {
    taskPanelLayout.setViewport(ROW_PX * 10);
    mountTree([
      ...rootSpecs(40),
      seededFile("deep-file", "scratch/a/x.txt", 0, null),
    ]);
    expect(screen.queryByTestId("epic-sidebar-item-deep-file")).toBeNull();
    const scrollIntoView = vi
      .spyOn(Element.prototype, "scrollIntoView")
      .mockImplementation(() => undefined);

    act(() => {
      requestSidebarNodeReveal(TAB_ID, "deep-file");
    });

    await waitFor(() => {
      expect(rowButton("deep-file").dataset.sidebarRevealHighlighted).toBe(
        "true",
      );
    });
    expect(scrollIntoView.mock.instances).toContain(rowButton("deep-file"));
    // The folders lead the list; bring its top into view.
    taskPanelLayout.scrollTo(0);
    for (const path of ["scratch", "scratch/a"]) {
      expect(
        screen
          .getByTestId(`epic-sidebar-folder-${path}`)
          .closest("[role=treeitem]")
          ?.getAttribute("aria-expanded"),
      ).toBe("true");
    }
  });

  it("moves focus across the window's edge to the next row on Tab", async () => {
    taskPanelLayout.setViewport(ROW_PX * 3);
    mountTree(rootSpecs(100));
    // The window runs from the top; the list also keeps its last row mounted,
    // which is not the window's edge.
    const mounted = mountedRowIds();
    let edge = 0;
    while (mounted.includes(`root-${String(edge + 1)}`)) edge += 1;
    const last = `root-${String(edge)}`;
    const nextId = `root-${String(edge + 1)}`;
    expect(edge).toBeLessThan(50);
    expect(screen.queryByTestId(`epic-sidebar-item-${nextId}`)).toBeNull();

    act(() => {
      rowButton(last).focus();
    });

    // The list keeps the next focusable row mounted beside the focused one.
    expect(screen.queryByTestId(`epic-sidebar-item-${nextId}`)).not.toBeNull();
    const user = userEvent.setup();
    for (
      let presses = 0;
      presses < 8 && rowKeyOf(document.activeElement) !== nextId;
      presses += 1
    ) {
      await user.tab();
    }
    expect(rowKeyOf(document.activeElement)).toBe(nextId);
  });

  it("keeps a focused row mounted and focused while it is scrolled out and back", () => {
    taskPanelLayout.setViewport(ROW_PX * 3);
    mountTree(rootSpecs(100));
    const focused = rowButton("root-2");
    act(() => {
      focused.focus();
    });

    expect(screen.queryByTestId("epic-sidebar-item-root-5")).not.toBeNull();
    taskPanelLayout.scrollTo(ROW_PX * 80);
    expect(screen.queryByTestId("epic-sidebar-item-root-5")).toBeNull();
    expect(rowButton("root-2")).toBe(focused);
    expect(document.activeElement).toBe(focused);

    taskPanelLayout.scrollTo(0);
    expect(rowButton("root-2")).toBe(focused);
    expect(document.activeElement).toBe(focused);
  });

  it("moves focus to no other row when the focused row leaves the tree", () => {
    const handle = mountTree([
      ...rootSpecs(2),
      seededSpec("branch", 1, "root-0"),
    ]);
    expect(mountedRowIds()).toEqual(["root-0", "branch", "root-1"]);
    act(() => {
      rowButton("root-1").focus();
    });

    // Under a closed row, an artifact has no row of its own.
    act(() => {
      addSeededArtifacts(handle, [seededSpec("root-1", 1, "branch")]);
    });

    expect(mountedRowIds()).toEqual(["root-0", "branch"]);
    expect(document.activeElement).toBe(document.body);
  });

  it("keeps a row being renamed mounted, with its draft, while it is scrolled out and back", async () => {
    taskPanelLayout.setViewport(ROW_PX * 3);
    mountTree(rootSpecs(100));
    const user = userEvent.setup();
    await user.click(screen.getByTestId("epic-sidebar-more-root-1"));
    await user.click(await screen.findByTestId("epic-sidebar-rename-root-1"));
    const input = await screen.findByTestId("epic-sidebar-rename-input-root-1");
    fireEvent.change(input, { target: { value: "Half-typed name" } });

    expect(screen.queryByTestId("epic-sidebar-item-root-5")).not.toBeNull();
    taskPanelLayout.scrollTo(ROW_PX * 80);
    expect(screen.queryByTestId("epic-sidebar-item-root-5")).toBeNull();
    expect(screen.getByTestId("epic-sidebar-rename-input-root-1")).toBe(input);

    taskPanelLayout.scrollTo(0);
    expect(screen.getByTestId("epic-sidebar-rename-input-root-1")).toBe(input);
    expect(input).toHaveProperty("value", "Half-typed name");
  });

  it("keeps a row mounted while its Add child menu is open, however far a write pushes it", async () => {
    taskPanelLayout.setViewport(ROW_PX * 3);
    const handle = mountTree(rootSpecs(20));
    const user = userEvent.setup();
    await user.click(screen.getByTestId("epic-sidebar-add-root-1"));
    expect(await screen.findByRole("menu")).not.toBeNull();
    expect(screen.queryByTestId("epic-sidebar-item-root-5")).not.toBeNull();

    // Newer roots land above it, sending it far past the window.
    act(() => {
      addSeededArtifacts(
        handle,
        Array.from({ length: 100 }, (_unused, index) =>
          seededSpec(`newer-${String(index)}`, 1_000 + index, null),
        ),
      );
    });

    expect(screen.queryByTestId("epic-sidebar-item-newer-99")).not.toBeNull();
    // CONTROL: a row with nothing open leaves with the window.
    expect(screen.queryByTestId("epic-sidebar-item-root-5")).toBeNull();
    expect(screen.queryByTestId("epic-sidebar-add-root-1")).not.toBeNull();
    expect(screen.queryByRole("menu")).not.toBeNull();
  });

  it("sizes the rows it has not drawn by the UI font size", () => {
    // Rows are 1.75rem, and 0.125rem more under a row of their own group.
    const remsOfThreeRoots = 1.75 + 2 * (1.75 + 0.125);
    for (const uiFontSize of [12, 20]) {
      useSettingsStore.setState({ uiFontSize });
      mountTree(rootSpecs(3));
      expect(screen.getByTestId("epic-artifact-tree-list").style.height).toBe(
        `${String(remsOfThreeRoots * uiFontSize)}px`,
      );
      cleanup();
    }
  });
});

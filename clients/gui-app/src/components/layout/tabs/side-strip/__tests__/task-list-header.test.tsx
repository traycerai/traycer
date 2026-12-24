import { StrictMode, type ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TestRouterProvider } from "@/__tests__/with-test-router";
import { NotificationFeedModeContext } from "@/lib/notifications/notification-feed-mode-context";
import { NewTaskActionHost } from "@/components/task-bots/new-conversation-actions-host";
import { startNewTask } from "@/components/task-bots/new-conversation-actions";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { useSideTabStripStore } from "@/stores/layout/side-tab-strip-store";
import { useTabVisualOrderStore } from "@/stores/tabs/tab-visual-order-store";
import { TaskList } from "../task-list";
import { TaskListInDrawerContext } from "../task-list-in-drawer";

import {
  controller,
  draftTab,
  epicTab,
  grantedToMe,
  inTeam,
  mine,
  mineFactory,
  openMenu,
  openTabs,
  resetWorld,
  rowsOf,
  sectionKeys,
  sharedWithMe,
  world,
} from "./task-list-sections-world";

const queryClient = new QueryClient();

vi.mock("@/hooks/epics/use-cloud-epic-tasks-query", () => ({
  useCloudEpicTasksQuery: () => ({
    tasks: world.tasks,
    currentUserId: world.viewerId,
    hostId: null,
  }),
}));
vi.mock("@/hooks/epic/use-epic-list-pinned-query", () => ({
  useEpicListPinned: () => ({ data: undefined }),
  useEpicListPinnedPeerId: () => null,
}));
vi.mock("@/hooks/epic/use-epic-reorder-pinned-mutation", () => ({
  useEpicReorderPinned: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock(
  "@/hooks/epic/use-epic-set-pinned-mutation",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/epic/use-epic-set-pinned-mutation")
    >()),
    useEpicSetPinned: () => ({ mutate: vi.fn() }),
  }),
);
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => ({ getActiveHostId: () => null }),
}));
vi.mock("@/stores/tabs/use-header-tabs", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/stores/tabs/use-header-tabs")>();
  return { ...actual, useHeaderStripItems: () => world.items };
});
vi.mock("../use-task-list-environments", () => ({
  useTaskListEnvironments: () => world.environments,
  useTaskListEnvironmentsRead: () => ({
    environments: world.environments,
    answered: true,
  }),
}));
vi.mock("../host-local-tasks-probe", () => ({
  HostLocalTasksProbes: () => null,
}));
vi.mock("@/hooks/host/use-host-directory-entry", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useHostDirectoryEntry: (hostId: string | null) =>
    hostId === null ? null : (world.entries.get(hostId) ?? null),
}));
vi.mock("@/hooks/auth/use-host-ownership", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useHostOwnership: (hostId: string | null, enabled: boolean) => {
    const owner =
      enabled && hostId !== null ? world.ownership.get(hostId) : undefined;
    return { data: owner === undefined ? undefined : { owner } };
  },
}));
vi.mock("@/hooks/host/use-host-lease", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useHostLease: () => null,
}));
// The new-draft navigation: the test makes the draft it would have made.
vi.mock("@/lib/tab-navigation", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  navigateToTabIntent: () => {
    // It opens the draft already there, and makes one only when none is.
    if (useLandingDraftStore.getState().drafts.length === 0) {
      useLandingDraftStore.getState().createDraft(null);
    }
  },
}));

function Mount(): ReactNode {
  return (
    <TestRouterProvider>
      <QueryClientProvider client={queryClient}>
        <NotificationFeedModeContext.Provider value="cloud">
          <StrictMode>
            <NewTaskActionHost />
            <TaskList
              controller={{
                ...controller(),
                onNewTab: () => {
                  startNewTask({ replace: false });
                },
              }}
              edge="left"
            />
          </StrictMode>
        </NotificationFeedModeContext.Provider>
      </QueryClientProvider>
    </TestRouterProvider>
  );
}

/** Draws the list; the function it returns draws it again, as a store change would. */
async function renderList(): Promise<() => void> {
  const view = render(<Mount />);
  await screen.findByRole("tablist", { name: "Open tabs" });
  return () => {
    view.rerender(<Mount />);
  };
}

function viewOptions(): HTMLElement {
  return screen.getByTestId("task-list-view-options");
}

function openViewOptions(): void {
  openMenu(viewOptions());
}

function chooseGrouping(name: string): void {
  openViewOptions();
  fireEvent.click(screen.getByRole("menuitemradio", { name }));
}

/** The drawn rows of open tasks, by their task, top to bottom. */
function drawnRowIds(): readonly string[] {
  return drawnRows().map(
    (row) => row.dataset.stripItemId?.split(":").at(-1) ?? "",
  );
}

function drawnLanes(): readonly (string | undefined)[] {
  return drawnRows().map((row) => row.dataset.stripLane);
}

function drawnRows(): readonly HTMLElement[] {
  return Array.from(
    document.querySelectorAll<HTMLElement>("[data-strip-item-id]"),
  );
}

beforeEach(() => {
  resetWorld();
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  useTabVisualOrderStore.setState({ keys: null });
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
});

describe("the Tasks line", () => {
  it("says Tasks and counts the tasks open, not the draft", async () => {
    openTabs(
      [epicTab("a"), draftTab("d"), epicTab("b")],
      [mine("a"), mine("b")],
      "a",
    );
    await renderList();

    const header = screen.getByTestId("task-list-header");
    expect(within(header).getByText("Tasks")).toBeTruthy();
    expect(screen.getByTestId("task-list-count").textContent).toBe("2");
  });

  it("starts a new task from its plus", async () => {
    openTabs([epicTab("a")], [mine("a")], "a");
    await renderList();

    fireEvent.click(screen.getByRole("button", { name: "New task" }));

    expect(useLandingDraftStore.getState().drafts.at(-1)?.intro).toMatchObject({
      kind: "task",
    });
  });
});

describe("the drafts button", () => {
  it("opens Drafts", async () => {
    openTabs([epicTab("a")], [mine("a")], "a");
    await renderList();
    fireEvent.click(screen.getByRole("button", { name: "Drafts" }));

    expect(useDesktopDialogStore.getState().activeDialog).toBe("drafts");
    useDesktopDialogStore.getState().close();
  });
});

describe("the view options", () => {
  const OWN_IN_ONE_ENVIRONMENT = [mine("a"), mine("b")];

  it("are drawn with the groupings and the sorts over one environment of the person's own tasks", async () => {
    useSideTabStripStore.setState({ groupBy: "none" });
    openTabs([epicTab("a"), epicTab("b")], OWN_IN_ONE_ENVIRONMENT, "a");
    await renderList();

    expect(viewOptions().hasAttribute("data-grouped")).toBe(false);
    expect(screen.getByRole("button", { name: "New task" })).toBeTruthy();
    openViewOptions();

    expect(
      screen.getAllByRole("menuitemradio").map((item) => item.textContent),
    ).toEqual([
      "None",
      "Task / Factory",
      "Ownership",
      "Environment",
      "Tab order",
      "Last activity",
      "Name",
    ]);
    expect(screen.queryAllByRole("menuitem")).toEqual([]);
  });

  it("leave the sorts out of the phone's drawer", async () => {
    openTabs([epicTab("a")], [mine("a")], "a");
    render(
      <TaskListInDrawerContext value>
        <Mount />
      </TaskListInDrawerContext>,
    );
    await screen.findByRole("tablist", { name: "Open tabs" });
    openViewOptions();

    expect(
      screen.getAllByRole("menuitemradio").map((item) => item.textContent),
    ).toEqual(["None", "Task / Factory", "Ownership", "Environment"]);
  });

  it("draw every task under no heading when None is chosen", async () => {
    useSideTabStripStore.setState({ groupBy: "ownership" });
    openTabs([epicTab("a"), epicTab("s")], [mine("a"), sharedWithMe("s")], "a");
    await renderList();

    chooseGrouping("None");

    expect(drawnRowIds()).toEqual(["a", "s"]);
    expect(document.querySelector("[data-section-fold]")).toBeNull();
    expect(viewOptions().hasAttribute("data-grouped")).toBe(false);
  });

  it("sort the tasks by last activity or name, and back to the tabs' order", async () => {
    useSideTabStripStore.setState({ groupBy: "none" });
    openTabs(
      [epicTab("b"), epicTab("c"), epicTab("a")],
      [
        { ...mine("b"), recentAt: 2 },
        { ...mine("c"), recentAt: 3 },
        { ...mine("a"), recentAt: 1 },
      ],
      "a",
    );
    await renderList();
    expect(drawnRowIds()).toEqual(["b", "c", "a"]);

    chooseGrouping("Last activity");
    expect(drawnRowIds()).toEqual(["c", "b", "a"]);
    // A lane is what a dragged row reorders within: here, itself alone.
    expect(new Set(drawnLanes()).size).toBe(3);
    expect(viewOptions().hasAttribute("data-grouped")).toBe(true);

    chooseGrouping("Name");
    expect(drawnRowIds()).toEqual(["a", "b", "c"]);

    chooseGrouping("Tab order");
    expect(drawnRowIds()).toEqual(["b", "c", "a"]);
    expect(new Set(drawnLanes()).size).toBe(1);
    expect(viewOptions().hasAttribute("data-grouped")).toBe(false);
  });

  it("draw one Personal heading when Environment is chosen over those tasks", async () => {
    openTabs([epicTab("a"), epicTab("b")], OWN_IN_ONE_ENVIRONMENT, "a");
    await renderList();
    expect(sectionKeys()).toEqual(["tasks"]);

    chooseGrouping("Environment");

    expect(sectionKeys()).toEqual(["personal"]);
    expect(screen.getByRole("button", { name: "Personal, 2" })).toBeTruthy();
    expect(viewOptions().hasAttribute("data-grouped")).toBe(true);
  });

  it("draw the picked grouping's headings and mark the icon while the list is grouped", async () => {
    openTabs([epicTab("a"), epicTab("s")], [mine("a"), sharedWithMe("s")], "a");
    await renderList();
    expect(sectionKeys()).toEqual(["tasks"]);

    chooseGrouping("Ownership");

    expect(sectionKeys()).toEqual(["mine", "others"]);
    expect(viewOptions().hasAttribute("data-grouped")).toBe(true);
    expect(viewOptions().getAttribute("aria-label")).toBe(
      "View options, changed",
    );
    expect(useSideTabStripStore.getState().groupBy).toBe("ownership");
    openViewOptions();
    expect(screen.getByRole("group", { name: "Group by" })).toBeTruthy();
    expect(screen.getByRole("group", { name: "Sort by" })).toBeTruthy();
    expect(
      screen
        .getByRole("menuitemradio", { name: "Ownership" })
        .getAttribute("aria-checked"),
    ).toBe("true");
  });

  it("returns to one flat list, factories and tasks in the strip's order, with None", async () => {
    useSideTabStripStore.setState({ groupBy: "environment" });
    openTabs(
      [epicTab("a"), epicTab("f"), epicTab("s")],
      [mine("a"), mineFactory("f"), sharedWithMe("s")],
      "a",
    );
    await renderList();
    expect(sectionKeys()).toEqual(["personal", "shared"]);

    chooseGrouping("None");

    expect(sectionKeys()).toEqual(["all"]);
    expect(document.querySelector("[data-section-fold]")).toBeNull();
    expect(rowsOf("all")).toEqual([
      ["all", "tab-epic-a"],
      ["all", "tab-epic-f"],
      ["all", "tab-epic-s"],
    ]);
    expect(screen.getByTestId("task-list-header").textContent).toBe("Tabs3");
    expect(viewOptions().hasAttribute("data-grouped")).toBe(false);
    expect(useSideTabStripStore.getState().groupBy).toBe("none");
  });

  it("keep drawing the stored grouping's heading while it is the only one, and a second as one comes", async () => {
    useSideTabStripStore.setState({ groupBy: "ownership" });
    openTabs([epicTab("a")], [mine("a")], "a");
    const redraw = await renderList();

    expect(sectionKeys()).toEqual(["mine"]);
    expect(screen.getByRole("button", { name: "Mine, 1" })).toBeTruthy();
    expect(viewOptions().hasAttribute("data-grouped")).toBe(true);

    openTabs([epicTab("a"), epicTab("s")], [mine("a"), sharedWithMe("s")], "a");
    redraw();

    expect(sectionKeys()).toEqual(["mine", "others"]);
    expect(screen.getByRole("button", { name: "Mine, 1" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "By others, 1" })).toBeTruthy();
    expect(useSideTabStripStore.getState().groupBy).toBe("ownership");
  });
});

describe("the people icon", () => {
  const OPEN = [epicTab("a"), epicTab("t1"), epicTab("s")];
  const LISTED = [mine("a"), inTeam("t1"), sharedWithMe("s")];

  function rowsWithPeopleIcon(ids: readonly string[]): readonly string[] {
    return ids.filter(
      (id) =>
        within(screen.getByTestId(`tab-epic-${id}`)).queryByTestId(
          "task-list-row-people",
        ) !== null,
    );
  }

  it.each([
    { grouping: "kind", marked: ["t1", "s"] },
    { grouping: "ownership", marked: ["t1", "s"] },
    { grouping: "environment", marked: [] },
  ] as const)(
    "marks a team's task and one under Shared when grouped by $grouping, and no other",
    async ({ grouping, marked }) => {
      useSideTabStripStore.setState({ groupBy: grouping });
      openTabs(OPEN, LISTED, "a");
      await renderList();

      expect(rowsWithPeopleIcon(["a", "t1", "s"])).toEqual(marked);
    },
  );

  it.each([
    { grouping: "kind", marked: ["g"], keys: ["tasks"] },
    { grouping: "ownership", marked: ["g"], keys: ["mine", "others"] },
    { grouping: "environment", marked: [], keys: ["personal", "shared"] },
  ] as const)(
    "marks a task someone invited the viewer to, never one they created, when grouped by $grouping",
    async ({ grouping, marked, keys }) => {
      useSideTabStripStore.setState({ groupBy: grouping });
      openTabs(
        [epicTab("a"), epicTab("g")],
        [mine("a"), grantedToMe("g")],
        "a",
      );
      await renderList();

      expect(sectionKeys()).toEqual(keys);
      expect(rowsWithPeopleIcon(["a", "g"])).toEqual(marked);
    },
  );
});

describe("while no viewer is known", () => {
  beforeEach(() => {
    world.viewerId = null;
    openTabs(
      [epicTab("a"), epicTab("t1"), epicTab("s")],
      [mine("a"), inTeam("t1"), sharedWithMe("s")],
      "a",
    );
  });

  it("marks no row with the people icon, for a team's task or a shared one", async () => {
    await renderList();

    expect(screen.queryByTestId("task-list-row-people")).toBeNull();
  });

  it("draws every row under one Mine heading when Ownership is chosen, and still no people icon", async () => {
    useSideTabStripStore.setState({ groupBy: "ownership" });
    await renderList();

    expect(sectionKeys()).toEqual(["mine"]);
    expect(screen.getByRole("button", { name: "Mine, 3" })).toBeTruthy();
    expect(screen.queryByTestId("task-list-row-people")).toBeNull();
  });
});

describe("a change of grouping", () => {
  it("moves the focus from a heading it takes away to the list's plus", async () => {
    useSideTabStripStore.setState({ groupBy: "environment" });
    openTabs([epicTab("a"), epicTab("s")], [mine("a"), sharedWithMe("s")], "a");
    await renderList();
    const heading = screen.getByRole("button", { name: "Shared, 1" });
    act(() => {
      heading.focus();
    });
    expect(document.activeElement).toBe(heading);

    // The list moves focus in a microtask once the change has committed.
    await act(() => {
      useSideTabStripStore.getState().setGroupBy("kind");
      return Promise.resolve();
    });

    expect(document.activeElement).toBe(
      screen.getByTestId("task-list-new-task"),
    );
  });
});

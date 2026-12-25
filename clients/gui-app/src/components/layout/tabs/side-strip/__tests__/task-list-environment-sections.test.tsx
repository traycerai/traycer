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
import { useSideTabStripStore } from "@/stores/layout/side-tab-strip-store";
import { tabRefKey } from "@/stores/tabs/layout";
import { useTabVisualOrderStore } from "@/stores/tabs/tab-visual-order-store";
import { TaskList } from "../task-list";
import { TASK_LIST_SECTION_ROWS_CLASS } from "../side-strip-tokens";
import type { TaskListGroupBy } from "../task-list-grouping";

import {
  TEAM,
  controller,
  draftTab,
  epicTab,
  inTeam,
  mine,
  mineFactory,
  openItems,
  openTabs,
  resetWorld,
  rowsOf,
  sectionKeys,
  sharedWithMe,
  splitOf,
  toggleOf,
  world,
} from "./task-list-sections-world";

const queryClient = new QueryClient();

// The list asks which computer a new task starts on; the real hook needs the
// runner host and readiness providers.
vi.mock("@/hooks/host/use-new-bot-host", async () =>
  (
    await import("@/hooks/host/__tests__/new-task-host-seams")
  ).newBotHostModule(),
);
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
// The task hover card reads its host's client through this module. The real
// `@/lib/host` index imports it too, so whether it sees the mock above depends
// on which module loads `@/lib/host` first; mocking it directly does not.
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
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

function Mount(): ReactNode {
  return (
    <TestRouterProvider>
      <QueryClientProvider client={queryClient}>
        <NotificationFeedModeContext.Provider value="cloud">
          <StrictMode>
            <TaskList controller={controller()} edge="left" />
          </StrictMode>
        </NotificationFeedModeContext.Provider>
      </QueryClientProvider>
    </TestRouterProvider>
  );
}

async function renderList(): Promise<void> {
  render(<Mount />);
  await screen.findByRole("tablist", { name: "Open tabs" });
}

function groupBy(grouping: TaskListGroupBy): void {
  useSideTabStripStore.setState({ groupBy: grouping });
}

beforeEach(() => {
  resetWorld();
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  useTabVisualOrderStore.setState({ keys: null });
});

describe("grouped by Task / Factory", () => {
  it.each([
    { title: "Tasks", key: "tasks", listed: mine("a") },
    { title: "Factories", key: "factories", listed: mineFactory("a") },
  ])(
    "draws a lone $title section under its own heading, which folds it",
    async ({ title, key, listed }) => {
      openTabs([epicTab("a")], [listed], "a");
      await renderList();

      expect(screen.getByTestId("task-list-header").textContent).toBe("Tabs1");
      const toggle = screen.getByRole("button", { name: `${title}, 1` });
      expect(rowsOf(key)).toEqual([[key, "tab-epic-a"]]);

      fireEvent.click(toggle);
      expect(rowsOf(key)).toEqual([]);
    },
  );

  it("keeps a focused row's node as the second kind comes and goes", async () => {
    openTabs([epicTab("t1")], [mine("t1")], "t1");
    const { rerender } = render(<Mount />);
    await screen.findByRole("tablist", { name: "Open tabs" });
    const row = screen.getByTestId("tab-epic-t1");
    act(() => row.focus());

    act(() => {
      openTabs(
        [epicTab("t1"), epicTab("f1")],
        [mine("t1"), mineFactory("f1")],
        "t1",
      );
    });
    rerender(<Mount />);

    expect(toggleOf("Factories")).toBeTruthy();
    expect(toggleOf("Tasks")).toBeTruthy();
    expect(screen.getByTestId("tab-epic-t1")).toBe(row);
    expect(document.activeElement).toBe(row);

    act(() => {
      openTabs([epicTab("t1")], [mine("t1")], "t1");
    });
    rerender(<Mount />);

    expect(screen.getByTestId("tab-epic-t1")).toBe(row);
    expect(document.activeElement).toBe(row);
  });

  it("stacks Factories and Tasks with a split resize handle and allows collapsing one or all sections", async () => {
    openTabs(
      [epicTab("t1"), epicTab("f1"), epicTab("t2"), epicTab("f2")],
      [mine("t1"), mineFactory("f1"), mine("t2"), mineFactory("f2")],
      "t1",
    );
    await renderList();

    // Both open -> both collapsible with a vertical split resize handle between them.
    expect(sectionKeys()).toEqual(["factories", "tasks"]);
    expect(screen.getAllByTestId("split-resize-handle")).toHaveLength(1);
    expect(toggleOf("Factories").getAttribute("aria-expanded")).toBe("true");
    expect(toggleOf("Tasks").getAttribute("aria-expanded")).toBe("true");

    // Collapsing Tasks hides its rows while keeping Factories collapsible too.
    fireEvent.click(toggleOf("Tasks"));
    expect(rowsOf("tasks")).toEqual([]);
    expect(rowsOf("factories").map(([, id]) => id)).toEqual([
      "tab-epic-f1",
      "tab-epic-f2",
    ]);
    expect(toggleOf("Factories").getAttribute("aria-expanded")).toBe("true");
    expect(toggleOf("Tasks").getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryAllByTestId("split-resize-handle")).toHaveLength(0);

    // Collapsing Factories too collapses all sections cleanly to their headers.
    fireEvent.click(toggleOf("Factories"));
    expect(rowsOf("factories")).toEqual([]);
    expect(rowsOf("tasks")).toEqual([]);
    expect(toggleOf("Factories").getAttribute("aria-expanded")).toBe("false");
    expect(toggleOf("Tasks").getAttribute("aria-expanded")).toBe("false");
  });

  it("keeps factories and tasks in their own lanes", async () => {
    openTabs(
      [epicTab("t1"), epicTab("f1"), epicTab("t2"), epicTab("f2")],
      [mine("t1"), mineFactory("f1"), mine("t2"), mineFactory("f2")],
      "t1",
    );
    await renderList();

    expect(rowsOf("tasks")).toEqual([
      ["tasks", "tab-epic-t1"],
      ["tasks", "tab-epic-t2"],
    ]);
    expect(rowsOf("factories")).toEqual([
      ["factories", "tab-epic-f1"],
      ["factories", "tab-epic-f2"],
    ]);
    const lanes = document.querySelectorAll("[data-strip-section]");
    expect(Array.from(lanes).map((lane) => lane.className)).toEqual([
      TASK_LIST_SECTION_ROWS_CLASS,
      TASK_LIST_SECTION_ROWS_CLASS,
    ]);
  });
});

describe("grouped by environment", () => {
  beforeEach(() => {
    groupBy("environment");
  });

  it("draws a heading for each environment holding a row, in directory order, with Shared last", async () => {
    openTabs(
      [epicTab("s"), epicTab("t1"), epicTab("a")],
      [sharedWithMe("s"), inTeam("t1"), mine("a")],
      "a",
    );
    await renderList();

    expect(sectionKeys()).toEqual(["personal", TEAM.environmentId, "shared"]);
    expect(toggleOf("Shared").textContent).toContain("1");
    // Only the list's own plus starts a task: no heading carries one.
    expect(screen.getAllByRole("button", { name: /^New / })).toHaveLength(1);
  });

  it("draws no heading for a team or a computer holding no row", async () => {
    openTabs([epicTab("a"), epicTab("s")], [mine("a"), sharedWithMe("s")], "a");
    await renderList();

    expect(sectionKeys()).toEqual(["personal", "shared"]);
    expect(screen.queryByRole("button", { name: /^acme/ })).toBeNull();
  });
});

describe("grouped by ownership", () => {
  it("draws Mine, then By others", async () => {
    groupBy("ownership");
    openTabs(
      [epicTab("s"), epicTab("t1"), epicTab("a")],
      [sharedWithMe("s"), inTeam("t1"), mine("a")],
      "a",
    );
    await renderList();

    expect(sectionKeys()).toEqual(["mine", "others"]);
    expect(rowsOf("mine").map(([, id]) => id)).toEqual([
      "tab-epic-t1",
      "tab-epic-a",
    ]);
    expect(rowsOf("others").map(([, id]) => id)).toEqual(["tab-epic-s"]);
  });
});

describe("the order the tab shortcuts follow", () => {
  // Strip order is m1, t1, s1, m2, f1: each grouping draws it differently.
  it.each([
    { grouping: "kind", drawn: ["f1", "m1", "t1", "s1", "m2"] },
    { grouping: "environment", drawn: ["m1", "m2", "f1", "t1", "s1"] },
    { grouping: "ownership", drawn: ["m1", "t1", "m2", "f1", "s1"] },
  ] as const)(
    "numbers the Alt-digit and next-tab order by what is drawn when grouped by $grouping",
    async ({ grouping, drawn }) => {
      groupBy(grouping);
      openTabs(
        [
          epicTab("m1"),
          epicTab("t1"),
          epicTab("s1"),
          epicTab("m2"),
          epicTab("f1"),
        ],
        [
          mine("m1"),
          inTeam("t1"),
          sharedWithMe("s1"),
          mine("m2"),
          mineFactory("f1"),
        ],
        "m1",
      );
      await renderList();

      expect(useTabVisualOrderStore.getState().keys).toEqual(
        drawn.map((id) => tabRefKey({ kind: "epic", id })),
      );
    },
  );
});

describe("the new-task draft", () => {
  it.each([
    { grouping: "kind", keys: ["tasks"] },
    { grouping: "environment", keys: ["personal", "shared", "draft"] },
    { grouping: "ownership", keys: ["mine", "others"] },
  ] as const)(
    "is drawn in its place when grouped by $grouping",
    async ({ grouping, keys }) => {
      groupBy(grouping);
      openTabs(
        [epicTab("a"), draftTab("d"), epicTab("s")],
        [mine("a"), sharedWithMe("s")],
        "a",
      );
      await renderList();

      expect(sectionKeys()).toEqual(keys);
      expect(
        document.querySelector("[data-testid='tab-draft-d']"),
      ).not.toBeNull();
      // A run under no heading has no fold to put the draft away with.
      expect(document.querySelector("[data-section-fold='draft']")).toBeNull();
    },
  );

  it("is drawn after the headings, apart from them, under environment grouping", async () => {
    groupBy("environment");
    openTabs(
      [draftTab("d"), epicTab("a"), epicTab("s")],
      [mine("a"), sharedWithMe("s")],
      "d",
    );
    await renderList();

    expect(rowsOf("draft").map(([, id]) => id)).toEqual(["tab-draft-d"]);
    expect(rowsOf("personal").map(([, id]) => id)).toEqual(["tab-epic-a"]);
  });

  it("is Mine under ownership, in the strip's order", async () => {
    groupBy("ownership");
    openTabs(
      [epicTab("s"), draftTab("d"), epicTab("a")],
      [sharedWithMe("s"), mine("a")],
      "d",
    );
    await renderList();

    expect(rowsOf("mine").map(([, id]) => id)).toEqual([
      "tab-draft-d",
      "tab-epic-a",
    ]);
  });
});

describe("a split pair of a draft and a task", () => {
  it("counts as the task and sits under the task's heading, not in the draft's run, with Environment offered beside a Personal task", async () => {
    groupBy("environment");
    const pair = splitOf(draftTab("d"), epicTab("t1"));
    openItems(
      [pair, { kind: "tab", id: "item-a", tab: epicTab("a") }],
      [inTeam("t1"), mine("a")],
      "item-a",
    );
    await renderList();

    expect(sectionKeys()).toEqual(["personal", TEAM.environmentId]);
    expect(screen.getByTestId("task-list-count").textContent).toBe("2");
    expect(
      within(screen.getByRole("button", { name: "acme, 1" })).getByText("1"),
    ).toBeTruthy();
  });
});

describe("a heading's count", () => {
  it.each([
    { grouping: "environment", heading: "Personal" },
    { grouping: "ownership", heading: "Mine" },
  ] as const)(
    "leaves the draft out, as the Tasks line does, when grouped by $grouping",
    async ({ grouping, heading }) => {
      groupBy(grouping);
      openTabs(
        [epicTab("a"), draftTab("d"), epicTab("s")],
        [mine("a"), sharedWithMe("s")],
        "d",
      );
      await renderList();

      expect(
        screen.getByRole("button", { name: `${heading}, 1` }),
      ).toBeTruthy();
      expect(screen.getByTestId("task-list-count").textContent).toBe("2");
    },
  );
});

describe("folding a heading", () => {
  const FOLDABLE = [
    {
      grouping: "environment",
      first: { key: "personal", name: "Personal" },
      second: { key: "shared", name: "Shared" },
    },
    {
      grouping: "ownership",
      first: { key: "mine", name: "Mine" },
      second: { key: "others", name: "By others" },
    },
  ] as const;

  it.each(FOLDABLE)(
    "remembers it by section key, collapses the panel completely while keeping its count, and keeps the remaining open panel collapsible when grouped by $grouping",
    async ({ grouping, first, second }) => {
      groupBy(grouping);
      openTabs(
        [epicTab("a"), epicTab("b"), epicTab("c"), epicTab("s")],
        [mine("a"), mine("b"), mine("c"), sharedWithMe("s")],
        "b",
      );
      await renderList();

      fireEvent.click(toggleOf(first.name));

      expect(useSideTabStripStore.getState().foldedSectionKeys).toEqual([
        first.key,
      ]);
      expect(toggleOf(first.name).getAttribute("aria-expanded")).toBe("false");
      expect(within(toggleOf(first.name)).getByText("3")).toBeTruthy();
      expect(rowsOf(first.key)).toEqual([]);
      expect(toggleOf(second.name).getAttribute("aria-expanded")).toBe("true");
      expect(useTabVisualOrderStore.getState().keys).toEqual(
        ["s"].map((id) => tabRefKey({ kind: "epic", id })),
      );
    },
  );

  it.each(FOLDABLE)(
    "folds each heading on its own, and draws a folded heading as its header alone, when grouped by $grouping",
    async ({ grouping, first, second }) => {
      groupBy(grouping);
      openTabs(
        [epicTab("a"), epicTab("s")],
        [mine("a"), sharedWithMe("s")],
        "a",
      );
      await renderList();

      fireEvent.click(toggleOf(second.name));

      expect(useSideTabStripStore.getState().foldedSectionKeys).toEqual([
        second.key,
      ]);
      expect(rowsOf(first.key).map(([, id]) => id)).toEqual(["tab-epic-a"]);
      expect(rowsOf(second.key)).toEqual([]);
    },
  );

  it("opens a folded heading again when it is pressed again", async () => {
    groupBy("environment");
    openTabs(
      [epicTab("a"), epicTab("b"), epicTab("s")],
      [mine("a"), mine("b"), sharedWithMe("s")],
      "a",
    );
    useSideTabStripStore.setState({ foldedSectionKeys: ["personal"] });
    await renderList();
    expect(rowsOf("personal")).toEqual([]);

    fireEvent.click(toggleOf("Personal"));

    expect(useSideTabStripStore.getState().foldedSectionKeys).toEqual([]);
    expect(rowsOf("personal").map(([, id]) => id)).toEqual([
      "tab-epic-a",
      "tab-epic-b",
    ]);
  });
});

describe("what the list no longer draws", () => {
  it("has no Factories or Tasks heading, no empty card, no explainer and no category fold", async () => {
    openTabs([epicTab("a")], [mine("a")], "a");
    await renderList();

    expect(screen.queryByText("Factories")).toBeNull();
    expect(screen.queryByText("No factories yet.")).toBeNull();
    expect(screen.queryByText("No tasks open.")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "What is a factory?" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: /^(Show|Hide) (tasks|factories)$/ }),
    ).toBeNull();
  });
});

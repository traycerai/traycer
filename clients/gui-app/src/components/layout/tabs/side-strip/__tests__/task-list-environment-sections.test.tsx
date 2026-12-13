import { StrictMode, type ReactNode } from "react";
import {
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
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { useMobileNavStore } from "@/stores/layout/mobile-nav-store";
import { useSideTabStripStore } from "@/stores/layout/side-tab-strip-store";
import { tabRefKey } from "@/stores/tabs/layout";
import { useTabVisualOrderStore } from "@/stores/tabs/tab-visual-order-store";
import { TaskList } from "../task-list";
import { TaskListInDrawerContext } from "../task-list-in-drawer";
import { TASK_LIST_SECTION_ROWS_CLASS } from "../side-strip-tokens";
import { taskListEnvironments } from "../task-list-grouping";

import {
  ALL,
  HOST_A,
  OTHER,
  PERSONAL,
  TEAM,
  VIEWER,
  computerEntry,
  controller,
  draftTab,
  epicTab,
  inTeam,
  mine,
  mineFactory,
  openTabs,
  openMenu,
  resetWorld,
  rowsOf,
  sectionKeys,
  sectionOf,
  sharedWithMe,
  toggleOf,
  world,
} from "./task-list-sections-world";

const queryClient = new QueryClient();

vi.mock("@/hooks/epics/use-cloud-epic-tasks-query", () => ({
  useCloudEpicTasksQuery: () => ({
    tasks: world.tasks,
    currentUserId: "user-1",
    hostId: null,
  }),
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
vi.mock("@/hooks/host/use-host-lease", () => ({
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

function Mount(props: { readonly inDrawer: boolean }): ReactNode {
  return (
    <TestRouterProvider>
      <QueryClientProvider client={queryClient}>
        <NotificationFeedModeContext.Provider value="cloud">
          <TaskListInDrawerContext.Provider value={props.inDrawer}>
            <StrictMode>
              <NewTaskActionHost />
              <TaskList controller={controller()} edge="left" />
            </StrictMode>
          </TaskListInDrawerContext.Provider>
        </NotificationFeedModeContext.Provider>
      </QueryClientProvider>
    </TestRouterProvider>
  );
}

/** Draws the list; the function it returns draws it again, as a store change would. */
async function renderList(): Promise<() => void> {
  const view = render(<Mount inDrawer={false} />);
  await screen.findByRole("tablist", { name: "Open tabs" });
  return () => {
    view.rerender(<Mount inDrawer={false} />);
  };
}

async function renderListInDrawer(): Promise<void> {
  render(<Mount inDrawer />);
  await screen.findByRole("tablist", { name: "Open tabs" });
}

beforeEach(() => {
  resetWorld();
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  useTabVisualOrderStore.setState({ keys: null });
});

describe("the task list's environment sections", () => {
  it("draws Personal alone as its rows only, with no heading, count or +, when it is the only environment", async () => {
    world.environments = taskListEnvironments([PERSONAL], []);
    openTabs([epicTab("a"), epicTab("b")], [mine("a"), mine("b")], "a");
    await renderList();

    expect(sectionKeys()).toEqual(["personal"]);
    expect(
      screen.queryByRole("button", { name: /^Personal, \d+ open$/ }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "New in Personal" }),
    ).toBeNull();
    expect(rowsOf("personal").map(([, id]) => id)).toEqual([
      "tab-epic-a",
      "tab-epic-b",
    ]);
  });

  it("draws a team's section in directory order with a count of 0 and its +, though nothing of the team is open", async () => {
    openTabs([epicTab("a")], [mine("a")], "a");
    await renderList();

    expect(sectionKeys()).toEqual(["personal", TEAM.environmentId]);
    const team = sectionOf(TEAM.environmentId);
    expect(
      within(team).getByRole("button", { name: "acme, 0 open" }),
    ).toBeTruthy();
    expect(
      within(team).getByRole("button", { name: "New in acme" }),
    ).toBeTruthy();
    expect(team.querySelector("[data-strip-lane]")).toBeNull();
  });

  it("draws a computer's group, ticked, with a plain button that starts a task on that computer and offers no factory", async () => {
    world.environments = ALL;
    openTabs([epicTab("a")], [mine("a")], "a");
    await renderList();

    const group = sectionOf(`local:${HOST_A}`);
    expect(
      within(group).getByRole("button", { name: "Ada's Mac, 0 open" }),
    ).toBeTruthy();
    expect(
      within(group).queryByRole("button", { name: /^New in / }),
    ).toBeNull();

    fireEvent.click(
      within(group).getByRole("button", { name: "New task in Ada's Mac" }),
    );

    const draft = useLandingDraftStore.getState().drafts.at(-1);
    expect(draft?.intro).toMatchObject({
      kind: "task",
      environment: { id: `local:${HOST_A}`, bucket: "local", hostId: HOST_A },
    });
  });

  it("puts Shared with me last, with no +, and only while it holds a row", async () => {
    openTabs([epicTab("a"), epicTab("s")], [mine("a"), sharedWithMe("s")], "a");
    await renderList();

    expect(sectionKeys()).toEqual(["personal", TEAM.environmentId, "shared"]);
    const shared = sectionOf("shared");
    expect(
      within(shared).getByRole("button", {
        name: "Shared with me, 1 open",
      }),
    ).toBeTruthy();
    expect(within(shared).queryByRole("button", { name: /^New / })).toBeNull();

    cleanup();
    openTabs([epicTab("a")], [mine("a")], "a");
    await renderList();
    expect(sectionKeys()).not.toContain("shared");
  });

  it("draws only the ticked environment, plus an unticked one holding just the open task", async () => {
    openTabs(
      [epicTab("a"), epicTab("t1"), epicTab("t2")],
      [mine("a"), inTeam("t1"), inTeam("t2")],
      "t1",
    );
    useSideTabStripStore.setState({
      excludedEnvironmentIds: [TEAM.environmentId],
    });
    await renderList();

    expect(sectionKeys()).toEqual(["personal", TEAM.environmentId]);
    expect(rowsOf(TEAM.environmentId).map(([, id]) => id)).toEqual([
      "tab-epic-t1",
    ]);
  });

  it("draws an unticked environment's section nowhere while its task is not open", async () => {
    openTabs([epicTab("a"), epicTab("t1")], [mine("a"), inTeam("t1")], "a");
    useSideTabStripStore.setState({
      excludedEnvironmentIds: [TEAM.environmentId],
    });
    await renderList();

    expect(sectionKeys()).toEqual(["personal"]);
  });

  it("lists factories before tasks in a section, each kind in strip order and in a lane of its own", async () => {
    openTabs(
      [epicTab("t1"), epicTab("f1"), epicTab("t2"), epicTab("f2")],
      [mine("t1"), mineFactory("f1"), mine("t2"), mineFactory("f2")],
      "t1",
    );
    await renderList();

    expect(rowsOf("personal")).toEqual([
      ["personal:factory", "tab-epic-f1"],
      ["personal:factory", "tab-epic-f2"],
      ["personal:task", "tab-epic-t1"],
      ["personal:task", "tab-epic-t2"],
    ]);
    const lanes = sectionOf("personal").querySelectorAll(
      "[data-strip-section]",
    );
    expect(Array.from(lanes).map((lane) => lane.className)).toEqual([
      TASK_LIST_SECTION_ROWS_CLASS,
      TASK_LIST_SECTION_ROWS_CLASS,
    ]);
  });

  it("numbers the Alt-digit order and the next-tab order by what is drawn: section by section, factories then tasks", async () => {
    openTabs(
      [epicTab("t1"), epicTab("c1"), epicTab("f1"), epicTab("t2")],
      [mine("t1"), inTeam("c1"), mineFactory("f1"), mine("t2")],
      "t1",
    );
    await renderList();

    expect(useTabVisualOrderStore.getState().keys).toEqual(
      ["f1", "t1", "t2", "c1"].map((id) => tabRefKey({ kind: "epic", id })),
    );
  });
});

describe("a computer group's +", () => {
  const PLUS = { name: "New task in Ada's Mac" };

  beforeEach(() => {
    world.environments = ALL;
    openTabs([epicTab("a")], [mine("a")], "a");
  });

  function group(): HTMLElement {
    return sectionOf(`local:${HOST_A}`);
  }

  it("is offered on the person's own computer", async () => {
    await renderList();

    expect(within(group()).getByRole("button", PLUS)).toBeTruthy();
  });

  it.each([
    { name: "a team's", owner: { kind: "team", id: "t1", name: "Acme" } },
    { name: "another person's", owner: { kind: "user", id: OTHER } },
  ] as const)(
    "is not offered on $name computer, though its group is drawn",
    async ({ owner }) => {
      world.entries = new Map([[HOST_A, computerEntry(owner)]]);
      await renderList();

      expect(
        within(group()).getByRole("button", { name: /^Ada's Mac, \d+ open$/ }),
      ).toBeTruthy();
      expect(within(group()).queryByRole("button", PLUS)).toBeNull();
    },
  );

  it("is not offered while nobody knows whose computer it is, and appears once the account answers that it is the person's", async () => {
    world.entries = new Map([[HOST_A, computerEntry(null)]]);
    const draw = await renderList();
    expect(within(group()).queryByRole("button", PLUS)).toBeNull();

    world.ownership = new Map([[HOST_A, { kind: "user", id: VIEWER }]]);
    draw();

    expect(within(group()).getByRole("button", PLUS)).toBeTruthy();
  });

  it("stays away when the account answers that the computer is a team's", async () => {
    world.entries = new Map([[HOST_A, computerEntry(null)]]);
    const draw = await renderList();

    world.ownership = new Map([
      [HOST_A, { kind: "team", id: "t1", name: "Acme" }],
    ]);
    draw();

    expect(within(group()).queryByRole("button", PLUS)).toBeNull();
  });

  it("appears once the host directory names the person as the owner", async () => {
    world.entries = new Map([[HOST_A, computerEntry(null)]]);
    const draw = await renderList();
    expect(within(group()).queryByRole("button", PLUS)).toBeNull();

    world.entries = new Map([
      [HOST_A, computerEntry({ kind: "user", id: VIEWER })],
    ]);
    draw();

    expect(within(group()).getByRole("button", PLUS)).toBeTruthy();
  });
});

describe("folding a section", () => {
  it("remembers it by section key and draws only the open task's row, which the header's count still includes", async () => {
    openTabs(
      [epicTab("a"), epicTab("b"), epicTab("c")],
      [mine("a"), mine("b"), mine("c")],
      "b",
    );
    await renderList();

    fireEvent.click(toggleOf("Personal"));

    expect(useSideTabStripStore.getState().foldedSectionKeys).toEqual([
      "personal",
    ]);
    expect(toggleOf("Personal").getAttribute("aria-expanded")).toBe("false");
    expect(within(toggleOf("Personal")).getByText("3")).toBeTruthy();
    expect(rowsOf("personal").map(([, id]) => id)).toEqual(["tab-epic-b"]);
    expect(useTabVisualOrderStore.getState().keys).toEqual([
      tabRefKey({ kind: "epic", id: "b" }),
    ]);
  });

  it("folds each section on its own, and draws a folded section holding no open task as its header alone", async () => {
    openTabs([epicTab("a"), epicTab("t1")], [mine("a"), inTeam("t1")], "a");
    await renderList();

    fireEvent.click(toggleOf("acme"));

    expect(useSideTabStripStore.getState().foldedSectionKeys).toEqual([
      TEAM.environmentId,
    ]);
    expect(rowsOf("personal").map(([, id]) => id)).toEqual(["tab-epic-a"]);
    expect(rowsOf(TEAM.environmentId)).toEqual([]);
  });

  it("opens a folded section again when its header is pressed again", async () => {
    openTabs([epicTab("a"), epicTab("b")], [mine("a"), mine("b")], "a");
    useSideTabStripStore.setState({ foldedSectionKeys: ["personal"] });
    await renderList();
    expect(rowsOf("personal").map(([, id]) => id)).toEqual(["tab-epic-a"]);

    fireEvent.click(toggleOf("Personal"));

    expect(useSideTabStripStore.getState().foldedSectionKeys).toEqual([]);
    expect(rowsOf("personal").map(([, id]) => id)).toEqual([
      "tab-epic-a",
      "tab-epic-b",
    ]);
  });
});

describe("the + of a section", () => {
  it("opens a menu named for the section whose New task starts a task in that environment, and whose New factory starts a factory there", async () => {
    openTabs([epicTab("a")], [mine("a")], "a");
    await renderList();

    openMenu(screen.getByRole("button", { name: "New in acme" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "New task" }));
    expect(useLandingDraftStore.getState().drafts.at(-1)?.intro).toMatchObject({
      kind: "task",
      environment: { id: TEAM.environmentId, bucket: "team" },
    });
  });

  it("starts a factory in the section's environment from New factory", async () => {
    openTabs([epicTab("a")], [mine("a")], "a");
    await renderList();

    openMenu(screen.getByRole("button", { name: "New in acme" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "New factory" }));

    expect(useLandingDraftStore.getState().drafts.at(-1)?.intro).toMatchObject({
      kind: "factory",
      environment: { id: TEAM.environmentId, bucket: "team" },
    });
  });

  it("unfolds the section it starts something in", async () => {
    openTabs([epicTab("a")], [mine("a")], "a");
    useSideTabStripStore.setState({
      foldedSectionKeys: [TEAM.environmentId, "personal"],
    });
    await renderList();

    openMenu(screen.getByRole("button", { name: "New in acme" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "New task" }));

    expect(useSideTabStripStore.getState().foldedSectionKeys).toEqual([
      "personal",
    ]);
  });

  it("moves the empty new-task draft's row into the section asked", async () => {
    const draftId = useLandingDraftStore
      .getState()
      .createDraftWithId("draft-1", null);
    useLandingDraftStore.getState().setDraftIntro(draftId, {
      kind: "task",
      environment: {
        id: "personal",
        bucket: "personal",
        ownerId: null,
        hostId: null,
      },
      badgeColor: null,
      openedAt: 1,
      accountId: VIEWER,
      hostId: null,
    });
    openTabs([draftTab(draftId)], [], draftId);
    await renderList();
    expect(rowsOf("personal")).toHaveLength(1);

    openMenu(screen.getByRole("button", { name: "New in acme" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "New task" }));

    const intro = () =>
      useLandingDraftStore.getState().drafts.find((d) => d.id === draftId)
        ?.intro;
    expect(intro()?.environment.id).toBe(TEAM.environmentId);
    expect(rowsOf(TEAM.environmentId)).toHaveLength(1);
    expect(rowsOf("personal")).toHaveLength(0);
  });
});

describe("the + of a section in the phone's drawer", () => {
  beforeEach(() => {
    useMobileNavStore.getState().setOpen(true);
    world.environments = ALL;
    openTabs([epicTab("a")], [mine("a")], "a");
  });

  afterEach(() => {
    useMobileNavStore.getState().setOpen(false);
  });

  it("closes the drawer when New task is chosen, and not before", async () => {
    await renderListInDrawer();

    openMenu(screen.getByRole("button", { name: "New in acme" }));
    await screen.findByRole("menuitem", { name: "New task" });
    expect(useMobileNavStore.getState().open).toBe(true);

    fireEvent.click(screen.getByRole("menuitem", { name: "New task" }));

    expect(useMobileNavStore.getState().open).toBe(false);
  });

  it("closes the drawer when New factory is chosen", async () => {
    await renderListInDrawer();

    openMenu(screen.getByRole("button", { name: "New in acme" }));
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "New factory" }),
    );

    expect(useMobileNavStore.getState().open).toBe(false);
  });

  it("closes the drawer from a computer's group's + button", async () => {
    await renderListInDrawer();

    fireEvent.click(
      screen.getByRole("button", { name: "New task in Ada's Mac" }),
    );

    expect(useMobileNavStore.getState().open).toBe(false);
  });

  it("closes it also when the draft opened is the one already shown", async () => {
    await renderListInDrawer();
    openMenu(screen.getByRole("button", { name: "New in Personal" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "New task" }));
    useMobileNavStore.getState().setOpen(true);

    openMenu(screen.getByRole("button", { name: "New in Personal" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "New task" }));

    expect(useLandingDraftStore.getState().drafts).toHaveLength(1);
    expect(useMobileNavStore.getState().open).toBe(false);
  });

  it("does not touch the drawer outside it", async () => {
    await renderList();

    openMenu(screen.getByRole("button", { name: "New in acme" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "New task" }));
    fireEvent.click(
      screen.getByRole("button", { name: "New task in Ada's Mac" }),
    );

    expect(useMobileNavStore.getState().open).toBe(true);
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

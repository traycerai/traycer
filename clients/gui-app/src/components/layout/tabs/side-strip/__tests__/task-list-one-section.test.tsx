/**
 * With one section the task list draws no heading, and the section's "+" is in
 * the environment switcher's row: the real top block beside the real list.
 */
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
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { NotificationFeedModeContext } from "@/lib/notifications/notification-feed-mode-context";
import { NewTaskActionHost } from "@/components/task-bots/new-conversation-actions-host";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { useSideTabStripStore } from "@/stores/layout/side-tab-strip-store";
import { useTabVisualOrderStore } from "@/stores/tabs/tab-visual-order-store";
import { SideStripTopBlock } from "../side-strip-top-block";
import { TaskList } from "../task-list";
import { useTaskListLoneSectionStore } from "../task-list-lone-section";
import { taskListEnvironments } from "../task-list-grouping";
import {
  ALL,
  HOST_A,
  PERSONAL,
  TEAM,
  controller,
  epicTab,
  inTeam,
  mine,
  openMenu,
  openTabs,
  resetWorld,
  rowsOf,
  sectionKeys,
  sectionOf,
  sharedWithMe,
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
vi.mock("@/lib/tab-navigation", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  navigateToTabIntent: () => {
    if (useLandingDraftStore.getState().drafts.length === 0) {
      useLandingDraftStore.getState().createDraft(null);
    }
  },
}));
// The end group's controls each bring a host or router dependency of their
// own; this suite is about the switcher's row.
vi.mock("@/components/layout/header/header-actions", () => ({
  HeaderNotificationsBell: () => <span data-testid="top-bell" />,
}));
vi.mock("@/components/layout/header/history-button", () => ({
  HistoryButton: () => <span data-testid="top-history" />,
}));
vi.mock("@/components/layout/header/history-nav-buttons", () => ({
  HistoryNavButtons: () => null,
}));

function Mount(): ReactNode {
  return (
    <TestRouterProvider>
      <QueryClientProvider client={queryClient}>
        <NotificationFeedModeContext.Provider value="cloud">
          <StrictMode>
            <NewTaskActionHost />
            <div data-testid="side-tab-strip">
              <SideStripTopBlock
                edge="left"
                variant="expanded"
                ownsTitleBar={false}
                dragClass={undefined}
                homeTabDrawn={false}
                homeIsActive={false}
                onHomeTab={vi.fn()}
                onNewTab={vi.fn()}
                onToggleCollapsed={vi.fn()}
                taskCount={0}
                openTabRows={false}
              />
              <TaskList controller={controller()} edge="left" />
            </div>
          </StrictMode>
        </NotificationFeedModeContext.Provider>
      </QueryClientProvider>
    </TestRouterProvider>
  );
}

async function renderStrip(): Promise<() => void> {
  const view = render(<Mount />);
  await screen.findByRole("tablist", { name: "Open tabs" });
  return () => {
    view.rerender(<Mount />);
  };
}

/** The "+" the switcher's row holds, or `null` while it draws none. */
function rowNew(): HTMLElement | null {
  const slot = screen.queryByTestId("task-list-switcher-row-new");
  return slot === null || slot.childElementCount === 0 ? null : slot;
}

/** The "+" the switcher's row holds, throwing if it draws none. */
function requireRowNew(): HTMLElement {
  const slot = rowNew();
  if (slot === null) throw new Error("expected + in the switcher's row");
  return slot;
}

/** The fold buttons of the headings the list draws: each says how many are open. */
function headingToggles(): readonly HTMLElement[] {
  return screen.queryAllByRole("button", { name: /, \d+ open$/ });
}

beforeEach(() => {
  resetWorld();
  useTaskListLoneSectionStore.setState({ section: null });
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  useTabVisualOrderStore.setState({ keys: null });
});

describe("a list of one section", () => {
  it.each([
    {
      name: "Personal only",
      key: "personal",
      menu: "New in Personal",
      arrange: () => {
        world.environments = taskListEnvironments([PERSONAL], []);
        openTabs([epicTab("a"), epicTab("b")], [mine("a"), mine("b")], "a");
      },
    },
    {
      name: "one team only",
      key: TEAM.environmentId,
      menu: "New in acme",
      arrange: () => {
        useSideTabStripStore.setState({
          excludedEnvironmentIds: ["personal"],
        });
        openTabs([epicTab("t1")], [inTeam("t1")], "t1");
      },
    },
  ])(
    "draws $name with no heading, count or fold, and a menu of New task and New factory in the switcher's row",
    async ({ key, menu, arrange }) => {
      arrange();
      await renderStrip();

      expect(sectionKeys()).toEqual([key]);
      expect(headingToggles()).toEqual([]);
      expect(rowsOf(key).length).toBeGreaterThan(0);
      const slot = requireRowNew();
      const trigger = within(slot).getByRole("button", { name: menu });
      expect(
        within(sectionOf(key)).queryByRole("button", { name: menu }),
      ).toBeNull();
      openMenu(trigger);
      expect(
        await screen.findByRole("menuitem", { name: "New task" }),
      ).toBeTruthy();
      expect(
        screen.getByRole("menuitem", { name: "New factory" }),
      ).toBeTruthy();
    },
  );

  it("draws one ticked computer's group with no heading and a plain New task button in the switcher's row, and no factory", async () => {
    world.environments = ALL;
    useSideTabStripStore.setState({
      excludedEnvironmentIds: ["personal", TEAM.environmentId],
    });
    openTabs([], [], null);
    await renderStrip();

    expect(sectionKeys()).toEqual([`local:${HOST_A}`]);
    expect(headingToggles()).toEqual([]);
    const slot = requireRowNew();
    expect(
      within(slot).getByRole("button", { name: "New task in Ada's Mac" }),
    ).toBeTruthy();
    expect(within(slot).queryByRole("button", { name: /^New in / })).toBeNull();
  });

  // The switcher cannot reach this state (a ticked environment always draws its
  // own section), so the environment list is emptied to draw Shared alone.
  it("draws Shared with me alone, which the switcher cannot reach, with no heading and no + anywhere", async () => {
    world.environments = [];
    openTabs([epicTab("s")], [sharedWithMe("s")], "s");
    await renderStrip();

    expect(sectionKeys()).toEqual(["shared"]);
    expect(headingToggles()).toEqual([]);
    expect(rowsOf("shared")).toHaveLength(1);
    expect(rowNew()).toBeNull();
    expect(screen.queryByRole("button", { name: /^New / })).toBeNull();
  });

  it("puts the + directly after the environment switcher, and the collapse toggle stays last", async () => {
    openTabs([epicTab("a")], [mine("a")], "a");
    world.environments = taskListEnvironments([PERSONAL], []);
    await renderStrip();

    const start = screen.getByTestId("side-strip-list-controls-start");
    const slot = requireRowNew();
    expect(start.contains(slot)).toBe(true);
    expect(slot.previousElementSibling).toBe(start.firstElementChild);
    const row = screen.getByTestId("side-strip-list-controls");
    expect(row.lastElementChild?.querySelector("button")).toBe(
      screen.getByRole("button", { name: /collapse|sidebar|task list/i }),
    );
  });
});

describe("a list of two sections", () => {
  it("draws both headings and no + in the switcher's row", async () => {
    openTabs([epicTab("a")], [mine("a")], "a");
    await renderStrip();

    expect(sectionKeys()).toEqual(["personal", TEAM.environmentId]);
    expect(headingToggles()).toHaveLength(2);
    expect(
      screen.getByRole("button", { name: "Personal, 1 open" }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "acme, 0 open" })).toBeTruthy();
    expect(rowNew()).toBeNull();
    expect(useTaskListLoneSectionStore.getState().section).toBeNull();
  });
});

describe("a folded only-section", () => {
  it("draws its rows, the stored fold stays, and the section folds when a second one is drawn", async () => {
    useSideTabStripStore.setState({
      foldedSectionKeys: ["personal"],
      excludedEnvironmentIds: [TEAM.environmentId],
    });
    openTabs([epicTab("a"), epicTab("b")], [mine("a"), mine("b")], "a");
    await renderStrip();

    expect(sectionKeys()).toEqual(["personal"]);
    expect(rowsOf("personal").map(([, id]) => id)).toEqual([
      "tab-epic-a",
      "tab-epic-b",
    ]);
    expect(useSideTabStripStore.getState().foldedSectionKeys).toEqual([
      "personal",
    ]);

    useSideTabStripStore.setState({ excludedEnvironmentIds: [] });

    await screen.findByRole("button", { name: "acme, 0 open" });
    expect(
      screen
        .getByRole("button", { name: "Personal, 2 open" })
        .getAttribute("aria-expanded"),
    ).toBe("false");
    expect(rowsOf("personal").map(([, id]) => id)).toEqual(["tab-epic-a"]);
    expect(useSideTabStripStore.getState().foldedSectionKeys).toEqual([
      "personal",
    ]);
  });
});

describe("the + in the switcher's row", () => {
  beforeEach(() => {
    useSideTabStripStore.setState({
      excludedEnvironmentIds: ["personal"],
    });
    openTabs([epicTab("t1")], [inTeam("t1")], "t1");
  });

  it("starts a task in the only section's environment", async () => {
    await renderStrip();

    openMenu(
      within(requireRowNew()).getByRole("button", { name: "New in acme" }),
    );
    fireEvent.click(await screen.findByRole("menuitem", { name: "New task" }));

    expect(useLandingDraftStore.getState().drafts.at(-1)?.intro).toMatchObject({
      kind: "task",
      environment: { id: TEAM.environmentId, bucket: "team" },
    });
  });

  it("starts a factory in the only section's environment", async () => {
    await renderStrip();

    openMenu(
      within(requireRowNew()).getByRole("button", { name: "New in acme" }),
    );
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "New factory" }),
    );

    expect(useLandingDraftStore.getState().drafts.at(-1)?.intro).toMatchObject({
      kind: "factory",
      environment: { id: TEAM.environmentId, bucket: "team" },
    });
  });

  it("starts a task on the computer from a computer group's button", async () => {
    world.environments = ALL;
    useSideTabStripStore.setState({
      excludedEnvironmentIds: ["personal", TEAM.environmentId],
    });
    openTabs([], [], null);
    await renderStrip();

    fireEvent.click(
      within(requireRowNew()).getByRole("button", {
        name: "New task in Ada's Mac",
      }),
    );

    expect(useLandingDraftStore.getState().drafts.at(-1)?.intro).toMatchObject({
      kind: "task",
      environment: { id: `local:${HOST_A}`, bucket: "local", hostId: HOST_A },
    });
  });
});

describe("rows as a second section comes and goes", () => {
  it("keeps the first section's section and the lone-section store in step", async () => {
    useSideTabStripStore.setState({
      excludedEnvironmentIds: [TEAM.environmentId],
    });
    openTabs([epicTab("a")], [mine("a")], "a");
    const { unmount } = render(<Mount />);
    await screen.findByRole("tablist", { name: "Open tabs" });
    expect(useTaskListLoneSectionStore.getState().section?.key).toBe(
      "personal",
    );

    useSideTabStripStore.setState({ excludedEnvironmentIds: [] });
    await screen.findByRole("button", { name: "acme, 0 open" });
    expect(useTaskListLoneSectionStore.getState().section).toBeNull();

    useSideTabStripStore.setState({
      excludedEnvironmentIds: [TEAM.environmentId],
    });
    await waitForLone("personal");

    unmount();
    expect(useTaskListLoneSectionStore.getState().section).toBeNull();
  });
});

describe("the + menu when another environment becomes the only section", () => {
  it.each([
    { item: "New task", kind: "task" },
    { item: "New factory", kind: "factory" },
  ] as const)(
    "closes an open menu instead of acting on the new environment, and starts $item in the new one only when reopened",
    async ({ item, kind }) => {
      // Personal is excluded, but while the directory only knows Personal the
      // empty-selection fallback shows Personal alone.
      world.environments = taskListEnvironments([PERSONAL], []);
      useSideTabStripStore.setState({
        excludedEnvironmentIds: ["personal"],
      });
      openTabs([], [], null);
      const rerender = await renderStrip();

      expect(sectionKeys()).toEqual(["personal"]);
      openMenu(
        within(requireRowNew()).getByRole("button", {
          name: "New in Personal",
        }),
      );
      expect(
        await screen.findByRole("menuitem", { name: "New task" }),
      ).toBeTruthy();
      expect(
        screen.getByRole("menuitem", { name: "New factory" }),
      ).toBeTruthy();

      // The directory answers with the team, which is now the only ticked one.
      world.environments = taskListEnvironments([PERSONAL, TEAM], []);
      rerender();

      expect(sectionKeys()).toEqual([TEAM.environmentId]);
      expect(screen.queryByRole("menuitem", { name: "New task" })).toBeNull();
      expect(
        screen.queryByRole("menuitem", { name: "New factory" }),
      ).toBeNull();
      expect(useLandingDraftStore.getState().drafts).toEqual([]);

      openMenu(
        within(requireRowNew()).getByRole("button", { name: "New in acme" }),
      );
      fireEvent.click(await screen.findByRole("menuitem", { name: item }));
      expect(
        useLandingDraftStore.getState().drafts.at(-1)?.intro,
      ).toMatchObject({
        kind,
        environment: { id: TEAM.environmentId, bucket: "team" },
      });
    },
  );
});

describe("keyboard focus as sections come and go", () => {
  it("moves focus from the lone + to that section's heading + when a second section appears", async () => {
    useSideTabStripStore.setState({
      excludedEnvironmentIds: [TEAM.environmentId],
    });
    openTabs([epicTab("a")], [mine("a")], "a");
    await renderStrip();

    const lonePlus = within(requireRowNew()).getByRole("button", {
      name: "New in Personal",
    });
    lonePlus.focus();
    expect(document.activeElement).toBe(lonePlus);

    act(() => {
      useSideTabStripStore.setState({ excludedEnvironmentIds: [] });
    });
    await screen.findByRole("button", { name: "acme, 0 open" });

    const headingPlus = within(sectionOf("personal")).getByRole("button", {
      name: "New in Personal",
    });
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(headingPlus);
    });
    expect(document.activeElement).not.toBe(document.body);
  });

  it("moves focus from the retained section's fold to the + beside the switcher when the second section goes", async () => {
    openTabs([epicTab("a")], [mine("a")], "a");
    await renderStrip();

    const fold = screen.getByRole("button", { name: "Personal, 1 open" });
    fold.focus();
    expect(document.activeElement).toBe(fold);

    act(() => {
      useSideTabStripStore.setState({
        excludedEnvironmentIds: [TEAM.environmentId],
      });
    });
    await waitForLone("personal");

    const lonePlus = within(requireRowNew()).getByRole("button", {
      name: "New in Personal",
    });
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(lonePlus);
    });
  });

  it("moves focus from Shared with me's fold to the switcher when it becomes the only section", async () => {
    world.environments = taskListEnvironments([PERSONAL], []);
    openTabs([epicTab("a"), epicTab("s")], [mine("a"), sharedWithMe("s")], "s");
    const rerender = await renderStrip();

    const sharedFold = screen.getByRole("button", {
      name: "Shared with me, 1 open",
    });
    sharedFold.focus();
    expect(document.activeElement).toBe(sharedFold);

    world.environments = [];
    openTabs([epicTab("s")], [sharedWithMe("s")], "s");
    rerender();
    await waitForLone("shared");

    const switcher = screen.getByTestId("task-list-environment-switcher");
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(switcher);
    });
  });

  it("moves focus from a newly hidden inactive row to its section's fold button when a stored fold applies again", async () => {
    useSideTabStripStore.setState({
      foldedSectionKeys: ["personal"],
      excludedEnvironmentIds: [TEAM.environmentId],
    });
    openTabs([epicTab("a"), epicTab("b")], [mine("a"), mine("b")], "a");
    await renderStrip();

    const inactiveRow = within(sectionOf("personal")).getByTestId("tab-epic-b");
    inactiveRow.focus();
    expect(document.activeElement).toBe(inactiveRow);

    act(() => {
      useSideTabStripStore.setState({ excludedEnvironmentIds: [] });
    });
    await screen.findByRole("button", { name: "acme, 0 open" });
    expect(rowsOf("personal").map(([, id]) => id)).toEqual(["tab-epic-a"]);

    const fold = screen.getByRole("button", { name: "Personal, 2 open" });
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(fold);
    });
  });

  it("leaves focus in the environment switcher's open menu when sections change", async () => {
    useSideTabStripStore.setState({
      excludedEnvironmentIds: [TEAM.environmentId],
    });
    openTabs([epicTab("a")], [mine("a")], "a");
    await renderStrip();

    const switcher = screen.getByTestId("task-list-environment-switcher");
    openMenu(switcher);
    const teamItem = await screen.findByRole("menuitemcheckbox", {
      name: /acme/,
    });
    teamItem.focus();
    expect(document.activeElement).toBe(teamItem);

    act(() => {
      useSideTabStripStore.setState({ excludedEnvironmentIds: [] });
    });
    await screen.findByRole("button", { name: "acme, 0 open", hidden: true });
    await act(async () => {
      await Promise.resolve();
    });
    expect(document.activeElement).toBe(teamItem);

    act(() => {
      useSideTabStripStore.setState({
        excludedEnvironmentIds: [TEAM.environmentId],
      });
    });
    await waitForLone("personal");
    await act(async () => {
      await Promise.resolve();
    });
    expect(document.activeElement).toBe(teamItem);
  });
});

describe("a lone computer's group connection warning", () => {
  it("shows Connecting while pending, Unavailable while down, and nothing once connected, with no heading", async () => {
    const fixture = mountTestSelectionAuthority({
      hosts: [
        {
          hostId: HOST_A,
          kind: "remote",
          teamOwned: false,
          route: "relay",
        },
      ],
      pool: "disabled",
    });
    world.environments = ALL;
    useSideTabStripStore.setState({
      excludedEnvironmentIds: ["personal", TEAM.environmentId],
    });
    openTabs([], [], null);
    await renderStrip();

    expect(sectionKeys()).toEqual([`local:${HOST_A}`]);
    expect(headingToggles()).toEqual([]);
    expect(
      within(sectionOf(`local:${HOST_A}`)).getByTestId(
        "task-list-section-host-word",
      ).textContent,
    ).toBe("Connecting");

    act(() => {
      fixture.goCold(HOST_A);
    });
    expect(headingToggles()).toEqual([]);
    expect(
      within(sectionOf(`local:${HOST_A}`)).getByTestId(
        "task-list-section-host-word",
      ).textContent,
    ).toBe("Unavailable");

    act(() => {
      fixture.connectComputer(HOST_A);
    });
    expect(headingToggles()).toEqual([]);
    expect(screen.queryByTestId("task-list-section-host-word")).toBeNull();
  });
});

async function waitForLone(key: string): Promise<void> {
  await vi.waitFor(() => {
    expect(useTaskListLoneSectionStore.getState().section?.key).toBe(key);
  });
}

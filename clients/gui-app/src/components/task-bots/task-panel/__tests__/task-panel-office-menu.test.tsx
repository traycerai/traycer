/**
 * The task's "..." menu keeps its task actions and the actions a person
 * pins in it stand as buttons beside the title. The real menu over a real
 * open-epic store; only the tile opener is a spy.
 */
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TooltipProvider } from "@/components/ui/tooltip";
import { recordNegotiatedHostMethods } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { setTaskTitleAction } from "@/lib/layout/arrangement-gestures";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import { TaskPanelMoreMenu } from "../task-panel";
import { TaskChatsWindowMount } from "@/components/chat-role-change/task-chats-window";
import { TabSurfaceActivityProvider } from "@/components/layout/tab-surface-activity";

const tileNavigation = vi.hoisted(() => ({ openTile: vi.fn() }));
const taskChatsEntry = vi.hoisted(() => ({ enabled: false }));
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => tileNavigation,
}));
vi.mock(
  "@/components/chat-role-change/task-chats-window",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/components/chat-role-change/task-chats-window")
      >();
    const { DropdownMenuItem } = await import("@/components/ui/dropdown-menu");
    return {
      ...actual,
      TaskChatsMenuItem: (props: { readonly onSelect: () => void }) =>
        taskChatsEntry.enabled ? (
          <DropdownMenuItem onSelect={props.onSelect}>
            Bots, threads and workers
          </DropdownMenuItem>
        ) : null,
    };
  },
);
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock(
  "@/components/epic-canvas/panels/epic-connection-pill",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/epic-canvas/panels/epic-connection-pill")
    >()),
    // The reading of the connection, calm: the menu is drawn from it.
    EpicConnectionStatusReader: (props: {
      readonly children: (status: {
        readonly text: string;
        readonly sentences: ReadonlyArray<string>;
        readonly severity: "steady";
        readonly announcement: null;
      }) => ReactNode;
    }) =>
      props.children({
        text: "Connected",
        sentences: [],
        severity: "steady",
        announcement: null,
      }),
  }),
);
vi.mock("@/lib/host/use-worktree-delete-stream-transport", () => ({
  useWorktreeDeleteStreamTransportFactory: () => () => () => null,
}));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => () => Promise.resolve(),
  useRouterState: (options: {
    readonly select: (state: {
      readonly location: { readonly pathname: string };
    }) => unknown;
  }) => options.select({ location: { pathname: "/epics" } }),
}));

const EPIC_ID = "epic-office-menu";
const TAB_ID = "tab-office-menu";

/** A host with task metrics offers Dashboard; one without offers Usage. */
type HostKind = "with-dashboard" | "with-usage";

const HOST_METHODS: Record<HostKind, ReadonlyArray<string>> = {
  "with-dashboard": ["host.usage.summary", "host.factory.metrics"],
  "with-usage": ["host.usage.summary"],
};

function mountMenu(
  snapshotLoaded: boolean,
  host: HostKind,
  titleRow: boolean,
): void {
  warmEpic(EPIC_ID, []);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  handleHostIds.set(handle, "host-test");
  recordNegotiatedHostMethods("host-test", HOST_METHODS[host]);
  act(() => {
    handle.store.setState({ snapshotLoaded });
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TooltipProvider>
        <EpicSessionContext value={handle}>
          <TabSurfaceActivityProvider
            activity={{ visible: true, focused: true }}
          >
            <TaskPanelMoreMenu
              epicId={EPIC_ID}
              tabId={TAB_ID}
              titleRow={titleRow}
            />
            <TaskChatsWindowMount epicId={EPIC_ID} tabId={TAB_ID} />
          </TabSurfaceActivityProvider>
        </EpicSessionContext>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

function menuLabels(): string[] {
  return screen.getAllByRole("menuitem").map((item) => item.textContent.trim());
}

function resizeTo(width: number): void {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    value: width,
  });
  window.dispatchEvent(new Event("resize"));
}

beforeEach(() => {
  tileNavigation.openTile.mockClear();
  taskChatsEntry.enabled = false;
  useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
});

afterEach(() => {
  cleanup();
  coolAllEpics();
});

describe.each([
  { name: "at a desktop width", width: 1280 },
  { name: "at a phone width", width: 390 },
])("the task's More menu $name", ({ width }) => {
  beforeEach(() => {
    resizeTo(width);
  });

  it("keeps Workers and Office in the Bots header and leaves the chat window between Usage and cleanup", async () => {
    taskChatsEntry.enabled = true;
    mountMenu(true, "with-usage", true);
    await userEvent.setup().click(screen.getByTestId("task-panel-more"));

    const labels = menuLabels();
    const usage = labels.findIndex((label) => label.startsWith("Usage"));
    const chats = labels.indexOf("Bots, threads and workers");
    const sweep = labels.findIndex((label) =>
      label.startsWith("Clean up worktrees"),
    );
    expect(usage).toBeGreaterThanOrEqual(0);
    expect(labels).not.toContain("Workers");
    expect(labels).not.toContain("Office");
    expect(chats).toBe(usage + 1);
    expect(sweep).toBe(chats + 1);
  });

  it("opens the chat window from the menu and returns focus to the ellipsis after Done", async () => {
    taskChatsEntry.enabled = true;
    mountMenu(true, "with-usage", true);
    const user = userEvent.setup();
    const more = screen.getByTestId("task-panel-more");
    await user.click(more);
    await user.click(
      screen.getByRole("menuitem", { name: "Bots, threads and workers" }),
    );

    await screen.findByRole("dialog", { name: "Bots, threads and workers" });
    await user.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Bots, threads and workers" }),
      ).toBeNull(),
    );
    expect(document.activeElement).toBe(more);
  });
});

describe("before the task's snapshot has loaded", () => {
  it("offers neither retired opener while the task's snapshot has not loaded", async () => {
    mountMenu(false, "with-usage", true);
    await userEvent.setup().click(screen.getByTestId("task-panel-more"));

    expect(screen.queryByRole("menuitem", { name: "Workers" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "Office" })).toBeNull();
  });
});

const chosen = () => useLayoutStore.getState().arrangement.taskTitleActions;

/** The buttons beside the title, by name, in the order they are drawn. */
function titleButtons(): ReadonlyArray<string | null> {
  return screen
    .queryAllByTestId(/^task-title-action-/)
    .map((button) => button.getAttribute("aria-label"));
}

const pin = (label: string): HTMLElement =>
  screen.getByRole("button", { name: `Show ${label} next to the title` });

const row = (label: string): HTMLElement =>
  screen.getByRole("menuitem", { name: label });

describe("the buttons beside the task's title", () => {
  it("draws none until one is chosen, then the chosen ones in the menu's order", () => {
    mountMenu(true, "with-dashboard", true);
    expect(titleButtons()).toEqual([]);

    act(() => {
      setTaskTitleAction("cleanUpWorktrees", true);
      setTaskTitleAction("dashboard", true);
    });
    expect(titleButtons()).toEqual(["Dashboard", "Clean up worktrees"]);
  });

  it("opens the Dashboard from its pin and menu row", async () => {
    act(() => {
      setTaskTitleAction("dashboard", true);
    });
    mountMenu(true, "with-dashboard", true);
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Dashboard" }));
    await screen.findByTestId("task-dashboard-dialog");
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByTestId("task-dashboard-dialog")).toBeNull(),
    );
    await user.click(screen.getByTestId("task-panel-more"));
    await user.click(row("Dashboard"));
    expect(await screen.findByTestId("task-dashboard-dialog")).toBeTruthy();
    expect(tileNavigation.openTile).not.toHaveBeenCalled();
  });

  it("draws no button for a chosen action the menu does not offer", async () => {
    act(() => {
      setTaskTitleAction("dashboard", true);
    });
    mountMenu(true, "with-usage", true);

    expect(titleButtons()).toEqual([]);
    await userEvent.setup().click(screen.getByTestId("task-panel-more"));
    expect(screen.queryByRole("menuitem", { name: "Dashboard" })).toBeNull();
  });

  it("is unavailable with its menu row: the cleanup of a task with nothing to clean", async () => {
    act(() => {
      setTaskTitleAction("cleanUpWorktrees", true);
    });
    mountMenu(true, "with-dashboard", true);

    expect(
      screen
        .getByRole("button", { name: "Clean up worktrees" })
        .getAttribute("aria-disabled"),
    ).toBe("true");
    await userEvent.setup().click(screen.getByTestId("task-panel-more"));
    expect(row("Clean up worktrees").getAttribute("aria-disabled")).toBe(
      "true",
    );
  });

  it("draws none before the task's snapshot has loaded", () => {
    act(() => {
      setTaskTitleAction("dashboard", true);
    });
    mountMenu(false, "with-dashboard", true);

    expect(titleButtons()).toEqual([]);
  });

  it("draws no button and no pin outside the title row", async () => {
    act(() => {
      setTaskTitleAction("dashboard", true);
    });
    mountMenu(true, "with-dashboard", false);

    expect(titleButtons()).toEqual([]);
    await userEvent.setup().click(screen.getByTestId("task-panel-more"));
    expect(screen.queryByRole("menuitem", { name: "Office" })).toBeNull();
    expect(screen.queryAllByTestId(/^task-title-pin-/)).toEqual([]);
  });
});

describe("the pins in the title row's menu", () => {
  async function openMenu(host: HostKind) {
    mountMenu(true, host, true);
    const user = userEvent.setup();
    screen.getByTestId("task-panel-more").focus();
    await user.keyboard("{Enter}");
    await screen.findByRole("menu");
    return user;
  }

  it("stands on the two surviving actions and no retired opener", async () => {
    await openMenu("with-usage");
    // Usage is this host's in place of Dashboard, and is no button.
    expect(menuLabels().some((label) => label.startsWith("Usage"))).toBe(true);
    expect(
      screen
        .getAllByTestId(/^task-title-pin-/)
        .map((control) => control.getAttribute("aria-label")),
    ).toEqual(["Show Clean up worktrees next to the title"]);
  });

  it("shows and hides the button by a press, without running the action or closing the menu", async () => {
    const user = await openMenu("with-dashboard");
    expect(pin("Dashboard").getAttribute("aria-pressed")).toBe("false");

    await user.click(pin("Dashboard"));
    expect(chosen()).toEqual(["dashboard"]);
    expect(pin("Dashboard").getAttribute("aria-pressed")).toBe("true");
    expect(titleButtons()).toEqual(["Dashboard"]);

    await user.click(pin("Dashboard"));
    expect(chosen()).toEqual([]);
    expect(titleButtons()).toEqual([]);

    expect(screen.getByRole("menu")).toBeTruthy();
    expect(tileNavigation.openTile).not.toHaveBeenCalled();
  });

  it("reaches the Dashboard pin from its row by arrows and toggles with Enter and Space", async () => {
    const user = await openMenu("with-dashboard");
    act(() => {
      row("Dashboard").focus();
    });

    await user.keyboard("{ArrowRight}");
    expect(document.activeElement).toBe(pin("Dashboard"));
    await user.keyboard("{Enter}");
    expect(chosen()).toEqual(["dashboard"]);
    await user.keyboard(" ");
    expect(chosen()).toEqual([]);
    expect(screen.getByRole("menu")).toBeTruthy();
    expect(tileNavigation.openTile).not.toHaveBeenCalled();

    await user.keyboard("{ArrowLeft}");
    expect(document.activeElement).toBe(row("Dashboard"));
  });

  it("moves between surviving pin rows by ArrowUp and ArrowDown", async () => {
    const user = await openMenu("with-dashboard");
    act(() => {
      pin("Clean up worktrees").focus();
    });
    await user.keyboard("{ArrowUp}");
    await waitFor(() => expect(document.activeElement).toBe(row("Dashboard")));

    act(() => pin("Dashboard").focus());
    await user.keyboard("{ArrowDown}");
    await waitFor(() =>
      expect(document.activeElement).toBe(row("Clean up worktrees")),
    );
    await user.keyboard("{Enter}");
    expect(chosen()).toEqual([]);
    expect(screen.getByRole("menu")).toBeTruthy();
    await user.keyboard("{ArrowRight}{Enter}");
    expect(chosen()).toEqual(["cleanUpWorktrees"]);

    expect(screen.getByRole("menu")).toBeTruthy();
  });
});

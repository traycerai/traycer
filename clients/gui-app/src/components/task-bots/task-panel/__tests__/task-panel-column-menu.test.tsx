import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  render,
  screen,
  within,
  waitFor,
  type RenderResult,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { CommandRecord } from "@traycer-clients/shared/replica-runtime";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  TaskActionControl,
  type TaskActionSurface,
} from "@/components/epic-canvas/panels/task-action-control";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import type { EpicWriteCommandIntent } from "@/stores/epics/open-epic/runtime/epic-write-command";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import {
  TaskPanelDrawerContext,
  TaskPanelDrawerFrontItemsContext,
} from "../task-panel-drawer-context";
import { TaskPanelMoreMenu } from "../task-panel";
import { assistantTaskIdFor } from "@traycer/protocol/host/epic/assistant-task";
import { AssistantMenu } from "@/components/epic-canvas/assistant/assistant-menu";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { useBotSettingsDialogStore } from "@/components/task-bots/bot-settings-dialog-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { setTaskTitleAction } from "@/lib/layout/arrangement-gestures";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";

/**
 * The task's menu in the desktop column's header: the entries it offers, in
 * order, what each one opens, and the dot on its button while the task's link
 * status wants a look. The status, the export and the dialogs are test doubles;
 * the queue's records and the menu's own wiring are real.
 */

const state = vi.hoisted(() => ({
  severity: "steady" as "steady" | "warning" | "danger",
  paused: false,
  /** The computer has a dashboard, which its Usage is a tab of. */
  hasDashboard: true,
  exportMutate: vi.fn(),
  openSkills: vi.fn(),
}));

// Finds the bot's environment on the server before it opens the page.
vi.mock("@/hooks/skill-store/use-open-bot-skills", () => ({
  useOpenBotSkills: () => ({ open: state.openSkills }),
}));

vi.mock("@/components/epic-canvas/panels/epic-connection-pill", async () => {
  const actual = await vi.importActual<
    typeof import("@/components/epic-canvas/panels/epic-connection-pill")
  >("@/components/epic-canvas/panels/epic-connection-pill");
  return {
    ...actual,
    EpicConnectionStatusReader: (props: {
      readonly children: (status: {
        readonly text: string;
        readonly sentences: ReadonlyArray<string>;
        readonly severity: "steady" | "warning" | "danger";
        readonly announcement: null;
      }) => ReactNode;
    }) =>
      props.children({
        text: state.severity === "steady" ? "Connected" : "Offline",
        sentences: [],
        severity: state.severity,
        announcement: null,
      }),
  };
});

vi.mock("@/components/epic-canvas/panels/epic-durability-plane", async () => ({
  ...(await vi.importActual<
    typeof import("@/components/epic-canvas/panels/epic-durability-plane")
  >("@/components/epic-canvas/panels/epic-durability-plane")),
  useEpicDurabilityPlane: () => null,
}));

vi.mock("@/lib/epic-selectors", async () => {
  const actual = await vi.importActual<typeof import("@/lib/epic-selectors")>(
    "@/lib/epic-selectors",
  );
  return {
    ...actual,
    useEpicSnapshotLoaded: () => true,
    useEpicShown: () => true,
    useEpicDurabilityView: () => ({
      kind: "stated" as const,
      status: state.paused ? ("paused" as const) : ("protected" as const),
    }),
    useEpicDurabilityPauseReason: () =>
      state.paused ? ("access-revoked" as const) : null,
    useEpicArtifactRecords: () => [
      { id: "spec-1", name: "Auth Spec", type: "spec" },
    ],
    useEpicSnapshotMeta: () => ({ epicLight: { title: "Task" } }),
  };
});

vi.mock("@/hooks/epic/use-epic-export-artifacts-mutation", () => ({
  useEpicExportArtifacts: () => ({
    mutate: state.exportMutate,
    isPending: false,
  }),
}));

vi.mock("@/components/epic-canvas/panels/epic-usage-entry-point", async () => {
  const { Dialog, DialogContent, DialogTitle } =
    await import("@/components/ui/dialog");
  return {
    TaskDashboardAction: (props: {
      readonly surface: TaskActionSurface;
      readonly onSelect: () => void;
    }) =>
      state.hasDashboard ? (
        <TaskActionControl
          id="dashboard"
          surface={props.surface}
          menuTestId="task-dashboard-menu-item"
          disabled={false}
          count={0}
          onSelect={props.onSelect}
        />
      ) : null,
    TaskDashboardMenuDialog: (props: {
      readonly onOpenChange: (open: boolean) => void;
    }) => (
      <Dialog open onOpenChange={props.onOpenChange}>
        <DialogContent data-testid="dashboard-dialog">
          <DialogTitle>Dashboard</DialogTitle>
        </DialogContent>
      </Dialog>
    ),
    EpicUsageMenuItem: (props: { readonly onSelect: () => void }) =>
      state.hasDashboard ? null : (
        <DropdownMenuItem
          data-testid="epic-usage-menu-item"
          onSelect={props.onSelect}
        >
          Usage
        </DropdownMenuItem>
      ),
    EpicUsageMenuDialog: (props: {
      readonly open: boolean;
      readonly onOpenChange: (open: boolean) => void;
    }) =>
      props.open ? (
        <Dialog open onOpenChange={props.onOpenChange}>
          <DialogContent data-testid="usage-dialog">
            <DialogTitle>Usage</DialogTitle>
          </DialogContent>
        </Dialog>
      ) : null,
  };
});

vi.mock("@/components/epic-canvas/panels/epic-sweep-action", () => ({
  EpicSweepAction: (props: {
    readonly surface: TaskActionSurface;
    readonly onSelect: () => void;
  }) => (
    <TaskActionControl
      id="cleanUpWorktrees"
      surface={props.surface}
      menuTestId="epic-sweep-menu-item"
      disabled={false}
      count={0}
      onSelect={props.onSelect}
    />
  ),
  EpicSweepMenuFlow: (props: { readonly open: boolean }) =>
    props.open ? <div data-testid="sweep-flow" /> : null,
}));

vi.mock("@/components/epic-canvas/panels/epic-write-commands-dialog", () => ({
  EpicWriteCommandsDialog: (props: { readonly open: boolean }) =>
    props.open ? <div data-testid="write-commands-dialog" /> : null,
}));

vi.mock("@/components/soundtrack/soundtrack-playback-controls", async () => {
  const { DropdownMenuGroup, DropdownMenuSeparator } =
    await import("@/components/ui/dropdown-menu");
  return {
    SoundtrackMenuItems: () => (
      <DropdownMenuGroup data-testid="soundtrack-menu-items">
        <DropdownMenuSeparator />
      </DropdownMenuGroup>
    ),
  };
});

const MENU_PARTS = [
  "epic-connection-status",
  "epic-write-commands-menu-item",
  "epic-durability-export-menu-item",
  "front-item",
  "task-dashboard-menu-item",
  "epic-usage-menu-item",
  "epic-sweep-menu-item",
  "soundtrack-menu-items",
].map((id) => `[data-testid="${id}"]`);

/** The menu's parts in the order they are drawn, a separator as "separator". */
function menuOrder(menu: HTMLElement): string[] {
  const selector = [...MENU_PARTS, '[role="separator"]'].join(",");
  return Array.from(menu.querySelectorAll(selector), (node) =>
    node.getAttribute("role") === "separator"
      ? "separator"
      : (node.getAttribute("data-testid") ?? ""),
  );
}

let sessionHandle: OpenedStoreForTest | null = null;

function ensureSessionHandle(): OpenedStoreForTest {
  if (sessionHandle === null) {
    sessionHandle = openStoreForTest({
      epicId: "epic-1",
      userId: null,
      factories: silentLaneFactories(),
      writeCommand: null,
    });
  }
  return sessionHandle;
}

function holdWrites(
  ...writes: ReadonlyArray<CommandRecord<EpicWriteCommandIntent>>
): void {
  ensureSessionHandle().store.setState({ writeCommands: writes });
}

function renderMenu(drawer: boolean): RenderResult {
  const handle = ensureSessionHandle();
  const tree = (
    <TooltipProvider>
      <EpicSessionContext value={handle}>
        <TaskPanelMoreMenu epicId="epic-1" tabId="tab-1" titleRow={!drawer} />
      </EpicSessionContext>
    </TooltipProvider>
  );
  return render(
    drawer ? (
      <TaskPanelDrawerContext value={() => undefined}>
        <TaskPanelDrawerFrontItemsContext
          value={
            <DropdownMenuItem data-testid="front-item">
              Detailed view
            </DropdownMenuItem>
          }
        >
          {tree}
        </TaskPanelDrawerFrontItemsContext>
      </TaskPanelDrawerContext>
    ) : (
      tree
    ),
  );
}

async function openMenu(): Promise<HTMLElement> {
  await userEvent.setup().click(screen.getByTestId("task-panel-more"));
  return screen.findByRole("menu");
}

beforeEach(() => {
  state.severity = "steady";
  state.paused = false;
  state.hasDashboard = true;
  state.exportMutate.mockReset();
  state.openSkills.mockReset();
  useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
});

afterEach(() => {
  cleanup();
  sessionHandle?.dispose();
  sessionHandle = null;
  useAuthStore.setState({ contextMetadata: null });
  useBotSettingsDialogStore.setState({ target: null });
});

describe("the task menu in the desktop column's header", () => {
  it("offers the status line, then Dashboard and Clean up worktrees, then the music, and none of the removed entries", async () => {
    renderMenu(false);
    const menu = await openMenu();

    expect(menuOrder(menu)).toEqual([
      "epic-connection-status",
      "separator",
      "task-dashboard-menu-item",
      "epic-sweep-menu-item",
      "soundtrack-menu-items",
      "separator",
    ]);
    for (const name of [
      "Make this task a factory",
      "Show archived bots",
      "Files",
      "Comments",
      "Sharing",
    ]) {
      expect(within(menu).queryByText(name)).toBeNull();
    }
  });

  it("puts Pending changes and the paused Export under the status line while they apply", async () => {
    holdWrites(makeWrite("write-1", "pending"));
    state.paused = true;
    renderMenu(false);
    const menu = await openMenu();

    expect(menuOrder(menu)).toEqual([
      "epic-connection-status",
      "epic-write-commands-menu-item",
      "epic-durability-export-menu-item",
      "separator",
      "task-dashboard-menu-item",
      "epic-sweep-menu-item",
      "soundtrack-menu-items",
      "separator",
    ]);
  });

  it("opens the Pending changes dialog from its entry", async () => {
    holdWrites(makeWrite("write-1", "pending"));
    renderMenu(false);
    await openMenu();

    await userEvent
      .setup()
      .click(screen.getByTestId("epic-write-commands-menu-item"));

    await screen.findByTestId("write-commands-dialog");
  });

  it("counts a change that was refused later among the pending changes", async () => {
    const handle = ensureSessionHandle();
    handle.store.setState({
      refusedChanges: [
        { id: "refused-1", name: "Auth Spec", commentText: null },
      ],
    });
    renderMenu(false);
    await openMenu();
    const entry = () => screen.getByTestId("epic-write-commands-menu-item");
    expect(entry().textContent).toBe("1 pending change");
    cleanup();

    holdWrites(makeWrite("write-1", "pending"));
    renderMenu(false);
    await openMenu();
    expect(entry().textContent).toBe("2 pending changes");
  });

  it("exports the markdown artifacts from the paused Export entry", async () => {
    state.paused = true;
    renderMenu(false);
    await openMenu();

    await userEvent
      .setup()
      .click(screen.getByTestId("epic-durability-export-menu-item"));

    expect(state.exportMutate).toHaveBeenCalledExactlyOnceWith({
      artifacts: [{ id: "spec-1", title: "Auth Spec" }],
      format: "markdown",
      archive: true,
      archiveTitle: "Task",
      includeNested: false,
    });
  });

  it("opens Usage asynchronously and starts the cleanup flow from Clean up worktrees", async () => {
    state.hasDashboard = false;
    renderMenu(false);
    await openMenu();
    const user = userEvent.setup();

    await user.click(screen.getByTestId("epic-usage-menu-item"));
    await screen.findByTestId("usage-dialog");
    expect(screen.queryByTestId("sweep-flow")).toBeNull();

    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByTestId("usage-dialog")).toBeNull(),
    );
    expect(document.activeElement).toBe(screen.getByTestId("task-panel-more"));

    await user.click(await screen.findByTestId("task-panel-more"));
    await screen.findByRole("menu");
    await user.click(await screen.findByTestId("epic-sweep-menu-item"));
    await screen.findByTestId("sweep-flow");
  });

  it("opens the Dashboard dialog and the cleanup flow from the buttons beside the title, and returns focus to the one pressed", async () => {
    act(() => {
      setTaskTitleAction("dashboard", true);
      setTaskTitleAction("cleanUpWorktrees", true);
    });
    renderMenu(false);
    const user = userEvent.setup();
    const dashboard = screen.getByRole("button", { name: "Dashboard" });

    await user.click(dashboard);
    await screen.findByTestId("dashboard-dialog");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(dashboard);

    await user.click(
      screen.getByRole("button", { name: "Clean up worktrees" }),
    );
    await screen.findByTestId("sweep-flow");
  });

  it("returns focus to More after the Usage dialog closes", async () => {
    state.hasDashboard = false;
    renderMenu(false);
    const user = userEvent.setup();
    await openMenu();
    await user.click(screen.getByTestId("epic-usage-menu-item"));

    expect(await screen.findByRole("dialog")).toBeTruthy();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(screen.getByTestId("task-panel-more"));
  });
});

function makeWrite(
  commandId: string,
  commandState: "pending" | "abandoned" | "committed",
): CommandRecord<EpicWriteCommandIntent> {
  let resolution: CommandRecord<EpicWriteCommandIntent>["resolution"] = null;
  if (commandState === "abandoned") {
    resolution = { kind: "abandoned" };
  } else if (commandState === "committed") {
    resolution = {
      kind: "committed",
      hostId: "host-test",
      entityVersion: 1,
    };
  }
  return {
    commandId,
    intent: {
      kind: "rename-artifact",
      artifactId: "spec-1",
      title: "Updated spec",
    },
    state: commandState,
    delivery: commandState === "pending" ? "queued" : "settled",
    issuedAtMs: 1000,
    attempts: 1,
    expectedEntityVersion: null,
    resolution,
  };
}

describe("the assistant's menu", () => {
  const assistantId = assistantTaskIdFor("user-1");

  async function openAssistantMenu(): Promise<HTMLElement> {
    useAuthStore.setState({
      contextMetadata: { userId: "user-1", username: "user-1" },
    });
    const handle = ensureSessionHandle();
    handle.store.setState({
      chats: {
        allIds: ["bot-1"],
        byId: { "bot-1": chatProjection("bot-1", { hostId: "host-bot" }) },
      },
    });
    render(
      <TooltipProvider>
        <EpicSessionContext value={handle}>
          <AssistantMenu
            epicId={assistantId}
            tabId="tab-1"
            botChatId="bot-1"
            tileInstanceId={null}
          />
        </EpicSessionContext>
      </TooltipProvider>,
    );
    return openMenu();
  }

  it("offers its bot's entries and no worktree clean-up", async () => {
    const menu = await openAssistantMenu();

    expect(
      within(menu).getByRole("menuitem", { name: "Edit bot" }),
    ).toBeTruthy();
    expect(within(menu).getByRole("menuitem", { name: "Skills" })).toBeTruthy();
    expect(within(menu).getByTestId("task-dashboard-menu-item")).toBeTruthy();
    expect(within(menu).queryByTestId("epic-sweep-menu-item")).toBeNull();
  });

  it("opens the bot's settings from Edit bot, to come back to the menu's button", async () => {
    const menu = await openAssistantMenu();
    const button = screen.getByTestId("task-panel-more");

    await userEvent
      .setup()
      .click(within(menu).getByRole("menuitem", { name: "Edit bot" }));

    const target = useBotSettingsDialogStore.getState().target;
    expect(target).toMatchObject({
      taskId: assistantId,
      botChatId: "bot-1",
      view: "settings",
    });
    // By identity: a subset match would walk the element's whole React tree.
    expect(target?.opener).toBe(button);
  });

  it("opens the bot's own skills from Skills", async () => {
    const menu = await openAssistantMenu();

    await userEvent
      .setup()
      .click(within(menu).getByRole("menuitem", { name: "Skills" }));

    expect(state.openSkills).toHaveBeenCalledExactlyOnceWith({
      taskId: assistantId,
      chatId: "bot-1",
      hostId: "host-bot",
    });
  });
});

describe("the dot on the menu's button", () => {
  it("shows no dot when calm, amber on warning, red on danger, and clears again with matching accessible name", () => {
    const view = renderMenu(false);
    const more = () => screen.getByTestId("task-panel-more");
    expect(screen.queryByTestId("task-panel-more-status")).toBeNull();
    expect(more().getAttribute("aria-label")).toBe("More");

    state.severity = "warning";
    view.rerender(
      <TooltipProvider>
        <EpicSessionContext value={ensureSessionHandle()}>
          <TaskPanelMoreMenu epicId="epic-1" tabId="tab-1" titleRow />
        </EpicSessionContext>
      </TooltipProvider>,
    );
    expect(screen.getByTestId("task-panel-more-status").className).toContain(
      "bg-warning",
    );
    expect(more().getAttribute("aria-label")).toBe("More: Offline");

    state.severity = "danger";
    view.rerender(
      <TooltipProvider>
        <EpicSessionContext value={ensureSessionHandle()}>
          <TaskPanelMoreMenu epicId="epic-1" tabId="tab-1" titleRow />
        </EpicSessionContext>
      </TooltipProvider>,
    );
    expect(screen.getByTestId("task-panel-more-status").className).toContain(
      "bg-destructive",
    );
    expect(more().getAttribute("aria-label")).toBe("More: Offline");

    state.severity = "steady";
    view.rerender(
      <TooltipProvider>
        <EpicSessionContext value={ensureSessionHandle()}>
          <TaskPanelMoreMenu epicId="epic-1" tabId="tab-1" titleRow />
        </EpicSessionContext>
      </TooltipProvider>,
    );
    expect(screen.queryByTestId("task-panel-more-status")).toBeNull();
    expect(more().getAttribute("aria-label")).toBe("More");
  });

  it("draws the grey dot for held failed moves and refused writes when calm, names it with the pending-change count, and ignores merely pending writes", async () => {
    const handle = ensureSessionHandle();
    const pending = makeWrite("write-pending", "pending");
    holdWrites(pending);
    const view = renderMenu(false);
    const more = () => screen.getByTestId("task-panel-more");

    expect(screen.queryByTestId("task-panel-more-status")).toBeNull();
    expect(more().getAttribute("aria-label")).toBe("More");

    act(() => holdWrites(makeWrite("write-abandoned", "abandoned")));
    expect(screen.getByTestId("task-panel-more-status").className).toContain(
      "bg-muted-foreground",
    );
    expect(more().getAttribute("aria-label")).toBe("More: 1 pending change");

    act(() => {
      handle.store.setState({
        poolReplacementReparentFailures: [
          {
            state: "abandoned",
            commandId: "cmd-reparent-1",
            intent: {
              kind: "reparent-artifact",
              artifactId: "spec-1",
              parentId: null,
            },
          },
        ],
      });
    });
    view.rerender(
      <TooltipProvider>
        <EpicSessionContext value={handle}>
          <TaskPanelMoreMenu epicId="epic-1" tabId="tab-1" titleRow />
        </EpicSessionContext>
      </TooltipProvider>,
    );

    expect(screen.getByTestId("task-panel-more-status").className).toContain(
      "bg-muted-foreground",
    );
    expect(more().getAttribute("aria-label")).toBe("More: 2 pending changes");

    await userEvent.setup().hover(more());
    expect(
      (await screen.findAllByText("2 pending changes")).length,
    ).toBeGreaterThan(0);
  });

  it("drops a change once the host applied it, and brings it back when another device's change replaces it", async () => {
    const write = makeWrite("write-1", "pending");
    holdWrites(write);
    renderMenu(false);
    await openMenu();
    const entry = () => screen.queryByTestId("epic-write-commands-menu-item");
    expect(entry()?.textContent).toBe("1 pending change");

    act(() => holdWrites(makeWrite("write-1", "committed")));
    expect(entry()).toBeNull();
    expect(screen.queryByTestId("task-panel-more-status")).toBeNull();
    expect(screen.getByTestId("task-panel-more").ariaLabel).toBe("More");

    act(() =>
      holdWrites({
        ...write,
        state: "superseded",
        delivery: "settled",
        resolution: {
          kind: "superseded",
          observedAtMs: 2000,
          via: "authoritative-projection",
        },
      }),
    );
    expect(entry()?.textContent).toBe("1 pending change");
  });

  it("lets warning and danger outrank held records, and shows the status text in the tooltip", async () => {
    const handle = ensureSessionHandle();
    state.severity = "warning";
    handle.store.setState({
      poolReplacementReparentFailures: [
        {
          state: "abandoned",
          commandId: "cmd-reparent-1",
          intent: {
            kind: "reparent-artifact",
            artifactId: "spec-1",
            parentId: null,
          },
        },
      ],
    });
    renderMenu(false);

    const more = screen.getByTestId("task-panel-more");
    expect(screen.getByTestId("task-panel-more-status").className).toContain(
      "bg-warning",
    );
    expect(more.getAttribute("aria-label")).toBe("More: Offline");

    await userEvent.setup().hover(more);
    expect((await screen.findAllByText("Offline")).length).toBeGreaterThan(0);
  });

  it("keeps one task-panel-more, one live status region, and no duplicated ids or test ids", () => {
    state.severity = "warning";
    const { container } = renderMenu(false);

    expect(screen.getAllByTestId("task-panel-more")).toHaveLength(1);
    expect(screen.getAllByRole("status")).toHaveLength(1);

    const ids = Array.from(container.querySelectorAll("[id]"), (node) =>
      node.getAttribute("id"),
    );
    expect(new Set(ids).size).toBe(ids.length);

    const testIds = Array.from(
      container.querySelectorAll("[data-testid]"),
      (node) => node.getAttribute("data-testid"),
    );
    expect(new Set(testIds).size).toBe(testIds.length);
  });
});

describe("the phone drawer's menu", () => {
  it("keeps its entries: the status line, the chat in front's item, then Dashboard, Clean up worktrees and the music", async () => {
    holdWrites(makeWrite("write-1", "pending"));
    state.paused = true;
    renderMenu(true);
    const menu = await openMenu();

    expect(menuOrder(menu)).toEqual([
      "epic-connection-status",
      "epic-write-commands-menu-item",
      "epic-durability-export-menu-item",
      "front-item",
      "separator",
      "task-dashboard-menu-item",
      "epic-sweep-menu-item",
      "soundtrack-menu-items",
      "separator",
    ]);
  });

  it("shows no grey dot for held records and keeps the accessible name More even when warning", () => {
    const handle = ensureSessionHandle();
    handle.store.setState({
      poolReplacementReparentFailures: [
        {
          state: "abandoned",
          commandId: "cmd-reparent-1",
          intent: {
            kind: "reparent-artifact",
            artifactId: "spec-1",
            parentId: null,
          },
        },
      ],
    });
    const view = renderMenu(true);
    const more = () => screen.getByTestId("task-panel-more");
    expect(screen.queryByTestId("task-panel-more-status")).toBeNull();
    expect(more().getAttribute("aria-label")).toBe("More");

    state.severity = "warning";
    view.rerender(
      <TaskPanelDrawerContext value={() => undefined}>
        <TaskPanelDrawerFrontItemsContext
          value={
            <DropdownMenuItem data-testid="front-item">
              Detailed view
            </DropdownMenuItem>
          }
        >
          <TooltipProvider>
            <EpicSessionContext value={handle}>
              <TaskPanelMoreMenu
                epicId="epic-1"
                tabId="tab-1"
                titleRow={false}
              />
            </EpicSessionContext>
          </TooltipProvider>
        </TaskPanelDrawerFrontItemsContext>
      </TaskPanelDrawerContext>,
    );
    expect(screen.getByTestId("task-panel-more-status").className).toContain(
      "bg-warning",
    );
    expect(more().getAttribute("aria-label")).toBe("More");
  });
});

/**
 * The task's "..." menu keeps its task actions and the actions a person
 * pins in it stand as buttons beside the title. The real menu over a real
 * open-epic store; the tile opener is a spy, and the reads "Move to…" makes
 * over the network are stood in for.
 */
import type { ReactNode } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  type RenderResult,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { GetTaskContextsResponse } from "@traycer/protocol/host/epic/unary-schemas";
import {
  OrganizationContext,
  type OrganizationContextValue,
} from "@/hooks/organization/organization-context";
import {
  directHistoryGrant,
  organizationHistoryGrant,
  taskContextsAt14,
} from "@/lib/history-composition/test-support/history-wire-fixtures";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useTaskMoveDialogStore } from "@/stores/task-move/task-move-dialog-store";
import {
  ACME,
  moveHarness,
  NORTH,
  organizationFixture,
  resetMoveHarness,
} from "@/components/layout/tabs/__tests__/task-menu-test-support";
import type { PermissionDto } from "@traycer/protocol/host/epic/unary-schemas";
import type { TaskMoveCall } from "@traycer-clients/shared/host-client/task-move";
import { signalSource } from "@/lib/auth/__tests__/sign-in-moves-fixture";
import { baseMove } from "@/lib/task-move/__tests__/task-move-fixtures";
import { TaskPanelDrawerCloseThenContext } from "../task-panel-drawer-context";
import {
  coolAllEpics,
  titleWarmEpic,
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
import {
  createRealSignInBinding,
  type RealSignInBinding,
} from "@/hooks/environment/__tests__/real-sign-in-binding";
import { HostRuntimeContext } from "@/lib/host/runtime";
import { TaskPanelMoreMenu } from "../task-panel";
import { TaskChatsWindowMount } from "@/components/chat-role-change/task-chats-window";
import { TabSurfaceActivityProvider } from "@/components/layout/tab-surface-activity";

const tileNavigation = vi.hoisted(() => ({ openTile: vi.fn() }));
const taskChatsEntry = vi.hoisted(() => ({ enabled: false }));
const moveReads = vi.hoisted(() => ({
  taskMove: vi.fn<(call: TaskMoveCall) => Promise<unknown>>(),
  /** What `useHostBinding` gives the move's own calls. */
  binding: null as { readonly auth: unknown } | null,
  /** The phone drawer's close-then, `null` in the desktop's column. */
  closeThen: null as ((then: () => void) => void) | null,
  organization: null as OrganizationContextValue | null,
  loadTaskContext: vi.fn<() => Promise<GetTaskContextsResponse>>(),
}));
vi.mock(
  "@/hooks/epic/use-epic-get-task-contexts-query",
  async (importOriginal) => {
    const support =
      await import("@/components/layout/tabs/__tests__/task-menu-test-support");
    return {
      ...(await importOriginal<
        typeof import("@/hooks/epic/use-epic-get-task-contexts-query")
      >()),
      useEpicGetTaskContexts: support.taskContextsHookFrom(() =>
        moveReads.loadTaskContext(),
      ),
    };
  },
);
vi.mock("@/hooks/task-move/use-task-move-teams", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/task-move/use-task-move-teams")
  >()),
  useTaskMoveTeams: () => moveHarness.teams,
}));
vi.mock("@/hooks/task-move/use-task-move-calls", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/task-move/use-task-move-calls")
  >()),
  useTaskMoveAvailable: (taskId: string | null) =>
    taskId === null ? false : moveHarness.available,
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => moveReads.binding,
}));
const avatar = vi.hoisted(() => ({ save: vi.fn() }));
vi.mock(
  "@/components/task-bots/use-task-sprite-sheet-source",
  async (original) => ({
    ...(await original<
      typeof import("@/components/task-bots/use-task-sprite-sheet-source")
    >()),
    useTaskSpriteSheetSource: () => ({
      client: null,
      hostId: "host-test",
      environmentId: "env-1",
      supported: true,
    }),
  }),
);
vi.mock("@/hooks/environment/use-sprite-sheet-queries", async (original) => ({
  ...(await original<
    typeof import("@/hooks/environment/use-sprite-sheet-queries")
  >()),
  useSpriteSheetsListQuery: () => ({
    data: {
      outcome: "listed",
      sheets: [
        {
          fileName: "cats.avatars-2x2.png",
          columns: 2,
          rows: 2,
          sha256: "a".repeat(64),
          byteLength: 10,
        },
      ],
      defaults: { environment: null, tasks: {} },
    },
  }),
}));
vi.mock(
  "@/hooks/environment/use-sprite-sheet-set-default-mutation",
  async (original) => ({
    ...(await original<
      typeof import("@/hooks/environment/use-sprite-sheet-set-default-mutation")
    >()),
    useSpriteSheetSetDefault: () => ({ isPending: false, mutate: avatar.save }),
  }),
);
let signIn: RealSignInBinding | null = null;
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
): RenderResult {
  warmEpic(EPIC_ID, []);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  handleHostIds.set(handle, "host-test");
  recordNegotiatedHostMethods(
    "host-test",
    signIn !== null
      ? [
          ...HOST_METHODS[host],
          "environment.configuration.spriteSheets.setDefault",
        ]
      : HOST_METHODS[host],
  );
  act(() => {
    handle.store.setState({ snapshotLoaded });
  });
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <HostRuntimeContext.Provider value={signIn?.binding ?? null}>
        <OrganizationContext value={moveReads.organization}>
          <TooltipProvider>
            <EpicSessionContext value={handle}>
              <TabSurfaceActivityProvider
                activity={{ visible: true, focused: true }}
              >
                <TaskPanelDrawerCloseThenContext value={moveReads.closeThen}>
                  <TaskPanelMoreMenu
                    epicId={EPIC_ID}
                    tabId={TAB_ID}
                    titleRow={titleRow}
                  />
                </TaskPanelDrawerCloseThenContext>
                <TaskChatsWindowMount epicId={EPIC_ID} tabId={TAB_ID} />
              </TabSurfaceActivityProvider>
            </EpicSessionContext>
          </TooltipProvider>
        </OrganizationContext>
      </HostRuntimeContext.Provider>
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
  moveReads.organization = null;
  moveReads.binding = null;
  moveReads.closeThen = null;
  moveReads.taskMove.mockReset();
  moveReads.loadTaskContext.mockReset();
  resetMoveHarness();
  avatar.save.mockReset();
  useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
});

afterEach(() => {
  cleanup();
  coolAllEpics();
  if (signIn !== null) {
    signIn.dispose();
    signIn = null;
    useAuthStore.getState().setSignedOut();
    vi.unstubAllGlobals();
  }
});

describe.each([
  { name: "at a desktop width", width: 1280 },
  { name: "at a phone width", width: 390 },
])("the task's More menu $name", ({ width }) => {
  beforeEach(() => {
    resizeTo(width);
  });

  async function openSheetChoices(permissionRole: "owner" | null) {
    signIn = await createRealSignInBinding();
    mountMenu(true, "with-usage", true);
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error("task is not warm");
    act(() =>
      handle.store.setState({ permissionRole, confirmedPermissionRole: null }),
    );
    const user = userEvent.setup();
    await user.click(screen.getByTestId("task-panel-more"));
    if (width === 1280) {
      const trigger = await screen.findByRole("menuitem", {
        name: "Avatar sheet for new bots",
      });
      fireEvent.click(trigger);
    }
    return {
      user,
      choice: await screen.findByRole("menuitemradio", { name: "cats" }),
    };
  }

  it("saves the selected sheet for this task", async () => {
    const { user, choice } = await openSheetChoices("owner");
    await user.click(choice);
    expect(avatar.save).toHaveBeenCalledWith({
      environmentId: "env-1",
      taskId: EPIC_ID,
      fileName: "cats.avatars-2x2.png",
    });
  });

  it("disables avatar changes while task permissions are unknown", async () => {
    const { choice } = await openSheetChoices(null);
    expect(choice.getAttribute("aria-disabled")).toBe("true");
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

describe("Move to… in the task's More menu", () => {
  beforeEach(() => {
    resizeTo(1280);
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-1", username: "user-1" },
    });
    useTaskMoveDialogStore.setState(
      useTaskMoveDialogStore.getInitialState(),
      true,
    );
    moveReads.organization = organizationFixture(undefined);
  });

  afterEach(() => {
    // Unmount first: a menu still mounted would follow the sign-out.
    cleanup();
    useAuthStore.setState({ status: "signed-out", contextMetadata: null });
  });

  function answerTaskLookup(grant: PermissionDto): void {
    moveReads.loadTaskContext.mockResolvedValue(
      taskContextsAt14(
        [EPIC_ID],
        [
          {
            kind: "cloud-found",
            taskId: EPIC_ID,
            title: "Before the rename",
            grant,
            recentAt: undefined,
            pinned: false,
          },
        ],
      ),
    );
  }

  /** The drawer's close-then, holding what it is given until it is run. */
  function holdDrawerClose(): Array<() => void> {
    const held: Array<() => void> = [];
    moveReads.closeThen = (then) => {
      held.push(then);
    };
    return held;
  }

  /** Opens "…" and "Move to…", and chooses `item` of it. */
  async function choose(item: string): Promise<void> {
    const user = userEvent.setup();
    await user.click(screen.getByTestId("task-panel-more"));
    await waitFor(() =>
      expect(
        screen
          .getByRole("menuitem", { name: "Move to…" })
          .getAttribute("aria-disabled"),
      ).not.toBe("true"),
    );
    await user.click(screen.getByRole("menuitem", { name: "Move to…" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: item }));
  }

  const overviewTarget = () => useTaskMoveDialogStore.getState().target;

  it("opens the chosen team under the task's current name once the menu has closed and the … has focus", async () => {
    answerTaskLookup(directHistoryGrant("owner", "user-1"));
    mountMenu(true, "with-usage", true);
    titleWarmEpic(EPIC_ID, "Checkout latency");
    const more = screen.getByTestId("task-panel-more");
    const opened: Array<{ menuOpen: boolean; focused: Element | null }> = [];
    onTestFinished(
      useTaskMoveDialogStore.subscribe((state, previous) => {
        if (state.target === previous.target) return;
        opened.push({
          menuOpen: screen.queryByRole("menu") !== null,
          focused: document.activeElement,
        });
      }),
    );

    await choose(NORTH.name);

    await waitFor(() =>
      expect(overviewTarget()).toEqual({
        taskId: EPIC_ID,
        taskTitle: "Checkout latency",
        environmentId: NORTH.environmentId,
        teamName: NORTH.name,
      }),
    );
    expect(opened).toEqual([{ menuOpen: false, focused: more }]);
  });

  it("waits for the phone's drawer to close before it opens the chosen team", async () => {
    answerTaskLookup(directHistoryGrant("owner", "user-1"));
    const held = holdDrawerClose();
    const view = mountMenu(true, "with-usage", false);

    await choose(NORTH.name);
    await waitFor(() => expect(held).toHaveLength(1));
    expect(overviewTarget()).toBeNull();

    view.unmount();
    act(() => held[0]());
    expect(overviewTarget()).toMatchObject({
      taskId: EPIC_ID,
      teamName: NORTH.name,
    });
  });

  it("sends Personal's request from the drawer after its menu item has gone", async () => {
    const move = baseMove({
      from: { kind: "team", environmentId: ACME.environmentId },
      to: { kind: "personal", userId: "user-1" },
      targetHostId: null,
      state: "requested",
    });
    moveReads.taskMove.mockResolvedValue({
      kind: "move",
      move,
      startsAllowed: true,
    });
    moveReads.binding = {
      auth: {
        ...signalSource("user-1").auth,
        taskMove: moveReads.taskMove,
        chosenSignIn: () => ({
          userId: "user-1",
          identityGeneration: 1,
          accountGeneration: 1,
          sessionFamily: "fixture-session",
        }),
      },
    };
    moveHarness.teams = {
      ...moveHarness.teams,
      adminOf: new Set([ACME.teamId]),
    };
    answerTaskLookup(organizationHistoryGrant("owner", ACME.teamId, "user-2"));
    const held = holdDrawerClose();
    const view = mountMenu(true, "with-usage", false);

    await choose("Personal");
    await waitFor(() => expect(held).toHaveLength(1));
    expect(moveReads.taskMove).not.toHaveBeenCalled();

    view.unmount();
    act(() => held[0]());

    await waitFor(() =>
      expect(useTaskMoveDialogStore.getState().acceptTarget).toEqual({
        taskId: EPIC_ID,
        moveId: move.moveId,
        taskTitle: "Before the rename",
      }),
    );
    expect(moveReads.taskMove).toHaveBeenCalledOnce();
    expect(moveReads.taskMove.mock.calls[0][0]).toMatchObject({
      op: "request",
      body: { taskId: EPIC_ID, recipientUserId: "user-1" },
    });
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

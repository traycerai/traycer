import { StrictMode, type ComponentProps, type ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type {
  ListPinnedTasksResponse,
  ListTaskLight,
  SetEpicPinnedRequest,
  SetEpicPinnedResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { OrganizationView } from "@traycer/protocol/host/organization/contracts";
import { TestRouterProvider } from "@/__tests__/with-test-router";
import { organizationViewSource } from "@/__tests__/organization-view-source";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  NotificationIndicatorsContext,
  createNotificationIndicatorsStore,
} from "@/components/notifications/notification-indicator-context";
import {
  OrganizationContext,
  type OrganizationContextValue,
} from "@/hooks/organization/organization-context";
import { hostTaskReadsOf } from "@/lib/epics/host-task-reads";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { NotificationFeedModeContext } from "@/lib/notifications/notification-feed-mode-context";
import {
  __resetAgentActivityStoreForTests,
  __setAgentActivityStateForTests,
} from "@/stores/agent-activity-store";
import { useHostLocalTasksStore } from "@/stores/layout/host-local-tasks-store";
import { useSideTabStripStore } from "@/stores/layout/side-tab-strip-store";
import { tabItemId, tabRefKey } from "@/stores/tabs/layout";
import type { HeaderStripItem } from "@/stores/tabs/use-header-tabs";
import { useTabVisualOrderStore } from "@/stores/tabs/tab-visual-order-store";
import { TaskList } from "../task-list";
import type { TaskListRow } from "../task-list-row";
import {
  TASK_LIST_PERSONAL_ID,
  type TaskListGroupBy,
} from "../task-list-grouping";
import { chatProjection, coolAllEpics, warmEpic } from "./warm-epic-fixture";
import {
  HOST_A,
  OTHER,
  TEAM,
  VIEWER,
  computerEntry,
  controller,
  draftTab,
  epicTab,
  inTeam,
  inTeamByOther,
  mine,
  mineFactory,
  openItems,
  openTabs,
  refOf,
  resetWorld,
  rowsOf,
  sectionKeys,
  sectionOf,
  sharedWithMe,
  splitOf,
  world,
} from "./task-list-sections-world";

/** The task id of each row drawn, in render order. */
const drawnRows = vi.hoisted((): string[] => []);

// The list asks which computer a new task starts on; the real hook needs the
// runner host and readiness providers.
vi.mock("@/hooks/host/use-new-bot-host", async () =>
  (
    await import("@/hooks/host/__tests__/new-task-host-seams")
  ).newBotHostModule(),
);
vi.mock("../task-list-row", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../task-list-row")>();
  return {
    ...actual,
    TaskListRow: (props: ComponentProps<typeof TaskListRow>) => {
      drawnRows.push(props.row.id);
      return <actual.TaskListRow {...props} />;
    },
  };
});

vi.mock("sonner", () => {
  const base = vi.fn();
  return {
    toast: Object.assign(base, {
      error: vi.fn(),
      success: vi.fn(),
      dismiss: vi.fn(),
    }),
  };
});

const indicatorStore = createNotificationIndicatorsStore({
  epics: {},
  chats: {},
});

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});

const pinnedState = vi.hoisted(() => ({
  data: undefined as ListPinnedTasksResponse | undefined,
  isPlaceholderData: false,
  error: null as HostRpcError | null,
  peerId: "host-a" as string | null,
  pendingChangesOverride: null as ReadonlyMap<string, boolean> | null,
  setPinnedHandler: null as
    | ((
        request: SetEpicPinnedRequest,
      ) => SetEpicPinnedResponse | Promise<SetEpicPinnedResponse>)
    | null,
}));

vi.mock("@/hooks/epics/use-cloud-epic-tasks-query", () => ({
  useCloudEpicTasksQuery: () => ({
    tasks: world.tasks,
    currentUserId: world.viewerId,
    hostId: "host-a",
  }),
}));
vi.mock("@/hooks/epic/use-epic-list-pinned-query", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/epic/use-epic-list-pinned-query")
    >();
  return {
    ...actual,
    useEpicListPinned: () => ({
      data: pinnedState.data,
      isPlaceholderData: pinnedState.isPlaceholderData,
      error: pinnedState.error,
    }),
    useEpicListPinnedPeerId: () => pinnedState.peerId,
  };
});
vi.mock("@/hooks/epic/use-epic-reorder-pinned-mutation", () => ({
  useEpicReorderPinned: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/epic/use-epic-set-pinned-mutation", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/epic/use-epic-set-pinned-mutation")
    >();
  return {
    ...actual,
    usePendingSetPinnedChanges: () => {
      const live = actual.usePendingSetPinnedChanges();
      return pinnedState.pendingChangesOverride ?? live;
    },
    usePendingSetPinnedEpicIds: () => {
      const live = actual.usePendingSetPinnedEpicIds();
      return pinnedState.pendingChangesOverride !== null
        ? new Set(pinnedState.pendingChangesOverride.keys())
        : live;
    },
  };
});
vi.mock("@/lib/host/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host/runtime")>();
  return {
    ...actual,
    useHostClient: () => organizationClient,
  };
});
vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return {
    ...actual,
    useHostClient: () => organizationClient,
  };
});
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
vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  useCloudChatViewerId: () => VIEWER,
}));
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => "host-a",
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => organizationClient,
}));
vi.mock("@/hooks/host/use-host-query", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/hooks/host/use-host-query")>();
  return {
    ...actual,
    useHostQuery: () => ({
      data: { kind: "snapshot", chats: [] },
      isError: false,
      fetchStatus: "idle",
    }),
  };
});

const hostEntry = computerEntry({ kind: "user", id: VIEWER });
const baseOrganizationClient = new HostClient<HostRpcRegistry>({
  registry: hostRpcRegistry,
  invalidator: { invalidateHostScope: () => undefined },
  findHostById: (hostId) => (hostId === HOST_A ? hostEntry : null),
  messenger: new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "request-1",
    handlers: {
      "epic.setPinned": (request) =>
        pinnedState.setPinnedHandler !== null
          ? pinnedState.setPinnedHandler(request)
          : { pinned: request.pinned },
    },
  }),
});
baseOrganizationClient.setRequestContext(
  createRequestContextFixture({
    origin: "renderer",
    bearerToken: "test",
    identity: { userId: VIEWER, username: VIEWER, providerHandle: VIEWER },
  }),
);
const organizationClient =
  baseOrganizationClient.createRequesterForHostId(HOST_A);

function createOrganization(
  onRegister: (ids: readonly string[]) => void,
): OrganizationContextValue {
  const view: OrganizationView = {
    catalog: [],
    groups: { version: "1", groups: [], memberships: [] },
    appearances: [],
    taskLabels: {},
    ready: true,
    authenticationRequired: false,
    pending: [],
    failures: [],
  };
  return {
    client: organizationClient,
    supported: true,
    hostSupport: true,
    userId: VIEWER,
    createsTeamLabels: true,
    ...organizationViewSource(view),
    register: (_scopeId, ids) => {
      onRegister(ids);
      return () => undefined;
    },
    command: () => Promise.resolve(undefined),
    refresh: () => Promise.resolve(undefined),
    openDialog: () => undefined,
  };
}

function Mount(props: {
  readonly organization: OrganizationContextValue;
}): ReactNode {
  return (
    <TestRouterProvider>
      <QueryClientProvider client={queryClient}>
        <NotificationFeedModeContext.Provider value="cloud">
          <NotificationIndicatorsContext.Provider value={indicatorStore}>
            <OrganizationContext.Provider value={props.organization}>
              <TooltipProvider>
                <StrictMode>
                  <TaskList controller={controller()} edge="left" />
                </StrictMode>
              </TooltipProvider>
            </OrganizationContext.Provider>
          </NotificationIndicatorsContext.Provider>
        </NotificationFeedModeContext.Provider>
      </QueryClientProvider>
    </TestRouterProvider>
  );
}

async function renderList(
  organization: OrganizationContextValue,
): Promise<{ readonly rerender: () => void }> {
  const view = render(<Mount organization={organization} />);
  await screen.findByRole("tablist", { name: "Open tabs" });
  return {
    rerender: () => {
      view.rerender(<Mount organization={organization} />);
    },
  };
}

function pinnedRowIds(): readonly string[] {
  return Array.from(
    document.querySelectorAll<HTMLElement>(
      '[data-task-list-row][data-pinned="true"]',
    ),
  ).flatMap((element) => {
    const id = element.getAttribute("data-task-list-row");
    return id === null ? [] : [id];
  });
}

function hoverCardOf(id: string): HTMLElement {
  const row = document.querySelector<HTMLElement>(
    `[data-task-list-row="${id}"]`,
  );
  if (row === null) throw new Error(`no row for ${id}`);
  fireEvent.pointerEnter(row, { pointerType: "mouse" });
  fireEvent.mouseEnter(row);
  act(() => {
    vi.advanceTimersByTime(1000);
  });
  const card = document.querySelector<HTMLElement>(
    '[data-slot="hover-card-content"]',
  );
  if (card === null) throw new Error(`no card opened for ${id}`);
  return card;
}

function setGroupBy(grouping: TaskListGroupBy): void {
  useSideTabStripStore.setState({ groupBy: grouping });
}

function setPinned(
  tasks: readonly ListTaskLight[],
  options: { readonly isPlaceholderData: boolean; readonly version: string },
): void {
  pinnedState.data = { version: options.version, tasks: [...tasks] };
  pinnedState.isPlaceholderData = options.isPlaceholderData;
  pinnedState.error = null;
}

beforeEach(() => {
  vi.clearAllMocks();
  resetWorld();
  useHostLocalTasksStore.setState(
    useHostLocalTasksStore.getInitialState(),
    true,
  );
  indicatorStore.setState({ epics: {}, chats: {} });
  pinnedState.data = undefined;
  pinnedState.isPlaceholderData = false;
  pinnedState.error = null;
  pinnedState.peerId = HOST_A;
  pinnedState.pendingChangesOverride = null;
  pinnedState.setPinnedHandler = null;
});

afterEach(() => {
  cleanup();
  coolAllEpics();
  __resetAgentActivityStoreForTests();
  useHostLocalTasksStore.setState(
    useHostLocalTasksStore.getInitialState(),
    true,
  );
  queryClient.clear();
  indicatorStore.setState({ epics: {}, chats: {} });
  useTabVisualOrderStore.setState({ keys: null });
  vi.useRealTimers();
});

describe("TaskList section pins", () => {
  it.each<TaskListGroupBy>(["none", "kind", "environment", "ownership"])(
    "keeps open pinned rows in their section with a clickable pin button and close control under %s grouping, while excluding closed History pins",
    async (grouping) => {
      setGroupBy(grouping);
      const openPin = inTeam("p-open");
      const closedPin = inTeam("p-closed");
      let sectionKey = "mine";
      if (grouping === "none") sectionKey = "all";
      else if (grouping === "kind") sectionKey = "tasks";
      else if (grouping === "environment") sectionKey = TEAM.environmentId;
      const unpinnedPersonal = mine("u-personal");
      const unpinnedTeam = inTeam("u-team");
      const unpinnedShared = sharedWithMe("u-shared");
      openTabs(
        [
          epicTab("p-open"),
          epicTab("u-personal"),
          epicTab("u-team"),
          epicTab("u-shared"),
        ],
        [openPin, unpinnedPersonal, unpinnedTeam, unpinnedShared],
        "u-personal",
      );
      setPinned([openPin, closedPin], {
        isPlaceholderData: false,
        version: "1",
      });

      await renderList(createOrganization(() => undefined));

      expect(sectionKeys()).toContain(sectionKey);
      expect(pinnedRowIds()).toEqual(["p-open"]);
      expect(
        document.querySelector('[data-task-list-row="p-closed"]'),
      ).toBeNull();
      const openRow = sectionOf(sectionKey).querySelector<HTMLElement>(
        '[data-task-list-row="p-open"][data-pinned="true"]',
      );
      if (openRow === null) throw new Error("missing pinned open row");
      const pinButton = within(openRow).getByTestId("task-list-row-pin");
      expect(pinButton.tagName).toBe("BUTTON");
      expect(pinButton.getAttribute("aria-pressed")).toBe("true");
      expect(pinButton.getAttribute("aria-label")).toBe(
        "Unpin p-open from top",
      );
      expect(openRow.textContent).toContain("Pinned, ");
      // Pinned open tabs remain closable so closing removes them from the sidebar while leaving them pinned in History.
      expect(within(openRow).getByTestId("tab-close-epic-p-open")).toBeTruthy();
      expect(
        sectionOf(sectionKey).querySelector(
          `[data-testid="section-pinned-divider-${sectionKey}"]`,
        ),
      ).toBeNull();
    },
  );

  it("keeps a split pair of a pinned task as one row in the unpinned slice without duplicating it and still offers Unpin in its context menu", async () => {
    const splitPin = mine("p-split");
    const partner = mine("partner");
    const pair = splitOf(epicTab("p-split"), epicTab("partner"));
    openItems([pair], [splitPin, partner], pair.id);
    warmEpic("p-split", []);
    setPinned([splitPin], { isPlaceholderData: false, version: "1" });

    await renderList(createOrganization(() => undefined));

    expect(pinnedRowIds()).toEqual([]);
    expect(rowsOf("tasks")).toEqual([["tasks", "tab-epic-p-split"]]);

    fireEvent.contextMenu(screen.getByTestId("tab-epic-p-split"));
    const pinItem = await screen.findByTestId("tab-pin-history-p-split");
    expect(pinItem.textContent).toBe("Unpin");
  });

  it("omits redundant people and environment marks on pinned team tabs under Environment grouping", async () => {
    setGroupBy("environment");
    const openTeamPin = inTeamByOther("p-team");
    const openTeamUnpinned = inTeam("u-team");
    openTabs(
      [epicTab("p-team"), epicTab("u-team")],
      [openTeamPin, openTeamUnpinned],
      "u-team",
    );
    setPinned([openTeamPin], {
      isPlaceholderData: false,
      version: "1",
    });

    await renderList(createOrganization(() => undefined));
    vi.useFakeTimers({ shouldAdvanceTime: true });

    const pinnedTeamRow = sectionOf(
      TEAM.environmentId,
    ).querySelector<HTMLElement>('[data-task-list-row="p-team"]');
    if (pinnedTeamRow === null) throw new Error("missing p-team row");
    expect(
      within(pinnedTeamRow).queryByTestId("task-list-row-people"),
    ).toBeNull();
    expect(
      within(sectionOf(TEAM.environmentId)).queryByTestId(
        "task-list-row-people",
      ),
    ).toBeNull();

    // The Environment heading already names this row's environment.
    const pinnedCard = hoverCardOf("p-team");
    expect(
      within(pinnedCard).queryByTestId("task-hover-card-environment"),
    ).toBeNull();
  });

  it("keeps factories in their own section before tasks", async () => {
    const f1 = mineFactory("f1");
    const t1 = mine("t1");
    const f2 = mineFactory("f2");
    openTabs([epicTab("t1"), epicTab("f1"), epicTab("f2")], [t1, f1, f2], "t1");
    setPinned([], { isPlaceholderData: false, version: "1" });

    await renderList(createOrganization(() => undefined));

    expect(sectionKeys()).toEqual(["factories", "tasks"]);
    expect(rowsOf("factories")).toEqual([
      ["factories", "tab-epic-f1"],
      ["factories", "tab-epic-f2"],
    ]);
    expect(rowsOf("tasks")).toEqual([["tasks", "tab-epic-t1"]]);
  });

  it("collapses a section completely when another section stays open, shows the fold mark for hidden working open pins, and counts only open rows", async () => {
    const factory = mineFactory("f-open");
    const activePin = mine("p-active");
    const workingPin = mine("p-working");
    const closedPin = mine("p-closed");
    openTabs(
      [epicTab("f-open"), epicTab("p-active"), epicTab("p-working")],
      [factory, activePin, workingPin],
      "p-active",
    );
    setPinned([activePin, workingPin, closedPin], {
      isPlaceholderData: false,
      version: "1",
    });
    __setAgentActivityStateForTests(
      { "p-working": { working: ["agent-1"], turn: ["agent-1"] } },
      "local",
      "connected",
    );
    useSideTabStripStore.setState({
      foldedSectionKeys: ["tasks"],
    });

    await renderList(createOrganization(() => undefined));

    const toggle = screen.getByRole("button", { name: "Tasks, 2" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.getAttribute("aria-describedby")).toBeTruthy();
    const describedBy = toggle.getAttribute("aria-describedby") ?? "";
    expect(document.getElementById(describedBy)?.textContent).toMatch(
      /working/i,
    );
    // Collapsed panel hides its entire body while keeping remaining panels collapsible.
    expect(screen.queryByTestId("tab-epic-p-active")).toBeNull();
    expect(screen.queryByTestId("tab-epic-p-working")).toBeNull();
    expect(screen.getByTestId("tab-epic-f-open")).toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: "Factories, 1" })
        .getAttribute("aria-expanded"),
    ).toBe("true");
  });

  it("marks a folded section Working only while an agent its task panel counts works, a child of a listed bot included", async () => {
    const pinned = mine("p-working");
    openTabs(
      [epicTab("p-working"), epicTab("p-other")],
      [pinned, mine("p-other")],
      "p-other",
    );
    setPinned([pinned], { isPlaceholderData: false, version: "1" });
    warmEpic("p-working", [
      chatProjection("bot", { chatKind: "bot" }),
      chatProjection("bot-child", { chatKind: "agent", parentId: "bot" }),
      chatProjection("gone", { chatKind: "bot", archivedAt: 5 }),
      chatProjection("gone-child", { chatKind: "agent", parentId: "gone" }),
    ]);
    useSideTabStripStore.setState({ foldedSectionKeys: ["tasks"] });
    await renderList(createOrganization(() => undefined));
    const toggle = screen.getByRole("button", { name: "Tasks, 2" });
    const work = (agents: string[]): void => {
      act(() => {
        __setAgentActivityStateForTests(
          { "p-working": { working: agents, turn: agents } },
          "local",
          "connected",
        );
      });
    };
    expect(toggle.getAttribute("aria-describedby")).toBeNull();

    work(["bot-child"]);
    const describedBy = toggle.getAttribute("aria-describedby") ?? "";
    expect(document.getElementById(describedBy)?.textContent).toBe("Working");

    work([]);
    expect(toggle.getAttribute("aria-describedby")).toBeNull();

    work(["gone-child"]);
    expect(toggle.getAttribute("aria-describedby")).toBeNull();
  });

  it("does not redraw a pinned row when the list redraws with nothing changed for it", async () => {
    const tasks = [mine("p-one"), mine("p-two")];
    const other = mine("u-other");
    const tabs = [epicTab("p-one"), epicTab("p-two"), epicTab("u-other")];
    openTabs(tabs, [...tasks, other], "u-other");
    setPinned(tasks, { isPlaceholderData: false, version: "1" });
    const { rerender } = await renderList(createOrganization(() => undefined));
    expect(pinnedRowIds()).toEqual(["p-one", "p-two"]);
    openTabs(
      [...tabs, epicTab("u-new")],
      [...tasks, other, mine("u-new")],
      "u-other",
    );
    drawnRows.length = 0;

    act(() => {
      rerender();
    });

    expect(screen.getByTestId("tab-epic-u-new")).toBeTruthy();
    expect(drawnRows).toContain("u-new");
    expect(drawnRows).not.toContain("p-one");
    expect(drawnRows).not.toContain("p-two");
  });

  it("counts only open rows in the header (excluding drafts and closed History pins) and puts open pins before unpinned tabs in visualOrderOf", async () => {
    const closedPin = mine("p-closed");
    const openPin = mine("p-open");
    const unpinned = mine("u1");
    const draft = draftTab("d1");
    openTabs(
      [epicTab("u1"), epicTab("p-open"), draft],
      [unpinned, openPin],
      "u1",
    );
    setPinned([closedPin, openPin], { isPlaceholderData: false, version: "1" });

    await renderList(createOrganization(() => undefined));

    // p-open + u1 = 2 (draft and closed History pin excluded).
    expect(screen.getByTestId("task-list-count").textContent).toBe("2");
    expect(useTabVisualOrderStore.getState().keys).toEqual([
      tabRefKey(refOf(epicTab("p-open"))),
      tabRefKey(refOf(epicTab("u1"))),
      tabRefKey(refOf(draft)),
    ]);
  });

  it("draws open pins from a saved copy before the live read answers, and returns them to the unpinned slice on E_HOST_UNSUPPORTED", async () => {
    const pinnedTask = mine("p1");
    const unpinnedTask = mine("u1");
    openTabs([epicTab("p1"), epicTab("u1")], [pinnedTask, unpinnedTask], "u1");
    setPinned([pinnedTask], { isPlaceholderData: true, version: "2" });

    const { rerender } = await renderList(createOrganization(() => undefined));

    expect(sectionKeys()).toEqual(["tasks"]);
    expect(pinnedRowIds()).toEqual(["p1"]);

    // Live read answers E_HOST_UNSUPPORTED -> no data, p1 returns to unpinned lane.
    pinnedState.data = undefined;
    pinnedState.isPlaceholderData = false;
    pinnedState.error = new HostRpcError({
      code: "E_HOST_UNSUPPORTED",
      message: "unsupported",
      requestId: "req-1",
      method: "epic.listPinned",
      fatalDetails: null,
    });
    rerender();

    expect(sectionKeys()).toEqual(["tasks"]);
    expect(pinnedRowIds()).toEqual([]);
    expect(rowsOf("tasks").map(([, id]) => id)).toEqual([
      "tab-epic-p1",
      "tab-epic-u1",
    ]);
  });

  it("moves open rows between pinned and unpinned slices via pending changes, stays put across refetch, and restores on failure", async () => {
    const p1 = mine("p1");
    const u1 = mine("u1");
    openTabs([epicTab("p1"), epicTab("u1")], [p1, u1], "u1");
    setPinned([p1], { isPlaceholderData: false, version: "1" });

    const { rerender } = await renderList(createOrganization(() => undefined));
    expect(pinnedRowIds()).toEqual(["p1"]);
    expect(rowsOf("tasks").map(([, id]) => id)).toEqual(["tab-epic-u1"]);

    // 1. Clicking Pin on u1 moves it into the pinned slice immediately.
    pinnedState.pendingChangesOverride = new Map([["u1", true]]);
    rerender();
    expect(pinnedRowIds()).toEqual(["p1", "u1"]);
    expect(sectionKeys()).toEqual(["tasks"]);

    // Refetch settles with u1 included and pending change clears -> stays put with no flicker.
    setPinned([p1, u1], { isPlaceholderData: false, version: "2" });
    pinnedState.pendingChangesOverride = new Map();
    rerender();
    expect(pinnedRowIds()).toEqual(["p1", "u1"]);
    expect(sectionKeys()).toEqual(["tasks"]);

    // 2. Clicking Unpin on p1 moves it back below immediately while keeping it open.
    pinnedState.pendingChangesOverride = new Map([["p1", false]]);
    rerender();
    expect(pinnedRowIds()).toEqual(["u1"]);
    expect(rowsOf("tasks").map(([, id]) => id)).toEqual(["tab-epic-p1"]);

    // Failed write clears pending change while list still contains p1 -> p1 returns to pinned slice.
    pinnedState.pendingChangesOverride = new Map();
    rerender();
    expect(pinnedRowIds()).toEqual(["p1", "u1"]);
    expect(sectionKeys()).toEqual(["tasks"]);
  });

  it("unpins an open pinned row when its right-side pin button is clicked, shows the Unpinned toast, and dispatches Undo", async () => {
    const lastPin = mine("p-last");
    const unpinned = mine("u1");
    openTabs([epicTab("p-last"), epicTab("u1")], [lastPin, unpinned], "u1");
    setPinned([lastPin], { isPlaceholderData: false, version: "1" });

    const requests: SetEpicPinnedRequest[] = [];
    let resolveUnpin: (response: SetEpicPinnedResponse) => void = () =>
      undefined;
    let notifyUnpinDispatched: () => void = () => undefined;
    const unpinDispatched = new Promise<void>((resolve) => {
      notifyUnpinDispatched = resolve;
    });
    let notifyUndoDispatched: () => void = () => undefined;
    const undoDispatched = new Promise<void>((resolve) => {
      notifyUndoDispatched = resolve;
    });
    pinnedState.setPinnedHandler = (request) => {
      requests.push(request);
      if (!request.pinned) {
        notifyUnpinDispatched();
        return new Promise<SetEpicPinnedResponse>((resolve) => {
          resolveUnpin = resolve;
        });
      }
      notifyUndoDispatched();
      return { pinned: true };
    };

    await renderList(createOrganization(() => undefined));
    expect(pinnedRowIds()).toEqual(["p-last"]);

    const pinRow = document.querySelector<HTMLElement>(
      '[data-task-list-row="p-last"][data-pinned="true"]',
    );
    if (pinRow === null) throw new Error("missing p-last pinned row");
    const pinButton = within(pinRow).getByTestId("task-list-row-pin");
    fireEvent.click(pinButton);

    await unpinDispatched;
    // The real pending change moves the open tab out of the pinned slice into the unpinned lane while RPC is in flight.
    await waitFor(() => expect(pinnedRowIds()).toEqual([]));
    expect(rowsOf("tasks").map(([, id]) => id)).toEqual([
      "tab-epic-p-last",
      "tab-epic-u1",
    ]);
    expect(requests).toEqual([{ epicId: "p-last", pinned: false }]);

    act(() => {
      resolveUnpin({ pinned: false });
    });

    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));

    const [message, options] = vi.mocked(toast.success).mock.calls[0] ?? [];
    expect(message).toBe("Unpinned \u201Cp-last\u201D");
    const action = options?.action;
    if (!isToastAction(action)) {
      throw new Error("expected Undo action on toast.success");
    }
    expect(action.label).toBe("Undo");
    act(() => {
      action.onClick();
    });

    await undoDispatched;
    expect(requests).toEqual([
      { epicId: "p-last", pinned: false },
      { epicId: "p-last", pinned: true },
    ]);
  });

  it("closes an open pinned tab without calling epic.setPinned, removing it from the sidebar and dropping an empty section", async () => {
    const pinnedFactory = mineFactory("f-pin");
    const unpinnedTask = mine("u1");
    const requests: SetEpicPinnedRequest[] = [];
    pinnedState.setPinnedHandler = (request) => {
      requests.push(request);
      return { pinned: request.pinned };
    };
    openTabs(
      [epicTab("f-pin"), epicTab("u1")],
      [pinnedFactory, unpinnedTask],
      "u1",
    );
    setPinned([pinnedFactory], { isPlaceholderData: false, version: "1" });

    const { rerender } = await renderList(createOrganization(() => undefined));
    expect(sectionKeys()).toEqual(["factories", "tasks"]);
    expect(pinnedRowIds()).toEqual(["f-pin"]);

    // Closing the pinned factory tab removes it from the sidebar and drops the empty Factories section without unpinning.
    const closeBtn = screen.getByTestId("tab-close-epic-f-pin");
    fireEvent.click(closeBtn);
    openTabs([epicTab("u1")], [unpinnedTask], "u1");
    rerender();

    expect(requests).toEqual([]);
    expect(pinnedRowIds()).toEqual([]);
    expect(sectionKeys()).toEqual(["tasks"]);
  });

  it("keeps a duplicated pinned open tab drawn below Pinned, prefers the active duplicate in Pinned, counts both, includes both in visualOrderOf, and offers Unpin on the duplicate below", async () => {
    const dupTask = mine("p-dup");
    const unpinned = mine("u1");
    const dupTab1 = {
      ...epicTab("p-dup"),
      id: "dup-1",
      route: "/epics/p-dup/dup-1",
    };
    const dupTab2 = {
      ...epicTab("p-dup"),
      id: "dup-2",
      route: "/epics/p-dup/dup-2",
    };
    const u1Tab = epicTab("u1");
    const dupItem1: HeaderStripItem = {
      kind: "tab",
      id: tabItemId({ kind: "epic", id: dupTab1.id }),
      tab: dupTab1,
    };
    const dupItem2: HeaderStripItem = {
      kind: "tab",
      id: tabItemId({ kind: "epic", id: dupTab2.id }),
      tab: dupTab2,
    };
    const u1Item: HeaderStripItem = {
      kind: "tab",
      id: tabItemId(refOf(u1Tab)),
      tab: u1Tab,
    };
    setPinned([dupTask], { isPlaceholderData: false, version: "1" });

    // 1. When the second duplicate is active, Pinned draws dup-2 and dup-1 stays below.
    openItems([dupItem1, dupItem2, u1Item], [dupTask, unpinned], dupItem2.id);
    const { rerender } = await renderList(createOrganization(() => undefined));

    expect(sectionKeys()).toEqual(["tasks"]);
    expect(
      within(sectionOf("tasks")).getByTestId("tab-epic-dup-2"),
    ).toBeTruthy();
    expect(
      within(sectionOf("tasks")).getByTestId("tab-epic-dup-1"),
    ).toBeTruthy();
    expect(rowsOf("tasks")).toEqual([
      ["tasks", "tab-epic-dup-1"],
      ["tasks", "tab-epic-u1"],
    ]);
    // Both duplicate open tabs + u1 = 3.
    expect(screen.getByTestId("task-list-count").textContent).toBe("3");
    // visualOrderOf includes both duplicates: active dup-2 in Pinned first, then dup-1 and u1 below.
    expect(useTabVisualOrderStore.getState().keys).toEqual([
      tabRefKey({ kind: "epic", id: "dup-2" }),
      tabRefKey({ kind: "epic", id: "dup-1" }),
      tabRefKey(refOf(u1Tab)),
    ]);

    // Right-clicking the duplicate tab below still offers Unpin.
    const belowDuplicate = within(sectionOf("tasks")).getByTestId(
      "tab-epic-dup-1",
    );
    fireEvent.contextMenu(belowDuplicate);
    const pinItem = await screen.findByTestId("tab-pin-history-dup-1");
    expect(pinItem.textContent).toBe("Unpin");
    expect(pinItem.getAttribute("aria-disabled")).toBeNull();

    // 2. When neither duplicate is active, Pinned falls back to the first (dup-1) and dup-2 stays below.
    openItems([dupItem1, dupItem2, u1Item], [dupTask, unpinned], u1Item.id);
    rerender();

    expect(
      within(sectionOf("tasks")).getByTestId("tab-epic-dup-1"),
    ).toBeTruthy();
    expect(rowsOf("tasks")).toEqual([
      ["tasks", "tab-epic-dup-2"],
      ["tasks", "tab-epic-u1"],
    ]);
  });

  it("keeps a foreign-owned cloud pin shared with Team A in Shared across closed → open → closed on an @1.5 context peer", async () => {
    setGroupBy("environment");
    const foreignOrgSharedPin: ListTaskLight = {
      epic: {
        light: {
          id: "p-foreign",
          title: "Foreign pin",
          initialUserPrompt: "",
          ticketCount: 0,
          specCount: 0,
          storyCount: 0,
          reviewCount: 0,
          status: "draft",
          createdAt: 0,
          updatedAt: 0,
          createdBy: OTHER,
          version: "1.0.0",
        },
        permission: {
          role: "editor",
          accessType: "organization",
          userId: VIEWER,
          organizationId: TEAM.ownerId,
          grantedBy: OTHER,
          grantedAt: 0,
        },
        repos: [],
        workspaces: [],
        roomInfo: null,
      },
      pinned: true,
      home: "cloud",
      kind: "task",
      ownerEnvironmentId: "env-foreign",
    };
    const openTeam = inTeam("u-team");
    // Beyond the loaded list: p-foreign is present in pinnedData only.
    openTabs([epicTab("u-team")], [openTeam], "u-team");
    setPinned([foreignOrgSharedPin], {
      isPlaceholderData: false,
      version: "1",
    });

    const { rerender } = await renderList(createOrganization(() => undefined));

    // 1. Closed: does not appear in the sidebar (stays pinned in History only).
    expect(sectionKeys()).toEqual([TEAM.environmentId]);
    expect(
      document.querySelector('[data-task-list-row="p-foreign"]'),
    ).toBeNull();

    // 2. Open on a pre-@1.6 peer: context omits `ownerEnvironmentIdByTaskId`
    // and strips `ownerEnvironmentId`, leaving only the Team A org grant,
    // while `withCloudPinPlacement` preserves the explicit foreign owner -> Shared.
    const { ownerEnvironmentId: _stripped, ...pre16Task } = foreignOrgSharedPin;
    act(() => {
      useHostLocalTasksStore.getState().report(
        VIEWER,
        HOST_A,
        hostTaskReadsOf({
          tasks: {
            "p-foreign": { status: "found", task: pre16Task },
          },
          taskKindByTaskId: { "p-foreign": { kind: "task" } },
          localHomedTaskIds: [],
        }),
      );
    });
    openTabs(
      [epicTab("u-team"), epicTab("p-foreign")],
      [openTeam],
      "p-foreign",
    );
    rerender();

    expect(sectionKeys()).toEqual([TEAM.environmentId, "shared"]);
    expect(
      within(sectionOf("shared")).getByTestId("tab-epic-p-foreign"),
    ).toBeTruthy();
    expect(
      within(sectionOf(TEAM.environmentId)).queryByTestId("tab-epic-p-foreign"),
    ).toBeNull();

    // Environment metadata (`environmentSections`) also keeps p-foreign Shared
    // under kind grouping: u-team shows "acme", while p-foreign has the people
    // mark and no team environment label.
    setGroupBy("kind");
    rerender();
    expect(
      within(screen.getByTestId("tab-epic-p-foreign")).getByTestId(
        "task-list-row-people",
      ),
    ).toBeTruthy();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const foreignCard = hoverCardOf("p-foreign");
    expect(
      within(foreignCard).queryByTestId("task-hover-card-environment"),
    ).toBeNull();
    const foreignTrigger = document.querySelector<HTMLElement>(
      '[data-task-list-row="p-foreign"]',
    );
    if (foreignTrigger === null) {
      throw new Error("no hover trigger for p-foreign");
    }
    fireEvent.pointerLeave(foreignTrigger, { pointerType: "mouse" });
    fireEvent.mouseLeave(foreignTrigger);
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    const teamCard = hoverCardOf("u-team");
    expect(
      within(teamCard).getByTestId("task-hover-card-environment").textContent,
    ).toBe("acme");
    vi.useRealTimers();

    // 3. Closed again: removed from the sidebar and Shared disappears because no open shared tab remains.
    setGroupBy("environment");
    openTabs([epicTab("u-team")], [openTeam], "u-team");
    rerender();

    expect(sectionKeys()).toEqual([TEAM.environmentId]);
    expect(
      document.querySelector('[data-task-list-row="p-foreign"]'),
    ).toBeNull();
  });

  it("draws no people icon on the person's own task when only an @1.5 host answers for it", async () => {
    setGroupBy("kind");
    setPinned([], { isPlaceholderData: false, version: "1" });
    openTabs([epicTab("u-own")], [], "u-own");
    useHostLocalTasksStore.getState().report(
      VIEWER,
      HOST_A,
      hostTaskReadsOf({
        tasks: { "u-own": { status: "found", task: mine("u-own") } },
        taskKindByTaskId: { "u-own": { kind: "task" } },
        localHomedTaskIds: [],
      }),
    );

    const { rerender } = await renderList(createOrganization(() => undefined));

    expect(screen.getByTestId("tab-epic-u-own")).toBeTruthy();
    expect(screen.queryByTestId("task-list-row-people")).toBeNull();

    setGroupBy("environment");
    rerender();
    expect(sectionKeys()).toEqual([TASK_LIST_PERSONAL_ID]);
  });

  it("keeps an open task's place and people icon while its host has not yet answered for a task the listing dropped", async () => {
    setGroupBy("environment");
    setPinned([], { isPlaceholderData: false, version: "1" });
    openTabs([epicTab("u-team")], [inTeam("u-team")], "u-team");
    const { rerender } = await renderList(createOrganization(() => undefined));
    expect(sectionKeys()).toEqual([TEAM.environmentId]);

    openTabs([epicTab("u-team")], [], "u-team");
    rerender();
    expect(sectionKeys()).toEqual([TEAM.environmentId]);
    setGroupBy("kind");
    rerender();
    expect(screen.getByTestId("task-list-row-people")).toBeTruthy();

    act(() => {
      useHostLocalTasksStore.getState().report(
        VIEWER,
        HOST_A,
        hostTaskReadsOf({
          tasks: { "u-team": { status: "found", task: mine("u-team") } },
          taskKindByTaskId: { "u-team": { kind: "task" } },
          ownerEnvironmentIdByTaskId: {},
          localHomedTaskIds: [],
        }),
      );
    });
    rerender();
    expect(screen.queryByTestId("task-list-row-people")).toBeNull();
  });

  it("shows spinning dots and disables the pin button while a pin write is pending, keeping its label", async () => {
    const pinnedTask = mine("p-pending");
    openTabs([epicTab("p-pending")], [pinnedTask], "p-pending");
    setPinned([pinnedTask], { isPlaceholderData: false, version: "1" });
    pinnedState.pendingChangesOverride = new Map([["p-pending", true]]);

    await renderList(createOrganization(() => undefined));

    const pinRow = document.querySelector<HTMLElement>(
      '[data-task-list-row="p-pending"][data-pinned="true"]',
    );
    if (pinRow === null) throw new Error("missing p-pending pinned row");
    const pinButton = within(pinRow).getByTestId("task-list-row-pin");
    expect(pinButton.hasAttribute("disabled")).toBe(true);
    expect(pinButton.getAttribute("aria-label")).toBe(
      "Unpin p-pending from top",
    );
    expect(pinButton.querySelector("svg")).toBeNull();
    expect(pinButton.querySelector('[aria-hidden="true"]')).not.toBeNull();
  });

  it("keeps each unpin confirmation when two pinned rows are unpinned together", async () => {
    const first = mine("pin-overlap-a");
    const second = mine("pin-overlap-b");
    openTabs(
      [epicTab("pin-overlap-a"), epicTab("pin-overlap-b")],
      [first, second],
      "pin-overlap-a",
    );
    setPinned([first, second], { isPlaceholderData: false, version: "1" });
    const completions: Array<(response: SetEpicPinnedResponse) => void> = [];
    pinnedState.setPinnedHandler = () =>
      new Promise((resolve) => {
        completions.push(resolve);
      });
    await renderList(createOrganization(() => undefined));

    for (const id of ["pin-overlap-a", "pin-overlap-b"]) {
      const row = document.querySelector<HTMLElement>(
        `[data-task-list-row="${id}"][data-pinned="true"]`,
      );
      if (row === null) throw new Error(`missing pinned row ${id}`);
      fireEvent.click(within(row).getByTestId("task-list-row-pin"));
    }
    await waitFor(() => expect(completions).toHaveLength(2));

    act(() => {
      completions[1]({ pinned: false });
      completions[0]({ pinned: false });
    });

    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(2));
    const confirmations = vi
      .mocked(toast.success)
      .mock.calls.map(([message, options]) => {
        const action = options?.action;
        return [message, isToastAction(action) ? action.label : null];
      });
    expect(confirmations).toEqual(
      expect.arrayContaining([
        ["Unpinned “pin-overlap-a”", "Undo"],
        ["Unpinned “pin-overlap-b”", "Undo"],
      ]),
    );
  });

  it("re-reveals the active unpinned row when a sibling is pinned above it or a preceding section unfolds", async () => {
    const factory1 = mineFactory("f-1");
    const taskActive = mine("u-active");
    const taskSibling = mine("u-sibling");
    setGroupBy("kind");
    openTabs(
      [epicTab("f-1"), epicTab("u-active"), epicTab("u-sibling")],
      [factory1, taskActive, taskSibling],
      "u-active",
    );
    setPinned([], { isPlaceholderData: false, version: "1" });

    const { rerender } = await renderList(createOrganization(() => undefined));

    const activeRow = document.querySelector<HTMLElement>(
      '[data-task-list-row="u-active"]',
    );
    const scroller =
      activeRow?.closest<HTMLElement>("[data-strip-section-scroll]") ??
      screen.getByTestId("header-tab-strip-scroll");
    if (activeRow === null) throw new Error("missing u-active row");
    const stripSection = activeRow.closest<HTMLElement>("[data-strip-section]");
    let member: HTMLElement | null = activeRow;
    while (member !== null && member.parentElement !== stripSection) {
      member = member.parentElement;
    }
    if (member === null) throw new Error("missing strip member for u-active");

    const makeRect = (top: number, height: number): DOMRect => ({
      top,
      bottom: top + height,
      left: 0,
      right: 220,
      width: 220,
      height,
      x: 0,
      y: top,
      toJSON: () => ({}),
    });

    vi.spyOn(scroller, "getBoundingClientRect").mockReturnValue(
      makeRect(0, 100),
    );
    const rowRectSpy = vi
      .spyOn(member, "getBoundingClientRect")
      .mockReturnValue(makeRect(20, 32));
    scroller.scrollTop = 0;

    // 1. Pin u-sibling above u-active: u-active's unpinned rowIndex stays 0,
    //    while pinnedEntries.length grows 0 -> 1 and pushes u-active below the viewport.
    rowRectSpy.mockReturnValue(makeRect(110, 32));
    setPinned([taskSibling], { isPlaceholderData: false, version: "2" });
    rerender();
    expect(scroller.scrollTop).toBeGreaterThan(0);

    // 2. Unfold the preceding Factories section: the open tabs, the active one
    //    and its own index all stay the same.
    act(() => {
      useSideTabStripStore.getState().setSectionFolded("factories", true);
    });
    scroller.scrollTop = 0;
    rowRectSpy.mockReturnValue(makeRect(120, 32));
    act(() => {
      useSideTabStripStore.getState().setSectionFolded("factories", false);
    });
    expect(scroller.scrollTop).toBeGreaterThan(0);
  });
});

function isToastAction(
  value: unknown,
): value is { readonly label: unknown; readonly onClick: () => void } {
  return (
    typeof value === "object" &&
    value !== null &&
    "label" in value &&
    "onClick" in value &&
    typeof value.onClick === "function"
  );
}

import { StrictMode, type ReactNode } from "react";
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
import { EMPTY_NOTIFICATION_INDICATOR_STATE } from "@/stores/notifications/notification-indicator-state";
import {
  OrganizationContext,
  type OrganizationContextValue,
} from "@/hooks/organization/organization-context";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { NotificationFeedModeContext } from "@/lib/notifications/notification-feed-mode-context";
import {
  __resetAgentActivityStoreForTests,
  __setAgentActivityStateForTests,
} from "@/stores/agent-activity-store";
import { useSideTabStripStore } from "@/stores/layout/side-tab-strip-store";
import { tabItemId, tabRefKey } from "@/stores/tabs/layout";
import type { HeaderStripItem } from "@/stores/tabs/use-header-tabs";
import { useTabVisualOrderStore } from "@/stores/tabs/tab-visual-order-store";
import { TaskList } from "../task-list";
import {
  TASK_LIST_PINNED_KEY,
  type TaskListGroupBy,
} from "../task-list-grouping";
import { coolAllEpics, warmEpic } from "./warm-epic-fixture";
import {
  HOST_A,
  TEAM,
  VIEWER,
  computerEntry,
  controller,
  draftTab,
  epicTab,
  inTeam,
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
    sectionOf(TASK_LIST_PINNED_KEY).querySelectorAll<HTMLElement>(
      "[data-task-list-row]",
    ),
  ).map((element) => element.getAttribute("data-task-list-row") ?? "");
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
  queryClient.clear();
  indicatorStore.setState({ epics: {}, chats: {} });
  useTabVisualOrderStore.setState({ keys: null });
  vi.useRealTimers();
});

describe("TaskList Pinned block", () => {
  it.each<TaskListGroupBy>(["none", "environment", "ownership"])(
    "places Pinned first under %s grouping and never repeats a pinned open task below",
    async (grouping) => {
      setGroupBy(grouping);
      const openPin = mine("p-open");
      const closedPin = inTeam("p-closed");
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

      expect(sectionKeys()[0]).toBe(TASK_LIST_PINNED_KEY);
      expect(pinnedRowIds()).toEqual(["p-open", "p-closed"]);
      // Pinned rows never carry strip drag attributes or repeat below.
      expect(
        sectionOf(TASK_LIST_PINNED_KEY).querySelector("[data-strip-item-id]"),
      ).toBeNull();
      expect(
        document.querySelectorAll('[data-task-list-row="p-open"]'),
      ).toHaveLength(1);
    },
  );

  it("draws a task open only inside a split pair as a closed row in Pinned (no close button, TaskCardStatus handles tabId: null) while keeping the pair below", async () => {
    const splitPin = mine("p-split");
    const partner = mine("partner");
    const pair = splitOf(epicTab("p-split"), epicTab("partner"));
    openItems([pair], [splitPin, partner], pair.id);
    // Warm the epic so TaskHoverCard takes OpenTaskCard and renders real TaskCardStatus with tabId: null.
    warmEpic("p-split", []);
    setPinned([splitPin], { isPlaceholderData: false, version: "1" });

    await renderList(createOrganization(() => undefined));
    vi.useFakeTimers({ shouldAdvanceTime: true });

    expect(pinnedRowIds()).toEqual(["p-split"]);
    expect(screen.getByTestId("pinned-task-row-p-split")).toBeTruthy();
    expect(rowsOf("all")).toEqual([["all", "tab-epic-p-split"]]);

    const card = hoverCardOf("p-split");
    expect(within(card).getByText("p-split")).toBeTruthy();
    expect(within(card).queryByTestId("task-hover-card-status")).toBeNull();
    expect(within(card).queryByRole("button", { name: /^Close/ })).toBeNull();
  });

  it("keeps a split-only pin and its split row in sync as the task reply is read", async () => {
    const splitPin = mine("p-split");
    const partner = mine("partner");
    const pair = splitOf(epicTab("p-split"), epicTab("partner"));
    openItems([pair], [splitPin, partner], pair.id);
    warmEpic("p-split", []);
    setPinned([splitPin], { isPlaceholderData: false, version: "1" });
    indicatorStore.setState({
      epics: {
        "p-split": {
          ...EMPTY_NOTIFICATION_INDICATOR_STATE,
          pendingFork: false,
          unreadDone: true,
          unreadCount: 0,
        },
      },
      chats: {},
    });

    const { rerender } = await renderList(createOrganization(() => undefined));
    const pinnedTitle = (): HTMLElement => {
      const title = screen
        .getByTestId("pinned-task-row-p-split")
        .querySelector<HTMLElement>('[data-testid="task-list-row-name"]');
      if (title === null) throw new Error("pinned task title is missing");
      return title;
    };
    const splitTitle = (): HTMLElement =>
      within(screen.getByTestId("tab-epic-p-split")).getByTestId(
        "side-tab-title",
      );

    expect(pinnedTitle().textContent).toContain(", unread");
    expect(splitTitle().textContent).toContain(", unread");
    expect(pinnedTitle().className).toContain("font-bold");
    expect(pinnedTitle().className).not.toContain("font-semibold");
    expect(splitTitle().className).toContain("font-bold");
    expect(splitTitle().className).not.toContain("font-semibold");

    act(() => {
      indicatorStore.setState({ epics: {}, chats: {} });
    });
    rerender();
    expect(pinnedTitle().textContent).not.toContain(", unread");
    expect(splitTitle().textContent).not.toContain(", unread");
    expect(pinnedTitle().className).not.toContain("font-bold");
    expect(pinnedTitle().className).not.toContain("font-semibold");
    expect(splitTitle().className).not.toContain("font-bold");
    expect(splitTitle().className).not.toContain("font-semibold");
  });

  it("shows people mark and environment name on closed pinned rows even under Environment grouping, and registers only cloud closed pins with organization context", async () => {
    setGroupBy("environment");
    const closedTeamPin = inTeam("p-team");
    const closedLocalPin: ListTaskLight = { ...mine("p-local"), home: "local" };
    const openTeamUnpinned = inTeam("u-team");
    openTabs([epicTab("u-team")], [openTeamUnpinned], "u-team");
    setPinned([closedTeamPin, closedLocalPin], {
      isPlaceholderData: false,
      version: "1",
    });
    const registeredBatches: (readonly string[])[] = [];

    await renderList(
      createOrganization((ids) => {
        registeredBatches.push(ids);
      }),
    );
    vi.useFakeTimers({ shouldAdvanceTime: true });

    const pinnedTeamRow = screen.getByTestId("pinned-task-row-p-team");
    expect(
      within(pinnedTeamRow).getByTestId("task-list-row-people"),
    ).toBeTruthy();
    // The unpinned open team task under the acme heading has no people mark.
    expect(
      within(sectionOf(TEAM.environmentId)).queryByTestId(
        "task-list-row-people",
      ),
    ).toBeNull();

    // Closed pinned row names its environment on its hover card under Environment.
    const pinnedCard = hoverCardOf("p-team");
    expect(
      within(pinnedCard).getByTestId("task-hover-card-environment").textContent,
    ).toBe("acme");

    // Local-home closed pin is skipped when registering cloud tasks with OrganizationContext.
    const registeredIds = registeredBatches.flat();
    expect(registeredIds).toContain("p-team");
    expect(registeredIds).not.toContain("p-local");
  });

  it("keeps factories in order among tasks with no separate factories lane", async () => {
    const f1 = mineFactory("f1");
    const t1 = mine("t1");
    const f2 = mineFactory("f2");
    openTabs([epicTab("t1"), epicTab("f1"), epicTab("f2")], [t1, f1, f2], "t1");
    setPinned([], { isPlaceholderData: false, version: "1" });

    await renderList(createOrganization(() => undefined));

    expect(sectionKeys()).toEqual(["all"]);
    expect(rowsOf("all")).toEqual([
      ["all", "tab-epic-t1"],
      ["all", "tab-epic-f1"],
      ["all", "tab-epic-f2"],
    ]);
  });

  it("folds Pinned keeping only the active open pinned row visible, shows the fold mark for hidden working open pins, and counts all pinned rows", async () => {
    const activePin = mine("p-active");
    const workingPin = mine("p-working");
    const closedPin = mine("p-closed");
    openTabs(
      [epicTab("p-active"), epicTab("p-working")],
      [activePin, workingPin],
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
      foldedSectionKeys: [TASK_LIST_PINNED_KEY],
    });

    await renderList(createOrganization(() => undefined));

    const toggle = screen.getByRole("button", { name: "Pinned, 3" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.getAttribute("aria-describedby")).toBeTruthy();
    const describedBy = toggle.getAttribute("aria-describedby") ?? "";
    expect(document.getElementById(describedBy)?.textContent).toMatch(
      /working/i,
    );
    expect(pinnedRowIds()).toEqual(["p-active"]);
  });

  it("counts closed pinned rows in the header (excluding drafts) and skips closed pinned rows in visualOrderOf", async () => {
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

    // p-closed + p-open + u1 = 3 (draft excluded).
    expect(screen.getByTestId("task-list-count").textContent).toBe("3");
    // Open pinned tab comes before unpinned tabs; closed pinned row is skipped.
    expect(useTabVisualOrderStore.getState().keys).toEqual([
      tabRefKey(refOf(epicTab("p-open"))),
      tabRefKey(refOf(epicTab("u1"))),
      tabRefKey(refOf(draft)),
    ]);
  });

  it("draws Pinned from a saved copy before the live read answers, and removes the block on E_HOST_UNSUPPORTED", async () => {
    const pinnedTask = mine("p1");
    const unpinnedTask = mine("u1");
    openTabs([epicTab("p1"), epicTab("u1")], [pinnedTask, unpinnedTask], "u1");
    setPinned([pinnedTask], { isPlaceholderData: true, version: "2" });

    const { rerender } = await renderList(createOrganization(() => undefined));

    expect(sectionKeys()).toEqual([TASK_LIST_PINNED_KEY, "all"]);
    expect(pinnedRowIds()).toEqual(["p1"]);

    // Live read answers E_HOST_UNSUPPORTED -> no data, block disappears, p1 returns below.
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

    expect(sectionKeys()).toEqual(["all"]);
    expect(rowsOf("all").map(([, id]) => id)).toEqual([
      "tab-epic-p1",
      "tab-epic-u1",
    ]);
  });

  it("moves rows on pin/unpin clicks via pending changes, stays put across refetch, and restores on failure", async () => {
    const p1 = mine("p1");
    const u1 = mine("u1");
    openTabs([epicTab("p1"), epicTab("u1")], [p1, u1], "u1");
    setPinned([p1], { isPlaceholderData: false, version: "1" });

    const { rerender } = await renderList(createOrganization(() => undefined));
    expect(pinnedRowIds()).toEqual(["p1"]);
    expect(rowsOf("all").map(([, id]) => id)).toEqual(["tab-epic-u1"]);

    // 1. Clicking Pin on u1 moves it into Pinned immediately.
    pinnedState.pendingChangesOverride = new Map([["u1", true]]);
    rerender();
    expect(pinnedRowIds()).toEqual(["p1", "u1"]);
    expect(sectionKeys()).toEqual([TASK_LIST_PINNED_KEY]);

    // Refetch settles with u1 included and pending change clears -> stays put with no flicker.
    setPinned([p1, u1], { isPlaceholderData: false, version: "2" });
    pinnedState.pendingChangesOverride = new Map();
    rerender();
    expect(pinnedRowIds()).toEqual(["p1", "u1"]);
    expect(sectionKeys()).toEqual([TASK_LIST_PINNED_KEY]);

    // 2. Clicking Unpin on p1 moves it back below immediately.
    pinnedState.pendingChangesOverride = new Map([["p1", false]]);
    rerender();
    expect(pinnedRowIds()).toEqual(["u1"]);
    expect(rowsOf("all").map(([, id]) => id)).toEqual(["tab-epic-p1"]);

    // Failed write clears pending change while list still contains p1 -> p1 returns to Pinned.
    pinnedState.pendingChangesOverride = new Map();
    rerender();
    expect(pinnedRowIds()).toEqual(["p1", "u1"]);
    expect(sectionKeys()).toEqual([TASK_LIST_PINNED_KEY]);
  });

  it("shows the Unpinned toast and dispatches Undo when unpinning the last closed pinned row unmounts both the row and PinnedSectionBlock", async () => {
    const lastPin = mine("p-last");
    const unpinned = mine("u1");
    openTabs([epicTab("u1")], [unpinned], "u1");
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
    expect(sectionKeys()).toEqual([TASK_LIST_PINNED_KEY, "all"]);

    const closedRow = screen.getByTestId("pinned-task-row-p-last");
    expect(
      closedRow.querySelector('[data-testid="task-list-row-name"]')
        ?.textContent,
    ).not.toContain(", unread");
    expect(
      closedRow
        .querySelector('[data-testid="task-list-row-name"]')
        ?.classList.contains("font-bold"),
    ).toBe(false);
    fireEvent.contextMenu(closedRow);
    const unpinItem = await screen.findByTestId("pinned-row-unpin-p-last");
    fireEvent.click(unpinItem);

    await unpinDispatched;
    // The real pending change unmounts both PinnedTaskRow and PinnedSectionBlock while RPC is in flight.
    await waitFor(() => expect(sectionKeys()).toEqual(["all"]));
    expect(screen.queryByTestId("pinned-task-row-p-last")).toBeNull();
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

    expect(sectionKeys()).toEqual([TASK_LIST_PINNED_KEY, "all"]);
    expect(
      within(sectionOf(TASK_LIST_PINNED_KEY)).getByTestId("tab-epic-dup-2"),
    ).toBeTruthy();
    expect(
      within(sectionOf(TASK_LIST_PINNED_KEY)).queryByTestId("tab-epic-dup-1"),
    ).toBeNull();
    expect(rowsOf("all")).toEqual([
      ["all", "tab-epic-dup-1"],
      ["all", "tab-epic-u1"],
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
    const belowDuplicate = within(sectionOf("all")).getByTestId(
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
      within(sectionOf(TASK_LIST_PINNED_KEY)).getByTestId("tab-epic-dup-1"),
    ).toBeTruthy();
    expect(rowsOf("all")).toEqual([
      ["all", "tab-epic-dup-2"],
      ["all", "tab-epic-u1"],
    ]);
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

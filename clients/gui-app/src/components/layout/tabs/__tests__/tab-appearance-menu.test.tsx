import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  QueryClient,
  QueryClientProvider,
  type QueryFunctionContext,
  queryOptions,
  useQuery,
} from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import {
  isFoundTaskContext,
  type GetTaskContextsResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { OrganizationView } from "@traycer/protocol/host/organization/contracts";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { TabAppearanceMenu } from "../tab-appearance-menu";
import { TabGroupChip } from "../tab-group-chip";
import { useGroupEditorStore } from "@/stores/tabs/group-editor-store";
import { useTabsStore } from "@/stores/tabs/store";
import type { HeaderTab } from "@/stores/tabs/types";
import type { OrganizationContextValue } from "@/hooks/organization/organization-context";
import { organizationViewSource } from "@/__tests__/organization-view-source";
import {
  findCachedTaskContext,
  markTaskContextAnswer,
  singleTaskReadLoss,
} from "@/lib/cloud-epic-tasks-query/cache";
import type {
  EpicTaskContexts,
  UseEpicGetTaskContextsOptions,
} from "@/hooks/epic/use-epic-get-task-contexts-query";
import {
  hostQueryKeys,
  openTaskContextReadKey,
} from "@/lib/query-keys/host-query-keys";
import { recordPublications } from "@/lib/test-support/held-query-reads";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  recordTaskLoss,
  taskLossFor,
  useTaskLossRegister,
} from "@/stores/epics/task-loss-register-store";
import type { HistoryListedTask } from "@/lib/history-composition/history-row-peer";
import {
  directHistoryGrant,
  taskContextsAt14,
  type TaskContextScenarioAt14,
} from "@/lib/history-composition/test-support/history-wire-fixtures";

interface OrganizationFixtureState {
  organization: OrganizationContextValue | null;
  taskRecordClient: HostClient<HostRpcRegistry> | null;
  readonly listeners: Set<() => void>;
  loadTaskContext: Mock<() => Promise<GetTaskContextsResponse>>;
  taskContextRequestSignal: AbortSignal | null;
  onTaskContextRequest: (() => void) | null;
}

const navigation = vi.hoisted(() => ({ navigate: vi.fn(), open: vi.fn() }));
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => navigation.navigate,
}));
vi.mock("@/lib/tab-navigation", () => ({
  navigateToTabIntent: navigation.open,
}));
vi.mock("@/lib/commands/actions/new-epic", () => ({
  openNewEpicIntent: () => ({ kind: "new-epic" }),
}));
const organizationState = vi.hoisted((): OrganizationFixtureState => ({
  organization: null,
  taskRecordClient: null,
  listeners: new Set(),
  loadTaskContext: vi.fn<() => Promise<GetTaskContextsResponse>>(),
  taskContextRequestSignal: null,
  onTaskContextRequest: null,
}));
vi.mock("@/lib/host", async (load) => {
  const actual = await load<typeof import("@/lib/host")>();
  return {
    ...actual,
    useHostClient: () => organizationState.taskRecordClient,
  };
});
vi.mock("@/hooks/organization/organization-context", async (load) => {
  const actual =
    await load<typeof import("@/hooks/organization/organization-context")>();
  const { organizationViewHookOverrides } =
    await import("@/__tests__/organization-view-source");
  return {
    ...actual,
    useOrganization: () =>
      useSyncExternalStore(
        (listener) => {
          organizationState.listeners.add(listener);
          return () => organizationState.listeners.delete(listener);
        },
        () => organizationState.organization,
      ),
    useOrganizationTasks: () => organizationState.organization,
    ...organizationViewHookOverrides(
      () => organizationState.organization?.readView(),
      actual.taskOrganization,
    ),
  };
});
vi.mock("@/hooks/epic/use-epic-get-task-contexts-query", () => ({
  useEpicGetTaskContextsForClient: (
    client: HostClient<HostRpcRegistry> | null,
    taskIds: readonly string[],
    userId: string | null,
    options: UseEpicGetTaskContextsOptions,
  ): EpicTaskContexts =>
    useTaskContextsQuery(
      client?.getActiveHostId() ?? "unknown-host",
      taskIds,
      userId,
      options,
    ),
}));

async function requestTaskContext({
  signal,
  queryKey,
}: QueryFunctionContext): Promise<GetTaskContextsResponse> {
  const loss = singleTaskReadLoss(queryKey);
  organizationState.taskContextRequestSignal = signal;
  organizationState.onTaskContextRequest?.();
  return markTaskContextAnswer(
    loss,
    await organizationState.loadTaskContext(),
    queryKey,
  );
}

function useTaskContextsQuery(
  hostId: string,
  taskIds: readonly string[],
  userId: string | null,
  options: UseEpicGetTaskContextsOptions,
): EpicTaskContexts {
  const query = useQuery(
    queryOptions({
      queryKey: hostQueryKeys.epicTaskContexts(
        hostId,
        userId ?? "unknown-user",
        taskIds,
      ),
      queryFn: requestTaskContext,
      enabled: options.enabled && userId !== null,
      retry: false,
      // Preserve the dispatch proof attached to an admitted answer.
      structuralSharing: false,
    }),
  );
  const tasksById = new Map<string, HistoryListedTask>();
  for (const [taskId, resolution] of Object.entries(query.data?.tasks ?? {})) {
    if (isFoundTaskContext(resolution))
      tasksById.set(taskId, { ...resolution.task, listedByPeerId: hostId });
  }
  return {
    tasksById,
    resolutionsById: new Map(),
    pendingTaskIds: new Set<string>(),
    localHomedTaskIds: new Set(query.data?.localHomedTaskIds ?? []),
    homeAnsweredTaskIds: new Set<string>(),
    taskIdsWithHomeAnswer: new Set(
      Object.entries(query.data?.tasks ?? {}).flatMap(([taskId, resolution]) =>
        resolution.status === "confirmed-absent" ||
        (isFoundTaskContext(resolution) &&
          query.data?.localHomedTaskIds !== undefined)
          ? [taskId]
          : [],
      ),
    ),
    isFetching: query.isFetching,
    isPending: query.isPending,
    error: query.error,
    refetch: () => Promise.resolve(),
    refetchBatches: [],
  };
}

const TAB: HeaderTab = {
  kind: "epic",
  id: "tab-a",
  epicId: "epic-a",
  hostId: null,
  route: "/epics/epic-a",
  name: "Alpha",
  icon: null,
  canClose: true,
  canDuplicate: false,
  canOpenInNewWindow: false,
};

/** The group of the anchor "Edit group…" asked to open, if it asked. */
function requestedGroup(): string | null {
  const { anchors, requestedAnchorId } = useGroupEditorStore.getState();
  return requestedAnchorId === null
    ? null
    : (anchors[requestedAnchorId] ?? null);
}

/** The menu, beside the "existing" group's chip when it has one to open its editor on. */
function renderMenu(withGroupChip: boolean): void {
  render(
    <QueryClientProvider client={queryClient}>
      {withGroupChip ? (
        <TabGroupChip
          groupId="existing"
          group={{ name: "Existing", color: "#81c995", collapsed: false }}
          onClose={() => undefined}
        />
      ) : null}
      <ContextMenu open>
        <ContextMenuTrigger>Open</ContextMenuTrigger>
        <ContextMenuContent>
          <TabAppearanceMenu tab={TAB} />
        </ContextMenuContent>
      </ContextMenu>
    </QueryClientProvider>,
  );
}

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false } },
});
const organizationClient = new HostClient<HostRpcRegistry>({
  registry: hostRpcRegistry,
  invalidator: { invalidateHostScope: () => undefined },
  messenger: new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "request-1",
    handlers: {},
  }),
});
const poolOrganizationClient = new HostClient<HostRpcRegistry>({
  registry: hostRpcRegistry,
  invalidator: { invalidateHostScope: () => undefined },
  messenger: new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "pool-request-1",
    handlers: {},
  }),
});
vi.spyOn(poolOrganizationClient, "getActiveHostId").mockReturnValue(
  POOL_HOST_ID,
);
vi.spyOn(poolOrganizationClient, "getRequestContextUserId").mockReturnValue(
  "user-1",
);
const activeHostId = vi
  .spyOn(organizationClient, "getActiveHostId")
  .mockReturnValue("host-1");
vi.spyOn(organizationClient, "getRequestContextUserId").mockReturnValue(
  "user-1",
);

const WORK_GROUP = {
  groupId: "work",
  name: "Work",
  color: "#81c995",
  position: 0,
} as const;

/** The account's view: it has a group, and nothing yet for the task. */
function accountView(
  memberships: OrganizationView["groups"]["memberships"],
): OrganizationView {
  return {
    catalog: [],
    groups: { version: "0", groups: [WORK_GROUP], memberships },
    appearances: [],
    taskLabels: {},
    ready: true,
    authenticationRequired: false,
    pending: [],
    failures: [],
  };
}

function organizationFixture(
  view: OrganizationView | undefined,
): OrganizationContextValue {
  return {
    client: organizationClient,
    supported: true,
    hostSupport: true,
    userId: "user-1",
    ...organizationViewSource(view),
    register: () => () => undefined,
    command: () => Promise.resolve(undefined),
    editAppearance: () => Promise.resolve(undefined),
    refresh: () => Promise.resolve(undefined),
    openDialog: vi.fn(),
  };
}

/** What the Labels item asks the Labels window to allow, once clicked. */
function labelsCanEdit(): boolean {
  const organization = organizationState.organization;
  if (organization === null) throw new Error("no organization fixture");
  fireEvent.click(screen.getByRole("menuitem", { name: "Labels" }));
  const opened = vi.mocked(organization.openDialog).mock.calls.at(-1)?.[0];
  if (opened?.kind !== "labels")
    throw new Error("Labels did not open the Labels window");
  return opened.canEdit;
}

async function settleOwnTaskContextResponse(
  resolve: (response: GetTaskContextsResponse) => void,
  response: Promise<GetTaskContextsResponse>,
  answer: GetTaskContextsResponse,
): Promise<void> {
  try {
    vi.useFakeTimers();
    await act(async () => {
      resolve(answer);
      await response;
      await vi.advanceTimersByTimeAsync(0);
    });
  } finally {
    vi.useRealTimers();
  }
}

/** The provider publishing a new context value, as it does when its view loads. */
function publishOrganization(next: OrganizationContextValue): void {
  act(() => {
    organizationState.organization = next;
    for (const listener of organizationState.listeners) listener();
  });
}

/** Tasks the signed-in account (`user-1`) created, which it may label. */
function personalTaskContextScenarios(
  taskIds: readonly string[],
): TaskContextScenarioAt14[] {
  return taskIds.map((taskId) => ({
    kind: "cloud-found",
    taskId,
    title: "Alpha",
    grant: directHistoryGrant("owner", "user-1"),
    recentAt: undefined,
    pinned: false,
  }));
}

function taskContextsResponse(
  scenarios: readonly TaskContextScenarioAt14[],
): GetTaskContextsResponse {
  return taskContextsAt14(
    scenarios.map((scenario) => scenario.taskId),
    scenarios,
  );
}

function localHomeFoundResponse(): GetTaskContextsResponse {
  return taskContextsResponse([
    {
      kind: "local-home-found",
      taskId: "epic-a",
      title: "Alpha",
      userId: "user-1",
      recentAt: 1,
      pinned: false,
    },
  ]);
}

/** A task with no context answer the host can authorize for this account. */
function unresolvedTaskContextsResponse(
  found: readonly string[],
): GetTaskContextsResponse {
  return taskContextsResponse(
    found.map((taskId) => ({
      kind: "unknown",
      taskId,
      reason: "not-found-or-not-permitted",
    })),
  );
}

/** The menu's rows that every task tab gets, whatever its lookup says. */
function expectAccountMenu(): void {
  expect(screen.getByRole("menuitem", { name: "Labels" })).toBeTruthy();
  expect(
    screen.getByRole("menuitem", { name: "Task appearance" }),
  ).toBeTruthy();
  expect(screen.getByRole("menuitem", { name: "Add to group" })).toBeTruthy();
  expect(screen.queryByText("Tab appearance")).toBeNull();
  expect(screen.queryByRole("menuitem", { name: /Retry/i })).toBeNull();
}

describe("tab appearance and grouping controls", () => {
  beforeEach(() => {
    useTabsStore.setState(useTabsStore.getInitialState(), true);
    useGroupEditorStore.setState({ anchorId: null, requestedAnchorId: null });
    useTabsStore.setState({
      items: [
        {
          kind: "tab",
          id: "tab:epic:tab-a",
          ref: { kind: "epic", id: "tab-a" },
        },
      ],
      stripOrder: [{ kind: "epic", id: "tab-a" }],
      groups: {
        existing: { name: "Existing", color: "#81c995", collapsed: false },
      },
    });
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-1", username: "user-1" },
    });
    organizationState.taskRecordClient = organizationClient;
    organizationState.loadTaskContext.mockReset();
    organizationState.taskContextRequestSignal = null;
    organizationState.onTaskContextRequest = null;
  });
  afterEach(() => cleanup());

  afterEach(() => {
    organizationState.organization = null;
    organizationState.taskRecordClient = null;
    organizationState.onTaskContextRequest = null;
    useAuthStore.setState({ status: "signed-out", contextMetadata: null });
    useTaskLossRegister.setState({ byUserId: {} });
    queryClient.clear();
  });

  it("shows retry for task-context errors and restores authorized controls after recovery", async () => {
    organizationState.organization = organizationFixture(accountView([]));
    let resolveRecovery: (response: GetTaskContextsResponse) => void = () =>
      undefined;
    const recovery = new Promise<GetTaskContextsResponse>((resolve) => {
      resolveRecovery = resolve;
    });
    organizationState.loadTaskContext
      .mockRejectedValueOnce(new Error("task context failed"))
      .mockImplementationOnce(() => recovery);
    const refetchQueries = vi.spyOn(queryClient, "refetchQueries");
    renderMenu(false);

    const retry = await screen.findByRole("menuitem", {
      name: /Couldn't load task organization\. Retry/i,
    });
    expect(screen.queryByRole("menuitem", { name: "Labels" })).toBeNull();
    expect(screen.queryByText("Tab appearance")).toBeNull();

    fireEvent.click(retry);
    expect(refetchQueries).toHaveBeenCalledWith({
      queryKey: hostQueryKeys.epicTaskContexts("host-1", "user-1", ["epic-a"]),
      exact: true,
      type: "active",
    });
    await waitFor(() =>
      expect(organizationState.loadTaskContext).toHaveBeenCalledTimes(2),
    );
    await act(async () => {
      resolveRecovery(
        taskContextsResponse(personalTaskContextScenarios(["epic-a"])),
      );
      await recovery;
    });
    expect(
      await screen.findByRole("menuitem", { name: "Labels" }),
    ).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: /Retry/i })).toBeNull();
    refetchQueries.mockRestore();
  });

  describe("the account's groups, whatever the task's lookup says", () => {
    const stripBatchKey = (userId: string) =>
      hostQueryKeys.epicTaskContexts("host-1", userId, ["epic-a", "epic-b"]);

    beforeEach(() => {
      activeHostId.mockReturnValue("host-1");
      organizationState.organization = organizationFixture(accountView([]));
      organizationState.loadTaskContext.mockReturnValue(
        new Promise<GetTaskContextsResponse>(() => undefined),
      );
    });

    async function chooseWorkGroup(): Promise<HTMLElement> {
      fireEvent.click(screen.getByRole("menuitem", { name: "Add to group" }));
      return screen.findByRole("menuitem", { name: "Work" });
    }

    // The batch is a different cache entry from the tab's own lookup. A render
    // while the own lookup is pending (here the organization view loading)
    // must find it; the compiled memo kept the stand-in empty until the own
    // lookup answered.
    it("picks up a batch that lands while the tab's own lookup is still pending", () => {
      organizationState.organization = organizationFixture(undefined);
      renderMenu(false);
      expect(screen.queryByRole("menuitem", { name: "Labels" })).toBeNull();

      act(() => {
        queryClient.setQueryData(
          stripBatchKey("user-1"),
          taskContextsResponse(
            personalTaskContextScenarios(["epic-a", "epic-b"]),
          ),
        );
      });
      publishOrganization(
        organizationFixture({
          catalog: [],
          groups: { version: "0", groups: [], memberships: [] },
          appearances: [],
          taskLabels: {},
          ready: true,
          authenticationRequired: false,
          pending: [],
          failures: [],
        }),
      );

      expect(screen.getByRole("menuitem", { name: "Labels" })).toBeTruthy();
    });

    it("offers the account's groups, enabled, to a task whose lookup says it is still local-homed", async () => {
      queryClient.setQueryData(
        stripBatchKey("user-1"),
        taskContextsResponse([
          {
            kind: "local-home-found",
            taskId: "epic-a",
            title: "Alpha",
            userId: "user-1",
            recentAt: 1,
            pinned: false,
          },
          ...personalTaskContextScenarios(["epic-b"]),
        ]),
      );
      renderMenu(false);

      expectAccountMenu();
      const work = await chooseWorkGroup();
      expect(work.getAttribute("aria-disabled")).toBeNull();
      expect(
        screen
          .getByRole("menuitem", { name: "New group…" })
          .getAttribute("aria-disabled"),
      ).toBeNull();
    });

    it("moves a task with no cloud appearance yet into the chosen group", async () => {
      // The account's view has no appearance row for this task: the menu once
      // waited for one before it let the task join a group.
      const organization = organizationFixture(accountView([]));
      const command = vi.spyOn(organization, "command");
      organizationState.organization = organization;
      queryClient.setQueryData(
        stripBatchKey("user-1"),
        taskContextsResponse([
          {
            kind: "local-home-found",
            taskId: "epic-a",
            title: "Alpha",
            userId: "user-1",
            recentAt: 1,
            pinned: false,
          },
          ...personalTaskContextScenarios(["epic-b"]),
        ]),
      );
      renderMenu(false);

      fireEvent.click(await chooseWorkGroup());

      expect(command).toHaveBeenCalledExactlyOnceWith({
        kind: "groups",
        operations: [
          {
            operation: "moveTask",
            taskId: "epic-a",
            groupId: "work",
            position: 0,
          },
        ],
      });
    });

    it("takes Task appearance under the same edit gate as Labels: both are disabled while the host cannot take organization commands, both enabled when it can", () => {
      queryClient.setQueryData(
        stripBatchKey("user-1"),
        taskContextsResponse(
          personalTaskContextScenarios(["epic-a", "epic-b"]),
        ),
      );
      const rowIsDisabled = (name: string): boolean =>
        screen.getByRole("menuitem", { name }).getAttribute("aria-disabled") ===
        "true";

      // The view is present, so the rows stay on screen with the account's
      // cached groups; only the right to change them is withdrawn.
      organizationState.organization = {
        ...organizationFixture(accountView([])),
        supported: false,
      };
      renderMenu(false);
      expect(rowIsDisabled("Labels")).toBe(true);
      expect(rowIsDisabled("Task appearance")).toBe(true);

      publishOrganization(organizationFixture(accountView([])));
      expect(rowIsDisabled("Labels")).toBe(false);
      expect(rowIsDisabled("Task appearance")).toBe(false);
    });

    it("offers the same menu to a task whose lookup has not answered", () => {
      renderMenu(false);

      expectAccountMenu();
    });

    it("shows the organization controls at once from a batch another surface cached", () => {
      queryClient.setQueryData(
        stripBatchKey("user-1"),
        taskContextsResponse(
          personalTaskContextScenarios(["epic-a", "epic-b"]),
        ),
      );
      renderMenu(false);

      expectAccountMenu();
      expect(organizationState.loadTaskContext).toHaveBeenCalledTimes(1);
    });

    it("takes a task's own answer over the cached batch's when it comes: local-homed means the account's own task", async () => {
      queryClient.setQueryData(
        stripBatchKey("user-1"),
        unresolvedTaskContextsResponse(["epic-a", "epic-b"]),
      );
      let answerOwnLookup: (response: GetTaskContextsResponse) => void = () =>
        undefined;
      const ownLookup = new Promise<GetTaskContextsResponse>((resolve) => {
        answerOwnLookup = resolve;
      });
      organizationState.loadTaskContext.mockReturnValue(ownLookup);
      renderMenu(false);
      expect(labelsCanEdit()).toBe(false);

      await act(async () => {
        answerOwnLookup(
          taskContextsResponse([
            {
              kind: "local-home-found",
              taskId: "epic-a",
              title: "Alpha",
              userId: "user-1",
              recentAt: 1,
              pinned: false,
            },
          ]),
        );
        await ownLookup;
      });

      await waitFor(() => expect(labelsCanEdit()).toBe(true));
      expectAccountMenu();
    });

    // A task deleted (or no longer visible) since the strip's batch was cached
    // must not keep editing rights once the tab's own, fresher lookup says so.
    // It keeps its menu: the groups are the account's, not the task's.
    const unresolvedScenarios = [
      { kind: "confirmed-absent", taskId: "epic-a" },
      {
        kind: "unknown",
        taskId: "epic-a",
        reason: "not-found-or-not-permitted",
      },
    ] as const satisfies readonly TaskContextScenarioAt14[];
    it.each(unresolvedScenarios)(
      "keeps the menu but drops the stand-in's editing rights when the tab's own lookup settles as $kind",
      async (scenario) => {
        queryClient.setQueryData(
          stripBatchKey("user-1"),
          taskContextsResponse(
            personalTaskContextScenarios(["epic-a", "epic-b"]),
          ),
        );
        let answerOwnLookup: (response: GetTaskContextsResponse) => void = () =>
          undefined;
        const ownLookup = new Promise<GetTaskContextsResponse>((resolve) => {
          answerOwnLookup = resolve;
        });
        organizationState.loadTaskContext.mockReturnValue(ownLookup);
        renderMenu(false);
        expect(labelsCanEdit()).toBe(true);

        await act(async () => {
          answerOwnLookup(taskContextsResponse([scenario]));
          await ownLookup;
        });

        await waitFor(() => expect(labelsCanEdit()).toBe(false));
        expectAccountMenu();
      },
    );

    it.each(unresolvedScenarios)(
      "does not bring the stand-in's editing rights back while the tab's own lookup refetches after settling as $kind",
      async (scenario) => {
        queryClient.setQueryData(
          stripBatchKey("user-1"),
          taskContextsResponse(
            personalTaskContextScenarios(["epic-a", "epic-b"]),
          ),
        );
        // The first answer settles the lookup; every later call stays in
        // flight, which is what a background refetch looks like to the menu.
        organizationState.loadTaskContext
          .mockResolvedValueOnce(taskContextsResponse([scenario]))
          .mockReturnValue(
            new Promise<GetTaskContextsResponse>(() => undefined),
          );
        renderMenu(false);
        await waitFor(() => expect(labelsCanEdit()).toBe(false));
        const ownLookupKey = hostQueryKeys.epicTaskContexts(
          "host-1",
          "user-1",
          ["epic-a"],
        );

        act(() => {
          void queryClient.refetchQueries({
            queryKey: ownLookupKey,
            exact: true,
          });
        });

        await waitFor(() =>
          expect(organizationState.loadTaskContext).toHaveBeenCalledTimes(2),
        );
        expect(queryClient.isFetching({ queryKey: ownLookupKey })).toBe(1);
        expect(labelsCanEdit()).toBe(false);
        expectAccountMenu();
      },
    );

    it("keeps the menu, view-only, when the cached batch did not resolve the task", () => {
      queryClient.setQueryData(
        stripBatchKey("user-1"),
        taskContextsResponse(personalTaskContextScenarios(["epic-b"])),
      );
      renderMenu(false);

      expectAccountMenu();
      expect(labelsCanEdit()).toBe(false);
    });

    it("does not let a batch cached for another account grant editing rights", () => {
      queryClient.setQueryData(
        stripBatchKey("user-2"),
        taskContextsResponse(
          personalTaskContextScenarios(["epic-a", "epic-b"]),
        ),
      );
      renderMenu(false);

      expectAccountMenu();
      expect(labelsCanEdit()).toBe(false);
    });

    // Hosts can disagree about a task (whether it is local-homed, who can
    // edit it), so only the host this tab's own lookup asks may stand in for it.
    it("does not let a batch cached for another host grant editing rights", () => {
      queryClient.setQueryData(
        hostQueryKeys.epicTaskContexts("host-2", "user-1", [
          "epic-a",
          "epic-b",
        ]),
        taskContextsResponse(
          personalTaskContextScenarios(["epic-a", "epic-b"]),
        ),
      );
      renderMenu(false);

      expectAccountMenu();
      expect(labelsCanEdit()).toBe(false);
    });

    it("takes the tab's own host's answer when another host's batch disagrees", () => {
      // Cached first, so a lookup that ignored the host would meet it first.
      queryClient.setQueryData(
        hostQueryKeys.epicTaskContexts("host-2", "user-1", [
          "epic-a",
          "epic-b",
        ]),
        taskContextsResponse([
          {
            kind: "local-home-found",
            taskId: "epic-a",
            title: "Alpha",
            userId: "user-1",
            recentAt: 1,
            pinned: false,
          },
          ...personalTaskContextScenarios(["epic-b"]),
        ]),
      );
      queryClient.setQueryData(
        stripBatchKey("user-1"),
        unresolvedTaskContextsResponse(["epic-a", "epic-b"]),
      );
      renderMenu(false);

      expectAccountMenu();
      expect(labelsCanEdit()).toBe(false);
    });

    it.each([
      ["denied", "before"],
      ["gone", "before"],
      ["denied", "during"],
      ["gone", "during"],
    ] as const)(
      "withdraws Labels editability for a chip's %s loss recorded %s the pending lookup, without cancelling it or affecting other scopes",
      async (loss, timing) => {
        const key = openTaskContextReadKey("host-1", "user-1", "epic-a");
        const granted = taskContextsResponse(
          personalTaskContextScenarios(["epic-a"]),
        );
        queryClient.setQueryData(key, granted);
        const otherHostKey = openTaskContextReadKey(
          "host-2",
          "user-1",
          "epic-a",
        );
        const otherAccountKey = openTaskContextReadKey(
          "host-1",
          "user-2",
          "epic-a",
        );
        queryClient.setQueryData(otherHostKey, granted);
        queryClient.setQueryData(otherAccountKey, granted);
        const started = Promise.withResolvers<void>();
        const ownLookup = Promise.withResolvers<GetTaskContextsResponse>();
        organizationState.onTaskContextRequest = () => started.resolve();
        organizationState.loadTaskContext.mockReturnValue(ownLookup.promise);

        expect(queryClient.getQueryData(key)).toBe(granted);
        expect(
          findCachedTaskContext(
            queryClient,
            { hostId: "host-1", userId: "user-1" },
            "epic-a",
          )?.task.epic?.permission?.role,
        ).toBe("owner");

        if (timing === "before") {
          recordTaskLoss(
            { hostId: "host-1", userId: "user-1" },
            ["epic-a"],
            loss,
          );
        }
        renderMenu(false);
        await started.promise;
        const ownKey = hostQueryKeys.epicTaskContexts("host-1", "user-1", [
          "epic-a",
        ]);
        expect(queryClient.getQueryState(ownKey)?.fetchStatus).toBe("fetching");
        expect(queryClient.getQueryState(key)?.status).toBe("success");

        if (timing === "during") {
          expect(labelsCanEdit()).toBe(true);
          act(() => {
            recordTaskLoss(
              { hostId: "host-1", userId: "user-1" },
              ["epic-a"],
              loss,
            );
          });
        }

        expect(
          findCachedTaskContext(
            queryClient,
            { hostId: "host-1", userId: "user-1" },
            "epic-a",
          ),
        ).toBeNull();
        expect(labelsCanEdit()).toBe(false);
        expect(organizationState.taskContextRequestSignal?.aborted).toBe(false);

        await act(async () => {
          ownLookup.resolve({
            tasks: {
              "epic-a":
                loss === "gone"
                  ? { status: "confirmed-absent" }
                  : { status: "unknown", reason: "denied" },
            },
          });
          await ownLookup.promise;
        });

        expect(labelsCanEdit()).toBe(false);
        expect(organizationState.taskContextRequestSignal?.aborted).toBe(false);
        expect(
          taskLossFor(
            useTaskLossRegister.getState(),
            "user-1",
            "host-2",
            "epic-a",
          ),
        ).toBeNull();
        expect(
          taskLossFor(
            useTaskLossRegister.getState(),
            "user-2",
            "host-1",
            "epic-a",
          ),
        ).toBeNull();
        expect(
          findCachedTaskContext(
            queryClient,
            { hostId: "host-2", userId: "user-1" },
            "epic-a",
          )?.task.epic?.permission?.role,
        ).toBe("owner");
        expect(
          findCachedTaskContext(
            queryClient,
            { hostId: "host-1", userId: "user-2" },
            "epic-a",
          )?.task.epic?.permission?.role,
        ).toBe("owner");
        expect(queryClient.getQueryData(otherHostKey)).toBe(granted);
        expect(queryClient.getQueryData(otherAccountKey)).toBe(granted);
      },
    );

    it("does not let a pre-denial own reply restore Labels after the chip loses its grant", async () => {
      const scope = { hostId: "host-1", userId: "user-1" } as const;
      const presentationKey = openTaskContextReadKey(
        scope.hostId,
        scope.userId,
        "epic-a",
      );
      const granted = taskContextsResponse(
        personalTaskContextScenarios(["epic-a"]),
      );
      queryClient.setQueryData(presentationKey, granted);
      const otherHostKey = openTaskContextReadKey(
        "host-2",
        scope.userId,
        "epic-a",
      );
      const otherAccountKey = openTaskContextReadKey(
        scope.hostId,
        "user-2",
        "epic-a",
      );
      queryClient.setQueryData(otherHostKey, granted);
      queryClient.setQueryData(otherAccountKey, granted);
      const requestStarted = Promise.withResolvers<void>();
      const oldOwnAnswer = Promise.withResolvers<GetTaskContextsResponse>();
      organizationState.onTaskContextRequest = () => requestStarted.resolve();
      organizationState.loadTaskContext.mockReturnValue(oldOwnAnswer.promise);

      expect(
        taskLossFor(
          useTaskLossRegister.getState(),
          "user-1",
          "host-1",
          "epic-a",
        ),
      ).toBeNull();
      renderMenu(false);
      await requestStarted.promise;
      const ownKey = hostQueryKeys.epicTaskContexts(
        scope.hostId,
        scope.userId,
        ["epic-a"],
      );
      expect(ownKey).not.toEqual(presentationKey);
      expect(queryClient.getQueryState(ownKey)?.fetchStatus).toBe("fetching");
      expect(singleTaskReadLoss(ownKey)).toBeNull();
      expect(labelsCanEdit()).toBe(true);

      act(() => recordTaskLoss(scope, ["epic-a"], "denied"));
      expect(labelsCanEdit()).toBe(false);
      expect(organizationState.taskContextRequestSignal?.aborted).toBe(false);

      await settleOwnTaskContextResponse(
        oldOwnAnswer.resolve,
        oldOwnAnswer.promise,
        localHomeFoundResponse(),
      );

      expect(labelsCanEdit()).toBe(false);
      expect(queryClient.getQueryState(ownKey)?.status).toBe("success");
      expect(findCachedTaskContext(queryClient, scope, "epic-a")).toBeNull();
      expect(queryClient.getQueryData(presentationKey)).toBe(granted);
      expect(
        taskLossFor(
          useTaskLossRegister.getState(),
          "user-1",
          "host-2",
          "epic-a",
        ),
      ).toBeNull();
      expect(
        taskLossFor(
          useTaskLossRegister.getState(),
          "user-2",
          "host-1",
          "epic-a",
        ),
      ).toBeNull();
      expect(queryClient.getQueryData(otherHostKey)).toBe(granted);
      expect(queryClient.getQueryData(otherAccountKey)).toBe(granted);
      expect(organizationState.taskContextRequestSignal?.aborted).toBe(false);
    });

    it("withdraws Labels editing when a chip denial arrives after its own owner answer settled", async () => {
      const scope = { hostId: "host-1", userId: "user-1" } as const;
      const requestStarted = Promise.withResolvers<void>();
      const ownAnswer = Promise.withResolvers<GetTaskContextsResponse>();
      organizationState.onTaskContextRequest = () => requestStarted.resolve();
      organizationState.loadTaskContext.mockReturnValue(ownAnswer.promise);
      renderMenu(false);
      await requestStarted.promise;
      await settleOwnTaskContextResponse(
        ownAnswer.resolve,
        ownAnswer.promise,
        localHomeFoundResponse(),
      );

      expect(labelsCanEdit()).toBe(true);
      expect(
        findCachedTaskContext(queryClient, scope, "epic-a")?.task.epic
          ?.permission?.role,
      ).toBe("owner");

      act(() => recordTaskLoss(scope, ["epic-a"], "denied"));

      expect(labelsCanEdit()).toBe(false);
      expect(findCachedTaskContext(queryClient, scope, "epic-a")).toBeNull();
      expect(organizationState.taskContextRequestSignal?.aborted).toBe(false);
    });

    it.each([
      ["denied", true],
      ["gone", false],
    ] as const)(
      "allows a later own answer to regrant after %s only when the loss is recoverable",
      async (loss, canEdit) => {
        const scope = { hostId: "host-1", userId: "user-1" } as const;
        const presentationKey = openTaskContextReadKey(
          scope.hostId,
          scope.userId,
          "epic-a",
        );
        const granted = taskContextsResponse(
          personalTaskContextScenarios(["epic-a"]),
        );
        queryClient.setQueryData(presentationKey, granted);
        act(() => recordTaskLoss(scope, ["epic-a"], loss));
        const requestStarted = Promise.withResolvers<void>();
        const laterOwnAnswer = Promise.withResolvers<GetTaskContextsResponse>();
        organizationState.onTaskContextRequest = () => requestStarted.resolve();
        organizationState.loadTaskContext.mockReturnValue(
          laterOwnAnswer.promise,
        );
        renderMenu(false);
        await requestStarted.promise;
        const ownKey = hostQueryKeys.epicTaskContexts(
          scope.hostId,
          scope.userId,
          ["epic-a"],
        );
        expect(queryClient.getQueryState(ownKey)?.fetchStatus).toBe("fetching");
        expect(singleTaskReadLoss(ownKey)?.loss).toBe(loss);
        expect(labelsCanEdit()).toBe(false);

        await settleOwnTaskContextResponse(
          laterOwnAnswer.resolve,
          laterOwnAnswer.promise,
          localHomeFoundResponse(),
        );

        expect(labelsCanEdit()).toBe(canEdit);
        if (canEdit) {
          expect(
            findCachedTaskContext(queryClient, scope, "epic-a")?.task.epic
              ?.permission?.role,
          ).toBe("owner");
        } else {
          expect(
            findCachedTaskContext(queryClient, scope, "epic-a"),
          ).toBeNull();
        }
        expect(organizationState.taskContextRequestSignal?.aborted).toBe(false);
      },
    );

    it("does not accept B's found row or A's home marker for A, then accepts A's own retry", async () => {
      const scope = { hostId: "host-1", userId: "user-1" } as const;
      const ownKey = hostQueryKeys.epicTaskContexts(
        scope.hostId,
        scope.userId,
        ["epic-a"],
      );
      const recorder = recordPublications(queryClient);
      const firstStarted = Promise.withResolvers<void>();
      const mismatchedStarted = Promise.withResolvers<void>();
      const retryStarted = Promise.withResolvers<void>();
      const started = [firstStarted, mismatchedStarted, retryStarted];
      let requestIndex = 0;
      organizationState.onTaskContextRequest = () => {
        const signal = started.at(requestIndex);
        requestIndex += 1;
        if (signal === undefined)
          throw new Error("Unexpected extra task-context lookup.");
        signal.resolve();
      };
      const mismatchedAnswer: GetTaskContextsResponse = {
        ...taskContextsResponse(personalTaskContextScenarios(["epic-b"])),
        localHomedTaskIds: ["epic-a"],
      };
      const ownAnswer = localHomeFoundResponse();
      organizationState.loadTaskContext
        .mockResolvedValueOnce(ownAnswer)
        .mockResolvedValueOnce(mismatchedAnswer)
        .mockResolvedValueOnce(ownAnswer);
      organizationState.organization = organizationFixture(accountView([]));

      try {
        vi.useFakeTimers();
        const firstPublication = recorder.published(ownKey, 1);
        renderMenu(false);
        await firstStarted.promise;
        await firstPublication;
        await act(async () => {
          await vi.advanceTimersByTimeAsync(0);
        });
        expect(labelsCanEdit()).toBe(true);
        expect(
          findCachedTaskContext(queryClient, scope, "epic-a")?.task.epic
            ?.permission?.role,
        ).toBe("owner");

        act(() => recordTaskLoss(scope, ["epic-a"], "denied"));
        expect(labelsCanEdit()).toBe(false);

        const mismatchedPublication = recorder.published(ownKey, 2);
        await act(async () => {
          await queryClient.invalidateQueries({ queryKey: ownKey });
        });
        await mismatchedStarted.promise;
        await mismatchedPublication;
        await act(async () => {
          await vi.advanceTimersByTimeAsync(0);
        });
        expect(
          queryClient.getQueryData<GetTaskContextsResponse>(ownKey),
        ).toEqual(mismatchedAnswer);
        expect(
          queryClient.getQueryData<GetTaskContextsResponse>(ownKey)
            ?.localHomedTaskIds,
        ).toEqual(["epic-a"]);
        expect(singleTaskReadLoss(ownKey)?.loss).toBe("denied");
        expect(findCachedTaskContext(queryClient, scope, "epic-a")).toBeNull();
        expect(labelsCanEdit()).toBe(false);
        expect(organizationState.taskContextRequestSignal?.aborted).toBe(false);

        const retryPublication = recorder.published(ownKey, 3);
        await act(async () => {
          await queryClient.invalidateQueries({ queryKey: ownKey });
        });
        await retryStarted.promise;
        await retryPublication;
        await act(async () => {
          await vi.advanceTimersByTimeAsync(0);
        });
        expect(
          findCachedTaskContext(queryClient, scope, "epic-a")?.task.epic
            ?.permission?.role,
        ).toBe("owner");
        expect(labelsCanEdit()).toBe(true);
        expect(organizationState.taskContextRequestSignal?.aborted).toBe(false);
      } finally {
        recorder.unsubscribe();
        vi.useRealTimers();
      }
    });

    function usePoolOrganizationWithComputerTaskContext(): void {
      activeHostId.mockReturnValue("host-1");
      organizationState.taskRecordClient = organizationClient;
      organizationState.organization = {
        ...organizationFixture(accountView([])),
        client: poolOrganizationClient,
      };
    }

    it("withdraws Labels when computer C's settled owner answer loses its grant on C", async () => {
      usePoolOrganizationWithComputerTaskContext();
      const scope = { hostId: "host-1", userId: "user-1" } as const;
      const requestStarted = Promise.withResolvers<void>();
      const ownAnswer = Promise.withResolvers<GetTaskContextsResponse>();
      organizationState.onTaskContextRequest = () => requestStarted.resolve();
      organizationState.loadTaskContext.mockReturnValue(ownAnswer.promise);

      renderMenu(false);
      await requestStarted.promise;
      await settleOwnTaskContextResponse(
        ownAnswer.resolve,
        ownAnswer.promise,
        localHomeFoundResponse(),
      );

      expect(labelsCanEdit()).toBe(true);
      expect(
        findCachedTaskContext(queryClient, scope, "epic-a")?.task.epic
          ?.permission?.role,
      ).toBe("owner");

      act(() => recordTaskLoss(scope, ["epic-a"], "denied"));

      expect(labelsCanEdit()).toBe(false);
      expect(findCachedTaskContext(queryClient, scope, "epic-a")).toBeNull();
    });

    it("keeps computer C's cached stand-in when only the pool organization scope loses access", async () => {
      usePoolOrganizationWithComputerTaskContext();
      const computerScope = { hostId: "host-1", userId: "user-1" } as const;
      const presentationKey = openTaskContextReadKey(
        computerScope.hostId,
        computerScope.userId,
        "epic-a",
      );
      const granted = taskContextsResponse(
        personalTaskContextScenarios(["epic-a"]),
      );
      queryClient.setQueryData(presentationKey, granted);
      const requestStarted = Promise.withResolvers<void>();
      const ownAnswer = Promise.withResolvers<GetTaskContextsResponse>();
      organizationState.onTaskContextRequest = () => requestStarted.resolve();
      organizationState.loadTaskContext.mockReturnValue(ownAnswer.promise);

      renderMenu(false);
      await requestStarted.promise;
      const ownKey = hostQueryKeys.epicTaskContexts(
        computerScope.hostId,
        computerScope.userId,
        ["epic-a"],
      );
      expect(ownKey).not.toEqual(presentationKey);
      expect(queryClient.getQueryState(ownKey)?.fetchStatus).toBe("fetching");
      expect(labelsCanEdit()).toBe(true);

      act(() =>
        recordTaskLoss(
          { hostId: POOL_HOST_ID, userId: computerScope.userId },
          ["epic-a"],
          "denied",
        ),
      );

      expect(labelsCanEdit()).toBe(true);
      expect(
        findCachedTaskContext(queryClient, computerScope, "epic-a")?.task.epic
          ?.permission?.role,
      ).toBe("owner");
      expect(
        taskLossFor(
          useTaskLossRegister.getState(),
          computerScope.userId,
          computerScope.hostId,
          "epic-a",
        ),
      ).toBeNull();

      await settleOwnTaskContextResponse(
        ownAnswer.resolve,
        ownAnswer.promise,
        localHomeFoundResponse(),
      );
      expect(labelsCanEdit()).toBe(true);
    });

    it("accepts computer C's grant after an all-host recheck signal", async () => {
      usePoolOrganizationWithComputerTaskContext();
      const scope = { hostId: "host-1", userId: "user-1" } as const;
      act(() =>
        recordTaskLoss(
          { hostId: null, userId: scope.userId },
          ["epic-a"],
          "recheck",
        ),
      );
      const requestStarted = Promise.withResolvers<void>();
      const ownAnswer = Promise.withResolvers<GetTaskContextsResponse>();
      organizationState.onTaskContextRequest = () => requestStarted.resolve();
      organizationState.loadTaskContext.mockReturnValue(ownAnswer.promise);

      renderMenu(false);
      await requestStarted.promise;
      const ownKey = hostQueryKeys.epicTaskContexts(
        scope.hostId,
        scope.userId,
        ["epic-a"],
      );
      expect(queryClient.getQueryState(ownKey)?.fetchStatus).toBe("fetching");
      expect(singleTaskReadLoss(ownKey)?.loss).toBe("recheck");

      await settleOwnTaskContextResponse(
        ownAnswer.resolve,
        ownAnswer.promise,
        localHomeFoundResponse(),
      );

      expect(
        taskLossFor(
          useTaskLossRegister.getState(),
          scope.userId,
          scope.hostId,
          "epic-a",
        ),
      ).toEqual(expect.objectContaining({ loss: "recheck", hostId: null }));
      expect(
        findCachedTaskContext(queryClient, scope, "epic-a")?.task.epic
          ?.permission?.role,
      ).toBe("owner");
      expect(labelsCanEdit()).toBe(true);
    });

    it("retries the computer C task-context query when the organization client addresses the pool", async () => {
      usePoolOrganizationWithComputerTaskContext();
      const retryStarted = Promise.withResolvers<void>();
      const recovery = Promise.withResolvers<GetTaskContextsResponse>();
      organizationState.loadTaskContext
        .mockRejectedValueOnce(new Error("task context failed"))
        .mockReturnValueOnce(recovery.promise);
      const refetchQueries = vi.spyOn(queryClient, "refetchQueries");
      renderMenu(false);

      const retry = await screen.findByRole("menuitem", {
        name: /Couldn't load task organization\. Retry/i,
      });
      organizationState.onTaskContextRequest = () => retryStarted.resolve();
      fireEvent.click(retry);

      expect(refetchQueries).toHaveBeenCalledWith({
        queryKey: hostQueryKeys.epicTaskContexts("host-1", "user-1", [
          "epic-a",
        ]),
        exact: true,
        type: "active",
      });
      await retryStarted.promise;
      await settleOwnTaskContextResponse(
        recovery.resolve,
        recovery.promise,
        localHomeFoundResponse(),
      );
      expect(labelsCanEdit()).toBe(true);
      refetchQueries.mockRestore();
    });

    it("stands in with nothing while the client has no active host", () => {
      activeHostId.mockReturnValue(null);
      queryClient.setQueryData(
        stripBatchKey("user-1"),
        taskContextsResponse(
          personalTaskContextScenarios(["epic-a", "epic-b"]),
        ),
      );
      renderMenu(false);

      expectAccountMenu();
      expect(labelsCanEdit()).toBe(false);
    });
  });

  describe("the account's group commands from the menu", () => {
    function groupedMenu(): OrganizationContextValue {
      const organization = organizationFixture(
        accountView([{ taskId: "epic-a", groupId: "work", position: 0 }]),
      );
      organizationState.organization = organization;
      organizationState.loadTaskContext.mockResolvedValue(
        taskContextsResponse(personalTaskContextScenarios(["epic-a"])),
      );
      return organization;
    }

    it("removes a grouped task from its group", async () => {
      const command = vi.spyOn(groupedMenu(), "command");
      renderMenu(false);

      expect(
        await screen.findByRole("menuitem", { name: "Move to group" }),
      ).toBeTruthy();
      fireEvent.click(
        screen.getByRole("menuitem", { name: "Remove from group" }),
      );

      expect(command).toHaveBeenCalledExactlyOnceWith({
        kind: "groups",
        operations: [{ operation: "removeTask", taskId: "epic-a" }],
      });
    });

    it("opens the new-group window for the task", async () => {
      const organization = groupedMenu();
      renderMenu(false);

      fireEvent.click(
        await screen.findByRole("menuitem", { name: "Move to group" }),
      );
      fireEvent.click(
        await screen.findByRole("menuitem", { name: "New group…" }),
      );

      expect(organization.openDialog).toHaveBeenCalledExactlyOnceWith({
        kind: "new-group",
        taskId: "epic-a",
      });
    });
  });

  it("locks an organized task's swatches to its group's colour, keeping its own cloud colour, and offers Edit group", async () => {
    const view: OrganizationView = {
      catalog: [],
      groups: {
        version: "0",
        groups: [
          {
            groupId: "existing",
            name: "Existing",
            color: "#81c995",
            position: 0,
          },
        ],
        memberships: [{ taskId: "epic-a", groupId: "existing", position: 0 }],
      },
      appearances: [
        { taskId: "epic-a", version: "0", color: "#fdd663", icon: "AB" },
      ],
      taskLabels: {},
      ready: true,
      authenticationRequired: false,
      pending: [],
      failures: [],
    };
    const organization = organizationFixture(view);
    const command = vi.spyOn(organization, "command");
    organizationState.organization = organization;
    organizationState.loadTaskContext.mockResolvedValue(
      taskContextsResponse(personalTaskContextScenarios(["epic-a"])),
    );
    renderMenu(true);

    fireEvent.click(await screen.findByText("Task appearance"));

    const green = screen.getByRole("button", { name: "Green" });
    expect(green.getAttribute("aria-pressed")).toBe("true");
    expect(
      screen
        .getAllByRole("button", {
          name: /^(Default|Gray|Blue|Red|Yellow|Green|Pink|Purple|Cyan|Orange)$/,
        })
        .every((swatch) => swatch.matches(":disabled")),
    ).toBe(true);
    expect(
      screen.getByText("Follows the group Existing. Change it on the group."),
    ).toBeTruthy();
    expect(screen.getByLabelText("Icon").matches(":disabled")).toBe(false);
    fireEvent.click(screen.getByRole("menuitem", { name: "Edit group…" }));
    expect(requestedGroup()).toBe("existing");
    expect(command).not.toHaveBeenCalled();
  });

  it("offers no Edit group while the group has no header or chip to open its editor on", async () => {
    organizationState.organization = organizationFixture({
      ...accountView([{ taskId: "epic-a", groupId: "existing", position: 0 }]),
      groups: {
        version: "0",
        groups: [
          {
            groupId: "existing",
            name: "Existing",
            color: "#81c995",
            position: 0,
          },
        ],
        memberships: [{ taskId: "epic-a", groupId: "existing", position: 0 }],
      },
    });
    organizationState.loadTaskContext.mockResolvedValue(
      taskContextsResponse(personalTaskContextScenarios(["epic-a"])),
    );
    renderMenu(false);

    fireEvent.click(await screen.findByText("Task appearance"));

    expect(
      await screen.findByText(
        "Follows the group Existing. Change it on the group.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "Edit group…" })).toBeNull();
  });

  describe("a group's chip", () => {
    const group = {
      name: "Alpha",
      color: "#8ab4f8",
      collapsed: false,
    } as const;

    beforeEach(() => {
      useTabsStore.setState({
        groups: { group },
        customizations: {
          "epic:tab-a": { color: null, icon: null, groupId: "group" },
        },
      });
    });

    /** The account has the group, so the editor can change it. */
    function accountHasTheGroup(): OrganizationContextValue {
      const organization = organizationFixture({
        ...accountView([]),
        groups: {
          version: "0",
          groups: [
            { groupId: "group", name: "Alpha", color: "#8ab4f8", position: 0 },
          ],
          memberships: [{ taskId: "epic-a", groupId: "group", position: 0 }],
        },
      });
      organizationState.organization = organization;
      return organization;
    }

    function openEditor(): void {
      render(<TabGroupChip groupId="group" group={group} onClose={vi.fn()} />);
      fireEvent.contextMenu(
        screen.getByRole("button", { name: /Alpha: collapse group/ }),
      );
    }

    it("folds and unfolds the group in this window only", () => {
      const organization = accountHasTheGroup();
      const command = vi.spyOn(organization, "command");
      render(<TabGroupChip groupId="group" group={group} onClose={vi.fn()} />);

      fireEvent.click(
        screen.getByRole("button", { name: /Alpha: collapse group/ }),
      );

      expect(useTabsStore.getState().groups?.group.collapsed).toBe(true);
      expect(command).not.toHaveBeenCalled();
    });

    it("renames the account's group through the account, not in a local copy", () => {
      const command = vi.spyOn(accountHasTheGroup(), "command");
      openEditor();

      const name = screen.getByRole("textbox", { name: "Group name" });
      fireEvent.change(name, { target: { value: "Renamed" } });
      fireEvent.keyDown(name, { key: "Enter" });

      expect(command).toHaveBeenCalledExactlyOnceWith({
        kind: "groups",
        operations: [
          {
            operation: "update",
            groupId: "group",
            name: "Renamed",
            color: "#8ab4f8",
          },
        ],
      });
      expect(useTabsStore.getState().groups?.group.name).toBe("Alpha");
    });

    it("recolours the account's group through the account, from the custom picker too", () => {
      const command = vi.spyOn(accountHasTheGroup(), "command");
      openEditor();

      fireEvent.change(screen.getByLabelText("Custom tab color"), {
        target: { value: "#123456" },
      });

      expect(command).toHaveBeenCalledExactlyOnceWith({
        kind: "groups",
        operations: [
          {
            operation: "update",
            groupId: "group",
            name: "Alpha",
            color: "#123456",
          },
        ],
      });
      expect(useTabsStore.getState().groups?.group.color).toBe("#8ab4f8");
    });

    it("deletes the account's group with Ungroup", () => {
      const command = vi.spyOn(accountHasTheGroup(), "command");
      openEditor();

      fireEvent.click(screen.getByRole("button", { name: "Ungroup" }));

      expect(command).toHaveBeenCalledExactlyOnceWith({
        kind: "groups",
        operations: [{ operation: "delete", groupId: "group" }],
      });
    });

    it("opens a new tab in the group, and closes the group, from the editor", () => {
      accountHasTheGroup();
      const close = vi.fn();
      render(<TabGroupChip groupId="group" group={group} onClose={close} />);
      fireEvent.contextMenu(
        screen.getByRole("button", { name: /Alpha: collapse group/ }),
      );

      fireEvent.click(screen.getByRole("button", { name: "New tab in group" }));
      expect(navigation.open).toHaveBeenCalled();
      fireEvent.contextMenu(
        screen.getByRole("button", { name: /Alpha: collapse group/ }),
      );
      fireEvent.click(screen.getByRole("button", { name: "Close group" }));

      expect(close).toHaveBeenCalledWith("group");
    });

    it("leaves a group the account does not have exactly as it is: nothing to edit, nothing to ungroup", () => {
      const organization = organizationFixture(accountView([]));
      const command = vi.spyOn(organization, "command");
      organizationState.organization = organization;
      openEditor();

      const name = screen.getByRole("textbox", { name: "Group name" });
      expect(name.matches(":disabled")).toBe(true);
      expect(
        screen
          .getAllByRole("button", { name: /^(Blue|Green|Red)$/ })
          .every((swatch) => swatch.matches(":disabled")),
      ).toBe(true);
      expect(screen.queryByRole("button", { name: "Ungroup" })).toBeNull();
      expect(command).not.toHaveBeenCalled();
      expect(useTabsStore.getState().groups?.group).toEqual(group);
    });
  });

  it("closes a group's editor with its chip, so the chip does not come back with it open", () => {
    const group = { name: "Alpha", color: "#8ab4f8", collapsed: false };
    const chip = (
      <TabGroupChip groupId="group" group={group} onClose={() => undefined} />
    );
    const view = render(chip);
    fireEvent.contextMenu(
      screen.getByRole("button", { name: /Alpha: collapse group/ }),
    );
    expect(screen.getByRole("textbox", { name: "Group name" })).toBeTruthy();

    view.unmount();
    render(chip);

    expect(screen.queryByRole("textbox", { name: "Group name" })).toBeNull();
  });
});

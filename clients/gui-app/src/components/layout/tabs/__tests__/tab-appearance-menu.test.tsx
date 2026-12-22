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
  queryOptions,
  useQuery,
} from "@tanstack/react-query";
import { userEvent } from "@testing-library/user-event";
import { useSyncExternalStore } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
  type Mock,
} from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import {
  isFoundTaskContext,
  type GetTaskContextsResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { OrganizationView } from "@traycer/protocol/host/organization/contracts";
import type { LabelDefinition } from "@traycer/protocol/host/organization/schemas";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { TabAppearanceMenu } from "../tab-appearance-menu";
import { useTabsStore } from "@/stores/tabs/store";
import type { HeaderTab } from "@/stores/tabs/types";
import type { OrganizationContextValue } from "@/hooks/organization/organization-context";
import { organizationViewSource } from "@/__tests__/organization-view-source";
import type {
  EpicTaskContexts,
  UseEpicGetTaskContextsOptions,
} from "@/hooks/epic/use-epic-get-task-contexts-query";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { HistoryListedTask } from "@/lib/history-composition/history-row-peer";
import {
  directHistoryGrant,
  taskContextsAt14,
  type TaskContextScenarioAt14,
} from "@/lib/history-composition/test-support/history-wire-fixtures";

interface OrganizationFixtureState {
  organization: OrganizationContextValue | null;
  readonly listeners: Set<() => void>;
  loadTaskContext: Mock<() => Promise<GetTaskContextsResponse>>;
}

const localHomeState = vi.hoisted(() => ({ value: false }));

vi.mock("@/lib/epic-selectors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/epic-selectors")>()),
  useRegisteredEpicLocalHome: () => localHomeState.value,
}));

vi.mock("@/components/task-bots/task-type-menu", () => ({
  TaskTypeMenu: () => <div data-testid="stub-task-type-menu" />,
}));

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
  listeners: new Set(),
  loadTaskContext: vi.fn<() => Promise<GetTaskContextsResponse>>(),
}));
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
  useEpicGetTaskContexts: (
    taskIds: readonly string[],
    userId: string | null,
    options: UseEpicGetTaskContextsOptions,
  ): EpicTaskContexts => {
    const query = useQuery(
      queryOptions({
        queryKey: hostQueryKeys.epicTaskContexts(
          "host-1",
          userId ?? "unknown-user",
          taskIds,
        ),
        queryFn: organizationState.loadTaskContext,
        enabled: options.enabled && userId !== null,
        retry: false,
      }),
    );
    // The query cache holds the wire response, as the real hook's does, so
    // readers that scan other surfaces' cached batches see the real shape.
    const tasksById = new Map<string, HistoryListedTask>();
    for (const [taskId, resolution] of Object.entries(
      query.data?.tasks ?? {},
    )) {
      if (isFoundTaskContext(resolution))
        tasksById.set(taskId, { ...resolution.task, listedByPeerId: "host-1" });
    }
    return {
      tasksById,
      resolutionsById: new Map(),
      pendingTaskIds: new Set<string>(),
      localHomedTaskIds: new Set(query.data?.localHomedTaskIds ?? []),
      homeAnsweredTaskIds: new Set<string>(),
      ownerEnvironmentAnsweredTaskIds: new Set<string>(),
      taskIdsWithHomeAnswer: new Set(
        Object.entries(query.data?.tasks ?? {}).flatMap(
          ([taskId, resolution]) =>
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
      refetchSettled: () => Promise.resolve(true),
      refetchBatches: [],
    };
  },
}));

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

/** The menu of the task tab, open. */
function renderMenu(): void {
  render(
    <QueryClientProvider client={queryClient}>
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
const activeHostId = vi
  .spyOn(organizationClient, "getActiveHostId")
  .mockReturnValue("host-1");
vi.spyOn(organizationClient, "getRequestContextUserId").mockReturnValue(
  "user-1",
);

/** A label of the account's own, which the Labels panel lists to be ticked. */
const OWN_LABEL: LabelDefinition = {
  ownerId: "user-1",
  labelId: "mine",
  kind: "custom",
  systemKey: null,
  name: "Mine",
  color: "#112233",
  version: "0",
};

/** The account's view: it has a label, and the task's labels have loaded. */
function accountView(): OrganizationView {
  return {
    catalog: [OWN_LABEL],
    groups: { version: "0", groups: [], memberships: [] },
    appearances: [],
    taskLabels: { "epic-a": { labels: [], removed: [] } },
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
    refresh: () => Promise.resolve(undefined),
    openDialog: vi.fn(),
  };
}

/** Whether the Labels panel lets the account's label be ticked on the task. */
function labelsCanEdit(): boolean {
  fireEvent.click(screen.getByRole("menuitem", { name: "Labels" }));
  return !screen
    .getByRole("menuitemcheckbox", { name: "Mine" })
    .hasAttribute("disabled");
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
    screen.queryByRole("menuitem", { name: "Task appearance" }),
  ).toBeNull();
  expect(screen.queryByText("Tab appearance")).toBeNull();
  expect(screen.queryByRole("menuitem", { name: /Retry/i })).toBeNull();
}

describe("tab appearance controls", () => {
  beforeEach(() => {
    useTabsStore.setState(useTabsStore.getInitialState(), true);
    useTabsStore.setState({
      items: [
        {
          kind: "tab",
          id: "tab:epic:tab-a",
          ref: { kind: "epic", id: "tab-a" },
        },
      ],
      stripOrder: [{ kind: "epic", id: "tab-a" }],
    });
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-1", username: "user-1" },
    });
    organizationState.loadTaskContext.mockReset();
  });
  afterEach(() => cleanup());

  afterEach(() => {
    organizationState.organization = null;
    useAuthStore.setState({ status: "signed-out", contextMetadata: null });
    queryClient.clear();
  });

  it("shows retry for task-context errors and restores authorized controls after recovery", async () => {
    organizationState.organization = organizationFixture(accountView());
    let resolveRecovery: (response: GetTaskContextsResponse) => void = () =>
      undefined;
    const recovery = new Promise<GetTaskContextsResponse>((resolve) => {
      resolveRecovery = resolve;
    });
    organizationState.loadTaskContext
      .mockRejectedValueOnce(new Error("task context failed"))
      .mockImplementationOnce(() => recovery);
    const refetchQueries = vi.spyOn(queryClient, "refetchQueries");
    renderMenu();

    const retry = await screen.findByRole("menuitem", {
      name: /Couldn't load task organization\. Retry/i,
    });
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

  it("keeps Labels beside Retry when the task's details fail to load, with nothing editable", async () => {
    const mine = {
      ownerId: "user-1",
      labelId: "mine",
      kind: "custom",
      systemKey: null,
      name: "Mine",
      color: "#112233",
      version: "0",
    } as const;
    organizationState.organization = organizationFixture({
      ...accountView(),
      catalog: [mine],
      taskLabels: { "epic-a": { labels: [], removed: [] } },
    });
    organizationState.loadTaskContext.mockRejectedValue(
      new Error("task context failed"),
    );
    renderMenu();
    await screen.findByRole("menuitem", {
      name: /Couldn't load task organization\. Retry/i,
    });

    fireEvent.click(screen.getByRole("menuitem", { name: "Labels" }));

    expect(
      screen.queryByRole("menuitemcheckbox", { name: /Factory/ }),
    ).toBeNull();
    expect(
      screen
        .getByRole("menuitemcheckbox", { name: "Mine" })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(labelsCanEdit()).toBe(false);
  });

  describe("the account's labels, whatever the task's lookup says", () => {
    const stripBatchKey = (userId: string) =>
      hostQueryKeys.epicTaskContexts("host-1", userId, ["epic-a", "epic-b"]);

    beforeEach(() => {
      activeHostId.mockReturnValue("host-1");
      organizationState.organization = organizationFixture(accountView());
      organizationState.loadTaskContext.mockReturnValue(
        new Promise<GetTaskContextsResponse>(() => undefined),
      );
    });

    // The batch is a different cache entry from the tab's own lookup. A render
    // while the own lookup is pending (here the organization view loading)
    // must find it; the compiled memo kept the stand-in empty until the own
    // lookup answered.
    it("picks up a batch that lands while the tab's own lookup is still pending", () => {
      organizationState.organization = organizationFixture(undefined);
      renderMenu();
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

    it("offers the account's labels, editable, to a task whose lookup says it is still local-homed", () => {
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
      renderMenu();

      expectAccountMenu();
      expect(labelsCanEdit()).toBe(true);
    });

    it("disables label edits while the host cannot take organization commands, and enables them when it can", () => {
      queryClient.setQueryData(
        stripBatchKey("user-1"),
        taskContextsResponse(
          personalTaskContextScenarios(["epic-a", "epic-b"]),
        ),
      );

      // The view is present, so the rows stay on screen with the account's
      // cached labels; only the right to change them is withdrawn.
      organizationState.organization = {
        ...organizationFixture(accountView()),
        supported: false,
      };
      renderMenu();
      expect(labelsCanEdit()).toBe(false);

      publishOrganization(organizationFixture(accountView()));
      expect(labelsCanEdit()).toBe(true);
    });

    it("offers the same menu to a task whose lookup has not answered", () => {
      renderMenu();

      expectAccountMenu();
    });

    it("shows the organization controls at once from a batch another surface cached", () => {
      queryClient.setQueryData(
        stripBatchKey("user-1"),
        taskContextsResponse(
          personalTaskContextScenarios(["epic-a", "epic-b"]),
        ),
      );
      renderMenu();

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
      renderMenu();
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
    // It keeps its menu: the labels are the account's, not the task's.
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
        renderMenu();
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
        renderMenu();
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
      renderMenu();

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
      renderMenu();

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
      renderMenu();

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
      renderMenu();

      expectAccountMenu();
      expect(labelsCanEdit()).toBe(false);
    });

    it("keeps the account menu and disables label edits when the client has no host", () => {
      activeHostId.mockReturnValue(null);
      queryClient.setQueryData(
        stripBatchKey("user-1"),
        taskContextsResponse(
          personalTaskContextScenarios(["epic-a", "epic-b"]),
        ),
      );
      renderMenu();

      expectAccountMenu();
      expect(labelsCanEdit()).toBe(false);
    });
  });

  describe("the Labels submenu of a task tab", () => {
    const MINE = {
      ownerId: "user-1",
      labelId: "mine",
      kind: "custom",
      systemKey: null,
      name: "Mine",
      color: "#112233",
      version: "0",
    } as const;
    const THEIRS = {
      ...MINE,
      ownerId: "user-2",
      labelId: "theirs",
      name: "Theirs",
    };

    function labelsMenu(): OrganizationContextValue {
      const view = accountView();
      const organization = organizationFixture({
        ...view,
        catalog: [MINE, THEIRS],
        taskLabels: {
          "epic-a": {
            labels: [],
            removed: [],
          },
        },
      });
      organizationState.organization = organization;
      organizationState.loadTaskContext.mockResolvedValue(
        taskContextsResponse(personalTaskContextScenarios(["epic-a"])),
      );
      return organization;
    }

    it("lists only the person's own labels", () => {
      labelsMenu();
      renderMenu();

      fireEvent.click(screen.getByRole("menuitem", { name: "Labels" }));

      const names = Array.from(
        document.querySelectorAll('[role^="menuitem"]'),
        (item) => item.textContent,
      );
      expect(names.filter((name) => ["Mine", "Theirs"].includes(name))).toEqual(
        ["Mine"],
      );
    });

    it("gives a task of the account's own computer New label and the pencils before the host holds a label entry for it, and sends create, then attach", async () => {
      const randomUuid = vi
        .spyOn(crypto, "randomUUID")
        .mockReturnValue("00000000-0000-4000-8000-000000000001");
      onTestFinished(() => {
        randomUuid.mockRestore();
      });
      // The host keeps no label entry for a task still on its owner's computer.
      const organization = organizationFixture({
        ...accountView(),
        taskLabels: {},
      });
      const command = vi.spyOn(organization, "command");
      organizationState.organization = organization;
      organizationState.loadTaskContext.mockResolvedValue(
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
      const user = userEvent.setup();
      renderMenu();
      fireEvent.click(screen.getByRole("menuitem", { name: "Labels" }));

      await user.click(
        await screen.findByRole("button", { name: "New label" }),
      );

      expect(screen.getByRole("button", { name: "Edit Mine" })).toBeTruthy();
      expect(
        screen
          .getByRole("menuitemcheckbox", { name: "Mine" })
          .hasAttribute("disabled"),
      ).toBe(true);
      await user.type(
        screen.getByRole("textbox", { name: "Name of the new label" }),
        "Chores{Enter}",
      );
      expect(command.mock.calls.map(([action]) => action)).toEqual([
        {
          kind: "catalog",
          command: {
            operation: "create",
            labelId: "00000000-0000-4000-8000-000000000001",
            name: "Chores",
            color: "#8ab4f8",
          },
        },
        {
          kind: "labels",
          taskId: "epic-a",
          operations: [
            {
              operation: "attach",
              labelId: "00000000-0000-4000-8000-000000000001",
            },
          ],
        },
      ]);
    });
  });

  it("ignores the group and the appearance an older host still sends", async () => {
    organizationState.organization = organizationFixture({
      ...accountView(),
      groups: {
        version: "0",
        groups: [
          { groupId: "work", name: "Work", color: "#81c995", position: 0 },
        ],
        memberships: [{ taskId: "epic-a", groupId: "work", position: 0 }],
      },
      appearances: [
        { taskId: "epic-a", version: "0", color: "#fdd663", icon: "AB" },
      ],
    });
    organizationState.loadTaskContext.mockResolvedValue(
      taskContextsResponse(personalTaskContextScenarios(["epic-a"])),
    );
    renderMenu();

    expect(
      await screen.findByRole("menuitem", { name: "Labels" }),
    ).toBeTruthy();
    for (const name of [
      "Task appearance",
      "Add to group",
      "Move to group",
      "Edit group…",
    ]) {
      expect(screen.queryByRole("menuitem", { name })).toBeNull();
    }
    expect(screen.queryByLabelText("Icon")).toBeNull();
  });

  it("hides Type for a local-home epic while keeping Labels available", async () => {
    organizationState.organization = organizationFixture(accountView());
    organizationState.loadTaskContext.mockResolvedValue(
      taskContextsResponse(personalTaskContextScenarios(["epic-a"])),
    );
    localHomeState.value = true;
    try {
      renderMenu();
      expect(
        await screen.findByRole("menuitem", { name: "Labels" }),
      ).toBeTruthy();
      expect(screen.queryByTestId("stub-task-type-menu")).toBeNull();
    } finally {
      localHomeState.value = false;
    }
  });
});

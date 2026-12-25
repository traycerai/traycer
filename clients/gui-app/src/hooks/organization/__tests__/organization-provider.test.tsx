import {
  defaultScheduler,
  notifyManager,
  QueryClient,
  QueryClientProvider,
  queryOptions,
  useQuery,
} from "@tanstack/react-query";
import { Profiler, type ProfilerOnRenderCallback, type ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  type RenderResult,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type {
  OrganizationAction,
  OrganizationView,
} from "@traycer/protocol/host/organization/contracts";
import type { OrganizationDialog } from "@/components/organization/organization-dialogs";
import { OrganizationMetadata } from "@/components/organization/organization-metadata";
import { ownTaskLabel } from "@/__tests__/organization-label-fixtures";
import { OrganizationProvider } from "@/hooks/organization/organization-provider";
import {
  useOrganization,
  useOrganizationTasks,
  useTaskCatalogOwnerId,
  useTaskOrganization,
} from "@/hooks/organization/organization-context";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  cloudEpicTasksQueryKey,
  LIST_CLOUD_TASKS_REQUEST,
} from "@/lib/cloud-epic-tasks-query";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import { organizationKeys } from "@/lib/query-keys/organization-query-keys";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";

/** The stream transport as the provider uses it: its frames. */
interface FakeStreamClient {
  readonly subscribe: (
    method: string,
    request: { readonly taskIds: readonly string[] },
  ) => {
    readonly onServerFrame: (listener: (envelope: unknown) => void) => void;
    readonly close: () => void;
  };
}

const state = vi.hoisted(() => {
  const identity: {
    hostId: string;
    userId: string;
    authUserId: string | null;
  } = {
    hostId: "host-1",
    userId: "user-1",
    authUserId: "user-1",
  };
  const view: OrganizationView = {
    catalog: [],
    groups: { version: "0", groups: [], memberships: [] },
    appearances: [],
    taskLabels: {},
    ready: true,
    authenticationRequired: false,
    pending: [],
    failures: [],
  };
  const client = {
    getActiveHostId: () => identity.hostId,
    getRequestContextUserId: () => identity.userId,
    onChange: () => () => undefined,
  };
  // What the host answered at its last handshake: `null` before any.
  const support: { current: boolean | null } = { current: true };
  const mutateAsync = vi.fn<
    (variables: {
      readonly command: {
        readonly commandId: string;
        readonly action: OrganizationAction;
      };
    }) => Promise<unknown>
  >();
  const revalidateAuth = vi.fn<() => Promise<null>>();
  // The stream transport the surface binding hands out: `null` until a test
  // dials one.
  const stream: {
    current: { readonly wsStreamClient: FakeStreamClient } | null;
  } = { current: null };
  return {
    viewFromCache: false,
    client,
    identity,
    view,
    support,
    mutateAsync,
    revalidateAuth,
    stream,
  };
});

vi.mock("@/lib/host", () => ({
  useHostClient: () => state.client,
  useAuthService: () => ({
    revalidateCurrentContextAfterInvalidation: state.revalidateAuth,
  }),
}));

// The no-pool plan's answer: the surface client itself. These suites test the
// organization view, not the serving tier.
vi.mock("@/hooks/host/use-pool-tier", () => ({
  usePoolTierHostClient: <T,>(client: T): T => client,
  useRoutedStreamClient: (
    _method: string,
    peerHostId: string | null,
    client: FakeStreamClient | null,
  ) => ({ client, peerHostId }),
}));

vi.mock("@/hooks/host/use-reactive-host-readiness", () => ({
  useReactiveHostReadiness: () => ({
    hostId: state.identity.hostId,
    requestContextUserId: state.identity.userId,
  }),
}));

vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostMethodSupport: () => state.support.current,
  useHostSupportsMethod: () => state.support.current === true,
}));

vi.mock("@/stores/auth/auth-store", () => ({
  authorizesCloudCapability: () => true,
  useAuthStore: Object.assign(
    <T,>(
      selector: (auth: {
        readonly status: "signed-in";
        readonly contextMetadata: { readonly userId: string } | null;
        readonly shareableTeams: readonly never[];
      }) => T,
    ): T => selector(authSnapshot()),
    {
      getState: authSnapshot,
      subscribe: () => () => {},
    },
  ),
}));

function authSnapshot(): {
  readonly status: "signed-in";
  readonly contextMetadata: { readonly userId: string } | null;
  readonly shareableTeams: readonly never[];
} {
  return {
    status: "signed-in",
    shareableTeams: [],
    contextMetadata:
      state.identity.authUserId === null
        ? null
        : { userId: state.identity.authUserId },
  };
}

vi.mock("@/hooks/host/use-surface-host-stream-binding", () => ({
  useSurfaceHostStreamBinding: () => state.stream.current,
}));

vi.mock("@/hooks/host/use-host-query", () => ({
  useHostQuery: (args: {
    readonly method: string;
    readonly cacheKeyIdentity: readonly unknown[];
  }) => {
    // The real hook's entry: the view the provider writes frames into, so a
    // frame re-renders the provider through the cache as it does in the app.
    const observed = state.viewFromCache && args.method === "organization.read";
    const cached = useQuery(
      queryOptions({
        queryKey: observed
          ? [
              ...hostQueryKeys.method<HostRpcRegistry, "organization.read">(
                state.identity.hostId,
                "organization.read",
                { taskIds: [] },
              ),
              ...args.cacheKeyIdentity,
            ]
          : ["organization-provider-test", "unobserved"],
        queryFn: () => state.view,
        enabled: false,
      }),
    );
    return observed ? cached : { data: state.view };
  },
  useHostMutation: () => ({ mutateAsync: state.mutateAsync }),
}));

// The dialogs are the real ones. The sheet portals to <body> and re-asserts
// the app theme there, which this file does not stand up.
vi.mock("@/providers/use-resolved-theme", () => ({
  useResolvedTheme: () => ({ resolvedTheme: "light", themePreset: "neutral" }),
}));
vi.mock("@/lib/epic-selectors", async (load) => {
  const actual = await load<typeof import("@/lib/epic-selectors")>();
  return { ...actual, useRegisteredEpicLocalHome: () => false };
});

function emptyView(): OrganizationView {
  return {
    catalog: [],
    groups: { version: "0", groups: [], memberships: [] },
    appearances: [],
    taskLabels: {},
    ready: true,
    authenticationRequired: false,
    pending: [],
    failures: [],
  };
}

/** A view where `task-1` carries the label `Urgent`. */
function viewWithUrgentTask(): OrganizationView {
  return {
    ...emptyView(),
    taskLabels: {
      "task-1": { labels: [ownTaskLabel("Urgent", "#ff0000")], removed: [] },
    },
  };
}

/** What a host that has not retired personal groups still sends. */
const OLDER_HOST_GROUP: OrganizationView["groups"] = {
  version: "0",
  groups: [
    { groupId: "group-1", name: "Project", color: "#8ab4f8", position: 0 },
  ],
  memberships: [
    { taskId: "task-1", groupId: "group-1", position: 0 },
    { taskId: "task-2", groupId: "group-1", position: 1 },
  ],
};

function renderProvider(queryClient: QueryClient, children: ReactNode) {
  return render(
    <QueryClientProvider client={queryClient}>
      <OrganizationProvider>{children}</OrganizationProvider>
    </QueryClientProvider>,
  );
}

function resetStores(): void {
  resetNegotiatedManifests();
  state.stream.current = null;
  state.viewFromCache = false;
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  state.identity.hostId = "host-1";
  state.identity.userId = "user-1";
  state.identity.authUserId = "user-1";
  state.support.current = true;
  state.mutateAsync.mockReset();
  state.revalidateAuth.mockReset().mockResolvedValue(null);
  state.mutateAsync.mockImplementation(() =>
    Promise.resolve({
      commandId: "command-1",
      disposition: "durably-accepted",
    }),
  );
  state.view = emptyView();
}

function OrganizationStateProbe() {
  const taskOrganization = useTaskOrganization("task-1", undefined);
  return (
    <output data-testid="organization-state">
      {taskOrganization === undefined ? "hidden" : "visible"}
    </output>
  );
}

function OrganizationRenderProbe() {
  const organization = useOrganization();
  return (
    <output data-testid="organization-context">
      {String(organization?.supported)}
    </output>
  );
}

function TeamLabelCreationProbe() {
  const organization = useOrganization();
  return (
    <output data-testid="creates-team-labels">
      {String(organization?.createsTeamLabels)}
    </output>
  );
}

function TaskOrganizationRenderProbe(props: { readonly taskId: string }) {
  const organization = useTaskOrganization(props.taskId, undefined);
  return (
    <output data-testid={`task-organization-${props.taskId}`}>
      {organization?.labels.map((label) => label.name).join(",") || "none"}
    </output>
  );
}

function TaskCatalogOwnerProbe(props: { readonly taskId: string }) {
  const ownerId = useTaskCatalogOwnerId(props.taskId);
  return <output data-testid="task-catalog-owner">{ownerId}</output>;
}

/** A History-style consumer: it registers `task-1` for a chunk subscription. */
function RegisteredTaskProbe() {
  useOrganizationTasks(["task-1"]);
  return <TaskOrganizationRenderProbe taskId="task-1" />;
}

function OrganizationRefreshProbe() {
  const organization = useOrganization();
  return (
    <button type="button" onClick={() => void organization?.refresh()}>
      Refresh organization
    </button>
  );
}

function ActiveOrganizationRefreshQuery(props: {
  readonly hostId: string;
  readonly userId: string;
  readonly taskId: string;
  readonly fetch: () => void;
}) {
  useQuery(
    queryOptions({
      queryKey: [
        ...hostQueryKeys.method<HostRpcRegistry, "organization.refresh">(
          props.hostId,
          "organization.refresh",
          { taskIds: [props.taskId] },
        ),
        props.userId,
      ],
      queryFn: () => {
        props.fetch();
        return Promise.resolve(emptyView());
      },
    }),
  );
  return null;
}

function ActiveHistoryRefetchProbe(props: { readonly fetch: () => void }) {
  useQuery(
    queryOptions({
      queryKey: [
        ...hostQueryKeys.methodScope("host-1", "organization.history"),
        "active-history-refetch-probe",
      ],
      queryFn: () => {
        props.fetch();
        return Promise.resolve("history");
      },
      staleTime: Infinity,
    }),
  );
  return null;
}

beforeEach(() => {
  resetStores();
});

afterEach(() => {
  cleanup();
  resetStores();
});

describe("OrganizationProvider lifecycle projection", () => {
  it.each([
    { minor: 2, creates: "true" },
    { minor: 1, creates: "false" },
  ])(
    "lets a team label be created only where organization.command reads its owner (1.$minor)",
    ({ minor, creates }) => {
      recordNegotiatedHostManifest("host-1", {
        "organization.command": { major: 1, minor },
      });

      renderProvider(new QueryClient(), <TeamLabelCreationProbe />);

      expect(screen.getByTestId("creates-team-labels").textContent).toBe(
        creates,
      );
    },
  );

  it("commits a token-only account-wide frame once, with no render of its own for the identity re-read", async () => {
    // Each notification reaches the provider as it is made, so a re-read
    // that rendered would commit on its own instead of batching with the view.
    notifyManager.setScheduler((notify) => notify());
    onTestFinished(() => notifyManager.setScheduler(defaultScheduler));
    const subscriptions = new Map<string, (envelope: unknown) => void>();
    state.stream.current = {
      wsStreamClient: {
        subscribe: (_method, request) => ({
          onServerFrame: (listener) => {
            subscriptions.set(request.taskIds.join(","), listener);
          },
          close: () => undefined,
        }),
      },
    };
    state.view = { ...emptyView(), historyInvalidation: "token-1" };
    state.viewFromCache = true;
    const queryClient = new QueryClient();
    queryClient.setQueryData(
      organizationKeys.view("host-1", "user-1"),
      state.view,
    );
    const providerCommits = vi.fn<ProfilerOnRenderCallback>();
    render(
      <QueryClientProvider client={queryClient}>
        <Profiler id="organization-provider" onRender={providerCommits}>
          <OrganizationProvider>{null}</OrganizationProvider>
        </Profiler>
      </QueryClientProvider>,
    );
    const pushAccountWideFrame = (token: string): void => {
      act(() => {
        subscriptions.get("")?.({
          kind: "snapshot",
          hasBinaryPayload: false,
          view: { ...state.view, historyInvalidation: token },
        });
      });
    };
    pushAccountWideFrame("token-1");
    providerCommits.mockClear();

    pushAccountWideFrame("token-2");
    await waitFor(() =>
      expect(
        queryClient
          .getMutationCache()
          .getAll()
          .map((mutation) => mutation.state.status),
      ).toEqual(["success"]),
    );

    expect(state.revalidateAuth).toHaveBeenCalledTimes(1);
    // The token moved the cached view: that is the one commit.
    expect(providerCommits).toHaveBeenCalledTimes(1);
  });

  it("refreshes only the active organization scope and refuses stale live identities", async () => {
    const matchingTaskOne = vi.fn();
    const matchingTaskTwo = vi.fn();
    const otherHost = vi.fn();
    const otherUser = vi.fn();
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    renderProvider(
      queryClient,
      <>
        <OrganizationRefreshProbe />
        <ActiveOrganizationRefreshQuery
          hostId="host-1"
          userId="user-1"
          taskId="task-1"
          fetch={matchingTaskOne}
        />
        <ActiveOrganizationRefreshQuery
          hostId="host-1"
          userId="user-1"
          taskId="task-2"
          fetch={matchingTaskTwo}
        />
        <ActiveOrganizationRefreshQuery
          hostId="host-2"
          userId="user-1"
          taskId="task-1"
          fetch={otherHost}
        />
        <ActiveOrganizationRefreshQuery
          hostId="host-1"
          userId="user-2"
          taskId="task-1"
          fetch={otherUser}
        />
      </>,
    );
    await waitFor(() => {
      expect(matchingTaskOne).toHaveBeenCalledTimes(1);
      expect(matchingTaskTwo).toHaveBeenCalledTimes(1);
      expect(otherHost).toHaveBeenCalledTimes(1);
      expect(otherUser).toHaveBeenCalledTimes(1);
    });
    matchingTaskOne.mockClear();
    matchingTaskTwo.mockClear();
    otherHost.mockClear();
    otherUser.mockClear();

    fireEvent.click(
      screen.getByRole("button", { name: "Refresh organization" }),
    );
    await waitFor(() => {
      expect(matchingTaskOne).toHaveBeenCalledTimes(1);
      expect(matchingTaskTwo).toHaveBeenCalledTimes(1);
    });
    expect(otherHost).not.toHaveBeenCalled();
    expect(otherUser).not.toHaveBeenCalled();

    matchingTaskOne.mockClear();
    matchingTaskTwo.mockClear();
    state.identity.hostId = "host-2";
    fireEvent.click(
      screen.getByRole("button", { name: "Refresh organization" }),
    );
    expect(matchingTaskOne).not.toHaveBeenCalled();
    expect(matchingTaskTwo).not.toHaveBeenCalled();

    state.identity.hostId = "host-1";
    state.identity.userId = "user-2";
    fireEvent.click(
      screen.getByRole("button", { name: "Refresh organization" }),
    );
    expect(matchingTaskOne).not.toHaveBeenCalled();
    expect(matchingTaskTwo).not.toHaveBeenCalled();

    state.identity.userId = "user-1";
    state.identity.authUserId = "user-2";
    fireEvent.click(
      screen.getByRole("button", { name: "Refresh organization" }),
    );
    expect(matchingTaskOne).not.toHaveBeenCalled();
    expect(matchingTaskTwo).not.toHaveBeenCalled();
  });

  it("does not invalidate history pagination when a new page only adds metadata", () => {
    state.view = {
      ...emptyView(),
      taskLabels: {
        "task-1": { labels: [], removed: [] },
      },
    };
    const queryClient = new QueryClient();
    const invalidateQueries = vi.spyOn(queryClient, "invalidateQueries");
    const rendered = renderProvider(queryClient, null);
    act(() => {});
    invalidateQueries.mockClear();

    state.view = {
      ...state.view,
      taskLabels: {
        ...state.view.taskLabels,
        "task-2": { labels: [], removed: [] },
      },
    };
    act(() => {
      rendered.rerender(
        <QueryClientProvider client={queryClient}>
          <OrganizationProvider>{null}</OrganizationProvider>
        </QueryClientProvider>,
      );
    });

    expect(invalidateQueries).not.toHaveBeenCalled();
  });

  describe("same-account cloud task caches", () => {
    const FILTERED_REQUEST = {
      ...LIST_CLOUD_TASKS_REQUEST,
      filters: { labelNames: ["Changed"] },
    };
    const CHANGED_LABEL: OrganizationView["catalog"][number] = {
      ownerId: "user-1",
      labelId: "changed",
      name: "Changed",
      color: "#8ab4f8",
      version: "1",
      kind: "custom",
      systemKey: null,
    };

    function seedCaches(queryClient: QueryClient) {
      const keys = {
        sameHost: cloudEpicTasksQueryKey(
          "host-1",
          "user-1",
          LIST_CLOUD_TASKS_REQUEST,
        ),
        otherHost: cloudEpicTasksQueryKey(
          "host-2",
          "user-1",
          LIST_CLOUD_TASKS_REQUEST,
        ),
        otherAccount: cloudEpicTasksQueryKey(
          "host-1",
          "user-2",
          LIST_CLOUD_TASKS_REQUEST,
        ),
        filtered: cloudEpicTasksQueryKey("host-1", "user-1", FILTERED_REQUEST),
        filteredOtherHost: cloudEpicTasksQueryKey(
          "host-2",
          "user-1",
          FILTERED_REQUEST,
        ),
        filteredOtherAccount: cloudEpicTasksQueryKey(
          "host-1",
          "user-2",
          FILTERED_REQUEST,
        ),
      };
      for (const key of Object.values(keys)) {
        queryClient.setQueryData(key, { tasks: [], hasMore: false });
      }
      return keys;
    }

    function rerenderProvider(
      queryClient: QueryClient,
      rendered: RenderResult,
    ): void {
      act(() => {
        rendered.rerender(
          <QueryClientProvider client={queryClient}>
            <OrganizationProvider>{null}</OrganizationProvider>
          </QueryClientProvider>,
        );
      });
    }

    it("invalidates only organization-filtered lists when the label catalog changes", async () => {
      const queryClient = new QueryClient();
      const keys = seedCaches(queryClient);
      const rendered = renderProvider(queryClient, null);
      act(() => {});

      state.view = { ...state.view, catalog: [CHANGED_LABEL] };
      rerenderProvider(queryClient, rendered);

      await waitFor(() => {
        expect(queryClient.getQueryState(keys.filtered)?.isInvalidated).toBe(
          true,
        );
        expect(
          queryClient.getQueryState(keys.filteredOtherHost)?.isInvalidated,
        ).toBe(true);
      });
      expect(queryClient.getQueryState(keys.sameHost)?.isInvalidated).toBe(
        false,
      );
      expect(queryClient.getQueryState(keys.otherHost)?.isInvalidated).toBe(
        false,
      );
      expect(
        queryClient.getQueryState(keys.filteredOtherAccount)?.isInvalidated,
      ).toBe(false);
      expect(queryClient.getQueryState(keys.otherAccount)?.isInvalidated).toBe(
        false,
      );
    });

    it("handles every host's lists for the account, and no other account's, when the History marker moves", async () => {
      state.view = { ...emptyView(), historyInvalidation: "marker-1" };
      const queryClient = new QueryClient();
      const keys = seedCaches(queryClient);
      const rendered = renderProvider(queryClient, null);
      act(() => {});

      state.view = { ...state.view, historyInvalidation: "marker-2" };
      rerenderProvider(queryClient, rendered);

      await waitFor(() => {
        expect(queryClient.getQueryState(keys.sameHost)?.isInvalidated).toBe(
          true,
        );
        expect(queryClient.getQueryState(keys.otherHost)?.isInvalidated).toBe(
          true,
        );
        expect(queryClient.getQueryState(keys.filtered)?.isInvalidated).toBe(
          true,
        );
      });
      expect(queryClient.getQueryState(keys.otherAccount)?.isInvalidated).toBe(
        false,
      );
      expect(
        queryClient.getQueryState(keys.filteredOtherAccount)?.isInvalidated,
      ).toBe(false);
    });
  });

  it("leaves history alone when only a personal appearance changes: History draws none", () => {
    state.view = {
      ...emptyView(),
      appearances: [
        { taskId: "task-1", version: "1", color: "#8ab4f8", icon: "UX" },
      ],
    };
    const queryClient = new QueryClient();
    const invalidateQueries = vi.spyOn(queryClient, "invalidateQueries");
    const rendered = renderProvider(queryClient, null);
    act(() => {});
    invalidateQueries.mockClear();

    state.view = emptyView();
    act(() => {
      rendered.rerender(
        <QueryClientProvider client={queryClient}>
          <OrganizationProvider>{null}</OrganizationProvider>
        </QueryClientProvider>,
      );
    });

    expect(invalidateQueries).not.toHaveBeenCalledWith({
      queryKey: hostQueryKeys.methodScope("host-1", "organization.history"),
    });
  });

  it("invalidates History when its invalidation marker changes without a loaded task", () => {
    state.view = { ...emptyView(), historyInvalidation: "marker-1" };
    const queryClient = new QueryClient();
    const invalidateQueries = vi.spyOn(queryClient, "invalidateQueries");
    const rendered = renderProvider(queryClient, null);
    act(() => {});
    invalidateQueries.mockClear();

    state.view = { ...state.view, historyInvalidation: "marker-2" };
    act(() => {
      rendered.rerender(
        <QueryClientProvider client={queryClient}>
          <OrganizationProvider>{null}</OrganizationProvider>
        </QueryClientProvider>,
      );
    });

    expect(invalidateQueries).toHaveBeenCalledWith({
      queryKey: hostQueryKeys.methodScope("host-1", "organization.history"),
    });
  });

  it("invalidates the pinned list when an account-wide frame moves the History marker, and not on the first marker it sees", () => {
    const subscriptions = new Map<string, (envelope: unknown) => void>();
    state.stream.current = {
      wsStreamClient: {
        subscribe: (_method, request) => ({
          onServerFrame: (listener) => {
            subscriptions.set(request.taskIds.join(","), listener);
          },
          close: () => undefined,
        }),
      },
    };
    state.view = { ...emptyView(), historyInvalidation: "marker-1" };
    state.viewFromCache = true;
    const queryClient = new QueryClient();
    queryClient.setQueryData(
      organizationKeys.view("host-1", "user-1"),
      state.view,
    );
    const invalidateQueries = vi.spyOn(queryClient, "invalidateQueries");
    const pinnedScope = {
      queryKey: hostQueryKeys.methodScope("host-1", "epic.listPinned"),
    };
    renderProvider(queryClient, null);
    const pushAccountWideFrame = (marker: string): void => {
      act(() => {
        subscriptions.get("")?.({
          kind: "snapshot",
          hasBinaryPayload: false,
          view: { ...state.view, historyInvalidation: marker },
        });
      });
    };

    pushAccountWideFrame("marker-1");
    expect(invalidateQueries).not.toHaveBeenCalledWith(pinnedScope);

    pushAccountWideFrame("marker-2");
    expect(invalidateQueries).toHaveBeenCalledWith(pinnedScope);
  });

  describe("task chunk frames", () => {
    function streamFrames() {
      // Each cache write must reach the provider as it is made, or two frames
      // coalesce into one view change.
      notifyManager.setScheduler((notify) => notify());
      onTestFinished(() => notifyManager.setScheduler(defaultScheduler));
      const subscriptions = new Map<string, (envelope: unknown) => void>();
      state.stream.current = {
        wsStreamClient: {
          subscribe: (_method, request) => ({
            onServerFrame: (listener) => {
              subscriptions.set(request.taskIds.join(","), listener);
            },
            close: () => undefined,
          }),
        },
      };
      state.viewFromCache = true;
      const push = (key: string, patch: Partial<OrganizationView>): void => {
        const listener = subscriptions.get(key);
        if (listener === undefined) {
          throw new Error(`No subscription for "${key}"`);
        }
        act(() => {
          listener({
            kind: "snapshot",
            hasBinaryPayload: false,
            view: { ...emptyView(), ...patch },
          });
        });
      };
      return { push, hasSubscription: (key: string) => subscriptions.has(key) };
    }

    const historyScope = {
      queryKey: hostQueryKeys.methodScope("host-1", "organization.history"),
    };

    it("leaves the view's History marker and History alone when a chunk carries another token", async () => {
      const { push, hasSubscription } = streamFrames();
      state.view = { ...emptyView(), historyInvalidation: "marker-1" };
      const queryClient = new QueryClient();
      queryClient.setQueryData(
        organizationKeys.view("host-1", "user-1"),
        state.view,
      );
      const invalidateQueries = vi.spyOn(queryClient, "invalidateQueries");
      renderProvider(queryClient, <RegisteredTaskProbe />);
      await waitFor(() => expect(hasSubscription("task-1")).toBe(true));
      push("", { historyInvalidation: "marker-1" });
      invalidateQueries.mockClear();

      push("task-1", {
        historyInvalidation: "marker-other",
        taskLabels: viewWithUrgentTask().taskLabels,
      });

      expect(screen.getByTestId("task-organization-task-1").textContent).toBe(
        "Urgent",
      );
      expect(
        queryClient.getQueryData<OrganizationView>(
          organizationKeys.view("host-1", "user-1"),
        )?.historyInvalidation,
      ).toBe("marker-1");
      expect(invalidateQueries).not.toHaveBeenCalledWith(historyScope);
    });

    it("treats the first account-wide marker after a chunk as the baseline, and only the next one as a move", async () => {
      const { push, hasSubscription } = streamFrames();
      const queryClient = new QueryClient();
      queryClient.setQueryData(
        organizationKeys.view("host-1", "user-1"),
        emptyView(),
      );
      const invalidateQueries = vi.spyOn(queryClient, "invalidateQueries");
      renderProvider(queryClient, <RegisteredTaskProbe />);
      await waitFor(() => expect(hasSubscription("task-1")).toBe(true));
      push("task-1", {
        historyInvalidation: "marker-chunk",
        taskLabels: viewWithUrgentTask().taskLabels,
      });
      expect(screen.getByTestId("task-organization-task-1").textContent).toBe(
        "Urgent",
      );

      push("", { historyInvalidation: "marker-1" });
      expect(invalidateQueries).not.toHaveBeenCalledWith(historyScope);

      push("", { historyInvalidation: "marker-2" });
      expect(invalidateQueries).toHaveBeenCalledWith(historyScope);
    });

    it("keeps the team catalog a streamed task entry names", async () => {
      const { push, hasSubscription } = streamFrames();
      const queryClient = new QueryClient();
      queryClient.setQueryData(
        organizationKeys.view("host-1", "user-1"),
        emptyView(),
      );
      renderProvider(
        queryClient,
        <>
          <RegisteredTaskProbe />
          <TaskCatalogOwnerProbe taskId="task-1" />
        </>,
      );
      await waitFor(() => expect(hasSubscription("task-1")).toBe(true));

      push("task-1", {
        taskLabels: {
          "task-1": {
            ...viewWithUrgentTask().taskLabels["task-1"],
            catalogOwnerId: "team-1",
          },
        },
      });

      expect(screen.getByTestId("task-organization-task-1").textContent).toBe(
        "Urgent",
      );
      expect(screen.getByTestId("task-catalog-owner").textContent).toBe(
        "team-1",
      );
    });

    it("keeps the last marker across an account-wide answer that omits it", () => {
      const { push } = streamFrames();
      const queryClient = new QueryClient();
      queryClient.setQueryData(
        organizationKeys.view("host-1", "user-1"),
        emptyView(),
      );
      const invalidateQueries = vi.spyOn(queryClient, "invalidateQueries");
      renderProvider(queryClient, null);
      push("", { historyInvalidation: "marker-1" });

      push("", {});
      push("", { historyInvalidation: "marker-2" });

      expect(invalidateQueries).toHaveBeenCalledWith(historyScope);
    });
  });

  it("keeps context and task consumers quiet when only the History token moves", async () => {
    state.view = { ...viewWithUrgentTask(), historyInvalidation: "marker-1" };
    const queryClient = new QueryClient();
    const invalidateQueries = vi.spyOn(queryClient, "invalidateQueries");
    const historyFetch = vi.fn();
    const renders = { context: 0, task: 0 };
    const probes = (
      <>
        <Profiler
          id="organization-context"
          onRender={() => (renders.context += 1)}
        >
          <OrganizationRenderProbe />
        </Profiler>
        <Profiler id="task-organization" onRender={() => (renders.task += 1)}>
          <TaskOrganizationRenderProbe taskId="task-1" />
        </Profiler>
        <ActiveHistoryRefetchProbe fetch={historyFetch} />
      </>
    );
    const rendered = renderProvider(queryClient, probes);

    await waitFor(() => {
      expect(historyFetch).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId("task-organization-task-1").textContent).toBe(
        "Urgent",
      );
    });
    const baseline = { ...renders };
    historyFetch.mockClear();
    invalidateQueries.mockClear();

    state.view = { ...state.view, historyInvalidation: "marker-2" };
    act(() => {
      rendered.rerender(
        <QueryClientProvider client={queryClient}>
          <OrganizationProvider>{probes}</OrganizationProvider>
        </QueryClientProvider>,
      );
    });

    expect(renders).toEqual(baseline);
    const historyInvalidation = {
      queryKey: hostQueryKeys.methodScope("host-1", "organization.history"),
    };
    expect(
      invalidateQueries.mock.calls.filter(
        ([filters]) =>
          JSON.stringify(filters) === JSON.stringify(historyInvalidation),
      ),
    ).toHaveLength(1);
    await waitFor(() => expect(historyFetch).toHaveBeenCalledTimes(1));
    expect(invalidateQueries).toHaveBeenCalledWith({
      ...historyInvalidation,
    });
  });

  it("draws no group or personal appearance, and sends nothing, whatever an older host reports", async () => {
    state.view = {
      ...viewWithUrgentTask(),
      groups: OLDER_HOST_GROUP,
      appearances: [
        { taskId: "task-1", version: "1", color: "#123456", icon: "UX" },
      ],
    };
    const queryClient = new QueryClient();
    const rendered = renderProvider(
      queryClient,
      <TaskOrganizationRenderProbe taskId="task-1" />,
    );

    await waitFor(() =>
      expect(screen.getByTestId("task-organization-task-1").textContent).toBe(
        "Urgent",
      ),
    );

    state.view = {
      ...state.view,
      groups: { ...OLDER_HOST_GROUP, version: "1" },
      appearances: [
        { taskId: "task-1", version: "2", color: "#654321", icon: "AB" },
      ],
    };
    act(() => {
      rendered.rerender(
        <QueryClientProvider client={queryClient}>
          <OrganizationProvider>
            <TaskOrganizationRenderProbe taskId="task-1" />
          </OrganizationProvider>
        </QueryClientProvider>,
      );
    });

    expect(screen.getByTestId("task-organization-task-1").textContent).toBe(
      "Urgent",
    );
    expect(state.mutateAsync).not.toHaveBeenCalled();
  });

  it("opens no task for the other members of a group an older host still sends", async () => {
    state.view = { ...viewWithUrgentTask(), groups: OLDER_HOST_GROUP };
    useEpicCanvasStore.getState().openEpicTab("task-1", "Task 1");
    renderProvider(
      new QueryClient(),
      <TaskOrganizationRenderProbe taskId="task-1" />,
    );

    await waitFor(() =>
      expect(screen.getByTestId("task-organization-task-1").textContent).toBe(
        "Urgent",
      ),
    );

    const { openTabOrder, tabsById } = useEpicCanvasStore.getState();
    expect(openTabOrder.map((tabId) => tabsById[tabId]?.epicId)).toEqual([
      "task-1",
    ]);
  });

  it("does not re-render one task's organization probe when another task's labels change", async () => {
    state.view = viewWithUrgentTask();
    const queryClient = new QueryClient();
    let renders = 0;
    const probe = (
      <Profiler id="task-organization" onRender={() => (renders += 1)}>
        <TaskOrganizationRenderProbe taskId="task-1" />
      </Profiler>
    );
    const rendered = renderProvider(queryClient, probe);
    await waitFor(() =>
      expect(screen.getByTestId("task-organization-task-1").textContent).toBe(
        "Urgent",
      ),
    );
    const baseline = renders;

    state.view = {
      ...state.view,
      taskLabels: {
        ...state.view.taskLabels,
        "task-2": { labels: [], removed: [] },
      },
    };
    act(() => {
      rendered.rerender(
        <QueryClientProvider client={queryClient}>
          <OrganizationProvider>{probe}</OrganizationProvider>
        </QueryClientProvider>,
      );
    });

    expect(renders).toBe(baseline);
  });

  it("shows a new label on a task, and none of the group an older host still sends", () => {
    state.view = { ...emptyView(), groups: OLDER_HOST_GROUP };
    const queryClient = new QueryClient();
    const metadata = (
      <OrganizationMetadata taskId="task-1" canEdit fallback={undefined} />
    );
    const rendered = renderProvider(queryClient, metadata);
    expect(screen.queryByRole("button", { name: /^Task organization/ })).toBe(
      null,
    );

    state.view = {
      ...state.view,
      taskLabels: {
        "task-1": {
          labels: [
            {
              ownerId: "user-1",
              labelId: "label-1",
              kind: "custom",
              systemKey: null,
              name: "Urgent",
              color: "#ff0000",
              version: "1",
              assignmentId: "assignment-1",
            },
          ],
          removed: [],
        },
      },
    };
    act(() => {
      rendered.rerender(
        <QueryClientProvider client={queryClient}>
          <OrganizationProvider>{metadata}</OrganizationProvider>
        </QueryClientProvider>,
      );
    });

    expect(
      screen.getByRole("button", {
        name: "Task organization: Label: Urgent",
      }),
    ).toBeTruthy();
  });

  it("hides organization state while the host request context belongs to another account", async () => {
    state.view = viewWithUrgentTask();
    const queryClient = new QueryClient();
    const rendered = renderProvider(queryClient, <OrganizationStateProbe />);

    await waitFor(() =>
      expect(screen.getByTestId("organization-state").textContent).toBe(
        "visible",
      ),
    );

    state.identity.authUserId = "user-2";
    act(() => {
      rendered.rerender(
        <QueryClientProvider client={queryClient}>
          <OrganizationProvider>
            <OrganizationStateProbe />
          </OrganizationProvider>
        </QueryClientProvider>,
      );
    });

    expect(screen.getByTestId("organization-state").textContent).toBe("hidden");
  });
});

describe("OrganizationProvider host support", () => {
  function SupportProbe() {
    const organization = useOrganization();
    const taskOrganization = useTaskOrganization("task-1", undefined);
    return (
      <output data-testid="support">
        {`${String(organization?.hostSupport)} ${String(organization?.supported)} ${taskOrganization === undefined ? "no-view" : "view"}`}
      </output>
    );
  }

  it.each([
    { hostSupport: true, expected: "true true view" },
    { hostSupport: false, expected: "false false view" },
    { hostSupport: null, expected: "null false view" },
  ])(
    "reports $hostSupport as the host's answer and keeps the cached view on screen",
    ({ hostSupport, expected }) => {
      state.support.current = hostSupport;
      state.view = viewWithUrgentTask();

      renderProvider(new QueryClient(), <SupportProbe />);

      expect(screen.getByTestId("support").textContent).toBe(expected);
    },
  );
});

describe("OrganizationProvider dialogs", () => {
  const LABELS_SHEET: OrganizationDialog = {
    kind: "task-labels-sheet",
    taskId: "task-1",
    title: "Task",
    rights: { kind: "row", canEdit: true },
  };

  function OpenDialog(props: { readonly dialog: OrganizationDialog }) {
    const organization = useOrganization();
    return (
      <button
        type="button"
        onClick={() => organization?.openDialog(props.dialog)}
      >
        Open dialog
      </button>
    );
  }

  function openDialog(dialog: OrganizationDialog): void {
    renderProvider(new QueryClient(), <OpenDialog dialog={dialog} />);
    fireEvent.click(screen.getByRole("button", { name: "Open dialog" }));
  }

  it("shows the phone's Labels sheet while the host cannot take organization commands, where its rows turn read-only", () => {
    state.support.current = false;

    openDialog(LABELS_SHEET);

    expect(screen.getByRole("dialog", { name: "Labels" })).toBeTruthy();
  });

  it("never shows the phone's Labels sheet while the host's request context belongs to another account", () => {
    state.identity.authUserId = "user-2";

    openDialog(LABELS_SHEET);

    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it.each([
    { hostSupport: true, shown: true },
    { hostSupport: false, shown: false },
  ])(
    "shows the Manage labels window only while the host takes organization commands ($hostSupport)",
    ({ hostSupport, shown }) => {
      state.support.current = hostSupport;

      openDialog({ kind: "manage-labels" });

      expect(
        screen.queryByRole("dialog", { name: "Manage Labels" }) !== null,
      ).toBe(shown);
    },
  );
});

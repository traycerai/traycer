import {
  QueryClient,
  QueryClientProvider,
  useQuery,
  queryOptions,
} from "@tanstack/react-query";
import {
  act,
  cleanup,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect, type ReactNode } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { IdleSandboxes } from "@traycer-clients/shared/environment/configuration-hosts";
import type { SourceComputer } from "@/lib/task-move/task-move-overview";
import { runningShell } from "@/stores/chats/test-support/running-shell";
import { __getChatSessionRegistryForTests } from "@/lib/registries/chat-session-registry";
import { warmChatSession } from "./warm-chat-session";
import type { TaskMoveCall } from "@traycer-clients/shared/host-client/task-move";
import { signalSource } from "@/lib/auth/__tests__/sign-in-moves-fixture";
import { INPUTS } from "@/lib/task-move/__tests__/task-move-fixtures";
import { invalidateAfterRead } from "@/lib/query/invalidate-after-read";
import { useTaskMoveDialogStore } from "@/stores/task-move/task-move-dialog-store";

const REVIEW_INVENTORY_KEY = ["test-move-review-inventory"] as const;

interface Collaborators {
  readonly data:
    | {
        readonly directUsers: ReadonlyArray<unknown>;
        readonly teams?: readonly [];
        readonly ownerTeam: {
          readonly teamId: string;
          readonly role: "owner" | "editor";
          readonly teamName: string;
          readonly members: ReadonlyArray<{
            readonly userId: string;
            readonly displayName: string;
            readonly email: string;
          }>;
        } | null;
      }
    | undefined;
  readonly isError: boolean;
}

const harness = vi.hoisted(() => ({
  collaborators: { data: undefined, isError: false } as Collaborators,
  collaboratorsRefetchSuccess: true,
  environmentListFailed: false,
  environmentListRefetchSuccess: true,
  directoryRefetchSuccess: true,
  chatRefetchSuccess: true,
  chatIsError: false,
  failedBindings: [] as ReadonlyArray<string>,
  boundHosts: [] as ReadonlyArray<string>,
  bindingRetryCalls: 0,
  setupRefresh: null as (() => Promise<void>) | null,
  targetRole: "editor" as "admin" | "editor",
  hostLists: new Map<string, ReadonlyArray<unknown> | null>(),
  askedIdleSandboxes: new Set<string>(),
  asked: [] as ReadonlyArray<string>,
  // While set, every list read waits for it.
  gate: null as Promise<void> | null,
  projectedTitles: null as Record<
    string,
    { readonly title: string; readonly userId: string }
  > | null,
  directory: [] as ReadonlyArray<{
    readonly hostId: string;
    readonly label: string;
    readonly kind: "local" | "remote";
  }>,
  // `null`: the computers' own answers are still coming.
  ownSettings: null as ReadonlyArray<string> | null,
  onHostIds: [] as ReadonlyArray<string>,
  statusAsked: [] as ReadonlyArray<string>,
  extraChats: [] as ReadonlyArray<object>,
  // The list gave up, as an older host's refusal does.
  chatListFailed: false,
  refreshMembers: vi.fn<() => Promise<void>>(),
  refreshChats: vi.fn<() => Promise<{ isSuccess: boolean }>>(),
  reviewInventory: null as
    | (() => Promise<{ chats: ReadonlyArray<object> }>)
    | null,
  inventoryPresented:
    vi.fn<(answer: { chats: ReadonlyArray<object> }) => void>(),
  taskMove: vi.fn<(call: TaskMoveCall) => Promise<unknown>>(),
  secretsReachComputers: false,
}));

vi.mock("@/hooks/host/use-host-lease", () => ({
  useHostLeases: () =>
    harness.onHostIds.map((hostId) => ({
      hostId,
      status: "ready",
      dead: null,
    })),
}));

vi.mock("@/hooks/environment/use-host-environment-bindings-query", () => ({
  hostEnvironmentBindingQueryKey: (hostId: string, viewerUserId: string) =>
    ["test-environment-binding", hostId, viewerUserId] as const,
  useHostEnvironmentBindings: (hostIds: ReadonlyArray<string>) => {
    harness.statusAsked = hostIds;
    return {
      byHostId: new Map(
        hostIds
          .filter((hostId) => harness.boundHosts.includes(hostId))
          .map((hostId) => [hostId, {}]),
      ),
      ownSettingsHostIds: (harness.ownSettings ?? []).filter((hostId) =>
        hostIds.includes(hostId),
      ),
      failedHostIds: harness.failedBindings.filter((hostId) =>
        hostIds.includes(hostId),
      ),
      retryFailed: () => {
        harness.bindingRetryCalls += 1;
      },
    };
  },
}));
vi.mock("@/hooks/host/use-reactive-local-host-id", () => ({
  useReactiveLocalHostId: () => "host-local",
}));
vi.mock("@/hooks/environment/use-environment-members-list", () => ({
  useEnvironmentMembersList: (environmentId: string | null) => ({
    members:
      environmentId === "env-acme"
        ? [
            {
              userId: "user-me",
              displayName: "Alex Rivera",
              effectiveRole: "admin",
              inviteState: "accepted",
            },
            {
              userId: "user-dana",
              displayName: "Dana Whitfield",
              effectiveRole: "admin",
              inviteState: "accepted",
            },
            {
              userId: "user-editor",
              displayName: "Alex Brown",
              effectiveRole: "editor",
              inviteState: "accepted",
            },
            {
              userId: "user-pending",
              displayName: "Pending Person",
              effectiveRole: "admin",
              inviteState: "pending",
            },
          ]
        : [
            {
              userId: "user-me",
              displayName: "Alex Rivera",
              effectiveRole: "admin",
              inviteState: "accepted",
            },
            {
              userId: "user-north-admin",
              displayName: "Northwind Admin",
              effectiveRole: "admin",
              inviteState: "accepted",
            },
          ],
  }),
}));

vi.mock("@/lib/registries/epic-session-registry", async () => ({
  ...(
    await import("@/lib/registries/test-support/session-controller-load-stubs")
  ).EPIC_SESSION_REGISTRY_LOAD_STUBS,
  EpicSessionContext: (await import("react")).createContext(null),
  getOpenEpicRegistry: () => ({
    nextByteEvictionGraceDeadlineMs: () => null,
    subscribe: () => () => undefined,
    peek: () =>
      harness.projectedTitles === null
        ? null
        : {
            store: {
              getState: () => ({ chats: { byId: harness.projectedTitles } }),
            },
          },
  }),
}));

const reviewAuth = {
  ...signalSource("user-me").auth,
  taskMove: harness.taskMove,
  chosenSignIn: () => ({
    userId: "user-me",
    identityGeneration: 1,
    accountGeneration: 1,
    sessionFamily: "fixture-session",
  }),
};
vi.mock("@/lib/host", () => ({
  useHostClient: () => null,
  useHostBinding: () => ({ auth: reviewAuth }),
}));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(),
  useRouterState: (options: {
    select: (state: {
      location: { pathname: string; search: string };
    }) => unknown;
  }) => options.select({ location: { pathname: "/", search: "" } }),
}));
vi.mock("@/hooks/task-move/use-task-move-navigation", () => ({
  useTaskMoveNavigation: () => vi.fn(),
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  useCloudChatViewerId: () => "user-me",
  useCloudChatList: () => {
    const review = useQuery(
      queryOptions({
        queryKey: REVIEW_INVENTORY_KEY,
        queryFn: () =>
          harness.reviewInventory?.() ?? Promise.resolve({ chats: [] }),
        enabled: harness.reviewInventory !== null,
      }),
    );
    const { data } = review;
    useEffect(() => {
      if (data !== undefined) harness.inventoryPresented(data);
    }, [data]);
    if (harness.reviewInventory !== null) return review;
    return harness.chatListFailed
      ? {
          data: undefined,
          isError: true,
          refetch: harness.refreshChats,
        }
      : {
          data: {
            chats: [
              {
                identity: {
                  taskId: "task-1",
                  chatId: "c-box",
                  ownerUserId: "env-acme",
                },
                ownerHostId: "host-box",
                creatorUserId: "user-dana",
                visibility: "task",
                title: "On the team computer",
                parentChatId: null,
                isOwnedByViewer: false,
              },
              {
                identity: {
                  taskId: "task-1",
                  chatId: "c-dana",
                  ownerUserId: "user-dana",
                },
                ownerHostId: "host-dana",
                creatorUserId: "user-dana",
                visibility: "task",
                title: "On Dana's laptop",
                parentChatId: null,
                isOwnedByViewer: false,
              },
              ...harness.extraChats,
            ],
          },
          isError: harness.chatIsError,
          refetch: harness.refreshChats,
        };
  },
}));
vi.mock("@/hooks/epics/use-epic-collaborators-query", () => ({
  useEpicCollaboratorsQuery: () => ({
    ...harness.collaborators,
    query: {
      refetch: async () => {
        await harness.refreshMembers();
        return { isSuccess: harness.collaboratorsRefetchSuccess };
      },
    },
  }),
}));
vi.mock("@/hooks/environment/use-environment-list-query", () => ({
  useEnvironmentListQuery: () => ({
    isError: harness.environmentListFailed,
    refetch: vi.fn(() =>
      Promise.resolve({ isSuccess: harness.environmentListRefetchSuccess }),
    ),
    data: {
      environments: [
        {
          environmentId: "env-acme",
          kind: "team",
          ownerId: "team-acme",
          label: "Acme Platform",
          effectiveRole: "admin",
        },
        {
          environmentId: "env-north",
          kind: "team",
          ownerId: "team-north",
          label: "Northwind",
          effectiveRole: harness.targetRole,
        },
      ],
    },
  }),
}));
// The app's lists over the real query cache, with its one-minute freshness:
// a list read in the last minute is not read again on mount. An environment
// missing from `harness.hostLists` never answers; `null` fails.
vi.mock("@/hooks/environment/use-environment-host-lists-query", async () => {
  const { useQueries } = await import("@tanstack/react-query");
  const { environmentCloudQuery } =
    await import("@/hooks/environment/use-environment-cloud");
  const { hostListKeyIdentity } =
    await import("@/hooks/environment/environment-host-list-key");
  return {
    useEnvironmentHostLists: (
      environmentIds: ReadonlyArray<string>,
      _enabled: boolean,
      idleSandboxes: IdleSandboxes,
    ) => {
      harness.askedIdleSandboxes.add(idleSandboxes);
      return useQueries({
        queries: environmentIds.map((environmentId) => ({
          queryKey: environmentCloudQuery(
            "environment.host.list",
            { environmentId },
            "user-me",
            hostListKeyIdentity(idleSandboxes),
          ).queryKey,
          queryFn: async () => {
            if (harness.gate !== null) await harness.gate;
            const hosts = harness.hostLists.get(environmentId);
            if (hosts === undefined) return new Promise<never>(() => {});
            if (hosts === null) throw new Error("refused");
            return { hosts };
          },
          staleTime: 60_000,
          retry: false,
        })),
        combine: (results) => {
          const hostsByEnvironmentId = new Map<
            string,
            ReadonlyArray<unknown>
          >();
          const failedEnvironmentIds = new Set<string>();
          results.forEach((result, index) => {
            if (result.status === "error") {
              failedEnvironmentIds.add(environmentIds[index]);
            } else if (result.data !== undefined) {
              hostsByEnvironmentId.set(
                environmentIds[index],
                result.data.hosts,
              );
            }
          });
          return { hostsByEnvironmentId, failedEnvironmentIds };
        },
      });
    },
  };
});
vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryList: () => ({
    data: harness.directory,
    refetch: vi.fn(() =>
      Promise.resolve({ isSuccess: harness.directoryRefetchSuccess }),
    ),
  }),
}));
vi.mock("@/hooks/task-move/use-task-move-destination-setup", () => ({
  useTaskMoveDestinationSetup: () => ({
    access: { canEdit: true, transportReadOnly: false },
    secrets: { status: "ok", names: new Set(), computerNames: new Set() },
    secretsReachComputers: harness.secretsReachComputers,
    connectors: {
      services: { status: "ok", services: [] },
      servers: { status: "ok", servers: [] },
    },
    refresh: () => harness.setupRefresh?.() ?? Promise.resolve(),
  }),
}));
vi.mock("@/hooks/task-move/use-task-move-computers", () => ({
  useTaskMoveSourceComputers: (
    _taskId: string,
    hostIds: ReadonlyArray<string>,
  ): {
    readonly sources: ReadonlyArray<SourceComputer>;
    readonly isRefetching: boolean;
  } => {
    harness.asked = hostIds;
    return {
      sources: hostIds.map((hostId) => ({
        hostId,
        label: "build-box-01",
        state: "ok",
        facts: { truncated: false, chats: [], folders: [] },
      })),
      isRefetching: false,
    };
  },
  useTaskMoveTargetComputers: () =>
    harness.reviewInventory === null ? [] : INPUTS.targets,
}));

const { useTaskMoveReads } = await import("../use-task-move-reads");
const { hostListKeyIdentity } =
  await import("@/hooks/environment/environment-host-list-key");
const { environmentCloudQuery } =
  await import("@/hooks/environment/use-environment-cloud");
const { hostEnvironmentBindingQueryKey } =
  await import("@/hooks/environment/use-host-environment-bindings-query");

function newClient(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

function openReads(client: QueryClient) {
  return openReadsFor(client, TARGET);
}

function openReadsFor(client: QueryClient, target: typeof TARGET) {
  return renderHook(() => useTaskMoveReads(target, false), {
    wrapper: ({ children }: { readonly children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
}

const TARGET = {
  taskId: "task-1",
  taskTitle: "Checkout latency",
  environmentId: "env-north",
  teamName: "Northwind",
};

const TEAM_OWNED: Collaborators = {
  data: {
    directUsers: [],
    ownerTeam: {
      teamId: "team-acme",
      teamName: "Acme Platform",
      role: "owner",
      members: [
        {
          userId: "user-dana",
          displayName: "Dana Whitfield",
          email: "dana@acme.com",
        },
      ],
    },
  },
  isError: false,
};

beforeEach(() => {
  harness.collaborators = { data: undefined, isError: false };
  harness.collaboratorsRefetchSuccess = true;
  harness.environmentListFailed = false;
  harness.environmentListRefetchSuccess = true;
  harness.directoryRefetchSuccess = true;
  harness.chatRefetchSuccess = true;
  harness.chatIsError = false;
  harness.failedBindings = [];
  harness.boundHosts = [];
  harness.bindingRetryCalls = 0;
  harness.setupRefresh = null;
  harness.targetRole = "editor";
  harness.hostLists = new Map([["env-north", []]]);
  harness.asked = [];
  harness.askedIdleSandboxes = new Set();
  harness.directory = [];
  harness.ownSettings = null;
  harness.onHostIds = [];
  harness.statusAsked = [];
  harness.gate = null;
  harness.projectedTitles = null;
  harness.extraChats = [];
  harness.chatListFailed = false;
  harness.reviewInventory = null;
  harness.inventoryPresented.mockClear();
  harness.taskMove.mockReset();
  harness.refreshMembers.mockReset().mockResolvedValue(undefined);
  harness.refreshChats
    .mockReset()
    .mockImplementation(() =>
      Promise.resolve({ isSuccess: harness.chatRefetchSuccess }),
    );
  harness.secretsReachComputers = false;
});

afterEach(() => {
  cleanup();
  useTaskMoveDialogStore.getState().reset();
  __getChatSessionRegistryForTests().disposeAll();
});

it.each([true, false])(
  "Check again reports the explicit answer (successful: %s) while a follow-up waits",
  async (succeeds) => {
    const { TaskMoveDialogHost } =
      await import("@/components/task-move/task-move-dialog");
    const client = newClient();
    const previousStatus = useAuthStore.getState().status;
    onTestFinished(() => useAuthStore.setState({ status: previousStatus }));
    useAuthStore.setState({ status: "signed-in" });
    const inventory = {
      chats: [
        {
          identity: {
            taskId: TARGET.taskId,
            chatId: "c-api",
            ownerUserId: "user-me",
          },
          ownerHostId: "host-local",
          visibility: "task",
          title: "Find the p99 regression",
          parentChatId: null,
        },
      ],
    };
    const explicit = Promise.withResolvers<typeof inventory>();
    const followUp = Promise.withResolvers<typeof inventory>();
    const read = vi
      .fn<() => Promise<{ chats: ReadonlyArray<object> }>>()
      .mockResolvedValue(inventory)
      .mockResolvedValueOnce(inventory)
      .mockReturnValueOnce(explicit.promise)
      .mockReturnValueOnce(followUp.promise);
    harness.reviewInventory = read;
    harness.collaborators = {
      data: {
        directUsers: [{ userId: "user-me", role: "owner" }],
        teams: [],
        ownerTeam: null,
      },
      isError: false,
    };
    harness.directory = [
      { hostId: "host-local", label: "Laptop", kind: "local" },
    ];
    const preview = INPUTS.preview;
    if (preview === null) throw new Error("Missing the move preview fixture");
    let refused = true;
    harness.taskMove.mockImplementation((call) =>
      Promise.resolve(
        call.op === "preview"
          ? {
              kind: "preview",
              preview: {
                ...preview,
                refusals: refused ? ["CO_OWNER_OUTSIDE_TEAM"] : [],
              },
            }
          : { kind: "move", move: null, startsAllowed: true },
      ),
    );
    render(
      <QueryClientProvider client={client}>
        <TaskMoveDialogHost />
      </QueryClientProvider>,
    );
    act(() => useTaskMoveDialogStore.getState().openOverview(TARGET));
    const button = await screen.findByRole("button", { name: "Check again" });
    refused = false;
    await userEvent.click(button);
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));

    const queued = invalidateAfterRead(client, REVIEW_INVENTORY_KEY);
    await act(async () => {
      if (succeeds) explicit.resolve(inventory);
      else explicit.reject(new Error("The explicit inventory read failed"));
      await explicit.promise.catch(() => undefined);
    });
    await waitFor(() => expect(read).toHaveBeenCalledTimes(3));
    expect(client.isFetching({ queryKey: REVIEW_INVENTORY_KEY })).toBe(1);
    if (succeeds) {
      expect(await screen.findByTestId("task-move-start")).toBeTruthy();
    } else {
      await screen.findByText("We couldn’t check this move");
    }
    const newerInventory = {
      chats: inventory.chats.map((chat) => ({
        ...chat,
        title: "Updated title",
      })),
    };
    await act(async () => {
      followUp.resolve(newerInventory);
      await queued;
    });
    await waitFor(() =>
      expect(harness.inventoryPresented).toHaveBeenCalledWith(newerInventory),
    );
    if (succeeds) {
      expect(screen.queryByText("We couldn’t check this move")).toBeNull();
    } else {
      expect(screen.queryByTestId("task-move-start")).toBeNull();
      expect(screen.getByText("We couldn’t check this move")).toBeTruthy();
    }
  },
);

it("updates the move warning when a managed shell starts in an open chat", () => {
  warmChatSession("c-dana", "host-dana");
  const handle = __getChatSessionRegistryForTests()
    .listHandles()
    .find((candidate) => candidate.chatId === "c-dana");
  if (handle === undefined) throw new Error("Expected the registered chat");
  const { result } = openReads(newClient());
  expect(result.current.inputs.runningShellChatIds.has("c-dana")).toBe(false);

  act(() =>
    handle.store.setState({ managedCommands: [runningShell("c-dana")] }),
  );

  expect(result.current.inputs.runningShellChatIds.has("c-dana")).toBe(true);
  act(() => handle.store.setState({ managedCommands: [] }));
  expect(result.current.inputs.runningShellChatIds.has("c-dana")).toBe(false);
});

describe("useTaskMoveReads for a team's task", () => {
  it("uses the person's source when the team is an editor on a shared task", () => {
    harness.collaborators = {
      data: {
        directUsers: [
          {
            userId: "user-me",
            role: "owner",
            displayName: "Alex Rivera",
            email: "alex@example.com",
          },
        ],
        ownerTeam: {
          teamId: "team-north",
          teamName: "Northwind",
          role: "editor",
          members: [],
        },
      },
      isError: false,
    };
    const { result } = openReads(newClient());
    expect(result.current.inputs.direction).toBe("personal-to-team");
    expect(result.current.source).toEqual({
      kind: "personal",
      name: "Personal",
    });
  });

  it("plans nothing until the owner and the owning team's computers are known", () => {
    const previous = useAuthStore.getState().status;
    onTestFinished(() => useAuthStore.setState({ status: previous }));
    useAuthStore.setState({ status: "signed-in" });
    const pending = openReads(newClient());
    expect(pending.result.current.loading).toBe(true);
    expect(pending.result.current.source).toEqual({ kind: "loading" });
    expect(pending.result.current.inputs.sources).toEqual([]);
    cleanup();

    harness.collaborators = TEAM_OWNED;
    const noHosts = openReads(newClient());
    expect(noHosts.result.current.loading).toBe(true);
    expect(harness.asked).toEqual([]);
  });

  it("shows a failed owner read as failed, never as the person's own task", () => {
    harness.collaborators = { data: undefined, isError: true };
    const { result } = openReads(newClient());
    expect(result.current.failed).toBe(true);
    expect(result.current.loading).toBe(false);
  });

  it("shows a chat list that gave up as failed, not checking", () => {
    harness.collaborators = TEAM_OWNED;
    harness.chatListFailed = true;
    const { result } = openReads(newClient());
    expect(result.current.failed).toBe(true);
    expect(result.current.loading).toBe(false);
  });

  it("stops with a refusal when the team that owns the task is not one of the viewer's teams, instead of waiting for its computers", () => {
    harness.collaborators = {
      data: {
        directUsers: [],
        ownerTeam: {
          teamId: "team-elsewhere",
          teamName: "team-elsewhere",
          role: "owner",
          members: [],
        },
      },
      isError: false,
    };
    const { result } = openReads(newClient());
    expect(result.current.outsideOwner).toBe(true);
    expect(result.current.failed).toBe(true);
    expect(result.current.loading).toBe(false);
  });

  it("retries failed task members and the request source computers together", async () => {
    harness.collaborators = { data: undefined, isError: true };
    harness.refreshMembers.mockImplementation(() => {
      harness.collaborators = TEAM_OWNED;
      return Promise.resolve();
    });
    harness.hostLists = new Map([["env-acme", []]]);
    const client = newClient();
    const view = renderHook(
      () =>
        useTaskMoveReads({ ...TARGET, environmentId: "env-acme" }, "request"),
      {
        wrapper: ({ children }: { readonly children: ReactNode }) => (
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        ),
      },
    );
    await waitFor(() => expect(view.result.current.failed).toBe(true));
    await waitFor(() => expect(client.isFetching()).toBe(0));
    harness.hostLists.set("env-acme", [
      { hostId: "host-box", hostLabel: "Office", reachable: false },
    ]);
    act(() => view.result.current.refreshSources());
    await waitFor(() =>
      expect(view.result.current.inputs.sources).toContainEqual({
        hostId: "host-box",
        label: "Office",
        state: "off",
      }),
    );
    expect(view.result.current.failed).toBe(false);
  });

  it("rechecks the owning team's list for a computer that was off in the picker", async () => {
    harness.collaborators = TEAM_OWNED;
    const host = {
      hostId: "host-box",
      hostLabel: "Test desktop",
      reachable: false,
    };
    harness.hostLists = new Map([["env-acme", [host]]]);
    const client = newClient();
    const { result } = renderHook(
      () =>
        useTaskMoveReads({ ...TARGET, environmentId: "env-acme" }, "request"),
      {
        wrapper: ({ children }: { readonly children: ReactNode }) => (
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        ),
      },
    );
    await waitFor(() =>
      expect(result.current.inputs.sources).toContainEqual({
        hostId: "host-box",
        label: "Test desktop",
        state: "off",
      }),
    );
    const gate = Promise.withResolvers<void>();
    harness.gate = gate.promise;
    harness.hostLists.set("env-acme", null);
    act(() => result.current.refreshSources());
    await waitFor(() => expect(result.current.recheckingSources).toBe(true));
    gate.resolve();
    await waitFor(() => expect(result.current.failed).toBe(true));
    expect(harness.refreshChats).toHaveBeenCalledOnce();
    await waitFor(() => expect(result.current.recheckingSources).toBe(false));
    harness.hostLists.set("env-acme", [{ ...host, reachable: true }]);
    act(() => result.current.refreshSources());
    await waitFor(() => expect(harness.asked).toEqual(["host-box"]));
  });

  it("preserves the privacy of another person's root on a team task", async () => {
    harness.collaborators = TEAM_OWNED;
    harness.hostLists.set("env-acme", []);
    harness.extraChats = [
      {
        identity: {
          taskId: "task-1",
          chatId: "personal",
          ownerUserId: "user-dana",
        },
        ownerHostId: "host-dana",
        visibility: "private",
        isOwnedByViewer: false,
        parentChatId: null,
      },
    ];
    const { result } = openReads(newClient());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(
      result.current.inputs.chats.find((c) => c.chatId === "personal")
        ?.isPrivate,
    ).toBe(true);
  });

  it("asks the team's reachable computers without using the owner's name for a missing computer", async () => {
    harness.collaborators = TEAM_OWNED;
    harness.hostLists = new Map([
      ["env-north", []],
      [
        "env-acme",
        [{ hostId: "host-box", hostLabel: "build-box-01", reachable: true }],
      ],
    ]);
    const { result } = openReads(newClient());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.inputs.direction).toBe("team-to-team");
    expect(harness.asked).toEqual(["host-box"]);
    expect(
      result.current.inputs.sources.find(
        (source) => source.hostId === "host-dana",
      ),
    ).toEqual({ hostId: "host-dana", label: "", state: "unlisted" });
  });
});

it.each([true, false])(
  "gives the review the destination's own word on secrets reaching computers (%s)",
  (reach) => {
    harness.secretsReachComputers = reach;
    const { result } = openReads(newClient());
    expect(result.current.inputs.secretsReachComputers).toBe(reach);
  },
);

describe("useTaskMoveReads for a person's task", () => {
  it("asks the target team's computer that runs the person's own agent", async () => {
    harness.extraChats = [
      {
        identity: {
          taskId: "task-1",
          chatId: "c-mine",
          ownerUserId: "user-me",
        },
        ownerHostId: "host-box",
        visibility: "task",
        title: "Mine, on the team computer",
        parentChatId: null,
        isOwnedByViewer: true,
      },
    ];
    harness.collaborators = {
      data: { directUsers: [], ownerTeam: null },
      isError: false,
    };
    harness.hostLists = new Map([
      [
        "env-acme",
        [{ hostId: "host-box", hostLabel: "build-box-01", reachable: true }],
      ],
    ]);
    const { result } = openReadsFor(newClient(), {
      ...TARGET,
      environmentId: "env-acme",
      teamName: "Acme Platform",
    });
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.inputs.targetMemberCount).toBe(3);
    expect(result.current.inputs.direction).toBe("personal-to-team");
    expect(harness.asked).toEqual(["host-box"]);
  });
});

describe("useTaskMoveReads with a list read in the last minute", () => {
  function cachedOff(): QueryClient {
    const client = newClient();
    client.setQueryData(
      environmentCloudQuery(
        "environment.host.list",
        { environmentId: "env-north" },
        "user-me",
        hostListKeyIdentity("listed"),
      ).queryKey,
      {
        hosts: [
          { hostId: "host-box", hostLabel: "build-box-01", reachable: false },
        ],
      },
    );
    return client;
  }

  beforeEach(() => {
    harness.collaborators = {
      data: { directUsers: [], ownerTeam: null },
      isError: false,
    };
  });

  it("reads the team's computers again on open and plans only from that answer", async () => {
    let answer: () => void = () => undefined;
    harness.gate = new Promise<void>((resolve) => {
      answer = resolve;
    });
    harness.hostLists = new Map([
      [
        "env-north",
        [{ hostId: "host-box", hostLabel: "build-box-01", reachable: true }],
      ],
    ]);
    const { result } = openReads(cachedOff());
    expect(result.current.loading).toBe(true);

    answer();
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(harness.askedIdleSandboxes).toEqual(new Set(["listed"]));
  });

  it("rechecks a failed team computer list while the dialog stays open", async () => {
    harness.hostLists = new Map([["env-north", null]]);
    const { result } = openReads(cachedOff());
    await waitFor(() => expect(result.current.failed).toBe(true));
    expect(result.current.loading).toBe(false);
    harness.hostLists = new Map([["env-north", []]]);
    await act(async () => {
      await expect(result.current.refreshDestinationSetup()).resolves.toBe(
        true,
      );
    });
    await waitFor(() => {
      expect(result.current.failed).toBe(false);
      expect(result.current.loading).toBe(false);
    });
  });

  it.each([
    [
      "environment",
      () => {
        harness.environmentListFailed = true;
        harness.environmentListRefetchSuccess = false;
      },
    ],
    [
      "chat",
      () => {
        harness.chatIsError = true;
        harness.chatRefetchSuccess = false;
      },
    ],
    [
      "collaborators",
      () => {
        harness.collaborators = { ...TEAM_OWNED, isError: true };
        harness.collaboratorsRefetchSuccess = false;
      },
    ],
    [
      "host list",
      () => {
        harness.hostLists = new Map([
          ["env-north", null],
          ["env-acme", []],
        ]);
      },
    ],
    [
      "source host list",
      () => {
        harness.hostLists = new Map([
          ["env-north", []],
          ["env-acme", null],
        ]);
      },
    ],
  ] as const)(
    "reports a failed %s recheck even when its previous data is still present",
    async (_name, failRecheck) => {
      harness.collaborators = TEAM_OWNED;
      harness.hostLists = new Map([
        ["env-north", []],
        ["env-acme", []],
      ]);
      const client = cachedOff();
      const { result, rerender } = openReads(client);
      await waitFor(() => expect(result.current.loading).toBe(false));

      failRecheck();
      rerender();
      await act(async () => {
        await expect(result.current.refreshDestinationSetup()).resolves.toBe(
          false,
        );
      });

      await waitFor(() => expect(result.current.failed).toBe(true));
    },
  );

  it("awaits destination setup and a successful local binding recheck", async () => {
    harness.collaborators = TEAM_OWNED;
    harness.hostLists = new Map([
      ["env-north", []],
      ["env-acme", []],
    ]);
    harness.directory = [
      { hostId: "host-local", label: "MacBook Pro", kind: "local" },
    ];
    harness.onHostIds = ["host-local"];
    harness.boundHosts = ["host-local"];
    let finishSetup: () => void = () => undefined;
    harness.setupRefresh = () =>
      new Promise<void>((resolve) => {
        finishSetup = resolve;
      });

    const client = newClient();
    const view = renderHook(() => useTaskMoveReads(TARGET, true), {
      wrapper: ({ children }: { readonly children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    });
    let finishBinding: () => void = () => undefined;
    let bindingReads = 0;
    const key = hostEnvironmentBindingQueryKey("host-local", "user-me");
    const binding = renderHook(
      () =>
        useQuery(
          queryOptions({
            queryKey: key,
            queryFn: () => {
              bindingReads += 1;
              if (bindingReads === 1) return Promise.resolve("initial binding");
              return new Promise<string>((resolve) => {
                finishBinding = () => resolve("rechecked binding");
              });
            },
          }),
        ),
      {
        wrapper: ({ children }: { readonly children: ReactNode }) => (
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        ),
      },
    );
    await waitFor(() =>
      expect(binding.result.current.data).toBe("initial binding"),
    );

    let refresh: Promise<boolean> = Promise.resolve(false);
    act(() => {
      refresh = view.result.current.refreshDestinationSetup();
    });
    await waitFor(() => expect(bindingReads).toBe(2));
    let settled = false;
    void refresh.then(() => {
      settled = true;
    });

    act(() => finishBinding());
    await waitFor(() =>
      expect(binding.result.current.data).toBe("rechecked binding"),
    );
    expect(settled).toBe(false);
    act(() => finishSetup());
    await expect(refresh).resolves.toBe(true);
  });
});

describe("useTaskMoveReads names", () => {
  it("uses a projected title only for its owner", () => {
    harness.collaborators = TEAM_OWNED;
    harness.projectedTitles = {
      "c-box": { title: "Bisect deploys", userId: "env-acme" },
    };
    harness.extraChats = [
      {
        identity: {
          taskId: "task-1",
          chatId: "c-box",
          ownerUserId: "user-dana",
        },
        ownerHostId: "host-dana",
        creatorUserId: "user-dana",
        visibility: "task",
        title: "Dana's cloud title",
        parentChatId: null,
        isOwnedByViewer: false,
      },
      {
        identity: {
          taskId: "task-1",
          chatId: "c-empty-title",
          ownerUserId: "user-dana",
        },
        ownerHostId: "host-dana",
        creatorUserId: "user-dana",
        visibility: "task",
        title: "",
        parentChatId: null,
        isOwnedByViewer: false,
      },
    ];
    const { result } = openReads(newClient());
    expect(result.current.inputs.chats).toMatchObject([
      { title: "Bisect deploys" },
      { title: "On Dana's laptop" },
      { title: "Dana's cloud title" },
      { title: "Untitled agent", titleIsFallback: true },
    ]);
  });
});

describe("useTaskMoveReads access facts", () => {
  it("lists accepted admins excluding the viewer and exposes source and target roles", () => {
    harness.collaborators = TEAM_OWNED;
    harness.hostLists = new Map([
      ["env-north", []],
      ["env-acme", []],
    ]);
    const view = openReads(newClient());
    expect(view.result.current.sourceAdmin).toBe(true);
    expect(view.result.current.sourceCanEdit).toBe(true);
    expect(view.result.current.targetAdmin).toBe(false);
    expect(view.result.current.targetEditor).toBe(true);
    expect(view.result.current.sourceEditorNames).toEqual(["Alex Brown"]);
    expect(view.result.current.sourceAdminNames).toEqual(["Dana Whitfield"]);
    expect(view.result.current.targetAdminNames).toEqual(["Northwind Admin"]);

    harness.targetRole = "admin";
    view.rerender();
    expect(view.result.current.targetAdmin).toBe(true);
    expect(view.result.current.targetEditor).toBe(false);
  });
});

describe("useTaskMoveReads route owner labels", () => {
  it.each([
    ["team-acme", "  ", "Acme Platform"],
    ["team-acme", "team-acme", "Acme Platform"],
    ["unlisted", "unlisted", null],
  ] as const)(
    "resolves an owner label for %s with display name %j",
    (teamId, teamName, label) => {
      harness.collaborators = {
        data: {
          directUsers: [],
          ownerTeam: { teamId, teamName, role: "owner", members: [] },
        },
        isError: false,
      };
      const { result } = openReads(newClient());
      expect(result.current.source).toEqual(
        label === null ? null : { kind: "team", name: label },
      );
    },
  );

  it("maps another person's owner and omits an unknown owner name", () => {
    harness.collaborators = {
      data: {
        directUsers: [
          {
            userId: "user-alex",
            role: "owner",
            displayName: "Alex Rivera",
            email: "alex@example.com",
          },
        ],
        ownerTeam: null,
      },
      isError: false,
    };
    const mapped = openReads(newClient());
    expect(mapped.result.current.source).toEqual({
      kind: "person",
      name: "Alex Rivera",
    });
    cleanup();

    harness.collaborators = {
      data: {
        directUsers: [
          {
            userId: "user-unknown",
            role: "owner",
            displayName: "unknown@example.com",
            email: "unknown@example.com",
          },
        ],
        ownerTeam: null,
      },
      isError: false,
    };
    const unknown = openReads(newClient());
    expect(unknown.result.current.source).toBeNull();
  });
});

describe("useTaskMoveReads to Personal with no computer in Personal on", () => {
  it("puts the local computer first and reports when it is outside Personal", async () => {
    harness.collaborators = TEAM_OWNED;
    harness.hostLists = new Map([
      ["env-north", []],
      ["env-acme", []],
    ]);
    harness.directory = [
      { hostId: "host-other", label: "Other laptop", kind: "remote" },
      { hostId: "host-local", label: "MacBook Pro", kind: "local" },
    ];
    harness.onHostIds = ["host-other", "host-local"];
    harness.ownSettings = ["host-other", "host-local"];
    const client = newClient();
    const view = renderHook(() => useTaskMoveReads(TARGET, true), {
      wrapper: ({ children }: { readonly children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    });
    await waitFor(() => expect(view.result.current.loading).toBe(false));
    expect(view.result.current.localNotInPersonal).toBe(true);
    expect(view.result.current.inputs.notInPersonal).toEqual([
      "MacBook Pro",
      "Other laptop",
    ]);
  });

  it("waits for the person's computers that are on to answer, never for one that is off, then names one that is on but not in Personal", async () => {
    harness.collaborators = TEAM_OWNED;
    harness.hostLists = new Map([
      ["env-north", []],
      [
        "env-acme",
        [{ hostId: "host-box", hostLabel: "build-box-01", reachable: true }],
      ],
    ]);
    harness.directory = [
      { hostId: "host-mine", label: "MacBook Pro", kind: "local" },
      { hostId: "host-old", label: "Old laptop", kind: "remote" },
    ];
    harness.onHostIds = ["host-mine"];
    const client = newClient();
    const view = renderHook(() => useTaskMoveReads(TARGET, true), {
      wrapper: ({ children }: { readonly children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    });
    await waitFor(() =>
      expect(view.result.current.inputs.direction).toBe("team-to-person"),
    );
    expect(view.result.current.loading).toBe(true);
    expect(harness.statusAsked).toEqual(["host-mine"]);

    harness.ownSettings = ["host-mine"];
    view.rerender();
    await waitFor(() => expect(view.result.current.loading).toBe(false));
    expect(view.result.current.inputs.notInPersonal).toEqual(["MacBook Pro"]);
  });
});

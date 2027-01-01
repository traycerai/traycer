import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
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
import { useAuthStore } from "@/stores/auth/auth-store";
import type { IdleSandboxes } from "@traycer-clients/shared/environment/configuration-hosts";
import type { SourceComputer } from "@/lib/task-move/task-move-overview";
import { runningShell } from "@/stores/chats/test-support/running-shell";
import { __getChatSessionRegistryForTests } from "@/lib/registries/chat-session-registry";
import { warmChatSession } from "./warm-chat-session";

interface Collaborators {
  readonly data:
    | {
        readonly directUsers: ReadonlyArray<unknown>;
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
  hostLists: new Map<string, ReadonlyArray<unknown> | null>(),
  askedIdleSandboxes: new Set<string>(),
  asked: [] as ReadonlyArray<string>,
  // While set, every list read waits for it.
  gate: null as Promise<void> | null,
  projectedTitles: null as Record<string, { readonly title: string }> | null,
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
  refreshChats: vi.fn<() => Promise<void>>(),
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
  useHostEnvironmentBindings: (hostIds: ReadonlyArray<string>) => {
    harness.statusAsked = hostIds;
    return {
      byHostId: new Map(),
      ownSettingsHostIds: (harness.ownSettings ?? []).filter((hostId) =>
        hostIds.includes(hostId),
      ),
      failedHostIds: [],
      retryFailed: () => undefined,
    };
  },
}));

vi.mock("@/lib/registries/epic-session-registry", async () => ({
  ...(
    await import("@/lib/registries/test-support/session-controller-load-stubs")
  ).EPIC_SESSION_REGISTRY_LOAD_STUBS,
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

vi.mock("@/lib/host", () => ({ useHostClient: () => null }));
vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  useCloudChatViewerId: () => "user-me",
  useCloudChatList: () =>
    harness.chatListFailed
      ? { data: undefined, isError: true }
      : {
          isError: false,
          refetch: harness.refreshChats,
          data: {
            chats: [
              {
                identity: {
                  taskId: "task-1",
                  chatId: "c-box",
                  ownerUserId: "env-acme",
                },
                ownerHostId: "host-box",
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
                visibility: "task",
                title: "On Dana's laptop",
                parentChatId: null,
                isOwnedByViewer: false,
              },
              ...harness.extraChats,
            ],
          },
        },
}));
vi.mock("@/hooks/epics/use-epic-collaborators-query", () => ({
  useEpicCollaboratorsQuery: () => ({
    ...harness.collaborators,
    query: { refetch: harness.refreshMembers },
  }),
}));
vi.mock("@/hooks/environment/use-environment-list-query", () => ({
  useEnvironmentListQuery: () => ({
    data: {
      environments: [
        {
          environmentId: "env-acme",
          kind: "team",
          ownerId: "team-acme",
          label: "Acme Platform",
        },
        {
          environmentId: "env-north",
          kind: "team",
          ownerId: "team-north",
          label: "Northwind",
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
  useHostDirectoryList: () => ({ data: harness.directory }),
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
    refresh: vi.fn(),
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
  useTaskMoveTargetComputers: () => [],
}));

const { useTaskMoveReads } = await import("../use-task-move-reads");
const { hostListKeyIdentity } =
  await import("@/hooks/environment/environment-host-list-key");
const { environmentCloudQuery } =
  await import("@/hooks/environment/use-environment-cloud");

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
  harness.refreshMembers.mockReset().mockResolvedValue(undefined);
  harness.refreshChats.mockReset().mockResolvedValue(undefined);
  harness.secretsReachComputers = false;
});

afterEach(() => {
  cleanup();
  __getChatSessionRegistryForTests().disposeAll();
});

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

  it("asks the team's computers that are on and names a member's computer it cannot reach by the member", async () => {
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
    ).toEqual({
      hostId: "host-dana",
      label: "Dana Whitfield's computer",
      state: "unlisted",
    });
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

  it("shows a team list that cannot be read again as failed, not checking", async () => {
    harness.hostLists = new Map([["env-north", null]]);
    const { result } = openReads(cachedOff());
    await waitFor(() => expect(result.current.failed).toBe(true));
    expect(result.current.loading).toBe(false);
  });
});

describe("useTaskMoveReads names", () => {
  it("names an agent as the open task does, before the name Traycer cloud holds", () => {
    harness.collaborators = TEAM_OWNED;
    harness.projectedTitles = { "c-box": { title: "Bisect deploys" } };
    const { result } = openReads(newClient());
    expect(result.current.inputs.chats.map((chat) => chat.title)).toEqual([
      "Bisect deploys",
      "On Dana's laptop",
    ]);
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

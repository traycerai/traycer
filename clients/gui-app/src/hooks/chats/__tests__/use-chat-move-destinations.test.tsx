import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  renderHook,
  type RenderHookResult,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { RemoteHostFetchOutcome } from "@traycer-clients/shared/host-client/remote-fetcher";
import type {
  EnvironmentHostBinding,
  EnvironmentListResponse,
} from "@traycer/protocol/host/environment/contracts";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import {
  useChatMoveDestinations,
  useHostGone,
  type ChatMoveDestinations,
} from "@/hooks/chats/use-chat-move-destinations";
import type { TaskSandboxScope } from "@/lib/sandboxes/task-sandbox-scope";
import { HostDirectoryService } from "@/lib/host/host-directory-service";
import {
  chatMoveRunnerHost,
  computer,
  ENVIRONMENTS,
  offline,
  personalBinding,
  personalSandbox,
  SANDBOX_HOST_ID,
  sandboxRow,
  SOURCE_HOST_ID,
  TARGET_HOST_ID,
  TEAM_ENVIRONMENT_ID,
  TEAM_ID,
  teamComputer,
  teamSandbox,
  VIEWER_ID,
  PERSONAL_ENVIRONMENT_ID,
} from "./chat-move-hosts-fixture";

/**
 * Where a chat can move, through the real `useHostOptions`. The stubs are the
 * host directory, the environment list, the binding read and the other lists
 * `useHostOptions` asks for.
 */

const harness = vi.hoisted(() => ({
  directory: undefined as HostDirectoryEntry[] | undefined,
  sandboxes: [] as SandboxSummary[],
  environments: [] as EnvironmentListResponse["environments"],
  bindings: new Map<string, EnvironmentHostBinding>(),
  ownSettingsHostIds: [] as string[],
  failedHostIds: [] as string[],
  askedHostIds: new Set<string>(),
  retryFailed: vi.fn(),
  runnerHost: null as MockRunnerHost | null,
  /** The account's host directory itself, for the cases that read it. */
  accountHosts: null as HostDirectoryService | null,
  scope: { kind: "unknown", teamId: null } as TaskSandboxScope,
}));

vi.mock("@/hooks/sandboxes/use-task-sandbox-scope", () => ({
  useTaskSandboxScope: () => harness.scope,
}));
vi.mock("@/lib/host", () => ({
  useHostBinding: () =>
    harness.accountHosts === null ? null : { directory: harness.accountHosts },
}));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => harness.runnerHost,
}));
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useDerivedEffectiveHostId: () => null,
}));
vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryList: () => ({
    data: harness.directory,
    isError: false,
    refetch: () => undefined,
  }),
}));
vi.mock("@/hooks/auth/use-registered-hosts-query", () => ({
  useRegisteredHosts: () => ({
    data: { hosts: [] },
    isError: false,
    refetch: () => undefined,
  }),
}));
vi.mock("@/hooks/sandboxes/use-sandbox-list-query", () => ({
  useSandboxRows: () => ({
    data: harness.sandboxes,
    isError: false,
    isLoading: false,
    refetch: () => undefined,
  }),
}));
vi.mock("@/hooks/host/use-remote-sessions-poll-readiness", () => ({
  useRemoteSessionsPollReadiness: () => () => false,
}));
vi.mock("@/hooks/host/use-host-lease", () => ({ useHostLeases: () => [] }));
vi.mock("@/hooks/host/use-selection-authority-attached", () => ({
  useSelectionAuthorityAttached: () => true,
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  useCloudChatViewerId: () => "viewer-1",
}));
vi.mock("@/hooks/environment/use-environment-list-query", () => ({
  useEnvironmentListQuery: () => ({
    data: { environments: harness.environments },
    isLoading: false,
    isError: false,
    refetch: () => undefined,
  }),
}));
vi.mock("@/hooks/environment/use-host-environment-bindings-query", () => ({
  readsHostBindingsFromPool: () => true,
  useHostEnvironmentBindings: (hostIds: readonly string[]) => {
    for (const hostId of hostIds) harness.askedHostIds.add(hostId);
    return {
      byHostId: harness.bindings,
      ownSettingsHostIds: harness.ownSettingsHostIds,
      failedHostIds: harness.failedHostIds,
      retryFailed: harness.retryFailed,
    };
  },
}));

function wrapper(props: { readonly children: ReactNode }): ReactNode {
  return (
    <QueryClientProvider client={new QueryClient()}>
      {props.children}
    </QueryClientProvider>
  );
}

function renderDestinations(
  ownerUserId: string | null,
): RenderHookResult<ChatMoveDestinations, undefined> {
  return renderHook(
    () =>
      useChatMoveDestinations({
        epicId: "epic-1",
        sourceHostId: SOURCE_HOST_ID,
        owner: { ownerUserId, isLoading: false },
      }),
    { wrapper },
  );
}

function ids(hosts: ChatMoveDestinations["hosts"]): string[] {
  return hosts.map((host) => host.hostId).sort();
}

beforeEach(() => {
  harness.runnerHost = chatMoveRunnerHost();
  harness.directory = [
    computer(SOURCE_HOST_ID, "Old Mac"),
    computer(TARGET_HOST_ID, "This Mac"),
  ];
  harness.sandboxes = [];
  harness.environments = ENVIRONMENTS;
  harness.bindings = new Map([
    [TARGET_HOST_ID, personalBinding(TARGET_HOST_ID)],
  ]);
  harness.ownSettingsHostIds = [];
  harness.failedHostIds = [];
  harness.scope = { kind: "unknown", teamId: null };
  harness.askedHostIds.clear();
  harness.retryFailed.mockReset();
  resetNegotiatedManifests();
});

afterEach(() => {
  cleanup();
  resetNegotiatedManifests();
});

describe("where a person's chat can move", () => {
  it("offers a computer bound to their Personal, and waits while its binding is read", () => {
    harness.bindings = new Map();
    const view = renderDestinations(VIEWER_ID);
    expect(view.result.current.isLoading).toBe(true);
    expect(view.result.current.offered).toEqual([]);

    harness.bindings = new Map([
      [TARGET_HOST_ID, personalBinding(TARGET_HOST_ID)],
    ]);
    view.rerender();

    expect(view.result.current.isLoading).toBe(false);
    expect(ids(view.result.current.offered)).toEqual([TARGET_HOST_ID]);
    expect(view.result.current.teamOwned).toBe(false);
  });

  it("leaves out a computer that runs its own settings, without waiting for it", () => {
    harness.bindings = new Map();
    harness.ownSettingsHostIds = [TARGET_HOST_ID];

    const { result } = renderDestinations(VIEWER_ID);

    expect(result.current.hosts).toEqual([]);
    expect(result.current.isLoading).toBe(false);
    expect(result.current.failed).toBe(false);
  });

  it("leaves out a computer whose environment could not be read, says so, and retry asks again", () => {
    harness.bindings = new Map();
    harness.failedHostIds = [TARGET_HOST_ID];

    const { result } = renderDestinations(VIEWER_ID);

    expect(result.current.hosts).toEqual([]);
    expect(result.current.failed).toBe(true);
    expect(result.current.isLoading).toBe(false);
    result.current.retry();
    expect(harness.retryFailed).toHaveBeenCalledTimes(1);
  });

  it("offers the same hosts when the chat's own computer is in no environment", () => {
    harness.ownSettingsHostIds = [SOURCE_HOST_ID];

    const { result } = renderDestinations(VIEWER_ID);

    expect(ids(result.current.offered)).toEqual([TARGET_HOST_ID]);
    expect(harness.askedHostIds.has(SOURCE_HOST_ID)).toBe(false);
  });

  it("does not offer a team's computer", () => {
    harness.directory = [
      computer(SOURCE_HOST_ID, "Old Mac"),
      teamComputer(TARGET_HOST_ID, TEAM_ID),
    ];

    const { result } = renderDestinations(VIEWER_ID);

    expect(result.current.hosts).toEqual([]);
  });

  it("offers a sleeping sandbox of their environment without asking it anything", () => {
    harness.directory = [
      computer(SOURCE_HOST_ID, "Old Mac"),
      personalSandbox(SANDBOX_HOST_ID, "Box", "suspended"),
    ];
    harness.sandboxes = [
      sandboxRow(SANDBOX_HOST_ID, {
        state: "suspended",
        environmentId: PERSONAL_ENVIRONMENT_ID,
      }),
    ];

    const { result } = renderDestinations(VIEWER_ID);

    expect(ids(result.current.offered)).toEqual([SANDBOX_HOST_ID]);
    expect(harness.askedHostIds.has(SANDBOX_HOST_ID)).toBe(false);
  });

  it("leaves out a host known to lack chat.continueHere, and keeps one not heard from", () => {
    harness.directory = [
      computer(SOURCE_HOST_ID, "Old Mac"),
      computer(TARGET_HOST_ID, "This Mac"),
      computer("host-old", "Older Mac"),
    ];
    harness.bindings = new Map([
      [TARGET_HOST_ID, personalBinding(TARGET_HOST_ID)],
      ["host-old", personalBinding("host-old")],
    ]);
    recordNegotiatedHostMethods("host-old", ["host.status"]);

    const { result } = renderDestinations(VIEWER_ID);

    expect(ids(result.current.hosts)).toEqual([TARGET_HOST_ID]);
  });

  it("takes a chat with no named owner on a personal computer as the person's own", () => {
    const { result } = renderDestinations(null);

    expect(ids(result.current.offered)).toEqual([TARGET_HOST_ID]);
    expect(result.current.teamOwned).toBe(false);
  });
});

describe("what the task's owner leaves a person's chat", () => {
  it("offers none of their own computers in a team's task, and says the task holds it", () => {
    harness.scope = { kind: "known", teamId: TEAM_ID };

    const { result } = renderDestinations(VIEWER_ID);

    expect(result.current.hosts).toEqual([]);
    expect(result.current.heldByTeamTask).toBe(true);
  });

  it("offers their own computer in a person's task, held by nothing", () => {
    harness.scope = { kind: "known", teamId: null };

    const { result } = renderDestinations(VIEWER_ID);

    expect(ids(result.current.offered)).toEqual([TARGET_HOST_ID]);
    expect(result.current.heldByTeamTask).toBe(false);
  });

  it("keeps loading while the task's owner is being read", () => {
    harness.scope = { kind: "pending" };

    const { result } = renderDestinations(VIEWER_ID);

    expect(result.current.isLoading).toBe(true);
  });
});

describe("where a team's chat can move", () => {
  it("offers that team's computers and sandboxes alike, and no other host, reading no binding", () => {
    harness.directory = [
      teamComputer(SOURCE_HOST_ID, TEAM_ID),
      teamComputer(TARGET_HOST_ID, TEAM_ID),
      teamSandbox(SANDBOX_HOST_ID, TEAM_ID),
      teamComputer("host-other-team", "team-2"),
      teamSandbox("sandbox-other-team", "team-2"),
      computer("host-personal", "Mine"),
    ];
    harness.sandboxes = [
      sandboxRow(SANDBOX_HOST_ID, { environmentId: TEAM_ENVIRONMENT_ID }),
      sandboxRow("sandbox-other-team", { environmentId: "env-other" }),
    ];

    const { result } = renderDestinations(TEAM_ENVIRONMENT_ID);

    expect(ids(result.current.offered)).toEqual(
      [TARGET_HOST_ID, SANDBOX_HOST_ID].sort(),
    );
    expect(result.current.teamOwned).toBe(true);
    expect(harness.askedHostIds.size).toBe(0);
  });

  it("takes a chat with no named owner on a team's computer as that team's chat", () => {
    harness.directory = [
      teamComputer(SOURCE_HOST_ID, TEAM_ID),
      teamComputer(TARGET_HOST_ID, TEAM_ID),
      teamComputer("host-other-team", "team-2"),
      computer("host-personal", "Mine"),
    ];
    harness.bindings = new Map([
      ["host-personal", personalBinding("host-personal")],
    ]);

    const { result } = renderDestinations(null);

    expect(ids(result.current.offered)).toEqual([TARGET_HOST_ID]);
    expect(result.current.teamOwned).toBe(true);
  });

  it("offers nothing for a chat with no named owner on a team's computer when that team's environment is not listed", () => {
    harness.directory = [
      teamComputer(SOURCE_HOST_ID, TEAM_ID),
      teamComputer(TARGET_HOST_ID, TEAM_ID),
      teamComputer("host-other-team", "team-2"),
      computer("host-personal", "Mine"),
    ];
    harness.bindings = new Map([
      ["host-personal", personalBinding("host-personal")],
    ]);
    harness.environments = ENVIRONMENTS.filter(
      (env) => env.ownerKind !== "organization",
    );

    const { result } = renderDestinations(null);

    expect(result.current.offered).toEqual([]);
  });
});

describe("a computer of the person's own that the list leaves out", () => {
  it.each([
    {
      computer: "that runs its own settings",
      ownerUserId: VIEWER_ID,
      arrange: () => {
        harness.bindings = new Map();
        harness.ownSettingsHostIds = [TARGET_HOST_ID];
      },
    },
    {
      computer: "the account puts in another environment",
      ownerUserId: VIEWER_ID,
      arrange: () => {
        harness.bindings = new Map([
          [
            TARGET_HOST_ID,
            {
              ...personalBinding(TARGET_HOST_ID),
              environment: ENVIRONMENTS[1],
            },
          ],
        ]);
      },
    },
    {
      computer: "that a team's chat cannot move to",
      ownerUserId: TEAM_ENVIRONMENT_ID,
      arrange: () => undefined,
    },
  ])("is reported for one $computer", ({ ownerUserId, arrange }) => {
    arrange();

    const { result } = renderDestinations(ownerUserId);

    expect(result.current.hosts).toEqual([]);
    expect(result.current.ownComputerLeftOut).toBe(true);
  });

  it.each([
    {
      state: "whose environment has not been answered",
      arrange: () => {
        harness.bindings = new Map();
      },
    },
    {
      state: "whose environment could not be read",
      arrange: () => {
        harness.bindings = new Map();
        harness.failedHostIds = [TARGET_HOST_ID];
      },
    },
    {
      state: "that is a team's",
      arrange: () => {
        harness.directory = [
          computer(SOURCE_HOST_ID, "Old Mac"),
          teamComputer(TARGET_HOST_ID, TEAM_ID),
        ];
      },
    },
    {
      state: "in the chat's environment but too old to receive it",
      arrange: () => {
        recordNegotiatedHostMethods(TARGET_HOST_ID, ["host.status"]);
      },
    },
  ])("is not reported for a computer $state", ({ arrange }) => {
    arrange();

    const { result } = renderDestinations(VIEWER_ID);

    expect(result.current.hosts).toEqual([]);
    expect(result.current.ownComputerLeftOut).toBe(false);
  });
});

describe("a source too old to hand a chat over", () => {
  it("is reported only while the source answers", () => {
    recordNegotiatedHostMethods(SOURCE_HOST_ID, ["host.status"]);
    const view = renderDestinations(VIEWER_ID);
    expect(view.result.current.sourceCannotGive).toBe(true);

    harness.directory = [
      personalSandbox(SOURCE_HOST_ID, "Old box", "suspended"),
    ];
    harness.sandboxes = [sandboxRow(SOURCE_HOST_ID, { state: "suspended" })];
    view.rerender();
    expect(view.result.current.sourceCannotGive).toBe(false);

    harness.sandboxes = [];
    harness.directory = [offline(computer(SOURCE_HOST_ID, "Old Mac"))];
    view.rerender();
    expect(view.result.current.sourceCannotGive).toBe(false);

    harness.directory = [];
    view.rerender();
    expect(view.result.current.sourceCannotGive).toBe(false);
  });
});

describe("a host that will not come back", () => {
  /** A phone's or browser's directory, no host of its own, once it started. */
  async function startDirectory(
    listings: readonly RemoteHostFetchOutcome[],
  ): Promise<HostDirectoryService> {
    const answers = [...listings];
    const directory = new HostDirectoryService({
      authContextId: null,
      credentialGeneration: null,
      runnerHost: new MockRunnerHost({
        signInUrl: "https://auth.traycer.invalid/sign-in",
        authnBaseUrl: "http://localhost:5005",
        localHost: null,
        hosts: [],
        workspaceFolderPickerPaths: undefined,
        hasLocalHost: undefined,
        traycerCli: undefined,
        hostManagement: null,
      }),
      localHostIdSeeder: null,
      remoteFetcher: () =>
        Promise.resolve(answers.shift() ?? { kind: "failed" }),
      onRegistryPollTick: null,
    });
    harness.accountHosts = directory;
    await directory.start();
    return directory;
  }

  function renderGone(): RenderHookResult<boolean, undefined> {
    return renderHook(() => useHostGone(SOURCE_HOST_ID), { wrapper });
  }

  afterEach(() => {
    harness.accountHosts?.dispose();
    harness.accountHosts = null;
  });

  it("is one missing once the account's list was read, though it was as empty before", async () => {
    const directory = await startDirectory([
      { kind: "failed" },
      { kind: "hosts", entries: [] },
    ]);
    const view = renderGone();
    expect(await directory.list()).toEqual([]);
    expect(view.result.current).toBe(false);

    await act(() => directory.refresh());

    expect(await directory.list()).toEqual([]);
    expect(view.result.current).toBe(true);
  });

  it("is not a computer that is only offline", async () => {
    await startDirectory([
      {
        kind: "hosts",
        entries: [offline(computer(SOURCE_HOST_ID, "Old Mac"))],
      },
    ]);

    expect(renderGone().result.current).toBe(false);
  });
});

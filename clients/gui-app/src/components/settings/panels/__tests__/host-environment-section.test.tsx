import { ConfigurationHostAnswer } from "@traycer-clients/shared/environment/configuration-hosts";
import {
  environmentCloudQuery,
  ENVIRONMENT_CLOUD_QUERY_SCOPE,
} from "@/hooks/environment/use-environment-cloud";
import { useHandedGivesStore } from "@/stores/settings/handed-gives-store";
/** The Overview's settings source row, including the legacy team state. */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
  waitFor,
} from "@testing-library/react";
import {
  QueryClient,
  QueryClientProvider,
  hashKey,
} from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  MockHostMessenger,
  type MockHandlerMap,
} from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  HostRpcError,
  HostTransportFailureError,
  RetryableTransportError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { EnvironmentHostBinding } from "@traycer/protocol/host/environment/contracts";
import type {
  AuthEra,
  RequestContextProvider,
} from "@traycer-clients/shared/auth/request-context-provider";
import type { AuthService } from "@/lib/auth/auth-service";
import { authQueryKeys, hostQueryKeys } from "@/lib/query-keys";
import { subscribeSignInReadsReask } from "@/lib/auth/sign-in-moves";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";
import { TEAM_TRANSFER_DISCLOSURE } from "@traycer/protocol/host/environment/team-transfer-disclosure";
import type { HostOwnershipResult } from "@traycer-clients/shared/host-client/host-ownership";
import type { TeamComputerReleaseResult } from "@traycer-clients/shared/host-client/team-computer-release";
import type {
  HostListItem,
  HostOwnerPrincipal,
} from "@traycer/protocol/host/host-status";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import {
  hostScopeFixture,
  hostScopeOptionFixture,
} from "@/components/settings/host-scope/host-scope-fixture";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";
import type {
  EnvironmentStatusResponseV11,
  EnvironmentStatusResponseV13,
} from "@traycer/protocol/host/environment-schemas";
import { GIVE_NEEDS_CONNECTION } from "@/lib/environment/computer-needs-connection";
import type { EnvironmentMoveStageResponse } from "@traycer/protocol/host/environment/move-contracts";
import type { EnvironmentMoveOutcomeAnswer } from "@traycer/protocol/host/environment/move-contracts";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";

type CredentialSignals = Pick<
  RequestContextProvider,
  "onChange" | "onBearerRotated" | "onSessionVerified"
>;

const bearerRotationListeners = new Set<(bearerChanged: boolean) => void>();
const reaskSubscriptions: Array<() => void> = [];
const credentialSignals: CredentialSignals = {
  onChange: () => () => undefined,
  onBearerRotated: (listener) => {
    bearerRotationListeners.add(listener);
    return () => bearerRotationListeners.delete(listener);
  },
  onSessionVerified: () => () => undefined,
};
import {
  mountTeamPage,
  poolSource,
  resetTeamPageHarness,
  setTeamEnvironmentCloudOverride,
  teamHostBoundary,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import {
  GIVE_ACCEPTANCE_ID,
  GIVE_ATTEMPT_ID,
  GIVE_DISCLOSURE_HASH,
  GIVE_PLAN,
  GIVE_PLAN_HASH,
  GIVE_TARGET,
  GIVE_TEAM_ID,
  giveMoveStatus,
  giveStageFixture,
} from "@/components/settings/panels/__tests__/team-give-test-support";
import {
  GIVE_LINE,
  GIVE_STAGE,
  PERSONAL,
  PERSON_OWNER,
  TEAM,
  TEAM_OWNER,
  giveCalls,
  giveHostHandlers,
  giveNegotiatedHostMethods,
  installGiveAcceptanceTransport,
  listedEnvironment,
  ownershipResult,
  type GiveCalls,
} from "@/components/settings/panels/__tests__/host-environment-section-test-support";

const mocks = vi.hoisted(() => ({
  state: {
    realStatus: false,
    binding: null as EnvironmentHostBinding | null,
    status: null as EnvironmentStatusResponseV11 | null,
    teamRole: "editor",
    environmentListFails: false,
    client: null as HostClient<HostRpcRegistry> | null,
  },
  auth: {
    currentAuthEra: vi.fn<() => AuthEra>(),
    getRequestContextProvider: vi.fn<() => CredentialSignals>(),
    readHostOwnership:
      vi.fn<(hostId: string, era: AuthEra) => Promise<HostOwnershipResult>>(),
    releaseTeamComputer:
      vi.fn<
        (
          hostId: string,
          environmentId: string,
        ) => Promise<TeamComputerReleaseResult>
      >(),
    listEnvironments: vi.fn<AuthService["listEnvironments"]>(),
    environmentCloud: vi.fn<AuthService["environmentCloud"]>(),
  },
  refreshDirectory: vi.fn<() => Promise<unknown>>(),
}));
const noteHostMembershipChanged = vi.hoisted(() =>
  vi.fn<(hostId: string) => void>(),
);
const toasts = vi.hoisted(() => ({
  error: vi.fn(),
  success: vi.fn(),
  info: vi.fn(),
  warning: vi.fn(),
  message: vi.fn(),
}));

vi.mock("sonner", async (importOriginal) => ({
  ...(await importOriginal<typeof import("sonner")>()),
  toast: {
    error: toasts.error,
    success: toasts.success,
    info: toasts.info,
    warning: toasts.warning,
    message: toasts.message,
    dismiss: vi.fn(),
  },
}));

vi.mock("@/lib/host/local-admission-invalidation", () => ({
  noteHostMembershipChanged,
}));

vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return {
    ...actual,
    useHostBinding: () => ({
      auth: mocks.auth,
      directory: {
        refresh: mocks.refreshDirectory,
        findById: () => null,
        getLocalHostId: () => null,
        onChange: () => ({ dispose: () => undefined }),
      },
    }),
  };
});

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) =>
    hostId === "host-a" ? mocks.state.client : null,
}));
vi.mock("@/hooks/bots/use-environment-host-read-query", () => ({
  useEnvironmentHostReadQuery: () => ({
    kind: "binding",
    query: { isError: false, data: mocks.state.binding ?? undefined },
  }),
}));
vi.mock("@/hooks/bots/use-environment-list-query", async () => {
  const { useQuery } = await import("@tanstack/react-query");
  return {
    useEnvironmentListQuery: (enabled: boolean) =>
      useQuery({
        queryKey: ["environment-list-fixture", mocks.state.teamRole],
        queryFn: () => {
          if (mocks.state.environmentListFails)
            throw new Error("The account environment list could not be read.");
          return {
            environments: [
              listedEnvironment(PERSONAL),
              {
                ...listedEnvironment(TEAM),
                effectiveRole: mocks.state.teamRole,
              },
            ],
          };
        },
        enabled,
      }),
  };
});
vi.mock("@/hooks/environment/use-environment-reads", async (importOriginal) => {
  const original =
    await importOriginal<
      typeof import("@/hooks/environment/use-environment-reads")
    >();
  return {
    ...original,
    useEnvironmentStatusRead: (
      client: HostClient<HostRpcRegistry> | null,
      hostId: string | null,
      enabled: boolean,
    ) =>
      mocks.state.realStatus
        ? original.useEnvironmentStatusRead(client, hostId, enabled)
        : { data: mocks.state.status },
  };
});
import { HandedGiveEndings } from "@/components/settings/move/handed-give-endings";
import { HostEnvironmentSection } from "@/components/settings/panels/host-environment-section";
import { useAuthStore } from "@/stores/auth/auth-store";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { dashboardRunnerHost } from "@/components/settings/host-scope/__tests__/host-access-test-support";

function makeClient(
  handlers: MockHandlerMap<HostRpcRegistry> | undefined,
): HostClient<HostRpcRegistry> {
  const localHost = { ...mockLocalHostEntry, hostId: "host-a" };
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: (hostId) => (hostId === localHost.hostId ? localHost : null),
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "req-1",
      handlers: handlers ?? {},
    }),
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  return spine.createRequester(localHost);
}

const NO_SECTION_OPTIONS = {
  owner: undefined,
  isLocalMachine: undefined,
  handlers: undefined,
} as const;

function registryItem(owner: HostOwnerPrincipal | undefined): HostListItem {
  const row: HostListItem = {
    hostId: "host-a",
    displayName: "Mac mini",
    platform: "darwin-arm64",
    kind: "personal",
    publicKey: "pk",
    createdAt: "2026-01-01T00:00:00Z",
    updatePolicy: "manual",
    status: {
      connectivity: "connectable",
      viewerReachability: "unknown",
      clientCloud: "ok",
      updateState: "current",
      appVersion: "1.5.0",
      lastSeenAt: "2026-01-01T00:00:00Z",
    },
  };
  return owner === undefined ? row : { ...row, owner };
}

interface MountedSection {
  readonly queryClient: QueryClient;
  readonly unmount: () => void;
  readonly remount: () => void;
  /** The computer goes away (the card unmounts) or comes back. */
  readonly setHostUsable: (usable: boolean) => void;
}

function renderSection(
  kind: "personal" | "sandbox",
  options: {
    readonly owner: HostOwnerPrincipal | undefined;
    readonly isLocalMachine: boolean | undefined;
    readonly handlers: MockHandlerMap<HostRpcRegistry> | undefined;
    readonly runnerHost?: IRunnerHost;
    readonly shownFromRow?: boolean;
  },
): QueryClient {
  return mountSection(kind, options).queryClient;
}

function mountSection(
  kind: "personal" | "sandbox",
  options: {
    readonly owner: HostOwnerPrincipal | undefined;
    readonly isLocalMachine: boolean | undefined;
    readonly handlers: MockHandlerMap<HostRpcRegistry> | undefined;
    readonly runnerHost?: IRunnerHost;
    readonly shownFromRow?: boolean;
  },
): MountedSection {
  const handlers: MockHandlerMap<HostRpcRegistry> = {
    "environment.list": () => ({
      environments: [
        listedEnvironment(PERSONAL),
        { ...listedEnvironment(TEAM), effectiveRole: "editor" },
      ],
    }),
    ...options.handlers,
  };
  const teamPage = mountTeamPage(poolSource("editor"), handlers);
  mocks.auth.listEnvironments.mockImplementation(() =>
    teamPage.auth.listEnvironments(),
  );
  mocks.auth.environmentCloud.mockImplementation(() =>
    teamPage.auth.environmentCloud(),
  );
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        queryKeyHashFn: hashAppQueryKey,
        retry: false,
      },
      mutations: { retry: false },
    },
  });
  reaskSubscriptions.push(
    subscribeSignInReadsReask({ auth: mocks.auth, queryClient }),
  );
  const client = makeClient(handlers);
  mocks.state.client = client;
  const shownFromRow = options.shownFromRow ?? false;
  const sectionFor = (usable: boolean): ReactNode => (
    <QueryClientProvider client={queryClient}>
      <RunnerHostContext.Provider
        value={options.runnerHost ?? dashboardRunnerHost()}
      >
        <HostEnvironmentSection
          hostName="Mac mini"
          shownFromRow={shownFromRow}
          scope={hostScopeFixture({
            status: usable ? "following" : "unreachable",
            host: hostScopeOptionFixture({
              hostId: "host-a",
              name: "Mac mini",
              kind,
              isLocalMachine: options.isLocalMachine ?? true,
              item:
                options.isLocalMachine === false && options.owner !== undefined
                  ? registryItem(options.owner)
                  : null,
              sandbox:
                kind === "sandbox"
                  ? {
                      state: "awake",
                      frozen: false,
                      summary: sandboxSummaryFixture({ hostId: "host-a" }),
                      ownerKind: "unknown",
                      teamOwned: false,
                    }
                  : null,
            }),
            client: usable ? client : null,
          })}
        />
      </RunnerHostContext.Provider>
    </QueryClientProvider>
  );
  const view = render(sectionFor(!shownFromRow));
  return {
    queryClient,
    unmount: view.unmount,
    remount: () => {
      render(sectionFor(true));
    },
    setHostUsable: (usable) => view.rerender(sectionFor(usable)),
  };
}

function teamBinding(canUnbind: boolean): EnvironmentHostBinding {
  return {
    hostId: "host-a",
    environment: TEAM,
    explicit: true,
    enrolledByUserId: "user-enroller",
    canUnbind,
  };
}

async function openGiveDialog(
  calls: GiveCalls,
  events: string[],
): Promise<QueryClient> {
  return (await openGive(giveHostHandlers(calls, events))).queryClient;
}

async function openGive(
  handlers: MockHandlerMap<HostRpcRegistry>,
): Promise<MountedSection> {
  giveNegotiatedHostMethods();
  const section = mountSection("personal", {
    owner: PERSON_OWNER,
    isLocalMachine: true,
    handlers,
  });
  const { queryClient } = section;
  await waitFor(() => {
    expect(
      queryClient.getQueryState(
        authQueryKeys.hostOwnership(mocks.auth, "user-me", "host-a"),
      )?.status,
    ).toBe("success");
  });
  const selector = screen.getByRole("combobox", { name: "Environment" });
  fireEvent.keyDown(selector, { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("option", { name: /Acme/ }));
  const dialog = screen.getByRole("dialog");
  await waitFor(() => {
    expect(
      within(dialog)
        .getByRole("button", { name: "Confirm at this computer" })
        .hasAttribute("disabled"),
    ).toBe(false);
  });
  return section;
}

function giveReadbackKey(): readonly unknown[] {
  return authQueryKeys.hostOwnershipAfterMove(
    mocks.auth,
    "user-me",
    "host-a",
    GIVE_ATTEMPT_ID,
  );
}

beforeEach(() => {
  useHandedGivesStore.setState({ gives: [] });
  toasts.error.mockReset();
  toasts.success.mockReset();
  toasts.info.mockReset();
  toasts.warning.mockReset();
  toasts.message.mockReset();
  mocks.state.realStatus = false;
  mocks.state.teamRole = "editor";
  mocks.state.environmentListFails = false;
  mocks.state.client = null;
  mocks.auth.currentAuthEra.mockReset();
  mocks.auth.currentAuthEra.mockReturnValue({
    identity: "user-me",
    credentialGeneration: 1,
  });
  mocks.auth.getRequestContextProvider.mockReset();
  mocks.auth.getRequestContextProvider.mockReturnValue(credentialSignals);
  mocks.auth.readHostOwnership.mockReset();
  mocks.auth.readHostOwnership.mockResolvedValue(ownershipResult(PERSON_OWNER));
  mocks.auth.releaseTeamComputer.mockReset();
  mocks.auth.releaseTeamComputer.mockResolvedValue({ kind: "ok" });
  mocks.auth.listEnvironments.mockReset();
  mocks.auth.environmentCloud.mockReset();
  noteHostMembershipChanged.mockReset();
  mocks.refreshDirectory.mockReset();
  mocks.refreshDirectory.mockResolvedValue(undefined);
  recordNegotiatedHostManifest("host-a", {
    "environment.list": { major: 1, minor: 1 },
    "environment.status": { major: 1, minor: 1 },
    "environment.host.read": { major: 1, minor: 1 },
    "environment.host.bind": { major: 1, minor: 1 },
    "environment.move.stopPreview": { major: 1, minor: 0 },
    "environment.move.stop": { major: 1, minor: 0 },
  });
  mocks.state.status = environmentStatusFixture({
    principal: { kind: "personal" },
  });
  mocks.state.binding = {
    hostId: "host-a",
    environment: PERSONAL,
    explicit: false,
    enrolledByUserId: null,
    canUnbind: false,
  };
  useAuthStore.setState({
    status: "signed-in",
    profile: { userId: "user-me", userName: "Me", email: "me@example.com" },
    contextMetadata: { userId: "user-me", username: "me" },
    shareableTeams: [],
    subscriptionStatus: null,
  });
});

function rotateOwnershipBearer(credentialGeneration: number): void {
  act(() => {
    mocks.auth.currentAuthEra.mockReturnValue({
      identity: "user-me",
      credentialGeneration,
    });
    for (const listener of [...bearerRotationListeners]) listener(true);
  });
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  for (const unsubscribe of reaskSubscriptions.splice(0)) unsubscribe();
  resetTeamPageHarness();
  resetNegotiatedManifests();
  useAuthStore.setState({
    status: "signed-out",
    profile: null,
    contextMetadata: null,
    shareableTeams: [],
    subscriptionStatus: null,
  });
});

describe("HostEnvironmentSection", () => {
  it("keeps the Give dialog mounted while a placement change rereads status", async () => {
    mocks.state.realStatus = true;
    const calls = giveCalls();
    const events: string[] = [];
    const pending = Promise.withResolvers<EnvironmentStatusResponseV13>();
    const started = Promise.withResolvers<void>();
    let hold = false;
    const initial = environmentStatusFixture({});
    const updated = environmentStatusFixture({ desiredRevision: 42 });
    const section = await openGive({
      ...giveHostHandlers(calls, events),
      "environment.status": () => {
        if (!hold) return initial;
        started.resolve();
        return pending.promise;
      },
    });
    const { queryClient } = section;
    const catalogKey = [
      ...hostQueryKeys.method<HostRpcRegistry, "environment.list">(
        ENVIRONMENT_CLOUD_QUERY_SCOPE,
        "environment.list",
        {},
      ),
      "user-me",
      [],
    ];
    const listKey = environmentCloudQuery(
      "environment.host.list",
      { environmentId: PERSONAL.environmentId },
      "user-me",
      [],
    ).queryKey;
    vi.useFakeTimers();
    await act(async () => {
      queryClient.setQueryData(catalogKey, {
        environments: [listedEnvironment(PERSONAL)],
      });
      queryClient.setQueryData(listKey, new ConfigurationHostAnswer([]));
      await vi.advanceTimersByTimeAsync(1);
    });
    const dialog = screen.getByRole("dialog");
    hold = true;
    await act(async () => {
      queryClient.setQueryData(
        listKey,
        new ConfigurationHostAnswer([
          {
            hostId: "host-a",
            hostLabel: "Fixture computer",
            hostPlatform: null,
            enrolledByUserId: null,
            kind: "personal",
            boundAt: null,
            reachable: true,
            lastReportedAt: null,
            applied: [],
            hasLocalRow: null,
            remoteAccess: null,
          },
        ]),
      );
      await vi.advanceTimersByTimeAsync(1);
    });
    const statusKey = hostQueryKeys.method<
      HostRpcRegistry,
      "environment.status"
    >("host-a", "environment.status", {});
    expect(queryClient.getQueryState(statusKey)?.fetchStatus).toBe("fetching");
    await started.promise;
    expect(screen.getByRole("dialog")).toBe(dialog);
    expect(queryClient.getQueryData(statusKey)).toEqual(initial);
    await act(async () => {
      pending.resolve(updated);
      await pending.promise;
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(queryClient.getQueryData(statusKey)).toEqual(updated);
    expect(screen.getByRole("dialog")).toBe(dialog);
    expect(
      within(dialog).getByRole("button", { name: "Confirm at this computer" }),
    ).toBeTruthy();
    vi.useRealTimers();
  });

  it("the overview card offers Use this computer for a team on the computer the app runs on", async () => {
    const calls = giveCalls();
    const events: string[] = [];
    const ownershipReadback = Promise.withResolvers<HostOwnershipResult>();
    const readbackStarted = Promise.withResolvers<void>();
    const ownershipReads: { hostId: string; era: AuthEra }[] = [];
    mocks.auth.readHostOwnership.mockImplementation((hostId, era) => {
      ownershipReads.push({ hostId, era });
      if (ownershipReads.length === 1)
        return Promise.resolve(ownershipResult(PERSON_OWNER));
      if (ownershipReads.length === 2) {
        events.push("ownership-readback");
        readbackStarted.resolve();
        return ownershipReadback.promise;
      }
      return Promise.resolve(ownershipResult(TEAM_OWNER));
    });
    const queryClient = await openGiveDialog(calls, events);
    const acceptanceRequests = installGiveAcceptanceTransport(
      () => true,
      events,
    );
    const dialog = screen.getByRole("dialog");
    for (const disclosure of TEAM_TRANSFER_DISCLOSURE) {
      expect(within(dialog).getByText(disclosure)).toBeTruthy();
    }
    expect(
      within(dialog).getByText(
        "Any Admin or Editor of the team can claim this computer as their own.",
      ),
    ).toBeTruthy();
    expect(
      within(dialog).getByText(
        "The team will own this computer. Any Admin or Editor of the team can claim it as their own. Traycer restarts once on this computer.",
      ),
    ).toBeTruthy();
    expect(within(dialog).queryByText("Personal")).toBeNull();
    expect(
      within(dialog).getByRole("button", { name: "Confirm at this computer" }),
    ).toBeTruthy();

    fireEvent.click(
      within(dialog).getByRole("button", { name: "Confirm at this computer" }),
    );

    await readbackStarted.promise;
    const readbackKey = giveReadbackKey();
    expect(queryClient.getQueryData(readbackKey)).toBeUndefined();
    expect(screen.queryByText(/Mac mini now belongs to Acme/)).toBeNull();
    expect(events).toContain("plan");
    expect(events).toContain("stage");
    expect(events).toContain("start");
    expect(events).toContain("status:done");
    expect(events).toContain("ownership-readback");
    expect(events.indexOf("plan")).toBeLessThan(events.indexOf("stage"));
    expect(events.indexOf("stage")).toBeLessThan(events.indexOf("acceptance"));
    expect(events.indexOf("acceptance")).toBeLessThan(events.indexOf("start"));
    expect(events.indexOf("start")).toBeLessThan(events.indexOf("status:done"));
    expect(events.indexOf("status:done")).toBeLessThan(
      events.indexOf("ownership-readback"),
    );

    act(() => {
      ownershipReadback.resolve(ownershipResult(TEAM_OWNER));
    });

    await waitFor(() =>
      expect(queryClient.getQueryData(readbackKey)).toBe("confirmed"),
    );
    expect((await screen.findByRole("status")).textContent).toContain(
      "Mac mini now belongs to Acme.",
    );
    expect(calls.plans[0]).toEqual({
      target: {
        kind: "team",
        environmentId: TEAM.environmentId,
        teamId: GIVE_TEAM_ID,
      },
      personal: null,
    });
    expect(calls.stages).toEqual([
      {
        target: {
          kind: "team",
          environmentId: TEAM.environmentId,
          teamId: GIVE_TEAM_ID,
        },
        keyChoices: [],
        personal: null,
      },
    ]);
    expect(calls.starts).toEqual([
      {
        attemptId: GIVE_ATTEMPT_ID,
        planHash: GIVE_PLAN_HASH,
        acceptanceId: GIVE_ACCEPTANCE_ID,
      },
    ]);
    expect(
      acceptanceRequests.map(({ method, url, body }) => ({
        method,
        path: new URL(url).pathname,
        body,
      })),
    ).toEqual([
      {
        method: "POST",
        path: "/api/v3/hosts/host-a/move-acceptances",
        body: { ...GIVE_STAGE.evidence, disclosureHash: GIVE_DISCLOSURE_HASH },
      },
    ]);
    expect(ownershipReads[1]).toEqual({
      hostId: "host-a",
      era: { identity: "user-me", credentialGeneration: 1 },
    });
    expect(mocks.refreshDirectory).toHaveBeenCalledOnce();
  });

  it.each([
    ["still reports the person as owner", ownershipResult(PERSON_OWNER)],
    ["cannot confirm the owner", { kind: "network-error" }],
  ] as const)(
    "does not claim a completed transfer when ownership %s",
    async (_description, postMoveOwner) => {
      const calls = giveCalls();
      const events: string[] = [];
      const ownershipReads: { hostId: string; era: AuthEra }[] = [];
      mocks.auth.readHostOwnership.mockImplementation((hostId, era) => {
        ownershipReads.push({ hostId, era });
        if (ownershipReads.length > 1) events.push("ownership-readback");
        return Promise.resolve(
          ownershipReads.length === 1
            ? ownershipResult(PERSON_OWNER)
            : postMoveOwner,
        );
      });
      const queryClient = await openGiveDialog(calls, events);
      const acceptanceRequests = installGiveAcceptanceTransport(
        () => true,
        events,
      );

      fireEvent.click(
        screen.getByRole("button", { name: "Confirm at this computer" }),
      );

      await waitFor(() =>
        expect(queryClient.getQueryData(giveReadbackKey())).toBe(
          "not_confirmed",
        ),
      );
      expect((await screen.findByRole("alert")).textContent).toBe(
        "The team transfer could not be confirmed. Check this computer's Overview before trying again.",
      );
      expect(screen.queryByText(/now belongs to Acme/)).toBeNull();
      expect(events).toContain("plan");
      expect(events).toContain("stage");
      expect(events).toContain("start");
      expect(events).toContain("status:done");
      expect(events).toContain("ownership-readback");
      expect(calls.starts).toHaveLength(1);
      expect(acceptanceRequests).toHaveLength(1);
      expect(ownershipReads).toHaveLength(2);
      expect(mocks.refreshDirectory).not.toHaveBeenCalled();
    },
  );

  it("keeps the result quiet when sign-in ends during ownership readback", async () => {
    const calls = giveCalls();
    const events: string[] = [];
    const ownershipReadback = Promise.withResolvers<HostOwnershipResult>();
    const readbackStarted = Promise.withResolvers<void>();
    const origin = { current: true };
    const ownershipReads: { hostId: string; era: AuthEra }[] = [];
    mocks.auth.readHostOwnership.mockImplementation((hostId, era) => {
      ownershipReads.push({ hostId, era });
      if (ownershipReads.length === 1)
        return Promise.resolve(ownershipResult(PERSON_OWNER));
      events.push("ownership-readback");
      readbackStarted.resolve();
      return ownershipReadback.promise;
    });
    const queryClient = await openGiveDialog(calls, events);
    const acceptanceRequests = installGiveAcceptanceTransport(
      () => origin.current,
      events,
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Confirm at this computer" }),
    );

    await readbackStarted.promise;
    const readbackKey = giveReadbackKey();
    origin.current = false;
    act(() => {
      ownershipReadback.resolve(ownershipResult(TEAM_OWNER));
    });

    await waitFor(() =>
      expect(queryClient.getQueryData(readbackKey)).toBe("sign_in_changed"),
    );
    expect(screen.queryByText(/now belongs to Acme/)).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(calls.starts).toHaveLength(1);
    expect(acceptanceRequests).toHaveLength(1);
    expect(ownershipReads).toHaveLength(2);
    expect(mocks.refreshDirectory).not.toHaveBeenCalled();
  });

  it("shows the current personal source in the selector", () => {
    renderSection("personal", NO_SECTION_OPTIONS);

    const row = screen.getByTestId("host-settings-source");
    expect(row.textContent).toContain("Environment");
    const selector = screen.getByRole("combobox", { name: "Environment" });
    expect(within(selector).getByText("Personal")).toBeTruthy();
    expect(within(selector).getByText("Runs Personal").className).toContain(
      "in-data-[slot=select-trigger]:hidden",
    );
    expect(within(row).getByText("Details")).toBeTruthy();
    expect(screen.queryByText(/team's bots run/)).toBeNull();
    expect(screen.queryByText(/Machines in/)).toBeNull();
  });

  it("shows a legacy team source in the disabled selector", () => {
    mocks.state.binding = teamBinding(false);

    renderSection("personal", NO_SECTION_OPTIONS);

    const selector = screen.getByRole("combobox", { name: "Environment" });
    expect(selector.textContent).toBe("Acme");
    expect(selector.hasAttribute("disabled")).toBe(true);
    expect(screen.getByText("Runs Acme")).toBeTruthy();
  });

  it("shows move progress instead of another source line while settings move", () => {
    mocks.state.status = environmentStatusFixture({
      principal: null,
      planes: { records: "local", broker: "local", room: "local" },
      setup: { stage: "moving_settings", state: "awaiting_consent" },
    });
    renderSection("personal", NO_SECTION_OPTIONS);
    expect(screen.getByText("Environment")).toBeTruthy();
    expect(
      screen.getByText("Runs its own settings, not in Personal yet"),
    ).toBeTruthy();
    const selector = screen.getByRole("combobox", { name: "Environment" });
    expect(within(selector).getByText("Mac mini")).toBeTruthy();
    expect(within(selector).queryByText("Local")).toBeNull();
    expect(
      within(selector).getByText("its own settings, not in Personal yet"),
    ).toBeTruthy();
  });

  it("shows nothing on a sandbox when no settings status or binding is available", () => {
    mocks.state.status = null;
    mocks.state.binding = null;
    renderSection("sandbox", NO_SECTION_OPTIONS);

    expect(screen.queryByTestId("host-settings-source")).toBeNull();
  });

  it("reads no owner for this computer while it is shown from its account row", () => {
    renderSection("personal", {
      ...NO_SECTION_OPTIONS,
      isLocalMachine: true,
      shownFromRow: true,
    });

    expect(mocks.auth.readHostOwnership).not.toHaveBeenCalled();
  });

  it("keeps a team-owned computer fixed to its actual registry owner", async () => {
    mocks.auth.readHostOwnership.mockResolvedValue(ownershipResult(TEAM_OWNER));
    renderSection("personal", {
      ...NO_SECTION_OPTIONS,
      owner: TEAM_OWNER,
      isLocalMachine: true,
    });

    expect(
      await screen.findByText("This computer belongs to Acme."),
    ).toBeTruthy();
    const selector = screen.getByRole("combobox", { name: "Environment" });
    expect(selector.textContent).toBe("Acme");
    expect(selector.hasAttribute("disabled")).toBe(true);
    expect(mocks.auth.readHostOwnership).toHaveBeenCalledWith("host-a", {
      identity: "user-me",
      credentialGeneration: 1,
    });
    expect(screen.queryByText("Use this computer for the team")).toBeNull();
  });

  it("re-reads a refused ownership answer after the same person's bearer rotates", async () => {
    const eras: AuthEra[] = [];
    mocks.auth.readHostOwnership.mockImplementation((_hostId, era) => {
      eras.push(era);
      return Promise.resolve(
        era.credentialGeneration === 1
          ? { kind: "unauthorized" }
          : ownershipResult(TEAM_OWNER),
      );
    });
    const queryClient = renderSection("personal", {
      ...NO_SECTION_OPTIONS,
      isLocalMachine: true,
    });
    const queryKey = authQueryKeys.hostOwnership(
      mocks.auth,
      "user-me",
      "host-a",
    );

    await waitFor(() => {
      expect(queryClient.getQueryState(queryKey)?.status).toBe("error");
    });
    expect(screen.queryByText("This computer belongs to Acme.")).toBeNull();

    rotateOwnershipBearer(2);

    expect(
      await screen.findByText("This computer belongs to Acme."),
    ).toBeTruthy();
    expect(eras).toEqual([
      { identity: "user-me", credentialGeneration: 1 },
      { identity: "user-me", credentialGeneration: 2 },
    ]);
  });

  it("re-reads an ownership refusal that arrives after a same-person bearer rotation", async () => {
    const firstRead = Promise.withResolvers<void>();
    const eras: AuthEra[] = [];
    mocks.auth.readHostOwnership.mockImplementation((_hostId, era) => {
      eras.push(era);
      return era.credentialGeneration === 1
        ? firstRead.promise.then(() => ({ kind: "unauthorized" }))
        : Promise.resolve(ownershipResult(TEAM_OWNER));
    });
    renderSection("personal", {
      ...NO_SECTION_OPTIONS,
      isLocalMachine: true,
    });
    await waitFor(() => {
      expect(mocks.auth.readHostOwnership).toHaveBeenCalledTimes(1);
    });

    rotateOwnershipBearer(2);
    await act(async () => {
      firstRead.resolve();
      await firstRead.promise;
    });

    expect(
      await screen.findByText("This computer belongs to Acme."),
    ).toBeTruthy();
    expect(eras).toEqual([
      { identity: "user-me", credentialGeneration: 1 },
      { identity: "user-me", credentialGeneration: 2 },
    ]);
  });

  it("re-asks a held give readback when the same person's bearer rotates", async () => {
    const calls = giveCalls();
    const events: string[] = [];
    const eras: AuthEra[] = [];
    mocks.auth.readHostOwnership.mockImplementation((_hostId, era) => {
      eras.push(era);
      if (eras.length === 1)
        return Promise.resolve(ownershipResult(PERSON_OWNER));
      return Promise.resolve(
        era.credentialGeneration === 1
          ? { kind: "network-error" }
          : ownershipResult(TEAM_OWNER),
      );
    });
    const queryClient = await openGiveDialog(calls, events);
    installGiveAcceptanceTransport(() => true, events);

    fireEvent.click(
      screen.getByRole("button", { name: "Confirm at this computer" }),
    );
    await waitFor(() =>
      expect(queryClient.getQueryData(giveReadbackKey())).toBe("not_confirmed"),
    );

    rotateOwnershipBearer(2);

    await waitFor(() =>
      expect(queryClient.getQueryData(giveReadbackKey())).toBe("confirmed"),
    );
    expect(eras).toEqual([
      { identity: "user-me", credentialGeneration: 1 },
      { identity: "user-me", credentialGeneration: 1 },
      { identity: "user-me", credentialGeneration: 2 },
      { identity: "user-me", credentialGeneration: 2 },
    ]);
    expect(screen.getByRole("status").textContent).toContain(
      "Mac mini now belongs to Acme.",
    );
  });

  it("re-asks a readback when rotation lands after its answer but before the hold effect", async () => {
    const calls = giveCalls();
    const events: string[] = [];
    let readbackFetches = 0;
    const readbackEras: AuthEra[] = [];
    mocks.auth.readHostOwnership.mockImplementation((_hostId, era) => {
      if (readbackFetches === 0)
        return Promise.resolve(ownershipResult(PERSON_OWNER));
      readbackEras.push(era);
      return Promise.resolve(
        readbackEras.length === 1
          ? { kind: "network-error" }
          : ownershipResult(TEAM_OWNER),
      );
    });
    const queryClient = await openGiveDialog(calls, events);
    installGiveAcceptanceTransport(() => true, events);
    let moved = false;
    const readbackHash = hashAppQueryKey(giveReadbackKey());
    const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
      if (event.type !== "updated" || event.query.queryHash !== readbackHash)
        return;
      if (event.action.type === "fetch") readbackFetches += 1;
      if (
        event.action.type === "success" &&
        event.query.state.data === "not_confirmed" &&
        !moved
      ) {
        moved = true;
        rotateOwnershipBearer(2);
      }
    });

    fireEvent.click(
      screen.getByRole("button", { name: "Confirm at this computer" }),
    );
    await waitFor(() =>
      expect(queryClient.getQueryData(giveReadbackKey())).toBe("confirmed"),
    );
    unsubscribe();

    expect(moved).toBe(true);
    expect(readbackFetches).toBe(2);
    expect(readbackEras.slice(0, 2)).toEqual([
      { identity: "user-me", credentialGeneration: 1 },
      { identity: "user-me", credentialGeneration: 2 },
    ]);
    expect(screen.getByRole("status").textContent).toContain(
      "Mac mini now belongs to Acme.",
    );
  });

  it("repeats an in-flight give readback refusal under the rotated bearer", async () => {
    const calls = giveCalls();
    const events: string[] = [];
    const firstReadback = Promise.withResolvers<HostOwnershipResult>();
    const readbackStarted = Promise.withResolvers<void>();
    const eras: AuthEra[] = [];
    mocks.auth.readHostOwnership.mockImplementation((_hostId, era) => {
      eras.push(era);
      if (eras.length === 1)
        return Promise.resolve(ownershipResult(PERSON_OWNER));
      readbackStarted.resolve();
      return era.credentialGeneration === 1
        ? firstReadback.promise
        : Promise.resolve(ownershipResult(TEAM_OWNER));
    });
    await openGiveDialog(calls, events);
    installGiveAcceptanceTransport(() => true, events);

    fireEvent.click(
      screen.getByRole("button", { name: "Confirm at this computer" }),
    );
    await readbackStarted.promise;
    rotateOwnershipBearer(2);
    await act(async () => {
      firstReadback.resolve({ kind: "network-error" });
      await firstReadback.promise;
    });

    expect((await screen.findByRole("status")).textContent).toContain(
      "Mac mini now belongs to Acme.",
    );
    expect(eras).toEqual([
      { identity: "user-me", credentialGeneration: 1 },
      { identity: "user-me", credentialGeneration: 1 },
      { identity: "user-me", credentialGeneration: 2 },
      { identity: "user-me", credentialGeneration: 2 },
    ]);
  });

  it("does not offer team transfer when the host only negotiates bind 1.1", async () => {
    const bindCalls: string[] = [];
    const planCalls: string[] = [];
    recordNegotiatedHostManifest("host-a", {
      "environment.list": { major: 1, minor: 1 },
      "environment.status": { major: 1, minor: 1 },
      "environment.host.read": { major: 1, minor: 1 },
      "environment.host.bind": { major: 1, minor: 1 },
    });
    const queryClient = renderSection("personal", {
      ...NO_SECTION_OPTIONS,
      handlers: {
        "environment.host.bind": () => {
          bindCalls.push("bind");
          return teamBinding(true);
        },
        "environment.move.plan": () => {
          planCalls.push("plan");
          return GIVE_PLAN;
        },
      },
    });
    await waitFor(() =>
      expect(
        queryClient.getQueryState(
          authQueryKeys.hostOwnership(mocks.auth, "user-me", "host-a"),
        )?.status,
      ).toBe("success"),
    );

    fireEvent.keyDown(screen.getByRole("combobox", { name: "Environment" }), {
      key: "ArrowDown",
    });
    expect(
      await screen.findByRole("option", { name: /^Personal/ }),
    ).toBeTruthy();
    expect(screen.queryByRole("option", { name: /Acme/ })).toBeNull();
    expect(bindCalls).toEqual([]);
    expect(planCalls).toEqual([]);
  });

  it.each([
    ["a remote computer owned by the person", PERSON_OWNER, false],
    ["a computer with unknown ownership", undefined, true],
  ] as const)(
    "does not offer team transfer for %s",
    async (_description, owner, isLocalMachine) => {
      if (owner === undefined) {
        mocks.auth.readHostOwnership.mockResolvedValue({
          kind: "network-error",
        });
      }
      renderSection("personal", {
        ...NO_SECTION_OPTIONS,
        owner,
        isLocalMachine,
      });

      const selector = screen.getByRole("combobox", { name: "Environment" });
      fireEvent.keyDown(selector, { key: "ArrowDown" });
      expect(
        await screen.findByRole("option", { name: /^Personal/ }),
      ).toBeTruthy();
      expect(screen.queryByRole("option", { name: /Acme/ })).toBeNull();
      expect(mocks.auth.readHostOwnership).toHaveBeenCalledTimes(
        isLocalMachine ? 1 : 0,
      );
    },
  );

  it("claims a local team-owned computer through auth without an environment move", async () => {
    const runnerHost = dashboardRunnerHost();
    mocks.state.binding = teamBinding(true);
    mocks.auth.readHostOwnership
      .mockResolvedValueOnce(ownershipResult(TEAM_OWNER))
      .mockResolvedValue(ownershipResult(PERSON_OWNER));
    const claim = Promise.withResolvers<TeamComputerReleaseResult>();
    mocks.auth.releaseTeamComputer.mockReturnValue(claim.promise);
    const stopRequests: unknown[] = [];
    let stopPreviewCalls = 0;
    const countRequests: unknown[] = [];
    const queryClient = renderSection("personal", {
      owner: TEAM_OWNER,
      isLocalMachine: true,
      runnerHost,
      handlers: {
        "environment.move.stop": (request) => {
          stopRequests.push(request);
          return { outcome: "stopped" };
        },
        "environment.move.stopPreview": () => {
          stopPreviewCalls += 1;
          throw new Error("returning a team computer does not need a preview");
        },
        "environment.previewLocalFacts": (request) => {
          countRequests.push(request);
          return { activeTurns: 2, terminals: 0 };
        },
      },
    });

    fireEvent.click(
      await screen.findByRole("button", { name: "Claim this computer" }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByText(
        "This computer will become yours. The team will lose access to it.",
      ),
    ).toBeTruthy();
    expect(
      await within(dialog).findByText("2 chats are running and will stop."),
    ).toBeTruthy();
    expect(countRequests).toEqual([
      { environmentId: TEAM.environmentId, subject: { kind: "computer" } },
    ]);
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Claim this computer" }),
    );

    const confirm = screen.getByRole("button", {
      name: "Claim this computer",
    });
    await waitFor(() => expect(confirm.hasAttribute("disabled")).toBe(true));
    expect(
      within(confirm).getByTestId("team-computer-claim-progress"),
    ).toBeTruthy();
    await act(async () => {
      claim.resolve({ kind: "ok" });
      await claim.promise;
    });
    await waitFor(() => {
      expect(noteHostMembershipChanged).toHaveBeenCalledWith("host-a");
    });
    expect(
      await screen.findByText(
        "This computer is now yours. The team can no longer run work on it.",
      ),
    ).toBeTruthy();

    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: authQueryKeys.hostOwnership(mocks.auth, "user-me", "host-a"),
      });
    });
    await waitFor(() => {
      expect(
        screen.queryByRole("button", { name: "Claim this computer" }),
      ).toBeNull();
    });
    expect(
      screen.queryByRole("button", { name: "Claim this computer" }),
    ).toBeNull();
    expect(mocks.auth.releaseTeamComputer).toHaveBeenCalledWith(
      "host-a",
      "env-team",
    );
    expect(stopRequests).toEqual([]);
    expect(stopPreviewCalls).toBe(0);
  });

  it("does not offer a Viewer Claim this computer on the local team computer", async () => {
    mocks.state.teamRole = "viewer";
    mocks.state.binding = teamBinding(true);
    mocks.auth.readHostOwnership.mockResolvedValue(ownershipResult(TEAM_OWNER));
    const queryClient = renderSection("personal", {
      ...NO_SECTION_OPTIONS,
      owner: TEAM_OWNER,
      isLocalMachine: true,
    });

    expect(
      await screen.findByText("This computer belongs to Acme."),
    ).toBeTruthy();
    await waitFor(() =>
      expect(
        queryClient.getQueryState(["environment-list-fixture", "viewer"])
          ?.status,
      ).toBe("success"),
    );
    expect(
      screen.queryByRole("button", { name: "Claim this computer" }),
    ).toBeNull();
  });

  it("hides Claim after the cached Admin role read fails", async () => {
    mocks.state.teamRole = "admin";
    mocks.state.binding = teamBinding(true);
    mocks.auth.readHostOwnership.mockResolvedValue(ownershipResult(TEAM_OWNER));
    const queryClient = renderSection("personal", {
      ...NO_SECTION_OPTIONS,
      owner: TEAM_OWNER,
      isLocalMachine: true,
    });
    const queryKey = ["environment-list-fixture", "admin"];

    expect(
      await screen.findByRole("button", { name: "Claim this computer" }),
    ).toBeTruthy();
    await waitFor(() =>
      expect(queryClient.getQueryState(queryKey)?.status).toBe("success"),
    );

    mocks.state.environmentListFails = true;
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey });
    });

    await waitFor(() =>
      expect(queryClient.getQueryState(queryKey)?.status).toBe("error"),
    );
    expect(
      screen.queryByRole("button", { name: "Claim this computer" }),
    ).toBeNull();
  });

  it("does not offer Claim this computer on a remote team-owned host", () => {
    mocks.state.binding = teamBinding(true);
    renderSection("personal", {
      ...NO_SECTION_OPTIONS,
      owner: TEAM_OWNER,
      isLocalMachine: false,
    });

    expect(
      screen.queryByRole("button", { name: "Claim this computer" }),
    ).toBeNull();
  });
});

const CLAIM_LINE =
  "This computer is now yours. The team can no longer run work on it.";

/** The give ends in the dialog while the host is up: the line shows. */
async function giveUntilLineShows(): Promise<MountedSection> {
  const calls = giveCalls();
  const events: string[] = [];
  mocks.auth.readHostOwnership
    .mockResolvedValueOnce(ownershipResult(PERSON_OWNER))
    .mockResolvedValue(ownershipResult(TEAM_OWNER));
  const section = await openGive(giveHostHandlers(calls, events));
  installGiveAcceptanceTransport(() => true, events);
  fireEvent.click(
    screen.getByRole("button", { name: "Confirm at this computer" }),
  );
  expect(await screen.findByText(GIVE_LINE)).toBeTruthy();
  return section;
}

/**
 * A give whose start answered "started" and whose status never says done, then
 * the host drops: the dialog goes with the card before it can confirm anything.
 */
async function startGiveThenLoseHost(
  ownerAfterReturn: HostOwnerPrincipal,
): Promise<MountedSection> {
  const calls = giveCalls();
  const events: string[] = [];
  let statusReadsAfterStart = 0;
  mocks.auth.readHostOwnership
    .mockResolvedValueOnce(ownershipResult(PERSON_OWNER))
    .mockResolvedValue(ownershipResult(ownerAfterReturn));
  const section = await openGive({
    ...giveHostHandlers(calls, events),
    "environment.status": () => {
      if (calls.starts.length > 0) statusReadsAfterStart += 1;
      return giveMoveStatus("running", GIVE_ATTEMPT_ID, GIVE_TARGET);
    },
  });
  installGiveAcceptanceTransport(() => true, events);
  fireEvent.click(
    screen.getByRole("button", { name: "Confirm at this computer" }),
  );
  // The dialog polls the status only once it has the start's answer.
  await waitFor(() => expect(statusReadsAfterStart).toBeGreaterThan(0));
  act(() => section.setHostUsable(false));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(mocks.auth.readHostOwnership).toHaveBeenCalledTimes(1);
  // The computer is away for a moment before it is back.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  return section;
}

async function closeGiveWhileStartIsPending(
  start: Promise<EnvironmentMoveOutcomeAnswer>,
): Promise<{
  readonly section: MountedSection;
  readonly calls: GiveCalls;
  readonly events: readonly string[];
}> {
  const calls = giveCalls();
  const events: string[] = [];
  const section = await openGive({
    ...giveHostHandlers(calls, events),
    "environment.move.start": (request) => {
      events.push("start");
      calls.starts.push(request);
      return start;
    },
  });
  installGiveAcceptanceTransport(() => true, events);
  fireEvent.click(
    screen.getByRole("button", { name: "Confirm at this computer" }),
  );
  await waitFor(() => expect(calls.starts).toHaveLength(1));
  fireEvent.keyDown(document, { key: "Escape", code: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  return { section, calls, events };
}

async function startRunningGiveThenClose(): Promise<{
  readonly section: MountedSection;
  readonly calls: GiveCalls;
  readonly setStatus: (status: EnvironmentStatusResponseV13) => void;
}> {
  const calls = giveCalls();
  const events: string[] = [];
  let status = giveMoveStatus("running", GIVE_ATTEMPT_ID, GIVE_TARGET);
  const runningRead = Promise.withResolvers<void>();
  const section = await openGive({
    ...giveHostHandlers(calls, events),
    "environment.status": () => {
      if (calls.starts.length > 0 && status.move?.state === "running")
        runningRead.resolve();
      return status;
    },
  });
  installGiveAcceptanceTransport(() => true, events);
  fireEvent.click(
    screen.getByRole("button", { name: "Confirm at this computer" }),
  );
  await waitFor(() => expect(calls.starts).toHaveLength(1));
  await runningRead.promise;
  expect(
    await screen.findByTestId("team-computer-transfer-progress"),
  ).toBeTruthy();
  fireEvent.keyDown(document, { key: "Escape", code: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  return {
    section,
    calls,
    setStatus: (nextStatus) => {
      status = nextStatus;
    },
  };
}

/** A claim whose confirm is pressed; `finish` lets the claim answer "ok". */
async function pressClaim(): Promise<{
  readonly section: MountedSection;
  readonly finish: () => Promise<void>;
}> {
  mocks.state.binding = teamBinding(true);
  mocks.auth.readHostOwnership
    .mockResolvedValueOnce(ownershipResult(TEAM_OWNER))
    .mockResolvedValue(ownershipResult(PERSON_OWNER));
  const claim = Promise.withResolvers<TeamComputerReleaseResult>();
  mocks.auth.releaseTeamComputer.mockReturnValue(claim.promise);
  const section = mountSection("personal", {
    owner: TEAM_OWNER,
    isLocalMachine: true,
    handlers: {
      "environment.previewLocalFacts": () => ({ activeTurns: 2, terminals: 0 }),
    },
  });
  fireEvent.click(
    await screen.findByRole("button", { name: "Claim this computer" }),
  );
  const dialog = await screen.findByRole("dialog");
  expect(
    await within(dialog).findByText("2 chats are running and will stop."),
  ).toBeTruthy();
  fireEvent.click(
    within(dialog).getByRole("button", { name: "Claim this computer" }),
  );
  await waitFor(() =>
    expect(mocks.auth.releaseTeamComputer).toHaveBeenCalledOnce(),
  );
  return {
    section,
    finish: async () => {
      await act(async () => {
        claim.resolve({ kind: "ok" });
        await claim.promise;
      });
      await waitFor(() =>
        expect(noteHostMembershipChanged).toHaveBeenCalledWith("host-a"),
      );
    },
  };
}

function signInAs(userId: string): void {
  act(() => {
    mocks.auth.currentAuthEra.mockReturnValue({
      identity: userId,
      credentialGeneration: 1,
    });
    useAuthStore.setState({
      contextMetadata: { userId, username: userId },
    });
  });
}

describe("HostEnvironmentSection's give and claim receipt across the computer's restart", () => {
  it("keeps a give's line when the computer goes away after the dialog confirmed and comes back", async () => {
    const section = await giveUntilLineShows();

    act(() => section.setHostUsable(false));
    expect(screen.queryByText(GIVE_LINE)).toBeNull();
    act(() => section.setHostUsable(true));

    expect(await screen.findByText(GIVE_LINE)).toBeTruthy();
  });

  it("shows the give receipt after its closed dialog's start succeeds and the owner read names the team", async () => {
    const ownershipReadback = Promise.withResolvers<HostOwnershipResult>();
    const readbackStarted = Promise.withResolvers<void>();
    let ownershipReads = 0;
    mocks.auth.readHostOwnership.mockImplementation(() => {
      ownershipReads += 1;
      if (ownershipReads === 1)
        return Promise.resolve(ownershipResult(PERSON_OWNER));
      readbackStarted.resolve();
      return ownershipReadback.promise;
    });
    const start = Promise.withResolvers<EnvironmentMoveOutcomeAnswer>();
    const { section, events } = await closeGiveWhileStartIsPending(
      start.promise,
    );

    await act(async () => {
      start.resolve({
        state: "running",
        attemptId: GIVE_ATTEMPT_ID,
        acceptanceId: GIVE_ACCEPTANCE_ID,
      });
      await start.promise;
    });
    await waitFor(() => expect(events).toContain("status:done"));
    const ownershipRead = section.queryClient.invalidateQueries({
      queryKey: authQueryKeys.hostOwnership(mocks.auth, "user-me", "host-a"),
    });
    await readbackStarted.promise;
    await act(async () => {
      ownershipReadback.resolve(ownershipResult(TEAM_OWNER));
      await ownershipRead;
    });

    expect(await screen.findByText(GIVE_LINE)).toBeTruthy();
    expect(screen.getAllByText(GIVE_LINE)).toHaveLength(1);
    expect(toasts.error).not.toHaveBeenCalled();
  });

  it.each([
    [
      "unreachable",
      "E_CLOUD_UNREACHABLE",
      "cloud is unavailable",
      GIVE_NEEDS_CONNECTION,
    ],
    [
      "another refusal",
      "RPC_ERROR",
      "the host refused the stage",
      "the host refused the stage",
    ],
  ] as const)(
    "shows the %s stage failure once after the dialog closes",
    async (_name, code, message, expected) => {
      const calls = giveCalls();
      const events: string[] = [];
      const stage = Promise.withResolvers<EnvironmentMoveStageResponse>();
      await openGive({
        ...giveHostHandlers(calls, events),
        "environment.move.stage": (request) => {
          calls.stages.push(request);
          return stage.promise;
        },
      });
      installGiveAcceptanceTransport(() => true, events);
      fireEvent.click(
        screen.getByRole("button", { name: "Confirm at this computer" }),
      );
      await waitFor(() => expect(calls.stages).toHaveLength(1));
      fireEvent.keyDown(document, { key: "Escape", code: "Escape" });
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await act(async () => {
        stage.reject(
          new HostRpcError({
            code,
            message,
            requestId: "stage",
            method: "environment.move.stage",
            fatalDetails: null,
          }),
        );
        await stage.promise.catch(() => undefined);
      });
      await waitFor(() =>
        expect(toasts.error).toHaveBeenCalledExactlyOnceWith(expected),
      );
    },
  );

  it("shows one toast when its closed dialog's give start fails", async () => {
    const start = Promise.withResolvers<EnvironmentMoveOutcomeAnswer>();
    await closeGiveWhileStartIsPending(start.promise);

    await act(async () => {
      start.reject(new Error("The computer could not start the transfer."));
      await start.promise.catch(() => undefined);
    });

    await waitFor(() =>
      expect(toasts.error).toHaveBeenCalledWith(
        "The computer could not start the transfer.",
      ),
    );
    expect(toasts.error).toHaveBeenCalledOnce();
  });

  it("shows one unfinished-give toast when its closed dialog's start needs a person", async () => {
    const start = Promise.withResolvers<EnvironmentMoveOutcomeAnswer>();
    await closeGiveWhileStartIsPending(start.promise);

    await act(async () => {
      start.resolve({
        state: "needs_person",
        reason: "consumed",
        attemptId: GIVE_ATTEMPT_ID,
        acceptanceId: GIVE_ACCEPTANCE_ID,
      });
      await start.promise;
    });

    await waitFor(() =>
      expect(toasts.error).toHaveBeenCalledWith(
        "Giving this computer to Acme was not finished.",
      ),
    );
    expect(toasts.error).toHaveBeenCalledOnce();
  });

  it("shows one unfinished-give toast when its closed running attempt later needs a person", async () => {
    const { section, setStatus } = await startRunningGiveThenClose();
    setStatus(giveMoveStatus("needs_person", GIVE_ATTEMPT_ID, GIVE_TARGET));

    await act(async () => {
      await section.queryClient.invalidateQueries({
        predicate: (query) => query.queryKey.includes("environment.status"),
      });
    });

    await waitFor(() =>
      expect(toasts.error).toHaveBeenCalledWith(
        "Giving this computer to Acme was not finished.",
      ),
    );
    expect(toasts.error).toHaveBeenCalledOnce();
  });

  it("keeps a give start failure inline while its dialog is open", async () => {
    const calls = giveCalls();
    const events: string[] = [];
    await openGive({
      ...giveHostHandlers(calls, events),
      "environment.move.start": (request) => {
        events.push("start");
        calls.starts.push(request);
        throw new Error("The computer could not start the transfer.");
      },
    });
    installGiveAcceptanceTransport(() => true, events);
    fireEvent.click(
      screen.getByRole("button", { name: "Confirm at this computer" }),
    );

    expect((await screen.findByRole("alert")).textContent).toBe(
      "The computer could not start the transfer.",
    );
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(toasts.error).not.toHaveBeenCalled();
    expect(calls.starts).toHaveLength(1);
  });

  it("keeps a claim's line when the computer goes away and comes back", async () => {
    const { section, finish } = await pressClaim();
    await finish();
    expect(await screen.findByText(CLAIM_LINE)).toBeTruthy();

    act(() => section.setHostUsable(false));
    expect(screen.queryByText(CLAIM_LINE)).toBeNull();
    act(() => section.setHostUsable(true));

    expect(await screen.findByText(CLAIM_LINE)).toBeTruthy();
  });

  it("shows a claim's line once the computer is back when the claim answered after the card was gone", async () => {
    const { section, finish } = await pressClaim();

    act(() => section.setHostUsable(false));
    await finish();
    expect(screen.queryByText(CLAIM_LINE)).toBeNull();
    act(() => section.setHostUsable(true));

    expect(await screen.findByText(CLAIM_LINE)).toBeTruthy();
  });

  it("shows a give's line without any action when the computer dropped before the dialog confirmed and the owner read names the team", async () => {
    const section = await startGiveThenLoseHost(TEAM_OWNER);
    expect(screen.queryByText(GIVE_LINE)).toBeNull();

    act(() => section.setHostUsable(true));

    expect(await screen.findByText(GIVE_LINE)).toBeTruthy();
    expect(mocks.auth.readHostOwnership).toHaveBeenCalledTimes(2);
  });

  it("shows no line for a give that did not complete when the computer returns and the owner is still the person", async () => {
    const section = await startGiveThenLoseHost(PERSON_OWNER);

    act(() => section.setHostUsable(true));

    expect(await screen.findByTestId("host-settings-source")).toBeTruthy();
    await waitFor(() =>
      expect(mocks.auth.readHostOwnership).toHaveBeenCalledTimes(2),
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByText(/now belongs to Acme/)).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("does not show a finished give's line to a different sign-in", async () => {
    const section = await giveUntilLineShows();

    signInAs("user-other");
    expect(screen.queryByText(GIVE_LINE)).toBeNull();
    act(() => section.setHostUsable(false));
    act(() => section.setHostUsable(true));

    expect(await screen.findByTestId("host-settings-source")).toBeTruthy();
    expect(screen.queryByText(GIVE_LINE)).toBeNull();
  });

  it("does not show a held give's line to a different sign-in when the computer returns", async () => {
    const section = await startGiveThenLoseHost(TEAM_OWNER);

    signInAs("user-other");
    act(() => section.setHostUsable(true));

    expect(await screen.findByTestId("host-settings-source")).toBeTruthy();
    await waitFor(() =>
      expect(mocks.auth.readHostOwnership).toHaveBeenCalledTimes(2),
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByText(GIVE_LINE)).toBeNull();
  });
});

describe("TeamGiveDialog while its give is running", () => {
  it.each(["given", "ended"] as const)(
    "hands an open give to the watcher for %s",
    async (ending) => {
      const calls = giveCalls();
      const events: string[] = [];
      let status = giveMoveStatus("running", GIVE_ATTEMPT_ID, GIVE_TARGET);
      const section = await openGive({
        ...giveHostHandlers(calls, events),
        "environment.status": () => status,
      });
      installGiveAcceptanceTransport(() => true, events);
      fireEvent.click(
        screen.getByRole("button", { name: "Confirm at this computer" }),
      );
      expect(
        await screen.findByTestId("team-computer-transfer-progress"),
      ).toBeTruthy();
      section.unmount();
      expect(useHandedGivesStore.getState().gives).toHaveLength(1);
      const teamRead = Promise.withResolvers<HostOwnershipResult>();
      const previousReads = mocks.auth.readHostOwnership.mock.calls.length;
      if (ending === "given") {
        mocks.auth.readHostOwnership.mockReturnValue(teamRead.promise);
        status = environmentStatusFixture({ move: null });
      } else {
        status = giveMoveStatus("needs_person", GIVE_ATTEMPT_ID, GIVE_TARGET);
      }
      render(
        <QueryClientProvider client={section.queryClient}>
          <HandedGiveEndings />
        </QueryClientProvider>,
      );
      if (ending === "given") {
        await waitFor(() =>
          expect(
            mocks.auth.readHostOwnership.mock.calls.length,
          ).toBeGreaterThan(previousReads),
        );
        await act(async () => {
          teamRead.resolve(ownershipResult(TEAM_OWNER));
          await teamRead.promise;
        });
      }
      await waitFor(() =>
        expect(useHandedGivesStore.getState().gives).toHaveLength(0),
      );
      if (ending === "given") {
        expect(toasts.success).not.toHaveBeenCalled();
        expect(toasts.error).not.toHaveBeenCalled();
        expect(toasts.info).not.toHaveBeenCalled();
        expect(toasts.warning).not.toHaveBeenCalled();
        expect(toasts.message).not.toHaveBeenCalled();
      } else
        expect(toasts.error).toHaveBeenCalledExactlyOnceWith(
          "Giving this computer to Acme was not finished.",
        );
    },
  );

  it("takes a handed give back when the card remounts", async () => {
    const { section } = await startRunningGiveThenClose();
    section.unmount();
    expect(useHandedGivesStore.getState().gives).toHaveLength(1);
    section.remount();
    await waitFor(() =>
      expect(useHandedGivesStore.getState().gives).toHaveLength(0),
    );
    render(
      <QueryClientProvider client={section.queryClient}>
        <HandedGiveEndings />
      </QueryClientProvider>,
    );
    expect(toasts.success).not.toHaveBeenCalled();
    expect(toasts.error).not.toHaveBeenCalled();
  });

  it("settles a handed give silently after a different user signs in", async () => {
    const { section } = await startRunningGiveThenClose();
    section.unmount();
    expect(useHandedGivesStore.getState().gives).toHaveLength(1);
    useAuthStore.setState({
      contextMetadata: { userId: "another-user", username: "Other" },
    });
    render(
      <QueryClientProvider client={section.queryClient}>
        <HandedGiveEndings />
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(useHandedGivesStore.getState().gives).toHaveLength(0),
    );
    expect(toasts.success).not.toHaveBeenCalled();
    expect(toasts.error).not.toHaveBeenCalled();
  });

  it.each(["continue", "cancel"] as const)(
    "holds an unknown start with unreadable status, then %s",
    async (action) => {
      const calls = giveCalls();
      const events: string[] = [];
      let status: EnvironmentStatusResponseV13 | null = null;
      mocks.auth.readHostOwnership
        .mockResolvedValueOnce(ownershipResult(PERSON_OWNER))
        .mockResolvedValue(ownershipResult(TEAM_OWNER));
      const section = await openGive({
        ...giveHostHandlers(calls, events),
        "environment.move.start": (request) => {
          calls.starts.push(request);
          throw new HostTransportFailureError({
            code: "RPC_ERROR",
            message: "answer lost",
            requestId: "give",
            method: "environment.move.start",
            fatalDetails: null,
          });
        },
        "environment.status": () => {
          if (status === null) throw new Error("unreadable status");
          return status;
        },
      });
      installGiveAcceptanceTransport(() => true, events);
      fireEvent.click(
        screen.getByRole("button", { name: "Confirm at this computer" }),
      );
      const notice =
        "No reply came back from the Traycer host, so this may or may not have gone through.";
      expect(await screen.findByText(notice)).toBeTruthy();
      expect(
        screen
          .getByRole("button", { name: "Confirm at this computer" })
          .hasAttribute("disabled"),
      ).toBe(true);
      expect(
        screen.getByRole("button", { name: "Cancel" }).hasAttribute("disabled"),
      ).toBe(false);
      expect(screen.queryByText(GIVE_LINE)).toBeNull();
      expect(toasts.error).not.toHaveBeenCalled();
      expect(toasts.success).not.toHaveBeenCalled();
      if (action === "cancel") {
        fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
        status = environmentStatusFixture({ move: null });
      } else {
        status = giveMoveStatus("running", GIVE_ATTEMPT_ID, GIVE_TARGET);
      }
      await act(async () => {
        await section.queryClient.invalidateQueries({
          predicate: (query) => query.queryKey.includes("environment.status"),
        });
      });
      if (action === "continue") {
        await waitFor(() => expect(screen.queryByText(notice)).toBeNull());
        expect(
          screen
            .getByRole("button", { name: "Cancel" })
            .hasAttribute("disabled"),
        ).toBe(true);
        status = giveMoveStatus("done", GIVE_ATTEMPT_ID, GIVE_TARGET);
        await act(async () => {
          await section.queryClient.invalidateQueries({
            predicate: (query) => query.queryKey.includes("environment.status"),
          });
        });
      }
      expect(await screen.findByText(GIVE_LINE)).toBeTruthy();
      expect(screen.getAllByText(GIVE_LINE)).toHaveLength(1);
      expect(toasts.error).not.toHaveBeenCalled();
    },
  );

  it("lets a never-ran start be retried with its failure inline", async () => {
    const calls = giveCalls();
    const events: string[] = [];
    await openGive({
      ...giveHostHandlers(calls, events),
      "environment.move.start": (request) => {
        calls.starts.push(request);
        throw new RetryableTransportError({
          replaySafetyFromKey: false,
          code: "RPC_ERROR",
          message: "start never ran",
          requestId: "give",
          method: "environment.move.start",
          fatalDetails: null,
        });
      },
    });
    installGiveAcceptanceTransport(() => true, events);
    fireEvent.click(
      screen.getByRole("button", { name: "Confirm at this computer" }),
    );
    expect(await screen.findByText("start never ran")).toBeTruthy();
    const confirm = screen.getByRole("button", {
      name: "Confirm at this computer",
    });
    expect(confirm.hasAttribute("disabled")).toBe(false);
    expect(
      screen.getByRole("button", { name: "Cancel" }).hasAttribute("disabled"),
    ).toBe(false);
    expect(
      screen.queryByText(
        "No reply came back from the Traycer host, so this may or may not have gone through.",
      ),
    ).toBeNull();
    expect(mocks.auth.readHostOwnership).toHaveBeenCalledTimes(1);
    fireEvent.click(confirm);
    await waitFor(() => expect(calls.starts).toHaveLength(2));
  });

  it("follows a lost start answer through the matching attempt to its receipt", async () => {
    const calls = giveCalls();
    const events: string[] = [];
    let status = giveMoveStatus("running", GIVE_ATTEMPT_ID, GIVE_TARGET);
    mocks.auth.readHostOwnership
      .mockResolvedValueOnce(ownershipResult(PERSON_OWNER))
      .mockResolvedValue(ownershipResult(TEAM_OWNER));
    const section = await openGive({
      ...giveHostHandlers(calls, events),
      "environment.move.start": (request) => {
        calls.starts.push(request);
        throw new HostTransportFailureError({
          code: "RPC_ERROR",
          message: "answer lost",
          requestId: "give",
          method: "environment.move.start",
          fatalDetails: null,
        });
      },
      "environment.status": () => status,
    });
    installGiveAcceptanceTransport(() => true, events);
    fireEvent.click(
      screen.getByRole("button", { name: "Confirm at this computer" }),
    );
    expect(
      await screen.findByTestId("team-computer-transfer-progress"),
    ).toBeTruthy();
    expect(screen.queryByText("answer lost")).toBeNull();
    status = giveMoveStatus("done", GIVE_ATTEMPT_ID, GIVE_TARGET);
    await act(async () => {
      await section.queryClient.invalidateQueries({
        predicate: (query) => query.queryKey.includes("environment.status"),
      });
    });
    expect(await screen.findByText(GIVE_LINE)).toBeTruthy();
    expect(toasts.error).not.toHaveBeenCalled();
  });

  it.each(["stage", "acceptance"] as const)(
    "retries when the %s answer is lost before start",
    async (where) => {
      const calls = giveCalls();
      const events: string[] = [];
      await openGive({
        ...giveHostHandlers(calls, events),
        "environment.move.stage": (request) => {
          calls.stages.push(request);
          if (where === "stage")
            throw new HostTransportFailureError({
              code: "RPC_ERROR",
              message: "answer lost",
              requestId: "give",
              method: "environment.move.stage",
              fatalDetails: null,
            });
          return GIVE_STAGE;
        },
      });
      if (where === "acceptance") {
        const auth = teamHostBoundary.auth;
        if (auth === null) throw new Error("missing auth fixture");
        const cloud = auth.environmentCloud();
        setTeamEnvironmentCloudOverride({
          ...cloud,
          transport: () => Promise.reject(new TypeError("network lost")),
        });
      } else installGiveAcceptanceTransport(() => true, events);
      fireEvent.click(
        screen.getByRole("button", { name: "Confirm at this computer" }),
      );
      expect(
        await screen.findByText(
          where === "stage" ? "answer lost" : "Connect to manage settings.",
        ),
      ).toBeTruthy();
      expect(
        screen.queryByText(
          "No reply came back from the Traycer host, so this may or may not have gone through.",
        ),
      ).toBeNull();
      expect(calls.starts).toHaveLength(0);
      const confirm = screen.getByRole("button", {
        name: "Confirm at this computer",
      });
      await waitFor(() => expect(confirm.hasAttribute("disabled")).toBe(false));
      fireEvent.click(confirm);
      await waitFor(() => expect(calls.stages).toHaveLength(2));
      expect(toasts.error).not.toHaveBeenCalled();
    },
  );

  it.each(["person", "unreadable then person", "closed"] as const)(
    "settles an unseen lost start for %s",
    async (caseName) => {
      const calls = giveCalls();
      const events: string[] = [];
      const first = Promise.withResolvers<HostOwnershipResult>();
      const next = Promise.withResolvers<HostOwnershipResult>();
      const readStarted = Promise.withResolvers<void>();
      let ownerReads = 0;
      let statusReads = 0;
      mocks.auth.readHostOwnership.mockImplementation(() => {
        ownerReads += 1;
        if (ownerReads === 1)
          return Promise.resolve(ownershipResult(PERSON_OWNER));
        readStarted.resolve();
        return caseName === "unreadable then person" && ownerReads > 2
          ? next.promise
          : first.promise;
      });
      const section = await openGive({
        ...giveHostHandlers(calls, events),
        "environment.move.start": (request) => {
          calls.starts.push(request);
          throw new HostTransportFailureError({
            code: "RPC_ERROR",
            message: "answer lost",
            requestId: "give",
            method: "environment.move.start",
            fatalDetails: null,
          });
        },
        "environment.status": () => {
          statusReads += 1;
          return environmentStatusFixture({ move: null });
        },
      });
      installGiveAcceptanceTransport(() => true, events);
      vi.useFakeTimers({ shouldAdvanceTime: true });
      fireEvent.click(
        screen.getByRole("button", { name: "Confirm at this computer" }),
      );
      await readStarted.promise;
      const notice =
        "No reply came back from the Traycer host, so this may or may not have gone through.";
      expect(await screen.findByText(notice)).toBeTruthy();
      expect(screen.queryByText("Giving this computer to Acme")).toBeNull();
      if (caseName === "closed") {
        fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      }
      await act(async () => {
        if (caseName === "unreadable then person")
          first.resolve({ kind: "network-error" });
        else first.resolve(ownershipResult(PERSON_OWNER));
        await first.promise;
      });
      if (caseName === "unreadable then person") {
        expect(screen.getByText(notice)).toBeTruthy();
        expect(
          screen
            .getByRole("button", { name: "Confirm at this computer" })
            .hasAttribute("disabled"),
        ).toBe(true);
        const now = Date.now();
        const clock = vi.spyOn(Date, "now").mockReturnValue(now + 1000);
        await act(async () => {
          await section.queryClient.invalidateQueries({
            predicate: (query) => query.queryKey.includes("environment.status"),
          });
        });
        await waitFor(() => expect(ownerReads).toBeGreaterThan(2));
        await act(async () => {
          next.resolve(ownershipResult(PERSON_OWNER));
          await next.promise;
        });
        clock.mockRestore();
      }
      if (caseName === "closed") {
        const queryKey = hostQueryKeys.method(
          "host-a",
          "environment.status",
          {},
        );
        await waitFor(() => {
          const query = section.queryClient.getQueryCache().find({ queryKey });
          expect(query).toBeDefined();
          expect(query?.isActive()).toBe(false);
        });
        section.unmount();
        expect(useHandedGivesStore.getState().gives).toHaveLength(0);
      } else {
        await waitFor(() =>
          expect(
            screen
              .getByRole("button", { name: "Confirm at this computer" })
              .hasAttribute("disabled"),
          ).toBe(false),
        );
        expect(screen.queryByText(notice)).toBeNull();
        expect(screen.queryByTestId("team-give-not-finished")).toBeNull();
        const beforeRetry = statusReads;
        fireEvent.click(
          screen.getByRole("button", { name: "Confirm at this computer" }),
        );
        await waitFor(() => expect(calls.stages).toHaveLength(2));
        await waitFor(() => expect(statusReads).toBeGreaterThan(beforeRetry));
        await waitFor(() =>
          expect(
            screen
              .getByRole("button", { name: "Confirm at this computer" })
              .hasAttribute("disabled"),
          ).toBe(false),
        );
        const afterSettlement = statusReads;
        await act(async () => {
          await vi.advanceTimersByTimeAsync(6000);
        });
        expect(statusReads).toBe(afterSettlement);
      }
      expect(toasts.error).not.toHaveBeenCalled();
      expect(toasts.success).not.toHaveBeenCalled();
    },
  );

  it.each(["no attempt", "matching attempt"] as const)(
    "hands an unseen lost start to the watcher, then reads %s",
    async (firstStatus) => {
      const calls = giveCalls();
      const events: string[] = [];
      let status: EnvironmentStatusResponseV13 | null = null;
      const section = await openGive({
        ...giveHostHandlers(calls, events),
        "environment.move.start": (request) => {
          calls.starts.push(request);
          throw new HostTransportFailureError({
            code: "RPC_ERROR",
            message: "answer lost",
            requestId: "give",
            method: "environment.move.start",
            fatalDetails: null,
          });
        },
        "environment.status": () => {
          if (status === null) throw new Error("unreadable status");
          return status;
        },
      });
      installGiveAcceptanceTransport(() => true, events);
      fireEvent.click(
        screen.getByRole("button", { name: "Confirm at this computer" }),
      );
      expect(
        await screen.findByText(
          "No reply came back from the Traycer host, so this may or may not have gone through.",
        ),
      ).toBeTruthy();
      section.unmount();
      expect(useHandedGivesStore.getState().gives).toHaveLength(1);
      status =
        firstStatus === "no attempt"
          ? environmentStatusFixture({ move: null })
          : giveMoveStatus("running", GIVE_ATTEMPT_ID, GIVE_TARGET);
      const statusRead = Promise.withResolvers<void>();
      const unsubscribe = section.queryClient
        .getQueryCache()
        .subscribe((event) => {
          if (
            event.type === "updated" &&
            event.action.type === "success" &&
            event.query.queryHash ===
              hashKey(hostQueryKeys.method("host-a", "environment.status", {}))
          )
            statusRead.resolve();
        });
      render(
        <QueryClientProvider client={section.queryClient}>
          <HandedGiveEndings />
        </QueryClientProvider>,
      );
      await act(async () => {
        await statusRead.promise;
      });
      unsubscribe();
      if (firstStatus === "matching attempt") {
        expect(useHandedGivesStore.getState().gives).toHaveLength(1);
        status = environmentStatusFixture({ move: null });
        await act(async () => {
          await section.queryClient.invalidateQueries({
            predicate: (query) => query.queryKey.includes("environment.status"),
          });
        });
        await waitFor(() =>
          expect(toasts.error).toHaveBeenCalledExactlyOnceWith(
            "Giving this computer to Acme was not finished.",
          ),
        );
      }
      await waitFor(() =>
        expect(useHandedGivesStore.getState().gives).toHaveLength(0),
      );
      if (firstStatus === "no attempt")
        expect(toasts.error).not.toHaveBeenCalled();
      expect(toasts.success).not.toHaveBeenCalled();
      expect(toasts.info).not.toHaveBeenCalled();
      expect(toasts.warning).not.toHaveBeenCalled();
      expect(toasts.message).not.toHaveBeenCalled();
    },
  );

  it("hands a seen lost-start attempt to the watcher, which reports an unfinished give", async () => {
    const calls = giveCalls();
    const events: string[] = [];
    let status = giveMoveStatus("running", GIVE_ATTEMPT_ID, GIVE_TARGET);
    const section = await openGive({
      ...giveHostHandlers(calls, events),
      "environment.move.start": (request) => {
        calls.starts.push(request);
        throw new HostTransportFailureError({
          code: "RPC_ERROR",
          message: "answer lost",
          requestId: "give",
          method: "environment.move.start",
          fatalDetails: null,
        });
      },
      "environment.status": () => status,
    });
    installGiveAcceptanceTransport(() => true, events);
    fireEvent.click(
      screen.getByRole("button", { name: "Confirm at this computer" }),
    );
    expect(
      await screen.findByTestId("team-computer-transfer-progress"),
    ).toBeTruthy();
    section.unmount();
    status = environmentStatusFixture({ move: null });
    render(
      <QueryClientProvider client={section.queryClient}>
        <HandedGiveEndings />
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(toasts.error).toHaveBeenCalledExactlyOnceWith(
        "Giving this computer to Acme was not finished.",
      ),
    );
    expect(useHandedGivesStore.getState().gives).toHaveLength(0);
    expect(toasts.success).not.toHaveBeenCalled();
  });

  it("uses ownership when a lost start has no matching attempt", async () => {
    const calls = giveCalls();
    const events: string[] = [];
    mocks.auth.readHostOwnership
      .mockResolvedValueOnce(ownershipResult(PERSON_OWNER))
      .mockResolvedValue(ownershipResult(TEAM_OWNER));
    await openGive({
      ...giveHostHandlers(calls, events),
      "environment.move.start": (request) => {
        calls.starts.push(request);
        throw new HostTransportFailureError({
          code: "RPC_ERROR",
          message: "answer lost",
          requestId: "give",
          method: "environment.move.start",
          fatalDetails: null,
        });
      },
      "environment.status": () => environmentStatusFixture({ move: null }),
    });
    installGiveAcceptanceTransport(() => true, events);
    fireEvent.click(
      screen.getByRole("button", { name: "Confirm at this computer" }),
    );
    expect(await screen.findByText(GIVE_LINE)).toBeTruthy();
    expect(mocks.auth.readHostOwnership.mock.calls.length).toBeGreaterThan(1);
    expect(screen.queryByText("answer lost")).toBeNull();
    expect(toasts.error).not.toHaveBeenCalled();
  });

  it("keeps the receipt when a completed give is cleared from status", async () => {
    const calls = giveCalls();
    const events: string[] = [];
    let status = giveMoveStatus("running", GIVE_ATTEMPT_ID, GIVE_TARGET);
    const owner = Promise.withResolvers<HostOwnershipResult>();
    mocks.auth.readHostOwnership
      .mockResolvedValueOnce(ownershipResult(PERSON_OWNER))
      .mockImplementation(() => owner.promise);
    const section = await openGive({
      ...giveHostHandlers(calls, events),
      "environment.status": () => status,
    });
    installGiveAcceptanceTransport(() => true, events);
    fireEvent.click(
      screen.getByRole("button", { name: "Confirm at this computer" }),
    );
    expect(
      await screen.findByTestId("team-computer-transfer-progress"),
    ).toBeTruthy();
    status = giveMoveStatus("done", GIVE_ATTEMPT_ID, GIVE_TARGET);
    await act(async () => {
      await section.queryClient.invalidateQueries({
        predicate: (query) => query.queryKey.includes("environment.status"),
      });
    });
    const readsBeforeNull = mocks.auth.readHostOwnership.mock.calls.length;
    status = environmentStatusFixture({ move: null });
    await act(async () => {
      await section.queryClient.invalidateQueries({
        predicate: (query) => query.queryKey.includes("environment.status"),
      });
    });
    await waitFor(() =>
      expect(mocks.auth.readHostOwnership.mock.calls.length).toBeGreaterThan(
        readsBeforeNull,
      ),
    );
    await act(async () => {
      owner.resolve(ownershipResult(TEAM_OWNER));
      await owner.promise;
    });
    expect(await screen.findByText(GIVE_LINE)).toBeTruthy();
    expect(screen.queryByTestId("team-give-not-finished")).toBeNull();
    expect(toasts.error).not.toHaveBeenCalledWith(
      "Giving this computer to Acme was not finished.",
    );
  });

  it.each(["Escape", "X"])(
    "hides the plan refusal and closes by %s without cancelling the give",
    async (closeAction) => {
      mocks.auth.readHostOwnership.mockResolvedValue(
        ownershipResult(PERSON_OWNER),
      );
      const calls = giveCalls();
      const events: string[] = [];
      const refused = new HostRpcError({
        code: "E_MOVE_NOT_AWAITING",
        message: "No move is waiting for you to accept it.",
        requestId: "give-plan-not-awaiting",
        method: "environment.move.plan",
        fatalDetails: null,
      });
      const handlers: MockHandlerMap<HostRpcRegistry> = {
        ...giveHostHandlers(calls, events),
        "environment.move.plan": (request) => {
          events.push("plan");
          calls.plans.push(request);
          if (calls.starts.length > 0) throw refused;
          return GIVE_PLAN;
        },
        "environment.status": () => {
          events.push("status:running");
          return giveMoveStatus("running", GIVE_ATTEMPT_ID, GIVE_TARGET);
        },
      };
      await openGive(handlers);
      installGiveAcceptanceTransport(() => true, events);

      fireEvent.click(
        screen.getByRole("button", { name: "Confirm at this computer" }),
      );
      await waitFor(() => expect(calls.starts).toHaveLength(1));
      await waitFor(() => expect(calls.plans.length).toBeGreaterThan(1));

      expect(
        screen.getByTestId("team-computer-transfer-progress"),
      ).toBeTruthy();
      expect(screen.queryByText(refused.message)).toBeNull();
      expect(screen.queryByRole("status")).toBeNull();
      expect(
        screen.getByRole("button", { name: "Cancel" }).hasAttribute("disabled"),
      ).toBe(true);

      if (closeAction === "Escape") {
        fireEvent.keyDown(document, { key: "Escape", code: "Escape" });
      } else {
        fireEvent.click(screen.getByRole("button", { name: "Close" }));
      }

      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(calls.stages).toHaveLength(1);
      expect(calls.starts).toHaveLength(1);
      expect(events).not.toContain("stop");
    },
  );
});

describe("the window that started a give", () => {
  it.each(["refused", "plan_changed", "not_found", "needs_person"] as const)(
    "handles a later observed give after its press answers %s",
    async (answer) => {
      const calls = giveCalls();
      const events: string[] = [];
      let status = environmentStatusFixture({ move: null });
      const statusRead = Promise.withResolvers<void>();
      const section = await openGive({
        ...giveHostHandlers(calls, events),
        "environment.move.stage": (request) => {
          calls.stages.push(request);
          // A stage from another computer is not the plan the person accepted.
          return answer === "plan_changed"
            ? giveStageFixture({
                hostId: "host-b",
                environmentId: TEAM.environmentId,
                teamId: GIVE_TEAM_ID,
              })
            : GIVE_STAGE;
        },
        "environment.move.start": (request) => {
          calls.starts.push(request);
          if (answer === "not_found")
            return { state: "not_found", attemptId: GIVE_ATTEMPT_ID };
          return {
            state: "needs_person",
            reason: "consumed",
            attemptId: GIVE_ATTEMPT_ID,
            acceptanceId: GIVE_ACCEPTANCE_ID,
          };
        },
        "environment.status": () => {
          if (status.move?.state === "running") statusRead.resolve();
          return status;
        },
      });
      if (answer === "refused") {
        const auth = teamHostBoundary.auth;
        if (auth === null) throw new Error("missing auth fixture");
        const cloud = auth.environmentCloud();
        setTeamEnvironmentCloudOverride({
          ...cloud,
          transport: async (request) => {
            if (new URL(request.url).pathname.endsWith("/move-acceptances"))
              return {
                status: 409,
                text: JSON.stringify({ code: "operation_acceptance_invalid" }),
              };
            return cloud.transport(request);
          },
        });
      } else installGiveAcceptanceTransport(() => true, events);
      fireEvent.click(
        screen.getByRole("button", { name: "Confirm at this computer" }),
      );
      expect(await screen.findByTestId("team-give-not-finished")).toBeTruthy();
      expect(calls.starts).toHaveLength(
        answer === "not_found" || answer === "needs_person" ? 1 : 0,
      );
      await waitFor(() =>
        expect(
          screen
            .getByRole("button", { name: "Confirm at this computer" })
            .hasAttribute("disabled"),
        ).toBe(false),
      );
      status = giveMoveStatus(
        "running",
        "eaee4d87-f302-43b0-bbde-3bb23d3818fd",
        GIVE_TARGET,
      );
      mocks.state.status = status;
      act(() => section.setHostUsable(true));
      await act(async () => {
        await section.queryClient.invalidateQueries({
          predicate: (query) => query.queryKey.includes("environment.status"),
        });
        await statusRead.promise;
      });
      if (answer === "needs_person" || answer === "not_found") {
        expect(screen.getByRole("dialog").textContent).toContain(
          "Use Mac mini for Acme?",
        );
        expect(screen.getByTestId("team-give-not-finished")).toBeTruthy();
        expect(screen.queryByTestId("give-under-way-dialog")).toBeNull();
      } else {
        expect(
          (await screen.findByTestId("give-under-way-dialog")).textContent,
        ).toContain("Giving Mac mini to Acme");
      }
    },
  );

  it("shows the under-way dialog after its own start failed and a give to its team shows", async () => {
    const calls = giveCalls();
    const events: string[] = [];
    let status = environmentStatusFixture({ move: null });
    const statusRead = Promise.withResolvers<void>();
    const section = await openGive({
      ...giveHostHandlers(calls, events),
      "environment.move.stage": (request) => {
        calls.stages.push(request);
        throw new Error("stage refused");
      },
      "environment.status": () => {
        if (status.move?.state === "running") statusRead.resolve();
        return status;
      },
    });
    installGiveAcceptanceTransport(() => true, events);
    fireEvent.click(
      screen.getByRole("button", { name: "Confirm at this computer" }),
    );
    expect(await screen.findByText("stage refused")).toBeTruthy();
    const confirm = screen.getByRole("button", {
      name: "Confirm at this computer",
    });
    await waitFor(() => expect(confirm.hasAttribute("disabled")).toBe(false));
    status = giveMoveStatus("running", GIVE_ATTEMPT_ID, GIVE_TARGET);
    mocks.state.status = status;
    act(() => section.setHostUsable(true));
    await act(async () => {
      await section.queryClient.invalidateQueries({
        predicate: (query) => query.queryKey.includes("environment.status"),
      });
      await statusRead.promise;
    });
    expect(
      (await screen.findByTestId("give-under-way-dialog")).textContent,
    ).toContain("Giving Mac mini to Acme");
    expect(screen.queryByText("stage refused")).toBeNull();
  });

  it("shows the under-way dialog after a lost start is known not to have begun", async () => {
    const calls = giveCalls();
    const events: string[] = [];
    const ownerRead = Promise.withResolvers<HostOwnershipResult>();
    const readStarted = Promise.withResolvers<void>();
    let ownerReads = 0;
    mocks.auth.readHostOwnership.mockImplementation(() => {
      ownerReads += 1;
      if (ownerReads === 1)
        return Promise.resolve(ownershipResult(PERSON_OWNER));
      readStarted.resolve();
      return ownerRead.promise;
    });
    let status = environmentStatusFixture({ move: null });
    const runningRead = Promise.withResolvers<void>();
    const section = await openGive({
      ...giveHostHandlers(calls, events),
      "environment.move.start": (request) => {
        calls.starts.push(request);
        throw new HostTransportFailureError({
          code: "RPC_ERROR",
          message: "answer lost",
          requestId: "give",
          method: "environment.move.start",
          fatalDetails: null,
        });
      },
      "environment.status": () => {
        if (status.move?.state === "running") runningRead.resolve();
        return status;
      },
    });
    installGiveAcceptanceTransport(() => true, events);
    fireEvent.click(
      screen.getByRole("button", { name: "Confirm at this computer" }),
    );
    await readStarted.promise;
    await act(async () => {
      ownerRead.resolve(ownershipResult(PERSON_OWNER));
      await ownerRead.promise;
    });
    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: "Confirm at this computer" })
          .hasAttribute("disabled"),
      ).toBe(false),
    );
    status = giveMoveStatus("running", GIVE_ATTEMPT_ID, GIVE_TARGET);
    mocks.state.status = status;
    act(() => section.setHostUsable(true));
    await act(async () => {
      await section.queryClient.invalidateQueries({
        predicate: (query) => query.queryKey.includes("environment.status"),
      });
      await runningRead.promise;
    });
    expect(
      (await screen.findByTestId("give-under-way-dialog")).textContent,
    ).toContain("Giving Mac mini to Acme");
  });

  it("keeps its own dialog when running status arrives before the start answer", async () => {
    const calls = giveCalls();
    const events: string[] = [];
    const start = Promise.withResolvers<EnvironmentMoveOutcomeAnswer>();
    let status = environmentStatusFixture({ move: null });
    const section = await openGive({
      ...giveHostHandlers(calls, events),
      "environment.move.start": (request) => {
        calls.starts.push(request);
        return start.promise;
      },
      "environment.status": () => status,
    });
    installGiveAcceptanceTransport(() => true, events);
    fireEvent.click(
      screen.getByRole("button", { name: "Confirm at this computer" }),
    );
    await waitFor(() => expect(calls.starts).toHaveLength(1));
    status = giveMoveStatus("running", GIVE_ATTEMPT_ID, GIVE_TARGET);
    mocks.state.status = status;
    act(() => section.setHostUsable(true));
    await act(async () => {
      await section.queryClient.invalidateQueries({
        predicate: (query) => query.queryKey.includes("environment.status"),
      });
    });
    expect(screen.getByRole("dialog").textContent).toContain(
      "Use Mac mini for Acme?",
    );
    expect(screen.queryByTestId("give-under-way-dialog")).toBeNull();
    await act(async () => {
      start.resolve({
        state: "running",
        attemptId: GIVE_ATTEMPT_ID,
        acceptanceId: GIVE_ACCEPTANCE_ID,
      });
      await start.promise;
    });
    expect(
      await screen.findByTestId("team-computer-transfer-progress"),
    ).toBeTruthy();
    expect(screen.queryByTestId("give-under-way-dialog")).toBeNull();
  });
});

describe("a give observed in another window", () => {
  it("keeps its dialog while the computer restarts and shows done on return", async () => {
    const calls = giveCalls();
    let status = environmentStatusFixture({ move: null });
    const section = await openGive({
      ...giveHostHandlers(calls, []),
      "environment.status": () => status,
    });
    status = giveMoveStatus("running", GIVE_ATTEMPT_ID, GIVE_TARGET);
    mocks.state.status = status;
    act(() => section.setHostUsable(true));
    await act(async () => {
      await section.queryClient.invalidateQueries({
        predicate: (query) => query.queryKey.includes("environment.status"),
      });
    });
    expect(await screen.findByTestId("give-under-way-dialog")).toBeTruthy();
    act(() => section.setHostUsable(false));
    expect(screen.getByTestId("give-under-way-dialog")).toBeTruthy();
    mocks.auth.readHostOwnership.mockResolvedValue(ownershipResult(TEAM_OWNER));
    status = giveMoveStatus("done", GIVE_ATTEMPT_ID, GIVE_TARGET);
    act(() => section.setHostUsable(true));
    await act(async () => {
      await section.queryClient.invalidateQueries({
        predicate: (query) => query.queryKey.includes("environment.status"),
      });
    });
    expect(await screen.findByText("Mac mini belongs to Acme")).toBeTruthy();
    expect(calls.starts).toEqual([]);
  });

  it("finishes an unmounted observed give silently when given", async () => {
    giveNegotiatedHostMethods();
    let status = giveMoveStatus("running", GIVE_ATTEMPT_ID, GIVE_TARGET);
    const calls = giveCalls();
    const read = Promise.withResolvers<void>();
    mocks.state.status = status;
    const section = mountSection("personal", {
      owner: PERSON_OWNER,
      isLocalMachine: true,
      handlers: {
        ...giveHostHandlers(calls, []),
        "environment.status": () => {
          read.resolve();
          return status;
        },
      },
    });
    await screen.findByText("Giving this computer to Acme");
    await read.promise;
    section.unmount();
    expect(useHandedGivesStore.getState().gives).toHaveLength(0);
    mocks.auth.readHostOwnership.mockResolvedValue(ownershipResult(TEAM_OWNER));
    status = environmentStatusFixture({ move: null });
    render(
      <QueryClientProvider client={section.queryClient}>
        <HandedGiveEndings />
      </QueryClientProvider>,
    );
    await act(async () => {
      await section.queryClient.invalidateQueries({
        predicate: (query) => query.queryKey.includes("environment.status"),
      });
    });
    expect(useHandedGivesStore.getState().gives).toHaveLength(0);
    expect(toasts.error).not.toHaveBeenCalled();
    expect(toasts.success).not.toHaveBeenCalled();
    expect(calls.starts).toEqual([]);
  });
});

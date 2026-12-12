/**
 * What the HostEnvironmentSection test files share: the mocks, the section's
 * mount, the give and claim drivers, and the reset around each test. A file
 * imports it first, so its `vi.mock`s are registered before the section loads.
 */
import { useHandedGivesStore } from "@/stores/settings/handed-gives-store";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  MockHostMessenger,
  type MockHandlerMap,
} from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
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
import { authQueryKeys } from "@/lib/query-keys";
import { subscribeSignInReadsReask } from "@/lib/auth/sign-in-moves";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";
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
import type { EnvironmentMoveOutcomeAnswer } from "@traycer/protocol/host/environment/move-contracts";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import {
  mountTeamPage,
  poolSource,
  resetTeamPageHarness,
  teamPageSignedIn,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import {
  GIVE_ATTEMPT_ID,
  GIVE_TARGET,
  giveMoveStatus,
} from "@/components/settings/panels/__tests__/team-give-test-support";
import {
  GIVE_LINE,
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
import { HostEnvironmentSection } from "@/components/settings/panels/host-environment-section";
import { useAuthStore } from "@/stores/auth/auth-store";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { dashboardRunnerHost } from "@/components/settings/host-scope/__tests__/host-access-test-support";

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
vi.mock("@/hooks/environment/use-environment-host-read-query", () => ({
  useEnvironmentHostReadQuery: () => ({
    kind: "binding",
    query: { isError: false, data: mocks.state.binding ?? undefined },
  }),
}));
vi.mock("@/hooks/environment/use-environment-list-query", async () => {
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

export const NO_SECTION_OPTIONS = {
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

export function renderSection(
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

export function mountSection(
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
  // The harness ingests its sign-in after publishing these teams, and the
  // ingested user names none; the section needs the team it was mounted with.
  const mountedTeams = useAuthStore.getState().shareableTeams;
  void teamPageSignedIn().then(() => {
    useAuthStore.setState({ shareableTeams: mountedTeams });
  });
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

export function teamBinding(canUnbind: boolean): EnvironmentHostBinding {
  return {
    hostId: "host-a",
    environment: TEAM,
    explicit: true,
    enrolledByUserId: "user-enroller",
    canUnbind,
  };
}

export async function openGiveDialog(
  calls: GiveCalls,
  events: string[],
): Promise<QueryClient> {
  return (await openGive(giveHostHandlers(calls, events))).queryClient;
}

export async function openGive(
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

export function giveReadbackKey(): readonly unknown[] {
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

export function rotateOwnershipBearer(credentialGeneration: number): void {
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

export const CLAIM_LINE =
  "This computer is now yours. The team can no longer run work on it.";

/** The give ends in the dialog while the host is up: the line shows. */
export async function giveUntilLineShows(): Promise<MountedSection> {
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
export async function startGiveThenLoseHost(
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

export async function closeGiveWhileStartIsPending(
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

export async function startRunningGiveThenClose(): Promise<{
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
export async function pressClaim(): Promise<{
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
    await within(dialog).findByText("2 agents are running and will stop."),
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

export function signInAs(userId: string): void {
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

export { mocks, noteHostMembershipChanged, toasts };

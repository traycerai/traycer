import {
  useHostOwnership,
  useRefreshMovedHostOwnership,
} from "@/hooks/auth/use-host-ownership";
import { moveComputer } from "@/components/epic-canvas/__tests__/computer-move-fixture";
import { NO_SERVING_PEER_DECISION } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { DefaultRequestContextProvider } from "@traycer-clients/shared/auth/request-context-provider";
import { HostRuntime } from "@traycer-clients/shared/host-client/host-runtime";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { remoteEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import type {
  HostOwnership,
  HostOwnershipResult,
} from "@traycer-clients/shared/host-client/host-ownership";
import type { HostOwnerPrincipal } from "@traycer/protocol/host/host-status";
import type { AuthEra } from "@traycer-clients/shared/auth/request-context-provider";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { LocalHostSnapshot } from "@traycer-clients/shared/platform/runner-host";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import { AuthService } from "@/lib/auth/auth-service";
import { HostDirectoryService } from "@/lib/host/host-directory-service";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { hostRpcRegistry } from "@/lib/host";
import { HostRuntimeContext } from "@/lib/host/runtime";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { authQueryKeys } from "@/lib/query-keys";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useLandingOwner } from "@/hooks/home/use-landing-owner";
import { LandingTeamChatLine } from "@/components/home/composer/landing-team-chat-line";
import { useAuthStore } from "@/stores/auth/auth-store";

const USER_ID = "user-me";
const LOCAL_HOST_ID = "owner-local-host";
const REMOTE_HOST_ID = "owner-remote-host";
const AUTH_ERA: AuthEra = { identity: USER_ID, credentialGeneration: 1 };

const LOCAL_SNAPSHOT: LocalHostSnapshot = {
  hostId: LOCAL_HOST_ID,
  websocketUrl: "ws://127.0.0.1:4917/rpc",
  version: "1.2.3",
  pid: 4242,
  systemHostName: "local-test-host",
  displayName: "Local Test Host",
  availability: "available",
};

const TEAM_OWNER: HostOwnerPrincipal = {
  kind: "team",
  id: "team-acme",
  name: "Acme",
};
const OTHER_TEAM_OWNER: HostOwnerPrincipal = {
  kind: "team",
  id: "team-beta",
  name: "Beta",
};
const USER_OWNER: HostOwnerPrincipal = { kind: "user", id: USER_ID };

const ACME = { teamId: "team-acme", slug: "acme", avatarUrl: null };
const BETA = { teamId: "team-beta", slug: "beta", avatarUrl: null };

interface MutableOwner {
  current: HostOwnerPrincipal;
}

interface OwnerHarness {
  readonly auth: AuthService;
  readonly binding: HostRuntimeBinding<HostRpcRegistry>;
  readonly directory: HostDirectoryService;
  readonly ownershipReads: Array<{
    readonly hostId: string;
    readonly era: AuthEra;
  }>;
  readonly queryClient: QueryClient;
  readonly runnerHost: MockRunnerHost;
  readonly runtime: HostRuntime<HostRpcRegistry>;
}

const harnesses: OwnerHarness[] = [];

function ownerResult(
  hostId: string,
  owner: HostOwnerPrincipal,
): HostOwnershipResult {
  return {
    kind: "ok",
    host: {
      hostId,
      owner,
      kind: "personal",
      sharingGeneration: null,
      environmentId: null,
    },
  };
}

function teamRemoteEntry(): RemoteHostDirectoryEntry {
  return {
    ...remoteEntry(REMOTE_HOST_ID, null),
    owner: TEAM_OWNER,
  };
}

async function createOwnerHarness(input: {
  readonly owner: MutableOwner;
  readonly remoteEntries: readonly HostDirectoryEntry[];
}): Promise<OwnerHarness> {
  const runnerHost = new MockRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: "https://authn.traycer.invalid",
    localHost: LOCAL_SNAPSHOT,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
  const auth = new AuthService({ runnerHost });
  vi.spyOn(auth, "currentAuthEra").mockReturnValue(AUTH_ERA);
  const ownershipReads: Array<{
    readonly hostId: string;
    readonly era: AuthEra;
  }> = [];
  vi.spyOn(auth, "readHostOwnership").mockImplementation((hostId, era) => {
    ownershipReads.push({ hostId, era });
    return Promise.resolve(ownerResult(hostId, input.owner.current));
  });

  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
      mutations: { retry: false },
    },
  });
  const directory = new HostDirectoryService({
    runnerHost,
    remoteFetcher: () =>
      Promise.resolve({ kind: "hosts", entries: [...input.remoteEntries] }),
    onRegistryPollTick: null,
    authContextId: () => USER_ID,
    credentialGeneration: () => AUTH_ERA.credentialGeneration,
    localHostIdSeeder: () => Promise.resolve(LOCAL_HOST_ID),
  });
  await directory.start();

  const hostTokenRenewals: Array<{
    readonly hostId: string;
    readonly delayed: boolean;
  }> = [];
  const runtime = new HostRuntime<HostRpcRegistry>({
    runnerHost,
    onHostTokenRenewal: (hostId, delayed) => {
      hostTokenRenewals.push({ hostId, delayed });
    },
    registry: hostRpcRegistry,
    singleAttemptMessenger: null,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "req-landing-owner",
      handlers: {},
    }),
    requestContextProvider: new DefaultRequestContextProvider({
      origin: "renderer",
    }),
    directory,
    invalidator: createHostQueryInvalidator(queryClient),
    schedulingPolicy: hostRpcSchedulingPolicy,
    authorityRegistry: null,
    requestCoordinator: null,
    selectedHostId: () => LOCAL_HOST_ID,
    servingDecision: () => NO_SERVING_PEER_DECISION,
    connectionRegistry: {
      directory: {
        findById: (hostId) => directory.findById(hostId),
        onDirectoryChanged: (listener) => directory.onChange(listener),
      },
      leases: null,
    },
  });
  runtime.start();

  const binding: HostRuntimeBinding<HostRpcRegistry> = {
    runtime,
    hostClient: runtime.hostClient,
    directory,
    auth,
    hostId: LOCAL_HOST_ID,
  };
  const harness = {
    auth,
    binding,
    directory,
    ownershipReads,
    queryClient,
    runnerHost,
    runtime,
  };
  harnesses.push(harness);
  return harness;
}

function LandingOwnerLine(props: { readonly hostId: string }) {
  useRefreshMovedHostOwnership(USER_ID);
  const local = props.hostId === LOCAL_HOST_ID;
  const ownership = useHostOwnership(local ? props.hostId : null, local);
  const pending = ownership.isPending && ownership.fetchStatus === "fetching";
  return (
    <LandingTeamChatLine
      hostId={props.hostId}
      pending={pending}
      owner={useLandingOwner(props.hostId)}
    />
  );
}

function renderLandingOwnerLine(harness: OwnerHarness, hostId: string) {
  return render(<LandingOwnerLine hostId={hostId} />, {
    wrapper: ({ children }: { readonly children: ReactNode }) => (
      <RunnerHostProvider runnerHost={harness.runnerHost}>
        <QueryClientProvider client={harness.queryClient}>
          <HostRuntimeContext.Provider value={harness.binding}>
            {children}
          </HostRuntimeContext.Provider>
        </QueryClientProvider>
      </RunnerHostProvider>
    ),
  });
}

async function waitForLocalOwnershipQuery(
  harness: OwnerHarness,
): Promise<void> {
  await waitFor(() => {
    expect(harness.ownershipReads).toContainEqual({
      hostId: LOCAL_HOST_ID,
      era: AUTH_ERA,
    });
    expect(
      harness.queryClient.getQueryState(
        authQueryKeys.hostOwnership(harness.auth, USER_ID, LOCAL_HOST_ID),
      )?.status,
    ).toBe("success");
  });
}

beforeEach(() => {
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: USER_ID, username: USER_ID },
    shareableTeams: [ACME, BETA],
  });
});

afterEach(() => {
  cleanup();
  for (const harness of harnesses.splice(0)) {
    harness.runtime.dispose();
    harness.directory.dispose();
    harness.auth.dispose();
    harness.queryClient.clear();
  }
  useAuthStore.setState({
    status: "signed-out",
    contextMetadata: null,
    shareableTeams: [],
  });
  vi.restoreAllMocks();
});

describe("landing team line uses the resolved host owner", () => {
  it("reads local ownership with no remote entry for the host", async () => {
    const harness = await createOwnerHarness({
      owner: { current: TEAM_OWNER },
      remoteEntries: [],
    });
    renderLandingOwnerLine(harness, LOCAL_HOST_ID);

    expect(harness.directory.findById(LOCAL_HOST_ID)?.kind).toBe("local");
    expect(
      await screen.findByText("Agents here are visible to everyone in acme"),
    ).toBeTruthy();
    await waitForLocalOwnershipQuery(harness);
  });

  it("does not show a team line for a local host owned by the signed-in user", async () => {
    const harness = await createOwnerHarness({
      owner: { current: USER_OWNER },
      remoteEntries: [],
    });
    renderLandingOwnerLine(harness, LOCAL_HOST_ID);

    await waitForLocalOwnershipQuery(harness);
    expect(screen.queryByTestId("landing-team-first-chat-line")).toBeNull();
  });

  it("keeps using trusted directory ownership for a remote team host", async () => {
    const harness = await createOwnerHarness({
      owner: { current: USER_OWNER },
      remoteEntries: [teamRemoteEntry()],
    });
    renderLandingOwnerLine(harness, REMOTE_HOST_ID);

    expect(
      await screen.findByText("Agents here are visible to everyone in acme"),
    ).toBeTruthy();
    expect(harness.ownershipReads).toEqual([]);
  });

  it("keeps the label but withholds a team answer queued just before placement until the new owner replies", async () => {
    const harness = await createOwnerHarness({
      owner: { current: TEAM_OWNER },
      remoteEntries: [],
    });
    renderLandingOwnerLine(harness, LOCAL_HOST_ID);
    const line = await screen.findByText(
      "Agents here are visible to everyone in acme",
    );
    const key = authQueryKeys.hostOwnership(
      harness.auth,
      USER_ID,
      LOCAL_HOST_ID,
    );
    const prior = Promise.withResolvers<HostOwnership>();
    const fresh = Promise.withResolvers<HostOwnershipResult>();
    const team = harness.queryClient.getQueryData<HostOwnership>(key);
    if (!team) throw new Error("Missing previous team");
    const finish = moveComputer(LOCAL_HOST_ID, USER_ID, "personal");
    const read = vi
      .spyOn(harness.auth, "readHostOwnership")
      .mockClear()
      .mockReturnValue(fresh.promise);
    const queryFn = vi
      .fn(async () => {
        const reply = await harness.auth.readHostOwnership(
          LOCAL_HOST_ID,
          AUTH_ERA,
        );
        if (reply.kind !== "ok") throw new Error("Expected owner");
        return reply.host;
      })
      .mockReturnValueOnce(prior.promise);
    const oldRead = harness.queryClient.fetchQuery({
      queryKey: key,
      queryFn,
      staleTime: 0,
    });
    await act(async () => {
      prior.resolve(team);
      // The retryer fulfilled, but Query.fetch has not yet published the answer.
      await prior.promise;
      finish();
      await oldRead;
    });
    await waitFor(() => expect(read).toHaveBeenCalled());
    expect(harness.queryClient.getQueryState(key)).toMatchObject({
      status: "pending",
      fetchStatus: "fetching",
      data: undefined,
    });
    expect(screen.getByTestId("landing-team-first-chat-line")).toBe(line);
    await act(async () => {
      fresh.resolve(ownerResult(LOCAL_HOST_ID, USER_OWNER));
      await fresh.promise;
    });
    await waitFor(() =>
      expect(screen.queryByTestId("landing-team-first-chat-line")).toBeNull(),
    );
    expect(harness.queryClient.getQueryData<HostOwnership>(key)?.owner).toEqual(
      USER_OWNER,
    );
  });

  it("keeps the team line until each window gets its own answer in both directions", async () => {
    const owner: MutableOwner = { current: USER_OWNER };
    const first = await createOwnerHarness({ owner, remoteEntries: [] });
    const second = {
      ...first,
      queryClient: new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      }),
    };
    const windows = [first, second].map((harness) => {
      const view = renderLandingOwnerLine(harness, LOCAL_HOST_ID);
      return {
        harness,
        view,
        line: () =>
          within(view.container).queryByTestId("landing-team-first-chat-line"),
      };
    });
    await Promise.all(
      windows.map(({ harness }) => waitForLocalOwnershipQuery(harness)),
    );
    const key = authQueryKeys.hostOwnership(first.auth, USER_ID, LOCAL_HOST_ID);
    const finish = moveComputer(LOCAL_HOST_ID, USER_ID, "team");
    // The pressing window already read the new owner during placement.
    owner.current = TEAM_OWNER;
    await first.queryClient.invalidateQueries({ queryKey: key });
    await waitFor(() =>
      expect(windows[0].line()?.textContent).toBe(
        "Agents here are visible to everyone in acme",
      ),
    );
    const team = windows[0].line();
    const refresh = async (done: () => void, answer: HostOwnerPrincipal) => {
      const replies = windows.map(() =>
        Promise.withResolvers<HostOwnershipResult>(),
      );
      const read = vi.spyOn(first.auth, "readHostOwnership");
      for (const reply of replies) read.mockReturnValueOnce(reply.promise);
      const previous = windows.map(({ line }) => line());
      done();
      for (const [index, { harness, view, line }] of windows.entries()) {
        expect(harness.queryClient.getQueryState(key)?.status).toBe("pending");
        view.rerender(<LandingOwnerLine hostId={LOCAL_HOST_ID} />);
        expect(line()).toBe(previous[index]);
      }
      await act(async () => {
        replies[0].resolve(ownerResult(LOCAL_HOST_ID, answer));
        await replies[0].promise;
      });
      await waitFor(() => {
        expect(first.queryClient.getQueryState(key)?.status).toBe("success");
        if (answer.kind === "team") expect(windows[0].line()).toBe(team);
        else expect(windows[0].line()).toBeNull();
      });
      expect(second.queryClient.getQueryState(key)?.status).toBe("pending");
      expect(windows[1].line()).toBe(previous[1]);
      await act(async () => {
        replies[1].resolve(ownerResult(LOCAL_HOST_ID, answer));
        await replies[1].promise;
      });
      await waitFor(() => {
        for (const { harness, line } of windows) {
          expect(harness.queryClient.getQueryState(key)?.status).toBe(
            "success",
          );
          if (answer.kind === "team")
            expect(line()?.textContent).toBe(
              "Agents here are visible to everyone in acme",
            );
          else expect(line()).toBeNull();
        }
      });
    };
    await refresh(finish, TEAM_OWNER);
    expect(windows[0].line()).toBe(team);
    await refresh(moveComputer(LOCAL_HOST_ID, USER_ID, "personal"), USER_OWNER);
    second.queryClient.clear();
  });

  it("updates and removes local ownership on ownership query refresh without changing the endpoint", async () => {
    const owner: MutableOwner = { current: TEAM_OWNER };
    const harness = await createOwnerHarness({ owner, remoteEntries: [] });
    renderLandingOwnerLine(harness, LOCAL_HOST_ID);
    const endpoint = harness.directory.findById(LOCAL_HOST_ID)?.websocketUrl;

    expect(
      await screen.findByText("Agents here are visible to everyone in acme"),
    ).toBeTruthy();
    await waitForLocalOwnershipQuery(harness);

    owner.current = OTHER_TEAM_OWNER;
    await harness.queryClient.invalidateQueries({
      queryKey: authQueryKeys.hostOwnership(
        harness.auth,
        USER_ID,
        LOCAL_HOST_ID,
      ),
    });
    expect(
      await screen.findByText("Agents here are visible to everyone in beta"),
    ).toBeTruthy();

    owner.current = USER_OWNER;
    await harness.queryClient.invalidateQueries({
      queryKey: authQueryKeys.hostOwnership(
        harness.auth,
        USER_ID,
        LOCAL_HOST_ID,
      ),
    });
    await waitFor(() =>
      expect(screen.queryByTestId("landing-team-first-chat-line")).toBeNull(),
    );
    expect(harness.directory.findById(LOCAL_HOST_ID)?.kind).toBe("local");
    expect(harness.directory.findById(LOCAL_HOST_ID)?.websocketUrl).toBe(
      endpoint,
    );
  });
});

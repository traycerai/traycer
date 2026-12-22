import { type ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
  QueryObserver,
} from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthEra } from "@traycer-clients/shared/auth/request-context-provider";
import { remoteEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import type { SandboxListFetchResult } from "@traycer-clients/shared/host-client/sandbox-control";
import type {
  RemoteHostDirectoryEntry,
  RemoteHostFetchOutcome,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { EnvironmentHostBinding } from "@traycer/protocol/host/environment/contracts";
import type {
  HostListItem,
  HostListResponse,
} from "@traycer/protocol/host/host-status";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { ProvidersDeepLink } from "../providers-deep-link";
import { carryViewedHostIntoSettingsScope } from "@/components/settings/host-scope/carry-viewed-host-into-settings";
import { HostScopeGate } from "@/components/settings/host-scope/host-scope-gate";
import { useHostScope } from "@/components/settings/host-scope/use-host-scope";
import { createFakeSandboxBinding } from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import {
  sandboxHostListItemFixture,
  sandboxSummaryFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { sandboxListQueryOptions } from "@/hooks/sandboxes/use-sandbox-list-query";
import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";
import { HostDirectoryService } from "@/lib/host";
import { HostRuntimeTestProvider } from "@/lib/host/__tests__/host-runtime-test-provider";
import { sandboxHostEntry } from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { PERSONAL_PICK } from "@/lib/settings-environment-pages";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useProvidersFocusStore } from "@/stores/settings/providers-focus-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";

const VIEWER = "owner-1";
const SANDBOX_HOST = "stopped-owner-sandbox";
const SANDBOX_NAME = "Owner Stopped Sandbox";
const REMEMBERED_PICK = {
  kind: "team",
  environmentId: "remembered-team",
} as const;

const SETTLED_MAC = "settled-mac";

const sources = vi.hoisted(() => ({
  auth: null as object | null,
  directory: null as HostDirectoryService | null,
  ownSettingsHostIds: [] as string[],
  implicitPersonalHostIds: [] as string[],
  failedBindingHostIds: [] as string[],
  retryFailedCalls: 0,
  onRetryFailedBindings: null as (() => void) | null,
  personalMembershipHostIds: [] as string[],
  membershipState: "ready" as "ready" | "loading" | "failed",
}));

vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return {
    ...actual,
    useHostBinding: () => {
      const live = actual.useHostBinding();
      if (live === null || sources.auth === null || sources.directory === null)
        return live;
      return {
        ...live,
        auth: sources.auth,
        directory: sources.directory,
      };
    },
  };
});

vi.mock("@/lib/host/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host/runtime")>();
  return {
    ...actual,
    useHostBinding: () => {
      const live = actual.useHostBinding();
      if (live === null || sources.auth === null || sources.directory === null)
        return live;
      return {
        ...live,
        auth: sources.auth,
        directory: sources.directory,
      };
    },
  };
});

vi.mock(
  "@/components/settings/environment/use-environment-status-model",
  () => ({
    useEnvironmentStatusModel: () => ({
      picker: { localRows: [], defaultPick: PERSONAL_PICK },
      statuses: new Map([
        [
          SANDBOX_HOST,
          environmentStatusFixture({
            principal: null,
            planes: { records: "local", room: "local", broker: "local" },
          }),
        ],
        [SETTLED_MAC, environmentStatusFixture({})],
      ]),
    }),
  }),
);

vi.mock("@/hooks/environment/use-host-environment-bindings-query", () => ({
  useHostEnvironmentBindings: (hostIds: readonly string[]) => ({
    byHostId: new Map<string, EnvironmentHostBinding>(
      sources.implicitPersonalHostIds
        .filter((hostId) => hostIds.includes(hostId))
        .map((hostId) => [
          hostId,
          {
            hostId,
            explicit: false,
            environment: {
              environmentId: "env-personal",
              ownerKind: "user",
              ownerId: VIEWER,
              roomId: "room-personal",
              label: "Personal",
            },
            enrolledByUserId: null,
            canUnbind: false,
          },
        ]),
    ),
    ownSettingsHostIds: sources.ownSettingsHostIds.filter((hostId) =>
      hostIds.includes(hostId),
    ),
    failedHostIds: sources.failedBindingHostIds.filter((hostId) =>
      hostIds.includes(hostId),
    ),
    retryFailed: () => {
      const hasFailed = sources.failedBindingHostIds.some((hostId) =>
        hostIds.includes(hostId),
      );
      if (!hasFailed) return;
      sources.retryFailedCalls += 1;
      sources.onRetryFailedBindings?.();
    },
  }),
}));

vi.mock(
  "@/components/settings/environment/use-hosts-running-configuration",
  () => {
    const membership = () => ({
      hosts: sources.personalMembershipHostIds.map((hostId) => ({
        hostId,
        name: `Member ${hostId}`,
      })),
      state: sources.membershipState,
      readFailed: sources.membershipState === "failed",
      thisComputerUnread: false,
      unreadListedHostId: null,
      isMemberAtDispatch: () => false,
      retry: () => undefined,
    });
    return {
      useHostsRunningConfiguration: membership,
      useHostsRunningConfigurationRead: (
        _target: unknown,
        enabled: boolean,
      ) => ({
        membership: membership(),
        listEntryHash: enabled ? "membership:personal" : null,
        refusalIdentity: enabled ? "membership:personal" : null,
        refusalCount: 0,
      }),
    };
  },
);

vi.mock("@/hooks/host/use-host-negotiated-method-version", () => ({
  useHostNegotiatedMethodVersions: () =>
    new Map([
      [SANDBOX_HOST, true],
      [SETTLED_MAC, true],
    ]),
}));

vi.mock("@/lib/host/session-connectivity", () => ({
  redialHostForRetry: () => undefined,
}));

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (reason: Error) => void;
}

function deferred<T>(): Deferred<T> {
  const { promise, resolve, reject } = Promise.withResolvers<T>();
  return { promise, resolve, reject };
}

function runner(): MockRunnerHost {
  return new MockRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: "https://auth.traycer.invalid",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: false,
    traycerCli: null,
    hostManagement: null,
  });
}

function ownerRegistryItem(ownerId: string): HostListItem {
  return {
    ...sandboxHostListItemFixture(SANDBOX_HOST, "awake", false),
    displayName: SANDBOX_NAME,
    owner: { kind: "user", id: ownerId },
  };
}

function directorySandboxEntry(withOwner: boolean): RemoteHostDirectoryEntry {
  const base = sandboxHostEntry(SANDBOX_HOST, null);
  return {
    ...base,
    label: SANDBOX_NAME,
    owner: withOwner ? { kind: "user", id: VIEWER } : null,
  };
}

function agentSummary(burst: boolean): SandboxSummary {
  return sandboxSummaryFixture({
    id: "sbx-stopped-owner",
    hostId: SANDBOX_HOST,
    displayName: SANDBOX_NAME,
    kind: "agent",
    burst,
    state: "awake",
  });
}

const startedDirectories: HostDirectoryService[] = [];

async function buildWorld(input: {
  readonly directoryEntries: readonly RemoteHostDirectoryEntry[];
  readonly fetchRegistry: () => Promise<HostListResponse | null>;
  readonly listSandboxes: () => Promise<SandboxListFetchResult>;
}) {
  const directory = new HostDirectoryService({
    runnerHost: runner(),
    remoteFetcher: (): Promise<RemoteHostFetchOutcome> =>
      Promise.resolve({ kind: "hosts", entries: input.directoryEntries }),
    onRegistryPollTick: null,
    authContextId: () => VIEWER,
    credentialGeneration: () => 1,
    localHostIdSeeder: () => Promise.resolve(null),
  });
  startedDirectories.push(directory);
  await directory.start();

  const fake = createFakeSandboxBinding();
  fake.auth.listSandboxes.mockImplementation(input.listSandboxes);
  const auth = {
    ...fake.auth,
    currentAuthEra: (): AuthEra => ({
      identity: VIEWER,
      credentialGeneration: 1,
    }),
    fetchRegisteredHosts: input.fetchRegistry,
  };
  sources.auth = auth;
  sources.directory = directory;
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        refetchOnMount: false,
        staleTime: Infinity,
        gcTime: Infinity,
      },
    },
  });
  return { queryClient, auth, directory };
}

function DeepLinkPage(props: { readonly queryClient: QueryClient }): ReactNode {
  return (
    <HostRuntimeTestProvider>
      <QueryClientProvider client={props.queryClient}>
        <RunnerHostContext value={runner()}>
          <ProvidersDeepLink shownHostId={null}>
            <div>Remembered page</div>
          </ProvidersDeepLink>
        </RunnerHostContext>
      </QueryClientProvider>
    </HostRuntimeTestProvider>
  );
}

function HostsScopeGateSurface(): ReactNode {
  const scope = useHostScope();
  return (
    <HostScopeGate scope={scope} skeleton={null}>
      <div>Host scope panel</div>
    </HostScopeGate>
  );
}

function HostsScopePage(props: {
  readonly queryClient: QueryClient;
}): ReactNode {
  return (
    <HostRuntimeTestProvider>
      <QueryClientProvider client={props.queryClient}>
        <RunnerHostContext value={runner()}>
          <HostsScopeGateSurface />
        </RunnerHostContext>
      </QueryClientProvider>
    </HostRuntimeTestProvider>
  );
}

function armSandboxDeepLink(): void {
  useProvidersFocusStore.getState().setProfileFocus({
    harnessId: "codex",
    hostId: SANDBOX_HOST,
    profileId: "work",
    startSignIn: true,
  });
}

async function precacheRegistryRefetchFailure(world: {
  readonly queryClient: QueryClient;
  readonly auth: {
    readonly fetchRegisteredHosts: () => Promise<HostListResponse | null>;
  };
}): Promise<void> {
  const queryKey = ["auth", "registered-hosts", world.auth, VIEWER] as const;
  world.queryClient.setQueryData<HostListResponse>(queryKey, { hosts: [] });
  await world.queryClient
    .fetchQuery({
      queryKey,
      queryFn: () => world.auth.fetchRegisteredHosts(),
      retry: false,
      staleTime: 0,
    })
    .catch(() => undefined);
}

async function precacheEmptySandboxList(world: {
  readonly queryClient: QueryClient;
  readonly auth: {
    readonly listSandboxes: () => Promise<SandboxListFetchResult>;
  };
}): Promise<void> {
  await world.queryClient.fetchQuery(
    sandboxListQueryOptions(world.auth, VIEWER, true),
  );
}

beforeEach(() => {
  onlineManager.setOnline(true);
  sources.auth = null;
  sources.directory = null;
  sources.ownSettingsHostIds = [];
  sources.implicitPersonalHostIds = [];
  sources.failedBindingHostIds = [];
  sources.retryFailedCalls = 0;
  sources.onRetryFailedBindings = null;
  sources.personalMembershipHostIds = [];
  sources.membershipState = "ready";
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: VIEWER, username: "owner" },
  });
  useProvidersFocusStore.setState(useProvidersFocusStore.getInitialState());
  useSettingsHostScopeStore.getState().reset();
  useSettingsEnvironmentPickStore.setState({
    pick: REMEMBERED_PICK,
    defaultPick: PERSONAL_PICK,
  });
});

afterEach(() => {
  onlineManager.setOnline(true);
  cleanup();
  for (const directory of startedDirectories.splice(0)) {
    directory.dispose();
  }
  useSettingsHostScopeStore.getState().reset();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

describe("ProvidersDeepLink with missing sandbox summary and failed host lists", () => {
  it("waits while a pre-cached first sandbox-list error retries with isError still set after a pending binding, and ends wait when the retry fails again", async () => {
    let sandboxCalls = 0;
    let retryGate: Deferred<SandboxListFetchResult> | null = null;
    const world = await buildWorld({
      directoryEntries: [directorySandboxEntry(true)],
      fetchRegistry: () =>
        Promise.resolve({ hosts: [ownerRegistryItem(VIEWER)] }),
      listSandboxes: () => {
        sandboxCalls += 1;
        if (sandboxCalls === 1) {
          return Promise.reject(new Error("first sandbox list failed"));
        }
        const held = deferred<SandboxListFetchResult>();
        retryGate = held;
        return held.promise;
      },
    });

    await world.queryClient
      .fetchQuery(sandboxListQueryOptions(world.auth, VIEWER, true))
      .catch(() => undefined);
    expect(sandboxCalls).toBe(1);

    // Mount ProvidersDeepLink while binding is still pending; TanStack keeps status="error"
    // on the sandbox-list query while the retry is in flight.
    armSandboxDeepLink();
    const view = render(<DeepLinkPage queryClient={world.queryClient} />);

    await waitFor(() => expect(sandboxCalls).toBe(2));
    expect(screen.getByTestId("providers-deep-link-pending")).toBeTruthy();

    // Pending binding resolves to ownSettings while the errored query retry is still in flight.
    sources.ownSettingsHostIds = [SANDBOX_HOST];
    view.rerender(<DeepLinkPage queryClient={world.queryClient} />);
    expect(screen.queryByText("Remembered page")).toBeNull();
    expect(useSettingsHostScopeStore.getState().pendingHostId).toBe(
      SANDBOX_HOST,
    );

    await act(async () => {
      retryGate?.reject(new Error("sandbox list failed again"));
      await retryGate?.promise.catch(() => undefined);
    });

    expect(await screen.findByText("Remembered page")).toBeTruthy();
    expect(sandboxCalls).toBe(2);
    expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull();
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
      REMEMBERED_PICK,
    );
    expect(useSettingsHostScopeStore.getState().hostByEnvironment).toEqual({});
  });

  it("retries a pre-cached failed registry with a directory sandbox lacking owner and summary on ownSettings and settles the verified owner onto Personal", async () => {
    let registryCalls = 0;
    let sandboxCalls = 0;
    let registryRetry: Deferred<HostListResponse | null> | null = null;
    let sandboxRetry: Deferred<SandboxListFetchResult> | null = null;
    const world = await buildWorld({
      directoryEntries: [directorySandboxEntry(false)],
      fetchRegistry: () => {
        registryCalls += 1;
        if (registryCalls === 1) {
          return Promise.reject(new Error("cached registry error"));
        }
        const held = deferred<HostListResponse | null>();
        registryRetry = held;
        return held.promise;
      },
      listSandboxes: () => {
        sandboxCalls += 1;
        if (sandboxCalls === 1) {
          return Promise.resolve({ kind: "ok", response: { sandboxes: [] } });
        }
        const held = deferred<SandboxListFetchResult>();
        sandboxRetry = held;
        return held.promise;
      },
    });

    await precacheRegistryRefetchFailure(world);
    await precacheEmptySandboxList(world);
    expect(registryCalls).toBe(1);
    expect(sandboxCalls).toBe(1);

    // Mount with pending binding first: idle pre-cached error does not refetch until entering the blocker.
    armSandboxDeepLink();
    const view = render(<DeepLinkPage queryClient={world.queryClient} />);
    await waitFor(() => {
      expect(screen.getByTestId("providers-deep-link-pending")).toBeTruthy();
    });
    expect(registryCalls).toBe(1);
    expect(sandboxCalls).toBe(1);

    sources.ownSettingsHostIds = [SANDBOX_HOST];
    view.rerender(<DeepLinkPage queryClient={world.queryClient} />);

    // Entering the missing-summary blocker invokes options.retryLists() once and waits while isError stays set.
    await waitFor(() => {
      expect(registryCalls).toBe(2);
      expect(sandboxCalls).toBe(2);
    });
    expect(screen.queryByText("Remembered page")).toBeNull();

    await act(async () => {
      registryRetry?.resolve({ hosts: [ownerRegistryItem(VIEWER)] });
      sandboxRetry?.resolve({
        kind: "ok",
        response: { sandboxes: [agentSummary(false)] },
      });
      await Promise.all([registryRetry?.promise, sandboxRetry?.promise]);
    });

    expect(await screen.findByText("Remembered page")).toBeTruthy();
    expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull();
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
      PERSONAL_PICK,
    );
    expect(useSettingsHostScopeStore.getState().hostByEnvironment).toEqual({
      personal: { hostId: SANDBOX_HOST, name: SANDBOX_NAME },
    });
  });

  it.each([
    ["verified owner", VIEWER, false, true],
    ["foreign owner", "someone-else", false, false],
    ["burst sandbox", VIEWER, true, false],
  ] as const)(
    "handles unlisted implicit Personal with pre-cached failed registry and missing summary after pending binding + membership (%s)",
    async (_label, resolvedOwnerId, burst, shouldPlace) => {
      let registryCalls = 0;
      let sandboxCalls = 0;
      let registryRetry: Deferred<HostListResponse | null> | null = null;
      let sandboxRetry: Deferred<SandboxListFetchResult> | null = null;
      const world = await buildWorld({
        directoryEntries: [directorySandboxEntry(false)],
        fetchRegistry: () => {
          registryCalls += 1;
          if (registryCalls === 1) {
            return Promise.reject(new Error("registry unavailable"));
          }
          const held = deferred<HostListResponse | null>();
          registryRetry = held;
          return held.promise;
        },
        listSandboxes: () => {
          sandboxCalls += 1;
          if (sandboxCalls === 1) {
            return Promise.resolve({ kind: "ok", response: { sandboxes: [] } });
          }
          const held = deferred<SandboxListFetchResult>();
          sandboxRetry = held;
          return held.promise;
        },
      });

      await precacheRegistryRefetchFailure(world);
      await precacheEmptySandboxList(world);
      expect(registryCalls).toBe(1);
      expect(sandboxCalls).toBe(1);

      // Start with binding pending and membership loading, then transition step-by-step.
      sources.membershipState = "loading";
      armSandboxDeepLink();
      const view = render(<DeepLinkPage queryClient={world.queryClient} />);
      await waitFor(() => {
        expect(screen.getByTestId("providers-deep-link-pending")).toBeTruthy();
      });
      expect(registryCalls).toBe(1);
      expect(sandboxCalls).toBe(1);

      sources.implicitPersonalHostIds = [SANDBOX_HOST];
      view.rerender(<DeepLinkPage queryClient={world.queryClient} />);
      expect(registryCalls).toBe(1);
      expect(sandboxCalls).toBe(1);

      // Membership resolves without listing the stopped sandbox -> enters summary blocker & retries lists.
      sources.membershipState = "ready";
      view.rerender(<DeepLinkPage queryClient={world.queryClient} />);

      await waitFor(() => {
        expect(registryCalls).toBe(2);
        expect(sandboxCalls).toBe(2);
      });
      expect(screen.queryByText("Remembered page")).toBeNull();

      await act(async () => {
        registryRetry?.resolve({ hosts: [ownerRegistryItem(resolvedOwnerId)] });
        sandboxRetry?.resolve({
          kind: "ok",
          response: { sandboxes: [agentSummary(burst)] },
        });
        await Promise.all([registryRetry?.promise, sandboxRetry?.promise]);
      });

      expect(await screen.findByText("Remembered page")).toBeTruthy();
      expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull();
      if (shouldPlace) {
        expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
          PERSONAL_PICK,
        );
        expect(useSettingsHostScopeStore.getState().hostByEnvironment).toEqual({
          personal: { hostId: SANDBOX_HOST, name: SANDBOX_NAME },
        });
      } else {
        expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
          REMEMBERED_PICK,
        );
        expect(useSettingsHostScopeStore.getState().hostByEnvironment).toEqual(
          {},
        );
      }
    },
  );

  it.each(["direct", "afterPendingBinding"] as const)(
    "ends wait immediately without an extra retry on a fresh sandbox-list failure (%s)",
    async (mode) => {
      let sandboxCalls = 0;
      const firstRead = deferred<SandboxListFetchResult>();
      const world = await buildWorld({
        directoryEntries: [directorySandboxEntry(true)],
        fetchRegistry: () =>
          Promise.resolve({ hosts: [ownerRegistryItem(VIEWER)] }),
        listSandboxes: () => {
          sandboxCalls += 1;
          return firstRead.promise;
        },
      });

      if (mode === "direct") {
        sources.ownSettingsHostIds = [SANDBOX_HOST];
      }
      armSandboxDeepLink();
      const view = render(<DeepLinkPage queryClient={world.queryClient} />);

      await waitFor(() => expect(sandboxCalls).toBe(1));
      expect(screen.queryByText("Remembered page")).toBeNull();

      await act(async () => {
        firstRead.reject(new Error("fresh sandbox list failure"));
        await firstRead.promise.catch(() => undefined);
      });

      if (mode === "afterPendingBinding") {
        sources.ownSettingsHostIds = [SANDBOX_HOST];
        view.rerender(<DeepLinkPage queryClient={world.queryClient} />);
      }

      expect(await screen.findByText("Remembered page")).toBeTruthy();
      expect(sandboxCalls).toBe(1);
      expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull();
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
        REMEMBERED_PICK,
      );
    },
  );

  it("dispatches one request per required list per Try again press on HostsPage without refetching healthy unneeded lists or cancelling in-flight refetches", async () => {
    let registryCalls = 0;
    let sandboxCalls = 0;
    let registryRetry: Deferred<HostListResponse | null> | null = null;
    let sandboxRetry: Deferred<SandboxListFetchResult> | null = null;
    const entries = [directorySandboxEntry(false)];
    const world = await buildWorld({
      directoryEntries: entries,
      fetchRegistry: () => {
        registryCalls += 1;
        if (registryCalls === 1) {
          return Promise.reject(new Error("cached registry error"));
        }
        const held = deferred<HostListResponse | null>();
        registryRetry = held;
        return held.promise;
      },
      listSandboxes: () => {
        sandboxCalls += 1;
        if (sandboxCalls === 1) {
          return Promise.resolve({ kind: "ok", response: { sandboxes: [] } });
        }
        const held = deferred<SandboxListFetchResult>();
        sandboxRetry = held;
        return held.promise;
      },
    });

    await precacheRegistryRefetchFailure(world);
    await precacheEmptySandboxList(world);
    sources.ownSettingsHostIds = [SANDBOX_HOST];

    render(<HostsScopePage queryClient={world.queryClient} />);
    act(() => carryViewedHostIntoSettingsScope(SANDBOX_HOST));

    expect(await screen.findByText("Couldn't load your hosts")).toBeTruthy();
    await waitFor(() => {
      const cachedDirectory = world.queryClient
        .getQueryCache()
        .getAll()
        .some(
          (query) =>
            Array.isArray(query.state.data) && query.state.data.length === 1,
        );
      expect(cachedDirectory).toBe(true);
    });
    expect(registryCalls).toBe(1);
    expect(sandboxCalls).toBe(1);

    let directoryRetryCalls = 0;
    vi.spyOn(world.directory, "list").mockImplementation(() => {
      directoryRetryCalls += 1;
      return Promise.resolve(entries);
    });

    fireEvent.click(screen.getByTestId("host-scope-retry-lists"));

    await waitFor(() => {
      expect(registryCalls).toBe(2);
      expect(sandboxCalls).toBe(2);
    });
    expect(directoryRetryCalls).toBe(0);

    await act(async () => {
      registryRetry?.resolve({ hosts: [ownerRegistryItem(VIEWER)] });
      sandboxRetry?.resolve({
        kind: "ok",
        response: { sandboxes: [agentSummary(false)] },
      });
      await Promise.all([registryRetry?.promise, sandboxRetry?.promise]);
    });

    await waitFor(() => {
      expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull();
    });
    expect(directoryRetryCalls).toBe(0);
    expect(registryCalls).toBe(2);
    expect(sandboxCalls).toBe(2);
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
      PERSONAL_PICK,
    );
    expect(useSettingsHostScopeStore.getState().hostByEnvironment).toEqual({
      personal: { hostId: SANDBOX_HOST, name: SANDBOX_NAME },
    });
  });

  it.each(["ownSettings", "implicitPersonal"] as const)(
    "holds through staggered recovery when registry returns owner before an in-flight refetch of a cached empty sandbox list (%s)",
    async (mode) => {
      let registryCalls = 0;
      let sandboxCalls = 0;
      let registryRetry: Deferred<HostListResponse | null> | null = null;
      let sandboxRetry: Deferred<SandboxListFetchResult> | null = null;
      const world = await buildWorld({
        directoryEntries: [directorySandboxEntry(false)],
        fetchRegistry: () => {
          registryCalls += 1;
          if (registryCalls === 1) {
            return Promise.reject(new Error("cached registry failure"));
          }
          const held = deferred<HostListResponse | null>();
          registryRetry = held;
          return held.promise;
        },
        listSandboxes: () => {
          sandboxCalls += 1;
          if (sandboxCalls === 1) {
            return Promise.resolve({ kind: "ok", response: { sandboxes: [] } });
          }
          const held = deferred<SandboxListFetchResult>();
          sandboxRetry = held;
          return held.promise;
        },
      });

      await precacheRegistryRefetchFailure(world);
      await precacheEmptySandboxList(world);
      if (mode === "ownSettings") {
        sources.ownSettingsHostIds = [SANDBOX_HOST];
      } else {
        sources.implicitPersonalHostIds = [SANDBOX_HOST];
      }

      armSandboxDeepLink();
      render(<DeepLinkPage queryClient={world.queryClient} />);

      await waitFor(() => {
        expect(registryCalls).toBe(2);
        expect(sandboxCalls).toBe(2);
      });

      // Event 1: registry resolves owner first while cached-empty sandbox list refetch is still in flight.
      const registryKey = [
        "auth",
        "registered-hosts",
        world.auth,
        VIEWER,
      ] as const;
      await act(async () => {
        registryRetry?.resolve({ hosts: [ownerRegistryItem(VIEWER)] });
        await registryRetry?.promise;
      });
      await waitFor(() => {
        expect(world.queryClient.getQueryState(registryKey)?.status).toBe(
          "success",
        );
      });

      expect(useSettingsHostScopeStore.getState().pendingHostId).toBe(
        SANDBOX_HOST,
      );
      expect(screen.queryByText("Remembered page")).toBeNull();

      // Event 2: in-flight sandbox list arrives with the personal agent summary.
      await act(async () => {
        sandboxRetry?.resolve({
          kind: "ok",
          response: { sandboxes: [agentSummary(false)] },
        });
        await sandboxRetry?.promise;
      });

      expect(await screen.findByText("Remembered page")).toBeTruthy();
      expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull();
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
        PERSONAL_PICK,
      );
      expect(useSettingsHostScopeStore.getState().hostByEnvironment).toEqual({
        personal: { hostId: SANDBOX_HOST, name: SANDBOX_NAME },
      });
    },
  );

  it("does not delay a settled unrelated computer target while registry and sandbox list refetches are in flight", async () => {
    let registryCalls = 0;
    let sandboxCalls = 0;
    const heldRegistry = deferred<HostListResponse | null>();
    const heldSandbox = deferred<SandboxListFetchResult>();
    const settledMacEntry = {
      ...remoteEntry(SETTLED_MAC, null),
      label: "Settled Mac",
    };
    const world = await buildWorld({
      directoryEntries: [settledMacEntry],
      fetchRegistry: () => {
        registryCalls += 1;
        return registryCalls === 1
          ? Promise.resolve({ hosts: [] })
          : heldRegistry.promise;
      },
      listSandboxes: () => {
        sandboxCalls += 1;
        return sandboxCalls === 1
          ? Promise.resolve({ kind: "ok", response: { sandboxes: [] } })
          : heldSandbox.promise;
      },
    });

    const registryKey = [
      "auth",
      "registered-hosts",
      world.auth,
      VIEWER,
    ] as const;
    await world.queryClient.fetchQuery({
      queryKey: registryKey,
      queryFn: () => world.auth.fetchRegisteredHosts(),
    });
    await precacheEmptySandboxList(world);

    void world.queryClient.fetchQuery({
      queryKey: registryKey,
      queryFn: () => world.auth.fetchRegisteredHosts(),
      staleTime: 0,
    });
    void world.queryClient.fetchQuery({
      ...sandboxListQueryOptions(world.auth, VIEWER, true),
      staleTime: 0,
    });
    await waitFor(() => {
      expect(world.queryClient.getQueryState(registryKey)?.fetchStatus).toBe(
        "fetching",
      );
    });

    sources.implicitPersonalHostIds = [SETTLED_MAC];
    sources.personalMembershipHostIds = [SETTLED_MAC];
    useProvidersFocusStore.getState().setProfileFocus({
      harnessId: "codex",
      hostId: SETTLED_MAC,
      profileId: "work",
      startSignIn: true,
    });

    render(<DeepLinkPage queryClient={world.queryClient} />);

    expect(await screen.findByText("Remembered page")).toBeTruthy();
    expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull();
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
      PERSONAL_PICK,
    );
    expect(useSettingsHostScopeStore.getState().hostByEnvironment).toEqual({
      personal: { hostId: SETTLED_MAC, name: `Member ${SETTLED_MAC}` },
    });

    await act(async () => {
      heldRegistry.resolve({ hosts: [] });
      heldSandbox.resolve({ kind: "ok", response: { sandboxes: [] } });
      await Promise.all([heldRegistry.promise, heldSandbox.promise]);
    });
  });

  it("ignores errored, fetching, and paused queries from an unrelated directory or prior AuthService, and does not hold on a paused active query", async () => {
    let sandboxCalls = 0;
    let retryGate: Deferred<SandboxListFetchResult> | null = null;
    const world = await buildWorld({
      directoryEntries: [directorySandboxEntry(true)],
      fetchRegistry: () =>
        Promise.resolve({ hosts: [ownerRegistryItem(VIEWER)] }),
      listSandboxes: () => {
        sandboxCalls += 1;
        if (sandboxCalls === 1) {
          return Promise.reject(new Error("active sandbox list failed"));
        }
        const held = deferred<SandboxListFetchResult>();
        retryGate = held;
        return held.promise;
      },
    });

    await world.queryClient
      .fetchQuery(sandboxListQueryOptions(world.auth, VIEWER, true))
      .catch(() => undefined);

    const priorAuth = { tag: "prior-auth-instance" };
    const unrelatedKeys = [
      ["host-picker", "host-directory:unrelated"],
      ["auth", "registered-hosts", priorAuth, VIEWER],
      ["auth", "registered-hosts", "sandboxes", priorAuth, VIEWER],
    ] as const;
    for (const key of unrelatedKeys) {
      await world.queryClient
        .fetchQuery({
          queryKey: key,
          queryFn: () => Promise.reject(new Error("unrelated failure")),
          retry: false,
        })
        .catch(() => undefined);
    }
    // Leave two unrelated queries actively fetching and one paused while the active observer settles.
    void world.queryClient.fetchQuery({
      queryKey: unrelatedKeys[0],
      queryFn: () => new Promise(() => undefined),
      retry: false,
      staleTime: 0,
    });
    void world.queryClient.fetchQuery({
      queryKey: unrelatedKeys[1],
      queryFn: () => new Promise(() => undefined),
      retry: false,
      staleTime: 0,
    });
    onlineManager.setOnline(false);
    void world.queryClient
      .fetchQuery({
        queryKey: unrelatedKeys[2],
        queryFn: () => Promise.resolve(null),
        retry: false,
        staleTime: 0,
      })
      .catch(() => undefined);
    onlineManager.setOnline(true);

    sources.ownSettingsHostIds = [SANDBOX_HOST];
    armSandboxDeepLink();
    render(<DeepLinkPage queryClient={world.queryClient} />);

    await waitFor(() => expect(sandboxCalls).toBe(2));

    await act(async () => {
      retryGate?.reject(new Error("active sandbox list failed again"));
      await retryGate?.promise.catch(() => undefined);
    });

    expect(await screen.findByText("Remembered page")).toBeTruthy();
    expect(sandboxCalls).toBe(2);
    expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull();
    cleanup();

    // Also verify a paused active list query is not treated as actively fetching on HostsPage.
    const pausedWorld = await buildWorld({
      directoryEntries: [directorySandboxEntry(false)],
      fetchRegistry: () => Promise.reject(new Error("registry failed")),
      listSandboxes: () =>
        Promise.resolve({ kind: "ok", response: { sandboxes: [] } }),
    });
    await precacheRegistryRefetchFailure(pausedWorld);
    await precacheEmptySandboxList(pausedWorld);
    const activeRegistryKey = [
      "auth",
      "registered-hosts",
      pausedWorld.auth,
      VIEWER,
    ] as const;
    try {
      sources.ownSettingsHostIds = [SANDBOX_HOST];
      render(<HostsScopePage queryClient={pausedWorld.queryClient} />);
      act(() => carryViewedHostIntoSettingsScope(SANDBOX_HOST));
      expect(await screen.findByText("Couldn't load your hosts")).toBeTruthy();

      onlineManager.setOnline(false);
      act(() => {
        void pausedWorld.queryClient
          .fetchQuery({
            queryKey: activeRegistryKey,
            queryFn: () => pausedWorld.auth.fetchRegisteredHosts(),
            retry: false,
            staleTime: 0,
          })
          .catch(() => undefined);
      });
      expect(
        pausedWorld.queryClient.getQueryState(activeRegistryKey)?.fetchStatus,
      ).toBe("paused");
      expect(screen.getByText("Couldn't load your hosts")).toBeTruthy();
      expect(screen.queryByText("Finding your hosts…")).toBeNull();
    } finally {
      onlineManager.setOnline(true);
    }
  });

  it.each(["targetAppears", "freshRefusal", "settledAbsence"] as const)(
    "handles a named target missing from directory when primary lists fail (%s)",
    async (scenario) => {
      let registryCalls = 0;
      let registryGate: Deferred<HostListResponse | null> | null = null;
      const world = await buildWorld({
        directoryEntries: [],
        fetchRegistry: () => {
          registryCalls += 1;
          if (scenario !== "freshRefusal" && registryCalls === 1) {
            return Promise.reject(new Error("primary list error"));
          }
          const held = deferred<HostListResponse | null>();
          registryGate = held;
          return held.promise;
        },
        listSandboxes: () =>
          Promise.resolve({
            kind: "ok",
            response: {
              sandboxes:
                scenario === "targetAppears" ? [agentSummary(false)] : [],
            },
          }),
      });

      if (scenario !== "freshRefusal") {
        await precacheRegistryRefetchFailure(world);
        await precacheEmptySandboxList(world);
        expect(registryCalls).toBe(1);
      }
      sources.implicitPersonalHostIds = [SANDBOX_HOST];
      armSandboxDeepLink();
      render(<DeepLinkPage queryClient={world.queryClient} />);

      const expectedCalls = scenario === "freshRefusal" ? 1 : 2;
      await waitFor(() => expect(registryCalls).toBe(expectedCalls));
      expect(screen.queryByText("Remembered page")).toBeNull();

      await act(async () => {
        if (scenario === "freshRefusal") {
          registryGate?.reject(new Error("fresh primary list refusal"));
          await registryGate?.promise.catch(() => undefined);
        } else if (scenario === "targetAppears") {
          registryGate?.resolve({ hosts: [ownerRegistryItem(VIEWER)] });
          await registryGate?.promise;
        } else {
          registryGate?.resolve({ hosts: [] });
          await registryGate?.promise;
        }
      });

      expect(await screen.findByText("Remembered page")).toBeTruthy();
      expect(registryCalls).toBe(expectedCalls);
      expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull();
      if (scenario === "targetAppears") {
        expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
          PERSONAL_PICK,
        );
        expect(useSettingsHostScopeStore.getState().hostByEnvironment).toEqual({
          personal: { hostId: SANDBOX_HOST, name: SANDBOX_NAME },
        });
      } else {
        expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
          REMEMBERED_PICK,
        );
        expect(useSettingsHostScopeStore.getState().hostByEnvironment).toEqual(
          {},
        );
      }
    },
  );

  it.each(["recovers", "refusedAgain"] as const)(
    "gives a cached binding refusal with null identity its own single retry after list recovery (%s)",
    async (outcome) => {
      let registryCalls = 0;
      let sandboxCalls = 0;
      let registryRetry: Deferred<HostListResponse | null> | null = null;
      let sandboxRetry: Deferred<SandboxListFetchResult> | null = null;
      const world = await buildWorld({
        directoryEntries: [],
        fetchRegistry: () => {
          registryCalls += 1;
          if (registryCalls === 1) {
            return Promise.reject(new Error("cached registry error"));
          }
          const held = deferred<HostListResponse | null>();
          registryRetry = held;
          return held.promise;
        },
        listSandboxes: () => {
          sandboxCalls += 1;
          if (sandboxCalls === 1) {
            return Promise.resolve({ kind: "ok", response: { sandboxes: [] } });
          }
          const held = deferred<SandboxListFetchResult>();
          sandboxRetry = held;
          return held.promise;
        },
      });

      await precacheRegistryRefetchFailure(world);
      await precacheEmptySandboxList(world);
      sources.failedBindingHostIds = [SANDBOX_HOST];

      let finishBindingRetry: (() => void) | null = null;
      sources.onRetryFailedBindings = () => {
        sources.failedBindingHostIds = [];
        finishBindingRetry = () => {
          if (outcome === "recovers") {
            sources.implicitPersonalHostIds = [SANDBOX_HOST];
          } else {
            sources.failedBindingHostIds = [SANDBOX_HOST];
          }
        };
      };

      armSandboxDeepLink();
      const view = render(<DeepLinkPage queryClient={world.queryClient} />);

      await waitFor(() => {
        expect(registryCalls).toBe(2);
        expect(sandboxCalls).toBe(2);
      });
      expect(sources.retryFailedCalls).toBe(0);

      await act(async () => {
        registryRetry?.resolve({ hosts: [ownerRegistryItem(VIEWER)] });
        sandboxRetry?.resolve({
          kind: "ok",
          response: { sandboxes: [agentSummary(false)] },
        });
        await Promise.all([registryRetry?.promise, sandboxRetry?.promise]);
      });

      await waitFor(() => expect(sources.retryFailedCalls).toBe(1));
      view.rerender(<DeepLinkPage queryClient={world.queryClient} />);
      expect(screen.queryByText("Remembered page")).toBeNull();

      act(() => {
        finishBindingRetry?.();
      });
      view.rerender(<DeepLinkPage queryClient={world.queryClient} />);

      expect(await screen.findByText("Remembered page")).toBeTruthy();
      expect(registryCalls).toBe(2);
      expect(sources.retryFailedCalls).toBe(1);
      expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull();
      if (outcome === "recovers") {
        expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
          PERSONAL_PICK,
        );
        expect(useSettingsHostScopeStore.getState().hostByEnvironment).toEqual({
          personal: { hostId: SANDBOX_HOST, name: SANDBOX_NAME },
        });
      } else {
        expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
          REMEMBERED_PICK,
        );
        expect(useSettingsHostScopeStore.getState().hostByEnvironment).toEqual(
          {},
        );
      }
    },
  );

  it("does not treat a healthy cached list refresh after a historic error as retrying when abandoning a settled absent target", async () => {
    let registryCalls = 0;
    const heldBackgroundRefresh = deferred<HostListResponse | null>();
    const world = await buildWorld({
      directoryEntries: [],
      fetchRegistry: () => {
        registryCalls += 1;
        if (registryCalls === 1) {
          return Promise.reject(new Error("historic transient registry error"));
        }
        if (registryCalls === 2) {
          return Promise.resolve({ hosts: [] });
        }
        return heldBackgroundRefresh.promise;
      },
      listSandboxes: () =>
        Promise.resolve({ kind: "ok", response: { sandboxes: [] } }),
    });

    const registryKey = [
      "auth",
      "registered-hosts",
      world.auth,
      VIEWER,
    ] as const;
    await world.queryClient
      .fetchQuery({
        queryKey: registryKey,
        queryFn: () => world.auth.fetchRegisteredHosts(),
        retry: false,
      })
      .catch(() => undefined);
    await world.queryClient.fetchQuery({
      queryKey: registryKey,
      queryFn: () => world.auth.fetchRegisteredHosts(),
      retry: false,
      staleTime: 0,
    });
    await precacheEmptySandboxList(world);
    expect(world.queryClient.getQueryState(registryKey)).toMatchObject({
      status: "success",
      errorUpdateCount: 1,
    });

    void world.queryClient.fetchQuery({
      queryKey: registryKey,
      queryFn: () => world.auth.fetchRegisteredHosts(),
      retry: false,
      staleTime: 0,
    });
    await waitFor(() => {
      expect(world.queryClient.getQueryState(registryKey)?.fetchStatus).toBe(
        "fetching",
      );
    });

    sources.implicitPersonalHostIds = [SANDBOX_HOST];
    armSandboxDeepLink();
    render(<DeepLinkPage queryClient={world.queryClient} />);

    expect(await screen.findByText("Remembered page")).toBeTruthy();
    expect(registryCalls).toBe(3);
    expect(world.queryClient.getQueryState(registryKey)?.fetchStatus).toBe(
      "fetching",
    );
    expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull();
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
      REMEMBERED_PICK,
    );

    await act(async () => {
      heldBackgroundRefresh.resolve({ hosts: [] });
      await heldBackgroundRefresh.promise;
    });
  });

  it.each(["freshFailure", "precachedRecovering"] as const)(
    "handles required sandbox-list failure on ProvidersDeepLink while registry first read stays held and directory supplies owner (%s)",
    async (schedule) => {
      let registryCalls = 0;
      let sandboxCalls = 0;
      let registryAborted = false;
      const heldRegistry = deferred<HostListResponse | null>();
      let sandboxGate: Deferred<SandboxListFetchResult> | null = null;
      const world = await buildWorld({
        directoryEntries: [directorySandboxEntry(true)],
        fetchRegistry: () => {
          registryCalls += 1;
          return heldRegistry.promise;
        },
        listSandboxes: () => {
          sandboxCalls += 1;
          if (schedule === "precachedRecovering" && sandboxCalls === 1) {
            return Promise.reject(new Error("precached sandbox list error"));
          }
          const held = deferred<SandboxListFetchResult>();
          sandboxGate = held;
          return held.promise;
        },
      });

      const registryKey = [
        "auth",
        "registered-hosts",
        world.auth,
        VIEWER,
      ] as const;
      const registryObserver = new QueryObserver(world.queryClient, {
        queryKey: registryKey,
        enabled: false,
      });
      const unsubscribeRegistry = registryObserver.subscribe(() => undefined);
      try {
        void world.queryClient.fetchQuery({
          queryKey: registryKey,
          queryFn: ({ signal }) => {
            signal.addEventListener("abort", () => {
              registryAborted = true;
            });
            return world.auth.fetchRegisteredHosts();
          },
          retry: false,
        });
        if (schedule === "precachedRecovering") {
          await world.queryClient
            .fetchQuery(sandboxListQueryOptions(world.auth, VIEWER, true))
            .catch(() => undefined);
          expect(sandboxCalls).toBe(1);
        }

        sources.ownSettingsHostIds = [SANDBOX_HOST];
        armSandboxDeepLink();
        render(<DeepLinkPage queryClient={world.queryClient} />);

        const expectedCalls = schedule === "freshFailure" ? 1 : 2;
        await waitFor(() => expect(sandboxCalls).toBe(expectedCalls));
        expect(registryCalls).toBe(1);
        expect(registryAborted).toBe(false);
        expect(screen.queryByText("Remembered page")).toBeNull();

        await act(async () => {
          if (schedule === "freshFailure") {
            sandboxGate?.reject(new Error("fresh required sandbox list error"));
            await sandboxGate?.promise.catch(() => undefined);
          } else {
            sandboxGate?.resolve({
              kind: "ok",
              response: { sandboxes: [agentSummary(false)] },
            });
            await sandboxGate?.promise;
          }
        });

        expect(await screen.findByText("Remembered page")).toBeTruthy();
        expect(sandboxCalls).toBe(expectedCalls);
        expect(registryCalls).toBe(1);
        expect(registryAborted).toBe(false);
        expect(world.queryClient.getQueryState(registryKey)?.fetchStatus).toBe(
          "fetching",
        );
        expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull();
        if (schedule === "precachedRecovering") {
          expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
            PERSONAL_PICK,
          );
          expect(
            useSettingsHostScopeStore.getState().hostByEnvironment,
          ).toEqual({
            personal: { hostId: SANDBOX_HOST, name: SANDBOX_NAME },
          });
        } else {
          expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
            REMEMBERED_PICK,
          );
          expect(
            useSettingsHostScopeStore.getState().hostByEnvironment,
          ).toEqual({});
        }

        await act(async () => {
          heldRegistry.resolve({ hosts: [ownerRegistryItem(VIEWER)] });
          await heldRegistry.promise;
        });
      } finally {
        unsubscribeRegistry();
      }
    },
  );

  it.each(["recovering", "settledAbsence"] as const)(
    "keeps pending selection and shows usable Retry on HostsPage when required sandbox list fails while registry first read stays held (%s)",
    async (outcome) => {
      let registryCalls = 0;
      let sandboxCalls = 0;
      let directoryRetryCalls = 0;
      const heldRegistry = deferred<HostListResponse | null>();
      let sandboxGate: Deferred<SandboxListFetchResult> | null = null;
      const entries = [directorySandboxEntry(true)];
      const world = await buildWorld({
        directoryEntries: entries,
        fetchRegistry: () => {
          registryCalls += 1;
          return heldRegistry.promise;
        },
        listSandboxes: () => {
          sandboxCalls += 1;
          const held = deferred<SandboxListFetchResult>();
          sandboxGate = held;
          return held.promise;
        },
      });
      vi.spyOn(world.directory, "list").mockImplementation(() => {
        directoryRetryCalls += 1;
        return Promise.resolve(entries);
      });

      sources.ownSettingsHostIds = [SANDBOX_HOST];
      render(<HostsScopePage queryClient={world.queryClient} />);
      act(() => carryViewedHostIntoSettingsScope(SANDBOX_HOST));

      await waitFor(() => {
        expect(registryCalls).toBe(1);
        expect(sandboxCalls).toBe(1);
      });
      await act(async () => {
        sandboxGate?.reject(new Error("required sandbox list failed"));
        await sandboxGate?.promise.catch(() => undefined);
      });

      expect(await screen.findByText("Couldn't load your hosts")).toBeTruthy();
      expect(useSettingsHostScopeStore.getState().pendingHostId).toBe(
        SANDBOX_HOST,
      );
      expect(registryCalls).toBe(1);

      directoryRetryCalls = 0;
      fireEvent.click(screen.getByTestId("host-scope-retry-lists"));

      await waitFor(() => expect(sandboxCalls).toBe(2));
      expect(registryCalls).toBe(1);
      expect(directoryRetryCalls).toBe(0);

      await act(async () => {
        sandboxGate?.resolve({
          kind: "ok",
          response: {
            sandboxes: outcome === "recovering" ? [agentSummary(false)] : [],
          },
        });
        await sandboxGate?.promise;
      });

      await waitFor(() => {
        expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull();
      });
      expect(registryCalls).toBe(1);
      if (outcome === "recovering") {
        expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
          PERSONAL_PICK,
        );
        expect(useSettingsHostScopeStore.getState().hostByEnvironment).toEqual({
          personal: { hostId: SANDBOX_HOST, name: SANDBOX_NAME },
        });
      } else {
        expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
          REMEMBERED_PICK,
        );
        expect(useSettingsHostScopeStore.getState().hostByEnvironment).toEqual(
          {},
        );
      }

      await act(async () => {
        heldRegistry.resolve({ hosts: [ownerRegistryItem(VIEWER)] });
        await heldRegistry.promise;
      });
    },
  );

  it.each([
    ["precachedRefetchFailure", "recovering"],
    ["precachedRefetchFailure", "settledAbsence"],
    ["inFlightRefetchFailure", "recovering"],
    ["inFlightRefetchFailure", "settledAbsence"],
  ] as const)(
    "keeps pending owner entry retryable on HostsPage when a cached empty sandbox-list refetch fails (%s -> %s)",
    async (schedule, outcome) => {
      let registryCalls = 0;
      let sandboxCalls = 0;
      let directoryRetryCalls = 0;
      let sandboxGate: Deferred<SandboxListFetchResult> | null = null;
      const entries = [directorySandboxEntry(true)];
      const world = await buildWorld({
        directoryEntries: entries,
        fetchRegistry: () => {
          registryCalls += 1;
          return Promise.resolve({ hosts: [ownerRegistryItem(VIEWER)] });
        },
        listSandboxes: () => {
          sandboxCalls += 1;
          if (sandboxCalls === 1) {
            return Promise.resolve({ kind: "ok", response: { sandboxes: [] } });
          }
          if (schedule === "precachedRefetchFailure" && sandboxCalls === 2) {
            return Promise.reject(
              new Error("cached empty sandbox refetch failed"),
            );
          }
          const held = deferred<SandboxListFetchResult>();
          sandboxGate = held;
          return held.promise;
        },
      });

      await precacheEmptySandboxList(world);
      const sandboxOpts = sandboxListQueryOptions(world.auth, VIEWER, true);
      if (schedule === "precachedRefetchFailure") {
        await world.queryClient
          .fetchQuery({ ...sandboxOpts, staleTime: 0 })
          .catch(() => undefined);
        expect(sandboxCalls).toBe(2);
      } else {
        void world.queryClient
          .fetchQuery({ ...sandboxOpts, staleTime: 0 })
          .catch(() => undefined);
        await waitFor(() => expect(sandboxCalls).toBe(2));
      }

      sources.ownSettingsHostIds = [SANDBOX_HOST];
      render(<HostsScopePage queryClient={world.queryClient} />);
      act(() => carryViewedHostIntoSettingsScope(SANDBOX_HOST));
      await waitFor(() => expect(registryCalls).toBe(1));

      if (schedule === "inFlightRefetchFailure") {
        expect(useSettingsHostScopeStore.getState().pendingHostId).toBe(
          SANDBOX_HOST,
        );
        await act(async () => {
          sandboxGate?.reject(
            new Error("in-flight cached empty sandbox refetch failed"),
          );
          await sandboxGate?.promise.catch(() => undefined);
        });
      }

      expect(await screen.findByText("Couldn't load your hosts")).toBeTruthy();
      expect(useSettingsHostScopeStore.getState().pendingHostId).toBe(
        SANDBOX_HOST,
      );
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
        REMEMBERED_PICK,
      );

      vi.spyOn(world.directory, "list").mockImplementation(() => {
        directoryRetryCalls += 1;
        return Promise.resolve(entries);
      });
      if (schedule === "precachedRefetchFailure" && outcome === "recovering") {
        // Start a live fetch after render so the button's snapshot is stale at press.
        act(() => {
          void world.queryClient
            .fetchQuery({ ...sandboxOpts, staleTime: 0 })
            .catch(() => undefined);
          fireEvent.click(screen.getByTestId("host-scope-retry-lists"));
        });
      } else {
        fireEvent.click(screen.getByTestId("host-scope-retry-lists"));
      }

      await waitFor(() => expect(sandboxCalls).toBe(3));
      expect(registryCalls).toBe(1);
      expect(directoryRetryCalls).toBe(0);

      await act(async () => {
        sandboxGate?.resolve({
          kind: "ok",
          response: {
            sandboxes: outcome === "recovering" ? [agentSummary(false)] : [],
          },
        });
        await sandboxGate?.promise;
      });

      await waitFor(() => {
        expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull();
      });
      if (outcome === "recovering") {
        expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
          PERSONAL_PICK,
        );
        expect(useSettingsHostScopeStore.getState().hostByEnvironment).toEqual({
          personal: { hostId: SANDBOX_HOST, name: SANDBOX_NAME },
        });
      } else {
        expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
          REMEMBERED_PICK,
        );
        expect(useSettingsHostScopeStore.getState().hostByEnvironment).toEqual(
          {},
        );
      }
    },
  );

  it.each([
    ["precached", "recovering"],
    ["precached", "settledAbsence"],
    ["precached", "failedAgain"],
    ["inFlight", "freshFailure"],
  ] as const)(
    "handles cached empty sandbox-list refetch failures on ProvidersDeepLink without premature abandonment (%s -> %s)",
    async (schedule, outcome) => {
      let registryCalls = 0;
      let sandboxCalls = 0;
      let sandboxGate: Deferred<SandboxListFetchResult> | null = null;
      const world = await buildWorld({
        directoryEntries: [directorySandboxEntry(true)],
        fetchRegistry: () => {
          registryCalls += 1;
          return Promise.resolve({ hosts: [ownerRegistryItem(VIEWER)] });
        },
        listSandboxes: () => {
          sandboxCalls += 1;
          if (sandboxCalls === 1) {
            return Promise.resolve({ kind: "ok", response: { sandboxes: [] } });
          }
          if (schedule === "precached" && sandboxCalls === 2) {
            return Promise.reject(
              new Error("precached empty sandbox refetch failed"),
            );
          }
          const held = deferred<SandboxListFetchResult>();
          sandboxGate = held;
          return held.promise;
        },
      });

      await precacheEmptySandboxList(world);
      const sandboxOpts = sandboxListQueryOptions(world.auth, VIEWER, true);
      if (schedule === "precached") {
        await world.queryClient
          .fetchQuery({ ...sandboxOpts, staleTime: 0 })
          .catch(() => undefined);
        expect(sandboxCalls).toBe(2);
      } else {
        void world.queryClient
          .fetchQuery({ ...sandboxOpts, staleTime: 0 })
          .catch(() => undefined);
        await waitFor(() => expect(sandboxCalls).toBe(2));
      }

      sources.ownSettingsHostIds = [SANDBOX_HOST];
      armSandboxDeepLink();
      render(<DeepLinkPage queryClient={world.queryClient} />);

      const expectedCalls = schedule === "precached" ? 3 : 2;
      await waitFor(() => expect(sandboxCalls).toBe(expectedCalls));
      expect(registryCalls).toBe(1);
      expect(screen.queryByText("Remembered page")).toBeNull();

      await act(async () => {
        if (outcome === "recovering") {
          sandboxGate?.resolve({
            kind: "ok",
            response: { sandboxes: [agentSummary(false)] },
          });
          await sandboxGate?.promise;
        } else if (outcome === "settledAbsence") {
          sandboxGate?.resolve({ kind: "ok", response: { sandboxes: [] } });
          await sandboxGate?.promise;
        } else {
          sandboxGate?.reject(new Error("sandbox refetch failed"));
          await sandboxGate?.promise.catch(() => undefined);
        }
      });

      expect(await screen.findByText("Remembered page")).toBeTruthy();
      expect(sandboxCalls).toBe(expectedCalls);
      expect(registryCalls).toBe(1);
      expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull();
      if (outcome === "recovering") {
        expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
          PERSONAL_PICK,
        );
        expect(useSettingsHostScopeStore.getState().hostByEnvironment).toEqual({
          personal: { hostId: SANDBOX_HOST, name: SANDBOX_NAME },
        });
      } else {
        expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
          REMEMBERED_PICK,
        );
        expect(useSettingsHostScopeStore.getState().hostByEnvironment).toEqual(
          {},
        );
      }
    },
  );

  it("maintains usable cached owner and summary facts without retrying when a later sandbox-list refetch failed", async () => {
    let sandboxCalls = 0;
    const world = await buildWorld({
      directoryEntries: [directorySandboxEntry(true)],
      fetchRegistry: () =>
        Promise.resolve({ hosts: [ownerRegistryItem(VIEWER)] }),
      listSandboxes: () => {
        sandboxCalls += 1;
        return sandboxCalls === 1
          ? Promise.resolve({
              kind: "ok",
              response: { sandboxes: [agentSummary(false)] },
            })
          : Promise.reject(new Error("later sandbox refresh failed"));
      },
    });

    const sandboxOpts = sandboxListQueryOptions(world.auth, VIEWER, true);
    await world.queryClient.fetchQuery(sandboxOpts);
    await world.queryClient
      .fetchQuery({ ...sandboxOpts, staleTime: 0 })
      .catch(() => undefined);
    expect(sandboxCalls).toBe(2);

    sources.ownSettingsHostIds = [SANDBOX_HOST];
    armSandboxDeepLink();
    render(<DeepLinkPage queryClient={world.queryClient} />);

    expect(await screen.findByText("Remembered page")).toBeTruthy();
    expect(sandboxCalls).toBe(2);
    expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull();
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
      PERSONAL_PICK,
    );
    expect(useSettingsHostScopeStore.getState().hostByEnvironment).toEqual({
      personal: { hostId: SANDBOX_HOST, name: SANDBOX_NAME },
    });
  });
});

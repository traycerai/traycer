import { type ReactNode } from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthEra } from "@traycer-clients/shared/auth/request-context-provider";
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

const sources = vi.hoisted(() => ({
  auth: null as object | null,
  directory: null as HostDirectoryService | null,
  ownSettingsHostIds: [] as string[],
  implicitPersonalHostIds: [] as string[],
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
    failedHostIds: [],
    retryFailed: () => undefined,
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
  useHostNegotiatedMethodVersions: () => new Map([[SANDBOX_HOST, true]]),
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
  sources.auth = null;
  sources.directory = null;
  sources.ownSettingsHostIds = [];
  sources.implicitPersonalHostIds = [];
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

  it("retries a pre-cached failed registry with a directory sandbox lacking a summary on ownSettings and settles the verified owner onto Personal", async () => {
    let registryCalls = 0;
    let sandboxCalls = 0;
    let registryRetry: Deferred<HostListResponse | null> | null = null;
    let sandboxRetry: Deferred<SandboxListFetchResult> | null = null;
    const world = await buildWorld({
      directoryEntries: [directorySandboxEntry(true)],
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
});

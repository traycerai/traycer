import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { PERSONAL_PICK } from "@/lib/settings-environment-pages";
// The Overview re-provides a scoped STREAM binding beside its unary one (for
// the Data & migration group), and the real hook reads `useAuthService` -
// which this suite deliberately does not stand up. `null` keeps the panel on
// the ambient stream, the arrangement every other Overview suite already
// assumes.
vi.mock("@/components/settings/host-scope/use-scoped-stream-binding", () => ({
  useScopedStreamBinding: () => null,
}));

// Same boundary as every other Overview suite: mock `useHostScope` and
// `@/lib/host`'s `useHostBinding` rather than standing up a host runtime.
const scopeOverrides = vi.hoisted((): { current: Record<string, unknown> } => ({
  current: {},
}));
vi.mock("@/components/settings/host-scope/use-host-scope", async () => {
  const { hostScopeFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  return {
    WINDOW_HOST_SELECTION: {
      scopedHostId: null,
      setScopedHostId: () => undefined,
      defaultsToFirstHost: false,
    },
    useHostScope: () => hostScopeFixture(scopeOverrides.current),
    useHostScopeFor: () => hostScopeFixture(scopeOverrides.current),
  };
});

interface HostBindingMock {
  readonly hostClient: unknown;
  readonly directory: {
    readonly findById: (hostId: string) => null;
    readonly getLocalEntry: () => { readonly hostId: string } | null;
    readonly getLocalHostId: () => string | null;
    // `HostRestartSessions` (mounted inside `RestartHostConfirmDialog`) calls
    // `useFocusModel()` -> `useConnectableHostIds()` -> `useHostDirectoryList()`,
    // which reads `directory.list()` for its query and subscribes via
    // `directory.onChange()` the moment the dialog opens. Neither answer
    // matters to this suite; they just need to exist.
    readonly list: () => Promise<readonly []>;
    readonly onChange: (listener: () => void) => {
      readonly dispose: () => void;
    };
  };
}
const hostBindingMock = vi.hoisted((): { current: HostBindingMock | null } => ({
  current: null,
}));
vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return { ...actual, useHostBinding: () => hostBindingMock.current };
});

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    message: vi.fn(),
  },
}));

interface EnvironmentAnswer {
  hosts: EnvironmentHostRecordV12[];
  secrets: (EnvironmentSecretV12 & SandboxSecretComputers)[];
  removed: EnvironmentSecretsListResponseV12["removed"];
}
const cloudReads = vi.hoisted(() => ({
  viewerId: "owner-a",
  requests: [] as string[],
  listRequests: [] as string[],
  authorized: true,
  namesFailures: 0,
  environments: {} as Record<string, EnvironmentAnswer>,
  /** Whether the server gives secrets to computers. */
  reachComputers: false,
  /** The secrets every computer here says it lacks. */
  computerSecrets: null as HostVariables["computerSecrets"],
  ownership: null as HostOwnership | null,
  ownershipReads: 0,
  ownershipFailures: 0,
  ownershipGate: null as {
    gate: Promise<void>;
    entered: PromiseWithResolvers<void>;
  } | null,
  park: null as {
    environmentId: string;
    gate: Promise<void>;
    entered: PromiseWithResolvers<void>;
  } | null,
}));
vi.mock("@/hooks/auth/use-host-ownership", async () => {
  const { useQuery } = await import("@tanstack/react-query");
  return {
    useHostOwnership: (hostId: string | null, enabled: boolean) =>
      useQuery({
        queryKey: ["fake-ownership", hostId],
        queryFn: async () => {
          cloudReads.ownershipReads += 1;
          const { ownershipGate } = cloudReads;
          if (ownershipGate !== null) {
            ownershipGate.entered.resolve();
            await ownershipGate.gate;
          }
          if (cloudReads.ownershipFailures > 0) {
            cloudReads.ownershipFailures -= 1;
            throw new Error("ownership read failed");
          }
          return cloudReads.ownership;
        },
        enabled: enabled && hostId !== null && cloudReads.ownership !== null,
        gcTime: Infinity,
      }),
  };
});
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => cloudReads.viewerId,
}));
vi.mock("@/hooks/environment/use-environment-cloud", async (importOriginal) => {
  const original =
    await importOriginal<
      typeof import("@/hooks/environment/use-environment-cloud")
    >();
  const { useQuery } = await import("@tanstack/react-query");
  return {
    ...original,
    useEnvironmentCloudOwnRead: (call: {
      readonly params: { readonly environmentId: string };
      readonly cacheKeyIdentity: readonly string[];
      readonly enabled: boolean;
    }) => {
      const { environmentId } = call.params;
      return useQuery({
        queryKey: original.environmentCloudQuery(
          "environment.host.list",
          { environmentId },
          cloudReads.viewerId,
          call.cacheKeyIdentity,
        ).queryKey,
        queryFn: async () => {
          cloudReads.listRequests.push(environmentId);
          const { park } = cloudReads;
          if (park?.environmentId === environmentId) {
            park.entered.resolve();
            await park.gate;
          }
          const host = cloudReads.environments[environmentId].hosts.find(
            (row) => row.hostId === call.cacheKeyIdentity[1],
          );
          return host === undefined ? null : selectedVariables(host);
        },
        enabled: call.enabled && cloudReads.authorized,
        gcTime: Infinity,
      });
    },
    useEnvironmentCloudOperation:
      () =>
      () =>
      (
        _method: "environment.secrets.list",
        { environmentId }: { readonly environmentId: string },
      ) => {
        cloudReads.requests.push(environmentId);
        if (cloudReads.namesFailures > 0) {
          cloudReads.namesFailures -= 1;
          return Promise.reject(new Error("503 Service Unavailable"));
        }
        const { secrets, removed } = cloudReads.environments[environmentId];
        return Promise.resolve({ secrets, removed });
      },
  };
});

vi.mock(
  "@/hooks/environment/team/use-environment-secret-access",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/environment/team/use-environment-secret-access")
    >()),
    useEnvironmentSecretsReachComputers: () => cloudReads.reachComputers,
  }),
);

vi.mock("@/hooks/host/use-host-directory-entry", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-host-directory-entry")
  >()),
  useHostDirectoryEntry: () => null,
}));

import {
  cleanup,
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
  type RenderResult,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { secretRowFixture } from "@/components/settings/secrets/__tests__/secret-row-test-support";
import { reachableHost } from "@/components/settings/environment/__tests__/mcp-skills-test-support";
import type {
  EnvironmentSecretsListResponseV12,
  EnvironmentSecretV12,
} from "@traycer/protocol/host/environment-schemas";
import type { HostVariables } from "@traycer-clients/shared/environment/configuration-hosts";
import type { EnvironmentHostRecordV12 } from "@traycer/protocol/host/environment/contracts";
import type { SandboxSecretComputers } from "@traycer/protocol/host/sandbox-secrets-human-routes";
import type { HostOwnerPrincipal } from "@traycer/protocol/host/host-status";
import type { HostOwnership } from "@traycer-clients/shared/host-client/host-ownership";
import { environmentCloudQuery } from "@/hooks/environment/use-environment-cloud";
import {
  invalidateConfigurationReads,
  refreshComputerPlacementReads,
} from "@/hooks/environment/environment-host-list-key";
import { hostEnvironmentBindingQueryKey } from "@/hooks/environment/use-host-environment-bindings-query";
import { hostQueryKeys } from "@/lib/query-keys";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import {
  RetryableTransportError,
  type ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import {
  recordNegotiatedHostMethods,
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import {
  sandboxHostListItemFixture,
  sandboxSummaryFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import type { HostRpcRegistry } from "@/lib/host";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { HostSettingsPanel } from "@/components/settings/panels/host-settings-panel";
import { HOST_OVERVIEW_TABS } from "@/components/settings/panels/host-overview.definitions";
import {
  buildOverviewHostFixture,
  openHostOverviewMenu,
  selectHostOverviewTab,
  type OverviewHostFixture,
} from "@/components/settings/panels/__tests__/host-overview-test-support";

import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";
import {
  armSettingsOpenIntent,
  resetSettingsOpenIntentForTests,
  useSettingsOpenIntentStore,
} from "@/stores/tabs/settings-open-intent-store";

const ALL_OVERVIEW_METHODS = [
  "host.status",
  "host.identity.get",
  "host.identity.set",
  "host.getInstallationInfo",
  "host.restart",
  "host.doctor",
  "host.update.check",
  "host.update.install",
  "diagnostics.logs.tail",
] as const;

const LONG_NAME = "build-worker-with-a-very-long-name-that-cannot-fit-a-phone";

/**
 * A host that reported a download in progress (`host.status@1.3`'s attempt),
 * so the page has update progress to retain once the scope stops being usable.
 */
const DOWNLOADING_STATUS: ResponseOfMethod<HostRpcRegistry, "host.status"> = {
  ready: true,
  hostVersion: "1.5.0",
  protocolVersion: { major: 1, minor: 3 },
  busy: false,
  busySessionCount: 0,
  updateProgress: null,
  busyBreakdown: null,
  updateOperation: {
    kind: "attempt",
    attemptId: "attempt-1",
    generation: 1,
    sequence: 1,
    targetVersion: "2.1.0",
    trigger: "manual",
    phase: "downloading",
    execution: "active",
    continuation: null,
    progress: null,
    liveness: "active",
    livenessCause: null,
    busySessionCount: null,
    busyBreakdown: null,
    error: null,
  },
  updateTransaction: { recordSchemaVersion: 2, authority: "attempt" },
  storeFormats: null,
  install: null,
  processMemory: null,
  crossHostMessaging: null,
  sessions: null,
  updatesExternallyManaged: null,
  previousExit: null,
  recordsHub: false,
};

function scopeFrom(
  hostId: string,
  fixture: OverviewHostFixture,
): Record<string, unknown> {
  return {
    host: hostScopeOptionFixture({
      hostId,
      isLocalMachine: true,
      connectable: true,
      isActive: true,
    }),
    hostId,
    status: "ready",
    client: fixture.client,
  };
}

/** A known remote host still connecting: no client, nothing cached. */
function coldConnectingScope(): Record<string, unknown> {
  return {
    host: hostScopeOptionFixture({
      hostId: "host-a",
      isLocalMachine: false,
      connectable: false,
    }),
    hostId: "host-a",
    status: "connecting",
    client: null,
  };
}

function bindingWith(hostClient: unknown): HostBindingMock {
  return {
    hostClient,
    directory: {
      findById: () => null,
      getLocalEntry: () => null,
      getLocalHostId: () => null,
      list: () => Promise.resolve([]),
      onChange: () => ({ dispose: () => undefined }),
    },
  };
}

function makeRunnerHost(): IRunnerHost {
  return new MockRunnerHost({
    signInUrl: "https://example.invalid/signin",
    authnBaseUrl: "https://example.invalid",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
}

function buildFixture(hostId: string): OverviewHostFixture {
  return buildOverviewHostFixture({
    hostId,
    isLocalMachine: true,
  });
}

function renderPanel(): RenderResult {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RunnerHostProvider runnerHost={makeRunnerHost()}>
        <HostSettingsPanel />
      </RunnerHostProvider>
    </QueryClientProvider>,
  );
}

interface PersistentPanel {
  rerender: () => void;
  queryClient: QueryClient;
  bindingSuccesses: () => number;
  afterBindingSuccess: (after: number) => Promise<void>;
}

/** A fresh element per render ensures the panel re-reads the mocked host scope. */
function renderPanelPersistent(): PersistentPanel {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  const runnerHost = makeRunnerHost();
  const buildTree = (): ReactNode => (
    <QueryClientProvider client={queryClient}>
      <RunnerHostProvider runnerHost={runnerHost}>
        <HostSettingsPanel />
      </RunnerHostProvider>
    </QueryClientProvider>
  );
  const bindingHash = queryClient.defaultQueryOptions({
    queryKey: hostEnvironmentBindingQueryKey("host-a", cloudReads.viewerId),
  }).queryHash;
  let successes = 0;
  let nextSuccess = Promise.withResolvers<void>();
  // A network answer only: a cache write or a reverted cancellation is not one.
  queryClient.getQueryCache().subscribe((event) => {
    if (
      event.type === "updated" &&
      event.action.type === "success" &&
      event.action.manual !== true &&
      event.query.queryHash === bindingHash
    ) {
      successes += 1;
      nextSuccess.resolve();
      nextSuccess = Promise.withResolvers<void>();
    }
  });
  const { rerender } = render(buildTree());
  return {
    rerender: () => rerender(buildTree()),
    queryClient,
    bindingSuccesses: () => successes,
    afterBindingSuccess: (after) =>
      successes > after ? Promise.resolve() : nextSuccess.promise,
  };
}

function selectedVariables(host: EnvironmentHostRecordV12): HostVariables {
  return {
    hostId: host.hostId,
    kind: host.kind,
    hasLocalRow: host.hasLocalRow,
    variableNames: host.applied
      .filter(
        (item) =>
          item.state === "applied" && item.itemKey.startsWith("variable:"),
      )
      .map((item) => item.itemKey.slice("variable:".length)),
    computerSecrets: cloudReads.computerSecrets,
  };
}

function membershipKey(environmentId: string): readonly unknown[] {
  return environmentCloudQuery(
    "environment.host.list",
    { environmentId },
    cloudReads.viewerId,
    ["variables", "host-a"],
  ).queryKey;
}

async function refetchCloud(
  client: QueryClient,
  environmentId: string,
): Promise<void> {
  await act(async () => {
    await client.refetchQueries({
      queryKey: membershipKey(environmentId),
      exact: true,
    });
  });
}

/** The test id of whichever desktop tab trigger currently reads `data-state="active"`. */
function activeTabTestId(): string | null {
  const active = screen
    .getAllByRole("tab")
    .find((tab) => tab.getAttribute("data-state") === "active");
  return active?.getAttribute("data-testid") ?? null;
}

const initialInnerWidth = window.innerWidth;

afterEach(() => {
  cleanup();
  resetNegotiatedManifests();
  resetSettingsOpenIntentForTests();
  useSettingsSearchStore.setState({ pendingReveal: null });
  useSettingsHostScopeStore.getState().reset();
  useSettingsEnvironmentPickStore.setState({ pick: null, acts: 0 });
  scopeOverrides.current = {};
  hostBindingMock.current = null;
  window.innerWidth = initialInnerWidth;
  cloudReads.requests = [];
  cloudReads.listRequests = [];
  cloudReads.authorized = true;
  cloudReads.namesFailures = 0;
  cloudReads.environments = {};
  cloudReads.reachComputers = false;
  cloudReads.computerSecrets = null;
  cloudReads.park = null;
  cloudReads.ownership = null;
  cloudReads.ownershipReads = 0;
  cloudReads.ownershipFailures = 0;
  cloudReads.ownershipGate = null;
});

describe("<HostSettingsPanel /> Overview — tabbed shell", () => {
  it("shows the settings row on the Overview tab, under the tab bar", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      overrideHandlers: {
        "environment.host.read": () => ({
          hostId: "host-a",
          environment: {
            environmentId: "personal",
            ownerKind: "user",
            ownerId: "user-a",
            roomId: "room-a",
            label: "Personal",
          },
          explicit: false,
          enrolledByUserId: null,
          canUnbind: false,
          sharingGeneration: null,
        }),
        "environment.status": () =>
          environmentStatusFixture({
            planes: { records: "local", broker: "local", room: "local" },
          }),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    recordNegotiatedHostManifest("host-a", {
      "environment.status": { major: 1, minor: 1 },
      "environment.host.read": { major: 1, minor: 0 },
    });
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    const row = await screen.findByTestId("host-settings-source");
    expect(row.textContent).toContain("Environment");
    expect(row.textContent).toContain("Local · settings stay on host-a");
    expect(
      within(row).getByTestId("host-environment-move-personal"),
    ).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "Environment" })).toBeNull();
    expect(activeTabTestId()).toBe("host-overview-tab-overview");
    const pane = screen.getByTestId("host-overview-tab-panel-overview");
    expect(pane.contains(row)).toBe(true);
    const tabList = screen.getAllByRole("tab")[0].closest("[role='tablist']");
    if (tabList === null) {
      throw new Error("overview tab list missing");
    }
    expect(
      tabList.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
  });

  it("opens on Overview, ahead of Updates, Providers, Variables, Ports, Simulators, Data and Diagnostics", () => {
    const fixture = buildFixture("host-a");
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    expect(activeTabTestId()).toBe("host-overview-tab-overview");
    expect(HOST_OVERVIEW_TABS).toEqual([
      "overview",
      "updates",
      "providers",
      "variables",
      "ports",
      "simulators",
      "data",
      "diagnostics",
    ]);
  });

  it("says whose host the page is for, and a generic line when none is selected", () => {
    const fixture = buildFixture("host-a");
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    const view = renderPanel();

    expect(
      screen.getByText("Status, updates and maintenance for host-a."),
    ).toBeTruthy();

    scopeOverrides.current = { host: null };
    view.rerender(
      <QueryClientProvider
        client={
          new QueryClient({
            defaultOptions: { queries: { retry: false, gcTime: 0 } },
          })
        }
      >
        <RunnerHostProvider runnerHost={makeRunnerHost()}>
          <HostSettingsPanel />
        </RunnerHostProvider>
      </QueryClientProvider>,
    );
    expect(
      screen.getByText(
        "Status, updates and maintenance for the selected host.",
      ),
    ).toBeTruthy();
  });

  it("opens a sandbox host on Installation, with Secrets and Costs and no Sandbox tab", async () => {
    const fixture = buildFixture("host-a");
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = {
      ...scopeFrom("host-a", fixture),
      host: hostScopeOptionFixture({
        hostId: "host-a",
        name: "Sandbox host",
        kind: "sandbox",
        sandbox: {
          state: "awake",
          registryState: "awake",
          frozen: false,
          summary: sandboxSummaryFixture({ hostId: "host-a" }),
          ownerKind: "unknown",
          teamOwned: false,
        },
      }),
    };
    renderPanel();

    expect(
      await screen.findByTestId("host-overview-tab-overview"),
    ).toBeTruthy();
    expect(activeTabTestId()).toBe("host-overview-tab-overview");
    expect(screen.queryByTestId("host-overview-tab-sandbox")).toBeNull();
    expect(screen.queryByTestId("host-overview-tab-secrets")).toBeNull();
    expect(screen.queryByTestId("host-overview-tab-costs")).toBeNull();
    expect(
      screen.getAllByRole("tab").map((tab) => tab.getAttribute("data-testid")),
    ).toEqual([
      "host-overview-tab-overview",
      "host-overview-tab-updates",
      "host-overview-tab-ports",
      "host-overview-tab-simulators",
      "host-overview-tab-data",
      "host-overview-tab-diagnostics",
    ]);
  });

  it("keeps Secrets and Costs off a computer that reports no environment binding", () => {
    const fixture = buildFixture("host-a");
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    expect(screen.queryByTestId("host-overview-tab-secrets")).toBeNull();
    expect(screen.queryByTestId("host-overview-tab-costs")).toBeNull();
  });

  it("an open intent naming the retired 'sandbox' tab opens Installation", () => {
    const fixture = buildFixture("host-a");
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    armSettingsOpenIntent({
      section: "host",
      resetToGeneral: false,
      tab: "sandbox",
      draft: null,
      hostId: null,
    });
    renderPanel();

    expect(activeTabTestId()).toBe("host-overview-tab-overview");
    expect(useSettingsOpenIntentStore.getState().intent).toBeNull();
  });

  it("lists no Access and setup tab, and an open intent naming 'access' opens Installation", () => {
    const fixture = buildFixture("host-a");
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    armSettingsOpenIntent({
      section: "host",
      resetToGeneral: false,
      tab: "access",
      draft: null,
      hostId: null,
    });
    renderPanel();

    expect(activeTabTestId()).toBe("host-overview-tab-overview");
    expect(screen.queryByRole("tab", { name: "Access and setup" })).toBeNull();
    expect(useSettingsOpenIntentStore.getState().intent).toBeNull();
  });

  it("an 'access' open intent arriving on another tab opens Overview, the retired tab's replacement, and spends the intent", () => {
    const fixture = buildFixture("host-a");
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    armSettingsOpenIntent({
      section: "host",
      resetToGeneral: false,
      tab: "data",
      draft: null,
      hostId: null,
    });
    renderPanel();
    expect(activeTabTestId()).toBe("host-overview-tab-data");

    act(() => {
      armSettingsOpenIntent({
        section: "host",
        resetToGeneral: false,
        tab: "access",
        draft: null,
        hostId: null,
      });
    });

    expect(activeTabTestId()).toBe("host-overview-tab-overview");
    expect(useSettingsOpenIntentStore.getState().intent).toBeNull();
  });

  it("a tab named in the open intent opens that tab, and spends the intent", () => {
    const fixture = buildFixture("host-a");
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    armSettingsOpenIntent({
      section: "host",
      resetToGeneral: false,
      tab: "data",
      draft: null,
      hostId: null,
    });
    renderPanel();

    expect(activeTabTestId()).toBe("host-overview-tab-data");
    expect(useSettingsOpenIntentStore.getState().intent).toBeNull();
  });

  it("an open intent naming the retired 'status' tab opens Updates", () => {
    const fixture = buildFixture("host-a");
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    armSettingsOpenIntent({
      section: "host",
      resetToGeneral: false,
      tab: "status",
      draft: null,
      hostId: null,
    });
    renderPanel();

    expect(activeTabTestId()).toBe("host-overview-tab-updates");
    expect(useSettingsOpenIntentStore.getState().intent).toBeNull();
  });

  it("puts Updates in its own tab outside Overview, omits Remote access, and renders flush version rows", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      overrideHandlers: {
        "host.update.check": () => ({
          outcome: "ok" as const,
          effectiveIncludePreReleases: false,
          includePreReleasesSource: "stable-default" as const,
          manifest: {
            schemaVersion: 1 as const,
            generatedAt: "2026-08-12T00:00:00Z",
            latest: "1.6.0",
            versions: [
              {
                version: "1.6.0",
                releasedAt: "2026-08-12T00:00:00Z",
                releaseNotesUrl: "https://example.invalid/notes",
                yanked: false,
                deprecationReason: null,
                requiredCliVersion: null,
                platforms: {
                  "darwin-arm64": {
                    available: true,
                    unavailableReason: null,
                    url: "https://example.invalid/host.tar.gz",
                    sizeBytes: 1024,
                    sha256: "a".repeat(64),
                    signatureUrl: "https://example.invalid/host.tar.gz.minisig",
                    signatureAlgorithm: "minisign" as const,
                    publicKeyId: "key-1",
                  },
                },
              },
              {
                version: "1.5.0",
                releasedAt: "2026-08-01T00:00:00Z",
                releaseNotesUrl: "https://example.invalid/notes",
                yanked: false,
                deprecationReason: null,
                requiredCliVersion: null,
                platforms: {
                  "darwin-arm64": {
                    available: true,
                    unavailableReason: null,
                    url: "https://example.invalid/host.tar.gz",
                    sizeBytes: 1024,
                    sha256: "b".repeat(64),
                    signatureUrl: "https://example.invalid/host.tar.gz.minisig",
                    signatureAlgorithm: "minisign" as const,
                    publicKeyId: "key-1",
                  },
                },
              },
            ],
          },
        }),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    const overviewPane = await screen.findByTestId(
      "host-overview-tab-panel-overview",
    );
    expect(overviewPane.getAttribute("data-state")).toBe("active");
    expect(
      within(overviewPane).queryByTestId("host-overview-remote-access-row"),
    ).toBeNull();
    expect(within(overviewPane).queryByText("Remote access")).toBeNull();
    expect(
      within(overviewPane).queryByTestId("host-overview-updates-section"),
    ).toBeNull();
    expect(
      within(overviewPane).queryByTestId("host-overview-version-picker"),
    ).toBeNull();

    await selectHostOverviewTab("updates");
    const updatesPane = screen.getByTestId("host-overview-tab-panel-updates");
    expect(updatesPane.getAttribute("data-state")).toBe("active");
    expect(
      await within(updatesPane).findByTestId("host-overview-updates-section"),
    ).toBeTruthy();
    const versionPicker = await within(updatesPane).findByTestId(
      "host-overview-version-picker",
    );
    expect(versionPicker).toBeTruthy();
    const versionList =
      await within(versionPicker).findByTestId("host-version-rows");
    expect(versionList.className).not.toContain("rounded-lg");
    expect(versionList.className).not.toContain("border ");
  });

  it("shows the connecting shape in the Updates tab while connecting or restarting", async () => {
    scopeOverrides.current = coldConnectingScope();
    renderPanel();

    await selectHostOverviewTab("updates");
    const updatesPane = screen.getByTestId("host-overview-tab-panel-updates");
    expect(
      within(updatesPane).getByTestId("host-scope-connecting").textContent,
    ).toContain("Connecting to host-a");
  });

  it("does not move the page to the named host once a pick was made after the open", () => {
    const fixture = buildFixture("host-a");
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    armSettingsOpenIntent({
      section: "host",
      resetToGeneral: false,
      tab: "updates",
      draft: null,
      hostId: "host-b",
    });
    useSettingsEnvironmentPickStore.getState().setPick(PERSONAL_PICK);
    renderPanel();

    expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull();
    expect(useSettingsOpenIntentStore.getState().intent).toBeNull();
  });

  it("ignores a tab name the page does not have, and stays on Installation", () => {
    const fixture = buildFixture("host-a");
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    armSettingsOpenIntent({
      section: "host",
      resetToGeneral: false,
      tab: "nonexistent-tab",
      draft: null,
      hostId: null,
    });
    renderPanel();

    expect(activeTabTestId()).toBe("host-overview-tab-overview");
    expect(useSettingsOpenIntentStore.getState().intent).toBeNull();
  });

  describe("a settings-search landing", () => {
    for (const tab of HOST_OVERVIEW_TABS.filter(
      (value) =>
        value !== "overview" && value !== "providers" && value !== "variables",
    )) {
      it(`selects ${tab} for its trigger's anchor`, () => {
        const fixture = buildFixture("host-a");
        recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
        hostBindingMock.current = bindingWith(fixture.client);
        scopeOverrides.current = scopeFrom("host-a", fixture);
        useSettingsSearchStore
          .getState()
          .requestReveal("host", `host-overview-tab-${tab}`);
        renderPanel();

        expect(activeTabTestId()).toBe(`host-overview-tab-${tab}`);
      });
    }

    it("stays on Installation when a computer is asked for Secrets or Costs", () => {
      const fixture = buildFixture("host-a");
      recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
      hostBindingMock.current = bindingWith(fixture.client);
      scopeOverrides.current = scopeFrom("host-a", fixture);
      for (const anchor of [
        "host-overview-tab-secrets",
        "host-overview-tab-costs",
      ]) {
        useSettingsSearchStore.getState().requestReveal("host", anchor);
        const view = renderPanel();
        expect(activeTabTestId()).toBe("host-overview-tab-overview");
        view.unmount();
      }
    });

    it("a search naming the old Secrets or Costs anchors stays on Overview, and a sandbox draws neither tab", () => {
      const fixture = buildFixture("host-a");
      recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
      hostBindingMock.current = bindingWith(fixture.client);
      scopeOverrides.current = {
        ...scopeFrom("host-a", fixture),
        host: hostScopeOptionFixture({
          hostId: "host-a",
          name: "Sandbox host",
          kind: "sandbox",
          sandbox: {
            state: "awake",
            registryState: "awake",
            frozen: false,
            summary: sandboxSummaryFixture({ hostId: "host-a" }),
            ownerKind: "unknown",
            teamOwned: false,
          },
        }),
      };
      for (const tab of ["secrets", "costs"] as const) {
        useSettingsSearchStore
          .getState()
          .requestReveal("host", `host-overview-tab-${tab}`);
        const view = renderPanel();
        expect(activeTabTestId()).toBe("host-overview-tab-overview");
        expect(screen.queryByTestId("host-overview-tab-secrets")).toBeNull();
        expect(screen.queryByTestId("host-overview-tab-costs")).toBeNull();
        view.unmount();
      }
    });
  });

  it("keeps the snapshots section mounted after following a Data search link and switching tabs", async () => {
    const fixture = buildFixture("host-a");
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    useSettingsSearchStore
      .getState()
      .requestReveal("host", "host-overview-tab-data");
    renderPanel();

    const snapshots = screen.getByTestId("host-file-edit-snapshots");
    expect(activeTabTestId()).toBe("host-overview-tab-data");
    expect(snapshots.closest("[hidden]")).toBeNull();
    expect(snapshots.textContent).toContain("File edit snapshots");
    expect(screen.queryByText("Version history")).toBeNull();
    await selectHostOverviewTab("overview");
    expect(screen.getByTestId("host-file-edit-snapshots")).toBe(snapshots);
    await selectHostOverviewTab("data");
    expect(screen.getByTestId("host-file-edit-snapshots")).toBe(snapshots);
  });

  it("a host switch keeps the selected tab and closes an open confirmation", async () => {
    const fixtureA = buildFixture("host-a");
    const fixtureB = buildFixture("host-b");
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    recordNegotiatedHostMethods("host-b", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixtureA.client);
    scopeOverrides.current = scopeFrom("host-a", fixtureA);

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const runnerHost = makeRunnerHost();
    const makeUi = () => (
      <QueryClientProvider client={queryClient}>
        <RunnerHostProvider runnerHost={runnerHost}>
          <HostSettingsPanel />
        </RunnerHostProvider>
      </QueryClientProvider>
    );
    const view = render(makeUi());

    await selectHostOverviewTab("installation");
    await openHostOverviewMenu();
    fireEvent.click(await screen.findByTestId("host-overview-restart"));
    expect(
      await screen.findByRole("button", { name: "Restart host" }),
    ).not.toBeNull();

    hostBindingMock.current = bindingWith(fixtureB.client);
    scopeOverrides.current = scopeFrom("host-b", fixtureB);
    view.rerender(makeUi());

    expect(activeTabTestId()).toBe("host-overview-tab-overview");
    expect(screen.queryByRole("button", { name: "Restart host" })).toBeNull();
  });

  it("keeps Overview selected when a sandbox gives way to an unbound computer and back", async () => {
    const fixtureA = buildFixture("host-a");
    const fixtureB = buildFixture("host-b");
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    recordNegotiatedHostMethods("host-b", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixtureA.client);
    scopeOverrides.current = {
      ...scopeFrom("host-a", fixtureA),
      host: hostScopeOptionFixture({
        hostId: "host-a",
        name: "Sandbox host",
        kind: "sandbox",
        sandbox: {
          state: "awake",
          registryState: "awake",
          frozen: false,
          summary: sandboxSummaryFixture({ hostId: "host-a" }),
          ownerKind: "unknown",
          teamOwned: false,
        },
      }),
    };
    const view = renderPanelPersistent();
    await selectHostOverviewTab("overview");
    expect(activeTabTestId()).toBe("host-overview-tab-overview");

    hostBindingMock.current = bindingWith(fixtureB.client);
    scopeOverrides.current = scopeFrom("host-b", fixtureB);
    view.rerender();

    expect(activeTabTestId()).toBe("host-overview-tab-overview");
    expect(screen.queryByTestId("host-overview-tab-secrets")).toBeNull();

    hostBindingMock.current = bindingWith(fixtureA.client);
    scopeOverrides.current = {
      ...scopeFrom("host-a", fixtureA),
      host: hostScopeOptionFixture({
        hostId: "host-a",
        name: "Sandbox host",
        kind: "sandbox",
        sandbox: {
          state: "awake",
          registryState: "awake",
          frozen: false,
          summary: sandboxSummaryFixture({ hostId: "host-a" }),
          ownerKind: "unknown",
          teamOwned: false,
        },
      }),
    };
    view.rerender();

    expect(activeTabTestId()).toBe("host-overview-tab-overview");
    expect(screen.queryByTestId("host-overview-tab-secrets")).toBeNull();
    expect(screen.queryByTestId("host-overview-tab-costs")).toBeNull();
  });

  describe("on a phone", () => {
    it("carries the active tab's anchor on the Select and offers no Activate controls", async () => {
      window.innerWidth = 500;
      const fixture = buildFixture("host-a");
      recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
      hostBindingMock.current = bindingWith(fixture.client);
      scopeOverrides.current = scopeFrom("host-a", fixture);
      armSettingsOpenIntent({
        section: "host",
        resetToGeneral: false,
        tab: "data",
        draft: null,
        hostId: null,
      });
      renderPanel();

      expect(screen.queryAllByRole("tab")).toHaveLength(0);
      const select = await screen.findByRole("combobox", { name: "Section" });
      expect(select.getAttribute("data-settings-anchor")).toBe(
        "host-overview-tab-data",
      );
      expect(screen.queryByRole("button", { name: "Activate" })).toBeNull();

      await openHostOverviewMenu();
      expect(screen.queryByTestId("host-make-active")).toBeNull();
    });

    it("gives the full long name its own row on a phone, with its pencil, and the ⋯ menu below it", async () => {
      window.innerWidth = 500;
      await renderLongNamedHost();

      const row = screen.getByTestId("host-identity-name-row");
      expect(row.classList.contains("w-full")).toBe(true);
      const name = within(row).getByRole("heading", { name: LONG_NAME });
      expect(name.classList.contains("min-w-0")).toBe(true);
      expect(name.classList.contains("wrap-anywhere")).toBe(true);
      expect(name.classList.contains("truncate")).toBe(false);
      expect(within(row).getByTestId("host-overview-edit-name")).not.toBeNull();
      // Below sm the header stacks: the ⋯ menu sits under the name row, in the
      // same header block, never beside the name.
      const line = row.parentElement;
      if (line === null) throw new Error("the name row sits in no line");
      expect(line.classList.contains("flex-col")).toBe(true);
      expect(within(row).queryByTestId("host-overview-menu")).toBeNull();
      expect(within(line).getByTestId("host-overview-menu")).not.toBeNull();
    });
  });

  it("wraps the name row on desktop, where the name has room for a second line", async () => {
    await renderLongNamedHost();

    expect(
      screen
        .getByTestId("host-identity-name-row")
        .classList.contains("sm:flex-wrap"),
    ).toBe(true);
  });

  it("renders the six local-settings tab triggers under a connecting host", async () => {
    scopeOverrides.current = coldConnectingScope();
    renderPanel();

    const tabs = HOST_OVERVIEW_TABS.filter(
      (tab) => tab !== "providers" && tab !== "variables",
    );
    expect(tabs).toHaveLength(6);
    for (const tab of tabs) {
      expect(
        await screen.findByTestId(`host-overview-tab-${tab}`),
      ).not.toBeNull();
    }
  });

  it("shows Installation's loading shape under a cold connecting host, not an empty body", async () => {
    scopeOverrides.current = coldConnectingScope();
    renderPanel();

    const installation = await screen.findByTestId(
      "host-overview-tab-panel-overview",
    );
    expect(
      within(installation).getByTestId("host-scope-connecting").textContent,
    ).toContain("Connecting to host-a");
  });

  it("keeps retained update progress in the notices strip while the host connects, independent of the tab body's own loading shape", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      overrideHandlers: { "host.status": () => DOWNLOADING_STATUS },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    const panel = renderPanelPersistent();
    expect(
      (await screen.findByTestId("host-overview-operation-phase")).textContent,
    ).toBe("Downloading update to v2.1.0");

    // Only the scope moves: the client, and so the query key, stay put, and
    // the read the host already answered is retained.
    scopeOverrides.current = {
      ...scopeFrom("host-a", fixture),
      status: "connecting",
    };
    panel.rerender();

    const notices = screen.getByTestId("host-overview-notices");
    await waitFor(() => {
      expect(
        within(notices).getByTestId("host-overview-operation-phase")
          .textContent,
      ).toContain("Downloading update to v2.1.0");
    });
    // The strip is not the tab body's own loading shape: Installation (the
    // default tab) still shows its independent connecting placeholder.
    expect(
      within(
        screen.getByTestId("host-overview-tab-panel-overview"),
      ).getByTestId("host-scope-connecting"),
    ).not.toBeNull();
  });
});

/** Mounts the page for a ready local host whose name is {@link LONG_NAME}. */
async function renderLongNamedHost(): Promise<void> {
  const fixture = buildOverviewHostFixture({
    hostId: "host-a",
    isLocalMachine: true,
    effectiveName: LONG_NAME,
  });
  recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
  hostBindingMock.current = bindingWith(fixture.client);
  scopeOverrides.current = {
    ...scopeFrom("host-a", fixture),
    host: hostScopeOptionFixture({
      hostId: "host-a",
      name: LONG_NAME,
      kind: "personal",
      isLocalMachine: true,
      connectable: true,
      isActive: true,
    }),
  };
  renderPanel();
  // The pencil is enabled once the host has answered with its name.
  await waitFor(() => {
    expect(
      screen.getByTestId("host-overview-edit-name").hasAttribute("disabled"),
    ).toBe(false);
  });
}

interface Binding {
  readonly readHostId: string;
  readonly environmentId: string;
  readonly ownerId: string;
  readonly generation: number;
  readonly sharingGeneration: number;
  readonly owner: "user" | "organization";
  readonly explicit: boolean;
  readonly principal: ResponseOfMethod<
    HostRpcRegistry,
    "environment.status"
  >["principal"];
  readonly reachability: string;
}
const PERSONAL: Binding = {
  readHostId: "host-a",
  environmentId: "env-personal",
  ownerId: "owner-a",
  generation: 1,
  sharingGeneration: 1,
  owner: "user",
  explicit: false,
  principal: { kind: "personal" },
  reachability: "connected",
};
const TEAM: Binding = {
  ...PERSONAL,
  environmentId: "env-team",
  ownerId: "team-a",
  owner: "organization",
  explicit: true,
  principal: { kind: "team", teamName: "Acme" },
};
const TRANSFERRED: Binding = {
  ...TEAM,
  environmentId: "env-team-b",
  ownerId: "team-b",
  generation: 2,
  sharingGeneration: 2,
  principal: { kind: "team", teamName: "Beta" },
};

function teamOwner(binding: Binding): HostOwnerPrincipal {
  return { kind: "team", id: binding.ownerId, name: "Team" };
}
/** The registry's view of the host: it carries its owner, which must agree. */
function viewOwnedBy(owner: HostOwnerPrincipal): void {
  scopeOverrides.current = {
    ...scopeOverrides.current,
    host: hostScopeOptionFixture({
      hostId: "host-a",
      kind: "machine",
      item: {
        ...sandboxHostListItemFixture("host-a", null, false),
        kind: "machine",
        owner,
      },
    }),
  };
}

/** What the computer's own ownership read says of a binding. */
function ownershipOf(binding: Binding): HostOwnership {
  return {
    hostId: "host-a",
    owner:
      binding.owner === "user"
        ? { kind: "user", id: binding.ownerId }
        : { kind: "team", id: binding.ownerId, name: "Team" },
    kind: binding.owner === "user" ? "personal" : "machine",
    sharingGeneration: binding.sharingGeneration,
    environmentId: binding.environmentId,
  };
}

async function setOwnership(
  client: QueryClient,
  next: HostOwnership,
): Promise<void> {
  cloudReads.ownership = next;
  await act(async () => {
    await client.refetchQueries({ queryKey: ["fake-ownership", next.hostId] });
  });
}

/** Waits for a binding answer newer than `after`, then confirms it is current. */
async function waitForBinding(
  view: PersistentPanel,
  after: number,
): Promise<void> {
  await view.afterBindingSuccess(after);
  const state = view.queryClient.getQueryState(
    hostEnvironmentBindingQueryKey("host-a", cloudReads.viewerId),
  );
  expect(state?.status).toBe("success");
  expect(state?.fetchStatus).toBe("idle");
}

function mountBound(hostId: string, binding: Binding) {
  let current = binding;
  let hold = Promise.resolve();
  let entered = Promise.withResolvers<void>();
  const fixture = buildOverviewHostFixture({
    hostId,
    isLocalMachine: true,
    overrideHandlers: {
      "environment.host.read": async () => {
        entered.resolve();
        await hold;
        return {
          hostId: current.readHostId,
          environment: {
            environmentId: current.environmentId,
            ownerKind: current.owner,
            ownerId: current.ownerId,
            roomId: "room-a",
            label: "Environment",
          },
          explicit: current.explicit,
          enrolledByUserId: null,
          canUnbind: false,
          sharingGeneration: current.sharingGeneration,
        };
      },
      "environment.status": () =>
        environmentStatusFixture({
          principal: current.principal,
          reachability: current.reachability,
          bindingGeneration: current.generation,
        }),
    },
  });
  recordNegotiatedHostMethods(hostId, ALL_OVERVIEW_METHODS);
  recordNegotiatedHostManifest(hostId, {
    "environment.status": { major: 1, minor: 1 },
    "environment.host.read": { major: 1, minor: 1 },
  });
  hostBindingMock.current = bindingWith(fixture.client);
  const registered = { ...ownershipOf(binding), hostId };
  cloudReads.ownership = registered;
  scopeOverrides.current = {
    ...scopeFrom(hostId, fixture),
    host: hostScopeOptionFixture({
      hostId,
      kind: registered.kind,
      item: {
        ...sandboxHostListItemFixture(hostId, null, false),
        kind: registered.kind,
        owner: registered.owner,
      },
    }),
  };
  useSettingsEnvironmentPickStore.setState({
    pick:
      binding.owner === "user"
        ? PERSONAL_PICK
        : { kind: "team", environmentId: binding.environmentId },
  });
  return {
    /** The next binding read to be asked. */
    nextRead: (): Promise<void> => {
      entered = Promise.withResolvers<void>();
      return entered.promise;
    },
    /** Status answers `next` at once; the binding read parks until `until`. */
    change: (next: Binding, until: Promise<void>): Promise<void> => {
      current = next;
      hold = until;
      entered = Promise.withResolvers<void>();
      return entered.promise;
    },
  };
}

function hostRow(
  hostId: string,
  appliedVariable: string,
): EnvironmentHostRecordV12 {
  return {
    ...reachableHost,
    hostId,
    applied: [
      {
        itemKey: `variable:${appliedVariable}`,
        state: "applied",
        reason: null,
        at: 1,
      },
      {
        itemKey: "variable:PENDING_VAR",
        state: "received",
        reason: null,
        at: 1,
      },
    ],
  };
}

function named(secret: string, variable: string): EnvironmentAnswer {
  return {
    hosts: [hostRow("host-a", variable)],
    secrets: [secretRowFixture({ secretId: `id-${secret}`, name: secret })],
    removed: [],
  };
}

describe("<HostSettingsPanel /> Overview — Secrets on a bound computer", () => {
  it("distinguishes a failed read from an empty list after Retry", async () => {
    cloudReads.environments[PERSONAL.environmentId] = {
      hosts: [hostRow("host-a", "LOG_LEVEL")],
      secrets: [],
      removed: [],
    };
    cloudReads.namesFailures = 1;
    mountBound("host-a", PERSONAL);
    renderPanelPersistent();
    const pane = within(screen.getByTestId("host-overview-tab-panel-overview"));
    await pane.findByText("Couldn't load secrets and variables.");
    expect(pane.queryByText("No secrets listed.")).toBeNull();

    fireEvent.click(pane.getByRole("button", { name: "Retry" }));

    const names = await pane.findByRole("region", { name: "Secret names" });
    expect(within(names).getByText("No secrets listed.")).toBeTruthy();
    expect(pane.getByText("LOG_LEVEL")).toBeTruthy();
  });

  it("lists a Personal computer's live names on a visit, and shows none once its host row is gone", async () => {
    const personal: EnvironmentAnswer = {
      hosts: [hostRow("host-a", "LOG_LEVEL")],
      secrets: [
        secretRowFixture({
          secretId: "id-live",
          name: "LIVE_KEY",
          variables: ["LIVE_VAR"],
        }),
        secretRowFixture({
          secretId: "id-revoked",
          name: "REVOKED_KEY",
          revoked: true,
          variables: ["REVOKED_VAR"],
        }),
        secretRowFixture({
          secretId: "id-provider",
          name: "PROVIDER_KEY",
          kind: "provider",
          variables: ["PROVIDER_VAR"],
        }),
        secretRowFixture({
          secretId: "id-removed",
          name: "REMOVED_KEY",
          variables: ["REMOVED_VAR"],
        }),
      ],
      removed: [
        {
          id: "id-removed",
          name: "REMOVED_KEY",
          removal: {
            outcome: "destroyed",
            revokedAt: 1,
            destroyedAt: 2,
            targets: [],
          },
        },
      ],
    };
    cloudReads.environments["env-personal"] = personal;
    mountBound("host-a", PERSONAL);
    const view = renderPanelPersistent();
    const pane = screen.getByTestId("host-overview-tab-panel-overview");
    await within(pane).findByText("LIVE_KEY");
    // The settings row's Move and Details controls sit on this pane. The
    // names list itself still has no button: reading a name grants nothing.
    const names = within(pane).getByRole("region", { name: "Secret names" });
    expect(within(names).queryByRole("button")).toBeNull();
    for (const shown of [
      "Secret names",
      "Viewing these names doesn’t grant this host access.",
      "Applied variables",
      "LOG_LEVEL",
      "LIVE_VAR",
    ]) {
      expect(pane.textContent).toContain(shown);
    }
    for (const hidden of [
      "REVOKED_KEY",
      "REVOKED_VAR",
      "PROVIDER_KEY",
      "PROVIDER_VAR",
      "REMOVED_KEY",
      "REMOVED_VAR",
      "PENDING_VAR",
    ]) {
      expect(pane.textContent).not.toContain(hidden);
    }
    expect(cloudReads.requests).toEqual(["env-personal"]);
    expect(cloudReads.listRequests).toEqual(["env-personal"]);

    const body = screen.getByTestId("host-overview-tab-body");
    const sandbox: EnvironmentHostRecordV12 = {
      ...hostRow("host-a", "LOG_LEVEL"),
      kind: "sandbox",
    };
    for (const hosts of [[sandbox], []]) {
      const before = cloudReads.requests.length;
      cloudReads.environments["env-personal"] = { ...personal, hosts };
      await refetchCloud(view.queryClient, "env-personal");
      await within(body).findByText(
        "Secrets and variables are unavailable for this computer.",
      );
      for (const gone of ["LIVE_KEY", "LIVE_VAR", "LOG_LEVEL"]) {
        expect(body.textContent).not.toContain(gone);
      }
      expect(cloudReads.requests.slice(before)).toEqual([]);

      cloudReads.environments["env-personal"] = personal;
      await refetchCloud(view.queryClient, "env-personal");
      await within(body).findByText("LIVE_KEY");
    }
    cloudReads.authorized = false;
    view.rerender();
    expect(body.textContent).not.toContain("LIVE_KEY");
    expect(body.textContent).not.toContain("LOG_LEVEL");
  });

  describe("which secrets the computer has", () => {
    const NAMES_ONLY = "Viewing these names doesn’t grant this host access.";
    const REPORT = {
      set: "set-1",
      missing: [
        { secretId: "id-long", code: "too_large" as const },
        { secretId: "id-binary", code: "not_text" as const },
        { secretId: "id-broken", code: "unreadable" as const },
        { secretId: "id-other", code: null },
      ],
    };

    async function visit(): Promise<HTMLElement> {
      const secret = (
        name: string,
        computerRelease: SandboxSecretComputers["computerRelease"],
      ) => ({
        ...secretRowFixture({ secretId: `id-${name}`, name }),
        computerRelease,
      });
      cloudReads.environments["env-personal"] = {
        hosts: [hostRow("host-a", "LOG_LEVEL")],
        secrets: [
          secret("held", "released"),
          secret("long", "released"),
          secret("binary", "released"),
          secret("broken", "released"),
          secret("other", "released"),
          secret("reserved", "reserved_name"),
        ],
        removed: [],
      };
      mountBound("host-a", PERSONAL);
      renderPanelPersistent();
      const pane = screen.getByTestId("host-overview-tab-panel-overview");
      return within(pane).findByRole("region", { name: "Secret names" });
    }

    it.each([
      { server: "gives computers none", reach: false, report: REPORT },
      { server: "gives an older host none", reach: true, report: null },
      {
        server: "has given this computer none yet",
        reach: true,
        report: { set: null, missing: [] },
      },
    ])(
      "says what it said before while the server $server",
      async ({ reach, report }) => {
        cloudReads.reachComputers = reach;
        cloudReads.computerSecrets = report;
        const names = await visit();
        await within(names).findByText("held");
        expect(within(names).getByText(NAMES_ONLY)).toBeTruthy();
        expect(
          within(names).queryByTestId("secret-not-on-computer"),
        ).toBeNull();
      },
    );

    it("says why the computer lacks a secret, and stops saying names alone are here", async () => {
      cloudReads.reachComputers = true;
      cloudReads.computerSecrets = REPORT;
      const names = await visit();
      await within(names).findByText("held");
      expect(within(names).queryByText(NAMES_ONLY)).toBeNull();
      expect(
        within(names)
          .getAllByRole("listitem")
          .map((row) => row.textContent),
      ).toEqual([
        "held",
        "longNot on this computer: too long.",
        "binaryNot on this computer: not plain text.",
        "brokenNot on this computer: couldn't be read.",
        "otherNot on this computer.",
        "reservedSandboxes only: this name changes how programs run or where they send requests.",
      ]);
    });
  });

  it("rechecks cached ownership when the same Local computer moves to Personal", async () => {
    const before = { ...PERSONAL, principal: null };
    const moved = { ...PERSONAL, generation: 2, sharingGeneration: 2 };
    const bound = mountBound("host-a", before);
    cloudReads.ownership = { ...ownershipOf(before), environmentId: null };
    cloudReads.environments[PERSONAL.environmentId] = named(
      "LIVE_KEY",
      "LIVE_VAR",
    );
    const picks = useSettingsEnvironmentPickStore.getState();
    picks.setPick({ kind: "local", hostId: "host-a", hostName: "Computer" });
    const view = renderPanelPersistent();
    const ownership = view.queryClient.getQueryCache().find({
      queryKey: ["fake-ownership", "host-a"],
      exact: true,
    });
    await expect(ownership?.promise).resolves.toEqual(cloudReads.ownership);
    expect(screen.queryByTestId("host-overview-tab-secrets")).toBeNull();

    const read = bound.change(moved, Promise.resolve());
    cloudReads.ownership = ownershipOf(moved);
    act(() => {
      refreshComputerPlacementReads(view.queryClient, "host-a");
      picks.setPickUnprompted(PERSONAL_PICK);
    });
    await read;
    await screen.findByText("LIVE_KEY");
    expect(cloudReads.ownershipReads).toBe(2);
    expect(cloudReads.requests).toEqual([PERSONAL.environmentId]);
  });

  it("reads a team computer's own environment, and drops Secrets when the page moves to an unbound host", async () => {
    cloudReads.environments["env-team"] = named("TEAM_KEY", "TEAM_VAR");
    mountBound("host-a", TEAM);
    const view = renderPanelPersistent();
    const pane = screen.getByTestId("host-overview-tab-panel-overview");
    await within(pane).findByText("TEAM_KEY");
    expect(pane.textContent).toContain("TEAM_VAR");

    mountBound("host-b", {
      ...PERSONAL,
      readHostId: "host-b",
      principal: null,
    });
    view.rerender();
    await screen.findByTestId("host-settings-source");
    expect(screen.queryByTestId("host-overview-tab-secrets")).toBeNull();
    expect(activeTabTestId()).toBe("host-overview-tab-overview");
  });

  describe("after the same computer's environment changes", () => {
    async function visitTeam() {
      cloudReads.environments = {
        "env-team": named("TEAM_KEY", "TEAM_VAR"),
        "env-team-b": named("BETA_KEY", "BETA_VAR"),
      };
      const bound = mountBound("host-a", TEAM);
      viewOwnedBy(teamOwner(TEAM));
      const view = renderPanelPersistent();
      const body = screen.getByTestId("host-overview-tab-body");
      await within(body).findByText("TEAM_KEY");
      return { bound, view, body, seen: cloudReads.requests.length };
    }

    function expectOldNamesWithheld(body: HTMLElement, seen: number): void {
      for (const old of ["TEAM_KEY", "TEAM_VAR"]) {
        expect(body.textContent).not.toContain(old);
      }
      expect(cloudReads.requests.slice(seen)).not.toContain("env-team");
    }

    it("withholds the old names through a held binding read, then shows the new environment's", async () => {
      const { bound, view, body, seen } = await visitTeam();
      const arrival = Promise.withResolvers<void>();
      const entered = bound.change(TRANSFERRED, arrival.promise);
      await setOwnership(view.queryClient, ownershipOf(TRANSFERRED));
      viewOwnedBy(teamOwner(TRANSFERRED));
      view.rerender();
      await entered;
      expectOldNamesWithheld(body, seen);

      arrival.resolve();
      await within(body).findByText("BETA_KEY");
      expect(body.textContent).toContain("BETA_VAR");
      expect(body.textContent).not.toContain("TEAM_KEY");
    });

    it("withholds the names when only the binding generation moves, until a fresh binding read answers", async () => {
      const { bound, view, body } = await visitTeam();
      const arrival = Promise.withResolvers<void>();
      const entered = bound.change({ ...TEAM, generation: 2 }, arrival.promise);
      act(() => {
        void view.queryClient.invalidateQueries({
          queryKey: hostQueryKeys.method<HostRpcRegistry, "environment.status">(
            "host-a",
            "environment.status",
            {},
          ),
        });
      });
      await entered;
      expect(body.textContent).not.toContain("TEAM_KEY");

      arrival.resolve();
      await within(body).findByText("TEAM_KEY");
    });

    it("rejects a fresh binding that still names the previous owner", async () => {
      const { view, body, seen, bound } = await visitTeam();
      const after = view.bindingSuccesses();
      const entered = bound.change(TEAM, Promise.resolve());
      viewOwnedBy(teamOwner(TRANSFERRED));
      view.rerender();
      await entered;
      await waitForBinding(view, after);
      expectOldNamesWithheld(body, seen);
    });

    it("recovers after a cancelled binding read without any ownership or generation change", async () => {
      const { bound, view, body, seen } = await visitTeam();
      const queryKey = hostEnvironmentBindingQueryKey(
        "host-a",
        cloudReads.viewerId,
      );
      const arrival = Promise.withResolvers<void>();
      const first = bound.change(TEAM, arrival.promise);
      act(() => {
        void view.queryClient.invalidateQueries({ queryKey, exact: true });
      });
      await first;
      const reread = bound.nextRead();
      await act(() =>
        view.queryClient.cancelQueries({ queryKey, exact: true }),
      );
      await reread;
      expectOldNamesWithheld(body, seen);

      cloudReads.environments[TEAM.environmentId] = named(
        "CURRENT_KEY",
        "CURRENT_VAR",
      );
      arrival.resolve();
      await within(body).findByText("CURRENT_KEY");
      expect(body.textContent).toContain("CURRENT_VAR");
      expect(body.textContent).not.toContain("TEAM_KEY");
    });

    it("retries a failed ownership check and recovers without a remount", async () => {
      cloudReads.environments = { "env-team": named("TEAM_KEY", "TEAM_VAR") };
      cloudReads.ownershipFailures = 1;
      mountBound("host-a", TEAM);
      viewOwnedBy(teamOwner(TEAM));
      renderPanelPersistent();

      const retry = await screen.findByRole("button", {
        name: "Retry loading settings",
      });
      expect(
        screen.getByText("Couldn’t confirm the settings for this computer."),
      ).toBeTruthy();
      expect(screen.queryByTestId("host-overview-tab-secrets")).toBeNull();
      expect(cloudReads.requests).toEqual([]);

      fireEvent.click(retry);
      await within(screen.getByTestId("host-overview-tab-body")).findByText(
        "TEAM_KEY",
      );
      expect(cloudReads.ownershipReads).toBe(2);
    });

    it("refreshes ownership only once per newer binding and lets Retry resolve a persistent disagreement", async () => {
      const { bound, view, body, seen } = await visitTeam();
      const before = cloudReads.ownershipReads;
      const refresh = Promise.withResolvers<void>();
      const entered = Promise.withResolvers<void>();
      cloudReads.ownershipGate = { gate: refresh.promise, entered };
      const current = { ...TEAM, sharingGeneration: 2 };
      const read = bound.change(current, Promise.resolve());
      const queryKey = hostEnvironmentBindingQueryKey(
        "host-a",
        cloudReads.viewerId,
      );
      act(() => {
        void view.queryClient.invalidateQueries({ queryKey, exact: true });
      });
      await read;
      await entered.promise;
      expectOldNamesWithheld(body, seen);
      act(() => refresh.resolve());
      await screen.findByRole("button", { name: "Retry loading settings" });
      // Re-reading the same binding must not restart the ownership refresh.
      await act(() =>
        view.queryClient.invalidateQueries({ queryKey, exact: true }),
      );
      const retry = await screen.findByRole("button", {
        name: "Retry loading settings",
      });
      expectOldNamesWithheld(body, seen);
      expect(cloudReads.ownershipReads).toBe(before + 1);

      cloudReads.ownership = ownershipOf(current);
      fireEvent.click(retry);
      await within(body).findByText("TEAM_KEY");
      expect(cloudReads.ownershipReads).toBe(before + 2);
      expect(cloudReads.requests.slice(seen)).toEqual([TEAM.environmentId]);
    });

    it("keeps Secrets hidden after a binding failure until a manual retry succeeds", async () => {
      const { bound, view, body, seen } = await visitTeam();
      const failed = Promise.withResolvers<void>();
      const entered = bound.change({ ...TEAM, generation: 2 }, failed.promise);
      act(() => {
        void view.queryClient.invalidateQueries({
          queryKey: hostQueryKeys.method<HostRpcRegistry, "environment.status">(
            "host-a",
            "environment.status",
            {},
          ),
        });
      });
      await entered;
      failed.reject(new Error("binding read failed"));
      const retry = await screen.findByRole("button", {
        name: "Retry loading settings",
      });
      expectOldNamesWithheld(body, seen);
      expect(screen.queryByTestId("host-overview-tab-secrets")).toBeNull();

      const reread = bound.change(
        { ...TEAM, generation: 2 },
        Promise.resolve(),
      );
      fireEvent.click(retry);
      await reread;
      await within(body).findByText("TEAM_KEY");
    });

    it("waits for the computer, and offers no Retry, after a placement read its restart lost", async () => {
      const { bound, view, body, seen } = await visitTeam();
      const lost = Promise.withResolvers<void>();
      const entered = bound.change({ ...TEAM, generation: 2 }, lost.promise);
      act(() => {
        void view.queryClient.invalidateQueries({
          queryKey: hostQueryKeys.method<HostRpcRegistry, "environment.status">(
            "host-a",
            "environment.status",
            {},
          ),
        });
      });
      await entered;
      const cache = view.queryClient.getQueryCache();
      const binding = cache.find({
        queryKey: hostEnvironmentBindingQueryKey("host-a", cloudReads.viewerId),
      });
      const failed = Promise.withResolvers<void>();
      const unsubscribe = cache.subscribe((event) => {
        if (
          event.type === "updated" &&
          event.query === binding &&
          event.action.type === "error"
        ) {
          failed.resolve();
        }
      });
      vi.useFakeTimers();
      try {
        await act(async () => {
          lost.reject(
            new RetryableTransportError({
              replaySafetyFromKey: false,
              code: "RPC_ERROR",
              message: "The computer restarted.",
              requestId: "req-restart",
              method: "environment.host.read",
              fatalDetails: null,
            }),
          );
          await failed.promise;
          await vi.advanceTimersByTimeAsync(0);
        });
      } finally {
        unsubscribe();
        vi.useRealTimers();
      }
      expect(screen.queryByTestId("host-overview-tab-secrets")).toBeNull();
      expectOldNamesWithheld(body, seen);
      expect(
        screen.queryByRole("button", { name: "Retry loading settings" }),
      ).toBeNull();
    });

    it("refreshes names exactly once after a combined invalidation reconfirms membership", async () => {
      const { view, body } = await visitTeam();
      const gate = Promise.withResolvers<void>();
      const listStarted = Promise.withResolvers<void>();
      cloudReads.park = {
        environmentId: TEAM.environmentId,
        gate: gate.promise,
        entered: listStarted,
      };
      const namesMark = cloudReads.requests.length;
      const listMark = cloudReads.listRequests.length;
      act(() => {
        invalidateConfigurationReads(view.queryClient, TEAM.environmentId, [
          "environment.secrets.list",
        ]);
      });
      await listStarted.promise;
      expect(cloudReads.requests.slice(namesMark)).toEqual([]);
      expect(body.textContent).not.toContain("TEAM_KEY");

      gate.resolve();
      await within(body).findByText("TEAM_KEY");
      expect(cloudReads.requests.slice(namesMark)).toEqual([
        TEAM.environmentId,
      ]);
      expect(cloudReads.listRequests.slice(listMark)).toEqual([
        TEAM.environmentId,
      ]);
    });

    it("withholds the names at once when another team is picked while its membership is pending", async () => {
      const { bound, view, body, seen } = await visitTeam();
      const key = membershipKey(TRANSFERRED.environmentId);
      const destination = Promise.withResolvers<HostVariables | null>();
      const [cached] = cloudReads.environments[TRANSFERRED.environmentId].hosts;
      view.queryClient.setQueryData(key, selectedVariables(cached));
      const pending = view.queryClient.fetchQuery({
        queryKey: key,
        queryFn: () => destination.promise,
      });
      const bindingRead = bound.nextRead();
      const after = view.bindingSuccesses();
      act(() => {
        useSettingsEnvironmentPickStore
          .getState()
          .setPick({ kind: "team", environmentId: TRANSFERRED.environmentId });
      });
      expectOldNamesWithheld(body, seen);
      await bindingRead;
      await waitForBinding(view, after);
      const original = membershipKey(TEAM.environmentId);
      const before =
        view.queryClient.getQueryState(original)?.dataUpdateCount ?? 0;
      await refetchCloud(view.queryClient, TEAM.environmentId);
      expect(
        view.queryClient.getQueryState(original)?.dataUpdateCount,
      ).toBeGreaterThan(before);
      view.rerender();
      expect(view.queryClient.getQueryState(key)?.fetchStatus).toBe("fetching");
      expectOldNamesWithheld(body, seen);
      destination.resolve(null);
      await pending;
    });

    it.each([
      [
        "an owner that conflicts",
        { owner: { kind: "team", id: "team-b", name: "Team" } },
        false,
      ],
      ["an environment that conflicts", { environmentId: "env-team-b" }, false],
      [
        "a sharing generation ahead of the binding",
        { sharingGeneration: 2 },
        false,
      ],
      [
        "a sharing generation confirmed by the binding",
        { sharingGeneration: 2 },
        true,
      ],
    ] satisfies ReadonlyArray<
      readonly [string, Partial<HostOwnership>, boolean]
    >)(
      "withholds the names when the computer's own ownership read reports %s, with status and registry unchanged",
      async (_name, patch, recovers) => {
        const { bound, view, body, seen } = await visitTeam();
        const ownershipReads = cloudReads.ownershipReads;
        const arrival = Promise.withResolvers<void>();
        const entered = bound.change(
          recovers ? { ...TEAM, sharingGeneration: 2 } : TEAM,
          arrival.promise,
        );
        await setOwnership(view.queryClient, {
          ...ownershipOf(TEAM),
          ...patch,
        });
        await entered;
        expectOldNamesWithheld(body, seen);
        const membership = Promise.withResolvers<void>();
        const listStarted = Promise.withResolvers<void>();
        if (recovers) {
          cloudReads.park = {
            environmentId: TEAM.environmentId,
            gate: membership.promise,
            entered: listStarted,
          };
        }
        const after = view.bindingSuccesses();
        arrival.resolve();
        await waitForBinding(view, after);
        view.rerender();
        expect(cloudReads.ownershipReads).toBe(ownershipReads + 1);
        if (!recovers) {
          expectOldNamesWithheld(body, seen);
          if ("sharingGeneration" in patch) {
            const retry = await screen.findByRole("button", {
              name: "Retry loading settings",
            });
            const read = bound.change(
              { ...TEAM, sharingGeneration: 2 },
              Promise.resolve(),
            );
            fireEvent.click(retry);
            await read;
            await within(body).findByText("TEAM_KEY");
            expect(cloudReads.ownershipReads).toBe(ownershipReads + 1);
          }
          return;
        }
        await listStarted.promise;
        expectOldNamesWithheld(body, seen);
        membership.resolve();
        await within(body).findByText("TEAM_KEY");
      },
    );

    it("withholds the names while a refresh of the cached membership is parked or cancelled", async () => {
      const { view, body } = await visitTeam();
      const gate = Promise.withResolvers<void>();
      const entered = Promise.withResolvers<void>();
      cloudReads.park = {
        environmentId: "env-team",
        gate: gate.promise,
        entered,
      };
      const key = membershipKey("env-team");
      act(() => {
        void view.queryClient.invalidateQueries({ queryKey: key });
      });
      await entered.promise;
      expect(body.textContent).not.toContain("TEAM_KEY");

      await act(() => view.queryClient.cancelQueries({ queryKey: key }));
      expect(body.textContent).not.toContain("TEAM_KEY");
    });
  });

  it("sends no names retry while membership is held or conflicting, then exactly one read once it is reconfirmed", async () => {
    const retryDelayMs = 150;
    const environmentId = PERSONAL.environmentId;
    const answer = named("LIVE_KEY", "LIVE_VAR");
    cloudReads.environments[environmentId] = answer;
    cloudReads.namesFailures = 1;
    mountBound("host-a", PERSONAL);
    const namesKey = environmentCloudQuery(
      "environment.secrets.list",
      { environmentId },
      cloudReads.viewerId,
      ["overview", "host-a"],
    ).queryKey;
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    queryClient.setQueryDefaults(namesKey, {
      retry: 1,
      retryDelay: retryDelayMs,
    });
    vi.useFakeTimers();
    const advance = async (ms: number): Promise<void> => {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
    };
    render(
      <QueryClientProvider client={queryClient}>
        <RunnerHostProvider runnerHost={makeRunnerHost()}>
          <HostSettingsPanel />
        </RunnerHostProvider>
      </QueryClientProvider>,
    );
    try {
      // Overview mounts the inventory on open, so the names read starts
      // without a Secrets tab click.
      await advance(10);
      expect(queryClient.getQueryState(namesKey)).toMatchObject({
        fetchFailureCount: 1,
        fetchStatus: "fetching",
      });
      expect(cloudReads.requests).toEqual([environmentId]);

      expect(screen.getByText("Loading secrets and variables…")).toBeTruthy();

      // The retry is pending. Hold the membership refresh across it.
      const gate = Promise.withResolvers<void>();
      const entered = Promise.withResolvers<void>();
      cloudReads.park = { environmentId, gate: gate.promise, entered };
      const refresh = queryClient.invalidateQueries({
        queryKey: membershipKey(environmentId),
      });
      await act(() => entered.promise);
      cloudReads.park = null;
      await advance(3 * retryDelayMs);
      expect(cloudReads.requests).toEqual([environmentId]);

      // The refresh answers with a conflicting sandbox row.
      cloudReads.environments[environmentId] = {
        ...answer,
        hosts: [{ ...hostRow("host-a", "LIVE_VAR"), kind: "sandbox" }],
      };
      gate.resolve();
      await act(() => refresh);
      await advance(3 * retryDelayMs);
      const body = screen.getByTestId("host-overview-tab-body");
      expect(body.textContent).toContain(
        "Secrets and variables are unavailable for this computer.",
      );
      expect(cloudReads.requests).toEqual([environmentId]);

      // Reconfirmed as a computer: the read goes out again, once.
      cloudReads.environments[environmentId] = answer;
      await refetchCloud(queryClient, environmentId);
      await advance(3 * retryDelayMs);
      expect(body.textContent).toContain("LIVE_KEY");
      expect(cloudReads.requests).toEqual([environmentId, environmentId]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("starts no inventory reads while the kind resolves or a sandbox wakes with an old report", async () => {
    const hostId = "host-a";
    const environmentId = PERSONAL.environmentId;
    mountBound(hostId, PERSONAL);
    scopeOverrides.current = {
      ...scopeOverrides.current,
      host: hostScopeOptionFixture({
        hostId,
        isLocalMachine: false,
        registered: false,
        kind: null,
      }),
    };
    const view = renderPanelPersistent();
    const key = membershipKey(environmentId);
    view.queryClient.setQueryDefaults(key, { gcTime: Infinity });
    const report = (variable: string, at: number): void => {
      const row: EnvironmentHostRecordV12 = {
        ...hostRow(hostId, variable),
        kind: "sandbox",
        lastReportedAt: at,
      };
      cloudReads.environments[environmentId] = {
        ...named("LIVE_KEY", variable),
        hosts: [row],
      };
      view.queryClient.setQueryData(key, selectedVariables(row));
    };
    report("OLD_VAR", 1);
    await waitForBinding(view, 0);
    view.rerender();
    expect(screen.queryByTestId("host-overview-tab-secrets")).toBeNull();

    const showSandbox = (
      state: "suspended" | "awake",
      resolved: boolean,
    ): void => {
      scopeOverrides.current = {
        ...scopeOverrides.current,
        host: hostScopeOptionFixture({
          hostId,
          isLocalMachine: false,
          kind: "sandbox",
          item: {
            ...sandboxHostListItemFixture(hostId, state, false),
            owner: { kind: "user", id: PERSONAL.ownerId },
          },
          sandbox: {
            state,
            registryState: state,
            frozen: false,
            teamOwned: false,
            ownerKind: "user",
            summary: resolved
              ? sandboxSummaryFixture({
                  hostId,
                  environmentId,
                  state,
                  phase: "ready",
                  lastTransitionAt: state === "awake" ? 2 : 1,
                })
              : null,
          },
        }),
      };
      view.rerender();
    };
    showSandbox("suspended", false);
    await selectHostOverviewTab("secrets");
    const pane = screen.getByTestId("host-overview-tab-panel-overview");
    expect(pane.textContent).not.toContain("OLD_VAR");
    showSandbox("suspended", true);
    showSandbox("awake", true);
    expect(within(pane).getByTestId("sandbox-card-secrets")).toBeTruthy();
    expect(pane.textContent).not.toContain("OLD_VAR");
    report("NEW_VAR", 3);
    view.rerender();
    expect(pane.textContent).not.toContain("NEW_VAR");
    expect(pane.textContent).not.toContain("LIVE_KEY");
    expect(cloudReads.listRequests).toEqual([]);
    expect(cloudReads.requests).toEqual([]);
  });

  it.each([
    ["a Personal host with no principal", { ...PERSONAL, principal: null }],
    ["a read for another host", { ...PERSONAL, readHostId: "host-other" }],
    ["a team binding that is not explicit", { ...TEAM, explicit: false }],
    ["a reconnecting binding", { ...PERSONAL, reachability: "reconnecting" }],
  ] satisfies ReadonlyArray<readonly [string, Binding]>)(
    "keeps Secrets and Costs off for %s",
    async (_name, binding) => {
      mountBound("host-a", binding);
      const view = renderPanelPersistent();
      await waitForBinding(view, 0);
      view.rerender();
      expect(screen.queryByTestId("host-overview-tab-secrets")).toBeNull();
      expect(screen.queryByTestId("host-overview-tab-costs")).toBeNull();
    },
  );
});

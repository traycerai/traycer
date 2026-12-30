import { useShellLocalPlaneAdmission } from "@/hooks/auth/use-shell-local-plane-admission";
import { plainTextPromptContent } from "@traycer-clients/shared/epic/plain-text-content";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { epic1Chat } from "@/lib/drafts/__tests__/epic-1-chat";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { createAuthServiceTestFixture } from "@/lib/auth/__tests__/auth-service-test-support";
import {
  deviceSignIn,
  expectedStored,
  installFetch,
  okWithProfile,
} from "@/lib/auth/__tests__/auth-service-lifecycle.fixture";
import type { AuthService } from "@/lib/auth/auth-service";
import { useAuthStore } from "@/stores/auth/auth-store";
import { localHostCredential } from "@/lib/host/test-support/local-host-credential";
// Same boundaries as `host-overview-tabs.test.tsx`: the scoped stream binding,
// `useHostScope` and `@/lib/host`'s `useHostBinding` are mocked so the page
// renders without a host runtime, and everything below the page is real.
vi.mock("@/components/settings/host-scope/use-scoped-stream-binding", () => ({
  useScopedStreamBinding: () => null,
}));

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
    readonly getLocalEntry: () => { readonly hostId: string } | null;
    readonly getLocalHostId: () => string | null;
    readonly list: () => Promise<readonly []>;
    readonly findById: (hostId: string) => HostDirectoryEntry | null;
    readonly onChange: (listener: () => void) => {
      readonly dispose: () => void;
    };
  };
}
const hostBindingMock = vi.hoisted((): { current: HostBindingMock | null } => ({
  current: null,
}));
vi.mock("../../../../../../desktop/src/electron-main/app/logger", () => ({
  log: vi.fn(),
}));
let authService: AuthService | null = null;
vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return {
    ...actual,
    useAuthService: () => authService,
    useHostBinding: () => hostBindingMock.current,
  };
});

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    message: vi.fn(),
  },
}));

import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  afterEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
  type Mock,
} from "vitest";
import { HELD_PREVIOUS_ACCOUNT } from "../../../../../../shared/test-fixtures/previous-account";
import type { HostInstallRecord } from "@traycer/protocol/config/installation-records";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import type { HostGetInstallationInfoResponseV11 } from "@traycer/protocol/host/maintenance/index";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type {
  CliInstallManifestSnapshot,
  IHostManagement,
} from "@traycer-clients/shared/platform/runner-host";
import {
  hostLeaseFixture,
  hostScopeOptionFixture,
} from "@/components/settings/host-scope/host-scope-fixture";
import type { HostLeaseSnapshot } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import { buildHostScopeOptions } from "@/components/settings/host-scope/host-scope-model";
import {
  deriveHostScopeStatus,
  hostReadsAway,
  isHostScopeUsable,
} from "@/components/settings/host-scope/host-scope-status";
import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";
import {
  agentSessionFixture,
  sandboxHostListItemFixture,
  sandboxOperationFixture,
  sandboxSummaryFixture,
  terminalSessionFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import type { ResponseOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostRpcRegistry } from "@/lib/host";
import { MINIMUM_HOST_VERSION } from "@traycer-clients/shared/host-client/minimum-host-version";
import { hostListItemToDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import { HostSettingsPanel } from "@/components/settings/panels/host-settings-panel";
import { formatInstallDate } from "@/components/settings/panels/host-settings-panel-model";
import { hostQueryKeys } from "@/lib/query-keys";
import { formatSettingsDate } from "@/lib/settings/settings-date";
import {
  buildOverviewHostFixture,
  buildOverviewManagement,
  hostUpdateAttempt,
  openHostHeaderMenu,
  overviewHostDirectoryFixture,
  parkedHostStatus,
  selectHostOverviewTab,
  type OverviewHostFixture,
} from "@/components/settings/panels/__tests__/host-overview-test-support";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import {
  armSettingsOpenIntent,
  resetSettingsOpenIntentForTests,
} from "@/stores/tabs/settings-open-intent-store";

const OVERVIEW_METHODS = [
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

const SERVICE_METHODS = [
  "host.service.status",
  "host.service.register",
  "host.service.deregister",
] as const;

const HOST_ID = "8f14e45fceea167a5a36dedd4bea2543c9a2";
const HOST_NAME = "Build Box";
const NOW_MS = Date.parse("2026-09-24T12:00:00Z");
const THREE_HOURS_MS = 3 * 60 * 60 * 1000;

const UPGRADE_COMMAND = "brew upgrade traycer";

function registryItem(overrides: Partial<HostListItem>): HostListItem {
  return {
    hostId: HOST_ID,
    displayName: null,
    platform: "darwin-arm64",
    kind: "personal",
    publicKey: "pk",
    createdAt: "2026-03-03T12:00:00Z",
    status: {
      connectivity: "connectable",
      viewerReachability: "unknown",
      clientCloud: "ok",
      updateState: "current",
      appVersion: "1.5.0",
      lastSeenAt: null,
    },
    updatePolicy: "manual",
    ...overrides,
  };
}

function cliManifest(
  withUpgrade: boolean,
): Promise<CliInstallManifestSnapshot> {
  return Promise.resolve({
    version: "1.4.0",
    installedAt: "2026-09-01T00:00:00Z",
    binaryPath: "/opt/homebrew/bin/traycer",
    source: "homebrew",
    pendingUpgrade: null,
    packageManagerUpgrade: withUpgrade
      ? {
          source: "homebrew",
          installedVersion: "1.3.0",
          bundledVersion: "1.4.0",
          upgradeCommand: UPGRADE_COMMAND,
          recordedAt: "2026-09-20T00:00:00Z",
        }
      : null,
  });
}

function installRecord(
  version: string,
  runtimeVersion: string | null,
): HostInstallRecord {
  return {
    installId: "install-1",
    version,
    runtimeVersion,
    platform: "darwin",
    arch: "arm64",
    installedAt: "2026-08-10T00:00:00Z",
    source: { kind: "registry", value: version },
    archiveSha256: "a".repeat(64),
    signatureVerifiedAt: "2026-08-10T00:00:00Z",
    signatureKeyId: "key-1",
    sizeBytes: 1024,
    executablePath: `/tmp/traycer/${version}/host`,
    executableSha256: "b".repeat(64),
  };
}

function managed(
  record: HostInstallRecord,
): HostGetInstallationInfoResponseV11 {
  return {
    status: "managed",
    installRecord: record,
    stagedRecord: null,
    cliManifest: null,
  };
}

interface Mounted {
  readonly queryClient: QueryClient;
  /** Draws the page again, for a scope that changed under it. */
  readonly rerender: () => void;
}

/** Mounts the page against whatever `scopeOverrides` / `hostBindingMock` say. */
function mount(management: IHostManagement | null): Mounted {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  const runnerHost = new MockRunnerHost({
    signInUrl: "https://example.invalid/signin",
    authnBaseUrl: "https://example.invalid",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
    ...(management === null ? {} : { hostManagement: management }),
  });
  const page = (): ReactElement => (
    <QueryClientProvider client={queryClient}>
      <RunnerHostProvider runnerHost={runnerHost}>
        <HostSettingsPanel />
      </RunnerHostProvider>
    </QueryClientProvider>
  );
  const { rerender } = render(page());
  return { queryClient, rerender: () => rerender(page()) };
}

function bindingWith(fixture: OverviewHostFixture): HostBindingMock {
  return {
    hostClient: fixture.client,
    directory: overviewHostDirectoryFixture(),
  };
}

interface ReadyOptions {
  readonly isLocalMachine: boolean;
  readonly item: HostListItem | null;
  readonly fixture: OverviewHostFixture;
  readonly methods: readonly string[];
}

/** A reachable host: a ready scope over a real in-memory client. */
function setReadyScope(options: ReadyOptions): void {
  recordNegotiatedHostMethods(HOST_ID, options.methods);
  hostBindingMock.current = bindingWith(options.fixture);
  scopeOverrides.current = {
    host: hostScopeOptionFixture({
      hostId: HOST_ID,
      name: HOST_NAME,
      isLocalMachine: options.isLocalMachine,
      registered: true,
      connectable: true,
      isActive: true,
      item: options.item,
    }),
    hostId: HOST_ID,
    status: "ready",
    client: options.fixture.client,
    nowMs: NOW_MS,
  };
}

/** A host with no route: unreachable or connecting, and no client. */
function setRoutelessScope(options: {
  readonly status: "unreachable" | "connecting";
  readonly isLocalMachine: boolean;
  readonly item: HostListItem | null;
}): void {
  hostBindingMock.current = null;
  scopeOverrides.current = {
    host: hostScopeOptionFixture({
      hostId: HOST_ID,
      name: HOST_NAME,
      isLocalMachine: options.isLocalMachine,
      registered: true,
      connectable: false,
      item: options.item,
    }),
    hostId: HOST_ID,
    status: options.status,
    client: null,
    nowMs: NOW_MS,
  };
}

function pinSandbox(sandbox: {
  readonly state: "awake";
  readonly frozen: boolean;
  readonly summary: SandboxSummary;
  readonly teamOwned: boolean;
}): void {
  const host = scopeOverrides.current.host;
  if (typeof host !== "object" || host === null) {
    throw new Error("expected the selected host fixture");
  }
  scopeOverrides.current = {
    ...scopeOverrides.current,
    host: { ...host, kind: "sandbox", sandbox },
  };
}

function fixtureFor(
  isLocalMachine: boolean,
  overrides: Parameters<typeof buildOverviewHostFixture>[0]["overrideHandlers"],
  installation: HostGetInstallationInfoResponseV11 | undefined,
): OverviewHostFixture {
  return buildOverviewHostFixture({
    hostId: HOST_ID,
    isLocalMachine,
    effectiveName: HOST_NAME,
    installation,
    overrideHandlers: overrides,
  });
}

/**
 * A clipboard whose writes the test can read. jsdom has none, and the copy
 * buttons write through `navigator.clipboard.writeText`.
 */
function stubClipboard(): ClipboardWriteMock {
  const writeText = vi.fn((_value: string) => Promise.resolve());
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText },
    configurable: true,
  });
  return writeText;
}

type ClipboardWriteMock = Mock<(value: string) => Promise<void>>;

function details(): HTMLElement {
  return screen.getByTestId("host-overview-details");
}

const UNSUPPORTED = `${HOST_NAME} is running a version that doesn't support this yet. Update it and this comes back on its own.`;

const initialInnerWidth = window.innerWidth;
const initialClipboard = Object.getOwnPropertyDescriptor(
  navigator,
  "clipboard",
);

afterEach(() => {
  cleanup();
  if (initialClipboard === undefined) {
    Reflect.deleteProperty(navigator, "clipboard");
  } else {
    Object.defineProperty(navigator, "clipboard", initialClipboard);
  }
  resetNegotiatedManifests();
  resetSettingsOpenIntentForTests();
  authService?.dispose();
  authService = null;
  scopeOverrides.current = {};
  hostBindingMock.current = null;
  window.innerWidth = initialInnerWidth;
});

describe("Overview ▸ Host details — what the account knows", () => {
  it("shows Host ID and Added, copies the full id, and repeats nothing the header says", async () => {
    const item = registryItem({});
    setReadyScope({
      isLocalMachine: false,
      item,
      fixture: fixtureFor(
        false,
        undefined,
        managed(installRecord("1.5.0", "1.5.0")),
      ),
      methods: [...OVERVIEW_METHODS, ...SERVICE_METHODS],
    });
    mount(null);
    await selectHostOverviewTab("overview");

    await within(details()).findByTestId("settings-host-installed");
    expect(
      within(details()).getByTestId("host-overview-about-added").textContent,
    ).toBe(formatSettingsDate(Date.parse(item.createdAt), false));
    expect(
      within(details()).getByTestId("host-overview-about-host-id").textContent,
    ).toBe("8f14e45f…c9a2");
    expect(details().textContent).not.toContain("1.5.0");
    expect(details().textContent).not.toContain("arm64");

    const writeText = stubClipboard();
    fireEvent.click(
      within(details()).getByRole("button", { name: "Copy host ID" }),
    );
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(HOST_ID);
    });
  });

  it("shows the whole Host ID to a keyboard on its copy button", async () => {
    setReadyScope({
      isLocalMachine: false,
      item: registryItem({}),
      fixture: fixtureFor(
        false,
        undefined,
        managed(installRecord("1.5.0", "1.5.0")),
      ),
      methods: [...OVERVIEW_METHODS, ...SERVICE_METHODS],
    });
    mount(null);
    await selectHostOverviewTab("overview");

    act(() => {
      within(details()).getByRole("button", { name: "Copy host ID" }).focus();
    });
    expect((await screen.findByRole("tooltip")).textContent).toContain(HOST_ID);
  });

  it("copies a computer's facts from the menu for support", async () => {
    setReadyScope({
      isLocalMachine: false,
      item: registryItem({}),
      fixture: fixtureFor(
        false,
        undefined,
        managed(installRecord("1.5.0", "1.5.0")),
      ),
      methods: [...OVERVIEW_METHODS, ...SERVICE_METHODS],
    });
    mount(null);
    await selectHostOverviewTab("overview");
    await within(details()).findByTestId("settings-host-installed");

    const writeText = stubClipboard();
    await openHostHeaderMenu();
    fireEvent.click(screen.getByTestId("host-overview-copy-diagnostics"));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledTimes(1);
    });
    expect(JSON.parse(String(writeText.mock.calls[0][0]))).toMatchObject({
      hostId: HOST_ID,
      install: { version: "1.5.0" },
    });
  });

  it("shows the last-seen time once, in the header, and keeps what the account knows", async () => {
    setRoutelessScope({
      status: "unreachable",
      isLocalMachine: false,
      item: registryItem({}),
    });
    const host = scopeOverrides.current.host;
    if (typeof host !== "object" || host === null) {
      throw new Error("expected the selected host fixture");
    }
    scopeOverrides.current = {
      ...scopeOverrides.current,
      host: {
        ...host,
        health: {
          state: "offline",
          label: "Offline",
          detail: "last seen 3h ago",
          tone: "idle",
        },
      },
    };
    mount(null);
    await selectHostOverviewTab("overview");

    expect(screen.getByTestId("host-identity-health").textContent).toBe(
      "Offline",
    );
    expect(screen.getAllByText(/last seen/i)).toHaveLength(1);
    expect(
      within(details()).getByTestId("host-overview-about-host-id"),
    ).toBeTruthy();
    expect(
      within(details()).getByTestId("host-overview-about-added"),
    ).toBeTruthy();
    expect(screen.getByTestId("host-overview-running").textContent).toContain(
      "Not known while offline",
    );
  });

  it("still reads while the host is connecting, beside the loading shape", async () => {
    setRoutelessScope({
      status: "connecting",
      isLocalMachine: false,
      item: registryItem({}),
    });
    mount(null);
    await selectHostOverviewTab("overview");

    expectWaitingDetails();
  });

  it("leaves out Added for a host the account has no record of", async () => {
    setReadyScope({
      isLocalMachine: false,
      item: null,
      fixture: fixtureFor(false, undefined, undefined),
      methods: [...OVERVIEW_METHODS, ...SERVICE_METHODS],
    });
    mount(null);
    await selectHostOverviewTab("overview");

    // The host's own answer renders, so the absence is not a blank card.
    expect(
      await within(details()).findByText(
        "From a checkout or an unpacked tree, so there is no install record",
      ),
    ).toBeTruthy();
    expect(screen.queryByTestId("host-overview-about-added")).toBeNull();
  });

  it.each(["connecting", "unreachable"] as const)(
    "keeps a sandbox's size while it is %s",
    async (status) => {
      // The header's destroy confirmation reads the runtime binding. A routeless
      // scope has no client of its own; a binding that still names a client is
      // what the page has in the app.
      setRoutelessScope({
        status,
        isLocalMachine: false,
        item: registryItem({}),
      });
      hostBindingMock.current = bindingWith(
        fixtureFor(false, undefined, undefined),
      );
      pinSandbox({
        state: "awake",
        frozen: false,
        teamOwned: false,
        summary: sandboxSummaryFixture({ hostId: HOST_ID }),
      });
      mount(null);
      await selectHostOverviewTab("overview");

      expect(
        within(details()).getByTestId("host-overview-size").textContent,
      ).toContain("2 vCPU · 4 GB memory · 20 GB disk");
      expect(
        within(details()).getByTestId("host-overview-about-added"),
      ).toBeTruthy();
      expect(screen.queryByTestId("host-overview-service")).toBeNull();
    },
  );
});

/** What a host that is about to answer shows: its account's facts, and a wait. */
function expectWaitingDetails(): void {
  expect(
    within(details()).getByTestId("host-overview-about-added"),
  ).not.toBeNull();
  expect(within(details()).getByTestId("host-scope-connecting")).not.toBeNull();
  expect(
    within(details()).queryByTestId("host-overview-installation-missing"),
  ).toBeNull();
  expect(within(details()).queryByTestId("host-overview-service")).toBeNull();
}

describe("Overview ▸ Running", () => {
  type HostStatus = ResponseOfMethod<HostRpcRegistry, "host.status">;

  function statusNaming(agent: string): HostStatus {
    return {
      ...parkedHostStatus(hostUpdateAttempt({}), false, 0),
      updateOperation: null,
      updateTransaction: null,
      sessions: {
        agents: [agentSessionFixture({ name: agent })],
        terminals: [terminalSessionFixture({ name: "make watch" })],
      },
    };
  }

  it("shows nothing from a sandbox's previous wake while its new one answers", async () => {
    const next = Promise.withResolvers<HostStatus>();
    let answer: () => Promise<HostStatus> = () =>
      Promise.resolve(statusNaming("Planner"));
    const fixture = fixtureFor(
      false,
      { "host.status": () => answer() },
      undefined,
    );
    const wokenAt = (at: number): void => {
      setReadyScope({
        isLocalMachine: false,
        item: registryItem({}),
        fixture,
        methods: OVERVIEW_METHODS,
      });
      pinSandbox({
        state: "awake",
        frozen: false,
        teamOwned: false,
        summary: sandboxSummaryFixture({
          hostId: HOST_ID,
          operation: sandboxOperationFixture({
            at,
            fromState: "suspended",
            state: "awake",
          }),
        }),
      });
    };
    wokenAt(NOW_MS);
    const { rerender } = mount(null);
    await selectHostOverviewTab("running");
    expect(await screen.findByText("Planner")).toBeTruthy();

    answer = () => next.promise;
    wokenAt(NOW_MS + THREE_HOURS_MS);
    rerender();
    expect(screen.queryByText("Planner")).toBeNull();

    next.resolve(statusNaming("Builder"));
    expect(await screen.findByText("Builder")).toBeTruthy();
  });

  it("counts what the host's status names on Overview, and lists it on its own tab", async () => {
    const fixture = fixtureFor(
      false,
      { "host.status": () => statusNaming("Planner") },
      undefined,
    );
    setReadyScope({
      isLocalMachine: false,
      item: registryItem({}),
      fixture,
      methods: OVERVIEW_METHODS,
    });
    mount(null);
    await selectHostOverviewTab("overview");

    const row = screen.getByTestId("host-overview-running");
    await waitFor(() => {
      expect(row.textContent).toContain("1 waiting · 1 terminal");
    });
    expect(screen.queryByText("Planner")).toBeNull();

    fireEvent.click(row);
    const running = screen.getByTestId("host-overview-tab-panel-running");
    expect(running.getAttribute("data-state")).toBe("active");
    expect(within(running).getByText("Planner")).toBeTruthy();
    expect(within(running).getByText("make watch")).toBeTruthy();
  });
});

describe("Overview of a host the list shows offline", () => {
  const ASKED_ONLINE = ["host.status", "host.previousAccount.read"];

  interface OfflineCase {
    readonly kind: string;
    readonly scopeOf: (up: boolean) => {
      readonly item: HostListItem;
      readonly sandboxes: readonly SandboxSummary[];
    };
    /** Asked by Settings while offline, not by this page. */
    readonly askedAnyway: readonly string[];
    readonly asked: readonly string[];
  }

  function offlineFixture(): OverviewHostFixture {
    recordNegotiatedHostMethods(HOST_ID, [
      ...OVERVIEW_METHODS,
      ...SERVICE_METHODS,
      "environment.status",
      "host.previousAccount.read",
    ]);
    return fixtureFor(
      false,
      {
        "environment.status": () => environmentStatusFixture({}),
        "host.previousAccount.read": () => HELD_PREVIOUS_ACCOUNT,
      },
      undefined,
    );
  }

  /** The scope the app derives for `item`, from the same lists it reads. */
  function scopeListed(options: {
    readonly item: HostListItem;
    readonly sandboxes: readonly SandboxSummary[];
    readonly isLocalMachine: boolean;
    readonly fixture: OverviewHostFixture;
    /** This app's own lease; `null` before the authority attaches. */
    readonly lease: HostLeaseSnapshot | null;
  }): HostScopeOption {
    const { item, fixture, lease } = options;
    const [host] = buildHostScopeOptions({
      leases: lease === null ? [] : [lease],
      authorityAttached: lease !== null,
      directory: [
        hostListItemToDirectoryEntry(item, "wss://relay.example.test"),
      ],
      registry: [item],
      localHostId: options.isLocalMachine ? HOST_ID : null,
      activeHostId: null,
      localService: undefined,
      localPlatform: null,
      hasLiveSession: () => false,
      localHostSettingUp: false,
      localHostTerminalRunNote: null,
      sandboxes: options.sandboxes,
      sandboxListFailed: false,
      nowMs: Date.now(),
    });
    const status = deriveHostScopeStatus({
      isFollowing: false,
      host,
      vanishedHostId: null,
      overrideClient: fixture.client,
      hasRequestAuthority: true,
      listsResolved: true,
      listedOffline: hostReadsAway(host, lease),
      awaitsFirstListing: false,
    });
    // The page can reach the host through the binding whatever the list says.
    hostBindingMock.current = bindingWith(fixture);
    scopeOverrides.current = {
      host,
      status,
      client: isHostScopeUsable(status) ? fixture.client : null,
      nowMs: NOW_MS,
    };
    return host;
  }

  /**
   * `item` as the list has it. Seen moments ago, so an offline one is inside
   * the hours in which the transport would still dial it.
   */
  function listed(item: HostListItem, up: boolean): HostListItem {
    return {
      ...item,
      status: {
        ...item.status,
        connectivity: up ? "connectable" : "offline",
        appVersion: MINIMUM_HOST_VERSION,
        lastSeenAt: new Date().toISOString(),
      },
    };
  }

  it.each<OfflineCase>([
    {
      kind: "sandbox",
      scopeOf: (up: boolean) => {
        const state = up ? "awake" : "suspended";
        return {
          item: listed(sandboxHostListItemFixture(HOST_ID, state, false), up),
          sandboxes: [sandboxSummaryFixture({ hostId: HOST_ID, state })],
        };
      },
      askedAnyway: [],
      asked: ASKED_ONLINE,
    },
    {
      kind: "computer",
      scopeOf: (up: boolean) => ({
        item: listed(registryItem({}), up),
        sandboxes: [],
      }),
      // Every Settings page asks each computer which environment it is in.
      askedAnyway: ["environment.status"],
      asked: ASKED_ONLINE,
    },
  ])(
    "asks a $kind only once it is online, with the page still open",
    async ({ scopeOf, askedAnyway, asked }) => {
      const fixture = offlineFixture();
      scopeListed({
        ...scopeOf(false),
        isLocalMachine: false,
        fixture,
        lease: null,
      });
      const { rerender, queryClient } = mount(null);
      await selectHostOverviewTab("overview");
      // The page waits only for its reads, so a late request has gone out too
      // once the one Settings makes has answered and none is in flight.
      await waitFor(() => {
        expect(fixture.requestedMethods()).toEqual(
          expect.arrayContaining([...askedAnyway]),
        );
        expect(queryClient.isFetching()).toBe(0);
      });
      expect(
        fixture
          .requestedMethods()
          .filter((method) => !askedAnyway.includes(method)),
      ).toEqual([]);

      scopeListed({
        ...scopeOf(true),
        isLocalMachine: false,
        fixture,
        lease: null,
      });
      rerender();
      expect(
        await screen.findByText(/^Previous account's settings are still on/),
      ).toBeTruthy();
      await waitFor(() => {
        expect(fixture.requestedMethods()).toEqual(
          expect.arrayContaining([...asked]),
        );
      });
    },
  );

  it("still asks a computer the account lists as reachable and this app cannot reach", async () => {
    const fixture = offlineFixture();
    const host = scopeListed({
      item: listed(registryItem({}), true),
      sandboxes: [],
      isLocalMachine: false,
      fixture,
      lease: hostLeaseFixture(HOST_ID, { reason: "offline" }),
    });
    expect(host.health.state).toBe("offline");
    expect(host.item?.status.connectivity).toBe("connectable");

    mount(null);
    await selectHostOverviewTab("overview");
    expect(
      await screen.findByText(/^Previous account's settings are still on/),
    ).toBeTruthy();
  });

  it("still asks this computer's own host", async () => {
    const fixture = offlineFixture();
    scopeListed({
      item: listed(registryItem({}), false),
      sandboxes: [],
      isLocalMachine: true,
      fixture,
      lease: null,
    });
    mount(null);
    expect(
      await screen.findByText(/^Previous account's settings are still on/),
    ).toBeTruthy();
  });
});

describe("Overview ▸ Host details — the install record", () => {
  function readyRemote(
    overrides: Parameters<typeof fixtureFor>[1],
    installation: HostGetInstallationInfoResponseV11 | undefined,
    methods: readonly string[],
  ): void {
    setReadyScope({
      isLocalMachine: false,
      item: registryItem({}),
      fixture: fixtureFor(false, overrides, installation),
      methods,
    });
  }

  it.each<{
    readonly when: string;
    readonly overrides: Parameters<typeof fixtureFor>[1];
    readonly without: string | null;
    readonly words: string;
  }>([
    {
      when: "the read is pending",
      overrides: {
        "host.getInstallationInfo": () => new Promise<never>(() => undefined),
      },
      without: null,
      words: "Reading…",
    },
    {
      when: "the host has no record",
      overrides: undefined,
      without: null,
      words:
        "From a checkout or an unpacked tree, so there is no install record",
    },
    {
      when: "the read failed",
      overrides: {
        "host.getInstallationInfo": () =>
          Promise.reject(new Error("transport down")),
      },
      without: null,
      words: "Couldn't be read",
    },
    {
      when: "the host doesn't support the read",
      overrides: undefined,
      without: "host.getInstallationInfo",
      words: UNSUPPORTED,
    },
  ])("says why there is none while $when", async (testCase) => {
    readyRemote(
      testCase.overrides,
      { status: "unmanaged" },
      [...OVERVIEW_METHODS, ...SERVICE_METHODS].filter(
        (method) => method !== testCase.without,
      ),
    );
    mount(null);
    await selectHostOverviewTab("overview");

    await waitFor(() => {
      expect(
        screen.getByTestId("host-overview-installation-missing").textContent,
      ).toBe(testCase.words);
    });
    expect(screen.queryByTestId("settings-host-installed")).toBeNull();
  });

  it("keeps the record it has after a failed refetch", async () => {
    let installationReads = 0;
    readyRemote(
      {
        "host.getInstallationInfo": () => {
          installationReads += 1;
          return installationReads === 1
            ? Promise.resolve(managed(installRecord("1.5.0", "1.5.0")))
            : Promise.reject(new Error("transport down"));
        },
      },
      undefined,
      [...OVERVIEW_METHODS, ...SERVICE_METHODS],
    );
    const mounted = mount(null);
    await selectHostOverviewTab("overview");

    const installed = await screen.findByTestId("settings-host-installed");
    const words = installed.textContent;
    await act(async () => {
      await mounted.queryClient.invalidateQueries({
        predicate: (query) =>
          hostQueryKeys.matchesMethodOnAnyHost(
            query.queryKey,
            "host.getInstallationInfo",
          ),
      });
    });

    await waitFor(() => {
      expect(installationReads).toBe(2);
    });
    expect(screen.getByTestId("settings-host-installed").textContent).toBe(
      words,
    );
    expect(
      screen.queryByTestId("host-overview-installation-missing"),
    ).toBeNull();
  });

  it("says when, from where and that it is verified, and a Build only when it differs from what runs", async () => {
    readyRemote(undefined, managed(installRecord("20260924-stamp", "1.5.0")), [
      ...OVERVIEW_METHODS,
      ...SERVICE_METHODS,
    ]);
    mount(null);
    await selectHostOverviewTab("overview");

    const day = formatInstallDate("2026-08-10T00:00:00Z");
    expect(
      (await screen.findByTestId("settings-host-installed")).textContent,
    ).toBe(`${day}, from the registry`);
    expect(screen.getByTestId("settings-host-install-build").textContent).toBe(
      "20260924-stamp",
    );
    expect(screen.getByTestId("settings-host-verification").textContent).toBe(
      day,
    );
  });

  it("shows no Build when the record's version IS what runs", async () => {
    readyRemote(undefined, managed(installRecord("1.5.0", "1.5.0")), [
      ...OVERVIEW_METHODS,
      ...SERVICE_METHODS,
    ]);
    mount(null);
    await selectHostOverviewTab("overview");

    await screen.findByTestId("settings-host-installed");
    expect(screen.queryByTestId("settings-host-install-build")).toBeNull();
  });

  it("reads an unsigned local build as unsigned", async () => {
    readyRemote(
      undefined,
      managed({
        ...installRecord("1.5.0", "1.5.0"),
        signatureKeyId: "local-file:unsigned",
      }),
      [...OVERVIEW_METHODS, ...SERVICE_METHODS],
    );
    mount(null);
    await selectHostOverviewTab("overview");

    expect(
      (await screen.findByTestId("settings-host-verification")).textContent,
    ).toBe("Unsigned local build");
  });

  it("shortens the SHA-256 and copies the whole digest", async () => {
    readyRemote(undefined, managed(installRecord("1.5.0", null)), [
      ...OVERVIEW_METHODS,
      ...SERVICE_METHODS,
    ]);
    mount(null);
    await selectHostOverviewTab("overview");

    const sha = await screen.findByTestId("settings-host-install-sha256");
    expect(sha.textContent).toBe("aaaaaaaa…aaaa");
    const writeText = stubClipboard();
    fireEvent.click(screen.getByRole("button", { name: "Copy SHA-256" }));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith("a".repeat(64));
    });
  });
});

describe("Overview ▸ Host details — the background service", () => {
  it("renders the registration, its manifest line and both repair verbs", async () => {
    setReadyScope({
      isLocalMachine: false,
      item: registryItem({}),
      fixture: fixtureFor(false, undefined, undefined),
      methods: [...OVERVIEW_METHODS, ...SERVICE_METHODS],
    });
    mount(null);
    await selectHostOverviewTab("overview");

    const service = await screen.findByTestId("host-overview-service");
    await waitFor(() => {
      expect(
        within(service).getByTestId("host-overview-service-manifest")
          .textContent,
      ).toBe("/tmp/ai.traycer.host.plist");
    });
    expect(
      within(service).getByTestId("host-overview-service-description")
        .textContent,
    ).not.toBe("");
    expect(
      within(service).getByTestId("host-overview-service-register"),
    ).not.toBeNull();
    expect(
      within(service).getByTestId("host-overview-service-deregister"),
    ).not.toBeNull();
    // A registered service is not something to attend to.
    expect(screen.queryByTestId("host-overview-attention")).toBeNull();
  });

  it("offers sign-in for this computer only until its sign-in recovers", async () => {
    const computer = localHostCredential(HOST_ID);
    setReadyScope({
      isLocalMachine: true,
      item: registryItem({}),
      fixture: fixtureFor(true, undefined, undefined),
      methods: OVERVIEW_METHODS,
    });
    const { rerender } = mount(null);
    await selectHostOverviewTab("overview");
    const attention = () =>
      screen.queryByRole("region", { name: "Needs attention" });
    expect(attention()).toBeNull();
    for (const state of ["missing", "team-unavailable", "active"] as const) {
      computer.report(state, false);
      expect(attention()).toBeNull();
    }
    computer.report("needs-reauth", null);
    expect(attention()).toBeNull();
    computer.report("needs-reauth", true);
    expect(attention()).toBeNull();
    computer.report("needs-reauth", false);
    const row = within(screen.getByRole("region", { name: "Needs attention" }));
    expect(
      row.getByText("This computer needs you to sign in again"),
    ).toBeTruthy();
    expect(
      row.getByText("Documents can't load or sync here until you do."),
    ).toBeTruthy();
    computer.report("active", false);
    expect(attention()).toBeNull();
    computer.report("needs-reauth", false);
    expect(attention()).toBeTruthy();
    for (const owner of [
      { kind: "team", id: "team", name: "Team" },
      { kind: "user", id: "another-user" },
    ] as const) {
      computer.local.mockReturnValue({
        ...mockLocalHostEntry,
        hostId: HOST_ID,
        owner,
      });
      rerender();
      expect(attention()).toBeNull();
    }
    computer.local.mockReturnValue(mockLocalHostEntry);
    rerender();
    expect(attention()).toBeNull();
    computer.local.mockReturnValue(null);
    rerender();
    expect(attention()).toBeNull();
  });

  it("leaves the local warning off another computer and a sandbox", async () => {
    const computer = localHostCredential(HOST_ID);
    computer.report("needs-reauth", false);
    setReadyScope({
      isLocalMachine: true,
      item: registryItem({}),
      fixture: fixtureFor(true, undefined, undefined),
      methods: OVERVIEW_METHODS,
    });
    const { rerender } = mount(null);
    await selectHostOverviewTab("overview");
    expect(screen.getByRole("button", { name: "Sign in again" })).toBeTruthy();
    setReadyScope({
      isLocalMachine: false,
      item: registryItem({}),
      fixture: fixtureFor(false, undefined, undefined),
      methods: OVERVIEW_METHODS,
    });
    rerender();
    expect(screen.queryByText("Sign in again")).toBeNull();
    pinSandbox({
      state: "awake",
      frozen: false,
      teamOwned: false,
      summary: sandboxSummaryFixture({ hostId: HOST_ID }),
    });
    rerender();
    expect(screen.queryByText("Sign in again")).toBeNull();
  });

  it("starts device sign-in from Overview, restores a denied login and saves a new one", async () => {
    const restoreFetch = installFetch(okWithProfile);
    onTestFinished(restoreFetch);
    const { service, host } = createAuthServiceTestFixture();
    authService = service;
    await service.start();
    await deviceSignIn(service, host, "original");
    const context = service.getRequestContextProvider().current();
    const address = epic1Chat("chat");
    const words = plainTextPromptContent("Unsent");
    const drafts = useComposerDraftStore.getState();
    drafts.setSnapshot(address, words, null);
    const canvas = useEpicCanvasStore.getState();
    canvas.openEpicTabWithId("tab-a", "epic-1", "Alpha");
    canvas.openEpicTabWithId("tab-b", "epic-2", "Beta");
    onTestFinished(() => {
      useEpicCanvasStore.setState(canvas, true);
      useComposerDraftStore.setState(drafts, true);
      useAuthStore.getState().setSignedOut();
    });
    const computer = localHostCredential(HOST_ID);
    setReadyScope({
      isLocalMachine: true,
      item: registryItem({}),
      fixture: fixtureFor(true, undefined, undefined),
      methods: OVERVIEW_METHODS,
    });
    computer.report("needs-reauth", false);
    mount(null);
    await selectHostOverviewTab("overview");
    const { result: shell } = renderHook(useShellLocalPlaneAdmission);
    const launch = async () => {
      fireEvent.click(screen.getByRole("button", { name: "Sign in again" }));
      await waitFor(() => expect(service.getDeviceProgress()).not.toBeNull());
      expect(useAuthStore.getState().status).toBe("signing-in");
      expect(shell.current.admitted).toBe(false);
    };
    await launch();
    act(() => host.deviceFlow.emitResult({ kind: "denied" }));
    expect(useAuthStore.getState().status).toBe("signed-in");
    expect(shell.current.admitted).toBe(true);
    expect(service.getCurrentSessionSnapshot().token).toBe("original");
    await launch();
    act(() =>
      host.deviceFlow.emitResult({
        kind: "authorized",
        token: "replacement",
        refreshToken: "replacement-refresh",
      }),
    );
    await waitFor(() =>
      expect(useAuthStore.getState().status).toBe("signed-in"),
    );
    expect(shell.current.admitted).toBe(true);
    expect(await host.tokenStore.get()).toEqual(
      expectedStored("replacement", "replacement-refresh"),
    );
    expect(service.getRequestContextProvider().current()).toBe(context);
    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(address)]?.content,
    ).toEqual(words);
    expect(useEpicCanvasStore.getState().openTabOrder).toEqual([
      "tab-a",
      "tab-b",
    ]);
  });

  it("keeps Register alongside sign-in and drops only sign-in on account switch", async () => {
    const computer = localHostCredential(HOST_ID);
    setReadyScope({
      isLocalMachine: true,
      item: registryItem({}),
      fixture: fixtureFor(
        true,
        {
          "host.service.status": () => ({
            outcome: "ok" as const,
            state: "not-installed" as const,
            label: "ai.traycer.host",
            manifestPath: "/tmp/ai.traycer.host.plist",
          }),
        },
        undefined,
      ),
      methods: [...OVERVIEW_METHODS, ...SERVICE_METHODS],
    });
    computer.report("needs-reauth", false);
    mount(null);
    await selectHostOverviewTab("overview");
    const section = within(
      await screen.findByTestId("host-overview-attention"),
    );
    expect(
      await section.findByRole("button", { name: "Register" }),
    ).toBeTruthy();
    expect(section.getByRole("button", { name: "Sign in again" })).toBeTruthy();
    act(() =>
      useAuthStore.setState({
        contextMetadata: { userId: "other", username: "other" },
      }),
    );
    expect(screen.queryByText("Sign in again")).toBeNull();
    expect(section.getByRole("button", { name: "Register" })).toBeTruthy();
    computer.report("needs-reauth", false);
    act(() =>
      useAuthStore.setState({
        contextMetadata: { userId: "user-1", username: "user-1" },
      }),
    );
    expect(screen.queryByText("Sign in again")).toBeNull();
  });

  it("asks for attention when nothing is registered, with the one Register there", async () => {
    let registers = 0;
    setReadyScope({
      isLocalMachine: false,
      item: registryItem({}),
      fixture: fixtureFor(
        false,
        {
          "host.service.status": () => ({
            outcome: "ok" as const,
            state: "not-installed" as const,
            label: "ai.traycer.host",
            manifestPath: "/tmp/ai.traycer.host.plist",
          }),
          "host.service.register": () => {
            registers += 1;
            return { outcome: "ok" as const };
          },
        },
        undefined,
      ),
      methods: [...OVERVIEW_METHODS, ...SERVICE_METHODS],
    });
    mount(null);
    await selectHostOverviewTab("overview");

    const attention = await screen.findByTestId("host-overview-attention");
    expect(attention.textContent).toContain(
      `Traycer won't start when you sign in to ${HOST_NAME}`,
    );
    // It leads the page.
    expect(
      attention.compareDocumentPosition(
        screen.getByTestId("host-overview-core-card"),
      ) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
    expect(screen.getAllByRole("button", { name: "Register" })).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Deregister" })).toBeNull();

    fireEvent.click(
      within(attention).getByRole("button", { name: "Register" }),
    );
    const dialog = await screen.findByTestId("confirm-destructive-dialog");
    expect(dialog.textContent).toContain(
      "Register this host's background service?",
    );
    expect(registers).toBe(0);
    fireEvent.click(within(dialog).getByRole("button", { name: "Register" }));
    await waitFor(() => expect(registers).toBe(1));
  });

  it("says a host without host.service.status does not support it", async () => {
    setReadyScope({
      isLocalMachine: false,
      item: registryItem({}),
      fixture: fixtureFor(false, undefined, undefined),
      methods: [...OVERVIEW_METHODS],
    });
    mount(null);
    await selectHostOverviewTab("overview");

    const service = await screen.findByTestId("host-overview-service");
    expect(service.textContent).toBe(UNSUPPORTED);
    expect(
      within(service).queryByTestId("host-overview-service-description"),
    ).toBeNull();
    expect(
      within(service).queryByTestId("host-overview-service-register"),
    ).toBeNull();
    expect(
      within(service).queryByTestId("host-overview-service-deregister"),
    ).toBeNull();
    expect(
      within(service).queryByTestId("host-overview-service-manifest"),
    ).toBeNull();
  });
});

describe("Updates — the command-line tools dot follows the CLI manifest query", () => {
  function readyLocal(): void {
    setReadyScope({
      isLocalMachine: true,
      item: registryItem({}),
      fixture: fixtureFor(true, undefined, undefined),
      methods: [...OVERVIEW_METHODS, ...SERVICE_METHODS],
    });
  }

  it("shows the dot and the group together, and drops BOTH when a refetch finds the tools current", async () => {
    let withUpgrade = true;
    const manifestRead = vi.fn(() => cliManifest(withUpgrade));
    const management = buildOverviewManagement({ cliManifest: manifestRead });
    readyLocal();
    const { queryClient } = mount(management);
    await selectHostOverviewTab("updates");

    const trigger = screen.getByTestId("host-overview-tab-updates");
    const dot = await within(trigger).findByTestId(
      "host-overview-installation-dot",
    );
    expect(dot.textContent).toBe(" (command-line tools need an upgrade)");
    const group = await within(
      screen.getByTestId("host-overview-tab-panel-updates"),
    ).findByTestId("host-overview-command-line-tools");
    expect(group.textContent).toContain("Command-line tools");
    expect(
      within(group).getByTestId("settings-host-package-manager-upgrade-command")
        .textContent,
    ).toBe(UPGRADE_COMMAND);
    expect(
      within(group).getByRole("button", { name: "Copy upgrade command" }),
    ).not.toBeNull();
    // ONE query serves both readers: the dot and the group share a cache
    // entry, so mounting both did not read the manifest twice.
    expect(manifestRead).toHaveBeenCalledTimes(1);

    withUpgrade = false;
    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: ["runner.host.cliManifest"],
      });
    });

    await waitFor(() => {
      expect(screen.queryByTestId("host-overview-installation-dot")).toBeNull();
    });
    expect(screen.queryByTestId("host-overview-command-line-tools")).toBeNull();
    expect(manifestRead).toHaveBeenCalledTimes(2);
  });

  it("shows neither dot nor group while the manifest records no upgrade", async () => {
    const manifestRead = vi.fn(() => cliManifest(false));
    readyLocal();
    mount(buildOverviewManagement({ cliManifest: manifestRead }));
    await selectHostOverviewTab("overview");

    await waitFor(() => {
      expect(manifestRead).toHaveBeenCalled();
    });
    await screen.findByTestId("host-overview-service");
    expect(screen.queryByTestId("host-overview-installation-dot")).toBeNull();
    expect(screen.queryByTestId("host-overview-command-line-tools")).toBeNull();
  });

  it("gives a remote host neither, and never reads the manifest, even when this machine's bridge holds an upgrade", async () => {
    const manifestRead = vi.fn(() => cliManifest(true));
    setReadyScope({
      isLocalMachine: false,
      item: registryItem({}),
      fixture: fixtureFor(false, undefined, undefined),
      methods: [...OVERVIEW_METHODS, ...SERVICE_METHODS],
    });
    mount(buildOverviewManagement({ cliManifest: manifestRead }));
    await selectHostOverviewTab("overview");

    // The tab has rendered its host groups, so the absences are not "not yet".
    await screen.findByTestId("host-overview-service");
    expect(screen.queryByTestId("host-overview-installation-dot")).toBeNull();
    expect(screen.queryByTestId("host-overview-command-line-tools")).toBeNull();
    expect(manifestRead).not.toHaveBeenCalled();
  });

  it("keeps the group on this computer's stopped host: it is a bridge fact, not a host read", async () => {
    setRoutelessScope({
      status: "unreachable",
      isLocalMachine: true,
      item: registryItem({}),
    });
    mount(
      buildOverviewManagement({ cliManifest: vi.fn(() => cliManifest(true)) }),
    );
    await selectHostOverviewTab("updates");

    expect(
      await within(
        screen.getByTestId("host-overview-tab-panel-updates"),
      ).findByTestId("host-overview-command-line-tools"),
    ).not.toBeNull();
    expect(
      within(screen.getByTestId("host-overview-tab-updates")).getByTestId(
        "host-overview-installation-dot",
      ),
    ).not.toBeNull();
  });

  it("on a phone, rides the Updates option of the section select and its trigger once selected", async () => {
    window.innerWidth = 500;
    readyLocal();
    armSettingsOpenIntent({
      section: "host",
      resetToGeneral: false,
      tab: "updates",
      draft: null,
      hostId: null,
    });
    mount(
      buildOverviewManagement({ cliManifest: vi.fn(() => cliManifest(true)) }),
    );

    const select = await screen.findByRole("combobox", { name: "Section" });
    // Selected: the value shown in the trigger carries the dot.
    expect(
      await within(select).findByTestId("host-overview-installation-dot"),
    ).not.toBeNull();

    await userEvent.setup().click(select);
    const option = await screen.findByRole("option", { name: /Updates/ });
    expect(
      within(option).getByTestId("host-overview-installation-dot"),
    ).not.toBeNull();
    // Only the Updates option carries it.
    const others = screen
      .getAllByRole("option")
      .filter((candidate) => candidate !== option);
    for (const other of others) {
      expect(
        within(other).queryByTestId("host-overview-installation-dot"),
      ).toBeNull();
    }
  });
});

describe("Overview ▸ Host details — a host restarting to finish an update", () => {
  const RESTARTING: HostScopeOption["health"] = {
    state: "restarting",
    label: "Restarting…",
    detail: "Expected restart — reconnecting.",
    tone: "idle",
  };

  it("waits in the loading shape while the scope has no route", async () => {
    setRoutelessScope({
      status: "unreachable",
      isLocalMachine: false,
      item: registryItem({}),
    });
    scopeOverrides.current = {
      ...scopeOverrides.current,
      host: hostScopeOptionFixture({
        hostId: HOST_ID,
        name: HOST_NAME,
        isLocalMachine: false,
        registered: true,
        connectable: false,
        item: registryItem({}),
        health: RESTARTING,
      }),
    };
    mount(null);
    await selectHostOverviewTab("overview");

    expectWaitingDetails();
  });

  it("waits in the loading shape, not stale host groups, while the scope still reads ready", async () => {
    setReadyScope({
      isLocalMachine: false,
      item: registryItem({}),
      fixture: fixtureFor(false, undefined, undefined),
      methods: [...OVERVIEW_METHODS, ...SERVICE_METHODS],
    });
    scopeOverrides.current = {
      ...scopeOverrides.current,
      host: hostScopeOptionFixture({
        hostId: HOST_ID,
        name: HOST_NAME,
        isLocalMachine: false,
        registered: true,
        connectable: true,
        isActive: true,
        item: registryItem({}),
        health: RESTARTING,
      }),
    };
    mount(null);
    await selectHostOverviewTab("overview");

    expectWaitingDetails();
  });
});

describe("a host that can't answer", () => {
  it("shows nothing read from the host, and no wait for it", async () => {
    setRoutelessScope({
      status: "unreachable",
      isLocalMachine: false,
      item: registryItem({}),
    });
    mount(null);
    await selectHostOverviewTab("overview");

    expect(
      within(details()).getByTestId("host-overview-about-host-id"),
    ).toBeTruthy();
    expect(
      screen.queryByTestId("host-overview-installation-missing"),
    ).toBeNull();
    expect(screen.queryByTestId("host-overview-service")).toBeNull();
    expect(screen.queryByTestId("host-scope-connecting")).toBeNull();
  });

  it("keeps Remove from account in the menu, and it opens its confirmation", async () => {
    setRoutelessScope({
      status: "unreachable",
      isLocalMachine: false,
      item: registryItem({}),
    });
    mount(null);

    fireEvent.click(
      within(await openHostHeaderMenu()).getByRole("menuitem", {
        name: "Remove from account…",
      }),
    );
    const dialog = await screen.findByTestId("confirm-destructive-dialog");
    expect(dialog.textContent).toContain(
      `Remove ${HOST_NAME} from this account?`,
    );
  });

  it("keeps Remove Traycer in the menu of this computer's stopped host", async () => {
    setRoutelessScope({
      status: "unreachable",
      isLocalMachine: true,
      item: registryItem({}),
    });
    mount(buildOverviewManagement({}));

    const remove = within(await openHostHeaderMenu()).getByRole("menuitem", {
      name: `Remove Traycer from ${HOST_NAME}…`,
    });
    expect(remove.hasAttribute("data-disabled")).toBe(false);
    expect(remove.getAttribute("aria-disabled")).not.toBe("true");
  });
});

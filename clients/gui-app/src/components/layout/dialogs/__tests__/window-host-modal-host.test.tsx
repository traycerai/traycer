import { WINDOWS_HOST_REOPEN_REQUIRED } from "@traycer-clients/shared/platform/runner-host";
import { NO_SERVING_PEER_DECISION } from "@traycer-clients/shared/host-client/host-rpc-routing";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
  type Mock,
} from "vitest";
import {
  createHostTokenSource,
  createMemoryHostTokenPersistence,
  type HostTokenSource,
} from "@traycer-clients/shared/auth/host-token-source";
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
import { useEffect, useRef, type ReactNode } from "react";
import { toast } from "sonner";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  HOST_UPDATE_SERVICE_DISABLED_MESSAGE,
  SERVICE_TASK_NOT_OWNED_MESSAGE,
} from "@traycer-clients/shared/platform/host-service-notices";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { StreamAuthRevalidator } from "@traycer-clients/shared/auth/bearer-revalidator";
import {
  CLIENT_CAPABILITY_NOBODY_SIGNED_IN_V1,
  type FatalErrorDetails,
} from "@traycer/protocol/framework/ws-protocol";
import type { StreamCloseReason } from "@traycer/protocol/host-transport/stream-session";
import { isReopenableHostStreamClose } from "@traycer-clients/shared/host-client/host-connection-reconnect-engine";
import {
  MockRunnerHost,
  MockTraycerCli,
} from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import {
  FakeNativeWebSocket,
  liveBearer,
  newProvider,
  sentFramesOfKind,
  signIn,
  USER_A,
} from "@traycer-clients/shared/test-fixtures/dial-gate-harness";
import { HostRuntime } from "@traycer-clients/shared/host-client/host-runtime";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  isRemoteHostDirectoryEntry,
  type RemoteHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import { remoteEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import type {
  ITraycerCli,
  IHostManagement,
  HostControllerStatus,
  MutationLaneStatus,
} from "@traycer-clients/shared/platform/runner-host";
import {
  SELECTION_AUTHORITY_CONTRACT_VERSION,
  type HostLeaseSnapshot,
} from "@traycer-clients/shared/host-selection/selection-authority-contract";
import {
  createFakeAuthorityClock,
  createTestAuthority,
  fleetHost,
  type TestAuthority,
} from "@traycer-clients/shared/host-selection/__tests__/selection-authority-harness";
import { createInProcessSelectionAuthorityClient } from "@traycer-clients/shared/host-selection/in-process-selection-authority";
import { silentAuthorityLog } from "@traycer-clients/shared/host-selection/selection-authority-engine";
import type { HostDoorState } from "@traycer-clients/shared/host-transport/host-door-state";
import type { IHostMessenger } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  hasReadyRemoteSession,
  retireAllRemoteSessions,
} from "@traycer-clients/shared/host-transport/remote/index";
import { FakeRelayHost } from "@traycer-clients/shared/host-transport/remote/__tests__/fake-relay-host";
import {
  admitTaggedLoopbackOpen,
  admitTaggedRemoteOpen,
  CURRENT_PACKAGED_HOST_ADMISSION_FIXTURE,
  TAGGED_HOST_ADMISSION_FIXTURES,
} from "@traycer-clients/shared/test-fixtures/tagged-host-admission";
import { RemoteMuxTestPeer } from "@traycer-clients/shared/host-transport/__tests__/remote-mux-test-peer";
import type {
  IStreamWebSocketFactory,
  StreamWebSocketLike,
} from "@traycer-clients/shared/host-transport/ws-stream-factory";
import type { SelectionKernelSnapshot } from "@traycer-clients/shared/host-selection/selection-evidence-kernel";
import { AuthService } from "@/lib/auth/auth-service";
import { HostDirectoryService } from "@/lib/host/host-directory-service";
import { HostCompatibilityProvider } from "@/lib/host/compatibility-provider";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import {
  buildHostStreamClient,
  useHostStreamClientBindingFor,
} from "@/hooks/host/use-host-stream-client-for";
import { resetHostStreamClientCacheForTest } from "@/lib/host/host-stream-client-cache";
import { setWebApp } from "@/lib/mobile-app";
import { useNoHostAnswersLeftToPage } from "@/stores/host/no-host-answers-store";
import { WindowHostModalHost } from "@/components/layout/dialogs/window-host-modal-host";
import { HostUpdateBanner } from "@/components/home/host-update-banner";
import { SignOutConfirmDialog } from "@/components/auth/sign-out-confirm-dialog";
import {
  HostReadinessControllerContext,
  type DefaultHostReadinessPresentation,
  type HostReadinessController,
  type SurfaceReadiness,
} from "@/components/layout/host-readiness-controller-context";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import {
  clearHostDoorState,
  hostNobodySignedIn,
  hostDoorStateFor,
  noteHostDoorState,
  useHostDoorStateStore,
} from "@/stores/host/host-door-state-store";
import {
  createDoorAwareRetryingMessenger,
  DEFAULT_TRANSPORT_RETRY_POLICY,
} from "@traycer-clients/shared/host-transport/retrying-messenger";
import { poolSessionPresence } from "@traycer-clients/shared/host-transport/remote/pool-session-presence";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSignOutConfirmStore } from "@/stores/auth/sign-out-confirm-store";
import { useWhatsNewStore } from "@/stores/onboarding/whats-new-store";
import { setMobileApp } from "@/lib/mobile-app";
import { onHostDoorRetry } from "@/lib/host/host-door-retry";
import { appHostDoorObserver } from "@/lib/host/host-door-observer";
import { buildRuntimeHostMessenger } from "@/lib/host/host-messenger";
import { SandboxTileStateFrame } from "@/components/hosts/sandbox-tile-state-frame";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { useHoldNobodySignedInSession } from "@/hooks/host/use-hold-nobody-signed-in-session";
import { REMOTE_SESSION_LINGER_MS } from "@traycer/protocol/host-transport/remote/config";
import { useHostReadRefusal } from "@/components/settings/host-scope/use-host-read-refusal";
import { RemoteSession } from "@traycer/protocol/host-transport/remote/session";
import type { HostDoorStateKind } from "@traycer-clients/shared/host-transport/host-door-state";
import { appLogger } from "@/lib/logger";
import { DoorClearStatusRead } from "@/components/host/door-clear-status-read";
import { environmentStatusQueryOptions } from "@/hooks/environment/use-registered-host-environment-statuses";
import { queryKeys } from "@/lib/query-keys";
import { HostRuntimeContext } from "@/lib/host/runtime";
import { MINIMUM_HOST_VERSION } from "@traycer-clients/shared/host-client/minimum-host-version";
import { HostRuntimeProvider } from "@/lib/host";
import { transportEvidenceRelay } from "@/lib/host/transport-evidence";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import { installAuthValidationFetch } from "../../../../../__tests__/test-browser-apis";

class PoolConfiguredAdmissionRunnerHost extends MockRunnerHost {
  override readonly poolBaseUrl = "wss://pool.test/v1/session";

  constructor() {
    super({
      signInUrl: "https://auth.traycer.invalid/sign-in",
      authnBaseUrl: "http://localhost:5005",
      localHost: null,
      hosts: [],
      workspaceFolderPickerPaths: undefined,
      hasLocalHost: false,
      traycerCli: undefined,
    });
  }
}

const signOutRound2Harness = vi.hoisted(() => ({
  signOut: vi.fn<() => Promise<boolean>>(() => Promise.resolve(false)),
}));
const narrationRound2Harness = vi.hoisted(() => ({
  teamMembershipRequired: false,
  nextInstanceId: 0,
  activeInstanceId: 0,
}));
const remoteSocketFactoryHarness = vi.hoisted(() => {
  const harness: { delegate: IStreamWebSocketFactory | null } = {
    delegate: null,
  };
  return harness;
});
const clientIdentityHarness = vi.hoisted(() => ({
  compatibilityEpoch: 3,
  appVersion: "1.5.0" as string | null,
}));

vi.mock(
  "@traycer-clients/shared/host-transport/whatwg-stream-ws-factory",
  async (load) => {
    const actual =
      await load<
        typeof import("@traycer-clients/shared/host-transport/whatwg-stream-ws-factory")
      >();
    return {
      ...actual,
      createWhatwgStreamWebSocketFactory: () => {
        const original = actual.createWhatwgStreamWebSocketFactory();
        const factory: IStreamWebSocketFactory = {
          create: (url, priority) => {
            const delegate = remoteSocketFactoryHarness.delegate;
            return delegate === null
              ? original.create(url, priority)
              : delegate.create(url, priority);
          },
        };
        return factory;
      },
    };
  },
);

vi.mock("sonner", async (load) => {
  const actual = await load<typeof import("sonner")>();
  const callableToast = vi.fn(actual.toast);
  return { ...actual, toast: Object.assign(callableToast, actual.toast) };
});

vi.mock("@/lib/host/runtime", async (load) => {
  const actual = await load<typeof import("@/lib/host/runtime")>();
  // One object, as production builds its auth service once per binding: a new
  // one per call would re-create every revalidator built from it each render.
  const harnessAuthService = {
    prepareSignOut: () => signOutRound2Harness.signOut,
  };
  return {
    ...actual,
    useHostBinding: () =>
      actual.useHostBinding() ?? { auth: harnessAuthService },
    useAuthService: () => harnessAuthService,
  };
});

vi.mock("@/lib/host/client-identity", async (load) => {
  const actual = await load<typeof import("@/lib/host/client-identity")>();
  return {
    ...actual,
    getGuiClientIdentity: () => ({
      kind: "desktop" as const,
      compatibilityEpoch: clientIdentityHarness.compatibilityEpoch,
      appVersion: clientIdentityHarness.appVersion,
    }),
  };
});

const authErrorToastHarness = vi.hoisted(() => ({
  show: vi.fn<(error: unknown, fallback: string) => void>(),
}));
vi.mock("@/lib/auth-error-toast", async (load) => {
  const actual = await load<typeof import("@/lib/auth-error-toast")>();
  return {
    ...actual,
    toastFromAuthError: (error: unknown, fallback: string) => {
      authErrorToastHarness.show(error, fallback);
      actual.toastFromAuthError(error, fallback);
    },
  };
});

vi.mock("@/hooks/host/use-host-previous-account", async (load) => ({
  ...(await load<typeof import("@/hooks/host/use-host-previous-account")>()),
  useHostPreviousAccount: () => null,
}));

vi.mock("@/hooks/host/use-window-narration", async (load) => {
  const actual =
    await load<typeof import("@/hooks/host/use-window-narration")>();
  return {
    ...actual,
    useWindowNarration: () => {
      const instanceId = useRef<number | null>(null);
      if (instanceId.current === null) {
        narrationRound2Harness.nextInstanceId += 1;
        instanceId.current = narrationRound2Harness.nextInstanceId;
      }
      narrationRound2Harness.activeInstanceId = instanceId.current;
      const reading = actual.useWindowNarration();
      return narrationRound2Harness.teamMembershipRequired
        ? {
            ...reading,
            narration: {
              kind: "narrating" as const,
              cause: "no-usable-host" as const,
              variant: { kind: "team-membership-required" as const },
            },
          }
        : reading;
    },
  };
});

const hostStatus = vi.hoisted(() => ({
  data: undefined as
    | {
        readonly bootstrapMarkers: ReadonlyArray<{
          readonly timestamp: string;
          readonly phase: string;
          readonly fields: Readonly<Partial<Record<string, string>>>;
        }>;
        readonly bootstrapLogPath: string;
        readonly bootstrapLogTail: string;
      }
    | undefined,
}));

// The reader flags are DERIVED from `data`, never set beside it. The attempt
// panel (`LocalBootstrapAttempts`) refuses a cached snapshot and refuses the
// one a failed refetch retained, so it reads `isFetchedAfterMount` and
// `isSuccess` as well - and a seam that let a fixture assert `isSuccess` while
// `data` was `undefined` would be a state the real hook cannot produce, which
// is how a mock ends up testing itself. `success` means "there is a snapshot"
// here exactly as it does there. The fresh-read behaviour itself is exercised
// against the real hook in `local-bootstrap-attempts.test.tsx`; this seam is
// only about what the surfaces do with a snapshot once they legitimately have
// one.
vi.mock("@/hooks/runner/use-runner-traycer-host-status-query", () => ({
  useRunnerTraycerHostStatusQuery: () => ({
    data: hostStatus.data,
    isFetchedAfterMount: hostStatus.data !== undefined,
    isSuccess: hostStatus.data !== undefined,
  }),
}));

/**
 * The host controller's mutation lane, which is where ALL provisioning
 * narration comes from - never this renderer's own mutation observer.
 */
type ControllerStatusData = {
  readonly mutation: MutationLaneStatus | null;
} & Partial<HostControllerStatus>;

const controllerStatus = vi.hoisted(() => ({
  data: undefined as ControllerStatusData | undefined,
  dataUpdatedAt: 0,
  isError: false,
  refetch: vi.fn(),
}));

vi.mock(
  "@/hooks/runner/use-runner-host-controller-status-query",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/runner/use-runner-host-controller-status-query")
    >()),
    useRunnerHostControllerStatusQuery: () => controllerStatus,
  }),
);

// Pinned so the version-skew DIRECTION under test is a property of the
// fixture, not of whatever version this build happens to carry.
vi.mock("@/lib/app-version", () => ({
  getClientAppVersion: () => "1.5.0",
  getClientAppVersionLabel: () => "1.5.0",
}));

vi.mock(
  "@traycer-clients/shared/host-client/minimum-host-version",
  async (load) => {
    const actual =
      await load<
        typeof import("@traycer-clients/shared/host-client/minimum-host-version")
      >();
    return { ...actual, MINIMUM_HOST_VERSION: "2.0.0" };
  },
);

const LOCAL_HOST_ID = "local-host";
const REMOTE_HOST_ID = "remote-host";

function lease(overrides: Partial<HostLeaseSnapshot>): HostLeaseSnapshot {
  return {
    hostId: LOCAL_HOST_ID,
    status: "connecting",
    dead: null,
    ...overrides,
  } as HostLeaseSnapshot;
}

function deadLease(
  hostId: string,
  dead: HostLeaseSnapshot["dead"],
): HostLeaseSnapshot {
  return { hostId, status: "dead", dead } as HostLeaseSnapshot;
}

const EMPTY_PRESENTATION: DefaultHostReadinessPresentation = {
  targetKind: "unknown",
  localBootIntent: false,
  localHostState: "unknown",
  stage: "loading",
  progress: null,
  lastProgress: null,
  provisioningError: null,
  ensureFailure: null,
  provisioning: false,
  removed: false,
  hostBusy: false,
  canManageHost: false,
  retryProvisioning: () => undefined,
  forceProvisioning: () => undefined,
  reinstall: () => undefined,
  configureShell: () => undefined,
  refreshDirectory: () => undefined,
  openSettings: () => undefined,
  compatibility: {
    status: "compatible",
    degraded: false,
    unreachable: false,
    hostStatus: null,
  },
};

function controllerFor(
  presentation: DefaultHostReadinessPresentation,
  readiness: SurfaceReadiness,
): HostReadinessController {
  return {
    readinessFor: () => readiness,
    defaultHostPresentation: presentation,
    hasBeenDefaultHostReady: false,
    startPageAwaitingHost: false,
  };
}

/**
 * The gate is OPEN: an app is mounted behind the narrator.
 *
 * `ready` makes `gateBlocksApp` false, which is what selects the narrator's
 * DIALOG presentation - the blocking form, correct only when there is a live
 * app the ∅ verdict has to stop the user driving.
 */
const GATE_OPEN: SurfaceReadiness = { kind: "ready" };

/**
 * The gate is BLOCKING: a launch, with no app behind the narrator yet.
 *
 * A narrator-owned kind, so the gate draws no card of its own and hands the
 * words over - which selects the narrator's CARD presentation. This is the
 * state every cold-start fixture below is describing, and modelling it as
 * `ready` would have them assert the launch's action precedence against the
 * post-latch surface instead.
 */
const GATE_BLOCKING: SurfaceReadiness = { kind: "loading-host" };

/**
 * The narrator's surface, whichever presentation it chose.
 *
 * For fixtures whose subject is WHETHER the narrator speaks - the served
 * latch, the ∅ re-open - rather than which form it takes. Naming one testid
 * there would couple a latch test to a presentation rule and, worse, let it
 * pass vacuously the day the other form is the one that renders.
 */
function narratorSurface(): HTMLElement | null {
  return (
    screen.queryByTestId("window-host-modal") ??
    screen.queryByTestId("window-host-startup-card")
  );
}

/** The title of whichever presentation the narrator drew. */
function narratorTitle(surface: HTMLElement): string | null {
  return (
    within(surface).queryByTestId("window-host-modal-title") ??
    within(surface).getByTestId("window-host-startup-card-title")
  ).textContent;
}

/**
 * Replaces the page's `location` with one whose `reload` is a spy, and puts
 * the real one back when the test ends.
 */
function stubPageReload(): Mock<() => void> {
  const original = Object.getOwnPropertyDescriptor(window, "location");
  const reload = vi.fn();
  Object.defineProperty(window, "location", {
    configurable: true,
    writable: true,
    value: { ...window.location, reload },
  });
  onTestFinished(() => {
    if (original !== undefined) {
      Object.defineProperty(window, "location", original);
    }
  });
  return reload;
}

function applySnapshot(overrides: Partial<SelectionKernelSnapshot>): void {
  const snapshot: SelectionKernelSnapshot = {
    attached: true,
    targetHostId: null,
    effectiveHostId: null,
    servingPeer: null,
    noPeerPresentation: null,
    leases: [],
    selectionRevision: 1,
    ...overrides,
  };
  act(() => {
    useSelectionAuthorityStore.getState().applyKernelSnapshot(snapshot);
  });
}

function syncAuthorityStore(authority: TestAuthority): void {
  const snapshot = authority.engine.snapshot();
  applySnapshot({
    attached: true,
    targetHostId: snapshot.targetHostId,
    effectiveHostId: snapshot.effectiveHostId,
    servingPeer: snapshot.servingPeer,
    noPeerPresentation: snapshot.noPeerPresentation,
    leases: snapshot.leases,
    selectionRevision: snapshot.revision,
  });
}

function renderHost(
  presentation: DefaultHostReadinessPresentation,
  bypassed: boolean,
  // Required, not optional (`fn(x?: T)` is banned): every call site states
  // what it wants rather than inheriting a default that could drift. `undefined`
  // preserves the prior no-CLI shell for every existing fixture; only the
  // fixtures that specifically assert the bootstrap-log toggle pass a real one
  // - see `local-host-loading.test.tsx`'s own positive/negative control pair
  // for why a no-CLI shell can never prove that toggle's presence.
  traycerCli: ITraycerCli | null | undefined,
) {
  return renderHostWithGate(presentation, bypassed, traycerCli, GATE_OPEN);
}

function buttonsOf(surface: HTMLElement): readonly (string | null)[] {
  return within(surface)
    .getAllByRole("button")
    .map((button) => button.textContent);
}

/**
 * `renderHost` with the gate state stated explicitly. Used by the cold-start
 * fixtures, which are describing a LAUNCH and therefore need the blocking gate
 * (see {@link GATE_BLOCKING}).
 */
function renderHostWithGate(
  presentation: DefaultHostReadinessPresentation,
  bypassed: boolean,
  traycerCli: ITraycerCli | null | undefined,
  readiness: SurfaceReadiness,
) {
  return renderHostWithController(
    controllerFor(presentation, readiness),
    bypassed,
    traycerCli,
  );
}

function renderHostWithController(
  controller: HostReadinessController,
  bypassed: boolean,
  traycerCli: ITraycerCli | null | undefined,
) {
  const runnerHost = new MockRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: "http://localhost:5005",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli,
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const rendered = render(
    <QueryClientProvider client={client}>
      <RunnerHostProvider runnerHost={runnerHost}>
        <HostReadinessControllerContext.Provider value={controller}>
          <WindowHostModalHost bypassed={bypassed} taskOrStartPage={false} />
        </HostReadinessControllerContext.Provider>
      </RunnerHostProvider>
    </QueryClientProvider>,
  );
  return { ...rendered, runnerHost };
}

interface ModalHostRuntimeFixture {
  readonly auth: AuthService;
  readonly binding: HostRuntimeBinding<HostRpcRegistry>;
  readonly directory: HostDirectoryService;
  readonly rows: { current: readonly RemoteHostDirectoryEntry[] };
  readonly runnerHost: MockRunnerHost;
  readonly runtime: HostRuntime<HostRpcRegistry>;
}

type HostPolicyFetchMode = "normal" | "fail-update";

const modalHostRuntimeFixtures: ModalHostRuntimeFixture[] = [];
const runtimeFetchRestorers: Array<() => void> = [];
let hostPolicyPatchCalls = 0;

function remoteHostEntry(
  appVersion: string,
  updateState: "current" | "pending",
): RemoteHostDirectoryEntry {
  const entry = remoteEntry(REMOTE_HOST_ID, null);
  return {
    ...entry,
    version: "9.9.9",
    remoteStatus: {
      ...entry.remoteStatus,
      appVersion,
      updateState,
    },
  };
}

function installRuntimeFetch(mode: HostPolicyFetchMode): void {
  const restoreValidation = installAuthValidationFetch();
  runtimeFetchRestorers.push(restoreValidation);
  if (mode === "normal") return;

  const validationFetch = globalThis.fetch;
  Object.defineProperty(globalThis, "fetch", {
    configurable: true,
    writable: true,
    value: (input: RequestInfo | URL, init: RequestInit | undefined) => {
      let url: string;
      if (typeof input === "string") {
        url = input;
      } else if (input instanceof URL) {
        url = input.toString();
      } else {
        url = input.url;
      }
      if (
        init?.method === "PATCH" &&
        url.includes(`/api/v3/hosts/${REMOTE_HOST_ID}`)
      ) {
        hostPolicyPatchCalls += 1;
        return Promise.resolve(new Response(null, { status: 500 }));
      }
      return validationFetch(input, init);
    },
  });
}

function installTaggedOpenFetch(hostId: string): void {
  const restoreValidation = installAuthValidationFetch();
  const validationFetch = globalThis.fetch;
  Object.defineProperty(globalThis, "fetch", {
    configurable: true,
    writable: true,
    value: (input: RequestInfo | URL, init: RequestInit | undefined) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.endsWith(`/api/v3/hosts/${hostId}/attach-grant`)) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              grant: "fixture-relay-pass",
              expires_in: 300,
              session_grant: "fixture-host-token",
              session_grant_expires_in: 300,
            }),
            {
              status: 200,
              headers: { "Content-Type": "application/json" },
            },
          ),
        );
      }
      return validationFetch(input, init);
    },
  });
  runtimeFetchRestorers.push(restoreValidation);
}

/** A runtime over `messenger`, on the fixture's own account, directory and runner host. */
function runtimeOver(
  parts: Pick<ModalHostRuntimeFixture, "auth" | "directory" | "runnerHost">,
  messenger: IHostMessenger<HostRpcRegistry>,
): HostRuntime<HostRpcRegistry> {
  const { auth, directory, runnerHost } = parts;
  return new HostRuntime<HostRpcRegistry>({
    runnerHost,
    onHostTokenRenewal: () => undefined,
    registry: hostRpcRegistry,
    messenger,
    singleAttemptMessenger: null,
    requestContextProvider: auth.getRequestContextProvider(),
    directory,
    invalidator: createHostQueryInvalidator(
      new QueryClient({ defaultOptions: { queries: { retry: false } } }),
    ),
    schedulingPolicy: hostRpcSchedulingPolicy,
    connectionRegistry: null,
    authorityRegistry: null,
    requestCoordinator: null,
    selectedHostId: () => null,
    servingDecision: () => NO_SERVING_PEER_DECISION,
  });
}

function createModalHostRuntimeFixture(
  entry: RemoteHostDirectoryEntry,
  fetchMode: HostPolicyFetchMode,
): Promise<ModalHostRuntimeFixture> {
  return createRuntimeWithManagement(entry, fetchMode, null);
}

async function createRuntimeWithManagement(
  entry: RemoteHostDirectoryEntry,
  fetchMode: HostPolicyFetchMode,
  hostManagement: IHostManagement | null,
): Promise<ModalHostRuntimeFixture> {
  installRuntimeFetch(fetchMode);
  const rows: ModalHostRuntimeFixture["rows"] = { current: [entry] };
  const runnerHost = new MockRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: "http://localhost:5005",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: hostManagement !== null,
    traycerCli: undefined,
    hostManagement,
  });
  const auth = new AuthService({ runnerHost });
  await runnerHost.tokenStore.signIn(
    { token: "user-token", refreshToken: "user-token-refresh" },
    { id: "user-1", email: "test@example.com", name: "Test User" },
  );
  await auth.start();

  const directory = new HostDirectoryService({
    runnerHost,
    remoteFetcher: () =>
      Promise.resolve({ kind: "hosts", entries: rows.current }),
    onRegistryPollTick: null,
    authContextId: () => "user-1",
    credentialGeneration: () => 0,
    localHostIdSeeder: () =>
      Promise.resolve(hostManagement === null ? null : LOCAL_HOST_ID),
  });
  await directory.start();
  await directory.refresh();

  let requestSeq = 0;
  const runtime = runtimeOver(
    { auth, directory, runnerHost },
    new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => `modal-host-${++requestSeq}`,
      handlers: {},
    }),
  );
  const fixture: ModalHostRuntimeFixture = {
    auth,
    binding: {
      runtime,
      hostClient: runtime.hostClient,
      directory,
      auth,
      hostId: null,
    },
    directory,
    rows,
    runnerHost,
    runtime,
  };
  modalHostRuntimeFixtures.push(fixture);
  return fixture;
}

function renderHostWithRuntime(
  fixture: ModalHostRuntimeFixture,
  presentation: DefaultHostReadinessPresentation,
  bypassed: boolean,
  readiness: SurfaceReadiness,
): void {
  renderHostWithRuntimeController(
    fixture,
    controllerFor(presentation, readiness),
    bypassed,
  );
}

function renderHostWithRuntimeController(
  fixture: ModalHostRuntimeFixture,
  controller: HostReadinessController,
  bypassed: boolean,
): () => void {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  const tree = () => (
    <QueryClientProvider client={queryClient}>
      <RunnerHostProvider runnerHost={fixture.runnerHost}>
        <HostRuntimeContext.Provider value={fixture.binding}>
          <HostReadinessControllerContext.Provider value={controller}>
            {fixture.runnerHost.hostManagement !== null && (
              <HostUpdateBanner className={undefined} />
            )}
            <WindowHostModalHost bypassed={bypassed} taskOrStartPage={false} />
          </HostReadinessControllerContext.Provider>
        </HostRuntimeContext.Provider>
      </RunnerHostProvider>
    </QueryClientProvider>
  );
  const view = render(tree());
  return () => view.rerender(tree());
}

function bannerManagement(): IHostManagement {
  const unused = (): never => {
    throw new Error("Unexpected host operation");
  };
  return {
    getHostControllerStatus: () =>
      Promise.resolve(controllerDataWithMutation(null)),
    convergeReady: unused,
    applyStaged: unused,
    activateInstalled: unused,
    installVersion: unused,
    uninstallHost: unused,
    restartHost: unused,
    uninstallTraycer: unused,
    getRemovalState: unused,
    clearRemoval: unused,
    getHostLogs: unused,
    runDoctor: unused,
    availableVersions: unused,
    installedRecord: unused,
    registerService: unused,
    deregisterService: unused,
    registryCheck: unused,
    freePortAndRestart: unused,
    runDoctorRepairQueued: unused,
    freePortAndRestartIfIdle: unused,
    cliManifest: unused,
    restartHostIfIdle: unused,
    restartHostServiceIfHostIdle: unused,
    runDoctorRepairIfIdle: unused,
    getHostName: unused,
    setHostName: unused,
  };
}

function controllerDataWithMutation(
  mutation: MutationLaneStatus | null,
): HostControllerStatus {
  return {
    mutation,
    localAttempt: null,
    download: null,
    installedVersion: "1.5.0",
    latestVersion: "1.5.5",
    stagedVersion: "1.5.5",
    installedRuntimeVersion: null,
    runningRuntimeVersion: null,
    updateReady: true,
    activation: "activated",
    reachable: true,
    removedByUser: false,
    checkedAt: "2026-12-28T00:00:00.000Z",
    lastEnsureFailure: null,
    updateDeferral: null,
  };
}

/** A count of one event, awaited by its ordinal: no wait runs on a clock. */
interface Milestones {
  readonly count: () => number;
  readonly reach: () => void;
  readonly nth: (ordinal: number) => Promise<void>;
}

function milestones(): Milestones {
  let reached = 0;
  const waiters = new Map<number, PromiseWithResolvers<void>>();
  const waiterFor = (ordinal: number): PromiseWithResolvers<void> => {
    const waiter = waiters.get(ordinal) ?? Promise.withResolvers<void>();
    waiters.set(ordinal, waiter);
    return waiter;
  };
  return {
    count: () => reached,
    reach: () => {
      reached += 1;
      waiterFor(reached).resolve();
    },
    nth: (ordinal) => waiterFor(ordinal).promise,
  };
}

/** A surface that shows the nobody-signed-in state and holds its computer's session. */
function HoldProbe(props: { readonly hostId: string }): ReactNode {
  useHoldNobodySignedInSession(props.hostId);
  return null;
}

/**
 * What the session reports of each dial of `hostId`. A loss it has handled has
 * armed its next dial: the redial is armed before the evidence of the loss is
 * reported, so the instant is exact and no turn count stands in for it.
 */
function watchDials(hostId: string): {
  readonly lost: Milestones;
  readonly admitted: Milestones;
} {
  const lost = milestones();
  const admitted = milestones();
  const reportRefusal = transportEvidenceRelay.reportDialRefusal.bind(
    transportEvidenceRelay,
  );
  const refusalSpy = vi
    .spyOn(transportEvidenceRelay, "reportDialRefusal")
    .mockImplementation((...args) => {
      reportRefusal(...args);
      if (args[0] === hostId) lost.reach();
    });
  const reportIndeterminate =
    transportEvidenceRelay.reportDialIndeterminate.bind(transportEvidenceRelay);
  const indeterminateSpy = vi
    .spyOn(transportEvidenceRelay, "reportDialIndeterminate")
    .mockImplementation((...args) => {
      reportIndeterminate(...args);
      if (args[0] === hostId) lost.reach();
    });
  onTestFinished(() => {
    refusalSpy.mockRestore();
    indeterminateSpy.mockRestore();
  });
  // A parked connection's refusal carries the park it came from as well.
  const originalHostAbsent = transportEvidenceRelay.reportDialHostAbsent.bind(
    transportEvidenceRelay,
  );
  const hostAbsentSpy = vi
    .spyOn(transportEvidenceRelay, "reportDialHostAbsent")
    .mockImplementation((reportedHostId, attemptId, parkId, transportKind) => {
      originalHostAbsent(reportedHostId, attemptId, parkId, transportKind);
      if (reportedHostId === hostId) lost.reach();
    });
  onTestFinished(() => {
    hostAbsentSpy.mockRestore();
  });
  const reportSuccess = transportEvidenceRelay.reportDialSuccess.bind(
    transportEvidenceRelay,
  );
  const successSpy = vi
    .spyOn(transportEvidenceRelay, "reportDialSuccess")
    .mockImplementation((...args) => {
      reportSuccess(...args);
      if (args[0] === hostId) admitted.reach();
    });
  onTestFinished(() => {
    successSpy.mockRestore();
  });
  return { lost, admitted };
}

/**
 * Waits for `event` without moving the fake clock: only timers already due run
 * (the mux writes its frames on them), and each turn lets the real crypto
 * behind the Noise transport finish. `ended` stops a case that gave up.
 */
async function reachedOnThisInstant(
  event: Promise<unknown>,
  ended: AbortSignal,
): Promise<void> {
  const wait: { reached: boolean } = { reached: false };
  void event.then(() => {
    wait.reached = true;
  });
  await turnsUntil(() => wait.reached, ended);
}

/** The same turns, until `done` holds: the clock does not move. */
async function turnsUntil(
  done: () => boolean,
  ended: AbortSignal,
): Promise<void> {
  while (!done() && !ended.aborted) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
      await new Promise<void>((resolve) => {
        setImmediate(resolve);
      });
    });
  }
}

interface StreamOwnerLog {
  /** When the owner was handed each client it built. */
  readonly builtAt: number[];
  /** When each of those clients closed underneath it. */
  readonly closedAt: number[];
  readonly closeReasons: Array<StreamCloseReason | null>;
  readonly opened: Milestones;
  readonly closed: Milestones;
}

/** A tile's use of one computer's stream: the app's owner, which rebuilds a closed client. */
function StreamOwner(props: {
  readonly target: RemoteHostDirectoryEntry;
  readonly auth: StreamAuthRevalidator;
  readonly log: StreamOwnerLog;
}): ReactNode {
  const { log } = props;
  const client =
    useHostStreamClientBindingFor(props.target, props.auth)?.client ?? null;
  useEffect(() => {
    if (client === null) return;
    log.builtAt.push(Date.now());
    const stopHearingClose = client.onClosed(() => {
      log.closedAt.push(Date.now());
      log.closed.reach();
    });
    // The session's ready boundary: an open the host admitted.
    const stopHearingReady = client.subscribeAvailabilityRecovered(() => {
      log.opened.reach();
    });
    const stream = client.subscribe("epic.subscribe", { epicId: "epic-a" });
    stream.onStatusChange((status, reason) => {
      if (status === "closed") log.closeReasons.push(reason);
    });
    return () => {
      stopHearingReady();
      stopHearingClose();
      stream.close();
    };
  }, [client, log]);
  return null;
}

const BOOTSTRAP_MARKERS = {
  bootstrapMarkers: [
    {
      timestamp: "t0",
      phase: "starting",
      fields: { shell: "/bin/zsh", args: "-i -l -c traycer" },
    },
    { timestamp: "t1", phase: "crashed", fields: { code: "1" } },
  ],
  bootstrapLogPath: "/Users/me/.traycer/bootstrap.log",
  bootstrapLogTail: "",
};

beforeEach(() => {
  remoteSocketFactoryHarness.delegate = null;
  vi.mocked(toast).mockClear();
  hostStatus.data = undefined;
  controllerStatus.data = undefined;
  controllerStatus.dataUpdatedAt = 0;
  controllerStatus.isError = false;
  controllerStatus.refetch.mockReset();
  authErrorToastHarness.show.mockReset();
  hostPolicyPatchCalls = 0;
  clientIdentityHarness.compatibilityEpoch = 3;
  clientIdentityHarness.appVersion = "1.5.0";
  // `ReportIssueAction` gates on this store, defaulting to `false` - so every
  // fixture that checks Report issue's PRESENCE needs it true first, or the
  // absence would be satisfied by the store gate rather than by
  // `showReportIssue`. Fixtures asserting Report issue's ABSENCE stay
  // meaningful either way, since they are asserting the more restrictive of
  // two independently-sufficient gates.
  useDesktopDialogStore.getState().setReportIssueAvailable(true);
  signOutRound2Harness.signOut.mockReset();
  signOutRound2Harness.signOut.mockResolvedValue(false);
  narrationRound2Harness.teamMembershipRequired = false;
  narrationRound2Harness.nextInstanceId = 0;
  narrationRound2Harness.activeInstanceId = 0;
  useSignOutConfirmStore.getState().setOpen(false);
  // SIGNED IN, because production is: this component is mounted only for a
  // signed-in user (`useWindowNarration`'s latch doc leans on exactly that -
  // signing out unmounts it). It matters now that the narrator picks its
  // presentation from `gateBlocksApp`, whose first clause is `signedIn` - a
  // signed-out harness reports "the gate is not blocking", i.e. models a
  // window with a mounted app behind it, which is the opposite of the launch
  // every cold-start fixture below is describing.
  //
  // Only `status` is set: it is the sole field this tree reads, and the
  // store's profile invariant is about surfaces none of these fixtures mount.
  useAuthStore.setState({ status: "signed-in" });
});

afterEach(() => {
  remoteSocketFactoryHarness.delegate = null;
  useWhatsNewStore.setState(useWhatsNewStore.getInitialState());
  retireAllRemoteSessions();
  for (const socket of FakeNativeWebSocket.instances) {
    socket.fireClose(1006, "test teardown");
  }
  FakeNativeWebSocket.instances.length = 0;
  vi.unstubAllGlobals();
  cleanup();
  vi.useRealTimers();
  for (const fixture of modalHostRuntimeFixtures.splice(0)) {
    fixture.runtime.dispose();
    fixture.directory.dispose();
    fixture.auth.dispose();
  }
  for (const restoreFetch of runtimeFetchRestorers.splice(0)) {
    restoreFetch();
  }
  useSelectionAuthorityStore.getState().reset();
  useHostDoorStateStore.setState({ byHost: new Map() });
  useDesktopDialogStore.getState().setReportIssueAvailable(false);
  useAuthStore.setState({ status: "signed-out", contextMetadata: null });
  vi.restoreAllMocks();
  useSignOutConfirmStore.getState().setOpen(false);
  setMobileApp(false);
});

describe("<WindowHostModalHost />", () => {
  it("opens the shared sign-out question when Switch account cannot delete credentials", async () => {
    narrationRound2Harness.teamMembershipRequired = true;
    const runnerHost = new MockRunnerHost({
      signInUrl: "https://auth.traycer.invalid/sign-in",
      authnBaseUrl: "http://localhost:5005",
      localHost: null,
      hosts: [],
      workspaceFolderPickerPaths: undefined,
      hasLocalHost: undefined,
      traycerCli: undefined,
    });
    const client = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    render(
      <QueryClientProvider client={client}>
        <RunnerHostProvider runnerHost={runnerHost}>
          <HostReadinessControllerContext.Provider
            value={controllerFor(EMPTY_PRESENTATION, GATE_OPEN)}
          >
            <>
              <WindowHostModalHost bypassed={false} taskOrStartPage={false} />
              <SignOutConfirmDialog />
            </>
          </HostReadinessControllerContext.Provider>
        </RunnerHostProvider>
      </QueryClientProvider>,
    );

    expect(screen.getByText("This computer belongs to a team")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Switch account" }));

    const alert = await screen.findByRole("alert");
    expect(signOutRound2Harness.signOut).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("confirm-destructive-dialog")).toBeTruthy();
    expect(alert.textContent).toBe("Couldn't sign out. Please try again.");
    expect(screen.queryByText("This computer belongs to a team")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByText("This computer belongs to a team")).toBeTruthy();
  });

  it.each([
    {
      title:
        "shows the update card after a remote epoch refusal without a pool",
      poolConfigured: false,
    },
    {
      title:
        "keeps the update card closed after a remote epoch refusal while the pool serves",
      poolConfigured: true,
    },
  ])("$title", async ({ poolConfigured }) => {
    const hostId = "epoch-3-host";
    clientIdentityHarness.compatibilityEpoch = 2;
    clientIdentityHarness.appVersion = "1.5.4";
    const relay = new FakeRelayHost();
    relay.stallOpens = true;
    relay.admitOpen = (open) =>
      admitTaggedRemoteOpen(CURRENT_PACKAGED_HOST_ADMISSION_FIXTURE, open);
    remoteSocketFactoryHarness.delegate = relay.factory;
    installTaggedOpenFetch(hostId);

    const publicKey = btoa(String.fromCharCode(...relay.hostStaticPublicKey));
    const entry: RemoteHostDirectoryEntry = {
      ...remoteHostEntry("9.9.9", "current"),
      hostId,
      publicKey,
      // The fake relay's own K, so the computer is dialed over the hybrid
      // handshake as a keyed one is.
      pqPublicKey: relay.hostPqPublicKeyWire,
      websocketUrl: "wss://relay.test/attach",
      owner: { kind: "user", id: "user-1" },
    };
    const runnerHost = poolConfigured
      ? new PoolConfiguredAdmissionRunnerHost()
      : new MockRunnerHost({
          signInUrl: "https://auth.traycer.invalid/sign-in",
          authnBaseUrl: "http://localhost:5005",
          localHost: null,
          hosts: [],
          workspaceFolderPickerPaths: undefined,
          hasLocalHost: false,
          traycerCli: undefined,
        });
    await runnerHost.tokenStore.signIn(
      { token: "user-token", refreshToken: "user-token-refresh" },
      { id: "user-1", email: "test@example.com", name: "Test User" },
    );

    const clock = createFakeAuthorityClock(Date.now());
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: null,
        hosts: [fleetHost(hostId, "remote")],
      },
      initialIdentityKey: "user-1",
      clock,
      poolConfigured,
    });
    const authorityClient = createInProcessSelectionAuthorityClient(
      authority.engine,
      silentAuthorityLog,
    );
    Object.defineProperty(runnerHost, "selectionAuthority", {
      configurable: true,
      value: authorityClient,
    });
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false, queryKeyHashFn: hashAppQueryKey },
        mutations: { retry: false },
      },
    });

    try {
      render(
        <RunnerHostProvider runnerHost={runnerHost}>
          <QueryClientProvider client={queryClient}>
            <HostRuntimeProvider
              registry={hostRpcRegistry}
              fallback={<div data-testid="provider-fallback" />}
              messengerFactory={null}
              invalidator={null}
              requestId={null}
              remoteFetcher={() =>
                Promise.resolve({ kind: "hosts", entries: [entry] })
              }
            >
              <HostCompatibilityProvider>
                <HostReadinessControllerContext.Provider
                  value={controllerFor(
                    {
                      ...EMPTY_PRESENTATION,
                      targetKind: "remote",
                      localBootIntent: false,
                    },
                    GATE_OPEN,
                  )}
                >
                  <WindowHostModalHost
                    bypassed={false}
                    taskOrStartPage={false}
                  />
                </HostReadinessControllerContext.Provider>
              </HostCompatibilityProvider>
            </HostRuntimeProvider>
          </QueryClientProvider>
        </RunnerHostProvider>,
      );

      await waitFor(() => {
        expect(useSelectionAuthorityStore.getState().attached).toBe(true);
      });
      if (poolConfigured) {
        transportEvidenceRelay.sessionEstablished(
          POOL_HOST_ID,
          "pool-session-for-epoch-card",
          "remote-relay",
          undefined,
        );
        await waitFor(() => {
          expect(authority.engine.snapshot().servingPeer).toEqual({
            kind: "pool",
          });
        });
      }
      await waitFor(() => expect(relay.openIdentities).toHaveLength(1));
      await relay.releaseStalledOpens();
      await waitFor(() => expect(relay.openDecisions).toHaveLength(1));

      const terminalStatusKey = hostQueryKeys.methodScope(
        hostId,
        "host.status",
      );
      await waitFor(() => {
        const terminalStatus = queryClient
          .getQueryCache()
          .findAll({ queryKey: terminalStatusKey })
          .find((query) => query.state.status === "error");
        expect(terminalStatus).toBeDefined();
        expect(terminalStatus?.state.error).toMatchObject({
          code: "INCOMPATIBLE",
          fatalDetails: { code: "INCOMPATIBLE" },
        });
      });

      expect(relay.openDecisions[0]).toMatchObject({
        kind: "fatal",
        details: {
          code: "INCOMPATIBLE",
          clientCompatibilityRequirement: {
            minimumCompatibilityEpoch: 3,
            observedCompatibilityEpoch: 2,
            failure: "below-minimum",
            observedClientKind: "desktop",
          },
        },
      });
      expect(relay.openIdentities[0]).toMatchObject({
        kind: "desktop",
        compatibilityEpoch: 2,
        appVersion: "1.5.4",
      });
      expect(
        authority.engine
          .snapshot()
          .leases.find((lease) => lease.hostId === hostId),
      ).toMatchObject({ status: "dead", dead: { reason: "incompatible" } });
      expect(authority.engine.snapshot().servingPeer).toEqual(
        poolConfigured ? { kind: "pool" } : null,
      );
      expect(useSelectionAuthorityStore.getState().effectiveHostId).toBeNull();
      expect(useSelectionAuthorityStore.getState().targetHostId).toBeNull();
      if (poolConfigured) {
        expect(narratorSurface()).toBeNull();
        expect(screen.queryByTestId("window-host-startup-layer")).toBeNull();
        expect(
          screen.queryByTestId("client-update-required-reload"),
        ).toBeNull();
      } else {
        expect(
          (await screen.findByTestId("window-host-startup-card")).textContent,
        ).toContain("Update Traycer to continue");
        expect(
          screen.getByTestId("client-update-required-reload"),
        ).toBeTruthy();
      }
    } finally {
      queryClient.clear();
      authorityClient.dispose();
      authority.dispose();
    }
  });

  it.each([
    {
      title:
        "shows the older-host card after a released local host-token refusal without a pool",
      poolConfigured: false,
    },
    {
      title:
        "keeps the older-host card closed after a released local host-token refusal while the pool serves",
      poolConfigured: true,
    },
  ])("$title", async ({ poolConfigured }) => {
    const hostId = "host-token-older-host-cover";
    const hostToken = "host-only-token";
    const signInToken = "sign-in-token";
    const releasedHostLine = TAGGED_HOST_ADMISSION_FIXTURES.find(
      ({ line }) => line === "host-v1.5.2–host-v1.5.4",
    );
    if (releasedHostLine === undefined) {
      throw new Error("the released host admission fixture was missing");
    }
    let mintCalls = 0;
    let signInRecoveryCalls = 0;
    clearHostDoorState(hostId);
    vi.stubGlobal("WebSocket", FakeNativeWebSocket);
    FakeNativeWebSocket.instances.length = 0;

    const provider = newProvider();
    signIn(provider, USER_A, signInToken);
    const hostTokens = createHostTokenSource({
      persistence: createMemoryHostTokenPersistence(),
      mint: () => {
        mintCalls += 1;
        return Promise.resolve({ kind: "no-sign-in" });
      },
      signIn: null,
      now: () => Date.now(),
    });
    await hostTokens.adopt(
      USER_A,
      hostId,
      {
        token: hostToken,
        expiresAtMs: Date.now() + 3_600_000,
      },
      hostTokens.era(USER_A),
      () => true,
    );
    const target = {
      ...mockLocalHostEntry,
      hostId,
      version: null,
      owner: { kind: "team" as const, id: "team-1", name: "Team" },
    };
    const client = buildHostStreamClient({
      target,
      endpoint: () =>
        target.websocketUrl === null
          ? null
          : { hostId, websocketUrl: target.websocketUrl },
      bearer: liveBearer(provider),
      cloudAuthorized: () => true,
      authnBaseUrl: "https://authn.test",
      auth: {
        revalidateForReconnect: () => {
          signInRecoveryCalls += 1;
          return Promise.resolve("rejected");
        },
      },
      hostTokens,
      userId: USER_A,
      proactiveWakeEligible: false,
      autoStart: false,
      watchHostTokens: true,
    });
    if (client === null) throw new Error("local stream client did not build");
    const session = client.subscribe("epic.subscribe", { epicId: "epic-a" });
    const authorityClock = createFakeAuthorityClock(Date.now());
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: hostId,
        hosts: [fleetHost(hostId, "local")],
      },
      initialIdentityKey: USER_A,
      clock: authorityClock,
      poolConfigured,
      localHostEnsure: {
        ensureReady: () =>
          Promise.resolve({
            ok: false,
            reason: "credential-refusal-fixture",
            deferred: false,
          }),
      },
    });
    const reporterId = "local-credential-card-window";
    const attachSeq = authority.engine.allocateAttachSeq(reporterId);
    const attached = authority.engine.attach(reporterId, {
      attachSeq,
      callerContractVersion: SELECTION_AUTHORITY_CONTRACT_VERSION,
      liveSessions: [],
    });
    if (!attached.ok) {
      throw new Error("selection authority attach was refused");
    }
    authority.fleet.publish(1, hostId, [fleetHost(hostId, "local")]);
    await Promise.resolve();
    if (poolConfigured) {
      authority.engine.ingestEvidence(reporterId, attached.incarnationId, {
        kind: "session",
        hostId: POOL_HOST_ID,
        sessionId: "pool-session-for-local-credential-card",
        transition: "established",
        transportKind: "remote-relay",
        at: authorityClock.now(),
      });
    }

    try {
      expect(authority.engine.snapshot().targetHostId).toBe(hostId);
      expect(authority.engine.snapshot().servingPeer).toEqual(
        poolConfigured ? { kind: "pool" } : null,
      );
      syncAuthorityStore(authority);
      renderHost(EMPTY_PRESENTATION, false, undefined);
      await waitFor(() =>
        expect(FakeNativeWebSocket.instances).toHaveLength(1),
      );
      const socket = FakeNativeWebSocket.instances.at(0);
      if (socket === undefined) throw new Error("host socket missing");
      socket.fireOpen();
      await waitFor(() =>
        expect(sentFramesOfKind(socket, "open")).toHaveLength(1),
      );
      const open = sentFramesOfKind(socket, "open").at(0);
      if (open === undefined) throw new Error("host open frame missing");
      expect(open.token).toBe(hostToken);
      expect(JSON.stringify(open)).not.toContain(signInToken);

      if (typeof open.token !== "string") {
        throw new Error("host OPEN did not carry its credential");
      }
      const admission = admitTaggedLoopbackOpen(
        releasedHostLine,
        open.clientIdentity,
        open.token,
        "host",
      );
      expect(admission.kind).toBe("fatal");
      if (admission.kind !== "fatal") {
        throw new Error("the released host line accepted the host token");
      }
      expect(admission.details.code).toBe("UNAUTHORIZED");

      act(() => {
        socket.fireMessage(
          JSON.stringify({
            kind: "fatalError",
            details: admission.details,
          }),
        );
      });

      await waitFor(() =>
        expect(hostDoorStateFor(hostId)?.kind).toBe("older-host"),
      );
      if (poolConfigured) {
        expect(narratorSurface()).toBeNull();
      } else {
        expect(
          (await screen.findByTestId("window-host-startup-card-title"))
            .textContent,
        ).toBe("Host update needed");
        expect(
          screen.getByTestId("window-host-modal-update-host").textContent,
        ).toBe("Update now");
        expect(
          screen.getByTestId("window-host-modal-incompatible-detail")
            .textContent,
        ).not.toContain("Host version:");
      }
      expect(signInRecoveryCalls).toBe(0);
      expect(mintCalls).toBe(0);
      expect(hostTokens.current(USER_A, hostId)?.token).toBe(hostToken);
    } finally {
      session.close();
      client.close("test complete");
      authority.dispose();
      clearHostDoorState(hostId);
    }
  });

  const NOT_PROVISIONED_HOST_SENTENCE =
    "Host is not provisioned - run `traycer login` on the host machine to authorize it";
  const HOST_ONLY_TOKEN = "host-only-token";
  const SIGN_IN_TOKEN_OF_PERSON = "sign-in-token";
  const bareRefusalFrame = JSON.stringify({
    kind: "fatalError",
    details: {
      code: "UNAUTHORIZED",
      reason: "refused at the host door",
      incompatibleMethods: null,
      upgradeGuidance: null,
    },
  });

  /** A rendered local stream whose first socket has written its open with the host-only token. */
  async function openLocalStreamOnHostOnlyToken(
    hostId: string,
    owner: {
      readonly kind: "team";
      readonly id: string;
      readonly name: string;
    } | null,
  ): Promise<{
    readonly socket: FakeNativeWebSocket;
    readonly hostTokens: HostTokenSource;
    readonly mintCalls: () => number;
    readonly signInRecoveryCalls: () => number;
    readonly close: () => void;
  }> {
    let mintCalls = 0;
    let signInRecoveryCalls = 0;
    clearHostDoorState(hostId);
    vi.stubGlobal("WebSocket", FakeNativeWebSocket);
    FakeNativeWebSocket.instances.length = 0;

    const provider = newProvider();
    signIn(provider, USER_A, SIGN_IN_TOKEN_OF_PERSON);
    const hostTokens = createHostTokenSource({
      persistence: createMemoryHostTokenPersistence(),
      mint: () => {
        mintCalls += 1;
        return Promise.resolve({ kind: "no-sign-in" });
      },
      signIn: null,
      now: () => Date.now(),
    });
    await hostTokens.adopt(
      USER_A,
      hostId,
      {
        token: HOST_ONLY_TOKEN,
        expiresAtMs: Date.now() + 3_600_000,
      },
      hostTokens.era(USER_A),
      () => true,
    );
    const target = { ...mockLocalHostEntry, hostId, version: null, owner };
    const client = buildHostStreamClient({
      target,
      endpoint: () =>
        target.websocketUrl === null
          ? null
          : { hostId, websocketUrl: target.websocketUrl },
      bearer: liveBearer(provider),
      cloudAuthorized: () => true,
      authnBaseUrl: "https://authn.test",
      auth: {
        revalidateForReconnect: () => {
          signInRecoveryCalls += 1;
          return Promise.resolve("rejected");
        },
      },
      hostTokens,
      userId: USER_A,
      proactiveWakeEligible: false,
      autoStart: false,
      watchHostTokens: true,
    });
    if (client === null) throw new Error("local stream client did not build");
    const session = client.subscribe("epic.subscribe", { epicId: "epic-a" });
    applySnapshot({ targetHostId: hostId });
    renderHost(EMPTY_PRESENTATION, false, undefined);
    await waitFor(() => expect(FakeNativeWebSocket.instances).toHaveLength(1));
    const socket = FakeNativeWebSocket.instances.at(0);
    if (socket === undefined) throw new Error("host socket missing");
    socket.fireOpen();
    await waitFor(() =>
      expect(sentFramesOfKind(socket, "open")).toHaveLength(1),
    );
    const open = sentFramesOfKind(socket, "open").at(0);
    if (open === undefined) throw new Error("host open frame missing");
    expect(open.token).toBe(HOST_ONLY_TOKEN);
    expect(JSON.stringify(open)).not.toContain(SIGN_IN_TOKEN_OF_PERSON);
    return {
      socket,
      hostTokens,
      mintCalls: () => mintCalls,
      signInRecoveryCalls: () => signInRecoveryCalls,
      close: () => {
        session.close();
        client.close("test complete");
        clearHostDoorState(hostId);
      },
    };
  }

  interface RemoteDoorCase {
    readonly doorReason: FatalErrorDetails["doorReason"];
    readonly code: FatalErrorDetails["code"];
    readonly retryable: boolean;
    readonly state: HostDoorStateKind;
    readonly coverTitle: string;
    readonly coverLine: string;
  }

  const NOBODY_SIGNED_IN_CASE = {
    doorReason: "not_provisioned",
    code: "UNAUTHORIZED",
    retryable: true,
    state: "nobody-signed-in",
    coverTitle: "Nobody is signed in on this computer",
    coverLine: "Sign in on it to use it from here.",
  } as const satisfies RemoteDoorCase;

  const HOST_CLAIMED_CASE = {
    doorReason: "host_claimed",
    code: "UNAUTHORIZED",
    retryable: false,
    state: "host-claimed",
    // Its own cover waits for who claimed the computer.
    coverTitle: "No host is available",
    coverLine:
      "Traycer can't reach any of this account's hosts right now. It will connect again on its own as soon as one comes back.",
  } as const satisfies RemoteDoorCase;

  const MEMBERSHIP_REMOVED_CASE = {
    doorReason: "membership_removed",
    code: "TEAM_MEMBERSHIP_REQUIRED",
    retryable: false,
    state: "membership-removed",
    coverTitle: "You no longer have access to this team's computer",
    coverLine: "Work you started continues for the team.",
  } as const satisfies RemoteDoorCase;

  /** The directory lists `entries` from its next read, which this awaits. */
  async function showRows(
    fixture: ModalHostRuntimeFixture,
    entries: readonly RemoteHostDirectoryEntry[],
  ): Promise<void> {
    fixture.rows.current = entries;
    await act(async () => {
      await fixture.directory.refresh();
    });
  }

  function remoteDoorRefusal(doorCase: RemoteDoorCase): FatalErrorDetails {
    return {
      code: doorCase.code,
      reason: NOT_PROVISIONED_HOST_SENTENCE,
      retryable: doorCase.retryable,
      doorReason: doorCase.doorReason,
      incompatibleMethods: null,
      upgradeGuidance: null,
    };
  }

  /**
   * One remote computer with a peer behind it, a runtime that can address it,
   * and a fake clock. Nothing dials it until a consumer is mounted.
   */
  async function startRemoteHost() {
    const hostId = REMOTE_HOST_ID;
    const peer = new RemoteMuxTestPeer();
    const entry: RemoteHostDirectoryEntry = {
      ...remoteHostEntry(MINIMUM_HOST_VERSION, "current"),
      publicKey: peer.hostPublicKey,
      pqPublicKey: peer.hostPqPublicKeyWire,
      websocketUrl: "wss://relay.test/attach",
    };
    const fixture = await createModalHostRuntimeFixture(entry, "normal");
    fixture.runtime.hostClient.setRequestContext(
      fixture.auth.getRequestContextProvider().current(),
    );
    const { hostTokens } = fixture.runnerHost;
    await hostTokens.adopt(
      "user-1",
      hostId,
      { token: "host-only-token", expiresAtMs: Date.now() + 3_600_000 },
      hostTokens.era("user-1"),
      () => true,
    );
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(() =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              grant: "relay-pass",
              role: "client",
              expires_in: 300,
              session_grant: "relay-session-grant",
              session_grant_expires_in: 300,
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        ),
      ),
    );
    const dialed = milestones();
    const dialedAt: number[] = [];
    remoteSocketFactoryHarness.delegate = {
      create: (url, priority) => {
        dialedAt.push(Date.now());
        dialed.reach();
        return peer.factory.create(url, priority);
      },
    };
    const { lost, admitted } = watchDials(hostId);
    const ended = new AbortController();
    onTestFinished(() => {
      ended.abort();
      cleanup();
      resetHostStreamClientCacheForTest();
      retireAllRemoteSessions();
      clearHostDoorState(hostId);
      vi.useRealTimers();
    });
    // `setImmediate` stays real: `reachedOnThisInstant` takes its turns on it.
    vi.useFakeTimers({
      toFake: [
        "setTimeout",
        "clearTimeout",
        "setInterval",
        "clearInterval",
        "Date",
      ],
    });
    const reached = (event: Promise<unknown>): Promise<void> =>
      reachedOnThisInstant(event, ended.signal);
    const until = (done: () => boolean): Promise<void> =>
      turnsUntil(done, ended.signal);
    return {
      hostId,
      peer,
      entry,
      fixture,
      dialed,
      dialedAt,
      lost,
      admitted,
      reached,
      until,
    };
  }

  /**
   * The window targets one remote computer and a tile's stream dials it.
   * `openRefusals` answer that computer's first opens, in order.
   */
  async function startRemoteTileStream(
    openRefusals: readonly FatalErrorDetails[],
  ) {
    const { hostId, peer, entry, fixture, dialed, dialedAt, lost, reached } =
      await startRemoteHost();
    const signInRecovery = vi.fn(() => Promise.resolve("rotated" as const));
    const log: StreamOwnerLog = {
      builtAt: [],
      closedAt: [],
      closeReasons: [],
      opened: milestones(),
      closed: milestones(),
    };

    peer.refuseNextOpens(openRefusals);
    applySnapshot({ targetHostId: hostId });
    renderHostWithRuntime(
      fixture,
      {
        ...EMPTY_PRESENTATION,
        targetKind: "remote",
        canManageHost: true,
        provisioningError: new Error("install failed"),
      },
      false,
      GATE_OPEN,
    );
    render(
      <RunnerHostProvider runnerHost={fixture.runnerHost}>
        <HostRuntimeContext.Provider value={fixture.binding}>
          <StreamOwner
            target={entry}
            auth={{ revalidateForReconnect: signInRecovery }}
            log={log}
          />
        </HostRuntimeContext.Provider>
      </RunnerHostProvider>,
    );
    const surface = (): HTMLElement => {
      const drawn = narratorSurface();
      if (drawn === null) throw new Error("the narrator draws nothing");
      return drawn;
    };
    const expectRefusedCover = (doorCase: RemoteDoorCase): void => {
      expect(hostDoorStateFor(hostId)?.kind).toBe(doorCase.state);
      expect(narratorTitle(surface())).toBe(doorCase.coverTitle);
      expect(within(surface()).getByText(doorCase.coverLine)).toBeTruthy();
      expect(document.body.textContent).not.toContain("traycer login");
    };

    return {
      hostId,
      peer,
      fixture,
      dialed,
      dialedAt,
      signInRecovery,
      log,
      lost,
      reached,
      surface,
      expectRefusedCover,
    };
  }

  it("records nobody-signed-in from a refused first open alone and draws its cover", async () => {
    const {
      peer,
      signInRecovery,
      log,
      lost,
      reached,
      surface,
      expectRefusedCover,
    } = await startRemoteTileStream([remoteDoorRefusal(NOBODY_SIGNED_IN_CASE)]);

    await reached(lost.nth(1));

    // The computer has answered one open, with the refusal, and admitted none.
    expect(peer.openCount).toBe(1);
    expect(log.opened.count()).toBe(0);
    expectRefusedCover(NOBODY_SIGNED_IN_CASE);
    // No Retry, though this presentation has one to offer.
    expect(buttonsOf(surface())).toEqual(["Open settings"]);
    expect(signInRecovery).not.toHaveBeenCalled();
    expect(peer.errors).toEqual([]);
  });

  it("keeps one session dialing on its ladder while nobody is signed in on a remote computer, and drops the state when an open is admitted", async () => {
    const refusal = remoteDoorRefusal(NOBODY_SIGNED_IN_CASE);
    const {
      hostId,
      peer,
      dialed,
      signInRecovery,
      log,
      lost,
      reached,
      surface,
      expectRefusedCover,
    } = await startRemoteTileStream([]);

    await reached(log.opened.nth(1));
    expect(hostDoorStateFor(hostId)).toBeNull();
    const titleBeforeRefusal = narratorTitle(surface());

    // The host ends the connection it admitted at its recheck, refuses the
    // next three opens, then admits one. Nobody presses anything.
    peer.refuseNextOpens([refusal, refusal, refusal]);
    // The first relay redial waits a random spread under one second: pin it
    // to 0, for that redial only, so the stopped clock reaches it.
    const firstRedialSpread = vi.spyOn(Math, "random").mockReturnValue(0);
    await peer.sendSessionFatal(refusal);
    // The session's own redial is the next dial; no owner rebuilds.
    await reached(dialed.nth(2));
    firstRedialSpread.mockRestore();
    expect(log.builtAt).toHaveLength(1);

    // The first redial after an admitted loss waits only the spread, pinned to
    // 0 above. Each one after it
    // waits its rung, 1s then double, with equal jitter: within [half, whole].
    const rungsMs = [0, 1_000, 2_000, 4_000];
    for (const [index, rungMs] of rungsMs.entries()) {
      await reached(lost.nth(index + 1));
      expectRefusedCover(NOBODY_SIGNED_IN_CASE);
      // No Retry, though this presentation has one to offer.
      expect(buttonsOf(surface())).toEqual(["Open settings"]);
      if (rungMs > 0) {
        expect(dialed.count()).toBe(index + 1);
        await act(async () => {
          await vi.advanceTimersByTimeAsync(rungMs / 2 - 1);
        });
        expect(dialed.count()).toBe(index + 1);
        await act(async () => {
          await vi.advanceTimersByTimeAsync(rungMs / 2 + 1);
        });
      }
      await reached(dialed.nth(index + 2));
      expect(dialed.count()).toBe(index + 2);
      // The one session redials; its owner never rebuilds the client.
      expect(log.builtAt).toHaveLength(1);
    }
    await reached(log.opened.nth(2));

    expect(hostDoorStateFor(hostId)).toBeNull();
    expect(narratorTitle(surface())).toBe(titleBeforeRefusal);
    expect(peer.openCount).toBe(5);
    expect(peer.errors).toEqual([]);
    expect(log.closed.count()).toBe(0);
    expect(signInRecovery).not.toHaveBeenCalled();
  });

  const ELSEWHERE_HOST_ID = "host-elsewhere";

  /** The window's runtime messenger, built as the app builds it. */
  function windowMessenger(fixture: ModalHostRuntimeFixture) {
    const binding = buildRuntimeHostMessenger({
      registry: hostRpcRegistry,
      resolveTarget: (id) => fixture.directory.findById(id),
      confirmRowBeforeSignIn: () => Promise.resolve(true),
      auth: { revalidateForReconnect: () => Promise.resolve("rejected") },
      authnBaseUrl: fixture.runnerHost.authnBaseUrl,
      hostTokens: fixture.runnerHost.hostTokens,
      credentialRenewal: null,
      requestId: () => "tile-read",
      onRemoteAvailabilityRecovered: () => undefined,
      onRemoteSessionTerminal: () => undefined,
    });
    onTestFinished(() => {
      binding.dispose();
      binding.dispose();
    });
    return binding.messenger;
  }

  /** One unary read through the window's runtime messenger, sent to a computer. */
  function messengerReads(fixture: ModalHostRuntimeFixture) {
    const bearer = fixture.runtime.hostClient.getRequestContext()?.credentials;
    if (bearer === undefined) throw new Error("the runtime has no credentials");
    const messenger = windowMessenger(fixture);
    return (hostId: string, websocketUrl: string): void => {
      void messenger
        .request(
          "host.status",
          {},
          {
            idempotencyKey: null,
            replayMustBeKeyed: false,
            requiredHostMethodVersion: null,
            authority: {
              endpoint: { hostId, websocketUrl },
              bearer,
              abortSignal: new AbortController().signal,
            },
          },
        )
        .catch(() => undefined);
    };
  }

  /** The fixture's account and computers behind `messenger`, with its credentials set. */
  function bindingOver(
    fixture: ModalHostRuntimeFixture,
    messenger: IHostMessenger<HostRpcRegistry>,
  ): HostRuntimeBinding<HostRpcRegistry> {
    const runtime = runtimeOver(fixture, messenger);
    runtime.hostClient.setRequestContext(
      fixture.auth.getRequestContextProvider().current(),
    );
    return { ...fixture.binding, runtime, hostClient: runtime.hostClient };
  }

  /** `useHostReadRefusal` as Settings mounts it, over `binding`, with its own query cache. */
  function renderReadRefusal(
    fixture: ModalHostRuntimeFixture,
    binding: HostRuntimeBinding<HostRpcRegistry>,
    hostId: string,
  ) {
    const queryClient = new QueryClient();
    const hook = renderHook(() => useHostReadRefusal(hostId), {
      wrapper: ({ children }: { readonly children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>
          <RunnerHostProvider runnerHost={fixture.runnerHost}>
            <HostRuntimeContext.Provider value={binding}>
              {children}
            </HostRuntimeContext.Provider>
          </RunnerHostProvider>
        </QueryClientProvider>
      ),
    });
    /** Where the status read Try again started stands in that cache. */
    const statusFetch = (): string | undefined =>
      queryClient.getQueryState(
        queryKeys.hostMethod<HostRpcRegistry, "environment.status">(
          hostId,
          "environment.status",
          {},
        ),
      )?.fetchStatus;
    return { hook, statusFetch, queryClient };
  }

  function inRuntime(fixture: ModalHostRuntimeFixture, children: ReactNode) {
    return (
      <QueryClientProvider client={new QueryClient()}>
        <RunnerHostProvider runnerHost={fixture.runnerHost}>
          <HostRuntimeContext.Provider value={fixture.binding}>
            {children}
          </HostRuntimeContext.Provider>
        </RunnerHostProvider>
      </QueryClientProvider>
    );
  }

  /** The sessions the cache builds and closes for real, counted without replacing them. */
  function watchSessions() {
    const started = vi.spyOn(RemoteSession.prototype, "start");
    const closed = vi.spyOn(RemoteSession.prototype, "close");
    const retired = vi.spyOn(RemoteSession.prototype, "closeAfterLastReader");
    onTestFinished(() => {
      started.mockRestore();
      closed.mockRestore();
      retired.mockRestore();
    });
    const closes = () => [...closed.mock.contexts, ...retired.mock.contexts];
    return {
      closes,
      startedCount: () => new Set(started.mock.contexts).size,
      async expectCloseAtLingerExpiry() {
        // Attached relays retire via closeAfterLastReader, refused ones via close.
        // Both must close the original session exactly at the deadline.
        const sessions = [...new Set(started.mock.contexts)];
        expect(sessions).toHaveLength(1);
        const [session] = sessions;
        if (!(session instanceof RemoteSession))
          throw new Error("Expected a remote session");
        const onClosed = vi.fn();
        session.onClosed(onClosed);
        await advance(REMOTE_SESSION_LINGER_MS - 1);
        expect(closes()).toHaveLength(0);
        expect(session.isClosed()).toBe(false);
        expect(onClosed).not.toHaveBeenCalled();
        await advance(1);
        expect(closes()).toHaveLength(1);
        expect(closes()[0]).toBe(session);
        expect(session.isClosed()).toBe(true);
        expect(onClosed).toHaveBeenCalledTimes(1);
      },
    };
  }

  const advance = (ms: number): Promise<void> =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });

  it("keeps the session that raised nobody-signed-in dialing on its ladder after the window's reads move to another computer, and drops the state when an open is admitted", async () => {
    const { hostId, peer, entry, fixture, dialed, lost, admitted, reached } =
      await startRemoteHost();
    peer.refuseEveryOpen = remoteDoorRefusal(NOBODY_SIGNED_IN_CASE);
    const sessions = watchSessions();
    vi.stubGlobal("WebSocket", FakeNativeWebSocket);
    applySnapshot({ targetHostId: ELSEWHERE_HOST_ID });
    render(
      inRuntime(
        fixture,
        <TabHostContext.Provider value={hostId}>
          <SandboxTileStateFrame staysOpen={false}>
            <p>tile</p>
          </SandboxTileStateFrame>
        </TabHostContext.Provider>,
      ),
    );
    const read = messengerReads(fixture);

    read(hostId, entry.websocketUrl ?? "");
    await reached(lost.nth(1));
    expect(hostDoorStateFor(hostId)?.kind).toBe("nobody-signed-in");
    expect(screen.getByTestId("tile-door-cover")).toBeTruthy();
    expect(sessions.startedCount()).toBe(1);

    // The window reads another computer: the messenger's one host slot gives
    // this computer's binding up, and the tile's hold is what is left on it.
    read(ELSEWHERE_HOST_ID, "ws://elsewhere.test/rpc");

    // Past the linger an unheld session would close. This one dials each rung
    // inside its jitter window, from the one session.
    let loss = 1;
    for (
      let waitedMs = 0;
      waitedMs < REMOTE_SESSION_LINGER_MS + 30_000;
      loss += 1
    ) {
      await reached(lost.nth(loss));
      const rungMs = Math.min(1_000 * 2 ** (loss - 1), 30_000);
      expect(dialed.count()).toBe(loss);
      await advance(rungMs / 2 - 1);
      expect(dialed.count()).toBe(loss);
      await advance(rungMs / 2 + 1);
      expect(sessions.closes()).toHaveLength(0);
      await reached(dialed.nth(loss + 1));
      waitedMs += rungMs;
    }

    await reached(lost.nth(loss));
    peer.refuseEveryOpen = null;
    await advance(Math.min(1_000 * 2 ** (loss - 1), 30_000));
    await reached(admitted.nth(1));

    expect(hostDoorStateFor(hostId)).toBeNull();
    expect(screen.queryByTestId("tile-door-cover")).toBeNull();
    expect(sessions.startedCount()).toBe(1);
    expect(sessions.closes()).toHaveLength(0);
  });

  it.each([
    "the surface unmounts",
    "the state clears",
    "the state is replaced by membership-removed",
  ] as const)(
    "lets go of the held session when %s, and the session closes after its linger",
    async (release) => {
      const { hostId, peer, fixture, lost, admitted, reached } =
        await startRemoteHost();
      const refusal = remoteDoorRefusal(NOBODY_SIGNED_IN_CASE);
      peer.refuseEveryOpen = refusal;
      const sessions = watchSessions();
      appHostDoorObserver(hostId).refused(refusal);
      const held = render(inRuntime(fixture, <HoldProbe hostId={hostId} />));
      await reached(lost.nth(1));
      expect(sessions.startedCount()).toBe(1);

      if (release === "the surface unmounts") {
        held.unmount();
      } else if (release === "the state clears") {
        peer.refuseEveryOpen = null;
        await advance(1_000);
        await reached(admitted.nth(1));
        expect(hostDoorStateFor(hostId)).toBeNull();
      } else {
        act(() => {
          appHostDoorObserver(hostId).refused(
            remoteDoorRefusal(MEMBERSHIP_REMOVED_CASE),
          );
        });
        expect(hostDoorStateFor(hostId)?.kind).toBe("membership-removed");
      }
      await sessions.expectCloseAtLingerExpiry();
    },
  );

  it("moves the hold to the new transport when the held row's relay address changes, and the old address's session closes at once", async () => {
    const { hostId, peer, entry, fixture, dialed, lost, reached, until } =
      await startRemoteHost();
    const refusal = remoteDoorRefusal(NOBODY_SIGNED_IN_CASE);
    peer.refuseEveryOpen = refusal;
    const sessions = watchSessions();
    appHostDoorObserver(hostId).refused(refusal);
    render(inRuntime(fixture, <HoldProbe hostId={hostId} />));
    await reached(lost.nth(1));
    const dialsBefore = dialed.count();

    // The session on the new address supersedes the old one, which the
    // session cache closes when the new one is taken, without a linger.
    await showRows(fixture, [
      { ...entry, websocketUrl: "wss://relay.test/attach-moved" },
    ]);

    expect(sessions.startedCount()).toBe(2);
    expect(sessions.closes()).toHaveLength(1);
    await until(() => dialed.count() > dialsBefore);
    expect(hostDoorStateFor(hostId)?.kind).toBe("nobody-signed-in");
  });

  it("lets a held session go when its row turns confirmed offline, dials nothing after it closes, and holds it again when the row is dialable", async () => {
    const { hostId, peer, entry, fixture, dialed, lost, reached, until } =
      await startRemoteHost();
    const refusal = remoteDoorRefusal(NOBODY_SIGNED_IN_CASE);
    peer.refuseEveryOpen = refusal;
    const sessions = watchSessions();
    const mints = vi.mocked(fetch);
    appHostDoorObserver(hostId).refused(refusal);
    render(inRuntime(fixture, <HoldProbe hostId={hostId} />));
    await reached(lost.nth(1));
    expect(sessions.startedCount()).toBe(1);

    // Offline past the relay fuse's grace, and no open was ever admitted.
    await showRows(fixture, [
      {
        ...entry,
        transportDialability: "not-dialable",
        relayFuseGrace: false,
        remoteStatus: { ...entry.remoteStatus, connectivity: "offline" },
      },
    ]);
    await sessions.expectCloseAtLingerExpiry();

    const dialsAtClose = dialed.count();
    const mintsAtClose = mints.mock.calls.length;
    await advance(4 * 30_000);
    expect(dialed.count()).toBe(dialsAtClose);
    expect(mints.mock.calls.length).toBe(mintsAtClose);

    await showRows(fixture, [entry]);
    await until(() => dialed.count() > dialsAtClose);

    expect(sessions.startedCount()).toBe(2);
    expect(hostDoorStateFor(hostId)?.kind).toBe("nobody-signed-in");
  });

  /** The window drawing A's nobody-signed-in cover, with A refusing every open. */
  async function startDrawnCover() {
    const rig = await startRemoteHost();
    const refusal = remoteDoorRefusal(NOBODY_SIGNED_IN_CASE);
    rig.peer.refuseEveryOpen = refusal;
    const sessions = watchSessions();
    applySnapshot({ targetHostId: rig.hostId });
    act(() => {
      appHostDoorObserver(rig.hostId).refused(refusal);
    });
    // The fixture renders the modal with no other holder because the modal's
    // hold is the unit under test.
    renderHostWithRuntime(
      rig.fixture,
      { ...EMPTY_PRESENTATION, targetKind: "remote", canManageHost: true },
      false,
      GATE_OPEN,
    );
    const coverTitle = (): string | null =>
      screen.queryByTestId("window-host-modal-title")?.textContent ?? null;
    expect(coverTitle()).toBe(NOBODY_SIGNED_IN_CASE.coverTitle);
    // The hold builds its client inside the render's effects, and starts its
    // session there.
    expect(sessions.startedCount()).toBe(1);
    await rig.reached(rig.lost.nth(1));
    return { ...rig, sessions, coverTitle };
  }

  it("the window's cover holds its computer's session while it is drawn", async () => {
    const { peer, dialed, lost, admitted, reached, sessions, coverTitle } =
      await startDrawnCover();

    // Each rung dials once inside its jitter window, past the linger, from
    // the one session.
    let loss = 1;
    for (
      let waitedMs = 0;
      waitedMs < REMOTE_SESSION_LINGER_MS + 30_000;
      loss += 1
    ) {
      await reached(lost.nth(loss));
      const rungMs = Math.min(1_000 * 2 ** (loss - 1), 30_000);
      expect(dialed.count()).toBe(loss);
      await advance(rungMs / 2 - 1);
      expect(dialed.count()).toBe(loss);
      await advance(rungMs / 2 + 1);
      expect(sessions.closes()).toHaveLength(0);
      await reached(dialed.nth(loss + 1));
      expect(coverTitle()).toBe(NOBODY_SIGNED_IN_CASE.coverTitle);
      waitedMs += rungMs;
    }

    await reached(lost.nth(loss));
    peer.refuseEveryOpen = null;
    await advance(Math.min(1_000 * 2 ** (loss - 1), 30_000));
    await reached(admitted.nth(1));

    expect(screen.queryByText(NOBODY_SIGNED_IN_CASE.coverTitle)).toBeNull();
    expect(sessions.startedCount()).toBe(1);
    expect(sessions.closes()).toHaveLength(0);
  });

  it.each([
    "the sign-out question opens over it",
    "the modal unmounts",
  ] as const)(
    "the window's cover lets its computer's session go when %s, and the session closes after its linger with no dial after",
    async (release) => {
      const { hostId, dialed, sessions } = await startDrawnCover();

      if (release === "the sign-out question opens over it") {
        act(() => {
          useSignOutConfirmStore.getState().setOpen(true);
        });
        expect(screen.queryByText(NOBODY_SIGNED_IN_CASE.coverTitle)).toBeNull();
        expect(hostDoorStateFor(hostId)?.kind).toBe("nobody-signed-in");
      } else {
        cleanup();
      }
      await sessions.expectCloseAtLingerExpiry();

      const dialsAtClose = dialed.count();
      await advance(4 * 30_000);
      expect(dialed.count()).toBe(dialsAtClose);
    },
  );

  // A negative control: the window's own stream keeps this session whether
  // or not the hold is there; what it pins is that the hold adds no second.
  it("control: a hold mounted over the session the window's own stream already dials builds no second session", async () => {
    const sessions = watchSessions();
    const { hostId, fixture, dialed, lost, reached } =
      await startRemoteTileStream([remoteDoorRefusal(NOBODY_SIGNED_IN_CASE)]);
    await reached(lost.nth(1));
    expect(hostDoorStateFor(hostId)?.kind).toBe("nobody-signed-in");
    expect(sessions.startedCount()).toBe(1);

    // The hold builds its client inside the render's effects, and a session
    // it built would have started there.
    render(inRuntime(fixture, <HoldProbe hostId={hostId} />));

    expect(sessions.startedCount()).toBe(1);
    expect(dialed.count()).toBe(1);
  });

  it("a hold with no runner host above it renders, and builds no session for a computer nobody is signed in on", async () => {
    const { hostId, peer, fixture, dialed } = await startRemoteHost();
    const sessions = watchSessions();
    act(() => {
      appHostDoorObserver(hostId).refused(
        remoteDoorRefusal(NOBODY_SIGNED_IN_CASE),
      );
    });
    expect(hostDoorStateFor(hostId)?.kind).toBe("nobody-signed-in");

    // The runtime, its auth and the computer's row are there; only the runner
    // host is not. The hold builds inside the render's effects.
    expect(() =>
      render(
        <HostRuntimeContext.Provider value={fixture.binding}>
          <HoldProbe hostId={hostId} />
        </HostRuntimeContext.Provider>,
      ),
    ).not.toThrow();

    expect(sessions.startedCount()).toBe(0);
    expect(dialed.count()).toBe(0);
    expect(peer.openCount).toBe(0);

    // Control: the same tree under a runner host holds the computer.
    render(inRuntime(fixture, <HoldProbe hostId={hostId} />));

    expect(sessions.startedCount()).toBe(1);
  });

  it.each([
    "never built",
    "closed for good, inside its kept refusal's time",
  ] as const)(
    "a press makes sure an attempt is under way now: it starts one unless one is already in flight; on a computer refused for good with its session %s, it puts one OPEN on the wire",
    async (history) => {
      const { hostId, peer, fixture, dialed, until } = await startRemoteHost();
      const refusal = remoteDoorRefusal(HOST_CLAIMED_CASE);
      peer.refuseEveryOpen = refusal;
      const messenger = windowMessenger(fixture);
      const requested = vi.spyOn(messenger, "request");
      const statusReads = (): number =>
        requested.mock.calls.filter(
          ([method]) => method === "environment.status",
        ).length;
      const binding = bindingOver(fixture, messenger);
      const { hook, statusFetch } = renderReadRefusal(fixture, binding, hostId);

      if (history === "never built") {
        act(() => {
          appHostDoorObserver(hostId).refused(refusal);
        });
      } else {
        // The first read's refusal ends the session for good and leaves the
        // messenger keeping it; the press below comes well inside that time.
        const first = binding.hostClient
          .createRequesterForHostId(hostId)
          .requestWithSignal(
            "environment.status",
            {},
            new AbortController().signal,
          )
          .then(
            () => "answered",
            () => "refused",
          );
        const settled: { value: string | null } = { value: null };
        void first.then((value) => {
          settled.value = value;
        });
        await until(() => settled.value !== null);
        expect(settled.value).toBe("refused");
        expect(hostDoorStateFor(hostId)?.kind).toBe("host-claimed");
      }
      expect(hook.result.current.refused).toBe(true);
      const dialsBefore = dialed.count();
      const opensBefore = peer.openCount;
      const readsBefore = statusReads();

      act(() => {
        hook.result.current.retryStatus();
      });
      expect(statusFetch()).toBe("fetching");
      await until(() => statusFetch() !== "fetching");

      expect(dialed.count() - dialsBefore).toBe(1);
      expect(peer.openCount - opensBefore).toBe(1);
      expect(statusReads() - readsBefore).toBe(1);
    },
  );

  it("a press makes sure an attempt is under way now: it starts one unless one is already in flight; it redials the session its tile holds at the press, after the window's reads moved on and the linger passed", async () => {
    const { hostId, peer, entry, fixture, dialed, dialedAt, lost, until } =
      await startRemoteHost();
    peer.refuseEveryOpen = remoteDoorRefusal(NOBODY_SIGNED_IN_CASE);
    const sessions = watchSessions();
    const redialIfWaiting = vi.spyOn(
      RemoteSession.prototype,
      "redialIfWaiting",
    );
    onTestFinished(() => {
      redialIfWaiting.mockRestore();
    });
    vi.stubGlobal("WebSocket", FakeNativeWebSocket);
    applySnapshot({ targetHostId: ELSEWHERE_HOST_ID });
    render(
      inRuntime(
        fixture,
        <TabHostContext.Provider value={hostId}>
          <SandboxTileStateFrame staysOpen={false}>
            <p>tile</p>
          </SandboxTileStateFrame>
        </TabHostContext.Provider>,
      ),
    );
    const read = messengerReads(fixture);
    read(hostId, entry.websocketUrl ?? "");
    const closedSession = (): boolean => sessions.closes().length > 0;
    await until(() => lost.count() >= 1);
    read(ELSEWHERE_HOST_ID, "ws://elsewhere.test/rpc");

    // The linger passes while the session keeps dialing its ladder.
    let loss = 1;
    for (
      let waitedMs = 0;
      waitedMs < REMOTE_SESSION_LINGER_MS + 30_000;
      loss += 1
    ) {
      await until(() => lost.count() >= loss || closedSession());
      if (closedSession()) break;
      const rungMs = Math.min(1_000 * 2 ** (loss - 1), 30_000);
      await advance(rungMs);
      await until(() => dialed.count() > loss || closedSession());
      waitedMs += rungMs;
    }
    await until(() => lost.count() >= loss || closedSession());

    // The read goes through a runtime messenger as the app builds it, so a
    // second session, or a refusal before any OPEN, would show.
    const messenger = windowMessenger(fixture);
    const requested = vi.spyOn(messenger, "request");
    const statusReads = (): number =>
      requested.mock.calls.filter(([method]) => method === "environment.status")
        .length;
    const { hook } = renderReadRefusal(
      fixture,
      bindingOver(fixture, messenger),
      hostId,
    );
    const dialsBefore = dialed.count();
    const opensBefore = peer.openCount;
    const lostBefore = lost.count();
    const pressedAt = Date.now();
    act(() => {
      hook.result.current.retryStatus();
    });
    // Only a woken session dials before its rung; without a wake nothing
    // would dial on this instant, so the wait below is entered only after one.
    expect(redialIfWaiting).toHaveBeenCalledTimes(1);
    await until(() => lost.count() > lostBefore);

    expect(dialed.count() - dialsBefore).toBe(1);
    expect(dialedAt[dialsBefore]).toBe(pressedAt);
    expect(peer.openCount - opensBefore).toBe(1);
    expect(statusReads()).toBe(1);
    expect(sessions.startedCount()).toBe(1);
    expect(sessions.closes()).toHaveLength(0);
  });

  /**
   * A tile's session to a computer nobody is signed in on, four dials down its
   * ladder, and a status read parked on it until the 8s rung armed now. The
   * read goes through the window's messenger under the retry layer the app
   * composes, with the app's own door predicate.
   */
  async function startParkedStatusRead() {
    const rig = await startRemoteHost();
    const { hostId, peer, entry, fixture, dialed, lost, until } = rig;
    peer.refuseEveryOpen = remoteDoorRefusal(NOBODY_SIGNED_IN_CASE);
    vi.stubGlobal("WebSocket", FakeNativeWebSocket);
    applySnapshot({ targetHostId: ELSEWHERE_HOST_ID });
    render(
      inRuntime(
        fixture,
        <TabHostContext.Provider value={hostId}>
          <SandboxTileStateFrame staysOpen={false}>
            <p>tile</p>
          </SandboxTileStateFrame>
        </TabHostContext.Provider>,
      ),
    );
    messengerReads(fixture)(hostId, entry.websocketUrl ?? "");
    for (let loss = 1; loss < 4; loss += 1) {
      await until(() => lost.count() >= loss);
      await advance(1_000 * 2 ** (loss - 1));
      await until(() => dialed.count() > loss);
    }
    await until(() => lost.count() >= 4);
    expect(hostDoorStateFor(hostId)?.kind).toBe("nobody-signed-in");

    const transport = windowMessenger(fixture);
    const attempts = vi.spyOn(transport, "request");
    const binding = bindingOver(
      fixture,
      createDoorAwareRetryingMessenger(
        transport,
        DEFAULT_TRANSPORT_RETRY_POLICY,
        hostNobodySignedIn,
        null,
      ),
    );
    const { hook: press, queryClient } = renderReadRefusal(
      fixture,
      binding,
      hostId,
    );
    const options = environmentStatusQueryOptions(binding, hostId, true);
    const statusOf = () => queryClient.getQueryState(options.queryKey);
    const dialsBefore = dialed.count();
    const opensBefore = peer.openCount;
    const lostBefore = lost.count();
    act(() => {
      void queryClient
        .fetchQuery({ ...options, retry: false })
        .catch(() => undefined);
    });
    await until(() => attempts.mock.calls.length >= 1);
    expect(statusOf()?.fetchStatus).toBe("fetching");
    expect(dialed.count()).toBe(dialsBefore);

    /**
     * Past any retry backoff, and short of the rung after the next dial
     * (16s, so at least 8s away).
     */
    const dialEnds = async (): Promise<void> => {
      await until(() => lost.count() > lostBefore);
      await advance(DEFAULT_TRANSPORT_RETRY_POLICY.maxDelayMs);
    };
    return {
      ...rig,
      press,
      attempts,
      statusOf,
      dialsBefore,
      opensBefore,
      dialEnds,
    };
  }

  it("settles a status read of a computer nobody is signed in on when its session's next refused dial ends", async () => {
    const parked = await startParkedStatusRead();

    await advance(8_000);
    await parked.dialEnds();

    expect(parked.statusOf()?.fetchStatus).toBe("idle");
    expect(parked.statusOf()?.status).toBe("error");
    expect(parked.dialed.count() - parked.dialsBefore).toBe(1);
    expect(parked.attempts).toHaveBeenCalledTimes(1);
  });

  it("redials at a Try again pressed while that status read is parked, and the press joins it", async () => {
    const parked = await startParkedStatusRead();
    const redialIfWaiting = vi.spyOn(
      RemoteSession.prototype,
      "redialIfWaiting",
    );
    onTestFinished(() => {
      redialIfWaiting.mockRestore();
    });
    const pressedAt = Date.now();

    act(() => {
      parked.press.result.current.retryStatus();
    });
    // Only a woken session dials before its rung; without a wake nothing
    // would dial on this instant, so the wait below is entered only after one.
    expect(redialIfWaiting).toHaveBeenCalledTimes(1);
    await parked.dialEnds();

    expect(parked.dialedAt[parked.dialsBefore]).toBe(pressedAt);
    expect(parked.dialed.count() - parked.dialsBefore).toBe(1);
    expect(parked.peer.openCount - parked.opensBefore).toBe(1);
    // One send: the press started no second read.
    expect(parked.attempts).toHaveBeenCalledTimes(1);
    expect(parked.statusOf()?.fetchStatus).toBe("idle");
    expect(parked.statusOf()?.errorUpdateCount).toBe(1);
  });

  it("puts a computer's status read through to its transport's OPEN on the admitted session when an admission clears its host-claimed state inside the messenger's kept refusal", async () => {
    const { hostId, peer, fixture, until } = await startRemoteHost();
    peer.refuseEveryOpen = remoteDoorRefusal(HOST_CLAIMED_CASE);
    const binding = bindingOver(fixture, windowMessenger(fixture));
    const queryClient = new QueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        <RunnerHostProvider runnerHost={fixture.runnerHost}>
          <HostRuntimeContext.Provider value={binding}>
            <DoorClearStatusRead />
          </HostRuntimeContext.Provider>
        </RunnerHostProvider>
      </QueryClientProvider>,
    );
    const options = environmentStatusQueryOptions(binding, hostId, true);
    const statusOf = () => queryClient.getQueryState(options.queryKey);
    // The first read is refused for good: the messenger keeps that refusal,
    // and the door says host-claimed.
    void queryClient
      .fetchQuery({ ...options, retry: false })
      .catch(() => undefined);
    await until(() => statusOf()?.status === "error");
    expect(hostDoorStateFor(hostId)?.kind).toBe("host-claimed");
    peer.refuseEveryOpen = null;
    const opensBefore = peer.openCount;
    const failuresBefore = statusOf()?.errorUpdateCount ?? 0;
    const fetchesStarted = { count: 0 };
    onTestFinished(
      queryClient.getQueryCache().subscribe((event) => {
        if (event.type === "updated" && event.action.type === "fetch")
          fetchesStarted.count += 1;
      }),
    );

    // Well inside the kept refusal's time: the clock has not moved.
    act(() => {
      onTestFinished(appHostDoorObserver(hostId).admitted());
    });
    await until(() => fetchesStarted.count >= 1);
    await until(() => statusOf()?.fetchStatus === "idle");

    // This peer's manifest has no environment.status, so the read ends there,
    // after its OPEN was admitted; a kept refusal would end it with none.
    expect(peer.openCount - opensBefore).toBe(1);
    expect(statusOf()?.errorUpdateCount).toBe(failuresBefore + 1);
  });

  it("lists the nobody-signed-in capability on the open a tile's remote stream sends", async () => {
    const { peer, log, reached } = await startRemoteTileStream([]);

    await reached(log.opened.nth(1));

    expect(peer.opens).toHaveLength(1);
    expect(peer.opens[0]?.capabilities).toEqual(
      expect.arrayContaining([CLIENT_CAPABILITY_NOBODY_SIGNED_IN_V1]),
    );
  });

  /*
   * The same dials, at the same pace, whichever reason ends them: the host
   * ends the connection it admitted at its recheck, refuses the next three
   * opens, then admits one. Nobody presses anything.
   */
  it.each([HOST_CLAIMED_CASE, MEMBERSHIP_REMOVED_CASE] as const)(
    "rebuilds a remote stream ended by $doorReason at once, then after 1s, 2s and 4s, and drops the state when an open is admitted",
    async (testCase) => {
      const refusal = remoteDoorRefusal(testCase);
      const {
        hostId,
        peer,
        dialed,
        dialedAt,
        signInRecovery,
        log,
        reached,
        surface,
        expectRefusedCover,
      } = await startRemoteTileStream([]);

      await reached(log.opened.nth(1));
      expect(hostDoorStateFor(hostId)).toBeNull();
      const titleBeforeRefusal = narratorTitle(surface());

      peer.refuseNextOpens([refusal, refusal, refusal]);
      await peer.sendSessionFatal(refusal);
      await reached(log.closed.nth(1));
      expectRefusedCover(testCase);

      // The first quick close rebuilds at once; each one after it waits twice as long.
      const delaysMs = [0, 1_000, 2_000, 4_000];
      for (const [index, delayMs] of delaysMs.entries()) {
        const rebuilds = index + 1;
        if (delayMs > 0) {
          await act(async () => {
            await vi.advanceTimersByTimeAsync(delayMs - 1);
          });
          expect(log.builtAt).toHaveLength(rebuilds);
          await act(async () => {
            await vi.advanceTimersByTimeAsync(1);
          });
        }
        expect(log.builtAt).toHaveLength(rebuilds + 1);
        await reached(dialed.nth(rebuilds + 1));
        if (rebuilds < delaysMs.length) {
          await reached(log.closed.nth(rebuilds + 1));
          expectRefusedCover(testCase);
        }
      }
      await reached(log.opened.nth(2));

      expect(hostDoorStateFor(hostId)).toBeNull();
      // For host_claimed the title alone cannot tell cleared from not cleared: the store assertion above does.
      expect(narratorTitle(surface())).toBe(titleBeforeRefusal);
      const waitedSinceClose = (instants: readonly number[]): number[] =>
        instants.slice(1).map((at, index) => at - log.closedAt[index]);
      expect(waitedSinceClose(log.builtAt)).toEqual(delaysMs);
      expect(waitedSinceClose(dialedAt)).toEqual(delaysMs);
      expect(peer.openCount).toBe(5);
      expect(peer.errors).toEqual([]);
      // The refusal ends each session for good, and never starts sign-in recovery.
      expect(log.closed.count()).toBe(4);
      expect(signInRecovery).not.toHaveBeenCalled();
      // The per-stream reopen lanes would take this close too.
      expect(
        log.closeReasons.map((reason) => isReopenableHostStreamClose(reason)),
      ).toEqual([true, true, true, true]);
    },
  );

  it("draws the older-host cover after a real host-token refusal when the directory version is unknown", async () => {
    const hostId = "host-token-older-host-cover";
    // A team's computer is never handed the person's sign-in, so its bare
    // refusal of the host-only token is the end: no attach follows it.
    const stream = await openLocalStreamOnHostOnlyToken(hostId, {
      kind: "team",
      id: "team-1",
      name: "Team",
    });
    try {
      act(() => {
        stream.socket.fireMessage(bareRefusalFrame);
      });

      await waitFor(() =>
        expect(hostDoorStateFor(hostId)?.kind).toBe("older-host"),
      );
      expect(
        (await screen.findByTestId("window-host-startup-card-title"))
          .textContent,
      ).toBe("Host update needed");
      expect(
        screen.getByTestId("window-host-modal-update-host").textContent,
      ).toBe("Update now");
      expect(
        screen.getByTestId("window-host-modal-incompatible-detail").textContent,
      ).not.toContain("Host version:");
      expect(stream.signInRecoveryCalls()).toBe(0);
      expect(stream.mintCalls()).toBe(0);
      expect(stream.hostTokens.current(USER_A, hostId)?.token).toBe(
        HOST_ONLY_TOKEN,
      );
    } finally {
      stream.close();
    }
  });

  it("draws no cover when the person's own computer refuses the host-only token bare and the sign-in attach that follows is refused bare too", async () => {
    const hostId = "host-token-sign-in-attach-refused";
    const stream = await openLocalStreamOnHostOnlyToken(hostId, null);
    try {
      act(() => {
        stream.socket.fireMessage(bareRefusalFrame);
      });
      // The released way: the stream attaches again with the person's sign-in.
      await waitFor(() =>
        expect(FakeNativeWebSocket.instances).toHaveLength(2),
      );
      const signInSocket = FakeNativeWebSocket.instances.at(1);
      if (signInSocket === undefined) throw new Error("sign-in socket missing");
      signInSocket.fireOpen();
      await waitFor(() =>
        expect(sentFramesOfKind(signInSocket, "open")).toHaveLength(1),
      );
      expect(sentFramesOfKind(signInSocket, "open").at(0)?.token).toBe(
        SIGN_IN_TOKEN_OF_PERSON,
      );
      expect(hostDoorStateFor(hostId)).toBeNull();

      act(() => {
        signInSocket.fireMessage(bareRefusalFrame);
      });

      // That refusal is the person's sign-in's: recovery is asked, and the door is told nothing.
      await waitFor(() => expect(stream.signInRecoveryCalls()).toBe(1));
      expect(hostDoorStateFor(hostId)).toBeNull();
      expect(screen.queryByTestId("window-host-startup-layer")).toBeNull();
      expect(stream.mintCalls()).toBe(0);
    } finally {
      stream.close();
    }
  });

  it("a served remote window follows its live directory row below the floor without replacing the window", async () => {
    const fixture = await createModalHostRuntimeFixture(
      remoteHostEntry(MINIMUM_HOST_VERSION, "current"),
      "normal",
    );
    applySnapshot({
      attached: true,
      effectiveHostId: REMOTE_HOST_ID,
      targetHostId: REMOTE_HOST_ID,
      leases: [lease({ hostId: REMOTE_HOST_ID, status: "ready", dead: null })],
    });

    renderHostWithRuntime(
      fixture,
      { ...EMPTY_PRESENTATION, targetKind: "remote", localBootIntent: false },
      false,
      GATE_OPEN,
    );

    expect(screen.queryByTestId("window-host-startup-layer")).toBeNull();
    const narrationInstanceId = narrationRound2Harness.activeInstanceId;
    expect(narrationInstanceId).not.toBe(0);
    const atFloor = fixture.directory.findById(REMOTE_HOST_ID);
    if (atFloor === null || !isRemoteHostDirectoryEntry(atFloor)) {
      throw new Error("the selected remote directory row was missing");
    }
    expect(useSelectionAuthorityStore.getState().effectiveHostId).toBe(
      REMOTE_HOST_ID,
    );
    expect(atFloor.version).toBe("9.9.9");
    expect(atFloor.remoteStatus.appVersion).toBe(MINIMUM_HOST_VERSION);

    await act(async () => {
      fixture.rows.current = [remoteHostEntry("1.5.4", "current")];
      await fixture.directory.refresh();
    });

    const surface = await screen.findByTestId("window-host-startup-card");
    expect(narrationRound2Harness.activeInstanceId).toBe(narrationInstanceId);
    const belowFloor = fixture.directory.findById(REMOTE_HOST_ID);
    if (belowFloor === null || !isRemoteHostDirectoryEntry(belowFloor)) {
      throw new Error("the downgraded remote directory row was missing");
    }
    expect(useSelectionAuthorityStore.getState().effectiveHostId).toBe(
      REMOTE_HOST_ID,
    );
    expect(belowFloor.version).toBe(atFloor.version);
    expect(belowFloor.remoteStatus.appVersion).toBe("1.5.4");
    expect(surface.getAttribute("data-cause")).toBe("no-usable-host");
    expect(surface.getAttribute("data-variant")).toBe("update-host");
    expect(
      within(surface).getByTestId("window-host-startup-card-title").textContent,
    ).toBe("Host update needed");
    expect(
      within(surface).getByTestId("window-host-startup-card-description")
        .textContent,
    ).toBe(
      "That computer's Traycer Host is running a version this app can't talk to. Update it to continue - its agents and history are untouched.",
    );
  });

  it("keeps the real older-host cover unchanged when a warm remote session's linger redial fails", async () => {
    const peer = new RemoteMuxTestPeer();
    const relayAttachUrl = "wss://relay.test/attach";
    const hostId = REMOTE_HOST_ID;
    const floorEntry: RemoteHostDirectoryEntry = {
      ...remoteHostEntry(MINIMUM_HOST_VERSION, "current"),
      publicKey: peer.hostPublicKey,
      pqPublicKey: peer.hostPqPublicKeyWire,
      websocketUrl: relayAttachUrl,
    };
    const fixture = await createModalHostRuntimeFixture(floorEntry, "normal");
    applySnapshot({
      attached: true,
      effectiveHostId: hostId,
      targetHostId: hostId,
      leases: [lease({ hostId, status: "ready", dead: null })],
    });
    renderHostWithRuntime(
      fixture,
      { ...EMPTY_PRESENTATION, targetKind: "remote", localBootIntent: false },
      false,
      GATE_OPEN,
    );
    expect(screen.queryByTestId("window-host-startup-layer")).toBeNull();

    const hostTokens = createHostTokenSource({
      persistence: createMemoryHostTokenPersistence(),
      mint: () => Promise.resolve({ kind: "no-sign-in" }),
      signIn: null,
      now: () => Date.now(),
    });
    await hostTokens.adopt(
      "user-1",
      hostId,
      {
        token: "host-only-token",
        expiresAtMs: Date.now() + 3_600_000,
      },
      hostTokens.era("user-1"),
      () => true,
    );
    const fetchMock = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            grant: "relay-pass",
            role: "client",
            expires_in: 300,
            session_grant: "relay-session-grant",
            session_grant_expires_in: 300,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const sockets: StreamWebSocketLike[] = [];
    let dialAttempts = 0;
    const failedRedial = Promise.withResolvers<void>();
    const webSocketFactory: IStreamWebSocketFactory = {
      create: (url, priority) => {
        dialAttempts += 1;
        if (dialAttempts === 1) {
          const socket = peer.factory.create(url, priority);
          sockets.push(socket);
          return socket;
        }

        const failedSocket: StreamWebSocketLike = {
          onopen: null,
          onmessage: null,
          onerror: null,
          onclose: null,
          send: () => undefined,
          close: () => undefined,
        };
        sockets.push(failedSocket);
        queueMicrotask(() => {
          const onerror = failedSocket.onerror;
          if (onerror === null) {
            failedRedial.reject(
              new Error("failed redial socket had no error handler"),
            );
            return;
          }
          onerror({ message: "relay network unavailable" });
          failedRedial.resolve();
        });
        return failedSocket;
      },
    };
    remoteSocketFactoryHarness.delegate = webSocketFactory;
    const provider = newProvider();
    signIn(provider, "user-1", "user-token");
    const bearer = liveBearer(provider);
    const auth: StreamAuthRevalidator = {
      revalidateForReconnect: () => Promise.resolve("rotated"),
    };
    const client = buildHostStreamClient({
      target: floorEntry,
      endpoint: () => null,
      bearer,
      cloudAuthorized: () => true,
      authnBaseUrl: "http://localhost:5005",
      auth,
      hostTokens,
      userId: "user-1",
      proactiveWakeEligible: false,
      autoStart: false,
      watchHostTokens: true,
    });
    if (client === null) throw new Error("remote stream client did not build");
    const sharedClient = buildHostStreamClient({
      target: floorEntry,
      endpoint: () => null,
      bearer,
      cloudAuthorized: () => true,
      authnBaseUrl: "http://localhost:5005",
      auth,
      hostTokens,
      userId: "user-1",
      proactiveWakeEligible: false,
      autoStart: false,
      watchHostTokens: true,
    });
    if (sharedClient === null)
      throw new Error("shared remote stream client did not build");
    const stream = client.subscribe("epic.subscribe", { epicId: "epic-a" });
    const sharedStream = sharedClient.subscribe("epic.subscribe", {
      epicId: "epic-b",
    });

    const toastError = vi.spyOn(toast, "error");
    let usingFakeTimers = false;
    // Registered with the runner, so a wait that never ends still releases
    // what this case opened before the next test runs.
    onTestFinished(() => {
      // The second dial settles this; a case that never reached it still
      // lets the act holding it finish. A settled promise ignores this.
      failedRedial.resolve();
      stream.close();
      sharedStream.close();
      client.close("test complete");
      sharedClient.close("test complete");
      toastError.mockRestore();
      remoteSocketFactoryHarness.delegate = null;
      clearHostDoorState(hostId);
      if (usingFakeTimers) {
        retireAllRemoteSessions();
        vi.useRealTimers();
      }
    });
    await waitFor(() => expect(peer.openCount).toBe(1));
    await waitFor(() => expect(hasReadyRemoteSession(hostId)).toBe(true));
    expect(dialAttempts).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(peer.errors).toEqual([]);
    const atFloor = fixture.directory.findById(hostId);
    if (atFloor === null || !isRemoteHostDirectoryEntry(atFloor)) {
      throw new Error("the connected remote directory row was missing");
    }
    expect(atFloor.remoteStatus.appVersion).toBe(MINIMUM_HOST_VERSION);

    await act(async () => {
      fixture.rows.current = [
        {
          ...remoteHostEntry("1.5.4", "current"),
          publicKey: peer.hostPublicKey,
          pqPublicKey: peer.hostPqPublicKeyWire,
          websocketUrl: relayAttachUrl,
        },
      ];
      await fixture.directory.refresh();
    });

    const surface = await screen.findByTestId("window-host-startup-card");
    expect(surface.getAttribute("data-cause")).toBe("no-usable-host");
    expect(surface.getAttribute("data-variant")).toBe("update-host");
    expect(
      within(surface).getByTestId("window-host-startup-card-title").textContent,
    ).toBe("Host update needed");
    expect(
      within(surface).getByTestId("window-host-startup-card-description")
        .textContent,
    ).toBe(
      "That computer's Traycer Host is running a version this app can't talk to. Update it to continue - its agents and history are untouched.",
    );
    expect(buttonsOf(surface)).toEqual(["Update now", "Open settings"]);
    expect(useSelectionAuthorityStore.getState().effectiveHostId).toBe(hostId);

    vi.useFakeTimers();
    usingFakeTimers = true;
    stream.close();
    sharedStream.close();
    client.close("release into shared-session linger");
    sharedClient.close("release into shared-session linger");
    expect(hasReadyRemoteSession(hostId)).toBe(true);
    expect(client.isClosed()).toBe(false);

    const firstSocket = sockets.at(0);
    if (firstSocket === undefined || firstSocket.onclose === null) {
      throw new Error("established relay socket had no close handler");
    }
    // A ready session's first recovery redial waits a random spread under one
    // second: pin it to 0 so the stopped clock reaches it.
    vi.spyOn(Math, "random").mockReturnValue(0);
    await act(async () => {
      firstSocket.onclose?.({
        code: 1006,
        reason: "relay connection interrupted",
        wasClean: false,
      });
      await vi.advanceTimersByTimeAsync(0);
      await failedRedial.promise;
    });
    expect(dialAttempts).toBe(2);
    expect(hasReadyRemoteSession(hostId)).toBe(false);
    expect(client.isClosed()).toBe(false);
    const belowFloor = fixture.directory.findById(hostId);
    if (belowFloor === null || !isRemoteHostDirectoryEntry(belowFloor)) {
      throw new Error("the downgraded remote directory row was missing");
    }
    expect(belowFloor.remoteStatus.appVersion).toBe("1.5.4");
    expect(useSelectionAuthorityStore.getState().effectiveHostId).toBe(hostId);
    expect(screen.getByTestId("window-host-startup-card")).toBe(surface);
    expect(surface.getAttribute("data-cause")).toBe("no-usable-host");
    expect(surface.getAttribute("data-variant")).toBe("update-host");
    expect(
      within(surface).getByTestId("window-host-startup-card-title").textContent,
    ).toBe("Host update needed");
    expect(
      within(surface).getByTestId("window-host-startup-card-description")
        .textContent,
    ).toBe(
      "That computer's Traycer Host is running a version this app can't talk to. Update it to continue - its agents and history are untouched.",
    );
    expect(buttonsOf(surface)).toEqual(["Update now", "Open settings"]);
    expect(toast).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
    expect(authErrorToastHarness.show).not.toHaveBeenCalled();
  });

  it("the real older-host cover offers Update now and Open settings before a remote update is pending", async () => {
    const fixture = await createModalHostRuntimeFixture(
      remoteHostEntry("1.5.4", "current"),
      "normal",
    );
    applySnapshot({
      attached: true,
      effectiveHostId: null,
      targetHostId: REMOTE_HOST_ID,
      leases: [],
    });

    renderHostWithRuntime(
      fixture,
      { ...EMPTY_PRESENTATION, targetKind: "remote", localBootIntent: false },
      false,
      GATE_OPEN,
    );

    const surface = await screen.findByTestId("window-host-startup-card");
    expect(surface.getAttribute("data-variant")).toBe("update-host");
    expect(
      within(surface).getByTestId("window-host-startup-card-title").textContent,
    ).toBe("Host update needed");
    expect(
      within(surface).getByTestId("window-host-startup-card-description")
        .textContent,
    ).toBe(
      "That computer's Traycer Host is running a version this app can't talk to. Update it to continue - its agents and history are untouched.",
    );
    expect(buttonsOf(surface)).toEqual(["Update now", "Open settings"]);
    expect(
      within(surface).queryByRole("button", { name: "Report issue" }),
    ).toBeNull();
  });

  it("the real older-host cover replaces Update now with the directory's pending lines", async () => {
    const fixture = await createModalHostRuntimeFixture(
      remoteHostEntry("1.5.4", "pending"),
      "normal",
    );
    applySnapshot({
      attached: true,
      effectiveHostId: null,
      targetHostId: REMOTE_HOST_ID,
      leases: [],
    });

    renderHostWithRuntime(
      fixture,
      { ...EMPTY_PRESENTATION, targetKind: "remote", localBootIntent: false },
      false,
      GATE_OPEN,
    );

    const surface = await screen.findByTestId("window-host-startup-card");
    expect(surface.getAttribute("data-variant")).toBe("update-host");
    expect(buttonsOf(surface)).toEqual(["Open settings"]);
    expect(within(surface).getByText("Update pending")).toBeTruthy();
    expect(
      within(surface).getByText(
        "Applied on this host's next check-in — within ~10 minutes, and only when no sessions are running.",
      ),
    ).toBeTruthy();
    expect(
      within(surface).queryByRole("button", { name: "Report issue" }),
    ).toBeNull();
  });

  it("the real older-host cover shows a failed update inline and restores its actions", async () => {
    const fixture = await createModalHostRuntimeFixture(
      remoteHostEntry("1.5.4", "current"),
      "fail-update",
    );
    applySnapshot({
      attached: true,
      effectiveHostId: null,
      targetHostId: REMOTE_HOST_ID,
      leases: [],
    });

    renderHostWithRuntime(
      fixture,
      { ...EMPTY_PRESENTATION, targetKind: "remote", localBootIntent: false },
      false,
      GATE_OPEN,
    );

    const surface = await screen.findByTestId("window-host-startup-card");
    expect(buttonsOf(surface)).toEqual(["Update now", "Open settings"]);
    fireEvent.click(
      within(surface).getByTestId("window-host-modal-update-host"),
    );

    const failure = await within(surface).findByRole("alert");
    expect(failure.textContent).toContain(
      "Couldn't reach Traycer to update this host.",
    );
    expect(hostPolicyPatchCalls).toBe(1);
    expect(authErrorToastHarness.show).not.toHaveBeenCalled();
    await waitFor(() => {
      const updateButton = within(surface).getByTestId(
        "window-host-modal-update-host",
      );
      if (!(updateButton instanceof HTMLButtonElement)) {
        throw new Error("Update now control is not a button");
      }
      expect(updateButton.disabled).toBe(false);
    });
    expect(buttonsOf(surface)).toEqual(["Update now", "Open settings"]);
    expect(
      within(surface).queryByRole("button", { name: "Report issue" }),
    ).toBeNull();
  });

  it("∅ (no-usable-host): settled failure — Retry, Report issue and Open settings(button) present; progress heading absent; attempt panel + log toggle present", async () => {
    // The reported defect on this arm (B4) was a live "starting" narration
    // drawn over a state where nothing is starting, with Retry and Report
    // issue beside it as if a real attempt were in flight. Pinned by the
    // negative assertions below so nobody restores it.
    hostStatus.data = BOOTSTRAP_MARKERS;
    applySnapshot({
      attached: true,
      effectiveHostId: null,
      targetHostId: LOCAL_HOST_ID,
      leases: [deadLease(LOCAL_HOST_ID, { reason: "offline" })],
    });

    renderHost(
      {
        ...EMPTY_PRESENTATION,
        targetKind: "local",
        localBootIntent: true,
        canManageHost: true,
      },
      false,
      // A real CLI, not the no-CLI default: `local-host-loading-toggle-details`
      // structurally cannot render without one (see
      // `local-host-loading.test.tsx`'s own positive/negative control pair),
      // so proving it PRESENT needs the positive shell.
      new MockTraycerCli(),
    );

    // Existence before absence: a modal that failed to render at all would
    // also satisfy every "absent" assertion below, and that exact shape has
    // already bitten this branch three times.
    await waitFor(() => {
      expect(screen.getByTestId("window-host-startup-card")).toBeTruthy();
    });
    expect(
      screen.getByTestId("window-host-startup-card").getAttribute("data-cause"),
    ).toBe("no-usable-host");
    const openSettings = screen.getByTestId("window-host-modal-open-settings");
    expect(openSettings).toBeTruthy();

    // Nothing is starting, so nothing narrates a start.
    expect(screen.queryByText("Starting Traycer…")).toBeNull();

    // The attempt panel is what explains this state, and it is present...
    expect(
      screen.getByTestId("local-host-bootstrap-log-path").textContent,
    ).toBe("/Users/me/.traycer/bootstrap.log");
    expect(screen.getByTestId("local-host-bootstrap-details")).toBeTruthy();
    // ...and the log disclosure toggle survives onto this arm - it is the one
    // way to take a stuck startup elsewhere, and it is TRUE here.
    expect(
      screen.getByTestId("local-host-loading-toggle-details"),
    ).toBeTruthy();

    // This IS the settled failure: Retry, Report issue, and Open settings as
    // an equal-weight button, all present.
    expect(screen.getByTestId("window-host-modal-retry")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Report issue" })).toBeTruthy();
    expect(openSettings.getAttribute("data-emphasis")).toBe("button");
    expect(buttonsOf(screen.getByTestId("window-host-startup-card"))).toEqual([
      "Show details",
      "Retry",
      "Open settings",
      "Report issue",
    ]);
  });

  // `HostControllerStatus.lastEnsureFailure`'s settled read, surfaced
  // on `DefaultHostReadinessPresentation` as `ensureFailure`. Same post-latch
  // ∅/local-lifecycle settled body as the test above, so the only variable is
  // `ensureFailure` itself.
  it("the settled ∅ narrator shows the ensure failure's own message verbatim", async () => {
    const SENTENCE =
      "the Traycer Host task is disabled in Task Scheduler; enable it or run `traycer host service install`";
    hostStatus.data = BOOTSTRAP_MARKERS;
    applySnapshot({
      attached: true,
      effectiveHostId: null,
      targetHostId: LOCAL_HOST_ID,
      leases: [deadLease(LOCAL_HOST_ID, { reason: "offline" })],
    });

    renderHost(
      {
        ...EMPTY_PRESENTATION,
        targetKind: "local",
        localBootIntent: true,
        canManageHost: true,
        ensureFailure: { message: SENTENCE, code: null },
      },
      false,
      new MockTraycerCli(),
    );

    await waitFor(() => {
      expect(screen.getByTestId("window-host-startup-card")).toBeTruthy();
    });
    const messageEl = screen.queryByTestId("host-ensure-failure-message");
    expect(messageEl).not.toBeNull();
    expect(messageEl?.textContent).toBe(SENTENCE);
    expect(messageEl?.className ?? "").toContain("line-clamp-4");
    expect(messageEl?.className ?? "").toContain("select-text");
  });

  it("control: ensureFailure: null renders no message, and the attempt body is unchanged", async () => {
    hostStatus.data = BOOTSTRAP_MARKERS;
    applySnapshot({
      attached: true,
      effectiveHostId: null,
      targetHostId: LOCAL_HOST_ID,
      leases: [deadLease(LOCAL_HOST_ID, { reason: "offline" })],
    });

    renderHost(
      {
        ...EMPTY_PRESENTATION,
        targetKind: "local",
        localBootIntent: true,
        canManageHost: true,
        ensureFailure: null,
      },
      false,
      new MockTraycerCli(),
    );

    await waitFor(() => {
      expect(screen.getByTestId("window-host-startup-card")).toBeTruthy();
    });
    expect(screen.queryByTestId("host-ensure-failure-message")).toBeNull();
    // Today's attempt body, unchanged by the new field's absence.
    expect(
      screen.getByTestId("local-host-bootstrap-log-path").textContent,
    ).toBe("/Users/me/.traycer/bootstrap.log");
    expect(screen.getByTestId("local-host-bootstrap-details")).toBeTruthy();
  });

  it("a REMOTE-only fleet: no local bootstrap body, no bootstrap log path", async () => {
    applySnapshot({
      attached: true,
      effectiveHostId: null,
      targetHostId: REMOTE_HOST_ID,
      leases: [deadLease(REMOTE_HOST_ID, { reason: "offline" })],
    });

    renderHost(
      {
        ...EMPTY_PRESENTATION,
        targetKind: "remote",
        localBootIntent: false,
      },
      false,
      undefined,
    );

    await waitFor(() => {
      expect(screen.getByTestId("window-host-startup-card")).toBeTruthy();
    });
    expect(screen.queryByTestId("local-host-bootstrap-log-path")).toBeNull();
  });

  it("cold-start on a REMOTE target draws nothing, whatever this machine's lane is doing", () => {
    // A fresh install on an account with remote hosts derives a remote as
    // effective while this machine's own host is still being installed.
    controllerStatus.data = {
      mutation: {
        kind: "ensure",
        progress: null,
        startedAt: "2026-01-01T00:00:00.000Z",
      },
    };
    applySnapshot({
      attached: true,
      effectiveHostId: REMOTE_HOST_ID,
      targetHostId: REMOTE_HOST_ID,
      leases: [
        lease({ hostId: REMOTE_HOST_ID, status: "connecting", dead: null }),
      ],
    });

    renderHostWithGate(
      {
        ...EMPTY_PRESENTATION,
        targetKind: "remote",
        localBootIntent: false,
      },
      false,
      new MockTraycerCli(),
      GATE_BLOCKING,
    );

    expect(narratorSurface()).toBeNull();
  });

  it("∅ on a REMOTE-only fleet keeps this machine's diagnostics OFF the card: the settled arm is the one place the target still gates", async () => {
    // An attempt panel
    // about a local install under "No host is available" on a fleet this
    // machine is not part of blames the wrong computer. Title + description +
    // actions are that arm's whole story.
    hostStatus.data = BOOTSTRAP_MARKERS;
    applySnapshot({
      attached: true,
      effectiveHostId: null,
      targetHostId: REMOTE_HOST_ID,
      leases: [deadLease(REMOTE_HOST_ID, { reason: "offline" })],
    });

    renderHost(
      {
        ...EMPTY_PRESENTATION,
        targetKind: "remote",
        localBootIntent: false,
      },
      false,
      new MockTraycerCli(),
    );

    await waitFor(() => {
      expect(screen.getByTestId("window-host-startup-card")).toBeTruthy();
    });
    expect(screen.queryByTestId("local-host-bootstrap-details")).toBeNull();
    expect(screen.queryByTestId("local-host-bootstrap-log-path")).toBeNull();
    expect(
      screen.queryByTestId("local-host-loading-toggle-details"),
    ).toBeNull();
    expect(screen.getByTestId("window-host-modal-open-settings")).toBeTruthy();
  });

  it("cold-start, healthy: draws nothing, though an attempt summary is available", () => {
    hostStatus.data = BOOTSTRAP_MARKERS;
    applySnapshot({
      attached: true,
      effectiveHostId: LOCAL_HOST_ID,
      targetHostId: LOCAL_HOST_ID,
      leases: [
        lease({ hostId: LOCAL_HOST_ID, status: "connecting", dead: null }),
      ],
    });

    renderHostWithGate(
      {
        ...EMPTY_PRESENTATION,
        targetKind: "local",
        localBootIntent: true,
      },
      false,
      new MockTraycerCli(),
      GATE_BLOCKING,
    );

    expect(narratorSurface()).toBeNull();
  });

  it("cold-start older host keeps the update title and exact remote description without Report issue", async () => {
    const fixture = await createModalHostRuntimeFixture(
      remoteHostEntry("1.5.4", "current"),
      "normal",
    );
    applySnapshot({
      attached: true,
      effectiveHostId: REMOTE_HOST_ID,
      targetHostId: REMOTE_HOST_ID,
      leases: [
        lease({
          hostId: REMOTE_HOST_ID,
          status: "connecting",
          dead: null,
        }),
      ],
    });

    renderHostWithRuntime(
      fixture,
      { ...EMPTY_PRESENTATION, targetKind: "remote", localBootIntent: false },
      false,
      GATE_BLOCKING,
    );

    const card = await screen.findByTestId("window-host-startup-card");
    expect(card.getAttribute("data-cause")).toBe("cold-start");
    expect(card.getAttribute("data-variant")).toBe("update-host");
    expect(
      within(card).getByTestId("window-host-startup-card-title").textContent,
    ).toBe("Host update needed");
    expect(
      within(card).getByTestId("window-host-startup-card-description")
        .textContent,
    ).toBe(
      "That computer's Traycer Host is running a version this app can't talk to. Update it to continue - its agents and history are untouched.",
    );
    expect(
      within(card).queryByRole("button", { name: "Report issue" }),
    ).toBeNull();
  });

  it("cold-start, slow (stage: slow): still draws nothing, since nothing has failed", () => {
    applySnapshot({
      attached: true,
      effectiveHostId: LOCAL_HOST_ID,
      targetHostId: LOCAL_HOST_ID,
      leases: [
        lease({ hostId: LOCAL_HOST_ID, status: "connecting", dead: null }),
      ],
    });

    renderHostWithGate(
      {
        ...EMPTY_PRESENTATION,
        targetKind: "local",
        localBootIntent: true,
        canManageHost: true,
        stage: "slow",
      },
      false,
      undefined,
      GATE_BLOCKING,
    );

    expect(narratorSurface()).toBeNull();
  });

  it("cold-start, settled failure (provisioningError set): Retry, Report issue and Open settings(button) present; spinner + stage line absent; attempt panel + log toggle present", async () => {
    applySnapshot({
      attached: true,
      effectiveHostId: LOCAL_HOST_ID,
      targetHostId: LOCAL_HOST_ID,
      leases: [
        lease({ hostId: LOCAL_HOST_ID, status: "connecting", dead: null }),
      ],
    });

    // The markers must be AVAILABLE for the body assertions below to mean
    // anything - the attempt panel is what replaces the loading body here, and
    // without markers it renders nothing and "no heading" would be satisfied by
    // an empty body.
    hostStatus.data = BOOTSTRAP_MARKERS;

    renderHostWithGate(
      {
        ...EMPTY_PRESENTATION,
        targetKind: "local",
        localBootIntent: true,
        canManageHost: true,
        provisioningError: new Error("bootstrap exited 1"),
      },
      false,
      new MockTraycerCli(),
      GATE_BLOCKING,
    );

    await waitFor(() => {
      expect(screen.getByTestId("window-host-startup-card")).toBeTruthy();
    });
    const card = screen.getByTestId("window-host-startup-card");
    expect(card.getAttribute("data-cause")).toBe("cold-start");
    expect(card.getAttribute("data-variant")).toBe("offline");
    const openSettings = screen.getByTestId("window-host-modal-open-settings");
    expect(openSettings).toBeTruthy();
    // A SETTLED failure gets its heading back - a crash report under no title
    // reads as debris. This is the one cold-start face that is titled.
    expect(
      screen.getByTestId("window-host-startup-card-title").textContent,
    ).toBe("Traycer Host didn't start");
    expect(
      screen.queryByTestId("window-host-startup-card-description"),
    ).toBeNull();

    expect(screen.getByTestId("window-host-modal-retry")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Report issue" })).toBeTruthy();
    expect(openSettings.getAttribute("data-emphasis")).toBe("button");

    expect(screen.getByTestId("local-host-bootstrap-details")).toBeTruthy();
    expect(
      screen.getByTestId("local-host-loading-toggle-details"),
    ).toBeTruthy();

    expect(document.body.textContent).not.toContain("Starting Traycer…");
  });

  it("bypassed: true renders nothing at all", () => {
    applySnapshot({
      attached: true,
      effectiveHostId: null,
      targetHostId: LOCAL_HOST_ID,
      leases: [deadLease(LOCAL_HOST_ID, { reason: "offline" })],
    });

    renderHost(
      { ...EMPTY_PRESENTATION, targetKind: "local", localBootIntent: true },
      true,
      undefined,
    );

    expect(screen.queryByTestId("window-host-startup-layer")).toBeNull();
  });

  it("waits only while the What's new tour is drawn", () => {
    applySnapshot({
      attached: true,
      effectiveHostId: null,
      targetHostId: LOCAL_HOST_ID,
      leases: [deadLease(LOCAL_HOST_ID, { reason: "offline" })],
    });
    useWhatsNewStore.setState({ phase: "over-app", drawn: true });
    renderHost(
      { ...EMPTY_PRESENTATION, targetKind: "local", localBootIntent: true },
      false,
      undefined,
    );
    expect(screen.queryByTestId("window-host-startup-layer")).toBeNull();

    act(() => {
      // Asked for during the setup, the tour is open and not drawn.
      useWhatsNewStore.setState({ drawn: false });
    });
    expect(screen.getByTestId("window-host-startup-layer")).toBeTruthy();
  });

  it("closes by re-derivation: a later snapshot naming a ready effective host makes the card disappear with no user interaction", async () => {
    applySnapshot({
      attached: true,
      effectiveHostId: null,
      targetHostId: LOCAL_HOST_ID,
      leases: [deadLease(LOCAL_HOST_ID, { reason: "offline" })],
    });

    renderHost(
      { ...EMPTY_PRESENTATION, targetKind: "local", localBootIntent: true },
      false,
      undefined,
    );

    await waitFor(() => {
      expect(screen.getByTestId("window-host-startup-card")).toBeTruthy();
    });

    applySnapshot({
      attached: true,
      effectiveHostId: LOCAL_HOST_ID,
      targetHostId: LOCAL_HOST_ID,
      leases: [lease({ hostId: LOCAL_HOST_ID, status: "ready", dead: null })],
      selectionRevision: 2,
    });

    await waitFor(() => {
      expect(screen.queryByTestId("window-host-startup-layer")).toBeNull();
    });
  });

  it("stays gone after the host has served once, even when its lease goes back to connecting", async () => {
    // THE SERVED LATCH's own job, which the recovery test above cannot reach:
    // there, a ready lease keeps the modal away whether or not the latch
    // exists. Only a host that served and then stopped being ready
    // distinguishes them - and re-opening a window-wide modal there would be
    // the layered narration this epic deletes, because a host that goes quiet
    // after the app is working is the TILE's story, not the window's. The
    // failed start is what gives the first connecting lease something to draw,
    // and it outlives the attempt, so the last one proves the latch.
    applySnapshot({
      attached: true,
      effectiveHostId: LOCAL_HOST_ID,
      targetHostId: LOCAL_HOST_ID,
      leases: [lease({ status: "connecting", dead: null })],
    });
    renderHostWithGate(
      {
        ...EMPTY_PRESENTATION,
        targetKind: "local",
        localBootIntent: true,
        provisioningError: new Error("bootstrap exited 1"),
      },
      false,
      undefined,
      GATE_BLOCKING,
    );
    await waitFor(() => {
      expect(narratorSurface()).toBeTruthy();
    });

    applySnapshot({
      attached: true,
      effectiveHostId: LOCAL_HOST_ID,
      targetHostId: LOCAL_HOST_ID,
      leases: [lease({ status: "ready", dead: null })],
      selectionRevision: 2,
    });
    await waitFor(() => {
      expect(narratorSurface()).toBeNull();
    });

    applySnapshot({
      attached: true,
      effectiveHostId: LOCAL_HOST_ID,
      targetHostId: LOCAL_HOST_ID,
      leases: [lease({ status: "connecting", dead: null })],
      selectionRevision: 3,
    });
    await waitFor(() => {
      expect(narratorSurface()).toBeNull();
    });

    // ...but ∅ still re-opens it. The latch silences the cold-start arm, not
    // the no-usable-host arm; conflating the two would strand a window whose
    // fleet died after it had been working.
    applySnapshot({
      attached: true,
      effectiveHostId: null,
      targetHostId: LOCAL_HOST_ID,
      leases: [deadLease(LOCAL_HOST_ID, { reason: "offline" })],
      selectionRevision: 4,
    });
    await waitFor(() => {
      expect(narratorSurface()).toBeTruthy();
    });
  });

  it("says nothing about this machine's host download on the no-host card", async () => {
    controllerStatus.data = {
      mutation: {
        kind: "ensure",
        progress: {
          stage: "download",
          percent: 42,
          bytes: 42,
          totalBytes: 100,
          message: null,
          workUnits: null,
        },
        startedAt: "2026-01-01T00:00:00.000Z",
      },
    };
    applySnapshot({
      attached: true,
      effectiveHostId: null,
      targetHostId: REMOTE_HOST_ID,
      leases: [deadLease(REMOTE_HOST_ID, { reason: "offline" })],
    });

    renderHost(
      { ...EMPTY_PRESENTATION, targetKind: "remote" },
      false,
      undefined,
    );

    await waitFor(() => {
      expect(screen.getByTestId("window-host-startup-card")).toBeTruthy();
    });
    expect(document.body.textContent).not.toContain("Downloading");
    expect(document.body.textContent).not.toContain("42");
  });

  it("update-host: offers Update now and Open settings, and no Report issue, when the HOST is the outdated leg", async () => {
    setWebApp(true);
    onTestFinished(() => {
      setWebApp(false);
    });
    applySnapshot({
      attached: true,
      effectiveHostId: null,
      targetHostId: LOCAL_HOST_ID,
      leases: [
        deadLease(LOCAL_HOST_ID, {
          reason: "incompatible",
          detail: {
            code: "protocol-major-behind",
            hostVersion: "1.0.0",
            minSupportedVersion: "1.5.0",
            clientCompatibility: null,
          },
        }),
      ],
    });

    render(
      <QueryClientProvider client={new QueryClient()}>
        <RunnerHostProvider
          runnerHost={
            new MockRunnerHost({
              signInUrl: "https://auth.traycer.invalid/sign-in",
              authnBaseUrl: "http://localhost:5005",
              localHost: null,
              hosts: [],
              workspaceFolderPickerPaths: undefined,
              hasLocalHost: undefined,
              traycerCli: undefined,
            })
          }
        >
          <HostReadinessControllerContext.Provider
            value={controllerFor(
              {
                ...EMPTY_PRESENTATION,
                targetKind: "local",
                localBootIntent: true,
                canManageHost: true,
              },
              GATE_OPEN,
            )}
          >
            <WindowHostModalHost bypassed={false} taskOrStartPage />
          </HostReadinessControllerContext.Provider>
        </RunnerHostProvider>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("window-host-startup-card")).toBeTruthy();
    });
    expect(
      screen
        .getByTestId("window-host-startup-card")
        .getAttribute("data-variant"),
    ).toBe("update-host");
    expect(buttonsOf(screen.getByTestId("window-host-startup-card"))).toEqual([
      "Update now",
      "Open settings",
    ]);
  });

  it("arm 2: a non-target incompatible host is named and can be updated directly", async () => {
    // `deriveNoHostVariant` arm 2 - "some OTHER lease is dead because it is
    // incompatible", reached when the target is dead for an unrelated reason.
    // Arm 1 (target IS the incompatible host) is what the two tests around this
    // one cover. This arm proves the named remote host's update action stays
    // available even though local provisioning belongs to the other target.
    const forceProvisioning = vi.fn();
    applySnapshot({
      attached: true,
      effectiveHostId: null,
      targetHostId: LOCAL_HOST_ID,
      leases: [
        // Target: this machine, dead but NOT incompatible - so arm 1 misses.
        deadLease(LOCAL_HOST_ID, { reason: "offline" }),
        // A different machine, and the incompatible one. Its version is what
        // the card will quote, which is how the assertions below tell which
        // lease the narration is about.
        deadLease(REMOTE_HOST_ID, {
          reason: "incompatible",
          detail: {
            code: "protocol-major-behind",
            hostVersion: "0.9.0",
            minSupportedVersion: "1.5.0",
            clientCompatibility: null,
          },
        }),
      ],
    });

    renderHost(
      {
        ...EMPTY_PRESENTATION,
        targetKind: "local",
        localBootIntent: true,
        canManageHost: true,
        forceProvisioning,
      },
      false,
      undefined,
    );

    await waitFor(() => {
      expect(screen.getByTestId("window-host-startup-card")).toBeTruthy();
    });

    // Premise, positively: the narration really is arm 2 - `update-host`, and
    // quoting the REMOTE lease's version rather than the target's. Without
    // this the assertion below could pass on an arm-1 render.
    expect(
      screen
        .getByTestId("window-host-startup-card")
        .getAttribute("data-variant"),
    ).toBe("update-host");
    expect(
      screen.getByTestId("window-host-startup-card").textContent,
    ).toContain("0.9.0");

    expect(
      screen.getByTestId("window-host-modal-update-host").textContent,
    ).toBe("Update now");
    expect(
      screen.getByTestId("window-host-startup-card-description").textContent,
    ).toBe(
      "That computer's Traycer Host is running a version this app can't talk to. Update it to continue - its agents and history are untouched.",
    );
    expect(forceProvisioning).not.toHaveBeenCalled();
  });

  it("update-host: WITHHOLDS Update host when THIS APP is the outdated leg", async () => {
    // Updating the host cannot fix an outdated client, so offering it is an
    // action that could only fail. Same fleet, same variant, opposite skew -
    // the host version is now AHEAD of this app's pinned 1.5.0.
    applySnapshot({
      attached: true,
      effectiveHostId: null,
      targetHostId: LOCAL_HOST_ID,
      leases: [
        deadLease(LOCAL_HOST_ID, {
          reason: "incompatible",
          detail: {
            code: "protocol-major-ahead",
            hostVersion: "2.0.0",
            minSupportedVersion: "2.0.0",
            clientCompatibility: null,
          },
        }),
      ],
    });

    renderHost(
      {
        ...EMPTY_PRESENTATION,
        targetKind: "local",
        localBootIntent: true,
        canManageHost: true,
      },
      false,
      undefined,
    );

    await waitFor(() => {
      expect(screen.getByTestId("window-host-startup-card")).toBeTruthy();
    });
    expect(
      screen.getByTestId("window-host-startup-card-description").textContent,
    ).toBe(
      "Update the app to continue. Your agents and history are untouched.",
    );
    expect(screen.queryByTestId("window-host-modal-update-host")).toBeNull();
  });

  describe("the local-bootstrap body's structure", () => {
    it("gives the failure body one root, so alignment has an owner", async () => {
      hostStatus.data = BOOTSTRAP_MARKERS;
      applySnapshot({
        attached: true,
        effectiveHostId: null,
        targetHostId: LOCAL_HOST_ID,
        leases: [deadLease(LOCAL_HOST_ID, { reason: "offline" })],
      });
      renderHost(
        {
          ...EMPTY_PRESENTATION,
          targetKind: "local",
          localBootIntent: true,
          canManageHost: true,
        },
        false,
        new MockTraycerCli(),
      );

      await waitFor(() => {
        expect(screen.getByTestId("window-host-startup-card")).toBeTruthy();
      });
      const body = screen.getByTestId("local-host-body");
      expect(
        within(body).getByTestId("local-host-bootstrap-details"),
      ).toBeTruthy();
      expect(
        within(body).getByTestId("local-host-loading-toggle-details"),
      ).toBeTruthy();
    });

    it("puts the ∅ arm's attempt panel ABOVE the log toggle, not below it", async () => {
      // Document order, deliberately anchored on the MODAL rather than on the
      // body root: this claim predates the root, so expressing it this way is
      // what lets it be controlled against the tree that actually had the
      // defect. Below the toggle, the panel reads as the toggle's own expanded
      // content - an open dropdown the user never opened.
      hostStatus.data = BOOTSTRAP_MARKERS;
      applySnapshot({
        attached: true,
        effectiveHostId: null,
        targetHostId: LOCAL_HOST_ID,
        leases: [deadLease(LOCAL_HOST_ID, { reason: "offline" })],
      });
      renderHost(
        {
          ...EMPTY_PRESENTATION,
          targetKind: "local",
          localBootIntent: true,
          canManageHost: true,
        },
        false,
        new MockTraycerCli(),
      );

      await waitFor(() => {
        expect(screen.getByTestId("window-host-startup-card")).toBeTruthy();
      });
      const panel = screen.getByTestId("local-host-bootstrap-details");
      const toggle = screen.getByTestId("local-host-loading-toggle-details");
      // Both present first: an ordering assertion over a missing node is the
      // vacuity this branch keeps catching.
      expect(panel).toBeTruthy();
      expect(toggle).toBeTruthy();
      expect(
        panel.compareDocumentPosition(toggle) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeGreaterThan(0);
    });
  });

  it("a computer that does not admit this account draws board C1's 'No reason known' state and nothing else, on every shell", async () => {
    // A lane on this machine, so the cover's silence about it is a decision.
    controllerStatus.data = {
      mutation: {
        kind: "respawn",
        progress: null,
        startedAt: "2026-01-01T00:00:00.000Z",
      },
    };
    const shells = [
      {
        name: "desktop",
        mobile: false,
        gate: GATE_OPEN,
        testId: "window-host-modal",
      },
      {
        name: "phone",
        mobile: true,
        gate: GATE_OPEN,
        testId: "window-host-startup-card",
      },
      {
        name: "launch",
        mobile: false,
        gate: GATE_BLOCKING,
        testId: "window-host-startup-card",
      },
    ] as const;
    for (const shell of shells) {
      setMobileApp(shell.mobile);
      noteHostDoorState({
        hostId: LOCAL_HOST_ID,
        kind: "not-admitted",
        detail: null,
      });
      applySnapshot({
        attached: true,
        effectiveHostId: null,
        targetHostId: LOCAL_HOST_ID,
        leases: [],
      });
      renderHostWithGate(
        { ...EMPTY_PRESENTATION, targetKind: "local", canManageHost: true },
        false,
        new MockTraycerCli(),
        shell.gate,
      );

      const surface = await screen.findByTestId(shell.testId);
      expect(surface.getAttribute("data-variant"), shell.name).toBe(
        "not-admitted",
      );
      const title = within(surface).getByRole("heading");
      expect(title.textContent, shell.name).toBe(
        "This account cannot access this computer",
      );
      expect(
        within(surface).getByText("Switch accounts to use it."),
      ).toBeTruthy();
      expect(
        within(surface)
          .getAllByRole("button")
          .map((button) => button.textContent),
        shell.name,
      ).toEqual(["Open settings"]);
      expect(
        within(surface)
          .getByTestId("window-host-modal-open-settings")
          .getAttribute("data-emphasis"),
        shell.name,
      ).toBe("link");

      cleanup();
      useSelectionAuthorityStore.getState().reset();
      useHostDoorStateStore.setState({ byHost: new Map() });
    }
  });

  it("asks for an app update on the startup card, over a mounted app and at launch, when Traycer cloud refuses this app's version, with no description, Retry or Report issue", async () => {
    // `no-usable-host` is a settled failure (`hasSettledFailure`), so Report
    // issue and Retry would be drawn for the `offline` variant here: their
    // absence is the variant's own doing.
    useDesktopDialogStore.setState({ reportIssueAvailable: true });
    const reload = stubPageReload();
    const door = poolSessionPresence.versionDoor(POOL_HOST_ID, USER_A);
    onTestFinished(() => {
      door.admitted();
    });
    act(() => {
      door.refused({
        code: "INCOMPATIBLE",
        reason: "refused",
        incompatibleMethods: null,
        upgradeGuidance: {
          clientShouldUpgrade: true,
          hostShouldUpgrade: false,
        },
      });
    });
    // Every no-usable-host verdict is the startup card, an app mounted or not.
    const presentations = [
      {
        name: "over a mounted app",
        gate: GATE_OPEN,
        testId: "window-host-startup-card",
      },
      {
        name: "at launch",
        gate: GATE_BLOCKING,
        testId: "window-host-startup-card",
      },
    ] as const;
    for (const presentation of presentations) {
      applySnapshot({
        attached: true,
        effectiveHostId: null,
        targetHostId: null,
        noPeerPresentation: "offline",
        leases: [],
      });
      renderHostWithGate(
        { ...EMPTY_PRESENTATION, targetKind: "remote", canManageHost: false },
        false,
        new MockTraycerCli(),
        presentation.gate,
      );

      const surface = await screen.findByTestId(presentation.testId);
      expect(surface.getAttribute("data-variant"), presentation.name).toBe(
        "update-client-for-pool",
      );
      expect(surface.getAttribute("data-cause"), presentation.name).toBe(
        "no-usable-host",
      );
      expect(
        within(surface).getByRole("heading").textContent,
        presentation.name,
      ).toBe("Update Traycer to continue");
      expect(
        screen.queryByTestId("window-host-modal-description"),
        presentation.name,
      ).toBeNull();
      expect(
        screen.queryByTestId("window-host-startup-card-description"),
        presentation.name,
      ).toBeNull();
      expect(
        within(surface).queryByTestId("window-host-modal-retry"),
        presentation.name,
      ).toBeNull();
      expect(
        within(surface).queryByRole("button", { name: /report issue/i }),
        presentation.name,
      ).toBeNull();
      expect(
        within(surface).queryByTestId(
          "window-host-modal-client-compatibility-detail",
        ),
        presentation.name,
      ).toBeNull();
      // A browser tab has no updater, so the remedy is to load the page again.
      expect(
        within(surface).queryByTestId("client-update-required-download-page"),
        presentation.name,
      ).toBeNull();
      fireEvent.click(
        within(surface).getByTestId("client-update-required-reload"),
      );
      expect(reload, presentation.name).toHaveBeenCalledTimes(
        presentations.indexOf(presentation) + 1,
      );
      expect(
        within(surface).getByTestId("client-update-required-reload")
          .textContent,
        presentation.name,
      ).toBe("Reload");

      cleanup();
      useSelectionAuthorityStore.getState().reset();
    }
  });

  async function renderDoorCover(state: HostDoorState): Promise<{
    readonly surface: HTMLElement;
    readonly runnerHost: MockRunnerHost;
  }> {
    noteHostDoorState(state);
    applySnapshot({
      attached: true,
      effectiveHostId: null,
      targetHostId: LOCAL_HOST_ID,
      leases: [],
    });
    const { runnerHost } = renderHostWithGate(
      {
        ...EMPTY_PRESENTATION,
        targetKind: "local",
        canManageHost: true,
        provisioningError: new Error("install failed"),
      },
      false,
      new MockTraycerCli(),
      GATE_OPEN,
    );
    return {
      surface: await waitFor(() => {
        const drawn = narratorSurface();
        if (drawn === null) throw new Error("the narrator draws nothing");
        return drawn;
      }),
      runnerHost,
    };
  }

  it("message 1, a token that cannot be had: its words and Open settings only", async () => {
    const { surface } = await renderDoorCover({
      hostId: LOCAL_HOST_ID,
      kind: "token-unavailable",
      detail: null,
    });
    expect(within(surface).getByRole("heading").textContent).toBe(
      "We can't confirm access to this computer right now",
    );
    expect(
      within(surface).getByText("We'll try again. Your draft is saved."),
    ).toBeTruthy();
    expect(buttonsOf(surface)).toEqual(["Open settings"]);
  });

  it("message 3, keys never fetched: its words, Retry and Open settings; Retry reconnects to that computer", async () => {
    const { surface } = await renderDoorCover({
      hostId: LOCAL_HOST_ID,
      kind: "keys-unavailable",
      detail: null,
    });
    expect(within(surface).getByRole("heading").textContent).toBe(
      "This computer needs to connect once before it can verify access",
    );
    expect(
      within(surface).getByText("Check its connection, then retry."),
    ).toBeTruthy();
    expect(buttonsOf(surface)).toEqual(["Retry", "Open settings"]);

    const rebuildNow = vi.fn();
    const stopHearing = onHostDoorRetry(LOCAL_HOST_ID, rebuildNow);
    fireEvent.click(within(surface).getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(rebuildNow).toHaveBeenCalledTimes(1));
    stopHearing();
  });

  it("message 4, a wrong clock: its words, Retry and Open settings", async () => {
    const { surface } = await renderDoorCover({
      hostId: LOCAL_HOST_ID,
      kind: "clock-skew",
      detail: null,
    });
    expect(within(surface).getByRole("heading").textContent).toBe(
      "This computer's date or time appears incorrect",
    );
    expect(
      within(surface).getByText(
        "Enable automatic date and time on that computer, then retry.",
      ),
    ).toBeTruthy();
    expect(buttonsOf(surface)).toEqual(["Retry", "Open settings"]);
  });

  it("message 5, an expired token: its words, Retry and Open settings", async () => {
    const { surface } = await renderDoorCover({
      hostId: LOCAL_HOST_ID,
      kind: "token-expired",
      detail: null,
    });
    expect(within(surface).getByRole("heading").textContent).toBe(
      "Access needs to be renewed before you can reconnect",
    );
    expect(
      within(surface).getByText(
        "Connect to the internet and retry. Work already started remains on this computer.",
      ),
    ).toBeTruthy();
    expect(buttonsOf(surface)).toEqual(["Retry", "Open settings"]);
  });

  it("message 5's Retry still reconnects when the new token cannot be had, and owns the failure", async () => {
    useAuthStore.setState({
      contextMetadata: { userId: "retry-user", username: "retry-user" },
    });
    const { surface, runnerHost } = await renderDoorCover({
      hostId: LOCAL_HOST_ID,
      kind: "token-expired",
      detail: null,
    });
    vi.spyOn(runnerHost.hostTokens, "obtain").mockRejectedValue(
      new Error("token storage is unavailable"),
    );
    const warn = vi.spyOn(appLogger, "warn");
    const rebuildNow = vi.fn();
    const stopHearing = onHostDoorRetry(LOCAL_HOST_ID, rebuildNow);

    fireEvent.click(within(surface).getByRole("button", { name: "Retry" }));

    await waitFor(() =>
      expect(warn).toHaveBeenCalledWith(
        "[host-door] retry token refresh failed",
        { hostId: LOCAL_HOST_ID },
      ),
    );
    expect(rebuildNow).toHaveBeenCalledTimes(1);
    expect(narratorSurface()).toBe(surface);
    stopHearing();
  });

  it("message 6, a broken enrolment: its words and Open settings only", async () => {
    const { surface } = await renderDoorCover({
      hostId: LOCAL_HOST_ID,
      kind: "enrolment-broken",
      detail: null,
    });
    expect(within(surface).getByRole("heading").textContent).toBe(
      "This computer's connection to the team needs repair",
    );
    expect(
      within(surface).getByText(
        "Ask a team administrator to restore it. Work is still stored here.",
      ),
    ).toBeTruthy();
    expect(buttonsOf(surface)).toEqual(["Open settings"]);
  });

  it("message 7, a removed membership: its words and Open settings only", async () => {
    const { surface } = await renderDoorCover({
      hostId: LOCAL_HOST_ID,
      kind: "membership-removed",
      detail: null,
    });
    expect(within(surface).getByRole("heading").textContent).toBe(
      "You no longer have access to this team's computer",
    );
    expect(
      within(surface).getByText("Work you started continues for the team."),
    ).toBeTruthy();
    expect(buttonsOf(surface)).toEqual(["Open settings"]);
  });

  it("message 8, not a member: Switch account and Open settings only", async () => {
    const { surface } = await renderDoorCover({
      hostId: LOCAL_HOST_ID,
      kind: "not-a-member",
      detail: null,
    });
    expect(within(surface).getByRole("heading").textContent).toBe(
      "This computer belongs to a team",
    );
    expect(
      within(surface).getByText(
        "This account is not a member. Switch accounts to use Traycer here.",
      ),
    ).toBeTruthy();
    expect(buttonsOf(surface)).toEqual(["Switch account", "Open settings"]);
  });

  it("unknown refusal keeps the offline cover and adds only its reason line", async () => {
    const { surface } = await renderDoorCover({
      hostId: LOCAL_HOST_ID,
      kind: "unrecognised-refusal",
      detail: { code: "UNAUTHORIZED", doorReason: "some_future_reason" },
    });
    expect(within(surface).getByRole("heading").textContent).toBe(
      "No host is available",
    );
    expect(
      within(surface).getByText(
        "Traycer can't reach any of this account's hosts right now. It will connect again on its own as soon as one comes back.",
      ),
    ).toBeTruthy();
    expect(
      within(surface).getByTestId("window-host-modal-refusal-detail")
        .textContent,
    ).toBe("Reason: UNAUTHORIZED");
    expect(buttonsOf(surface)).toEqual([
      "Retry",
      "Open settings",
      "Report issue",
    ]);
  });

  async function renderDoorCoverCard(
    state: HostDoorState,
    shell: "phone" | "launch",
  ): Promise<HTMLElement> {
    setMobileApp(shell === "phone");
    noteHostDoorState(state);
    applySnapshot({
      attached: true,
      effectiveHostId: null,
      targetHostId: LOCAL_HOST_ID,
      leases: [],
    });
    renderHostWithGate(
      {
        ...EMPTY_PRESENTATION,
        targetKind: "local",
        canManageHost: true,
        provisioningError: new Error("install failed"),
      },
      false,
      new MockTraycerCli(),
      shell === "launch" ? GATE_BLOCKING : GATE_OPEN,
    );
    return screen.findByTestId("window-host-startup-card");
  }

  async function expectCardMessage(
    shell: "phone" | "launch",
    state: HostDoorState,
    copy: {
      readonly title: string;
      readonly description: string;
      readonly actions: readonly string[];
    },
  ): Promise<void> {
    const surface = await renderDoorCoverCard(state, shell);
    expect(
      within(surface).getByTestId("window-host-startup-card-title").textContent,
    ).toBe(copy.title);
    expect(
      within(surface).getByTestId("window-host-startup-card-description")
        .textContent,
    ).toBe(copy.description);
    expect(buttonsOf(surface)).toEqual(copy.actions);
  }

  describe("board C1 covers on the phone and launch cards", () => {
    it("message 1 on the phone card keeps its words and Open settings only", async () => {
      await expectCardMessage(
        "phone",
        { hostId: LOCAL_HOST_ID, kind: "token-unavailable", detail: null },
        {
          title: "We can't confirm access to this computer right now",
          description: "We'll try again. Your draft is saved.",
          actions: ["Open settings"],
        },
      );
    });

    it("message 3 on the phone card keeps its words, Retry and Open settings", async () => {
      await expectCardMessage(
        "phone",
        { hostId: LOCAL_HOST_ID, kind: "keys-unavailable", detail: null },
        {
          title:
            "This computer needs to connect once before it can verify access",
          description: "Check its connection, then retry.",
          actions: ["Retry", "Open settings"],
        },
      );
    });

    it("message 4 on the phone card keeps its words, Retry and Open settings", async () => {
      await expectCardMessage(
        "phone",
        { hostId: LOCAL_HOST_ID, kind: "clock-skew", detail: null },
        {
          title: "This computer's date or time appears incorrect",
          description:
            "Enable automatic date and time on that computer, then retry.",
          actions: ["Retry", "Open settings"],
        },
      );
    });

    it("message 5 on the phone card keeps its words, Retry and Open settings", async () => {
      await expectCardMessage(
        "phone",
        { hostId: LOCAL_HOST_ID, kind: "token-expired", detail: null },
        {
          title: "Access needs to be renewed before you can reconnect",
          description:
            "Connect to the internet and retry. Work already started remains on this computer.",
          actions: ["Retry", "Open settings"],
        },
      );
    });

    it("message 6 on the phone card keeps its words and Open settings only", async () => {
      await expectCardMessage(
        "phone",
        { hostId: LOCAL_HOST_ID, kind: "enrolment-broken", detail: null },
        {
          title: "This computer's connection to the team needs repair",
          description:
            "Ask a team administrator to restore it. Work is still stored here.",
          actions: ["Open settings"],
        },
      );
    });

    it("message 7 on the phone card keeps its words and Open settings only", async () => {
      await expectCardMessage(
        "phone",
        { hostId: LOCAL_HOST_ID, kind: "membership-removed", detail: null },
        {
          title: "You no longer have access to this team's computer",
          description: "Work you started continues for the team.",
          actions: ["Open settings"],
        },
      );
    });

    it("message 8 on the phone card keeps its words, Switch account and Open settings", async () => {
      await expectCardMessage(
        "phone",
        { hostId: LOCAL_HOST_ID, kind: "not-a-member", detail: null },
        {
          title: "This computer belongs to a team",
          description:
            "This account is not a member. Switch accounts to use Traycer here.",
          actions: ["Switch account", "Open settings"],
        },
      );
    });

    it("message 1 on the launch card keeps its words and Open settings only", async () => {
      await expectCardMessage(
        "launch",
        { hostId: LOCAL_HOST_ID, kind: "token-unavailable", detail: null },
        {
          title: "We can't confirm access to this computer right now",
          description: "We'll try again. Your draft is saved.",
          actions: ["Open settings"],
        },
      );
    });

    it("message 3 on the launch card keeps its words, Retry and Open settings", async () => {
      await expectCardMessage(
        "launch",
        { hostId: LOCAL_HOST_ID, kind: "keys-unavailable", detail: null },
        {
          title:
            "This computer needs to connect once before it can verify access",
          description: "Check its connection, then retry.",
          actions: ["Retry", "Open settings"],
        },
      );
    });

    it("message 4 on the launch card keeps its words, Retry and Open settings", async () => {
      await expectCardMessage(
        "launch",
        { hostId: LOCAL_HOST_ID, kind: "clock-skew", detail: null },
        {
          title: "This computer's date or time appears incorrect",
          description:
            "Enable automatic date and time on that computer, then retry.",
          actions: ["Retry", "Open settings"],
        },
      );
    });

    it("message 5 on the launch card keeps its words, Retry and Open settings", async () => {
      await expectCardMessage(
        "launch",
        { hostId: LOCAL_HOST_ID, kind: "token-expired", detail: null },
        {
          title: "Access needs to be renewed before you can reconnect",
          description:
            "Connect to the internet and retry. Work already started remains on this computer.",
          actions: ["Retry", "Open settings"],
        },
      );
    });

    it("message 6 on the launch card keeps its words and Open settings only", async () => {
      await expectCardMessage(
        "launch",
        { hostId: LOCAL_HOST_ID, kind: "enrolment-broken", detail: null },
        {
          title: "This computer's connection to the team needs repair",
          description:
            "Ask a team administrator to restore it. Work is still stored here.",
          actions: ["Open settings"],
        },
      );
    });

    it("message 7 on the launch card keeps its words and Open settings only", async () => {
      await expectCardMessage(
        "launch",
        { hostId: LOCAL_HOST_ID, kind: "membership-removed", detail: null },
        {
          title: "You no longer have access to this team's computer",
          description: "Work you started continues for the team.",
          actions: ["Open settings"],
        },
      );
    });

    it("message 8 on the launch card keeps its words, Switch account and Open settings", async () => {
      await expectCardMessage(
        "launch",
        { hostId: LOCAL_HOST_ID, kind: "not-a-member", detail: null },
        {
          title: "This computer belongs to a team",
          description:
            "This account is not a member. Switch accounts to use Traycer here.",
          actions: ["Switch account", "Open settings"],
        },
      );
    });
  });

  /**
   * The mobile app's post-latch narration, whose subject is the DOCUMENT rather
   * than the copy: a modal layer over a mounted shell raises the pointer
   * barrier, and on that shell the barrier is what the edge-swipe recognizer
   * reads before it reserves a touch. The gesture is the phone's only history
   * affordance, so the narration must not cost it.
   */
  describe("on the mobile app", () => {
    beforeEach(() => {
      setMobileApp(true);
    });

    function applyPostLatchEmptyFleet(): void {
      applySnapshot({
        attached: true,
        effectiveHostId: null,
        targetHostId: REMOTE_HOST_ID,
        leases: [deadLease(REMOTE_HOST_ID, { reason: "offline" })],
      });
    }

    it("post-latch ∅ narrates through the non-modal card, and raises no document barrier", async () => {
      applyPostLatchEmptyFleet();

      renderHost(
        { ...EMPTY_PRESENTATION, targetKind: "remote" },
        false,
        undefined,
      );

      // Existence before absence: a narrator that rendered nothing at all would
      // satisfy both negative assertions below.
      await waitFor(() => {
        expect(screen.getByTestId("window-host-startup-card")).toBeTruthy();
      });
      expect(
        screen
          .getByTestId("window-host-startup-card")
          .getAttribute("data-cause"),
      ).toBe("no-usable-host");
      // The words survive the presentation change - this is still the surface
      // that says a fleet is unreachable, and it still offers the escape hatch.
      expect(
        screen.getByTestId("window-host-modal-open-settings"),
      ).toBeTruthy();

      expect(screen.queryByTestId("window-host-modal")).toBeNull();
      expect(screen.queryByTestId("window-host-modal-overlay")).toBeNull();
      expect(document.body.style.pointerEvents).not.toBe("none");
    });

    // The card is the form on every shell: a dialog over a document that is
    // still editable takes the caret from it.
    it("draws the card on every other shell too, and never the dialog", async () => {
      setMobileApp(false);
      applyPostLatchEmptyFleet();

      renderHost(
        { ...EMPTY_PRESENTATION, targetKind: "remote" },
        false,
        undefined,
      );

      await waitFor(() => {
        expect(screen.getByTestId("window-host-startup-card")).toBeTruthy();
      });
      expect(screen.queryByTestId("window-host-modal")).toBeNull();
      expect(screen.queryByTestId("window-host-modal-overlay")).toBeNull();
    });
  });
  describe("over a mounted app with an editable document", () => {
    function mountApp(): HTMLInputElement {
      render(
        <div data-testid="app-root">
          <input aria-label="document" data-testid="app-editor" />
        </div>,
      );
      const editor = screen.getByTestId("app-editor");
      if (!(editor instanceof HTMLInputElement))
        throw new Error("the app's editor must be an input");
      editor.focus();
      return editor;
    }

    function applyServing(): void {
      applySnapshot({
        attached: true,
        effectiveHostId: REMOTE_HOST_ID,
        targetHostId: REMOTE_HOST_ID,
        leases: [
          lease({ hostId: REMOTE_HOST_ID, status: "ready", dead: null }),
        ],
      });
    }

    function applyNoUsableHost(): void {
      applySnapshot({
        attached: true,
        effectiveHostId: null,
        targetHostId: REMOTE_HOST_ID,
        leases: [deadLease(REMOTE_HOST_ID, { reason: "offline" })],
        selectionRevision: 2,
      });
    }

    it("a no-usable-host verdict over a mounted app leaves focus where it was and draws the card", async () => {
      const user = userEvent.setup();
      applyServing();
      const editor = mountApp();
      renderHost(
        { ...EMPTY_PRESENTATION, targetKind: "remote" },
        false,
        undefined,
      );
      expect(document.activeElement).toBe(editor);

      applyNoUsableHost();

      const card = await screen.findByTestId("window-host-startup-card");
      expect(card.getAttribute("data-cause")).toBe("no-usable-host");
      expect(within(card).getByTestId("window-host-modal-retry")).toBeTruthy();
      expect(screen.queryByTestId("window-host-modal")).toBeNull();
      expect(document.activeElement).toBe(editor);
      expect(document.body.style.pointerEvents).not.toBe("none");
      expect(
        getComputedStyle(screen.getByTestId("app-root")).pointerEvents,
      ).not.toBe("none");

      await user.keyboard("kept");
      expect(editor.value).toBe("kept");
    });

    it("when a peer serves again, the card goes away and focus is still in the editor", async () => {
      applyServing();
      const editor = mountApp();
      renderHost(
        { ...EMPTY_PRESENTATION, targetKind: "remote" },
        false,
        undefined,
      );
      applyNoUsableHost();
      await screen.findByTestId("window-host-startup-card");

      applySnapshot({
        attached: true,
        effectiveHostId: REMOTE_HOST_ID,
        targetHostId: REMOTE_HOST_ID,
        leases: [
          lease({ hostId: REMOTE_HOST_ID, status: "ready", dead: null }),
        ],
        selectionRevision: 3,
      });

      await waitFor(() => expect(narratorSurface()).toBeNull());
      expect(document.activeElement).toBe(editor);
    });

    it.each([
      { name: "a task or the start page", web: true, page: true, card: false },
      { name: "another page", web: true, page: false, card: true },
      { name: "the desktop app", web: false, page: true, card: true },
    ])(
      "leaves an unanswered window to the page only on the website, over $name",
      async ({ web, page, card }) => {
        setWebApp(web);
        onTestFinished(() => {
          setWebApp(false);
        });
        applyNoUsableHost();
        render(
          <QueryClientProvider client={new QueryClient()}>
            <RunnerHostProvider
              runnerHost={
                new MockRunnerHost({
                  signInUrl: "https://auth.traycer.invalid/sign-in",
                  authnBaseUrl: "http://localhost:5005",
                  localHost: null,
                  hosts: [],
                  workspaceFolderPickerPaths: undefined,
                  hasLocalHost: undefined,
                  traycerCli: undefined,
                })
              }
            >
              <HostReadinessControllerContext.Provider
                value={controllerFor(
                  { ...EMPTY_PRESENTATION, targetKind: "remote" },
                  GATE_OPEN,
                )}
              >
                <WindowHostModalHost bypassed={false} taskOrStartPage={page} />
                <LeftToPageProbe />
              </HostReadinessControllerContext.Provider>
            </RunnerHostProvider>
          </QueryClientProvider>,
        );

        await waitFor(() => {
          expect(screen.getByTestId("left-to-page").textContent).toBe(
            String(!card),
          );
          expect(
            screen.queryByTestId("window-host-startup-card") !== null,
          ).toBe(card);
        });
      },
    );

    it("a door cover over a mounted app is still the modal", async () => {
      mountApp();

      const { surface } = await renderDoorCover({
        hostId: LOCAL_HOST_ID,
        kind: "token-unavailable",
        detail: null,
      });

      expect(surface.getAttribute("data-testid")).toBe("window-host-modal");
      expect(screen.queryByTestId("window-host-startup-layer")).toBeNull();
    });
  });

  describe("a Start page opened before the host was ever ready", () => {
    function renderStartPageHost(
      presentation: DefaultHostReadinessPresentation,
      hasBeenDefaultHostReady: boolean,
      readiness: SurfaceReadiness,
    ) {
      return renderHostWithController(
        {
          ...controllerFor(presentation, readiness),
          startPageAwaitingHost: !hasBeenDefaultHostReady,
          hasBeenDefaultHostReady,
        },
        false,
        undefined,
      );
    }

    const COLD_START_PRESENTATION: DefaultHostReadinessPresentation = {
      ...EMPTY_PRESENTATION,
      targetKind: "local",
      localBootIntent: true,
    };

    function connectingLocalHost(): void {
      applySnapshot({
        attached: true,
        effectiveHostId: LOCAL_HOST_ID,
        targetHostId: LOCAL_HOST_ID,
        leases: [
          lease({ hostId: LOCAL_HOST_ID, status: "connecting", dead: null }),
        ],
      });
    }

    function expectCardWithoutDialog(): void {
      expect(screen.getByTestId("window-host-startup-layer")).toBeTruthy();
      expect(screen.getByTestId("window-host-startup-card")).toBeTruthy();
      expect(screen.queryByTestId("window-host-modal")).toBeNull();
    }

    it("draws nothing for a healthy cold start, and speaks once the window cannot be served", async () => {
      connectingLocalHost();
      renderStartPageHost(COLD_START_PRESENTATION, false, GATE_BLOCKING);

      // A later revision of the same state: the narrator has re-read the
      // authority and still has nothing to draw.
      applySnapshot({
        attached: true,
        effectiveHostId: LOCAL_HOST_ID,
        targetHostId: LOCAL_HOST_ID,
        leases: [
          lease({ hostId: LOCAL_HOST_ID, status: "connecting", dead: null }),
        ],
        selectionRevision: 2,
      });
      expect(narratorSurface()).toBeNull();
      expect(screen.queryByTestId("window-host-startup-layer")).toBeNull();

      applySnapshot({
        attached: true,
        effectiveHostId: null,
        targetHostId: LOCAL_HOST_ID,
        leases: [deadLease(LOCAL_HOST_ID, { reason: "offline" })],
        selectionRevision: 3,
      });
      await waitFor(() => {
        expect(screen.getByTestId("window-host-startup-card")).toBeTruthy();
      });
    });

    it("draws nothing over the open page for a slow start", () => {
      connectingLocalHost();
      renderStartPageHost(
        { ...COLD_START_PRESENTATION, canManageHost: true, stage: "slow" },
        false,
        GATE_BLOCKING,
      );
      expect(narratorSurface()).toBeNull();
    });

    it.each([
      [
        "a provisioning error",
        { provisioningError: new Error("bootstrap exited 1") },
      ],
      [
        "a settled ensure failure",
        { ensureFailure: { message: "the host task is disabled", code: null } },
      ],
    ])(
      "draws the startup card over the open page for %s",
      async (_label, localStart) => {
        connectingLocalHost();
        renderStartPageHost(
          { ...COLD_START_PRESENTATION, canManageHost: true, ...localStart },
          false,
          GATE_BLOCKING,
        );
        await waitFor(() => {
          expectCardWithoutDialog();
        });
        expect(screen.getByTestId("window-host-modal-retry")).toBeTruthy();
      },
    );

    it("keeps a failed local start quiet while the authority still waits for Traycer cloud", () => {
      applySnapshot({
        attached: true,
        effectiveHostId: null,
        targetHostId: LOCAL_HOST_ID,
        servingPeer: null,
        noPeerPresentation: "connecting",
        leases: [
          lease({ hostId: LOCAL_HOST_ID, status: "connecting", dead: null }),
        ],
      });
      renderStartPageHost(
        {
          ...COLD_START_PRESENTATION,
          canManageHost: true,
          ensureFailure: { message: "the host task is disabled", code: null },
        },
        false,
        GATE_BLOCKING,
      );
      expect(narratorSurface()).toBeNull();
    });

    it("draws nothing over a restored task while its computer is slow to start", () => {
      connectingLocalHost();
      renderHostWithController(
        {
          ...controllerFor(
            { ...COLD_START_PRESENTATION, canManageHost: true, stage: "slow" },
            GATE_BLOCKING,
          ),
          openedBeforeHost: true,
        },
        false,
        undefined,
      );
      expect(narratorSurface()).toBeNull();
    });

    it("draws the startup card, not the dialog, when no host can serve the window", async () => {
      applySnapshot({
        attached: true,
        effectiveHostId: null,
        targetHostId: LOCAL_HOST_ID,
        leases: [deadLease(LOCAL_HOST_ID, { reason: "offline" })],
      });
      renderStartPageHost(COLD_START_PRESENTATION, false, GATE_BLOCKING);

      await waitFor(() => {
        expectCardWithoutDialog();
      });
      expect(
        screen
          .getByTestId("window-host-startup-card")
          .getAttribute("data-cause"),
      ).toBe("no-usable-host");
    });

    it("draws nothing for a pool build's connecting wait, then the startup card at the authority's deadline", async () => {
      applySnapshot({
        attached: true,
        effectiveHostId: null,
        targetHostId: LOCAL_HOST_ID,
        servingPeer: null,
        noPeerPresentation: "connecting",
        leases: [
          lease({ hostId: LOCAL_HOST_ID, status: "connecting", dead: null }),
        ],
      });
      renderStartPageHost(COLD_START_PRESENTATION, false, GATE_BLOCKING);
      expect(narratorSurface()).toBeNull();
      expect(screen.queryByTestId("window-host-startup-layer")).toBeNull();

      applySnapshot({
        attached: true,
        effectiveHostId: null,
        targetHostId: LOCAL_HOST_ID,
        servingPeer: null,
        noPeerPresentation: "offline",
        leases: [
          lease({ hostId: LOCAL_HOST_ID, status: "connecting", dead: null }),
        ],
        selectionRevision: 2,
      });

      await waitFor(() => {
        expectCardWithoutDialog();
      });
      expect(
        screen
          .getByTestId("window-host-startup-card")
          .getAttribute("data-cause"),
      ).toBe("no-usable-host");
    });

    it("draws the startup card with its update action for a host too old to serve, not the dialog", async () => {
      const fixture = await createModalHostRuntimeFixture(
        remoteHostEntry("1.5.4", "current"),
        "normal",
      );
      applySnapshot({
        attached: true,
        effectiveHostId: REMOTE_HOST_ID,
        targetHostId: REMOTE_HOST_ID,
        leases: [
          lease({
            hostId: REMOTE_HOST_ID,
            status: "connecting",
            dead: null,
          }),
        ],
      });

      renderHostWithRuntimeController(
        fixture,
        {
          ...controllerFor(
            {
              ...EMPTY_PRESENTATION,
              targetKind: "remote",
              localBootIntent: false,
            },
            GATE_BLOCKING,
          ),
          startPageAwaitingHost: true,
        },
        false,
      );

      const card = await screen.findByTestId("window-host-startup-card");
      expect(card.getAttribute("data-cause")).toBe("cold-start");
      expect(card.getAttribute("data-variant")).toBe("update-host");
      expect(
        within(card).getByTestId("window-host-startup-card-title").textContent,
      ).toBe("Host update needed");
      expect(buttonsOf(card)).toContain("Update now");
      expect(screen.queryByTestId("window-host-modal")).toBeNull();
    });

    it("narrates a host lost after it had been ready", async () => {
      applySnapshot({
        attached: true,
        effectiveHostId: null,
        targetHostId: LOCAL_HOST_ID,
        leases: [deadLease(LOCAL_HOST_ID, { reason: "offline" })],
      });
      renderStartPageHost(COLD_START_PRESENTATION, true, GATE_OPEN);

      // Not the quiet Start-page wait: the no-host verdict is narrated, as
      // the startup card so the cursor stays in the document.
      const card = await screen.findByTestId("window-host-startup-card");
      expect(card.getAttribute("data-cause")).toBe("no-usable-host");
      expect(buttonsOf(card)).toEqual(
        expect.arrayContaining(["Retry", "Open settings"]),
      );
      expect(screen.queryByTestId("window-host-modal")).toBeNull();
    });

    function incompatible(
      hostId: string,
      hostVersion: string,
    ): HostLeaseSnapshot {
      return deadLease(hostId, {
        reason: "incompatible",
        detail: {
          code: "older-host",
          hostVersion,
          minSupportedVersion: "2.0.0",
          clientCompatibility: null,
        },
      });
    }

    async function startUpdating(
      reopenForHostUpdate: (() => Promise<void>) | null,
    ) {
      const status: HostControllerStatus = {
        ...controllerDataWithMutation(null),
        lastEnsureFailure: reopenForHostUpdate
          ? WINDOWS_HOST_REOPEN_REQUIRED
          : null,
      };
      const fixture = await createRuntimeWithManagement(
        remoteHostEntry("2.0.0", "current"),
        "normal",
        {
          ...bannerManagement(),
          ...(reopenForHostUpdate ? { reopenForHostUpdate } : {}),
          getHostControllerStatus: () => Promise.resolve(status),
        },
      );
      const controller = controllerFor(
        { ...EMPTY_PRESENTATION, targetKind: "local", localBootIntent: true },
        GATE_OPEN,
      );
      vi.useFakeTimers();
      controllerStatus.data = status;
      controllerStatus.dataUpdatedAt = Date.now();
      applySnapshot({
        targetHostId: LOCAL_HOST_ID,
        leases: [incompatible(LOCAL_HOST_ID, "1.5.4")],
      });
      const redraw = renderHostWithRuntimeController(
        fixture,
        controller,
        false,
      );
      if (reopenForHostUpdate)
        await act(async () => {
          await vi.advanceTimersByTimeAsync(5);
        });
      const offline = () => {
        applySnapshot({
          targetHostId: LOCAL_HOST_ID,
          noPeerPresentation: "offline",
          leases: [],
        });
        redraw();
      };
      const begin = (kind: MutationLaneStatus["kind"]) => {
        controllerStatus.data = controllerDataWithMutation({
          kind,
          progress: null,
          startedAt: new Date().toISOString(),
        });
        controllerStatus.dataUpdatedAt = Date.now();
        offline();
      };
      return { begin, redraw, offline, fixture };
    }

    const card = () => screen.getByTestId("window-host-startup-card");
    const updateButton = { name: "Update now" };

    it("keeps Enable background service beside the local update card before a press", async () => {
      const { fixture, redraw, offline } = await startUpdating(null);
      await act(async () => {
        fixture.runnerHost.setLocalHost({
          hostId: LOCAL_HOST_ID,
          websocketUrl: "ws://127.0.0.1:43210/rpc",
          version: "1.5.4",
          pid: 4242,
          systemHostName: "Test computer",
          displayName: "Test computer",
          availability: "available",
        });
        await fixture.directory.refresh();
      });
      controllerStatus.data = {
        ...controllerDataWithMutation(null),
        updateDeferral: {
          code: "E_SERVICE_REGISTRATION_DISABLED",
          message: HOST_UPDATE_SERVICE_DISABLED_MESSAGE,
        },
      };
      redraw();
      expect(within(card()).getByRole("button", updateButton)).toBeTruthy();
      const enable = { name: "Enable background service" };
      expect(screen.getByRole("button", enable)).toBeTruthy();
      offline();
      expect(screen.getByRole("button", enable)).toBeTruthy();
    });

    it("keeps the reason an update must wait for another account", async () => {
      const { redraw } = await startUpdating(null);
      controllerStatus.data = {
        ...controllerDataWithMutation(null),
        updateDeferral: {
          code: "E_SERVICE_TASK_NOT_OWNED",
          message: SERVICE_TASK_NOT_OWNED_MESSAGE,
        },
      };
      redraw();
      expect(within(card()).getByRole("button", updateButton)).toBeTruthy();
      expect(screen.getByText(SERVICE_TASK_NOT_OWNED_MESSAGE)).toBeTruthy();
    });

    const reopen = { name: "Reopen Traycer" };
    it("leaves one working Reopen on the card and restores the strip on its own", async () => {
      const request = vi.fn(() => Promise.resolve());
      const { offline } = await startUpdating(request);
      expect(screen.getAllByRole("button", reopen)).toHaveLength(1);
      fireEvent.click(within(card()).getByRole("button", reopen));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(request).toHaveBeenCalledTimes(1);
      offline();
      expect(screen.getByRole("button", reopen)).toBeTruthy();
    });

    it("keeps the local Reopen beside another computer's card", async () => {
      const { redraw } = await startUpdating(() => Promise.resolve());
      applySnapshot({
        targetHostId: REMOTE_HOST_ID,
        leases: [incompatible(REMOTE_HOST_ID, "1.4.9")],
      });
      redraw();
      expect(card().textContent).toContain("1.4.9");
      expect(screen.getByRole("button", reopen)).toBeTruthy();
    });

    it("keeps a running and then failed Reopen on the strip when the local card appears", async () => {
      const request = Promise.withResolvers<void>();
      const { redraw, offline } = await startUpdating(() => request.promise);
      offline();
      const strip = screen.getByRole("button", reopen);
      fireEvent.click(strip);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5);
      });
      applySnapshot({
        targetHostId: LOCAL_HOST_ID,
        leases: [incompatible(LOCAL_HOST_ID, "1.5.4")],
      });
      redraw();
      expect(within(card()).getByRole("button", reopen)).toBeTruthy();
      expect(strip.isConnected && strip.hasAttribute("disabled")).toBe(true);
      await act(async () => {
        request.reject(new Error("reopen failed"));
        await vi.advanceTimersByTimeAsync(5);
      });
      expect(screen.getByRole("alert").textContent).toContain(
        "Couldn’t reopen Traycer",
      );
      expect(strip.isConnected).toBe(true);
    });

    it("hides only the duplicate local offer and restores it when the card goes away", async () => {
      const { offline } = await startUpdating(null);
      expect(within(card()).getByRole("button", updateButton)).toBeTruthy();
      expect(screen.getAllByRole("button", updateButton)).toHaveLength(1);
      offline();
      expect(screen.getByText("No host is available")).toBeTruthy();
      expect(screen.getByRole("button", updateButton)).toBeTruthy();
    });

    it("keeps the local offer when the card asks for an app update and lets that card go when the host stops", async () => {
      const { begin, redraw } = await startUpdating(null);
      controllerStatus.data = {
        ...controllerDataWithMutation(null),
        installedVersion: "2.0.0",
        latestVersion: "2.0.1",
        stagedVersion: "2.0.1",
        updateReady: true,
      };
      applySnapshot({
        targetHostId: LOCAL_HOST_ID,
        leases: [
          deadLease(LOCAL_HOST_ID, {
            reason: "incompatible",
            detail: {
              code: "protocol-major-ahead",
              hostVersion: "2.0.0",
              minSupportedVersion: "2.0.0",
              clientCompatibility: null,
            },
          }),
        ],
      });
      redraw();

      expect(card().getAttribute("data-variant")).toBe("update-host");
      expect(screen.queryByTestId("window-host-modal-update-host")).toBeNull();
      expect(screen.getByText(/2\.0\.1/)).toBeTruthy();
      expect(screen.getByRole("button", updateButton)).toBeTruthy();

      begin("apply");
      expect(screen.getByText("No host is available")).toBeTruthy();
      expect(card().getAttribute("data-variant")).toBe("offline");
      expect(screen.queryByTestId("window-host-modal-update-host")).toBeNull();
    });

    it("keeps the apply heading through the gap and takes a fresh refusal from a still too old host", async () => {
      const { begin, redraw } = await startUpdating(null);
      begin("apply");
      expect(
        within(card()).getByText("Applying the host update…"),
      ).toBeTruthy();
      controllerStatus.data = controllerDataWithMutation(null);
      applySnapshot({
        targetHostId: LOCAL_HOST_ID,
        leases: [incompatible(LOCAL_HOST_ID, "1.5.5")],
      });
      redraw();
      expect(card().textContent).toContain("1.5.5");
      expect(card().textContent).not.toContain("Applying the host update");
      expect(screen.getAllByRole("button", updateButton)).toHaveLength(1);
    });

    it.each(["activate", "respawn"] as const)(
      "keeps the local card during %s and releases it on failure",
      async (kind) => {
        const { begin, redraw } = await startUpdating(null);
        begin(kind);
        applySnapshot({
          targetHostId: LOCAL_HOST_ID,
          noPeerPresentation: "connecting",
        });
        expect(card().getAttribute("data-variant")).toBe("update-host");
        controllerStatus.data = {
          ...controllerDataWithMutation(null),
          lastEnsureFailure: { message: "Update failed", code: null },
        };
        applySnapshot({
          targetHostId: LOCAL_HOST_ID,
          noPeerPresentation: "offline",
        });
        redraw();
        expect(screen.getByText("No host is available")).toBeTruthy();
      },
    );

    it("does not carry a local update onto another computer or hide its separate offer", async () => {
      const { begin, redraw } = await startUpdating(null);
      begin("apply");
      applySnapshot({
        targetHostId: REMOTE_HOST_ID,
        leases: [incompatible(REMOTE_HOST_ID, "1.4.9")],
      });
      expect(card().textContent).toContain("1.4.9");
      expect(card().textContent).not.toContain("Applying the host update");
      controllerStatus.data = controllerDataWithMutation(null);
      redraw();
      expect(screen.getAllByRole("button", updateButton)).toHaveLength(2);
      applySnapshot({
        targetHostId: REMOTE_HOST_ID,
        noPeerPresentation: "offline",
      });
      expect(screen.getByText("No host is available")).toBeTruthy();
    });

    it.each(["ended", "failed", "stalled"] as const)(
      "rechecks lost progress and restores the offline card when the status read is %s",
      async (result) => {
        const { begin, redraw } = await startUpdating(null);
        begin("apply");
        expect(card().getAttribute("data-variant")).toBe("update-host");
        await act(async () => {
          await vi.advanceTimersByTimeAsync(5_000);
        });
        expect(controllerStatus.refetch).toHaveBeenCalledWith({
          cancelRefetch: false,
        });
        if (result === "ended")
          controllerStatus.data = controllerDataWithMutation(null);
        if (result === "failed") controllerStatus.isError = true;
        if (result === "stalled")
          await act(async () => {
            await vi.advanceTimersByTimeAsync(10_000);
          });
        redraw();
        expect(screen.getByText("No host is available")).toBeTruthy();
      },
    );
  });
});

function LeftToPageProbe(): ReactNode {
  return (
    <output data-testid="left-to-page">
      {String(useNoHostAnswersLeftToPage())}
    </output>
  );
}

describe("<WindowHostModalHost /> and a computer that is too old", () => {
  const overThePage = {
    name: "a task or the start page",
    web: true,
    page: true,
    card: false,
  };

  it.each([
    { ...overThePage, cause: "no-usable-host", lease: "ready" as const },
    { ...overThePage, cause: "cold-start", lease: "connecting" as const },
    {
      name: "another page",
      web: true,
      page: false,
      card: true,
      cause: "no-usable-host",
      lease: "ready" as const,
    },
    {
      name: "the desktop app",
      web: false,
      page: true,
      card: true,
      cause: "no-usable-host",
      lease: "ready" as const,
    },
    {
      name: "the desktop app",
      web: false,
      page: true,
      card: true,
      cause: "cold-start",
      lease: "connecting" as const,
    },
  ])(
    "leaves a listed old version to the page only on the website: $name, $cause",
    async ({ web, page, card, cause, lease: status }) => {
      setWebApp(web);
      onTestFinished(() => {
        setWebApp(false);
      });
      const fixture = await createModalHostRuntimeFixture(
        remoteHostEntry("1.5.4", "current"),
        "normal",
      );
      applySnapshot({
        attached: true,
        effectiveHostId: REMOTE_HOST_ID,
        targetHostId: REMOTE_HOST_ID,
        leases: [lease({ hostId: REMOTE_HOST_ID, status, dead: null })],
      });

      render(
        <QueryClientProvider client={new QueryClient()}>
          <RunnerHostProvider runnerHost={fixture.runnerHost}>
            <HostRuntimeContext.Provider value={fixture.binding}>
              <HostReadinessControllerContext.Provider
                value={{
                  ...controllerFor(
                    { ...EMPTY_PRESENTATION, targetKind: "remote" },
                    GATE_OPEN,
                  ),
                  // A first load: the page opened before any computer did.
                  startPageAwaitingHost: status === "connecting",
                }}
              >
                <WindowHostModalHost bypassed={false} taskOrStartPage={page} />
                <LeftToPageProbe />
              </HostReadinessControllerContext.Provider>
            </HostRuntimeContext.Provider>
          </RunnerHostProvider>
        </QueryClientProvider>,
      );

      if (card) {
        const drawn = await screen.findByTestId("window-host-startup-card");
        expect(drawn.getAttribute("data-cause")).toBe(cause);
        expect(drawn.getAttribute("data-variant")).toBe("update-host");
      } else {
        expect(narratorSurface()).toBeNull();
      }
      // The page's "can't reach" line is not for an old computer.
      expect(screen.getByTestId("left-to-page").textContent).toBe("false");
    },
  );

  it("keeps the card over the website's start page when no version is listed", async () => {
    setWebApp(true);
    onTestFinished(() => {
      setWebApp(false);
    });
    onTestFinished(() => {
      clearHostDoorState(LOCAL_HOST_ID);
    });
    noteHostDoorState({
      hostId: LOCAL_HOST_ID,
      kind: "older-host",
      detail: null,
    });
    applySnapshot({
      attached: true,
      effectiveHostId: null,
      targetHostId: LOCAL_HOST_ID,
      leases: [],
    });

    render(
      <QueryClientProvider client={new QueryClient()}>
        <RunnerHostProvider
          runnerHost={
            new MockRunnerHost({
              signInUrl: "https://auth.traycer.invalid/sign-in",
              authnBaseUrl: "http://localhost:5005",
              localHost: null,
              hosts: [],
              workspaceFolderPickerPaths: undefined,
              hasLocalHost: undefined,
              traycerCli: undefined,
            })
          }
        >
          <HostReadinessControllerContext.Provider
            value={controllerFor(
              { ...EMPTY_PRESENTATION, targetKind: "local" },
              GATE_OPEN,
            )}
          >
            <WindowHostModalHost bypassed={false} taskOrStartPage />
          </HostReadinessControllerContext.Provider>
        </RunnerHostProvider>
      </QueryClientProvider>,
    );

    const card = await screen.findByTestId("window-host-startup-card");
    expect(card.getAttribute("data-variant")).toBe("update-host");
  });
});

// The Overview re-provides a scoped STREAM binding beside its unary one (for
// the Data & migration group), and the real hook reads `useAuthService` -
// which this suite deliberately does not stand up. `null` keeps the panel on
// the ambient stream, the arrangement every assertion below already assumed.
vi.mock("@/components/settings/host-scope/use-scoped-stream-binding", () => ({
  useScopedStreamBinding: () => null,
}));

// Same boundary as the sibling Overview suites: mock `useHostScope` and
// `@/lib/host`'s `useHostBinding` rather than standing up a host runtime.
const scopeOverrides = vi.hoisted((): { current: Record<string, unknown> } => ({
  current: {},
}));
const sandboxListState = vi.hoisted<{
  current: {
    readonly sandboxes: readonly { readonly hostId: string }[];
  } | null;
}>(() => ({ current: null }));
vi.mock("@/components/settings/host-scope/use-host-scope", async () => {
  const { hostScopeFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  return {
    useHostScope: () => hostScopeFixture(scopeOverrides.current),
  };
});
vi.mock("@/hooks/sandboxes/use-sandbox-list-query", () => ({
  useSandboxList: () => ({ data: sandboxListState.current }),
}));

// `HostRestartSessions` (mounted inside `RestartHostConfirmDialog` and
// `HostBusyForceDeferDialog`, both reachable from this suite's restart
// confirms) calls `useFocusModel()` -> `useConnectableHostIds()` ->
// `useHostDirectoryList()`, which reads `binding.directory` unconditionally
// at render time and subscribes via `directory.onChange` in an effect. A
// binding mock with no `directory` throws ("Invalid value used as weak map
// key" / "directory.onChange is not a function") the moment the confirm
// dialog opens, so every fixture below needs one even though this suite
// never reads its answer.
interface HostBindingMock {
  readonly hostClient: unknown;
  readonly directory: {
    readonly list: () => Promise<readonly []>;
    readonly onChange: (listener: () => void) => {
      readonly dispose: () => void;
    };
    readonly getLocalEntry: () => null;
    readonly findById: (hostId: string) => HostDirectoryEntry | null;
  };
}
const hostBindingMock = vi.hoisted((): { current: HostBindingMock | null } => ({
  current: null,
}));
const toastObservation = vi.hoisted(
  (): {
    onToast: ((message: unknown, options: unknown) => void) | null;
    onErrorToast: ((message: unknown, options: unknown) => void) | null;
  } => ({ onToast: null, onErrorToast: null }),
);
vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return { ...actual, useHostBinding: () => hostBindingMock.current };
});

vi.mock("sonner", () => {
  const callable = vi.fn((message: unknown, options: unknown) => {
    toastObservation.onToast?.(message, options);
    return "test-toast-id";
  });
  return {
    toast: Object.assign(callable, {
      success: vi.fn(),
      error: vi.fn((message: unknown, options: unknown) => {
        toastObservation.onErrorToast?.(message, options);
        return "test-error-toast-id";
      }),
      info: vi.fn(),
      message: vi.fn(),
    }),
  };
});

const UPDATE_RESTART_DETAILS: FatalErrorDetails = {
  code: "HOST_RESTARTING",
  reason: "host is restarting for an update",
  retryable: true,
  restartIntent: {
    tombstoneId: "settings-update-restart",
    expiresAt: null,
    cause: "update",
  },
  incompatibleMethods: null,
  upgradeGuidance: null,
};

const RESTART_WITHOUT_UPDATE_CAUSE_DETAILS: FatalErrorDetails = {
  code: "HOST_RESTARTING",
  reason: "host is restarting for an update",
  retryable: false,
  restartIntent: {
    tombstoneId: "settings-restart-without-cause",
    expiresAt: null,
  },
  incompatibleMethods: null,
  upgradeGuidance: null,
};

class SettingsWsSocket implements WebSocketLike {
  onopen: ((event: WebSocketOpenEvent) => void) | null = null;
  onmessage: ((event: WebSocketMessageEvent) => void) | null = null;
  onerror: ((event: WebSocketErrorEvent) => void) | null = null;
  onclose: ((event: WebSocketCloseEvent) => void) | null = null;
  readonly sentFrames: ClientFrame[] = [];
  private readonly sendWaiters: Array<(frame: ClientFrame) => void> = [];

  send(data: string): void {
    const frame = JSON.parse(data) as ClientFrame;
    this.sentFrames.push(frame);
    const waiter = this.sendWaiters.shift();
    waiter?.(frame);
  }

  close(_code: number, _reason: string): void {
    void _code;
    void _reason;
  }

  nextSend(): Promise<ClientFrame> {
    return new Promise((resolve) => this.sendWaiters.push(resolve));
  }

  fireOpen(): void {
    this.onopen?.({ type: "open" });
  }

  fireMessage(frame: HostFrame): void {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }

  failDial(): void {
    this.fireClose(1006, "test dial refused", false);
  }

  fireClose(code: number, reason: string, wasClean: boolean): void {
    this.onclose?.({
      code,
      reason,
      wasClean,
    });
  }
}

interface SettingsWebSocketDial {
  readonly factory: IWebSocketFactory;
  readonly nextSocket: () => Promise<SettingsWsSocket>;
  readonly createdCount: () => number;
}

function makeSettingsWebSocketFactory(): SettingsWebSocketDial {
  const sockets: SettingsWsSocket[] = [];
  const socketWaiters: Array<(socket: SettingsWsSocket) => void> = [];
  let createdCount = 0;
  return {
    factory: {
      create(_url: string, _priority: DialPriority): WebSocketLike {
        const socket = new SettingsWsSocket();
        createdCount += 1;
        const waiting = socketWaiters.shift();
        if (waiting === undefined) sockets.push(socket);
        else waiting(socket);
        return socket;
      },
    },
    nextSocket: () =>
      new Promise((resolve) => {
        const existing = sockets.shift();
        if (existing !== undefined) resolve(existing);
        else socketWaiters.push(resolve);
      }),
    createdCount: () => createdCount,
  };
}

function settingsRetryPolicy(): TransportRetryPolicy {
  return {
    maxRetries: 1,
    initialDelayMs: 0,
    maxDelayMs: 0,
    sleep: vi.fn(() => Promise.resolve()),
    random: () => 0.5,
  };
}

async function openSettingsRequest(
  socket: SettingsWsSocket,
  method: ClientRequestFrame["method"],
): Promise<ClientRequestFrame> {
  const openWritten = socket.nextSend();
  socket.fireOpen();
  const open = await openWritten;
  if (open.kind !== "open") throw new Error("expected OPEN");
  expect(open.capabilities).toContain(UNARY_CAPABILITY_SHUTDOWN_REFUSAL);
  const requestWritten = socket.nextSend();
  const hostManifest = splitConnectionManifest(
    hostRpcRegistry,
    RELEASED_FLOOR_METHOD_NAMES,
    SERVES_EVERY_INSTALLED_MAJOR,
  );
  socket.fireMessage({
    kind: "openAck",
    manifest: hostManifest.manifest,
    optionalManifest: hostManifest.optionalManifest,
    capabilities: [UNARY_CAPABILITY_PERSISTENT_SESSION],
  });
  const request = await requestWritten;
  if (request.kind !== "request")
    throw new Error("expected the Settings request");
  expect(request.method).toBe(method);
  return request;
}

async function readStatusRequestAfterAck(
  socket: SettingsWsSocket,
  firstFrame: ClientFrame,
  respondToInstall: (frame: ClientFrame) => void,
): Promise<ClientRequestFrame> {
  if (firstFrame.kind !== "request")
    throw new Error("expected a request after OPEN_ACK");
  if (firstFrame.method === "host.status") return firstFrame;
  if (firstFrame.method !== "host.update.install")
    throw new Error("expected the stale Install or the status request on B");

  const statusAlreadyWritten = socket.sentFrames.find(
    (frame) => frame.kind === "request" && frame.method === "host.status",
  );
  if (statusAlreadyWritten?.kind === "request") {
    respondToInstall(firstFrame);
    return statusAlreadyWritten;
  }

  const nextFrame = socket.nextSend();
  respondToInstall(firstFrame);
  const statusFrame = await nextFrame;
  if (statusFrame.kind !== "request" || statusFrame.method !== "host.status")
    throw new Error("expected host.status on B");
  return statusFrame;
}

function refuseSettingsRequestForUpdate(
  socket: SettingsWsSocket,
  request: ClientRequestFrame,
): void {
  socket.fireMessage({
    kind: "response",
    requestId: request.requestId,
    method: request.method,
    schemaVersion: request.schemaVersion,
    result: null,
    error: {
      code: "HOST_RESTARTING",
      message: "Host is restarting for an update",
      retryable: true,
      restartIntent: {
        tombstoneId: "settings-replacement-update-stop",
        expiresAt: null,
        cause: "update",
      },
    },
  });
}

function buildReplacementAwareSettingsRequester(
  hostId: string,
  dial: SettingsWebSocketDial,
  retryPolicy: TransportRetryPolicy,
  releasedHosts: ReleasedHostMemory,
): HostClient<HostRpcRegistry> {
  let requestNumber = 0;
  const raw = new WsRpcClient<HostRpcRegistry>({
    clientIdentity: TEST_CLIENT_IDENTITY,
    registry: hostRpcRegistry,
    requestId: () => `settings-replacement-${(requestNumber += 1)}`,
    webSocketFactory: dial.factory,
    dialTimeoutMs: 1_000,
    frameTimeoutMs: 1_000,
    hostAttestationWindowMs: 0,
    evidence: NO_TRANSPORT_EVIDENCE,
    releasedHosts,
  });
  const messenger = createDoorAwareRetryingMessenger<HostRpcRegistry>(
    raw,
    retryPolicy,
    () => false,
    new Set([
      "host.update.install",
      "host.update.continue",
      "host.update.activate",
    ]),
  );
  return buildTransportRequester(plainHostEntry(hostId), messenger);
}

const REPLACEMENT_STATUS_RESPONSE = {
  ready: true,
  hostVersion: "1.6.0",
  protocolVersion: { major: 1, minor: 0 },
  busy: false,
  busySessionCount: 0,
  updateProgress: null,
  busyBreakdown: null,
  updateOperation: null,
  updateTransaction: null,
  storeFormats: null,
  install: null,
  processMemory: null,
  crossHostMessaging: null,
  sessions: null,
  updatesExternallyManaged: null,
  previousExit: null,
} satisfies ResponseOfMethod<HostRpcRegistry, "host.status">;

function buildTransportRequester(
  entry: HostDirectoryEntry,
  messenger: IHostMessenger<HostRpcRegistry>,
): HostClient<HostRpcRegistry> {
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    messenger,
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: (hostId) => (hostId === entry.hostId ? entry : null),
  });
  spine.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "settings-test-bearer",
    }),
  );
  return spine.createRequester(entry);
}

function buildTransportRequesterWithContext(
  entry: HostDirectoryEntry,
  messenger: IHostMessenger<HostRpcRegistry>,
  requestContext: RequestContext,
): HostClient<HostRpcRegistry> {
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    messenger,
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: (hostId) => (hostId === entry.hostId ? entry : null),
  });
  spine.setRequestContext(requestContext);
  return spine.createRequester(entry);
}

function renderTransportUpdatesHook(
  client: HostClient<HostRpcRegistry>,
  hostId: string,
  queryClient: QueryClient,
): RenderHookResult<
  HostOverviewUpdatesState,
  { readonly children: ReactNode }
> {
  return renderHook(
    () =>
      useHostOverviewUpdates({
        client,
        hostName: hostId,
        hostId,
        runningVersion: "1.0.0",
        storeFormats: null,
        install: null,
        activationDebt: null,
        platformKey: "darwin-arm64",
        cliManifest: null,
        isLocalMachine: false,
        desktopUpdate: null,
        stagedVersion: null,
        enabled: true,
        checkDegrade: null,
        installDegrade: null,
        busy: false,
        writable: true,
        incarnation: "transport-settings-test",
        foregroundUpdateLine: null,
      }),
    {
      wrapper: (props: { readonly children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>
          {props.children}
        </QueryClientProvider>
      ),
    },
  );
}

interface SettingsContinueHarness {
  readonly hostId: string;
  readonly dial: SettingsWebSocketDial;
  readonly retryPolicy: TransportRetryPolicy;
  readonly rendered: RenderHookResult<
    HostOverviewUpdatesState,
    { readonly children: ReactNode }
  >;
}

interface SettingsContinueWireAttempt {
  readonly socket: SettingsWsSocket;
  readonly request: ClientRequestFrame;
}

function makeSettingsContinueHarness(
  requestContext: RequestContext,
  auth: AuthorityBoundAuthRevalidator,
  retryPolicy: TransportRetryPolicy,
): SettingsContinueHarness {
  const hostId = "host-a";
  recordNegotiatedHostMethods(hostId, [
    ...ALL_OVERVIEW_METHODS,
    "host.update.activate",
    "host.update.continue",
  ]);
  const dial = makeSettingsWebSocketFactory();
  let requestNumber = 0;
  const raw = new WsRpcClient<HostRpcRegistry>({
    clientIdentity: TEST_CLIENT_IDENTITY,
    registry: hostRpcRegistry,
    requestId: () => `settings-continue-${(requestNumber += 1)}`,
    webSocketFactory: dial.factory,
    dialTimeoutMs: 1_000,
    frameTimeoutMs: 1_000,
    hostAttestationWindowMs: 0,
    evidence: NO_TRANSPORT_EVIDENCE,
  });
  const authAware = createAuthAwareMessenger<HostRpcRegistry>(
    raw,
    auth,
    "always",
  );
  const messenger = createDoorAwareRetryingMessenger<HostRpcRegistry>(
    authAware,
    retryPolicy,
    () => false,
    new Set([
      "host.update.install",
      "host.update.continue",
      "host.update.activate",
    ]),
  );
  const requester = buildTransportRequesterWithContext(
    plainHostEntry(hostId),
    messenger,
    requestContext,
  );
  const queryClient = newQueryClient();
  seedUpdateManifest(queryClient, hostId);
  const rendered = renderTransportUpdatesHook(requester, hostId, queryClient);
  useAppLocalNotificationsStore.getState().activateIdentity("user-1");
  useDesktopDialogStore.setState({ reportIssueAvailable: true });
  return { hostId, dial, retryPolicy, rendered };
}

function dispatchSettingsContinue(
  rendered: SettingsContinueHarness["rendered"],
  attemptId: string,
): void {
  const dispatch = rendered.result.current.continueAttempt;
  if (dispatch === null) throw new Error("expected a bound Continue method");
  dispatch({
    attemptId,
    force: false,
    expected: null,
    targetVersion: null,
    onSettled: vi.fn(),
  });
}

async function beginSettingsContinueAttempt(
  harness: SettingsContinueHarness,
  attemptId: string,
): Promise<SettingsContinueWireAttempt> {
  const socketReady = harness.dial.nextSocket();
  const captured: { current: SettingsContinueWireAttempt | null } = {
    current: null,
  };
  await act(async () => {
    dispatchSettingsContinue(harness.rendered, attemptId);
    const socket = await socketReady;
    const openWritten = socket.nextSend();
    socket.fireOpen();
    const open = await openWritten;
    if (open.kind !== "open") throw new Error("expected OPEN");
    const requestWritten = socket.nextSend();
    const hostManifest = splitConnectionManifest(
      hostRpcRegistry,
      RELEASED_FLOOR_METHOD_NAMES,
      SERVES_EVERY_INSTALLED_MAJOR,
    );
    socket.fireMessage({
      kind: "openAck",
      manifest: hostManifest.manifest,
      optionalManifest: hostManifest.optionalManifest,
      capabilities: [UNARY_CAPABILITY_PERSISTENT_SESSION],
    });
    const request = await requestWritten;
    if (request.kind !== "request")
      throw new Error("expected the Continue request");
    expect(request.method).toBe("host.update.continue");
    captured.current = { socket, request };
  });
  if (captured.current === null)
    throw new Error("expected the Continue wire attempt");
  return captured.current;
}

async function writeSettingsContinueOnSocket(
  socket: SettingsWsSocket,
): Promise<ClientRequestFrame> {
  const openWritten = socket.nextSend();
  socket.fireOpen();
  const open = await openWritten;
  if (open.kind !== "open") throw new Error("expected OPEN");
  const requestWritten = socket.nextSend();
  const hostManifest = splitConnectionManifest(
    hostRpcRegistry,
    RELEASED_FLOOR_METHOD_NAMES,
    SERVES_EVERY_INSTALLED_MAJOR,
  );
  socket.fireMessage({
    kind: "openAck",
    manifest: hostManifest.manifest,
    optionalManifest: hostManifest.optionalManifest,
    capabilities: [UNARY_CAPABILITY_PERSISTENT_SESSION],
  });
  const request = await requestWritten;
  if (request.kind !== "request")
    throw new Error("expected the Continue request");
  expect(request.method).toBe("host.update.continue");
  return request;
}

function respondToSettingsContinue(
  attempt: SettingsContinueWireAttempt,
  error: HostResponseFrame["error"],
): void {
  attempt.socket.fireMessage({
    kind: "response",
    requestId: attempt.request.requestId,
    method: attempt.request.method,
    schemaVersion: attempt.request.schemaVersion,
    result: null,
    error,
  });
}

function settingsRetryableDialPolicy(maxRetries: number): TransportRetryPolicy {
  return {
    maxRetries,
    initialDelayMs: 0,
    maxDelayMs: 0,
    sleep: vi.fn(() => Promise.resolve()),
    random: () => 0.5,
  };
}

function observeAnySettingsToast(): Promise<{
  readonly kind: "notice" | "error";
  readonly message: unknown;
  readonly options: unknown;
}> {
  return new Promise((resolve) => {
    toastObservation.onToast = (message, options) =>
      resolve({ kind: "notice", message, options });
    toastObservation.onErrorToast = (message, options) =>
      resolve({ kind: "error", message, options });
  });
}

function failUnexpectedRetry(
  nextSocket: () => Promise<SettingsWsSocket>,
): void {
  void nextSocket().then((socket) => socket.failDial());
}

function buildRestartRefusingRemoteSession(
  relay: FakeRelayHost,
): RemoteSession<HostRpcRegistry, typeof hostStreamRpcRegistry> {
  let requestNumber = 0;
  const options: RemoteSessionOptions<
    HostRpcRegistry,
    typeof hostStreamRpcRegistry
  > = {
    hostId: "host-a",
    attachBaseUrl: "wss://relay.invalid/attach",
    hostStaticPublicKey: relay.hostStaticPublicKey,
    grantProvider: () =>
      Promise.resolve({
        kind: "ok",
        grant: { grant: "settings-test-grant", expiresInSeconds: 300 },
      }),
    releasedSignOn: null,
    hostToken: () => "settings-test-host-token",
    auth: null,
    door: null,
    showsNobodySignedIn: false,
    clock: null,
    rpcRegistry: hostRpcRegistry,
    streamRegistry: hostStreamRpcRegistry,
    webSocketFactory: relay.factory,
    requestId: () => `settings-remote-${(requestNumber += 1)}`,
    evidence: NO_TRANSPORT_EVIDENCE,
    clientIdentity: TEST_CLIENT_IDENTITY,
    livenessProbe: null,
  };
  return new RemoteSession(options);
}

function seedUpdateManifest(queryClient: QueryClient, hostId: string): void {
  queryClient.setQueryData(
    hostQueryKeys.method<HostRpcRegistry, "host.update.check">(
      hostId,
      "host.update.check",
      {},
    ),
    {
      outcome: "ok" as const,
      effectiveIncludePreReleases: false,
      includePreReleasesSource: "stable-default" as const,
      manifest: multiVersionManifest(["1.6.0"]),
    },
  );
}

function expectSettingsErrorToast(message: string): void {
  expect(vi.mocked(toast)).toHaveBeenCalledWith(message, {
    id: "host-transport-notice",
  });
}

import type { ReactElement, ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
  type RenderHookResult,
  type RenderResult,
} from "@testing-library/react";
import { toast } from "sonner";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  HostAvailableManifest,
  HostGetInstallationInfoResponseV11,
} from "@traycer/protocol/host/maintenance/index";
import type { HostStatusStoreFormats } from "@traycer/protocol/host/status/index";
import {
  SERVES_EVERY_INSTALLED_MAJOR,
  splitConnectionManifest,
} from "@traycer/protocol/framework/capability-manifest";
import { RELEASED_FLOOR_METHOD_NAMES } from "@traycer/protocol/host/released-floor";
import {
  UNARY_CAPABILITY_PERSISTENT_SESSION,
  UNARY_CAPABILITY_SHUTDOWN_REFUSAL,
} from "@traycer/protocol/framework/ws-protocol";
import {
  hostRpcRegistry,
  hostStreamRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/registry";
import type {
  ClientFrame,
  ClientRequestFrame,
  FatalErrorDetails,
  HostFrame,
  HostResponseFrame,
} from "@traycer/protocol/framework/ws-protocol";
import type { RequestContext } from "@traycer/protocol/auth/request-context";
import type {
  HostInstallRecord,
  HostStagedRecord,
  StoredCliInstallManifest,
} from "@traycer/protocol/config/installation-records";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  IHostMessenger,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { createAuthAwareMessenger } from "@traycer-clients/shared/host-transport/auth-aware-messenger";
import type { AuthorityBoundAuthRevalidator } from "@traycer-clients/shared/auth/bearer-revalidator";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import {
  __resetAppLocalNotificationsStoreForTests,
  useAppLocalNotificationsStore,
} from "@/stores/notifications/app-local-notifications-store";
import type { DialPriority } from "@traycer-clients/shared/host-transport/dial-priority";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { TEST_CLIENT_IDENTITY } from "@traycer-clients/shared/test-fixtures/client-identity";
import { NO_TRANSPORT_EVIDENCE } from "@traycer-clients/shared/host-selection/transport-evidence";
import {
  createDoorAwareRetryingMessenger,
  type TransportRetryPolicy,
} from "@traycer-clients/shared/host-transport/retrying-messenger";
import {
  createReleasedHostMemory,
  type ReleasedHostMemory,
} from "@traycer-clients/shared/host-transport/released-sign-on";
import { WsRpcClient } from "@traycer-clients/shared/host-transport/ws-rpc-client";
import type {
  IWebSocketFactory,
  WebSocketCloseEvent,
  WebSocketErrorEvent,
  WebSocketLike,
  WebSocketMessageEvent,
  WebSocketOpenEvent,
} from "@traycer-clients/shared/host-transport/ws-factory";
import { RemoteHostMessenger } from "@traycer-clients/shared/host-transport/remote/remote-host-messenger";
import {
  RemoteSession,
  type RemoteSessionOptions,
} from "@traycer-clients/shared/host-transport/remote/remote-session";
import { FakeRelayHost } from "@traycer-clients/shared/host-transport/remote/__tests__/fake-relay-host";
import {
  recordNegotiatedHostManifest,
  recordNegotiatedHostMethods as recordNegotiatedHostMethodsByName,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { ManifestMethodEntry } from "@traycer/protocol/framework/index";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import {
  plainHostEntry,
  sandboxHostEntry,
} from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { resetHostServiceWriteLatchesForTest } from "@/components/settings/panels/host-service-write-latch-store";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { HostSettingsPanel } from "@/components/settings/panels/host-settings-panel";
import { VERSION_LIST_PREVIEW } from "@/components/settings/panels/host-settings-panel-model";
import {
  buildOverviewHostFixture,
  openHostOverviewMenu,
  selectHostOverviewTab,
  type OverviewHostFixture,
} from "@/components/settings/panels/__tests__/host-overview-test-support";
import { hostQueryKeys } from "@/lib/query-keys";
import {
  useHostOverviewUpdates,
  type HostOverviewUpdatesState,
} from "@/components/settings/panels/host-overview-updates-state";

/**
 * The version PICKER that replaced the single "Update to v<latest>" button
 * (`host-overview-updates.tsx` / `host-version-rows.tsx`): `host.update.check`
 * now hands back the whole manifest, every entry gets its own row, and Install
 * targets whichever row it was clicked on rather than always `manifest.latest`.
 */

afterEach(() => {
  resetHostServiceWriteLatchesForTest();
  __resetAppLocalNotificationsStoreForTests();
  useDesktopDialogStore.setState({ reportIssueAvailable: false });
  cleanup();
  resetNegotiatedManifests();
  scopeOverrides.current = {};
  hostBindingMock.current = null;
  sandboxListState.current = null;
  toastObservation.onToast = null;
  toastObservation.onErrorToast = null;
  vi.mocked(toast).mockClear();
  vi.mocked(toast.info).mockClear();
  vi.mocked(toast.error).mockClear();
  vi.useRealTimers();
});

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

function recordOverviewHostMethods(
  hostId: string,
  methods: readonly string[],
  installMinor: number,
  statusMinor: number,
): void {
  recordNegotiatedHostMethodsByName(hostId, methods);
  const manifest: Record<string, ManifestMethodEntry> = {};
  for (const method of methods) {
    manifest[method] = {
      major: 1,
      minor: negotiatedMinorFor(method, installMinor, statusMinor),
    };
  }
  recordNegotiatedHostManifest(hostId, manifest);
}

/** Only the two methods this suite varies carry a negotiated minor. */
function negotiatedMinorFor(
  method: string,
  installMinor: number,
  statusMinor: number,
): number {
  if (method === "host.update.install") return installMinor;
  if (method === "host.status") return statusMinor;
  return 0;
}

// Keep existing fixture call sites concise while retaining the negotiated
// minor needed by explicit downgrade rows.
function recordNegotiatedHostMethods(
  hostId: string,
  methods: readonly string[],
): void {
  recordOverviewHostMethods(hostId, methods, 2, 0);
}

function scopeFrom(
  hostId: string,
  fixture: OverviewHostFixture,
): Record<string, unknown> {
  return {
    host: hostScopeOptionFixture({
      hostId,
      isLocalMachine: true,
      connectable: true,
    }),
    hostId,
    status: "ready",
    client: fixture.client,
  };
}

/**
 * A host binding whose `directory` answers with an empty listing and inert
 * change subscription — this suite never asserts on the directory itself,
 * only on the fact that `HostRestartSessions` can mount beneath it without
 * throwing.
 */
function bindingWith(hostClient: unknown): HostBindingMock {
  return bindingWithDirectory(hostClient, plainHostEntry);
}

function bindingWithDirectory(
  hostClient: unknown,
  findById: (hostId: string) => HostDirectoryEntry | null,
): HostBindingMock {
  return {
    hostClient,
    directory: {
      list: () => Promise.resolve([]),
      onChange: () => ({ dispose: () => undefined }),
      getLocalEntry: () => null,
      findById,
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

async function waitForButton(name: string): Promise<HTMLElement> {
  return screen.findByRole("button", { name });
}

/**
 * The panel tree, over a caller-supplied query client.
 *
 * Split from `renderPanel` so a test can RE-render the same element with the
 * same client — which is what a scoped-host switch actually is. Building a
 * fresh client would tear the subtree down instead, and a test whose subtree
 * remounts cannot observe state that is supposed to survive a remount or be
 * cleared without one.
 */
function panelElement(client: QueryClient): ReactElement {
  return (
    <QueryClientProvider client={client}>
      <RunnerHostProvider runnerHost={makeRunnerHost()}>
        <HostSettingsPanel />
      </RunnerHostProvider>
    </QueryClientProvider>
  );
}

function newQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
}

function renderPanel(): RenderResult & { readonly queryClient: QueryClient } {
  const queryClient = newQueryClient();
  return { ...render(panelElement(queryClient)), queryClient };
}

/** The provenance an explicit override produces — never `installed-rc`. */
function sourceForExplicit(
  include: boolean,
): "explicit-include" | "explicit-exclude" {
  return include ? "explicit-include" : "explicit-exclude";
}

/**
 * A `host.update.check` manifest with an arbitrary number of versions, in the
 * same shape `updateCheckManifest` (`host-overview-test-support.ts`) builds —
 * that helper deliberately produces only ONE entry, so the multi-version
 * cases here assemble the manifest by hand instead of growing a second
 * exported helper for a shape only this file needs.
 */
function multiVersionManifest(
  versions: readonly string[],
): HostAvailableManifest {
  return {
    schemaVersion: 1,
    generatedAt: "2026-08-12T00:00:00Z",
    latest: versions[0],
    versions: versions.map((version) => ({
      version,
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
    })),
  };
}

/**
 * A one-version manifest whose entry carries exactly ONE platform key — the
 * ambiguous shape `platformAssetFor` must judge: a current CLI's projected
 * answer and a legacy single-platform release both look like this, and only
 * the registry's platform string says which host the key belongs to.
 */
function soleKeyManifest(
  version: string,
  soleKey: string,
): HostAvailableManifest {
  return {
    schemaVersion: 1,
    generatedAt: "2026-08-12T00:00:00Z",
    latest: version,
    versions: [
      {
        version,
        releasedAt: "2026-08-12T00:00:00Z",
        releaseNotesUrl: "https://example.invalid/notes",
        yanked: false,
        deprecationReason: null,
        requiredCliVersion: null,
        platforms: {
          [soleKey]: {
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
    ],
  };
}

function rowFor(rows: readonly HTMLElement[], version: string): HTMLElement {
  const row = rows.find((candidate) =>
    candidate.textContent.includes(`v${version}`),
  );
  if (row === undefined) {
    throw new Error(`no version row rendered for v${version}`);
  }
  return row;
}

/**
 * The minimum-viable HostInstallRecord for the
 * activation-debt suite below - every field the wire schema requires
 * (protocol/src/config/installation-records.ts), populated with benign
 * placeholders except version/runtimeVersion, which each test varies.
 */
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

function managedInstallation(
  install: HostInstallRecord,
  staged: HostStagedRecord | null,
): HostGetInstallationInfoResponseV11 {
  return {
    status: "managed",
    installRecord: install,
    stagedRecord: staged,
    cliManifest: null,
  };
}

function managedInstallationWithCli(
  install: HostInstallRecord,
  cliVersion: string,
  source: StoredCliInstallManifest["source"],
  binaryPath: string,
): HostGetInstallationInfoResponseV11 {
  // Built directly rather than spread from `managedInstallation`: that helper
  // returns the response UNION, and TypeScript will not add `cliManifest` to a
  // spread it cannot narrow to the managed arm.
  return {
    status: "managed",
    installRecord: install,
    stagedRecord: null,
    cliManifest: {
      version: cliVersion,
      installedAt: "2026-09-06T00:00:00Z",
      binaryPath,
      source,
      pendingUpgrade: null,
    },
  };
}

function stagedRecord(version: string): HostStagedRecord {
  return {
    schemaVersion: 1,
    stageId: null,
    version,
    runtimeVersion: null,
    archiveSha256: "a".repeat(64),
    sizeBytes: 1024,
    source: { kind: "registry", value: version },
    signatureKeyId: "key-1",
    signatureVerifiedAt: "2026-08-10T00:00:00Z",
    executablePath: `/tmp/traycer/${version}/host`,
    platform: "darwin",
    arch: "arm64",
    executableSha256: "b".repeat(64),
  };
}

function managedInstallationWithCliAndStage(
  install: HostInstallRecord,
  staged: HostStagedRecord,
): HostGetInstallationInfoResponseV11 {
  return {
    status: "managed",
    installRecord: install,
    stagedRecord: staged,
    cliManifest: {
      version: "1.2.0",
      installedAt: "2026-09-06T00:00:00Z",
      binaryPath: "/home/u/.local/bin/traycer",
      source: "manual",
      pendingUpgrade: null,
    },
  };
}

function floorManifest(
  version: string,
  available: boolean,
): HostAvailableManifest {
  const base = multiVersionManifest([version]);
  return {
    ...base,
    versions: base.versions.map((entry) => ({
      ...entry,
      requiredCliVersion: "1.3.0",
      platforms: {
        "darwin-arm64": {
          ...entry.platforms["darwin-arm64"],
          available,
          unavailableReason: available
            ? null
            : "Needs Traycer CLI 1.3.0 or newer (this host's CLI is 1.2.0).",
        },
      },
    })),
  };
}

function floorManifestWithoutRequiredVersion(
  version: string,
): HostAvailableManifest {
  const manifest = floorManifest(version, false);
  return {
    ...manifest,
    versions: manifest.versions.map((entry) => ({
      ...entry,
      requiredCliVersion: null,
      platforms: {
        "darwin-arm64": {
          ...entry.platforms["darwin-arm64"],
          unavailableReason: "Needs Traycer CLI ",
        },
      },
    })),
  };
}

function lowerRcFallbackManifest(): HostAvailableManifest {
  const stableFloor = floorManifest("1.3.0", false).versions[0];
  const rc = multiVersionManifest(["1.3.0-rc.2"]).versions[0];
  return {
    schemaVersion: 1,
    generatedAt: "2026-09-06T00:00:00Z",
    latest: "1.3.0",
    versions: [stableFloor, { ...rc, requiredCliVersion: "1.2.0" }],
  };
}

const SELECTED_RC_CASES = [
  {
    name: "a yanked floor-refused stable",
    stableYanked: true,
    stableReason:
      "Needs Traycer CLI 1.3.0 or newer (this host's CLI is 1.2.0).",
  },
  {
    name: "a non-floor unavailable stable",
    stableYanked: false,
    stableReason: "platform build withdrawn",
  },
] as const;

type SelectedRcCase = (typeof SELECTED_RC_CASES)[number];

function selectedRcManifest(testCase: SelectedRcCase): HostAvailableManifest {
  const stableBase = multiVersionManifest(["1.3.0"]).versions[0];
  const rcBase = multiVersionManifest(["1.3.0-rc.2"]).versions[0];
  const stable = {
    ...stableBase,
    yanked: testCase.stableYanked,
    requiredCliVersion: "1.3.0",
    platforms: {
      "darwin-arm64": {
        ...stableBase.platforms["darwin-arm64"],
        available: false,
        unavailableReason: testCase.stableReason,
      },
    },
  };
  const rc = {
    ...rcBase,
    requiredCliVersion: "1.3.0-rc.4",
    platforms: {
      "darwin-arm64": {
        ...rcBase.platforms["darwin-arm64"],
        available: false,
        unavailableReason:
          "Needs Traycer CLI 1.3.0-rc.4 or newer (this host's CLI is 1.2.0).",
      },
    },
  };
  return {
    ...multiVersionManifest(["1.3.0", "1.3.0-rc.2"]),
    latest: "1.3.0",
    versions: [stable, rc],
  };
}

interface UpdatesHookFixture {
  readonly client: OverviewHostFixture["client"];
  readonly hostId: string;
  readonly runningVersion: string;
  readonly stagedVersion: string | null;
  readonly storeFormats: HostStatusStoreFormats | null;
}

function renderUpdatesHook(
  input: UpdatesHookFixture,
): RenderHookResult<
  HostOverviewUpdatesState,
  { readonly children: ReactNode }
> & { readonly queryClient: QueryClient } {
  return renderUpdatesHookWithWritable({ ...input, writable: true });
}

function renderUpdatesHookWithWritable({
  client,
  hostId,
  runningVersion,
  stagedVersion,
  storeFormats,
  writable,
}: UpdatesHookFixture & { readonly writable: boolean }): RenderHookResult<
  HostOverviewUpdatesState,
  { readonly children: ReactNode }
> & { readonly queryClient: QueryClient } {
  const queryClient = newQueryClient();
  const rendered = renderHook(
    () =>
      useHostOverviewUpdates({
        client,
        hostName: "host-a",
        hostId,
        runningVersion,
        storeFormats,
        install: null,
        activationDebt: null,
        platformKey: "darwin-arm64",
        cliManifest: null,
        isLocalMachine: false,
        desktopUpdate: null,
        stagedVersion,
        enabled: true,
        checkDegrade: null,
        installDegrade: null,
        busy: false,
        writable,
        incarnation: "test-incarnation",
        foregroundUpdateLine: null,
      }),
    {
      wrapper: (props: { readonly children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>
          {props.children}
        </QueryClientProvider>
      ),
    },
  );
  return { ...rendered, queryClient };
}

describe("<HostSettingsPanel /> Overview updates — version picker", () => {
  it("populates the version list and the summary WITHOUT anyone pressing Check now", async () => {
    // The check used to be a mutation, so both surfaces started empty: the
    // summary read "Ask this host which versions it can install." and the picker
    // read "Check for updates to see which versions this host can install." —
    // inside a disclosure you had already opened in order to see versions. This
    // pins that opening the page IS the ask.
    //
    // Asserting the ROWS, not just the request: a check that fired but whose
    // answer never reached the picker would satisfy a call-count assertion and
    // still leave the empty state on screen, which is the exact complaint.
    let checkCalls = 0;
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.0.0",
      overrideHandlers: {
        "host.update.check": () => {
          checkCalls += 1;
          return Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: false,
            includePreReleasesSource: "stable-default" as const,
            manifest: multiVersionManifest(["1.7.0", "1.6.0"]),
          });
        },
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();
    await selectHostOverviewTab("updates");

    // The summary answers on its own — no longer an invitation to go ask.
    await screen.findByText("v1.7.0 is available.");
    expect(screen.queryByText(/Ask this host which versions/)).toBeNull();

    await selectHostOverviewTab("updates");
    await waitFor(() => {
      const rows = within(screen.getByTestId("host-version-rows"));
      expect(rows.getByText("v1.7.0")).toBeTruthy();
      expect(rows.getByText("v1.6.0")).toBeTruthy();
    });
    expect(
      screen.queryByText(/didn't return a list of installable versions/),
    ).toBeNull();
    // ONE request served both surfaces. Two would mean the summary and the
    // picker had each gone asking, which is what sharing the hook prevents.
    expect(checkCalls).toBe(1);
  });

  it("a host that reports its updates as externally managed gets the lock card up front, and no catalog is ever asked for", async () => {
    // Before `host.status@1.10` the page learned this from the first REFUSED
    // install: six Install buttons for a host that would refuse all of them,
    // then the lock card. The status read now says it first, so the region
    // opens retired - and the check must not have fired meanwhile, or a list
    // would flash and vanish.
    let checkCalls = 0;
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.0.0",
      updatesExternallyManaged: true,
      overrideHandlers: {
        "host.update.check": () => {
          checkCalls += 1;
          return Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: false,
            includePreReleasesSource: "stable-default" as const,
            manifest: multiVersionManifest(["1.7.0", "1.6.0"]),
          });
        },
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();
    await selectHostOverviewTab("updates");

    const notice = await screen.findByTestId("host-overview-updates-degraded");
    expect(notice.textContent).toContain("managed outside Traycer");
    expect(screen.queryByTestId("host-version-rows")).toBeNull();
    expect(screen.queryByText("v1.7.0 is available.")).toBeNull();
    expect(checkCalls).toBe(0);
  });

  it("the release-candidate checkbox RE-ASKS the host with includePreReleases, rather than filtering a list already in hand", async () => {
    // Re-pins, on the RPC path, the one invariant the deleted bridge suite
    // owned ("passes the include prereleases filter when the Advanced version
    // picker checkbox is selected"). It has to be a fresh REQUEST: `host
    // available` decides what counts as a pre-release, and a client-side
    // predicate would disagree with the CLI the first time a build id stopped
    // being semver.
    // `boolean | undefined`, because ABSENT is one of the three states this
    // records - a `boolean[]` could not tell the default apart from an
    // explicit exclude, which is the distinction under test.
    const requests: Array<boolean | undefined> = [];
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.0.0",
      overrideHandlers: {
        "host.update.check": (req) => {
          requests.push(req.includePreReleases);
          return Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: false,
            includePreReleasesSource: "stable-default" as const,
            manifest: multiVersionManifest(
              req.includePreReleases ? ["1.8.0-rc.1", "1.7.0"] : ["1.7.0"],
            ),
          });
        },
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    // NO "Check now" click, and its removal is load-bearing rather than tidying.
    // The check fires on mount now, so a click here would race its own setup:
    // whether it produces a SECOND default request or silently joins the
    // in-flight one is a matter of timing, and the assertion below passes on
    // only one of those. That the list arrives at all without a click is the
    // behaviour this line now also pins.
    await selectHostOverviewTab("updates");
    // ABSENT, not `false`. The first load states no override at all, which is
    // what lets the host derive inclusion from its own installed version; a
    // `false` here would be an explicit exclusion nobody asked for, and would
    // hide the RC line from exactly the hosts that should see it.
    await waitFor(() => expect(requests).toEqual([undefined]));

    fireEvent.click(
      screen.getByRole("checkbox", { name: "Include release candidates" }),
    );

    // A SECOND request, carrying the flag — not the same answer re-filtered.
    await waitFor(() => expect(requests).toEqual([undefined, true]));
    await waitFor(() => {
      expect(
        within(screen.getByTestId("host-version-rows")).getByText(
          "v1.8.0-rc.1",
        ),
      ).toBeTruthy();
    });
    expect(screen.getByText("Install a different version")).toBeTruthy();
    // Both sentences stay in the open Updates tab, beside the checkbox.
    // A disclosure, or dropping either sentence, is the shape this refuses.
    const specificVersion = screen.getByText(
      "Install a specific host version — upgrade to a release candidate or hotfix, or downgrade to an earlier release.",
    );
    expect(specificVersion.closest("details")).toBeNull();
    const releaseCandidates = screen.getByText(
      "Show RC host versions when choosing a version.",
    );
    expect(releaseCandidates.closest("details")).toBeNull();
    expect(
      screen.getByRole("checkbox", { name: "Include release candidates" }),
    ).toBeTruthy();
  });

  it("Check now renders one row per manifest version, Install on a non-latest row sends host.update.install with THAT row's version, and freezes every other row's Install button while it is in flight", async () => {
    // Pins the replacement for the single "Update to v<latest>" button: the
    // manifest can name several installable versions, and a person must be
    // able to pick one that is NOT `latest`. A regression that always wired
    // Install to `manifest.latest` would pass every pre-existing suite
    // (which only ever stubbed one version) and only fail here.
    let releaseInstall: (() => void) | null = null;
    const gate = new Promise<void>((resolve) => {
      releaseInstall = resolve;
    });
    const installedVersions: string[] = [];
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.0.0",
      overrideHandlers: {
        "host.update.check": () =>
          Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: false,
            includePreReleasesSource: "stable-default" as const,
            manifest: multiVersionManifest(["1.7.0", "1.6.0", "1.5.0"]),
          }),
        "host.update.install": async (req) => {
          installedVersions.push(req.version);
          await gate;
          return { outcome: "accepted" as const, attemptId: null };
        },
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();
    await selectHostOverviewTab("updates");

    fireEvent.click(await waitForButton("Check now"));
    const picker = await screen.findByTestId("host-version-rows");
    const rows = within(picker).getAllByRole("listitem");
    expect(rows).toHaveLength(3);

    fireEvent.click(
      within(rowFor(rows, "1.6.0")).getByRole("button", {
        name: "Install 1.6.0",
      }),
    );

    await waitFor(() => {
      expect(installedVersions).toEqual(["1.6.0"]);
    });

    // The two rows NOT clicked — one of them `latest` — are frozen too: one
    // detached host swap can't run a second install at the same time, so
    // "disable only the clicked row" is the wrong shape for this control.
    await waitFor(() => {
      expect(
        within(rowFor(rows, "1.7.0"))
          .getByRole("button", { name: "Install 1.7.0" })
          .hasAttribute("disabled"),
      ).toBe(true);
      expect(
        within(rowFor(rows, "1.5.0"))
          .getByRole("button", { name: "Install 1.5.0" })
          .hasAttribute("disabled"),
      ).toBe(true);
    });

    await act(async () => {
      releaseInstall?.();
      await gate;
    });
  });

  it("turns a fresh RPC store-floor refusal into Install anyway and sends explicit consent", async () => {
    const installRequests: Array<{
      readonly version: string;
      readonly force: boolean;
      readonly acceptStoreFormatLoss: boolean;
    }> = [];
    const manifestBase = multiVersionManifest(["1.3.0"]);
    const manifest: HostAvailableManifest = {
      ...manifestBase,
      versions: manifestBase.versions.map((entry) => ({
        ...entry,
        storeFormats: { chatDb: 9 },
      })),
    };
    let installCalls = 0;
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.3.1",
      storeFormats: {
        chatDb: {
          current: 9,
          onDiskMax: 9,
          epicCount: 1,
          survey: "complete",
        },
      },
      overrideHandlers: {
        "host.update.check": () =>
          Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: false,
            includePreReleasesSource: "stable-default" as const,
            manifest,
          }),
        "host.update.install": (request) => {
          installRequests.push(request);
          installCalls += 1;
          return installCalls === 1
            ? {
                outcome: "cli-failed" as const,
                reason: "store-format-floor" as const,
                storeFloor: {
                  kind: "indeterminate" as const,
                  reason: "target-format-unknown" as const,
                  targetVersion: "1.3.0",
                  targetChatDb: null,
                  onDiskMax: null,
                  epicCount: 1,
                  epicIds: ["epic-a"],
                  unreadableEpicCount: 0,
                  unreadableEpicIds: [],
                },
              }
            : { outcome: "accepted" as const, attemptId: null };
        },
      },
    });
    recordOverviewHostMethods("host-a", ALL_OVERVIEW_METHODS, 3, 4);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    await selectHostOverviewTab("updates");
    const rows = await screen.findByTestId("host-version-rows");
    const row = within(rows).getByRole("listitem");
    fireEvent.click(within(row).getByRole("button", { name: "Install 1.3.0" }));
    await waitFor(() => {
      expect(installRequests).toEqual([
        { version: "1.3.0", force: false, acceptStoreFormatLoss: false },
      ]);
      expect(
        within(row).getByRole("button", { name: "Install 1.3.0 anyway" }),
      ).toHaveProperty("disabled", false);
    });

    fireEvent.click(
      within(row).getByRole("button", { name: "Install 1.3.0 anyway" }),
    );
    expect(
      (await screen.findByTestId("confirm-destructive-dialog")).textContent,
    ).toContain("Install v1.3.0 over newer data?");
    fireEvent.click(screen.getByTestId("confirm-action"));
    await waitFor(() => {
      expect(installRequests).toEqual([
        { version: "1.3.0", force: false, acceptStoreFormatLoss: false },
        { version: "1.3.0", force: false, acceptStoreFormatLoss: true },
      ]);
    });
  });

  it("turns the host's task-store refusal of one dispatched version into Install anyway on that row alone", async () => {
    const installRequests: Array<{
      readonly version: string;
      readonly force: boolean;
      readonly acceptStoreFormatLoss: boolean;
    }> = [];
    let installCalls = 0;
    // A staging host: no table places its version, so the page cannot
    // pre-label any row and the refusal is the host's own.
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.4.3-staging.92.g8b2f6ce",
      overrideHandlers: {
        "host.update.check": () =>
          Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: false,
            includePreReleasesSource: "stable-default" as const,
            manifest: multiVersionManifest(["1.4.2", "1.4.1"]),
          }),
        "host.update.install": (request) => {
          installRequests.push(request);
          installCalls += 1;
          return installCalls === 1
            ? {
                outcome: "cli-failed" as const,
                reason: "task-store-format-floor",
                storeFloor: null,
              }
            : { outcome: "accepted" as const, attemptId: null };
        },
      },
    });
    recordOverviewHostMethods("host-a", ALL_OVERVIEW_METHODS, 3, 4);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    await selectHostOverviewTab("updates");
    const rows = await screen.findByTestId("host-version-rows");
    const [dispatchedRow, otherRow] = within(rows).getAllByRole("listitem");
    expect(dispatchedRow.textContent).toContain("v1.4.2");
    expect(otherRow.textContent).toContain("v1.4.1");
    fireEvent.click(
      within(dispatchedRow).getByRole("button", { name: "Install 1.4.2" }),
    );

    await waitFor(() => {
      expect(
        within(dispatchedRow).getByRole("button", {
          name: "Install 1.4.2 anyway",
        }),
      ).toHaveProperty("disabled", false);
    });
    // The failure line is the task sentence, and the other version's row is
    // not affected by a refusal that named no version of its own.
    expect(
      (await screen.findByTestId("host-overview-version-install-refused"))
        .textContent,
    ).toMatch(
      /^Can't install 1\.4\.2: it reads an older task store format than this device has/,
    );
    expect(
      within(otherRow).getByRole("button", { name: "Install 1.4.1" }),
    ).toHaveProperty("disabled", false);
    expect(
      within(otherRow).queryByRole("button", { name: "Install 1.4.1 anyway" }),
    ).toBeNull();

    fireEvent.click(
      within(dispatchedRow).getByRole("button", {
        name: "Install 1.4.2 anyway",
      }),
    );
    const dialog = await screen.findByTestId("confirm-destructive-dialog");
    expect(dialog.textContent).toContain("Install v1.4.2 over newer data?");
    expect(dialog.textContent).toContain("task store");
    expect(dialog.textContent).toContain("Nothing is deleted");
    fireEvent.click(screen.getByTestId("confirm-action"));
    await waitFor(() => {
      expect(installRequests).toEqual([
        { version: "1.4.2", force: false, acceptStoreFormatLoss: false },
        { version: "1.4.2", force: false, acceptStoreFormatLoss: true },
      ]);
    });
  });

  it("retains a typed floor across catalog refresh and clears it on the next accepted dispatch", async () => {
    const installRequests: Array<{
      readonly version: string;
      readonly force: boolean;
      readonly acceptStoreFormatLoss: boolean;
    }> = [];
    const manifestBase = multiVersionManifest(["1.3.0"]);
    const manifest: HostAvailableManifest = {
      ...manifestBase,
      versions: manifestBase.versions.map((entry) => ({
        ...entry,
        storeFormats: { chatDb: 9 },
      })),
    };
    const storeFormats: HostStatusStoreFormats = {
      chatDb: {
        current: 9,
        onDiskMax: 9,
        epicCount: 1,
        survey: "complete",
      },
    };
    let checkCalls = 0;
    let installCalls = 0;
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: false,
      hostVersion: "1.3.1",
      storeFormats,
      overrideHandlers: {
        "host.update.check": () => {
          checkCalls += 1;
          return {
            outcome: "ok" as const,
            effectiveIncludePreReleases: false,
            includePreReleasesSource: "stable-default" as const,
            manifest,
          };
        },
        "host.update.install": (request) => {
          installCalls += 1;
          installRequests.push(request);
          return installCalls === 1
            ? {
                outcome: "cli-failed" as const,
                reason: "store-format-floor" as const,
                storeFloor: {
                  kind: "indeterminate" as const,
                  reason: "target-format-unknown" as const,
                  targetVersion: "1.3.0",
                  targetChatDb: null,
                  onDiskMax: null,
                  epicCount: 1,
                  epicIds: ["epic-a"],
                  unreadableEpicCount: 0,
                  unreadableEpicIds: [],
                },
              }
            : { outcome: "accepted" as const, attemptId: null };
        },
      },
    });
    recordOverviewHostMethods("host-a", ALL_OVERVIEW_METHODS, 3, 4);

    const rendered = renderUpdatesHook({
      client: fixture.client,
      hostId: "host-a",
      runningVersion: "1.3.1",
      stagedVersion: null,
      storeFormats: storeFormats,
    });
    await waitFor(() => expect(checkCalls).toBe(1));
    await waitFor(() =>
      expect(rendered.result.current.picker.awaitingFirstCheck).toBe(false),
    );
    expect(
      rendered.result.current.picker.rows[0]?.storeFormatConfirmation,
    ).toBeNull();

    act(() => {
      rendered.result.current.picker.onInstall("1.3.0", false);
    });
    await waitFor(() => expect(installCalls).toBe(1));
    await waitFor(() =>
      expect(
        rendered.result.current.picker.rows[0]?.storeFormatConfirmation,
      ).not.toBeNull(),
    );

    await rendered.queryClient.invalidateQueries();
    await waitFor(() => expect(checkCalls).toBe(2));
    await waitFor(() =>
      expect(rendered.result.current.picker.awaitingFirstCheck).toBe(false),
    );
    expect(
      rendered.result.current.picker.rows[0]?.storeFormatConfirmation,
    ).not.toBeNull();

    act(() => {
      rendered.result.current.picker.onInstall("1.3.0", false);
    });
    expect(installCalls).toBe(1);
    expect(installRequests[0]?.acceptStoreFormatLoss).toBe(false);
    expect(
      rendered.result.current.picker.rows[0]?.storeFormatConfirmation,
    ).not.toBeNull();

    act(() => {
      rendered.result.current.picker.onInstall("1.3.0", true);
    });
    await waitFor(() => expect(installCalls).toBe(2));
    expect(installRequests[1]?.acceptStoreFormatLoss).toBe(true);
    await waitFor(() =>
      expect(
        rendered.result.current.picker.rows[0]?.storeFormatConfirmation,
      ).toBeNull(),
    );
    rendered.unmount();
  });

  it("drops the store-floor notice when a failed survey's rows all clear by format", async () => {
    // Companion to `hostStoreFormatRestriction`'s own coverage: a failed
    // survey used to force `storeFloorNotice` regardless of the rows it
    // produced. With every offered row clearing by format alone (the target
    // stamps the same chatDb as this build), there is nothing left asking for
    // "Install anyway" consent, so the notice must follow the rows instead of
    // the raw survey outcome.
    const manifestBase = multiVersionManifest(["1.3.0"]);
    const manifest: HostAvailableManifest = {
      ...manifestBase,
      versions: manifestBase.versions.map((entry) => ({
        ...entry,
        storeFormats: { chatDb: 9 },
      })),
    };
    const storeFormats: HostStatusStoreFormats = {
      chatDb: {
        current: 9,
        onDiskMax: null,
        epicCount: 1,
        survey: "failed",
      },
    };
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: false,
      hostVersion: "1.3.1",
      storeFormats,
      overrideHandlers: {
        "host.update.check": () => ({
          outcome: "ok" as const,
          effectiveIncludePreReleases: false,
          includePreReleasesSource: "stable-default" as const,
          manifest,
        }),
      },
    });
    recordOverviewHostMethods("host-a", ALL_OVERVIEW_METHODS, 3, 4);

    const rendered = renderUpdatesHook({
      client: fixture.client,
      hostId: "host-a",
      runningVersion: "1.3.1",
      stagedVersion: null,
      storeFormats,
    });
    await waitFor(() =>
      expect(rendered.result.current.picker.awaitingFirstCheck).toBe(false),
    );
    expect(
      rendered.result.current.picker.rows[0]?.storeFormatConfirmation,
    ).toBeNull();
    expect(rendered.result.current.picker.storeFloorNotice).toBe(false);
    rendered.unmount();
  });

  it("refuses a consented install for a row withheld because the host predates the store floor", async () => {
    // The hazard: a confirmation dialog can outlive a status poll and arrive
    // with `acceptStoreFormatLoss: true` for a row that is now withheld -
    // consent must never unlock a peer that cannot honour consent.
    const installRequests: string[] = [];
    const manifest = multiVersionManifest(["1.2.0"]);
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.3.0-rc.1",
      overrideHandlers: {
        "host.update.check": () =>
          Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: true,
            includePreReleasesSource: "installed-rc" as const,
            manifest,
          }),
        "host.update.install": (request) => {
          installRequests.push(request.version);
          return { outcome: "accepted" as const, attemptId: null };
        },
      },
    });
    // Default minors: installMinor 2 is one short of the store floor (@1.3),
    // so this row is withheld (`floor-unsupported`) from the start.
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);

    const rendered = renderUpdatesHook({
      client: fixture.client,
      hostId: "host-a",
      runningVersion: "1.3.0-rc.1",
      stagedVersion: null,
      storeFormats: null,
    });
    await waitFor(() =>
      expect(rendered.result.current.picker.awaitingFirstCheck).toBe(false),
    );
    expect(
      rendered.result.current.picker.rows.find((row) => row.version === "1.2.0")
        ?.storeFormatConfirmation,
    ).toBeNull();

    act(() => {
      rendered.result.current.picker.onInstall("1.2.0", true);
    });

    expect(installRequests).toEqual([]);
    rendered.unmount();
  });

  it("allows an explicit RC-to-stable downgrade, sends the exact target, and freezes the other rows while it is in flight", async () => {
    let releaseInstall: (() => void) | null = null;
    const gate = new Promise<void>((resolve) => {
      releaseInstall = resolve;
    });
    const attempted: string[] = [];
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.3.0-rc.1",
      overrideHandlers: {
        "host.update.check": () =>
          Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: true,
            includePreReleasesSource: "installed-rc" as const,
            manifest: multiVersionManifest(["1.3.0-rc.1", "1.2.0", "1.1.0"]),
          }),
        "host.update.install": async (req) => {
          attempted.push(req.version);
          await gate;
          return { outcome: "accepted" as const, attemptId: null };
        },
      },
    });
    // Explicit minors: installMinor 3 puts this host past the store-floor
    // gate, so the downgrade is offerable at all - this test is about
    // downgrade mechanics, not the floor.
    recordOverviewHostMethods("host-a", ALL_OVERVIEW_METHODS, 3, 4);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();
    await selectHostOverviewTab("updates");

    fireEvent.click(await waitForButton("Check now"));
    const picker = await screen.findByTestId("host-version-rows");
    const rows = within(picker).getAllByRole("listitem");
    const downgrade = within(rowFor(rows, "1.2.0")).getByRole("button", {
      name: "Install 1.2.0",
    });

    expect(downgrade.hasAttribute("disabled")).toBe(false);
    expect(rowFor(rows, "1.2.0").textContent).not.toContain(
      "Already on v1.3.0-rc.1",
    );

    fireEvent.click(downgrade);
    await waitFor(() => expect(attempted).toEqual(["1.2.0"]));

    // The page-wide install latch freezes every other row while the detached
    // update is in flight, including another older target.
    await waitFor(() => {
      expect(
        within(rowFor(rows, "1.1.0"))
          .getByRole("button", { name: "Install 1.1.0" })
          .hasAttribute("disabled"),
      ).toBe(true);
      expect(downgrade.hasAttribute("disabled")).toBe(true);
    });

    await act(async () => {
      releaseInstall?.();
      await gate;
    });
  });

  it("keeps lower rows disabled on a pre-downgrade host while leaving newer rows installable", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.3.0-rc.1",
      overrideHandlers: {
        "host.update.check": () =>
          Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: true,
            includePreReleasesSource: "installed-rc" as const,
            manifest: multiVersionManifest(["1.4.0", "1.3.0-rc.1", "1.2.0"]),
          }),
      },
    });
    recordOverviewHostMethods("host-a", ALL_OVERVIEW_METHODS, 1, 0);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    await selectHostOverviewTab("updates");
    const rows = within(await screen.findByTestId("host-version-rows"));
    expect(
      within(rowFor(rows.getAllByRole("listitem"), "1.4.0"))
        .getByRole("button", { name: "Install 1.4.0" })
        .hasAttribute("disabled"),
    ).toBe(false);
    const olderRow = rowFor(rows.getAllByRole("listitem"), "1.2.0");
    const older = within(olderRow);
    expect(
      older
        .getByRole("button", { name: "Install 1.2.0" })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(olderRow.textContent).toContain(
      "Update this host to a release that supports downgrades from Settings.",
    );
  });

  it("disables a metadata-only equal version while still allowing a genuinely older target", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.2.0+build.1",
      overrideHandlers: {
        "host.update.check": () =>
          Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: false,
            includePreReleasesSource: "stable-default" as const,
            manifest: multiVersionManifest(["1.2.0+build.2", "1.1.0"]),
          }),
      },
    });
    // Explicit minors: installMinor 3 puts this host past the store-floor
    // gate, so the downgrade is offerable at all - this test is about
    // downgrade mechanics, not the floor.
    recordOverviewHostMethods("host-a", ALL_OVERVIEW_METHODS, 3, 4);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    await selectHostOverviewTab("updates");
    const rows = within(await screen.findByTestId("host-version-rows"));
    const equalRow = rowFor(rows.getAllByRole("listitem"), "1.2.0+build.2");
    const equal = within(equalRow);
    expect(
      equal
        .getByRole("button", { name: "Install 1.2.0+build.2" })
        .hasAttribute("disabled"),
    ).toBe(true);
    // Not "already on": this host runs build.1, and the row IS another build.
    expect(equalRow.textContent).toContain(
      "Another build of v1.2.0+build.1 is installed.",
    );
    expect(equalRow.textContent).toContain(
      "traycer host update --version 1.2.0+build.2 --allow-downgrade",
    );
    expect(equalRow.textContent).not.toContain("Already on");
    expect(
      within(rowFor(rows.getAllByRole("listitem"), "1.1.0"))
        .getByRole("button", { name: "Install 1.1.0" })
        .hasAttribute("disabled"),
    ).toBe(false);
  });

  it("withholds an older version from a host whose install method predates the store floor", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.3.0-rc.1",
      overrideHandlers: {
        "host.update.check": () =>
          Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: true,
            includePreReleasesSource: "installed-rc" as const,
            manifest: multiVersionManifest(["1.4.0", "1.3.0-rc.1", "1.2.0"]),
          }),
      },
    });
    // Default minors: installMinor 2 supports downgrade at all (@1.2), but is
    // one minor short of the store floor (@1.3) - the exact fleet gap.
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    await selectHostOverviewTab("updates");
    const rows = within(await screen.findByTestId("host-version-rows"));
    expect(
      within(rowFor(rows.getAllByRole("listitem"), "1.4.0"))
        .getByRole("button", { name: "Install 1.4.0" })
        .hasAttribute("disabled"),
    ).toBe(false);
    const olderRow = rowFor(rows.getAllByRole("listitem"), "1.2.0");
    const older = within(olderRow);
    expect(
      older
        .getByRole("button", { name: "Install 1.2.0" })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(
      older.queryByRole("button", { name: "Install 1.2.0 anyway" }),
    ).toBeNull();
    expect(olderRow.textContent).toContain(
      "Update this host before installing an older version",
    );
  });

  it("a YANKED latest is never offered by the summary — the row disables it and the CLI's resolveAsset refuses it, so an offer would dispatch a guaranteed rejection", async () => {
    const manifest = multiVersionManifest(["1.7.0", "1.6.0"]);
    const yankedLatest = {
      ...manifest,
      versions: manifest.versions.map((entry) =>
        entry.version === "1.7.0" ? { ...entry, yanked: true } : entry,
      ),
    };
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.0.0",
      overrideHandlers: {
        "host.update.check": () =>
          Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: false,
            includePreReleasesSource: "stable-default" as const,
            manifest: yankedLatest,
          }),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();
    await selectHostOverviewTab("updates");

    // The summary tells the truth instead of advertising a version the CLI
    // would refuse: no plain "available", no Update now.
    await screen.findByText(
      "v1.7.0 is available, but host-a can't install it.",
    );
    expect(screen.queryByText("v1.7.0 is available.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Update now" })).toBeNull();

    const picker = await screen.findByTestId("host-version-rows");
    const rows = within(picker).getAllByRole("listitem");
    expect(
      within(rowFor(rows, "1.7.0"))
        .getByRole("button", { name: "Install 1.7.0" })
        .hasAttribute("disabled"),
    ).toBe(true);
  });

  it("a sole platform key belonging to ANOTHER OS is a legacy one-platform release, not the host's projected answer — nothing is offered", async () => {
    // The fixture scope's registry platform is darwin-arm64; a legacy
    // (pre-projection) CLI hands back the full map, and a version released
    // only for linux gives that map exactly one key. Trusting it as "the
    // host's own answer" would offer an install the host CLI then refuses
    // during asset resolution.
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.0.0",
      overrideHandlers: {
        "host.update.check": () =>
          Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: false,
            includePreReleasesSource: "stable-default" as const,
            manifest: soleKeyManifest("1.7.0", "linux-x64"),
          }),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();
    await selectHostOverviewTab("updates");

    await screen.findByText(
      "v1.7.0 is available, but host-a can't install it.",
    );
    expect(screen.queryByText("v1.7.0 is available.")).toBeNull();

    const picker = await screen.findByTestId("host-version-rows");
    await waitFor(() => {
      const rows = within(picker).getAllByRole("listitem");
      expect(
        within(rowFor(rows, "1.7.0"))
          .getByRole("button", { name: "Install 1.7.0" })
          .hasAttribute("disabled"),
      ).toBe(true);
      expect(rowFor(rows, "1.7.0").textContent).toContain(
        "No asset for this platform.",
      );
    });
  });

  it("a win32-arm64 host's sole win32-x64 key IS its projected answer — the emulated build the CLI itself resolves to stays installable", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.0.0",
      overrideHandlers: {
        "host.update.check": () =>
          Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: false,
            includePreReleasesSource: "stable-default" as const,
            manifest: soleKeyManifest("1.7.0", "win32-x64"),
          }),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = {
      ...scopeFrom("host-a", fixture),
      // `currentHostPlatformKey()` maps win32/arm64 to the emulated x64 build,
      // so this registry row and that manifest key describe the SAME host.
      host: hostScopeOptionFixture({
        hostId: "host-a",
        isLocalMachine: true,
        connectable: true,
        platform: "win32-arm64",
      }),
    };
    renderPanel();
    await selectHostOverviewTab("updates");

    await screen.findByText("v1.7.0 is available.");
    const picker = await screen.findByTestId("host-version-rows");
    const rows = within(picker).getAllByRole("listitem");
    expect(
      within(rowFor(rows, "1.7.0"))
        .getByRole("button", { name: "Install 1.7.0" })
        .hasAttribute("disabled"),
    ).toBe(false);
  });

  it("an install arming the page-wide gate CLOSES an already-open deregister confirmation — its question is stale and its confirm would dispatch mid-swap", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.0.0",
      overrideHandlers: {
        "host.update.check": () =>
          Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: false,
            includePreReleasesSource: "stable-default" as const,
            manifest: multiVersionManifest(["1.6.0"]),
          }),
      },
    });
    recordNegotiatedHostMethods("host-a", [
      ...ALL_OVERVIEW_METHODS,
      "host.service.status",
      "host.service.register",
      "host.service.deregister",
    ]);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    // The version picker (Updates) and the service deregister control
    // (Installation) now live on two different tabs. Visit Updates first and
    // grab the Install button BEFORE the dialog opens — Radix marks the page
    // behind an open dialog aria-hidden, which removes the rows from the
    // accessibility tree that role queries search — then switch to
    // Installation: the dialog it opens is panel-level, so it stays open
    // across the tab switch exactly as it would in the app.
    await selectHostOverviewTab("updates");
    const picker = await screen.findByTestId("host-version-rows");
    const rows = within(picker).getAllByRole("listitem");
    const installButton = within(rowFor(rows, "1.6.0")).getByRole("button", {
      name: "Install 1.6.0",
    });

    await selectHostOverviewTab("installation");
    fireEvent.click(
      await screen.findByTestId("host-overview-service-deregister"),
    );
    await screen.findByTestId("confirm-destructive-dialog");

    fireEvent.click(installButton);

    // The accepted install arms the gate; the open confirmation must go with
    // it — a confirm click after this point would re-register/deregister a
    // host that is swapping its installation.
    await waitFor(() => {
      expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();
    });
  });

  it("an ALREADY-UPDATING answer keeps the page locked — someone else's swap is running in the same blind window the latch covers", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.0.0",
      overrideHandlers: {
        "host.update.check": () =>
          Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: false,
            includePreReleasesSource: "stable-default" as const,
            manifest: multiVersionManifest(["1.6.0"]),
          }),
        "host.update.install": () =>
          Promise.resolve({
            outcome: "already-updating" as const,
            attemptId: null,
          }),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    await waitFor(() => {
      expect(
        screen.getByTestId("host-overview-edit-name").hasAttribute("disabled"),
      ).toBe(false);
    });

    await selectHostOverviewTab("updates");
    const picker = await screen.findByTestId("host-version-rows");
    const rows = within(picker).getAllByRole("listitem");
    fireEvent.click(
      within(rowFor(rows, "1.6.0")).getByRole("button", {
        name: "Install 1.6.0",
      }),
    );

    // Wait for the SETTLE (its toast), not just the dispatch — the dispatch
    // arms the latch unconditionally, so only the post-settle state proves
    // the answer RETAINED it rather than releasing it as a refusal.
    await waitFor(() => {
      expect(vi.mocked(toast.info)).toHaveBeenCalledWith(
        "host-a is already installing an update.",
      );
    });
    expect(
      screen.getByTestId("host-overview-edit-name").hasAttribute("disabled"),
    ).toBe(true);
  });

  it("an ACCEPTED install locks the rename pencil and Run doctor with the rest of the page — neither may dispatch against a host mid-swap", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.0.0",
      overrideHandlers: {
        "host.update.check": () =>
          Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: false,
            includePreReleasesSource: "stable-default" as const,
            manifest: multiVersionManifest(["1.6.0"]),
          }),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    // Enabled BEFORE the install — so the lock below is caused by the click,
    // not by a fixture that never let the pencil load.
    await waitFor(() => {
      expect(
        screen.getByTestId("host-overview-edit-name").hasAttribute("disabled"),
      ).toBe(false);
    });

    await selectHostOverviewTab("updates");
    const picker = await screen.findByTestId("host-version-rows");
    const rows = within(picker).getAllByRole("listitem");
    fireEvent.click(
      within(rowFor(rows, "1.6.0")).getByRole("button", {
        name: "Install 1.6.0",
      }),
    );

    // `accepted` returns at spawn and progress never surfaces in this fixture,
    // so what holds the page is the dispatch-armed accepted latch — the same
    // gate every other Overview verb consumes.
    await waitFor(() => {
      expect(
        screen.getByTestId("host-overview-edit-name").hasAttribute("disabled"),
      ).toBe(true);
    });
    await openHostOverviewMenu();
    expect(
      screen
        .getByTestId("host-overview-run-doctor")
        .getAttribute("aria-disabled"),
    ).toBe("true");
  });

  it("G9.4 — a 'dispatch-indeterminate' host.update.install answer RELEASES the accepted latch and still invalidates host.status", async () => {
    // The `dispatch-indeterminate` arm (protocol @1.1) means the host spawned
    // a detached CLI but cannot attribute a durable attempt to this dispatch —
    // not a success, not a refusal. `useHostUpdateInstall`'s `onSuccess` must
    // NOT arm/must release `armUpdateInstallAccepted` for it (that 60s lockout
    // belongs to `accepted` alone), while still re-arming the `host.status`
    // read so `updateOperation` — the negotiated route to live progress for
    // this call — gets a chance to reveal what is actually happening.
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.0.0",
      overrideHandlers: {
        "host.update.check": () =>
          Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: false,
            includePreReleasesSource: "stable-default" as const,
            manifest: multiVersionManifest(["1.6.0"]),
          }),
        "host.update.install": () =>
          Promise.resolve({
            outcome: "dispatch-indeterminate" as const,
            reason: "ack-timeout",
          }),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    await waitFor(() => {
      expect(
        screen.getByTestId("host-overview-edit-name").hasAttribute("disabled"),
      ).toBe(false);
    });
    const statusCallsBeforeInstall = fixture.hostStatusCalls();

    await selectHostOverviewTab("updates");
    const picker = await screen.findByTestId("host-version-rows");
    const rows = within(picker).getAllByRole("listitem");
    fireEvent.click(
      within(rowFor(rows, "1.6.0")).getByRole("button", {
        name: "Install 1.6.0",
      }),
    );

    // Wait for the informative settle toast — the dispatch-uncertain wording,
    // not the accepted or already-updating one.
    await waitFor(() => {
      expect(vi.mocked(toast.info)).toHaveBeenCalledWith(
        "Couldn't confirm the update started on host-a: ack-timeout. Watching for progress.",
      );
    });

    // THE LATCH IS NOT ARMED: unlike the `accepted` case (which locks the
    // rename pencil), the rename control stays usable straight through the
    // settle — there is no window where this outcome froze the page.
    expect(
      screen.getByTestId("host-overview-edit-name").hasAttribute("disabled"),
    ).toBe(false);

    // `host.status` WAS re-armed — the invalidation this outcome still
    // performs, distinguishing it from a pure refusal that no re-read follows.
    await waitFor(() => {
      expect(fixture.hostStatusCalls()).toBeGreaterThan(
        statusCallsBeforeInstall,
      );
    });
  });

  it(`more than VERSION_LIST_PREVIEW (${VERSION_LIST_PREVIEW}) versions shows only the preview slice plus a toggle; clicking it reveals the rest and relabels to "Show recent"`, async () => {
    const versions = Array.from(
      { length: VERSION_LIST_PREVIEW + 2 },
      (_, index) => `2.${index}.0`,
    );
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.0.0",
      overrideHandlers: {
        "host.update.check": () =>
          Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: false,
            includePreReleasesSource: "stable-default" as const,
            manifest: multiVersionManifest(versions),
          }),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();
    await selectHostOverviewTab("updates");

    fireEvent.click(await waitForButton("Check now"));
    const picker = await screen.findByTestId("host-version-rows");
    expect(within(picker).getAllByRole("listitem")).toHaveLength(
      VERSION_LIST_PREVIEW,
    );

    const toggle = screen.getByTestId("host-version-rows-toggle");
    expect(toggle.textContent).toBe("Show all");

    fireEvent.click(toggle);

    await waitFor(() => {
      expect(
        within(screen.getByTestId("host-version-rows")).getAllByRole(
          "listitem",
        ),
      ).toHaveLength(versions.length);
    });
    expect(screen.getByTestId("host-version-rows-toggle").textContent).toBe(
      "Show recent",
    );
  });

  /**
   * The v1.1 tri-state, from the checkbox down to the wire.
   *
   * The state under test is the one a boolean could not express: a host whose
   * DEFAULT catalog already includes release candidates, where "unchecked" and
   * "never touched" have to reach the host as different requests or unticking
   * the box does nothing at all.
   */
  it("sends an explicit exclude when the box is unticked on a host whose default includes RCs", async () => {
    const requests: Array<boolean | undefined> = [];
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "2.0.0-rc.1",
      overrideHandlers: {
        "host.update.check": (req) => {
          requests.push(req.includePreReleases);
          // What an RC host's CLI answers: with no flag it DERIVES inclusion
          // from the install and says so; an explicit flag is obeyed verbatim.
          const derived = req.includePreReleases === undefined;
          const included = derived || req.includePreReleases === true;
          const source = derived
            ? ("installed-rc" as const)
            : sourceForExplicit(req.includePreReleases === true);
          return Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: included,
            includePreReleasesSource: source,
            manifest: multiVersionManifest(
              included ? ["2.0.0-rc.2", "1.7.0"] : ["1.7.0"],
            ),
          });
        },
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    await selectHostOverviewTab("updates");
    await waitFor(() => expect(requests).toEqual([undefined]));

    const checkbox = await screen.findByRole("checkbox", {
      name: "Include release candidates",
    });
    // TICKED before any interaction: the box reports what the catalog did, and
    // this catalog included RCs. Rendering it unticked beside visible RC rows
    // would be the control contradicting the list under it.
    await waitFor(() =>
      expect(checkbox.getAttribute("aria-checked")).toBe("true"),
    );
    await waitFor(() => {
      expect(
        within(screen.getByTestId("host-version-rows")).getByText(
          "v2.0.0-rc.2",
        ),
      ).toBeTruthy();
    });

    fireEvent.click(checkbox);

    // FALSE, not absent. Absent would re-ask the same question and get the
    // same RC rows back.
    await waitFor(() => expect(requests).toEqual([undefined, false]));
    await waitFor(() => {
      expect(
        within(screen.getByTestId("host-version-rows")).queryByText(
          "v2.0.0-rc.2",
        ),
      ).toBeNull();
    });
  });

  it("explains an RC-derived catalog, and says nothing when provenance is not installed-rc", async () => {
    async function renderWithSource(
      source: "installed-rc" | "stable-default",
      hostId: string,
    ): Promise<void> {
      const fixture = buildOverviewHostFixture({
        hostId,
        isLocalMachine: true,
        hostVersion: "2.0.0-rc.1",
        overrideHandlers: {
          "host.update.check": () =>
            Promise.resolve({
              outcome: "ok" as const,
              effectiveIncludePreReleases: source === "installed-rc",
              includePreReleasesSource: source,
              manifest: multiVersionManifest(["1.7.0"]),
            }),
        },
      });
      recordNegotiatedHostMethods(hostId, ALL_OVERVIEW_METHODS);
      hostBindingMock.current = bindingWith(fixture.client);
      scopeOverrides.current = scopeFrom(hostId, fixture);
      renderPanel();
      await selectHostOverviewTab("updates");
    }

    await renderWithSource("installed-rc", "host-a");
    const reason = await screen.findByTestId(
      "host-overview-include-pre-releases-reason",
    );
    // Provenance, phrased as a fact about the host. It must not imply a saved
    // preference, because there is none to turn off.
    expect(reason.textContent).toContain("2.0.0-rc.1");

    cleanup();

    // `stable-default` is also what the v1.0->v1.1 bridge reports for an old
    // host, which is exactly why the copy is gated on `installed-rc` alone:
    // that value is unreachable from a peer that derived nothing, so a
    // negotiated v1.0 response can never produce an explanation.
    await renderWithSource("stable-default", "host-b");
    expect(
      screen.queryByTestId("host-overview-include-pre-releases-reason"),
    ).toBeNull();
  });

  it("offers matching stable over a later same-line RC when latest still lags", async () => {
    // `latest` is stable-CHANNEL metadata. On a host running 2.0.0-rc.1 it can
    // still read 1.9.0 while 2.0.0 is published, so a summary keyed off
    // `latest` would offer a DOWNGRADE - or, once the strictly-newer gate
    // rejected it, claim the host was up to date with its own stable sitting
    // in the list. Matching stable also wins over the later RC, which is what
    // makes implicit following terminate.
    const manifest = multiVersionManifest(["2.0.0-rc.2", "2.0.0", "1.9.0"]);
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "2.0.0-rc.1",
      overrideHandlers: {
        "host.update.check": () =>
          Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: true,
            includePreReleasesSource: "installed-rc" as const,
            manifest: { ...manifest, latest: "1.9.0" },
          }),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();
    await selectHostOverviewTab("updates");

    await waitFor(() => {
      expect(screen.getByText("v2.0.0 is available.")).toBeTruthy();
    });
  });

  it("asks a newly scoped host with no override, discarding the previous host's filter", async () => {
    // The override is a decision about ONE machine, and this pins the
    // OBSERVABLE rule: whatever host Settings scopes to next is asked with no
    // override, so it gets its own derived default.
    //
    // Two mechanisms enforce that today and this test does not distinguish
    // them: the panel remounts under a host key, AND `useHostOverviewUpdates`
    // clears the override when `hostId` changes. The hook-level clear is the
    // backstop for the day the key changes — isolating it would need the
    // condition-poll coordinator harness the panel provides, so it is covered
    // here at the level a user would notice.
    const requestsByHost: Array<{
      readonly hostId: string;
      readonly includePreReleases: boolean | undefined;
    }> = [];
    function fixtureFor(hostId: string): OverviewHostFixture {
      const fixture = buildOverviewHostFixture({
        hostId,
        isLocalMachine: true,
        hostVersion: "2.0.0-rc.1",
        overrideHandlers: {
          "host.update.check": (req) => {
            requestsByHost.push({
              hostId,
              includePreReleases: req.includePreReleases,
            });
            return Promise.resolve({
              outcome: "ok" as const,
              effectiveIncludePreReleases: req.includePreReleases !== false,
              includePreReleasesSource:
                req.includePreReleases === undefined
                  ? ("installed-rc" as const)
                  : ("explicit-exclude" as const),
              manifest: multiVersionManifest(["1.7.0"]),
            });
          },
        },
      });
      recordNegotiatedHostMethods(hostId, ALL_OVERVIEW_METHODS);
      return fixture;
    }

    const hostA = fixtureFor("host-a");
    hostBindingMock.current = bindingWith(hostA.client);
    scopeOverrides.current = scopeFrom("host-a", hostA);
    const view = renderPanel();

    await selectHostOverviewTab("updates");
    await waitFor(() =>
      expect(requestsByHost).toEqual([
        { hostId: "host-a", includePreReleases: undefined },
      ]),
    );

    fireEvent.click(
      screen.getByRole("checkbox", { name: "Include release candidates" }),
    );
    await waitFor(() =>
      expect(requestsByHost).toContainEqual({
        hostId: "host-a",
        includePreReleases: false,
      }),
    );

    const hostB = fixtureFor("host-b");
    hostBindingMock.current = bindingWith(hostB.client);
    scopeOverrides.current = scopeFrom("host-b", hostB);
    view.rerender(panelElement(view.queryClient));

    // host-b is asked with NO override — host-a's exclusion did not follow it.
    await waitFor(() =>
      expect(
        requestsByHost.filter((entry) => entry.hostId === "host-b"),
      ).toEqual([{ hostId: "host-b", includePreReleases: undefined }]),
    );
  });

  it("offers the newest stable on another line to an RC whose own line never shipped one", async () => {
    // One hop: an RC takes any newer stable, so `2.1.0` is what Update now
    // installs, and the next launch is a stable host in stable-only mode.
    const manifest = multiVersionManifest(["2.1.0", "1.9.0"]);
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "2.0.0-rc.1",
      overrideHandlers: {
        "host.update.check": () =>
          Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: true,
            includePreReleasesSource: "installed-rc" as const,
            manifest,
          }),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();
    await selectHostOverviewTab("updates");

    await waitFor(() => {
      expect(screen.getByText("v2.1.0 is available.")).toBeTruthy();
    });
  });

  it("does not claim an RC is on the latest version while a newer RC on another line is listed", async () => {
    // With `installed-rc`, no newer stable anywhere and NOTHING later on the
    // installed line, `targetCandidates` is empty, so the summary would read
    // "This host is running the latest version." — directly above an enabled,
    // installable row for a newer release candidate on another line.
    //
    // Not moving automatically is deliberate (a follower consented to one
    // line's prereleases, not to prereleases in general). Saying it is
    // already latest is not.
    const manifest = multiVersionManifest(["2.1.0-rc.1", "1.9.0"]);
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "2.0.0-rc.1",
      overrideHandlers: {
        "host.update.check": () =>
          Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: true,
            includePreReleasesSource: "installed-rc" as const,
            manifest,
          }),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();
    await selectHostOverviewTab("updates");

    // The answer card is the positive proof it did not claim "latest": a
    // host that IS the latest draws no card at all, so a card here, of the
    // stranded kind, is the answer saying a newer version exists.
    const card = await screen.findByTestId("host-overview-answer-card");
    expect(card.getAttribute("data-answer")).toBe("stranded");
    const summary = await screen.findByText(
      /2\.1\.0-rc\.1 is a release candidate on another release line/,
    );
    // Names the newer version AND says it will not be taken automatically, so
    // the sentence and the enabled row below it agree.
    expect(summary.textContent).toContain("2.0.0-rc.1");
    expect(summary.textContent).toContain("won't update to it automatically");

    // The manual route stays open: the newer row is present and installable.
    const rows = within(await screen.findByTestId("host-version-rows"));
    const row = rowFor(rows.getAllByRole("listitem"), "2.1.0-rc.1");
    expect(
      within(row)
        .getByRole("button", { name: "Install 2.1.0-rc.1" })
        .hasAttribute("disabled"),
    ).toBe(false);
  });

  it("still says up to date when the abandoned line really is the newest build", async () => {
    // The other half: no same-line candidate AND nothing newer anywhere. The
    // original sentence is correct here and must survive.
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "2.0.0-rc.1",
      overrideHandlers: {
        "host.update.check": () =>
          Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: true,
            includePreReleasesSource: "installed-rc" as const,
            manifest: multiVersionManifest(["1.9.0"]),
          }),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();
    await selectHostOverviewTab("updates");

    // "Up to date" is a QUIET answer now: the card draws nothing. Settle on
    // the version list (the check has answered by the time it shows a row),
    // then the absence of a card is the answer.
    await screen.findByTestId("host-version-rows");
    expect(screen.queryByTestId("host-overview-answer-card")).toBeNull();
    expect(screen.queryByTestId("host-overview-updates")).toBeNull();
  });

  it("falls back to the HIGHEST later same-line RC when the line's stable is unusable", async () => {
    // Exercises the ordered candidate list end to end: matching stable first,
    // then later RCs newest-first. The stable is yanked, so the gate loop must
    // walk past it — and must land on rc.3 rather than rc.2, which is what the
    // ordering (and its now-lawful comparator) is for.
    const base = multiVersionManifest([
      "2.0.0",
      "2.0.0-rc.3",
      "2.0.0-rc.2",
      "1.9.0",
    ]);
    const manifest = {
      ...base,
      latest: "1.9.0",
      versions: base.versions.map((entry) =>
        entry.version === "2.0.0" ? { ...entry, yanked: true } : entry,
      ),
    };
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "2.0.0-rc.1",
      overrideHandlers: {
        "host.update.check": () =>
          Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: true,
            includePreReleasesSource: "installed-rc" as const,
            manifest,
          }),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();
    await selectHostOverviewTab("updates");

    await waitFor(() => {
      expect(screen.getByText("v2.0.0-rc.3 is available.")).toBeTruthy();
    });
  });

  it("does not tell a STABLE host it follows a release line when explicit include surfaces a newer RC", async () => {
    // The stranded-line sentence explains a mechanism — the host won't move to
    // another line's RC on its own — that applies only to a host whose
    // catalog was DERIVED from an installed release candidate. This host is
    // stable, on the newest
    // stable, and sees an RC row only because the user ticked the box. Gating
    // the copy on `upToDate` alone would have narrated that state with a
    // mechanism the host is not subject to.
    const base = multiVersionManifest(["2.0.0-rc.1", "1.9.0"]);
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.9.0",
      overrideHandlers: {
        "host.update.check": () =>
          Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: true,
            includePreReleasesSource: "explicit-include" as const,
            // `latest` is the STABLE the host is already on; the RC is newer
            // but is not what the stable channel points at.
            manifest: { ...base, latest: "1.9.0" },
          }),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();
    await selectHostOverviewTab("updates");

    // On the newest stable, so the answer is the quiet "latest": no card, and
    // the version list's installed row wears `latest` beside `installed`.
    const rows = within(await screen.findByTestId("host-version-rows"));
    const installed = rowFor(rows.getAllByRole("listitem"), "1.9.0");
    expect(installed.textContent).toContain("latest");
    expect(installed.textContent).toContain("installed");
    expect(screen.queryByTestId("host-overview-answer-card")).toBeNull();
    expect(
      screen.queryByText(/release candidate on another release line/),
    ).toBeNull();

    // The RC the user asked to see is still there and still installable — the
    // gate changes the sentence, never the manual route.
    const row = rowFor(rows.getAllByRole("listitem"), "2.0.0-rc.1");
    expect(
      within(row)
        .getByRole("button", { name: "Install 2.0.0-rc.1" })
        .hasAttribute("disabled"),
    ).toBe(false);
  });
});

describe("Overview updates — CLI floor remedy", () => {
  it("projects the latest refusal over an old stored CLI and replaces Update now with copy guidance", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.2.0",
      installation: managedInstallationWithCli(
        installRecord("1.2.0", null),
        "1.2.0",
        "manual",
        "/home/u/.local/bin/traycer",
      ),
      overrideHandlers: {
        "host.update.check": () =>
          Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: false,
            includePreReleasesSource: "stable-default" as const,
            manifest: floorManifest("1.3.0", false),
          }),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();
    await selectHostOverviewTab("updates");

    await screen.findByText(
      "First update Traycer's command-line tools on host-a. Open a terminal on that computer and run the copied command. When it finishes, come back here: this page rechecks while it is open, and Update now appears once the host accepts the update.",
    );
    // This lone unavailable asset keeps Update now hidden even if only the
    // cliFloor suppression is removed: the asset gate independently rejects
    // it. The lower-RC hook fixture below isolates that suppression by leaving
    // a lower same-line RC offerable. This mounted negative instead catches a
    // fabricated Update now that ignores both remedy and asset eligibility.
    expect(screen.queryByRole("button", { name: "Update now" })).toBeNull();
    expect(screen.getByRole("button", { name: "Copy command" })).toBeTruthy();
  });

  it("retains the remedy when the stored CLI is new, with the older-copy sentence", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.2.0",
      installation: managedInstallationWithCli(
        installRecord("1.2.0", null),
        "1.3.0",
        "manual",
        "/home/u/.local/bin/traycer",
      ),
      overrideHandlers: {
        "host.update.check": () =>
          Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: false,
            includePreReleasesSource: "stable-default" as const,
            manifest: floorManifest("1.3.0", false),
          }),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();
    await selectHostOverviewTab("updates");

    await screen.findByText(
      "Traycer's command-line tools on host-a were updated, but the host is still using an older copy. Run the command again: First update Traycer's command-line tools on host-a. Open a terminal on that computer and run the copied command. When it finishes, come back here: this page rechecks while it is open, and Update now appears once the host accepts the update.",
    );
    // Treating cliManifest.version as clearance while restoring updatableVersion
    // would expose Update now; the meaningful positive pin above is the
    // older-copy sentence itself, while the lower-RC hook case isolates
    // suppression.
    expect(screen.queryByRole("button", { name: "Update now" })).toBeNull();
  });

  it("lets activation debt win the sentence while retaining the floor remedy action", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.2.0",
      installation: managedInstallationWithCli(
        installRecord("1.2.1", null),
        "1.2.0",
        "manual",
        "/home/u/.local/bin/traycer",
      ),
      overrideHandlers: {
        "host.update.check": () =>
          Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: false,
            includePreReleasesSource: "stable-default" as const,
            manifest: floorManifest("1.3.0", false),
          }),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();
    await selectHostOverviewTab("updates");

    await screen.findByText("v1.2.1 is installed — restart host to finish.");
    // Removing the activation-debt arm from describeCheckState would let the
    // remedy sentence win; this negative precedence pin must turn RED under
    // that concrete ablation while the remedy action remains available. The
    // CLI-tools fix is not held to the in-flight rule at all — it shows
    // whenever `summary.remedy !== null`, debt or no debt — so Copy command
    // stays beside the debt sentence.
    expect(screen.getByRole("button", { name: "Copy command" })).toBeTruthy();
  });

  it("turns an unreadable CLI manifest into installation help", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.2.0",
      installation: managedInstallation(installRecord("1.2.0", null), null),
      overrideHandlers: {
        "host.update.check": () =>
          Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: false,
            includePreReleasesSource: "stable-default" as const,
            manifest: floorManifest("1.3.0", false),
          }),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();
    await selectHostOverviewTab("updates");

    await screen.findByText(
      "Traycer couldn't determine how its command-line tools were installed on host-a.",
    );
    expect(
      screen.getByRole("button", { name: "Show installation help" }),
    ).toBeTruthy();
  });

  it("does not offer a CLI repair for a malformed required version reason", async () => {
    const requiredCliVersion = "1.3.0; npm install -g @traycerai/cli@latest";
    const base = floorManifest("1.3.0", false);
    const baseEntry = base.versions[0];
    const malformedManifest: HostAvailableManifest = {
      ...base,
      versions: [
        {
          ...baseEntry,
          requiredCliVersion,
          platforms: {
            "darwin-arm64": {
              ...baseEntry.platforms["darwin-arm64"],
              unavailableReason: `host registry: version '1.3.0' declares requiredCliVersion ${JSON.stringify(requiredCliVersion)}, which is not a version this CLI can compare against. The manifest is wrong; do not work around it by installing a different version.`,
            },
          },
        },
      ],
    };
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.2.0",
      installation: managedInstallationWithCli(
        installRecord("1.2.0", null),
        "1.2.0",
        "manual",
        "/home/u/.local/bin/traycer",
      ),
      overrideHandlers: {
        "host.update.check": () => ({
          outcome: "ok" as const,
          effectiveIncludePreReleases: false,
          includePreReleasesSource: "stable-default" as const,
          manifest: malformedManifest,
        }),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    const rendered = renderUpdatesHook({
      client: fixture.client,
      hostId: "host-a",
      runningVersion: "1.2.0",
      stagedVersion: null,
      storeFormats: null,
    });
    await waitFor(() =>
      expect(rendered.result.current.picker.awaitingFirstCheck).toBe(false),
    );
    // Broadening readCliFloor to every unavailable asset would misclassify
    // this malformed reason as a repairable floor; these null hook fields must
    // turn RED under that GUI predicate ablation.
    expect(rendered.result.current.cliFloor).toBeNull();
    expect(rendered.result.current.summary.remedy).toBeNull();
    rendered.unmount();

    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();
    await selectHostOverviewTab("updates");
    await screen.findByText(
      "v1.3.0 is available, but host-a can't install it.",
    );
    expect(screen.queryByRole("button", { name: "Copy command" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Show installation help" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Update now" })).toBeNull();
  });

  it("does not classify a withdrawn platform build with a retained SHA as a floor", async () => {
    const withdrawn = floorManifest("1.3.0", false);
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.2.0",
      installation: managedInstallationWithCli(
        installRecord("1.2.0", null),
        "1.2.0",
        "manual",
        "/home/u/.local/bin/traycer",
      ),
      overrideHandlers: {
        "host.update.check": () =>
          Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: false,
            includePreReleasesSource: "stable-default" as const,
            manifest: {
              ...withdrawn,
              versions: withdrawn.versions.map((entry) => ({
                ...entry,
                platforms: {
                  "darwin-arm64": {
                    ...entry.platforms["darwin-arm64"],
                    unavailableReason: "platform build withdrawn",
                    sha256: "b".repeat(64),
                  },
                },
              })),
            },
          }),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();
    await selectHostOverviewTab("updates");

    await screen.findByText(
      "v1.3.0 is available, but host-a can't install it.",
    );
    // Removing the authored floor-reason predicate would offer remedy copy for
    // this withdrawn-with-hash counterexample; this negative pin must turn RED
    // under that concrete structural-ablation.
    expect(screen.queryByRole("button", { name: "Copy command" })).toBeNull();

    cleanup();
    const yankedFloored = floorManifest("1.3.0", false);
    const yankedLatestManifest = {
      ...yankedFloored,
      versions: yankedFloored.versions.map((entry) => ({
        ...entry,
        yanked: true,
      })),
    };
    const yankedLatestFixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.2.0",
      installation: managedInstallationWithCli(
        installRecord("1.2.0", null),
        "1.2.0",
        "manual",
        "/home/u/.local/bin/traycer",
      ),
      overrideHandlers: {
        "host.update.check": () =>
          Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: false,
            includePreReleasesSource: "stable-default" as const,
            manifest: yankedLatestManifest,
          }),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(yankedLatestFixture.client);
    scopeOverrides.current = scopeFrom("host-a", yankedLatestFixture);
    renderPanel();
    await selectHostOverviewTab("updates");

    await screen.findByText(
      "v1.3.0 is available, but host-a can't install it.",
    );
    // Removing !entry.yanked from the summary target would expose the floor
    // remedy for this release; these negative no-repair pins must turn RED.
    expect(screen.queryByRole("button", { name: "Copy command" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Show installation help" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Update now" })).toBeNull();
  });

  it("rechecks a repaired manifest and reveals Force update… again without a click, in flight throughout", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let checks = 0;
    const installCalls: Array<{ version: string; force: boolean }> = [];
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      busy: true,
      busySessionCount: 1,
      hostVersion: "1.2.0",
      installation: managedInstallationWithCliAndStage(
        installRecord("1.2.0", null),
        stagedRecord("1.3.0"),
      ),
      overrideHandlers: {
        "host.update.check": () => {
          checks += 1;
          if (checks >= 4) {
            return Promise.resolve({ outcome: "cli-failed" as const });
          }
          return Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: false,
            includePreReleasesSource: "stable-default" as const,
            manifest: floorManifest("1.3.0", checks === 1 || checks === 3),
          });
        },
        "host.update.install": (request) => {
          installCalls.push({ version: request.version, force: request.force });
          return { outcome: "accepted" as const, attemptId: null };
        },
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    const { queryClient } = renderPanel();
    await selectHostOverviewTab("updates");

    // checks=1 (mount): the asset is AVAILABLE (`floorManifest`'s second
    // argument), so the staged version carries no floor and Force update is
    // offerable (`stagedEntryOfferable`).
    await screen.findByTestId("host-overview-operation-force-update");
    fireEvent.click(screen.getByTestId("host-overview-operation-force-update"));
    await screen.findByTestId("host-busy-force-defer-dialog");
    // The confirmation re-asks before dispatch so this rendered panel records
    // a real refusal against the exact staged version, rather than a synthetic
    // hook state. checks=2: the asset is now unavailable - the staged version
    // is floor-blocked, so the CLI-tools fix appears (it is not held to the
    // in-flight rule) and Force update withdraws.
    await act(async () => {
      await queryClient.invalidateQueries();
    });
    await waitFor(() => expect(checks).toBeGreaterThan(1));
    fireEvent.click(screen.getByTestId("host-busy-force"));
    await waitFor(() => {
      expect(installCalls).toEqual([]);
      // The answer sentence is the catalog's remedy sentence again (the
      // failure-first arm is gone — `describeCheckState` never returns a
      // refusal as the answer); the refusal itself is the separate line
      // below it. The remedy being on screen is what keeps the answer
      // sentence present at all while the park is in flight.
      expect(screen.getByTestId("host-overview-updates").textContent).toContain(
        "First update Traycer's command-line tools on host-a.",
      );
      expect(
        screen.getByTestId("host-overview-update-attempt-failed").textContent,
      ).toContain("v1.3.0 needs Traycer CLI 1.3.0 or newer on host-a.");
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    // checks=3: the recheck (armed only while the floor is on screen) finds
    // the asset available again. The floored fix leaves, the staged Force
    // update… becomes offerable once more, and the failed line clears — the
    // park is still in flight throughout (busy stays true), so neither
    // Update now nor a bare answer sentence with no fix ever appears.
    await screen.findByTestId("host-overview-operation-force-update");
    const checksAfterRecovery = checks;
    // Removing the Overview's floor recheck (`useHostOverviewUpdates`), or
    // raising `CLI_FLOOR_RECHECK_MS` above 30s, would leave this refusal
    // visible and fail the assertion above.
    expect(checksAfterRecovery).toBeGreaterThan(1);
    expect(screen.queryByRole("button", { name: "Update now" })).toBeNull();
    // Removing describeUpdateFailure's live-descriptor condition and returning
    // stored refusal text whenever refusal exists would keep both stale
    // surfaces visible after repair; these negative recovery pins must RED.
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Copy command" })).toBeNull();
      expect(
        screen.queryByTestId("host-overview-update-attempt-failed"),
      ).toBeNull();
    });
    // With no floor and no remedy on screen, the recheck lane has nothing to
    // watch for: `floorRecheckArmed` reads `false` and the interval clears.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(31_000);
    });
    // The available answer ends the condition-poll episode; retaining the
    // lane after repair would keep shelling the host on every further tick.
    expect(checks).toBe(checksAfterRecovery);
    const checksBeforeFailure = checks;
    await act(async () => {
      await queryClient.invalidateQueries();
    });
    await waitFor(() => expect(checks).toBeGreaterThan(checksBeforeFailure));
    // checks=4: the check itself now fails (`cli-failed`), so there is no
    // manifest to derive a remedy or an offer from — no floor, no fix, and
    // (still in flight, no debt) no answer sentence at all. Only the
    // failed line is assertable here; deleting only the guarded
    // checkRefutesForceRefusal/setForceRefusal(null) retirement block would
    // keep every earlier repair assertion green but revive the old floor
    // text on this later failed check, so this negative current-failure pin
    // must turn RED under that concrete ablation.
    await waitFor(() => {
      const notice = screen.getByTestId("host-overview-update-attempt-failed");
      expect(notice.textContent).toBe(
        "host-a's Traycer CLI couldn't complete the request.",
      );
      expect(notice.textContent).not.toContain("needs Traycer CLI");
    });
    expect(screen.queryByTestId("host-overview-updates")).toBeNull();
    expect(installCalls).toEqual([]);
  });

  it("rechecks only while a remedy is on screen: a floored row on ANOTHER release line under installed-rc earns no recheck, a floored later RC on the installed line does", async () => {
    // The recheck is keyed on the rendered remedy (`useHostOverviewUpdates`),
    // not on the response: the response carries no installed version, so a
    // classifier over it alone - the table lane this replaced - re-asked the
    // host every 30 s on ANY floored row of an `installed-rc` catalog, a
    // release on another line included, with no remedy on screen to end it.
    // Falsification: key the effect on "any floored row in the manifest" (or
    // restore the table lane) and the first half goes RED - the 1.4.0-rc.1
    // floor keeps re-asking a host that shows no remedy.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let checks = 0;
    let sameLineFloored = false;
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.3.0-rc.1",
      installation: managedInstallationWithCli(
        installRecord("1.3.0-rc.1", null),
        "1.2.0",
        "manual",
        "/home/u/.local/bin/traycer",
      ),
      overrideHandlers: {
        "host.update.check": () => {
          checks += 1;
          const base = multiVersionManifest(["1.2.0", "1.3.0-rc.1"]);
          const flooredOtherLine = floorManifest("1.4.0-rc.1", false)
            .versions[0];
          const flooredSameLine = floorManifest("1.3.0-rc.2", false)
            .versions[0];
          return Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: true,
            includePreReleasesSource: "installed-rc" as const,
            manifest: {
              ...base,
              versions: [
                flooredOtherLine,
                ...(sameLineFloored ? [flooredSameLine] : []),
                ...base.versions,
              ],
            },
          });
        },
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();
    await selectHostOverviewTab("updates");

    // The catalog answered. The installed line (1.3.0) has no matching stable
    // and no later RC, so the summary walk names nothing and no remedy
    // renders - the 1.4.0-rc.1 floor is another line's business.
    await waitFor(() => expect(checks).toBe(1));
    await waitForButton("Check now");
    expect(screen.queryByRole("button", { name: "Copy command" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Show installation help" }),
    ).toBeNull();
    // Two full recheck periods pass and the host is not asked again.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(31_000);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(31_000);
    });
    expect(checks).toBe(1);

    // Positive control, same host, same catalog plus a floored later RC on
    // the INSTALLED line: the remedy renders and the recheck runs.
    sameLineFloored = true;
    fireEvent.click(await waitForButton("Check now"));
    await waitFor(() => expect(checks).toBe(2));
    await screen.findByRole("button", { name: "Copy command" });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    await waitFor(() => expect(checks).toBe(3));

    vi.useRealTimers();
  });

  it("a retired region ends the recheck: an externally-managed discovery under a floored catalog stops re-asking the host", async () => {
    // "On screen" is literal. `installDiscovered: "externally-managed"` is
    // latched for the life of the mount (only `cli-unavailable` is ever
    // refuted) and replaces the whole region with a notice, while the check
    // query stays ENABLED - so a floor read before the retirement would keep
    // re-asking a host with nothing on screen to end it, the very defect the
    // table lane had. Falsification: drop `degrade === null` from
    // `recheckFloor` and the count below climbs across the two periods.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let checks = 0;
    const floored = floorManifest("1.3.0", false);
    const installable = multiVersionManifest(["1.2.5"]).versions[0];
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.2.0",
      installation: managedInstallationWithCli(
        installRecord("1.2.0", null),
        "1.2.0",
        "manual",
        "/home/u/.local/bin/traycer",
      ),
      overrideHandlers: {
        "host.update.check": () => {
          checks += 1;
          return Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: false,
            includePreReleasesSource: "stable-default" as const,
            manifest: {
              ...floored,
              versions: [...floored.versions, installable],
            },
          });
        },
        "host.update.install": () =>
          Promise.resolve({ outcome: "externally-managed" as const }),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();
    await selectHostOverviewTab("updates");

    // The floored latest renders the remedy: the recheck is armed.
    await screen.findByRole("button", { name: "Copy command" });
    await waitFor(() => expect(checks).toBe(1));

    // An install of the lower installable row discovers the host is
    // externally managed; the region retires behind its notice.
    fireEvent.click(await waitForButton("Install 1.2.5"));
    await screen.findByTestId("host-overview-updates-degraded");
    expect(screen.queryByRole("button", { name: "Copy command" })).toBeNull();

    // Nothing on screen to repair, so nothing is re-asked.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(31_000);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(31_000);
    });
    expect(checks).toBe(1);

    vi.useRealTimers();
  });

  it("settles Force refusal synchronously exactly once for floored, absent, and incomplete-floor entries", async () => {
    const scenarios = [
      {
        manifest: floorManifest("1.3.0", false),
        version: "1.3.0",
        expected: "v1.3.0 needs Traycer CLI 1.3.0 or newer on host-a.",
      },
      {
        manifest: floorManifest("1.2.0", true),
        version: "1.3.0",
        expected:
          "Traycer couldn't verify that v1.3.0 can be installed on host-a.",
      },
      {
        manifest: floorManifestWithoutRequiredVersion("1.3.0"),
        version: "1.3.0",
        expected:
          "Traycer couldn't verify that v1.3.0 can be installed on host-a.",
      },
    ] as const;

    for (const scenario of scenarios) {
      const installCalls: Array<{ version: string; force: boolean }> = [];
      const fixture = buildOverviewHostFixture({
        hostId: "host-a",
        isLocalMachine: false,
        hostVersion: "1.2.0",
        overrideHandlers: {
          "host.update.check": () => ({
            outcome: "ok" as const,
            effectiveIncludePreReleases: false,
            includePreReleasesSource: "stable-default" as const,
            manifest: scenario.manifest,
          }),
          "host.update.install": (request) => {
            installCalls.push({
              version: request.version,
              force: request.force,
            });
            return { outcome: "accepted" as const, attemptId: null };
          },
        },
      });
      recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
      const rendered = renderUpdatesHook({
        client: fixture.client,
        hostId: "host-a",
        runningVersion: "1.2.0",
        stagedVersion: scenario.version,
        storeFormats: null,
      });
      await waitFor(() =>
        expect(rendered.result.current.picker.awaitingFirstCheck).toBe(false),
      );

      let returned = false;
      const onSettled = vi.fn(() => {
        expect(returned).toBe(false);
      });
      // Moving onSettled to a microtask or removing it would make this spy
      // observe after installForce returns; this is the synchronous settlement
      // pin. Bypassing describeForceUpdateRefusal would reach installForce's
      // mutation and redden the no-mutation/failure assertions below.
      act(() => {
        rendered.result.current.installForce(
          scenario.version,
          false,
          onSettled,
        );
        returned = true;
      });
      expect(onSettled).toHaveBeenCalledTimes(1);
      expect(installCalls).toEqual([]);
      expect(rendered.result.current.summary.failureDescription).toContain(
        scenario.expected,
      );
      // Missing required field/reason version must take the unknown branch,
      // never interpolate a fabricated null or undefined requirement. Removing
      // floor.requiredCliVersion's null guard would instead produce a rejected
      // `null` requirement; this negative text pin must turn RED under that
      // concrete ablation.
      expect(rendered.result.current.summary.failureDescription).not.toContain(
        "null",
      );
      expect(rendered.result.current.summary.failureDescription).not.toContain(
        "undefined",
      );
      rendered.unmount();
    }
  });

  it("suppresses Update now when the best stable target is floored even though a lower same-line RC is offerable", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: false,
      hostVersion: "1.3.0-rc.1",
      overrideHandlers: {
        "host.update.check": () => ({
          outcome: "ok" as const,
          effectiveIncludePreReleases: true,
          includePreReleasesSource: "installed-rc" as const,
          manifest: lowerRcFallbackManifest(),
        }),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    const rendered = renderUpdatesHook({
      client: fixture.client,
      hostId: "host-a",
      runningVersion: "1.3.0-rc.1",
      stagedVersion: null,
      storeFormats: null,
    });
    await waitFor(() =>
      expect(rendered.result.current.cliFloor).not.toBeNull(),
    );
    // Dropping `candidate.cliFloor !== null` in offerableLatestVersion would
    // advertise this selected floored stable as Update now; this non-vacuous
    // hook pin must RED at the actual candidate gate.
    expect(rendered.result.current.summary.updatableVersion).toBeNull();
    expect(rendered.result.current.summary.remedy).not.toBeNull();
    expect(rendered.result.current.cliFloor?.requiredCliVersion).toBe("1.3.0");
    rendered.unmount();

    const yankedManifestBase = lowerRcFallbackManifest();
    const yankedStable = { ...yankedManifestBase.versions[0], yanked: true };
    const yankedManifest = {
      ...yankedManifestBase,
      versions: [yankedStable, yankedManifestBase.versions[1]],
    };
    const installCalls: Array<{ version: string; force: boolean }> = [];
    const yankedFixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: false,
      hostVersion: "1.3.0-rc.1",
      overrideHandlers: {
        "host.update.check": () => ({
          outcome: "ok" as const,
          effectiveIncludePreReleases: true,
          includePreReleasesSource: "installed-rc" as const,
          manifest: yankedManifest,
        }),
        "host.update.install": (request) => {
          installCalls.push({ version: request.version, force: request.force });
          return { outcome: "accepted" as const, attemptId: null };
        },
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    const yankedRendered = renderUpdatesHook({
      client: yankedFixture.client,
      hostId: "host-a",
      runningVersion: "1.3.0-rc.1",
      stagedVersion: "1.3.0",
      storeFormats: null,
    });

    await waitFor(() =>
      expect(yankedRendered.result.current.summary.updatableVersion).toBe(
        "1.3.0-rc.2",
      ),
    );
    // Removing `entry.yanked` from selectSummaryCandidate would misclassify
    // this yanked stable floor and hide the available RC fallback; this
    // negative summary pin must turn RED under that source-predicate ablation.
    expect(yankedRendered.result.current.cliFloor).toBeNull();
    expect(yankedRendered.result.current.summary.remedy).toBeNull();
    // `describeForceUpdateRefusal` checks `entry.yanked` BEFORE it ever reads
    // a CLI floor - a withdrawn release has no floor to remedy (no CLI
    // version installs a yanked release), so the withdrawal text wins over
    // the "needs Traycer CLI X" text this same staged version would
    // otherwise carry. `stagedFloor` no longer exists as a separate field;
    // `stagedEntryOfferable` is the one predicate both the offer and the
    // dispatch read, and it is false here.
    expect(yankedRendered.result.current.stagedEntryOfferable).toBe(false);

    let returned = false;
    const onSettled = vi.fn(() => {
      expect(returned).toBe(false);
    });
    // This pins the WITHDRAWAL gate of `describeForceUpdateRefusal`, which
    // is consulted before any floor: `readCliFloor` is never reached for a
    // yanked entry, so no change to it can authorize this release. Dropping
    // the `entry.yanked` refusal is what reddens the no-mutation pin.
    act(() => {
      yankedRendered.result.current.installForce("1.3.0", false, onSettled);
      returned = true;
    });
    expect(onSettled).toHaveBeenCalledTimes(1);
    expect(installCalls).toEqual([]);
    // The withdrawal text, not the floor text: yanked is checked first.
    expect(yankedRendered.result.current.summary.failureDescription).toContain(
      "v1.3.0 has been withdrawn and can't be installed on host-a.",
    );
    yankedRendered.unmount();
  });

  it("keeps an installable stable target ahead of a later floor-refused RC", async () => {
    const stable = multiVersionManifest(["1.3.0"]).versions[0];
    const rcBase = multiVersionManifest(["1.3.0-rc.2"]).versions[0];
    const rc = {
      ...rcBase,
      requiredCliVersion: "1.4.0",
      platforms: {
        "darwin-arm64": {
          ...rcBase.platforms["darwin-arm64"],
          available: false,
          unavailableReason:
            "Needs Traycer CLI 1.4.0 or newer (this host's CLI is 1.2.0).",
        },
      },
    };
    const manifest: HostAvailableManifest = {
      ...multiVersionManifest(["1.3.0", "1.3.0-rc.2"]),
      latest: "1.3.0",
      versions: [stable, rc],
    };
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: false,
      hostVersion: "1.3.0-rc.1",
      overrideHandlers: {
        "host.update.check": () => ({
          outcome: "ok" as const,
          effectiveIncludePreReleases: true,
          includePreReleasesSource: "installed-rc" as const,
          manifest,
        }),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    const rendered = renderUpdatesHook({
      client: fixture.client,
      hostId: "host-a",
      runningVersion: "1.3.0-rc.1",
      stagedVersion: null,
      storeFormats: null,
    });

    await waitFor(() =>
      expect(rendered.result.current.summary.updatableVersion).toBe("1.3.0"),
    );
    // Bypassing selectSummaryCandidate's installable-candidate return would
    // let the later floored RC hide this usable stable target; these exact
    // stable-selection pins must turn RED under that candidate-walk ablation.
    expect(rendered.result.current.cliFloor).toBeNull();
    expect(rendered.result.current.summary.remedy).toBeNull();
    rendered.unmount();
  });

  it.each(SELECTED_RC_CASES)(
    "selects the RC floor after $name",
    async (testCase) => {
      const manifest = selectedRcManifest(testCase);
      const fixture = buildOverviewHostFixture({
        hostId: "host-a",
        isLocalMachine: false,
        hostVersion: "1.3.0-rc.1",
        overrideHandlers: {
          "host.update.check": () => ({
            outcome: "ok" as const,
            effectiveIncludePreReleases: true,
            includePreReleasesSource: "installed-rc" as const,
            manifest,
          }),
        },
      });
      recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
      const rendered = renderUpdatesHook({
        client: fixture.client,
        hostId: "host-a",
        runningVersion: "1.3.0-rc.1",
        stagedVersion: null,
        storeFormats: null,
      });

      await waitFor(() =>
        expect(rendered.result.current.cliFloor?.requiredCliVersion).toBe(
          "1.3.0-rc.4",
        ),
      );
      // Restricting floor acceptance to targetCandidates[0] would miss the
      // RC after this unusable preferred stable; both explicit variants must
      // turn RED under that candidate-walk ablation.
      expect(rendered.result.current.summary.updatableVersion).toBeNull();
      expect(rendered.result.current.summary.remedy).not.toBeNull();
      rendered.unmount();
    },
  );

  it("shows the selected RC floor in the mounted npm remedy command", async () => {
    const manifest = selectedRcManifest(SELECTED_RC_CASES[0]);
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.3.0-rc.1",
      installation: managedInstallationWithCli(
        installRecord("1.3.0-rc.1", null),
        "1.2.0",
        "npm",
        "/home/u/.local/bin/traycer",
      ),
      overrideHandlers: {
        "host.update.check": () => ({
          outcome: "ok" as const,
          effectiveIncludePreReleases: true,
          includePreReleasesSource: "installed-rc" as const,
          manifest,
        }),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();
    await selectHostOverviewTab("updates");

    const sentence =
      "On host-a, run this command to prepare the host update: npm install -g @traycerai/cli@1.3.0-rc.4. This page rechecks while it is open, and Update now appears once the host accepts the update.";
    await screen.findByText(sentence);
    // Skipping floor acceptance after the unusable preferred stable would
    // remove this selected RC remedy; with no installable fallback, it would
    // not expose Update now. This visible npm-floor pin must turn RED.
    expect(screen.getByRole("button", { name: "Copy command" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Update now" })).toBeNull();
  });
});

// A FIRST `host.update.check` that settles with no catalog and a
// failure (`cli-failed` / `invalid-output`) is a SETTLED answer, not a still-
// pending one. `describeCheckState` used to fall through this exact input
// shape (`manifest: null`, `checking: false`, `unreachable: false`, failure
// set) to its "no answer yet" arm, so the card showed "Checking for
// updates…" and the "Checking…" tag forever, beside a failure line, with
// nothing running. The settled cases below anchor on the query cache
// reaching `status: "success"` for `host.update.check` (never on absent
// text, which a still-loading frame would also satisfy), then read the
// card, which says the check failed on its line and carries the failure's
// reason in the footer. The control is a check that never settles, to pin the genuine first-load arm this fix must
// leave alone: a QUIET answer, so no card, with Check now spinning instead.
describe("Overview updates — a settled first check with no catalog (T2 fixup 1)", () => {
  async function waitForCheckSettled(
    queryClient: QueryClient,
    hostId: string,
  ): Promise<void> {
    await waitFor(() => {
      const queries = queryClient.getQueryCache().findAll({
        queryKey: hostQueryKeys.methodScope(hostId, "host.update.check"),
      });
      expect(queries.some((query) => query.state.status === "success")).toBe(
        true,
      );
    });
    await act(async () => {});
  }

  it("a first check answering invalid-output settles as check-failed, not Checking…", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.2.0",
      overrideHandlers: {
        "host.update.check": () =>
          Promise.resolve({ outcome: "invalid-output" as const }),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    const { queryClient } = renderPanel();
    await selectHostOverviewTab("updates");

    await waitForCheckSettled(queryClient, "host-a");

    const card = await screen.findByTestId("host-overview-answer-card");
    expect(card.getAttribute("data-answer")).toBe("check-failed");
    expect(card.textContent).toContain("Update check failed");
    expect(card.textContent).not.toMatch(/Checking/);
    // The card's line is the check's own sentence; the failure's reason is
    // the red footer INSIDE that same card, said once.
    expect(screen.getByTestId("host-overview-updates").textContent).toBe(
      "Couldn't check for updates on host-a.",
    );
    const footer = within(card).getByTestId(
      "host-overview-update-attempt-failed",
    );
    expect(footer.textContent).toBe(
      "host-a's Traycer CLI answered in a format this app doesn't understand. It's probably a different version than this app expects.",
    );
    expect(
      screen.getAllByTestId("host-overview-update-attempt-failed"),
    ).toHaveLength(1);
    const checkNow = screen.getByTestId("host-overview-update-check");
    expect(checkNow.hasAttribute("disabled")).toBe(false);
  });

  it("a first check answering cli-failed settles as check-failed, not Checking…", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.2.0",
      overrideHandlers: {
        "host.update.check": () =>
          Promise.resolve({ outcome: "cli-failed" as const }),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    const { queryClient } = renderPanel();
    await selectHostOverviewTab("updates");

    await waitForCheckSettled(queryClient, "host-a");

    const card = await screen.findByTestId("host-overview-answer-card");
    expect(card.getAttribute("data-answer")).toBe("check-failed");
    expect(card.textContent).toContain("Update check failed");
    expect(card.textContent).not.toMatch(/Checking/);
    expect(screen.getByTestId("host-overview-updates").textContent).toBe(
      "Couldn't check for updates on host-a.",
    );
    const footer = within(card).getByTestId(
      "host-overview-update-attempt-failed",
    );
    expect(footer.textContent).toBe(
      "host-a's Traycer CLI couldn't complete the request.",
    );
    expect(
      screen.getAllByTestId("host-overview-update-attempt-failed"),
    ).toHaveLength(1);
    const checkNow = screen.getByTestId("host-overview-update-check");
    expect(checkNow.hasAttribute("disabled")).toBe(false);
  });

  it("control: a genuine first load with no failure draws no card, and Check now is what shows it is checking", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.2.0",
      overrideHandlers: {
        // Never settles — the panel is asserted on before any answer arrives,
        // pinning the genuine "first load, nothing wrong yet" arm untouched
        // by this fix.
        "host.update.check": () => new Promise(() => undefined),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();
    await selectHostOverviewTab("updates");

    // "Checking" is a QUIET answer: the card draws nothing, and the one sign
    // of the check running is Check now, disabled, on the version list's
    // heading, over the list's own "asking this host" loading shape.
    await screen.findByText("Asking this host which versions it can install…");
    expect(
      screen.getByTestId("host-overview-update-check").hasAttribute("disabled"),
    ).toBe(true);
    expect(screen.queryByTestId("host-overview-answer-card")).toBeNull();
    expect(
      screen.queryByTestId("host-overview-update-attempt-failed"),
    ).toBeNull();
  });
});

describe("Overview updates — policy verdict dispatch gate", () => {
  it("settles Force without dispatch and withholds both bound writes when the route is not writable", async () => {
    const installCalls: unknown[] = [];
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: false,
      hostVersion: "1.3.1",
      overrideHandlers: {
        "host.update.check": () => ({
          outcome: "ok" as const,
          effectiveIncludePreReleases: false,
          includePreReleasesSource: "stable-default" as const,
          manifest: multiVersionManifest(["1.2.0"]),
        }),
        "host.update.install": (request) => {
          installCalls.push(request);
          return { outcome: "accepted" as const, attemptId: null };
        },
        "host.update.activate": () => ({
          outcome: "accepted" as const,
          attemptId: "a1",
        }),
        "host.update.continue": () => ({
          outcome: "accepted" as const,
          attemptId: "a1",
        }),
      },
    });
    recordOverviewHostMethods(
      "host-a",
      [...ALL_OVERVIEW_METHODS, "host.update.activate", "host.update.continue"],
      3,
      4,
    );
    const rendered = renderUpdatesHookWithWritable({
      client: fixture.client,
      hostId: "host-a",
      runningVersion: "1.3.1",
      stagedVersion: "1.2.0",
      storeFormats: null,
      writable: false,
    });
    await waitFor(() =>
      expect(rendered.result.current.picker.awaitingFirstCheck).toBe(false),
    );

    const onSettled = vi.fn();
    act(() => {
      rendered.result.current.installForce("1.2.0", false, onSettled);
    });

    expect(onSettled).toHaveBeenCalledTimes(1);
    expect(installCalls).toEqual([]);
    expect(rendered.result.current.activate).toBeNull();
    expect(rendered.result.current.continueAttempt).toBeNull();
    rendered.unmount();
  });
});

// `stagedEntryOfferable` (host-overview-updates-state.ts): the ONE predicate
// that gates both whether the panel OFFERS Force for a staged-wait version
// and whether `installForce` actually DISPATCHES it - both read
// `describeForceUpdateRefusal` for the staged version. A withdrawn or
// asset-unavailable stage is never offered; the CLI would purge the parked
// stage and then refuse the version anyway, so offering it could only ever
// destroy the stage for nothing.
describe("Overview updates — stagedEntryOfferable", () => {
  it("a staged downgrade below the store floor stays offerable behind its Install-anyway confirmation, and installForce carries that consent with force", async () => {
    // A downgrade authorized with Install anyway that then parked on a busy
    // host used to lose its way forward: the stage's Force update was
    // withheld for any restriction, and the picker is disabled while the
    // host is busy, so the one dispatch the host supports for this state -
    // `{force: true, acceptStoreFormatLoss: true}` - could not be sent from
    // this page until every session drained.
    const installRequests: Array<{
      readonly version: string;
      readonly force: boolean;
      readonly acceptStoreFormatLoss: boolean;
    }> = [];
    const manifestBase = multiVersionManifest(["1.2.0"]);
    const manifest: HostAvailableManifest = {
      ...manifestBase,
      versions: manifestBase.versions.map((entry) => ({
        ...entry,
        storeFormats: { chatDb: 8 },
      })),
    };
    const storeFormats: HostStatusStoreFormats = {
      chatDb: {
        current: 9,
        onDiskMax: 9,
        epicCount: 1,
        survey: "complete",
      },
    };
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: false,
      hostVersion: "1.3.1",
      storeFormats,
      overrideHandlers: {
        "host.update.check": () => ({
          outcome: "ok" as const,
          effectiveIncludePreReleases: false,
          includePreReleasesSource: "stable-default" as const,
          manifest,
        }),
        "host.update.install": (request) => {
          installRequests.push(request);
          return { outcome: "accepted" as const, attemptId: null };
        },
      },
    });
    recordOverviewHostMethods("host-a", ALL_OVERVIEW_METHODS, 3, 4);
    const rendered = renderUpdatesHook({
      client: fixture.client,
      hostId: "host-a",
      runningVersion: "1.3.1",
      stagedVersion: "1.2.0",
      storeFormats,
    });
    await waitFor(() =>
      expect(rendered.result.current.picker.awaitingFirstCheck).toBe(false),
    );

    // The row and the stage read the same restriction: blocked, with the
    // confirmation the row would show behind Install anyway.
    const rowConfirmation =
      rendered.result.current.picker.rows[0]?.storeFormatConfirmation ?? null;
    expect(rowConfirmation).not.toBeNull();
    expect(rendered.result.current.stagedEntryOfferable).toBe(true);
    expect(rendered.result.current.stagedStoreFormatConfirmation).toBe(
      rowConfirmation,
    );

    const onSettled = vi.fn();
    act(() => {
      rendered.result.current.installForce("1.2.0", true, onSettled);
    });
    await waitFor(() => expect(onSettled).toHaveBeenCalledTimes(1));
    expect(installRequests).toEqual([
      { version: "1.2.0", force: true, acceptStoreFormatLoss: true },
    ]);
    rendered.unmount();
  });

  it("a staged downgrade is withheld while the first survey is pending - the restriction carries no confirmation to consent to", async () => {
    const manifestBase = multiVersionManifest(["1.2.0"]);
    const manifest: HostAvailableManifest = {
      ...manifestBase,
      versions: manifestBase.versions.map((entry) => ({
        ...entry,
        storeFormats: { chatDb: 8 },
      })),
    };
    const storeFormats: HostStatusStoreFormats = {
      chatDb: {
        current: 9,
        onDiskMax: null,
        epicCount: 0,
        survey: "pending",
      },
    };
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: false,
      hostVersion: "1.3.1",
      storeFormats,
      overrideHandlers: {
        "host.update.check": () => ({
          outcome: "ok" as const,
          effectiveIncludePreReleases: false,
          includePreReleasesSource: "stable-default" as const,
          manifest,
        }),
      },
    });
    recordOverviewHostMethods("host-a", ALL_OVERVIEW_METHODS, 3, 4);
    const rendered = renderUpdatesHook({
      client: fixture.client,
      hostId: "host-a",
      runningVersion: "1.3.1",
      stagedVersion: "1.2.0",
      storeFormats,
    });
    await waitFor(() =>
      expect(rendered.result.current.picker.awaitingFirstCheck).toBe(false),
    );

    expect(rendered.result.current.stagedEntryOfferable).toBe(false);
    expect(rendered.result.current.stagedStoreFormatConfirmation).toBeNull();
    rendered.unmount();
  });

  it("a yanked staged entry is not offerable, and installForce refuses with the withdrawal text without dispatching", async () => {
    const base = multiVersionManifest(["1.3.0"]);
    const yankedEntry = { ...base.versions[0], yanked: true };
    const manifest = { ...base, versions: [yankedEntry] };
    const installCalls: Array<{ version: string; force: boolean }> = [];
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: false,
      hostVersion: "1.2.0",
      overrideHandlers: {
        "host.update.check": () => ({
          outcome: "ok" as const,
          effectiveIncludePreReleases: false,
          includePreReleasesSource: "stable-default" as const,
          manifest,
        }),
        "host.update.install": (request) => {
          installCalls.push({ version: request.version, force: request.force });
          return { outcome: "accepted" as const, attemptId: null };
        },
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    const rendered = renderUpdatesHook({
      client: fixture.client,
      hostId: "host-a",
      runningVersion: "1.2.0",
      stagedVersion: "1.3.0",
      storeFormats: null,
    });
    await waitFor(() =>
      expect(rendered.result.current.picker.awaitingFirstCheck).toBe(false),
    );
    // Falsification: check `entry.yanked` after the floor read instead of
    // before in `describeForceUpdateRefusal`, and `stagedEntryOfferable`
    // would still read false here (no floor either), but the failure text
    // asserted below would be the "couldn't verify" catch-all instead of
    // naming the withdrawal specifically.
    expect(rendered.result.current.stagedEntryOfferable).toBe(false);

    let returned = false;
    const onSettled = vi.fn(() => {
      expect(returned).toBe(false);
    });
    act(() => {
      rendered.result.current.installForce("1.3.0", false, onSettled);
      returned = true;
    });
    expect(onSettled).toHaveBeenCalledTimes(1);
    expect(installCalls).toEqual([]);
    expect(rendered.result.current.summary.failureDescription).toContain(
      "v1.3.0 has been withdrawn and can't be installed on host-a.",
    );
    rendered.unmount();
  });

  it("a staged entry whose asset RESOLVED but is unavailable for this platform (not a floor) IS offerable - an already-staged version installs from the stage regardless", async () => {
    // `describeForceUpdateRefusal` checks the CATALOG's disposition of the
    // version (absent, yanked, unresolvable asset, CLI floor) - it never
    // reads `asset.available` on its own. The CLI's own
    // `discardIneligibleStagedVersion` purges a parked stage only when the
    // catalog no longer lists the version or has yanked it; an already-
    // staged target then short-circuits before any asset is resolved again,
    // so a platform build the catalog has since marked unavailable still
    // installs from the stage. Refusing the offer here would strand a
    // downloaded update behind a control that has already vanished.
    const base = multiVersionManifest(["1.3.0"]);
    const unavailableEntry = {
      ...base.versions[0],
      platforms: {
        "darwin-arm64": {
          ...base.versions[0].platforms["darwin-arm64"],
          available: false,
          unavailableReason: "platform build withdrawn",
        },
      },
    };
    const manifest = { ...base, versions: [unavailableEntry] };
    const installCalls: Array<{ version: string; force: boolean }> = [];
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: false,
      hostVersion: "1.2.0",
      overrideHandlers: {
        "host.update.check": () => ({
          outcome: "ok" as const,
          effectiveIncludePreReleases: false,
          includePreReleasesSource: "stable-default" as const,
          manifest,
        }),
        "host.update.install": (request) => {
          installCalls.push({ version: request.version, force: request.force });
          return { outcome: "accepted" as const, attemptId: null };
        },
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    const rendered = renderUpdatesHook({
      client: fixture.client,
      hostId: "host-a",
      runningVersion: "1.2.0",
      stagedVersion: "1.3.0",
      storeFormats: null,
    });
    await waitFor(() =>
      expect(rendered.result.current.picker.awaitingFirstCheck).toBe(false),
    );
    // Not a floor: `requiredCliVersion` is null on this entry, so a bug that
    // gated `stagedEntryOfferable` on the floor alone would wrongly read
    // false here.
    expect(rendered.result.current.cliFloor).toBeNull();
    expect(rendered.result.current.stagedEntryOfferable).toBe(true);

    // Falsification: add an `assetUnavailableReason` refusal back to
    // `describeForceUpdateRefusal` and `installCalls` below stays empty.
    act(() => {
      rendered.result.current.installForce("1.3.0", false, () => {});
    });
    await waitFor(() => {
      expect(installCalls).toEqual([{ version: "1.3.0", force: true }]);
    });
    rendered.unmount();
  });

  it("a staged entry that is known, not yanked, with a usable asset and no floor is offerable (positive control)", async () => {
    const manifest = multiVersionManifest(["1.3.0"]);
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: false,
      hostVersion: "1.2.0",
      overrideHandlers: {
        "host.update.check": () => ({
          outcome: "ok" as const,
          effectiveIncludePreReleases: false,
          includePreReleasesSource: "stable-default" as const,
          manifest,
        }),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    const rendered = renderUpdatesHook({
      client: fixture.client,
      hostId: "host-a",
      runningVersion: "1.2.0",
      stagedVersion: "1.3.0",
      storeFormats: null,
    });
    await waitFor(() =>
      expect(rendered.result.current.picker.awaitingFirstCheck).toBe(false),
    );
    expect(rendered.result.current.stagedEntryOfferable).toBe(true);
    rendered.unmount();
  });

  it("an unresolved platform asset (null platformKey against a multi-platform entry) is not offerable, and reads as 'couldn't verify'", async () => {
    // A `platformKey` this page cannot resolve is
    // NOT the same claim as "the release can't install here" - it is a
    // claim this page cannot make at all, so the refusal text has to be the
    // generic "couldn't verify" catch-all, never the asset-unavailable text
    // (which would assert a fact the code does not actually know).
    //
    // A null `platformKey` is not reachable through the panel itself - the
    // Force offer is gated by this same `describeForceUpdateRefusal`
    // predicate, so a person never sees an offer this dispatch would then
    // refuse. This test pins the dispatch guard as a contract in its own
    // right, independent of whatever gates the offer above it.
    const base = multiVersionManifest(["1.3.0"]);
    const multiPlatformEntry = {
      ...base.versions[0],
      platforms: {
        ...base.versions[0].platforms,
        "linux-x64": {
          ...base.versions[0].platforms["darwin-arm64"],
        },
      },
    };
    const manifest = { ...base, versions: [multiPlatformEntry] };
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: false,
      hostVersion: "1.2.0",
      overrideHandlers: {
        "host.update.check": () => ({
          outcome: "ok" as const,
          effectiveIncludePreReleases: false,
          includePreReleasesSource: "stable-default" as const,
          manifest,
        }),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    const queryClient = newQueryClient();
    const rendered = renderHook(
      () =>
        useHostOverviewUpdates({
          client: fixture.client,
          hostName: "host-a",
          hostId: "host-a",
          runningVersion: "1.2.0",
          storeFormats: null,
          install: null,
          activationDebt: null,
          platformKey: null,
          cliManifest: null,
          isLocalMachine: false,
          desktopUpdate: null,
          stagedVersion: "1.3.0",
          enabled: true,
          checkDegrade: null,
          installDegrade: null,
          busy: false,
          writable: true,
          incarnation: "test-incarnation",
          foregroundUpdateLine: null,
        }),
      {
        wrapper: (props: { readonly children: ReactNode }) => (
          <QueryClientProvider client={queryClient}>
            {props.children}
          </QueryClientProvider>
        ),
      },
    );
    await waitFor(() =>
      expect(rendered.result.current.picker.awaitingFirstCheck).toBe(false),
    );
    expect(rendered.result.current.stagedEntryOfferable).toBe(false);

    let returned = false;
    const onSettled = vi.fn(() => {
      expect(returned).toBe(false);
    });
    act(() => {
      rendered.result.current.installForce("1.3.0", false, onSettled);
      returned = true;
    });
    expect(onSettled).toHaveBeenCalledTimes(1);
    expect(rendered.result.current.summary.failureDescription).toContain(
      "Traycer couldn't verify that v1.3.0 can be installed on host-a.",
    );
    rendered.unmount();
  });

  it("a force refusal for a yanked staged version is retired only once a later check lists it un-yanked", async () => {
    // Exercised through the hook directly (not the panel/dialog chrome) so
    // this pins `retireForceRefusalIfRefuted`'s own predicate - a strictly
    // NEWER successful check whose manifest no longer refuses the exact
    // refused version - rather than incidental dialog wiring. Fake timers
    // (as the sibling "rechecks a repaired manifest" panel test above also
    // needs) guarantee `checkQuery.dataUpdatedAt` strictly increases between
    // the refusal and each recheck; without that, the retire predicate's
    // strict `>` comparison could tie and never fire.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const base = multiVersionManifest(["1.3.0"]);
      let manifest: HostAvailableManifest = {
        ...base,
        versions: [{ ...base.versions[0], yanked: true }],
      };
      const fixture = buildOverviewHostFixture({
        hostId: "host-a",
        isLocalMachine: false,
        hostVersion: "1.2.0",
        overrideHandlers: {
          "host.update.check": () =>
            Promise.resolve({
              outcome: "ok" as const,
              effectiveIncludePreReleases: false,
              includePreReleasesSource: "stable-default" as const,
              manifest,
            }),
        },
      });
      recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
      const queryClient = newQueryClient();
      const rendered = renderHook(
        () =>
          useHostOverviewUpdates({
            client: fixture.client,
            hostName: "host-a",
            hostId: "host-a",
            runningVersion: "1.2.0",
            storeFormats: null,
            install: null,
            activationDebt: null,
            platformKey: "darwin-arm64",
            cliManifest: null,
            isLocalMachine: false,
            desktopUpdate: null,
            stagedVersion: "1.3.0",
            enabled: true,
            checkDegrade: null,
            installDegrade: null,
            busy: false,
            writable: true,
            incarnation: "test-incarnation",
            foregroundUpdateLine: null,
          }),
        {
          wrapper: (props: { readonly children: ReactNode }) => (
            <QueryClientProvider client={queryClient}>
              {props.children}
            </QueryClientProvider>
          ),
        },
      );
      await waitFor(() =>
        expect(rendered.result.current.picker.awaitingFirstCheck).toBe(false),
      );

      act(() => {
        rendered.result.current.installForce("1.3.0", false, () => {});
      });
      await waitFor(() =>
        expect(rendered.result.current.summary.failureDescription).toContain(
          "v1.3.0 has been withdrawn and can't be installed on host-a.",
        ),
      );

      // A later successful check that STILL lists the version as yanked must
      // NOT retire the refusal - the fact it was refused for has not changed.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
        await queryClient.invalidateQueries();
      });
      await waitFor(() =>
        expect(rendered.result.current.summary.failureDescription).toContain(
          "v1.3.0 has been withdrawn and can't be installed on host-a.",
        ),
      );

      // A later check that lists the SAME version un-yanked retires it - the
      // fact the refusal named is no longer true.
      manifest = {
        ...base,
        versions: [{ ...base.versions[0], yanked: false }],
      };
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
        await queryClient.invalidateQueries();
      });
      await waitFor(() =>
        expect(rendered.result.current.summary.failureDescription).toBeNull(),
      );
      rendered.unmount();
    } finally {
      vi.useRealTimers();
    }
  });
});

// The Overview's `legacyFacts` derivation (`legacy-update-facts.ts`): the
// install RECORD is ahead of the running host. `describeCheckState` names
// this "activation debt" and it outranks every catalog sentence except a
// transient install failure - the summary should say so whether or not the
// catalog ALSO has something newer than the installed version, and "Update
// now" should track the INSTALLED version, not the running one.
describe("Overview updates — activation debt", () => {
  it("withholds the legacy debt restart for a known team sandbox absent from the accessible list", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: false,
      hostVersion: "1.3.0-rc.2",
      installation: managedInstallation(
        installRecord("1.3.0-rc.3", null),
        null,
      ),
      overrideHandlers: {
        "host.update.check": () =>
          Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: false,
            includePreReleasesSource: "stable-default" as const,
            manifest: multiVersionManifest(["1.3.0-rc.3"]),
          }),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWithDirectory(fixture.client, () =>
      sandboxHostEntry("host-a", { id: "team-a", name: "Alpha" }),
    );
    sandboxListState.current = { sandboxes: [] };
    scopeOverrides.current = {
      ...scopeFrom("host-a", fixture),
      host: hostScopeOptionFixture({
        hostId: "host-a",
        isLocalMachine: false,
        connectable: true,
      }),
    };
    renderPanel();

    const card = await screen.findByTestId("host-overview-operation-card");
    expect(card.textContent).toContain(
      "Update installed — restart host to finish",
    );
    expect(screen.queryByTestId("host-overview-operation-restart")).toBeNull();
  });

  it("the debt sentence renders exactly, and Update now is absent when nothing beats the installed version", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.3.0-rc.2",
      installation: managedInstallation(
        installRecord("1.3.0-rc.3", null),
        null,
      ),
      overrideHandlers: {
        "host.update.check": () =>
          Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: false,
            includePreReleasesSource: "stable-default" as const,
            manifest: multiVersionManifest(["1.3.0-rc.3"]),
          }),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    // The debt is an in-flight park (`waiting-to-activate`), so it is the
    // notices strip's operation card that carries the sentence now - the
    // answer card withholds its own answer for any in-flight kind
    // (see host-overview-notices.test.tsx's duplication regression), so
    // asserting the installed-version text there would just find nothing.
    const card = await screen.findByTestId("host-overview-operation-card");
    expect(card.textContent).toContain(
      "Update installed — restart host to finish",
    );
    // Falsification: comparing the catalog against the RUNNING version
    // (1.3.0-rc.2) instead of the installed one would offer "Update now" for
    // the very version already sitting on disk.
    await selectHostOverviewTab("updates");
    expect(screen.queryByRole("button", { name: "Update now" })).toBeNull();
  });

  it("the debt sentence stays, and Update now stays withheld even when the catalog has something newer than the installed version", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.3.0-rc.2",
      installation: managedInstallation(
        installRecord("1.3.0-rc.3", null),
        null,
      ),
      overrideHandlers: {
        "host.update.check": () =>
          Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: true,
            includePreReleasesSource: "explicit-include" as const,
            manifest: multiVersionManifest(["1.3.0-rc.4", "1.3.0-rc.3"]),
          }),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();

    // Debt outranks the catalog sentence even though there IS something to
    // offer - see `describeCheckState`'s ordering comment. Activation debt is
    // itself an in-flight park (`waiting-to-activate`), and the Updates tab
    // withholds Update now and Check now for every in-flight kind - the debt
    // sentence stays (it is about the wait itself, and now lives on the
    // notices strip's operation card, not the answer card), but there is no
    // button to press until the restart resolves the debt.
    const card = await screen.findByTestId("host-overview-operation-card");
    expect(card.textContent).toContain(
      "Update installed — restart host to finish",
    );
    await selectHostOverviewTab("updates");
    expect(screen.queryByRole("button", { name: "Update now" })).toBeNull();
  });

  it("host.getInstallationInfo's poll refreshes the debt card live, with no remount", async () => {
    // Companion to the direct policy-table pin
    // (host-method-policy-table.test.ts: "polls host.getInstallationInfo on a
    // fixed 10s cadence, matching host.status") — that test proves the TABLE
    // entry; this one proves the CONSEQUENCE reaches a mounted page. Driven
    // through an explicit `invalidateQueries()` rather than fake timers,
    // which fight this suite's real-timer TanStack Query scheduling; the
    // 10s-cadence claim itself is covered by the policy-table pin, not here.
    let installationCalls = 0;
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.3.0-rc.2",
      overrideHandlers: {
        "host.getInstallationInfo": () => {
          installationCalls += 1;
          return managedInstallation(
            installRecord(
              installationCalls === 1 ? "1.3.0-rc.2" : "1.3.0-rc.3",
              null,
            ),
            null,
          );
        },
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    const { queryClient } = renderPanel();

    // First read: the install record matches the running host - no debt, no
    // card.
    await waitFor(() => expect(installationCalls).toBeGreaterThan(0));
    expect(screen.queryByTestId("host-overview-operation-card")).toBeNull();

    await act(async () => {
      await queryClient.invalidateQueries();
    });

    await screen.findByTestId("host-overview-operation-restart");
  });
});

describe("Overview updates — record-leg liveness and entry-level floor gates", () => {
  it("a failed installation read keeps the debt sentence as (last known) and withholds Update now, instead of re-offering the installed version", async () => {
    // The catalog's comparison baseline is the facts as READ, qualified by
    // the record leg's liveness - not the live-only facts the card's
    // controls take. Erasing the facts on one failed poll dropped the
    // baseline, and the region then re-offered the version that is already
    // on disk as "available" with a live Update now, for bytes a failed poll
    // did not change. Falsification: build `activationDebt` from
    // `legacyFacts` (live-only) instead of `legacyFactsRead` in
    // `host-overview-panel.tsx` and the (last known) sentence below becomes
    // "v1.3.0-rc.3 is available." beside an Update now button.
    let installationCalls = 0;
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.3.0-rc.2",
      overrideHandlers: {
        "host.getInstallationInfo": () => {
          installationCalls += 1;
          if (installationCalls === 2) {
            throw new Error("host unreachable");
          }
          return managedInstallation(installRecord("1.3.0-rc.3", null), null);
        },
        "host.update.check": () => ({
          outcome: "ok" as const,
          effectiveIncludePreReleases: true,
          includePreReleasesSource: "installed-rc" as const,
          manifest: multiVersionManifest(["1.3.0-rc.3"]),
        }),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    const { queryClient } = renderPanel();

    // Live debt: the record (rc.3) is ahead of the running host (rc.2), and
    // the catalog's rc.3 is what is installed - no offer, a restart. The
    // notices strip carries this while it is live (the answer card
    // withholds its own answer for any in-flight kind - see
    // host-overview-notices.test.tsx's duplication regression), and its
    // Restart control lives there too.
    await waitFor(() => {
      expect(
        screen.getByTestId("host-overview-operation-card").textContent,
      ).toContain("Update installed — restart host to finish");
    });
    await screen.findByTestId("host-overview-operation-restart");
    await selectHostOverviewTab("updates");
    expect(screen.queryByRole("button", { name: "Update now" })).toBeNull();

    // The record poll fails while the status read keeps succeeding beside
    // it. `legacyFacts` (the live-gated leg the notices strip's park reads)
    // drops out entirely, so the strip's operation card disappears along
    // with its Restart control - but `legacyFactsRead` (the catalog's
    // baseline, qualified by liveness rather than erased by it) still holds
    // the debt, no longer in-flight from the panel's own perspective, so the
    // answer card picks the answer back up, said as last known.
    await act(async () => {
      await queryClient.invalidateQueries();
    });
    await waitFor(() => expect(installationCalls).toBe(2));
    await waitFor(() => {
      expect(screen.queryByTestId("host-overview-notices")).toBeNull();
    });
    await waitFor(() => {
      expect(screen.getByTestId("host-overview-updates").textContent).toBe(
        "v1.3.0-rc.3 is installed (last known) — restart host to finish.",
      );
    });
    expect(screen.queryByRole("button", { name: "Update now" })).toBeNull();
    expect(screen.queryByTestId("host-overview-operation-restart")).toBeNull();

    // The next successful read restores the live sentence, back on the
    // notices strip, and its control.
    await act(async () => {
      await queryClient.invalidateQueries();
    });
    await waitFor(() => expect(installationCalls).toBe(3));
    await waitFor(() => {
      expect(
        screen.getByTestId("host-overview-operation-card").textContent,
      ).toContain("Update installed — restart host to finish");
    });
    await screen.findByTestId("host-overview-operation-restart");
  });

  it("a failed STATUS read qualifies the debt sentence as (last known) too - the running version it compares against is retained data", async () => {
    // The debt is the record's installed version read against the status
    // read's running version. A status poll that fails while the record
    // poll keeps succeeding leaves `legacyFactsRead` built on a retained
    // `hostVersion`, and the host may already have restarted onto the
    // installed version - so the sentence must say "last known" exactly
    // as it does for a failed record read (the pin above). Falsification:
    // key `activationDebt.live` on `installationLive` alone and the
    // qualified sentence below never appears.
    let statusCalls = 0;
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.3.0-rc.2",
      installation: managedInstallation(
        installRecord("1.3.0-rc.3", null),
        null,
      ),
      overrideHandlers: {
        "host.status": () => {
          statusCalls += 1;
          if (statusCalls === 2) {
            throw new Error("host unreachable");
          }
          return {
            ready: true,
            hostVersion: "1.3.0-rc.2",
            protocolVersion: { major: 1, minor: 1 },
            busy: false,
            busySessionCount: 0,
            updateProgress: null,
            busyBreakdown: null,
            updateOperation: null,
            updateTransaction: null,
            storeFormats: null,
            install: null,
            processMemory: null,
            crossHostMessaging: null,
            sessions: null,
            updatesExternallyManaged: null,
            previousExit: null,
          };
        },
        "host.update.check": () => ({
          outcome: "ok" as const,
          effectiveIncludePreReleases: true,
          includePreReleasesSource: "installed-rc" as const,
          manifest: multiVersionManifest(["1.3.0-rc.3"]),
        }),
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    const { queryClient } = renderPanel();

    // Live, on the notices strip - the answer card withholds its own
    // answer for any in-flight kind (see host-overview-notices.test.tsx's
    // duplication regression).
    await waitFor(() => {
      expect(
        screen.getByTestId("host-overview-operation-card").textContent,
      ).toContain("Update installed — restart host to finish");
    });

    // A failed status read demotes the shared observation itself (the same
    // "Last seen: …" mechanism host-overview-lifecycle-gate.test.tsx pins at
    // the model level) - unlike the record-read failure above, this leaves
    // `usable` and the notices strip itself untouched, so the card stays and
    // is what carries the qualifier, not the answer card's sentence (which
    // the strip's in-flight card keeps suppressed throughout).
    await act(async () => {
      await queryClient.invalidateQueries();
    });
    await waitFor(() => expect(statusCalls).toBe(2));
    await waitFor(() => {
      expect(
        screen.getByTestId("host-overview-operation-card").textContent,
      ).toBe("Last seen: Update installed — restart host to finish");
    });
    expect(screen.queryByTestId("host-overview-operation-restart")).toBeNull();
    await selectHostOverviewTab("updates");
    expect(screen.queryByRole("button", { name: "Update now" })).toBeNull();
  });

  it("a floor that is not a version renders help and does NOT arm the recheck; a readable floor beside it does", async () => {
    // `CliFloor.repairable` is what the recheck is keyed on: the mounted
    // 30 s recheck exists to notice a CLI upgrade clearing the floor, and no
    // upgrade clears a requirement this page cannot read - so polling it
    // would re-ask the host forever with nothing on screen able to end it.
    // Falsification: drop `cliFloor.repairable` from `recheckFloor` in
    // `host-overview-updates-state.ts` and the count climbs across the two
    // quiet periods below.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let checks = 0;
    let floorReadable = false;
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      hostVersion: "1.2.0",
      installation: managedInstallationWithCli(
        installRecord("1.2.0", null),
        "1.2.0",
        "manual",
        "/home/u/.local/bin/traycer",
      ),
      overrideHandlers: {
        "host.update.check": () => {
          checks += 1;
          const floored = floorManifest("1.3.0", false);
          const declared = floorReadable ? "1.3.0" : "v1.3.0";
          return Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: false,
            includePreReleasesSource: "stable-default" as const,
            manifest: {
              ...floored,
              versions: floored.versions.map((entry) => ({
                ...entry,
                requiredCliVersion: declared,
                platforms: {
                  "darwin-arm64": {
                    ...entry.platforms["darwin-arm64"],
                    unavailableReason: `Needs Traycer CLI ${declared} or newer (this host's CLI is 1.2.0).`,
                  },
                },
              })),
            },
          });
        },
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();
    await selectHostOverviewTab("updates");

    // Help on screen, no command - and no recheck behind it.
    await waitFor(() => expect(checks).toBe(1));
    await waitForButton("Show installation help");
    expect(screen.getByTestId("host-overview-updates").textContent).toBe(
      "Traycer couldn't verify the required command-line tools version on host-a.",
    );
    expect(screen.queryByRole("button", { name: "Copy command" })).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(31_000);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(31_000);
    });
    expect(checks).toBe(1);

    // Positive control, same host: a READABLE floor renders the command and
    // arms the recheck.
    floorReadable = true;
    fireEvent.click(await waitForButton("Check now"));
    await waitFor(() => expect(checks).toBe(2));
    await waitForButton("Copy command");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    await waitFor(() => expect(checks).toBe(3));

    vi.useRealTimers();
  });

  it("Force update… is withheld for a staged version whose catalog entry declares a floor this page cannot read, even with the asset available", async () => {
    // Staged bytes install whatever the asset's availability says: the
    // CLI's already-staged short-circuit resolves no asset and applies no
    // floor. So the Force gate reads the catalog ENTRY's own floor, apart
    // from the asset's authored reason, and refuses one that is not a
    // version - the executing CLI's verdict never reached it. A READABLE
    // floor is left to the asset's verdict (`available` is the executing
    // CLI's own comparison), which the positive control below relies on.
    // Falsification: drop the `!isValidHostVersion(declaredFloor)` arm from
    // `describeForceUpdateRefusal` and the first absence goes RED.
    let declaredFloor = "v1.3.0";
    let checks = 0;
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      busy: true,
      busySessionCount: 1,
      hostVersion: "1.2.0",
      installation: managedInstallationWithCliAndStage(
        installRecord("1.2.0", null),
        stagedRecord("1.3.0"),
      ),
      overrideHandlers: {
        "host.update.check": () => {
          checks += 1;
          const cleared = floorManifest("1.3.0", true);
          return Promise.resolve({
            outcome: "ok" as const,
            effectiveIncludePreReleases: false,
            includePreReleasesSource: "stable-default" as const,
            manifest: {
              ...cleared,
              versions: cleared.versions.map((entry) => ({
                ...entry,
                requiredCliVersion: declaredFloor,
              })),
            },
          });
        },
      },
    });
    recordNegotiatedHostMethods("host-a", ALL_OVERVIEW_METHODS);
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    const { queryClient } = renderPanel();

    const card = await screen.findByTestId("host-overview-operation-card");
    expect(card.textContent).toContain("Update waits for 1 session to finish");
    // The asset itself reports available (`floorManifest("1.3.0", true)`), so
    // this park earns no CLI-floor remedy at all - and with no remedy and no
    // debt, the answer card shows no answer sentence while in
    // flight. The check having ANSWERED is read off the query cache's OWN
    // settled state rather than a rendered sentence (the card draws nothing
    // to read one off), and NOT off the handler's call count: a count can
    // pass during the still-loading frame, before the negative assertions
    // below have anything to be negative about.
    await waitFor(() => {
      const queries = queryClient.getQueryCache().findAll({
        queryKey: hostQueryKeys.methodScope("host-a", "host.update.check"),
      });
      expect(queries.some((query) => query.state.status === "success")).toBe(
        true,
      );
    });
    await act(async () => {});
    // The Updates tab body only exists once visited, so visit it: the two
    // negatives below are about what IS on that tab, not about an unmounted
    // one.
    await selectHostOverviewTab("updates");
    expect(
      screen.queryByTestId("host-overview-operation-force-update"),
    ).toBeNull();
    expect(screen.queryByTestId("host-overview-updates")).toBeNull();
    expect(screen.queryByTestId("host-overview-answer-card")).toBeNull();
    // Check now (on the version list's heading) is withheld too while an
    // update is in flight - the recheck below therefore goes through the
    // query client directly rather than a click, the same seam the "rechecks
    // a repaired manifest" suite uses.
    expect(screen.queryByRole("button", { name: "Check now" })).toBeNull();

    // Positive control: the same entry with a readable floor the asset
    // clears offers Force.
    declaredFloor = "1.3.0";
    const checksBeforeRecheck = checks;
    await act(async () => {
      await queryClient.invalidateQueries();
    });
    await waitFor(() => expect(checks).toBeGreaterThan(checksBeforeRecheck));
    await screen.findByTestId("host-overview-operation-force-update");
  });
});

describe("Settings picks refused by the update restart OPEN", () => {
  it("shows the busy sentence for a local Settings Install when its own OPEN is refused", async () => {
    const hostId = "host-a";
    const entry = plainHostEntry(hostId);
    const dial = makeSettingsWebSocketFactory();
    const retryPolicy = settingsRetryPolicy();
    const raw = new WsRpcClient<HostRpcRegistry>({
      clientIdentity: TEST_CLIENT_IDENTITY,
      registry: hostRpcRegistry,
      requestId: () => "settings-local-update-install",
      webSocketFactory: dial.factory,
      dialTimeoutMs: 1_000,
      frameTimeoutMs: 1_000,
      hostAttestationWindowMs: 0,
      evidence: NO_TRANSPORT_EVIDENCE,
    });
    const messenger = createDoorAwareRetryingMessenger<HostRpcRegistry>(
      raw,
      retryPolicy,
      () => false,
      new Set([
        "host.update.install",
        "host.update.continue",
        "host.update.activate",
      ]),
    );
    const requester = buildTransportRequester(entry, messenger);
    const queryClient = newQueryClient();
    seedUpdateManifest(queryClient, hostId);
    const rendered = renderTransportUpdatesHook(requester, hostId, queryClient);
    vi.mocked(toast).mockClear();
    const socketReady = dial.nextSocket();

    await act(async () => {
      rendered.result.current.picker.onInstall("1.6.0", false);
      const socket = await socketReady;
      const openWritten = socket.nextSend();
      socket.fireOpen();
      expect((await openWritten).kind).toBe("open");
      socket.fireMessage({
        kind: "fatalError",
        details: UPDATE_RESTART_DETAILS,
      });
      failUnexpectedRetry(dial.nextSocket);
    });

    await waitFor(
      () => expectSettingsErrorToast("host-a is already installing an update."),
      { timeout: 3_000 },
    );
    expect(retryPolicy.sleep).not.toHaveBeenCalled();
    expect(dial.createdCount()).toBe(1);
    const installSocket = await socketReady;
    expect(installSocket.sentFrames).toHaveLength(1);
    expect(installSocket.sentFrames[0]?.kind).toBe("open");
  });

  it("stops on its own refused OPEN after a written request gets a no-dispatch answer", async () => {
    const hostId = "host-a";
    const dial = makeSettingsWebSocketFactory();
    const retryPolicy = settingsRetryPolicy();
    const raw = new WsRpcClient<HostRpcRegistry>({
      clientIdentity: TEST_CLIENT_IDENTITY,
      registry: hostRpcRegistry,
      requestId: () => "settings-written-then-refused",
      webSocketFactory: dial.factory,
      dialTimeoutMs: 1_000,
      frameTimeoutMs: 1_000,
      hostAttestationWindowMs: 0,
      evidence: NO_TRANSPORT_EVIDENCE,
    });
    const messenger = createDoorAwareRetryingMessenger<HostRpcRegistry>(
      raw,
      { ...retryPolicy, maxRetries: 2 },
      () => false,
      new Set(["host.update.install"]),
    );
    const requester = buildTransportRequester(
      plainHostEntry(hostId),
      messenger,
    );
    const queryClient = newQueryClient();
    seedUpdateManifest(queryClient, hostId);
    const rendered = renderTransportUpdatesHook(requester, hostId, queryClient);
    const firstDial = dial.nextSocket();
    const nextDial = dial.nextSocket();
    const unexpectedToast = observeAnySettingsToast().then((outcome) => ({
      kind: "unexpected toast" as const,
      message: outcome.message,
    }));

    await act(async () => {
      rendered.result.current.picker.onInstall("1.6.0", false);
      const first = await Promise.race([firstDial, unexpectedToast]);
      if (!(first instanceof SettingsWsSocket)) {
        expect(first).toBeInstanceOf(SettingsWsSocket);
        return;
      }
      const firstOpening = first.nextSend();
      first.fireOpen();
      expect((await firstOpening).kind).toBe("open");
      const written = first.nextSend();
      const { manifest, optionalManifest } = splitConnectionManifest(
        hostRpcRegistry,
        RELEASED_FLOOR_METHOD_NAMES,
        SERVES_EVERY_INSTALLED_MAJOR,
      );
      first.fireMessage({ kind: "openAck", manifest, optionalManifest });
      expect(await Promise.race([written, unexpectedToast])).toMatchObject({
        kind: "request",
        method: "host.update.install",
      });
      first.fireMessage({
        kind: "fatalError",
        details: {
          code: "RPC_REQUEST_TIMEOUT",
          reason:
            "Timed out waiting for 'request' frame after openAck (30000ms)",
          incompatibleMethods: null,
          upgradeGuidance: null,
          retryable: true,
        },
      });
      const retry = await Promise.race([nextDial, unexpectedToast]);
      if (!(retry instanceof SettingsWsSocket)) {
        expect(retry).toBeInstanceOf(SettingsWsSocket);
        return;
      }
      const retryOpening = retry.nextSend();
      retry.fireOpen();
      expect((await retryOpening).kind).toBe("open");
      retry.fireMessage({
        kind: "fatalError",
        details: UPDATE_RESTART_DETAILS,
      });
      failUnexpectedRetry(dial.nextSocket);
    });

    await waitFor(
      () => expectSettingsErrorToast("host-a is already installing an update."),
      { timeout: 3_000 },
    );
    const [first, retry] = await Promise.all([firstDial, nextDial]);
    expect(first.sentFrames.map((frame) => frame.kind)).toEqual([
      "open",
      "request",
    ]);
    expect(retry.sentFrames.map((frame) => frame.kind)).toEqual(["open"]);
    expect(retryPolicy.sleep).toHaveBeenCalledOnce();
    expect(dial.createdCount()).toBe(2);
  });

  it.each([
    ["shows the busy sentence for a remote Settings Install", true],
    ["keeps a remote Settings Install refusal reportable", false],
  ] as const)("%s at session OPEN", async (_outcome, retryable) => {
    const hostId = "host-a";
    const relay = new FakeRelayHost();
    relay.decideOpen = () => ({
      kind: "fatal",
      details: { ...UPDATE_RESTART_DETAILS, retryable },
    });
    const session = buildRestartRefusingRemoteSession(relay);
    const retryPolicy = settingsRetryPolicy();
    const messenger = createDoorAwareRetryingMessenger<HostRpcRegistry>(
      new RemoteHostMessenger<HostRpcRegistry, typeof hostStreamRpcRegistry>(
        session,
      ),
      retryPolicy,
      () => false,
      new Set([
        "host.update.install",
        "host.update.continue",
        "host.update.activate",
      ]),
    );
    const requester = buildTransportRequester(
      sandboxHostEntry(hostId, null),
      messenger,
    );
    const queryClient = newQueryClient();
    seedUpdateManifest(queryClient, hostId);
    const rendered = renderTransportUpdatesHook(requester, hostId, queryClient);
    vi.mocked(toast).mockClear();
    vi.mocked(toast.error).mockClear();
    useAppLocalNotificationsStore.getState().activateIdentity("user-1");
    useDesktopDialogStore.setState({ reportIssueAvailable: true });

    try {
      act(() => {
        rendered.result.current.picker.onInstall("1.6.0", false);
      });

      await waitFor(
        () => {
          if (retryable) {
            expectSettingsErrorToast("host-a is already installing an update.");
          } else {
            expect(vi.mocked(toast.error).mock.calls[0]?.[0]).toBe(
              UPDATE_RESTART_DETAILS.reason,
            );
          }
        },
        { timeout: 3_000 },
      );
      expect(relay.unaryRequests).toEqual([]);
      if (retryable) {
        expect(retryPolicy.sleep).not.toHaveBeenCalled();
        expect(relay.openGrants).toHaveLength(1);
      } else {
        const notificationState = useAppLocalNotificationsStore.getState();
        expect(
          notificationState.orderedIds.map((id) => notificationState.byId[id]),
        ).toEqual([
          expect.objectContaining({ detail: UPDATE_RESTART_DETAILS.reason }),
        ]);
        expect(vi.mocked(toast.error).mock.calls[0]?.[1]?.cancel).toMatchObject(
          {
            label: "Report issue",
          },
        );
      }
    } finally {
      session.close();
    }
  });

  it.each([
    ["no update cause", RESTART_WITHOUT_UPDATE_CAUSE_DETAILS],
    [
      "a nonretryable update cause",
      { ...UPDATE_RESTART_DETAILS, retryable: false },
    ],
  ] as const)(
    "keeps a reportable OPEN with %s on the released path",
    async (_description, details) => {
      const hostId = "host-a";
      const dial = makeSettingsWebSocketFactory();
      const retryPolicy = settingsRetryPolicy();
      const raw = new WsRpcClient<HostRpcRegistry>({
        clientIdentity: TEST_CLIENT_IDENTITY,
        registry: hostRpcRegistry,
        requestId: () => "settings-restart-without-cause",
        webSocketFactory: dial.factory,
        dialTimeoutMs: 1_000,
        frameTimeoutMs: 1_000,
        hostAttestationWindowMs: 0,
        evidence: NO_TRANSPORT_EVIDENCE,
      });
      const messenger = createDoorAwareRetryingMessenger<HostRpcRegistry>(
        raw,
        retryPolicy,
        () => false,
        new Set([
          "host.update.install",
          "host.update.continue",
          "host.update.activate",
        ]),
      );
      const requester = buildTransportRequester(
        plainHostEntry(hostId),
        messenger,
      );
      const queryClient = newQueryClient();
      seedUpdateManifest(queryClient, hostId);
      const rendered = renderTransportUpdatesHook(
        requester,
        hostId,
        queryClient,
      );
      vi.mocked(toast).mockClear();
      vi.mocked(toast.error).mockClear();
      useAppLocalNotificationsStore.getState().activateIdentity("user-1");
      useDesktopDialogStore.setState({ reportIssueAvailable: true });
      const fallbackShown = observeAnySettingsToast();
      const socketReady = dial.nextSocket();

      await act(async () => {
        rendered.result.current.picker.onInstall("1.6.0", false);
        const socket = await socketReady;
        const openWritten = socket.nextSend();
        socket.fireOpen();
        expect((await openWritten).kind).toBe("open");
        socket.fireMessage({
          kind: "fatalError",
          details,
        });
        await fallbackShown;
      });

      expect(vi.mocked(toast)).not.toHaveBeenCalledWith(
        "host-a is already installing an update.",
        { id: "host-transport-notice" },
      );
      expect(vi.mocked(toast.error).mock.calls[0]?.[0]).toBe(
        "host is restarting for an update",
      );
      expect(vi.mocked(toast.error).mock.calls[0][1]?.cancel).toMatchObject({
        label: "Report issue",
      });
      expect(useAppLocalNotificationsStore.getState().orderedIds).toHaveLength(
        1,
      );
      expect(retryPolicy.sleep).not.toHaveBeenCalled();
      const socket = await socketReady;
      expect(socket.sentFrames).toHaveLength(1);
      expect(socket.sentFrames[0]?.kind).toBe("open");
    },
  );

  it.each([
    ["Activate", "host.update.activate"] as const,
    ["Continue", "host.update.continue"] as const,
  ])(
    "shows the busy sentence for Settings %s when its own OPEN is refused",
    async (_label, method) => {
      const hostId = "host-a";
      recordNegotiatedHostMethods(hostId, [
        ...ALL_OVERVIEW_METHODS,
        "host.update.activate",
        "host.update.continue",
      ]);
      const entry = plainHostEntry(hostId);
      const dial = makeSettingsWebSocketFactory();
      const retryPolicy = settingsRetryPolicy();
      const raw = new WsRpcClient<HostRpcRegistry>({
        clientIdentity: TEST_CLIENT_IDENTITY,
        registry: hostRpcRegistry,
        requestId: () => `settings-${method}-update-refusal`,
        webSocketFactory: dial.factory,
        dialTimeoutMs: 1_000,
        frameTimeoutMs: 1_000,
        hostAttestationWindowMs: 0,
        evidence: NO_TRANSPORT_EVIDENCE,
      });
      const messenger = createDoorAwareRetryingMessenger<HostRpcRegistry>(
        raw,
        retryPolicy,
        () => false,
        new Set([
          "host.update.install",
          "host.update.continue",
          "host.update.activate",
        ]),
      );
      const requester = buildTransportRequester(entry, messenger);
      const queryClient = newQueryClient();
      seedUpdateManifest(queryClient, hostId);
      const rendered = renderTransportUpdatesHook(
        requester,
        hostId,
        queryClient,
      );
      await waitFor(() => {
        const availableDispatch =
          method === "host.update.activate"
            ? rendered.result.current.activate
            : rendered.result.current.continueAttempt;
        expect(availableDispatch).not.toBeNull();
        expect(availableDispatch).not.toBeUndefined();
      });
      const dispatch =
        method === "host.update.activate"
          ? rendered.result.current.activate
          : rendered.result.current.continueAttempt;
      expect(dispatch).not.toBeNull();
      if (dispatch === null) return;
      vi.mocked(toast).mockClear();
      const socketReady = dial.nextSocket();

      await act(async () => {
        dispatch({
          attemptId: "settings-attempt",
          force: false,
          expected: null,
          targetVersion: null,
          onSettled: vi.fn(),
        });
        const socket = await socketReady;
        const openWritten = socket.nextSend();
        socket.fireOpen();
        expect((await openWritten).kind).toBe("open");
        socket.fireMessage({
          kind: "fatalError",
          details: UPDATE_RESTART_DETAILS,
        });
        failUnexpectedRetry(dial.nextSocket);
      });

      await waitFor(
        () =>
          expectSettingsErrorToast("host-a is already installing an update."),
        { timeout: 3_000 },
      );
      expect(retryPolicy.sleep).not.toHaveBeenCalled();
      expect(dial.createdCount()).toBe(1);
      const socket = await socketReady;
      expect(socket.sentFrames).toHaveLength(1);
      expect(socket.sentFrames[0]?.kind).toBe("open");
    },
  );
});

describe("Settings update restart answers", () => {
  it.each([
    ["install", "already-updating"],
    ["continue", "already-updating"],
    ["activate", "already-updating"],
    ["install", "closed without a reply"],
    ["install", "non-restart fatal"],
  ] as const)(
    "shows the released outcome for a written %s with %s",
    async (action, outcome) => {
      const hostId = "host-a";
      const method = "host.update." + action;
      recordNegotiatedHostMethods(hostId, [
        ...ALL_OVERVIEW_METHODS,
        "host.update.activate",
        "host.update.continue",
      ]);
      const dial = makeSettingsWebSocketFactory();
      const retryPolicy = settingsRetryPolicy();
      const raw = new WsRpcClient<HostRpcRegistry>({
        clientIdentity: TEST_CLIENT_IDENTITY,
        registry: hostRpcRegistry,
        requestId: () => "settings-already-updating",
        webSocketFactory: dial.factory,
        dialTimeoutMs: 1_000,
        frameTimeoutMs: 1_000,
        hostAttestationWindowMs: 0,
        evidence: NO_TRANSPORT_EVIDENCE,
      });
      const messenger = createDoorAwareRetryingMessenger<HostRpcRegistry>(
        raw,
        retryPolicy,
        () => false,
        new Set([
          "host.update.install",
          "host.update.continue",
          "host.update.activate",
        ]),
      );
      const requester = buildTransportRequester(
        plainHostEntry(hostId),
        messenger,
      );
      const queryClient = newQueryClient();
      seedUpdateManifest(queryClient, hostId);
      const rendered = renderTransportUpdatesHook(
        requester,
        hostId,
        queryClient,
      );
      useAppLocalNotificationsStore.getState().activateIdentity("user-1");
      useDesktopDialogStore.setState({ reportIssueAvailable: true });
      const socketReady = dial.nextSocket();

      await act(async () => {
        if (action === "install") {
          rendered.result.current.picker.onInstall("1.6.0", false);
        } else {
          const dispatch =
            action === "activate"
              ? rendered.result.current.activate
              : rendered.result.current.continueAttempt;
          if (dispatch === null)
            throw new Error("expected a bound update method");
          dispatch({
            attemptId: "settings-attempt",
            force: false,
            expected: null,
            targetVersion: null,
            onSettled: vi.fn(),
          });
        }
        const socket = await socketReady;
        const openWritten = socket.nextSend();
        socket.fireOpen();
        expect((await openWritten).kind).toBe("open");
        const requestWritten = socket.nextSend();
        const hostManifest = splitConnectionManifest(
          hostRpcRegistry,
          RELEASED_FLOOR_METHOD_NAMES,
          SERVES_EVERY_INSTALLED_MAJOR,
        );
        socket.fireMessage({
          kind: "openAck",
          manifest: hostManifest.manifest,
          optionalManifest: hostManifest.optionalManifest,
          capabilities: [UNARY_CAPABILITY_PERSISTENT_SESSION],
        });
        const request = await requestWritten;
        if (request.kind !== "request")
          throw new Error("expected a written update");
        expect(request.method).toBe(method);
        if (outcome === "closed without a reply") {
          socket.fireClose(1006, "host stopped", false);
        } else if (outcome === "non-restart fatal") {
          socket.fireMessage({
            kind: "fatalError",
            details: {
              code: "RPC_ERROR",
              reason: "host could not finish the request",
              incompatibleMethods: null,
              upgradeGuidance: null,
            },
          });
        } else {
          socket.fireMessage({
            kind: "response",
            requestId: request.requestId,
            method: request.method,
            schemaVersion: request.schemaVersion,
            error: null,
            result: {
              outcome: "already-updating",
              attemptId: "settings-attempt",
            },
          });
        }
      });

      if (outcome === "already-updating") {
        await waitFor(() => {
          expect(vi.mocked(toast.info).mock.calls).toEqual([
            ["host-a is already installing an update."],
          ]);
        });
        expect(toast).not.toHaveBeenCalled();
      } else if (outcome === "closed without a reply") {
        await waitFor(() => {
          expect(vi.mocked(toast).mock.calls).toEqual([
            [
              "No reply came back from the Traycer host, so this may or may not have gone through.",
              { id: "host-transport-notice-unknown", description: undefined },
            ],
          ]);
        });
        expect(toast.info).not.toHaveBeenCalled();
      } else {
        await waitFor(() => {
          expect(vi.mocked(toast.error).mock.calls[0]?.[0]).toBe(
            "host could not finish the request",
          );
        });
        expect(vi.mocked(toast.error).mock.calls[0]?.[1]?.cancel).toMatchObject(
          {
            label: "Report issue",
          },
        );
        expect(
          useAppLocalNotificationsStore.getState().orderedIds,
        ).toHaveLength(1);
      }
      if (outcome !== "non-restart fatal") {
        expect(toast.error).not.toHaveBeenCalled();
        expect(useAppLocalNotificationsStore.getState().orderedIds).toEqual([]);
      }
      expect(retryPolicy.sleep).not.toHaveBeenCalled();
    },
  );
});

describe("Settings local shutdown response refusals", () => {
  it.each([
    ["A's refusal reaches its current session first", "response-first"],
    ["B is observed before A's refusal arrives", "replacement-first"],
  ] as const)(
    "keeps the Settings Install on A while host.status proves B is writable when %s",
    async (_label, order) => {
      const hostId = "host-a";
      const dial = makeSettingsWebSocketFactory();
      const retryPolicy = settingsRetryPolicy();
      const releasedHosts = createReleasedHostMemory();
      releasedHosts.observeInstance(hostId, "process-a");
      const requester = buildReplacementAwareSettingsRequester(
        hostId,
        dial,
        retryPolicy,
        releasedHosts,
      );
      const queryClient = newQueryClient();
      seedUpdateManifest(queryClient, hostId);
      const rendered = renderTransportUpdatesHook(
        requester,
        hostId,
        queryClient,
      );
      useAppLocalNotificationsStore.getState().activateIdentity("user-1");
      useDesktopDialogStore.setState({ reportIssueAvailable: true });
      vi.mocked(toast).mockClear();
      vi.mocked(toast.info).mockClear();
      vi.mocked(toast.error).mockClear();
      vi.mocked(toast.success).mockClear();
      const socketAReady = dial.nextSocket();
      const socketBReady = dial.nextSocket();
      act(() => rendered.result.current.picker.onInstall("1.6.0", false));
      const socketA = await socketAReady;
      const requestA = await openSettingsRequest(
        socketA,
        "host.update.install",
      );
      const status = Promise.resolve().then(() =>
        requester.request("host.status", {}),
      );

      act(() => {
        if (order === "replacement-first") {
          releasedHosts.observeInstance(hostId, "process-b");
        }
        refuseSettingsRequestForUpdate(socketA, requestA);
        if (order === "response-first") {
          releasedHosts.observeInstance(hostId, "process-b");
        }
      });

      const socketB = await socketBReady;
      const handledInstallRequestIds = new Set<string>();
      const respondToInstallOnB = (frame: ClientFrame): void => {
        if (frame.kind !== "request" || frame.method !== "host.update.install")
          return;
        if (handledInstallRequestIds.has(frame.requestId)) return;
        handledInstallRequestIds.add(frame.requestId);
        act(() =>
          socketB.fireMessage({
            kind: "response",
            requestId: frame.requestId,
            method: frame.method,
            schemaVersion: frame.schemaVersion,
            result: { outcome: "accepted", attemptId: null },
            error: null,
          }),
        );
      };
      const openWritten = socketB.nextSend();
      socketB.fireOpen();
      const open = await openWritten;
      if (open.kind !== "open") throw new Error("expected OPEN on B");
      expect(open.capabilities).toContain(UNARY_CAPABILITY_SHUTDOWN_REFUSAL);
      const firstRequestWritten = socketB.nextSend();
      const hostManifest = splitConnectionManifest(
        hostRpcRegistry,
        RELEASED_FLOOR_METHOD_NAMES,
        SERVES_EVERY_INSTALLED_MAJOR,
      );
      socketB.fireMessage({
        kind: "openAck",
        manifest: hostManifest.manifest,
        optionalManifest: hostManifest.optionalManifest,
        capabilities: [UNARY_CAPABILITY_PERSISTENT_SESSION],
      });
      const firstBFrame = await firstRequestWritten;
      const requestB = await readStatusRequestAfterAck(
        socketB,
        firstBFrame,
        respondToInstallOnB,
      );
      socketB.sentFrames
        .filter(
          (frame) =>
            frame.kind === "request" && frame.requestId !== requestB.requestId,
        )
        .forEach(respondToInstallOnB);
      const laterBFrame = socketB.nextSend();
      void laterBFrame.then(respondToInstallOnB);
      act(() =>
        socketB.fireMessage({
          kind: "response",
          requestId: requestB.requestId,
          method: requestB.method,
          schemaVersion: requestB.schemaVersion,
          result: REPLACEMENT_STATUS_RESPONSE,
          error: null,
        }),
      );
      await expect(status).resolves.toEqual(REPLACEMENT_STATUS_RESPONSE);

      const noticeToast = vi.mocked(toast);
      const successToast = vi.mocked(toast.success);
      await waitFor(() => {
        if (order === "response-first") {
          expectSettingsErrorToast("host-a is already installing an update.");
        } else {
          expect(noticeToast).toHaveBeenCalledWith(
            "No reply came back from the Traycer host, so this may or may not have gone through.",
            { id: "host-transport-notice-unknown", description: undefined },
          );
        }
        expect(noticeToast).toHaveBeenCalledOnce();
        expect(successToast).not.toHaveBeenCalled();
      });
      expect(dial.createdCount()).toBe(2);
      expect(
        socketA.sentFrames
          .filter((frame) => frame.kind === "request")
          .map((frame) => frame.method),
      ).toEqual(["host.update.install"]);
      expect(
        socketB.sentFrames
          .filter((frame) => frame.kind === "request")
          .map((frame) => frame.method),
      ).toEqual(["host.status"]);
      expect(retryPolicy.sleep).not.toHaveBeenCalled();
      expect(useAppLocalNotificationsStore.getState().orderedIds).toEqual([]);
      expect(toast.error).not.toHaveBeenCalled();
      expect(useDesktopDialogStore.getState().reportIssueAvailable).toBe(true);
    },
  );

  it.each([
    [
      "HOST_RESTARTING",
      "The host is restarting and expects to be back shortly",
      "response",
    ],
    [
      "HOST_SHUTTING_DOWN",
      "The host is shutting down and cannot start new work.",
      "response",
    ],
    [
      "HOST_SHUTTING_DOWN",
      "The host is shutting down and cannot start new work.",
      "open",
    ],
  ] as const)(
    "uses the terminal %s reason %s from %s",
    async (code, message, phase) => {
      const hostId = "host-a";
      const dial = makeSettingsWebSocketFactory();
      const retryPolicy = settingsRetryPolicy();
      const releasedHosts = createReleasedHostMemory();
      const requester = buildReplacementAwareSettingsRequester(
        hostId,
        dial,
        retryPolicy,
        releasedHosts,
      );
      const queryClient = newQueryClient();
      seedUpdateManifest(queryClient, hostId);
      const rendered = renderTransportUpdatesHook(
        requester,
        hostId,
        queryClient,
      );
      useAppLocalNotificationsStore.getState().activateIdentity("user-1");
      useDesktopDialogStore.setState({ reportIssueAvailable: true });
      vi.mocked(toast).mockClear();
      vi.mocked(toast.info).mockClear();
      vi.mocked(toast.error).mockClear();
      const firstSocketReady = dial.nextSocket();
      act(() => rendered.result.current.picker.onInstall("1.6.0", false));
      const firstSocket = await firstSocketReady;
      const terminalSocketReady = dial.nextSocket();
      act(() => firstSocket.failDial());
      const terminalSocket = await terminalSocketReady;
      if (phase === "open") {
        const openWritten = terminalSocket.nextSend();
        act(() => terminalSocket.fireOpen());
        expect((await openWritten).kind).toBe("open");
        act(() =>
          terminalSocket.fireMessage({
            kind: "fatalError",
            details: {
              code,
              reason: message,
              incompatibleMethods: null,
              upgradeGuidance: null,
              retryable: true,
            },
          }),
        );
      } else {
        const terminalRequest = await openSettingsRequest(
          terminalSocket,
          "host.update.install",
        );
        act(() =>
          terminalSocket.fireMessage({
            kind: "response",
            requestId: terminalRequest.requestId,
            method: terminalRequest.method,
            schemaVersion: terminalRequest.schemaVersion,
            result: null,
            error: { code, message, retryable: true },
          }),
        );
      }

      await waitFor(() => expectSettingsErrorToast(message));
      expect(dial.createdCount()).toBe(2);
      expect(firstSocket.sentFrames).toEqual([]);
      expect(terminalSocket.sentFrames.map((frame) => frame.kind)).toEqual(
        phase === "open" ? ["open"] : ["open", "request"],
      );
      expect(retryPolicy.sleep).toHaveBeenCalledOnce();
      expect(toast.info).not.toHaveBeenCalled();
      expect(toast.error).not.toHaveBeenCalled();
      expect(useAppLocalNotificationsStore.getState().orderedIds).toEqual([]);
      expect(useDesktopDialogStore.getState().reportIssueAvailable).toBe(true);
    },
  );

  it.each([
    ["install", "host.update.install"],
    ["continue", "host.update.continue"],
    ["activate", "host.update.activate"],
  ] as const)(
    "shows the busy outcome for a correlated update restart on %s",
    async (action, method) => {
      const hostId = "host-a";
      recordNegotiatedHostMethods(hostId, [
        ...ALL_OVERVIEW_METHODS,
        "host.update.activate",
        "host.update.continue",
      ]);
      const dial = makeSettingsWebSocketFactory();
      const retryPolicy = settingsRetryPolicy();
      const raw = new WsRpcClient<HostRpcRegistry>({
        clientIdentity: TEST_CLIENT_IDENTITY,
        registry: hostRpcRegistry,
        requestId: () => `settings-shutdown-${action}`,
        webSocketFactory: dial.factory,
        dialTimeoutMs: 1_000,
        frameTimeoutMs: 1_000,
        hostAttestationWindowMs: 0,
        evidence: NO_TRANSPORT_EVIDENCE,
      });
      const messenger = createDoorAwareRetryingMessenger<HostRpcRegistry>(
        raw,
        retryPolicy,
        () => false,
        new Set([
          "host.update.install",
          "host.update.continue",
          "host.update.activate",
        ]),
      );
      const requester = buildTransportRequester(
        plainHostEntry(hostId),
        messenger,
      );
      const queryClient = newQueryClient();
      seedUpdateManifest(queryClient, hostId);
      const rendered = renderTransportUpdatesHook(
        requester,
        hostId,
        queryClient,
      );
      useAppLocalNotificationsStore.getState().activateIdentity("user-1");
      useDesktopDialogStore.setState({ reportIssueAvailable: true });
      const socketReady = dial.nextSocket();

      await act(async () => {
        if (action === "install") {
          rendered.result.current.picker.onInstall("1.6.0", false);
        } else {
          const dispatch =
            action === "activate"
              ? rendered.result.current.activate
              : rendered.result.current.continueAttempt;
          if (dispatch === null)
            throw new Error("expected a bound update method");
          dispatch({
            attemptId: "settings-attempt",
            force: false,
            expected: null,
            targetVersion: null,
            onSettled: vi.fn(),
          });
        }
        const socket = await socketReady;
        const openWritten = socket.nextSend();
        socket.fireOpen();
        const open = await openWritten;
        if (open.kind !== "open") throw new Error("expected OPEN");
        expect(open.capabilities).toContain(UNARY_CAPABILITY_SHUTDOWN_REFUSAL);
        const requestWritten = socket.nextSend();
        const hostManifest = splitConnectionManifest(
          hostRpcRegistry,
          RELEASED_FLOOR_METHOD_NAMES,
          SERVES_EVERY_INSTALLED_MAJOR,
        );
        socket.fireMessage({
          kind: "openAck",
          manifest: hostManifest.manifest,
          optionalManifest: hostManifest.optionalManifest,
          capabilities: [UNARY_CAPABILITY_PERSISTENT_SESSION],
        });
        const request = await requestWritten;
        if (request.kind !== "request")
          throw new Error("expected the update request");
        expect(request.method).toBe(method);
        socket.fireMessage({
          kind: "response",
          requestId: request.requestId,
          method: request.method,
          schemaVersion: request.schemaVersion,
          result: null,
          error: {
            code: "HOST_RESTARTING",
            message: "Host is restarting for an update",
            retryable: true,
            restartIntent: {
              tombstoneId: `settings-${action}-update-stop`,
              expiresAt: null,
              cause: "update",
            },
          },
        });
        expect(
          socket.sentFrames.filter((frame) => frame.kind === "request"),
        ).toHaveLength(1);
      });

      await waitFor(() => {
        expect(vi.mocked(toast).mock.calls).toEqual([
          [
            "host-a is already installing an update.",
            { id: "host-transport-notice" },
          ],
        ]);
      });
      expect(dial.createdCount()).toBe(1);
      expect(toast.info).not.toHaveBeenCalled();
      expect(toast.error).not.toHaveBeenCalled();
      expect(useAppLocalNotificationsStore.getState().orderedIds).toEqual([]);
      expect(retryPolicy.sleep).not.toHaveBeenCalled();
    },
  );

  it("keeps an ordinary shutdown retrying and shows neutral copy when the next OPEN is lost", async () => {
    const hostId = "host-a";
    recordNegotiatedHostMethods(hostId, [
      ...ALL_OVERVIEW_METHODS,
      "host.update.activate",
      "host.update.continue",
    ]);
    const dial = makeSettingsWebSocketFactory();
    const retryPolicy = settingsRetryPolicy();
    let requestNumber = 0;
    const raw = new WsRpcClient<HostRpcRegistry>({
      clientIdentity: TEST_CLIENT_IDENTITY,
      registry: hostRpcRegistry,
      requestId: () => `settings-shutdown-retry-${(requestNumber += 1)}`,
      webSocketFactory: dial.factory,
      dialTimeoutMs: 1_000,
      frameTimeoutMs: 1_000,
      hostAttestationWindowMs: 0,
      evidence: NO_TRANSPORT_EVIDENCE,
    });
    const messenger = createDoorAwareRetryingMessenger<HostRpcRegistry>(
      raw,
      retryPolicy,
      () => false,
      new Set([
        "host.update.install",
        "host.update.continue",
        "host.update.activate",
      ]),
    );
    const requester = buildTransportRequester(
      plainHostEntry(hostId),
      messenger,
    );
    const queryClient = newQueryClient();
    seedUpdateManifest(queryClient, hostId);
    const rendered = renderTransportUpdatesHook(requester, hostId, queryClient);
    useAppLocalNotificationsStore.getState().activateIdentity("user-1");
    useDesktopDialogStore.setState({ reportIssueAvailable: true });
    const firstSocketReady = dial.nextSocket();
    act(() => rendered.result.current.picker.onInstall("1.6.0", false));
    const firstSocket = await firstSocketReady;
    const retrySocketReady = dial.nextSocket();

    await act(async () => {
      const openWritten = firstSocket.nextSend();
      firstSocket.fireOpen();
      expect((await openWritten).kind).toBe("open");
      const requestWritten = firstSocket.nextSend();
      const hostManifest = splitConnectionManifest(
        hostRpcRegistry,
        RELEASED_FLOOR_METHOD_NAMES,
        SERVES_EVERY_INSTALLED_MAJOR,
      );
      firstSocket.fireMessage({
        kind: "openAck",
        manifest: hostManifest.manifest,
        optionalManifest: hostManifest.optionalManifest,
        capabilities: [UNARY_CAPABILITY_PERSISTENT_SESSION],
      });
      const request = await requestWritten;
      if (request.kind !== "request")
        throw new Error("expected the first update request");
      firstSocket.fireMessage({
        kind: "response",
        requestId: request.requestId,
        method: request.method,
        schemaVersion: request.schemaVersion,
        result: null,
        error: {
          code: "HOST_SHUTTING_DOWN",
          message: "Host is shutting down",
          retryable: true,
        },
      });
      firstSocket.fireClose(1006, "host stopped after its answer", false);
    });

    const retrySocket = await retrySocketReady;
    retrySocket.failDial();

    await waitFor(() => {
      expect(vi.mocked(toast).mock.calls).toEqual([
        ["Couldn't start the update.", { id: "host-transport-notice" }],
      ]);
    });
    expect(dial.createdCount()).toBe(2);
    expect(
      firstSocket.sentFrames.filter((frame) => frame.kind === "request"),
    ).toHaveLength(1);
    expect(retrySocket.sentFrames).toEqual([]);
    expect(toast.info).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
    expect(useAppLocalNotificationsStore.getState().orderedIds).toEqual([]);
    expect(retryPolicy.sleep).toHaveBeenCalledOnce();
  });

  it("keeps the matched Continue shutdown receipt through older credential recovery and a later pre-OPEN loss", async () => {
    const requestContext = createRequestContextFixture({
      origin: "renderer",
      bearerToken: "continue-old-bearer",
    });
    const revalidateExpectedBearer = vi.fn<
      AuthorityBoundAuthRevalidator["revalidateExpectedBearer"]
    >(() => {
      requestContext.credentials.rotateBearerToken({
        userId: requestContext.identity.userId,
        bearerToken: "continue-rotated-bearer",
      });
      return Promise.resolve("rotated");
    });
    const auth: AuthorityBoundAuthRevalidator = {
      revalidateExpectedBearer,
    };
    const retryPolicy = settingsRetryableDialPolicy(2);
    const harness = makeSettingsContinueHarness(
      requestContext,
      auth,
      retryPolicy,
    );
    const credentialSocketReady = harness.dial.nextSocket();
    const recoverySocketReady = harness.dial.nextSocket();
    act(() =>
      dispatchSettingsContinue(
        harness.rendered,
        "continue-credential-recovery",
      ),
    );
    const credentialSocket = await credentialSocketReady;
    await act(async () => {
      const openWritten = credentialSocket.nextSend();
      credentialSocket.fireOpen();
      const open = await openWritten;
      if (open.kind !== "open") throw new Error("expected the credential OPEN");
      credentialSocket.fireMessage({
        kind: "fatalError",
        details: {
          code: "UNAUTHORIZED",
          reason: "The previous credential was refused",
          retryable: false,
          doorReason: "token_expired",
          incompatibleMethods: null,
          upgradeGuidance: null,
        },
      });
    });

    const recoverySocket = await recoverySocketReady;
    const continueSocketReady = harness.dial.nextSocket();
    act(() => recoverySocket.failDial());
    const continueSocket = await continueSocketReady;
    const finalSocketReady = harness.dial.nextSocket();
    const request = await writeSettingsContinueOnSocket(continueSocket);
    act(() => {
      respondToSettingsContinue(
        { socket: continueSocket, request },
        {
          code: "HOST_SHUTTING_DOWN",
          message: "Host is shutting down",
          retryable: true,
        },
      );
      continueSocket.fireClose(1006, "host stopped after its answer", false);
    });
    const finalSocket = await finalSocketReady;
    act(() => finalSocket.failDial());

    await waitFor(() => {
      expect(vi.mocked(toast).mock.calls).toEqual([
        ["Couldn't start the update.", { id: "host-transport-notice" }],
      ]);
    });
    expect(revalidateExpectedBearer).toHaveBeenCalledOnce();
    expect(harness.dial.createdCount()).toBe(4);
    expect(retryPolicy.sleep).toHaveBeenCalledTimes(2);
    expect(
      continueSocket.sentFrames.filter((frame) => frame.kind === "request"),
    ).toHaveLength(1);
    expect(finalSocket.sentFrames).toEqual([]);
    expect(toast.info).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
    expect(useAppLocalNotificationsStore.getState().orderedIds).toEqual([]);
  });

  it.each([
    ["dial loss then timeout attestation", "dial-first"],
    ["timeout attestation then dial loss", "timeout-first"],
  ] as const)(
    "keeps the neutral Continue outcome across %s after a shutdown answer",
    async (_order, order) => {
      const retryPolicy = settingsRetryableDialPolicy(2);
      const auth: AuthorityBoundAuthRevalidator = {
        revalidateExpectedBearer: vi
          .fn<AuthorityBoundAuthRevalidator["revalidateExpectedBearer"]>()
          .mockResolvedValue("rejected"),
      };
      const harness = makeSettingsContinueHarness(
        createRequestContextFixture({
          origin: "renderer",
          bearerToken: "continue-timeout-bearer",
        }),
        auth,
        retryPolicy,
      );
      const first = await beginSettingsContinueAttempt(
        harness,
        `continue-timeout-${order}`,
      );
      const secondSocketReady = harness.dial.nextSocket();
      act(() => {
        respondToSettingsContinue(first, {
          code: "HOST_SHUTTING_DOWN",
          message: "Host is shutting down",
          retryable: true,
        });
        first.socket.fireClose(1006, "host stopped after its answer", false);
      });
      const secondSocket = await secondSocketReady;

      let finalSocket: SettingsWsSocket;
      if (order === "dial-first") {
        const finalSocketReady = harness.dial.nextSocket();
        act(() => secondSocket.failDial());
        finalSocket = await finalSocketReady;
        await writeSettingsContinueOnSocket(finalSocket);
        act(() => {
          finalSocket.fireMessage({
            kind: "fatalError",
            details: {
              code: "RPC_REQUEST_TIMEOUT",
              reason: "The host confirmed Continue was not admitted",
              retryable: true,
              incompatibleMethods: null,
              upgradeGuidance: null,
            },
          });
        });
      } else {
        const finalSocketReady = harness.dial.nextSocket();
        await writeSettingsContinueOnSocket(secondSocket);
        act(() => {
          secondSocket.fireMessage({
            kind: "fatalError",
            details: {
              code: "RPC_REQUEST_TIMEOUT",
              reason: "The host confirmed Continue was not admitted",
              retryable: true,
              incompatibleMethods: null,
              upgradeGuidance: null,
            },
          });
        });
        finalSocket = await finalSocketReady;
        act(() => finalSocket.failDial());
      }

      await waitFor(() => {
        expect(vi.mocked(toast).mock.calls).toEqual([
          ["Couldn't start the update.", { id: "host-transport-notice" }],
        ]);
      });
      expect(harness.dial.createdCount()).toBe(3);
      expect(
        [first.socket, secondSocket, finalSocket].flatMap((socket) =>
          socket.sentFrames.filter((frame) => frame.kind === "request"),
        ),
      ).toHaveLength(2);
      expect(toast.info).not.toHaveBeenCalled();
      expect(toast.error).not.toHaveBeenCalled();
      expect(useAppLocalNotificationsStore.getState().orderedIds).toEqual([]);
      expect(useDesktopDialogStore.getState().reportIssueAvailable).toBe(true);
      expect(retryPolicy.sleep).toHaveBeenCalledTimes(2);
    },
  );

  it("keeps the neutral Continue outcome across a not-admitted OPEN and a final dial loss", async () => {
    const retryPolicy = settingsRetryableDialPolicy(2);
    const revalidateExpectedBearer = vi
      .fn<AuthorityBoundAuthRevalidator["revalidateExpectedBearer"]>()
      .mockResolvedValue("rejected");
    const auth: AuthorityBoundAuthRevalidator = { revalidateExpectedBearer };
    const harness = makeSettingsContinueHarness(
      createRequestContextFixture({
        origin: "renderer",
        bearerToken: "continue-not-admitted-bearer",
      }),
      auth,
      retryPolicy,
    );
    const first = await beginSettingsContinueAttempt(
      harness,
      "continue-not-admitted-middle",
    );
    const secondSocketReady = harness.dial.nextSocket();
    act(() => {
      respondToSettingsContinue(first, {
        code: "HOST_SHUTTING_DOWN",
        message: "Host is shutting down",
        retryable: true,
      });
      first.socket.fireClose(1006, "host stopped after its answer", false);
    });
    const secondSocket = await secondSocketReady;
    const finalSocketReady = harness.dial.nextSocket();
    await act(async () => {
      const openWritten = secondSocket.nextSend();
      secondSocket.fireOpen();
      expect((await openWritten).kind).toBe("open");
      secondSocket.fireMessage({
        kind: "fatalError",
        details: {
          code: "UNAUTHORIZED",
          reason: "This host is not admitting requests yet",
          retryable: true,
          doorReason: "not_admitted",
          incompatibleMethods: null,
          upgradeGuidance: null,
        },
      });
    });
    const finalSocket = await finalSocketReady;
    act(() => finalSocket.failDial());

    await waitFor(() => {
      expect(vi.mocked(toast).mock.calls).toEqual([
        ["Couldn't start the update.", { id: "host-transport-notice" }],
      ]);
    });
    expect(harness.dial.createdCount()).toBe(3);
    expect(
      first.socket.sentFrames.filter((frame) => frame.kind === "request"),
    ).toHaveLength(1);
    expect(secondSocket.sentFrames).toEqual([
      expect.objectContaining({ kind: "open" }),
    ]);
    expect(finalSocket.sentFrames).toEqual([]);
    expect(revalidateExpectedBearer).not.toHaveBeenCalled();
    expect(toast.info).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
    expect(useAppLocalNotificationsStore.getState().orderedIds).toEqual([]);
    expect(useDesktopDialogStore.getState().reportIssueAvailable).toBe(true);
    expect(retryPolicy.sleep).toHaveBeenCalledTimes(2);
  });
});

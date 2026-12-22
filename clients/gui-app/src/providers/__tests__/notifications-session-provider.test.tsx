import { stableTestHostRequesterForEntry } from "@/lib/host/test-support/stable-host-requester";
import type { SchemaVersion } from "@traycer/protocol/framework/versioned-stream-rpc";
import type { StreamParamsProvider } from "@traycer-clients/shared/host-transport/i-stream-client";
import type { IStreamWebSocketFactory } from "@traycer-clients/shared/host-transport/ws-stream-factory";
import { AUTHENTICATED_USER_FIXTURE_ID } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useContext, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import * as Y from "yjs";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { setAppSuspended } from "@/lib/notifications/notification-presence";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  mockLocalHostEntry,
  mockRemoteHostEntry,
} from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { HostRequestControlFlowError } from "@traycer-clients/shared/host-client/host-request-coordinator";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { acquireHostConnection } from "@traycer-clients/shared/host-client/host-connection-registry";
import type {
  IStreamSession,
  ServerFrameHandler,
  StatusChangeHandler,
  StreamCloseReason,
  StreamFrameEnvelope,
} from "@traycer-clients/shared/host-transport/i-stream-session";
import {
  WsStreamClient,
  type ParamsOf,
  type StreamMethodSupport,
} from "@traycer-clients/shared/host-transport/ws-stream-client";
import {
  completeHandshake,
  makeStubSocketFactory,
  makeStubSocketStreamClient,
  subscribeFrame,
  type StubStreamWebSocket,
} from "@traycer-clients/shared/host-transport/__testing__/stub-stream-socket";
import {
  clientStreamFatalErrorFrameSchema,
  clientStreamOpenFrameSchema,
  hostStreamOpenAckFrameSchema,
} from "@traycer/protocol/framework/stream-ws-protocol";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { stageNotificationPartitionFloors as stageSharedNotificationPartitionFloors } from "./notification-partition-floors";
import { COMPLETE_NOTIFICATION_INDICATORS_REASK_QUIET_MS } from "@/lib/notifications/notification-indicator-cache";
import {
  NOTIFICATION_EVENT_TYPES,
  type NotificationEntry,
} from "@traycer/protocol/notifications/notification-entry";
import {
  hostNotificationsSubscribeClientFrameSchema,
  type HostNotificationEntry,
  type HostNotificationEntryV28,
  type HostNotificationsCloudFeedRow,
  type HostNotificationsCloudFeedRowV112,
  type HostNotificationsCloudFeedRowV17,
  type HostNotificationsIndicatorStateResponse,
  type HostNotificationsMarkReadRequest,
  type HostNotificationsSubscribeClientFrame,
} from "@traycer/protocol/host/notifications/contracts";
import {
  hostStreamRpcRegistry,
  type HostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
import {
  NOTIFICATIONS_ARRAY_KEY,
  createNotificationRoomEntryMap,
  type NotificationRoomEntryMap,
} from "@traycer/protocol/notifications/notification-room";
import type { NotificationNavigate } from "@/lib/notifications";
import {
  HOST_STREAM_REOPEN_INITIAL_BACKOFF_MS,
  HOST_STREAM_REOPEN_MAX_BACKOFF_MS,
} from "@traycer-clients/shared/host-client/host-connection-reconnect-engine";
import { remoteAwareOwnerIdentityKey } from "@/lib/host/transport-key";
import type { HostStreamClientBinding } from "@/hooks/host/use-host-stream-client-for";
import type { NotificationShow } from "@/hooks/notifications/use-notifications";
import type { NotificationShowOutcome } from "@traycer-clients/shared/platform/runner-host";
import { NO_TRANSPORT_EVIDENCE } from "@traycer-clients/shared/host-selection/transport-evidence";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { resetStreamMethodSupportMemo } from "@traycer-clients/shared/host-transport/stream-method-support-registry";

interface HostState {
  id: string | null;
  client: HostClient<HostRpcRegistry> | null;
  /**
   * The APP-WIDE client, which per G8 is a different machine from the
   * notification host whenever a tab is bound to a remote one. Left `null` by
   * default so every existing case keeps seeing one client; a case that needs
   * the two to disagree sets it, and `useHostClient()` follows it.
   */
  appWideClient: HostClient<HostRpcRegistry> | null;
  /** Clients for hosts addressed by an explicit id (an indicator read of a
   * host the notification feed is not served from). */
  clientsById: Map<string, HostClient<HostRpcRegistry>>;
}

interface StreamState {
  client: WsStreamClient<HostStreamRpcRegistry> | null;
  cloudClient: WsStreamClient<HostStreamRpcRegistry> | null;
  feedStatusEvents: Array<{
    readonly status: Parameters<StatusChangeHandler>[0];
    readonly reason: Parameters<StatusChangeHandler>[1];
  }>;
  cloudFeedSupport: StreamMethodSupport | null;
  notificationsRoomSupport: StreamMethodSupport | null;
  useClientSupport: boolean;
}

/**
 * Drives `useNotificationsServingHostEntry`'s fallback selection independent
 * of `hostState` (the LOCAL host). `hasLocalHost: null` means "no
 * `RunnerHostProvider` in the tree", which is the default every case here
 * starts from - the local-host path must behave identically under it.
 * `boundHostId` stands in for `useAddressableHostId()`, which is what a
 * relay-only shell's serving host resolves through.
 */
interface ServingHostFallbackState {
  hasLocalHost: boolean | null;
  boundHostId: string | null;
}

const hostState = vi.hoisted<HostState>(() => ({
  id: "host-a",
  client: null,
  appWideClient: null,
  clientsById: new Map(),
}));
const streamState = vi.hoisted<StreamState>(() => ({
  client: null,
  cloudClient: null,
  feedStatusEvents: [],
  cloudFeedSupport: null,
  notificationsRoomSupport: "supported",
  useClientSupport: false,
}));
const servingHostFallbackState = vi.hoisted<ServingHostFallbackState>(() => ({
  hasLocalHost: null,
  boundHostId: null,
}));

/**
 * Forces `useHostStreamClientBindingFor`'s mocked owner identity away from
 * the value the real formula would compute for the entry under test - the
 * one lever a test needs to reproduce a binding that has not caught up with
 * a serving-host change yet. `null` ("no override") is the default: every
 * case that never touches this field gets the real, drift-proof formula.
 */
interface StreamBindingOverrideState {
  ownerIdentity: string | null;
}

const streamBindingOverrideState = vi.hoisted<StreamBindingOverrideState>(
  () => ({ ownerIdentity: null }),
);

const otherOriginTestState = vi.hoisted(() => ({
  enabled: false,
  entries: undefined as ReadonlyArray<HostDirectoryEntry> | undefined,
  reachability: "reachable" as "reachable" | "unreachable",
  lease: null as { readonly status: "dead" } | null,
  version: null as SchemaVersion | null,
  versionAfterStart: { major: 1, minor: 9 },
}));

const mockAuth = {
  onChange: vi.fn((_handler: (status: string) => void) => ({
    dispose: vi.fn(),
  })),
  revalidateCurrentContext: vi.fn(() => Promise.resolve(null)),
};

// The merged-notification actions this provider mounts address the LOCAL
// notification host. The real hook resolves that through `useHostClientFor`,
// which reaches the host runtime provider this suite does not mount - so it is
// stubbed to the same client the streams here are opened on.
vi.mock("@/hooks/notifications/use-notification-host", () => ({
  useNotificationResolveHostId: () => hostState.id,
  useNotificationResolveHost: () => ({
    hostId: hostState.id,
    client: hostState.client,
  }),
}));

vi.mock("@/lib/host", () => ({
  useHostBinding: () => null,
  useHostClient: () => hostState.appWideClient ?? hostState.client,
  // The SPINE, a separate export.
  useHostRuntimeClient: () => hostState.client,
  useAuthService: () => mockAuth,
}));

// Feed-mode capability now reads the EXPLICIT client the provider opened its
// streams on, so the `For` variants take that client as an argument instead of
// reaching for the app-wide binding. The app-wide pair is still exported for
// the surfaces that legitimately use it, so both stay mocked here.
vi.mock("@/lib/host/stream-runtime-context", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/host/stream-runtime-context")>();
  return {
    ...actual,
    useStreamMethodSupport: (method: keyof HostStreamRpcRegistry & string) => {
      const liveSupport = actual.useStreamMethodSupportFor(
        streamState.useClientSupport ? streamState.client : null,
        method,
      );
      if (streamState.useClientSupport) return liveSupport;
      if (method === "notifications.subscribe") {
        return streamState.notificationsRoomSupport;
      }
      return streamState.cloudFeedSupport;
    },
    useStreamMethodSchemaVersion: (
      method: keyof HostStreamRpcRegistry & string,
    ) => {
      const liveVersion = actual.useStreamMethodSchemaVersionFor(
        streamState.useClientSupport ? streamState.client : null,
        method,
      );
      if (streamState.useClientSupport) return liveVersion;
      return { major: 1, minor: 2 };
    },
    useStreamMethodSupportFor: (
      client: WsStreamClient<HostStreamRpcRegistry> | null,
      method: keyof HostStreamRpcRegistry & string,
    ) => {
      const liveSupport = actual.useStreamMethodSupportFor(client, method);
      if (streamState.useClientSupport) return liveSupport;
      if (
        otherOriginTestState.enabled &&
        method === "host.notifications.feed.subscribe"
      ) {
        return otherOriginTestState.version === null ? "unknown" : "supported";
      }
      if (method === "notifications.subscribe") {
        return streamState.notificationsRoomSupport;
      }
      return streamState.cloudFeedSupport;
    },
    useStreamMethodSchemaVersionFor: (
      client: WsStreamClient<HostStreamRpcRegistry> | null,
      method: keyof HostStreamRpcRegistry & string,
    ) => {
      const liveVersion = actual.useStreamMethodSchemaVersionFor(
        client,
        method,
      );
      if (streamState.useClientSupport) {
        return liveVersion;
      }
      if (otherOriginTestState.enabled) return otherOriginTestState.version;
      return { major: 1, minor: 2 };
    },
  };
});

vi.mock("@/hooks/host/use-pool-tier", () => ({
  useRoutedStreamClient: (
    _method: string,
    surfaceHostId: string | null,
    surfaceClient: WsStreamClient<HostStreamRpcRegistry> | null,
  ) => ({
    client: streamState.cloudClient ?? surfaceClient,
    peerHostId: surfaceHostId,
  }),
}));

// Per the G8 decision the provider binds to the LOCAL host, not the app-wide
// active one, so these two hooks replace `useAddressableHostId` +
// `useWsStreamClient` as the harness's steering wheel. The `hostState.id` /
// `streamState.client` pair keeps its old meaning: `id === null` means "no
// local host", and assigning a NEW `streamState.client` object is what the
// provider reads as a respawn that must teardown and reopen.
const reactiveLocalEntries = new Map<string, HostDirectoryEntry>();
vi.mock("@/hooks/host/use-reactive-local-host-entry", () => ({
  useReactiveLocalHostEntry: (): HostDirectoryEntry | null => {
    if (hostState.id === null) return null;
    let entry = reactiveLocalEntries.get(hostState.id);
    if (entry === undefined) {
      entry = { ...mockLocalHostEntry, hostId: hostState.id };
      reactiveLocalEntries.set(hostState.id, entry);
    }
    return entry;
  },
}));

vi.mock("@/hooks/host/use-host-stream-client-for", async () => {
  // Dynamic import (not a top-level static one): `vi.mock` factories run
  // before the module's own imports are evaluated, so reaching the real
  // key-computation function has to go through `await import(...)` here
  // rather than a normal `import` binding. Keeps this mock's transport key
  // in lockstep with the production formula instead of hand-rolling it.
  const { remoteAwareOwnerIdentityKey: computeOwnerIdentityKey } =
    await import("@/lib/host/transport-key");
  const binding = (
    target: HostDirectoryEntry | null,
  ): HostStreamClientBinding | null => {
    if (target === null || streamState.client === null) return null;
    const ownerIdentity =
      streamBindingOverrideState.ownerIdentity ??
      computeOwnerIdentityKey(
        target,
        hostState.client === null
          ? null
          : hostState.client.getRequestContextUserId(),
      );
    if (ownerIdentity === null) return null;
    return {
      client: streamState.client,
      transportKey: ownerIdentity,
      // Lease no-ops: this suite never hands the client to a consumer that
      // outlives the owning hook instance, so the pin count is irrelevant.
      pin: () => {},
      unpin: () => {},
    };
  };
  return {
    useHostStreamClientBindingFor: binding,
    useHostStreamClientBindingWithDemand: binding,
  };
});

// Backs `useNotificationsServingHostEntry`'s relay-only fallback: `null`
// stands for "no `RunnerHostProvider`", which the hook treats as
// local-capable so an undeclared shell never silently acquires the fallback.
// The shell's suspend/resume signals the provider listens to come from a real
// `MockRunnerHost`, so a case raises them through its own emitters.
const shellSignals = new MockRunnerHost({
  signInUrl: "https://auth.example/sign-in",
  authnBaseUrl: "https://auth.example",
  localHost: null,
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: undefined,
});

vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHostOrNull: () =>
    servingHostFallbackState.hasLocalHost === null
      ? null
      : {
          hasLocalHost: servingHostFallbackState.hasLocalHost,
          onSystemSuspended: (
            handler: Parameters<MockRunnerHost["onSystemSuspended"]>[0],
          ) => shellSignals.onSystemSuspended(handler),
          onSystemResumed: (
            handler: Parameters<MockRunnerHost["onSystemResumed"]>[0],
          ) => shellSignals.onSystemResumed(handler),
        },
}));

vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () => servingHostFallbackState.boundHostId,
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) =>
    hostId === null
      ? hostState.client
      : (hostState.clientsById.get(hostId) ?? null),
  useHostDirectoryEntryForHostId: (hostId: string) =>
    otherOriginTestState.entries?.find((entry) => entry.hostId === hostId) ??
    null,
}));

vi.mock("@/hooks/host/use-host-directory-reading", () => ({
  useHostDirectoryReading: () => ({ entries: otherOriginTestState.entries }),
}));

vi.mock("@/hooks/agent/use-host-reachability", () => ({
  useHostReachability: () => ({ status: otherOriginTestState.reachability }),
}));

vi.mock("@/hooks/host/use-host-lease", () => ({
  useHostLease: () => otherOriginTestState.lease,
}));

vi.mock("@/hooks/host/use-host-client-for", () => ({
  useHostClientFor: (target: HostDirectoryEntry | null) =>
    target === null || hostState.client === null
      ? null
      : stableTestHostRequesterForEntry(hostState.client, target),
}));

vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: (hostId: string) => {
    if (hostId.length === 0) return null;
    return { ...mockLocalHostEntry, hostId };
  },
}));

const showNotificationMock = vi.hoisted(() =>
  vi.fn<NotificationShow>(() =>
    Promise.resolve<NotificationShowOutcome>("presented"),
  ),
);

vi.mock("@/hooks/notifications/use-notifications", () => ({
  useNotificationShow: () => showNotificationMock,
}));

const activateMock = vi.hoisted(() =>
  vi.fn<
    (input: {
      readonly payload: { readonly kind: string };
      readonly receivedAt: number;
      readonly feedId: string | null;
      readonly onResult: ((outcome: "success" | "failure") => void) | null;
    }) => void
  >(),
);
const notificationNavigateMock = vi.hoisted(() =>
  vi.fn(() => Promise.resolve()),
);
const activationHookState = vi.hoisted<{
  navigate: NotificationNavigate | null;
}>(() => ({ navigate: null }));
const markAsReadMock = vi.hoisted(() => vi.fn<(feedId: string) => void>());
const lastHostDisplay = vi.hoisted(() => ({
  originHostId: null as string | null,
  onToastClick: null as
    | ((row: {
        readonly feedId: string;
        readonly payload: { readonly kind: string } | null;
        readonly createdAt: number;
      }) => void)
    | null,
}));

vi.mock("@/hooks/notifications/use-notification-activation", () => ({
  useNotificationActivationWithNavigate: (navigate: NotificationNavigate) => {
    activationHookState.navigate = navigate;
    return {
      activate: activateMock,
      pendingFeedId: null,
    };
  },
}));

vi.mock("@/stores/notifications/merged-notifications", async (importActual) => {
  const actual =
    await importActual<
      typeof import("@/stores/notifications/merged-notifications")
    >();
  return {
    ...actual,
    useNotificationReadActions: () => ({
      markAsRead: markAsReadMock,
      // Cloud view-consumption fan-out. These cases never reach it (jsdom
      // reports the document blurred, so the locally-read focus signal stays
      // null), but the provider holds a reference to it - leaving it off the
      // mock would make any future focus stub here a TypeError, not a
      // behaviour change.
      markEntityAsRead: vi.fn(),
    }),
  };
});

vi.mock("@/lib/notifications/notification-display", async (importActual) => {
  const actual =
    await importActual<
      typeof import("@/lib/notifications/notification-display")
    >();
  return {
    ...actual,
    // The real function is async; the provider attaches a rejection handler
    // to its promise, so the stub must resolve rather than return nothing.
    displayHostChannelEmission: (
      _entries: unknown,
      target: {
        readonly onToastClick: (row: {
          readonly feedId: string;
          readonly payload: { readonly kind: string } | null;
          readonly createdAt: number;
        }) => void;
      },
      originHostId: string | null,
    ): Promise<void> => {
      lastHostDisplay.originHostId = originHostId;
      lastHostDisplay.onToastClick = target.onToastClick;
      return Promise.resolve();
    },
  };
});

import { NotificationsSessionProvider as RoutedNotificationsSessionProvider } from "@/providers/notifications-session-provider";
import { __setNotificationsStreamFactoryForTests } from "@/providers/notifications-stream-factory-override";
import { NotificationsBell } from "@/components/notifications/notifications-bell";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  __resetNotificationsStoreForTests,
  useNotificationsStore,
} from "@/stores/notifications/notifications-store";
import {
  __resetHostNotificationsStoreForTests,
  useHostNotificationsStore,
} from "@/stores/notifications/host-notifications-store";
import {
  cloudNotificationFeedId,
  useCloudNotificationsStore,
} from "@/stores/notifications/cloud-notifications-store";
import {
  emitTerminalCrashedNotification,
  useAppLocalNotificationsStore,
} from "@/stores/notifications/app-local-notifications-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { makeOpenableNodeRef } from "@/stores/epics/canvas/types";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import {
  notificationFeedReplicaAddress,
  notificationFeedReplicaService,
} from "@/lib/view-replica/notification-feed-replica";
import { viewReplicaStore } from "@/lib/view-replica/view-replica-store";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import { selectNotificationIndicatorState } from "@/stores/notifications/notification-indicator-state";
import { useNotificationIndicators } from "@/hooks/notifications/use-notification-indicators-query";
import { useNotificationsPopoverStore } from "@/stores/notifications/notifications-popover-store";
import {
  __resetAgentActivityStoreForTests,
  __setAgentActivityStateForTests,
  getEpicAgentActivity,
  useAgentActivityStore,
} from "@/stores/agent-activity-store";
import { NotificationConsumptionContext } from "@/components/notifications/notification-consumption-context";
import {
  useNotificationFeedMode,
  useNotificationFeedModeSettling,
} from "@/lib/notifications/notification-feed-mode";
import { OtherOriginCopyDeltaStreams } from "@/providers/other-origin-copy-delta-streams";
import { __resetOriginStreamNotServedForTests } from "@/stores/notifications/origin-stream-not-served";
import {
  recordNegotiatedStreamMethodVersions,
  resetNegotiatedStreamVersions,
} from "@traycer-clients/shared/host-transport/negotiated-stream-version-registry";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { TEST_CLIENT_IDENTITY } from "@traycer-clients/shared/test-fixtures/client-identity";

function NotificationsSessionProvider(props: {
  readonly children: ReactNode;
}): ReactNode {
  return (
    <RoutedNotificationsSessionProvider navigate={notificationNavigateMock}>
      {props.children}
    </RoutedNotificationsSessionProvider>
  );
}

function NotificationFeedModeProbe(): ReactNode {
  const mode = useNotificationFeedMode();
  const settling = useNotificationFeedModeSettling();
  return (
    <output data-testid="notification-feed-mode">{`${mode}:${settling}`}</output>
  );
}

interface StubSocketHarness {
  readonly factory: IStreamWebSocketFactory;
  readonly sockets: StubStreamWebSocket[];
}

function makeDistinctHostStreamClient(
  socketFactory: IStreamWebSocketFactory,
  hostId: string,
): WsStreamClient<HostStreamRpcRegistry> {
  const context = createRequestContextFixture({
    origin: "renderer",
    bearerToken: "token",
  });
  return new WsStreamClient({
    clientIdentity: TEST_CLIENT_IDENTITY,
    registry: hostStreamRpcRegistry,
    endpoint: () => ({ ...mockLocalHostEntry, hostId }),
    hostId,
    bearer: () => context.credentials,
    userId: context.identity.userId,
    auth: null,
    clock: null,
    hostCredentialMint: null,
    onHostCredentialState: null,
    evidence: NO_TRANSPORT_EVIDENCE,
    webSocketFactory: socketFactory,
    dialTimeoutMs: 1_000,
    openAckTimeoutMs: 1_000,
    pingIntervalMs: 25_000,
    pongTimeoutMs: 50_000,
    initialBackoffMs: 10,
    maxBackoffMs: 1_000,
  });
}

function trackNotificationFeedSessionStatuses(
  client: WsStreamClient<HostStreamRpcRegistry>,
): void {
  const subscribe = client.subscribeWithParamsProvider.bind(client);
  vi.spyOn(client, "subscribeWithParamsProvider").mockImplementation(
    (method, paramsProvider) => {
      const session = subscribe(method, paramsProvider);
      if (method !== "host.notifications.feed.subscribe") return session;
      const onStatusChange = session.onStatusChange.bind(session);
      vi.spyOn(session, "onStatusChange").mockImplementation((handler) => {
        onStatusChange((status, reason, retryCause, continuity) => {
          streamState.feedStatusEvents.push({ status, reason });
          handler(status, reason, retryCause, continuity);
        });
      });
      return session;
    },
  );
}

function socketMethod(socket: StubStreamWebSocket): string {
  const frame = subscribeFrame(socket);
  return typeof frame.method === "string" ? frame.method : "";
}

function acknowledgeSocketWithout(
  socket: StubStreamWebSocket,
  omittedMethods: readonly string[],
): void {
  socket.fireOpen();
  const open = clientStreamOpenFrameSchema.parse(
    JSON.parse(socket.textSent[0] ?? "null"),
  );
  const manifest = { ...open.manifest };
  for (const method of omittedMethods) delete manifest[method];
  socket.fireText(
    hostStreamOpenAckFrameSchema.parse({ kind: "openAck", manifest }),
  );
}

const FEED_METHOD = "host.notifications.feed.subscribe";
const CLOUD_FEED_METHOD = "host.notifications.cloudFeed.subscribe";

/** A socket the client still drives: a torn-down one has its handlers detached. */
function isCurrentSocket(socket: StubStreamWebSocket): boolean {
  return socket.onopen !== null && socket.onmessage !== null;
}

/** The live, acknowledged session socket of `method`; never a historical one. */
function currentFeedSocket(
  harness: StubSocketHarness,
  method: string,
): StubStreamWebSocket {
  const socket = harness.sockets.find(
    (candidate) =>
      isCurrentSocket(candidate) &&
      candidate.textSent.length >= 2 &&
      socketMethod(candidate) === method,
  );
  if (socket === undefined) throw new Error(`No current socket for ${method}`);
  return socket;
}

const INCOMPATIBLE_REFUSAL = clientStreamFatalErrorFrameSchema.parse({
  kind: "fatalError",
  details: {
    code: "INCOMPATIBLE",
    reason: "The host refuses this client",
    incompatibleMethods: null,
    upgradeGuidance: null,
  },
});

async function advanceClock(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/** A dial no session has acknowledged or refused yet. */
function pendingDials(harness: StubSocketHarness): StubStreamWebSocket[] {
  return harness.sockets.filter(
    (socket) => isCurrentSocket(socket) && socket.textSent.length === 0,
  );
}

/** Refuses a dial before any acknowledgement, as a host refusing the client at admission. */
function refuseDialBeforeAcknowledgement(socket: StubStreamWebSocket): void {
  act(() => socket.fireOpen());
  clientStreamOpenFrameSchema.parse(JSON.parse(socket.textSent[0] ?? "null"));
  act(() => socket.fireText(INCOMPATIBLE_REFUSAL));
}

function feedRefusalCount(): number {
  return streamState.feedStatusEvents.filter(
    ({ status, reason }) =>
      status === "closed" &&
      reason?.kind === "fatalError" &&
      reason.details.code === "INCOMPATIBLE",
  ).length;
}

function expectFeedMode(expected: string): void {
  expect(screen.getByTestId("notification-feed-mode").textContent).toBe(
    expected,
  );
}

async function seedCachedCloudFeedVersion(accountId: string): Promise<void> {
  const replicaAddress = notificationFeedReplicaAddress(
    accountId,
    mockLocalHostEntry.hostId,
  );
  if (replicaAddress === null) {
    throw new Error("Expected the serving host's replica address");
  }
  await viewReplicaStore.warm(accountId);
  viewReplicaStore.write(
    notificationFeedReplicaService,
    replicaAddress,
    {
      rows: [],
      summary: { totalCount: 0, unreadCount: 0, attentionCount: 0 },
      cloudFeedVersion: { major: 1, minor: 2 },
    },
    { observedAt: Date.now(), sourceGeneration: 1 },
  );
}

async function renderRealFeedModeClient(options: {
  readonly separateCloudTransport?: boolean;
  readonly withoutCachedCloudFeed?: boolean;
}): Promise<{
  readonly factory: StubSocketHarness;
  readonly client: WsStreamClient<HostStreamRpcRegistry>;
  readonly cloudFactory: StubSocketHarness;
  readonly cloudClient: WsStreamClient<HostStreamRpcRegistry>;
}> {
  const accountId = `feed-mode-real-${Date.now()}-${Math.random()}`;
  const factory = makeStubSocketFactory();
  const client = makeStubSocketStreamClient(factory.factory);
  trackNotificationFeedSessionStatuses(client);
  const cloudFactory = options.separateCloudTransport
    ? makeStubSocketFactory()
    : factory;
  const cloudClient = options.separateCloudTransport
    ? makeDistinctHostStreamClient(cloudFactory.factory, "cloud-feed-peer")
    : client;
  const queryClient = new QueryClient();
  hostState.id = mockLocalHostEntry.hostId;
  streamState.client = client;
  streamState.cloudClient = options.separateCloudTransport ? cloudClient : null;
  streamState.useClientSupport = true;
  if (options.withoutCachedCloudFeed !== true) {
    await seedCachedCloudFeedVersion(accountId);
  }
  render(
    <QueryClientProvider client={queryClient}>
      <NotificationsSessionProvider>
        <NotificationFeedModeProbe />
      </NotificationsSessionProvider>
    </QueryClientProvider>,
  );
  act(() => {
    resetAuth("signed-in", accountId, "alice@example.com");
  });
  // The bootstrap local feed is disposed when its ACK selects mixed mode.
  // Acknowledge the new sessions too, including the computer in a split setup.
  const transports =
    cloudFactory === factory ? [factory] : [factory, cloudFactory];
  const pending = () => transports.flatMap(pendingDials);
  await waitFor(() => expect(pending().length).toBeGreaterThan(0));
  act(() => {
    for (const socket of pending()) completeHandshake(socket);
  });
  await waitFor(() => expectFeedMode("cloud:false"));
  await waitFor(() => {
    for (const transport of transports) {
      expect(pendingDials(transport).length).toBeGreaterThan(0);
    }
  });
  act(() => {
    for (const socket of pending()) completeHandshake(socket);
  });
  currentFeedSocket(factory, FEED_METHOD);
  currentFeedSocket(cloudFactory, CLOUD_FEED_METHOD);
  return { factory, client, cloudFactory, cloudClient };
}

interface ControlledStream {
  closeCount: number;
}

class MockStreamSession implements IStreamSession {
  private serverFrameHandler: ServerFrameHandler | null = null;
  private statusChangeHandler: StatusChangeHandler | null = null;
  readonly clientFrames: HostNotificationsSubscribeClientFrame[] = [];
  closeCount = 0;
  requestReconnectCount = 0;
  /**
   * The `open` request this session was subscribed with - set by
   * `MockWsStreamClient.subscribe` right after construction. Lets a case
   * assert the PLANE a lane actually opened with (`{}` vs
   * `{ plane: "local-only" }`), not just that its method name appears in
   * `subscribedMethods` - the method name alone cannot distinguish a
   * local-only open from one that left the plane to the host.
   */
  openParams: unknown = undefined;

  sendClientFrame(envelope: StreamFrameEnvelope): void {
    this.clientFrames.push(
      hostNotificationsSubscribeClientFrameSchema.parse(envelope),
    );
  }

  onServerFrame(handler: ServerFrameHandler): void {
    this.serverFrameHandler = handler;
  }

  onStatusChange(handler: StatusChangeHandler): void {
    this.statusChangeHandler = handler;
  }

  /** Never negotiates: this fake exercises no version-dependent path. */
  getNegotiatedSchemaVersion(): SchemaVersion | null {
    return null;
  }

  hasSentOpenRequest(): boolean {
    return false;
  }
  requestReconnect(): void {
    this.requestReconnectCount += 1;
  }

  close(): void {
    this.closeCount += 1;
  }

  emitServerFrame(envelope: StreamFrameEnvelope): void {
    this.serverFrameHandler?.(envelope, null);
  }

  emitBinaryServerFrame(
    envelope: StreamFrameEnvelope,
    binaryPayload: Uint8Array,
  ): void {
    this.serverFrameHandler?.(envelope, binaryPayload);
  }

  emitOpen(): void {
    this.statusChangeHandler?.("open", null, null, null);
  }

  emitStatus(status: "connecting" | "open" | "closed" | "reconnecting"): void {
    this.statusChangeHandler?.(status, null, null, null);
  }

  emitClosed(reason: StreamCloseReason): void {
    this.statusChangeHandler?.("closed", reason, null, null);
  }
}

class MockWsStreamClient extends WsStreamClient<HostStreamRpcRegistry> {
  readonly subscribedMethods: string[] = [];
  private readonly sessionsByMethod = new Map<string, MockStreamSession[]>();
  private readonly openedSessions: MockStreamSession[] = [];

  constructor() {
    super({
      clientIdentity: TEST_CLIENT_IDENTITY,
      registry: hostStreamRpcRegistry,
      // This endpoint resolves no host, so there is none to name.
      hostId: null,
      endpoint: () => null,
      bearer: () => null,
      userId: AUTHENTICATED_USER_FIXTURE_ID,
      auth: null,
      clock: null,
      hostCredentialMint: null,
      onHostCredentialState: null,
      evidence: NO_TRANSPORT_EVIDENCE,
      webSocketFactory: {
        create: () => {
          throw new Error("MockWsStreamClient should not open a websocket");
        },
      },
      dialTimeoutMs: 1_000,
      openAckTimeoutMs: 1_000,
      pingIntervalMs: 25_000,
      pongTimeoutMs: 50_000,
      initialBackoffMs: 10,
      maxBackoffMs: 1_000,
    });
  }

  /** Every version a subscribe PINNED, in order; `null` for a plain one. */
  readonly subscribedVersions: Array<SchemaVersion | null> = [];

  override subscribe<Method extends keyof HostStreamRpcRegistry & string>(
    method: Method,
    params: ParamsOf<HostStreamRpcRegistry, Method>,
  ): IStreamSession {
    return this.record(method, params, null);
  }

  /**
   * MUST be overridden, not inherited.
   *
   * This mock subclasses the REAL `WsStreamClient`, so an un-overridden
   * `subscribeAtVersion` runs the real implementation and dies on the
   * `webSocketFactory` guard above. The failure then presents as the stream
   * simply never being subscribed - which is indistinguishable from the
   * feature being off, and is exactly how a selector-pinning production change
   * reads as "activity never opens" in five unrelated-looking cases.
   */
  override subscribeAtVersion<
    Method extends keyof HostStreamRpcRegistry & string,
  >(
    method: Method,
    schemaVersion: SchemaVersion,
    params: ParamsOf<HostStreamRpcRegistry, Method>,
  ): IStreamSession {
    const session = this.record(method, params, schemaVersion);
    if (otherOriginTestState.enabled && otherOriginTestState.version === null) {
      otherOriginTestState.version = otherOriginTestState.versionAfterStart;
    }
    return session;
  }

  /** Overridden for the same reason; the params are read once, as at
   * `@1.9`. */
  override subscribeWithParamsProvider<
    Method extends keyof HostStreamRpcRegistry & string,
  >(
    method: Method,
    paramsProvider: StreamParamsProvider<HostStreamRpcRegistry, Method>,
  ): IStreamSession {
    return this.record(method, paramsProvider(null), null);
  }

  private record<Method extends keyof HostStreamRpcRegistry & string>(
    method: Method,
    params: ParamsOf<HostStreamRpcRegistry, Method>,
    schemaVersion: SchemaVersion | null,
  ): IStreamSession {
    const session = new MockStreamSession();
    session.openParams = params;
    this.subscribedMethods.push(method);
    this.subscribedVersions.push(schemaVersion);
    this.openedSessions.push(session);
    const sessions = this.sessionsByMethod.get(method) ?? [];
    sessions.push(session);
    this.sessionsByMethod.set(method, sessions);
    return session;
  }

  get session(): MockStreamSession {
    const session = this.openedSessions.at(-1);
    if (session === undefined) throw new Error("No stream session is open");
    return session;
  }

  sessionFor(method: keyof HostStreamRpcRegistry & string): MockStreamSession {
    const session = this.sessionsByMethod.get(method)?.at(-1);
    if (session === undefined) {
      throw new Error(`No stream session is open for ${method}`);
    }
    return session;
  }

  /**
   * Every session opened for `method`, oldest first. `sessionFor` above only
   * ever answers "the newest one" - insufficient for a lane that closes and
   * reopens under a NEW plane within one test (the unverified<->signed-in
   * demotion/regain edges), where a case needs to pin the OLD session's
   * close count independently of the new session that immediately replaces
   * it in `sessionsByMethod`'s tail slot.
   */
  sessionsFor(
    method: keyof HostStreamRpcRegistry & string,
  ): MockStreamSession[] {
    return this.sessionsByMethod.get(method) ?? [];
  }
}

function resetAuth(
  status: "signed-out" | "signing-in" | "signed-in",
  userId: string | null,
  email: string | null,
): void {
  if (status === "signed-in" && userId !== null && email !== null) {
    useAuthStore.setState({
      status,
      profile: { userId, userName: userId, email },
      contextMetadata: { userId, username: userId },
      // Tier is deliberately irrelevant to feed selection. Most cases in
      // this suite pin the methodless-host fallback configured in beforeEach.
      subscriptionStatus: "FREE",
    });
    return;
  }
  useAuthStore.setState({
    status,
    profile: null,
    contextMetadata: null,
    subscriptionStatus: null,
  });
}

/**
 * `resetAuth` only spans the three statuses it predates - `unverified` is
 * new. Rather than widen its signature (and every existing call site's
 * literal-union inference along with it), this mirrors what `resetAuth` does
 * for `signed-in` through the store's own `setUnverifiedSession` reducer: the
 * same identity pair, but landing `status: "unverified"` with no
 * `subscriptionStatus` / `shareableTeams`, exactly as the production
 * "stored session, no held cloud verdict" path does.
 */
function resetAuthUnverified(userId: string, email: string): void {
  useAuthStore
    .getState()
    .setUnverifiedSession(
      { userId, userName: userId, email },
      { userId, username: userId },
    );
}

function invitedEntry(id: string, epicId: string): NotificationEntry {
  return {
    id,
    createdAt: 1,
    readAt: null,
    event: {
      kind: NOTIFICATION_EVENT_TYPES.INVITED,
      epicId,
      actorName: "Alice",
    },
  };
}

function appendEntry(entry: NotificationEntry): void {
  const doc = useNotificationsStore.getState().doc;
  const arr = doc.getArray<NotificationRoomEntryMap>(NOTIFICATIONS_ARRAY_KEY);
  doc.transact(() => {
    arr.push([createNotificationRoomEntryMap(entry)]);
  }, "stream");
}

function hostEntry(input: {
  readonly id: string;
  readonly epicId: string;
  readonly chatId: string | null;
  readonly severity: "done" | "failure" | "needs_action";
}): HostNotificationEntry {
  if (input.severity === "needs_action") {
    if (input.chatId === null) {
      throw new Error("Interview notification fixtures require a chat.");
    }
    return {
      id: input.id,
      updatedAt: 1,
      readAt: null,
      kind: "interview.requested",
      sourceRef: input.id,
      severity: input.severity,
      outcome: null,
      resolvedAt: null,
      epicId: input.epicId,
      chatId: input.chatId,
      payload: { epicId: input.epicId, chatId: input.chatId },
    };
  }
  return {
    id: input.id,
    updatedAt: 1,
    readAt: null,
    kind: "agent.stopped",
    sourceRef: input.id,
    severity: input.severity,
    outcome: "completed",
    epicId: input.epicId,
    chatId: input.chatId,
    payload:
      input.chatId === null
        ? { epicId: input.epicId, outcome: "completed" }
        : {
            epicId: input.epicId,
            chatId: input.chatId,
            outcome: "completed",
          },
  };
}

function cloudRow(
  entryId: string,
  createdAt: number,
): HostNotificationsCloudFeedRow {
  return {
    entryId,
    originHostId: "host-a",
    coalesceKey: "agent.stopped:chat-cloud",
    entry: {
      id: entryId,
      updatedAt: createdAt,
      readAt: null,
      kind: "agent.stopped",
      sourceRef: entryId,
      severity: "done",
      outcome: "completed",
      epicId: "epic-cloud",
      chatId: "chat-cloud",
      payload: {
        kind: "chat",
        epicId: "epic-cloud",
        chatId: "chat-cloud",
        taskTitle: "Cloud epic",
        agentName: "Cloud chat",
        outcome: "completed",
      },
    },
    presentation: { epicTitle: "Cloud epic", chatTitle: "Cloud chat" },
  };
}

function cloudRequestRow(input: {
  readonly entryId: string;
  readonly requestId: string;
  readonly updatedAt: number;
  readonly originHostId: string;
  readonly chatId: string;
}): Omit<HostNotificationsCloudFeedRowV112, "entry"> & {
  readonly entry: Extract<HostNotificationEntryV28, { kind: "request.opened" }>;
} {
  const { entryId, requestId, updatedAt, originHostId, chatId } = input;
  return {
    entryId,
    originHostId,
    coalesceKey: `request.opened:${chatId}:${requestId}`,
    entry: {
      id: `request.opened:${chatId}:${requestId}`,
      updatedAt,
      readAt: null,
      kind: "request.opened",
      sourceRef: requestId,
      severity: "needs_action",
      outcome: null,
      resolvedAt: null,
      epicId: "epic-cloud",
      chatId,
      payload: {
        kind: "agent_request",
        epicId: "epic-cloud",
        chatId,
        chatTitle: "Cloud chat",
        taskTitle: "Cloud epic",
        requestId,
        requestKind: "input",
      },
    },
    presentation: { epicTitle: "Cloud epic", chatTitle: "Cloud chat" },
  };
}

/** Cloud mode with a copy shown and the lane down, and `entries` in the
 * directory: the outage other-origin streams open for. */
function beginHostBOutage(entries: ReadonlyArray<HostDirectoryEntry>): void {
  otherOriginTestState.enabled = true;
  otherOriginTestState.entries = entries;
  useCloudNotificationsStore.getState().applySnapshot({
    rows: [],
    summary: { totalCount: 0, unreadCount: 0, attentionCount: 0 },
    version: 7,
  });
  useCloudNotificationsStore.getState().setConnectionState("reconnecting");
}

/** What a handshake with host-b records for `feed.subscribe`. */
function recordHostBFeedVersion(version: SchemaVersion): void {
  recordNegotiatedStreamMethodVersions(
    "host-b",
    new Map([["host.notifications.feed.subscribe", version]]),
  );
}

/** host-b as a remote computer, whose transport identity names its key. */
function remoteHostB(publicKey: string): RemoteHostDirectoryEntry {
  return {
    ...mockRemoteHostEntry,
    hostId: "host-b",
    owner: null,
    remoteStatus: {
      connectivity: "connectable",
      viewerReachability: "ok",
      clientCloud: "ok",
      updateState: "current",
      appVersion: null,
      lastSeenAt: null,
    },
    publicKey,
    relayFuseGrace: false,
    sandbox: null,
  };
}

function fatalClose(code: string): StreamCloseReason {
  return {
    kind: "fatalError",
    signInVerdict: null,
    details: {
      code,
      reason: `test close: ${code}`,
      incompatibleMethods: null,
      upgradeGuidance: null,
    },
  };
}

function fatalCloseWithDoorReason(
  code: string,
  doorReason: string | null,
): StreamCloseReason {
  return {
    kind: "fatalError",
    signInVerdict: null,
    details: {
      code,
      reason: `test close: ${code}`,
      incompatibleMethods: null,
      upgradeGuidance: null,
      ...(doorReason === null ? {} : { doorReason }),
    },
  };
}

function createHostClient(
  markReadCalls: Array<HostNotificationsMarkReadRequest>,
): HostClient<HostRpcRegistry> {
  const queryClient = new QueryClient();
  const client = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "request-1",
      handlers: {
        "host.notifications.markRead": (request) => {
          markReadCalls.push(request);
          return {};
        },
        // Held open forever. The only thing that may settle it is the
        // coordinator releasing the read, which is exactly the effect the
        // canceller-binding case below measures.
        "host.notifications.indicatorState": () =>
          new Promise<HostNotificationsIndicatorStateResponse>(() => undefined),
      },
    }),
    findHostById: (hostId) =>
      hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
  });
  client.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "token" }),
  );
  // Post-slot the window holds a requester PINNED to a host id rather than a
  // client carrying an active slot (P4.2 deletes
  // `bind()`). It resolves the same row this factory always bound, so every
  // request below still addresses `mockLocalHostEntry` - including while
  // `hostState.id` names some other host, which is exactly what the bound slot
  // did before.
  return client.createRequesterForHostId(mockLocalHostEntry.hostId);
}

/**
 * The APP-WIDE client for a session whose active host is a REMOTE machine -
 * the G8 case where "the notification host" and "the host the rest of the app
 * is pointed at" are two different computers.
 *
 * Its own runtime answers nothing: a canceller taken from here is wrong not
 * because this host would refuse the release but because the coordinator keys
 * one by `(hostId, userId, method, params)`, so a release issued through this
 * client names `mock-remote` and cannot reach a read issued to `mock-local`.
 */
function createAppWideRemoteHostClient(): HostClient<HostRpcRegistry> {
  const queryClient = new QueryClient();
  const client = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "remote-request-1",
      handlers: {},
    }),
    findHostById: (hostId) =>
      hostId === mockRemoteHostEntry.hostId ? mockRemoteHostEntry : null,
  });
  client.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "token" }),
  );
  return client.createRequesterForHostId(mockRemoteHostEntry.hostId);
}

function setFocusedChat(epicId: string, chatId: string): void {
  const tabId = useEpicCanvasStore.getState().openEpicTab(epicId, "Epic");
  useEpicCanvasStore.getState().openTileInTab(
    tabId,
    makeOpenableNodeRef({
      id: chatId,
      instanceId: `${chatId}-instance`,
      type: "chat",
      name: "Chat",
      hostId: mockLocalHostEntry.hostId,
    }),
  );
}

function setFocusedTerminal(epicId: string, terminalId: string): void {
  const tabId = useEpicCanvasStore.getState().openEpicTab(epicId, "Epic");
  useEpicCanvasStore.getState().openTileInTab(tabId, {
    id: terminalId,
    instanceId: `${terminalId}-instance`,
    type: "terminal",
    name: "Terminal",
    titleSource: "default",
    hostId: mockLocalHostEntry.hostId,
    cwd: "/repo",
  });
}

function sendPresence(): void {
  window.dispatchEvent(new Event("focus"));
}

async function renderHostNotificationsProvider(): Promise<{
  readonly markReadCalls: Array<HostNotificationsMarkReadRequest>;
  readonly queryClient: QueryClient;
  readonly streamClient: MockWsStreamClient;
}> {
  return renderHostNotificationsProviderWithChild(<div />);
}

async function renderHostNotificationsProviderWithChild(
  child: ReactNode,
): Promise<{
  readonly markReadCalls: Array<HostNotificationsMarkReadRequest>;
  readonly queryClient: QueryClient;
  readonly streamClient: MockWsStreamClient;
}> {
  const markReadCalls: Array<HostNotificationsMarkReadRequest> = [];
  const streamClient = new MockWsStreamClient();
  const queryClient = new QueryClient();
  hostState.id = mockLocalHostEntry.hostId;
  hostState.client = createHostClient(markReadCalls);
  streamState.client = streamClient;
  useAppLocalNotificationsStore
    .getState()
    .activateIdentity("alice@example.com");

  render(
    <QueryClientProvider client={queryClient}>
      <NotificationsSessionProvider>{child}</NotificationsSessionProvider>
    </QueryClientProvider>,
  );

  act(() => {
    resetAuth("signed-in", "alice@example.com", "alice@example.com");
  });

  await waitFor(() => {
    expect(streamClient.subscribedMethods).toContain(
      "host.notifications.feed.subscribe",
    );
  });
  // Presence is only sent after the stream reports open; the mock does not
  // auto-ack, so drive that transition explicitly.
  act(() => {
    streamClient.session.emitOpen();
  });
  await waitFor(() => {
    expect(streamClient.session.clientFrames).toHaveLength(1);
  });

  return { markReadCalls, queryClient, streamClient };
}

function ExplicitNotificationConsumptionProbe(): ReactNode {
  const consume = useContext(NotificationConsumptionContext);
  return (
    <button
      type="button"
      onClick={() =>
        consume?.({
          originHostId: mockLocalHostEntry.hostId,
          entity: { epicId: "epic-a", chatId: "chat-a" },
        })
      }
    >
      Consume chat notifications
    </button>
  );
}

const BOT_HOST_ID = "host-b";
const BOT_THREAD_ID = "thread-1";
const BOT_THREAD_IDS: ReadonlyArray<string> = [BOT_THREAD_ID];
const NO_EPIC_IDS: ReadonlyArray<string> = [];

/** What a headless host answers when asked, and what it was asked. */
interface BotHostAnswers {
  readonly response: HostNotificationsIndicatorStateResponse;
  readonly requests: Array<unknown>;
}

function wholeOriginAnswer(
  unreadCount: number,
): HostNotificationsIndicatorStateResponse {
  return {
    epics: {},
    chats: {
      [BOT_THREAD_ID]: {
        pendingApproval: false,
        pendingInterview: false,
        pendingFork: false,
        unreadFailure: false,
        unreadDone: unreadCount > 0,
        unreadCount,
      },
    },
    complete: true,
  };
}

/** A host other than the one the notification feed is served from. */
function createBotHostClient(
  answers: BotHostAnswers,
): HostClient<HostRpcRegistry> {
  const botHostEntry: HostDirectoryEntry = {
    ...mockLocalHostEntry,
    hostId: BOT_HOST_ID,
  };
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(new QueryClient()),
    findHostById: (hostId) => (hostId === BOT_HOST_ID ? botHostEntry : null),
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => `bot-host-request-${String(answers.requests.length)}`,
      handlers: {
        "host.notifications.indicatorState": (params) => {
          answers.requests.push(params);
          return answers.response;
        },
      },
    }),
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "token" }),
  );
  return spine.createRequesterForHostId(BOT_HOST_ID);
}

/** A bot's answer on `BOT_HOST_ID`: the unread `done` row its host mints on
 * the thread's chat. */
function botVerdictRow(
  entryId: string,
  createdAt: number,
): HostNotificationsCloudFeedRowV17 {
  return {
    entryId,
    originHostId: BOT_HOST_ID,
    coalesceKey: `host.operation.finished:${entryId}`,
    entry: {
      id: entryId,
      updatedAt: createdAt,
      readAt: null,
      kind: "host.operation.finished",
      sourceRef: null,
      severity: "done",
      outcome: "completed",
      epicId: "bot-1",
      chatId: BOT_THREAD_ID,
      payload: {
        kind: "bot_thread_verdict",
        operation: "bot.thread.verdict",
        title: "Tracy answered",
        message: "Your question about the release",
        botId: "bot-1",
        threadId: BOT_THREAD_ID,
        replyMessageId: entryId,
      },
    },
    presentation: { epicTitle: null, chatTitle: null },
  };
}

/** The thread's unread count as a surface bound to `BOT_HOST_ID` shows it. */
function BotThreadCountProbe(): ReactNode {
  const indicators = useNotificationIndicators({
    hostId: BOT_HOST_ID,
    epicIds: NO_EPIC_IDS,
    chatIds: BOT_THREAD_IDS,
    enabled: true,
  });
  const state = Object.hasOwn(indicators.chats, BOT_THREAD_ID)
    ? indicators.chats[BOT_THREAD_ID]
    : undefined;
  return (
    <span data-testid="bot-thread-count">
      {state === undefined ? "absent" : String(state.unreadCount)}
    </span>
  );
}

function hostIndicatorKey(hostId: string, chatId: string): readonly unknown[] {
  return [
    "host",
    hostId,
    "host.notifications.indicatorState",
    { epicIds: [], chatIds: [chatId] },
    "notifications:indicator-state:alice@example.com",
  ];
}

function indicatorKey(
  epicId: string,
  chatId: string,
): readonly [
  "host",
  string,
  "host.notifications.indicatorState",
  {
    readonly epicIds: ReadonlyArray<string>;
    readonly chatIds: ReadonlyArray<string>;
  },
  string,
] {
  return [
    "host",
    mockLocalHostEntry.hostId,
    "host.notifications.indicatorState",
    { epicIds: [epicId], chatIds: [chatId] },
    "notifications:indicator-state:alice@example.com",
  ];
}

/**
 * Mixed feed mode now also requires `host.notifications.list@2.2` and
 * `host.notifications.markAllRead@1.1` on the SERVING host, read through the
 * real negotiated-manifest registry (`useHostNegotiatedMethodVersions`),
 * not through the `@/lib/host/stream-runtime-context` mock above - that mock
 * only stands in for the STREAM minors. Every host id this file ever assigns
 * to `hostState.id` or `servingHostFallbackState.boundHostId` is staged here
 * at floor, so a case built before this thread that only cared about the
 * stream axis keeps working without redoing its own staging.
 */
const NOTIFICATION_HOST_IDS_UNDER_TEST = [
  "host-a",
  "host-b",
  "host-c",
  mockLocalHostEntry.hostId,
] as const;

/**
 * The shared floor fixture, staged for every host this suite drives. See
 * `notification-partition-floors.ts` for why the set is whole and shared.
 */
function stageNotificationPartitionFloors(): void {
  stageSharedNotificationPartitionFloors(NOTIFICATION_HOST_IDS_UNDER_TEST);
}

describe("<NotificationsSessionProvider />", () => {
  it("opens and disposes an origin stream as reachability and lane serving change", async () => {
    otherOriginTestState.enabled = true;
    otherOriginTestState.entries = [
      { ...mockRemoteHostEntry, hostId: "host-b" },
    ];
    const streamClient = new MockWsStreamClient();
    streamState.client = streamClient;
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [],
      summary: { totalCount: 0, unreadCount: 0, attentionCount: 0 },
      version: 7,
    });
    useCloudNotificationsStore.getState().setConnectionState("reconnecting");

    const view = render(<OtherOriginCopyDeltaStreams servingHostId="host-a" />);

    await waitFor(() => {
      expect(streamClient.subscribedMethods).toContain(
        "host.notifications.feed.subscribe",
      );
    });
    const firstSession = streamClient.sessionFor(
      "host.notifications.feed.subscribe",
    );
    firstSession.emitOpen();
    firstSession.emitServerFrame({
      kind: "copyDelta",
      hasBinaryPayload: false,
      rows: [
        hostEntry({
          id: "host-b-row",
          epicId: "epic-b",
          chatId: "chat-b",
          severity: "needs_action",
        }),
      ],
      patches: [],
      hiddenIds: [],
      copyVersion: 7,
    });
    expect(
      useHostNotificationsStore.getState().otherOrigins["host-b"]?.byId,
    ).toHaveProperty("host-b-row");

    otherOriginTestState.reachability = "unreachable";
    view.rerender(<OtherOriginCopyDeltaStreams servingHostId="host-a" />);

    await waitFor(() => {
      expect(firstSession.closeCount).toBe(1);
      expect(
        useHostNotificationsStore.getState().otherOrigins["host-b"],
      ).toBeUndefined();
    });
  });

  it("closes the origin stream and drops its slice when the cloud lane serves", async () => {
    otherOriginTestState.enabled = true;
    otherOriginTestState.entries = [
      { ...mockRemoteHostEntry, hostId: "host-b" },
    ];
    const streamClient = new MockWsStreamClient();
    streamState.client = streamClient;
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [],
      summary: { totalCount: 0, unreadCount: 0, attentionCount: 0 },
      version: 7,
    });
    useCloudNotificationsStore.getState().setConnectionState("reconnecting");

    const view = render(<OtherOriginCopyDeltaStreams servingHostId="host-a" />);

    await waitFor(() => {
      expect(streamClient.subscribedMethods).toContain(
        "host.notifications.feed.subscribe",
      );
    });
    const session = streamClient.sessionFor(
      "host.notifications.feed.subscribe",
    );
    session.emitOpen();
    session.emitServerFrame({
      kind: "copyDelta",
      hasBinaryPayload: false,
      rows: [
        hostEntry({
          id: "host-b-row",
          epicId: "epic-b",
          chatId: "chat-b",
          severity: "needs_action",
        }),
      ],
      patches: [],
      hiddenIds: [],
      copyVersion: 7,
    });

    act(() => {
      useCloudNotificationsStore.getState().setConnectionState("connected");
    });
    view.rerender(<OtherOriginCopyDeltaStreams servingHostId="host-a" />);

    await waitFor(() => {
      expect(session.closeCount).toBe(1);
      expect(
        useHostNotificationsStore.getState().otherOrigins["host-b"],
      ).toBeUndefined();
    });
  });

  // A live snapshot moves the copy's version and serves the lane in one
  // update, before this component unmounts the stream.
  it("ends the origin stream on a live snapshot without subscribing it again", async () => {
    otherOriginTestState.enabled = true;
    otherOriginTestState.entries = [
      { ...mockRemoteHostEntry, hostId: "host-b" },
    ];
    const streamClient = new MockWsStreamClient();
    streamState.client = streamClient;
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [],
      summary: { totalCount: 0, unreadCount: 0, attentionCount: 0 },
      version: 7,
    });
    useCloudNotificationsStore.getState().setConnectionState("reconnecting");

    const view = render(<OtherOriginCopyDeltaStreams servingHostId="host-a" />);

    await waitFor(() => {
      expect(streamClient.subscribedMethods).toContain(
        "host.notifications.feed.subscribe",
      );
    });
    const session = streamClient.sessionFor(
      "host.notifications.feed.subscribe",
    );

    act(() => {
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [],
        summary: { totalCount: 0, unreadCount: 0, attentionCount: 0 },
        version: 8,
      });
    });
    view.rerender(<OtherOriginCopyDeltaStreams servingHostId="host-a" />);

    expect(session.closeCount).toBe(1);
    expect(
      streamClient.subscribedMethods.filter(
        (method) => method === "host.notifications.feed.subscribe",
      ),
    ).toHaveLength(1);
  });

  it("does not open an origin stream for a host below feed.subscribe 1.9", () => {
    otherOriginTestState.enabled = true;
    otherOriginTestState.entries = [
      { ...mockRemoteHostEntry, hostId: "host-b" },
    ];
    otherOriginTestState.version = { major: 1, minor: 8 };
    const streamClient = new MockWsStreamClient();
    streamState.client = streamClient;
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [],
      summary: { totalCount: 0, unreadCount: 0, attentionCount: 0 },
      version: 7,
    });
    useCloudNotificationsStore.getState().setConnectionState("reconnecting");

    expect(otherOriginTestState.version).toEqual({ major: 1, minor: 8 });
    render(<OtherOriginCopyDeltaStreams servingHostId="host-a" />);

    expect(streamClient.subscribedMethods).not.toContain(
      "host.notifications.feed.subscribe",
    );
    expect(streamClient.subscribedVersions).toEqual([]);
    expect(
      useHostNotificationsStore.getState().otherOrigins["host-b"],
    ).toBeUndefined();
    expect(
      useHostNotificationsStore.getState().deltaOriginIds,
    ).not.toHaveProperty("host-b");
  });

  it("opens a cold origin stream pinned at feed.subscribe 1.9 while its version is unknown", async () => {
    otherOriginTestState.enabled = true;
    otherOriginTestState.entries = [
      { ...mockRemoteHostEntry, hostId: "host-b" },
    ];
    otherOriginTestState.version = null;
    const streamClient = new MockWsStreamClient();
    streamState.client = streamClient;
    useCloudNotificationsStore.getState().applySnapshot({
      rows: [],
      summary: { totalCount: 0, unreadCount: 0, attentionCount: 0 },
      version: 7,
    });
    useCloudNotificationsStore.getState().setConnectionState("reconnecting");

    expect(otherOriginTestState.version).toBeNull();
    render(<OtherOriginCopyDeltaStreams servingHostId="host-a" />);

    await waitFor(() => {
      expect(streamClient.subscribedVersions).toEqual([{ major: 1, minor: 9 }]);
    });
    expect(otherOriginTestState.version).toEqual({ major: 1, minor: 9 });
  });

  it("asks a host that does not serve the origin stream once, through a later outage on a new client", async () => {
    beginHostBOutage([{ ...mockRemoteHostEntry, hostId: "host-b" }]);
    const first = new MockWsStreamClient();
    streamState.client = first;

    const view = render(<OtherOriginCopyDeltaStreams servingHostId="host-a" />);
    await waitFor(() => {
      expect(first.subscribedVersions).toEqual([{ major: 1, minor: 9 }]);
    });
    vi.useFakeTimers();
    try {
      act(() => {
        first
          .sessionFor("host.notifications.feed.subscribe")
          .emitClosed(fatalClose("STREAM_METHOD_NOT_FOUND"));
      });
      act(() => {
        vi.advanceTimersByTime(
          HOST_STREAM_REOPEN_INITIAL_BACKOFF_MS +
            2 * HOST_STREAM_REOPEN_MAX_BACKOFF_MS,
        );
      });
    } finally {
      vi.useRealTimers();
    }
    expect(first.subscribedVersions).toHaveLength(1);

    // The outage ends, which releases the host's client. The next one binds
    // a new client for the same identity, as the client cache does after an
    // eviction.
    act(() => {
      useCloudNotificationsStore.getState().setConnectionState("connected");
    });
    view.rerender(<OtherOriginCopyDeltaStreams servingHostId="host-a" />);
    const second = new MockWsStreamClient();
    streamState.client = second;
    act(() => {
      useCloudNotificationsStore.getState().setConnectionState("reconnecting");
    });
    view.rerender(<OtherOriginCopyDeltaStreams servingHostId="host-a" />);

    expect(second.subscribedVersions).toEqual([]);
    expect(first.subscribedVersions).toHaveLength(1);
    expect(
      useHostNotificationsStore.getState().otherOrigins["host-b"],
    ).toBeUndefined();
    expect(
      useHostNotificationsStore.getState().deltaOriginIds,
    ).not.toHaveProperty("host-b");

    // The refusal came before any handshake recorded a version for host-b.
    // The first handshake that records one is a new answer, and that
    // recording alone opens the stream.
    act(() => {
      recordHostBFeedVersion({ major: 1, minor: 9 });
    });
    await waitFor(() => {
      expect(second.subscribedVersions).toEqual([{ major: 1, minor: 9 }]);
    });
  });

  it("asks a host that did not serve the origin stream again once a handshake records another version", async () => {
    recordHostBFeedVersion({ major: 1, minor: 9 });
    beginHostBOutage([{ ...mockRemoteHostEntry, hostId: "host-b" }]);
    const streamClient = new MockWsStreamClient();
    streamState.client = streamClient;

    render(<OtherOriginCopyDeltaStreams servingHostId="host-a" />);
    await waitFor(() => {
      expect(streamClient.subscribedVersions).toHaveLength(1);
    });
    act(() => {
      streamClient
        .sessionFor("host.notifications.feed.subscribe")
        .emitClosed(fatalClose("STREAM_METHOD_NOT_FOUND"));
    });

    // Each recording below is a handshake of some client of host-b, the
    // mounted one or another, and nothing else re-renders the stream.
    // One that records the same version is not a new answer.
    act(() => {
      recordHostBFeedVersion({ major: 1, minor: 9 });
    });
    expect(streamClient.subscribedVersions).toHaveLength(1);

    // One that records another version is.
    act(() => {
      recordHostBFeedVersion({ major: 1, minor: 10 });
    });
    await waitFor(() => {
      expect(streamClient.subscribedVersions).toHaveLength(2);
    });
    act(() => {
      streamClient
        .sessionFor("host.notifications.feed.subscribe")
        .emitClosed(fatalClose("STREAM_METHOD_NOT_FOUND"));
    });
    act(() => {
      recordHostBFeedVersion({ major: 1, minor: 10 });
    });
    expect(streamClient.subscribedVersions).toHaveLength(2);
  });

  it("keeps serving a host that once refused the origin stream when it returns to the refused version", async () => {
    recordHostBFeedVersion({ major: 1, minor: 9 });
    beginHostBOutage([{ ...mockRemoteHostEntry, hostId: "host-b" }]);
    const streamClient = new MockWsStreamClient();
    streamState.client = streamClient;

    render(<OtherOriginCopyDeltaStreams servingHostId="host-a" />);
    await waitFor(() => {
      expect(streamClient.subscribedVersions).toHaveLength(1);
    });
    act(() => {
      streamClient
        .sessionFor("host.notifications.feed.subscribe")
        .emitClosed(fatalClose("STREAM_METHOD_NOT_FOUND"));
    });

    // Learned at another version, the host is asked again and serves.
    act(() => {
      recordHostBFeedVersion({ major: 1, minor: 10 });
    });
    await waitFor(() => {
      expect(streamClient.subscribedVersions).toHaveLength(2);
    });
    const serving = streamClient.sessionFor(
      "host.notifications.feed.subscribe",
    );
    act(() => {
      serving.emitServerFrame({
        kind: "copyDelta",
        hasBinaryPayload: false,
        rows: [
          hostEntry({
            id: "host-b-row",
            epicId: "epic-b",
            chatId: "chat-b",
            severity: "needs_action",
          }),
        ],
        patches: [],
        hiddenIds: [],
        copyVersion: 7,
      });
    });

    // A rollback to the refused version does not bring the refusal back.
    act(() => {
      recordHostBFeedVersion({ major: 1, minor: 9 });
    });
    expect(serving.closeCount).toBe(0);
    expect(streamClient.subscribedVersions).toHaveLength(2);
    expect(
      useHostNotificationsStore.getState().otherOrigins["host-b"]?.byId,
    ).toHaveProperty("host-b-row");
  });

  it("asks a host that did not serve the origin stream again under another transport identity", async () => {
    beginHostBOutage([remoteHostB("host-b-key-1")]);
    const first = new MockWsStreamClient();
    streamState.client = first;

    const view = render(<OtherOriginCopyDeltaStreams servingHostId="host-a" />);
    await waitFor(() => {
      expect(first.subscribedVersions).toHaveLength(1);
    });
    act(() => {
      first
        .sessionFor("host.notifications.feed.subscribe")
        .emitClosed(fatalClose("STREAM_METHOD_NOT_FOUND"));
    });
    view.rerender(<OtherOriginCopyDeltaStreams servingHostId="host-a" />);
    expect(first.subscribedVersions).toHaveLength(1);

    // Another key for the host is another transport identity.
    otherOriginTestState.entries = [remoteHostB("host-b-key-2")];
    const replacement = new MockWsStreamClient();
    streamState.client = replacement;
    view.rerender(<OtherOriginCopyDeltaStreams servingHostId="host-a" />);
    await waitFor(() => {
      expect(replacement.subscribedVersions).toEqual([{ major: 1, minor: 9 }]);
    });
    expect(first.subscribedVersions).toHaveLength(1);
  });

  beforeEach(() => {
    window.localStorage.clear();
    hostState.id = "host-a";
    stageNotificationPartitionFloors();
    // A real client with a fixed test identity, not `null`: production
    // `useHostClient()` never returns `null`, and the provider reads
    // `getRequestContextUserId()` unconditionally on every render, so a
    // `null` default here would fail every case in this suite rather than
    // only the ones that care about the host client.
    hostState.client = createHostClient([]);
    hostState.appWideClient = null;
    hostState.clientsById.clear();
    streamState.client = null;
    streamState.cloudClient = null;
    streamState.feedStatusEvents = [];
    streamState.cloudFeedSupport = "unsupported";
    streamState.notificationsRoomSupport = "supported";
    streamState.useClientSupport = false;
    servingHostFallbackState.hasLocalHost = null;
    servingHostFallbackState.boundHostId = null;
    streamBindingOverrideState.ownerIdentity = null;
    otherOriginTestState.enabled = false;
    otherOriginTestState.entries = undefined;
    otherOriginTestState.reachability = "reachable";
    otherOriginTestState.lease = null;
    otherOriginTestState.version = { major: 1, minor: 9 };
    otherOriginTestState.versionAfterStart = { major: 1, minor: 9 };
    mockAuth.onChange.mockClear();
    mockAuth.revalidateCurrentContext.mockClear();
    showNotificationMock.mockClear();
    mockAuth.onChange.mockImplementation(
      (_handler: (status: string) => void) => ({
        dispose: vi.fn(),
      }),
    );
    activationHookState.navigate = null;
    __resetNotificationsStoreForTests();
    __resetAgentActivityStoreForTests();
    __resetHostNotificationsStoreForTests();
    __resetOriginStreamNotServedForTests();
    resetNegotiatedStreamVersions();
    resetStreamMethodSupportMemo();
    useCloudNotificationsStore.getState().reset();
    useAppLocalNotificationsStore.getState().resetForTests();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    __setNotificationsStreamFactoryForTests(null);
    resetAuth("signed-out", null, null);
  });

  afterEach(() => {
    cleanup();
    otherOriginTestState.enabled = false;
    otherOriginTestState.entries = undefined;
    otherOriginTestState.reachability = "reachable";
    otherOriginTestState.lease = null;
    __resetNotificationsStoreForTests();
    __resetHostNotificationsStoreForTests();
    useCloudNotificationsStore.getState().reset();
    useAppLocalNotificationsStore.getState().resetForTests();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    __setNotificationsStreamFactoryForTests(null);
    resetAuth("signed-out", null, null);
    vi.restoreAllMocks();
    // `negotiated-manifest-registry` is process-global state shared with every
    // other suite in this worker - clearing it here is what keeps
    // `stageNotificationPartitionFloors()` from leaking a "host-a"/"host-b"
    // manifest into an unrelated test file.
    resetNegotiatedManifests();
    // The same holds for the stream versions and refusals recorded here.
    resetNegotiatedStreamVersions();
    resetStreamMethodSupportMemo();
    __resetOriginStreamNotServedForTests();
  });

  it("keeps cloud mode settled when a sibling is disposed before its redial acknowledges", async () => {
    const { client, factory } = await renderRealFeedModeClient({});
    const sibling = client.subscribe("host.notifications.subscribe", {
      filter: "all",
      initialLimit: 1,
    });
    await waitFor(() => expect(pendingDials(factory)).toHaveLength(1));
    const siblingSocket = pendingDials(factory)[0];
    completeHandshake(siblingSocket);
    const socketCountBeforeReconnect = factory.sockets.length;
    act(() => siblingSocket.fireClose(1006, "sibling disconnected"));
    await waitFor(() =>
      expect(factory.sockets.length).toBeGreaterThan(
        socketCountBeforeReconnect,
      ),
    );

    act(() => sibling.close());
    await waitFor(() => {
      expect(client.getMethodSupport("host.notifications.feed.subscribe")).toBe(
        "unknown",
      );
      expect(
        client.getMethodSchemaVersion("host.notifications.feed.subscribe"),
      ).not.toBeNull();
      expectFeedMode("cloud:false");
    });
  });

  it("holds cloud mode as settling while its own feed session reconnects", async () => {
    const { factory } = await renderRealFeedModeClient({});
    const currentLocalFeed = currentFeedSocket(factory, FEED_METHOD);
    const socketCountBeforeReconnect = factory.sockets.length;
    act(() => currentLocalFeed.fireClose(1006, "feed disconnected"));
    await waitFor(() => {
      expectFeedMode("cloud:true");
      expect(factory.sockets.length).toBeGreaterThan(
        socketCountBeforeReconnect,
      );
    });
    act(() => {
      for (const redial of factory.sockets.slice(socketCountBeforeReconnect)) {
        completeHandshake(redial);
      }
    });
    await waitFor(() => {
      expectFeedMode("cloud:false");
    });
  });

  it("settles local when the cloud feed is refused while the local feed reconnects", async () => {
    const { client, cloudClient, cloudFactory, factory } =
      await renderRealFeedModeClient({ separateCloudTransport: true });
    const localFeedSocket = currentFeedSocket(factory, FEED_METHOD);
    const socketsBeforeLocalReconnect = factory.sockets.length;
    act(() => localFeedSocket.fireClose(1006, "local feed disconnected"));
    await waitFor(
      () =>
        expect(
          streamState.feedStatusEvents.some(
            ({ status }) => status === "reconnecting",
          ),
        ).toBe(true),
      { timeout: 3_000 },
    );
    await waitFor(
      () => {
        expectFeedMode("cloud:true");
        expect(factory.sockets.length).toBeGreaterThan(
          socketsBeforeLocalReconnect,
        );
      },
      { timeout: 3_000 },
    );
    expect(client.getMethodSupport("host.notifications.feed.subscribe")).toBe(
      "unknown",
    );
    expect(
      client.getMethodSchemaVersion("host.notifications.feed.subscribe"),
    ).toBeNull();

    const cloudProbe = cloudClient.subscribe("host.notifications.subscribe", {
      filter: "all",
      initialLimit: 1,
    });
    await waitFor(() => expect(cloudFactory.sockets.length).toBeGreaterThan(1));
    const cloudProbeSocket = cloudFactory.sockets.at(-1);
    if (cloudProbeSocket === undefined)
      throw new Error("Missing cloud support probe socket");
    await waitFor(() => {
      expect(cloudProbeSocket.onopen).not.toBeNull();
      expect(cloudProbeSocket.onmessage).not.toBeNull();
    });
    act(() =>
      acknowledgeSocketWithout(cloudProbeSocket, [
        "host.notifications.cloudFeed.subscribe",
      ]),
    );
    expect(client.getMethodSupport("host.notifications.feed.subscribe")).toBe(
      "unknown",
    );
    expect(
      client.getMethodSchemaVersion("host.notifications.feed.subscribe"),
    ).toBeNull();
    await waitFor(() => {
      expectFeedMode("local:false");
    });
    cloudProbe.close();
  });

  it("settles local when the current feed's redial is refused before acknowledgement, and stays local after the replacement is refused", async () => {
    const { factory } = await renderRealFeedModeClient({});
    vi.useFakeTimers();
    try {
      const feedSocket = currentFeedSocket(factory, FEED_METHOD);
      const socketsBeforeDrop = factory.sockets.length;
      act(() => feedSocket.fireClose(1006, "feed disconnected"));
      await advanceClock(100);
      expectFeedMode("cloud:true");
      expect(factory.sockets.length).toBeGreaterThan(socketsBeforeDrop);
      const redial = pendingDials(factory).at(-1);
      if (redial === undefined) throw new Error("Missing the feed's redial");
      refuseDialBeforeAcknowledgement(redial);

      expectFeedMode("local:false");
      expect(streamState.feedStatusEvents.at(-1)).toMatchObject({
        status: "closed",
        reason: { kind: "fatalError", details: { code: "INCOMPATIBLE" } },
      });
      const closedBeforeReplacement = feedRefusalCount();
      const epochAfterReset =
        useCloudNotificationsStore.getState().sessionEpoch;

      await vi.waitFor(() =>
        expect(pendingDials(factory).length).toBeGreaterThan(0),
      );
      for (const replacement of pendingDials(factory)) {
        refuseDialBeforeAcknowledgement(replacement);
      }
      expect(feedRefusalCount()).toBe(closedBeforeReplacement + 1);
      const dialsAfterRefusal = factory.sockets.length;
      await advanceClock(2 * HOST_STREAM_REOPEN_INITIAL_BACKOFF_MS);
      expect(factory.sockets).toHaveLength(dialsAfterRefusal);
      expect(useCloudNotificationsStore.getState().sessionEpoch).toBe(
        epochAfterReset,
      );
      expectFeedMode("local:false");
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps cloud mode, without a reset or reopen, when the acknowledged feed itself is refused", async () => {
    const { client, factory } = await renderRealFeedModeClient({});
    const feedSocket = currentFeedSocket(factory, FEED_METHOD);
    const socketCount = factory.sockets.length;
    const epoch = useCloudNotificationsStore.getState().sessionEpoch;
    vi.useFakeTimers();
    try {
      act(() => feedSocket.fireText(INCOMPATIBLE_REFUSAL));
      await advanceClock(2 * HOST_STREAM_REOPEN_INITIAL_BACKOFF_MS);
      expect(streamState.feedStatusEvents.at(-1)).toMatchObject({
        status: "closed",
        reason: { kind: "fatalError", details: { code: "INCOMPATIBLE" } },
      });
      expect(client.getMethodSchemaVersion(FEED_METHOD)).not.toBeNull();
      expect(factory.sockets).toHaveLength(socketCount);
      expect(useCloudNotificationsStore.getState().sessionEpoch).toBe(epoch);
      expectFeedMode("cloud:false");
    } finally {
      vi.useRealTimers();
    }
  });

  it("settles local when the cloud feed's redial is refused before acknowledgement with no cached version", async () => {
    const { factory } = await renderRealFeedModeClient({
      withoutCachedCloudFeed: true,
    });
    vi.useFakeTimers();
    try {
      const cloudSocket = currentFeedSocket(factory, CLOUD_FEED_METHOD);
      const socketsBeforeDrop = factory.sockets.length;
      act(() => cloudSocket.fireClose(1006, "cloud feed disconnected"));
      await advanceClock(100);
      expectFeedMode("cloud:true");
      expect(factory.sockets.length).toBeGreaterThan(socketsBeforeDrop);
      const redial = pendingDials(factory).at(-1);
      if (redial === undefined) {
        throw new Error("Missing the cloud feed's redial");
      }
      refuseDialBeforeAcknowledgement(redial);
      expectFeedMode("local:false");
    } finally {
      vi.useRealTimers();
    }
  });

  it("carries the one room subscription across a cold-start flip from local to cloud", async () => {
    // A host row seeded while the local feed is the bootstrap one: the flip to
    // cloud resets the host projection, which the room must survive untouched.
    useHostNotificationsStore.getState().applySnapshot({
      attention: { entries: [], nextCursor: null },
      recent: {
        entries: [
          hostEntry({
            id: "local-feed-row",
            epicId: "epic-1",
            chatId: "chat-1",
            severity: "done",
          }),
        ],
        nextCursor: null,
      },
      summary: { unreadCount: 1, attentionCount: 0 },
    });
    expect(
      useHostNotificationsStore.getState().byId["local-feed-row"],
    ).toBeDefined();

    const { factory } = await renderRealFeedModeClient({
      withoutCachedCloudFeed: true,
    });

    // One room subscription on this computer, not one per feed mode.
    const roomSockets = factory.sockets.filter(
      (socket) => socketMethod(socket) === "notifications.subscribe",
    );
    expect(roomSockets).toHaveLength(1);
    expect(
      useHostNotificationsStore.getState().byId["local-feed-row"],
    ).toBeUndefined();

    // The carried subscription's callbacks still drive the replica.
    const roomDoc = new Y.Doc();
    roomDoc
      .getArray<NotificationRoomEntryMap>(NOTIFICATIONS_ARRAY_KEY)
      .push([
        createNotificationRoomEntryMap(
          invitedEntry("room-after-flip", "epic-1"),
        ),
      ]);
    act(() => {
      roomSockets[0].fireText({
        kind: "snapshot",
        meta: { schemaVersion: "1.0.0" },
        hasBinaryPayload: true,
      });
      roomSockets[0].fireBinary(Y.encodeStateAsUpdate(roomDoc));
    });
    expect(useNotificationsStore.getState().entryIds).toEqual([
      "room-after-flip",
    ]);
    roomDoc.destroy();
  });

  it("does not mark a focused entity read on the host while the session holds no cloud verdict", async () => {
    // The entity RPC has no `home` selector: it marks the host's whole origin
    // store, cloud-home replicas included. An `unverified` session is still
    // admitted to the host lane, so the focus consumption must withhold the
    // host leg exactly as the cloud leg already does.
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    setFocusedChat("epic-startup", "chat-startup");

    const markReadCalls: Array<HostNotificationsMarkReadRequest> = [];
    const streamClient = new MockWsStreamClient();
    const queryClient = new QueryClient();
    hostState.id = mockLocalHostEntry.hostId;
    hostState.client =
      createHostClient(markReadCalls).createRequesterForHostId(null);
    streamState.client = streamClient;
    useAppLocalNotificationsStore
      .getState()
      .activateIdentity("alice@example.com");

    render(
      <QueryClientProvider client={queryClient}>
        <NotificationsSessionProvider>
          <div />
        </NotificationsSessionProvider>
      </QueryClientProvider>,
    );
    act(() => {
      resetAuthUnverified("alice@example.com", "alice@example.com");
    });

    await waitFor(() => {
      expect(streamClient.subscribedMethods).toContain(
        "host.notifications.feed.subscribe",
      );
    });
    act(() => {
      streamClient.session.emitOpen();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    // The sibling case below proves the same setup dispatches once the
    // session is signed in; here the only difference is the verdict.
    expect(markReadCalls).toEqual([]);
  });

  it("marks a restored focused entity read through the local host before effective-host selection", async () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    setFocusedChat("epic-startup", "chat-startup");

    const markReadCalls: Array<HostNotificationsMarkReadRequest> = [];
    const streamClient = new MockWsStreamClient();
    const queryClient = new QueryClient();
    hostState.id = mockLocalHostEntry.hostId;
    hostState.client =
      createHostClient(markReadCalls).createRequesterForHostId(null);
    streamState.client = streamClient;
    useAppLocalNotificationsStore
      .getState()
      .activateIdentity("alice@example.com");
    const toastSpy = vi.spyOn((await import("sonner")).toast, "error");

    render(
      <QueryClientProvider client={queryClient}>
        <NotificationsSessionProvider>
          <div />
        </NotificationsSessionProvider>
      </QueryClientProvider>,
    );
    act(() => {
      resetAuth("signed-in", "alice@example.com", "alice@example.com");
    });

    await waitFor(() => {
      expect(streamClient.subscribedMethods).toContain(
        "host.notifications.feed.subscribe",
      );
    });
    act(() => {
      streamClient.session.emitOpen();
    });

    await waitFor(() => {
      expect(markReadCalls).toEqual([
        {
          kind: "entity",
          entity: {
            epicId: "epic-startup",
            chatId: "chat-startup",
          },
        },
      ]);
    });
    expect(toastSpy).not.toHaveBeenCalled();
  });

  it("keeps local failures and ingests collaboration rows alongside the cloud relay", async () => {
    const queryClient = new QueryClient();
    const streamClient = new MockWsStreamClient();
    hostState.id = mockLocalHostEntry.hostId;
    streamState.client = streamClient;
    streamState.cloudFeedSupport = "supported";
    useAppLocalNotificationsStore
      .getState()
      .activateIdentity("alice@example.com");
    emitTerminalCrashedNotification({
      instanceId: "terminal-before-cloud",
      hostId: "host-a",
      terminalName: "Terminal before cloud",
      target: {
        kind: "terminal",
        epicId: "epic-1",
        terminalId: "terminal-1",
        tabId: "tab-1",
        paneId: "pane-1",
        tileInstanceId: "terminal-before-cloud",
      },
      cause: "exit",
    });
    appendEntry(invitedEntry("global-before-cloud", "epic-1"));

    render(
      <QueryClientProvider client={queryClient}>
        <NotificationsSessionProvider>
          <div />
        </NotificationsSessionProvider>
      </QueryClientProvider>,
    );

    act(() => {
      resetAuth("signed-in", "alice@example.com", "alice@example.com");
    });

    await waitFor(() => {
      // Mixed mode keeps the host durable-home feed open alongside the cloud
      // relay. Free-tier local sources (app-local / collaboration room) are
      // not reopened as streams; retained store rows are ignored by merge.
      expect(streamClient.subscribedMethods).toEqual([
        "agent.activity.subscribe",
        "notifications.subscribe",
        "host.notifications.cloudFeed.subscribe",
        "host.notifications.feed.subscribe",
      ]);
      // App-local failure rows survive the transition (no feed can reproduce
      // them); the v1 room replica is discarded and refilled by the reopened
      // collaboration stream's own baseline below.
      expect(useAppLocalNotificationsStore.getState().orderedIds).toHaveLength(
        1,
      );
      expect(useNotificationsStore.getState().entryIds).toEqual([]);
    });

    const collaborationDoc = new Y.Doc();
    collaborationDoc
      .getArray<NotificationRoomEntryMap>(NOTIFICATIONS_ARRAY_KEY)
      .push([
        createNotificationRoomEntryMap(
          invitedEntry("global-after-cloud", "epic-1"),
        ),
      ]);
    act(() => {
      streamClient.sessionFor("notifications.subscribe").emitBinaryServerFrame(
        {
          kind: "snapshot",
          meta: { schemaVersion: "2" },
          hasBinaryPayload: true,
        },
        Y.encodeStateAsUpdate(collaborationDoc),
      );
    });
    await waitFor(() => {
      expect(useNotificationsStore.getState().entryIds).toEqual([
        "global-after-cloud",
      ]);
    });
    collaborationDoc.destroy();

    act(() => {
      streamClient.sessionFor("agent.activity.subscribe").emitServerFrame({
        kind: "state",
        servedBy: "cloud",
        byEpic: {
          "epic-1": { working: ["agent-1"], turn: ["agent-1"] },
        },
        hasBinaryPayload: false,
      });
    });

    expect([...getEpicAgentActivity("epic-1").working]).toEqual(["agent-1"]);
    expect(useNotificationsStore.getState().entryIds).toEqual([
      "global-after-cloud",
    ]);

    act(() => {
      streamClient.sessionFor("agent.activity.subscribe").emitStatus("closed");
    });

    // Scoped to the host that closed, and there is only one here.
    expect([...useAgentActivityStore.getState().byHost.values()]).toMatchObject(
      [{ connectionStatus: "closed", servedBy: null }],
    );
    expect(getEpicAgentActivity("epic-1").working.size).toBe(0);
  });

  it("reopens cloud notifications and activity on a replacement local-host client", async () => {
    const queryClient = new QueryClient();
    const firstClient = new MockWsStreamClient();
    hostState.id = mockLocalHostEntry.hostId;
    streamState.client = firstClient;
    streamState.cloudFeedSupport = "supported";

    const view = render(
      <QueryClientProvider client={queryClient}>
        <NotificationsSessionProvider>
          <div />
        </NotificationsSessionProvider>
      </QueryClientProvider>,
    );
    act(() => {
      resetAuth("signed-in", "alice@example.com", "alice@example.com");
    });
    await waitFor(() => {
      expect(firstClient.subscribedMethods).toEqual([
        "agent.activity.subscribe",
        "notifications.subscribe",
        "host.notifications.cloudFeed.subscribe",
        "host.notifications.feed.subscribe",
      ]);
    });

    const secondClient = new MockWsStreamClient();
    act(() => {
      streamState.client = secondClient;
      view.rerender(
        <QueryClientProvider client={queryClient}>
          <NotificationsSessionProvider>
            <div />
          </NotificationsSessionProvider>
        </QueryClientProvider>,
      );
    });

    await waitFor(() => {
      expect(secondClient.subscribedMethods).toEqual([
        "agent.activity.subscribe",
        "notifications.subscribe",
        "host.notifications.cloudFeed.subscribe",
        "host.notifications.feed.subscribe",
      ]);
    });
    expect(firstClient.sessionFor("agent.activity.subscribe").closeCount).toBe(
      1,
    );
    expect(
      firstClient.sessionFor("host.notifications.cloudFeed.subscribe")
        .closeCount,
    ).toBe(1);
    expect(
      firstClient.sessionFor("host.notifications.feed.subscribe").closeCount,
    ).toBe(1);
    expect(firstClient.sessionFor("notifications.subscribe").closeCount).toBe(
      1,
    );
  });

  it("opens both partitioned notification streams only after schema versions negotiate", async () => {
    const queryClient = new QueryClient();
    const incompleteClient = new MockWsStreamClient();
    hostState.id = mockLocalHostEntry.hostId;
    streamState.client = incompleteClient;
    streamState.cloudFeedSupport = "supported";
    streamState.useClientSupport = true;
    // Real client has no negotiated methods yet — mixed mode must stay local.
    vi.spyOn(incompleteClient, "getMethodSupport").mockReturnValue("supported");
    vi.spyOn(incompleteClient, "getMethodSchemaVersion").mockImplementation(
      (method: string) =>
        method === "host.notifications.cloudFeed.subscribe"
          ? { major: 1, minor: 0 }
          : { major: 1, minor: 1 },
    );

    const view = render(
      <QueryClientProvider client={queryClient}>
        <NotificationsSessionProvider>
          <div />
        </NotificationsSessionProvider>
      </QueryClientProvider>,
    );
    act(() => {
      resetAuth("signed-in", "alice@example.com", "alice@example.com");
    });
    await waitFor(() => {
      expect([...incompleteClient.subscribedMethods].sort()).toEqual([
        "agent.activity.subscribe",
        "host.notifications.feed.subscribe",
        "notifications.subscribe",
      ]);
    });
    expect(incompleteClient.subscribedMethods).not.toContain(
      "host.notifications.cloudFeed.subscribe",
    );

    const completeClient = new MockWsStreamClient();
    vi.spyOn(completeClient, "getMethodSupport").mockReturnValue("supported");
    // Cloud feed at `@1.2`, not `@1.1`: `partitionSnapshot` was re-minted to
    // `@1.2`, so `@1.1` is a whole-origin feed and stays out of mixed mode.
    vi.spyOn(completeClient, "getMethodSchemaVersion").mockImplementation(
      (method: string) =>
        method === "host.notifications.cloudFeed.subscribe"
          ? { major: 1, minor: 2 }
          : { major: 1, minor: 2 },
    );
    act(() => {
      streamState.client = completeClient;
      view.rerender(
        <QueryClientProvider client={queryClient}>
          <NotificationsSessionProvider>
            <div />
          </NotificationsSessionProvider>
        </QueryClientProvider>,
      );
    });
    await waitFor(() => {
      expect([...completeClient.subscribedMethods].sort()).toEqual([
        "agent.activity.subscribe",
        "host.notifications.cloudFeed.subscribe",
        "host.notifications.feed.subscribe",
        // Mixed mode keeps the per-user Notifications room replica live -
        // collaboration events are still written there, not to the relay.
        "notifications.subscribe",
      ]);
    });
    streamState.useClientSupport = false;
  });

  it("keeps mixed mode withheld when both stream minors are complete but the unary partition methods have not negotiated", async () => {
    // The other half: the stream axis above can be fully negotiated and
    // mixed mode must STILL stay withheld until `host.notifications.list@2.2`
    // and `host.notifications.markAllRead@1.1` are also known, because those
    // are what license `home: "local"` on the two UNARY calls
    // `useMergedNotificationsActions` makes in mixed mode. Per-floor and
    // wrong-major arithmetic on that gate is already covered directly against
    // `useNotificationFeedModeFor` in `notification-feed-mode.test.tsx`; this
    // pins that the composed provider actually reads the real
    // negotiated-manifest registry for it rather than only the stream mock.
    const queryClient = new QueryClient();
    const streamClient = new MockWsStreamClient();
    hostState.id = mockLocalHostEntry.hostId;
    streamState.client = streamClient;
    streamState.cloudFeedSupport = "supported";
    streamState.useClientSupport = true;
    vi.spyOn(streamClient, "getMethodSupport").mockReturnValue("supported");
    vi.spyOn(streamClient, "getMethodSchemaVersion").mockImplementation(
      (method: string) =>
        method === "host.notifications.cloudFeed.subscribe"
          ? { major: 1, minor: 1 }
          : { major: 1, minor: 2 },
    );
    // Undoes this file's own `beforeEach` staging for every host, including
    // `mockLocalHostEntry.hostId` above - the point of this test is a host
    // that has not (yet) negotiated either unary method at all.
    resetNegotiatedManifests();

    render(
      <QueryClientProvider client={queryClient}>
        <NotificationsSessionProvider>
          <div />
        </NotificationsSessionProvider>
      </QueryClientProvider>,
    );
    act(() => {
      resetAuth("signed-in", "alice@example.com", "alice@example.com");
    });
    await waitFor(() => {
      expect([...streamClient.subscribedMethods].sort()).toEqual([
        "agent.activity.subscribe",
        "host.notifications.feed.subscribe",
        "notifications.subscribe",
      ]);
    });
    expect(streamClient.subscribedMethods).not.toContain(
      "host.notifications.cloudFeed.subscribe",
    );
    streamState.useClientSupport = false;
  });

  it("reopens activity after a recoverable terminal close", async () => {
    const queryClient = new QueryClient();
    const streamClient = new MockWsStreamClient();
    hostState.id = mockLocalHostEntry.hostId;
    streamState.client = streamClient;
    streamState.cloudFeedSupport = "supported";

    render(
      <QueryClientProvider client={queryClient}>
        <NotificationsSessionProvider>
          <div />
        </NotificationsSessionProvider>
      </QueryClientProvider>,
    );
    act(() => {
      resetAuth("signed-in", "alice@example.com", "alice@example.com");
    });
    await waitFor(() => {
      expect(streamClient.subscribedMethods).toEqual([
        "agent.activity.subscribe",
        "notifications.subscribe",
        "host.notifications.cloudFeed.subscribe",
        "host.notifications.feed.subscribe",
      ]);
    });

    vi.useFakeTimers();
    try {
      act(() => {
        streamClient
          .sessionFor("agent.activity.subscribe")
          .emitClosed(fatalClose("UNAUTHORIZED"));
      });
      expect(mockAuth.revalidateCurrentContext).toHaveBeenCalledTimes(0);
      act(() => {
        vi.advanceTimersByTime(HOST_STREAM_REOPEN_INITIAL_BACKOFF_MS);
      });
      expect(streamClient.subscribedMethods).toEqual([
        "agent.activity.subscribe",
        "notifications.subscribe",
        "host.notifications.cloudFeed.subscribe",
        "host.notifications.feed.subscribe",
        "agent.activity.subscribe",
      ]);
      act(() => {
        streamClient
          .sessionFor("agent.activity.subscribe")
          .emitClosed(fatalClose("INCOMPATIBLE"));
        vi.advanceTimersByTime(2 * HOST_STREAM_REOPEN_MAX_BACKOFF_MS);
      });
      // The four initial streams plus the single recoverable reopen above -
      // an INCOMPATIBLE close must add nothing more.
      expect(streamClient.subscribedMethods).toHaveLength(5);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    { method: "agent.activity.subscribe", doorReason: "enrolment_broken" },
    { method: "agent.activity.subscribe", doorReason: "host_claimed" },
    { method: "agent.activity.subscribe", doorReason: null },
    { method: "notifications.subscribe", doorReason: "enrolment_broken" },
    { method: "notifications.subscribe", doorReason: "host_claimed" },
    { method: "notifications.subscribe", doorReason: null },
    {
      method: "host.notifications.feed.subscribe",
      doorReason: "enrolment_broken",
    },
    { method: "host.notifications.feed.subscribe", doorReason: "host_claimed" },
    { method: "host.notifications.feed.subscribe", doorReason: null },
  ] as const)(
    "does not start sign-in recovery for host-token $method close ($doorReason)",
    async ({ method, doorReason }) => {
      const { streamClient } = await renderHostNotificationsProvider();
      act(() => {
        streamClient
          .sessionFor(method)
          .emitClosed(fatalCloseWithDoorReason("UNAUTHORIZED", doorReason));
      });
      expect(mockAuth.revalidateCurrentContext).not.toHaveBeenCalled();
    },
  );

  it.each(["enrolment_broken", "host_claimed", null] as const)(
    "does not start sign-in recovery for the no-pool cloud feed (%s)",
    async (doorReason) => {
      streamState.cloudFeedSupport = "supported";
      const { streamClient } = await renderHostNotificationsProvider();
      await waitFor(() => {
        expect(streamClient.subscribedMethods).toContain(
          "host.notifications.cloudFeed.subscribe",
        );
      });
      act(() => {
        streamClient
          .sessionFor("host.notifications.cloudFeed.subscribe")
          .emitClosed(fatalCloseWithDoorReason("UNAUTHORIZED", doorReason));
      });
      expect(mockAuth.revalidateCurrentContext).not.toHaveBeenCalled();
    },
  );

  it("turns only post-baseline cloud snapshot arrivals into notification displays", async () => {
    const queryClient = new QueryClient();
    const streamClient = new MockWsStreamClient();
    hostState.id = mockLocalHostEntry.hostId;
    streamState.client = streamClient;
    streamState.cloudFeedSupport = "supported";

    render(
      <QueryClientProvider client={queryClient}>
        <NotificationsSessionProvider>
          <div />
        </NotificationsSessionProvider>
      </QueryClientProvider>,
    );
    act(() => {
      resetAuth("signed-in", "alice@example.com", "alice@example.com");
    });
    await waitFor(() => {
      expect(streamClient.subscribedMethods).toEqual([
        "agent.activity.subscribe",
        "notifications.subscribe",
        "host.notifications.cloudFeed.subscribe",
        "host.notifications.feed.subscribe",
      ]);
    });

    const baseline = cloudRow("entry-baseline", 7);
    const cloudSession = streamClient.sessionFor(
      "host.notifications.cloudFeed.subscribe",
    );
    act(() => {
      cloudSession.emitServerFrame({
        kind: "snapshot",
        hasBinaryPayload: false,
        connectionState: "connected",
        version: 7,
        rows: [baseline],
        summary: { totalCount: 1, unreadCount: 1, attentionCount: 0 },
      });
    });
    expect(showNotificationMock).not.toHaveBeenCalled();

    const arrived = cloudRow("entry-arrived", 8);
    act(() => {
      cloudSession.emitServerFrame({
        kind: "snapshot",
        hasBinaryPayload: false,
        connectionState: "connected",
        version: 8,
        rows: [baseline, arrived],
        summary: { totalCount: 2, unreadCount: 2, attentionCount: 0 },
      });
    });
    await waitFor(() => {
      expect(showNotificationMock).toHaveBeenCalledTimes(1);
    });
    expect(showNotificationMock.mock.calls[0]?.[0]).toMatchObject({
      payload: {
        feed: { source: "cloud", id: "entry-arrived" },
        originHostId: "host-a",
      },
    });

    act(() => {
      cloudSession.emitServerFrame({
        kind: "snapshot",
        hasBinaryPayload: false,
        connectionState: "connected",
        version: 8,
        rows: [baseline, arrived],
        summary: { totalCount: 2, unreadCount: 2, attentionCount: 0 },
      });
    });
    expect(showNotificationMock).toHaveBeenCalledTimes(1);
  });

  it("dismisses an active request.opened toast when resolved on either the host or cloud feed", async () => {
    const {
      displayNotificationRows,
      notificationReplaceKey,
      resetNotificationFeedDisplayReceiptsForTests,
    } = await import("@/lib/notifications/notification-display");
    const { toast } = await import("sonner");
    resetNotificationFeedDisplayReceiptsForTests();
    showNotificationMock.mockClear();
    const dismissSpy = vi.spyOn(toast, "dismiss");

    streamState.cloudFeedSupport = "supported";
    const { streamClient } = await renderHostNotificationsProvider();
    await waitFor(() => {
      expect(streamClient.subscribedMethods).toContain(
        "host.notifications.cloudFeed.subscribe",
      );
    });

    const hostRequestRow = {
      feedId: "host:request.opened:chat-secret-c:secret-c",
      source: "host" as const,
      sourceId: "request.opened:chat-secret-c:secret-c",
      originHostId: mockLocalHostEntry.hostId,
      createdAt: 10,
      readAt: null,
      title: "Needs you",
      body: "Question waiting",
      payload: { kind: "chat" as const, epicId: "epic-a", chatId: "chat-a" },
      hostKind: "request.opened" as const,
      appLocalKind: null,
      globalEntry: null,
      severity: "needs_action" as const,
      outcome: null,
      resolvedAt: null,
      sourceRef: "secret-c",
      category: "task" as const,
    };
    const cloudRequestRow = {
      ...hostRequestRow,
      feedId: "cloud:entry-req-cloud-1",
      source: "cloud" as const,
      sourceId: "entry-req-cloud-1",
      payload: {
        kind: "chat" as const,
        epicId: "epic-cloud",
        chatId: "chat-cloud",
      },
      sourceRef: "secret-cloud",
    };
    const target = {
      showNotification: vi.fn(() =>
        Promise.resolve<NotificationShowOutcome>("presented"),
      ),
      playChime: vi.fn(),
      onToastClick: vi.fn(),
      notifies: () => true,
    };
    displayNotificationRows(
      [hostRequestRow],
      target,
      mockLocalHostEntry.hostId,
    );
    act(() => {
      streamClient.session.emitServerFrame({
        kind: "readStateChanged",
        hasBinaryPayload: false,
        ids: ["request.opened:chat-secret-c:secret-c"],
        entityRefs: [{ epicId: "epic-a", chatId: "chat-a" }],
        readAt: 20,
        resolvedAt: 20,
        removedIds: [],
        summary: { unreadCount: 0, attentionCount: 0 },
      });
    });
    expect(dismissSpy).toHaveBeenCalledWith(
      notificationReplaceKey(hostRequestRow),
    );
    const hostRemovedRow = {
      ...hostRequestRow,
      feedId: "host:request.opened:chat-secret-rm:secret-rm",
      sourceId: "request.opened:chat-secret-rm:secret-rm",
      sourceRef: "secret-rm",
    };
    displayNotificationRows(
      [hostRemovedRow],
      target,
      mockLocalHostEntry.hostId,
    );
    act(() => {
      streamClient.session.emitServerFrame({
        kind: "removed",
        hasBinaryPayload: false,
        removedIds: ["request.opened:chat-secret-rm:secret-rm"],
        summary: { unreadCount: 0, attentionCount: 0 },
      });
    });
    expect(dismissSpy).toHaveBeenCalledWith(
      notificationReplaceKey(hostRemovedRow),
    );

    const cloudSession = streamClient.sessionFor(
      "host.notifications.cloudFeed.subscribe",
    );
    act(() => {
      cloudSession.emitServerFrame({
        kind: "snapshot",
        hasBinaryPayload: false,
        connectionState: "connected",
        version: 0,
        rows: [],
        summary: { totalCount: 0, unreadCount: 0, attentionCount: 0 },
      });
    });
    const unresolvedCloudEntry = {
      entryId: "entry-req-cloud-1",
      originHostId: mockLocalHostEntry.hostId,
      coalesceKey: "request.opened:chat-secret-cloud:secret-cloud",
      entry: {
        id: "request.opened:chat-secret-cloud:secret-cloud",
        updatedAt: 10,
        readAt: null,
        kind: "request.opened" as const,
        sourceRef: "secret-cloud",
        severity: "needs_action" as const,
        outcome: null,
        resolvedAt: null,
        epicId: "epic-cloud",
        chatId: "chat-cloud",
        payload: {
          kind: "agent_request" as const,
          epicId: "epic-cloud",
          chatId: "chat-cloud",
          chatTitle: "Cloud chat",
          taskTitle: "Cloud epic",
          requestId: "secret-cloud",
          requestKind: "input" as const,
        },
      },
      presentation: { epicTitle: "Cloud epic", chatTitle: "Cloud chat" },
    };
    act(() => {
      cloudSession.emitServerFrame({
        kind: "snapshot",
        hasBinaryPayload: false,
        connectionState: "connected",
        version: 1,
        rows: [unresolvedCloudEntry],
        summary: { totalCount: 1, unreadCount: 1, attentionCount: 1 },
      });
    });
    await waitFor(() => {
      expect(showNotificationMock).toHaveBeenCalled();
    });
    expect(dismissSpy).toHaveBeenCalledTimes(2);

    act(() => {
      cloudSession.emitServerFrame({
        kind: "snapshot",
        hasBinaryPayload: false,
        connectionState: "connected",
        version: 2,
        rows: [
          {
            ...unresolvedCloudEntry,
            entry: {
              ...unresolvedCloudEntry.entry,
              readAt: 30,
              resolvedAt: 30,
            },
          },
        ],
        summary: { totalCount: 1, unreadCount: 0, attentionCount: 0 },
      });
    });
    expect(dismissSpy).toHaveBeenCalledWith(
      notificationReplaceKey(cloudRequestRow),
    );
  });

  it("reconciles cloud request toasts through accepted copy deltas and keeps stale or replaced requests", async () => {
    const { resetNotificationFeedDisplayReceiptsForTests } =
      await import("@/lib/notifications/notification-display");
    const { toast } = await import("sonner");
    resetNotificationFeedDisplayReceiptsForTests();
    showNotificationMock.mockClear();
    const dismissSpy = vi.spyOn(toast, "dismiss");
    streamState.cloudFeedSupport = "supported";
    const { streamClient } = await renderHostNotificationsProvider();
    await waitFor(() => {
      expect(streamClient.subscribedMethods).toContain(
        "host.notifications.cloudFeed.subscribe",
      );
    });
    const cloudSession = streamClient.sessionFor(
      "host.notifications.cloudFeed.subscribe",
    );
    const publishRows = (
      version: number,
      rows: ReadonlyArray<HostNotificationsCloudFeedRowV112>,
    ): void => {
      act(() => {
        cloudSession.emitServerFrame({
          kind: "snapshot",
          hasBinaryPayload: false,
          connectionState: "connected",
          version,
          rows: [...rows],
          summary: {
            totalCount: rows.length,
            unreadCount: rows.length,
            attentionCount: rows.length,
          },
        });
      });
    };
    const awaitToastDisplayed = async (
      expectedCalls: number,
      expectedToastId: string,
    ): Promise<void> => {
      await waitFor(() =>
        expect(showNotificationMock).toHaveBeenCalledTimes(expectedCalls),
      );
      const { toast } = await import("sonner");
      await waitFor(() => {
        expect(
          toast.getToasts().some((entry) => entry.id === expectedToastId),
        ).toBe(true);
      });
    };
    const reportAndApplyDelta = (input: {
      readonly copyVersion: number;
      readonly rows: ReadonlyArray<HostNotificationEntryV28>;
      readonly patches: ReadonlyArray<{
        readonly entryId: string;
        readonly readAt: number | null;
        readonly resolvedAt: number | null;
      }>;
      readonly hiddenIds: ReadonlyArray<string>;
    }): void => {
      useHostNotificationsStore.setState({ copyReport: input.copyVersion });
      useHostNotificationsStore.getState().applyCopyDelta({
        copyVersion: input.copyVersion,
        rows: [...input.rows],
        patches: [...input.patches],
        hiddenIds: [...input.hiddenIds],
      });
    };

    publishRows(6, []);
    const patched = cloudRequestRow({
      entryId: "entry-patch",
      requestId: "req-patch",
      updatedAt: 10,
      originHostId: "host-a",
      chatId: "chat-patch",
    });
    publishRows(7, [patched]);
    await awaitToastDisplayed(1, 'host:chat:["epic-cloud","chat-patch"]');
    expect(useCloudNotificationsStore.getState().rows).toHaveProperty(
      cloudNotificationFeedId("entry-patch"),
    );
    reportAndApplyDelta({
      copyVersion: 7,
      rows: [],
      patches: [{ entryId: "entry-patch", readAt: 11, resolvedAt: 12 }],
      hiddenIds: [],
    });
    await waitFor(() =>
      expect(dismissSpy).toHaveBeenCalledWith(
        'host:chat:["epic-cloud","chat-patch"]',
      ),
    );

    const hidden = cloudRequestRow({
      entryId: "entry-hidden",
      requestId: "req-hidden",
      updatedAt: 20,
      originHostId: "host-a",
      chatId: "chat-hidden",
    });
    publishRows(8, [hidden]);
    await awaitToastDisplayed(2, 'host:chat:["epic-cloud","chat-hidden"]');
    reportAndApplyDelta({
      copyVersion: 8,
      rows: [],
      patches: [],
      hiddenIds: ["entry-hidden"],
    });
    await waitFor(() =>
      expect(dismissSpy).toHaveBeenCalledWith(
        'host:chat:["epic-cloud","chat-hidden"]',
      ),
    );

    const replaced = cloudRequestRow({
      entryId: "entry-replaced",
      requestId: "req-replaced",
      updatedAt: 30,
      originHostId: "host-a",
      chatId: "chat-replaced",
    });
    publishRows(9, [replaced]);
    await awaitToastDisplayed(3, 'host:chat:["epic-cloud","chat-replaced"]');
    reportAndApplyDelta({
      copyVersion: 9,
      rows: [
        {
          ...replaced.entry,
          id: "request.opened:delta-row:req-replaced",
          sourceRef: "req-replaced",
        },
      ],
      patches: [],
      hiddenIds: ["entry-replaced"],
    });
    expect(dismissSpy).not.toHaveBeenCalledWith(
      'host:chat:["epic-cloud","chat-replaced"]',
    );
    reportAndApplyDelta({
      copyVersion: 9,
      rows: [
        {
          ...replaced.entry,
          id: "request.opened:delta-row:req-replaced",
          sourceRef: "req-replaced",
          resolvedAt: 35,
        },
      ],
      patches: [],
      hiddenIds: ["entry-replaced"],
    });
    await waitFor(() =>
      expect(dismissSpy).toHaveBeenCalledWith(
        'host:chat:["epic-cloud","chat-replaced"]',
      ),
    );

    const stale = cloudRequestRow({
      entryId: "entry-stale",
      requestId: "req-stale",
      updatedAt: 40,
      originHostId: "host-a",
      chatId: "chat-stale",
    });
    publishRows(10, [stale]);
    await awaitToastDisplayed(4, 'host:chat:["epic-cloud","chat-stale"]');
    reportAndApplyDelta({
      copyVersion: 9,
      rows: [],
      patches: [{ entryId: "entry-stale", readAt: 41, resolvedAt: 42 }],
      hiddenIds: [],
    });
    expect(dismissSpy).not.toHaveBeenCalledWith(
      'host:chat:["epic-cloud","chat-stale"]',
    );
    reportAndApplyDelta({
      copyVersion: 10,
      rows: [],
      patches: [{ entryId: "entry-stale", readAt: 41, resolvedAt: 42 }],
      hiddenIds: [],
    });
    await waitFor(() =>
      expect(dismissSpy).toHaveBeenCalledWith(
        'host:chat:["epic-cloud","chat-stale"]',
      ),
    );

    const otherOrigin = cloudRequestRow({
      entryId: "entry-other-origin",
      requestId: "req-other",
      updatedAt: 50,
      originHostId: "host-b",
      chatId: "chat-other",
    });
    publishRows(11, [otherOrigin]);
    await awaitToastDisplayed(5, 'host:chat:["epic-cloud","chat-other"]');
    useHostNotificationsStore.getState().noteDeltaOrigin("host-b");
    useHostNotificationsStore.getState().setOriginReport("host-b", 11);
    useHostNotificationsStore.getState().applyOriginCopyDelta("host-b", {
      copyVersion: 11,
      rows: [],
      patches: [{ entryId: "entry-other-origin", readAt: 51, resolvedAt: 51 }],
      hiddenIds: [],
    });
    await waitFor(() =>
      expect(dismissSpy).toHaveBeenCalledWith(
        'host:chat:["epic-cloud","chat-other"]',
      ),
    );
  });

  it("dismisses cloud E1 and displays E2 when a replacement shares its coalesceKey", async () => {
    const { resetNotificationFeedDisplayReceiptsForTests } =
      await import("@/lib/notifications/notification-display");
    const { toast } = await import("sonner");
    resetNotificationFeedDisplayReceiptsForTests();
    showNotificationMock.mockClear();
    const dismissSpy = vi.spyOn(toast, "dismiss");
    streamState.cloudFeedSupport = "supported";
    const { streamClient } = await renderHostNotificationsProvider();
    await waitFor(() => {
      expect(streamClient.subscribedMethods).toContain(
        "host.notifications.cloudFeed.subscribe",
      );
    });
    const cloudSession = streamClient.sessionFor(
      "host.notifications.cloudFeed.subscribe",
    );
    const publishRows = (
      version: number,
      rows: ReadonlyArray<HostNotificationsCloudFeedRowV112>,
    ): void => {
      act(() => {
        cloudSession.emitServerFrame({
          kind: "snapshot",
          hasBinaryPayload: false,
          connectionState: "connected",
          version,
          rows: [...rows],
          summary: {
            totalCount: rows.length,
            unreadCount: rows.length,
            attentionCount: rows.length,
          },
        });
      });
    };
    const toastId = 'host:chat:["epic-cloud","chat-shared"]';
    const e1 = {
      ...cloudRequestRow({
        entryId: "e1",
        requestId: "req-1",
        updatedAt: 10,
        originHostId: "host-a",
        chatId: "chat-shared",
      }),
      coalesceKey: "request.opened:chat-shared",
    };
    const e2 = {
      ...cloudRequestRow({
        entryId: "e2",
        requestId: "req-2",
        updatedAt: 20,
        originHostId: "host-a",
        chatId: "chat-shared",
      }),
      coalesceKey: "request.opened:chat-shared",
    };

    publishRows(0, []);
    publishRows(1, [e1]);
    await waitFor(() => expect(showNotificationMock).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(toast.getToasts().some((entry) => entry.id === toastId)).toBe(
        true,
      ),
    );
    publishRows(2, [e2]);
    await waitFor(() => expect(dismissSpy).toHaveBeenCalledTimes(1));
    expect(dismissSpy).toHaveBeenCalledWith(toastId);
    await waitFor(() => expect(showNotificationMock).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(toast.getToasts().some((entry) => entry.id === toastId)).toBe(
        true,
      ),
    );
    publishRows(3, []);
    await waitFor(() => expect(dismissSpy).toHaveBeenCalledTimes(2));
  });

  it("dismisses a host request.opened toast resolved with a null sourceRef", async () => {
    const {
      displayNotificationRows,
      notificationReplaceKey,
      resetNotificationFeedDisplayReceiptsForTests,
    } = await import("@/lib/notifications/notification-display");
    const { toast } = await import("sonner");
    resetNotificationFeedDisplayReceiptsForTests();
    const { streamClient } = await renderHostNotificationsProvider();
    await waitFor(() => {
      expect(streamClient.subscribedMethods).toContain(
        "host.notifications.feed.subscribe",
      );
    });
    const hostSession = streamClient.sessionFor(
      "host.notifications.feed.subscribe",
    );
    const dismissSpy = vi.spyOn(toast, "dismiss");
    const requestRow = {
      feedId: "host:request.opened:request.opened:null-ref",
      source: "host" as const,
      sourceId: "request.opened:null-ref",
      originHostId: mockLocalHostEntry.hostId,
      createdAt: 10,
      readAt: null,
      title: "Needs you",
      body: "Question waiting",
      payload: {
        kind: "chat" as const,
        epicId: "epic-null",
        chatId: "chat-null",
      },
      hostKind: "request.opened" as const,
      appLocalKind: null,
      globalEntry: null,
      severity: "needs_action" as const,
      outcome: null,
      resolvedAt: null,
      sourceRef: null,
      category: "task" as const,
    };
    const request = {
      id: "request.opened:null-ref",
      updatedAt: 10,
      readAt: null,
      kind: "request.opened" as const,
      sourceRef: null,
      severity: "needs_action" as const,
      outcome: null,
      resolvedAt: null,
      epicId: "epic-null",
      chatId: "chat-null",
      payload: {
        kind: "agent_request" as const,
        epicId: "epic-null",
        chatId: "chat-null",
        chatTitle: "Chat",
        taskTitle: "Task",
        requestId: "request.opened:null-ref",
        requestKind: "input" as const,
      },
    };
    displayNotificationRows(
      [requestRow],
      {
        showNotification: showNotificationMock,
        playChime: vi.fn(),
        onToastClick: vi.fn(),
        notifies: () => true,
      },
      mockLocalHostEntry.hostId,
    );
    const toastId = 'host:chat:["epic-null","chat-null"]';
    await waitFor(() =>
      expect(toast.getToasts().some((entry) => entry.id === toastId)).toBe(
        true,
      ),
    );
    act(() => {
      hostSession.emitServerFrame({
        kind: "upserted",
        hasBinaryPayload: false,
        entry: { ...request, updatedAt: 20, resolvedAt: 20 },
        removedIds: [],
        summary: { unreadCount: 0, attentionCount: 0 },
      });
    });
    await waitFor(() => expect(dismissSpy).toHaveBeenCalledWith(toastId));
    expect(notificationReplaceKey(requestRow)).toBe(toastId);
  });

  it("dismisses a host request toast resolved only by a cloud row with null sourceRef", async () => {
    const actualDisplay = await vi.importActual<
      typeof import("@/lib/notifications/notification-display")
    >("@/lib/notifications/notification-display");
    const { toast } = await import("sonner");
    actualDisplay.resetNotificationFeedDisplayReceiptsForTests();
    showNotificationMock.mockClear();
    streamState.cloudFeedSupport = "supported";
    const dismissSpy = vi.spyOn(toast, "dismiss");
    const { streamClient } = await renderHostNotificationsProvider();
    await waitFor(() => {
      expect(streamClient.subscribedMethods).toContain(
        "host.notifications.cloudFeed.subscribe",
      );
    });
    const cloudSession = streamClient.sessionFor(
      "host.notifications.cloudFeed.subscribe",
    );
    const publishCloudRows = (
      version: number,
      rows: ReadonlyArray<HostNotificationsCloudFeedRowV112>,
    ): void => {
      act(() => {
        cloudSession.emitServerFrame({
          kind: "snapshot",
          hasBinaryPayload: false,
          connectionState: "connected",
          version,
          rows: [...rows],
          summary: {
            totalCount: rows.length,
            unreadCount: rows.length,
            attentionCount: rows.length,
          },
        });
      });
    };
    publishCloudRows(0, []);

    const requestId = "req-cross-null";
    const hostRequest = {
      id: "request.opened:host-wire-null",
      updatedAt: 10,
      readAt: null,
      kind: "request.opened" as const,
      sourceRef: null,
      severity: "needs_action" as const,
      outcome: null,
      resolvedAt: null,
      epicId: "epic-cross-null",
      chatId: "chat-cross-null",
      payload: {
        kind: "agent_request" as const,
        epicId: "epic-cross-null",
        chatId: "chat-cross-null",
        chatTitle: "Chat",
        taskTitle: "Task",
        requestId,
        requestKind: "input" as const,
      },
    };
    await actualDisplay.displayHostChannelEmission(
      [hostRequest],
      {
        showNotification: showNotificationMock,
        playChime: vi.fn(),
        onToastClick: vi.fn(),
        notifies: () => true,
      },
      mockLocalHostEntry.hostId,
    );
    expect(showNotificationMock).toHaveBeenCalledTimes(1);
    const toastId = showNotificationMock.mock.calls[0][0].replaceKey;
    if (toastId === null) {
      throw new Error("Expected the host request toast id");
    }
    await waitFor(() =>
      expect(toast.getToasts().some((entry) => entry.id === toastId)).toBe(
        true,
      ),
    );

    const cloudArrival = {
      entryId: "cloud-entry-cross-null",
      originHostId: mockLocalHostEntry.hostId,
      coalesceKey: hostRequest.id,
      entry: {
        ...hostRequest,
        id: "cloud-entry-cross-null",
      },
      presentation: { epicTitle: "Task", chatTitle: "Chat" },
    };
    publishCloudRows(1, [cloudArrival]);
    expect(showNotificationMock).toHaveBeenCalledTimes(1);

    publishCloudRows(2, [
      {
        ...cloudArrival,
        entry: { ...cloudArrival.entry, updatedAt: 30, resolvedAt: 30 },
      },
    ]);

    await waitFor(() => expect(dismissSpy).toHaveBeenCalledWith(toastId));
  });

  it("clears tracked request toasts when the account signs out", async () => {
    const {
      displayNotificationRows,
      dismissResolvedRequestNotificationToasts,
      resetNotificationFeedDisplayReceiptsForTests,
      notificationReplaceKey,
    } = await import("@/lib/notifications/notification-display");
    const { toast } = await import("sonner");
    resetNotificationFeedDisplayReceiptsForTests();
    const dismissSpy = vi.spyOn(toast, "dismiss");
    const { streamClient } = await renderHostNotificationsProvider();
    await waitFor(() => {
      expect(streamClient.subscribedMethods).toContain(
        "host.notifications.feed.subscribe",
      );
    });
    const requestRow = {
      feedId: "host:request.opened:request.opened:chat-signout:req-signout",
      source: "host" as const,
      sourceId: "request.opened:chat-signout:req-signout",
      originHostId: mockLocalHostEntry.hostId,
      createdAt: 10,
      readAt: null,
      title: "Needs you",
      body: "Question waiting",
      payload: { kind: "chat" as const, epicId: "epic-a", chatId: "chat-a" },
      hostKind: "request.opened" as const,
      appLocalKind: null,
      globalEntry: null,
      severity: "needs_action" as const,
      outcome: null,
      resolvedAt: null,
      sourceRef: "req-signout",
      category: "task" as const,
    };
    displayNotificationRows(
      [requestRow],
      {
        showNotification: showNotificationMock,
        playChime: vi.fn(),
        onToastClick: vi.fn(),
        notifies: () => true,
      },
      mockLocalHostEntry.hostId,
    );
    act(() => {
      useAuthStore.getState().setSignedOut();
    });
    await waitFor(() => {
      expect(
        streamClient.sessionFor("host.notifications.feed.subscribe").closeCount,
      ).toBeGreaterThan(0);
    });
    dismissSpy.mockClear();
    dismissResolvedRequestNotificationToasts({
      requestIds: ["req-signout"],
      cloudEntryIds: [],
      hostNotificationIds: [],
    });
    expect(dismissSpy).not.toHaveBeenCalledWith(
      notificationReplaceKey(requestRow),
    );
  });

  it("never lets an independently arriving cloud completion consume a local failure", async () => {
    // `sessionFor`, not `.session`: mixed mode opens the host feed stream
    // AFTER the cloud one, so the bare accessor - which answers with the
    // LAST session opened - would deliver this cloud snapshot to the host
    // feed handler, which does not record cloud receipts.
    const queryClient = new QueryClient();
    const streamClient = new MockWsStreamClient();
    hostState.id = mockLocalHostEntry.hostId;
    streamState.client = streamClient;
    streamState.cloudFeedSupport = "supported";
    useAppLocalNotificationsStore
      .getState()
      .activateIdentity("alice@example.com");

    render(
      <QueryClientProvider client={queryClient}>
        <NotificationsSessionProvider>
          <div />
        </NotificationsSessionProvider>
      </QueryClientProvider>,
    );
    act(() => {
      resetAuth("signed-in", "alice@example.com", "alice@example.com");
    });
    await waitFor(() => {
      expect(streamClient.subscribedMethods).toContain(
        "host.notifications.cloudFeed.subscribe",
      );
    });
    const baseline = cloudRow("cloud-entry-baseline", 10);

    act(() => {
      streamClient
        .sessionFor("host.notifications.cloudFeed.subscribe")
        .emitServerFrame({
          kind: "snapshot",
          hasBinaryPayload: false,
          connectionState: "connected",
          version: 1,
          rows: [baseline],
          summary: { totalCount: 1, unreadCount: 1, attentionCount: 0 },
        });
    });
    const baselineObservation = await waitFor(() => {
      const observation = useAppLocalNotificationsStore
        .getState()
        .observedCompletionsByHost[baseline.originHostId]?.find(
          (completion) => completion.id === baseline.entryId,
        );
      expect(observation).toBeDefined();
      return observation;
    });
    if (baselineObservation === undefined) {
      throw new Error("Expected the cloud baseline receipt");
    }
    useAppLocalNotificationsStore.getState().upsert({
      id: "cross-plane-later-failure",
      originHostId: baseline.originHostId,
      updatedAt: 25,
      readAt: null,
      kind: "stream.transport.error",
      sourceRef: "chat-cloud",
      payload: {
        kind: "chat",
        epicId: "epic-cloud",
        chatId: "chat-cloud",
      },
      message: "Later failure",
      detail: null,
    });
    useAppLocalNotificationsStore.getState().observeCompletion(
      baseline.originHostId,
      {
        id: baseline.entryId,
        occurrenceKey: baselineObservation.occurrenceKey,
      },
      { epicId: "epic-cloud", chatId: "chat-cloud" },
      26,
    );
    expect(
      useAppLocalNotificationsStore.getState().byId["cross-plane-later-failure"]
        .readAt,
    ).toBeNull();

    const otherHostCompletion = {
      ...cloudRow("cloud-entry-other-host", baseline.entry.updatedAt),
      originHostId: "host-b",
    };
    act(() => {
      streamClient
        .sessionFor("host.notifications.cloudFeed.subscribe")
        .emitServerFrame({
          kind: "snapshot",
          hasBinaryPayload: false,
          connectionState: "connected",
          version: 2,
          rows: [baseline, otherHostCompletion],
          summary: { totalCount: 2, unreadCount: 2, attentionCount: 0 },
        });
    });
    await waitFor(() => {
      expect(
        useAppLocalNotificationsStore.getState().observedCompletionsByHost[
          "host-b"
        ],
      ).toBeDefined();
    });
    expect(
      useAppLocalNotificationsStore.getState().byId["cross-plane-later-failure"]
        .readAt,
    ).toBeNull();

    useAppLocalNotificationsStore.getState().upsert({
      id: "stale-frame-failure",
      originHostId: baseline.originHostId,
      updatedAt: 30,
      readAt: null,
      kind: "stream.transport.error",
      sourceRef: "chat-cloud",
      payload: {
        kind: "chat",
        epicId: "epic-cloud",
        chatId: "chat-cloud",
      },
      message: "Failure after the accepted cloud snapshot",
      detail: null,
    });
    const staleCompletion = cloudRow("cloud-entry-stale", 5);
    act(() => {
      streamClient
        .sessionFor("host.notifications.cloudFeed.subscribe")
        .emitServerFrame({
          kind: "snapshot",
          hasBinaryPayload: false,
          connectionState: "connected",
          version: 1,
          rows: [baseline, staleCompletion],
          summary: { totalCount: 2, unreadCount: 2, attentionCount: 0 },
        });
    });
    expect(
      useAppLocalNotificationsStore
        .getState()
        .observedCompletionsByHost[baseline.originHostId]?.some(
          (completion) => completion.id === staleCompletion.entryId,
        ),
    ).toBe(false);
    expect(
      useAppLocalNotificationsStore.getState().byId["stale-frame-failure"]
        .readAt,
    ).toBeNull();

    const arrived = {
      ...cloudRow("cloud-entry-arrived", baseline.entry.updatedAt),
      coalesceKey: baseline.coalesceKey,
      entry: {
        ...cloudRow("cloud-entry-arrived", baseline.entry.updatedAt).entry,
        sourceRef: baseline.entry.sourceRef,
      },
    };
    act(() => {
      streamClient
        .sessionFor("host.notifications.cloudFeed.subscribe")
        .emitServerFrame({
          kind: "snapshot",
          hasBinaryPayload: false,
          connectionState: "connected",
          version: 3,
          rows: [baseline, otherHostCompletion, arrived],
          summary: { totalCount: 2, unreadCount: 2, attentionCount: 0 },
        });
    });
    await waitFor(() => {
      expect(
        useAppLocalNotificationsStore.getState().byId[
          "cross-plane-later-failure"
        ].readAt,
      ).toBeNull();
      expect(
        useAppLocalNotificationsStore.getState().byId["stale-frame-failure"]
          .readAt,
      ).toBeNull();
    });
  });

  it("keeps the cloud rows, without ownership, across an A to null to A binding cycle", async () => {
    const queryClient = new QueryClient();
    const streamClient = new MockWsStreamClient();
    hostState.id = mockLocalHostEntry.hostId;
    streamState.client = streamClient;
    streamState.cloudFeedSupport = "supported";

    const view = render(
      <QueryClientProvider client={queryClient}>
        <NotificationsSessionProvider>
          <div />
        </NotificationsSessionProvider>
      </QueryClientProvider>,
    );

    act(() => {
      resetAuth("signed-in", "alice@example.com", "alice@example.com");
    });
    await waitFor(() => {
      expect(streamClient.subscribedMethods).toEqual([
        "agent.activity.subscribe",
        "notifications.subscribe",
        "host.notifications.cloudFeed.subscribe",
        "host.notifications.feed.subscribe",
      ]);
    });
    act(() => {
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [cloudRow("entry-a", 7)],
        summary: { totalCount: 1, unreadCount: 1, attentionCount: 0 },
        version: 7,
      });
      hostState.id = null;
      view.rerender(
        <QueryClientProvider client={queryClient}>
          <NotificationsSessionProvider>
            <div />
          </NotificationsSessionProvider>
        </QueryClientProvider>,
      );
    });
    await waitFor(() => {
      const cloud = useCloudNotificationsStore.getState();
      expect(cloud.hasSnapshot).toBe(false);
      expect(Object.keys(cloud.rows)).toEqual([
        cloudNotificationFeedId("entry-a"),
      ]);
      expect(cloud.version).toBeNull();
      expect(cloud.connectionState).toBe("reconnecting");
    });

    act(() => {
      hostState.id = mockLocalHostEntry.hostId;
      view.rerender(
        <QueryClientProvider client={queryClient}>
          <NotificationsSessionProvider>
            <div />
          </NotificationsSessionProvider>
        </QueryClientProvider>,
      );
    });
    await waitFor(() => {
      expect(streamClient.subscribedMethods).toEqual([
        "agent.activity.subscribe",
        "notifications.subscribe",
        "host.notifications.cloudFeed.subscribe",
        "host.notifications.feed.subscribe",
        "agent.activity.subscribe",
        "notifications.subscribe",
        "host.notifications.cloudFeed.subscribe",
        "host.notifications.feed.subscribe",
      ]);
      expect(useCloudNotificationsStore.getState().hasSnapshot).toBe(false);
      expect(useCloudNotificationsStore.getState().connectionState).toBe(
        "connecting",
      );
    });
  });

  it("drops a snapshot frame from the previous account's still-open stream when the signed-in account changes in one step", async () => {
    const queryClient = new QueryClient();
    const streamClient = new MockWsStreamClient();
    hostState.id = mockLocalHostEntry.hostId;
    streamState.client = streamClient;
    streamState.cloudFeedSupport = "supported";
    const accountA = "user-a-cross-window";
    const accountB = "user-b-cross-window";
    const readFeed = (accountId: string) => {
      const address = notificationFeedReplicaAddress(
        accountId,
        mockLocalHostEntry.hostId,
      );
      if (address === null) throw new Error("Expected a feed address");
      return viewReplicaStore.read(notificationFeedReplicaService, address);
    };

    render(
      <QueryClientProvider client={queryClient}>
        <NotificationsSessionProvider>
          <div />
        </NotificationsSessionProvider>
      </QueryClientProvider>,
    );
    act(() => {
      resetAuth("signed-in", accountA, "a@example.com");
    });
    await waitFor(() => {
      expect(streamClient.subscribedMethods).toContain(
        "host.notifications.cloudFeed.subscribe",
      );
    });
    await viewReplicaStore.warm(accountA);
    await viewReplicaStore.warm(accountB);
    const cloudSession = streamClient.sessionFor(
      "host.notifications.cloudFeed.subscribe",
    );
    const baseline = cloudRow("entry-baseline", 7);
    act(() => {
      cloudSession.emitServerFrame({
        kind: "snapshot",
        hasBinaryPayload: false,
        connectionState: "connected",
        version: 7,
        rows: [baseline],
        summary: { totalCount: 1, unreadCount: 1, attentionCount: 0 },
      });
    });
    expect(readFeed(accountA)?.sourceGeneration).toBe(7);
    expect(readFeed(accountB)).toBeNull();
    showNotificationMock.mockClear();

    // The cross-window snapshot projection signs the other account in with
    // no `signing-in` between, and a frame already in A's stream is delivered
    // before React flushes the effect that closes it. Neither call is wrapped
    // in `act`, so no effect runs in between.
    resetAuth("signed-in", accountB, "b@example.com");
    cloudSession.emitServerFrame({
      kind: "snapshot",
      hasBinaryPayload: false,
      connectionState: "connected",
      version: 8,
      rows: [baseline, cloudRow("entry-arrived", 8)],
      summary: { totalCount: 2, unreadCount: 2, attentionCount: 0 },
    });

    expect(readFeed(accountB)).toBeNull();
    expect(readFeed(accountA)?.sourceGeneration).toBe(7);
    await act(async () => {
      await Promise.resolve();
    });
    expect(showNotificationMock).not.toHaveBeenCalled();
  });

  it("keeps every row, without cloud ownership, when the same host's websocket client is replaced", async () => {
    const queryClient = new QueryClient();
    const firstClient = new MockWsStreamClient();
    const replacementClient = new MockWsStreamClient();
    hostState.id = mockLocalHostEntry.hostId;
    streamState.client = firstClient;
    streamState.cloudFeedSupport = "supported";
    useHostNotificationsStore.getState().applySnapshot({
      attention: { entries: [], nextCursor: null },
      recent: {
        entries: [
          hostEntry({
            id: "retained-local-row",
            epicId: "epic-local",
            chatId: "chat-local",
            severity: "done",
          }),
        ],
        nextCursor: null,
      },
      summary: { unreadCount: 1, attentionCount: 0 },
    });

    const view = render(
      <QueryClientProvider client={queryClient}>
        <NotificationsSessionProvider>
          <div />
        </NotificationsSessionProvider>
      </QueryClientProvider>,
    );
    act(() => {
      resetAuth("signed-in", "alice@example.com", "alice@example.com");
    });
    await waitFor(() => {
      expect(firstClient.subscribedMethods).toEqual([
        "agent.activity.subscribe",
        "notifications.subscribe",
        "host.notifications.cloudFeed.subscribe",
        "host.notifications.feed.subscribe",
      ]);
    });
    act(() => {
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [cloudRow("entry-a", 7)],
        summary: { totalCount: 1, unreadCount: 1, attentionCount: 0 },
        version: 7,
      });
      streamState.client = replacementClient;
      view.rerender(
        <QueryClientProvider client={queryClient}>
          <NotificationsSessionProvider>
            <div />
          </NotificationsSessionProvider>
        </QueryClientProvider>,
      );
    });
    await waitFor(() => {
      expect(replacementClient.subscribedMethods).toEqual([
        "agent.activity.subscribe",
        "notifications.subscribe",
        "host.notifications.cloudFeed.subscribe",
        "host.notifications.feed.subscribe",
      ]);
      // The list stays as it was until the replacement's snapshots land, and
      // none of it is authoritative: no bulk gesture can name the old feed.
      const cloud = useCloudNotificationsStore.getState();
      expect(cloud.hasSnapshot).toBe(false);
      expect(Object.keys(cloud.rows)).toEqual([
        cloudNotificationFeedId("entry-a"),
      ]);
      expect(cloud.version).toBeNull();
      expect(cloud.connectionState).toBe("connecting");
      expect(
        useHostNotificationsStore.getState().byId["retained-local-row"],
      ).toBeDefined();
    });
  });

  it("retains cloud overlays when the serving host switches within the same account", async () => {
    const queryClient = new QueryClient();
    const firstClient = new MockWsStreamClient();
    const secondClient = new MockWsStreamClient();
    hostState.id = "host-a";
    streamState.client = firstClient;
    streamState.cloudFeedSupport = "supported";

    const view = render(
      <QueryClientProvider client={queryClient}>
        <NotificationsSessionProvider>
          <div />
        </NotificationsSessionProvider>
      </QueryClientProvider>,
    );
    act(() => {
      resetAuth("signed-in", "alice@example.com", "alice@example.com");
    });
    await waitFor(() => {
      expect(firstClient.subscribedMethods).toContain(
        "host.notifications.cloudFeed.subscribe",
      );
    });

    // Host A serves v10 and confirms a clear at v12.
    act(() => {
      const store = useCloudNotificationsStore.getState();
      store.applySnapshot({
        rows: [cloudRow("entry-cleared", 10)],
        summary: { totalCount: 1, unreadCount: 1, attentionCount: 0 },
        version: 10,
      });
      store.confirmEntryClearOverlay({
        entryId: "entry-cleared",
        version: 12,
        accountId: store.accountId,
        overlayEpoch: store.overlayEpoch,
      });
    });
    expect(useCloudNotificationsStore.getState().rows).toEqual({});

    // Serving host switches from host-a to host-b for the same account.
    act(() => {
      hostState.id = "host-b";
      streamState.client = secondClient;
      view.rerender(
        <QueryClientProvider client={queryClient}>
          <NotificationsSessionProvider>
            <div />
          </NotificationsSessionProvider>
        </QueryClientProvider>,
      );
    });
    await waitFor(() => {
      expect(secondClient.subscribedMethods).toContain(
        "host.notifications.cloudFeed.subscribe",
      );
    });

    // Host B's first snapshot is still at v11 (before the v12 clear floor);
    // the retained overlay must keep entry-cleared hidden.
    act(() => {
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [cloudRow("entry-cleared", 10)],
        summary: { totalCount: 1, unreadCount: 1, attentionCount: 0 },
        version: 11,
      });
    });
    expect(useCloudNotificationsStore.getState().rows).toEqual({});
    expect(useCloudNotificationsStore.getState().summary).toEqual({
      totalCount: 0,
      unreadCount: 0,
      attentionCount: 0,
    });
  });

  it("keeps retained v1 rows while a rebuilt client's capability is pending offline", async () => {
    const queryClient = new QueryClient();
    const streamClient = new WsStreamClient({
      clientIdentity: TEST_CLIENT_IDENTITY,
      registry: hostStreamRpcRegistry,
      // This endpoint resolves no host, so there is none to name.
      hostId: null,
      endpoint: () => null,
      bearer: () => null,
      userId: AUTHENTICATED_USER_FIXTURE_ID,
      auth: null,
      clock: null,
      hostCredentialMint: null,
      onHostCredentialState: null,
      evidence: NO_TRANSPORT_EVIDENCE,
      webSocketFactory: {
        create: () => {
          throw new Error("offline client must not dial");
        },
      },
      dialTimeoutMs: 1_000,
      openAckTimeoutMs: 1_000,
      pingIntervalMs: 25_000,
      pongTimeoutMs: 50_000,
      initialBackoffMs: 10,
      maxBackoffMs: 1_000,
    });
    const subscribeSpy = vi.spyOn(streamClient, "subscribe");
    // The notification room offers its held state vector and the host's feed
    // reads its open request, each at every subscribe, so both open through
    // the params provider.
    const providerSubscribeSpy = vi.spyOn(
      streamClient,
      "subscribeWithParamsProvider",
    );
    hostState.id = mockLocalHostEntry.hostId;
    streamState.client = streamClient;
    streamState.useClientSupport = true;
    useHostNotificationsStore.getState().applySnapshot({
      attention: { entries: [], nextCursor: null },
      recent: {
        entries: [
          hostEntry({
            id: "retained-local-row",
            epicId: "epic-local",
            chatId: "chat-local",
            severity: "done",
          }),
        ],
        nextCursor: null,
      },
      summary: { unreadCount: 1, attentionCount: 0 },
    });

    const view = render(
      <QueryClientProvider client={queryClient}>
        <NotificationsSessionProvider>
          <div />
        </NotificationsSessionProvider>
      </QueryClientProvider>,
    );
    act(() => {
      resetAuth("signed-in", "alice@example.com", "alice@example.com");
    });
    await waitFor(() => {
      expect(subscribeSpy.mock.calls.map(([method]) => method)).toEqual([
        "agent.activity.subscribe",
      ]);
      expect(providerSubscribeSpy.mock.calls.map(([method]) => method)).toEqual(
        ["notifications.subscribe", "host.notifications.feed.subscribe"],
      );
    });
    expect(
      useHostNotificationsStore.getState().byId["retained-local-row"],
    ).toBeDefined();
    expect(
      streamClient.getMethodSupport("host.notifications.cloudFeed.subscribe"),
    ).toBe("unknown");
    view.unmount();
    streamClient.close("test-complete");
  });

  it("reopens the stream and resets the local replica on signed-in user switches", async () => {
    const queryClient = new QueryClient();
    const streams: ControlledStream[] = [];
    __setNotificationsStreamFactoryForTests((_callbacks) => {
      const stream: ControlledStream = { closeCount: 0 };
      streams.push(stream);
      return {
        applyUpdate: () => undefined,
        close: () => {
          stream.closeCount += 1;
        },
      };
    });

    render(
      <QueryClientProvider client={queryClient}>
        <NotificationsSessionProvider>
          <div />
        </NotificationsSessionProvider>
      </QueryClientProvider>,
    );

    act(() => {
      resetAuth("signed-in", "alice@example.com", "alice@example.com");
      useAppLocalNotificationsStore
        .getState()
        .activateIdentity("alice@example.com");
    });

    await waitFor(() => {
      expect(streams).toHaveLength(1);
    });

    act(() => {
      appendEntry(invitedEntry("n-1", "epic-alpha"));
    });

    await waitFor(() => {
      expect(useNotificationsStore.getState().entries).toHaveLength(1);
    });
    useHostNotificationsStore.getState().applySnapshot({
      attention: { entries: [], nextCursor: null },
      recent: {
        entries: [
          hostEntry({
            id: "host-before-user-switch",
            epicId: "epic-alpha",
            chatId: "chat-alpha",
            severity: "done",
          }),
        ],
        nextCursor: null,
      },
      summary: { unreadCount: 1, attentionCount: 0 },
    });
    __setAgentActivityStateForTests(
      {
        "epic-alpha": {
          working: ["agent-before-host-switch"],
          turn: ["agent-before-host-switch"],
        },
      },
      "local",
      "connected",
    );
    emitTerminalCrashedNotification({
      instanceId: "terminal-before-user-switch",
      hostId: "host-a",
      terminalName: "Terminal before user switch",
      target: {
        kind: "terminal",
        epicId: "epic-alpha",
        terminalId: "chat-alpha",
        tabId: "view-tab",
        paneId: "pane",
        tileInstanceId: "terminal-before-user-switch",
      },
      cause: "exit",
    });

    act(() => {
      resetAuth("signed-in", "bob@example.com", "bob@example.com");
    });

    await waitFor(() => {
      expect(streams).toHaveLength(2);
      expect(streams[0].closeCount).toBe(1);
      expect(useNotificationsStore.getState().entries).toEqual([]);
      expect(useHostNotificationsStore.getState().byId).toEqual({});
      expect(
        Object.keys(useAppLocalNotificationsStore.getState().byId),
      ).not.toHaveLength(0);
    });
  });

  it("resets collaboration and host replicas on a same-email different-userId switch", async () => {
    // Two distinct canonical userIds sharing one email: an email-keyed
    // identity comparison would misclassify this as an idle re-render and
    // leave user-a's collaboration/host rows visible to user-b. The provider
    // must key off `contextMetadata.userId`, not `profile.email`.
    const queryClient = new QueryClient();
    const streams: ControlledStream[] = [];
    __setNotificationsStreamFactoryForTests((_callbacks) => {
      const stream: ControlledStream = { closeCount: 0 };
      streams.push(stream);
      return {
        applyUpdate: () => undefined,
        close: () => {
          stream.closeCount += 1;
        },
      };
    });

    render(
      <QueryClientProvider client={queryClient}>
        <NotificationsSessionProvider>
          <div />
        </NotificationsSessionProvider>
      </QueryClientProvider>,
    );

    act(() => {
      resetAuth("signed-in", "user-a", "shared@example.com");
      useAppLocalNotificationsStore.getState().activateIdentity("user-a");
    });

    await waitFor(() => {
      expect(streams).toHaveLength(1);
    });

    act(() => {
      appendEntry(invitedEntry("n-user-a", "epic-alpha"));
    });

    await waitFor(() => {
      expect(useNotificationsStore.getState().entries).toHaveLength(1);
    });
    useHostNotificationsStore.getState().applySnapshot({
      attention: { entries: [], nextCursor: null },
      recent: {
        entries: [
          hostEntry({
            id: "host-user-a",
            epicId: "epic-alpha",
            chatId: "chat-alpha",
            severity: "done",
          }),
        ],
        nextCursor: null,
      },
      summary: { unreadCount: 1, attentionCount: 0 },
    });
    emitTerminalCrashedNotification({
      instanceId: "terminal-user-a",
      hostId: "host-a",
      terminalName: "User A terminal",
      target: {
        kind: "terminal",
        epicId: "epic-alpha",
        terminalId: "chat-alpha",
        tabId: "view-tab",
        paneId: "pane",
        tileInstanceId: "terminal-user-a",
      },
      cause: "exit",
    });

    act(() => {
      // Same email as user-a, distinct canonical userId.
      resetAuth("signed-in", "user-b", "shared@example.com");
    });

    await waitFor(() => {
      expect(streams).toHaveLength(2);
      expect(streams[0].closeCount).toBe(1);
      expect(useNotificationsStore.getState().entries).toEqual([]);
      expect(useHostNotificationsStore.getState().byId).toEqual({});
      // The provider does not own the app-local bucket: retargeting it by
      // userId is `AppLocalNotificationsPersistLifecycleBridge`'s
      // responsibility (see its own dedicated test file), so this replica
      // must be left untouched by the session provider itself.
      expect(
        Object.keys(useAppLocalNotificationsStore.getState().byId),
      ).not.toHaveLength(0);
    });
  });

  it("reopens the stream and resets the local replica on host switches", async () => {
    const queryClient = new QueryClient();
    const streams: ControlledStream[] = [];
    __setNotificationsStreamFactoryForTests((_callbacks) => {
      const stream: ControlledStream = { closeCount: 0 };
      streams.push(stream);
      return {
        applyUpdate: () => undefined,
        close: () => {
          stream.closeCount += 1;
        },
      };
    });

    const view = render(
      <QueryClientProvider client={queryClient}>
        <NotificationsSessionProvider>
          <div />
        </NotificationsSessionProvider>
      </QueryClientProvider>,
    );

    act(() => {
      resetAuth("signed-in", "alice@example.com", "alice@example.com");
      useAppLocalNotificationsStore
        .getState()
        .activateIdentity("alice@example.com");
    });

    await waitFor(() => {
      expect(streams).toHaveLength(1);
    });

    act(() => {
      appendEntry(invitedEntry("n-1", "epic-alpha"));
    });

    await waitFor(() => {
      expect(useNotificationsStore.getState().entries).toHaveLength(1);
    });
    useHostNotificationsStore.getState().applySnapshot({
      attention: { entries: [], nextCursor: null },
      recent: {
        entries: [
          hostEntry({
            id: "host-before-host-switch",
            epicId: "epic-alpha",
            chatId: "chat-alpha",
            severity: "done",
          }),
        ],
        nextCursor: null,
      },
      summary: { unreadCount: 1, attentionCount: 0 },
    });
    emitTerminalCrashedNotification({
      instanceId: "terminal-before-host-switch",
      hostId: "host-a",
      terminalName: "Terminal before host switch",
      target: {
        kind: "terminal",
        epicId: "epic-alpha",
        terminalId: "chat-alpha",
        tabId: "view-tab",
        paneId: "pane",
        tileInstanceId: "terminal-before-host-switch",
      },
      cause: "exit",
    });

    act(() => {
      hostState.id = "host-b";
      view.rerender(
        <QueryClientProvider client={queryClient}>
          <NotificationsSessionProvider>
            <div />
          </NotificationsSessionProvider>
        </QueryClientProvider>,
      );
    });

    await waitFor(() => {
      expect(streams).toHaveLength(2);
      expect(streams[0].closeCount).toBe(1);
      expect(useNotificationsStore.getState().entries).toHaveLength(1);
      expect(useHostNotificationsStore.getState().byId).toEqual({});
      expect(useHostNotificationsStore.getState().summary).toBeNull();
      expect(
        [...useAgentActivityStore.getState().byHost.values()].every(
          (host) => host.servedBy === null,
        ),
      ).toBe(true);
      expect(getEpicAgentActivity("epic-1").working.size).toBe(0);
      expect(
        Object.keys(useAppLocalNotificationsStore.getState().byId),
      ).not.toHaveLength(0);
    });
  });

  it("resets host replica on host switch while preserving collaboration store identity", async () => {
    // Integrated boundary: host A rows+summary+cursors reset to the
    // connecting-to-B empty state, while the global/collaboration store's
    // projected entries keep the same values and object references.
    const queryClient = new QueryClient();
    const streams: ControlledStream[] = [];
    __setNotificationsStreamFactoryForTests((_callbacks) => {
      const stream: ControlledStream = { closeCount: 0 };
      streams.push(stream);
      return {
        applyUpdate: () => undefined,
        close: () => {
          stream.closeCount += 1;
        },
      };
    });

    const view = render(
      <QueryClientProvider client={queryClient}>
        <NotificationsSessionProvider>
          <div />
        </NotificationsSessionProvider>
      </QueryClientProvider>,
    );

    act(() => {
      resetAuth("signed-in", "alice@example.com", "alice@example.com");
      useAppLocalNotificationsStore
        .getState()
        .activateIdentity("alice@example.com");
    });
    await waitFor(() => {
      expect(streams).toHaveLength(1);
    });

    act(() => {
      appendEntry(invitedEntry("collab-host-switch", "epic-alpha"));
    });
    await waitFor(() => {
      expect(useNotificationsStore.getState().entries).toHaveLength(1);
    });

    const collabEntriesBefore = useNotificationsStore.getState().entries;
    const collabEntryBefore = collabEntriesBefore[0];
    expect(collabEntryBefore).toBeDefined();
    expect(collabEntryBefore.id).toBe("collab-host-switch");

    useHostNotificationsStore.getState().applySnapshot({
      attention: {
        entries: [
          hostEntry({
            id: "host-a-attention",
            epicId: "epic-alpha",
            chatId: "chat-alpha",
            severity: "needs_action",
          }),
        ],
        nextCursor: {
          kind: "attention",
          tier: "blocking",
          updatedAt: 1,
          id: "host-a-attention",
        },
      },
      recent: {
        entries: [
          hostEntry({
            id: "host-a-recent",
            epicId: "epic-alpha",
            chatId: "chat-alpha",
            severity: "done",
          }),
        ],
        nextCursor: {
          kind: "chronological",
          updatedAt: 1,
          id: "host-a-recent",
        },
      },
      summary: { unreadCount: 2, attentionCount: 1 },
    });
    expect(
      useHostNotificationsStore.getState().byId["host-a-recent"],
    ).toBeDefined();
    expect(useHostNotificationsStore.getState().summary).toEqual({
      unreadCount: 2,
      attentionCount: 1,
    });
    expect(useHostNotificationsStore.getState().attentionCursor).not.toBeNull();
    expect(useHostNotificationsStore.getState().recentCursor).not.toBeNull();

    act(() => {
      hostState.id = "host-b";
      view.rerender(
        <QueryClientProvider client={queryClient}>
          <NotificationsSessionProvider>
            <div />
          </NotificationsSessionProvider>
        </QueryClientProvider>,
      );
    });

    await waitFor(() => {
      expect(streams).toHaveLength(2);
      expect(useHostNotificationsStore.getState().byId).toEqual({});
      expect(useHostNotificationsStore.getState().summary).toBeNull();
    });

    // Host-owned tracks reset to the connecting-to-B empty state.
    const hostAfter = useHostNotificationsStore.getState();
    expect(hostAfter.attentionCursor).toBeNull();
    expect(hostAfter.recentCursor).toBeNull();
    expect(hostAfter.attentionStatus).toBe("idle");
    expect(hostAfter.recentStatus).toBe("idle");
    expect(hostAfter.connectionStatus).toBe("connecting");

    // Collaboration/global store completely untouched - same array and
    // entry object references, not a copy or rebuild.
    const collabEntriesAfter = useNotificationsStore.getState().entries;
    expect(collabEntriesAfter).toBe(collabEntriesBefore);
    expect(collabEntriesAfter[0]).toBe(collabEntryBefore);
    expect(collabEntriesAfter).toHaveLength(1);
    expect(collabEntryBefore.id).toBe("collab-host-switch");
  });

  // THE SINGLE-OWNERSHIP PIN (redesign P4.1).
  //
  // The acceptance is "exactly one reconnection policy per transport kind",
  // and this provider is the single wiring point that makes it true: it
  // acquires ONE lease for the local host and hands that lease's engine to
  // every stream it opens. Nothing else in this file - or in the four store
  // suites - can fail if that ownership is re-scattered, because four stores
  // each constructing their OWN engine still reconnects perfectly well. That
  // is exactly what makes the regression silent, and why the acceptance needs
  // an instrument rather than an assertion in a comment.
  //
  // Measured, not argued: the probe that replaces the handed-down engine with
  // a per-store `createHostReconnectEngine()` leaves all 119 cases across the
  // provider + store suites green and fails only here.
  //
  // Scope, stated so it cannot be over-read: this pins the four PER-LEASE
  // stream owners. R12's chat-session wake retry is deliberately outside it -
  // its subject is a handle, not a host, so it uses the process-scoped engine
  // by ruling D1. "One engine per host" is the claim; "one engine in the
  // process" is not.
  it("opens every stream's reopen lane off the ONE per-lease reconnect engine", async () => {
    const lease = acquireHostConnection(mockLocalHostEntry.hostId);
    const openReopenLane = vi.spyOn(lease.reconnect, "openReopenLane");
    try {
      await renderHostNotificationsProvider();
      // Host mode opens three streams - host notifications, collaboration
      // notifications, agent activity - and each takes its OWN lane off the
      // SHARED engine. Both halves matter: a single call would mean the
      // streams had been folded onto one timer (the behavior change ruling D1
      // forbids), and zero would mean each store built its own engine.
      expect(openReopenLane).toHaveBeenCalledTimes(3);
    } finally {
      openReopenLane.mockRestore();
      lease.release();
    }
  });

  it("drives reconnect/unknown through the full stream → store → bell path", async () => {
    // Real session-provider stream wiring + real NotificationsBell: connect
    // with an exact summary, disconnect to unknown (rows preserved), reconnect
    // with a fresh snapshot and the matching badge.
    useNotificationsPopoverStore.getState().setOpen(false);
    const { streamClient } = await renderHostNotificationsProvider();

    // Mount the real bell alongside the already-open session provider state.
    render(
      <QueryClientProvider client={new QueryClient()}>
        <TooltipProvider>
          <NotificationsBell />
        </TooltipProvider>
      </QueryClientProvider>,
    );

    const snapshotEntry = hostEntry({
      id: "connected-host-row",
      epicId: "epic-alpha",
      chatId: "chat-alpha",
      severity: "done",
    });
    act(() => {
      streamClient.session.emitServerFrame({
        kind: "snapshot",
        hasBinaryPayload: false,
        attention: { entries: [], nextCursor: null },
        recent: {
          entries: [snapshotEntry],
          nextCursor: null,
        },
        summary: { unreadCount: 1, attentionCount: 0 },
      });
    });

    await waitFor(() => {
      expect(useHostNotificationsStore.getState().summary).toEqual({
        unreadCount: 1,
        attentionCount: 0,
      });
    });
    expect(
      useHostNotificationsStore.getState().byId["connected-host-row"],
    ).toBeDefined();
    expect(screen.getByTestId("notifications-quiet-dot")).not.toBeNull();
    expect(screen.queryByTestId("notifications-unknown-indicator")).toBeNull();
    expect(screen.queryByTestId("notifications-needs-you-badge")).toBeNull();

    // (2) Disconnect → summary unknown, rows preserved. The bell SAYS so now:
    // a sibling of the flipped `notifications-bell.test.tsx` assertion, this
    // one also encoded "unknown renders like clear (no indicator)" -
    // `s5-parity-gaps` gap 3. The rows-preserved half of the case is
    // unchanged; only the false-clear expectation moves.
    act(() => {
      streamClient.session.emitStatus("reconnecting");
    });
    expect(useHostNotificationsStore.getState().summary).toBeNull();
    expect(
      useHostNotificationsStore.getState().byId["connected-host-row"],
    ).toBeDefined();
    expect(
      screen.getByTestId("notifications-unknown-indicator"),
    ).not.toBeNull();
    expect(screen.queryByTestId("notifications-quiet-dot")).toBeNull();
    expect(screen.queryByTestId("notifications-needs-you-badge")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Notifications, status unavailable" }),
    ).not.toBeNull();

    // (3) Reconnect open + fresh atomic snapshot → exact summary + badge.
    act(() => {
      streamClient.session.emitStatus("open");
      streamClient.session.emitServerFrame({
        kind: "snapshot",
        hasBinaryPayload: false,
        attention: {
          entries: [
            hostEntry({
              id: "reconnected-prompt",
              epicId: "epic-beta",
              chatId: "chat-beta",
              severity: "needs_action",
            }),
          ],
          nextCursor: null,
        },
        recent: {
          entries: [
            hostEntry({
              id: "reconnected-done",
              epicId: "epic-beta",
              chatId: "chat-beta",
              severity: "done",
            }),
          ],
          nextCursor: null,
        },
        summary: { unreadCount: 2, attentionCount: 1 },
      });
    });

    await waitFor(() => {
      expect(useHostNotificationsStore.getState().summary).toEqual({
        unreadCount: 2,
        attentionCount: 1,
      });
    });
    // Fresh snapshot replaces prior rows.
    expect(
      useHostNotificationsStore.getState().byId["connected-host-row"],
    ).toBeUndefined();
    expect(
      useHostNotificationsStore.getState().byId["reconnected-prompt"],
    ).toBeDefined();
    // Known again: the unknown dot gives way to the exact count. The amber
    // count is the tab strip's Needs you tasks, and none is mounted here.
    expect(
      screen.getByTestId("notifications-attention-badge").textContent,
    ).toBe("1");
    expect(screen.queryByTestId("notifications-unknown-indicator")).toBeNull();
    expect(screen.queryByTestId("notifications-quiet-dot")).toBeNull();
    expect(
      screen.getByTestId("notifications-bell").getAttribute("aria-label"),
    ).toBe("Notifications, 1 notification needs attention");
  });

  it("preserves all non-host sources and host rows across disconnect and reconnect", async () => {
    const queryClient = new QueryClient();
    const streams: ControlledStream[] = [];
    __setNotificationsStreamFactoryForTests((_callbacks) => {
      const stream: ControlledStream = { closeCount: 0 };
      streams.push(stream);
      return {
        applyUpdate: () => undefined,
        close: () => {
          stream.closeCount += 1;
        },
      };
    });
    const view = render(
      <QueryClientProvider client={queryClient}>
        <NotificationsSessionProvider>
          <div />
        </NotificationsSessionProvider>
      </QueryClientProvider>,
    );
    act(() => {
      resetAuth("signed-in", "alice@example.com", "alice@example.com");
      useAppLocalNotificationsStore
        .getState()
        .activateIdentity("alice@example.com");
    });
    await waitFor(() => expect(streams).toHaveLength(1));
    act(() => appendEntry(invitedEntry("disconnect-collab", "epic-alpha")));
    useHostNotificationsStore.getState().applySnapshot({
      attention: { entries: [], nextCursor: null },
      recent: {
        entries: [
          hostEntry({
            id: "disconnect-host",
            epicId: "epic-alpha",
            chatId: "chat-alpha",
            severity: "done",
          }),
        ],
        nextCursor: null,
      },
      summary: { unreadCount: 1, attentionCount: 0 },
    });
    emitTerminalCrashedNotification({
      instanceId: "disconnect-system",
      hostId: "host-a",
      terminalName: "Disconnected terminal",
      target: {
        kind: "terminal",
        epicId: "epic-alpha",
        terminalId: "chat-alpha",
        tabId: "view-tab",
        paneId: "pane",
        tileInstanceId: "disconnect-system",
      },
      cause: "exit",
    });

    act(() => {
      hostState.id = null;
      view.rerender(
        <QueryClientProvider client={queryClient}>
          <NotificationsSessionProvider>
            <div />
          </NotificationsSessionProvider>
        </QueryClientProvider>,
      );
    });
    await waitFor(() => {
      expect(useHostNotificationsStore.getState().summary).toBeNull();
      expect(
        useHostNotificationsStore.getState().byId["disconnect-host"],
      ).toBeDefined();
    });
    expect(useNotificationsStore.getState().entries).toHaveLength(1);
    expect(useAppLocalNotificationsStore.getState().byId).not.toEqual({});

    act(() => {
      hostState.id = "host-a";
      view.rerender(
        <QueryClientProvider client={queryClient}>
          <NotificationsSessionProvider>
            <div />
          </NotificationsSessionProvider>
        </QueryClientProvider>,
      );
    });
    await waitFor(() => expect(streams).toHaveLength(2));
    expect(
      useHostNotificationsStore.getState().byId["disconnect-host"],
    ).toBeDefined();
  });

  it("resets the host replica when a different host appears after an intervening disconnect", async () => {
    const queryClient = new QueryClient();
    const streams: ControlledStream[] = [];
    __setNotificationsStreamFactoryForTests((_callbacks) => {
      const stream: ControlledStream = { closeCount: 0 };
      streams.push(stream);
      return {
        applyUpdate: () => undefined,
        close: () => {
          stream.closeCount += 1;
        },
      };
    });
    const view = render(
      <QueryClientProvider client={queryClient}>
        <NotificationsSessionProvider>
          <div />
        </NotificationsSessionProvider>
      </QueryClientProvider>,
    );
    act(() => {
      resetAuth("signed-in", "alice@example.com", "alice@example.com");
      useAppLocalNotificationsStore
        .getState()
        .activateIdentity("alice@example.com");
    });
    await waitFor(() => expect(streams).toHaveLength(1));
    useHostNotificationsStore.getState().applySnapshot({
      attention: { entries: [], nextCursor: null },
      recent: {
        entries: [
          hostEntry({
            id: "host-a-row",
            epicId: "epic-alpha",
            chatId: "chat-alpha",
            severity: "done",
          }),
        ],
        nextCursor: null,
      },
      summary: { unreadCount: 1, attentionCount: 0 },
    });

    act(() => {
      hostState.id = null;
      view.rerender(
        <QueryClientProvider client={queryClient}>
          <NotificationsSessionProvider>
            <div />
          </NotificationsSessionProvider>
        </QueryClientProvider>,
      );
    });
    await waitFor(() => {
      expect(useHostNotificationsStore.getState().summary).toBeNull();
    });
    expect(
      useHostNotificationsStore.getState().byId["host-a-row"],
    ).toBeDefined();

    // A different host appears after the disconnect gap: the replica must
    // reset against "host-a" (the ref's last known non-null value), not
    // against the disconnect's transient `null` - otherwise host-a's stale
    // rows would render for one frame as if they belonged to host-b.
    act(() => {
      hostState.id = "host-b";
      view.rerender(
        <QueryClientProvider client={queryClient}>
          <NotificationsSessionProvider>
            <div />
          </NotificationsSessionProvider>
        </QueryClientProvider>,
      );
    });
    await waitFor(() => {
      expect(streams).toHaveLength(2);
    });
    expect(useHostNotificationsStore.getState().byId).toEqual({});
    expect(useHostNotificationsStore.getState().summary).toBeNull();
  });

  it("rebinds both notification streams to a replaced stream client without resetting the replica", async () => {
    const markReadCalls: Array<HostNotificationsMarkReadRequest> = [];
    const firstClient = new MockWsStreamClient();
    const queryClient = new QueryClient();
    hostState.id = mockLocalHostEntry.hostId;
    hostState.client = createHostClient(markReadCalls);
    streamState.client = firstClient;
    useAppLocalNotificationsStore
      .getState()
      .activateIdentity("alice@example.com");

    const view = render(
      <QueryClientProvider client={queryClient}>
        <NotificationsSessionProvider>
          <div />
        </NotificationsSessionProvider>
      </QueryClientProvider>,
    );

    act(() => {
      resetAuth("signed-in", "alice@example.com", "alice@example.com");
    });

    await waitFor(() => {
      expect(firstClient.subscribedMethods).toContain(
        "host.notifications.feed.subscribe",
      );
    });
    act(() => {
      firstClient.session.emitOpen();
    });
    await waitFor(() => {
      expect(firstClient.session.clientFrames).toHaveLength(1);
    });
    expect([...firstClient.subscribedMethods].sort()).toEqual([
      "agent.activity.subscribe",
      "host.notifications.feed.subscribe",
      "notifications.subscribe",
    ]);

    act(() => {
      appendEntry(invitedEntry("n-1", "epic-alpha"));
    });
    await waitFor(() => {
      expect(useNotificationsStore.getState().entries).toHaveLength(1);
    });

    // Same host + same user: ONLY the stream client is replaced - the
    // app-wide liveness rebuild after the old client was closed underneath
    // the provider. Both notification streams must rebind to the new client
    // (the old client's sessions are dead), and the replica must survive.
    const secondClient = new MockWsStreamClient();
    act(() => {
      streamState.client = secondClient;
      view.rerender(
        <QueryClientProvider client={queryClient}>
          <NotificationsSessionProvider>
            <div />
          </NotificationsSessionProvider>
        </QueryClientProvider>,
      );
    });

    await waitFor(() => {
      expect(secondClient.subscribedMethods).toContain(
        "host.notifications.feed.subscribe",
      );
    });
    act(() => {
      secondClient.session.emitOpen();
    });
    await waitFor(() => {
      expect(secondClient.session.clientFrames).toHaveLength(1);
    });
    expect([...secondClient.subscribedMethods].sort()).toEqual([
      "agent.activity.subscribe",
      "host.notifications.feed.subscribe",
      "notifications.subscribe",
    ]);
    expect(firstClient.sessionFor("notifications.subscribe").closeCount).toBe(
      1,
    );
    expect(firstClient.sessionFor("agent.activity.subscribe").closeCount).toBe(
      1,
    );
    expect(
      firstClient.sessionFor("host.notifications.feed.subscribe").closeCount,
    ).toBe(1);
    expect(useNotificationsStore.getState().entries).toHaveLength(1);
  });

  it("consumes an active entity once when a done row is present", async () => {
    const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    const { markReadCalls, streamClient } =
      await renderHostNotificationsProvider();
    useAppLocalNotificationsStore.getState().upsert({
      id: "local-error",
      originHostId: mockLocalHostEntry.hostId,
      updatedAt: 1,
      readAt: null,
      kind: "host.error",
      sourceRef: null,
      payload: { kind: "chat", epicId: "epic-a", chatId: "chat-a" },
      message: "Local error",
      detail: null,
    });

    act(() => {
      streamClient.session.emitServerFrame({
        kind: "upserted",
        hasBinaryPayload: false,
        entry: hostEntry({
          id: "done-1",
          epicId: "epic-a",
          chatId: "chat-a",
          severity: "done",
        }),
        removedIds: [],
        summary: { unreadCount: 1, attentionCount: 0 },
      });
      setFocusedChat("epic-a", "chat-a");
      hasFocus.mockReturnValue(true);
      sendPresence();
      sendPresence();
    });

    await waitFor(() => {
      expect(markReadCalls).toEqual([
        { kind: "entity", entity: { epicId: "epic-a", chatId: "chat-a" } },
      ]);
    });
    expect(
      useAppLocalNotificationsStore.getState().byId["local-error"].readAt,
    ).not.toBeNull();
  });

  it("does not infer causality from notification-feed observation order", async () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    const { markReadCalls, streamClient } =
      await renderHostNotificationsProvider();
    useAppLocalNotificationsStore.getState().upsert({
      id: "observed-local-error",
      originHostId: mockLocalHostEntry.hostId,
      updatedAt: 2,
      readAt: null,
      kind: "stream.transport.error",
      sourceRef: "chat-a",
      payload: { kind: "chat", epicId: "epic-a", chatId: "chat-a" },
      message: "Observed local error",
      detail: null,
    });
    useAppLocalNotificationsStore.getState().upsert({
      id: "sibling-local-error",
      originHostId: mockLocalHostEntry.hostId,
      updatedAt: 0,
      readAt: null,
      kind: "stream.transport.error",
      sourceRef: "chat-b",
      payload: { kind: "chat", epicId: "epic-a", chatId: "chat-b" },
      message: "Sibling local error",
      detail: null,
    });

    act(() => {
      streamClient.session.emitServerFrame({
        kind: "upserted",
        hasBinaryPayload: false,
        entry: hostEntry({
          id: "done-1",
          epicId: "epic-a",
          chatId: "chat-a",
          severity: "done",
        }),
        removedIds: [],
        summary: { unreadCount: 1, attentionCount: 0 },
      });
    });

    expect(
      useAppLocalNotificationsStore.getState().byId["observed-local-error"]
        .readAt,
    ).toBeNull();
    useAppLocalNotificationsStore.getState().upsert({
      id: "later-local-error",
      originHostId: mockLocalHostEntry.hostId,
      updatedAt: 0,
      readAt: null,
      kind: "stream.transport.error",
      sourceRef: "chat-a",
      payload: { kind: "chat", epicId: "epic-a", chatId: "chat-a" },
      message: "Later local error",
      detail: null,
    });
    act(() => {
      streamClient.session.emitServerFrame({
        kind: "snapshot",
        hasBinaryPayload: false,
        attention: { entries: [], nextCursor: null },
        recent: {
          entries: [
            hostEntry({
              id: "done-1",
              epicId: "epic-a",
              chatId: "chat-a",
              severity: "done",
            }),
          ],
          nextCursor: null,
        },
        summary: { unreadCount: 1, attentionCount: 0 },
      });
    });
    expect(
      useAppLocalNotificationsStore.getState().byId["later-local-error"].readAt,
    ).toBeNull();
    expect(
      useAppLocalNotificationsStore.getState().byId["sibling-local-error"]
        .readAt,
    ).toBeNull();
    expect(markReadCalls).toEqual([]);
  });

  it("consumes the chat after a tab activates before its canvas tile settles", async () => {
    const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const { markReadCalls, streamClient } =
      await renderHostNotificationsProvider();

    act(() => {
      streamClient.session.emitServerFrame({
        kind: "upserted",
        hasBinaryPayload: false,
        entry: hostEntry({
          id: "done-click",
          epicId: "epic-a",
          chatId: "chat-a",
          severity: "done",
        }),
        removedIds: [],
        summary: { unreadCount: 1, attentionCount: 0 },
      });
      const tabId = useEpicCanvasStore.getState().openEpicTab("epic-a", "Epic");
      useEpicCanvasStore.getState().openTileInTab(
        tabId,
        makeOpenableNodeRef({
          id: "chat-a",
          instanceId: "chat-a-instance",
          type: "chat",
          name: "Chat",
          hostId: mockLocalHostEntry.hostId,
        }),
      );
    });

    await waitFor(() => {
      expect(markReadCalls).toContainEqual({
        kind: "entity",
        entity: { epicId: "epic-a", chatId: "chat-a" },
      });
    });
    hasFocus.mockReturnValue(true);

    act(() => {
      streamClient.session.emitServerFrame({
        kind: "readStateChanged",
        hasBinaryPayload: false,
        ids: ["done-click"],
        entityRefs: [{ epicId: "epic-a", chatId: "chat-a" }],
        readAt: 2,
        resolvedAt: null,
        removedIds: [],
        summary: { unreadCount: 0, attentionCount: 0 },
      });
    });

    expect(useHostNotificationsStore.getState().byId["done-click"].readAt).toBe(
      2,
    );
    expect(
      selectNotificationIndicatorState(
        { byId: {} },
        { epicId: "epic-a", chatId: "chat-a" },
        null,
        {
          epics: {},
          chats: {
            "chat-a": {
              unreadFailure: false,
              pendingFork: false,
              pendingApproval: false,
              pendingInterview: false,
              unreadDone: false,
              unreadCount: 0,
            },
          },
        },
      ),
    ).toEqual({
      unreadFailure: false,
      unreadNonTerminalFailure: false,
      unreadTerminalFailure: false,
      pendingApproval: false,
      pendingInterview: false,
      unreadDone: false,
    });
  });

  it("consumes an explicitly clicked active tab even without a focus transition", async () => {
    const { markReadCalls } = await renderHostNotificationsProviderWithChild(
      <ExplicitNotificationConsumptionProbe />,
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Consume chat notifications" }),
    );

    await waitFor(() => {
      expect(markReadCalls).toContainEqual({
        kind: "entity",
        entity: { epicId: "epic-a", chatId: "chat-a" },
      });
    });
  });

  it("does not consume a needs-action-only upsert for the active entity", async () => {
    const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    const { markReadCalls, streamClient } =
      await renderHostNotificationsProvider();

    act(() => {
      setFocusedChat("epic-a", "chat-a");
      hasFocus.mockReturnValue(true);
      sendPresence();
    });
    await waitFor(() => expect(markReadCalls).toHaveLength(1));
    markReadCalls.splice(0);

    act(() => {
      streamClient.session.emitServerFrame({
        kind: "upserted",
        hasBinaryPayload: false,
        entry: hostEntry({
          id: "prompt-1",
          epicId: "epic-a",
          chatId: "chat-a",
          severity: "needs_action",
        }),
        removedIds: [],
        summary: { unreadCount: 1, attentionCount: 1 },
      });
    });

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(markReadCalls).toEqual([]);
  });

  it("consumes a same-id failure recurrence while its chat stays focused", async () => {
    const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    const { markReadCalls } = await renderHostNotificationsProvider();

    act(() => {
      setFocusedChat("epic-a", "chat-a");
      hasFocus.mockReturnValue(true);
      sendPresence();
    });
    await waitFor(() => expect(markReadCalls).toHaveLength(1));
    markReadCalls.splice(0);

    const recurringFailure = {
      id: `stream.transport.error:${mockLocalHostEntry.hostId}:chat-a:UNAVAILABLE`,
      originHostId: mockLocalHostEntry.hostId,
      updatedAt: 10,
      readAt: null,
      kind: "stream.transport.error" as const,
      sourceRef: "chat-a",
      payload: { kind: "chat" as const, epicId: "epic-a", chatId: "chat-a" },
      message: "Connection lost",
      detail: null,
    };
    act(() => {
      useAppLocalNotificationsStore
        .getState()
        .upsertRecurringFailure(recurringFailure);
    });
    await waitFor(() => {
      expect(
        useAppLocalNotificationsStore.getState().byId[recurringFailure.id]
          .readAt,
      ).not.toBeNull();
    });
    expect(markReadCalls).toHaveLength(1);
    markReadCalls.splice(0);

    act(() => {
      useAppLocalNotificationsStore.getState().upsertRecurringFailure({
        ...recurringFailure,
        updatedAt: 20,
      });
    });
    await waitFor(() => {
      expect(
        useAppLocalNotificationsStore.getState().byId[recurringFailure.id]
          .readAt,
      ).not.toBeNull();
      expect(markReadCalls).toHaveLength(1);
    });
  });

  it("does not consume done rows belonging to a different tile in the same epic", async () => {
    const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    const { markReadCalls, streamClient } =
      await renderHostNotificationsProvider();

    act(() => {
      setFocusedChat("epic-a", "chat-a");
      hasFocus.mockReturnValue(true);
      sendPresence();
    });
    await waitFor(() => expect(markReadCalls).toHaveLength(1));
    markReadCalls.splice(0);

    act(() => {
      streamClient.session.emitServerFrame({
        kind: "upserted",
        hasBinaryPayload: false,
        entry: hostEntry({
          id: "done-other",
          epicId: "epic-a",
          chatId: "chat-b",
          severity: "done",
        }),
        removedIds: [],
        summary: { unreadCount: 1, attentionCount: 0 },
      });
    });

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(markReadCalls).toEqual([]);
  });

  it("consumes a Task-level completion while a child chat stays focused", async () => {
    const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    const { markReadCalls, streamClient } =
      await renderHostNotificationsProvider();

    act(() => {
      setFocusedChat("epic-a", "chat-a");
      hasFocus.mockReturnValue(true);
      sendPresence();
    });
    await waitFor(() => expect(markReadCalls).toHaveLength(1));
    markReadCalls.splice(0);

    useAppLocalNotificationsStore.getState().upsert({
      id: "sibling-local-error",
      originHostId: mockLocalHostEntry.hostId,
      updatedAt: 2,
      readAt: null,
      kind: "stream.transport.error",
      sourceRef: "chat-b",
      payload: { kind: "chat", epicId: "epic-a", chatId: "chat-b" },
      message: "Sibling local error",
      detail: null,
    });

    act(() => {
      streamClient.session.emitServerFrame({
        kind: "upserted",
        hasBinaryPayload: false,
        entry: hostEntry({
          id: "task-sweep-failed",
          epicId: "epic-a",
          chatId: null,
          severity: "failure",
        }),
        removedIds: [],
        summary: { unreadCount: 1, attentionCount: 1 },
      });
    });

    await waitFor(() => {
      expect(markReadCalls).toEqual([
        { kind: "entity", entity: { epicId: "epic-a" } },
      ]);
    });
    expect(
      useAppLocalNotificationsStore.getState().byId["sibling-local-error"]
        .readAt,
    ).toBeNull();
  });

  it("consumes a Task-level app-local row inserted after focusing a child chat", async () => {
    const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    const { markReadCalls } = await renderHostNotificationsProvider();

    act(() => {
      setFocusedChat("epic-a", "chat-a");
      hasFocus.mockReturnValue(true);
      sendPresence();
    });
    await waitFor(() => expect(markReadCalls).toHaveLength(1));
    markReadCalls.splice(0);

    act(() => {
      useAppLocalNotificationsStore.getState().upsert({
        id: "task-local-error",
        originHostId: mockLocalHostEntry.hostId,
        updatedAt: 2,
        readAt: null,
        kind: "host.error",
        sourceRef: "epic-a",
        payload: { kind: "epic", epicId: "epic-a" },
        message: "Task worktree deletion failed",
        detail: null,
      });
    });

    await waitFor(() => {
      expect(
        useAppLocalNotificationsStore.getState().byId["task-local-error"]
          .readAt,
      ).not.toBeNull();
    });
    expect(markReadCalls).toEqual([
      { kind: "entity", entity: { epicId: "epic-a", chatId: "chat-a" } },
    ]);
  });

  it("does not consume chat rows for an epic-only presence", async () => {
    const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    const { markReadCalls, streamClient } =
      await renderHostNotificationsProvider();

    act(() => {
      useEpicCanvasStore.getState().openEpicTab("epic-a", "Epic");
      hasFocus.mockReturnValue(true);
      sendPresence();
    });
    await waitFor(() => expect(markReadCalls).toHaveLength(1));
    markReadCalls.splice(0);

    act(() => {
      streamClient.session.emitServerFrame({
        kind: "upserted",
        hasBinaryPayload: false,
        entry: hostEntry({
          id: "done-chat-row",
          epicId: "epic-a",
          chatId: "chat-a",
          severity: "done",
        }),
        removedIds: [],
        summary: { unreadCount: 1, attentionCount: 0 },
      });
    });

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(markReadCalls).toEqual([]);
  });

  it("consumes epic rows from the local host for an epic-only presence", async () => {
    const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    const { markReadCalls, streamClient } =
      await renderHostNotificationsProvider();

    act(() => {
      useEpicCanvasStore.getState().openEpicTab("epic-a", "Epic");
      hasFocus.mockReturnValue(true);
      sendPresence();
    });
    await waitFor(() => expect(markReadCalls).toHaveLength(1));
    markReadCalls.splice(0);

    act(() => {
      streamClient.session.emitServerFrame({
        kind: "upserted",
        hasBinaryPayload: false,
        entry: hostEntry({
          id: "done-epic-row",
          epicId: "epic-a",
          chatId: null,
          severity: "done",
        }),
        removedIds: [],
        summary: { unreadCount: 1, attentionCount: 0 },
      });
    });

    await waitFor(() => expect(markReadCalls).toHaveLength(1));
  });

  it("does not consume done rows while the window is unfocused", async () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    const { markReadCalls, streamClient } =
      await renderHostNotificationsProvider();

    act(() => {
      streamClient.session.emitServerFrame({
        kind: "upserted",
        hasBinaryPayload: false,
        entry: hostEntry({
          id: "done-unfocused",
          epicId: "epic-a",
          chatId: "chat-a",
          severity: "done",
        }),
        removedIds: [],
        summary: { unreadCount: 1, attentionCount: 0 },
      });
    });

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(markReadCalls).toEqual([]);
  });

  it("withdraws the focus claim on the shell's leave edges and restores it on resume", async () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    servingHostFallbackState.hasLocalHost = true;
    const { streamClient } = await renderHostNotificationsProvider();
    const frames = streamClient.session.clientFrames;
    const focusedOf = (index: number): boolean | null => {
      const frame = frames.at(index);
      return frame !== undefined && frame.kind === "presence"
        ? frame.focused
        : null;
    };
    try {
      expect(focusedOf(0)).toBe(true);

      // A call or another app interrupting audio is not the person leaving.
      act(() => {
        shellSignals.emitSystemSuspended("interrupted");
      });
      expect(frames).toHaveLength(1);

      act(() => {
        shellSignals.emitSystemSuspended("background");
      });
      expect(frames).toHaveLength(2);
      expect(focusedOf(1)).toBe(false);

      act(() => {
        shellSignals.emitSystemResumed({
          backgroundedForMs: 5_000,
          screenLocked: false,
        });
      });
      expect(frames).toHaveLength(3);
      expect(focusedOf(2)).toBe(true);

      // The desktop's screen lock or sleep is the person leaving too.
      act(() => {
        shellSignals.emitSystemSuspended("locked");
      });
      expect(frames).toHaveLength(4);
      expect(focusedOf(3)).toBe(false);

      act(() => {
        shellSignals.emitSystemResumed({
          backgroundedForMs: null,
          screenLocked: false,
        });
      });
      expect(frames).toHaveLength(5);
      expect(focusedOf(4)).toBe(true);
    } finally {
      setAppSuspended(false);
    }
  });

  it("keeps the focus claim withdrawn across a wake behind the lock screen until the unlock", async () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    servingHostFallbackState.hasLocalHost = true;
    const { streamClient } = await renderHostNotificationsProvider();
    const frames = streamClient.session.clientFrames;
    const focusedOf = (index: number): boolean | null => {
      const frame = frames.at(index);
      return frame !== undefined && frame.kind === "presence"
        ? frame.focused
        : null;
    };
    try {
      act(() => {
        shellSignals.emitSystemSuspended("locked");
      });
      expect(frames).toHaveLength(2);
      expect(focusedOf(1)).toBe(false);

      // The machine woke but the screen is still locked: nobody is here.
      act(() => {
        shellSignals.emitSystemResumed({
          backgroundedForMs: null,
          screenLocked: true,
        });
      });
      expect(frames).toHaveLength(2);

      act(() => {
        shellSignals.emitSystemResumed({
          backgroundedForMs: null,
          screenLocked: false,
        });
      });
      expect(frames).toHaveLength(3);
      expect(focusedOf(2)).toBe(true);
    } finally {
      setAppSuspended(false);
    }
  });

  it("consumes a terminal crash that arrives while that terminal is visible", async () => {
    const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    const { markReadCalls } = await renderHostNotificationsProvider();

    act(() => {
      setFocusedTerminal("epic-a", "terminal-a");
      hasFocus.mockReturnValue(true);
      sendPresence();
    });
    await waitFor(() => expect(markReadCalls).toHaveLength(1));
    markReadCalls.splice(0);

    act(() => {
      emitTerminalCrashedNotification({
        instanceId: "terminal-a-instance",
        hostId: mockLocalHostEntry.hostId,
        terminalName: "Terminal A",
        target: {
          kind: "terminal",
          epicId: "epic-a",
          terminalId: "terminal-a",
          tabId: "view-tab",
          paneId: "pane",
          tileInstanceId: "terminal-a-instance",
        },
        cause: "exit",
      });
    });

    await waitFor(() => {
      const crash = Object.values(
        useAppLocalNotificationsStore.getState().byId,
      )[0];
      expect(crash.readAt).not.toBeNull();
    });
    expect(markReadCalls).toEqual([
      { kind: "entity", entity: { epicId: "epic-a", chatId: "terminal-a" } },
    ]);
  });

  it("keeps a same-terminal crash from another host unread", async () => {
    const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    const { markReadCalls } = await renderHostNotificationsProvider();

    act(() => {
      setFocusedTerminal("epic-a", "terminal-a");
      hasFocus.mockReturnValue(true);
      sendPresence();
    });
    await waitFor(() => expect(markReadCalls).toHaveLength(1));
    markReadCalls.splice(0);

    act(() => {
      emitTerminalCrashedNotification({
        instanceId: "terminal-a-on-host-b",
        hostId: "host-b",
        terminalName: "Terminal A on host B",
        target: {
          kind: "terminal",
          epicId: "epic-a",
          terminalId: "terminal-a",
          tabId: "view-tab-host-b",
          paneId: "pane-host-b",
          tileInstanceId: "terminal-a-on-host-b",
        },
        cause: "exit",
      });
    });

    await new Promise((resolve) => setTimeout(resolve, 0));
    const crash = Object.values(
      useAppLocalNotificationsStore.getState().byId,
    )[0];
    expect(crash.originHostId).toBe("host-b");
    expect(crash.readAt).toBeNull();
    expect(markReadCalls).toEqual([]);
  });

  it("leaves crashes for a background terminal unread", async () => {
    const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    const { markReadCalls } = await renderHostNotificationsProvider();

    act(() => {
      setFocusedTerminal("epic-a", "terminal-a");
      hasFocus.mockReturnValue(true);
      sendPresence();
    });
    await waitFor(() => expect(markReadCalls).toHaveLength(1));
    markReadCalls.splice(0);

    act(() => {
      emitTerminalCrashedNotification({
        instanceId: "terminal-b-instance",
        hostId: "host-b",
        terminalName: "Terminal B",
        target: {
          kind: "terminal",
          epicId: "epic-a",
          terminalId: "terminal-b",
          tabId: "view-tab",
          paneId: "pane",
          tileInstanceId: "terminal-b-instance",
        },
        cause: "exit",
      });
    });

    await new Promise((resolve) => setTimeout(resolve, 0));
    const crash = Object.values(
      useAppLocalNotificationsStore.getState().byId,
    )[0];
    expect(crash.readAt).toBeNull();
    expect(markReadCalls).toEqual([]);
  });

  it("reconsumes the active entity after the host stream reconnects", async () => {
    const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    const { markReadCalls, streamClient } =
      await renderHostNotificationsProvider();

    act(() => {
      setFocusedChat("epic-a", "chat-a");
      hasFocus.mockReturnValue(true);
      sendPresence();
    });
    await waitFor(() => expect(markReadCalls).toHaveLength(1));
    markReadCalls.splice(0);

    act(() => {
      streamClient.session.emitServerFrame({
        kind: "snapshot",
        hasBinaryPayload: false,
        attention: { entries: [], nextCursor: null },
        recent: {
          entries: [
            hostEntry({
              id: "done-after-reconnect",
              epicId: "epic-a",
              chatId: "chat-a",
              severity: "done",
            }),
          ],
          nextCursor: null,
        },
        summary: { unreadCount: 1, attentionCount: 0 },
      });
      streamClient.session.emitOpen();
    });

    await waitFor(() => {
      expect(markReadCalls).toEqual([
        { kind: "entity", entity: { epicId: "epic-a", chatId: "chat-a" } },
      ]);
    });
  });

  it("invalidates all indicator queries on a snapshot frame", async () => {
    const { queryClient, streamClient } =
      await renderHostNotificationsProvider();
    const key = indicatorKey("epic-a", "chat-a");
    queryClient.setQueryData(key, { epics: {}, chats: {} });

    act(() => {
      streamClient.session.emitServerFrame({
        kind: "snapshot",
        hasBinaryPayload: false,
        attention: { entries: [], nextCursor: null },
        recent: { entries: [], nextCursor: null },
        summary: { unreadCount: 0, attentionCount: 0 },
      });
    });

    expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true);
  });

  it("releases the in-flight indicator read on the NOTIFICATION host, not the app-wide one", async () => {
    // Set BEFORE the render: the feed handler captures its canceller in a
    // `useCallback`, so a client swapped in afterwards is never the one under
    // test. The two hosts disagreeing is the whole point of G8 and the only
    // configuration in which this binding is observable at all - notifications
    // come from `mock-local` while the rest of the app addresses
    // `mock-remote`.
    hostState.appWideClient = createAppWideRemoteHostClient();
    const { queryClient, streamClient } =
      await renderHostNotificationsProvider();
    const notificationClient = hostState.client;
    if (notificationClient === null) throw new Error("no notification client");

    const key = indicatorKey("epic-a", "chat-a");
    let readOutcome: "pending" | "released" | "resolved" | "failed" = "pending";
    void queryClient
      .fetchQuery({
        queryKey: key,
        retry: false,
        queryFn: () => {
          // Deliberately signal-LESS. `cancelActiveRead` exists for exactly
          // the bespoke query fns that predate `requestWithSignal`, and one
          // that forwarded its signal would be released by `cancelQueries`
          // before the canceller was ever consulted - measuring nothing.
          const read = notificationClient.request(
            "host.notifications.indicatorState",
            { epicIds: ["epic-a"], chatIds: ["chat-a"] },
          );
          void read.then(
            () => {
              readOutcome = "resolved";
            },
            (error: unknown) => {
              readOutcome =
                error instanceof HostRequestControlFlowError
                  ? "released"
                  : "failed";
            },
          );
          return read;
        },
      })
      .catch(() => undefined);

    await waitFor(() => {
      expect(queryClient.getQueryState(key)?.fetchStatus).toBe("fetching");
    });

    act(() => {
      streamClient.session.emitServerFrame({
        kind: "snapshot",
        hasBinaryPayload: false,
        attention: { entries: [], nextCursor: null },
        recent: { entries: [], nextCursor: null },
        summary: { unreadCount: 0, attentionCount: 0 },
      });
    });

    // The coordinator keys a release by `(hostId, userId, method, params)`, so
    // this only settles when the canceller the provider passed is bound to
    // `mock-local`. Handed the app-wide client it names `mock-remote`, the
    // release reaches nothing, and this read stays open to re-resolve the
    // just-invalidated query with its pre-frame answer.
    await waitFor(() => {
      expect(readOutcome).toBe("released");
    });
  });

  it("re-asks the hosts that answered their whole origin when a cloud snapshot arrives, and leaves partition answers standing", async () => {
    const queryClient = new QueryClient();
    const streamClient = new MockWsStreamClient();
    hostState.id = mockLocalHostEntry.hostId;
    streamState.client = streamClient;
    streamState.cloudFeedSupport = "supported";
    render(
      <QueryClientProvider client={queryClient}>
        <NotificationsSessionProvider>
          <div />
        </NotificationsSessionProvider>
      </QueryClientProvider>,
    );
    act(() => {
      resetAuth("signed-in", "alice@example.com", "alice@example.com");
    });
    await waitFor(() => {
      expect(streamClient.subscribedMethods).toContain(
        "host.notifications.cloudFeed.subscribe",
      );
    });
    // Neither host is the one the notification feed is served from.
    const wholeOrigin = hostIndicatorKey("host-b", "chat-a");
    const partition = hostIndicatorKey("host-c", "chat-b");
    const unsaid = hostIndicatorKey("host-c", "chat-c");
    queryClient.setQueryData(wholeOrigin, {
      epics: {},
      chats: {},
      complete: true,
    });
    queryClient.setQueryData(partition, {
      epics: {},
      chats: {},
      complete: false,
    });
    queryClient.setQueryData(unsaid, { epics: {}, chats: {}, complete: null });

    act(() => {
      streamClient
        .sessionFor("host.notifications.cloudFeed.subscribe")
        .emitServerFrame({
          kind: "snapshot",
          hasBinaryPayload: false,
          connectionState: "connected",
          version: 1,
          rows: [],
          summary: { totalCount: 0, unreadCount: 0, attentionCount: 0 },
        });
    });

    // The re-ask waits for the snapshot burst to go quiet.
    await waitFor(() => {
      expect(queryClient.getQueryState(wholeOrigin)?.isInvalidated).toBe(true);
    });
    expect(queryClient.getQueryState(partition)?.isInvalidated).toBe(false);
    expect(queryClient.getQueryState(unsaid)?.isInvalidated).toBe(false);
  });

  it("shows a headless bot host's thread from the cloud rows, and never asks that host", async () => {
    const queryClient = new QueryClient();
    const streamClient = new MockWsStreamClient();
    hostState.id = mockLocalHostEntry.hostId;
    streamState.client = streamClient;
    streamState.cloudFeedSupport = "supported";
    const botHost: BotHostAnswers = {
      response: wholeOriginAnswer(5),
      requests: [],
    };
    hostState.clientsById.set(BOT_HOST_ID, createBotHostClient(botHost));
    render(
      <QueryClientProvider client={queryClient}>
        <NotificationsSessionProvider>
          <BotThreadCountProbe />
        </NotificationsSessionProvider>
      </QueryClientProvider>,
    );
    act(() => {
      resetAuth("signed-in", "alice@example.com", "alice@example.com");
    });
    await waitFor(() => {
      expect(streamClient.subscribedMethods).toContain(
        "host.notifications.cloudFeed.subscribe",
      );
    });
    const cloudSession = streamClient.sessionFor(
      "host.notifications.cloudFeed.subscribe",
    );
    const emitCloudSnapshot = (
      version: number,
      rows: ReadonlyArray<HostNotificationsCloudFeedRowV17>,
    ): void => {
      act(() => {
        cloudSession.emitServerFrame({
          kind: "snapshot",
          hasBinaryPayload: false,
          connectionState: "connected",
          version,
          rows,
          summary: {
            totalCount: rows.length,
            unreadCount: rows.length,
            attentionCount: 0,
          },
        });
      });
    };
    vi.useFakeTimers({ shouldAdvanceTime: false });
    try {
      emitCloudSnapshot(1, [botVerdictRow("verdict-1", 2)]);
      expect(screen.getByTestId("bot-thread-count").textContent).toBe("1");
      emitCloudSnapshot(2, [
        botVerdictRow("verdict-1", 2),
        botVerdictRow("verdict-2", 3),
      ]);
      expect(screen.getByTestId("bot-thread-count").textContent).toBe("2");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(
          COMPLETE_NOTIFICATION_INDICATORS_REASK_QUIET_MS,
        );
      });
      expect(queryClient.isFetching()).toBe(0);
      expect(botHost.requests).toEqual([]);
      expect(screen.getByTestId("bot-thread-count").textContent).toBe("2");
    } finally {
      vi.useRealTimers();
    }
  });

  it("invalidates only referenced entities on read-state frames", async () => {
    const { queryClient, streamClient } =
      await renderHostNotificationsProvider();
    const target = indicatorKey("epic-a", "chat-a");
    const other = indicatorKey("epic-b", "chat-b");
    queryClient.setQueryData(target, { epics: {}, chats: {} });
    queryClient.setQueryData(other, { epics: {}, chats: {} });

    act(() => {
      streamClient.session.emitServerFrame({
        kind: "readStateChanged",
        hasBinaryPayload: false,
        ids: ["read-1"],
        entityRefs: [{ epicId: "epic-a", chatId: "chat-a" }],
        readAt: 1,
        resolvedAt: null,
        removedIds: [],
        summary: { unreadCount: 0, attentionCount: 0 },
      });
    });

    expect(queryClient.getQueryState(target)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(other)?.isInvalidated).toBe(false);

    queryClient.getQueryCache().find({ queryKey: target })?.setState({
      isInvalidated: false,
    });
    act(() => {
      streamClient.session.emitServerFrame({
        kind: "readStateChanged",
        hasBinaryPayload: false,
        ids: ["read-2"],
        entityRefs: [],
        readAt: 2,
        resolvedAt: null,
        removedIds: [],
        summary: { unreadCount: 0, attentionCount: 0 },
      });
    });
    expect(queryClient.getQueryState(target)?.isInvalidated).toBe(false);
  });

  it("fully invalidates indicators for an upsert frame carrying removals", async () => {
    const { queryClient, streamClient } =
      await renderHostNotificationsProvider();
    const target = indicatorKey("epic-a", "chat-a");
    const other = indicatorKey("epic-b", "chat-b");
    queryClient.setQueryData(target, { epics: {}, chats: {} });
    queryClient.setQueryData(other, { epics: {}, chats: {} });

    act(() => {
      streamClient.session.emitServerFrame({
        kind: "upserted",
        hasBinaryPayload: false,
        entry: hostEntry({
          id: "surviving-upsert",
          epicId: "epic-a",
          chatId: "chat-a",
          severity: "done",
        }),
        removedIds: ["unrelated-removed"],
        summary: { unreadCount: 1, attentionCount: 0 },
      });
    });

    expect(queryClient.getQueryState(target)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(other)?.isInvalidated).toBe(true);
  });

  it("fully invalidates indicators for a read-state frame carrying removals", async () => {
    const { queryClient, streamClient } =
      await renderHostNotificationsProvider();
    const target = indicatorKey("epic-a", "chat-a");
    const other = indicatorKey("epic-b", "chat-b");
    queryClient.setQueryData(target, { epics: {}, chats: {} });
    queryClient.setQueryData(other, { epics: {}, chats: {} });

    act(() => {
      streamClient.session.emitServerFrame({
        kind: "readStateChanged",
        hasBinaryPayload: false,
        ids: ["read-1"],
        entityRefs: [{ epicId: "epic-a", chatId: "chat-a" }],
        readAt: 1,
        resolvedAt: null,
        removedIds: ["unrelated-removed"],
        summary: { unreadCount: 0, attentionCount: 0 },
      });
    });

    expect(queryClient.getQueryState(target)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(other)?.isInvalidated).toBe(true);
  });

  it("invalidates all indicator queries on a removed frame", async () => {
    const { queryClient, streamClient } =
      await renderHostNotificationsProvider();
    const key = indicatorKey("epic-a", "chat-a");
    queryClient.setQueryData(key, { epics: {}, chats: {} });

    act(() => {
      streamClient.session.emitServerFrame({
        kind: "removed",
        hasBinaryPayload: false,
        removedIds: ["gone-1"],
        summary: { unreadCount: 0, attentionCount: 0 },
      });
    });

    expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true);
  });

  it("wires host-channel toast clicks through success-only mark-read with stream origin host", async () => {
    activateMock.mockReset();
    markAsReadMock.mockReset();
    lastHostDisplay.originHostId = null;
    lastHostDisplay.onToastClick = null;
    const trackSpy = vi.spyOn(
      (await import("@/lib/analytics")).Analytics.getInstance(),
      "track",
    );
    const { AnalyticsEvent } = await import("@/lib/analytics");

    const { streamClient } = await renderHostNotificationsProvider();
    expect(activationHookState.navigate).toBe(notificationNavigateMock);

    act(() => {
      streamClient.session.emitServerFrame({
        kind: "channelEmission",
        hasBinaryPayload: false,
        emissionId: "emission-toast-1",
        channelId: "renderer",
        severity: "done",
        rows: [
          hostEntry({
            id: "toast-row",
            epicId: "epic-a",
            chatId: "chat-a",
            severity: "done",
          }),
        ],
        reason: "new",
      });
    });

    await waitFor(() => {
      expect(lastHostDisplay.originHostId).toBe(mockLocalHostEntry.hostId);
    });
    expect(lastHostDisplay.onToastClick).toEqual(expect.any(Function));

    const row = {
      feedId: "host:toast-row",
      source: "host" as const,
      sourceId: "toast-row",
      createdAt: 1,
      readAt: null,
      title: "Agent finished",
      body: "done",
      payload: {
        kind: "chat" as const,
        epicId: "epic-a",
        chatId: "chat-a",
      },
      hostKind: "agent.stopped" as const,
      severity: "done" as const,
      resolvedAt: null,
      category: "task" as const,
    };

    act(() => {
      lastHostDisplay.onToastClick?.(row);
    });

    expect(activateMock).toHaveBeenCalledTimes(1);
    const activateCall = activateMock.mock.calls[0][0];
    expect(activateCall).toMatchObject({
      payload: row.payload,
      receivedAt: 1,
      feedId: "host:toast-row",
    });
    expect(typeof activateCall.onResult).toBe("function");
    expect(markAsReadMock).not.toHaveBeenCalled();

    const onResult = activateCall.onResult;
    if (onResult === null) {
      throw new Error("expected onResult callback");
    }
    act(() => {
      onResult("failure");
    });
    expect(markAsReadMock).not.toHaveBeenCalled();
    expect(
      trackSpy.mock.calls.filter(
        (call) => call[0] === AnalyticsEvent.NotificationActivationCompleted,
      ),
    ).toEqual([
      [
        AnalyticsEvent.NotificationActivationCompleted,
        {
          category: "task",
          section: "recent",
          surface: "toast",
          outcome: "failure",
        },
      ],
    ]);
    expect(
      trackSpy.mock.calls.filter(
        (call) => call[0] === AnalyticsEvent.NotificationMarkedRead,
      ),
    ).toHaveLength(0);

    act(() => {
      onResult("success");
    });
    expect(markAsReadMock).toHaveBeenCalledTimes(1);
    expect(markAsReadMock).toHaveBeenCalledWith("host:toast-row");
    expect(
      trackSpy.mock.calls.filter(
        (call) => call[0] === AnalyticsEvent.NotificationActivationCompleted,
      ),
    ).toHaveLength(2);
    expect(
      trackSpy.mock.calls.filter(
        (call) => call[0] === AnalyticsEvent.NotificationMarkedRead,
      ),
    ).toEqual([
      [
        AnalyticsEvent.NotificationMarkedRead,
        {
          category: "task",
          acknowledgment_source: "activation",
        },
      ],
    ]);
    trackSpy.mockRestore();
  });

  // ---------------------------------------------------------------------
  // G8: notifications bind to the LOCAL host, not the app-wide active one.
  // ---------------------------------------------------------------------

  it("does not reopen the stream on a re-render when the local host is unchanged (proxy for an active-host switch elsewhere in the app)", async () => {
    const queryClient = new QueryClient();
    const streamClient = new MockWsStreamClient();
    hostState.id = mockLocalHostEntry.hostId;
    streamState.client = streamClient;

    const view = render(
      <QueryClientProvider client={queryClient}>
        <NotificationsSessionProvider>
          <div />
        </NotificationsSessionProvider>
      </QueryClientProvider>,
    );

    act(() => {
      resetAuth("signed-in", "alice@example.com", "alice@example.com");
    });

    await waitFor(() => {
      expect(streamClient.subscribedMethods).toContain(
        "notifications.subscribe",
      );
    });
    const openedSessions = streamClient.subscribedMethods.length;

    // This provider has no dependency on the app-wide active host, so a
    // re-render triggered by an active-host switch elsewhere in the tree is
    // indistinguishable, from here, from any other unrelated re-render: the
    // local host entry (and therefore the resolved stream client) stays the
    // same object, and the stream must not be torn down or reopened.
    act(() => {
      view.rerender(
        <QueryClientProvider client={queryClient}>
          <NotificationsSessionProvider>
            <div />
          </NotificationsSessionProvider>
        </QueryClientProvider>,
      );
    });

    expect(streamClient.subscribedMethods.length).toBe(openedSessions);
    expect(streamClient.sessionFor("notifications.subscribe").closeCount).toBe(
      0,
    );
  });

  // Synchronous by design: the assertion is that NOTHING opens, and awaiting
  // a `waitFor` for an absence would pass just as well if the stream simply
  // had not opened yet.
  it("mounts cleanly with no stream opened when there is no local host (browser/mobile shells)", () => {
    const queryClient = new QueryClient();
    // No local host at all - `useReactiveLocalHostEntry` yields null, so
    // `useHostStreamClientFor` has nothing to build a transport against.
    hostState.id = null;
    streamState.client = null;
    const streams: ControlledStream[] = [];
    __setNotificationsStreamFactoryForTests((_callbacks) => {
      const stream: ControlledStream = { closeCount: 0 };
      streams.push(stream);
      return {
        applyUpdate: () => undefined,
        close: () => {
          stream.closeCount += 1;
        },
      };
    });

    const view = render(
      <QueryClientProvider client={queryClient}>
        <NotificationsSessionProvider>
          <div data-testid="child" />
        </NotificationsSessionProvider>
      </QueryClientProvider>,
    );

    act(() => {
      resetAuth("signed-in", "alice@example.com", "alice@example.com");
    });

    expect(view.getByTestId("child")).not.toBeNull();
    expect(streams).toHaveLength(0);
    expect(useNotificationsStore.getState().entries).toEqual([]);
  });

  it("closes only the cloud-authorized lanes on a signed-in to unverified demotion, and reopens them on re-promotion", async () => {
    const queryClient = new QueryClient();
    const streamClient = new MockWsStreamClient();
    hostState.id = mockLocalHostEntry.hostId;
    streamState.client = streamClient;
    streamState.cloudFeedSupport = "supported";

    render(
      <QueryClientProvider client={queryClient}>
        <NotificationsSessionProvider>
          <div />
        </NotificationsSessionProvider>
      </QueryClientProvider>,
    );
    act(() => {
      resetAuth("signed-in", "alice@example.com", "alice@example.com");
    });
    await waitFor(() => {
      expect(streamClient.subscribedMethods).toEqual([
        "agent.activity.subscribe",
        "notifications.subscribe",
        "host.notifications.cloudFeed.subscribe",
        "host.notifications.feed.subscribe",
      ]);
    });
    const activitySession = streamClient.sessionFor("agent.activity.subscribe");
    const hostFeedSession = streamClient.sessionFor(
      "host.notifications.feed.subscribe",
    );
    const collaborationSession = streamClient.sessionFor(
      "notifications.subscribe",
    );
    const cloudFeedSession = streamClient.sessionFor(
      "host.notifications.cloudFeed.subscribe",
    );
    // An agent the activity lane reported as working BEFORE the demotion. The
    // lane's own disposer keeps the snapshot (a reconnect's first frame
    // reconciles it); the assertion after the close pins that this close is
    // not treated as one.
    act(() => {
      activitySession.emitServerFrame({
        kind: "state",
        servedBy: "cloud",
        byEpic: {
          "epic-1": { working: ["agent-1"], turn: ["agent-1"] },
        },
        hasBinaryPayload: false,
      });
    });
    expect([...getEpicAgentActivity("epic-1").working]).toEqual(["agent-1"]);

    // The identity is CONTINUOUS across this demotion (same account, same
    // userId) - `useAuthIdentityTransition` fires nothing for it, so nothing
    // but this provider's own status effect can close the cloud-authorized
    // lanes once the `/api/v3/user` verdict is withdrawn.
    act(() => {
      useAuthStore.setState({
        status: "unverified",
        profile: {
          userId: "alice@example.com",
          userName: "alice@example.com",
          email: "alice@example.com",
        },
        contextMetadata: {
          userId: "alice@example.com",
          username: "alice@example.com",
        },
        subscriptionStatus: null,
      });
    });

    await waitFor(() => {
      // The three CLOUD-authorized lanes (collaboration room, cloud relay,
      // and agent activity - served from the cloud union in current host
      // wiring) close - this is the regression fix.
      expect(collaborationSession.closeCount).toBe(1);
      expect(cloudFeedSession.closeCount).toBe(1);
      expect(activitySession.closeCount).toBe(1);
    });
    // The HOST/local-plane lane must survive the demotion untouched - this
    // machine's own notifications are local-plane truth an unverified session
    // still has every right to. A test that only checked "something closed"
    // would not catch a blanket `tearDown()` here.
    expect(hostFeedSession.closeCount).toBe(0);
    // The reported agent does not outlive the lane that reported it: the lane
    // stays shut until the verdict returns and nothing refreshes the slice
    // meanwhile, so a retained "working" would spin indefinitely. The whole
    // slice goes, not only the epic's bucket.
    expect(getEpicAgentActivity("epic-1").working.size).toBe(0);
    // `byHost` is NOT empty here: this connection negotiated `@1.2`, so
    // `openActivityLane(false)` reopens the lane immediately as local-only
    // (item 1), and that reopen's own `retireHostEpochHealthClaim` writes a
    // fresh, empty placeholder entry for this host. Distinguish the fresh
    // placeholder from the stale cloud reading it replaced: `connecting`,
    // no frame attested yet, and (checked above) no working agents.
    expect(useAgentActivityStore.getState().byHost.size).toBe(1);
    expect(
      useAgentActivityStore.getState().byHost.get(mockLocalHostEntry.hostId),
    ).toEqual({
      servedBy: null,
      connectionStatus: "connecting",
      cloudSyncStatus: null,
      byEpic: new Map(),
      stateFrameSeenThisEpoch: false,
      settled: false,
    });
    const reopenedLocalActivitySession = streamClient.sessionFor(
      "agent.activity.subscribe",
    );
    expect(reopenedLocalActivitySession).not.toBe(activitySession);
    // The plane is the fact that matters, not just that the method reopened:
    // this is the assertion that would fail if the reopen quietly left the
    // plane to the host again instead of asking for `local-only`.
    expect(reopenedLocalActivitySession.openParams).toEqual({
      plane: "local-only",
    });

    // Re-promotion: the same account regains the verdict.
    act(() => {
      useAuthStore.setState({
        status: "signed-in",
        profile: {
          userId: "alice@example.com",
          userName: "alice@example.com",
          email: "alice@example.com",
        },
        contextMetadata: {
          userId: "alice@example.com",
          username: "alice@example.com",
        },
        subscriptionStatus: "FREE",
      });
    });

    // Without the verdict-loss ref, the reopen gate below asks whether ANY
    // lane is open - the host lanes never closed, so it would see one open
    // and never reopen the cloud lanes at all, leaving them shut forever.
    await waitFor(() => {
      expect(
        streamClient.subscribedMethods.filter(
          (method) => method === "host.notifications.cloudFeed.subscribe",
        ),
      ).toHaveLength(2);
      expect(
        streamClient.subscribedMethods.filter(
          (method) => method === "notifications.subscribe",
        ),
      ).toHaveLength(2);
      // THREE, not two like its siblings above: activity has an extra open in
      // the middle of this test that the other two cloud lanes never get - the
      // demotion's local-only reopen (`reopenedLocalActivitySession` above).
      // Cloud, then local-only, then cloud again on re-promotion.
      expect(
        streamClient.subscribedMethods.filter(
          (method) => method === "agent.activity.subscribe",
        ),
      ).toHaveLength(3);
    });
    expect(
      streamClient.sessionFor("agent.activity.subscribe").openParams,
    ).toEqual({});
  });

  // ---------------------------------------------------------------------
  // Relay-only fallback: a shell with NO local host serves notifications from
  // the BOUND host instead (`useNotificationsServingHostEntry`). The
  // local-host rule covered above must hold identically whether or not this
  // fallback exists - it is reachable only where that rule has no subject.
  // ---------------------------------------------------------------------
  describe("relay-only serving-host fallback", () => {
    it("a local host wins over the bound host even on a local-capable shell, and a bound-host switch alone neither reopens nor tears down the stream", async () => {
      const queryClient = new QueryClient();
      const streamClient = new MockWsStreamClient();
      hostState.id = mockLocalHostEntry.hostId;
      streamState.client = streamClient;
      servingHostFallbackState.hasLocalHost = true;
      servingHostFallbackState.boundHostId = "host-b";

      const view = render(
        <QueryClientProvider client={queryClient}>
          <NotificationsSessionProvider>
            <div />
          </NotificationsSessionProvider>
        </QueryClientProvider>,
      );

      act(() => {
        resetAuth("signed-in", "alice@example.com", "alice@example.com");
      });

      await waitFor(() => {
        expect(streamClient.subscribedMethods).toContain(
          "notifications.subscribe",
        );
      });
      const openedSessions = streamClient.subscribedMethods.length;

      // The bound host switches elsewhere in the app while a local host is
      // present. `useNotificationsServingHostEntry` keeps returning the
      // local entry regardless, so the resolved serving host - and
      // therefore the stream - must not change.
      act(() => {
        servingHostFallbackState.boundHostId = "host-c";
        view.rerender(
          <QueryClientProvider client={queryClient}>
            <NotificationsSessionProvider>
              <div />
            </NotificationsSessionProvider>
          </QueryClientProvider>,
        );
      });

      expect(streamClient.subscribedMethods.length).toBe(openedSessions);
      expect(
        streamClient.sessionFor("notifications.subscribe").closeCount,
      ).toBe(0);
    });

    it("a relay-only shell opens the streams against the bound host and delivers rows into the store", async () => {
      const queryClient = new QueryClient();
      const streamClient = new MockWsStreamClient();
      hostState.id = null;
      streamState.client = streamClient;
      servingHostFallbackState.hasLocalHost = false;
      servingHostFallbackState.boundHostId = "host-b";

      render(
        <QueryClientProvider client={queryClient}>
          <NotificationsSessionProvider>
            <div />
          </NotificationsSessionProvider>
        </QueryClientProvider>,
      );

      act(() => {
        resetAuth("signed-in", "alice@example.com", "alice@example.com");
      });

      await waitFor(() => {
        expect(streamClient.subscribedMethods).toEqual([
          "agent.activity.subscribe",
          "notifications.subscribe",
          "host.notifications.feed.subscribe",
        ]);
      });
      act(() => {
        streamClient.session.emitOpen();
      });
      await waitFor(() => {
        expect(streamClient.session.clientFrames).toHaveLength(1);
      });

      act(() => {
        streamClient
          .sessionFor("host.notifications.feed.subscribe")
          .emitServerFrame({
            kind: "snapshot",
            hasBinaryPayload: false,
            attention: { entries: [], nextCursor: null },
            recent: {
              entries: [
                hostEntry({
                  id: "relay-row",
                  epicId: "epic-relay",
                  chatId: "chat-relay",
                  severity: "done",
                }),
              ],
              nextCursor: null,
            },
            summary: { unreadCount: 1, attentionCount: 0 },
          });
      });

      await waitFor(() => {
        expect(
          useHostNotificationsStore.getState().byId["relay-row"],
        ).toBeDefined();
      });
      expect(useHostNotificationsStore.getState().summary).toEqual({
        unreadCount: 1,
        attentionCount: 0,
      });
    });

    it("a serving-host switch tears down on the old client, reopens on the new one, does not duplicate rows, and leaves app-local read-state intact", async () => {
      const queryClient = new QueryClient();
      const firstClient = new MockWsStreamClient();
      hostState.id = null;
      streamState.client = firstClient;
      servingHostFallbackState.hasLocalHost = false;
      servingHostFallbackState.boundHostId = "host-b";
      useAppLocalNotificationsStore
        .getState()
        .activateIdentity("alice@example.com");

      const view = render(
        <QueryClientProvider client={queryClient}>
          <NotificationsSessionProvider>
            <div />
          </NotificationsSessionProvider>
        </QueryClientProvider>,
      );

      act(() => {
        resetAuth("signed-in", "alice@example.com", "alice@example.com");
      });
      await waitFor(() => {
        expect(firstClient.subscribedMethods).toEqual([
          "agent.activity.subscribe",
          "notifications.subscribe",
          "host.notifications.feed.subscribe",
        ]);
      });
      act(() => {
        firstClient.session.emitOpen();
      });
      await waitFor(() => {
        expect(firstClient.session.clientFrames).toHaveLength(1);
      });
      act(() => {
        firstClient
          .sessionFor("host.notifications.feed.subscribe")
          .emitServerFrame({
            kind: "snapshot",
            hasBinaryPayload: false,
            attention: { entries: [], nextCursor: null },
            recent: {
              entries: [
                hostEntry({
                  id: "row-host-b",
                  epicId: "epic-relay",
                  chatId: "chat-relay",
                  severity: "done",
                }),
              ],
              nextCursor: null,
            },
            summary: { unreadCount: 1, attentionCount: 0 },
          });
      });
      await waitFor(() => {
        expect(
          useHostNotificationsStore.getState().byId["row-host-b"],
        ).toBeDefined();
      });

      emitTerminalCrashedNotification({
        instanceId: "relay-terminal-before-switch",
        hostId: "host-b",
        terminalName: "Terminal before serving-host switch",
        target: {
          kind: "terminal",
          epicId: "epic-relay",
          terminalId: "chat-relay",
          tabId: "view-tab",
          paneId: "pane",
          tileInstanceId: "relay-terminal-before-switch",
        },
        cause: "exit",
      });
      const appLocalIdsBeforeSwitch = Object.keys(
        useAppLocalNotificationsStore.getState().byId,
      );
      expect(appLocalIdsBeforeSwitch).not.toHaveLength(0);

      // The serving (bound) host switches to a different one, with a fresh
      // stream client - the same shape as a real host-directory-driven
      // rebuild.
      const secondClient = new MockWsStreamClient();
      act(() => {
        servingHostFallbackState.boundHostId = "host-c";
        streamState.client = secondClient;
        view.rerender(
          <QueryClientProvider client={queryClient}>
            <NotificationsSessionProvider>
              <div />
            </NotificationsSessionProvider>
          </QueryClientProvider>,
        );
      });

      await waitFor(() => {
        expect(secondClient.subscribedMethods).toEqual([
          "agent.activity.subscribe",
          "notifications.subscribe",
          "host.notifications.feed.subscribe",
        ]);
      });
      expect(
        firstClient.sessionFor("host.notifications.feed.subscribe").closeCount,
      ).toBe(1);
      // Host-owned rows reset across a genuine serving-host identity change -
      // the old host's row must not survive into the new host's replica.
      expect(useHostNotificationsStore.getState().byId).toEqual({});
      // App-local read-state is owned by neither serving host; the switch
      // must not wipe it.
      expect(
        Object.keys(useAppLocalNotificationsStore.getState().byId),
      ).toEqual(appLocalIdsBeforeSwitch);

      act(() => {
        secondClient.session.emitOpen();
      });
      await waitFor(() => {
        expect(secondClient.session.clientFrames).toHaveLength(1);
      });
      act(() => {
        secondClient
          .sessionFor("host.notifications.feed.subscribe")
          .emitServerFrame({
            kind: "snapshot",
            hasBinaryPayload: false,
            attention: { entries: [], nextCursor: null },
            recent: {
              entries: [
                hostEntry({
                  id: "row-host-c",
                  epicId: "epic-relay",
                  chatId: "chat-relay",
                  severity: "done",
                }),
              ],
              nextCursor: null,
            },
            summary: { unreadCount: 1, attentionCount: 0 },
          });
      });

      await waitFor(() => {
        expect(
          useHostNotificationsStore.getState().byId["row-host-c"],
        ).toBeDefined();
      });
      // The old host's row was not carried over (no duplication across the
      // switch).
      expect(
        useHostNotificationsStore.getState().byId["row-host-b"],
      ).toBeUndefined();
      expect(Object.keys(useHostNotificationsStore.getState().byId)).toEqual([
        "row-host-c",
      ]);
    });

    it("a relay-only shell with no bound host yet opens no stream, then opens and delivers rows once one is bound", async () => {
      const queryClient = new QueryClient();
      const streamClient = new MockWsStreamClient();
      hostState.id = null;
      streamState.client = streamClient;
      servingHostFallbackState.hasLocalHost = false;
      servingHostFallbackState.boundHostId = null;

      const view = render(
        <QueryClientProvider client={queryClient}>
          <NotificationsSessionProvider>
            <div data-testid="child" />
          </NotificationsSessionProvider>
        </QueryClientProvider>,
      );

      act(() => {
        resetAuth("signed-in", "alice@example.com", "alice@example.com");
      });

      // Synchronous by design, same reasoning as the "no local host" case
      // above: asserting an absence via `waitFor` would pass just as well if
      // the stream simply had not opened yet.
      expect(view.getByTestId("child")).not.toBeNull();
      expect(streamClient.subscribedMethods).toEqual([]);
      expect(useHostNotificationsStore.getState().byId).toEqual({});

      act(() => {
        servingHostFallbackState.boundHostId = "host-b";
        view.rerender(
          <QueryClientProvider client={queryClient}>
            <NotificationsSessionProvider>
              <div data-testid="child" />
            </NotificationsSessionProvider>
          </QueryClientProvider>,
        );
      });

      await waitFor(() => {
        expect(streamClient.subscribedMethods).toEqual([
          "agent.activity.subscribe",
          "notifications.subscribe",
          "host.notifications.feed.subscribe",
        ]);
      });
      act(() => {
        streamClient.session.emitOpen();
      });
      await waitFor(() => {
        expect(streamClient.session.clientFrames).toHaveLength(1);
      });
      act(() => {
        streamClient
          .sessionFor("host.notifications.feed.subscribe")
          .emitServerFrame({
            kind: "snapshot",
            hasBinaryPayload: false,
            attention: { entries: [], nextCursor: null },
            recent: {
              entries: [
                hostEntry({
                  id: "row-after-cold-start",
                  epicId: "epic-relay",
                  chatId: "chat-relay",
                  severity: "done",
                }),
              ],
              nextCursor: null,
            },
            summary: { unreadCount: 1, attentionCount: 0 },
          });
      });

      await waitFor(() => {
        expect(
          useHostNotificationsStore.getState().byId["row-after-cold-start"],
        ).toBeDefined();
      });
    });

    it("a relay-only shell in cloud feed mode opens the cloud feed, the collaboration replica and the local-home partition feed against the bound host, landing rows into the cloud store", async () => {
      // This is the branch a production relay-only shell actually takes: once
      // the bound host advertises cloud-feed support, `useNotificationFeedMode`
      // resolves to "cloud" and the provider takes the MIXED cloud branch -
      // collaboration + relay + the host's local-home partition - rather than
      // the local/v1-only branch that cases (b)-(d) above exercise.
      const queryClient = new QueryClient();
      const streamClient = new MockWsStreamClient();
      hostState.id = null;
      streamState.client = streamClient;
      streamState.cloudFeedSupport = "supported";
      servingHostFallbackState.hasLocalHost = false;
      servingHostFallbackState.boundHostId = "host-b";

      render(
        <QueryClientProvider client={queryClient}>
          <NotificationsSessionProvider>
            <div />
          </NotificationsSessionProvider>
        </QueryClientProvider>,
      );

      act(() => {
        resetAuth("signed-in", "alice@example.com", "alice@example.com");
      });

      // The cloud branch keeps the collaboration (`notifications.subscribe`)
      // replica live alongside the relay, and opens the cloud feed - all
      // against the BOUND host's client, exactly as case (b) does for the
      // local branch.
      //
      // It ALSO opens `host.notifications.feed.subscribe`, and that is the
      // deliberate change rather than an accident of the merge. Cloud mode
      // used to return before the host feed because the relay carried every
      // row worth having. This branch makes local-home rows reachable on a
      // cloud-capable serving host, and the relay never carried those - so a
      // terminal cloud arm would drop them from every view. The host-side
      // partition rule prices the two errors explicitly: a wrong `complete`
      // costs a duplicate row the next snapshot replaces, a wrong `partition`
      // costs the row entirely.
      //
      // Kept as EXACT array equality on purpose. The discriminating property
      // of this assertion is that it fails when the set of opened streams
      // changes at all; relaxing it to `toContain` would let a future arm add
      // or drop a plane silently, which is the failure this case exists to
      // catch. The order is the open order in `openForCurrentUser`: activity
      // first, then the cloud pair, then the host partition once the
      // schema-method negotiation has settled `cloudFeedSupport`.
      await waitFor(() => {
        expect(streamClient.subscribedMethods).toEqual([
          "agent.activity.subscribe",
          "notifications.subscribe",
          "host.notifications.cloudFeed.subscribe",
          "host.notifications.feed.subscribe",
        ]);
      });

      const row = cloudRow("relay-cloud-row", 7);
      act(() => {
        // Named lane, not `.session`. That getter returns the LAST opened
        // session, which was the cloud feed only while cloud mode stopped
        // there; mixed mode opens the host partition feed after it, so the
        // bare getter would emit this cloud snapshot into the host lane.
        streamClient
          .sessionFor("host.notifications.cloudFeed.subscribe")
          .emitServerFrame({
            kind: "snapshot",
            hasBinaryPayload: false,
            connectionState: "connected",
            version: 7,
            rows: [row],
            summary: { totalCount: 1, unreadCount: 1, attentionCount: 0 },
          });
      });

      await waitFor(() => {
        expect(
          useCloudNotificationsStore.getState().rows[
            cloudNotificationFeedId(row.entryId)
          ],
        ).toBeDefined();
      });
      expect(useCloudNotificationsStore.getState().hasSnapshot).toBe(true);
      expect(useCloudNotificationsStore.getState().summary).toEqual({
        totalCount: 1,
        unreadCount: 1,
        attentionCount: 0,
      });
    });

    it("does not resubscribe on the outgoing host when the serving host advances one render ahead of its stream binding", async () => {
      const queryClient = new QueryClient();
      const firstClient = new MockWsStreamClient();
      const secondClient = new MockWsStreamClient();
      hostState.id = null;
      streamState.client = firstClient;
      servingHostFallbackState.hasLocalHost = false;
      servingHostFallbackState.boundHostId = "host-b";

      const view = render(
        <QueryClientProvider client={queryClient}>
          <NotificationsSessionProvider>
            <div />
          </NotificationsSessionProvider>
        </QueryClientProvider>,
      );

      act(() => {
        resetAuth("signed-in", "alice@example.com", "alice@example.com");
      });

      await waitFor(() => {
        expect(firstClient.subscribedMethods).toEqual([
          "agent.activity.subscribe",
          "notifications.subscribe",
          "host.notifications.feed.subscribe",
        ]);
      });
      act(() => {
        firstClient.session.emitOpen();
      });
      await waitFor(() => {
        expect(firstClient.session.clientFrames).toHaveLength(1);
      });
      expect(firstClient.isClosed()).toBe(false);

      const requestUserId =
        hostState.client === null
          ? null
          : hostState.client.getRequestContextUserId();
      const hostBIdentity = remoteAwareOwnerIdentityKey(
        { ...mockLocalHostEntry, hostId: "host-b" },
        requestUserId,
      );
      if (hostBIdentity === null) {
        throw new Error("Expected a resolvable owner identity for host-b.");
      }
      const subscribedBeforeSwitch = firstClient.subscribedMethods.length;

      // The serving host moves to host-c while the binding still carries
      // host-b's client AND host-b's owner identity - the shape a shared
      // relay session produces once `RemoteStreamClient.close()` has
      // released only this consumer's reference: the underlying session
      // stays open for other references (or the keep-warm linger), so
      // `isClosed()` keeps reporting `false` even though this view no
      // longer owns it. Forcing the override reproduces that combination
      // directly instead of racing the real effect-timing gap.
      act(() => {
        streamBindingOverrideState.ownerIdentity = hostBIdentity;
        servingHostFallbackState.boundHostId = "host-c";
        view.rerender(
          <QueryClientProvider client={queryClient}>
            <NotificationsSessionProvider>
              <div />
            </NotificationsSessionProvider>
          </QueryClientProvider>,
        );
      });

      // The outgoing host's client receives no additional subscribe: an
      // owner-identity mismatch is treated as "no client yet," not as a
      // live session to hand host-c's frames to.
      expect(firstClient.subscribedMethods.length).toBe(subscribedBeforeSwitch);
      // Its sessions are torn down regardless - the provider must not keep
      // serving host-c's frames off host-b's transport.
      expect(
        firstClient.sessionFor("host.notifications.feed.subscribe").closeCount,
      ).toBe(1);
      // The stale client was only released, never closed - a liveness check
      // here would have missed this case entirely; only the identity
      // comparison catches it.
      expect(firstClient.isClosed()).toBe(false);

      // The binding lines up on the following render: it carries host-c's
      // client and identity, so the streams open there instead.
      act(() => {
        streamBindingOverrideState.ownerIdentity = null;
        streamState.client = secondClient;
        view.rerender(
          <QueryClientProvider client={queryClient}>
            <NotificationsSessionProvider>
              <div />
            </NotificationsSessionProvider>
          </QueryClientProvider>,
        );
      });

      await waitFor(() => {
        expect(secondClient.subscribedMethods).toEqual([
          "agent.activity.subscribe",
          "notifications.subscribe",
          "host.notifications.feed.subscribe",
        ]);
      });
      expect(firstClient.subscribedMethods.length).toBe(subscribedBeforeSwitch);
    });
  });

  describe("verdict loss and a serving-host switch landing in the same effect pass", () => {
    it("refuses to open the activity lane on the departed host's lease, opening it only against the NEW host's lease", async () => {
      const queryClient = new QueryClient();
      const firstClient = new MockWsStreamClient();
      hostState.id = null;
      streamState.client = firstClient;
      servingHostFallbackState.hasLocalHost = false;
      servingHostFallbackState.boundHostId = "host-b";

      const view = render(
        <QueryClientProvider client={queryClient}>
          <NotificationsSessionProvider>
            <div />
          </NotificationsSessionProvider>
        </QueryClientProvider>,
      );

      act(() => {
        resetAuth("signed-in", "alice@example.com", "alice@example.com");
      });

      await waitFor(() => {
        expect(firstClient.subscribedMethods).toEqual([
          "agent.activity.subscribe",
          "notifications.subscribe",
          "host.notifications.feed.subscribe",
        ]);
      });
      // The verdict holder's lane is opened with the plane left to the host.
      expect(
        firstClient.sessionFor("agent.activity.subscribe").openParams,
      ).toEqual({});

      const secondClient = new MockWsStreamClient();
      act(() => {
        // Copy of "closes only the cloud-authorized lanes on a signed-in to
        // unverified demotion..." above: a CONTINUOUS identity (same
        // account, same userId) loses its cloud verdict.
        useAuthStore.setState({
          status: "unverified",
          profile: {
            userId: "alice@example.com",
            userName: "alice@example.com",
            email: "alice@example.com",
          },
          contextMetadata: {
            userId: "alice@example.com",
            username: "alice@example.com",
          },
          subscriptionStatus: null,
        });
        // In the SAME pass, the bound (serving) host moves to a different
        // machine - the relay-only counterpart of a local host respawning
        // under a new directory entry.
        servingHostFallbackState.boundHostId = "host-c";
        streamState.client = secondClient;
        view.rerender(
          <QueryClientProvider client={queryClient}>
            <NotificationsSessionProvider>
              <div />
            </NotificationsSessionProvider>
          </QueryClientProvider>,
        );
      });

      // The old host's activity lane closes.
      await waitFor(() => {
        expect(
          firstClient.sessionFor("agent.activity.subscribe").closeCount,
        ).toBe(1);
      });

      // Pre-fix, the verdict-loss caller (`settleCloudVerdictEdge`, which
      // runs at the TOP of the main effect) called `openActivityLane(false)`
      // against the STALE host-b lease while `servingHostId` /
      // `servingStreamClient` had already moved to host-c in this same
      // render - opening a session on host-c's OWN client (`secondClient`)
      // but driven by host-b's reconnect engine. The host-switch teardown a
      // few lines later in the SAME pass then closed that wrongly-leased
      // session, and `openForCurrentUser` opened a SECOND, correctly-leased
      // one. That first, wrong subscribe on `secondClient` must not happen
      // post-fix - exactly one subscribe, never two.
      await waitFor(() => {
        expect(
          secondClient.subscribedMethods.filter(
            (method) => method === "agent.activity.subscribe",
          ),
        ).toHaveLength(1);
      });
      const activityOnHostC = secondClient.sessionFor(
        "agent.activity.subscribe",
      );
      // The one session that opened is the live one - never closed.
      expect(activityOnHostC.closeCount).toBe(0);
      // Opened under the unverified cohort's admission (local-only) - the
      // plane the CORRECT reopen (against host-c's own lease) asks for.
      expect(activityOnHostC.openParams).toEqual({ plane: "local-only" });
    });
  });

  describe("unverified session admission (#4764)", () => {
    it("a cold start at unverified opens the local lanes: the host feed and local-only activity, in LOCAL feed mode", async () => {
      const queryClient = new QueryClient();
      const streamClient = new MockWsStreamClient();
      hostState.id = mockLocalHostEntry.hostId;
      streamState.client = streamClient;
      streamState.cloudFeedSupport = "unsupported";

      render(
        <QueryClientProvider client={queryClient}>
          <NotificationsSessionProvider>
            <div />
          </NotificationsSessionProvider>
        </QueryClientProvider>,
      );

      act(() => {
        resetAuthUnverified("alice@example.com", "alice@example.com");
      });

      // Exact equality, not `toContain`: the bug this guards against left
      // the local lane shut for the whole unverified period (an early return
      // before it could open), so a `toContain` here would still pass on the
      // broken behavior. Agent activity IS now in this set (item 1): this
      // connection negotiated `@1.2`, so the unverified cohort is admitted to
      // the LOCAL-ONLY plane rather than withheld with the other cloud lanes.
      await waitFor(() => {
        expect(streamClient.subscribedMethods).toEqual([
          "agent.activity.subscribe",
          "host.notifications.feed.subscribe",
        ]);
      });
      // The plane is the fact this admission is actually about - the method
      // name alone cannot distinguish this from the withheld-cloud-union
      // open that item 1 exists to prevent.
      expect(
        streamClient.sessionFor("agent.activity.subscribe").openParams,
      ).toEqual({ plane: "local-only" });
      expect(streamClient.subscribedMethods).not.toContain(
        "notifications.subscribe",
      );
      expect(streamClient.subscribedMethods).not.toContain(
        "host.notifications.cloudFeed.subscribe",
      );
    });

    it("an unverified session on a connection that has not negotiated agent.activity.subscribe@1.2 still opens no activity lane", async () => {
      // The gate itself: without it, this whole describe block would stay
      // green if `negotiatedActivityServesLocalOnly` were replaced by
      // `() => true`, because every other case here runs on a mock that
      // reports `@1.2` by default (see the `@/lib/host/stream-runtime-context`
      // mock above).
      const queryClient = new QueryClient();
      const streamClient = new MockWsStreamClient();
      hostState.id = mockLocalHostEntry.hostId;
      streamState.client = streamClient;
      streamState.cloudFeedSupport = "unsupported";
      streamState.useClientSupport = true;
      vi.spyOn(streamClient, "getMethodSupport").mockReturnValue("unsupported");
      vi.spyOn(streamClient, "getMethodSchemaVersion").mockImplementation(
        (method: string) =>
          method === "agent.activity.subscribe"
            ? { major: 1, minor: 1 }
            : { major: 1, minor: 2 },
      );

      render(
        <QueryClientProvider client={queryClient}>
          <NotificationsSessionProvider>
            <div />
          </NotificationsSessionProvider>
        </QueryClientProvider>,
      );

      act(() => {
        resetAuthUnverified("alice@example.com", "alice@example.com");
      });

      await waitFor(() => {
        expect(streamClient.subscribedMethods).toEqual([
          "host.notifications.feed.subscribe",
        ]);
      });
      expect(streamClient.subscribedMethods).not.toContain(
        "agent.activity.subscribe",
      );
    });

    it("a cold start at unverified opens the local lanes: the host feed and local-only activity, in CLOUD feed mode", async () => {
      // Same admission edge as above, but negotiated into the cloud branch of
      // `openForCurrentUser` - a different `if` withholds the cloud-authorized
      // pair there than in local mode, so both branches need direct coverage.
      const queryClient = new QueryClient();
      const streamClient = new MockWsStreamClient();
      hostState.id = mockLocalHostEntry.hostId;
      streamState.client = streamClient;
      streamState.cloudFeedSupport = "supported";

      render(
        <QueryClientProvider client={queryClient}>
          <NotificationsSessionProvider>
            <div />
          </NotificationsSessionProvider>
        </QueryClientProvider>,
      );

      act(() => {
        resetAuthUnverified("alice@example.com", "alice@example.com");
      });

      await waitFor(() => {
        expect(streamClient.subscribedMethods).toEqual([
          "agent.activity.subscribe",
          "host.notifications.feed.subscribe",
        ]);
      });
      expect(
        streamClient.sessionFor("agent.activity.subscribe").openParams,
      ).toEqual({ plane: "local-only" });
      expect(streamClient.subscribedMethods).not.toContain(
        "notifications.subscribe",
      );
      expect(streamClient.subscribedMethods).not.toContain(
        "host.notifications.cloudFeed.subscribe",
      );
    });

    it("signed-out and signing-in open no lanes at all", () => {
      const queryClient = new QueryClient();
      const streamClient = new MockWsStreamClient();
      hostState.id = mockLocalHostEntry.hostId;
      streamState.client = streamClient;
      streamState.cloudFeedSupport = "supported";

      const view = render(
        <QueryClientProvider client={queryClient}>
          <NotificationsSessionProvider>
            <div data-testid="child" />
          </NotificationsSessionProvider>
        </QueryClientProvider>,
      );

      // `beforeEach` already leaves the store at `signed-out`. Asserted
      // synchronously rather than through `waitFor`, matching the "no local
      // host" idiom elsewhere in this suite: an absence assertion via
      // `waitFor` would pass just as well on a stream that simply had not
      // opened YET, which is not what this case is testing.
      expect(view.getByTestId("child")).not.toBeNull();
      expect(streamClient.subscribedMethods).toEqual([]);

      act(() => {
        resetAuth("signing-in", null, null);
      });
      expect(streamClient.subscribedMethods).toEqual([]);

      act(() => {
        resetAuth("signed-out", null, null);
      });
      expect(streamClient.subscribedMethods).toEqual([]);
    });

    it("tears down every local lane when a signed-in session is suspended for signing-in", async () => {
      const queryClient = new QueryClient();
      const streamClient = new MockWsStreamClient();
      hostState.id = mockLocalHostEntry.hostId;
      streamState.client = streamClient;
      streamState.cloudFeedSupport = "supported";

      render(
        <QueryClientProvider client={queryClient}>
          <NotificationsSessionProvider>
            <div />
          </NotificationsSessionProvider>
        </QueryClientProvider>,
      );

      act(() => {
        resetAuth("signed-in", "alice@example.com", "alice@example.com");
      });
      await waitFor(() => {
        expect(streamClient.subscribedMethods).toEqual([
          "agent.activity.subscribe",
          "notifications.subscribe",
          "host.notifications.cloudFeed.subscribe",
          "host.notifications.feed.subscribe",
        ]);
      });
      const sessions = [
        streamClient.sessionFor("agent.activity.subscribe"),
        streamClient.sessionFor("notifications.subscribe"),
        streamClient.sessionFor("host.notifications.cloudFeed.subscribe"),
        streamClient.sessionFor("host.notifications.feed.subscribe"),
      ];

      act(() => {
        resetAuth("signing-in", null, null);
      });

      await waitFor(() => {
        expect(sessions.map((session) => session.closeCount)).toEqual([
          1, 1, 1, 1,
        ]);
      });
      expect(streamClient.subscribedMethods).toHaveLength(4);
    });

    it("demoting signed-in to unverified closes only the cloud lanes, leaving the local lane open exactly once", async () => {
      const queryClient = new QueryClient();
      const streamClient = new MockWsStreamClient();
      hostState.id = mockLocalHostEntry.hostId;
      streamState.client = streamClient;
      streamState.cloudFeedSupport = "supported";

      render(
        <QueryClientProvider client={queryClient}>
          <NotificationsSessionProvider>
            <div />
          </NotificationsSessionProvider>
        </QueryClientProvider>,
      );

      act(() => {
        resetAuth("signed-in", "alice@example.com", "alice@example.com");
      });
      await waitFor(() => {
        expect(streamClient.subscribedMethods).toEqual([
          "agent.activity.subscribe",
          "notifications.subscribe",
          "host.notifications.cloudFeed.subscribe",
          "host.notifications.feed.subscribe",
        ]);
      });
      // The cloud-opened session, captured by reference: `sessionFor` answers
      // "the newest session for this method", and item 1's demotion reopens a
      // SECOND session for the same method - so a check made after the
      // demotion via `sessionFor` would be reading the wrong one.
      const cloudActivitySession = streamClient.sessionFor(
        "agent.activity.subscribe",
      );
      expect(cloudActivitySession.openParams).toEqual({});

      act(() => {
        resetAuthUnverified("alice@example.com", "alice@example.com");
      });

      await waitFor(() => {
        expect(
          streamClient.sessionFor("notifications.subscribe").closeCount,
        ).toBe(1);
        expect(
          streamClient.sessionFor("host.notifications.cloudFeed.subscribe")
            .closeCount,
        ).toBe(1);
        // Agent activity is cloud-served on the wire, so the cloud-opened
        // session closes with the other cloud lanes...
        expect(cloudActivitySession.closeCount).toBe(1);
      });
      // ...and item 1 immediately reopens it as a SECOND, local-only session -
      // it is a lane an unverified session may still hold, just under a
      // narrower plane. `sessionFor` now answers this new session.
      const localOnlyActivitySession = streamClient.sessionFor(
        "agent.activity.subscribe",
      );
      expect(localOnlyActivitySession).not.toBe(cloudActivitySession);
      expect(localOnlyActivitySession.closeCount).toBe(0);
      expect(localOnlyActivitySession.openParams).toEqual({
        plane: "local-only",
      });
      // The HOST lane is untouched by the demotion: no close, and no
      // duplicate re-subscription anywhere in the method log.
      expect(
        streamClient.sessionFor("host.notifications.feed.subscribe").closeCount,
      ).toBe(0);
      expect(streamClient.subscribedMethods).toEqual([
        "agent.activity.subscribe",
        "notifications.subscribe",
        "host.notifications.cloudFeed.subscribe",
        "host.notifications.feed.subscribe",
        "agent.activity.subscribe",
      ]);
    });

    it("regaining signed-in from unverified reopens the cloud lanes and does not double-subscribe the local lane", async () => {
      const queryClient = new QueryClient();
      const streamClient = new MockWsStreamClient();
      hostState.id = mockLocalHostEntry.hostId;
      streamState.client = streamClient;
      streamState.cloudFeedSupport = "supported";

      render(
        <QueryClientProvider client={queryClient}>
          <NotificationsSessionProvider>
            <div />
          </NotificationsSessionProvider>
        </QueryClientProvider>,
      );

      act(() => {
        resetAuthUnverified("alice@example.com", "alice@example.com");
      });
      await waitFor(() => {
        expect(streamClient.subscribedMethods).toEqual([
          "agent.activity.subscribe",
          "host.notifications.feed.subscribe",
        ]);
      });
      const priorHostFeedSession = streamClient.sessionFor(
        "host.notifications.feed.subscribe",
      );
      const priorLocalActivitySession = streamClient.sessionFor(
        "agent.activity.subscribe",
      );

      act(() => {
        resetAuth("signed-in", "alice@example.com", "alice@example.com");
      });

      // The regain path is a full `tearDown()` + reopen, driven by the
      // feed-mode change this promotion causes (unverified negotiates
      // "local", signed-in negotiates "cloud" - the
      // `previousFeedModeRef.current !== settledFeedMode` branch), not a
      // partial reopen of just the cloud set - so BOTH local lanes blip for
      // one pass, including the activity lane item 1 had already opened
      // local-only, rather than either staying open underneath a second,
      // concurrent subscription for the same lane. Exact equality catches
      // any of: a missing cloud lane, a local lane left open twice, or the
      // local-only activity session surviving instead of being replaced by a
      // cloud-plane one.
      await waitFor(() => {
        expect(streamClient.subscribedMethods).toEqual([
          "agent.activity.subscribe",
          "host.notifications.feed.subscribe",
          "agent.activity.subscribe",
          "notifications.subscribe",
          "host.notifications.cloudFeed.subscribe",
          "host.notifications.feed.subscribe",
        ]);
      });
      expect(priorHostFeedSession.closeCount).toBe(1);
      expect(priorLocalActivitySession.closeCount).toBe(1);
      const reopenedCloudActivitySession = streamClient.sessionFor(
        "agent.activity.subscribe",
      );
      expect(reopenedCloudActivitySession).not.toBe(priorLocalActivitySession);
      // The regained session leaves the plane to the host - the released
      // behaviour a verdict holder always got, not a narrowed one left over
      // from the unverified period.
      expect(reopenedCloudActivitySession.openParams).toEqual({});
    });

    it("does not repeatedly reset the cloud relay session while the verdict stays lost across a re-run of the effect", async () => {
      const queryClient = new QueryClient();
      const streamClient = new MockWsStreamClient();
      hostState.id = mockLocalHostEntry.hostId;
      streamState.client = streamClient;
      streamState.cloudFeedSupport = "supported";

      const view = render(
        <QueryClientProvider client={queryClient}>
          <NotificationsSessionProvider>
            <div />
          </NotificationsSessionProvider>
        </QueryClientProvider>,
      );

      act(() => {
        resetAuth("signed-in", "alice@example.com", "alice@example.com");
      });
      await waitFor(() => {
        expect(streamClient.subscribedMethods).toEqual([
          "agent.activity.subscribe",
          "notifications.subscribe",
          "host.notifications.cloudFeed.subscribe",
          "host.notifications.feed.subscribe",
        ]);
      });

      const resetSpy = vi.spyOn(useCloudNotificationsStore.getState(), "reset");

      act(() => {
        resetAuthUnverified("alice@example.com", "alice@example.com");
      });
      await waitFor(() => {
        expect(resetSpy).toHaveBeenCalledTimes(1);
      });

      // Drive a second pass of the reopen effect through an UNRELATED
      // dependency - `cloudFeedSupport` flips to "unknown", which
      // `settledFeedMode`'s own hold logic maps back onto the already-decided
      // "cloud" projection (`previousFeedModeRef.current`), so neither the
      // projection nor `status` actually changes. `status` stays "unverified"
      // throughout - this is not a second demotion.
      act(() => {
        streamState.cloudFeedSupport = "unknown";
        view.rerender(
          <QueryClientProvider client={queryClient}>
            <NotificationsSessionProvider>
              <div />
            </NotificationsSessionProvider>
          </QueryClientProvider>,
        );
      });

      expect(useAuthStore.getState().status).toBe("unverified");
      // The loss is latched on `cloudLanesClosedByVerdictLossRef`, so the
      // second pass through `settleCloudVerdictEdge` must return before ever
      // reaching `resetCloudRelaySession()` again.
      expect(resetSpy).toHaveBeenCalledTimes(1);
    });
  });

  describe("retained-principal signing-in interruption (openActivityLane dependency binding)", () => {
    it("reopens agent activity after a same-account signing-in interruption that leaves every other input to openForCurrentUser unchanged", async () => {
      // The RETAINED PRINCIPAL: signed in, then interrupted by a device-flow
      // re-auth for the SAME account, established BEFORE mount.
      // `useAuthStore.setSigningIn` (auth-store.ts) merges into the store
      // rather than replacing it, so `profile` / `contextMetadata` - and
      // therefore `userId` - survive the flip untouched.
      //
      // This is deliberately the transition that changes NONE of
      // `openForCurrentUser`'s other captured inputs across the interruption:
      // the host (`hostState.id`), the stream client (`streamState.client`,
      // one `MockWsStreamClient` instance for the whole test - never
      // reassigned), and every unary/stream negotiation
      // (`stageNotificationPartitionFloors()` in `beforeEach` already staged
      // this host's floors and nothing here disturbs them) all stay put. The
      // only thing that moves is `status`, which sits in `openActivityLane`'s
      // OWN dependency list but must also be threaded through
      // `openForCurrentUser`'s - a caller that reads status only through the
      // lane opener, never directly.
      const queryClient = new QueryClient();
      const streamClient = new MockWsStreamClient();
      hostState.id = mockLocalHostEntry.hostId;
      streamState.client = streamClient;
      streamState.cloudFeedSupport = "supported";
      act(() => {
        resetAuth("signed-in", "alice@example.com", "alice@example.com");
        useAuthStore.getState().setSigningIn("device");
      });

      render(
        <QueryClientProvider client={queryClient}>
          <NotificationsSessionProvider>
            <div />
          </NotificationsSessionProvider>
        </QueryClientProvider>,
      );

      // Suspended for signing-in: `admitsLocalPlane` is false for that status,
      // so the mount pass tears down (a no-op - nothing was open yet) and
      // opens nothing at all.
      expect(streamClient.subscribedMethods).toEqual([]);

      act(() => {
        resetAuth("signed-in", "alice@example.com", "alice@example.com");
      });

      // Positive premise first: the ordinary lanes reopen regardless of the
      // bug under test - the host feed is not gated on `openActivityLane` at
      // all, so a suite that only checked this would pass whether or not the
      // fix is present.
      await waitFor(() => {
        expect(streamClient.subscribedMethods).toContain(
          "host.notifications.feed.subscribe",
        );
      });
      // The actual regression, and it is scoped to ONE of the two dependency
      // entries: with `openActivityLane` missing from **`openForCurrentUser`'s
      // own `useCallback` deps**, the reopen above runs through a STALE
      // `openForCurrentUser` closure that still calls the `openActivityLane`
      // captured while `status` was "signing-in" - which refuses on
      // `!admitsLocalPlane("signing-in")` even though the account is signed
      // in again right now - so agent activity silently never comes back for
      // this session.
      //
      // The SECOND entry - `openActivityLane` in the main stream effect's dep
      // array - is NOT what this case measures, and the boundary is drawn from
      // what was actually RUN. The executed ablation removed only the opener's
      // own `useCallback` entry, KEEPING the effect entry, and this case went
      // red; that is what scopes the claim to the opener.
      //
      // Removing only the effect entry does not fail this case: the effect
      // also depends on openForCurrentUser, whose identity changes here.
      expect(streamClient.subscribedMethods).toContain(
        "agent.activity.subscribe",
      );
    });
  });

  describe("agent activity after a pinned-version refusal (capability regain)", () => {
    it("reopens agent.activity.subscribe once the negotiated version recovers, on the SAME client, host and unverified principal", async () => {
      // The local-only activity lane, on the one surface where the
      // selector is pinned at the DISPATCH edge rather than merely read at
      // render: a local-only activity lane subscribes through
      // `subscribeAtVersion(..., @1.2, ...)`, and the host PROCESS behind a
      // stable host id can be replaced between the render that read the
      // capability and the frame that carries the pin. The replacement build
      // refuses the pin `INCOMPATIBLE`, and that close is deliberately NOT
      // retried on a timer (`isReopenableHostStreamClose` excludes it - a
      // version skew does not heal on a clock).
      //
      // What it heals on is the capability coming back, and nothing acted on
      // that: `activityDisposerRef.current` stayed non-null, so
      // `openActivityLane`'s own idempotence guard refused every later reopen
      // and agent activity was gone for the life of the session even once the
      // host was serving `@1.2` again.
      //
      // Unverified throughout, because only a session with NO cloud verdict
      // pins a version at all - a verdict holder subscribes plain and leaves
      // the plane to the host, so this defect is unreachable from that cohort.
      const queryClient = new QueryClient();
      const streamClient = new MockWsStreamClient();
      hostState.id = mockLocalHostEntry.hostId;
      streamState.client = streamClient;
      // Every stream-method version read goes through THIS client, so a
      // capability move below is a pure re-render and never a client swap -
      // which would clear the ref incidentally and make the case pass for a
      // reason that is not the fix.
      streamState.useClientSupport = true;

      let activityVersion: SchemaVersion | null = { major: 1, minor: 2 };
      // Feed mode is forced LOCAL by making the cloud feed method unsupported,
      // rather than left to follow from unverified auth: `useNotificationFeedModeFor`
      // reads stream CAPABILITIES independently of verdict status, and this
      // file already covers an unverified session in mixed mode.
      vi.spyOn(streamClient, "getMethodSupport").mockImplementation(
        (method: string) => {
          if (method === "host.notifications.cloudFeed.subscribe") {
            return "unsupported";
          }
          if (method === "agent.activity.subscribe") {
            return activityVersion === null ? "unsupported" : "supported";
          }
          return "supported";
        },
      );
      vi.spyOn(streamClient, "getMethodSchemaVersion").mockImplementation(
        (method: string) =>
          method === "agent.activity.subscribe"
            ? activityVersion
            : { major: 1, minor: 2 },
      );
      const view = render(
        <QueryClientProvider client={queryClient}>
          <NotificationsSessionProvider>
            <div />
          </NotificationsSessionProvider>
        </QueryClientProvider>,
      );

      act(() => {
        resetAuthUnverified("alice@example.com", "alice@example.com");
      });

      await waitFor(() => {
        expect(streamClient.subscribedMethods).toContain(
          "agent.activity.subscribe",
        );
      });
      // Premise sanity: the local-only admission pinned exactly the minor
      // `AGENT_ACTIVITY_LOCAL_ONLY_MINOR` names.
      const activitySessionIndex = streamClient.subscribedMethods.indexOf(
        "agent.activity.subscribe",
      );
      expect(streamClient.subscribedVersions[activitySessionIndex]).toEqual({
        major: 1,
        minor: 2,
      });

      // CONTROL: the host notification lane is a separate session on the same
      // client, and nothing this case does may touch it. Captured now so its
      // identity and close count can be compared at every step.
      const hostFeedSession = streamClient.sessionFor(
        "host.notifications.feed.subscribe",
      );
      expect(hostFeedSession.closeCount).toBe(0);
      const activitySession = streamClient.sessionFor(
        "agent.activity.subscribe",
      );

      // The refusal. The mock's `subscribeAtVersion` records rather than
      // running the real compatibility check, so the terminal close is
      // emitted directly - the same modelling the recoverable-close case in
      // this file already uses - together with the manifest read the real
      // `onManifest` "unsupported" report would have produced.
      act(() => {
        activityVersion = null;
        activitySession.emitClosed(fatalClose("INCOMPATIBLE"));
        view.rerender(
          <QueryClientProvider client={queryClient}>
            <NotificationsSessionProvider>
              <div />
            </NotificationsSessionProvider>
          </QueryClientProvider>,
        );
      });
      await act(async () => {
        await Promise.resolve();
      });
      // No timer retry for INCOMPATIBLE - a precondition for the regain step,
      // not new coverage (the recoverable-close case already owns it).
      expect(
        streamClient.subscribedMethods.filter(
          (method) => method === "agent.activity.subscribe",
        ),
      ).toHaveLength(1);
      expect(hostFeedSession.closeCount).toBe(0);
      expect(streamClient.sessionFor("host.notifications.feed.subscribe")).toBe(
        hostFeedSession,
      );

      // Capability regain: the host renegotiates back to a compatible minor.
      // Same client, same host, same principal - nothing else moves.
      act(() => {
        activityVersion = { major: 1, minor: 2 };
        view.rerender(
          <QueryClientProvider client={queryClient}>
            <NotificationsSessionProvider>
              <div />
            </NotificationsSessionProvider>
          </QueryClientProvider>,
        );
      });
      await act(async () => {
        await Promise.resolve();
      });

      // The controls are read HERE, before the positive wait: `waitFor`
      // THROWS on timeout, so anything placed only after it never executes in
      // a reddened run - and the "we did not disturb the sibling feed" half
      // has to hold in both directions to mean anything.
      expect(hostFeedSession.closeCount).toBe(0);
      expect(streamClient.sessionFor("host.notifications.feed.subscribe")).toBe(
        hostFeedSession,
      );

      // THE assertion under test.
      await waitFor(() => {
        expect(
          streamClient.subscribedMethods.filter(
            (method) => method === "agent.activity.subscribe",
          ),
        ).toHaveLength(2);
      });
      // The reopened lane is still the pinned local-only one - a recovery
      // that quietly widened the subscription back to the host's choice would
      // satisfy the count above and be a different bug.
      expect(streamClient.subscribedVersions.at(-1)).toEqual({
        major: 1,
        minor: 2,
      });
      expect(hostFeedSession.closeCount).toBe(0);
      expect(streamClient.sessionFor("host.notifications.feed.subscribe")).toBe(
        hostFeedSession,
      );
    });
  });

  describe("legacy notifications.subscribe capability gate", () => {
    it("skips opening notifications.subscribe in cloud mode when the serving host declares it unsupported", async () => {
      const queryClient = new QueryClient();
      const streamClient = new MockWsStreamClient();
      hostState.id = mockLocalHostEntry.hostId;
      streamState.client = streamClient;
      streamState.cloudFeedSupport = "supported";
      streamState.notificationsRoomSupport = "unsupported";

      render(
        <QueryClientProvider client={queryClient}>
          <NotificationsSessionProvider>
            <div />
          </NotificationsSessionProvider>
        </QueryClientProvider>,
      );

      act(() => {
        resetAuth("signed-in", "alice@example.com", "alice@example.com");
      });

      await waitFor(() => {
        expect([...streamClient.subscribedMethods].sort()).toEqual([
          "agent.activity.subscribe",
          "host.notifications.cloudFeed.subscribe",
          "host.notifications.feed.subscribe",
        ]);
      });
      expect(streamClient.subscribedMethods).not.toContain(
        "notifications.subscribe",
      );
    });

    it("disposes an already-open notifications.subscribe lane when support settles to unsupported", async () => {
      const queryClient = new QueryClient();
      const streamClient = new MockWsStreamClient();
      hostState.id = mockLocalHostEntry.hostId;
      streamState.client = streamClient;
      streamState.cloudFeedSupport = "supported";
      streamState.notificationsRoomSupport = "unknown";

      const view = render(
        <QueryClientProvider client={queryClient}>
          <NotificationsSessionProvider>
            <div />
          </NotificationsSessionProvider>
        </QueryClientProvider>,
      );

      act(() => {
        resetAuth("signed-in", "alice@example.com", "alice@example.com");
      });

      await waitFor(() => {
        expect(streamClient.subscribedMethods).toContain(
          "notifications.subscribe",
        );
      });
      const legacySession = streamClient.sessionFor("notifications.subscribe");
      expect(legacySession.closeCount).toBe(0);

      act(() => {
        streamState.notificationsRoomSupport = "unsupported";
        view.rerender(
          <QueryClientProvider client={queryClient}>
            <NotificationsSessionProvider>
              <div />
            </NotificationsSessionProvider>
          </QueryClientProvider>,
        );
      });

      await waitFor(() => {
        expect(legacySession.closeCount).toBe(1);
      });
    });

    it("reopens notifications.subscribe if host support returns while sibling lanes stay open", async () => {
      const queryClient = new QueryClient();
      const streamClient = new MockWsStreamClient();
      hostState.id = mockLocalHostEntry.hostId;
      streamState.client = streamClient;
      streamState.cloudFeedSupport = "supported";
      streamState.notificationsRoomSupport = "unknown";

      const view = render(
        <QueryClientProvider client={queryClient}>
          <NotificationsSessionProvider>
            <div />
          </NotificationsSessionProvider>
        </QueryClientProvider>,
      );

      act(() => {
        resetAuth("signed-in", "alice@example.com", "alice@example.com");
      });

      await waitFor(() => {
        expect(streamClient.subscribedMethods).toContain(
          "notifications.subscribe",
        );
      });
      const firstLegacySession = streamClient.sessionFor(
        "notifications.subscribe",
      );
      const hostFeedSession = streamClient.sessionFor(
        "host.notifications.feed.subscribe",
      );
      const cloudFeedSession = streamClient.sessionFor(
        "host.notifications.cloudFeed.subscribe",
      );

      act(() => {
        streamState.notificationsRoomSupport = "unsupported";
        view.rerender(
          <QueryClientProvider client={queryClient}>
            <NotificationsSessionProvider>
              <div />
            </NotificationsSessionProvider>
          </QueryClientProvider>,
        );
      });

      await waitFor(() => {
        expect(firstLegacySession.closeCount).toBe(1);
      });
      expect(hostFeedSession.closeCount).toBe(0);
      expect(cloudFeedSession.closeCount).toBe(0);

      act(() => {
        streamState.notificationsRoomSupport = "supported";
        view.rerender(
          <QueryClientProvider client={queryClient}>
            <NotificationsSessionProvider>
              <div />
            </NotificationsSessionProvider>
          </QueryClientProvider>,
        );
      });

      await waitFor(() => {
        expect(
          streamClient.subscribedMethods.filter(
            (method) => method === "notifications.subscribe",
          ),
        ).toHaveLength(2);
      });
      expect(hostFeedSession.closeCount).toBe(0);
      expect(cloudFeedSession.closeCount).toBe(0);
    });
  });
});

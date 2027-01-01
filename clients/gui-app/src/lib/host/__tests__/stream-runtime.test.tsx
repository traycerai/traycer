import {
  keylessDirectoryPq,
  keylessSessionPq,
} from "@traycer-clients/shared/test-fixtures/remote-host-identity";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { cleanup, renderHook, act } from "@testing-library/react";
import { resetRemoteResumeSweepForTest } from "@/lib/host/stream-wake-reconnect";
import { StrictMode, useEffect, useLayoutEffect, type ReactNode } from "react";
import {
  QueryObserver,
  type QueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import {
  HOST_AVAILABILITY_SWEEP_WINDOW_MS,
  HostClient,
  type IHostQueryInvalidator,
} from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  installHostConnectionRegistrySource,
  resetHostConnectionRegistryForTest,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { WsStreamClient } from "@traycer-clients/shared/host-transport/ws-stream-client";
import {
  isRemoteHostDirectoryEntry,
  type RemoteHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  RemoteHostMessenger,
  RemoteStreamClient,
  type IRemoteSession,
} from "@traycer-clients/shared/host-transport/remote/index";
import {
  acquireRemoteSession,
  remoteSessionRefCountForTest,
  type RemoteSessionIdentity,
} from "@traycer-clients/shared/host-transport/remote/active-remote-sessions";
import { FakeStreamSession } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import {
  RELAY_WAKE_PROBE_TIMEOUT_MS,
  REMOTE_SESSION_LINGER_MS,
} from "@traycer-clients/shared/host-transport/remote/config";
import { processReleasedHosts } from "@traycer-clients/shared/host-transport/released-sign-on";
import {
  STREAM_CAPABILITY_MUX_V1,
  STREAM_CAPABILITY_READS_AGAIN_AFTER_SLEEP,
} from "@traycer/protocol/framework/stream-ws-protocol";
import {
  ChunkReassembler,
  encodeMuxMessageBody,
} from "@traycer/protocol/host-transport/chunking";
import {
  decodeMuxFrame,
  encodeMuxFrame,
  MuxFrameType,
  QosClass,
  SESSION_CONTROL_STREAM_ID,
} from "@traycer/protocol/host-transport/mux";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type { SchemaVersion } from "@traycer/protocol/framework/index";
import type { HostTokenSource } from "@traycer-clients/shared/auth/host-token-source";
import type { StreamMethodSupport } from "@traycer-clients/shared/host-transport/ws-stream-client";
import {
  FakeNativeWebSocket,
  openAckFrame,
  sentFramesOfKind,
  settle,
} from "@traycer-clients/shared/test-fixtures/dial-gate-harness";

const bindingRef = vi.hoisted(() => ({
  value: null as {
    readonly hostClient: HostClient<HostRpcRegistry>;
  } | null,
}));

// Stable hoisted stubs: both feed the value-memo / effect deps, so a fresh
// reference each render would churn the stream client.
const authServiceRef = vi.hoisted(() => ({
  value: { revalidateCurrentContext: () => Promise.resolve(null) },
}));

const runnerHostRef = vi.hoisted(() => {
  const handlers = new Set<
    (event: { backgroundedForMs: number | null }) => void
  >();
  return {
    handlers,
    host: {
      // The provider reads it. Each case starts on a fresh inert source; the
      // case that dials a socket replaces it with a held one.
      hostTokens: null as HostTokenSource | null,
      onSystemResumed: (
        handler: (event: { backgroundedForMs: number | null }) => void,
      ) => {
        handlers.add(handler);
        return { dispose: () => handlers.delete(handler) };
      },
      onNetworkPathChanged: () => ({ dispose: () => undefined }),
    },
  };
});

const streamFactorySpy = vi.hoisted(() => ({
  // Typed so the recorded build target reads back as concrete values, not
  // `any` - the assertions that compare them against the published name and
  // against the identity handed to the pacer depend on it. The public key is
  // recorded alongside the host id because a same-host ROTATION is the only
  // build-target move this provider can still observe under a host-pinned
  // requester (see `remoteAwareOwnerIdentity`), so the host id alone can no
  // longer discriminate which row a client was built from.
  build: vi.fn<(hostId: string, publicKey: string | null) => void>(),
}));

vi.mock("@/lib/host/runtime", () => ({
  useHostBinding: () => bindingRef.value,
  useAuthService: () => authServiceRef.value,
  // The app holds no in-memory directory here: a client reads the row it was
  // built from.
  getHostBindingSnapshot: () => null,
}));

vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => runnerHostRef.host,
}));

// `createRemoteHostTransport` is the network boundary a remote-kind target
// crosses (Noise-NK handshake + relay socket) - out of scope for a React
// stream-lifecycle test. Every other named export of this barrel (notably
// `RemoteHostMessenger` / `RemoteStreamClient`) stays REAL, and the mock
// implementation below drives the REAL `acquireRemoteSession` cache, so the
// test exercises the actual production ref-counting/rotation behavior, not a
// hand-rolled substitute (mirrors `use-host-client-for-strict-mode.test.tsx`).
const mocks = vi.hoisted(() => ({
  createRemoteHostTransport: vi.fn(),
}));

vi.mock(
  "@traycer-clients/shared/host-transport/remote/index",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-transport/remote/index")
      >();
    return {
      ...actual,
      createRemoteHostTransport: mocks.createRemoteHostTransport,
    };
  },
);

// A getter, so every case that does not raise the floor keeps the real "0.0.0".
const minimumHostVersion = vi.hoisted(() => ({ value: "0.0.0" }));

vi.mock(
  "@traycer-clients/shared/host-client/minimum-host-version",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-client/minimum-host-version")
      >();
    return {
      ...actual,
      get MINIMUM_HOST_VERSION(): string {
        return minimumHostVersion.value;
      },
    };
  },
);

vi.mock("@/hooks/host/use-host-stream-client-for", async (importActual) => {
  const actual =
    await importActual<
      typeof import("@/hooks/host/use-host-stream-client-for")
    >();
  return {
    ...actual,
    buildHostStreamClient: (
      params: Parameters<typeof actual.buildHostStreamClient>[0],
    ) => {
      streamFactorySpy.build(
        params.target.hostId,
        isRemoteHostDirectoryEntry(params.target)
          ? params.target.publicKey
          : null,
      );
      return actual.buildHostStreamClient(params);
    },
  };
});

// Records the transport identity the provider hands the shared backoff, while
// the REAL pacing runs underneath - the streak semantics themselves (what a
// changed identity does to a running streak) are owned by
// the reconnect engine's own suite. What is only observable here is the input:
// which endpoint the provider claims it just built for.
const backoffSpy = vi.hoisted(() => ({
  markBuilt: vi.fn<(transportIdentity: string | null) => void>(),
}));

vi.mock(
  "@traycer-clients/shared/host-client/host-connection-reconnect-engine",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-client/host-connection-reconnect-engine")
      >();
    return {
      ...actual,
      // The provider gets its pacer off the PROCESS-scoped engine
      // (`processReconnectEngine().createRebuildPacer()`), not a module-level
      // export - `createRebuildPacer` was never a named export of this module,
      // even before the consolidation. Wrap the engine singleton instead so the
      // spy sees the same calls production makes.
      processReconnectEngine: () => {
        const real = actual.processReconnectEngine();
        return {
          ...real,
          createRebuildPacer: () => {
            const pacer = real.createRebuildPacer();
            return {
              ...pacer,
              markBuilt: (
                nowMs: number,
                transportIdentity: string | null,
              ): void => {
                backoffSpy.markBuilt(transportIdentity);
                pacer.markBuilt(nowMs, transportIdentity);
              },
            };
          },
        };
      },
    };
  },
);

import { HostStreamProvider } from "@/lib/host/stream-runtime";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { createAppQueryClient } from "@/lib/query-client";
import { queryKeys } from "@/lib/query-keys";
import { useHostStreamClientBindingFor } from "@/hooks/host/use-host-stream-client-for";
import { retryHostDoor } from "@/lib/host/host-door-retry";
import {
  adoptHostToken,
  heldHostTokenSource,
  inertHostTokenSource,
} from "../../../../__tests__/create-fake-runner-host";

beforeEach(() => {
  runnerHostRef.host.hostTokens = inertHostTokenSource();
  // Preserve this suite's local legacy wake and lifecycle controls. Mux
  // carrier behavior is asserted at the transport consumer seam.
  localStorage.setItem("traycer:disable-local-stream-mux", "");
});
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import {
  readStreamClientViewer,
  useStreamHostId,
  useWsStreamClient,
  useStreamRuntimeBinding,
} from "@/lib/host/stream-runtime-context";
import {
  HostReadinessControllerContext,
  type DefaultHostReadinessPresentation,
  type HostReadinessController,
} from "@/components/layout/host-readiness-controller-context";

/**
 * HOW THIS SUITE POINTS THE PROVIDER AT A HOST, and why it never calls
 * `HostClient.bind()`.
 *
 * P4.2 deletes `bind()` and the active slot. Every case below therefore drives
 * the provider the way production will after that deletion: the window holds a
 * requester pinned to the EFFECTIVE host id (`createRequesterForHostId`), which
 * re-reads its directory row on every property access, and the thing that tells
 * a React consumer to look again is the connection registry's row-changed
 * signal - not a slot event.
 *
 * That gives the two spellings this file uses, and they are not
 * interchangeable:
 *
 *  - **A row move** (endpoint change, public-key rotation, the row landing or
 *    leaving) is a fact about ONE host: mutate the directory and emit. The
 *    pinned requester is untouched; the registry's coarse arm wakes the
 *    provider's three reactive projections and they re-read.
 *  - **A host SWAP** is not a row move at all post-slot - it is the effective
 *    host id changing, which re-points the window at a DIFFERENT requester.
 *    Spelled here as a new `bindingRef` value plus a `rerender()`, because
 *    `useHostBinding` is the reactive read that delivers it in production.
 *
 * Conflating the two is how a post-slot suite goes quietly vacuous: a "swap"
 * written as a row mutation under a pinned requester cannot change the host id
 * the provider resolves, so it would assert nothing.
 */

/** The window's directory. Rows move; the requester pinned to an id does not. */
class TestHostDirectory {
  private rows: readonly HostDirectoryEntry[] = [];
  private readonly listeners = new Set<() => void>();

  findById(hostId: string): HostDirectoryEntry | null {
    const found = this.rows.find((row) => row.hostId === hostId);
    // A FRESH object per read, like production: the local row is rebuilt per
    // snapshot and crosses the IPC bridge as a new object. A registry that
    // compared by reference would report a change on every emit.
    return found === undefined ? null : { ...found };
  }

  onChange(listener: () => void): { dispose: () => void } {
    this.listeners.add(listener);
    return { dispose: () => this.listeners.delete(listener) };
  }

  /** Moves the directory and announces it - the ordinary path. */
  publish(rows: readonly HostDirectoryEntry[]): void {
    this.rows = rows;
    for (const listener of [...this.listeners]) listener();
  }

  /**
   * Moves the directory WITHOUT announcing it, for the commit-to-effect window:
   * the live row has already changed and nothing has been told yet, which is
   * exactly the gap between a render's snapshot and the passive effect's live
   * read. Never use this to model an ordinary directory update.
   */
  publishUnannounced(rows: readonly HostDirectoryEntry[]): void {
    this.rows = rows;
  }
}

function buildClient(
  directory: TestHostDirectory,
): HostClient<HostRpcRegistry> {
  return buildClientSweeping(directory, { invalidateHostScope: () => {} });
}

function buildClientSweeping(
  directory: TestHostDirectory,
  invalidator: IHostQueryInvalidator,
): HostClient<HostRpcRegistry> {
  const client = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "req-1",
      handlers: {},
    }),
    findHostById: (hostId) => directory.findById(hostId),
  });
  client.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "tok-1",
    }),
  );
  return client;
}

function installDirectory(directory: TestHostDirectory): void {
  installHostConnectionRegistrySource({
    directory: {
      findById: (hostId) => directory.findById(hostId),
      onDirectoryChanged: (listener) => directory.onChange(listener),
    },
    leases: null,
  });
}

/**
 * Points the window at `hostId` - the post-slot replacement for `bind(entry)`.
 * `null` is ∅ ("no host is effective"), the replacement for `bind(null)`.
 *
 * Creates a NEW requester each call on purpose: re-pointing the window is a
 * change of binding, and the provider's build effect depends on the binding
 * identity. Callers that are not swapping hosts must call this exactly once.
 */
function pointWindowAt(
  client: HostClient<HostRpcRegistry>,
  hostId: string | null,
): void {
  bindingRef.value = { hostClient: client.createRequesterForHostId(hostId) };
  // The POINTER moves too, and both halves are load-bearing. The binding is
  // what production's `useHostBinding()` delivers; the store is what the
  // provider resolves its own requester from (`createRequesterForHostId(
  // effectiveHostId)`), because in production `binding.hostClient` is the
  // SPINE and names no host of its own. Seeding only the binding would leave
  // the provider resolving ∅ and every case asserting against no host at all.
  useSelectionAuthorityStore.getState().applyKernelSnapshot({
    attached: true,
    targetHostId: hostId,
    effectiveHostId: hostId,
    servingPeer: hostId === null ? null : { kind: "computer", hostId },
    noPeerPresentation: null,
    leases: [],
    selectionRevision: 1,
  });
}

/** The common arrangement: one local host, resolvable, window pointed at it. */
function mountLocalHost(): {
  readonly directory: TestHostDirectory;
  readonly client: HostClient<HostRpcRegistry>;
} {
  const directory = new TestHostDirectory();
  directory.publishUnannounced([mockLocalHostEntry]);
  const client = buildClient(directory);
  installDirectory(directory);
  pointWindowAt(client, mockLocalHostEntry.hostId);
  return { directory, client };
}

const OTHER_HOST_ID = "host-other";
const OTHER_HOST: HostDirectoryEntry = {
  ...mockLocalHostEntry,
  hostId: OTHER_HOST_ID,
  websocketUrl: "ws://127.0.0.1:4918/rpc",
};

function wrapper(props: { readonly children: ReactNode }): ReactNode {
  return <HostStreamProvider>{props.children}</HostStreamProvider>;
}

const RELAY_URL = "wss://relay.test/attach";

function remoteTarget(publicKey: string): RemoteHostDirectoryEntry {
  return {
    ...keylessDirectoryPq,
    hostId: "remote-host-a",
    label: "remote-host-a",
    kind: "remote",
    // Every remote host shares one fixed relay attach URL - a rotation is a
    // same-URL event by construction, so this stays identical across A/B.
    websocketUrl: RELAY_URL,
    version: "1.0.0",
    transportDialability: "dialable",
    publicKey,
    owner: null,
    relayFuseGrace: false,
    sandbox: null,
    remoteStatus: {
      connectivity: "connectable",
      viewerReachability: "ok",
      clientCloud: "ok",
      updateState: "current",
      appVersion: null,
      lastSeenAt: null,
    },
  };
}

interface FakeRemoteSession extends IRemoteSession<
  HostRpcRegistry,
  HostStreamRpcRegistry
> {
  readonly closeCalls: number;
  setMethodSupport(
    support: StreamMethodSupport,
    schemaVersion: SchemaVersion | null,
  ): void;
}

// A plain `closeCalls` counter - not a `vi.fn()` reference - so assertions
// read `session.closeCalls` instead of the bare method (`@typescript-eslint/
// unbound-method` flags referencing an interface method, since `close(): void`
// is method-shorthand syntax). Mirrors `active-remote-sessions.test.ts`'s
// `fakeSession()`.
function fakeRemoteSession(): FakeRemoteSession {
  let closeCalls = 0;
  let methodSupport: StreamMethodSupport = "unknown";
  let methodSchemaVersion: SchemaVersion | null = null;
  const methodSupportListeners = new Set<() => void>();
  const session: FakeRemoteSession = {
    get closeCalls() {
      return closeCalls;
    },
    start: vi.fn(),
    isClosed: () => closeCalls > 0,
    isReady: () => true,
    noiseSuite: () => 1,
    // Structural member: this fake models readiness, never silence.
    isSilentFor: () => false,
    sendUnary: vi.fn(() => Promise.resolve({}) as never),
    subscribe: vi.fn(() => {
      throw new Error("not exercised by this test");
    }),
    subscribeAtVersion: vi.fn(() => {
      throw new Error("not exercised by this test");
    }),
    subscribeWithParamsProvider: vi.fn(() => {
      throw new Error("not exercised by this test");
    }),
    subscribeWithParamsProviderAtVersion: vi.fn(() => {
      throw new Error("not exercised by this test");
    }),
    notifyBearerRotated: vi.fn(),
    notifyCloudVerdictChanged: vi.fn(),
    wake: vi.fn(),
    forceReconnect: vi.fn(),
    redialIfWaiting: vi.fn(),
    onClosed: () => () => undefined,
    subscribeAvailabilityRecovered: () => () => undefined,
    subscribeReadinessLost: () => () => undefined,
    isHostAttached: () => true,
    subscribeHostAttached: () => () => undefined,
    getMethodSupport: () => methodSupport,
    getMethodSchemaVersion: () => methodSchemaVersion,
    subscribeMethodSupport: (listener) => {
      methodSupportListeners.add(listener);
      return () => {
        methodSupportListeners.delete(listener);
      };
    },
    // These provider tests never exercise fatal verdicts.
    terminalFatal: () => null,
    setMethodSupport: (support, schemaVersion) => {
      methodSupport = support;
      methodSchemaVersion = schemaVersion;
      for (const listener of methodSupportListeners) listener();
    },
    close: () => {
      closeCalls += 1;
    },
  };
  return session;
}

/** Matches `createRequestContextFixture`'s default identity. */
const FIXTURE_USER_ID = "user-fixture-1";
const FIXTURE_AUTH_EPOCH = "lease-fixture-1";

function remoteIdentity(publicKey: string): RemoteSessionIdentity {
  return {
    context: null,
    ...keylessSessionPq,
    hostId: "remote-host-a",
    userId: FIXTURE_USER_ID,
    hostPublicKey: publicKey,
    relayAttachUrl: RELAY_URL,
    // The stream runtime always supplies the app revalidator.
    authRecovery: "revalidate",
    // One signed-in context for the whole fixture, so sharing is decided by
    // the fields under test rather than by an auth-context transition.
    authEpoch: FIXTURE_AUTH_EPOCH,
    openAuth: "session-grant-or-sign-in",
    localGeneration: "",
  };
}

/**
 * Drives the REAL `acquireRemoteSession` cache from the mocked transport
 * boundary, handing out one fake session per public key.
 */
function installRemoteTransport(sessionsByKey: {
  readonly [publicKey: string]: FakeRemoteSession;
}): void {
  mocks.createRemoteHostTransport.mockImplementation(
    (options: {
      readonly hostId: string;
      readonly userId: string;
      readonly relayAttachUrl: string;
      readonly hostPublicKey: string;
    }) => {
      const session = acquireRemoteSession(
        {
          context: null,
          ...keylessSessionPq,
          hostId: options.hostId,
          userId: options.userId,
          hostPublicKey: options.hostPublicKey,
          relayAttachUrl: options.relayAttachUrl,
          authRecovery: "revalidate",
          authEpoch: FIXTURE_AUTH_EPOCH,
          openAuth: "session-grant-or-sign-in",
          localGeneration: "",
        },
        { proactiveWakeEligible: true },
        () => sessionsByKey[options.hostPublicKey] ?? fakeRemoteSession(),
      );
      return {
        session,
        messenger: new RemoteHostMessenger(session),
        streamClient: new RemoteStreamClient(session),
      };
    },
  );
}

/**
 * A fake session that announces its close, as the real one does, and is still
 * dialing: not ready, with no negotiated suite.
 */
function closingRemoteSession(): FakeRemoteSession {
  const closed = new Set<() => void>();
  const session = fakeRemoteSession();
  return {
    ...session,
    isReady: () => false,
    noiseSuite: () => null,
    get closeCalls() {
      return session.closeCalls;
    },
    onClosed: (listener) => {
      closed.add(listener);
      return () => closed.delete(listener);
    },
    close: () => {
      session.close();
      for (const listener of [...closed]) listener();
    },
  };
}

/**
 * Drives the real cache from the mocked transport boundary, handing out the
 * given sessions in the order the cache asks for one.
 */
function installRemoteTransportSequence(
  sessions: readonly FakeRemoteSession[],
): void {
  let next = 0;
  mocks.createRemoteHostTransport.mockImplementation(
    (options: {
      readonly hostId: string;
      readonly userId: string;
      readonly relayAttachUrl: string;
      readonly hostPublicKey: string;
    }) => {
      const session = acquireRemoteSession(
        {
          context: null,
          ...keylessSessionPq,
          hostId: options.hostId,
          userId: options.userId,
          hostPublicKey: options.hostPublicKey,
          relayAttachUrl: options.relayAttachUrl,
          authRecovery: "revalidate",
          authEpoch: FIXTURE_AUTH_EPOCH,
          openAuth: "session-grant-or-sign-in",
          localGeneration: "",
        },
        { proactiveWakeEligible: true },
        () => sessions[next++] ?? fakeRemoteSession(),
      );
      return {
        session,
        messenger: new RemoteHostMessenger(session),
        streamClient: new RemoteStreamClient(session),
      };
    },
  );
}

const DEFAULT_PRESENTATION: DefaultHostReadinessPresentation = {
  targetKind: "remote",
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

/** Answers every ping on a shared local connection and counts its streams. */
function answerPings(socket: FakeNativeWebSocket): {
  readonly subscriptions: () => number;
} {
  const reader = new ChunkReassembler(undefined);
  let pongs = 0;
  let subscriptions = 0;
  socket.onBinarySend = (bytes) => {
    const message = reader.accept(decodeMuxFrame(bytes));
    if (message?.type === MuxFrameType.SUBSCRIBE) subscriptions += 1;
    if (message?.type !== MuxFrameType.LOCAL_PING) return;
    const pong = encodeMuxFrame({
      type: MuxFrameType.LOCAL_PONG,
      streamId: SESSION_CONTROL_STREAM_ID,
      seq: pongs,
      qos: QosClass.INTERACTIVE,
      chunked: false,
      chunkFirst: false,
      chunkLast: false,
      compressed: false,
      json: null,
      binary: encodeMuxMessageBody(null, null),
    });
    pongs += 1;
    queueMicrotask(() => socket.fireMessage(pong));
  };
  return { subscriptions: () => subscriptions };
}

/**
 * A read on screen that nothing but a sweep asks again: it never goes stale
 * and never retries.
 */
function mountRead(
  queryClient: QueryClient,
  runningDir: string,
  answer: () => Promise<unknown>,
): { readonly queryKey: QueryKey; readonly asked: () => number } {
  const queryKey = queryKeys.hostMethod<HostRpcRegistry, "git.getCapabilities">(
    mockLocalHostEntry.hostId,
    "git.getCapabilities",
    {
      hostId: mockLocalHostEntry.hostId,
      runningDir,
      ignoreWhitespace: false,
    },
  );
  let asked = 0;
  const countedAnswer = (): Promise<unknown> => {
    asked += 1;
    return answer();
  };
  const observer = new QueryObserver(queryClient, {
    queryKey,
    staleTime: Infinity,
    retry: false,
    queryFn: countedAnswer,
  });
  onTestFinished(observer.subscribe(() => undefined));
  return { queryKey, asked: () => asked };
}

function streamController(ready: boolean): HostReadinessController {
  return {
    readinessFor: () =>
      ready ? { kind: "ready" } : { kind: "unavailable-host" },
    defaultHostPresentation: DEFAULT_PRESENTATION,
    hasBeenDefaultHostReady: false,
    startPageAwaitingHost: false,
  };
}

describe("HostStreamProvider", () => {
  afterEach(() => {
    cleanup();
    bindingRef.value = null;
    useSelectionAuthorityStore.getState().reset();
    runnerHostRef.handlers.clear();
    // Cleared together with the handler set: the sweep is a module-level
    // singleton, so leaving it believed-installed would hand every later test
    // one fewer registration than production has.
    resetRemoteResumeSweepForTest();
    mocks.createRemoteHostTransport.mockReset();
    streamFactorySpy.build.mockReset();
    backoffSpy.markBuilt.mockReset();
    resetHostConnectionRegistryForTest();
    vi.restoreAllMocks();
    // Tests that drive the session cache's keep-warm linger enable fake
    // timers; restore unconditionally so a mid-test failure cannot leak them.
    vi.useRealTimers();
  });

  it("tells its client when the host-only token for its own person and computer changes", async () => {
    mountLocalHost();
    const hostTokens = runnerHostRef.host.hostTokens;
    if (hostTokens === null) throw new Error("the case has no token source");
    const notified = vi.spyOn(WsStreamClient.prototype, "notifyBearerRotated");
    const { result } = renderHook(() => useWsStreamClient(), { wrapper });
    const served = result.current;
    expect(served).toBeInstanceOf(WsStreamClient);
    expect(notified).not.toHaveBeenCalled();

    await adoptHostToken(
      hostTokens,
      FIXTURE_USER_ID,
      mockLocalHostEntry.hostId,
    );

    expect(notified).toHaveBeenCalledTimes(1);
    expect(notified.mock.contexts[0]).toBe(served);
  });

  it("force-reconnects all stream sessions on a shell system-resume signal", () => {
    const reconnectSpy = vi.spyOn(WsStreamClient.prototype, "reconnectAll");
    mountLocalHost();

    const { result } = renderHook(() => useWsStreamClient(), { wrapper });
    expect(result.current).toBeInstanceOf(WsStreamClient);
    // TWO registrants, and they answer different questions. One is this
    // client's own wake subscription, which re-dials the client that owns it.
    // The other is the process-wide remote-session resume sweep, installed
    // once on the first subscription, which reaches every held remote session
    // - including ones no stream client speaks for. Neither subsumes the
    // other, so this is 2, not 1.
    expect(runnerHostRef.handlers.size).toBe(2);

    act(() => {
      for (const handler of runnerHostRef.handlers) {
        handler({ backgroundedForMs: null });
      }
    });

    // A wake PROBES rather than force-dropping: the socket that survived a
    // lid-open on the same network is kept, so waking does not re-run every
    // stream's open against a machine whose Wi-Fi is still re-associating.
    expect(reconnectSpy).toHaveBeenCalledWith("wake-resume", {
      probeFirst: true,
      wakeProbe: null,
    });
  });

  it("keeps the SAME client across a same-host endpoint change and nudges an immediate re-dial", () => {
    const reconnectSpy = vi.spyOn(WsStreamClient.prototype, "reconnectAll");
    const closeSpy = vi.spyOn(WsStreamClient.prototype, "close");
    const { directory } = mountLocalHost();

    const { result } = renderHook(() => useWsStreamClient(), { wrapper });
    const first = result.current;
    expect(first).toBeInstanceOf(WsStreamClient);

    // A host restart keeps the same hostId but moves to a new websocketUrl. The
    // client is keyed on host IDENTITY, so the same instance survives - it is
    // neither rebuilt nor closed - and the live `endpoint()` re-dials the new
    // address. The endpoint move nudges an immediate re-dial instead of waiting
    // out the reconnect backoff.
    act(() => {
      directory.publish([
        {
          ...mockLocalHostEntry,
          websocketUrl: "ws://127.0.0.1:4918/rpc",
          transportDialability: "dialable",
        },
      ]);
    });

    expect(result.current).toBe(first);
    expect(closeSpy).not.toHaveBeenCalled();
    // The inverse of the wake case: this socket points at an address that no
    // longer serves the host, so it is dropped whether or not it still
    // answers. Probing here would keep a socket to nowhere alive.
    expect(reconnectSpy).toHaveBeenCalledWith("host-endpoint-change", {
      probeFirst: false,
      wakeProbe: null,
    });
  });

  it("rebuilds and closes the client only on a host identity change", () => {
    const closeSpy = vi.spyOn(WsStreamClient.prototype, "close");
    const { directory, client } = mountLocalHost();
    directory.publishUnannounced([mockLocalHostEntry, OTHER_HOST]);

    const { result, rerender } = renderHook(() => useWsStreamClient(), {
      wrapper,
    });
    const first = result.current;
    expect(first).toBeInstanceOf(WsStreamClient);

    // A DIFFERENT hostId is a genuine identity change (host swap): the old
    // client is replaced and closed, a fresh one built for the new host.
    // Post-slot that is the window re-pointing at another host's requester,
    // not a row moving under the one it holds.
    pointWindowAt(client, OTHER_HOST_ID);
    rerender();

    expect(result.current).toBeInstanceOf(WsStreamClient);
    expect(result.current).not.toBe(first);
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(closeSpy.mock.contexts[0]).toBe(first);
  });

  it("keeps a retained client open across a host swap until the hold is released", () => {
    const closeSpy = vi.spyOn(WsStreamClient.prototype, "close");
    const { directory, client } = mountLocalHost();
    directory.publishUnannounced([mockLocalHostEntry, OTHER_HOST]);

    const { result, rerender } = renderHook(() => useStreamRuntimeBinding(), {
      wrapper,
    });
    const first = result.current;
    expect(first?.wsStreamClient).toBeInstanceOf(WsStreamClient);
    // A run on the window's own host takes a hold, as the controllers do.
    const release = first?.retain?.() ?? null;
    expect(release).not.toBeNull();

    pointWindowAt(client, OTHER_HOST_ID);
    rerender();

    // The successor is served, but the held client is NOT closed with the
    // swap: the run subscribed on it is still listening.
    expect(result.current?.wsStreamClient).not.toBe(first?.wsStreamClient);
    expect(closeSpy).not.toHaveBeenCalled();

    release?.();
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(closeSpy.mock.contexts[0]).toBe(first?.wsStreamClient);
    // Idempotent: a second release does not close anything else.
    release?.();
    expect(closeSpy).toHaveBeenCalledTimes(1);
  });

  it("keeps a leased app-wide stream dialing its own host's address after the effective host changes, and resumes its subscription there", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("WebSocket", FakeNativeWebSocket);
    FakeNativeWebSocket.instances.length = 0;
    // Registered with the runner, so a wait that never ends still releases
    // what this case opened before the next test runs.
    let release: (() => void) | null = null;
    onTestFinished(() => {
      release?.();
      vi.unstubAllGlobals();
    });
    const { directory, client } = mountLocalHost();
    directory.publishUnannounced([mockLocalHostEntry, OTHER_HOST]);
    runnerHostRef.host.hostTokens = await heldHostTokenSource(
      FIXTURE_USER_ID,
      mockLocalHostEntry.hostId,
    );

    const { result, rerender } = renderHook(() => useStreamRuntimeBinding(), {
      wrapper,
    });
    const leased = result.current?.wsStreamClient;
    expect(leased).toBeInstanceOf(WsStreamClient);
    // A run takes its lease as session-import-run-controller does, then
    // subscribes on the client it was handed.
    release = result.current?.retain?.() ?? null;
    expect(release).not.toBeNull();
    leased?.subscribe("epic.subscribe", { epicId: "epic-1" });

    await settle();
    const first = FakeNativeWebSocket.instances[0];
    const ownUrl = mockLocalHostEntry.websocketUrl;
    if (ownUrl === null) throw new Error("the local row has no address");
    const ownAddress = new URL(ownUrl).host;
    expect(new URL(first.url).host).toBe(ownAddress);
    first.fireOpen();
    await vi.waitFor(() =>
      expect(sentFramesOfKind(first, "open")).toHaveLength(1),
    );
    first.fireMessage(openAckFrame([], null));
    await vi.waitFor(() =>
      expect(sentFramesOfKind(first, "subscribe")).toHaveLength(1),
    );

    // The window moves to another host: the lease keeps the first client
    // alive, and the first host's socket then drops.
    pointWindowAt(client, OTHER_HOST_ID);
    rerender();
    expect(result.current?.wsStreamClient).not.toBe(leased);
    first.fireClose(1006, "abnormal");
    // Backoff is a fake-clock wait: step it until the redial's socket exists,
    // stopping at the first so it is opened before its own dial times out.
    for (
      let waited = 0;
      FakeNativeWebSocket.instances.length < 2 && waited < 30_000;
      waited += 100
    ) {
      await vi.advanceTimersByTimeAsync(100);
    }
    const redial = FakeNativeWebSocket.instances.at(-1);
    if (redial === undefined || redial === first)
      throw new Error("the leased stream did not redial");
    for (const socket of FakeNativeWebSocket.instances) {
      expect(new URL(socket.url).host).toBe(ownAddress);
    }
    redial.fireOpen();
    await vi.waitFor(() =>
      expect(sentFramesOfKind(redial, "open")).toHaveLength(1),
    );
    // The credential presented is the one held for the leased host.
    expect(sentFramesOfKind(redial, "open")[0].token).toBe(
      `host-token-${mockLocalHostEntry.hostId}`,
    );
    redial.fireMessage(openAckFrame([], null));
    await vi.waitFor(() =>
      expect(sentFramesOfKind(redial, "subscribe")).toHaveLength(1),
    );
    release?.();
  });

  it.each(["the keepalive", "the wake signal"] as const)(
    "asks a settled and a failed read again once after two minutes of sleep, seen first by %s, on the connection and streams it kept",
    async (seenFirstBy) => {
      vi.useFakeTimers();
      vi.stubGlobal("WebSocket", FakeNativeWebSocket);
      FakeNativeWebSocket.instances.length = 0;
      localStorage.removeItem("traycer:disable-local-stream-mux");
      onTestFinished(() => {
        vi.unstubAllGlobals();
      });
      const queryClient = createAppQueryClient();
      const directory = new TestHostDirectory();
      directory.publishUnannounced([mockLocalHostEntry]);
      installDirectory(directory);
      pointWindowAt(
        buildClientSweeping(directory, createHostQueryInvalidator(queryClient)),
        mockLocalHostEntry.hostId,
      );
      processReleasedHosts.observeInstance(
        mockLocalHostEntry.hostId,
        `instance that sleeps, seen first by ${seenFirstBy}`,
      );
      runnerHostRef.host.hostTokens = await heldHostTokenSource(
        FIXTURE_USER_ID,
        mockLocalHostEntry.hostId,
      );
      const { result } = renderHook(() => useWsStreamClient(), { wrapper });
      const client = result.current;
      if (client === null) throw new Error("the window has no stream client");

      // The first stream learns that this host shares one connection, on a
      // socket of its own. The second one opens the shared connection.
      const discovery = client.subscribe("epic.status.subscribe", {
        epicId: "epic-1",
      });
      await vi.waitFor(() =>
        expect(FakeNativeWebSocket.instances).toHaveLength(1),
      );
      const own = FakeNativeWebSocket.instances[0];
      own.fireOpen();
      await vi.waitFor(() =>
        expect(sentFramesOfKind(own, "open")).toHaveLength(1),
      );
      own.fireMessage(openAckFrame([STREAM_CAPABILITY_MUX_V1], null));
      await vi.waitFor(() =>
        expect(sentFramesOfKind(own, "subscribe")).toHaveLength(1),
      );
      discovery.close();
      const stream = client.subscribe("epic.status.subscribe", {
        epicId: "epic-2",
      });
      onTestFinished(() => stream.close());
      await vi.waitFor(() =>
        expect(FakeNativeWebSocket.instances).toHaveLength(2),
      );
      const shared = FakeNativeWebSocket.instances[1];
      const host = answerPings(shared);
      shared.fireOpen();
      await vi.waitFor(() =>
        expect(sentFramesOfKind(shared, "open")).toHaveLength(1),
      );
      shared.fireMessage(
        openAckFrame(
          [STREAM_CAPABILITY_MUX_V1, STREAM_CAPABILITY_READS_AGAIN_AFTER_SLEEP],
          null,
        ),
      );
      await vi.waitFor(() => expect(host.subscriptions()).toBe(1));
      // Connecting is a recovery of its own; its sweep window has to close
      // before a second one is counted by itself.
      await vi.advanceTimersByTimeAsync(HOST_AVAILABILITY_SWEEP_WINDOW_MS);
      const settled = mountRead(queryClient, "/settled", () =>
        Promise.resolve({ capabilities: [] }),
      );
      const failed = mountRead(queryClient, "/failed", () =>
        Promise.reject(new Error("the host could not say")),
      );
      await vi.waitFor(() => {
        expect(queryClient.getQueryState(settled.queryKey)?.status).toBe(
          "success",
        );
        expect(queryClient.getQueryState(failed.queryKey)?.status).toBe(
          "error",
        );
      });
      expect([settled.asked(), failed.asked()]).toEqual([1, 1]);

      // The wall clock moves on by two minutes and no timer fires.
      vi.setSystemTime(Date.now() + 120_000);
      if (seenFirstBy === "the wake signal") {
        act(() => {
          for (const handler of runnerHostRef.handlers) {
            handler({ backgroundedForMs: null });
          }
        });
      }
      // Past the keepalive's next turn, the wake probe's deadline and the
      // window that joins sweeps.
      await vi.advanceTimersByTimeAsync(
        RELAY_WAKE_PROBE_TIMEOUT_MS + HOST_AVAILABILITY_SWEEP_WINDOW_MS,
      );

      expect([settled.asked(), failed.asked()]).toEqual([2, 2]);
      expect(FakeNativeWebSocket.instances).toHaveLength(2);
      expect(shared.closed).toBeNull();
      expect(host.subscriptions()).toBe(1);
    },
  );

  // Steady state only: `act()` flushes render and effects together, so this
  // cannot observe the commit-to-effect window (the test below does that).
  // Read TOGETHER on purpose - the interesting failure is not "the name is
  // wrong" but "the name and the client disagree".
  it("serves a client and a host name that agree once a swap settles", () => {
    const { directory, client } = mountLocalHost();
    directory.publishUnannounced([mockLocalHostEntry, OTHER_HOST]);

    const { result, rerender } = renderHook(
      () => ({
        client: useWsStreamClient(),
        hostId: useStreamHostId(),
      }),
      { wrapper },
    );
    const first = result.current.client;
    expect(first).toBeInstanceOf(WsStreamClient);
    expect(result.current.hostId).toBe(mockLocalHostEntry.hostId);

    pointWindowAt(client, OTHER_HOST_ID);
    rerender();

    expect(result.current.client).not.toBe(first);
    expect(result.current.hostId).toBe(OTHER_HOST_ID);
  });

  // WHERE THE OLD "publishes the host its client was built for, not the
  // render's" CASE WENT.
  //
  // That case drove a `bind()` to a DIFFERENT hostId from a child's layout
  // effect, so the render's `readiness.hostId` and the effect's live
  // `getActiveHost()` named two machines, and publishing the render-time name
  // would have shipped `{ client for B, hostId: A }`.
  //
  // Post-slot that divergence is structurally unreachable, and the reason is
  // worth stating rather than leaving the case to rot green. The window holds a
  // requester PINNED to one host id: `getActiveHostId()` answers either that id
  // or `null` (row unresolved), and `getActiveHost()` answers either that host's
  // row or `null`. Both are read from the same requester in the same render, so
  // they move together - and the `null` arm cannot reach the publish at all,
  // because `identityKey === null` returns from the build effect before `target`
  // is ever read. The published pair therefore cannot disagree on the host id no
  // matter what lands between commit and effect.
  //
  // The DISCIPLINE that case protected - read `target` inside the effect, never
  // the render's value - is still reachable on the identity dimension (a remote
  // row's public key is part of the owner identity and is not part of the host
  // id), and that is what the case below now measures. Deleted with reason
  // rather than kept green: a case that can no longer fail is not coverage.
  //
  // The `hostId: target.hostId` publish itself is deliberately LEFT IN PLACE in
  // `stream-runtime.tsx`. It is correct, it is free, and the redesign re-points this
  // provider next - a guard removed because today's binding shape cannot
  // exercise it is a guard missing when the shape changes again.

  // The commit-to-effect window, on the dimension that still moves under a
  // host-pinned requester. A child's LAYOUT effect rotates the row after the
  // render that fixed `identityKey` but before the passive effect that builds
  // the client - and it rotates it WITHOUT announcing, because "the live row
  // already moved and nobody has been told" is precisely the gap.
  //
  // The backoff decides whether a streak CARRIES by comparing the identity it is
  // handed against the previous build's, so a render-time value here names the
  // PREVIOUS key for a client dialed with the new one: the two look equal, the
  // streak survives the rotation, and a terminal-class close on the new session
  // gets paced by the old key's failures instead of rebuilding at once.
  it("keys the rebuild streak on the identity its client was built for", () => {
    const directory = new TestHostDirectory();
    directory.publishUnannounced([remoteTarget("pubkey-a")]);
    installRemoteTransport({
      "pubkey-a": fakeRemoteSession(),
      "pubkey-b": fakeRemoteSession(),
    });
    const client = buildClient(directory);
    installDirectory(directory);
    pointWindowAt(client, "remote-host-a");

    function RotateDuringCommit(props: { readonly children: ReactNode }) {
      useLayoutEffect(() => {
        directory.publishUnannounced([remoteTarget("pubkey-b")]);
      }, []);
      return props.children;
    }

    renderHook(() => useStreamHostId(), {
      wrapper: (props: { readonly children: ReactNode }) => (
        <HostStreamProvider>
          <RotateDuringCommit>{props.children}</RotateDuringCommit>
        </HostStreamProvider>
      ),
    });

    // Read together: the point is not that the identity mentions some key, but
    // that it names the SAME row the client was actually built from.
    const firstBuiltForKey = streamFactorySpy.build.mock.calls[0]?.[1];
    const firstIdentity = backoffSpy.markBuilt.mock.calls[0]?.[0];
    expect(firstBuiltForKey).toBe("pubkey-b");
    expect(firstIdentity).toContain("pubkey-b");
    expect(firstIdentity).not.toContain("pubkey-a");
  });

  // A live client always names a host; a dead one names nothing, so a consumer
  // cannot label output with a machine it has no working stream to.
  it("reports no host once the served client is closed", () => {
    mountLocalHost();

    const { result } = renderHook(
      () => ({
        client: useWsStreamClient(),
        hostId: useStreamHostId(),
      }),
      { wrapper },
    );
    expect(result.current.hostId).toBe(mockLocalHostEntry.hostId);

    const served = result.current.client;
    expect(served).not.toBeNull();
    act(() => {
      served?.close("test-close");
    });

    expect(result.current.client === null).toBe(result.current.hostId === null);
  });

  it("rebuilds the client when it is closed underneath the provider", () => {
    mountLocalHost();

    const { result } = renderHook(() => useWsStreamClient(), { wrapper });
    const first = result.current;
    expect(first).toBeInstanceOf(WsStreamClient);

    // Nothing legitimate closes the served client without also replacing it;
    // if it happens anyway (the closed-client-in-context wedge), the liveness
    // guard must mint a fresh client instead of serving the dead one until a
    // window reload.
    act(() => {
      first?.close("test-external-close");
    });

    expect(first?.isClosed()).toBe(true);
    expect(result.current).toBeInstanceOf(WsStreamClient);
    expect(result.current).not.toBe(first);
    expect(result.current?.isClosed()).toBe(false);
  });

  it("retries this app stream now and keeps its quick-close streak", async () => {
    vi.useFakeTimers();
    mountLocalHost();

    const { result } = renderHook(() => useWsStreamClient(), { wrapper });
    const first = result.current;
    expect(first).toBeInstanceOf(WsStreamClient);

    act(() => {
      first?.close("test-terminal-close");
    });
    const second = result.current;
    expect(second).not.toBe(first);

    act(() => {
      second?.close("test-terminal-close");
    });
    expect(result.current).toBeNull();

    await act(async () => {
      await retryHostDoor(OTHER_HOST_ID, inertHostTokenSource());
    });
    expect(result.current).toBeNull();

    await act(async () => {
      await retryHostDoor(mockLocalHostEntry.hostId, inertHostTokenSource());
    });
    const third = result.current;
    expect(third).toBeInstanceOf(WsStreamClient);
    expect(third).not.toBe(second);

    act(() => {
      third?.close("test-terminal-close");
    });
    expect(result.current).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_999);
    });
    expect(result.current).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(result.current).toBeInstanceOf(WsStreamClient);
  });

  it("backs off consecutive quick underneath-closes instead of hot-looping the rebuild", () => {
    // A terminal-class close (incompatible protocol, revoked access) would
    // otherwise loop: rebuild -> fresh dial (grant mint included) -> same
    // fatal -> onClosed -> rebuild, one full mint/dial cycle per round trip.
    // The first quick close still rebuilds immediately (the wedge-recovery
    // case above); the SECOND consecutive quick close must wait.
    vi.useFakeTimers();
    try {
      mountLocalHost();

      const { result } = renderHook(() => useWsStreamClient(), { wrapper });
      const first = result.current;
      expect(first).toBeInstanceOf(WsStreamClient);

      // Quick close #1: immediate rebuild.
      act(() => {
        first?.close("test-terminal-close");
      });
      const second = result.current;
      expect(second).not.toBe(first);
      expect(second?.isClosed()).toBe(false);

      // Quick close #2: the rebuild is DEFERRED. `useWsStreamClient` hides
      // the dead instance during the handoff, so consumers see null - what
      // must NOT happen is an instant fresh client (= a fresh mint+dial).
      act(() => {
        second?.close("test-terminal-close");
      });
      expect(result.current).toBeNull();

      act(() => {
        vi.advanceTimersByTime(1_000);
      });
      const third = result.current;
      expect(third).not.toBe(second);
      expect(third?.isClosed()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("nudges a re-dial exactly once under a StrictMode double-invoke", () => {
    const reconnectSpy = vi.spyOn(WsStreamClient.prototype, "reconnectAll");
    const { directory } = mountLocalHost();

    // StrictMode runs each effect setup -> cleanup -> setup on mount. The
    // ref-based dedup in `useReconnectStreamOnEndpointChange` must absorb the
    // double-invoke: a stable mount fires NO nudge, and a later same-host
    // endpoint change fires EXACTLY one - never a spurious or doubled re-dial.
    const strictWrapper = (props: {
      readonly children: ReactNode;
    }): ReactNode => (
      <StrictMode>
        <HostStreamProvider>{props.children}</HostStreamProvider>
      </StrictMode>
    );
    const { result } = renderHook(() => useWsStreamClient(), {
      wrapper: strictWrapper,
    });
    const first = result.current;
    expect(first).toBeInstanceOf(WsStreamClient);
    expect(reconnectSpy).not.toHaveBeenCalled();

    act(() => {
      directory.publish([
        {
          ...mockLocalHostEntry,
          websocketUrl: "ws://127.0.0.1:4918/rpc",
          transportDialability: "dialable",
        },
      ]);
    });

    expect(result.current).toBe(first);
    expect(reconnectSpy).toHaveBeenCalledTimes(1);
    expect(reconnectSpy).toHaveBeenCalledWith("host-endpoint-change", {
      probeFirst: false,
      wakeProbe: null,
    });
  });

  // R-1: the owner-layer discriminator the S1 cache test cannot provide (see
  // `active-remote-sessions.test.ts` for the cache-layer
  // half). Drives the REAL production chain end to end - the directory row
  // move, the registry's row-changed signal, this provider's
  // `remoteAwareOwnerIdentity` `identityKey`, and the shared
  // `acquireRemoteSession` cache - so a regression in any one of those layers
  // fails this test.
  //
  // The rotation is the one row move that NOTHING else in this provider
  // observes: `hostTransportKey` is `(hostId, kind, websocketUrl, owner)` and a
  // rotation leaves all four byte-identical, so the transport-key projection
  // cannot wake anyone. The registry's coarse arm is the only carrier, which is
  // exactly why it is compared field-wise including the public key.
  it("rebuilds and closes the client on a same-host remote public-key rotation, isolated from every other field", () => {
    // Fake timers so the cache's keep-warm linger can be driven to expiry -
    // a released stale-key session now closes when the window ends, not
    // synchronously in the release.
    vi.useFakeTimers();
    const sessionForKeyA = fakeRemoteSession();
    const sessionForKeyB = fakeRemoteSession();
    installRemoteTransport({
      "pubkey-a": sessionForKeyA,
      "pubkey-b": sessionForKeyB,
    });

    const directory = new TestHostDirectory();
    directory.publishUnannounced([remoteTarget("pubkey-a")]);
    const client = buildClient(directory);
    installDirectory(directory);
    pointWindowAt(client, "remote-host-a");

    const { result } = renderHook(() => useWsStreamClient(), { wrapper });
    expect(result.current).toBeInstanceOf(RemoteStreamClient);
    expect(mocks.createRemoteHostTransport).toHaveBeenCalledTimes(1);
    expect(remoteSessionRefCountForTest(remoteIdentity("pubkey-a"))).toBe(1);
    expect(sessionForKeyA.closeCalls).toBe(0);

    // hostId / kind / websocketUrl / version / status all held stable - ONLY
    // the public key rotates (re-enrollment / corruption recovery). A
    // coincident URL/version move would mask the gap this test targets.
    act(() => {
      directory.publish([remoteTarget("pubkey-b")]);
    });

    // The old owner released its reference...
    expect(remoteSessionRefCountForTest(remoteIdentity("pubkey-a"))).toBe(0);
    // ...and a FRESH one was acquired for the new key, not a resurrected
    // stale-key session.
    expect(mocks.createRemoteHostTransport).toHaveBeenCalledTimes(2);
    expect(remoteSessionRefCountForTest(remoteIdentity("pubkey-b"))).toBe(1);

    // The stale-key session is closed AT the rotation, not left to linger.
    // Keep-warm exists so a prompt re-acquire of the SAME identity is free,
    // and this identity can never be re-acquired - its cache key embeds the
    // old public key. Lingering would only hold an obsolete authenticated
    // relay socket open and, because `hasReadyRemoteSession` matches on
    // `hostId` alone, report live-session evidence for a host whose real
    // session is still dialing.
    expect(sessionForKeyA.closeCalls).toBe(1);
    expect(sessionForKeyB.closeCalls).toBe(0);

    // ...and nothing is left armed to close the successor when the window
    // that the old entry would have used elapses.
    act(() => {
      vi.advanceTimersByTime(REMOTE_SESSION_LINGER_MS);
    });
    expect(sessionForKeyA.closeCalls).toBe(1);
    expect(sessionForKeyB.closeCalls).toBe(0);
  });

  describe("a session the cache hands back already ended or about to", () => {
    it("rebuilds at once onto the current row when the session comes back closed", () => {
      const closedAtAcquire = closingRemoteSession();
      closedAtAcquire.close();
      const live = closingRemoteSession();
      installRemoteTransportSequence([closedAtAcquire, live]);
      const directory = new TestHostDirectory();
      directory.publishUnannounced([remoteTarget("pubkey-a")]);
      installDirectory(directory);
      pointWindowAt(buildClient(directory), "remote-host-a");

      const { result } = renderHook(() => useWsStreamClient(), { wrapper });

      expect(mocks.createRemoteHostTransport).toHaveBeenCalledTimes(2);
      expect(result.current).toBeInstanceOf(RemoteStreamClient);
      expect(result.current?.isClosed()).toBe(false);
      expect(remoteSessionRefCountForTest(remoteIdentity("pubkey-a"))).toBe(1);
      expect(live.closeCalls).toBe(0);
    });

    it("adopts the winner its own build's sweep acquired, on the row it moved", () => {
      const NEWER_ROUTE = `${RELAY_URL}-newer`;
      const lingering = closingRemoteSession();
      const lost = closingRemoteSession();
      const winner = closingRemoteSession();
      installRemoteTransportSequence([lost]);
      const directory = new TestHostDirectory();
      directory.publishUnannounced([remoteTarget("pubkey-a")]);
      installDirectory(directory);
      pointWindowAt(buildClient(directory), "remote-host-a");
      // A lingering session of an older route, whose close listener moves the
      // row to a newer route and acquires it: the sweep of the provider's own
      // build runs it.
      const olderRoute = {
        ...remoteIdentity("pubkey-a"),
        relayAttachUrl: `${RELAY_URL}-older`,
      };
      acquireRemoteSession(olderRoute, { proactiveWakeEligible: true }, () => {
        return lingering;
      }).close();
      const winnerViews: IRemoteSession<
        HostRpcRegistry,
        HostStreamRpcRegistry
      >[] = [];
      lingering.onClosed(() => {
        directory.publish([
          { ...remoteTarget("pubkey-a"), websocketUrl: NEWER_ROUTE },
        ]);
        winnerViews.push(
          acquireRemoteSession(
            { ...remoteIdentity("pubkey-a"), relayAttachUrl: NEWER_ROUTE },
            { proactiveWakeEligible: true },
            () => winner,
          ),
        );
      });

      const { result } = renderHook(() => useWsStreamClient(), { wrapper });

      // The build for the old row came back closed; the rebuild is on the row
      // the sweep moved, and takes the winner.
      expect(lost.closeCalls).toBeGreaterThan(0);
      const routes = mocks.createRemoteHostTransport.mock.calls.map(
        (call: readonly { readonly relayAttachUrl: string }[]) =>
          call[0]?.relayAttachUrl,
      );
      expect(routes[0]).toBe(RELAY_URL);
      expect(routes.length).toBeGreaterThan(1);
      expect(routes.slice(1).every((route) => route === NEWER_ROUTE)).toBe(
        true,
      );
      expect(result.current).toBeInstanceOf(RemoteStreamClient);
      expect(result.current?.isClosed()).toBe(false);
      expect(winner.closeCalls).toBe(0);
      expect(
        remoteSessionRefCountForTest({
          ...remoteIdentity("pubkey-a"),
          relayAttachUrl: NEWER_ROUTE,
        }),
      ).toBeGreaterThanOrEqual(2);
      for (const view of winnerViews) view.close();
    });

    it("rebuilds on the close when the session comes back held but superseded", () => {
      const superseded = closingRemoteSession();
      const live = closingRemoteSession();
      installRemoteTransportSequence([superseded, live]);
      const directory = new TestHostDirectory();
      directory.publishUnannounced([remoteTarget("pubkey-a")]);
      installDirectory(directory);
      pointWindowAt(buildClient(directory), "remote-host-a");
      const { result } = renderHook(() => useWsStreamClient(), { wrapper });
      const first = result.current;
      expect(mocks.createRemoteHostTransport).toHaveBeenCalledTimes(1);
      // Another route of the host supersedes it: it stays open for its holder.
      const newer = acquireRemoteSession(
        { ...remoteIdentity("pubkey-a"), relayAttachUrl: `${RELAY_URL}-2` },
        { proactiveWakeEligible: true },
        () => fakeRemoteSession(),
      );
      expect(first?.isClosed()).toBe(false);

      // Its first send is refused, which closes it.
      act(() => {
        superseded.close();
      });

      expect(mocks.createRemoteHostTransport).toHaveBeenCalledTimes(2);
      expect(result.current).not.toBe(first);
      expect(result.current?.isClosed()).toBe(false);
      newer.close();
    });
  });

  it("re-dials the SAME client once when its remote's owner changes, and not on an unchanged row or a rename", () => {
    installRemoteTransport({ "pubkey-a": fakeRemoteSession() });
    const reconnectSpy = vi.spyOn(RemoteStreamClient.prototype, "reconnectAll");
    const personal: RemoteHostDirectoryEntry = {
      ...remoteTarget("pubkey-a"),
      owner: { kind: "user", id: "user-a" },
    };
    const team: RemoteHostDirectoryEntry = {
      ...personal,
      owner: { kind: "team", id: "team-a", name: "Alpha" },
    };
    const directory = new TestHostDirectory();
    directory.publishUnannounced([personal]);
    const client = buildClient(directory);
    installDirectory(directory);
    pointWindowAt(client, "remote-host-a");

    const { result } = renderHook(() => useWsStreamClient(), { wrapper });
    const first = result.current;
    expect(first).toBeInstanceOf(RemoteStreamClient);
    expect(reconnectSpy).not.toHaveBeenCalled();

    // Only the owner moves: the client is kept, and its stream re-dials so the host judges the new owner.
    act(() => {
      directory.publish([team]);
    });
    expect(result.current).toBe(first);
    expect(mocks.createRemoteHostTransport).toHaveBeenCalledTimes(1);
    expect(reconnectSpy).toHaveBeenCalledTimes(1);
    expect(reconnectSpy).toHaveBeenCalledWith("host-endpoint-change", {
      probeFirst: false,
      wakeProbe: null,
    });

    act(() => {
      directory.publish([{ ...team }]);
    });
    const renamed: RemoteHostDirectoryEntry = {
      ...team,
      owner: { kind: "team", id: "team-a", name: "Alpha renamed" },
    };
    act(() => {
      directory.publish([renamed]);
    });
    expect(result.current).toBe(first);
    expect(reconnectSpy).toHaveBeenCalledTimes(1);
  });

  describe("a browser tab on the window's own remote host", () => {
    /**
     * The app-wide provider over a tab that reads one screencast on its host.
     * `publicKey` is the case's own: the session cache keeps another's warm.
     */
    function mountTab(publicKey: string) {
      const row: RemoteHostDirectoryEntry = {
        ...remoteTarget(publicKey),
        owner: { kind: "user", id: "user-a" },
      };
      const session = fakeRemoteSession();
      const streams: FakeStreamSession[] = [];
      vi.spyOn(session, "subscribeWithParamsProvider").mockImplementation(
        () => {
          const stream = new FakeStreamSession();
          streams.push(stream);
          return stream;
        },
      );
      const forceReconnect = vi.spyOn(session, "forceReconnect");
      const wake = vi.spyOn(session, "wake");
      const redialIfWaiting = vi.spyOn(session, "redialIfWaiting");
      installRemoteTransport({ [publicKey]: session });
      const directory = new TestHostDirectory();
      directory.publishUnannounced([row]);
      const client = buildClient(directory);
      installDirectory(directory);
      pointWindowAt(client, row.hostId);
      const rendered = renderHook(
        ({ target }: { readonly target: RemoteHostDirectoryEntry }) => {
          const binding = useHostStreamClientBindingFor(target, null);
          const client = binding?.client ?? null;
          useEffect(() => {
            if (client === null) return;
            const stream = client.subscribe("browser.screencast", {
              scope: { kind: "epic", epicId: "epic-1" },
              sessionId: "session-1",
              tabId: "tab-1",
              maxWidth: 800,
              maxHeight: 600,
              quality: 80,
              format: "jpeg",
              role: "tile",
              handoffToken: null,
            });
            return () => stream.close();
          }, [client]);
        },
        { initialProps: { target: row }, wrapper },
      );
      return {
        row,
        session,
        streams,
        forceReconnect,
        wake,
        redialIfWaiting,
        publish: (next: RemoteHostDirectoryEntry): void => {
          act(() => directory.publish([next]));
          rendered.rerender({ target: next });
        },
      };
    }

    it("keeps its session and its stream, unprobed, when the host reports another version", () => {
      const tab = mountTab("11".repeat(32));
      expect(tab.streams).toHaveLength(1);

      tab.publish({
        ...tab.row,
        version: "1.1.0",
        remoteStatus: { ...tab.row.remoteStatus, appVersion: "1.1.0" },
      });

      expect(tab.streams).toHaveLength(1);
      expect(tab.streams[0].closed).toBe(false);
      expect(tab.session.closeCalls).toBe(0);
      expect(tab.forceReconnect).not.toHaveBeenCalled();
      expect(tab.wake).not.toHaveBeenCalled();
      // Moves only a session that is waiting out a backoff.
      expect(tab.redialIfWaiting).toHaveBeenCalledWith("host-version-change");
    });

    it("still redials the session when the host changes owner", () => {
      const tab = mountTab("22".repeat(32));

      tab.publish({
        ...tab.row,
        owner: { kind: "team", id: "team-a", name: "A" },
      });

      expect(tab.forceReconnect).toHaveBeenCalledExactlyOnceWith(
        "host-endpoint-change",
      );
      expect(tab.streams.map((stream) => stream.closed)).toEqual([true, false]);
    });
  });

  it("dials at once when the host reports another version while its stream is down", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("WebSocket", FakeNativeWebSocket);
    FakeNativeWebSocket.instances.length = 0;
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    const { directory } = mountLocalHost();
    runnerHostRef.host.hostTokens = await heldHostTokenSource(
      FIXTURE_USER_ID,
      mockLocalHostEntry.hostId,
    );
    const { result } = renderHook(() => useWsStreamClient(), { wrapper });
    result.current?.subscribe("epic.subscribe", { epicId: "epic-1" });
    await settle();
    const first = FakeNativeWebSocket.instances[0];
    first.fireOpen();
    await vi.waitFor(() =>
      expect(sentFramesOfKind(first, "open")).toHaveLength(1),
    );
    first.fireMessage(openAckFrame([], null));
    await vi.waitFor(() =>
      expect(sentFramesOfKind(first, "subscribe")).toHaveLength(1),
    );
    first.fireClose(1006, "abnormal");
    await vi.advanceTimersByTimeAsync(0);
    expect(FakeNativeWebSocket.instances).toHaveLength(1);

    act(() => {
      directory.publish([{ ...mockLocalHostEntry, version: "99.0.0" }]);
    });
    await vi.advanceTimersByTimeAsync(0);

    expect(FakeNativeWebSocket.instances).toHaveLength(2);
    result.current?.close("test-over");
  });

  it("stops stream work when the window points at no host and recreates it only on re-point", () => {
    // The client is keyed on the resolved host identity, not on
    // default-host surface readiness. Pointing the window at ∅ drops the
    // client; pointing it back mints a fresh one. Same-id endpoint loss
    // (websocketUrl null) is not an identity change for a local host - the
    // client survives and re-dials via the live endpoint() callback, which is
    // the whole point of holding the client across a restart so availability
    // recovery can fire.
    const closeSpy = vi.spyOn(WsStreamClient.prototype, "close");
    const { client } = mountLocalHost();

    const { result, rerender } = renderHook(() => useWsStreamClient(), {
      wrapper,
    });
    const first = result.current;
    expect(first).toBeInstanceOf(WsStreamClient);
    expect(streamFactorySpy.build).toHaveBeenCalledTimes(1);

    // ∅ - `createRequesterForHostId(null)` is the post-slot `bind(null)`.
    pointWindowAt(client, null);
    rerender();
    expect(result.current).toBeNull();
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(closeSpy.mock.contexts[0]).toBe(first);

    pointWindowAt(client, mockLocalHostEntry.hostId);
    rerender();
    expect(result.current).toBeInstanceOf(WsStreamClient);
    expect(result.current).not.toBe(first);
    expect(streamFactorySpy.build).toHaveBeenCalledTimes(2);
    expect(closeSpy).toHaveBeenCalledTimes(1);
  });

  it("builds the stream client from the resolved host identity even while default-host readiness is non-ready", () => {
    // Availability recovery (notifyRecoveredForNamedHost) is the only
    // designed un-strand signal for host-scoped queries. Gating the stream
    // client on default-host readiness inverted that dependency - the
    // mechanism that restores readiness was disabled for exactly as long as
    // readiness was broken. The client is built from the resolved host
    // identity; surface readiness must not withhold it.
    mountLocalHost();
    const controller = streamController(false);
    const readinessWrapper = (props: {
      readonly children: ReactNode;
    }): ReactNode => (
      <HostReadinessControllerContext.Provider value={controller}>
        <HostStreamProvider>{props.children}</HostStreamProvider>
      </HostReadinessControllerContext.Provider>
    );

    const { result } = renderHook(() => useWsStreamClient(), {
      wrapper: readinessWrapper,
    });
    expect(result.current).toBeInstanceOf(WsStreamClient);
    expect(streamFactorySpy.build).toHaveBeenCalledTimes(1);
  });

  it("forwards the kind of each recovery its stream reports, for the host it heartbeats", () => {
    // G4: the sweep a recovery drives re-asks less after a stall than after a
    // reconnect, so this wiring hands the transport's kind through rather
    // than picking one.
    const subscribeSpy = vi.spyOn(
      WsStreamClient.prototype,
      "subscribeAvailabilityRecovered",
    );
    const notifySpy = vi.spyOn(
      HostClient.prototype,
      "notifyHostAvailabilityRecovered",
    );
    try {
      mountLocalHost();
      renderHook(() => useWsStreamClient(), { wrapper });
      const listeners = subscribeSpy.mock.calls.map(([listener]) => listener);
      expect(listeners).not.toHaveLength(0);

      for (const listener of listeners) {
        listener("stall");
      }
      expect(notifySpy).toHaveBeenCalledWith(
        mockLocalHostEntry.hostId,
        "stall",
      );
      expect(notifySpy).not.toHaveBeenCalledWith(
        mockLocalHostEntry.hostId,
        "reconnect",
      );
    } finally {
      subscribeSpy.mockRestore();
      notifySpy.mockRestore();
    }
  });

  it("sweeps a burst from its stream and another stream of the host once, once more at the window's end, and never again", async () => {
    const subscribeSpy = vi.spyOn(
      WsStreamClient.prototype,
      "subscribeAvailabilityRecovered",
    );
    let stopListening: (() => void) | null = null;
    try {
      const { client } = mountLocalHost();
      renderHook(() => useWsStreamClient(), { wrapper });
      const sweeps: string[] = [];
      stopListening = client.onChange((event) => {
        if (event.reason === "availability-recovered") {
          sweeps.push(event.currentHostId ?? "");
        }
      });
      const reportFromStream = (): void => {
        for (const [listener] of subscribeSpy.mock.calls) {
          listener("reconnect");
        }
      };
      const hostId = mockLocalHostEntry.hostId;
      vi.useFakeTimers();

      // Another stream of the same host, through the one HostClient, opens
      // the window. This stream then reports twice inside it: a timer of its
      // own would deliver the second report at 10.5s, after the trailing
      // sweep, and owe a further sweep at 20s.
      client.notifyHostAvailabilityRecovered(hostId, "reconnect");
      await vi.advanceTimersByTimeAsync(500);
      reportFromStream();
      await vi.advanceTimersByTimeAsync(500);
      reportFromStream();
      expect(sweeps).toEqual([hostId]);

      await vi.advanceTimersByTimeAsync(9_000);
      expect(sweeps).toEqual([hostId, hostId]);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(sweeps).toEqual([hostId, hostId]);

      reportFromStream();
      await vi.advanceTimersByTimeAsync(0);
      expect(sweeps).toEqual([hostId, hostId, hostId]);
    } finally {
      vi.useRealTimers();
      stopListening?.();
      subscribeSpy.mockRestore();
    }
  });

  it("records for the client it builds the user it built it for, which a reader of its frames takes as their viewer", () => {
    mountLocalHost();

    const { result } = renderHook(() => useWsStreamClient(), { wrapper });

    const built = result.current;
    if (built === null) throw new Error("no stream client was built");
    expect(readStreamClientViewer(built)).toBe(FIXTURE_USER_ID);
  });

  describe("a host whose row is below the minimum version", () => {
    const AT_FLOOR: HostDirectoryEntry = {
      ...mockLocalHostEntry,
      version: "2.0.0",
    };
    const BELOW_FLOOR: HostDirectoryEntry = {
      ...mockLocalHostEntry,
      version: "1.5.4",
    };

    function mountHostAt(row: HostDirectoryEntry): TestHostDirectory {
      minimumHostVersion.value = "2.0.0";
      const directory = new TestHostDirectory();
      directory.publishUnannounced([row]);
      installDirectory(directory);
      pointWindowAt(buildClient(directory), row.hostId);
      return directory;
    }

    afterEach(() => {
      minimumHostVersion.value = "0.0.0";
    });

    it("closes the live client when its row falls below the floor", () => {
      const closeSpy = vi.spyOn(WsStreamClient.prototype, "close");
      const directory = mountHostAt(AT_FLOOR);
      const { result } = renderHook(() => useWsStreamClient(), { wrapper });
      const first = result.current;
      expect(first).toBeInstanceOf(WsStreamClient);

      act(() => {
        directory.publish([BELOW_FLOOR]);
      });

      expect(result.current).toBeNull();
      expect(closeSpy).toHaveBeenCalledTimes(1);
      expect(closeSpy.mock.contexts[0]).toBe(first);
    });

    it("keeps the live client when its row goes offline at the floor", () => {
      const closeSpy = vi.spyOn(WsStreamClient.prototype, "close");
      const directory = mountHostAt(AT_FLOOR);
      const { result } = renderHook(() => useWsStreamClient(), { wrapper });
      const first = result.current;
      expect(first).toBeInstanceOf(WsStreamClient);

      act(() => {
        directory.publish([
          {
            ...AT_FLOOR,
            websocketUrl: null,
            transportDialability: "not-dialable",
          },
        ]);
      });

      expect(result.current).toBe(first);
      expect(closeSpy).not.toHaveBeenCalled();
    });

    it("builds one client when the row rises back above the floor", () => {
      const directory = mountHostAt(BELOW_FLOOR);
      const { result } = renderHook(() => useWsStreamClient(), { wrapper });
      expect(result.current).toBeNull();
      const buildsBefore = streamFactorySpy.build.mock.calls.length;

      act(() => {
        directory.publish([AT_FLOOR]);
      });

      expect(result.current).toBeInstanceOf(WsStreamClient);
      expect(streamFactorySpy.build.mock.calls.length - buildsBefore).toBe(1);
    });

    it("closes a client that a lease still holds when its row falls below the floor", () => {
      const closeSpy = vi.spyOn(WsStreamClient.prototype, "close");
      const directory = mountHostAt(AT_FLOOR);
      const { result } = renderHook(() => useStreamRuntimeBinding(), {
        wrapper,
      });
      const first = result.current?.wsStreamClient ?? null;
      expect(first).toBeInstanceOf(WsStreamClient);
      expect(result.current?.retain?.() ?? null).not.toBeNull();

      act(() => {
        directory.publish([BELOW_FLOOR]);
      });

      expect(closeSpy).toHaveBeenCalledTimes(1);
      expect(closeSpy.mock.contexts[0]).toBe(first);
    });
  });
});

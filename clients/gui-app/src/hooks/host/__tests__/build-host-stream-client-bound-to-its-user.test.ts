import {
  currentCredentialReport,
  useHostCredentialStatusStore,
} from "@/stores/host/host-credential-status-store";
import {
  createFakeAuthorityClock,
  createTestAuthority,
  fleetHost,
} from "@traycer-clients/shared/host-selection/__tests__/selection-authority-harness";
import { createInProcessSelectionAuthorityClient } from "@traycer-clients/shared/host-selection/in-process-selection-authority";
import { SelectionEvidenceKernel } from "@traycer-clients/shared/host-selection/selection-evidence-kernel";
import {
  FAILOVER_CANDIDATE_STABILITY_MS,
  silentAuthorityLog,
} from "@traycer-clients/shared/host-selection/selection-authority-engine";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createHostTokenSource,
  createMemoryHostTokenPersistence,
  type HostTokenSource,
} from "@traycer-clients/shared/auth/host-token-source";
import type { DefaultRequestContextProvider } from "@traycer-clients/shared/auth/request-context-provider";
import type { StreamAuthRevalidator } from "@traycer-clients/shared/auth/bearer-revalidator";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import {
  cloudVerdictOf,
  FakeNativeWebSocket,
  GATE_SLOTS,
  HOLDER_URL,
  liveBearer,
  newProvider,
  openAckFrame,
  sentFramesOfKind,
  settle,
  signIn,
  signInUnverified,
  USER_A,
  USER_B,
  verdictUpdatesSent,
  sentTokens,
} from "@traycer-clients/shared/test-fixtures/dial-gate-harness";
import type {
  IStreamSession,
  StreamConnectionStatus,
  StreamCloseReason,
} from "@traycer-clients/shared/host-transport/i-stream-session";
import type { StreamParamsProvider } from "@traycer-clients/shared/host-transport/i-stream-client";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  WsStreamClient,
  type StreamDiscoveryObserver,
  type StreamMethodSupport,
} from "@traycer-clients/shared/host-transport/ws-stream-client";
import { buildHostStreamClient } from "@/hooks/host/use-host-stream-client-for";
import { processReleasedHosts } from "@traycer-clients/shared/host-transport/released-sign-on";
import { forgetLocalDiscovery } from "@traycer-clients/shared/host-transport/remote/local-fallback-stream-client";
import { createWhatwgStreamWebSocketFactory } from "@traycer-clients/shared/host-transport/whatwg-stream-ws-factory";
import { hostDialGate } from "@traycer-clients/shared/host-transport/ws-dial-gate";
import {
  createSessionRetirementSweep,
  retireAllRemoteSessionsAndDiscovery,
} from "@/lib/host/session-retirement";
import { buildRuntimeChangeScopeHandler } from "@/lib/host/runtime-change-scope";
import {
  hostStreamRpcRegistry,
  type HostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import {
  decodeMuxFrame,
  encodeMuxFrame,
  MuxFrameType,
  type MuxFrameTypeValue,
  QosClass,
  FINE_INBOUND_CREDIT_GRANT_BATCH,
  SESSION_CONTROL_STREAM_ID,
} from "@traycer/protocol/host-transport/mux";
import {
  CLIENT_CAPABILITY_FINAL_STOP,
  HOST_RESTARTING_FATAL_CODE,
  HOST_STOPPING_FATAL_CODE,
  type FatalErrorDetails,
} from "@traycer/protocol/framework/ws-protocol";
import {
  STREAM_CAPABILITY_CLOUD_VERDICT_UPDATE,
  STREAM_CAPABILITY_CREDENTIAL_UPDATE,
  type HostStreamOpenAckFrame,
} from "@traycer/protocol/framework/stream-ws-protocol";
import type { SchemaVersion } from "@traycer/protocol/framework/versioned-stream-rpc";
import {
  BULK_CHUNK_SIZE_BYTES,
  ChunkReassembler,
  encodeMuxMessageBody,
  type ReassembledMessage,
} from "@traycer/protocol/host-transport/chunking";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import { transportEvidenceRelay } from "@/lib/host/transport-evidence";
import { appLogger } from "@/lib/logger";

// These cases exercise the public local builder: the default path negotiates
// a shared stream carrier, while the renderer kill switch keeps explicit
// coverage for the legacy per-subscription socket.

const HOST_TOKEN_A = "host-token-for-user-a";

const LONG_WAIT_MS = 20_000;
let hostInstanceSeq = 0;

function observeFreshHostInstance(hostId: string): void {
  hostInstanceSeq += 1;
  processReleasedHosts.observeInstance(
    hostId,
    `test-instance-${hostInstanceSeq}`,
  );
}

function encodeHostMuxMessage(
  type: MuxFrameTypeValue,
  streamId: number,
  seq: number,
  json: Record<string, unknown>,
): Uint8Array {
  return encodeMuxFrame({
    type,
    streamId,
    seq,
    qos: QosClass.INTERACTIVE,
    chunked: false,
    chunkFirst: false,
    chunkLast: false,
    compressed: false,
    json: null,
    binary: encodeMuxMessageBody(json, null),
  });
}

describe("buildHostStreamClient for a local host", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("WebSocket", FakeNativeWebSocket);
    FakeNativeWebSocket.instances.length = 0;
    localStorage.removeItem("traycer:disable-local-stream-mux");
    observeFreshHostInstance(mockLocalHostEntry.hostId);
  });

  afterEach(async () => {
    for (const native of FakeNativeWebSocket.instances) {
      native.fireClose(1006, "test");
    }
    await settle();
    useAuthStore.setState(useAuthStore.getInitialState(), true);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  async function hostTokensForUserA(hostId: string): Promise<HostTokenSource> {
    const source = createHostTokenSource({
      persistence: createMemoryHostTokenPersistence(),
      mint: () => Promise.resolve({ kind: "no-sign-in" }),
      signIn: null,
      now: () => Date.now(),
    });
    await source.adopt(
      USER_A,
      hostId,
      {
        token: HOST_TOKEN_A,
        expiresAtMs: Date.now() + 60 * 60 * 1000,
      },
      source.era(USER_A),
      () => true,
    );
    return source;
  }

  async function build(
    provider: DefaultRequestContextProvider,
    cloudAuthorized: () => boolean,
  ) {
    return buildFor(provider, cloudAuthorized, mockLocalHostEntry, null);
  }

  async function buildFor(
    provider: DefaultRequestContextProvider,
    cloudAuthorized: () => boolean,
    target: HostDirectoryEntry,
    auth: StreamAuthRevalidator | null,
  ) {
    return buildForWithWakeEligibility(provider, cloudAuthorized, target, {
      auth,
      proactiveWakeEligible: false,
      endpointUrl: () => target.websocketUrl,
    });
  }

  async function buildDurableFor(
    provider: DefaultRequestContextProvider,
    cloudAuthorized: () => boolean,
    target: HostDirectoryEntry,
    auth: StreamAuthRevalidator | null,
  ) {
    return buildForWithWakeEligibility(provider, cloudAuthorized, target, {
      auth,
      proactiveWakeEligible: true,
      endpointUrl: () => target.websocketUrl,
    });
  }

  async function buildForWithWakeEligibility(
    provider: DefaultRequestContextProvider,
    cloudAuthorized: () => boolean,
    target: HostDirectoryEntry,
    options: {
      readonly auth: StreamAuthRevalidator | null;
      readonly proactiveWakeEligible: boolean;
      readonly endpointUrl: () => string | null;
    },
  ) {
    const client = buildHostStreamClient({
      target,
      endpoint: () => ({
        hostId: target.hostId,
        websocketUrl: options.endpointUrl(),
      }),
      bearer: liveBearer(provider),
      cloudAuthorized,
      authnBaseUrl: "http://localhost:5005",
      auth: options.auth,
      hostTokens: await hostTokensForUserA(target.hostId),
      userId: USER_A,
      proactiveWakeEligible: options.proactiveWakeEligible,
      autoStart: false,
      watchHostTokens: true,
    });
    if (client === null) {
      throw new Error("the local host stream client did not build");
    }
    return client;
  }

  async function buildInIsolatedWindow(
    provider: DefaultRequestContextProvider,
    cloudAuthorized: () => boolean,
    target: HostDirectoryEntry,
  ): Promise<IHostStreamClient<HostStreamRpcRegistry>> {
    vi.resetModules();
    const { buildHostStreamClient: isolatedBuild } =
      await import("@/hooks/host/use-host-stream-client-for");
    const client = isolatedBuild({
      target,
      endpoint: () => ({
        hostId: target.hostId,
        websocketUrl: target.websocketUrl,
      }),
      bearer: liveBearer(provider),
      cloudAuthorized,
      authnBaseUrl: "http://localhost:5005",
      auth: null,
      hostTokens: await hostTokensForUserA(target.hostId),
      userId: USER_A,
      proactiveWakeEligible: false,
      autoStart: false,
      watchHostTokens: true,
    });
    if (client === null) {
      throw new Error("the isolated local host stream client did not build");
    }
    return client;
  }

  /** Dials until the first socket exists, or fails the test after `maxMs`. */
  async function untilFirstSocket(maxMs: number): Promise<FakeNativeWebSocket> {
    for (let elapsed = 0; elapsed < maxMs; elapsed += 500) {
      if (FakeNativeWebSocket.instances.length > 0) {
        break;
      }
      await vi.advanceTimersByTimeAsync(500);
    }
    expect(FakeNativeWebSocket.instances).toHaveLength(1);
    const native = FakeNativeWebSocket.instances[0];
    native.fireOpen();
    await settle();
    return native;
  }

  function nextCreatedSocket(): Promise<FakeNativeWebSocket> {
    const created = Promise.withResolvers<FakeNativeWebSocket>();
    class ObservedFakeNativeWebSocket extends FakeNativeWebSocket {
      constructor(url: string) {
        super(url);
        created.resolve(this);
      }
    }
    vi.stubGlobal("WebSocket", ObservedFakeNativeWebSocket);
    return created.promise;
  }

  function waitForTextFrame(
    native: FakeNativeWebSocket,
    kind: string,
  ): Promise<void> {
    const frameSent = Promise.withResolvers<void>();
    native.onTextSend = (data) => {
      const frame = JSON.parse(data) as { readonly kind?: unknown };
      if (frame.kind === kind) frameSent.resolve();
    };
    return frameSent.promise;
  }

  function openAckFrameForInstance(
    capabilities: readonly string[],
    hostCredentialState: string | null,
    hostInstanceId: string,
  ): string {
    const frame = JSON.parse(
      openAckFrame(capabilities, hostCredentialState),
    ) as HostStreamOpenAckFrame;
    return JSON.stringify({ ...frame, hostInstanceId });
  }

  async function openMuxAndWaitForSubscription(
    socket: FakeNativeWebSocket,
  ): Promise<void> {
    await openMuxAndWaitForSubscriptions(socket, 1);
  }

  async function openMuxAndWaitForSubscriptions(
    socket: FakeNativeWebSocket,
    expectedSubscriptions: number,
  ): Promise<ReassembledMessage[]> {
    return openMuxAndWaitForSubscriptionsWithCapabilities(
      socket,
      expectedSubscriptions,
      ["stream.mux.v1"],
    );
  }

  async function openMuxAndWaitForSubscriptionsWithCapabilities(
    socket: FakeNativeWebSocket,
    expectedSubscriptions: number,
    ackCapabilities: readonly string[],
  ): Promise<ReassembledMessage[]> {
    const openSent = waitForTextFrame(socket, "open");
    const reader = new ChunkReassembler(undefined);
    const localPingSent = Promise.withResolvers<void>();
    const subscriptionsSent = Promise.withResolvers<void>();
    const messages: ReassembledMessage[] = [];
    let subscriptions = 0;
    socket.onBinarySend = (bytes) => {
      const message = reader.accept(decodeMuxFrame(bytes));
      if (message === null) return;
      messages.push(message);
      if (message.type === MuxFrameType.LOCAL_PING) localPingSent.resolve();
      if (message.type === MuxFrameType.SUBSCRIBE) {
        subscriptions += 1;
        if (subscriptions === expectedSubscriptions)
          subscriptionsSent.resolve();
      }
    };
    socket.fireOpen();
    await openSent;
    expect(sentFramesOfKind(socket, "open")[0].capabilities).toContain(
      "stream.mux.v1",
    );
    socket.fireMessage(openAckFrame(ackCapabilities, "active"));
    await localPingSent.promise;
    socket.fireMessage(
      encodeMuxFrame({
        type: MuxFrameType.LOCAL_PONG,
        streamId: SESSION_CONTROL_STREAM_ID,
        seq: 0,
        qos: QosClass.INTERACTIVE,
        chunked: false,
        chunkFirst: false,
        chunkLast: false,
        compressed: false,
        json: null,
        binary: encodeMuxMessageBody(null, null),
      }),
    );
    await subscriptionsSent.promise;
    return messages;
  }

  function epicIdFromSubscribe(message: ReassembledMessage): string | null {
    if (message.type !== MuxFrameType.SUBSCRIBE || message.json === null)
      return null;
    const params = message.json.params;
    if (typeof params !== "object" || params === null || Array.isArray(params))
      return null;
    const epicId = (params as Record<string, unknown>).epicId;
    return typeof epicId === "string" ? epicId : null;
  }

  function worktreePathFromSubscribe(
    message: ReassembledMessage,
  ): string | null {
    if (message.type !== MuxFrameType.SUBSCRIBE || message.json === null)
      return null;
    const params = message.json.params;
    if (typeof params !== "object" || params === null || Array.isArray(params))
      return null;
    const worktreePath = (params as Record<string, unknown>).worktreePath;
    return typeof worktreePath === "string" ? worktreePath : null;
  }

  function muxMessagesSent(socket: FakeNativeWebSocket): ReassembledMessage[] {
    const reader = new ChunkReassembler(undefined);
    const messages: ReassembledMessage[] = [];
    for (const bytes of socket.sentBinary) {
      const message = reader.accept(decodeMuxFrame(bytes));
      if (message !== null) messages.push(message);
    }
    return messages;
  }

  it("sends no token of the other user when it is built while that user is live", async () => {
    const provider = newProvider();
    signIn(provider, USER_B, "token-b");
    const client = await build(provider, cloudVerdictOf(provider));

    const session = client.subscribe("epic.subscribe", { epicId: "epic-1" });
    const statuses: StreamConnectionStatus[] = [];
    session.onStatusChange((status) => {
      statuses.push(status);
    });
    await vi.advanceTimersByTimeAsync(LONG_WAIT_MS);

    expect(statuses).toContain("reconnecting");
    expect(FakeNativeWebSocket.instances).toHaveLength(0);

    signIn(provider, USER_A, "token-a");
    const native = await untilFirstSocket(60_000);

    expect(sentFramesOfKind(native, "open")[0].token).toBe(HOST_TOKEN_A);
    expect(sentTokens()).not.toContain("token-a");
    session.close();
  });

  it("sends no token of the other user when it signs in after a signed-out first read", async () => {
    const provider = newProvider();
    const client = await build(provider, cloudVerdictOf(provider));

    const session = client.subscribe("epic.subscribe", { epicId: "epic-1" });
    const statuses: StreamConnectionStatus[] = [];
    session.onStatusChange((status) => {
      statuses.push(status);
    });
    await settle();
    expect(FakeNativeWebSocket.instances).toHaveLength(0);

    signIn(provider, USER_B, "token-b");
    await vi.advanceTimersByTimeAsync(LONG_WAIT_MS);

    expect(statuses).toContain("reconnecting");
    expect(FakeNativeWebSocket.instances).toHaveLength(0);

    signIn(provider, USER_A, "token-a");
    const native = await untilFirstSocket(60_000);

    expect(sentFramesOfKind(native, "open")[0].token).toBe(HOST_TOKEN_A);
    expect(sentTokens()).not.toContain("token-a");
    session.close();
  });

  it("sends no verdict of the other user when the account store follows the context", async () => {
    const firstSocketCreated = nextCreatedSocket();
    const provider = newProvider();
    signInUnverified(provider, USER_A, "token-a");
    useAuthStore.setState({ status: "unverified" });
    const client = await build(provider, () =>
      authorizesCloudCapability(useAuthStore.getState().status),
    );
    const session = client.subscribe("epic.subscribe", { epicId: "epic-1" });
    const native = await firstSocketCreated;
    const firstOpenSent = waitForTextFrame(native, "open");
    native.fireOpen();
    await firstOpenSent;
    const firstOpen = sentFramesOfKind(native, "open")[0];
    expect(firstOpen.cloudAuthorized).toBe(false);
    expect(firstOpen.capabilities).not.toContain("stream.mux.v1");
    const firstSubscribe = Promise.withResolvers<void>();
    native.onTextSend = (data) => {
      const frame = JSON.parse(data) as { readonly kind?: unknown };
      if (frame.kind === "subscribe") firstSubscribe.resolve();
    };
    native.fireMessage(
      openAckFrame(["cloudVerdictUpdate", "stream.mux.v1"], null),
    );
    await firstSubscribe.promise;
    expect(FakeNativeWebSocket.instances).toHaveLength(1);
    expect(native.closed).toBeNull();
    expect(sentFramesOfKind(native, "subscribe")).toHaveLength(1);

    // The order AuthService commits in: the context first, then the store.
    signIn(provider, USER_B, "token-b");
    useAuthStore.setState({ status: "signed-in" });
    client.notifyCloudVerdictChanged();

    expect(verdictUpdatesSent(native)).not.toContain(true);
    session.close();
  });

  it("keeps an old host's first legacy subscription on the discovery socket", async () => {
    const target: HostDirectoryEntry = {
      ...mockLocalHostEntry,
      hostId: "old-host-discovery",
      version: "2.0.0",
    };
    observeFreshHostInstance(target.hostId);
    const socketCreated = nextCreatedSocket();
    const provider = newProvider();
    signIn(provider, USER_A, "token-a");
    const client = await buildDurableFor(
      provider,
      cloudVerdictOf(provider),
      target,
      null,
    );
    const stream = client.subscribe("epic.subscribe", { epicId: "epic-old" });
    const native = await socketCreated;
    const openSent = Promise.withResolvers<void>();
    const subscribeSent = Promise.withResolvers<void>();
    native.onTextSend = (data) => {
      const frame = JSON.parse(data) as { readonly kind?: unknown };
      if (frame.kind === "open") openSent.resolve();
      if (frame.kind === "subscribe") subscribeSent.resolve();
    };

    try {
      native.fireOpen();
      await openSent.promise;
      expect(sentFramesOfKind(native, "open")[0].capabilities).not.toContain(
        "stream.mux.v1",
      );
      native.fireMessage(openAckFrame([], null));
      await subscribeSent.promise;

      expect(FakeNativeWebSocket.instances).toHaveLength(1);
      expect(sentFramesOfKind(native, "subscribe")).toHaveLength(1);
      expect(native.sentBinary).toHaveLength(0);
      expect(native.closed).toBeNull();
    } finally {
      stream.close();
      client.close("test-finished");
    }
  });

  it("keeps the legacy-only old-app path on per-subscription sockets when a new host advertises mux", async () => {
    localStorage.setItem("traycer:disable-local-stream-mux", "");
    const firstSocketCreated = nextCreatedSocket();
    const provider = newProvider();
    signIn(provider, USER_A, "token-a");
    const client = await build(provider, cloudVerdictOf(provider));
    const firstStream = client.subscribe("epic.subscribe", {
      epicId: "epic-first",
    });
    let secondStream: IStreamSession | null = null;
    let secondSocket: FakeNativeWebSocket | null = null;
    const firstSocket = await firstSocketCreated;
    const firstOpen = Promise.withResolvers<void>();
    const firstSubscribe = Promise.withResolvers<void>();
    firstSocket.onTextSend = (data) => {
      const frame = JSON.parse(data) as { readonly kind?: unknown };
      if (frame.kind === "open") firstOpen.resolve();
      if (frame.kind === "subscribe") firstSubscribe.resolve();
    };

    try {
      firstSocket.fireOpen();
      await firstOpen.promise;
      expect(
        sentFramesOfKind(firstSocket, "open")[0].capabilities,
      ).not.toContain("stream.mux.v1");
      firstSocket.fireMessage(openAckFrame(["stream.mux.v1"], null));
      await firstSubscribe.promise;

      const secondSocketCreated = nextCreatedSocket();
      secondStream = client.subscribe("epic.subscribe", {
        epicId: "epic-second",
      });
      secondSocket = await secondSocketCreated;
      const secondOpen = Promise.withResolvers<void>();
      const secondSubscribe = Promise.withResolvers<void>();
      secondSocket.onTextSend = (data) => {
        const frame = JSON.parse(data) as { readonly kind?: unknown };
        if (frame.kind === "open") secondOpen.resolve();
        if (frame.kind === "subscribe") secondSubscribe.resolve();
      };
      secondSocket.fireOpen();
      await secondOpen.promise;
      expect(
        sentFramesOfKind(secondSocket, "open")[0].capabilities,
      ).not.toContain("stream.mux.v1");
      secondSocket.fireMessage(openAckFrame(["stream.mux.v1"], null));
      await secondSubscribe.promise;

      expect(FakeNativeWebSocket.instances).toHaveLength(2);
      expect(firstSocket.sentBinary).toHaveLength(0);
      expect(secondSocket.sentBinary).toHaveLength(0);
      expect(firstSocket.closed).toBeNull();
      expect(secondSocket.closed).toBeNull();
    } finally {
      firstStream.close();
      secondStream?.close();
      client.close("test-finished");
    }
  });

  it("moves pages on the local carrier's sign-in change while the same stream stays open", async () => {
    const provider = newProvider();
    signIn(provider, USER_A, "token-a");
    const hostId = mockLocalHostEntry.hostId;
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: USER_A, username: USER_A },
    });
    const credentialReport = () =>
      currentCredentialReport(useHostCredentialStatusStore.getState(), hostId);
    const clock = createFakeAuthorityClock(0);
    const authority = createTestAuthority({
      initialFleet: {
        identityGeneration: 0,
        localHostId: hostId,
        hosts: [fleetHost(hostId, "local")],
      },
      initialIdentityKey: USER_A,
      clock,
      poolConfigured: true,
    });
    const binding = createInProcessSelectionAuthorityClient(
      authority.engine,
      silentAuthorityLog,
    );
    const kernel = new SelectionEvidenceKernel({
      client: binding,
      now: () => clock.now(),
      log: silentAuthorityLog,
    });
    const release = transportEvidenceRelay.bind(kernel);
    const client = await buildDurableFor(
      provider,
      cloudVerdictOf(provider),
      mockLocalHostEntry,
      { revalidateForReconnect: () => Promise.resolve("network-error") },
    );
    const oneShot = await build(provider, cloudVerdictOf(provider));
    try {
      await kernel.start();
      kernel.sessionEstablished("pool", "pool-ready", "pool-direct", undefined);
      const discovered = nextCreatedSocket();
      client.subscribe("epic.subscribe", { epicId: "discovery" });
      const acknowledgeDiscovery = async (
        discovery: FakeNativeWebSocket,
        state: "active" | "needs-reauth",
      ) => {
        const opened = waitForTextFrame(discovery, "open");
        discovery.fireOpen();
        await opened;
        const subscribed = waitForTextFrame(discovery, "subscribe");
        discovery.fireMessage(openAckFrame(["stream.mux.v1"], state));
        await subscribed;
      };
      let discovery = await discovered;
      await acknowledgeDiscovery(discovery, "active");
      expect(credentialReport()).toEqual({ state: "active", connection: null });
      const reconnectDiscovery = async (state: "active" | "needs-reauth") => {
        const count = FakeNativeWebSocket.instances.length;
        discovery.fireClose(1006, "discovery disconnected");
        for (let elapsed = 0; elapsed < LONG_WAIT_MS; elapsed += 250) {
          if (FakeNativeWebSocket.instances.length > count) break;
          await vi.advanceTimersByTimeAsync(250);
        }
        expect(FakeNativeWebSocket.instances).toHaveLength(count + 1);
        discovery = FakeNativeWebSocket.instances[count];
        await acknowledgeDiscovery(discovery, state);
      };
      const created = nextCreatedSocket();
      client.subscribe("epic.subscribe", { epicId: "task" });
      const socket = await created;
      await openMuxAndWaitForSubscription(socket);
      const current = () => authority.engine.snapshot().servingPeer;
      const computer = { kind: "computer", hostId };
      expect(current()).toEqual(computer);
      const tell = async (
        carrier: FakeNativeWebSocket,
        state: string,
        seq: number,
      ) => {
        const observed = Promise.withResolvers<void>();
        const report = transportEvidenceRelay.reportHostSignIn.bind(
          transportEvidenceRelay,
        );
        const spy = vi
          .spyOn(transportEvidenceRelay, "reportHostSignIn")
          .mockImplementation((...args) => {
            report(...args);
            observed.resolve();
          });
        try {
          carrier.fireMessage(
            encodeHostMuxMessage(
              MuxFrameType.HOST_CREDENTIAL_STATE,
              SESSION_CONTROL_STREAM_ID,
              seq,
              { state },
            ),
          );
          await observed.promise;
        } finally {
          spy.mockRestore();
        }
      };
      await tell(socket, "needs-reauth", 1);
      expect(current()).toEqual({ kind: "pool" });
      expect(credentialReport()).toMatchObject({
        state: "needs-reauth",
        connection: { canProvision: false },
      });
      const lostSignIn = credentialReport();
      await reconnectDiscovery("needs-reauth");
      expect(credentialReport()).toBe(lostSignIn);
      await reconnectDiscovery("active");
      expect(credentialReport()).toBe(lostSignIn);
      await tell(socket, "active", 2);
      clock.advance(FAILOVER_CANDIDATE_STABILITY_MS - 1);
      expect(current()).toEqual({ kind: "pool" });
      clock.advance(1);
      expect(current()).toEqual(computer);
      expect(socket.closed).toBeNull();
      await tell(socket, "needs-reauth", 3);
      const durable = credentialReport();
      expect(durable?.state).toBe("needs-reauth");
      const deleting = nextCreatedSocket();
      oneShot.subscribe("worktree.deleteByPath", {
        worktreePath: "/tmp/window-mux/delete",
        scripts: null,
        stopOwners: false,
      });
      const temporary = await deleting;
      await openMuxAndWaitForSubscription(temporary);
      expect(credentialReport()?.state).toBe("active");
      await tell(temporary, "needs-reauth", 1);
      expect(credentialReport()?.connection?.opening).not.toBe(
        durable?.connection?.opening,
      );
      temporary.fireClose(1006, "one-shot ended");
      expect(credentialReport()).toBe(durable);
      socket.fireClose(1006, "disconnected");
      expect(credentialReport()).toEqual({ state: "active", connection: null });
    } finally {
      oneShot.close("test-finished");
      client.close("test-finished");
      release();
      kernel.dispose();
      binding.dispose();
      authority.dispose();
    }
  });

  it("uses the live bearer source when the first mux carrier is acquired", async () => {
    const discoverySocketCreated = nextCreatedSocket();
    const provider = newProvider();
    signIn(provider, USER_A, "token-before-mux");
    const initialBearer = liveBearer(provider)();
    const client = await build(provider, cloudVerdictOf(provider));
    const discoveryStream = client.subscribe("epic.subscribe", {
      epicId: "epic-bearer-discovery",
    });
    const discoverySocket = await discoverySocketCreated;
    const discoveryOpen = Promise.withResolvers<void>();
    const discoverySubscribe = Promise.withResolvers<void>();
    discoverySocket.onTextSend = (data) => {
      const frame = JSON.parse(data) as { readonly kind?: unknown };
      if (frame.kind === "open") discoveryOpen.resolve();
      if (frame.kind === "subscribe") discoverySubscribe.resolve();
    };

    let muxStream: IStreamSession | null = null;
    let secondClient: IHostStreamClient<HostStreamRpcRegistry> | null = null;
    let secondStream: IStreamSession | null = null;
    try {
      discoverySocket.fireOpen();
      await discoveryOpen.promise;
      discoverySocket.fireMessage(openAckFrame(["stream.mux.v1"], "active"));
      await discoverySubscribe.promise;

      signIn(provider, USER_A, "token-after-mux");
      expect(liveBearer(provider)()).not.toBe(initialBearer);
      const muxSocketCreated = nextCreatedSocket();
      muxStream = client.subscribe("epic.subscribe", {
        epicId: "epic-bearer-mux",
      });
      const muxSocket = await muxSocketCreated;
      await openMuxAndWaitForSubscription(muxSocket);

      expect(FakeNativeWebSocket.instances).toHaveLength(2);
      expect(muxSocket.sentBinary).toHaveLength(2);
      expect(discoverySocket.closed).toBeNull();

      secondClient = await build(provider, cloudVerdictOf(provider));
      const secondSubscriptionSent = Promise.withResolvers<void>();
      const reader = new ChunkReassembler(undefined);
      muxSocket.onBinarySend = (bytes) => {
        const message = reader.accept(decodeMuxFrame(bytes));
        if (message?.type === MuxFrameType.SUBSCRIBE)
          secondSubscriptionSent.resolve();
      };
      secondStream = secondClient.subscribe("epic.subscribe", {
        epicId: "epic-bearer-cache-reuse",
      });
      await secondSubscriptionSent.promise;

      expect(FakeNativeWebSocket.instances).toHaveLength(2);
      expect(FakeNativeWebSocket.instances[1]).toBe(muxSocket);
      expect(muxSocket.closed).toBeNull();
    } finally {
      discoveryStream.close();
      muxStream?.close();
      secondStream?.close();
      secondClient?.close("test-finished");
      client.close("test-finished");
    }
  });

  it("keeps a cross-account mux fallback from dialing with either bearer", async () => {
    const discoverySocketCreated = nextCreatedSocket();
    const provider = newProvider();
    signIn(provider, USER_A, "token-a");
    const client = await build(provider, cloudVerdictOf(provider));
    const firstStream = client.subscribe("epic.subscribe", {
      epicId: "epic-bound-user-discovery",
    });
    let secondStream: IStreamSession | null = null;
    const socket = await discoverySocketCreated;
    const openSent = Promise.withResolvers<void>();
    const discoverySubscribeSent = Promise.withResolvers<void>();
    socket.onTextSend = (data) => {
      const frame = JSON.parse(data) as { readonly kind?: unknown };
      if (frame.kind === "open") openSent.resolve();
      if (frame.kind === "subscribe") discoverySubscribeSent.resolve();
    };

    try {
      socket.fireOpen();
      await openSent.promise;
      socket.fireMessage(openAckFrame(["stream.mux.v1"], "active"));
      await discoverySubscribeSent.promise;

      signIn(provider, USER_B, "token-b");
      secondStream = client.subscribe("epic.subscribe", {
        epicId: "epic-other-account-bearer",
      });

      expect(FakeNativeWebSocket.instances).toHaveLength(1);
      expect(sentFramesOfKind(socket, "open")).toHaveLength(1);
      expect(sentFramesOfKind(socket, "subscribe")).toHaveLength(1);
      expect(socket.sentBinary).toHaveLength(0);
      expect(secondStream.hasSentOpenRequest()).toBe(false);
      expect(client.isReady()).toBe(false);
      expect(sentTokens()).not.toContain("token-a");
      expect(sentTokens()).not.toContain("token-b");
    } finally {
      firstStream.close();
      secondStream?.close();
      client.close("test-finished");
    }
  });

  it("releases discovery waiters to legacy when the discovery socket ends before ACK", async () => {
    const target: HostDirectoryEntry = {
      ...mockLocalHostEntry,
      hostId: "discovery-close-waiters",
      version: "2.0.0",
    };
    observeFreshHostInstance(target.hostId);
    const discoverySocketCreated = nextCreatedSocket();
    const provider = newProvider();
    signIn(provider, USER_A, "token-a");
    const client = await buildFor(
      provider,
      cloudVerdictOf(provider),
      target,
      null,
    );
    const discoverer = client.subscribe("epic.subscribe", {
      epicId: "epic-first",
    });
    const discoverySocket = await discoverySocketCreated;
    const discoveryOpen = Promise.withResolvers<void>();
    discoverySocket.onTextSend = (data) => {
      const frame = JSON.parse(data) as { readonly kind?: unknown };
      if (frame.kind === "open") discoveryOpen.resolve();
    };
    discoverySocket.fireOpen();
    await discoveryOpen.promise;

    const waitingStream = client.subscribe("epic.subscribe", {
      epicId: "epic-waiting",
    });
    expect(FakeNativeWebSocket.instances).toHaveLength(1);
    const waitingSocketCreated = nextCreatedSocket();
    discoverySocket.fireClose(1006, "discovery ended before ACK");
    discoverer.close();
    const waitingSocket = await waitingSocketCreated;
    const waitingOpen = Promise.withResolvers<void>();
    const waitingSubscribe = Promise.withResolvers<void>();
    waitingSocket.onTextSend = (data) => {
      const frame = JSON.parse(data) as { readonly kind?: unknown };
      if (frame.kind === "open") waitingOpen.resolve();
      if (frame.kind === "subscribe") waitingSubscribe.resolve();
    };

    try {
      waitingSocket.fireOpen();
      await waitingOpen.promise;
      expect(
        sentFramesOfKind(waitingSocket, "open")[0].capabilities,
      ).not.toContain("stream.mux.v1");
      waitingSocket.fireMessage(openAckFrame([], null));
      await waitingSubscribe.promise;
      expect(FakeNativeWebSocket.instances).toHaveLength(2);
      expect(waitingSocket.sentBinary).toHaveLength(0);
      expect(sentFramesOfKind(waitingSocket, "subscribe")).toHaveLength(1);
    } finally {
      waitingStream.close();
      client.close("test-finished");
    }
  });

  it("starts a waiting legacy stream while capability discovery is queued behind the dial gate", async () => {
    const holderCreated = Array.from({ length: GATE_SLOTS }, () =>
      Promise.withResolvers<FakeNativeWebSocket>(),
    );
    let holderIndex = 0;
    class GateHolderWebSocket extends FakeNativeWebSocket {
      constructor(url: string) {
        super(url);
        const waiter = holderCreated[holderIndex];
        holderIndex += 1;
        waiter.resolve(this);
      }
    }
    vi.stubGlobal("WebSocket", GateHolderWebSocket);
    const gateFactory = createWhatwgStreamWebSocketFactory();
    const heldDials = Array.from({ length: GATE_SLOTS }, () =>
      gateFactory.create(HOLDER_URL, "interactive"),
    );
    const holders = await Promise.all(
      holderCreated.map(({ promise }) => promise),
    );
    expect(hostDialGate.stats()).toMatchObject({
      connecting: GATE_SLOTS,
      queued: 0,
    });
    const discoveryDialCheck = Promise.withResolvers<boolean>();
    const discoveryObserverCaptured =
      Promise.withResolvers<StreamDiscoveryObserver>();
    const originalCandidate: unknown = Object.getOwnPropertyDescriptor(
      WsStreamClient.prototype,
      "subscribeForCapabilityDiscovery",
    )?.value;
    type HostDiscoverySubscribe =
      WsStreamClient<HostStreamRpcRegistry>["subscribeForCapabilityDiscovery"];
    const isDiscoverySubscribe = (
      candidate: unknown,
    ): candidate is HostDiscoverySubscribe => typeof candidate === "function";
    if (!isDiscoverySubscribe(originalCandidate)) {
      throw new Error("the discovery subscribe implementation is unavailable");
    }
    const originalDiscoverySubscribe = originalCandidate;
    const discoverySubscribeSpy = vi.spyOn(
      WsStreamClient.prototype,
      "subscribeForCapabilityDiscovery",
    );
    let discoverySubscribeCount = 0;
    const isHostStreamClient = (
      candidate: unknown,
    ): candidate is WsStreamClient<HostStreamRpcRegistry> =>
      candidate instanceof WsStreamClient;
    const isHostStreamMethod = (
      method: string,
    ): method is keyof HostStreamRpcRegistry & string =>
      Object.hasOwn(hostStreamRpcRegistry, method);
    discoverySubscribeSpy.mockImplementation(
      (
        method: string,
        paramsProvider: StreamParamsProvider<
          HostStreamRpcRegistry,
          keyof HostStreamRpcRegistry & string
        >,
        requiredSchemaVersion: SchemaVersion | null,
        observer: StreamDiscoveryObserver,
      ): IStreamSession => {
        discoverySubscribeCount += 1;
        discoveryObserverCaptured.resolve(observer);
        const context: unknown = discoverySubscribeSpy.mock.contexts.at(-1);
        if (!isHostStreamClient(context)) {
          throw new Error(
            "capability discovery did not use the host stream client",
          );
        }
        if (!isHostStreamMethod(method)) {
          throw new Error("capability discovery used an unknown host method");
        }
        const instrumentedObserver: StreamDiscoveryObserver = {
          socketStarted: (hasDialStarted) => {
            observer.socketStarted(() => {
              const started = hasDialStarted();
              discoveryDialCheck.resolve(started);
              return started;
            });
          },
          acknowledged: (capabilities) => observer.acknowledged(capabilities),
          socketEnded: () => observer.socketEnded(),
        };
        return originalDiscoverySubscribe.call(
          context,
          method,
          paramsProvider,
          requiredSchemaVersion,
          instrumentedObserver,
        );
      },
    );

    const target: HostDirectoryEntry = {
      ...mockLocalHostEntry,
      hostId: "discovery-behind-dial-gate",
      version: "2.0.0",
    };
    observeFreshHostInstance(target.hostId);
    const provider = newProvider();
    signIn(provider, USER_A, "token-a");
    const client = await buildFor(
      provider,
      cloudVerdictOf(provider),
      target,
      null,
    );
    let discoverer: IStreamSession | null = null;
    let waitingStream: IStreamSession | null = null;
    let muxStream: IStreamSession | null = null;

    try {
      discoverer = client.subscribe("epic.subscribe", {
        epicId: "epic-discoverer",
      });
      waitingStream = client.subscribe("epic.subscribe", {
        epicId: "epic-waiter",
      });

      const discoveryWasGranted = await discoveryDialCheck.promise;
      expect(discoveryWasGranted).toBe(false);
      const lateDiscoveryObserver = await discoveryObserverCaptured.promise;
      lateDiscoveryObserver.acknowledged(["stream.mux.v1"]);
      expect(hostDialGate.stats()).toMatchObject({
        connecting: GATE_SLOTS,
        queued: 2,
      });
      const actualDiscoverySocketCreated = nextCreatedSocket();
      holders[0]?.fireOpen();
      const discoverySocket = await actualDiscoverySocketCreated;
      const waitingSocketCreated = nextCreatedSocket();
      holders[1]?.fireOpen();
      const waitingSocket = await waitingSocketCreated;
      const waitingOpen = Promise.withResolvers<void>();
      const waitingSubscribe = Promise.withResolvers<void>();
      waitingSocket.onTextSend = (data) => {
        const frame = JSON.parse(data) as { readonly kind?: unknown };
        if (frame.kind === "open") waitingOpen.resolve();
        if (frame.kind === "subscribe") waitingSubscribe.resolve();
      };

      waitingSocket.fireOpen();
      await waitingOpen.promise;
      expect(
        sentFramesOfKind(waitingSocket, "open")[0].capabilities,
      ).not.toContain("stream.mux.v1");
      waitingSocket.fireMessage(openAckFrame([], null));
      await waitingSubscribe.promise;
      expect(discoverySocket.closed).toBeNull();
      expect(waitingSocket.sentBinary).toHaveLength(0);
      expect(sentFramesOfKind(waitingSocket, "subscribe")).toHaveLength(1);
      expect(hostDialGate.stats().connecting).toBe(GATE_SLOTS - 1);

      const muxSocketCreated = nextCreatedSocket();
      muxStream = client.subscribe("epic.subscribe", {
        epicId: "epic-after-late-discovery-ack",
      });
      expect(discoverySubscribeCount).toBe(1);
      const muxSocket = await muxSocketCreated;
      await openMuxAndWaitForSubscription(muxSocket);
      expect(muxSocket.sentBinary).toHaveLength(2);
    } finally {
      discoverySubscribeSpy.mockRestore();
      discoverer?.close();
      waitingStream?.close();
      muxStream?.close();
      client.close("test-finished");
      for (const socket of holders) socket.fireOpen();
      for (const dial of heldDials) dial.close(1000, "test-finished");
    }
  });

  it("re-discovers after the account boundary forgets an in-flight slot", async () => {
    const target: HostDirectoryEntry = {
      ...mockLocalHostEntry,
      hostId: "discovery-forgotten-account",
      version: "2.0.0",
    };
    observeFreshHostInstance(target.hostId);
    const firstSocketCreated = nextCreatedSocket();
    const provider = newProvider();
    signIn(provider, USER_A, "token-a");
    const client = await buildFor(
      provider,
      cloudVerdictOf(provider),
      target,
      null,
    );
    let firstStream: IStreamSession | null = null;
    let nextStream: IStreamSession | null = null;
    try {
      firstStream = client.subscribe("epic.subscribe", {
        epicId: "epic-forgotten-discovery",
      });
      const firstSocket = await firstSocketCreated;
      const firstOpen = waitForTextFrame(firstSocket, "open");
      firstSocket.fireOpen();
      await firstOpen;

      forgetLocalDiscovery();
      const nextSocketCreated = nextCreatedSocket();
      nextStream = client.subscribe("epic.subscribe", {
        epicId: "epic-after-account-boundary",
      });
      const nextSocket = await nextSocketCreated;
      const nextOpen = waitForTextFrame(nextSocket, "open");
      nextSocket.fireOpen();
      await nextOpen;

      expect(nextSocket).not.toBe(firstSocket);
      expect(FakeNativeWebSocket.instances).toHaveLength(2);
      expect(sentFramesOfKind(firstSocket, "open")).toHaveLength(1);
      expect(sentFramesOfKind(nextSocket, "open")).toHaveLength(1);
    } finally {
      firstStream?.close();
      nextStream?.close();
      client.close("test-finished");
    }
  });

  it("falls back pending discovery waiters and re-discovers after a same-user context replacement", async () => {
    const target: HostDirectoryEntry = {
      ...mockLocalHostEntry,
      hostId: "discovery-forgotten-same-user-context",
      version: "2.0.0",
    };
    observeFreshHostInstance(target.hostId);
    const provider = newProvider();
    signIn(provider, USER_A, "token-a");
    const client = await buildDurableFor(
      provider,
      cloudVerdictOf(provider),
      target,
      null,
    );
    let firstStream: IStreamSession | null = null;
    let waitingStream: IStreamSession | null = null;
    let rediscoveredStream: IStreamSession | null = null;
    let muxStream: IStreamSession | null = null;

    let context = createRequestContextFixture({ origin: "renderer" });
    const contextHostClient = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      messenger: new MockHostMessenger<HostRpcRegistry>({
        registry: hostRpcRegistry,
        handlers: {},
        requestId: () => "local-discovery-auth-change",
      }),
      invalidator: { invalidateHostScope: () => undefined },
      requestCoordinator: null,
    });
    contextHostClient.setRequestContext(context);
    const retireContextSessions = createSessionRetirementSweep({
      currentContext: () => context,
      retire: retireAllRemoteSessionsAndDiscovery,
    });
    const unsubscribeAuthChange = contextHostClient.onChange(
      buildRuntimeChangeScopeHandler({
        resetMessenger: () => undefined,
        sweepRetiredSessions: retireContextSessions,
      }),
    );

    try {
      const firstSocketCreated = nextCreatedSocket();
      firstStream = client.subscribe("epic.subscribe", {
        epicId: "epic-old-context-discovery",
      });
      const firstSocket = await firstSocketCreated;
      const firstOpen = waitForTextFrame(firstSocket, "open");
      firstSocket.fireOpen();
      await firstOpen;

      waitingStream = client.subscribe("epic.subscribe", {
        epicId: "epic-old-context-waiter",
      });
      expect(FakeNativeWebSocket.instances).toHaveLength(1);

      const replacementContext = createRequestContextFixture({
        origin: "renderer",
      });
      expect(replacementContext.identity.userId).toBe(context.identity.userId);
      context = replacementContext;
      const waitingSocketCreated = nextCreatedSocket();
      contextHostClient.setRequestContext(replacementContext);

      const waitingSocket = await waitingSocketCreated;
      const waitingOpen = waitForTextFrame(waitingSocket, "open");
      waitingSocket.fireOpen();
      await waitingOpen;
      expect(
        sentFramesOfKind(waitingSocket, "open")[0].capabilities,
      ).not.toContain("stream.mux.v1");
      const waitingSubscribe = waitForTextFrame(waitingSocket, "subscribe");
      waitingSocket.fireMessage(openAckFrame([], null));
      await waitingSubscribe;

      const rediscoverySocketCreated = nextCreatedSocket();
      rediscoveredStream = client.subscribe("epic.subscribe", {
        epicId: "epic-new-context-discovery",
      });
      const rediscoverySocket = await rediscoverySocketCreated;
      const rediscoveryOpen = waitForTextFrame(rediscoverySocket, "open");
      rediscoverySocket.fireOpen();
      await rediscoveryOpen;

      firstSocket.fireMessage(openAckFrame(["stream.mux.v1"], "active"));
      const muxSocketCreated = nextCreatedSocket();
      muxStream = client.subscribe("epic.subscribe", {
        epicId: "epic-after-context-rediscovery",
      });
      expect(muxStream.hasSentOpenRequest()).toBe(false);
      expect(FakeNativeWebSocket.instances).toHaveLength(3);

      const rediscoverySubscribe = waitForTextFrame(
        rediscoverySocket,
        "subscribe",
      );
      rediscoverySocket.fireMessage(openAckFrame(["stream.mux.v1"], "active"));
      await rediscoverySubscribe;

      const muxSocket = await muxSocketCreated;
      await openMuxAndWaitForSubscription(muxSocket);

      expect(waitingSocket).not.toBe(firstSocket);
      expect(rediscoverySocket).not.toBe(firstSocket);
      expect(muxSocket).not.toBe(rediscoverySocket);
      expect(FakeNativeWebSocket.instances).toHaveLength(4);
      expect(firstSocket.closed).toBeNull();
      expect(sentFramesOfKind(waitingSocket, "subscribe")).toHaveLength(1);
      expect(muxSocket.sentBinary).toHaveLength(2);
    } finally {
      unsubscribeAuthChange();
      firstStream?.close();
      waitingStream?.close();
      rediscoveredStream?.close();
      muxStream?.close();
      client.close("test-finished");
    }
  });

  it.each(["restart", "stop"] as const)(
    "handles binary session %s fatal after text ACK and before LOCAL_PONG",
    async (fatalKind) => {
      const target: HostDirectoryEntry = {
        ...mockLocalHostEntry,
        hostId: `fatal-before-local-pong-${fatalKind}`,
        version: "2.0.0",
      };
      observeFreshHostInstance(target.hostId);
      const provider = newProvider();
      signIn(provider, USER_A, "token-a");
      const client = await buildDurableFor(
        provider,
        cloudVerdictOf(provider),
        target,
        null,
      );

      let discoveryStream: IStreamSession | null = null;
      let muxStream: IStreamSession | null = null;
      let assertEvidence: () => void = () => undefined;
      let restoreEvidence: () => void = () => undefined;
      try {
        const discoverySocketCreated = nextCreatedSocket();
        discoveryStream = client.subscribe("epic.subscribe", {
          epicId: `epic-fatal-discovery-${fatalKind}`,
        });
        const discoverySocket = await discoverySocketCreated;
        const discoveryOpen = waitForTextFrame(discoverySocket, "open");
        discoverySocket.fireOpen();
        await discoveryOpen;
        const discoverySubscribe = waitForTextFrame(
          discoverySocket,
          "subscribe",
        );
        discoverySocket.fireMessage(openAckFrame(["stream.mux.v1"], "active"));
        await discoverySubscribe;

        const muxSocketCreated = nextCreatedSocket();
        muxStream = client.subscribe("epic.subscribe", {
          epicId: `epic-fatal-mux-${fatalKind}`,
        });
        const muxSocket = await muxSocketCreated;
        const muxOpen = waitForTextFrame(muxSocket, "open");
        const received = new ChunkReassembler(undefined);
        const logicalMessages: ReassembledMessage[] = [];
        const localPing = Promise.withResolvers<void>();
        const reconnecting = Promise.withResolvers<void>();
        muxStream.onStatusChange((status) => {
          if (status === "reconnecting") reconnecting.resolve();
        });
        muxSocket.onBinarySend = (bytes) => {
          const message = received.accept(decodeMuxFrame(bytes));
          if (message === null) return;
          logicalMessages.push(message);
          if (message.type === MuxFrameType.LOCAL_PING) localPing.resolve();
        };

        muxSocket.fireOpen();
        await muxOpen;
        const muxOpenFrame = sentFramesOfKind(muxSocket, "open")[0];
        expect(muxOpenFrame.capabilities).toContain("stream.mux.v1");
        expect(muxOpenFrame.capabilities).toContain(
          CLIENT_CAPABILITY_FINAL_STOP,
        );

        const hostInstanceId = "host-instance-before-local-pong";
        muxSocket.fireMessage(
          openAckFrameForInstance(["stream.mux.v1"], "active", hostInstanceId),
        );
        await localPing.promise;
        expect(
          logicalMessages.some(({ type }) => type === MuxFrameType.SUBSCRIBE),
        ).toBe(false);

        let details: FatalErrorDetails;
        if (fatalKind === "restart") {
          const restartEvidenceSpy = vi.spyOn(
            transportEvidenceRelay,
            "reportRestartIntent",
          );
          assertEvidence = () => {
            expect(restartEvidenceSpy).toHaveBeenCalledWith(
              target.hostId,
              "restart-before-local-pong",
              null,
            );
          };
          restoreEvidence = () => restartEvidenceSpy.mockRestore();
          details = {
            code: HOST_RESTARTING_FATAL_CODE,
            reason: "host restarting",
            incompatibleMethods: null,
            upgradeGuidance: null,
            retryable: true,
            restartIntent: {
              tombstoneId: "restart-before-local-pong",
              expiresAt: null,
              cause: "update",
            },
          };
        } else {
          const finalStopEvidenceSpy = vi.spyOn(
            transportEvidenceRelay,
            "reportFinalStop",
          );
          assertEvidence = () => {
            expect(finalStopEvidenceSpy).toHaveBeenCalledWith(
              target.hostId,
              hostInstanceId,
            );
          };
          restoreEvidence = () => finalStopEvidenceSpy.mockRestore();
          details = {
            code: HOST_STOPPING_FATAL_CODE,
            reason: "host stopping",
            incompatibleMethods: null,
            upgradeGuidance: null,
            retryable: true,
            finalStop: { hostInstanceId },
          };
        }
        muxSocket.fireMessage(
          encodeMuxFrame({
            type: MuxFrameType.FATAL,
            streamId: SESSION_CONTROL_STREAM_ID,
            seq: 0,
            qos: QosClass.INTERACTIVE,
            chunked: false,
            chunkFirst: false,
            chunkLast: false,
            compressed: false,
            json: null,
            binary: encodeMuxMessageBody({ details }, null),
          }),
        );
        await reconnecting.promise;

        expect(FakeNativeWebSocket.instances).toHaveLength(2);
        expect(logicalMessages.map(({ type }) => type)).toEqual([
          MuxFrameType.LOCAL_PING,
        ]);
        assertEvidence();
      } finally {
        restoreEvidence();
        discoveryStream?.close();
        muxStream?.close();
        client.close("test-finished");
      }
    },
  );

  it("retains discovery across owners and recovery policies for the same host version", async () => {
    const target: HostDirectoryEntry = {
      ...mockLocalHostEntry,
      hostId: "discovery-recovery-policy",
      version: "2.0.0",
    };
    observeFreshHostInstance(target.hostId);
    const provider = newProvider();
    signIn(provider, USER_A, "token-a");

    const discoverySocketCreated = nextCreatedSocket();
    const firstClient = await buildFor(
      provider,
      cloudVerdictOf(provider),
      target,
      null,
    );
    const firstStream = firstClient.subscribe("epic.subscribe", {
      epicId: "epic-discovery",
    });
    const discoverySocket = await discoverySocketCreated;
    const discoveryOpen = Promise.withResolvers<void>();
    const discoverySubscribe = Promise.withResolvers<void>();
    discoverySocket.onTextSend = (data) => {
      const frame = JSON.parse(data) as { readonly kind?: unknown };
      if (frame.kind === "open") discoveryOpen.resolve();
      if (frame.kind === "subscribe") discoverySubscribe.resolve();
    };
    discoverySocket.fireOpen();
    await discoveryOpen.promise;
    expect(
      sentFramesOfKind(discoverySocket, "open")[0].capabilities,
    ).not.toContain("stream.mux.v1");
    discoverySocket.fireMessage(openAckFrame(["stream.mux.v1"], null));
    await discoverySubscribe.promise;
    firstStream.close();
    firstClient.close("test-finished");

    const retainedMuxSocketCreated = nextCreatedSocket();
    const auth: StreamAuthRevalidator = {
      revalidateForReconnect: () => Promise.resolve("network-error"),
    };
    const secondClient = await buildFor(
      provider,
      cloudVerdictOf(provider),
      target,
      auth,
    );
    const secondStream = secondClient.subscribe("epic.subscribe", {
      epicId: "epic-retained-mux",
    });
    const muxSocket = await retainedMuxSocketCreated;
    const muxOpen = waitForTextFrame(muxSocket, "open");
    const muxReader = new ChunkReassembler(undefined);
    const muxPing = Promise.withResolvers<void>();
    const muxSubscribe = Promise.withResolvers<void>();
    muxSocket.onBinarySend = (bytes) => {
      const message = muxReader.accept(decodeMuxFrame(bytes));
      if (message?.type === MuxFrameType.LOCAL_PING) muxPing.resolve();
      if (message?.type === MuxFrameType.SUBSCRIBE) muxSubscribe.resolve();
    };

    try {
      muxSocket.fireOpen();
      await muxOpen;
      expect(sentFramesOfKind(muxSocket, "open")[0].capabilities).toContain(
        "stream.mux.v1",
      );
      muxSocket.fireMessage(openAckFrame(["stream.mux.v1"], null));
      await muxPing.promise;
      muxSocket.fireMessage(
        encodeMuxFrame({
          type: MuxFrameType.LOCAL_PONG,
          streamId: SESSION_CONTROL_STREAM_ID,
          seq: 0,
          qos: QosClass.INTERACTIVE,
          chunked: false,
          chunkFirst: false,
          chunkLast: false,
          compressed: false,
          json: null,
          binary: encodeMuxMessageBody(null, null),
        }),
      );
      await muxSubscribe.promise;
      expect(FakeNativeWebSocket.instances).toHaveLength(2);
      expect(discoverySocket.closed).not.toBeNull();
      expect(muxSocket.sentBinary).toHaveLength(2);
    } finally {
      secondStream.close();
      secondClient.close("test-finished");
    }
  });

  it("invalidates a remembered mux capability when host version or instance changes", async () => {
    const targetV1: HostDirectoryEntry = {
      ...mockLocalHostEntry,
      hostId: "discovery-host-epoch",
      version: "2.0.0",
    };
    observeFreshHostInstance(targetV1.hostId);
    const provider = newProvider();
    signIn(provider, USER_A, "token-a");

    const initialSocketCreated = nextCreatedSocket();
    const initialClient = await buildFor(
      provider,
      cloudVerdictOf(provider),
      targetV1,
      null,
    );
    const initialStream = initialClient.subscribe("epic.subscribe", {
      epicId: "epic-initial",
    });
    const initialSocket = await initialSocketCreated;
    const initialOpen = Promise.withResolvers<void>();
    const initialSubscribe = Promise.withResolvers<void>();
    initialSocket.onTextSend = (data) => {
      const frame = JSON.parse(data) as { readonly kind?: unknown };
      if (frame.kind === "open") initialOpen.resolve();
      if (frame.kind === "subscribe") initialSubscribe.resolve();
    };
    initialSocket.fireOpen();
    await initialOpen.promise;
    initialSocket.fireMessage(openAckFrame(["stream.mux.v1"], null));
    await initialSubscribe.promise;
    initialStream.close();
    initialClient.close("test-finished");

    const targetV2 = { ...targetV1, version: "2.1.0" };
    const versionSocketCreated = nextCreatedSocket();
    const versionClient = await buildFor(
      provider,
      cloudVerdictOf(provider),
      targetV2,
      null,
    );
    const versionStream = versionClient.subscribe("epic.subscribe", {
      epicId: "epic-version-change",
    });
    const versionSocket = await versionSocketCreated;
    const versionOpen = Promise.withResolvers<void>();
    const versionSubscribe = Promise.withResolvers<void>();
    versionSocket.onTextSend = (data) => {
      const frame = JSON.parse(data) as { readonly kind?: unknown };
      if (frame.kind === "open") versionOpen.resolve();
      if (frame.kind === "subscribe") versionSubscribe.resolve();
    };
    versionSocket.fireOpen();
    await versionOpen.promise;
    expect(
      sentFramesOfKind(versionSocket, "open")[0].capabilities,
    ).not.toContain("stream.mux.v1");
    versionSocket.fireMessage(openAckFrame(["stream.mux.v1"], null));
    await versionSubscribe.promise;
    versionStream.close();
    versionClient.close("test-finished");

    observeFreshHostInstance(targetV2.hostId);
    const instanceSocketCreated = nextCreatedSocket();
    const instanceClient = await buildFor(
      provider,
      cloudVerdictOf(provider),
      targetV2,
      null,
    );
    const instanceStream = instanceClient.subscribe("epic.subscribe", {
      epicId: "epic-instance-change",
    });
    const instanceSocket = await instanceSocketCreated;
    const instanceOpen = waitForTextFrame(instanceSocket, "open");

    try {
      instanceSocket.fireOpen();
      await instanceOpen;
      expect(
        sentFramesOfKind(instanceSocket, "open")[0].capabilities,
      ).not.toContain("stream.mux.v1");
      expect(FakeNativeWebSocket.instances).toHaveLength(3);
    } finally {
      instanceStream.close();
      instanceClient.close("test-finished");
    }
  });

  it("re-discovers legacy support after an idle wrapper observes a host restart", async () => {
    const target: HostDirectoryEntry = {
      ...mockLocalHostEntry,
      hostId: "idle-wrapper-host-restart",
      version: "2.0.0",
    };
    observeFreshHostInstance(target.hostId);
    const provider = newProvider();
    signIn(provider, USER_A, "token-a");
    const client = await buildFor(
      provider,
      cloudVerdictOf(provider),
      target,
      null,
    );
    let discovery: IStreamSession | null = null;
    let muxStream: IStreamSession | null = null;
    let replacement: IStreamSession | null = null;
    try {
      const discoverySocketCreated = nextCreatedSocket();
      discovery = client.subscribe("epic.subscribe", {
        epicId: "idle-wrapper-initial-discovery",
      });
      const discoverySocket = await discoverySocketCreated;
      const discoveryOpen = waitForTextFrame(discoverySocket, "open");
      discoverySocket.fireOpen();
      await discoveryOpen;
      const discoverySubscribe = waitForTextFrame(discoverySocket, "subscribe");
      discoverySocket.fireMessage(openAckFrame(["stream.mux.v1"], "active"));
      await discoverySubscribe;

      const muxSocketCreated = nextCreatedSocket();
      muxStream = client.subscribe("epic.subscribe", {
        epicId: "idle-wrapper-initial-mux",
      });
      const muxSocket = await muxSocketCreated;
      await openMuxAndWaitForSubscription(muxSocket);
      expect(client.getMethodSupport("epic.subscribe")).toBe("supported");

      discovery.close();
      discovery = null;
      const muxCloseSent = Promise.withResolvers<void>();
      muxSocket.onBinarySend = (bytes) => {
        if (decodeMuxFrame(bytes).type === MuxFrameType.CLOSE)
          muxCloseSent.resolve();
      };
      muxStream.close();
      muxStream = null;
      await muxCloseSent.promise;
      expect(muxSocket.closed).toBeNull();

      observeFreshHostInstance(target.hostId);
      expect(client.getMethodSupport("worktree.deleteByPath")).toBe(
        "supported",
      );
      expect(
        client.getMethodSchemaVersion("worktree.deleteByPath"),
      ).not.toBeNull();
      const supportSnapshots: Array<{
        support: StreamMethodSupport;
        schema: SchemaVersion | null;
      }> = [];
      const unsubscribe = client.subscribeMethodSupport(() => {
        const support = client.getMethodSupport("worktree.deleteByPath");
        const schema = client.getMethodSchemaVersion("worktree.deleteByPath");
        supportSnapshots.push({ support, schema });
      });
      try {
        const replacementSocketCreated = nextCreatedSocket();
        replacement = client.subscribe("epic.subscribe", {
          epicId: "idle-wrapper-after-restart",
        });
        const replacementSocket = await replacementSocketCreated;
        const replacementOpen = waitForTextFrame(replacementSocket, "open");
        replacementSocket.fireOpen();
        await replacementOpen;
        const openFrame = sentFramesOfKind(replacementSocket, "open")[0];
        expect(openFrame.capabilities).not.toContain("stream.mux.v1");

        const replacementSubscribe = waitForTextFrame(
          replacementSocket,
          "subscribe",
        );
        const newAck = JSON.parse(
          openAckFrame([], "active"),
        ) as HostStreamOpenAckFrame;
        const currentManifest = Object.fromEntries(
          Object.entries(newAck.manifest).filter(
            ([method]) => method !== "worktree.deleteByPath",
          ),
        );
        replacementSocket.fireMessage(
          JSON.stringify({ ...newAck, manifest: currentManifest }),
        );
        await replacementSubscribe;
        expect(client.getMethodSupport("worktree.deleteByPath")).toBe(
          "unsupported",
        );
        expect(
          client.getMethodSchemaVersion("worktree.deleteByPath"),
        ).toBeNull();
        expect(supportSnapshots).toContainEqual({
          support: "unsupported",
          schema: null,
        });
        expect(client.getMethodSupport("epic.subscribe")).toBe("supported");
        expect(client.getMethodSchemaVersion("epic.subscribe")).not.toBeNull();
        expect(sentFramesOfKind(replacementSocket, "subscribe")).toEqual([
          expect.objectContaining({ method: "epic.subscribe" }),
        ]);
      } finally {
        unsubscribe();
      }
    } finally {
      discovery?.close();
      muxStream?.close();
      replacement?.close();
      client.close("test-finished");
    }
  });

  it("acquires a new carrier for a restarted host while the old window still owns its mux", async () => {
    const target: HostDirectoryEntry = {
      ...mockLocalHostEntry,
      hostId: "live-mux-host-restart",
      version: "2.0.0",
    };
    observeFreshHostInstance(target.hostId);
    const provider = newProvider();
    signIn(provider, USER_A, "token-a");

    const firstDiscoveryCreated = nextCreatedSocket();
    const firstClient = await buildFor(
      provider,
      cloudVerdictOf(provider),
      target,
      null,
    );
    const firstDiscoveryStream = firstClient.subscribe("epic.subscribe", {
      epicId: "epic-old-instance-discovery",
    });
    const firstDiscoverySocket = await firstDiscoveryCreated;
    const firstDiscoveryOpen = Promise.withResolvers<void>();
    const firstDiscoverySubscribe = Promise.withResolvers<void>();
    firstDiscoverySocket.onTextSend = (data) => {
      const frame = JSON.parse(data) as { readonly kind?: unknown };
      if (frame.kind === "open") firstDiscoveryOpen.resolve();
      if (frame.kind === "subscribe") firstDiscoverySubscribe.resolve();
    };

    let firstMuxStream: IStreamSession | null = null;
    let nextDiscoveryStream: IStreamSession | null = null;
    let nextMuxStream: IStreamSession | null = null;
    let firstMuxSocket: FakeNativeWebSocket | null = null;
    let nextMuxSocket: FakeNativeWebSocket | null = null;
    let firstMuxBinaryWrites = 0;
    try {
      firstDiscoverySocket.fireOpen();
      await firstDiscoveryOpen.promise;
      firstDiscoverySocket.fireMessage(
        openAckFrame(["stream.mux.v1"], "active"),
      );
      await firstDiscoverySubscribe.promise;

      const firstMuxCreated = nextCreatedSocket();
      firstMuxStream = firstClient.subscribe("epic.subscribe", {
        epicId: "epic-old-instance-mux",
      });
      firstMuxSocket = await firstMuxCreated;
      await openMuxAndWaitForSubscription(firstMuxSocket);
      firstMuxBinaryWrites = firstMuxSocket.sentBinary.length;

      observeFreshHostInstance(target.hostId);
      const nextDiscoveryCreated = nextCreatedSocket();
      nextDiscoveryStream = firstClient.subscribe("epic.subscribe", {
        epicId: "epic-new-instance-discovery",
      });
      const nextDiscoverySocket = await nextDiscoveryCreated;
      const nextDiscoveryOpen = Promise.withResolvers<void>();
      const nextDiscoverySubscribe = Promise.withResolvers<void>();
      nextDiscoverySocket.onTextSend = (data) => {
        const frame = JSON.parse(data) as { readonly kind?: unknown };
        if (frame.kind === "open") nextDiscoveryOpen.resolve();
        if (frame.kind === "subscribe") nextDiscoverySubscribe.resolve();
      };
      nextDiscoverySocket.fireOpen();
      await nextDiscoveryOpen.promise;
      nextDiscoverySocket.fireMessage(
        openAckFrame(["stream.mux.v1"], "active"),
      );
      await nextDiscoverySubscribe.promise;

      const nextMuxCreated = nextCreatedSocket();
      nextMuxStream = firstClient.subscribe("epic.subscribe", {
        epicId: "epic-new-instance-mux",
      });
      nextMuxSocket = await nextMuxCreated;
      await openMuxAndWaitForSubscription(nextMuxSocket);

      expect(nextMuxSocket).not.toBe(firstMuxSocket);
      expect(FakeNativeWebSocket.instances).toHaveLength(4);
      expect(firstMuxSocket.closed).toBeNull();
      expect(firstMuxSocket.sentBinary).toHaveLength(firstMuxBinaryWrites);
      expect(firstMuxStream.hasSentOpenRequest()).toBe(true);
      expect(nextMuxSocket.closed).toBeNull();
      firstClient.close("old-window-released");
      expect(firstMuxSocket.closed).not.toBeNull();
    } finally {
      firstDiscoveryStream.close();
      firstMuxStream?.close();
      nextDiscoveryStream?.close();
      nextMuxStream?.close();
      firstClient.close("test-finished");
    }
  });

  it("replays both durable owners onto the new-generation mux carrier after instance observation", async () => {
    const target: HostDirectoryEntry = {
      ...mockLocalHostEntry,
      hostId: "two-owner-replay-safe-host-restart",
      version: "2.0.0",
    };
    observeFreshHostInstance(target.hostId);
    const provider = newProvider();
    signIn(provider, USER_A, "token-a");
    const firstClient = await buildDurableFor(
      provider,
      cloudVerdictOf(provider),
      target,
      null,
    );
    const secondClient = await buildDurableFor(
      provider,
      cloudVerdictOf(provider),
      target,
      null,
    );

    let firstDiscoveryStream: IStreamSession | null = null;
    let firstOwnerReplayStream: IStreamSession | null = null;
    let secondOwnerReplayStream: IStreamSession | null = null;
    let secondDiscoveryStream: IStreamSession | null = null;
    let initialMuxSocket: FakeNativeWebSocket | null = null;
    let newGenerationMuxSocket: FakeNativeWebSocket | null = null;
    const methodSupportChanges: StreamMethodSupport[] = [];
    const unsubscribeMethodSupport = firstClient.subscribeMethodSupport(() => {
      methodSupportChanges.push(firstClient.getMethodSupport("epic.subscribe"));
    });
    try {
      const initialDiscoverySocketCreated = nextCreatedSocket();
      firstDiscoveryStream = firstClient.subscribe("epic.subscribe", {
        epicId: "epic-two-owner-discovery",
      });
      const initialDiscoverySocket = await initialDiscoverySocketCreated;
      const discoveryOpen = waitForTextFrame(initialDiscoverySocket, "open");
      initialDiscoverySocket.fireOpen();
      await discoveryOpen;
      const discoverySubscribe = waitForTextFrame(
        initialDiscoverySocket,
        "subscribe",
      );
      initialDiscoverySocket.fireMessage(
        openAckFrame(["stream.mux.v1"], "active"),
      );
      await discoverySubscribe;

      const initialMuxSocketCreated = nextCreatedSocket();
      firstOwnerReplayStream = firstClient.subscribe("epic.subscribe", {
        epicId: "epic-owner-one-replay",
      });
      initialMuxSocket = await initialMuxSocketCreated;
      await openMuxAndWaitForSubscription(initialMuxSocket);

      const secondOwnerSubscription = Promise.withResolvers<void>();
      const initialMuxReader = new ChunkReassembler(undefined);
      initialMuxSocket.onBinarySend = (bytes) => {
        const message = initialMuxReader.accept(decodeMuxFrame(bytes));
        if (message?.type === MuxFrameType.SUBSCRIBE)
          secondOwnerSubscription.resolve();
      };
      secondOwnerReplayStream = secondClient.subscribe("epic.subscribe", {
        epicId: "epic-owner-two-replay",
      });
      await secondOwnerSubscription.promise;
      const oldGenerationSubscribeCount = muxMessagesSent(
        initialMuxSocket,
      ).filter(({ type }) => type === MuxFrameType.SUBSCRIBE).length;
      expect(oldGenerationSubscribeCount).toBe(2);
      expect(firstClient.getMethodSupport("epic.subscribe")).toBe("supported");
      expect(FakeNativeWebSocket.instances).toHaveLength(2);

      firstDiscoveryStream.close();
      firstDiscoveryStream = null;
      observeFreshHostInstance(target.hostId);

      const newDiscoverySocketCreated = nextCreatedSocket();
      secondDiscoveryStream = secondClient.subscribe("epic.subscribe", {
        epicId: "epic-owner-two-new-discovery",
      });
      const newDiscoverySocket = await newDiscoverySocketCreated;
      const newDiscoveryOpen = waitForTextFrame(newDiscoverySocket, "open");
      newDiscoverySocket.fireOpen();
      await newDiscoveryOpen;
      const newDiscoverySubscribe = waitForTextFrame(
        newDiscoverySocket,
        "subscribe",
      );
      const newGenerationMuxSocketCreated = nextCreatedSocket();
      newDiscoverySocket.fireMessage(openAckFrame(["stream.mux.v1"], "active"));
      await newDiscoverySubscribe;
      secondDiscoveryStream.close();
      secondDiscoveryStream = null;

      newGenerationMuxSocket = await newGenerationMuxSocketCreated;
      expect(firstClient.getMethodSupport("epic.subscribe")).toBe("unknown");
      expect(methodSupportChanges).toContain("unknown");
      await openMuxAndWaitForSubscriptions(newGenerationMuxSocket, 2);
      expect(firstClient.getMethodSupport("epic.subscribe")).toBe("supported");
      const replayedIds = muxMessagesSent(newGenerationMuxSocket)
        .map(epicIdFromSubscribe)
        .filter((epicId): epicId is string => epicId !== null);
      expect(replayedIds.sort()).toEqual(
        ["epic-owner-one-replay", "epic-owner-two-replay"].sort(),
      );
      expect(FakeNativeWebSocket.instances).toHaveLength(4);
      expect(initialMuxSocket.closed).not.toBeNull();
      expect(
        muxMessagesSent(initialMuxSocket).filter(
          ({ type }) => type === MuxFrameType.SUBSCRIBE,
        ),
      ).toHaveLength(oldGenerationSubscribeCount);
      expect(newGenerationMuxSocket.closed).toBeNull();
    } finally {
      unsubscribeMethodSupport();
      firstDiscoveryStream?.close();
      firstOwnerReplayStream?.close();
      secondOwnerReplayStream?.close();
      secondDiscoveryStream?.close();
      firstClient.close("test-finished");
      secondClient.close("test-finished");
    }
  });

  it("reconnects a durable owner directly through legacy when the new generation lacks mux", async () => {
    const target: HostDirectoryEntry = {
      ...mockLocalHostEntry,
      hostId: "two-owner-legacy-host-restart",
      version: "2.0.0",
    };
    observeFreshHostInstance(target.hostId);
    const provider = newProvider();
    signIn(provider, USER_A, "token-a");
    const firstClient = await buildDurableFor(
      provider,
      cloudVerdictOf(provider),
      target,
      null,
    );
    const secondClient = await buildDurableFor(
      provider,
      cloudVerdictOf(provider),
      target,
      null,
    );

    let firstDiscoveryStream: IStreamSession | null = null;
    let firstOwnerReplayStream: IStreamSession | null = null;
    let secondDiscoveryStream: IStreamSession | null = null;
    let initialMuxSocket: FakeNativeWebSocket | null = null;
    let replacementLegacySocket: FakeNativeWebSocket | null = null;
    try {
      const initialDiscoveryCreated = nextCreatedSocket();
      firstDiscoveryStream = firstClient.subscribe("epic.subscribe", {
        epicId: "epic-legacy-generation-discovery-initial",
      });
      const initialDiscoverySocket = await initialDiscoveryCreated;
      const initialOpen = waitForTextFrame(initialDiscoverySocket, "open");
      initialDiscoverySocket.fireOpen();
      await initialOpen;
      const initialSubscribe = waitForTextFrame(
        initialDiscoverySocket,
        "subscribe",
      );
      initialDiscoverySocket.fireMessage(
        openAckFrame(["stream.mux.v1"], "active"),
      );
      await initialSubscribe;

      const initialMuxCreated = nextCreatedSocket();
      firstOwnerReplayStream = firstClient.subscribe("epic.subscribe", {
        epicId: "epic-legacy-generation-owner-one",
      });
      initialMuxSocket = await initialMuxCreated;
      await openMuxAndWaitForSubscription(initialMuxSocket);
      expect(
        muxMessagesSent(initialMuxSocket)
          .map(epicIdFromSubscribe)
          .filter((epicId): epicId is string => epicId !== null),
      ).toEqual(["epic-legacy-generation-owner-one"]);

      firstDiscoveryStream.close();
      firstDiscoveryStream = null;
      observeFreshHostInstance(target.hostId);

      const newDiscoveryCreated = nextCreatedSocket();
      secondDiscoveryStream = secondClient.subscribe("epic.subscribe", {
        epicId: "epic-legacy-generation-discovery-next",
      });
      const newDiscoverySocket = await newDiscoveryCreated;
      const discoveryOpen = waitForTextFrame(newDiscoverySocket, "open");
      newDiscoverySocket.fireOpen();
      await discoveryOpen;
      const discoverySubscribe = waitForTextFrame(
        newDiscoverySocket,
        "subscribe",
      );
      const replacementLegacyCreated = nextCreatedSocket();
      newDiscoverySocket.fireMessage(openAckFrame([], "active"));
      await discoverySubscribe;

      replacementLegacySocket = await replacementLegacyCreated;
      const replacementOpen = waitForTextFrame(replacementLegacySocket, "open");
      replacementLegacySocket.fireOpen();
      await replacementOpen;
      expect(
        sentFramesOfKind(replacementLegacySocket, "open")[0].capabilities,
      ).not.toContain("stream.mux.v1");
      const replacementSubscribe = waitForTextFrame(
        replacementLegacySocket,
        "subscribe",
      );
      replacementLegacySocket.fireMessage(openAckFrame([], "active"));
      await replacementSubscribe;
      expect(
        sentFramesOfKind(replacementLegacySocket, "subscribe"),
      ).toHaveLength(1);
      expect(
        sentFramesOfKind(replacementLegacySocket, "subscribe")[0].params,
      ).toEqual({ epicId: "epic-legacy-generation-owner-one" });
      expect(
        sentFramesOfKind(newDiscoverySocket, "open")[0].capabilities,
      ).not.toContain("stream.mux.v1");
      expect(FakeNativeWebSocket.instances).toHaveLength(4);
      expect(initialMuxSocket.closed).not.toBeNull();
      expect(replacementLegacySocket.closed).toBeNull();
    } finally {
      firstDiscoveryStream?.close();
      firstOwnerReplayStream?.close();
      secondDiscoveryStream?.close();
      firstClient.close("test-finished");
      secondClient.close("test-finished");
    }
  });

  it("delivers an admitted one-shot result on its original mux after an endpoint-only move", async () => {
    const target: HostDirectoryEntry = {
      ...mockLocalHostEntry,
      hostId: "one-shot-endpoint-move-host",
      version: "2.0.0",
    };
    observeFreshHostInstance(target.hostId);
    const instanceBeforeMove = processReleasedHosts.currentInstance(
      target.hostId,
    );
    const provider = newProvider();
    signIn(provider, USER_A, "token-a");
    const initialUrl = target.websocketUrl;
    if (initialUrl === null)
      throw new Error("the endpoint-only move fixture needs a websocket URL");
    let websocketUrl = initialUrl;
    const client = await buildForWithWakeEligibility(
      provider,
      cloudVerdictOf(provider),
      target,
      {
        auth: null,
        proactiveWakeEligible: false,
        endpointUrl: () => websocketUrl,
      },
    );

    let discoveryStream: IStreamSession | null = null;
    let oneShot: IStreamSession | null = null;
    let newWork: IStreamSession | null = null;
    let originalMuxSocket: FakeNativeWebSocket | null = null;
    try {
      const discoverySocketCreated = nextCreatedSocket();
      discoveryStream = client.subscribe("worktree.deleteByPath", {
        worktreePath: "/tmp/window-mux/endpoint-discovery",
        scripts: null,
        stopOwners: false,
      });
      const discoverySocket = await discoverySocketCreated;
      const discoveryOpen = waitForTextFrame(discoverySocket, "open");
      discoverySocket.fireOpen();
      await discoveryOpen;
      const discoverySubscribe = waitForTextFrame(discoverySocket, "subscribe");
      discoverySocket.fireMessage(openAckFrame(["stream.mux.v1"], "active"));
      await discoverySubscribe;

      const originalMuxSocketCreated = nextCreatedSocket();
      oneShot = client.subscribe("worktree.deleteByPath", {
        worktreePath: "/tmp/window-mux/endpoint-one-shot",
        scripts: null,
        stopOwners: false,
      });
      originalMuxSocket = await originalMuxSocketCreated;
      await openMuxAndWaitForSubscription(originalMuxSocket);
      expect(oneShot.hasSentOpenRequest()).toBe(true);
      expect(sentFramesOfKind(originalMuxSocket, "open")[0].token).toBe(
        HOST_TOKEN_A,
      );
      const originalSubscribe = muxMessagesSent(originalMuxSocket).find(
        ({ type }) => type === MuxFrameType.SUBSCRIBE,
      );
      if (originalSubscribe === undefined)
        throw new Error("the original mux did not receive its subscription");

      const delivered = Promise.withResolvers<void>();
      const receivedFrames: unknown[] = [];
      oneShot.onServerFrame((frame) => {
        receivedFrames.push(frame);
        delivered.resolve();
      });
      const originalWrites = originalMuxSocket.sentBinary.length;
      const movedUrl = new URL(initialUrl);
      movedUrl.port = movedUrl.port === "4765" ? "4766" : "4765";
      websocketUrl = movedUrl.toString();

      const replacementMuxSocketCreated = nextCreatedSocket();
      newWork = client.subscribe("worktree.deleteByPath", {
        worktreePath: "/tmp/window-mux/endpoint-new-work",
        scripts: null,
        stopOwners: false,
      });
      const replacementMuxSocket = await replacementMuxSocketCreated;
      await openMuxAndWaitForSubscription(replacementMuxSocket);

      expect(processReleasedHosts.currentInstance(target.hostId)).toBe(
        instanceBeforeMove,
      );
      expect(replacementMuxSocket).not.toBe(originalMuxSocket);
      expect(originalMuxSocket.closed).toBeNull();
      expect(originalMuxSocket.sentBinary).toHaveLength(originalWrites);
      expect(
        muxMessagesSent(replacementMuxSocket)
          .map(worktreePathFromSubscribe)
          .filter((path): path is string => path !== null),
      ).toEqual(["/tmp/window-mux/endpoint-new-work"]);

      originalMuxSocket.fireMessage(
        encodeHostMuxMessage(
          MuxFrameType.STREAM_FRAME,
          originalSubscribe.streamId,
          0,
          { kind: "complete", deleted: true, hasBinaryPayload: false },
        ),
      );
      await delivered.promise;
      expect(receivedFrames).toEqual([
        { kind: "complete", deleted: true, hasBinaryPayload: false },
      ]);
      expect(
        muxMessagesSent(originalMuxSocket)
          .map(worktreePathFromSubscribe)
          .filter((path): path is string => path !== null),
      ).toEqual(["/tmp/window-mux/endpoint-one-shot"]);
    } finally {
      discoveryStream?.close();
      oneShot?.close();
      newWork?.close();
      client.close("test-finished");
    }
  });

  it("delivers one admitted result after another owner's A-to-B-to-A endpoint move", async () => {
    const target: HostDirectoryEntry = {
      ...mockLocalHostEntry,
      hostId: "one-shot-endpoint-return-host",
      version: "2.0.0",
    };
    observeFreshHostInstance(target.hostId);
    const instanceAtA = processReleasedHosts.currentInstance(target.hostId);
    const provider = newProvider();
    signIn(provider, USER_A, "token-a");
    const endpointA = target.websocketUrl;
    if (endpointA === null)
      throw new Error("the endpoint-return fixture needs a websocket URL");
    let websocketUrl = endpointA;
    const ownerA = await buildForWithWakeEligibility(
      provider,
      cloudVerdictOf(provider),
      target,
      {
        auth: null,
        proactiveWakeEligible: false,
        endpointUrl: () => websocketUrl,
      },
    );

    let ownerB: IHostStreamClient<HostStreamRpcRegistry> | null = null;
    let discoveryStream: IStreamSession | null = null;
    let admittedDelete: IStreamSession | null = null;
    let ownerBWork: IStreamSession | null = null;
    let originalMuxSocket: FakeNativeWebSocket | null = null;
    let ownerBMuxSocket: FakeNativeWebSocket | null = null;
    try {
      const discoverySocketCreated = nextCreatedSocket();
      discoveryStream = ownerA.subscribe("worktree.deleteByPath", {
        worktreePath: "/tmp/window-mux/endpoint-return-discovery",
        scripts: null,
        stopOwners: false,
      });
      const discoverySocket = await discoverySocketCreated;
      const discoveryOpen = waitForTextFrame(discoverySocket, "open");
      discoverySocket.fireOpen();
      await discoveryOpen;
      const discoverySubscribe = waitForTextFrame(discoverySocket, "subscribe");
      discoverySocket.fireMessage(openAckFrame(["stream.mux.v1"], "active"));
      await discoverySubscribe;

      const originalMuxSocketCreated = nextCreatedSocket();
      admittedDelete = ownerA.subscribe("worktree.deleteByPath", {
        worktreePath: "/tmp/window-mux/endpoint-return-original",
        scripts: null,
        stopOwners: false,
      });
      originalMuxSocket = await originalMuxSocketCreated;
      await openMuxAndWaitForSubscriptionsWithCapabilities(
        originalMuxSocket,
        1,
        [
          "stream.mux.v1",
          STREAM_CAPABILITY_CLOUD_VERDICT_UPDATE,
          STREAM_CAPABILITY_CREDENTIAL_UPDATE,
        ],
      );
      expect(admittedDelete.hasSentOpenRequest()).toBe(true);
      expect(sentFramesOfKind(originalMuxSocket, "open")[0].token).toBe(
        HOST_TOKEN_A,
      );
      const originalSubscribe = muxMessagesSent(originalMuxSocket).find(
        ({ type }) => type === MuxFrameType.SUBSCRIBE,
      );
      if (originalSubscribe === undefined)
        throw new Error("the admitted delete was not sent on endpoint A");

      ownerB = await buildForWithWakeEligibility(
        provider,
        cloudVerdictOf(provider),
        target,
        {
          auth: null,
          proactiveWakeEligible: false,
          endpointUrl: () => websocketUrl,
        },
      );

      const receivedFrames: unknown[] = [];
      const delivered = Promise.withResolvers<void>();
      admittedDelete.onServerFrame((frame) => {
        receivedFrames.push(frame);
        delivered.resolve();
      });
      const endpointBUrl = new URL(endpointA);
      endpointBUrl.port = endpointBUrl.port === "4765" ? "4766" : "4765";
      websocketUrl = endpointBUrl.toString();
      const ownerBMuxSocketCreated = nextCreatedSocket();
      ownerBWork = ownerB.subscribe("worktree.deleteByPath", {
        worktreePath: "/tmp/window-mux/endpoint-return-owner-b",
        scripts: null,
        stopOwners: false,
      });
      ownerBMuxSocket = await ownerBMuxSocketCreated;
      await openMuxAndWaitForSubscription(ownerBMuxSocket);

      expect(ownerBMuxSocket).not.toBe(originalMuxSocket);
      expect(sentFramesOfKind(ownerBMuxSocket, "open")[0].token).toBe(
        HOST_TOKEN_A,
      );
      expect(new URL(ownerBMuxSocket.url).port).toBe(endpointBUrl.port);
      expect(originalMuxSocket.closed).toBeNull();
      expect(
        muxMessagesSent(ownerBMuxSocket)
          .map(worktreePathFromSubscribe)
          .filter((path): path is string => path !== null),
      ).toEqual(["/tmp/window-mux/endpoint-return-owner-b"]);
      expect(
        muxMessagesSent(originalMuxSocket)
          .map(worktreePathFromSubscribe)
          .filter((path): path is string => path !== null),
      ).toEqual(["/tmp/window-mux/endpoint-return-original"]);

      websocketUrl = endpointA;
      expect(processReleasedHosts.currentInstance(target.hostId)).toBe(
        instanceAtA,
      );
      originalMuxSocket.fireMessage(
        encodeHostMuxMessage(
          MuxFrameType.STREAM_FRAME,
          originalSubscribe.streamId,
          0,
          { kind: "complete", deleted: true, hasBinaryPayload: false },
        ),
      );
      await delivered.promise;
      expect(receivedFrames).toEqual([
        { kind: "complete", deleted: true, hasBinaryPayload: false },
      ]);
      expect(FakeNativeWebSocket.instances).toHaveLength(3);
      expect(
        muxMessagesSent(originalMuxSocket)
          .map(worktreePathFromSubscribe)
          .filter((path): path is string => path !== null),
      ).toEqual(["/tmp/window-mux/endpoint-return-original"]);
    } finally {
      discoveryStream?.close();
      admittedDelete?.close();
      ownerBWork?.close();
      ownerB?.close("test-finished");
      ownerA.close("test-finished");
    }
  });

  it("closes an unsent subscription when another owner supersedes its mux", async () => {
    const target: HostDirectoryEntry = {
      ...mockLocalHostEntry,
      hostId: "unsent-subscribe-endpoint-retirement",
      version: "2.0.0",
    };
    observeFreshHostInstance(target.hostId);
    const provider = newProvider();
    signIn(provider, USER_A, "token-a");
    const endpointA = target.websocketUrl;
    if (endpointA === null)
      throw new Error("the stale-subscribe fixture needs a websocket URL");
    let websocketUrl = endpointA;
    const ownerA = await buildForWithWakeEligibility(
      provider,
      cloudVerdictOf(provider),
      target,
      {
        auth: null,
        proactiveWakeEligible: false,
        endpointUrl: () => websocketUrl,
      },
    );
    const ownerB = await buildForWithWakeEligibility(
      provider,
      cloudVerdictOf(provider),
      target,
      {
        auth: null,
        proactiveWakeEligible: false,
        endpointUrl: () => websocketUrl,
      },
    );
    let discovery: IStreamSession | null = null;
    let firstStream: IStreamSession | null = null;
    let staleStream: IStreamSession | null = null;
    let ownerBStream: IStreamSession | null = null;
    try {
      const discoverySocketCreated = nextCreatedSocket();
      discovery = ownerA.subscribe("worktree.deleteByPath", {
        worktreePath: "/tmp/window-mux/unsent-subscribe-discovery",
        scripts: null,
        stopOwners: false,
      });
      const discoverySocket = await discoverySocketCreated;
      const discoveryOpen = waitForTextFrame(discoverySocket, "open");
      discoverySocket.fireOpen();
      await discoveryOpen;
      const discoverySubscribe = waitForTextFrame(discoverySocket, "subscribe");
      discoverySocket.fireMessage(openAckFrame(["stream.mux.v1"], "active"));
      await discoverySubscribe;

      const originalMuxCreated = nextCreatedSocket();
      firstStream = ownerA.subscribe("worktree.deleteByPath", {
        worktreePath: "/tmp/window-mux/unsent-subscribe-existing",
        scripts: null,
        stopOwners: false,
      });
      const originalMux = await originalMuxCreated;
      await openMuxAndWaitForSubscription(originalMux);
      const originalSubscribe = muxMessagesSent(originalMux).find(
        ({ type }) => type === MuxFrameType.SUBSCRIBE,
      );
      if (originalSubscribe === undefined)
        throw new Error("the original delete was not sent on endpoint A");
      const originalStarted = Promise.withResolvers<void>();
      const originalResult = Promise.withResolvers<void>();
      const originalResults: unknown[] = [];
      firstStream.onServerFrame((frame) => {
        originalResults.push(frame);
        (frame.kind === "started" ? originalStarted : originalResult).resolve();
      });
      originalMux.fireMessage(
        encodeHostMuxMessage(
          MuxFrameType.STREAM_FRAME,
          originalSubscribe.streamId,
          0,
          { kind: "started", hasTeardown: false, hasBinaryPayload: false },
        ),
      );
      await originalStarted.promise;

      // A question leaves in the call that asks it, unless a long message is on
      // its way: that one takes turns, so the question waits for its own.
      firstStream.sendClientFrame(
        { kind: "ping", hasBinaryPayload: true },
        new Uint8Array(4 * BULK_CHUNK_SIZE_BYTES),
      );
      staleStream = ownerA.subscribe("worktree.deleteByPath", {
        worktreePath: "/tmp/window-mux/unsent-subscribe-stale",
        scripts: null,
        stopOwners: false,
      });
      const staleClosed = Promise.withResolvers<{
        status: StreamConnectionStatus;
        reason: StreamCloseReason | null;
      }>();
      let closedCount = 0;
      staleStream.onStatusChange((status, reason) => {
        if (status === "closed") {
          closedCount += 1;
          staleClosed.resolve({ status, reason });
        }
      });
      expect(staleStream.hasSentOpenRequest()).toBe(false);
      // Closed while it waits: neither it nor its end may be written.
      const abandoned = ownerA.subscribe("worktree.deleteByPath", {
        worktreePath: "/tmp/window-mux/unsent-subscribe-abandoned",
        scripts: null,
        stopOwners: false,
      });
      expect(abandoned.hasSentOpenRequest()).toBe(false);
      abandoned.close();

      const movedUrl = new URL(endpointA);
      movedUrl.port = movedUrl.port === "4765" ? "4766" : "4765";
      websocketUrl = movedUrl.toString();
      const ownerBMuxCreated = nextCreatedSocket();
      ownerBStream = ownerB.subscribe("worktree.deleteByPath", {
        worktreePath: "/tmp/window-mux/unsent-subscribe-owner-b",
        scripts: null,
        stopOwners: false,
      });
      const ownerBMux = await ownerBMuxCreated;
      await openMuxAndWaitForSubscription(ownerBMux);
      expect(new URL(ownerBMux.url).port).toBe(movedUrl.port);

      const closed = await staleClosed.promise;
      expect(closed.status).toBe("closed");
      expect(closed.reason).toMatchObject({
        kind: "fatalError",
        details: { code: "CLIENT_CLOSED" },
      });
      expect(closedCount).toBe(1);
      expect(staleStream.hasSentOpenRequest()).toBe(false);
      expect(
        muxMessagesSent(ownerBMux)
          .map(worktreePathFromSubscribe)
          .filter((path): path is string => path !== null),
      ).toEqual(["/tmp/window-mux/unsent-subscribe-owner-b"]);
      expect(
        muxMessagesSent(originalMux)
          .map(worktreePathFromSubscribe)
          .filter((path): path is string => path !== null),
      ).toEqual(["/tmp/window-mux/unsent-subscribe-existing"]);
      expect(FakeNativeWebSocket.instances).toHaveLength(3);

      websocketUrl = endpointA;
      originalMux.fireMessage(
        encodeHostMuxMessage(
          MuxFrameType.STREAM_FRAME,
          originalSubscribe.streamId,
          1,
          { kind: "complete", deleted: true, hasBinaryPayload: false },
        ),
      );
      await originalResult.promise;
      expect(originalResults).toEqual([
        { kind: "started", hasTeardown: false, hasBinaryPayload: false },
        { kind: "complete", deleted: true, hasBinaryPayload: false },
      ]);
      expect(
        muxMessagesSent(originalMux).filter(
          ({ type }) => type === MuxFrameType.CLOSE,
        ),
      ).toEqual([]);
    } finally {
      discovery?.close();
      firstStream?.close();
      staleStream?.close();
      ownerBStream?.close();
      ownerA.close("test-finished");
      ownerB.close("test-finished");
    }
  });

  it("drops a queued credential rotation and sends one cloud demotion on retirement", async () => {
    const target: HostDirectoryEntry = {
      ...mockLocalHostEntry,
      hostId: "one-shot-endpoint-return-control-sequence",
      version: "2.0.0",
    };
    observeFreshHostInstance(target.hostId);
    const provider = newProvider();
    signIn(provider, USER_A, "token-a");
    const cloudVerdict = (): boolean => true;
    const endpointA = target.websocketUrl;
    if (endpointA === null)
      throw new Error("the control-sequence fixture needs a websocket URL");
    let websocketUrl = endpointA;
    const ownerA = await buildForWithWakeEligibility(
      provider,
      cloudVerdict,
      target,
      {
        auth: null,
        proactiveWakeEligible: false,
        endpointUrl: () => websocketUrl,
      },
    );
    let ownerB: IHostStreamClient<HostStreamRpcRegistry> | null = null;
    let discovery: IStreamSession | null = null;
    let admittedDelete: IStreamSession | null = null;
    let ownerBWork: IStreamSession | null = null;
    let originalMux: FakeNativeWebSocket | null = null;
    try {
      const discoverySocketCreated = nextCreatedSocket();
      discovery = ownerA.subscribe("worktree.deleteByPath", {
        worktreePath: "/tmp/window-mux/control-discovery",
        scripts: null,
        stopOwners: false,
      });
      const discoverySocket = await discoverySocketCreated;
      const discoveryOpen = waitForTextFrame(discoverySocket, "open");
      discoverySocket.fireOpen();
      await discoveryOpen;
      const discoverySubscribe = waitForTextFrame(discoverySocket, "subscribe");
      discoverySocket.fireMessage(openAckFrame(["stream.mux.v1"], "active"));
      await discoverySubscribe;

      const originalMuxCreated = nextCreatedSocket();
      admittedDelete = ownerA.subscribe("worktree.deleteByPath", {
        worktreePath: "/tmp/window-mux/control-original",
        scripts: null,
        stopOwners: false,
      });
      originalMux = await originalMuxCreated;
      await openMuxAndWaitForSubscriptionsWithCapabilities(originalMux, 1, [
        "stream.mux.v1",
        STREAM_CAPABILITY_CLOUD_VERDICT_UPDATE,
        STREAM_CAPABILITY_CREDENTIAL_UPDATE,
      ]);
      const originalSubscribe = muxMessagesSent(originalMux).find(
        ({ type }) => type === MuxFrameType.SUBSCRIBE,
      );
      if (originalSubscribe === undefined)
        throw new Error("the admitted delete was not sent on endpoint A");

      ownerB = await buildForWithWakeEligibility(
        provider,
        cloudVerdict,
        target,
        {
          auth: null,
          proactiveWakeEligible: false,
          endpointUrl: () => websocketUrl,
        },
      );
      const postReadyReader = new ChunkReassembler(undefined);
      const demotionSent = Promise.withResolvers<void>();
      const postReadyMessages: ReassembledMessage[] = [];
      originalMux.onBinarySend = (bytes) => {
        const message = postReadyReader.accept(decodeMuxFrame(bytes));
        if (message === null) return;
        postReadyMessages.push(message);
        if (message.type === MuxFrameType.CLOUD_VERDICT_UPDATE)
          demotionSent.resolve();
      };

      ownerA.notifyBearerRotated();
      ownerA.notifyCloudVerdictChanged();
      const endpointB = new URL(endpointA);
      endpointB.port = endpointB.port === "4765" ? "4766" : "4765";
      websocketUrl = endpointB.toString();
      const ownerBMuxCreated = nextCreatedSocket();
      ownerBWork = ownerB.subscribe("worktree.deleteByPath", {
        worktreePath: "/tmp/window-mux/control-owner-b",
        scripts: null,
        stopOwners: false,
      });
      const ownerBMux = await ownerBMuxCreated;
      await openMuxAndWaitForSubscription(ownerBMux);
      expect(originalMux.closed).toBeNull();
      expect(
        postReadyMessages.some(
          ({ type }) => type === MuxFrameType.CREDENTIAL_UPDATE,
        ),
      ).toBe(false);

      websocketUrl = endpointA;
      await demotionSent.promise;
      const controlFrames = originalMux.sentBinary
        .map(decodeMuxFrame)
        .filter(({ streamId }) => streamId === SESSION_CONTROL_STREAM_ID);
      const controlTypes = controlFrames.map(({ type }) => type);
      expect(controlTypes).not.toContain(MuxFrameType.CREDENTIAL_UPDATE);
      expect(
        postReadyMessages.filter(
          ({ type }) => type === MuxFrameType.CLOUD_VERDICT_UPDATE,
        ),
      ).toEqual([
        expect.objectContaining({
          type: MuxFrameType.CLOUD_VERDICT_UPDATE,
          json: { cloudAuthorized: false },
        }),
      ]);
      const verdictIndex = controlTypes.indexOf(
        MuxFrameType.CLOUD_VERDICT_UPDATE,
      );
      expect(verdictIndex).toBeGreaterThan(0);
      const verdict = controlFrames[verdictIndex];
      const previousControl = controlFrames[verdictIndex - 1];
      expect(verdict.seq).toBe(previousControl.seq + 1);

      const received: unknown[] = [];
      const delivered = Promise.withResolvers<void>();
      admittedDelete.onServerFrame((frame) => {
        received.push(frame);
        delivered.resolve();
      });
      originalMux.fireMessage(
        encodeHostMuxMessage(
          MuxFrameType.STREAM_FRAME,
          originalSubscribe.streamId,
          0,
          { kind: "complete", deleted: true, hasBinaryPayload: false },
        ),
      );
      await delivered.promise;
      expect(received).toEqual([
        { kind: "complete", deleted: true, hasBinaryPayload: false },
      ]);
    } finally {
      discovery?.close();
      admittedDelete?.close();
      ownerBWork?.close();
      ownerB?.close("test-finished");
      ownerA.close("test-finished");
    }
  });

  it("writes a frame sent before its host moved, withholds one sent after, and replenishes credits for retired bulk frames", async () => {
    const target: HostDirectoryEntry = {
      ...mockLocalHostEntry,
      hostId: "mux-local-seal-close-race",
      version: "2.0.0",
    };
    observeFreshHostInstance(target.hostId);
    const provider = newProvider();
    signIn(provider, USER_A, "token-a");
    let cloudAuthorized = true;
    const cloudVerdict = (): boolean => cloudAuthorized;
    const endpointA = target.websocketUrl;
    if (endpointA === null)
      throw new Error("the local-seal fixture needs a websocket URL");
    let websocketUrl = endpointA;
    const client = await buildForWithWakeEligibility(
      provider,
      cloudVerdict,
      target,
      {
        auth: null,
        proactiveWakeEligible: false,
        endpointUrl: () => websocketUrl,
      },
    );
    let discovery: IStreamSession | null = null;
    let retiredStream: IStreamSession | null = null;
    let siblingStream: IStreamSession | null = null;
    let closedAtOnce: IStreamSession | null = null;
    try {
      const discoverySocketCreated = nextCreatedSocket();
      discovery = client.subscribe("worktree.deleteByPath", {
        worktreePath: "/tmp/window-mux/local-seal-discovery",
        scripts: null,
        stopOwners: false,
      });
      const discoverySocket = await discoverySocketCreated;
      const discoveryOpen = waitForTextFrame(discoverySocket, "open");
      discoverySocket.fireOpen();
      await discoveryOpen;
      const discoverySubscribe = waitForTextFrame(discoverySocket, "subscribe");
      discoverySocket.fireMessage(openAckFrame(["stream.mux.v1"], "active"));
      await discoverySubscribe;

      const muxSocketCreated = nextCreatedSocket();
      retiredStream = client.subscribe("worktree.deleteByPath", {
        worktreePath: "/tmp/window-mux/local-seal-retired",
        scripts: null,
        stopOwners: false,
      });
      siblingStream = client.subscribe("worktree.deleteByPath", {
        worktreePath: "/tmp/window-mux/local-seal-sibling",
        scripts: null,
        stopOwners: false,
      });
      const muxSocket = await muxSocketCreated;
      await openMuxAndWaitForSubscriptionsWithCapabilities(muxSocket, 2, [
        "stream.mux.v1",
        STREAM_CAPABILITY_CLOUD_VERDICT_UPDATE,
      ]);
      expect(retiredStream.hasSentOpenRequest()).toBe(true);
      expect(siblingStream.hasSentOpenRequest()).toBe(true);
      const subscribeMessages = muxMessagesSent(muxSocket).filter(
        ({ type }) => type === MuxFrameType.SUBSCRIBE,
      );
      const retiredSubscribe = subscribeMessages.find(
        (message) =>
          worktreePathFromSubscribe(message) ===
          "/tmp/window-mux/local-seal-retired",
      );
      const siblingSubscribe = subscribeMessages.find(
        (message) =>
          worktreePathFromSubscribe(message) ===
          "/tmp/window-mux/local-seal-sibling",
      );
      if (retiredSubscribe === undefined || siblingSubscribe === undefined)
        throw new Error("the mux did not send both admitted deletes");

      const retiredFrames: unknown[] = [];
      const initialHostFrame = Promise.withResolvers<void>();
      retiredStream.onServerFrame((frame) => {
        retiredFrames.push(frame);
        initialHostFrame.resolve();
      });
      const siblingFrames: unknown[] = [];
      const siblingStarted = Promise.withResolvers<void>();
      const siblingResult = Promise.withResolvers<void>();
      siblingStream.onServerFrame((frame) => {
        siblingFrames.push(frame);
        (frame.kind === "started" ? siblingStarted : siblingResult).resolve();
      });
      const creditSent = Promise.withResolvers<void>();
      const verdictSent = Promise.withResolvers<void>();
      const siblingClosed = Promise.withResolvers<void>();
      muxSocket.onBinarySend = (bytes) => {
        const frame = decodeMuxFrame(bytes);
        if (
          frame.streamId === SESSION_CONTROL_STREAM_ID &&
          frame.type === MuxFrameType.CREDIT
        ) {
          creditSent.resolve();
        }
        if (
          frame.streamId === SESSION_CONTROL_STREAM_ID &&
          frame.type === MuxFrameType.CLOUD_VERDICT_UPDATE
        ) {
          verdictSent.resolve();
        }
        if (
          frame.streamId === siblingSubscribe.streamId &&
          frame.type === MuxFrameType.CLOSE
        ) {
          siblingClosed.resolve();
        }
      };
      const writesOf = (streamId: number) =>
        muxSocket.sentBinary
          .map(decodeMuxFrame)
          .filter((frame) => frame.streamId === streamId)
          .map(({ type, seq }) => ({ type, seq }));

      for (const { streamId } of [retiredSubscribe, siblingSubscribe]) {
        muxSocket.fireMessage(
          encodeHostMuxMessage(MuxFrameType.STREAM_FRAME, streamId, 0, {
            kind: "started",
            hasTeardown: false,
            hasBinaryPayload: false,
          }),
        );
      }
      await Promise.all([initialHostFrame.promise, siblingStarted.promise]);

      retiredStream.sendClientFrame(
        { kind: "ping", hasBinaryPayload: false },
        null,
      );
      retiredStream.close();
      closedAtOnce = client.subscribe("worktree.deleteByPath", {
        worktreePath: "/tmp/window-mux/local-seal-closed-at-once",
        scripts: null,
        stopOwners: false,
      });
      expect(closedAtOnce.hasSentOpenRequest()).toBe(true);
      closedAtOnce.close();
      const movedUrl = new URL(endpointA);
      movedUrl.port = movedUrl.port === "4765" ? "4766" : "4765";
      websocketUrl = movedUrl.toString();
      siblingStream.sendClientFrame(
        { kind: "ping", hasBinaryPayload: false },
        null,
      );
      cloudAuthorized = false;
      client.notifyCloudVerdictChanged();
      await verdictSent.promise;

      // Sent while the host was still at this address, so written there.
      expect(writesOf(retiredSubscribe.streamId)).toEqual([
        { type: MuxFrameType.SUBSCRIBE, seq: 0 },
        { type: MuxFrameType.STREAM_FRAME, seq: 1 },
        { type: MuxFrameType.CLOSE, seq: 2 },
      ]);
      const closedAtOnceSubscribe = muxMessagesSent(muxSocket).find(
        (message) =>
          worktreePathFromSubscribe(message) ===
          "/tmp/window-mux/local-seal-closed-at-once",
      );
      if (closedAtOnceSubscribe === undefined)
        throw new Error("the question asked before the move was not written");
      expect(writesOf(closedAtOnceSubscribe.streamId)).toEqual([
        { type: MuxFrameType.SUBSCRIBE, seq: 0 },
        { type: MuxFrameType.CLOSE, seq: 1 },
      ]);

      for (let index = 0; index < FINE_INBOUND_CREDIT_GRANT_BATCH; index += 1) {
        muxSocket.fireMessage(
          encodeMuxFrame({
            type: MuxFrameType.STREAM_FRAME,
            streamId: retiredSubscribe.streamId,
            seq: index + 1,
            qos: QosClass.BULK,
            chunked: false,
            chunkFirst: false,
            chunkLast: false,
            compressed: false,
            json: null,
            binary: encodeMuxMessageBody(
              {
                kind: "output",
                channel: "stdout",
                chunk: `discarded-${index}`,
                hasBinaryPayload: false,
              },
              null,
            ),
          }),
        );
      }
      await creditSent.promise;
      muxSocket.fireMessage(
        encodeHostMuxMessage(
          MuxFrameType.STREAM_FRAME,
          siblingSubscribe.streamId,
          1,
          { kind: "complete", deleted: true, hasBinaryPayload: false },
        ),
      );
      await siblingResult.promise;

      const clientMessages = muxMessagesSent(muxSocket);
      expect(
        clientMessages.filter(({ type }) => type === MuxFrameType.CLOSE),
      ).toHaveLength(2);
      expect(
        clientMessages
          .filter(({ type }) => type === MuxFrameType.SUBSCRIBE)
          .map(worktreePathFromSubscribe),
      ).toEqual([
        "/tmp/window-mux/local-seal-retired",
        "/tmp/window-mux/local-seal-sibling",
        "/tmp/window-mux/local-seal-closed-at-once",
      ]);
      expect(
        clientMessages.filter(
          ({ streamId, type, json }) =>
            streamId === SESSION_CONTROL_STREAM_ID &&
            type === MuxFrameType.CREDIT &&
            json?.credits === FINE_INBOUND_CREDIT_GRANT_BATCH,
        ),
      ).toHaveLength(1);
      expect(retiredFrames).toEqual([
        { kind: "started", hasTeardown: false, hasBinaryPayload: false },
      ]);
      expect(siblingFrames).toEqual([
        { kind: "started", hasTeardown: false, hasBinaryPayload: false },
        { kind: "complete", deleted: true, hasBinaryPayload: false },
      ]);
      expect(muxSocket.closed).toBeNull();

      siblingStream.close();
      await siblingClosed.promise;
      // Its ping was sent after the host moved, so withheld. The close takes
      // the ping's number.
      expect(writesOf(siblingSubscribe.streamId)).toEqual([
        { type: MuxFrameType.SUBSCRIBE, seq: 0 },
        { type: MuxFrameType.CLOSE, seq: 1 },
      ]);
    } finally {
      discovery?.close();
      retiredStream?.close();
      siblingStream?.close();
      closedAtOnce?.close();
      client.close("test-finished");
    }
  });

  it.each(["host-instance", "credential-source", "account"] as const)(
    "withholds a one-shot result after %s retirement and keeps new work off its old mux",
    async (retirement) => {
      const target: HostDirectoryEntry = {
        ...mockLocalHostEntry,
        hostId: `one-shot-${retirement}-retirement`,
        version: "2.0.0",
      };
      observeFreshHostInstance(target.hostId);
      const originalInstance = processReleasedHosts.currentInstance(
        target.hostId,
      );
      const provider = newProvider();
      signIn(provider, USER_A, "token-a");
      const initialUrl = target.websocketUrl;
      if (initialUrl === null)
        throw new Error("the retirement fixture needs a websocket URL");
      let websocketUrl = initialUrl;
      const client = await buildForWithWakeEligibility(
        provider,
        cloudVerdictOf(provider),
        target,
        {
          auth: null,
          proactiveWakeEligible: false,
          endpointUrl: () => websocketUrl,
        },
      );

      let discoveryStream: IStreamSession | null = null;
      let oneShot: IStreamSession | null = null;
      let retirementDiscovery: IStreamSession | null = null;
      let newWork: IStreamSession | null = null;
      let originalMuxSocket: FakeNativeWebSocket | null = null;
      let replacementMuxSocket: FakeNativeWebSocket | null = null;
      try {
        const discoverySocketCreated = nextCreatedSocket();
        discoveryStream = client.subscribe("worktree.deleteByPath", {
          worktreePath: `/tmp/window-mux/${retirement}-discovery`,
          scripts: null,
          stopOwners: false,
        });
        const discoverySocket = await discoverySocketCreated;
        const discoveryOpen = waitForTextFrame(discoverySocket, "open");
        discoverySocket.fireOpen();
        await discoveryOpen;
        const discoverySubscribe = waitForTextFrame(
          discoverySocket,
          "subscribe",
        );
        discoverySocket.fireMessage(openAckFrame(["stream.mux.v1"], "active"));
        await discoverySubscribe;

        const originalMuxSocketCreated = nextCreatedSocket();
        oneShot = client.subscribe("worktree.deleteByPath", {
          worktreePath: `/tmp/window-mux/${retirement}-original`,
          scripts: null,
          stopOwners: false,
        });
        originalMuxSocket = await originalMuxSocketCreated;
        await openMuxAndWaitForSubscription(originalMuxSocket);
        expect(oneShot.hasSentOpenRequest()).toBe(true);
        const originalWrites = originalMuxSocket.sentBinary.length;
        const originalSubscribe = muxMessagesSent(originalMuxSocket).find(
          ({ type }) => type === MuxFrameType.SUBSCRIBE,
        );
        if (originalSubscribe === undefined)
          throw new Error(
            "the original mux did not receive its delete request",
          );

        const receivedFrames: unknown[] = [];
        const reconnecting = Promise.withResolvers<void>();
        oneShot.onServerFrame((frame) => receivedFrames.push(frame));
        oneShot.onStatusChange((status) => {
          if (status === "reconnecting") reconnecting.resolve();
        });

        const movedUrl = new URL(initialUrl);
        movedUrl.port = movedUrl.port === "4765" ? "4766" : "4765";
        websocketUrl = movedUrl.toString();

        if (retirement === "host-instance") {
          discoveryStream.close();
          discoveryStream = null;
          observeFreshHostInstance(target.hostId);
          expect(processReleasedHosts.currentInstance(target.hostId)).not.toBe(
            originalInstance,
          );

          const nextDiscoverySocketCreated = nextCreatedSocket();
          retirementDiscovery = client.subscribe("worktree.deleteByPath", {
            worktreePath: "/tmp/window-mux/host-instance-discovery",
            scripts: null,
            stopOwners: false,
          });
          const nextDiscoverySocket = await nextDiscoverySocketCreated;
          const nextDiscoveryOpen = waitForTextFrame(
            nextDiscoverySocket,
            "open",
          );
          nextDiscoverySocket.fireOpen();
          await nextDiscoveryOpen;
          const nextDiscoverySubscribe = waitForTextFrame(
            nextDiscoverySocket,
            "subscribe",
          );
          nextDiscoverySocket.fireMessage(
            openAckFrame(["stream.mux.v1"], "active"),
          );
          await nextDiscoverySubscribe;
          retirementDiscovery.close();
          retirementDiscovery = null;
        } else if (retirement === "credential-source") {
          signIn(provider, USER_A, "token-a-rotated");
        } else {
          signIn(provider, USER_B, "token-b");
        }

        const originalSocketCount = FakeNativeWebSocket.instances.length;
        if (retirement === "account") {
          newWork = client.subscribe("worktree.deleteByPath", {
            worktreePath: "/tmp/window-mux/account-new-work",
            scripts: null,
            stopOwners: false,
          });
          expect(newWork.hasSentOpenRequest()).toBe(false);
          expect(FakeNativeWebSocket.instances).toHaveLength(
            originalSocketCount,
          );
          expect(sentTokens()).not.toContain("token-b");
        } else {
          const replacementMuxSocketCreated = nextCreatedSocket();
          newWork = client.subscribe("worktree.deleteByPath", {
            worktreePath: `/tmp/window-mux/${retirement}-new-work`,
            scripts: null,
            stopOwners: false,
          });
          replacementMuxSocket = await replacementMuxSocketCreated;
          await openMuxAndWaitForSubscription(replacementMuxSocket);
          expect(replacementMuxSocket).not.toBe(originalMuxSocket);
          expect(originalMuxSocket.sentBinary).toHaveLength(originalWrites);
          expect(
            muxMessagesSent(replacementMuxSocket)
              .map(worktreePathFromSubscribe)
              .filter((path): path is string => path !== null),
          ).toEqual([`/tmp/window-mux/${retirement}-new-work`]);
        }

        originalMuxSocket.fireMessage(
          encodeHostMuxMessage(
            MuxFrameType.STREAM_FRAME,
            originalSubscribe.streamId,
            0,
            { kind: "complete", deleted: true, hasBinaryPayload: false },
          ),
        );
        await reconnecting.promise;
        expect(receivedFrames).toEqual([]);
        expect(originalMuxSocket.sentBinary).toHaveLength(originalWrites);
        expect(
          muxMessagesSent(originalMuxSocket)
            .map(worktreePathFromSubscribe)
            .filter((path): path is string => path !== null),
        ).toEqual([`/tmp/window-mux/${retirement}-original`]);
      } finally {
        discoveryStream?.close();
        oneShot?.close();
        retirementDiscovery?.close();
        newWork?.close();
        client.close("test-finished");
      }
    },
  );

  it("keeps the first subscription on discovery and shares one mux carrier for fourteen more", async () => {
    const discoverySocketCreated = nextCreatedSocket();
    const provider = newProvider();
    signIn(provider, USER_A, "token-a");
    const client = await build(provider, cloudVerdictOf(provider));
    const discoveryStream = client.subscribe("epic.status.subscribe", {
      epicId: "epic-discovery",
    });
    const discoverySocket = await discoverySocketCreated;
    const discoveryOpenSent = Promise.withResolvers<void>();
    const discoverySubscribeSent = Promise.withResolvers<void>();
    discoverySocket.onTextSend = (data) => {
      const frame = JSON.parse(data) as { readonly kind?: unknown };
      if (frame.kind === "open") discoveryOpenSent.resolve();
      if (frame.kind === "subscribe") discoverySubscribeSent.resolve();
    };
    const streams: IStreamSession[] = [];

    try {
      discoverySocket.fireOpen();
      await discoveryOpenSent.promise;
      const discoveryOpen = sentFramesOfKind(discoverySocket, "open")[0];
      expect(discoveryOpen.capabilities).not.toContain("stream.mux.v1");
      for (let index = 0; index < 14; index += 1) {
        streams.push(
          client.subscribe("epic.status.subscribe", { epicId: "epic-1" }),
        );
      }
      const muxSocketCreated = nextCreatedSocket();
      discoverySocket.fireMessage(openAckFrame(["stream.mux.v1"], null));
      await discoverySubscribeSent.promise;
      const muxSocket = await muxSocketCreated;
      const muxOpenSent = waitForTextFrame(muxSocket, "open");
      const received = new ChunkReassembler(undefined);
      const logicalMessages: ReassembledMessage[] = [];
      const localPingSent = Promise.withResolvers<void>();
      const allSubscriptionsSent = Promise.withResolvers<void>();
      muxSocket.onBinarySend = (bytes) => {
        const message = received.accept(decodeMuxFrame(bytes));
        if (message === null) return;
        logicalMessages.push(message);
        if (message.type === MuxFrameType.LOCAL_PING) localPingSent.resolve();
        if (
          message.type === MuxFrameType.SUBSCRIBE &&
          logicalMessages.filter(({ type }) => type === MuxFrameType.SUBSCRIBE)
            .length === 14
        )
          allSubscriptionsSent.resolve();
      };
      muxSocket.fireOpen();
      await muxOpenSent;
      const muxOpen = sentFramesOfKind(muxSocket, "open")[0];
      expect(muxOpen.capabilities).toContain("stream.mux.v1");
      muxSocket.fireMessage(openAckFrame(["stream.mux.v1"], null));
      await localPingSent.promise;
      muxSocket.fireMessage(
        encodeMuxFrame({
          type: MuxFrameType.LOCAL_PONG,
          streamId: SESSION_CONTROL_STREAM_ID,
          seq: 0,
          qos: QosClass.INTERACTIVE,
          chunked: false,
          chunkFirst: false,
          chunkLast: false,
          compressed: false,
          json: null,
          binary: encodeMuxMessageBody(null, null),
        }),
      );
      await allSubscriptionsSent.promise;

      const subscriptions = logicalMessages.filter(
        ({ type }) => type === MuxFrameType.SUBSCRIBE,
      );
      expect(FakeNativeWebSocket.instances).toHaveLength(2);
      expect(subscriptions).toHaveLength(14);
      expect(new Set(subscriptions.map(({ streamId }) => streamId)).size).toBe(
        14,
      );
      expect(sentFramesOfKind(discoverySocket, "subscribe")).toHaveLength(1);
      expect(discoverySocket.sentBinary).toHaveLength(0);
      expect(discoverySocket.closed).toBeNull();
      expect(muxSocket.sent).toHaveLength(1);
      expect(muxSocket.sentBinary).toHaveLength(15);
    } finally {
      discoveryStream.close();
      for (const stream of streams) stream.close();
      client.close("test-finished");
    }
  });

  it("keeps fifteen subscriptions to one discovery and one mux socket in each isolated window", async () => {
    const windowCount = 3;
    const provider = newProvider();
    signIn(provider, USER_A, "token-a");
    const clients: IHostStreamClient<HostStreamRpcRegistry>[] = [];
    const sessionsByWindow: IStreamSession[][] = [];
    const discoverySockets: FakeNativeWebSocket[] = [];
    const muxSockets: FakeNativeWebSocket[] = [];

    try {
      for (let windowIndex = 0; windowIndex < windowCount; windowIndex += 1) {
        const discoverySocketCreated = nextCreatedSocket();
        const client = await buildInIsolatedWindow(
          provider,
          cloudVerdictOf(provider),
          mockLocalHostEntry,
        );
        clients.push(client);
        const discoveryStream = client.subscribe("epic.status.subscribe", {
          epicId: `window-${windowIndex}-discovery`,
        });
        const discoverySocket = await discoverySocketCreated;
        discoverySockets.push(discoverySocket);
        const discoveryOpen = Promise.withResolvers<void>();
        const discoverySubscribe = Promise.withResolvers<void>();
        discoverySocket.onTextSend = (data) => {
          const frame = JSON.parse(data) as { readonly kind?: unknown };
          if (frame.kind === "open") discoveryOpen.resolve();
          if (frame.kind === "subscribe") discoverySubscribe.resolve();
        };
        discoverySocket.fireOpen();
        await discoveryOpen.promise;
        expect(
          sentFramesOfKind(discoverySocket, "open")[0].capabilities,
        ).not.toContain("stream.mux.v1");

        const muxStreams: IStreamSession[] = [];
        for (let streamIndex = 0; streamIndex < 14; streamIndex += 1) {
          muxStreams.push(
            client.subscribe("epic.status.subscribe", {
              epicId: `window-${windowIndex}-mux-${streamIndex}`,
            }),
          );
        }
        sessionsByWindow.push([discoveryStream, ...muxStreams]);
        const muxSocketCreated = nextCreatedSocket();
        discoverySocket.fireMessage(openAckFrame(["stream.mux.v1"], null));
        await discoverySubscribe.promise;
        const muxSocket = await muxSocketCreated;
        muxSockets.push(muxSocket);

        const muxOpen = Promise.withResolvers<void>();
        const muxReader = new ChunkReassembler(undefined);
        const muxMessages: ReassembledMessage[] = [];
        const localPing = Promise.withResolvers<void>();
        const allSubscriptions = Promise.withResolvers<void>();
        muxSocket.onTextSend = (data) => {
          const frame = JSON.parse(data) as { readonly kind?: unknown };
          if (frame.kind === "open") muxOpen.resolve();
        };
        muxSocket.onBinarySend = (bytes) => {
          const message = muxReader.accept(decodeMuxFrame(bytes));
          if (message === null) return;
          muxMessages.push(message);
          if (message.type === MuxFrameType.LOCAL_PING) localPing.resolve();
          if (
            message.type === MuxFrameType.SUBSCRIBE &&
            muxMessages.filter(({ type }) => type === MuxFrameType.SUBSCRIBE)
              .length === 14
          )
            allSubscriptions.resolve();
        };
        muxSocket.fireOpen();
        await muxOpen.promise;
        expect(sentFramesOfKind(muxSocket, "open")[0].capabilities).toContain(
          "stream.mux.v1",
        );
        muxSocket.fireMessage(openAckFrame(["stream.mux.v1"], null));
        await localPing.promise;
        muxSocket.fireMessage(
          encodeMuxFrame({
            type: MuxFrameType.LOCAL_PONG,
            streamId: SESSION_CONTROL_STREAM_ID,
            seq: 0,
            qos: QosClass.INTERACTIVE,
            chunked: false,
            chunkFirst: false,
            chunkLast: false,
            compressed: false,
            json: null,
            binary: encodeMuxMessageBody(null, null),
          }),
        );
        await allSubscriptions.promise;

        const subscriptions = muxMessages.filter(
          ({ type }) => type === MuxFrameType.SUBSCRIBE,
        );
        expect(subscriptions).toHaveLength(14);
        expect(
          new Set(subscriptions.map(({ streamId }) => streamId)).size,
        ).toBe(14);
        expect(sentFramesOfKind(discoverySocket, "subscribe")).toHaveLength(1);
        expect(discoverySocket.sentBinary).toHaveLength(0);
        expect(muxSocket.sentBinary).toHaveLength(15);
      }

      expect(sessionsByWindow).toHaveLength(windowCount);
      expect(sessionsByWindow.flat()).toHaveLength(windowCount * 15);
      expect(FakeNativeWebSocket.instances).toHaveLength(windowCount * 2);
      expect(discoverySockets).toHaveLength(windowCount);
      expect(muxSockets).toHaveLength(windowCount);
    } finally {
      for (const sessions of sessionsByWindow) {
        for (const session of sessions) session.close();
      }
      for (const client of clients) client.close("test-finished");
    }
  });

  it("is not ready while a subscription is parked behind capability discovery", async () => {
    const legacyReady = vi
      .spyOn(WsStreamClient.prototype, "isReady")
      .mockReturnValue(true);
    const discoverySocketCreated = nextCreatedSocket();
    const provider = newProvider();
    signIn(provider, USER_A, "token-a");
    const client = await build(provider, cloudVerdictOf(provider));
    let discoveryStream: IStreamSession | null = null;
    let waitingStream: IStreamSession | null = null;
    try {
      discoveryStream = client.subscribe("epic.subscribe", {
        epicId: "epic-ready-discovery",
      });
      const socket = await discoverySocketCreated;
      const openSent = Promise.withResolvers<void>();
      const discoverySubscribeSent = Promise.withResolvers<void>();
      socket.onTextSend = (data) => {
        const frame = JSON.parse(data) as { readonly kind?: unknown };
        if (frame.kind === "open") openSent.resolve();
        if (frame.kind === "subscribe") discoverySubscribeSent.resolve();
      };
      socket.fireOpen();
      await openSent.promise;

      waitingStream = client.subscribe("epic.subscribe", {
        epicId: "epic-parked-waiter",
      });
      expect(client.isReady()).toBe(false);

      const waitingSocketCreated = nextCreatedSocket();
      socket.fireMessage(openAckFrame([], null));
      await discoverySubscribeSent.promise;
      const waitingSocket = await waitingSocketCreated;
      const waitingOpen = Promise.withResolvers<void>();
      const waitingSubscribe = Promise.withResolvers<void>();
      waitingSocket.onTextSend = (data) => {
        const frame = JSON.parse(data) as { readonly kind?: unknown };
        if (frame.kind === "open") waitingOpen.resolve();
        if (frame.kind === "subscribe") waitingSubscribe.resolve();
      };
      waitingSocket.fireOpen();
      await waitingOpen.promise;
      waitingSocket.fireMessage(openAckFrame([], null));
      await waitingSubscribe.promise;

      expect(FakeNativeWebSocket.instances).toHaveLength(2);
      expect(client.isReady()).toBe(true);
    } finally {
      legacyReady.mockRestore();
      discoveryStream?.close();
      waitingStream?.close();
      client.close("test-finished");
    }
  });

  it("requires every occupied lane to be ready", async () => {
    const legacyReady = vi
      .spyOn(WsStreamClient.prototype, "isReady")
      .mockReturnValue(true);
    const discoverySocketCreated = nextCreatedSocket();
    const provider = newProvider();
    signIn(provider, USER_A, "token-a");
    const client = await build(provider, cloudVerdictOf(provider));
    let discoveryStream: IStreamSession | null = null;
    let muxStream: IStreamSession | null = null;
    try {
      discoveryStream = client.subscribe("epic.subscribe", {
        epicId: "epic-ready-legacy-lane",
      });
      const discoverySocket = await discoverySocketCreated;
      const discoveryOpen = Promise.withResolvers<void>();
      const discoverySubscribe = Promise.withResolvers<void>();
      discoverySocket.onTextSend = (data) => {
        const frame = JSON.parse(data) as { readonly kind?: unknown };
        if (frame.kind === "open") discoveryOpen.resolve();
        if (frame.kind === "subscribe") discoverySubscribe.resolve();
      };
      discoverySocket.fireOpen();
      await discoveryOpen.promise;
      discoverySocket.fireMessage(openAckFrame(["stream.mux.v1"], "active"));
      await discoverySubscribe.promise;
      expect(client.isReady()).toBe(true);

      const muxSocketCreated = nextCreatedSocket();
      muxStream = client.subscribe("epic.subscribe", {
        epicId: "epic-ready-mux-lane",
      });
      const muxSocket = await muxSocketCreated;
      expect(legacyReady).toHaveBeenCalled();
      expect(client.isReady()).toBe(false);

      await openMuxAndWaitForSubscription(muxSocket);
      expect(client.isReady()).toBe(true);
    } finally {
      legacyReady.mockRestore();
      discoveryStream?.close();
      muxStream?.close();
      client.close("test-finished");
    }
  });

  it("keeps the legacy local socket when the renderer mux kill switch is present", async () => {
    localStorage.setItem("traycer:disable-local-stream-mux", "");
    const socketCreated = nextCreatedSocket();
    const provider = newProvider();
    signIn(provider, USER_A, "token-a");
    const client = await build(provider, cloudVerdictOf(provider));
    const stream = client.subscribe("epic.status.subscribe", {
      epicId: "epic-1",
    });
    const legacySubscribe = Promise.withResolvers<void>();
    const legacyOpen = Promise.withResolvers<void>();
    const native = await socketCreated;
    let secondStream: IStreamSession | null = null;
    let secondNative: FakeNativeWebSocket | null = null;
    native.onTextSend = (data) => {
      const frame = JSON.parse(data) as { readonly kind?: unknown };
      if (frame.kind === "open") legacyOpen.resolve();
      if (frame.kind === "subscribe") legacySubscribe.resolve();
    };

    try {
      native.fireOpen();
      await legacyOpen.promise;
      native.fireMessage(openAckFrame(["stream.mux.v1"], null));
      await legacySubscribe.promise;

      const secondSocketCreated = nextCreatedSocket();
      secondStream = client.subscribe("epic.status.subscribe", {
        epicId: "epic-second",
      });
      secondNative = await secondSocketCreated;
      const secondOpen = Promise.withResolvers<void>();
      const secondSubscribe = Promise.withResolvers<void>();
      secondNative.onTextSend = (data) => {
        const frame = JSON.parse(data) as { readonly kind?: unknown };
        if (frame.kind === "open") secondOpen.resolve();
        if (frame.kind === "subscribe") secondSubscribe.resolve();
      };
      secondNative.fireOpen();
      await secondOpen.promise;
      expect(
        sentFramesOfKind(secondNative, "open")[0].capabilities,
      ).not.toContain("stream.mux.v1");
      secondNative.fireMessage(openAckFrame(["stream.mux.v1"], null));
      await secondSubscribe.promise;

      expect(FakeNativeWebSocket.instances).toHaveLength(2);
      expect(native.sentBinary).toHaveLength(0);
      expect(secondNative.sentBinary).toHaveLength(0);
      expect(native.closed).toBeNull();
      expect(secondNative.closed).toBeNull();
      expect(sentFramesOfKind(native, "subscribe")).toHaveLength(1);
      expect(sentFramesOfKind(secondNative, "subscribe")).toHaveLength(1);
    } finally {
      stream.close();
      secondStream?.close();
      client.close("test-finished");
    }
  });
  it.each([true, false])(
    "logs the scheduled delay when a PID change precedes legacy data (replay eligible %s)",
    async (replay) => {
      localStorage.setItem("traycer:disable-local-stream-mux", "");
      const socketCreated = nextCreatedSocket();
      const provider = newProvider();
      signIn(provider, USER_A, "token-a");
      const client = replay
        ? await buildDurableFor(
            provider,
            cloudVerdictOf(provider),
            mockLocalHostEntry,
            null,
          )
        : await build(provider, cloudVerdictOf(provider));
      const earlyExit = Promise.withResolvers<unknown>();
      const info = vi
        .spyOn(appLogger, "info")
        .mockImplementation((message, fields) => {
          if (message === "[stream] early exit") earlyExit.resolve(fields);
        });
      let stream: IStreamSession | null = null;
      try {
        const opened = Promise.withResolvers<void>();
        const subscribed = Promise.withResolvers<void>();
        stream = client.subscribe("epic.subscribe", {
          epicId: "epic-diagnostic",
        });
        const native = await socketCreated;
        native.onTextSend = (data) => {
          const frame = JSON.parse(data) as { readonly kind?: unknown };
          if (frame.kind === "open") opened.resolve();
          if (frame.kind === "subscribe") subscribed.resolve();
        };
        native.fireOpen();
        await opened.promise;
        native.fireMessage(openAckFrame([], null));
        await subscribed.promise;
        expect(sentFramesOfKind(native, "subscribe")).toHaveLength(1);
        expect(native.sentBinary).toHaveLength(0);

        // The socket owns the earlier instance; changing the observed owner
        // before its first application frame makes that frame stale.
        observeFreshHostInstance(mockLocalHostEntry.hostId);
        native.fireMessage(
          JSON.stringify({
            kind: "permissionChanged",
            epicId: "epic-diagnostic",
            permissionRole: "editor",
            hasBinaryPayload: false,
          }),
        );
        await vi.advanceTimersByTimeAsync(0);
        expect(FakeNativeWebSocket.instances).toHaveLength(1);
        const fields = await earlyExit.promise;
        expect(info).toHaveBeenCalledTimes(1);
        expect(info).toHaveBeenCalledWith("[stream] early exit", {
          attempt: 1,
          lane: "legacy",
          method: "epic.subscribe",
          endpointSame: false,
          instanceChangedAtOpen: false,
          instanceChangedAtAck: false,
          ack: "accepted",
          closeClass: "earlier-host-instance",
          rung: 1,
          delayMs: 1_000,
        });
        expect(fields).toEqual(info.mock.calls[0][1]);
        expect(JSON.stringify(fields)).not.toContain("token-a");
        expect(JSON.stringify(fields)).not.toContain("epic-diagnostic");
      } finally {
        stream?.close();
        client.close("test-finished");
        info.mockRestore();
      }
    },
  );

  it("logs the local mux wait once without copying the peer's close reason", async () => {
    const provider = newProvider();
    signIn(provider, USER_A, "token-a");
    const client = await buildDurableFor(
      provider,
      cloudVerdictOf(provider),
      mockLocalHostEntry,
      null,
    );
    const info = vi
      .spyOn(appLogger, "info")
      .mockImplementation(() => undefined);
    try {
      const first = nextCreatedSocket();
      client.subscribe("epic.subscribe", { epicId: "discovery" });
      const discovery = await first;
      const opened = waitForTextFrame(discovery, "open");
      discovery.fireOpen();
      await opened;
      const subscribed = waitForTextFrame(discovery, "subscribe");
      discovery.fireMessage(openAckFrame(["stream.mux.v1"], "active"));
      await subscribed;
      const next = nextCreatedSocket();
      client.subscribe("epic.subscribe", { epicId: "carrier" });
      const carrier = await next;
      const sent = waitForTextFrame(carrier, "open");
      carrier.fireOpen();
      await sent;
      expect(sentFramesOfKind(carrier, "open")[0].capabilities).toContain(
        "stream.mux.v1",
      );
      carrier.fireClose(1006, "private peer text");
      await vi.advanceTimersByTimeAsync(0);
      const reports = info.mock.calls.filter(
        ([name]) => name === "[stream] local carrier early exit",
      );
      const delayMs: unknown = expect.any(Number);
      expect(reports).toEqual([
        [
          "[stream] local carrier early exit",
          {
            attempt: 1,
            lane: "local-mux",
            endpointSame: true,
            closeClass: "transport",
            rung: 1,
            delayMs,
            resumeTried: false,
          },
        ],
      ]);
    } finally {
      client.close("test-finished");
      info.mockRestore();
    }
  });
});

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
} from "@traycer-clients/shared/host-transport/i-stream-session";
import type { StreamParamsProvider } from "@traycer-clients/shared/host-transport/i-stream-client";
import {
  WsStreamClient,
  type StreamDiscoveryObserver,
} from "@traycer-clients/shared/host-transport/ws-stream-client";
import { buildHostStreamClient } from "@/hooks/host/use-host-stream-client-for";
import { processReleasedHosts } from "@traycer-clients/shared/host-transport/released-sign-on";
import { forgetLocalDiscovery } from "@traycer-clients/shared/host-transport/remote/local-fallback-stream-client";
import { createWhatwgStreamWebSocketFactory } from "@traycer-clients/shared/host-transport/whatwg-stream-ws-factory";
import { hostDialGate } from "@traycer-clients/shared/host-transport/ws-dial-gate";
import {
  hostStreamRpcRegistry,
  type HostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
import type { SchemaVersion } from "@traycer/protocol/framework/versioned-stream-rpc";
import {
  decodeMuxFrame,
  encodeMuxFrame,
  MuxFrameType,
  QosClass,
  SESSION_CONTROL_STREAM_ID,
} from "@traycer/protocol/host-transport/mux";
import {
  ChunkReassembler,
  encodeMuxMessageBody,
  type ReassembledMessage,
} from "@traycer/protocol/host-transport/chunking";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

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
    const client = buildHostStreamClient({
      target,
      endpoint: () => ({
        hostId: target.hostId,
        websocketUrl: target.websocketUrl,
      }),
      bearer: liveBearer(provider),
      cloudAuthorized,
      authnBaseUrl: "http://localhost:5005",
      auth,
      hostTokens: await hostTokensForUserA(target.hostId),
      userId: USER_A,
      proactiveWakeEligible: false,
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

  async function openMuxAndWaitForSubscription(
    socket: FakeNativeWebSocket,
  ): Promise<void> {
    const openSent = waitForTextFrame(socket, "open");
    const reader = new ChunkReassembler(undefined);
    const localPingSent = Promise.withResolvers<void>();
    const subscriptionSent = Promise.withResolvers<void>();
    socket.onBinarySend = (bytes) => {
      const message = reader.accept(decodeMuxFrame(bytes));
      if (message?.type === MuxFrameType.LOCAL_PING) localPingSent.resolve();
      if (message?.type === MuxFrameType.SUBSCRIBE) subscriptionSent.resolve();
    };
    socket.fireOpen();
    await openSent;
    expect(sentFramesOfKind(socket, "open")[0].capabilities).toContain(
      "stream.mux.v1",
    );
    socket.fireMessage(openAckFrame(["stream.mux.v1"], "active"));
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
    await subscriptionSent.promise;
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
    const client = await buildFor(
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
    let nextClient: IHostStreamClient<HostStreamRpcRegistry> | null = null;
    let firstMuxSocket: FakeNativeWebSocket | null = null;
    let nextMuxSocket: FakeNativeWebSocket | null = null;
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

      observeFreshHostInstance(target.hostId);
      const nextDiscoveryCreated = nextCreatedSocket();
      nextClient = await buildFor(
        provider,
        cloudVerdictOf(provider),
        target,
        null,
      );
      nextDiscoveryStream = nextClient.subscribe("epic.subscribe", {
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
      nextMuxStream = nextClient.subscribe("epic.subscribe", {
        epicId: "epic-new-instance-mux",
      });
      nextMuxSocket = await nextMuxCreated;
      await openMuxAndWaitForSubscription(nextMuxSocket);

      expect(nextMuxSocket).not.toBe(firstMuxSocket);
      expect(FakeNativeWebSocket.instances).toHaveLength(4);
      expect(firstMuxSocket.closed).toBeNull();
      firstClient.close("old-host-instance-retired");
      expect(firstMuxSocket.closed).not.toBeNull();
      expect(nextMuxSocket.closed).toBeNull();
    } finally {
      firstDiscoveryStream.close();
      firstMuxStream?.close();
      nextDiscoveryStream?.close();
      nextMuxStream?.close();
      firstClient.close("test-finished");
      nextClient?.close("test-finished");
    }
  });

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
});

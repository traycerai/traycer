import {
  MuxFrameType,
  SESSION_CONTROL_STREAM_ID,
} from "@traycer/protocol/host-transport/mux";
import { RemoteHostMessenger } from "../remote/remote-host-messenger";
import { describe, expect, it, onTestFinished } from "vitest";
import { z } from "zod";
import { HOST_RESTARTING_FATAL_CODE } from "@traycer/protocol/framework/index";
import {
  UNARY_CAPABILITY_IDEMPOTENCY_KEY,
  type ClientFrame,
  type ClientOpenFrame,
  type ClientRequestFrame,
  type HostFrame,
  type HostFatalErrorFrame,
} from "@traycer/protocol/framework/ws-protocol";
import {
  defineRpcContract,
  defineVersionedRpcRegistry,
} from "@traycer/protocol/framework/versioned-rpc";
import type { HostRequestAuthority } from "../host-messenger";
import {
  createDoorAwareRetryingMessenger,
  HostUpdateRestartError,
  type TransportRetryPolicy,
} from "../retrying-messenger";
import { TransportEvidenceRelay } from "../../host-selection/transport-evidence";
import { processReleasedHosts } from "../released-sign-on";
import { WsRpcClient } from "../ws-rpc-client";
import { WsStreamClient } from "../ws-stream-client";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import { mockLocalHostEntry } from "../../host-client/mock/mock-host-directory";
import { MutableBearerLease } from "../../auth/bearer-source";
import { TEST_CLIENT_IDENTITY } from "@traycer-clients/shared/test-fixtures/client-identity";
import type {
  IWebSocketFactory,
  WebSocketCloseEvent,
  WebSocketErrorEvent,
  WebSocketLike,
  WebSocketMessageEvent,
  WebSocketOpenEvent,
} from "../ws-factory";
import type { DialPriority } from "../dial-priority";
import type {
  IStreamWebSocketFactory,
  StreamWebSocketLike,
  StreamWebSocketMessageEvent,
} from "../ws-stream-factory";
import type { IStreamSession } from "../i-stream-session";
import { RemoteSession } from "../remote/remote-session";
import {
  emptyStreamRegistry,
  FakeRelayHost,
} from "../remote/__tests__/fake-relay-host";
import type { UpdateRestartWatch } from "@traycer/protocol/host-transport/remote/rpc-types";

const updateInstall = defineRpcContract({
  method: "host.update.install",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: z.object({
    version: z.string(),
    force: z.boolean(),
    acceptStoreFormatLoss: z.boolean(),
  }),
  responseSchema: z.object({ accepted: z.boolean() }),
});
const status = defineRpcContract({
  method: "host.status",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: z.object({}),
  responseSchema: z.object({ ready: z.boolean() }),
});
const rpcRegistry = defineVersionedRpcRegistry({
  "host.update.install": {
    1: {
      latestMinor: 0,
      versions: {
        0: { contract: updateInstall, upgradeFromPreviousVersion: null },
      },
      downgradePathsFromLatest: {},
    },
  },
  "host.status": {
    1: {
      latestMinor: 0,
      versions: { 0: { contract: status, upgradeFromPreviousVersion: null } },
      downgradePathsFromLatest: {},
    },
  },
});

class Deferred<T> {
  readonly promise: Promise<T>;
  private resolvePromise: ((value: T) => void) | null = null;

  constructor() {
    this.promise = new Promise((resolve) => {
      this.resolvePromise = resolve;
    });
  }

  resolve(value: T): void {
    this.resolvePromise?.(value);
    this.resolvePromise = null;
  }
}

class RpcSocket implements WebSocketLike {
  onopen: ((event: WebSocketOpenEvent) => void) | null = null;
  onmessage: ((event: WebSocketMessageEvent) => void) | null = null;
  onerror: ((event: WebSocketErrorEvent) => void) | null = null;
  onclose: ((event: WebSocketCloseEvent) => void) | null = null;
  readonly frames: ClientFrame[] = [];
  refuseRequestWrite = false;
  private readonly waiters: Array<{
    readonly matches: (frame: ClientFrame) => boolean;
    readonly deferred: Deferred<ClientFrame>;
  }> = [];

  constructor(private readonly autoAnswer: boolean) {}

  send(data: string): void {
    const frame = JSON.parse(data) as ClientFrame;
    if (frame.kind === "request" && this.refuseRequestWrite) {
      throw new Error("socket rejected the write");
    }
    this.frames.push(frame);
    for (const waiter of this.waiters) {
      if (waiter.matches(frame)) waiter.deferred.resolve(frame);
    }
    if (!this.autoAnswer) return;
    if (frame.kind === "open") {
      queueMicrotask(() => this.acknowledge(frame));
      return;
    }
    if (frame.kind === "request") {
      queueMicrotask(() => this.answer(frame));
    }
  }

  close(_code: number, _reason: string): void {}

  fireOpen(): void {
    this.onopen?.({ type: "open" });
  }

  fireMessage(frame: HostFrame): void {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }

  fireClose(code: number, reason: string, wasClean: boolean): void {
    this.onclose?.({ code, reason, wasClean });
  }

  nextFrame(matches: (frame: ClientFrame) => boolean): Promise<ClientFrame> {
    const present = this.frames.find(matches);
    if (present !== undefined) return Promise.resolve(present);
    const deferred = new Deferred<ClientFrame>();
    this.waiters.push({ matches, deferred });
    return deferred.promise;
  }

  private acknowledge(open: ClientOpenFrame): void {
    this.fireMessage({
      kind: "openAck",
      manifest: open.manifest,
      ...(open.optionalManifest === undefined
        ? {}
        : { optionalManifest: open.optionalManifest }),
      capabilities: [UNARY_CAPABILITY_IDEMPOTENCY_KEY],
    });
  }

  private answer(request: ClientRequestFrame): void {
    this.fireMessage({
      kind: "response",
      requestId: request.requestId,
      method: request.method,
      schemaVersion: request.schemaVersion,
      result: { accepted: true },
      error: null,
    });
  }
}

class RpcSocketFactory implements IWebSocketFactory {
  readonly sockets: RpcSocket[] = [];
  private readonly waiters = new Map<number, Deferred<RpcSocket>>();

  create(_url: string, _priority: DialPriority): WebSocketLike {
    const index = this.sockets.length;
    const socket = new RpcSocket(index > 0);
    this.sockets.push(socket);
    this.waiters.get(index)?.resolve(socket);
    if (index > 0) queueMicrotask(() => socket.fireOpen());
    return socket;
  }

  nextSocket(index: number): Promise<RpcSocket> {
    const present = this.sockets[index];
    if (present !== undefined) return Promise.resolve(present);
    let waiter = this.waiters.get(index);
    if (waiter === undefined) {
      waiter = new Deferred<RpcSocket>();
      this.waiters.set(index, waiter);
    }
    return waiter.promise;
  }
}

class StreamSocket implements StreamWebSocketLike {
  onopen: ((event: WebSocketOpenEvent) => void) | null = null;
  onmessage: ((event: StreamWebSocketMessageEvent) => void) | null = null;
  onerror: ((event: WebSocketErrorEvent) => void) | null = null;
  onclose: ((event: WebSocketCloseEvent) => void) | null = null;
  readonly sent: string[] = [];

  send(data: string | Uint8Array): void {
    if (typeof data === "string") this.sent.push(data);
  }

  close(_code: number, _reason: string): void {}

  fireOpen(): void {
    this.onopen?.({ type: "open" });
  }

  fireText(frame: object): void {
    this.onmessage?.({ type: "text", data: JSON.stringify(frame) });
  }

  fireClose(code: number, reason: string, wasClean: boolean): void {
    this.onclose?.({ code, reason, wasClean });
  }
}

class StreamSocketFactory implements IStreamWebSocketFactory {
  readonly sockets: StreamSocket[] = [];
  private readonly waiters = new Map<number, Deferred<StreamSocket>>();

  create(_url: string, _priority: DialPriority): StreamWebSocketLike {
    const index = this.sockets.length;
    const socket = new StreamSocket();
    this.sockets.push(socket);
    this.waiters.get(index)?.resolve(socket);
    return socket;
  }

  nextSocket(index: number): Promise<StreamSocket> {
    const present = this.sockets[index];
    if (present !== undefined) return Promise.resolve(present);
    let waiter = this.waiters.get(index);
    if (waiter === undefined) {
      waiter = new Deferred<StreamSocket>();
      this.waiters.set(index, waiter);
    }
    return waiter.promise;
  }
}

interface CapturedWatchState {
  readonly watch: UpdateRestartWatch;
  readonly entered: Promise<void>;
  readonly waitingForPredecessor: Promise<void>;
  readonly completed: () => boolean;
}

function capturedWatch(
  relay: TransportEvidenceRelay,
  hostId: string,
): CapturedWatchState {
  const original = relay.watchUpdateRestart(hostId);
  const wait = original.waitForEvidence;
  if (wait === undefined) throw new Error("the relay has no evidence waiter");
  const entered = new Deferred<void>();
  const waitingForPredecessor = new Deferred<void>();
  const admit = original.admitIncarnation;
  let completed = false;
  const watch: UpdateRestartWatch = Object.assign(original, {
    admitIncarnation: (
      owner: object,
      current: () => boolean,
      signal: AbortSignal,
    ): Promise<void> | undefined => {
      const pending = admit?.(owner, current, signal);
      if (pending !== undefined) waitingForPredecessor.resolve(undefined);
      return pending;
    },
    waitForEvidence: (signal: AbortSignal): Promise<boolean> => {
      const pending = wait(signal);
      entered.resolve(undefined);
      return pending.then((proved) => {
        completed = true;
        return proved;
      });
    },
  });
  return {
    watch,
    entered: entered.promise,
    waitingForPredecessor: waitingForPredecessor.promise,
    completed: () => completed,
  };
}

function hostEntry(hostId: string) {
  return {
    ...mockLocalHostEntry,
    hostId,
    websocketUrl: `ws://${hostId}/rpc`,
  };
}

function streamClient(
  hostId: string,
  factory: StreamSocketFactory,
  relay: TransportEvidenceRelay,
): WsStreamClient<typeof hostStreamRpcRegistry> {
  const lease = new MutableBearerLease("test-token", "test-user");
  return new WsStreamClient({
    registry: hostStreamRpcRegistry,
    hostId,
    userId: "test-user",
    endpoint: () => hostEntry(hostId),
    bearer: () => lease,
    auth: null,
    clock: null,
    hostCredentialMint: null,
    onHostCredentialState: null,
    evidence: relay,
    webSocketFactory: factory,
    dialTimeoutMs: 10_000,
    openAckTimeoutMs: 10_000,
    pingIntervalMs: 60_000,
    pongTimeoutMs: 120_000,
    initialBackoffMs: 60_000,
    maxBackoffMs: 60_000,
    clientIdentity: TEST_CLIENT_IDENTITY,
  });
}

async function startStream(
  client: WsStreamClient<typeof hostStreamRpcRegistry>,
  factory: StreamSocketFactory,
  socketIndex: number,
): Promise<{
  readonly session: IStreamSession;
  readonly socket: StreamSocket;
}> {
  const opened = new Deferred<void>();
  const session = client.subscribe("epic.subscribe", { epicId: "epic-1" });
  session.onStatusChange((status) => {
    if (status === "open") opened.resolve(undefined);
  });
  const socket = await factory.nextSocket(socketIndex);
  socket.fireOpen();
  const openText = socket.sent[0];
  if (openText === undefined) throw new Error("stream did not send OPEN");
  const open = JSON.parse(openText) as {
    readonly manifest: Record<
      string,
      { readonly major: number; readonly minor: number }
    >;
  };
  socket.fireText({ kind: "openAck", manifest: open.manifest });
  await opened.promise;
  return { session, socket };
}

function restartFrame(tombstoneId: string): HostFatalErrorFrame {
  return {
    kind: "fatalError",
    details: {
      code: HOST_RESTARTING_FATAL_CODE,
      reason: "The host is restarting for an update",
      incompatibleMethods: null,
      upgradeGuidance: null,
      retryable: false,
      restartIntent: { tombstoneId, expiresAt: null, cause: "update" },
    },
  };
}

function policy(
  relay: TransportEvidenceRelay,
  sleep: (delayMs: number) => Promise<void>,
): TransportRetryPolicy {
  return {
    maxRetries: 1,
    initialDelayMs: 0,
    maxDelayMs: 0,
    sleep,
    random: () => 0,
    watchUpdateRestart: (hostId) => relay.watchUpdateRestart(hostId),
  };
}

type PickOutcome =
  | { readonly kind: "resolved"; readonly value: unknown }
  | { readonly kind: "rejected"; readonly error: unknown };

function startPick(
  hostId: string,
  relay: TransportEvidenceRelay,
  rpcFactory: RpcSocketFactory,
  sleep: (delayMs: number) => Promise<void>,
): {
  readonly raw: WsRpcClient<typeof rpcRegistry>;
  readonly captured: CapturedWatchState;
  readonly outcome: Promise<PickOutcome>;
} {
  const raw = new WsRpcClient({
    registry: rpcRegistry,
    requestId: () => "install-request",
    webSocketFactory: rpcFactory,
    dialTimeoutMs: 10_000,
    frameTimeoutMs: 10_000,
    hostAttestationWindowMs: 0,
    evidence: relay,
    releasedHosts: processReleasedHosts,
    clientIdentity: TEST_CLIENT_IDENTITY,
  });
  const captured = capturedWatch(relay, hostId);
  const authority: HostRequestAuthority = {
    endpoint: hostEntry(hostId),
    bearer: new MutableBearerLease("test-token", "test-user"),
    abortSignal: new AbortController().signal,
  };
  const messenger = createDoorAwareRetryingMessenger<typeof rpcRegistry>(
    raw,
    policy(relay, sleep),
    () => false,
  );
  const outcome = messenger
    .request(
      "host.update.install",
      { version: "1.6.0", force: false, acceptStoreFormatLoss: false },
      {
        authority,
        idempotencyKey: "pick-key",
        replayMustBeKeyed: false,
        requiredHostMethodVersion: null,
        watchUpdateRestart: captured.watch,
      },
    )
    .then(
      (value) => ({ kind: "resolved" as const, value }),
      (error: unknown) => ({ kind: "rejected" as const, error }),
    );
  return { raw, captured, outcome };
}

async function acknowledgeUnary(socket: RpcSocket): Promise<void> {
  socket.fireOpen();
  const open = await socket.nextFrame((frame) => frame.kind === "open");
  if (open?.kind !== "open") throw new Error("unary did not send OPEN");
  socket.fireMessage({
    kind: "openAck",
    manifest: open.manifest,
    ...(open.optionalManifest === undefined
      ? {}
      : { optionalManifest: open.optionalManifest }),
    capabilities: [UNARY_CAPABILITY_IDEMPOTENCY_KEY],
  });
}

async function writtenInstall(socket: RpcSocket): Promise<ClientRequestFrame> {
  const frame = await socket.nextFrame(
    (candidate) =>
      candidate.kind === "request" &&
      candidate.method === "host.update.install",
  );
  if (frame.kind !== "request") throw new Error("expected an install request");
  return frame;
}

function updateRequests(factory: RpcSocketFactory): ClientRequestFrame[] {
  return factory.sockets.flatMap((socket) =>
    socket.frames.filter(
      (frame): frame is ClientRequestFrame =>
        frame.kind === "request" && frame.method === "host.update.install",
    ),
  );
}

async function connectedRemoteSession(
  hostId: string,
  evidence: TransportEvidenceRelay,
) {
  const relay = new FakeRelayHost();
  relay.floorRpcManifest = { "host.status": { major: 1, minor: 0 } };
  relay.optionalRpcManifest = { "host.update.install": { major: 1, minor: 0 } };
  let request = 0;
  const session = new RemoteSession<
    typeof rpcRegistry,
    typeof emptyStreamRegistry
  >({
    hostId,
    attachBaseUrl: "wss://relay.test/attach",
    hostStaticPublicKey: relay.hostStaticPublicKey,
    grantProvider: async () => ({
      kind: "ok",
      grant: { grant: "grant-jws", expiresInSeconds: 300 },
    }),
    releasedSignOn: null,
    hostToken: () => "test-token",
    auth: null,
    door: null,
    showsNobodySignedIn: false,
    clock: null,
    rpcRegistry,
    streamRegistry: emptyStreamRegistry,
    webSocketFactory: relay.factory,
    requestId: () => `remote-request-${++request}`,
    evidence,
    clientIdentity: TEST_CLIENT_IDENTITY,
    livenessProbe: null,
  });
  onTestFinished(() => session.close());
  await session.sendUnary(
    "host.status",
    {},
    null,
    null,
    null,
    undefined,
    false,
    null,
  );
  return { session, relay };
}

describe("local unary picks with a sibling stream carrying restart evidence", () => {
  it.each(["direct only", "after a retired relay session"] as const)(
    "waits for the local sibling's typed fatal after the sent unary closes (%s)",
    async (history) => {
      const hostId = "pick-sibling-unary-then-update";
      const relay = new TransportEvidenceRelay();
      if (history === "after a retired relay session") {
        const retired = await connectedRemoteSession(hostId, relay);
        retired.session.close();
      }
      processReleasedHosts.observeInstance(hostId, "predecessor");
      const rpcFactory = new RpcSocketFactory();
      const streamFactory = new StreamSocketFactory();
      const streamClientInstance = streamClient(hostId, streamFactory, relay);
      const sibling = await startStream(streamClientInstance, streamFactory, 0);
      const pick = startPick(hostId, relay, rpcFactory, async () => undefined);
      onTestFinished(() => {
        sibling.session.close();
        streamClientInstance.close("test-finished");
        pick.raw.releaseIdleLocalSessions();
        processReleasedHosts.forgetAll();
      });

      const unary = await rpcFactory.nextSocket(0);
      await acknowledgeUnary(unary);
      const sent = await writtenInstall(unary);
      expect(sent.idempotencyKey).toBe("pick-key");
      unary.fireClose(1006, "connection lost", false);
      await pick.captured.entered;

      sibling.socket.fireText(restartFrame("update-after-unary-loss"));

      const outcome = await pick.outcome;
      expect(outcome.kind).toBe("rejected");
      if (outcome.kind !== "rejected")
        throw new Error("the pick unexpectedly resolved");
      expect(outcome.error).toBeInstanceOf(HostUpdateRestartError);
      expect(pick.captured.completed()).toBe(true);
      expect(rpcFactory.sockets).toHaveLength(1);
      expect(updateRequests(rpcFactory)).toHaveLength(1);
    },
  );

  it("accepts a typed fatal on the pick's own socket while the sibling remains open", async () => {
    const hostId = "pick-fatal-is-its-own-answer";
    processReleasedHosts.observeInstance(hostId, "predecessor");
    const relay = new TransportEvidenceRelay();
    const rpcFactory = new RpcSocketFactory();
    const streamFactory = new StreamSocketFactory();
    const streams = streamClient(hostId, streamFactory, relay);
    const sibling = await startStream(streams, streamFactory, 0);
    const pick = startPick(hostId, relay, rpcFactory, async () => undefined);
    onTestFinished(() => {
      sibling.session.close();
      streams.close("test-finished");
      pick.raw.releaseIdleLocalSessions();
      processReleasedHosts.forgetAll();
    });

    const unary = await rpcFactory.nextSocket(0);
    await acknowledgeUnary(unary);
    await writtenInstall(unary);
    unary.fireMessage(restartFrame("typed-fatal-on-pick"));

    expect(await pick.outcome).toMatchObject({
      kind: "rejected",
      error: expect.any(HostUpdateRestartError),
    });
    expect(pick.captured.completed()).toBe(false);
    expect(rpcFactory.sockets).toHaveLength(1);
    expect(updateRequests(rpcFactory)).toHaveLength(1);
  });

  it("keeps simultaneous direct and relay picks bound to their own evidence", async () => {
    const hostId = "pick-both-routes-open";
    processReleasedHosts.observeInstance(hostId, "direct-process");
    const evidence = new TransportEvidenceRelay();
    const streamsFactory = new StreamSocketFactory();
    const streams = streamClient(hostId, streamsFactory, evidence);
    const sibling = await startStream(streams, streamsFactory, 0);
    onTestFinished(() => {
      sibling.session.close();
      streams.close("test-finished");
      processReleasedHosts.forgetAll();
    });
    const remote = await connectedRemoteSession(hostId, evidence);

    const directFactory = new RpcSocketFactory();
    const direct = startPick(
      hostId,
      evidence,
      directFactory,
      async () => undefined,
    );
    onTestFinished(() => direct.raw.releaseIdleLocalSessions());
    const directSocket = await directFactory.nextSocket(0);
    await acknowledgeUnary(directSocket);
    await writtenInstall(directSocket);

    remote.relay.skipUnaryAutoRespond = true;
    const remoteWritten = remote.relay.received.next(
      (message) =>
        message.type === MuxFrameType.REQUEST &&
        message.json?.method === "host.update.install",
    );
    const remoteMessenger = createDoorAwareRetryingMessenger<
      typeof rpcRegistry
    >(
      new RemoteHostMessenger<typeof rpcRegistry, typeof emptyStreamRegistry>(
        remote.session,
      ),
      policy(evidence, async () => undefined),
      () => false,
    );
    const remoteResult = remoteMessenger
      .request(
        "host.update.install",
        { version: "1.6.0", force: false, acceptStoreFormatLoss: false },
        {
          authority: {
            endpoint: hostEntry(hostId),
            bearer: new MutableBearerLease("test-token", "test-user"),
            abortSignal: new AbortController().signal,
          },
          idempotencyKey: "remote-pick",
          replayMustBeKeyed: false,
          requiredHostMethodVersion: null,
        },
      )
      .catch((cause: unknown) => cause);
    await remoteWritten;

    directSocket.fireClose(1006, "direct connection lost", false);
    await direct.captured.entered;
    await remote.relay.sendStreamFatal(
      SESSION_CONTROL_STREAM_ID,
      restartFrame("relay-only-update").details,
    );

    expect(await remoteResult).toBeInstanceOf(HostUpdateRestartError);
    expect(direct.captured.completed()).toBe(false);
    sibling.socket.fireClose(1006, "direct sibling closed", false);
    const directResult = await direct.outcome;
    expect(directResult.kind).toBe("rejected");
    if (directResult.kind !== "rejected")
      throw new Error("direct pick unexpectedly returned");
    expect(directResult.error).not.toBeInstanceOf(HostUpdateRestartError);
    expect(updateRequests(directFactory)).toHaveLength(1);
    expect(
      remote.relay.unaryRequests.filter(
        (request) => request.method === "host.update.install",
      ),
    ).toHaveLength(1);
  });

  it("keeps an update fatal that arrives first while the same-process unary is still open", async () => {
    const hostId = "pick-sibling-update-then-unary";
    processReleasedHosts.observeInstance(hostId, "predecessor");
    const relay = new TransportEvidenceRelay();
    const rpcFactory = new RpcSocketFactory();
    const streamFactory = new StreamSocketFactory();
    const streamClientInstance = streamClient(hostId, streamFactory, relay);
    const sibling = await startStream(streamClientInstance, streamFactory, 0);
    const pick = startPick(hostId, relay, rpcFactory, async () => undefined);
    onTestFinished(() => {
      sibling.session.close();
      streamClientInstance.close("test-finished");
      pick.raw.releaseIdleLocalSessions();
      processReleasedHosts.forgetAll();
    });

    const unary = await rpcFactory.nextSocket(0);
    await acknowledgeUnary(unary);
    const sent = await writtenInstall(unary);
    expect(sent.idempotencyKey).toBe("pick-key");

    sibling.socket.fireText(restartFrame("update-before-unary-loss"));
    unary.fireClose(1006, "connection lost", false);

    const outcome = await pick.outcome;
    expect(outcome.kind).toBe("rejected");
    if (outcome.kind !== "rejected")
      throw new Error("the pick unexpectedly resolved");
    expect(outcome.error).toBeInstanceOf(HostUpdateRestartError);
    expect(pick.captured.completed()).toBe(true);
    expect(rpcFactory.sockets).toHaveLength(1);
    expect(updateRequests(rpcFactory)).toHaveLength(1);
  });

  it("preserves a sent unary failure when its same-process sibling closes without an update frame", async () => {
    const hostId = "pick-sibling-no-update-frame";
    processReleasedHosts.observeInstance(hostId, "predecessor");
    const relay = new TransportEvidenceRelay();
    const rpcFactory = new RpcSocketFactory();
    const streamFactory = new StreamSocketFactory();
    const streamClientInstance = streamClient(hostId, streamFactory, relay);
    const sibling = await startStream(streamClientInstance, streamFactory, 0);
    const pick = startPick(hostId, relay, rpcFactory, async () => undefined);
    onTestFinished(() => {
      sibling.session.close();
      streamClientInstance.close("test-finished");
      pick.raw.releaseIdleLocalSessions();
      processReleasedHosts.forgetAll();
    });

    const unary = await rpcFactory.nextSocket(0);
    await acknowledgeUnary(unary);
    const sent = await writtenInstall(unary);
    expect(sent.idempotencyKey).toBe("pick-key");
    unary.fireClose(1006, "connection lost", false);
    await pick.captured.entered;

    sibling.socket.fireClose(1006, "sibling closed", false);

    const outcome = await pick.outcome;
    expect(outcome.kind).toBe("rejected");
    if (outcome.kind !== "rejected")
      throw new Error("the pick unexpectedly resolved");
    expect(outcome.error).not.toBeInstanceOf(HostUpdateRestartError);
    expect(outcome.error).toBeInstanceOf(Error);
    expect(pick.captured.completed()).toBe(true);
    expect(rpcFactory.sockets).toHaveLength(1);
    expect(updateRequests(rpcFactory)).toHaveLength(1);
  });

  it("does not let a successor stream ACK finish the old pick while its sibling is held", async () => {
    const hostId = "pick-sibling-successor-ack";
    processReleasedHosts.observeInstance(hostId, "predecessor");
    const relay = new TransportEvidenceRelay();
    const rpcFactory = new RpcSocketFactory();
    const oldStreamFactory = new StreamSocketFactory();
    const oldStreamClient = streamClient(hostId, oldStreamFactory, relay);
    const oldSibling = await startStream(oldStreamClient, oldStreamFactory, 0);
    const pick = startPick(hostId, relay, rpcFactory, async () => undefined);
    onTestFinished(() => {
      oldSibling.session.close();
      oldStreamClient.close("test-finished");
      pick.raw.releaseIdleLocalSessions();
      processReleasedHosts.forgetAll();
    });

    const unary = await rpcFactory.nextSocket(0);
    await acknowledgeUnary(unary);
    const sent = await writtenInstall(unary);
    expect(sent.idempotencyKey).toBe("pick-key");
    unary.fireClose(1006, "connection lost", false);
    await pick.captured.entered;

    processReleasedHosts.observeInstance(hostId, "successor");
    const successorFactory = new StreamSocketFactory();
    const successorClient = streamClient(hostId, successorFactory, relay);
    const successor = await startStream(successorClient, successorFactory, 0);
    onTestFinished(() => {
      successor.session.close();
      successorClient.close("test-finished");
    });
    relay.reportRestartIntent(hostId, "ownerless-update", null, "update");
    relay.reportUpdateRestartIntent({
      hostId,
      owner: processReleasedHosts.currentInstance(hostId),
      tombstoneId: "successor-update",
      expiresAt: null,
      localOrigin: "successor",
    });
    expect(pick.captured.watch()).toBe(false);
    expect(pick.captured.completed()).toBe(false);

    oldSibling.socket.fireText(restartFrame("late-old-process-update"));
    oldSibling.session.close();
    oldStreamClient.close("old-process-restart");

    const outcome = await pick.outcome;
    expect(outcome.kind).toBe("rejected");
    if (outcome.kind !== "rejected")
      throw new Error("the pick unexpectedly resolved");
    expect(outcome.error).toBeInstanceOf(HostUpdateRestartError);
    expect(pick.captured.completed()).toBe(true);
    expect(rpcFactory.sockets).toHaveLength(1);
    expect(updateRequests(rpcFactory)).toHaveLength(1);
    expect(successorFactory.sockets).toHaveLength(1);
  });

  it("retries a pre-send loss on the same observed incarnation", async () => {
    const hostId = "pick-unsent-same-incarnation";
    processReleasedHosts.observeInstance(hostId, "same-process");
    const relay = new TransportEvidenceRelay();
    const rpcFactory = new RpcSocketFactory();
    const delayEntered = new Deferred<void>();
    const delayReleased = new Deferred<void>();
    const pick = startPick(hostId, relay, rpcFactory, () => {
      delayEntered.resolve(undefined);
      return delayReleased.promise;
    });
    onTestFinished(() => {
      pick.raw.releaseIdleLocalSessions();
      processReleasedHosts.forgetAll();
    });

    const first = await rpcFactory.nextSocket(0);
    first.fireOpen();
    await first.nextFrame((frame) => frame.kind === "open");
    first.fireClose(1006, "closed before openAck", false);
    await delayEntered.promise;
    delayReleased.resolve(undefined);

    const retry = await rpcFactory.nextSocket(1);
    await writtenInstall(retry);
    const outcome = await pick.outcome;
    expect(outcome.kind).toBe("resolved");
    expect(updateRequests(rpcFactory)).toHaveLength(1);
  });

  it("does not claim an unobserved process while its first local OPEN is held", async () => {
    const hostId = "pick-first-process-observation";
    const relay = new TransportEvidenceRelay();
    const rpcFactory = new RpcSocketFactory();
    const pick = startPick(hostId, relay, rpcFactory, async () => undefined);
    onTestFinished(() => pick.raw.releaseIdleLocalSessions());

    const first = await rpcFactory.nextSocket(0);
    first.fireOpen();
    await first.nextFrame((frame) => frame.kind === "open");
    expect(pick.captured.watch.hasIncarnation?.()).toBe(false);

    processReleasedHosts.observeInstance(hostId, "first-observed-process");
    await acknowledgeUnary(first);
    const frame = await writtenInstall(first);
    first.fireMessage({
      kind: "response",
      requestId: frame.requestId,
      method: frame.method,
      schemaVersion: frame.schemaVersion,
      result: { accepted: true },
      error: null,
    });

    expect((await pick.outcome).kind).toBe("resolved");
    expect(updateRequests(rpcFactory)).toHaveLength(1);
  });

  it("retries when the first socket throws before accepting any request bytes", async () => {
    const hostId = "pick-local-write-refused";
    processReleasedHosts.observeInstance(hostId, "same-process");
    const relay = new TransportEvidenceRelay();
    const rpcFactory = new RpcSocketFactory();
    const pick = startPick(hostId, relay, rpcFactory, async () => undefined);
    onTestFinished(() => pick.raw.releaseIdleLocalSessions());

    const first = await rpcFactory.nextSocket(0);
    first.refuseRequestWrite = true;
    await acknowledgeUnary(first);
    const retry = await Promise.race([
      rpcFactory.nextSocket(1),
      pick.outcome.then(() => null),
    ]);
    if (retry === null)
      throw new Error("the pick settled before it could retry");
    await writtenInstall(retry);

    expect((await pick.outcome).kind).toBe("resolved");
    expect(updateRequests(rpcFactory)).toHaveLength(1);
  });

  it.each([
    "update before successor",
    "update after successor",
    "ordinary loss",
  ] as const)(
    "holds a pre-send retry for its predecessor's evidence (%s)",
    async (ordering) => {
      const hostId = `pick-unsent-replaced-${ordering.replaceAll(" ", "-")}`;
      processReleasedHosts.observeInstance(hostId, "predecessor");
      const relay = new TransportEvidenceRelay();
      const rpcFactory = new RpcSocketFactory();
      const streamFactory = new StreamSocketFactory();
      const streams = streamClient(hostId, streamFactory, relay);
      const sibling = await startStream(streams, streamFactory, 0);
      const delayEntered = new Deferred<void>();
      const delayReleased = new Deferred<void>();
      const pick = startPick(hostId, relay, rpcFactory, () => {
        delayEntered.resolve(undefined);
        return delayReleased.promise;
      });
      onTestFinished(() => {
        sibling.session.close();
        streams.close("test-finished");
        pick.raw.releaseIdleLocalSessions();
      });

      const first = await rpcFactory.nextSocket(0);
      first.fireOpen();
      await first.nextFrame((frame) => frame.kind === "open");
      first.fireClose(1006, "closed before openAck", false);
      await delayEntered.promise;
      processReleasedHosts.observeInstance(hostId, "successor");
      if (ordering === "update before successor") {
        sibling.socket.fireText(restartFrame("restart-before-successor"));
        const successorFactory = new StreamSocketFactory();
        const successorClient = streamClient(hostId, successorFactory, relay);
        const successor = await startStream(
          successorClient,
          successorFactory,
          0,
        );
        onTestFinished(() => {
          successor.session.close();
          successorClient.close("test-finished");
        });
      }
      delayReleased.resolve(undefined);

      if (ordering !== "update before successor") {
        const held = await Promise.race([
          pick.captured.waitingForPredecessor.then(() => true),
          pick.outcome.then(() => false),
        ]);
        expect(held).toBe(true);
        expect(updateRequests(rpcFactory)).toHaveLength(0);
        if (ordering === "ordinary loss") {
          sibling.socket.fireClose(1006, "ordinary loss", false);
        } else {
          sibling.socket.fireText(restartFrame("restart-after-successor"));
        }
      }

      const outcome = await pick.outcome;
      if (ordering === "ordinary loss") {
        expect(outcome.kind).toBe("resolved");
        expect(updateRequests(rpcFactory)).toHaveLength(1);
      } else {
        expect(outcome).toEqual({
          kind: "rejected",
          error: expect.any(HostUpdateRestartError),
        });
        expect(updateRequests(rpcFactory)).toHaveLength(0);
      }
    },
  );
});

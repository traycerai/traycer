import { expect, it, onTestFinished, vi } from "vitest";
import { z } from "zod";
import {
  defineRpcContract,
  defineVersionedRpcRegistry,
  UNARY_CAPABILITY_GRACEFUL_SHUTDOWN,
  UNARY_CAPABILITY_IDEMPOTENCY_KEY,
  UNARY_CAPABILITY_PERSISTENT_SESSION,
  UNARY_CAPABILITY_SHUTDOWN_REFUSAL,
  type ClientRequestFrame,
  type HostResponseFrame,
  type HostShutdownNoticeFrame,
} from "@traycer/protocol/framework/index";
import { MutableBearerLease } from "../../auth/bearer-source";
import { NO_TRANSPORT_EVIDENCE } from "../../host-selection/transport-evidence";
import { TEST_CLIENT_IDENTITY } from "../../test-fixtures/client-identity";
import {
  HostRequestAbortedError,
  mayHaveReachedHost,
  RetryableTransportError,
  ShutdownDispatchedRequestError,
  type HostRequestOptions,
} from "../host-messenger";
import {
  createRetryingMessenger,
  DEFAULT_TRANSPORT_RETRY_POLICY,
} from "../retrying-messenger";
import { LocalUnarySessionDirectory } from "../local-unary-session";
import {
  createReleasedHostMemory,
  type ReleasedHostMemory,
} from "../released-sign-on";
import { createWhatwgWebSocketFactory } from "../whatwg-ws-factory";
import type { WebSocketLike, WebSocketMessageEvent } from "../ws-factory";
import { WsRpcClient } from "../ws-rpc-client";
import {
  startLocalUnaryPeer,
  type LocalUnaryPeer,
} from "./fixtures/local-unary-peer";

const echo = defineRpcContract({
  method: "host.echo",
  schemaVersion: { major: 1, minor: 0 },
  requestSchema: z.object({ text: z.string() }),
  responseSchema: z.object({ text: z.string() }),
});

const registry = defineVersionedRpcRegistry({
  "host.echo": {
    1: {
      latestMinor: 0,
      versions: { 0: { contract: echo, upgradeFromPreviousVersion: null } },
      downgradePathsFromLatest: {},
    },
  },
});

function reply(request: ClientRequestFrame): HostResponseFrame {
  return {
    kind: "response",
    requestId: request.requestId,
    method: request.method,
    schemaVersion: request.schemaVersion,
    result: request.params,
    error: null,
  };
}

const notice: HostShutdownNoticeFrame = {
  kind: "shutdownNotice",
  unresolvedRequestIds: [],
};

function observeShutdownNotice(
  socket: WebSocketLike,
  onNotice: () => void,
  batchAckAndNotice: boolean,
): void {
  let receive: WebSocketLike["onmessage"] = null;
  let ack: WebSocketMessageEvent | null = null;
  Object.defineProperty(socket, "onmessage", {
    get: () => (event: WebSocketMessageEvent) => {
      const frame: unknown = JSON.parse(String(event.data));
      const kind =
        typeof frame === "object" && frame !== null && "kind" in frame
          ? frame.kind
          : null;
      if (batchAckAndNotice && kind === "openAck") {
        ack = event;
        return;
      }
      if (ack !== null) {
        const buffered = ack;
        ack = null;
        receive?.(buffered);
      }
      receive?.(event);
      if (kind === "shutdownNotice") onNotice();
    },
    set: (listener: WebSocketLike["onmessage"]) => {
      receive = listener;
    },
  });
}

function freezeClientTimers(): void {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
}

it("seals the originating socket while keeping both replies and allows a successor", async () => {
  const peer = await startLocalUnaryPeer();
  freezeClientTimers();
  const native = createWhatwgWebSocketFactory();
  const noticed = Promise.withResolvers<void>();
  const closeCalls: string[] = [];
  let sockets = 0;
  let sequence = 0;
  const client = new WsRpcClient<typeof registry>({
    clientIdentity: TEST_CLIENT_IDENTITY,
    registry,
    requestId: () => String(++sequence),
    webSocketFactory: {
      create(url, priority) {
        const socket = native.create(url, priority);
        if (++sockets !== 1) return socket;
        observeShutdownNotice(socket, noticed.resolve, false);
        const close = socket.close.bind(socket);
        socket.close = (code, reason) => {
          closeCalls.push(reason);
          close(code, reason);
        };
        return socket;
      },
    },
    dialTimeoutMs: 1_000,
    frameTimeoutMs: 1_000,
    hostAttestationWindowMs: 0,
    evidence: NO_TRANSPORT_EVIDENCE,
  });
  const authority = {
    endpoint: {
      hostId: "graceful-test-host",
      websocketUrl: peer.url,
    },
    bearer: new MutableBearerLease("fixture-bearer", "fixture-user"),
    abortSignal: new AbortController().signal,
  };
  function request(text: string): Promise<{ text: string }> {
    const pending = client.request(
      "host.echo",
      { text },
      {
        authority,
        replayMustBeKeyed: false,
        requiredHostMethodVersion: null,
        idempotencyKey: null,
      },
    );
    void pending.catch(() => undefined);
    return pending;
  }

  const first = request("old first");
  const open = await peer.next();
  if (open.kind !== "frame" || open.frame.kind !== "open") {
    throw new Error("expected an OPEN from the first client");
  }
  expect(open.frame.capabilities).toEqual(
    expect.arrayContaining([
      UNARY_CAPABILITY_GRACEFUL_SHUTDOWN,
      UNARY_CAPABILITY_SHUTDOWN_REFUSAL,
    ]),
  );
  peer.send(open.connection, {
    kind: "openAck",
    manifest: open.frame.manifest,
    optionalManifest: open.frame.optionalManifest,
    capabilities: [
      UNARY_CAPABILITY_PERSISTENT_SESSION,
      UNARY_CAPABILITY_GRACEFUL_SHUTDOWN,
    ],
  });
  const firstRequest = await peer.next();
  if (firstRequest.kind !== "frame" || firstRequest.frame.kind !== "request") {
    throw new Error("expected the first request");
  }
  expect(firstRequest.connection).toBe(open.connection);
  const second = request("old second");
  const secondRequest = await peer.next();
  if (
    secondRequest.kind !== "frame" ||
    secondRequest.frame.kind !== "request"
  ) {
    throw new Error("expected the second request");
  }
  expect(secondRequest.connection).toBe(open.connection);

  peer.send(open.connection, notice);
  await noticed.promise;
  expect(closeCalls).toEqual([]);

  const successor = request("successor");
  const newOpen = await peer.next();
  if (newOpen.kind !== "frame" || newOpen.frame.kind !== "open") {
    throw new Error("the successor did not open a new connection");
  }
  expect(newOpen.connection).not.toBe(open.connection);
  // The second call acquires a hold on this same-key successor while its
  // real OPEN is waiting for ACK. A must acknowledge independently.
  const held = Promise.withResolvers<void>();
  const acquire = LocalUnarySessionDirectory.prototype.acquireDialHold;
  const hold = vi
    .spyOn(LocalUnarySessionDirectory.prototype, "acquireDialHold")
    .mockImplementation(
      function (this: LocalUnarySessionDirectory<typeof registry>, key) {
        const result = acquire.call(this, key);
        held.resolve();
        return result;
      },
    );
  onTestFinished(() => {
    hold.mockRestore();
  });
  const waiting = request("same-key successor waiter");
  await held.promise;

  peer.send(firstRequest.connection, reply(firstRequest.frame));
  await expect(first).resolves.toStrictEqual({ text: "old first" });
  expect(closeCalls).toEqual([]);
  peer.send(secondRequest.connection, reply(secondRequest.frame));
  await expect(second).resolves.toStrictEqual({ text: "old second" });
  expect(await peer.next()).toMatchObject({
    kind: "close",
    connection: open.connection,
  });
  expect(closeCalls).toHaveLength(1);

  peer.send(newOpen.connection, {
    kind: "openAck",
    manifest: newOpen.frame.manifest,
    optionalManifest: newOpen.frame.optionalManifest,
    capabilities: [UNARY_CAPABILITY_PERSISTENT_SESSION],
  });
  const firstSuccessor = await receiveRequest(peer, newOpen.connection);
  const secondSuccessor = await receiveRequest(peer, newOpen.connection);
  peer.send(newOpen.connection, reply(firstSuccessor));
  peer.send(newOpen.connection, reply(secondSuccessor));
  await expect(successor).resolves.toStrictEqual({ text: "successor" });
  await expect(waiting).resolves.toStrictEqual({
    text: "same-key successor waiter",
  });
  expect(hold).toHaveBeenCalledOnce();
});

function makeRealClient(
  url: string,
  hostAttestationWindowMs: number,
  requestId: () => string,
  releasedHosts: ReleasedHostMemory | "batch-ack-and-notice" | undefined,
): {
  readonly client: WsRpcClient<typeof registry>;
  readonly options: HostRequestOptions;
  readonly dialCount: () => number;
  readonly noticeReceived: Promise<void>;
} {
  const native = createWhatwgWebSocketFactory();
  let dials = 0;
  const noticed = Promise.withResolvers<void>();
  return {
    client: new WsRpcClient({
      clientIdentity: TEST_CLIENT_IDENTITY,
      registry,
      requestId,
      ...(typeof releasedHosts === "object" ? { releasedHosts } : {}),
      webSocketFactory: {
        create(url, priority) {
          dials += 1;
          const socket = native.create(url, priority);
          observeShutdownNotice(
            socket,
            noticed.resolve,
            releasedHosts === "batch-ack-and-notice",
          );
          return socket;
        },
      },
      dialTimeoutMs: 1_000,
      frameTimeoutMs: 1_000,
      hostAttestationWindowMs,
      evidence: NO_TRANSPORT_EVIDENCE,
    }),
    options: {
      authority: {
        endpoint: { hostId: "graceful-single-test-host", websocketUrl: url },
        bearer: new MutableBearerLease("fixture-bearer", "fixture-user"),
        abortSignal: new AbortController().signal,
      },
      replayMustBeKeyed: false,
      requiredHostMethodVersion: null,
      idempotencyKey: "fixture-key",
    },
    dialCount: () => dials,
    noticeReceived: noticed.promise,
  };
}

async function acknowledge(
  peer: LocalUnaryPeer,
  capabilities: readonly string[],
): Promise<number> {
  const open = await peer.next();
  if (open.kind !== "frame" || open.frame.kind !== "open") {
    throw new Error("expected an OPEN");
  }
  peer.send(open.connection, {
    kind: "openAck",
    manifest: open.frame.manifest,
    optionalManifest: open.frame.optionalManifest,
    capabilities,
  });
  return open.connection;
}

async function receiveRequest(
  peer: LocalUnaryPeer,
  connection: number,
): Promise<ClientRequestFrame> {
  const incoming = await peer.next();
  if (incoming.kind !== "frame" || incoming.frame.kind !== "request") {
    throw new Error("expected a REQUEST");
  }
  expect(incoming.connection).toBe(connection);
  return incoming.frame;
}

it("does not reuse a cancelled request's wire ID for a caller's next request", async () => {
  const peer = await startLocalUnaryPeer();
  freezeClientTimers();
  let calls = 0;
  const { client, options, dialCount, noticeReceived } = makeRealClient(
    peer.url,
    0,
    () => {
      calls += 1;
      if (calls === 1) return "keeper-caller-id";
      if (calls === 4) return "final-caller-id";
      return "reusable-caller-id";
    },
    undefined,
  );
  const keeper = client.request("host.echo", { text: "keeper" }, options);
  void keeper.catch(() => undefined);
  const connection = await acknowledge(peer, [
    UNARY_CAPABILITY_PERSISTENT_SESSION,
    UNARY_CAPABILITY_GRACEFUL_SHUTDOWN,
  ]);
  const keeperRequest = await receiveRequest(peer, connection);
  const abort = new AbortController();
  const cancelled = client.request(
    "host.echo",
    { text: "cancelled" },
    {
      ...options,
      authority: { ...options.authority, abortSignal: abort.signal },
    },
  );
  void cancelled.catch(() => undefined);
  const oldRequest = await receiveRequest(peer, connection);

  abort.abort();
  await expect(cancelled).rejects.toBeInstanceOf(HostRequestAbortedError);
  expect(await peer.next()).toStrictEqual({
    kind: "frame",
    connection,
    frame: { kind: "cancel", requestId: oldRequest.requestId },
  });
  const stillOwed = client.request(
    "host.echo",
    { text: "still owed" },
    options,
  );
  void stillOwed.catch(() => undefined);
  const newRequest = await receiveRequest(peer, connection);
  expect(newRequest.requestId).not.toBe(oldRequest.requestId);
  const lastAbort = new AbortController();
  const last = client.request(
    "host.echo",
    { text: "last owed" },
    {
      ...options,
      authority: { ...options.authority, abortSignal: lastAbort.signal },
    },
  );
  void last.catch(() => undefined);
  const lastRequest = await receiveRequest(peer, connection);
  peer.send(connection, {
    kind: "shutdownNotice",
    unresolvedRequestIds: [oldRequest.requestId],
  });
  await noticeReceived;
  peer.send(connection, reply(keeperRequest));
  await expect(keeper).resolves.toStrictEqual({ text: "keeper" });
  peer.send(connection, reply(newRequest));
  await expect(stillOwed).resolves.toStrictEqual({ text: "still owed" });
  lastAbort.abort();
  await expect(last).rejects.toBeInstanceOf(HostRequestAbortedError);
  expect(await peer.next()).toStrictEqual({
    kind: "frame",
    connection,
    frame: { kind: "cancel", requestId: lastRequest.requestId },
  });
  expect(await peer.next()).toMatchObject({ kind: "close", connection });
  expect(dialCount()).toBe(1);
});

it("does not replay a listed keyed one-shot already waiting in attestation grace", async () => {
  const peer = await startLocalUnaryPeer();
  const { client, options, dialCount } = makeRealClient(
    peer.url,
    500,
    () => "attestation-caller-id",
    undefined,
  );
  const retryGate = vi.fn(async () => {
    throw new Error("the written request entered retry backoff");
  });
  const retrying = createRetryingMessenger<typeof registry>(client, {
    ...DEFAULT_TRANSPORT_RETRY_POLICY,
    sleep: retryGate,
  });
  const responseTimeoutMs = 100;
  const pending = retrying.requestWithResponseTimeout(
    "host.echo",
    { text: "written" },
    responseTimeoutMs,
    options,
  );
  void pending.catch(() => undefined);
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  try {
    const connection = await acknowledge(peer, [
      UNARY_CAPABILITY_GRACEFUL_SHUTDOWN,
      UNARY_CAPABILITY_IDEMPOTENCY_KEY,
    ]);
    const request = await receiveRequest(peer, connection);
    expect(request.idempotencyKey).toBe(options.idempotencyKey);
    await vi.advanceTimersByTimeAsync(responseTimeoutMs);

    peer.send(connection, {
      kind: "shutdownNotice",
      unresolvedRequestIds: [request.requestId],
    });
    const failure = await pending.catch((cause: unknown) => cause);
    expect(failure).toBeInstanceOf(ShutdownDispatchedRequestError);
    expect(mayHaveReachedHost(failure)).toBe(true);
    expect(await peer.next()).toMatchObject({ kind: "close", connection });
    expect(retryGate).not.toHaveBeenCalled();
    expect(dialCount()).toBe(1);
  } finally {
    vi.useRealTimers();
  }
});

it.each([
  ["missing", { kind: "shutdownNotice" }],
  [
    "containing an empty ID",
    { kind: "shutdownNotice", unresolvedRequestIds: [""] },
  ],
] as const)(
  "rejects a negotiated notice with its list %s",
  async (_name, malformed) => {
    const peer = await startLocalUnaryPeer();
    const { client, options } = makeRealClient(
      peer.url,
      0,
      () => "malformed-caller-id",
      undefined,
    );
    const pending = client.request("host.echo", { text: "written" }, options);
    void pending.catch(() => undefined);
    const connection = await acknowledge(peer, [
      UNARY_CAPABILITY_GRACEFUL_SHUTDOWN,
    ]);
    await receiveRequest(peer, connection);

    peer.sendRaw(connection, JSON.stringify(malformed));
    await expect(pending).rejects.toThrow("Malformed host frame");
    expect(await peer.next()).toMatchObject({ kind: "close", connection });
  },
);

it("keeps an unlisted one-shot open from notice through timer expiry until its refusal arrives", async () => {
  const peer = await startLocalUnaryPeer();
  const { client, options, noticeReceived, dialCount } = makeRealClient(
    peer.url,
    500,
    () => "notice-before-timer",
    undefined,
  );
  const responseTimeoutMs = 100;
  const pending = client.requestWithResponseTimeout(
    "host.echo",
    { text: "awaiting definite refusal" },
    responseTimeoutMs,
    options,
  );
  void pending.catch(() => undefined);
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  try {
    const connection = await acknowledge(peer, [
      UNARY_CAPABILITY_GRACEFUL_SHUTDOWN,
    ]);
    const request = await receiveRequest(peer, connection);
    peer.send(connection, notice);
    await noticeReceived;
    await vi.advanceTimersByTimeAsync(responseTimeoutMs);

    const message = "The host is shutting down and cannot start new work.";
    peer.send(connection, {
      kind: "response",
      requestId: request.requestId,
      method: request.method,
      schemaVersion: request.schemaVersion,
      result: null,
      error: { code: "HOST_SHUTTING_DOWN", message, retryable: true },
    });
    await expect(pending).rejects.toMatchObject({
      requestId: request.requestId,
      message,
      replaySafetyFromKey: false,
      fatalDetails: { code: "HOST_SHUTTING_DOWN", retryable: true },
    });
    expect(await peer.next()).toMatchObject({ kind: "close", connection });
    expect(dialCount()).toBe(1);
  } finally {
    vi.useRealTimers();
  }
});

it("accepts A's true result after a late notice without retiring the published replacement", async () => {
  const oldPeer = await startLocalUnaryPeer();
  const replacement = await startLocalUnaryPeer();
  freezeClientTimers();
  const hosts = createReleasedHostMemory();
  let sequence = 0;
  const { client, options, noticeReceived, dialCount } = makeRealClient(
    oldPeer.url,
    0,
    () => String(++sequence),
    hosts,
  );
  const { hostId } = options.authority.endpoint;
  hosts.observeInstance(hostId, "100");
  const old = client.request("host.echo", { text: "result on A" }, options);
  void old.catch(() => undefined);
  const oldConnection = await acknowledge(oldPeer, [
    UNARY_CAPABILITY_GRACEFUL_SHUTDOWN,
    UNARY_CAPABILITY_PERSISTENT_SESSION,
  ]);
  const oldRequest = await receiveRequest(oldPeer, oldConnection);

  hosts.observeInstance(hostId, "200");
  const nextOptions = {
    ...options,
    authority: {
      ...options.authority,
      endpoint: { hostId, websocketUrl: replacement.url },
    },
  };
  const fresh = client.request(
    "host.echo",
    { text: "result on B" },
    nextOptions,
  );
  void fresh.catch(() => undefined);
  const freshConnection = await acknowledge(replacement, [
    UNARY_CAPABILITY_GRACEFUL_SHUTDOWN,
    UNARY_CAPABILITY_PERSISTENT_SESSION,
  ]);
  const freshRequest = await receiveRequest(replacement, freshConnection);

  oldPeer.send(oldConnection, notice);
  await noticeReceived;
  oldPeer.send(oldConnection, reply(oldRequest));
  await expect(old).resolves.toStrictEqual({ text: "result on A" });
  expect(await oldPeer.next()).toMatchObject({
    kind: "close",
    connection: oldConnection,
  });

  const followOn = client.request(
    "host.echo",
    { text: "B again" },
    nextOptions,
  );
  void followOn.catch(() => undefined);
  const newerRequest = await receiveRequest(replacement, freshConnection);
  replacement.send(freshConnection, reply(freshRequest));
  replacement.send(freshConnection, reply(newerRequest));
  await expect(fresh).resolves.toStrictEqual({ text: "result on B" });
  await expect(followOn).resolves.toStrictEqual({ text: "B again" });
  expect(dialCount()).toBe(2);
});

function shutdownRefusal(request: ClientRequestFrame): HostResponseFrame {
  return {
    ...reply(request),
    result: null,
    error: {
      code: "HOST_SHUTTING_DOWN",
      message: "The host is shutting down and cannot start new work.",
      retryable: true,
    },
  };
}

it("keeps a replaced draining socket open for the sibling of a stale refusal", async () => {
  const peer = await startLocalUnaryPeer();
  freezeClientTimers();
  const hosts = createReleasedHostMemory();
  let sequence = 0;
  const { client, options, noticeReceived, dialCount } = makeRealClient(
    peer.url,
    0,
    () => String(++sequence),
    hosts,
  );
  const { hostId } = options.authority.endpoint;
  hosts.observeInstance(hostId, "100");
  const keeper = client.request("host.echo", { text: "keeper" }, options);
  void keeper.catch(() => undefined);
  const connection = await acknowledge(peer, [
    UNARY_CAPABILITY_GRACEFUL_SHUTDOWN,
    UNARY_CAPABILITY_PERSISTENT_SESSION,
  ]);
  const owed = await receiveRequest(peer, connection);
  const abort = new AbortController();
  const cancelled = client.request(
    "host.echo",
    { text: "cancelled" },
    {
      ...options,
      authority: { ...options.authority, abortSignal: abort.signal },
    },
  );
  void cancelled.catch(() => undefined);
  const retired = await receiveRequest(peer, connection);
  const rejected = client.request("host.echo", { text: "still live" }, options);
  void rejected.catch(() => undefined);
  const refused = await receiveRequest(peer, connection);

  hosts.observeInstance(hostId, "200");
  peer.send(connection, notice);
  await noticeReceived;
  abort.abort();
  await expect(cancelled).rejects.toBeInstanceOf(HostRequestAbortedError);
  expect(await peer.next()).toStrictEqual({
    kind: "frame",
    connection,
    frame: { kind: "cancel", requestId: retired.requestId },
  });
  peer.send(connection, shutdownRefusal(retired));
  peer.send(connection, shutdownRefusal(refused));
  const failure = await rejected.catch((cause: unknown) => cause);
  expect(mayHaveReachedHost(failure)).toBe(true);
  expect(failure).not.toBeInstanceOf(ShutdownDispatchedRequestError);
  peer.send(connection, reply(owed));
  await expect(keeper).resolves.toStrictEqual({ text: "keeper" });
  expect(await peer.next()).toMatchObject({ kind: "close", connection });
  expect(dialCount()).toBe(1);
});

it("settles a listed live pooled request without replay while its sibling still gets a reply", async () => {
  const peer = await startLocalUnaryPeer();
  freezeClientTimers();
  let sequence = 0;
  const { client, options, dialCount } = makeRealClient(
    peer.url,
    0,
    () => String(++sequence),
    undefined,
  );
  const retryGate = vi.fn(async () => {
    throw new Error("a listed request must not enter retry backoff");
  });
  const retrying = createRetryingMessenger<typeof registry>(client, {
    ...DEFAULT_TRANSPORT_RETRY_POLICY,
    sleep: retryGate,
  });
  const listed = retrying.request("host.echo", { text: "listed" }, options);
  void listed.catch(() => undefined);
  const connection = await acknowledge(peer, [
    UNARY_CAPABILITY_GRACEFUL_SHUTDOWN,
    UNARY_CAPABILITY_PERSISTENT_SESSION,
    UNARY_CAPABILITY_IDEMPOTENCY_KEY,
  ]);
  const dispatched = await receiveRequest(peer, connection);
  expect(dispatched.idempotencyKey).toBe(options.idempotencyKey);
  const keeper = client.request(
    "host.echo",
    { text: "unlisted" },
    { ...options, idempotencyKey: "other-key" },
  );
  void keeper.catch(() => undefined);
  const owed = await receiveRequest(peer, connection);

  peer.send(connection, {
    kind: "shutdownNotice",
    unresolvedRequestIds: [dispatched.requestId],
  });
  const failure = await listed.catch((cause: unknown) => cause);
  expect(failure).toBeInstanceOf(ShutdownDispatchedRequestError);
  expect(mayHaveReachedHost(failure)).toBe(true);
  peer.send(connection, reply(owed));
  await expect(keeper).resolves.toStrictEqual({ text: "unlisted" });
  expect(await peer.next()).toMatchObject({ kind: "close", connection });
  expect(dialCount()).toBe(1);
  expect(retryGate).not.toHaveBeenCalled();
});

it.each(["one-shot", "persistent"] as const)(
  "writes no %s request when notice is delivered immediately after ACK",
  async (mode) => {
    const peer = await startLocalUnaryPeer();
    freezeClientTimers();
    const { client, options, dialCount } = makeRealClient(
      peer.url,
      0,
      () => "unwritten-id",
      "batch-ack-and-notice",
    );
    const pending = client.request(
      "host.echo",
      { text: "must not write" },
      options,
    );
    void pending.catch(() => undefined);
    const connection = await acknowledge(
      peer,
      mode === "persistent"
        ? [
            UNARY_CAPABILITY_GRACEFUL_SHUTDOWN,
            UNARY_CAPABILITY_PERSISTENT_SESSION,
          ]
        : [UNARY_CAPABILITY_GRACEFUL_SHUTDOWN],
    );
    peer.send(connection, notice);
    const failure = await pending.catch((cause: unknown) => cause);
    expect(failure).toBeInstanceOf(RetryableTransportError);
    expect(mayHaveReachedHost(failure)).toBe(false);
    expect(await peer.next()).toMatchObject({ kind: "close", connection });
    expect(dialCount()).toBe(1);
  },
);

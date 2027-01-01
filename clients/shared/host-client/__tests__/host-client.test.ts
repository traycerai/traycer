import { getEventListeners } from "node:events";
import { NO_TRANSPORT_EVIDENCE } from "@traycer-clients/shared/host-selection/transport-evidence";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  expectTypeOf,
  it,
  vi,
} from "vitest";
import { z } from "zod";
import {
  defineRpcContract,
  defineVersionedRpcRegistry,
} from "@traycer/protocol/framework/index";
import {
  guardHostDispatch,
  onHostHandoff,
} from "@traycer/protocol/host-transport/dispatch-lifetime";
import {
  createRequestContext,
  identityFromAuthenticatedUser,
  type RequestContext,
} from "@traycer/protocol/auth/request-context";
import {
  HOST_AVAILABILITY_SWEEP_WINDOW_MS,
  HostClient,
  type HostClientChangeEvent,
  type HostQueryInvalidationOptions,
  type IHostQueryInvalidator,
} from "../host-client";
import { MockHostMessenger } from "../mock/mock-host-messenger";
import {
  mockLocalHostEntry,
  mockRemoteHostEntry,
} from "../mock/mock-host-directory";
import type { HostDirectoryEntry } from "../host-directory";
import type { RemoteRegistration } from "../../host-transport/remote/remote-registration";
import { personalRemoteEntry } from "./routing-entry-fixtures";
import type { RemoteHostDirectoryEntry } from "../remote-fetcher";
import { WsRpcClient } from "../../host-transport/ws-rpc-client";
import {
  HostRequestAbortedError,
  HostMethodVersionUnsatisfiedError,
  HostRpcError,
  type RequiredHostMethodVersion,
} from "../../host-transport/host-messenger";
import type {
  IWebSocketFactory,
  WebSocketCloseEvent,
  WebSocketErrorEvent,
  WebSocketLike,
  WebSocketMessageEvent,
  WebSocketOpenEvent,
} from "../../host-transport/ws-factory";
import type {
  ClientFrame,
  ClientRequestFrame,
  HostFrame,
} from "@traycer/protocol/framework/ws-protocol";
import { removeNativeAbortHelpers } from "../../auth/__tests__/no-native-abort-helpers";
import { createAuthenticatedUserFixture } from "../../test-fixtures/authenticated-user";
import type { RpcSchedulingPolicy } from "../rpc-scheduling-policy";
import { TEST_CLIENT_IDENTITY } from "@traycer-clients/shared/test-fixtures/client-identity";

const pingV10 = defineRpcContract({
  method: "host.ping",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: z.object({}),
  responseSchema: z.object({ pong: z.literal(true) }),
});

const registry = defineVersionedRpcRegistry({
  "host.ping": {
    1: {
      latestMinor: 0,
      versions: { 0: { contract: pingV10, upgradeFromPreviousVersion: null } },
      downgradePathsFromLatest: {},
    },
  },
});

const schedulingPolicy: RpcSchedulingPolicy<typeof registry> = {
  modeFor: () => "latest",
  joinResponseTimeoutMs: () => null,
};

class RecordingInvalidator implements IHostQueryInvalidator {
  readonly calls: Array<string | null> = [];
  readonly options: HostQueryInvalidationOptions[] = [];
  invalidateHostScope(
    hostId: string | null,
    options: HostQueryInvalidationOptions,
  ): void {
    this.calls.push(hostId);
    this.options.push(options);
  }
}

function makeContext(userId: string, bearer: string): RequestContext {
  const fixture = createAuthenticatedUserFixture(undefined);
  const user = {
    ...fixture,
    user: { ...fixture.user, id: userId, providerHandle: userId },
  };
  return createRequestContext({
    identity: identityFromAuthenticatedUser(user),
    bearerToken: bearer,
    origin: "renderer",
    connectionId: undefined,
    operationId: undefined,
    externalAbortSignal: undefined,
    cloudAuthorized: true,
  });
}

/**
 * Host-scope sweeps are coalesced per host per microtask tick (see
 * `HostClient.deliverHostScopeSweep`), so their invalidation/change event
 * lands one microtask after the reporting call. One awaited resolved promise
 * is exactly that boundary.
 */
async function flushAvailabilityCoalescing(): Promise<void> {
  await Promise.resolve();
}

/**
 * Send through a requester. captureAuthority checks its entry against the
 * live directory, so omitting findHostById makes every binding look stale.
 */
function buildHostClientWithMock(): {
  client: HostClient<typeof registry>;
  requester: HostClient<typeof registry>;
  invalidator: RecordingInvalidator;
  messenger: MockHostMessenger<typeof registry>;
  events: HostClientChangeEvent[];
} {
  const invalidator = new RecordingInvalidator();
  const messenger = new MockHostMessenger<typeof registry>({
    registry,
    handlers: {
      "host.ping": () => ({ pong: true }),
    },
    requestId: () => "req-1",
  });
  const directory = new Map<string, HostDirectoryEntry>([
    [mockLocalHostEntry.hostId, mockLocalHostEntry],
    [mockRemoteHostEntry.hostId, mockRemoteHostEntry],
  ]);
  const client = new HostClient({
    registry,
    messenger,
    invalidator,
    schedulingPolicy,
    requestCoordinator: null,
    findHostById: (hostId) => directory.get(hostId) ?? null,
  });
  const events: HostClientChangeEvent[] = [];
  client.onChange((e) => events.push(e));
  return {
    client,
    requester: client.createRequesterForHostId(mockLocalHostEntry.hostId),
    invalidator,
    messenger,
    events,
  };
}

/**
 * Minimal `WebSocketLike` stub that scripts the host side of a single
 * request: open → openAck → request → response → close.
 */
class StubWebSocket implements WebSocketLike {
  onopen: ((event: WebSocketOpenEvent) => void) | null = null;
  onmessage: ((event: WebSocketMessageEvent) => void) | null = null;
  onerror: ((event: WebSocketErrorEvent) => void) | null = null;
  onclose: ((event: WebSocketCloseEvent) => void) | null = null;
  readonly sentFrames: ClientFrame[] = [];
  closed: { readonly code: number; readonly reason: string } | null = null;

  send(data: string): void {
    const frame = JSON.parse(data) as ClientFrame;
    this.sentFrames.push(frame);
    if (frame.kind === "open") {
      queueMicrotask(() => this.respondToOpen());
    } else if (frame.kind === "request") {
      queueMicrotask(() => this.respondToRequest(frame.requestId));
    }
  }

  close(code: number, reason: string): void {
    this.closed = { code, reason };
  }

  fireOpen(): void {
    this.onopen?.({ type: "open" });
  }

  private respondToOpen(): void {
    const openFrame = this.sentFrames.find((frame) => frame.kind === "open");
    if (openFrame === undefined || openFrame.kind !== "open") {
      throw new Error("Expected open frame before openAck");
    }
    const frame: HostFrame = {
      kind: "openAck",
      manifest: openFrame.manifest,
      optionalManifest: openFrame.optionalManifest,
    };
    this.onmessage?.({ data: JSON.stringify(frame) });
  }

  private respondToRequest(requestId: string): void {
    const frame: HostFrame = {
      kind: "response",
      requestId,
      method: "host.ping",
      schemaVersion: { major: 1, minor: 0 },
      result: { pong: true },
      error: null,
    };
    this.onmessage?.({ data: JSON.stringify(frame) });
  }
}

function readRequestFrame(socket: StubWebSocket): ClientRequestFrame {
  const frame = socket.sentFrames.find(
    (candidate) => candidate.kind === "request",
  );
  if (frame === undefined || frame.kind !== "request") {
    throw new Error("Expected request frame");
  }
  return frame;
}

describe("HostClient", () => {
  // Directory row signals carry key rotation to consumers. See
  // stream-runtime.test.tsx for stale session closure and
  // registry-row-changed-signal.test.tsx for owner identity updates.
  // host-directory-service.test.ts covers busy remaining dialable.
  // The rotation sweep itself is tested below.
  it("invalidates every host's scope on a RequestContext identity change", () => {
    const { client, invalidator, events } = buildHostClientWithMock();

    const ctx = makeContext("user-1", "tok-1");
    client.setRequestContext(ctx);
    client.setRequestContext(ctx); // no-op, same reference
    client.setRequestContext(null);

    // Credentials span hosts, so null invalidates every host's scope.
    expect(invalidator.calls).toEqual([null, null]);
    expect(events.map((e) => e.reason)).toEqual([
      "auth-changed",
      "auth-changed",
    ]);
    expect(events.map((e) => e.currentHostId)).toEqual([null, null]);
  });

  it("returns the live RequestContext to transport-layer extractors", () => {
    const { client } = buildHostClientWithMock();
    expect(client.getRequestContext()).toBeNull();

    const ctx = makeContext("user-1", "tok-1");
    client.setRequestContext(ctx);
    expect(client.getRequestContext()).toBe(ctx);
    expect(client.getRequestContext()?.credentials.getBearerToken()).toBe(
      "tok-1",
    );
  });

  it("announces an availability recovery for whichever host recovered", async () => {
    const { client, invalidator, events } = buildHostClientWithMock();

    // A durable tab's heartbeat and queries share its own host id.
    client.notifyHostAvailabilityRecovered("other-host", "reconnect");
    await flushAvailabilityCoalescing();
    expect(invalidator.calls).toEqual(["other-host"]);
    expect(invalidator.options).toEqual([
      { refetchActive: true, recovery: "reconnect" },
    ]);
    // Subscribers hear about other hosts and must filter by currentHostId
    // (see buildRuntimeChangeScopeHandler in gui-app).
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      currentHostId: "other-host",
      reason: "availability-recovered",
    });

    events.length = 0;
    client.notifyHostAvailabilityRecovered("mock-local", "reconnect");
    await flushAvailabilityCoalescing();
    expect(invalidator.calls).toEqual(["other-host", "mock-local"]);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      currentHostId: "mock-local",
      reason: "availability-recovered",
    });
  });

  it("un-strands a host's scope without announcing a change", async () => {
    const { client, invalidator, events } = buildHostClientWithMock();

    // Retry queries stranded during dial without emitting a change event.
    // An already-ready session will not replay readiness.
    client.invalidateHostScopeUnannounced("mock-local");
    await flushAvailabilityCoalescing();

    expect(invalidator.calls).toEqual(["mock-local"]);
    expect(invalidator.options).toEqual([
      { refetchActive: true, recovery: "reconnect" },
    ]);
    expect(events).toEqual([]);
  });

  it.each(["rotation-first", "availability-first"] as const)(
    "preserves the key-rotation replay override when coalesced (%s)",
    async (order) => {
      const { client, invalidator, events } = buildHostClientWithMock();
      if (order === "rotation-first") {
        client.invalidateHostScopeAfterKeyRotation("mock-local");
        client.notifyHostAvailabilityRecovered("mock-local", "reconnect");
      } else {
        client.notifyHostAvailabilityRecovered("mock-local", "reconnect");
        client.invalidateHostScopeAfterKeyRotation("mock-local");
      }
      await flushAvailabilityCoalescing();

      expect(invalidator.calls).toEqual(["mock-local"]);
      expect(invalidator.options).toEqual([
        {
          refetchActive: true,
          recovery: "reconnect",
          ignoreWorktreeReplayCoverage: true,
        },
      ]);
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        currentHostId: "mock-local",
        reason: "availability-recovered",
      });
    },
  );

  it("a key-rotation sweep alone carries the replay override without announcing", async () => {
    const { client, invalidator, events } = buildHostClientWithMock();

    client.invalidateHostScopeAfterKeyRotation("mock-local");
    await flushAvailabilityCoalescing();

    expect(invalidator.calls).toEqual(["mock-local"]);
    expect(invalidator.options).toEqual([
      {
        refetchActive: true,
        recovery: "reconnect",
        ignoreWorktreeReplayCoverage: true,
      },
    ]);
    expect(events).toEqual([]);
  });

  it("coalesces same-tick availability reports per host into one invalidation and at most one change event", async () => {
    const { client, invalidator, events } = buildHostClientWithMock();

    // One session can notify the app stream, a tab and the messenger in
    // one tick. Any request to announce must survive the merge.
    client.notifyHostAvailabilityRecovered("mock-local", "reconnect");
    client.notifyHostAvailabilityRecovered("mock-local", "reconnect");
    client.invalidateHostScopeUnannounced("mock-local");
    client.notifyHostAvailabilityRecovered("other-host", "reconnect");
    await flushAvailabilityCoalescing();

    expect(invalidator.calls.sort()).toEqual(["mock-local", "other-host"]);
    // An event names one host, so reports cannot merge across hosts.
    expect(events.map((e) => e.currentHostId).sort()).toEqual([
      "mock-local",
      "other-host",
    ]);
    expect(events.every((e) => e.reason === "availability-recovered")).toBe(
      true,
    );

    // The next tick must not inherit a request to announce.
    invalidator.calls.length = 0;
    events.length = 0;
    client.invalidateHostScopeUnannounced("mock-local");
    await flushAvailabilityCoalescing();
    expect(invalidator.calls).toEqual(["mock-local"]);
    expect(events).toEqual([]);
  });

  it("coalesces staggered recovery reports while unannounced sweeps bypass the time gate", async () => {
    vi.useFakeTimers();
    try {
      const { client, invalidator, events } = buildHostClientWithMock();

      client.notifyHostAvailabilityRecovered("mock-local", "reconnect");
      await flushAvailabilityCoalescing();
      expect(invalidator.calls).toEqual(["mock-local"]);

      await vi.advanceTimersByTimeAsync(HOST_AVAILABILITY_SWEEP_WINDOW_MS / 2);
      client.notifyHostAvailabilityRecovered("mock-local", "reconnect");
      await flushAvailabilityCoalescing();
      expect(invalidator.calls).toHaveLength(1);

      // Rotation/ready-boundary sweeps are correctness boundaries, not noisy
      // recovery hints, so they remain immediate even inside the recovery gate.
      client.invalidateHostScopeUnannounced("mock-local");
      await flushAvailabilityCoalescing();
      expect(invalidator.calls).toHaveLength(2);
      expect(events).toHaveLength(1);

      await vi.advanceTimersByTimeAsync(HOST_AVAILABILITY_SWEEP_WINDOW_MS / 2);
      await flushAvailabilityCoalescing();
      expect(invalidator.calls).toHaveLength(3);
      expect(events).toHaveLength(2);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it("coalesces N independently-wired reports arriving in SEPARATE macrotasks into one sweep plus one trailing catch-up", async () => {
    vi.useFakeTimers();
    try {
      const { client, invalidator, events } = buildHostClientWithMock();

      // Each socket can report recovery in its own macrotask, after the
      // previous report's microtask has already delivered a sweep.
      for (let i = 0; i < 5; i += 1) {
        client.notifyHostAvailabilityRecovered("mock-local", "reconnect");
        await vi.advanceTimersByTimeAsync(0);
      }

      expect(invalidator.calls).toEqual(["mock-local"]);
      expect(events).toHaveLength(1);

      // One trailing catch-up for the reports the gate swallowed, and no more.
      await vi.advanceTimersByTimeAsync(HOST_AVAILABILITY_SWEEP_WINDOW_MS);
      expect(invalidator.calls).toEqual(["mock-local", "mock-local"]);
      expect(events).toHaveLength(2);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  // Merges must preserve the widest refetch. Stall-only controls catch
  // unconditional promotion to reconnect.
  it("sweeps each host as the kind it was reported with", async () => {
    const { client, invalidator } = buildHostClientWithMock();

    client.notifyHostAvailabilityRecovered("mock-local", "stall");
    client.notifyHostAvailabilityRecovered("other-host", "reconnect");
    await flushAvailabilityCoalescing();

    expect(invalidator.calls).toEqual(["mock-local", "other-host"]);
    expect(invalidator.options).toEqual([
      { refetchActive: true, recovery: "stall" },
      { refetchActive: true, recovery: "reconnect" },
    ]);
  });

  it.each([
    [["stall", "reconnect"], "reconnect"],
    [["reconnect", "stall"], "reconnect"],
    [["stall", "stall"], "stall"],
  ] as const)(
    "same-tick reports %j sweep once, as a %s",
    async (kinds, expected) => {
      const { client, invalidator } = buildHostClientWithMock();

      for (const kind of kinds) {
        client.notifyHostAvailabilityRecovered("mock-local", kind);
      }
      await flushAvailabilityCoalescing();

      expect(invalidator.calls).toEqual(["mock-local"]);
      expect(invalidator.options).toEqual([
        { refetchActive: true, recovery: expected },
      ]);
    },
  );

  it("an unannounced sweep runs as a reconnect, and a stall merged into it keeps it one", async () => {
    const { client, invalidator, events } = buildHostClientWithMock();

    client.notifyHostAvailabilityRecovered("mock-local", "stall");
    client.invalidateHostScopeUnannounced("mock-local");
    await flushAvailabilityCoalescing();

    expect(invalidator.calls).toEqual(["mock-local"]);
    expect(invalidator.options).toEqual([
      { refetchActive: true, recovery: "reconnect" },
    ]);
    // The stall asked for the announcement, so the merged sweep still makes it.
    expect(events).toHaveLength(1);
  });

  it.each([
    ["stall", ["stall", "reconnect", "stall"], "reconnect"],
    ["stall", ["stall", "stall"], "stall"],
    ["reconnect", ["stall"], "stall"],
  ] as const)(
    "a window led by a %s ends with one trailing sweep as the widest kind it held back (%j → %s)",
    async (lead, heldBack, expected) => {
      vi.useFakeTimers();
      try {
        const { client, invalidator } = buildHostClientWithMock();

        client.notifyHostAvailabilityRecovered("mock-local", lead);
        await flushAvailabilityCoalescing();
        for (const kind of heldBack) {
          await vi.advanceTimersByTimeAsync(1_000);
          client.notifyHostAvailabilityRecovered("mock-local", kind);
        }
        await flushAvailabilityCoalescing();
        expect(invalidator.calls).toEqual(["mock-local"]);

        await vi.advanceTimersByTimeAsync(HOST_AVAILABILITY_SWEEP_WINDOW_MS);
        // The lead's own kind does not leak into the trailing sweep: what the
        // window held back is all the trailing sweep answers for.
        expect(invalidator.options).toEqual([
          { refetchActive: true, recovery: lead },
          { refetchActive: true, recovery: expected },
        ]);
      } finally {
        vi.clearAllTimers();
        vi.useRealTimers();
      }
    },
  );

  it("delegates a requester's unary request to the messenger under that host's authority", async () => {
    const { client, requester, messenger } = buildHostClientWithMock();
    client.setRequestContext(makeContext("user-1", "tok-1"));

    const result = await requester.request("host.ping", {});
    expect(result).toEqual({ pong: true });
    expect(messenger.calls).toHaveLength(1);
    expect(messenger.calls[0]).toMatchObject({
      method: "host.ping",
      params: {},
      requestId: "req-1",
      authority: {
        endpoint: {
          hostId: mockLocalHostEntry.hostId,
          websocketUrl: mockLocalHostEntry.websocketUrl,
        },
        bearer: client.getRequestContext()?.credentials,
      },
    });
  });

  it("emits byte-identical frames for request and an explicit null idempotency key", async () => {
    const invalidator = new RecordingInvalidator();
    const sockets: StubWebSocket[] = [];
    const factory: IWebSocketFactory = {
      create(): WebSocketLike {
        const socket = new StubWebSocket();
        sockets.push(socket);
        queueMicrotask(() => socket.fireOpen());
        return socket;
      },
    };
    const wsClient = new WsRpcClient({
      clientIdentity: TEST_CLIENT_IDENTITY,
      registry,
      requestId: () => "req-byte-identical",
      webSocketFactory: factory,
      dialTimeoutMs: 1_000,
      frameTimeoutMs: 1_000,
      hostAttestationWindowMs: 0,
      evidence: NO_TRANSPORT_EVIDENCE,
    });
    const client = new HostClient({
      registry,
      invalidator,
      messenger: wsClient,
      schedulingPolicy,
      requestCoordinator: null,
      findHostById: (hostId) =>
        hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
    });
    client.setRequestContext(makeContext("user-1", "tok-1"));
    const requester = client.createRequester(mockLocalHostEntry);

    await requester.request("host.ping", {});
    await requester.requestWithIdempotencyKey("host.ping", {}, null);

    expect(sockets).toHaveLength(2);
    expect(JSON.stringify(readRequestFrame(sockets[0]))).toBe(
      JSON.stringify(readRequestFrame(sockets[1])),
    );
  });

  it("createRequester follows same-host directory refreshes instead of freezing its snapshot", async () => {
    // A host's directory entry refreshes in place (status, version, endpoint)
    // while a dialog holding a requester stays open. `captureAuthority`
    // refuses a routed entry that no longer matches the live directory, so a
    // requester frozen on its creation-time snapshot would fail every request
    // after the refresh until rebuilt.
    const invalidator = new RecordingInvalidator();
    const messenger = new MockHostMessenger<typeof registry>({
      registry,
      handlers: { "host.ping": () => ({ pong: true }) },
      requestId: () => "req-1",
    });
    let current: HostDirectoryEntry = mockLocalHostEntry;
    const client = new HostClient({
      registry,
      messenger,
      invalidator,
      schedulingPolicy,
      requestCoordinator: null,
      findHostById: (hostId) => (hostId === current.hostId ? current : null),
    });
    client.setRequestContext(makeContext("user-1", "tok-1"));
    const requester = client.createRequester(mockLocalHostEntry);

    await expect(requester.request("host.ping", {})).resolves.toEqual({
      pong: true,
    });

    // The host restarts on a new version: same id, refreshed transport fields.
    current = { ...mockLocalHostEntry, version: "0.0.1-mock" };

    await expect(requester.request("host.ping", {})).resolves.toEqual({
      pong: true,
    });
    expect(requester.getActiveHost()).toBe(current);
    expect(requester.getActiveHostId()).toBe(mockLocalHostEntry.hostId);
    expect(messenger.calls).toHaveLength(2);
  });

  it("rejects unary requests before the messenger when auth context is missing", async () => {
    const { requester, messenger } = buildHostClientWithMock();

    await expect(requester.request("host.ping", {})).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof HostRpcError &&
        error.code === "RPC_ERROR" &&
        error.message.includes("authenticated request context"),
    );
    expect(messenger.calls).toEqual([]);
  });

  it("drives WsRpcClient through its pluggable endpoint/context providers - final transport layer extracts the bearer", async () => {
    const invalidator = new RecordingInvalidator();
    const dialed: Array<{
      readonly url: string;
      readonly socket: StubWebSocket;
    }> = [];
    const factory: IWebSocketFactory = {
      create(url: string): WebSocketLike {
        const socket = new StubWebSocket();
        dialed.push({ url, socket });
        queueMicrotask(() => socket.fireOpen());
        return socket;
      },
    };

    const wsClient = new WsRpcClient({
      clientIdentity: TEST_CLIENT_IDENTITY,
      registry,
      requestId: () => "req-1",
      webSocketFactory: factory,
      dialTimeoutMs: 1000,
      frameTimeoutMs: 1000,
      hostAttestationWindowMs: 0,
      evidence: NO_TRANSPORT_EVIDENCE,
    });

    const client = new HostClient({
      registry,
      invalidator,
      messenger: wsClient,
      schedulingPolicy,
      requestCoordinator: null,
      findHostById: (hostId) =>
        hostId === mockLocalHostEntry.hostId
          ? mockLocalHostEntry
          : hostId === mockRemoteHostEntry.hostId
            ? mockRemoteHostEntry
            : null,
    });
    // Each requester supplies the dial endpoint through its routed entry.
    const ctx1 = makeContext("user-1", "tok-1");
    client.setRequestContext(ctx1);
    await client.createRequester(mockLocalHostEntry).request("host.ping", {});

    const ctx2 = makeContext("user-2", "tok-2");
    client.setRequestContext(ctx2);
    await client.createRequester(mockRemoteHostEntry).request("host.ping", {});

    expect(dialed).toHaveLength(2);
    expect(dialed[0].url).toBe(mockLocalHostEntry.websocketUrl);
    expect(dialed[1].url).toBe(mockRemoteHostEntry.websocketUrl);

    const openFrames = dialed.map((d) =>
      d.socket.sentFrames.find((f) => f.kind === "open"),
    );
    expect(openFrames[0]).toMatchObject({ kind: "open", token: "tok-1" });
    expect(openFrames[1]).toMatchObject({ kind: "open", token: "tok-2" });
  });

  it("rejects before dialing when the request-context lease is released", async () => {
    const invalidator = new RecordingInvalidator();
    const dialed: Array<{
      readonly url: string;
      readonly socket: StubWebSocket;
    }> = [];
    const factory: IWebSocketFactory = {
      create(url: string): WebSocketLike {
        const socket = new StubWebSocket();
        dialed.push({ url, socket });
        queueMicrotask(() => socket.fireOpen());
        return socket;
      },
    };
    const ctx = makeContext("user-1", "tok-1");
    ctx.release();

    const wsClient = new WsRpcClient({
      clientIdentity: TEST_CLIENT_IDENTITY,
      registry,
      requestId: () => "req-1",
      webSocketFactory: factory,
      dialTimeoutMs: 1000,
      frameTimeoutMs: 1000,
      hostAttestationWindowMs: 0,
      evidence: NO_TRANSPORT_EVIDENCE,
    });
    const client = new HostClient({
      registry,
      invalidator,
      messenger: wsClient,
      schedulingPolicy,
      requestCoordinator: null,
      findHostById: (hostId) =>
        hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
    });
    client.setRequestContext(ctx);
    const requester = client.createRequester(mockLocalHostEntry);
    await expect(requester.request("host.ping", {})).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof HostRpcError &&
        error.code === "RPC_ERROR" &&
        error.message.includes("released authenticated request context"),
    );

    expect(dialed).toHaveLength(0);
  });

  describe("request authority without AbortSignal.any", () => {
    // Android WebView 114 lacks AbortSignal.any (Chromium 116). An
    // unconditional call in captureAuthority would break every host RPC.
    const nativeAny = Object.getOwnPropertyDescriptor(AbortSignal, "any");

    beforeEach(() => {
      Object.defineProperty(AbortSignal, "any", {
        value: undefined,
        writable: true,
        configurable: true,
      });
    });

    afterEach(() => {
      if (nativeAny === undefined) {
        Reflect.deleteProperty(AbortSignal, "any");
      } else {
        Object.defineProperty(AbortSignal, "any", nativeAny);
      }
    });

    it("dispatches a request to the messenger", async () => {
      const { client, requester, messenger } = buildHostClientWithMock();
      client.setRequestContext(makeContext("user-1", "tok-1"));

      await expect(requester.request("host.ping", {})).resolves.toEqual({
        pong: true,
      });
      expect(messenger.calls).toHaveLength(1);
    });

    it("aborts an in-flight request when its request context aborts", async () => {
      const { client, requester, messenger } = buildHostClientWithMock();
      messenger.setHandlers({
        "host.ping": () => new Promise<never>(() => {}),
      });
      const context = makeContext("user-1", "tok-1");
      client.setRequestContext(context);

      const outcome = requester.request("host.ping", {}).then(
        () => null,
        (error: unknown) => error,
      );
      expect(messenger.calls).toHaveLength(1);

      context.abort("identity-transition");

      expect(await outcome).toBeInstanceOf(HostRequestAbortedError);
    });

    it("aborts an in-flight request when the binding generation ends", async () => {
      const { client, requester, messenger } = buildHostClientWithMock();
      messenger.setHandlers({
        "host.ping": () => new Promise<never>(() => {}),
      });
      client.setRequestContext(makeContext("user-1", "tok-1"));

      const outcome = requester.request("host.ping", {}).then(
        () => null,
        (error: unknown) => error,
      );
      expect(messenger.calls).toHaveLength(1);

      client.getAuthorityRegistry().dispose();

      expect(await outcome).toBeInstanceOf(HostRequestAbortedError);
    });
  });

  it("rejects keyed version-selected calls at compile time", () => {
    const keyedOptions = {
      callerVersion: pingV10.schemaVersion,
      fallbackWireVersions: [],
      idempotencyKey: "replay-key",
      responseTimeoutMs: null,
      requiredHostMethodVersion: null,
      signal: undefined,
    };

    const keyedCall = (requester: HostClient<typeof registry>) => {
      // @ts-expect-error A version-selected call requires a null key.
      return requester.requestAsVersion("host.ping", {}, keyedOptions);
    };
    expectTypeOf(keyedCall).returns.toEqualTypeOf<Promise<{ pong: true }>>();
  });

  it("cleans up binding, context, and dispatch abort listeners after each request", async () => {
    const { client, requester, messenger } = buildHostClientWithMock();
    const context = makeContext("user-1", "tok-1");
    client.setRequestContext(context);
    const binding = client
      .getAuthorityRegistry()
      .capture(mockLocalHostEntry, mockLocalHostEntry, undefined);
    const dispatch = new AbortController();
    const signals = [binding.abortSignal, context.abortSignal, dispatch.signal];
    const listenerCounts = () =>
      signals.map((signal) => getEventListeners(signal, "abort").length);
    const baseline = listenerCounts();
    const options = {
      idempotencyKey: null,
      responseTimeoutMs: null,
      requiredHostMethodVersion: null,
      signal: undefined,
      dispatchSignal: dispatch.signal,
    };

    await requester.requestWithOptions("host.ping", {}, options);
    // Wait for the next dispatch. The preceding waiter resolves before its
    // job's finally block drains the queue.
    const started = Promise.withResolvers<void>();
    messenger.setHandlers({
      "host.ping": () => {
        started.resolve();
        return new Promise<never>(() => {});
      },
    });
    const active = requester.requestWithOptions("host.ping", {}, options);
    await started.promise;
    expect(listenerCounts()).toEqual(baseline.map((count) => count + 1));

    dispatch.abort("cleared");
    expect(messenger.calls.at(-1)?.authority.abortSignal.reason).toBe(
      "cleared",
    );
    expect(listenerCounts()).toEqual(baseline);
    await expect(active).rejects.toBeInstanceOf(HostRequestAbortedError);
  });

  it("cleans up a caller listener when the dispatch guard throws synchronously", async () => {
    const { client, requester, messenger } = buildHostClientWithMock();
    client.setRequestContext(makeContext("user-1", "tok-1"));
    const signal = new AbortController().signal;
    const baseline = getEventListeners(signal, "abort").length;
    const guardError = new Error("dispatch guard failed");
    guardHostDispatch(signal, () => {
      throw guardError;
    });
    const options = {
      idempotencyKey: null,
      responseTimeoutMs: null,
      requiredHostMethodVersion: null,
      signal,
      dispatchSignal: signal,
    };

    await expect(
      requester.requestWithOptions("host.ping", {}, options),
    ).rejects.toBe(guardError);
    expect(getEventListeners(signal, "abort").length).toBe(baseline);

    guardHostDispatch(signal, () => true);
    await expect(
      requester.requestWithOptions("host.ping", {}, options),
    ).resolves.toEqual({ pong: true });
    expect(messenger.calls).toHaveLength(1);
    client.dispose();
  });

  it("drops a canceled dispatch still waiting for its turn in a FIFO", async () => {
    const first = Promise.withResolvers<{ pong: true }>();
    const ping = vi.fn(() => Promise.resolve({ pong: true as const }));
    ping.mockReturnValueOnce(first.promise);
    const messenger = new MockHostMessenger({
      registry,
      handlers: { "host.ping": ping },
      requestId: () => "request",
    });
    const client = new HostClient({
      registry,
      messenger,
      invalidator: new RecordingInvalidator(),
      schedulingPolicy: {
        modeFor: () => "fifo",
        joinResponseTimeoutMs: () => null,
      },
      findHostById: () => mockLocalHostEntry,
    });
    client.setRequestContext(makeContext("user-1", "token"));
    const requester = client.createRequester(mockLocalHostEntry);
    const dispatch = new AbortController();
    const options = {
      callerVersion: pingV10.schemaVersion,
      fallbackWireVersions: [],
      idempotencyKey: null,
      responseTimeoutMs: null,
      requiredHostMethodVersion: null,
      signal: undefined,
    };
    const active = requester.requestAsVersion("host.ping", {}, options);
    const queued = requester.requestAsVersion(
      "host.ping",
      {},
      {
        ...options,
        dispatchSignal: dispatch.signal,
      },
    );
    const rejected = expect(queued).rejects.toBe("cleared");
    dispatch.abort("cleared");
    const after = requester.requestAsVersion("host.ping", {}, options);
    first.resolve({ pong: true });
    await active;
    await rejected;
    await after;
    expect(ping).toHaveBeenCalledTimes(2);
    client.dispose();
  });

  describe("a request queued behind another, and its handoff", () => {
    async function queueBehindActive(
      live: () => HostDirectoryEntry | null,
      registrationOf:
        | ((row: HostDirectoryEntry) => RemoteRegistration)
        | undefined,
    ) {
      const first = Promise.withResolvers<{ pong: true }>();
      const ping = vi.fn(() => Promise.resolve({ pong: true as const }));
      ping.mockReturnValueOnce(first.promise);
      const messenger = new MockHostMessenger({
        registry,
        handlers: { "host.ping": ping },
        requestId: () => "request",
      });
      const client = new HostClient({
        registry,
        messenger,
        invalidator: new RecordingInvalidator(),
        schedulingPolicy: {
          modeFor: () => "fifo",
          joinResponseTimeoutMs: () => null,
        },
        findHostById: live,
        registrationOf,
      });
      client.setRequestContext(makeContext("user-1", "token"));
      const requester = client.createRequester(live() ?? mockLocalHostEntry);
      const dispatch = new AbortController();
      const guard = { authorized: true };
      guardHostDispatch(dispatch.signal, () => guard.authorized);
      const handedOff = vi.fn<() => void>();
      onHostHandoff(dispatch.signal, handedOff);
      const options = {
        idempotencyKey: null,
        responseTimeoutMs: null,
        requiredHostMethodVersion: null,
        signal: undefined,
      };
      const active = requester.requestWithOptions("host.ping", {}, options);
      const queued = requester.requestWithOptions(
        "host.ping",
        {},
        { ...options, dispatchSignal: dispatch.signal },
      );
      await vi.waitFor(() => expect(ping).toHaveBeenCalledTimes(1));
      expect(handedOff).not.toHaveBeenCalled();
      const release = () => first.resolve({ pong: true });
      return {
        client,
        messenger,
        ping,
        guard,
        handedOff,
        active,
        queued,
        release,
      };
    }

    it.each(["gone", "owner"])(
      "refuses queue handoff on %s",
      async (change) => {
        const first = { ...personalRemoteEntry, registrationRevision: "7" };
        let entry: HostDirectoryEntry | null = first;
        const rig = await queueBehindActive(() => entry, undefined);
        entry =
          change === "gone"
            ? null
            : { ...first, owner: { kind: "team", id: "team-2", name: "T" } };
        rig.release();
        await rig.active;
        await rig.queued.catch(() => undefined);
        expect.soft(rig.handedOff).not.toHaveBeenCalled();
        expect(rig.ping).toHaveBeenCalledTimes(1);
        rig.client.dispose();
      },
    );

    it("refuses a queued read when its access ended and the same listing came back, without another capture", async () => {
      const entry = { ...personalRemoteEntry, registrationRevision: "7" };
      let access = 1;
      const rig = await queueBehindActive(
        () => entry,
        (row) => {
          const given = access;
          return {
            registry: "https://authn.invalid",
            authority: {
              userId: "user-1",
              signal: new AbortController().signal,
              canAccess: () => true,
            },
            admission: {
              kind: "present",
              row: {
                hostId: row.hostId,
                displayName: null,
                platform: "macOS",
                kind: "personal",
                publicKey: "a".repeat(64),
                createdAt: "2026-01-01T00:00:00.000Z",
                updatePolicy: "manual",
                status: {
                  connectivity: "connectable",
                  viewerReachability: "ok",
                  clientCloud: "ok",
                  updateState: "current",
                  appVersion: null,
                  lastSeenAt: null,
                },
                registrationRevision: "7",
              },
              observedAt: 0,
              access: () => given === access,
              status: () => "current",
            },
          };
        },
      );
      access += 1;
      const refused = expect(rig.queued).rejects.toMatchObject({
        name: "StaleHostBindingAuthorityError",
      });
      rig.release();
      await rig.active;
      await refused;
      expect(rig.ping).toHaveBeenCalledTimes(1);
      expect(rig.handedOff).not.toHaveBeenCalled();
      rig.client.dispose();
    });

    it("refuses a queued remote read after re-registration without another capture", async () => {
      let entry = { ...personalRemoteEntry, registrationRevision: "7" };
      const rig = await queueBehindActive(() => entry, undefined);
      entry = { ...entry, registrationRevision: "12" };
      const refused = expect(rig.queued).rejects.toMatchObject({
        name: "StaleHostBindingAuthorityError",
      });
      rig.release();
      await rig.active;
      await refused;
      expect(rig.ping).toHaveBeenCalledTimes(1);
      expect(rig.handedOff).not.toHaveBeenCalled();
      rig.client.dispose();
    });

    it("tells the caller once when the messenger takes it", async () => {
      const rig = await queueBehindActive(() => mockLocalHostEntry, undefined);

      rig.release();

      await expect(rig.queued).resolves.toEqual({ pong: true });
      await rig.active;
      expect(rig.handedOff).toHaveBeenCalledTimes(1);
      rig.client.dispose();
    });

    it("returns AbortError for a queued call on a replaced binding even without native abort helpers", async () => {
      const rig = await queueBehindActive(() => mockLocalHostEntry, undefined);
      removeNativeAbortHelpers();
      try {
        const active = expect(rig.active).rejects.toBeInstanceOf(
          HostRequestAbortedError,
        );
        const queued = expect(rig.queued).rejects.toMatchObject({
          name: "AbortError",
        });
        const next = { ...mockLocalHostEntry, version: "0.0.1-mock" };
        rig.client.getAuthorityRegistry().capture(next, next, undefined);
        rig.release();
        await Promise.all([active, queued]);
        expect(rig.ping).toHaveBeenCalledTimes(1);
        expect(rig.handedOff).not.toHaveBeenCalled();
      } finally {
        vi.restoreAllMocks();
        rig.client.dispose();
      }
    });

    it("never tells the caller when its guard stops it in the queue", async () => {
      const rig = await queueBehindActive(() => mockLocalHostEntry, undefined);
      const refused = expect(rig.queued).rejects.toBeInstanceOf(
        HostRequestAbortedError,
      );

      rig.guard.authorized = false;
      rig.release();

      await refused;
      await rig.active;
      expect(rig.ping).toHaveBeenCalledTimes(1);
      expect(rig.handedOff).not.toHaveBeenCalled();
      rig.client.dispose();
    });

    it("never tells the caller when the messenger rejects it before sending", async () => {
      const rig = await queueBehindActive(() => mockLocalHostEntry, undefined);
      const failure = new Error("nothing was sent");
      const send = vi
        .spyOn(rig.messenger, "request")
        .mockRejectedValue(failure);
      const refused = expect(rig.queued).rejects.toBe(failure);

      rig.release();

      await refused;
      await rig.active;
      expect(send).toHaveBeenCalledTimes(1);
      expect(rig.handedOff).not.toHaveBeenCalled();
      rig.client.dispose();
    });
  });

  describe("requestWithOptions", () => {
    const timedSchedulingPolicy: RpcSchedulingPolicy<typeof registry> = {
      modeFor: () => "latest",
      joinResponseTimeoutMs: (method) =>
        method === "host.ping" ? 5_000 : null,
    };

    function buildTimedClient(): {
      client: HostClient<typeof registry>;
      requester: HostClient<typeof registry>;
      messenger: MockHostMessenger<typeof registry>;
    } {
      const invalidator = new RecordingInvalidator();
      const messenger = new MockHostMessenger<typeof registry>({
        registry,
        handlers: { "host.ping": () => ({ pong: true }) },
        requestId: () => "req-1",
      });
      const client = new HostClient({
        registry,
        messenger,
        invalidator,
        schedulingPolicy: timedSchedulingPolicy,
        requestCoordinator: null,
        findHostById: (hostId) =>
          hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
      });
      client.setRequestContext(makeContext("user-1", "tok-1"));
      return {
        client,
        requester: client.createRequester(mockLocalHostEntry),
        messenger,
      };
    }

    it("does not join a guarded request to an unguarded request on an old host", async () => {
      const messenger = new MockHostMessenger<typeof registry>({
        registry,
        handlers: { "host.ping": () => ({ pong: true }) },
        requestId: () => "req",
      });
      const client = new HostClient({
        registry,
        messenger,
        invalidator: new RecordingInvalidator(),
        schedulingPolicy: {
          modeFor: () => "join",
          joinResponseTimeoutMs: () => 5_000,
        },
        requestCoordinator: null,
        findHostById: (id) =>
          id === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
      });
      client.setRequestContext(makeContext("user-1", "tok-1"));
      const requester = client.createRequester(mockLocalHostEntry);
      const floor: RequiredHostMethodVersion = {
        method: "host.getRateLimitUsage",
        version: { major: 6, minor: 1 },
      };
      let finish: (value: { pong: true }) => void = () => {
        throw new Error("not started");
      };
      const transport = vi
        .spyOn(messenger, "requestWithResponseTimeout")
        .mockImplementation((_method, _params, _budget, options) => {
          if (options.requiredHostMethodVersion !== null)
            return Promise.reject(
              new HostMethodVersionUnsatisfiedError({
                requirement: floor,
                negotiated: { major: 6, minor: 0 },
                requestId: "req",
                method: "host.ping",
                hostId: mockLocalHostEntry.hostId,
              }),
            );
          return new Promise((resolve) => {
            finish = resolve;
          });
        });
      const options = {
        idempotencyKey: null,
        responseTimeoutMs: 5_000,
        requiredHostMethodVersion: null,
        signal: undefined,
      };
      const first = requester.requestWithOptions("host.ping", {}, options);
      const shared = requester.requestWithOptions("host.ping", {}, options);
      const guarded = requester.requestWithOptions(
        "host.ping",
        {},
        { ...options, requiredHostMethodVersion: floor },
      );
      await expect(guarded).rejects.toBeInstanceOf(
        HostMethodVersionUnsatisfiedError,
      );
      expect(transport).toHaveBeenCalledTimes(2);
      finish({ pong: true });
      await expect(Promise.all([first, shared])).resolves.toEqual([
        { pong: true },
        { pong: true },
      ]);
      client.dispose();
    });

    // Spy on requestWithResponseTimeout to observe the budget. The mock
    // drops it before recording the call and returning the same pong.
    it("routes the policy-declared timeout to requestWithResponseTimeout with the budget intact", async () => {
      const { requester, messenger } = buildTimedClient();
      const timeoutSpy = vi.spyOn(messenger, "requestWithResponseTimeout");

      await expect(
        requester.requestWithOptions(
          "host.ping",
          {},
          {
            idempotencyKey: null,
            responseTimeoutMs: 5_000,
            requiredHostMethodVersion: null,
            signal: undefined,
          },
        ),
      ).resolves.toEqual({ pong: true });

      expect(timeoutSpy).toHaveBeenCalledTimes(1);
      expect(timeoutSpy).toHaveBeenCalledWith(
        "host.ping",
        {},
        5_000,
        expect.objectContaining({ replayMustBeKeyed: false }),
      );
    });

    it("carries the budget, the idempotency key and the version floor on ONE dispatch", async () => {
      // The reason this entry point exists: `drafts.putBlob` needs all three at
      // once, and no narrow entry point carries more than one. Asserting them
      // separately would pass on an implementation that can only ever honour
      // one at a time.
      const { requester, messenger } = buildTimedClient();
      const timeoutSpy = vi.spyOn(messenger, "requestWithResponseTimeout");
      const requiredHostMethodVersion: RequiredHostMethodVersion = {
        method: "host.ping",
        version: { major: 1, minor: 0 },
      };

      await requester.requestWithOptions(
        "host.ping",
        {},
        {
          idempotencyKey: "put-key-1",
          responseTimeoutMs: 5_000,
          requiredHostMethodVersion,
          signal: undefined,
        },
      );

      expect(timeoutSpy).toHaveBeenCalledTimes(1);
      expect(timeoutSpy).toHaveBeenCalledWith(
        "host.ping",
        {},
        5_000,
        expect.objectContaining({
          idempotencyKey: "put-key-1",
          requiredHostMethodVersion,
          replayMustBeKeyed: false,
        }),
      );
      expect(messenger.calls).toHaveLength(1);
      expect(messenger.calls[0]).toMatchObject({
        method: "host.ping",
        idempotencyKey: "put-key-1",
        requiredHostMethodVersion,
      });
    });

    it("passes the key and the floor through on the plain path too", async () => {
      const { requester, messenger } = buildTimedClient();
      const requiredHostMethodVersion: RequiredHostMethodVersion = {
        method: "host.ping",
        version: { major: 1, minor: 0 },
      };

      await requester.requestWithOptions(
        "host.ping",
        {},
        {
          idempotencyKey: "put-key-1",
          responseTimeoutMs: null,
          requiredHostMethodVersion,
          signal: undefined,
        },
      );

      expect(messenger.calls).toHaveLength(1);
      expect(messenger.calls[0]).toMatchObject({
        idempotencyKey: "put-key-1",
        requiredHostMethodVersion,
      });
    });

    it("rejects any other value the policy did not declare, scheduling nothing", async () => {
      const { requester, messenger } = buildTimedClient();
      const requestSpy = vi.spyOn(messenger, "request");
      const timeoutSpy = vi.spyOn(messenger, "requestWithResponseTimeout");

      await expect(
        requester.requestWithOptions(
          "host.ping",
          {},
          {
            idempotencyKey: null,
            responseTimeoutMs: 4_999,
            requiredHostMethodVersion: null,
            signal: undefined,
          },
        ),
      ).rejects.toThrow("does not permit response timeout 4999");

      expect(requestSpy).not.toHaveBeenCalled();
      expect(timeoutSpy).not.toHaveBeenCalled();
      expect(messenger.calls).toHaveLength(0);
    });

    it("rejects when the policy declares null for the method, scheduling nothing", async () => {
      const { requester, messenger } = buildHostClientWithMock();
      requester.setRequestContext(makeContext("user-1", "tok-1"));
      const requestSpy = vi.spyOn(messenger, "request");
      const timeoutSpy = vi.spyOn(messenger, "requestWithResponseTimeout");

      await expect(
        requester.requestWithOptions(
          "host.ping",
          {},
          {
            idempotencyKey: null,
            responseTimeoutMs: 1_000,
            requiredHostMethodVersion: null,
            signal: undefined,
          },
        ),
      ).rejects.toThrow("does not permit response timeout 1000");

      expect(requestSpy).not.toHaveBeenCalled();
      expect(timeoutSpy).not.toHaveBeenCalled();
      expect(messenger.calls).toHaveLength(0);
    });

    it("responseTimeoutMs: null uses the plain request path, not requestWithResponseTimeout", async () => {
      const { requester, messenger } = buildTimedClient();
      const requestSpy = vi.spyOn(messenger, "request");
      const timeoutSpy = vi.spyOn(messenger, "requestWithResponseTimeout");

      await requester.requestWithOptions(
        "host.ping",
        {},
        {
          idempotencyKey: null,
          responseTimeoutMs: null,
          requiredHostMethodVersion: null,
          signal: undefined,
        },
      );

      expect(requestSpy).toHaveBeenCalledTimes(1);
      expect(timeoutSpy).not.toHaveBeenCalled();
    });

    it("a pinned requester's requestWithOptions routes to the resolved directory entry, unlike the unrouted spine", async () => {
      const { client, messenger } = buildHostClientWithMock();
      client.setRequestContext(makeContext("user-1", "tok-1"));
      const pinned = client.createRequesterForHostId(mockLocalHostEntry.hostId);
      const options = {
        idempotencyKey: null,
        responseTimeoutMs: null,
        requiredHostMethodVersion: null,
        signal: undefined,
      } as const;

      // Without explicit proxy routing, the generic bind targets the
      // hostless client and fails preflight.
      await expect(
        pinned.requestWithOptions("host.ping", {}, options),
      ).resolves.toEqual({ pong: true });
      expect(messenger.calls).toHaveLength(1);

      await expect(
        client.requestWithOptions("host.ping", {}, options),
      ).rejects.toThrow();
    });
  });
});

describe("HostClient request authority on a WebView without AbortSignal.any (iOS 15.5)", () => {
  beforeEach(() => {
    removeNativeAbortHelpers();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** The abort signal the messenger was handed for the one request sent. */
  async function sendOneRequest(
    client: HostClient<typeof registry>,
    requester: HostClient<typeof registry>,
    messenger: MockHostMessenger<typeof registry>,
  ): Promise<AbortSignal> {
    const result = await requester.request("host.ping", {});
    expect(result).toEqual({ pong: true });
    expect(client.getRequestContext()).not.toBeNull();
    const call = messenger.calls.at(-1);
    if (call === undefined) {
      throw new Error("the messenger received no request");
    }
    return call.authority.abortSignal;
  }

  it("still runs the request, with an authority signal that has not fired", async () => {
    const { client, requester, messenger } = buildHostClientWithMock();
    client.setRequestContext(makeContext("user-1", "tok-1"));

    const signal = await sendOneRequest(client, requester, messenger);

    expect(signal.aborted).toBe(false);
  });

  it("aborts the authority signal when the request context aborts", async () => {
    const { client, requester, messenger } = buildHostClientWithMock();
    const context = makeContext("user-1", "tok-1");
    client.setRequestContext(context);
    const signal = await sendOneRequest(client, requester, messenger);
    expect(signal.aborted).toBe(false);

    context.abort("signed out");

    expect(signal.aborted).toBe(true);
  });

  it("aborts the authority signal when the host binding is retired", async () => {
    const { client, requester, messenger } = buildHostClientWithMock();
    client.setRequestContext(makeContext("user-1", "tok-1"));
    const signal = await sendOneRequest(client, requester, messenger);
    expect(signal.aborted).toBe(false);

    client.getAuthorityRegistry().dispose();

    expect(signal.aborted).toBe(true);
  });
});

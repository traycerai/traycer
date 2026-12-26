import { describe, expect, it, vi } from "vitest";
import {
  hostStreamRpcRegistry,
  type HostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
import {
  createRequestContext,
  identityFromAuthenticatedUser,
  type RequestContext,
} from "@traycer/protocol/auth/request-context";
import { mockLocalHostEntry } from "../../host-client/mock/mock-host-directory";
import {
  AUTHENTICATED_USER_FIXTURE_ID,
  createAuthenticatedUserFixture,
} from "../../test-fixtures/authenticated-user";
import type {
  WebSocketCloseEvent,
  WebSocketErrorEvent,
  WebSocketOpenEvent,
} from "../ws-factory";
import type {
  IStreamWebSocketFactory,
  StreamWebSocketLike,
  StreamWebSocketMessageEvent,
} from "../ws-stream-factory";
import { WsStreamClient } from "../ws-stream-client";
import { FakeStreamClient } from "../__testing__/fake-stream-client";
import { LogicalStream } from "@traycer/protocol/host-transport/remote/logical-stream";
import { QosClass } from "@traycer/protocol/host-transport/mux";
import type { IStreamClient } from "../i-stream-client";
import type { StreamFrameEnvelope } from "../i-stream-session";
import {
  ResourcesStreamClient,
  type ResourcesProjectionPayload,
  type ResourcesScopeSupport,
  type ResourcesStreamCallbacks,
} from "../resources-stream-client";
import { NO_TRANSPORT_EVIDENCE } from "@traycer-clients/shared/host-selection/transport-evidence";
import { TEST_CLIENT_IDENTITY } from "@traycer-clients/shared/test-fixtures/client-identity";

class StubStreamWebSocket implements StreamWebSocketLike {
  onopen: ((event: WebSocketOpenEvent) => void) | null = null;
  onmessage: ((event: StreamWebSocketMessageEvent) => void) | null = null;
  onerror: ((event: WebSocketErrorEvent) => void) | null = null;
  onclose: ((event: WebSocketCloseEvent) => void) | null = null;

  readonly textSent: string[] = [];
  closed: { readonly code: number; readonly reason: string } | null = null;

  send(data: string | Uint8Array): void {
    if (typeof data === "string") {
      this.textSent.push(data);
    }
  }

  close(code: number, reason: string): void {
    this.closed = { code, reason };
  }

  fireOpen(): void {
    this.onopen?.({ type: "open" });
  }

  fireText(data: unknown): void {
    this.onmessage?.({ type: "text", data: JSON.stringify(data) });
  }

  fireClose(code: number, reason: string, wasClean: boolean): void {
    this.onclose?.({ code, reason, wasClean });
  }
}

function makeFactory(): {
  readonly factory: IStreamWebSocketFactory;
  readonly sockets: StubStreamWebSocket[];
} {
  const sockets: StubStreamWebSocket[] = [];
  const factory: IStreamWebSocketFactory = {
    create(): StreamWebSocketLike {
      const socket = new StubStreamWebSocket();
      sockets.push(socket);
      return socket;
    },
  };
  return { factory, sockets };
}

function makeRequestContext(bearer: string): RequestContext {
  const fixture = createAuthenticatedUserFixture(undefined);
  return createRequestContext({
    identity: identityFromAuthenticatedUser(fixture),
    bearerToken: bearer,
    origin: "renderer",
    connectionId: undefined,
    operationId: undefined,
    externalAbortSignal: undefined,
    cloudAuthorized: true,
  });
}

function makeWsStreamClient(
  factory: IStreamWebSocketFactory,
): WsStreamClient<typeof hostStreamRpcRegistry> {
  const ctx = makeRequestContext("token");
  return new WsStreamClient({
    clientIdentity: TEST_CLIENT_IDENTITY,
    registry: hostStreamRpcRegistry,
    endpoint: () => mockLocalHostEntry,
    hostId: mockLocalHostEntry.hostId,
    bearer: () => ctx?.credentials ?? null,
    userId: AUTHENTICATED_USER_FIXTURE_ID,
    auth: null,
    clock: null,
    hostCredentialMint: null,
    onHostCredentialState: null,
    evidence: NO_TRANSPORT_EVIDENCE,
    webSocketFactory: factory,
    dialTimeoutMs: 1000,
    openAckTimeoutMs: 1000,
    pingIntervalMs: 25_000,
    pongTimeoutMs: 50_000,
    initialBackoffMs: 10,
    maxBackoffMs: 1000,
  });
}

/**
 * Acks the open with the client's own manifest echoed back, except that
 * `resources.subscribe` is pinned to `resourcesVersion` when one is given -
 * which is how a host too old to carry a global projection is expressed, since
 * the negotiated version IS the whole signal.
 */
function respondToOpen(
  socket: StubStreamWebSocket,
  resourcesVersion: { readonly major: number; readonly minor: number } | null,
): void {
  socket.fireOpen();
  const openParsed = JSON.parse(socket.textSent[0]) as {
    readonly manifest: Record<string, { major: number; minor: number }>;
  };
  socket.fireText({
    kind: "openAck",
    manifest:
      resourcesVersion === null
        ? openParsed.manifest
        : { ...openParsed.manifest, "resources.subscribe": resourcesVersion },
  });
}

function completeHandshake(socket: StubStreamWebSocket): void {
  respondToOpen(socket, null);
}

function completeHandshakeAt(
  socket: StubStreamWebSocket,
  resourcesVersion: { readonly major: number; readonly minor: number },
): void {
  respondToOpen(socket, resourcesVersion);
}

/**
 * Records every scope verdict the client publishes, newest last — plus one
 * ORDERED log interleaving verdicts with connection statuses, because the
 * client documents that it publishes the verdict first and a consumer reacting
 * to `closed` depends on it. Recording only the verdicts would let a swap of
 * those two calls pass every test here.
 */
function trackScopeSupport(): {
  readonly callbacks: ResourcesStreamCallbacks;
  readonly verdicts: ResourcesScopeSupport[];
  readonly events: string[];
} {
  const verdicts: ResourcesScopeSupport[] = [];
  const events: string[] = [];
  return {
    verdicts,
    events,
    callbacks: {
      onSnapshot: () => undefined,
      onUpdate: () => undefined,
      onConnectionStatus: (status) => {
        events.push(`status:${status}`);
      },
      onScopeSupport: (support) => {
        events.push(`support:${support}`);
        verdicts.push(support);
      },
    },
  };
}

function parseText(raw: string): Record<string, unknown> {
  const value = JSON.parse(raw);
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Expected object text frame");
  }
  return value as Record<string, unknown>;
}

// Fixtures carry the `@1.6` shape. A test that simulates an older host says so
// by negotiating that minor - whose schema strips these keys on parse, which is
// exactly the backfill path `toPayload` exists for.
const NULL_DETAIL = { pssBytes: null, privateBytes: null } as const;

const OWNER = {
  owner: {
    kind: "terminal" as const,
    hostId: "host-1",
    epicId: "epic-1",
    ownerId: "s1",
  },
  sampledAt: 1_000,
  rootPids: [1],
  harnessId: null,
  activeProcessName: "bash",
  processCount: 2,
  cpuPercent: 10,
  rssBytes: 1_000,
  ...NULL_DETAIL,
  managedCommand: null,
  processes: [
    {
      pid: 1,
      parentPid: null,
      rootPid: 1,
      name: "bash",
      command: "/bin/bash",
      cpuPercent: 10,
      rssBytes: 1_000,
      ...NULL_DETAIL,
      descriptor: null,
    },
  ],
};

const EPIC = {
  hostId: "host-1",
  epicId: "epic-1",
  sampledAt: 1_000,
  ownerCount: 1,
  processCount: 2,
  cpuPercent: 10,
  rssBytes: 1_000,
  ...NULL_DETAIL,
};

const APP = {
  sampledAt: 1_000,
  hostTotalMemoryBytes: 16_000,
  hostCpuCount: 8,
  process: {
    pid: 10,
    parentPid: null,
    rootPid: 10,
    name: "traycer-host",
    command: "traycer-host",
    cpuPercent: 1,
    rssBytes: 2_000,
    ...NULL_DETAIL,
    descriptor: null,
  },
  processCount: 1,
  cpuPercent: 1,
  rssBytes: 2_000,
  ...NULL_DETAIL,
};

const HOST_TREE = {
  sampledAt: 1_000,
  processCount: 3,
  cpuPercent: 15,
  rssBytes: 3_000,
  ...NULL_DETAIL,
};

const OTHER = {
  sampledAt: 1_000,
  rootPids: [20],
  processCount: 1,
  cpuPercent: 4,
  rssBytes: 500,
  ...NULL_DETAIL,
  processes: [
    {
      pid: 20,
      parentPid: null,
      rootPid: 20,
      name: "worker",
      command: "worker",
      cpuPercent: 4,
      rssBytes: 500,
      ...NULL_DETAIL,
      descriptor: null,
    },
  ],
};

describe("ResourcesStreamClient", () => {
  it("subscribes to resources.subscribe with the epicId and dispatches typed frames", () => {
    const { factory, sockets } = makeFactory();
    const snapshots: ResourcesProjectionPayload[] = [];
    const updates: ResourcesProjectionPayload[] = [];
    const callbacks: ResourcesStreamCallbacks = {
      onSnapshot: (p) => snapshots.push(p),
      onUpdate: (p) => updates.push(p),
      onConnectionStatus: () => undefined,
      onScopeSupport: () => undefined,
    };

    const client = new ResourcesStreamClient({
      wsStreamClient: makeWsStreamClient(factory),
      scope: { kind: "epic", epicId: "epic-1" },
      callbacks,
    });
    completeHandshake(sockets[0]);

    expect(parseText(sockets[0].textSent[1])).toEqual({
      kind: "subscribe",
      method: "resources.subscribe",
      schemaVersion: { major: 1, minor: 8 },
      params: {
        epicId: "epic-1",
        scope: { kind: "epic", epicId: "epic-1" },
      },
    });
    // No `setDemand` frame: the host already starts a subscription at
    // background cadence, so restating it would spend a frame on nothing.
    expect(sockets[0].textSent).toHaveLength(2);

    sockets[0].fireText({
      kind: "snapshot",
      hasBinaryPayload: false,
      epicId: "epic-1",
      sampledAt: 1_000,
      app: APP,
      owners: [OWNER],
      epic: EPIC,
      hostTree: HOST_TREE,
      other: OTHER,
      restricted: null,
    });
    sockets[0].fireText({
      kind: "update",
      hasBinaryPayload: false,
      epicId: "epic-1",
      sampledAt: 2_000,
      app: { ...APP, sampledAt: 2_000, cpuPercent: 2 },
      owners: [{ ...OWNER, cpuPercent: 55, sampledAt: 2_000 }],
      epic: { ...EPIC, cpuPercent: 55, sampledAt: 2_000 },
      hostTree: { ...HOST_TREE, sampledAt: 2_000, cpuPercent: 60 },
      other: { ...OTHER, sampledAt: 2_000, cpuPercent: 5 },
      restricted: null,
    });

    expect(snapshots).toHaveLength(1);
    expect(snapshots[0].app?.process?.name).toBe("traycer-host");
    expect(snapshots[0].app?.hostCpuCount).toBe(8);
    expect(snapshots[0].owners[0].owner.ownerId).toBe("s1");
    expect(snapshots[0].owners[0].harnessId).toBeNull();
    expect(snapshots[0].owners[0].pssBytes).toBeNull();
    expect(snapshots[0].owners[0].processes[0].privateBytes).toBeNull();
    expect(snapshots[0].owners[0].processes[0].command).toBe("/bin/bash");
    expect(snapshots[0].epic?.epicId).toBe("epic-1");
    expect(snapshots[0].epics).toEqual([]);
    expect(snapshots[0].hostTree?.cpuPercent).toBe(15);
    expect(snapshots[0].other?.processes[0].name).toBe("worker");
    expect(updates).toHaveLength(1);
    expect(updates[0].owners[0].cpuPercent).toBe(55);
    expect(updates[0].sampledAt).toBe(2_000);
    expect(updates[0].app?.hostCpuCount).toBe(8);
    expect(updates[0].hostTree?.cpuPercent).toBe(60);

    client.close();
  });

  it("preserves nullable @1.5 RSS and aggregate-only restricted usage", () => {
    const { factory, sockets } = makeFactory();
    const snapshots: ResourcesProjectionPayload[] = [];
    const client = new ResourcesStreamClient({
      wsStreamClient: makeWsStreamClient(factory),
      scope: { kind: "epic", epicId: "epic-1" },
      callbacks: {
        onSnapshot: (payload) => snapshots.push(payload),
        onUpdate: () => undefined,
        onConnectionStatus: () => undefined,
        onScopeSupport: () => undefined,
      },
    });
    completeHandshakeAt(sockets[0], { major: 1, minor: 5 });
    const process = {
      ...OWNER.processes[0],
      rssBytes: null,
      pssBytes: 600,
      privateBytes: 400,
    };
    sockets[0].fireText({
      kind: "snapshot",
      hasBinaryPayload: false,
      epicId: "epic-1",
      sampledAt: 1_000,
      app: null,
      owners: [
        {
          ...OWNER,
          rssBytes: null,
          pssBytes: 600,
          privateBytes: 400,
          processes: [process],
          managedCommand: null,
        },
      ],
      epic: null,
      hostTree: null,
      other: null,
      restricted: {
        sampledAt: 1_000,
        processCount: 2,
        cpuPercent: 3.25,
        rssBytes: null,
        pssBytes: 900,
        privateBytes: 700,
      },
    });

    expect(snapshots[0].owners[0]).toMatchObject({
      pssBytes: 600,
      privateBytes: 400,
      rssBytes: null,
    });
    expect(snapshots[0].owners[0].processes[0]).toMatchObject({
      pssBytes: 600,
      privateBytes: 400,
      rssBytes: null,
    });
    expect(snapshots[0].restricted).toEqual({
      sampledAt: 1_000,
      processCount: 2,
      cpuPercent: 3.25,
      rssBytes: null,
      pssBytes: 900,
      privateBytes: 700,
    });
    client.close();
  });

  describe("host CPU count", () => {
    function startAtMinor(minor: 5 | 6): {
      readonly sockets: StubStreamWebSocket[];
      readonly snapshots: ResourcesProjectionPayload[];
      readonly client: ResourcesStreamClient;
    } {
      const { factory, sockets } = makeFactory();
      const snapshots: ResourcesProjectionPayload[] = [];
      const client = new ResourcesStreamClient({
        wsStreamClient: makeWsStreamClient(factory),
        scope: { kind: "global" },
        callbacks: {
          onSnapshot: (payload) => snapshots.push(payload),
          onUpdate: () => undefined,
          onConnectionStatus: () => undefined,
          onScopeSupport: () => undefined,
        },
      });
      completeHandshakeAt(sockets[0], { major: 1, minor });
      return { sockets, snapshots, client };
    }

    function appSnapshot(app: unknown): StreamFrameEnvelope {
      return {
        kind: "snapshot",
        hasBinaryPayload: false,
        epicId: "epic-1",
        sampledAt: 1_000,
        app,
        owners: [],
        epic: null,
        hostTree: null,
        other: null,
        restricted: null,
      };
    }

    it("forwards an @1.5 host's app exactly, without inventing hostCpuCount", () => {
      const { hostCpuCount: _count, ...appWithoutCount } = APP;
      const { sockets, snapshots, client } = startAtMinor(5);

      expect(parseText(sockets[0].textSent[1]).schemaVersion).toEqual({
        major: 1,
        minor: 5,
      });
      sockets[0].fireText(appSnapshot(appWithoutCount));

      expect(snapshots[0]?.app).toEqual(appWithoutCount);
      client.close();
    });

    it("drops a negotiated @1.6 frame carrying an invalid count", () => {
      const { sockets, snapshots, client } = startAtMinor(6);
      const errors = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        expect(parseText(sockets[0].textSent[1]).schemaVersion).toEqual({
          major: 1,
          minor: 6,
        });
        sockets[0].fireText(appSnapshot({ ...APP, hostCpuCount: 0 }));

        expect(snapshots).toHaveLength(0);
        expect(errors).toHaveBeenCalledTimes(1);
      } finally {
        errors.mockRestore();
        client.close();
      }
    });

    it("keeps the count on a frame that arrives before the handshake settles", () => {
      const fake = new FakeStreamClient(true);
      const snapshots: ResourcesProjectionPayload[] = [];
      const client = new ResourcesStreamClient({
        wsStreamClient: fake,
        scope: { kind: "global" },
        callbacks: {
          ...trackScopeSupport().callbacks,
          onSnapshot: (payload) => snapshots.push(payload),
        },
      });

      fake.sessions[0].emit(appSnapshot(APP), null);

      expect(snapshots[0].app?.hostCpuCount).toBe(8);
      client.close();
    });
  });

  it("publishes visibility demand only to an @1.5 host", () => {
    const latest = makeFactory();
    const latestClient = new ResourcesStreamClient({
      wsStreamClient: makeWsStreamClient(latest.factory),
      scope: { kind: "global" },
      callbacks: trackScopeSupport().callbacks,
    });
    completeHandshakeAt(latest.sockets[0], { major: 1, minor: 5 });
    latestClient.setDemand("interactive");
    expect(parseText(latest.sockets[0].textSent[2])).toEqual({
      kind: "setDemand",
      demand: "interactive",
      hasBinaryPayload: false,
    });
    latestClient.close();

    const old = makeFactory();
    const oldClient = new ResourcesStreamClient({
      wsStreamClient: makeWsStreamClient(old.factory),
      scope: { kind: "global" },
      callbacks: trackScopeSupport().callbacks,
    });
    completeHandshakeAt(old.sockets[0], { major: 1, minor: 4 });
    oldClient.setDemand("interactive");
    expect(old.sockets[0].textSent).toHaveLength(2);
    oldClient.close();
  });

  it("asks only an @1.8 host for current names, and only while open", () => {
    const refreshNames = { kind: "refreshNames", hasBinaryPayload: false };
    function clientAt(minor: number) {
      const { factory, sockets } = makeFactory();
      const client = new ResourcesStreamClient({
        wsStreamClient: makeWsStreamClient(factory),
        scope: { kind: "global" },
        callbacks: trackScopeSupport().callbacks,
      });
      completeHandshakeAt(sockets[0], { major: 1, minor });
      return {
        client,
        sent: () => sockets[0].textSent.slice(2).map(parseText),
      };
    }

    const latest = clientAt(8);
    latest.client.refreshNames();
    latest.client.refreshNames();
    expect(latest.sent()).toEqual([refreshNames, refreshNames]);
    latest.client.close();
    latest.client.refreshNames();
    expect(
      latest.sent().filter(({ kind }) => kind === "refreshNames"),
    ).toHaveLength(2);

    const older = clientAt(7);
    older.client.refreshNames();
    expect(older.sent()).toEqual([]);
    older.client.close();
  });

  it("backfills harnessId to null for a pre-1.3 (harnessId-less) frame", () => {
    const { factory, sockets } = makeFactory();
    const snapshots: ResourcesProjectionPayload[] = [];
    const client = new ResourcesStreamClient({
      wsStreamClient: makeWsStreamClient(factory),
      scope: { kind: "epic", epicId: "epic-1" },
      callbacks: {
        onSnapshot: (p) => snapshots.push(p),
        onUpdate: () => {},
        onConnectionStatus: () => {},
        onScopeSupport: () => {},
      },
    });
    completeHandshakeAt(sockets[0], { major: 1, minor: 2 });

    // A host that negotiated `@1.2` emits an owner with NO harnessId. The
    // `@1.2` schema strips the later minors' keys and `toPayload` normalizes
    // the missing field to `null`, so downstream always reads a defined value.
    const { harnessId: _omit, ...ownerWithoutHarness } = OWNER;
    sockets[0].fireText({
      kind: "snapshot",
      hasBinaryPayload: false,
      epicId: "epic-1",
      sampledAt: 1_000,
      app: APP,
      owners: [ownerWithoutHarness],
      epic: EPIC,
      hostTree: HOST_TREE,
      other: OTHER,
    });

    expect(snapshots).toHaveLength(1);
    expect(snapshots[0].owners[0].harnessId).toBeNull();
    client.close();
  });

  it("surfaces a managed-command owner from an @1.4 frame", () => {
    const { factory, sockets } = makeFactory();
    const snapshots: ResourcesProjectionPayload[] = [];
    const client = new ResourcesStreamClient({
      wsStreamClient: makeWsStreamClient(factory),
      scope: { kind: "epic", epicId: "epic-1" },
      callbacks: {
        onSnapshot: (p) => snapshots.push(p),
        onUpdate: () => {},
        onConnectionStatus: () => {},
        onScopeSupport: () => {},
      },
    });
    completeHandshakeAt(sockets[0], { major: 1, minor: 4 });

    sockets[0].fireText({
      kind: "snapshot",
      hasBinaryPayload: false,
      epicId: "epic-1",
      sampledAt: 1_000,
      app: APP,
      owners: [
        {
          ...OWNER,
          owner: { ...OWNER.owner, kind: "managed-command", ownerId: "cmd-1" },
          managedCommand: {
            commandId: "cmd-1",
            monitoring: true,
            description: "deploy watcher",
            createdByAgentId: "chat-1",
          },
        },
      ],
      epic: EPIC,
      hostTree: HOST_TREE,
      other: OTHER,
    });

    expect(snapshots).toHaveLength(1);
    expect(snapshots[0].owners[0].owner.kind).toBe("managed-command");
    expect(snapshots[0].owners[0].managedCommand).toEqual({
      commandId: "cmd-1",
      monitoring: true,
      description: "deploy watcher",
      createdByAgentId: "chat-1",
    });
    client.close();
  });

  it("backfills managedCommand to null for a pre-1.4 frame", () => {
    const { factory, sockets } = makeFactory();
    const snapshots: ResourcesProjectionPayload[] = [];
    const client = new ResourcesStreamClient({
      wsStreamClient: makeWsStreamClient(factory),
      scope: { kind: "epic", epicId: "epic-1" },
      callbacks: {
        onSnapshot: (p) => snapshots.push(p),
        onUpdate: () => {},
        onConnectionStatus: () => {},
        onScopeSupport: () => {},
      },
    });
    completeHandshakeAt(sockets[0], { major: 1, minor: 3 });

    // A `@1.3` host emits owners without `managedCommand` - and folds any
    // running command's tree into `other` rather than naming it as an owner.
    sockets[0].fireText({
      kind: "snapshot",
      hasBinaryPayload: false,
      epicId: "epic-1",
      sampledAt: 1_000,
      app: APP,
      owners: [OWNER],
      epic: EPIC,
      hostTree: HOST_TREE,
      other: OTHER,
    });

    expect(snapshots).toHaveLength(1);
    expect(snapshots[0].owners[0].managedCommand).toBeNull();
    expect(snapshots[0].owners[0].harnessId).toBeNull();
    client.close();
  });

  it("ignores pong and malformed frames without invoking callbacks", () => {
    const { factory, sockets } = makeFactory();
    const snapshots: ResourcesProjectionPayload[] = [];
    const updates: ResourcesProjectionPayload[] = [];
    const client = new ResourcesStreamClient({
      wsStreamClient: makeWsStreamClient(factory),
      scope: { kind: "epic", epicId: "epic-1" },
      callbacks: {
        onSnapshot: (p) => snapshots.push(p),
        onUpdate: (p) => updates.push(p),
        onConnectionStatus: () => undefined,
        onScopeSupport: () => undefined,
      },
    });
    completeHandshake(sockets[0]);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});

    sockets[0].fireText({ kind: "pong", hasBinaryPayload: false });
    // Missing the required `owners`/`epic` fields -> fails the frame schema.
    sockets[0].fireText({
      kind: "update",
      hasBinaryPayload: false,
      epicId: "epic-1",
    });

    expect(snapshots).toHaveLength(0);
    expect(updates).toHaveLength(0);
    // A frame that fails the version this session NEGOTIATED is a protocol
    // fault, not evidence that the host is speaking an older minor.
    expect(errors).toHaveBeenCalledTimes(1);
    errors.mockRestore();

    client.close();
  });

  it("keeps a nullable-RSS @1.5 frame at @1.5 rather than degrading it", () => {
    const { factory, sockets } = makeFactory();
    const snapshots: ResourcesProjectionPayload[] = [];
    const client = new ResourcesStreamClient({
      wsStreamClient: makeWsStreamClient(factory),
      scope: { kind: "epic", epicId: "epic-1" },
      callbacks: {
        onSnapshot: (p) => snapshots.push(p),
        onUpdate: () => {},
        onConnectionStatus: () => {},
        onScopeSupport: () => {},
      },
    });
    completeHandshakeAt(sockets[0], { major: 1, minor: 5 });
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});

    // `rssBytes: null` is unparseable at every older minor, and a jittery
    // negative CPU delta is exactly the field a tighter `@1.5` would have
    // rejected. Both must ride through on the negotiated version.
    sockets[0].fireText({
      kind: "snapshot",
      hasBinaryPayload: false,
      epicId: "epic-1",
      sampledAt: 1_000,
      app: null,
      owners: [
        {
          ...OWNER,
          rssBytes: null,
          pssBytes: 600,
          processes: [{ ...OWNER.processes[0], rssBytes: null, pssBytes: 600 }],
        },
      ],
      epic: null,
      hostTree: { ...HOST_TREE, rssBytes: null, cpuPercent: -0.5 },
      other: null,
      restricted: null,
    });

    expect(snapshots).toHaveLength(1);
    expect(snapshots[0].owners[0].rssBytes).toBeNull();
    expect(snapshots[0].owners[0].pssBytes).toBe(600);
    expect(snapshots[0].hostTree?.cpuPercent).toBe(-0.5);
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();

    client.close();
  });
});

/**
 * The scope verdict is what lets a surface say "this host cannot report its
 * processes" instead of waiting forever on a stream that will never carry one.
 * These cover it on the LOCAL transport because that is what this suite can
 * drive end to end - but every signal it reads (the session's own negotiated
 * version, and a terminal incompatible close) is `IStreamSession` surface that
 * `LogicalStream` implements identically, which is the entire point: the
 * client-wide capability cache the old pre-check read is the one thing a remote
 * session does NOT have.
 */
describe("ResourcesStreamClient scope support", () => {
  it("clears a global scope on a host that negotiates a global-capable version", () => {
    const { factory, sockets } = makeFactory();
    const { callbacks, verdicts } = trackScopeSupport();

    const client = new ResourcesStreamClient({
      wsStreamClient: makeWsStreamClient(factory),
      scope: { kind: "global" },
      callbacks,
    });
    completeHandshake(sockets[0]);

    expect(verdicts).toEqual(["supported"]);

    client.close();
  });

  // The case that has no other tell. An `@1.0` host does not reject a global
  // probe - the `@1.1` request keeps `epicId` on the wire so the downgrade
  // succeeds - so it accepts, reads only `epicId`, and answers about an epic
  // called `__global__` that does not exist. No error, no close, one empty
  // projection, silence. Asserting the subscribe actually WENT OUT at `@1.0`
  // with the scope field stripped is what proves the verdict came from the
  // negotiation rather than from a failure that never happened.
  it("convicts a host whose global probe silently downgraded to @1.0", () => {
    const { factory, sockets } = makeFactory();
    const { callbacks, verdicts } = trackScopeSupport();

    const client = new ResourcesStreamClient({
      wsStreamClient: makeWsStreamClient(factory),
      scope: { kind: "global" },
      callbacks,
    });
    completeHandshakeAt(sockets[0], { major: 1, minor: 0 });

    expect(parseText(sockets[0].textSent[1])).toEqual({
      kind: "subscribe",
      method: "resources.subscribe",
      schemaVersion: { major: 1, minor: 0 },
      params: { epicId: "__global__" },
    });
    expect(sockets[0].closed).toBeNull();
    expect(verdicts).toEqual(["unsupported"]);

    client.close();
  });

  // Same host, same negotiation, opposite verdict: `@1.0` serves a per-epic
  // subscription perfectly well, and that fallback is genuinely this machine's
  // own data. A verdict that keyed on the version alone would blank it.
  it("clears an epic scope on that same @1.0 host", () => {
    const { factory, sockets } = makeFactory();
    const { callbacks, verdicts } = trackScopeSupport();

    const client = new ResourcesStreamClient({
      wsStreamClient: makeWsStreamClient(factory),
      scope: { kind: "epic", epicId: "epic-1" },
      callbacks,
    });
    completeHandshakeAt(sockets[0], { major: 1, minor: 0 });

    expect(verdicts).toEqual(["supported"]);

    client.close();
  });

  // The other half: a host that does not advertise a bridgeable method at all
  // never negotiates a version to judge, and fails the mirror check instead.
  // This is the close a REMOTE session produces for the same host.
  it("convicts a host whose method cannot be bridged at all", () => {
    const { factory, sockets } = makeFactory();
    const { callbacks, verdicts } = trackScopeSupport();

    const client = new ResourcesStreamClient({
      wsStreamClient: makeWsStreamClient(factory),
      scope: { kind: "global" },
      callbacks,
    });
    // No cross-major stream bridge exists, so the mirror check fails and the
    // client goes terminal with INCOMPATIBLE before any subscribe is sent.
    completeHandshakeAt(sockets[0], { major: 2, minor: 0 });

    expect(verdicts).toEqual(["unsupported"]);

    client.close();
  });

  // Every fatal arrives through the one channel, and most of them say nothing
  // about capability. Reading this one as incompatibility would accuse a host
  // that is merely unauthorized of being too old - permanently, since nothing
  // reconnects after a terminal close to correct it.
  it("does not read a non-capability fatal as incompatibility", () => {
    const { factory, sockets } = makeFactory();
    const { callbacks, verdicts } = trackScopeSupport();

    const client = new ResourcesStreamClient({
      wsStreamClient: makeWsStreamClient(factory),
      scope: { kind: "global" },
      callbacks,
    });
    completeHandshake(sockets[0]);
    expect(verdicts).toEqual(["supported"]);

    sockets[0].fireText({
      kind: "fatalError",
      details: {
        code: "UNAUTHORIZED",
        reason: "bearer rejected",
        incompatibleMethods: null,
        upgradeGuidance: null,
      },
    });

    expect(verdicts).toEqual(["supported"]);

    client.close();
  });

  // The client documents this ordering as load-bearing: a consumer reacting to
  // the `closed` transition has to already see WHY, rather than reading the
  // verdict from the previous round. Nothing but this asserts it.
  it("publishes the verdict before the status it was derived from", () => {
    const { factory, sockets } = makeFactory();
    const { callbacks, events } = trackScopeSupport();

    const client = new ResourcesStreamClient({
      wsStreamClient: makeWsStreamClient(factory),
      scope: { kind: "global" },
      callbacks,
    });
    // Terminal INCOMPATIBLE: the transition that carries both a status and the
    // verdict explaining it, which is exactly where the order can be observed.
    completeHandshakeAt(sockets[0], { major: 2, minor: 0 });

    expect(events).toEqual(["support:unsupported", "status:closed"]);

    client.close();
  });

  // A verdict belongs to the connection that produced it. A reconnect may reach
  // a NEW host incarnation - an upgrade is exactly how one stops being too old -
  // so capability has to be re-probed, never remembered across the gap.
  it("drops the verdict when the connection that negotiated it goes away", () => {
    const { factory, sockets } = makeFactory();
    const { callbacks, verdicts } = trackScopeSupport();

    const client = new ResourcesStreamClient({
      wsStreamClient: makeWsStreamClient(factory),
      scope: { kind: "global" },
      callbacks,
    });
    completeHandshakeAt(sockets[0], { major: 1, minor: 0 });
    expect(verdicts).toEqual(["unsupported"]);

    sockets[0].fireClose(1006, "connection lost", false);

    expect(verdicts).toEqual(["unsupported", "unknown"]);

    client.close();
  });
});

describe("ResourcesStreamClient held continuity", () => {
  function startInteractive(): {
    readonly client: ResourcesStreamClient;
    readonly session: FakeStreamClient["sessions"][number];
  } {
    const fake = new FakeStreamClient(true);
    const client = new ResourcesStreamClient({
      wsStreamClient: fake,
      scope: { kind: "global" },
      callbacks: trackScopeSupport().callbacks,
    });
    const session = fake.sessions[0];
    if (session === undefined) throw new Error("no session was subscribed");
    session.negotiatedSchemaVersion = { major: 1, minor: 5 };
    client.setDemand("interactive");
    expect(session.framesOfKind("setDemand")).toHaveLength(1);
    return { client, session };
  }

  it("keeps the sent demand across a held reconnect and a continued open", () => {
    const { client, session } = startInteractive();

    session.emitContinuityStatus("reconnecting", "held");
    session.emitContinuityStatus("open", "continued");

    expect(session.framesOfKind("setDemand")).toHaveLength(1);
    client.close();
  });

  it("publishes the demand again after a plain reconnect", () => {
    const { client, session } = startInteractive();

    session.emitContinuityStatus("reconnecting", null);
    session.emitContinuityStatus("open", null);

    expect(session.framesOfKind("setDemand")).toHaveLength(2);
    expect(session.sentFrames.at(-1)).toEqual({
      kind: "setDemand",
      demand: "interactive",
      hasBinaryPayload: false,
    });
    client.close();
  });

  // A real `LogicalStream` drops client frames until its first frame opens it,
  // and a hold that began before that does not change it - yet its version is
  // already negotiated, so the demand is chosen with nowhere to go.
  it("publishes a demand chosen during an initial hold once the first frame opens the stream", () => {
    const wire: StreamFrameEnvelope[] = [];
    const stream = new LogicalStream({
      streamId: 1,
      method: "resources.subscribe",
      paramsProvider: () => ({}),
      schemaVersion: { major: 1, minor: 5 },
      requiredSchemaVersion: null,
      qos: QosClass.INTERACTIVE,
      port: {
        sendStreamFrame: (_streamId, envelope) => {
          wire.push(envelope);
        },
        closeStream: () => undefined,
        requestSessionReconnect: () => undefined,
        streamOutboundDebtBytes: () => 0,
      },
    });
    const wsStreamClient: IStreamClient<HostStreamRpcRegistry> = {
      subscribe: () => stream,
      subscribeWithParamsProvider: () => stream,
      getMethodSchemaVersion: () => null,
    };
    const client = new ResourcesStreamClient({
      wsStreamClient,
      scope: { kind: "global" },
      callbacks: trackScopeSupport().callbacks,
    });
    stream.updateSchemaVersion({ major: 1, minor: 5 });

    stream.notifyHeld();
    client.setDemand("interactive");
    expect(wire).toEqual([]);

    stream.deliverServerFrame({ kind: "pong", hasBinaryPayload: false }, null);

    expect(wire).toEqual([
      { kind: "setDemand", demand: "interactive", hasBinaryPayload: false },
    ]);

    // Once open, a hold queues the next choice for the resume, which then
    // continues the same cycle without declaring it a second time.
    stream.notifyHeld();
    client.setDemand("background");
    expect(wire).toHaveLength(2);
    expect(wire[1]).toEqual({
      kind: "setDemand",
      demand: "background",
      hasBinaryPayload: false,
    });
    stream.notifyContinued();
    expect(wire).toHaveLength(2);
    client.close();
  });
});

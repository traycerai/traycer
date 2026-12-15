import { describe, expect, it } from "vitest";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import { buildStreamManifest } from "@traycer/protocol/framework/stream-compat";
import {
  SERVES_EVERY_INSTALLED_MAJOR,
  type ServedMajorsByMethod,
} from "@traycer/protocol/framework/capability-manifest";
import {
  createRequestContext,
  identityFromAuthenticatedUser,
} from "@traycer/protocol/auth/request-context";
import type {
  BrowserScreencastServerFrame,
  BrowserSessionsClientFrame,
  BrowserSessionsServerFrame,
  BrowserSessionsServerFrameV28,
} from "@traycer/protocol/host/browser/contracts";
import {
  browserScreencastOpenRequestSchemaV10,
  browserSessionsOpenRequestSchemaV10,
  browserSessionsClientFrameSchemaV10,
} from "@traycer/protocol/host/browser/contracts-v1";
import { mockLocalHostEntry } from "../../host-client/mock/mock-host-directory";
import { createAuthenticatedUserFixture } from "../../test-fixtures/authenticated-user";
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
import { BrowserScreencastStreamClient } from "../browser-screencast-stream-client";
import { BrowserSessionsStreamClient } from "../browser-sessions-stream-client";
import { BROWSER_SESSIONS_V1_NO_WINDOW_BINDING_REASON } from "../browser-contracts-v1-bridge";
import type {
  StreamCloseReason,
  StreamConnectionStatus,
} from "../i-stream-session";
import { WsStreamClient } from "../ws-stream-client";
import { NO_TRANSPORT_EVIDENCE } from "@traycer-clients/shared/host-selection/transport-evidence";
import { TEST_CLIENT_IDENTITY } from "@traycer-clients/shared/test-fixtures/client-identity";
import { browserSessionsLifecycle } from "@traycer-clients/shared/platform/browser-view";

/**
 * The served-majors restriction a v1.3.0 host advertises: it never got the
 * `@2.1` contracts, so its manifest installs only `@1` for both streams.
 * Distinct from {@link SERVES_EVERY_INSTALLED_MAJOR}, which is what a
 * current host advertises and is what `completeHandshake` below already
 * exercises.
 */
const V1_ONLY_SERVED: ServedMajorsByMethod = {
  "browser.sessions": [1],
  "browser.screencast": [1],
};

const CLOSE_TAB_FRAME: BrowserSessionsClientFrame = {
  kind: "closeTab",
  hasBinaryPayload: false,
  requestId: "close-tab-1",
  sessionId: "browser-session-1",
  tabId: "browser-tab-1",
};

/** A well-formed hybrid attestation (canonical base64, exact key and signature sizes). */
const HYBRID_ATTEST_FRAME: BrowserSessionsClientFrame = {
  kind: "desktopIdentityHybridAttest",
  hasBinaryPayload: false,
  requestId: "hybrid-1",
  publicKey: "cHVibGlj",
  keystoreId: "keystore-1",
  signature: "c2ln",
  jarEligible: true,
  mlDsaPublicKey: Buffer.alloc(1952).toString("base64"),
  mlDsaSignature: Buffer.alloc(3309).toString("base64"),
};

/** A primary-jar delta with one removal from the desktop's first minute. */
const PRIMARY_DELTA_WITH_A_FIRST_MINUTE_REMOVAL: Extract<
  BrowserSessionsClientFrame,
  { kind: "primaryProfileDelta" }
> = {
  kind: "primaryProfileDelta",
  hasBinaryPayload: false,
  domain: "example.com",
  cookies: [
    {
      name: "kept",
      value: "kept-value",
      domain: "example.com",
      path: "/",
      expires: -1,
      httpOnly: true,
      secure: true,
      sameSite: "Lax",
      partitionKey: null,
    },
  ],
  removedKeys: [
    {
      domain: "example.com",
      name: "early",
      path: "/",
      valueDigest: "digest-of-early",
      withinRemovalGrace: true,
    },
    {
      domain: "example.com",
      name: "later",
      path: "/",
      valueDigest: "digest-of-later",
      withinRemovalGrace: false,
    },
  ],
  issuedAt: 1_000,
  removalId: "primary-removal-1",
  removalsOnly: false,
};
/** The same delta as a line that answers no removal takes it: unnamed. */
const {
  removalId: _removalId,
  removalsOnly: _removalsOnly,
  ...PRIMARY_DELTA_UNNAMED
} = PRIMARY_DELTA_WITH_A_FIRST_MINUTE_REMOVAL;

class StubStreamWebSocket implements StreamWebSocketLike {
  onopen: ((event: WebSocketOpenEvent) => void) | null = null;
  onmessage: ((event: StreamWebSocketMessageEvent) => void) | null = null;
  onerror: ((event: WebSocketErrorEvent) => void) | null = null;
  onclose: ((event: WebSocketCloseEvent) => void) | null = null;

  readonly textSent: string[] = [];

  send(data: string | Uint8Array): void {
    if (typeof data === "string") {
      this.textSent.push(data);
    }
  }

  close(_code: number, _reason: string): void {}

  fireClose(code: number, reason: string): void {
    if (this.onclose !== null) {
      this.onclose({ code, reason, wasClean: false });
    }
  }

  fireOpen(): void {
    if (this.onopen !== null) {
      this.onopen({ type: "open" });
    }
  }

  fireText(data: unknown): void {
    if (this.onmessage !== null) {
      this.onmessage({ type: "text", data: JSON.stringify(data) });
    }
  }

  fireBinary(data: Uint8Array): void {
    if (this.onmessage !== null) {
      this.onmessage({ type: "binary", data });
    }
  }
}

function makeFactory(): {
  readonly factory: IStreamWebSocketFactory;
  readonly sockets: StubStreamWebSocket[];
} {
  const sockets: StubStreamWebSocket[] = [];
  return {
    factory: {
      create(): StreamWebSocketLike {
        const socket = new StubStreamWebSocket();
        sockets.push(socket);
        return socket;
      },
    },
    sockets,
  };
}

function makeClient(
  factory: IStreamWebSocketFactory,
): WsStreamClient<typeof hostStreamRpcRegistry> {
  const user = createAuthenticatedUserFixture(undefined);
  const context = createRequestContext({
    identity: identityFromAuthenticatedUser(user),
    bearerToken: "token",
    origin: "renderer",
    cloudAuthorized: true,
    connectionId: undefined,
    operationId: undefined,
    externalAbortSignal: undefined,
  });
  return new WsStreamClient({
    clientIdentity: TEST_CLIENT_IDENTITY,
    registry: hostStreamRpcRegistry,
    endpoint: () => mockLocalHostEntry,
    hostId: mockLocalHostEntry.hostId,
    bearer: () => context.credentials,
    userId: context.identity.userId,
    auth: null,
    clock: null,
    hostCredentialMint: null,
    onHostCredentialState: null,
    evidence: NO_TRANSPORT_EVIDENCE,
    webSocketFactory: factory,
    dialTimeoutMs: 1_000,
    openAckTimeoutMs: 1_000,
    pingIntervalMs: 25_000,
    pongTimeoutMs: 50_000,
    initialBackoffMs: 10,
    maxBackoffMs: 1_000,
  });
}

function completeHandshake(socket: StubStreamWebSocket): void {
  completeHandshakeWithManifest(socket, SERVES_EVERY_INSTALLED_MAJOR);
}

/**
 * Like {@link completeHandshake}, but the host's advertised manifest is
 * restricted to `served` - the shape of a v1.3.0 host that never got the
 * `@2.1` browser contracts.
 */
function completeHandshakeWithManifest(
  socket: StubStreamWebSocket,
  served: ServedMajorsByMethod,
): void {
  socket.fireOpen();
  socket.fireText({
    kind: "openAck",
    manifest: buildStreamManifest(hostStreamRpcRegistry, served),
  });
}

function completeHandshakeAtBrowserSessionsMinor(
  socket: StubStreamWebSocket,
  minor: number,
): void {
  socket.fireOpen();
  const manifest = buildStreamManifest(
    hostStreamRpcRegistry,
    SERVES_EVERY_INSTALLED_MAJOR,
  );
  socket.fireText({
    kind: "openAck",
    manifest: {
      ...manifest,
      "browser.sessions": { ...manifest["browser.sessions"], minor },
    },
  });
}

function completeHandshakeAtBrowserScreencastMinor(
  socket: StubStreamWebSocket,
  minor: number,
): void {
  socket.fireOpen();
  const manifest = buildStreamManifest(
    hostStreamRpcRegistry,
    SERVES_EVERY_INSTALLED_MAJOR,
  );
  socket.fireText({
    kind: "openAck",
    manifest: {
      ...manifest,
      "browser.screencast": { ...manifest["browser.screencast"], minor },
    },
  });
}

/** Parses one text frame written to the wire into a plain record. */
function parseSent(raw: string): Record<string, unknown> {
  return JSON.parse(raw) as Record<string, unknown>;
}

const V1_ONLY_SESSION_V10 = {
  sessionId: "browser-session-1",
  epicId: "epic-1",
  hostId: "host-1",
  profile: "primary" as const,
  lastActivityAt: 1,
  runtime: { kind: "headless" as const, revision: 0 },
  tabs: [
    {
      tabId: "browser-tab-1",
      url: "https://example.com",
      originTier: "external" as const,
      status: "ready" as const,
      title: "Example",
      viewed: false,
      drivenBy: [],
    },
  ],
};

describe("BrowserSessionsStreamClient", () => {
  it("delivers validated server frames and drops malformed ones", () => {
    const { factory, sockets } = makeFactory();
    const client = makeClient(factory);
    const kinds: string[] = [];
    const stream = new BrowserSessionsStreamClient({
      wsStreamClient: client,
      scope: { kind: "epic", epicId: "epic-1" },
      callbacks: {
        onServerFrame: (frame) => {
          kinds.push(frame.kind);
        },
        onConnectionStatus: () => undefined,
      },
    });

    completeHandshake(sockets[0]);
    sockets[0].fireText({
      kind: "snapshot",
      hasBinaryPayload: false,
      sessions: [],
    });
    sockets[0].fireText({
      kind: "sessionClosed",
      hasBinaryPayload: false,
      sessionId: "browser-session-1",
      reason: "completed",
    });
    // `reason` is not one of the enumerated closed reasons.
    sockets[0].fireText({
      kind: "sessionClosed",
      hasBinaryPayload: false,
      sessionId: "browser-session-1",
      reason: "made-up",
    });

    expect(kinds).toEqual(["snapshot", "sessionClosed"]);
    stream.close();
  });

  it("stops sending client frames once closed", () => {
    const { factory, sockets } = makeFactory();
    const client = makeClient(factory);
    const stream = new BrowserSessionsStreamClient({
      wsStreamClient: client,
      scope: { kind: "epic", epicId: "epic-1" },
      callbacks: {
        onServerFrame: () => undefined,
        onConnectionStatus: () => undefined,
      },
    });

    completeHandshake(sockets[0]);
    const beforeClose = sockets[0].textSent.length;
    stream.sendClientFrame(CLOSE_TAB_FRAME);
    expect(sockets[0].textSent).toHaveLength(beforeClose + 1);

    stream.close();
    stream.sendClientFrame(CLOSE_TAB_FRAME);
    expect(sockets[0].textSent).toHaveLength(beforeClose + 1);
  });
});

describe("BrowserScreencastStreamClient", () => {
  it.each([0, 1, 2])(
    "projects typed input to the negotiated screencast 2.%s contract",
    (minor) => {
      const { factory, sockets } = makeFactory();
      const stream = new BrowserScreencastStreamClient({
        wsStreamClient: makeClient(factory),
        scope: { kind: "independent" },
        viewerId: "viewer-1",
        sessionId: "browser-session-1",
        tabId: "browser-tab-1",
        maxWidth: 1280,
        maxHeight: 720,
        quality: 80,
        format: "jpeg",
        role: "tile",
        handoffToken: null,
        callbacks: {
          onServerFrame: () => undefined,
          onConnectionStatus: () => undefined,
        },
      });
      const socket = sockets[0];
      socket.fireOpen();
      const manifest = buildStreamManifest(
        hostStreamRpcRegistry,
        SERVES_EVERY_INSTALLED_MAJOR,
      );
      socket.fireText({
        kind: "openAck",
        manifest: {
          ...manifest,
          "browser.screencast": { ...manifest["browser.screencast"], minor },
        },
      });
      expect(parseSent(socket.textSent[1]).schemaVersion).toMatchObject({
        major: 2,
        minor,
      });

      const text = {
        kind: "insertText",
        hasBinaryPayload: false,
        armEpoch: 1,
        seq: 0,
        text: "word",
      } as const;
      const keyDown = {
        kind: "keyboard",
        hasBinaryPayload: false,
        armEpoch: 1,
        seq: 1,
        type: "rawKeyDown",
        code: "Enter",
        key: "Enter",
        modifiers: 0,
        autoRepeat: false,
      } as const;
      stream.sendClientFrame({ ...text, castSequence: 7 });
      stream.sendClientFrame({ ...keyDown, castSequence: null });

      const sent = socket.textSent.slice(2).map(parseSent);
      expect(sent).toEqual(
        minor >= 2
          ? [
              { ...text, castSequence: 7 },
              { ...keyDown, castSequence: null },
            ]
          : [text, keyDown],
      );
      const legacy =
        hostStreamRpcRegistry["browser.screencast"][2].versions[1].contract
          .clientFrameSchema;
      expect(legacy.safeParse({ ...text, castSequence: 7 }).success).toBe(
        false,
      );
      stream.close();
    },
  );

  it.each([5, 6])(
    "includes viewerId only when screencast 2.%s supports it",
    (minor) => {
      const { factory, sockets } = makeFactory();
      const stream = new BrowserScreencastStreamClient({
        wsStreamClient: makeClient(factory),
        scope: { kind: "independent" },
        viewerId: "viewer-1",
        sessionId: "browser-session-1",
        tabId: "browser-tab-1",
        maxWidth: 1280,
        maxHeight: 720,
        quality: 80,
        format: "jpeg",
        role: "tile",
        handoffToken: null,
        callbacks: {
          onServerFrame: () => undefined,
          onConnectionStatus: () => undefined,
        },
      });
      const socket = sockets[0];
      completeHandshakeAtBrowserScreencastMinor(socket, minor);
      const subscribe = parseSent(socket.textSent[1]);
      const params = subscribe.params as Record<string, unknown>;
      expect(params.viewerId).toBe(minor === 6 ? "viewer-1" : undefined);
      stream.close();
    },
  );

  it("projects resumeField only after screencast 2.6 negotiation", () => {
    const arm = {
      kind: "arm",
      hasBinaryPayload: false,
      armEpoch: 1,
    } as const;
    const markedArm = {
      ...arm,
      resumeField: {
        documentToken: "doc-1",
        targetToken: "field-1",
      },
    };
    const makeStream = () => {
      const { factory, sockets } = makeFactory();
      const stream = new BrowserScreencastStreamClient({
        wsStreamClient: makeClient(factory),
        scope: { kind: "independent" },
        viewerId: "viewer-1",
        sessionId: "browser-session-1",
        tabId: "browser-tab-1",
        maxWidth: 1280,
        maxHeight: 720,
        quality: 80,
        format: "jpeg",
        role: "tile",
        handoffToken: null,
        callbacks: {
          onServerFrame: () => undefined,
          onConnectionStatus: () => undefined,
        },
      });
      return { socket: sockets[0], stream };
    };

    for (const minor of [1, 5, 6]) {
      const { socket, stream } = makeStream();
      completeHandshakeAtBrowserScreencastMinor(socket, minor);
      stream.sendClientFrame(markedArm);
      if (minor !== 6) stream.sendClientFrame(arm);
      expect(socket.textSent.slice(2).map(parseSent)).toEqual(
        minor === 6 ? [markedArm] : [arm, arm],
      );
      stream.close();
    }

    const { socket: v1Socket, stream: v1Stream } = makeStream();
    completeHandshakeWithManifest(v1Socket, V1_ONLY_SERVED);
    v1Stream.sendClientFrame(markedArm);
    v1Stream.sendClientFrame(arm);
    expect(v1Socket.textSent.slice(2).map(parseSent)).toEqual([arm, arm]);
    v1Stream.close();

    const { socket: pendingSocket, stream: pendingStream } = makeStream();
    pendingSocket.fireOpen();
    pendingStream.sendClientFrame(markedArm);
    expect(pendingSocket.textSent.slice(2)).toEqual([]);
    const pendingManifest = buildStreamManifest(
      hostStreamRpcRegistry,
      SERVES_EVERY_INSTALLED_MAJOR,
    );
    pendingSocket.fireText({
      kind: "openAck",
      manifest: {
        ...pendingManifest,
        "browser.screencast": {
          ...pendingManifest["browser.screencast"],
          minor: 5,
        },
      },
    });
    pendingStream.sendClientFrame(markedArm);
    pendingStream.sendClientFrame(arm);
    expect(pendingSocket.textSent.slice(2).map(parseSent)).toEqual([arm, arm]);
    pendingStream.close();
  });

  it.each([5, 6])("gates textRead on screencast 2.%s", (minor) => {
    const { factory, sockets } = makeFactory();
    const stream = new BrowserScreencastStreamClient({
      wsStreamClient: makeClient(factory),
      scope: { kind: "independent" },
      viewerId: "viewer-1",
      sessionId: "browser-session-1",
      tabId: "browser-tab-1",
      maxWidth: 1280,
      maxHeight: 720,
      quality: 80,
      format: "jpeg",
      role: "tile",
      handoffToken: null,
      callbacks: {
        onServerFrame: () => undefined,
        onConnectionStatus: () => undefined,
      },
    });
    const socket = sockets[0];
    completeHandshakeAtBrowserScreencastMinor(socket, minor);
    const beforeRead = socket.textSent.length;

    stream.sendClientFrame({
      kind: "textRead",
      hasBinaryPayload: false,
      armEpoch: 1,
      seq: 4,
      editSeq: 2,
      documentToken: "doc-1",
      targetToken: "field-1",
    });

    const sent = socket.textSent.slice(beforeRead).map(parseSent);
    expect(sent).toEqual(
      minor === 6
        ? [
            {
              kind: "textRead",
              hasBinaryPayload: false,
              armEpoch: 1,
              seq: 4,
              editSeq: 2,
              documentToken: "doc-1",
              targetToken: "field-1",
            },
          ]
        : [],
    );
    stream.close();
  });

  it.each([6, 7])("pairs JPEGs for consumer ack at 2.%i", (minor) => {
    const { factory, sockets } = makeFactory();
    const client = makeClient(factory);
    const received: {
      readonly frame: BrowserScreencastServerFrame;
      readonly bytes: Uint8Array | null;
    }[] = [];
    const stream = new BrowserScreencastStreamClient({
      wsStreamClient: client,
      scope: { kind: "epic", epicId: "epic-1" },
      viewerId: "viewer-1",
      sessionId: "browser-session-1",
      tabId: "browser-tab-1",
      maxWidth: 1280,
      maxHeight: 720,
      quality: 80,
      format: "jpeg",
      role: "tile",
      handoffToken: null,
      callbacks: {
        onServerFrame: (frame, bytes) => {
          received.push({ frame, bytes });
        },
        onConnectionStatus: () => undefined,
      },
    });

    if (minor === 6) completeHandshakeAtBrowserScreencastMinor(sockets[0], 6);
    else completeHandshake(sockets[0]);
    expect(parseSent(sockets[0].textSent[1])).toMatchObject({
      method: "browser.screencast",
      schemaVersion: { major: 2, minor },
    });
    const sentBeforeFrames = sockets[0].textSent.length;
    sockets[0].fireText({
      kind: "started",
      hasBinaryPayload: false,
      frameWidth: 1280,
      frameHeight: 720,
      deviceScaleFactor: 2,
    });
    const image = {
      kind: "frame",
      hasBinaryPayload: true,
      sequence: 1,
      metadata: {
        offsetTop: 0,
        pageScaleFactor: 1,
        deviceWidth: 1280,
        deviceHeight: 720,
        scrollOffsetX: 0,
        scrollOffsetY: 0,
        timestamp: 1,
      },
    };
    const sourced = {
      ...image,
      provenance: { replaySeed: false, reuse: null },
    };
    const frame = minor === 6 ? image : sourced;
    // An envelope from the other minor must be dropped with its own bytes.
    sockets[0].fireText(minor === 6 ? sourced : image);
    sockets[0].fireBinary(new Uint8Array([0]));
    sockets[0].fireText(frame);
    sockets[0].fireBinary(new Uint8Array([255, 216, 255]));

    expect(received.map((entry) => entry.frame.kind)).toEqual([
      "started",
      "frame",
    ]);
    expect(received[0].bytes).toBeNull();
    expect(received[1].frame).toEqual(frame);
    expect(received[1].bytes).toEqual(new Uint8Array([255, 216, 255]));
    // The host gates the next frame on an ack; the client must not send one on
    // the consumer's behalf, which would ack a frame that was never painted.
    expect(sockets[0].textSent).toHaveLength(sentBeforeFrames);

    stream.sendClientFrame({
      kind: "ack",
      hasBinaryPayload: false,
      sequence: 1,
    });
    expect(sockets[0].textSent).toHaveLength(sentBeforeFrames + 1);
    stream.close();
  });

  it("delivers the WebRTC video-plane frames and still drops unknown kinds", () => {
    const { factory, sockets } = makeFactory();
    const client = makeClient(factory);
    const received: BrowserScreencastServerFrame[] = [];
    const stream = new BrowserScreencastStreamClient({
      wsStreamClient: client,
      scope: { kind: "epic", epicId: "epic-1" },
      viewerId: "viewer-1",
      sessionId: "browser-session-1",
      tabId: "browser-tab-1",
      maxWidth: 1280,
      maxHeight: 720,
      quality: 80,
      format: "jpeg",
      role: "tile",
      handoffToken: null,
      callbacks: {
        onServerFrame: (frame) => {
          received.push(frame);
        },
        onConnectionStatus: () => undefined,
      },
    });

    completeHandshake(sockets[0]);
    sockets[0].fireText({
      kind: "sdpOffer",
      hasBinaryPayload: false,
      negotiationId: 1,
      sdp: "v=0\r\n",
    });
    sockets[0].fireText({
      kind: "captureMode",
      hasBinaryPayload: false,
      mode: "video",
    });
    // A future frame kind this client build has never heard of - must drop,
    // not crash the connection.
    sockets[0].fireText({
      kind: "aFutureVideoPlaneFrame",
      hasBinaryPayload: false,
    });

    expect(received.map((frame) => frame.kind)).toEqual([
      "sdpOffer",
      "captureMode",
    ]);
    stream.close();
  });
});

describe("BrowserSessionsStreamClient against a @1-only host (epic scope)", () => {
  it("declares the subscribe at @1 with epicId as the ONLY param key", () => {
    const { factory, sockets } = makeFactory();
    const client = makeClient(factory);
    const stream = new BrowserSessionsStreamClient({
      wsStreamClient: client,
      scope: { kind: "epic", epicId: "epic-1" },
      callbacks: {
        onServerFrame: () => undefined,
        onConnectionStatus: () => undefined,
      },
    });

    completeHandshakeWithManifest(sockets[0], V1_ONLY_SERVED);

    const subscribeFrame = parseSent(sockets[0].textSent[1]);
    expect(subscribeFrame.kind).toBe("subscribe");
    expect(subscribeFrame.method).toBe("browser.sessions");
    expect(subscribeFrame.schemaVersion).toMatchObject({ major: 1, minor: 0 });
    // Strictness on the v1.3.0 host is the whole point of this major: a
    // `scope` riding along the params would be silently dropped by its
    // `.strict()` open-request schema, so the key set - not merely
    // `epicId`'s presence - is what proves the projection actually ran.
    const params = subscribeFrame.params as Record<string, unknown>;
    expect(Object.keys(params).sort()).toEqual(["epicId"]);
    expect(params.epicId).toBe("epic-1");

    stream.close();
  });

  it("lifts snapshot/sessionCreated/sessionUpdated to the live scope+boundWindowId shape", () => {
    const { factory, sockets } = makeFactory();
    const client = makeClient(factory);
    const received: BrowserSessionsServerFrame[] = [];
    const stream = new BrowserSessionsStreamClient({
      wsStreamClient: client,
      scope: { kind: "epic", epicId: "epic-1" },
      callbacks: {
        onServerFrame: (frame) => {
          received.push(frame);
        },
        onConnectionStatus: () => undefined,
      },
    });

    completeHandshakeWithManifest(sockets[0], V1_ONLY_SERVED);
    sockets[0].fireText({
      kind: "snapshot",
      hasBinaryPayload: false,
      sessions: [V1_ONLY_SESSION_V10],
    });
    sockets[0].fireText({
      kind: "sessionCreated",
      hasBinaryPayload: false,
      session: V1_ONLY_SESSION_V10,
    });
    sockets[0].fireText({
      kind: "sessionUpdated",
      hasBinaryPayload: false,
      session: V1_ONLY_SESSION_V10,
    });

    expect(received.map((frame) => frame.kind)).toEqual([
      "snapshot",
      "sessionCreated",
      "sessionUpdated",
    ]);
    const snapshot = received[0];
    if (snapshot.kind !== "snapshot") throw new Error("expected snapshot");
    const session = snapshot.sessions[0];
    expect(session).not.toHaveProperty("epicId");
    expect(session.scope).toEqual({ kind: "epic", epicId: "epic-1" });
    expect(session.tabs[0].boundWindowId).toBeNull();

    const created = received[1];
    if (created.kind !== "sessionCreated")
      throw new Error("expected sessionCreated");
    expect(created.session.scope).toEqual({ kind: "epic", epicId: "epic-1" });
    expect(created.session.tabs[0].boundWindowId).toBeNull();

    const updated = received[2];
    if (updated.kind !== "sessionUpdated")
      throw new Error("expected sessionUpdated");
    expect(updated.session.scope).toEqual({ kind: "epic", epicId: "epic-1" });
    expect(updated.session.tabs[0].boundWindowId).toBeNull();

    stream.close();
  });

  it("lifts tabOpened's missing opener to openerTabId: null", () => {
    const { factory, sockets } = makeFactory();
    const client = makeClient(factory);
    const received: BrowserSessionsServerFrame[] = [];
    const stream = new BrowserSessionsStreamClient({
      wsStreamClient: client,
      scope: { kind: "epic", epicId: "epic-1" },
      callbacks: {
        onServerFrame: (frame) => {
          received.push(frame);
        },
        onConnectionStatus: () => undefined,
      },
    });

    completeHandshakeWithManifest(sockets[0], V1_ONLY_SERVED);
    sockets[0].fireText({
      kind: "tabOpened",
      hasBinaryPayload: false,
      sessionId: "browser-session-1",
      tabId: "browser-tab-1",
      source: "page",
    });

    expect(received).toHaveLength(1);
    const frame = received[0];
    if (frame.kind !== "tabOpened") throw new Error("expected tabOpened");
    expect(frame.openerTabId).toBeNull();

    stream.close();
  });

  it("lifts openTabResult's ok:true arm to handoffToken: null, leaves ok:false unchanged", () => {
    const { factory, sockets } = makeFactory();
    const client = makeClient(factory);
    const received: BrowserSessionsServerFrame[] = [];
    const stream = new BrowserSessionsStreamClient({
      wsStreamClient: client,
      scope: { kind: "epic", epicId: "epic-1" },
      callbacks: {
        onServerFrame: (frame) => {
          received.push(frame);
        },
        onConnectionStatus: () => undefined,
      },
    });

    completeHandshakeWithManifest(sockets[0], V1_ONLY_SERVED);
    sockets[0].fireText({
      kind: "openTabResult",
      hasBinaryPayload: false,
      requestId: "open-1",
      result: {
        ok: true,
        sessionId: "browser-session-1",
        tabId: "browser-tab-1",
      },
    });
    sockets[0].fireText({
      kind: "openTabResult",
      hasBinaryPayload: false,
      requestId: "open-2",
      result: { ok: false, reason: "session is closing" },
    });

    expect(received).toHaveLength(2);
    const ok = received[0];
    if (ok.kind !== "openTabResult") throw new Error("expected openTabResult");
    if (!ok.result.ok) throw new Error("expected an ok:true result");
    expect(ok.result.handoffToken).toBeNull();

    const failed = received[1];
    if (failed.kind !== "openTabResult")
      throw new Error("expected openTabResult");
    if (failed.result.ok) throw new Error("expected an ok:false result");
    expect(failed.result.reason).toBe("session is closing");

    stream.close();
  });

  it("passes sessionClosed and actionAck through unchanged, and drops a malformed frame without throwing", () => {
    const { factory, sockets } = makeFactory();
    const client = makeClient(factory);
    const received: BrowserSessionsServerFrame[] = [];
    const stream = new BrowserSessionsStreamClient({
      wsStreamClient: client,
      scope: { kind: "epic", epicId: "epic-1" },
      callbacks: {
        onServerFrame: (frame) => {
          received.push(frame);
        },
        onConnectionStatus: () => undefined,
      },
    });

    completeHandshakeWithManifest(sockets[0], V1_ONLY_SERVED);
    sockets[0].fireText({
      kind: "sessionClosed",
      hasBinaryPayload: false,
      sessionId: "browser-session-1",
      reason: "completed",
    });
    sockets[0].fireText({
      kind: "actionAck",
      hasBinaryPayload: false,
      requestId: "req-1",
      ok: true,
      reason: null,
    });
    expect(() =>
      sockets[0].fireText({
        kind: "snapshot",
        hasBinaryPayload: false,
        // Missing `sessions` - fails the v1 schema.
      }),
    ).not.toThrow();

    expect(received.map((frame) => frame.kind)).toEqual([
      "sessionClosed",
      "actionAck",
    ]);

    stream.close();
  });

  it("answers attachTab/moveTab locally with no window binding on this line, and sends nothing on the wire", () => {
    const { factory, sockets } = makeFactory();
    const client = makeClient(factory);
    const received: BrowserSessionsServerFrame[] = [];
    const stream = new BrowserSessionsStreamClient({
      wsStreamClient: client,
      scope: { kind: "epic", epicId: "epic-1" },
      callbacks: {
        onServerFrame: (frame) => {
          received.push(frame);
        },
        onConnectionStatus: () => undefined,
      },
    });

    completeHandshakeWithManifest(sockets[0], V1_ONLY_SERVED);
    const sentBefore = sockets[0].textSent.length;

    stream.sendClientFrame({
      kind: "attachTab",
      hasBinaryPayload: false,
      requestId: "attach-1",
      tabId: "browser-tab-1",
    });
    stream.sendClientFrame({
      kind: "moveTab",
      hasBinaryPayload: false,
      requestId: "move-1",
      tabId: "browser-tab-1",
    });

    expect(sockets[0].textSent).toHaveLength(sentBefore);
    expect(received).toEqual([
      {
        kind: "actionAck",
        hasBinaryPayload: false,
        requestId: "attach-1",
        ok: false,
        reason: BROWSER_SESSIONS_V1_NO_WINDOW_BINDING_REASON,
      },
      {
        kind: "actionAck",
        hasBinaryPayload: false,
        requestId: "move-1",
        ok: false,
        reason: BROWSER_SESSIONS_V1_NO_WINDOW_BINDING_REASON,
      },
    ]);

    stream.close();
  });

  it("drops desktopWindowId from electronTabLifecycleReady, and passes closeTab through unchanged", () => {
    const { factory, sockets } = makeFactory();
    const client = makeClient(factory);
    const stream = new BrowserSessionsStreamClient({
      wsStreamClient: client,
      scope: { kind: "epic", epicId: "epic-1" },
      callbacks: {
        onServerFrame: () => undefined,
        onConnectionStatus: () => undefined,
      },
    });

    completeHandshakeWithManifest(sockets[0], V1_ONLY_SERVED);
    const sentBefore = sockets[0].textSent.length;

    stream.sendClientFrame({
      kind: "electronTabLifecycleReady",
      hasBinaryPayload: false,
      coLocatedHostId: "host-1",
      desktopWindowId: "window-1",
    });

    expect(sockets[0].textSent).toHaveLength(sentBefore + 1);
    const projected = parseSent(sockets[0].textSent[sentBefore]);
    expect(projected).not.toHaveProperty("desktopWindowId");
    // Round-trips against the frozen wire schema: the frame the v1.3.0 host
    // actually parses, not merely a shape that happens to match by eye.
    expect(() =>
      browserSessionsClientFrameSchemaV10.parse(projected),
    ).not.toThrow();

    stream.sendClientFrame(CLOSE_TAB_FRAME);
    expect(sockets[0].textSent).toHaveLength(sentBefore + 2);
    expect(parseSent(sockets[0].textSent[sentBefore + 1])).toEqual(
      CLOSE_TAB_FRAME,
    );

    stream.close();
  });

  it("sends a primary-jar delta in the @1 shape: keys with no value digest, and none removed in the desktop's first minute", () => {
    const { factory, sockets } = makeFactory();
    const stream = new BrowserSessionsStreamClient({
      wsStreamClient: makeClient(factory),
      scope: { kind: "epic", epicId: "epic-1" },
      callbacks: {
        onServerFrame: () => undefined,
        onConnectionStatus: () => undefined,
      },
    });
    completeHandshakeWithManifest(sockets[0], V1_ONLY_SERVED);
    const sentBefore = sockets[0].textSent.length;

    stream.sendClientFrame(PRIMARY_DELTA_WITH_A_FIRST_MINUTE_REMOVAL);

    const sent = sockets[0].textSent.slice(sentBefore).map(parseSent);
    expect(sent).toHaveLength(1);
    expect(browserSessionsClientFrameSchemaV10.parse(sent[0])).toEqual({
      ...PRIMARY_DELTA_UNNAMED,
      removedKeys: [{ domain: "example.com", name: "later", path: "/" }],
    });
    stream.close();
  });
});

describe("BrowserScreencastStreamClient against a @1-only host (epic scope)", () => {
  it("declares the subscribe with the exact @1 key set - no scope, no handoffToken", () => {
    const { factory, sockets } = makeFactory();
    const client = makeClient(factory);
    const stream = new BrowserScreencastStreamClient({
      wsStreamClient: client,
      scope: { kind: "epic", epicId: "epic-1" },
      viewerId: "viewer-1",
      sessionId: "browser-session-1",
      tabId: "browser-tab-1",
      maxWidth: 1280,
      maxHeight: 720,
      quality: 80,
      format: "jpeg",
      role: "tile",
      // A handed-off token exercises the drop: `@1` mints none, so a viewer
      // presenting one against this host must still open cleanly.
      handoffToken: "token-1",
      callbacks: {
        onServerFrame: () => undefined,
        onConnectionStatus: () => undefined,
      },
    });

    completeHandshakeWithManifest(sockets[0], V1_ONLY_SERVED);

    const subscribeFrame = parseSent(sockets[0].textSent[1]);
    expect(subscribeFrame.schemaVersion).toMatchObject({ major: 1, minor: 0 });
    const params = subscribeFrame.params as Record<string, unknown>;
    expect(Object.keys(params).sort()).toEqual([
      "epicId",
      "format",
      "maxHeight",
      "maxWidth",
      "quality",
      "role",
      "sessionId",
      "tabId",
    ]);
    expect(() =>
      browserScreencastOpenRequestSchemaV10.parse(params),
    ).not.toThrow();

    stream.close();
  });

  it("still delivers unprojected frame/started frames - there is no lift path for screencast", () => {
    const { factory, sockets } = makeFactory();
    const client = makeClient(factory);
    const received: BrowserScreencastServerFrame[] = [];
    const stream = new BrowserScreencastStreamClient({
      wsStreamClient: client,
      scope: { kind: "epic", epicId: "epic-1" },
      viewerId: "viewer-1",
      sessionId: "browser-session-1",
      tabId: "browser-tab-1",
      maxWidth: 1280,
      maxHeight: 720,
      quality: 80,
      format: "jpeg",
      role: "tile",
      handoffToken: null,
      callbacks: {
        onServerFrame: (frame) => {
          received.push(frame);
        },
        onConnectionStatus: () => undefined,
      },
    });

    completeHandshakeWithManifest(sockets[0], V1_ONLY_SERVED);
    sockets[0].fireText({
      kind: "started",
      hasBinaryPayload: false,
      frameWidth: 1280,
      frameHeight: 720,
      deviceScaleFactor: 2,
    });
    sockets[0].fireText({
      kind: "frame",
      hasBinaryPayload: true,
      sequence: 1,
      metadata: {
        offsetTop: 0,
        pageScaleFactor: 1,
        deviceWidth: 1280,
        deviceHeight: 720,
        scrollOffsetX: 0,
        scrollOffsetY: 0,
        timestamp: 1,
      },
    });
    sockets[0].fireBinary(new Uint8Array([1, 2, 3]));

    expect(received.map((frame) => frame.kind)).toEqual(["started", "frame"]);

    stream.close();
  });
});

describe("browser.sessions / browser.screencast with independent scope", () => {
  it("sends the strict scope request to a @1-only host and surfaces its frozen-schema refusal", () => {
    const { factory, sockets } = makeFactory();
    const client = makeClient(factory);
    const statuses: {
      readonly status: StreamConnectionStatus;
      readonly reason: StreamCloseReason | null;
    }[] = [];
    const received: BrowserSessionsServerFrame[] = [];
    const stream = new BrowserSessionsStreamClient({
      wsStreamClient: client,
      scope: { kind: "independent" },
      callbacks: {
        onServerFrame: (frame) => {
          received.push(frame);
        },
        onConnectionStatus: (status, reason) => {
          statuses.push({ status, reason });
        },
      },
    });

    completeHandshakeWithManifest(sockets[0], V1_ONLY_SERVED);

    const subscribeFrame = parseSent(sockets[0].textSent[1]);
    expect(subscribeFrame.kind).toBe("subscribe");
    expect(subscribeFrame.schemaVersion).toMatchObject({ major: 1, minor: 0 });
    expect(subscribeFrame.params).toEqual({ scope: { kind: "independent" } });
    expect(
      browserSessionsOpenRequestSchemaV10.safeParse(subscribeFrame.params)
        .success,
    ).toBe(false);

    // The frozen @1 host rejects this strict scope-shaped request rather than
    // opening an unrelated epic inventory. Feed that server response through
    // the normal transport path and assert the client preserves the refusal.
    sockets[0].fireText({
      kind: "fatalError",
      details: {
        code: "INCOMPATIBLE",
        reason: "browser.sessions @1 does not accept scope-shaped params",
        incompatibleMethods: null,
        upgradeGuidance: {
          clientShouldUpgrade: false,
          hostShouldUpgrade: true,
        },
      },
    });

    const kinds = sockets[0].textSent.map((raw) => parseSent(raw).kind);
    expect(kinds).toEqual(["open", "subscribe"]);

    const last = statuses[statuses.length - 1];
    if (last === undefined) throw new Error("expected closed status");
    expect(last.status).toBe("closed");
    expect(browserSessionsLifecycle(last.status, last.reason)).toBe(
      "unsupported",
    );
    expect(received).toEqual([]);

    stream.close();
  });

  it("sends the strict scope request for screencast and surfaces its frozen-schema refusal", () => {
    const { factory, sockets } = makeFactory();
    const client = makeClient(factory);
    const statuses: {
      readonly status: StreamConnectionStatus;
      readonly reason: StreamCloseReason | null;
    }[] = [];
    const received: BrowserScreencastServerFrame[] = [];
    const stream = new BrowserScreencastStreamClient({
      wsStreamClient: client,
      scope: { kind: "independent" },
      viewerId: "viewer-1",
      sessionId: "browser-session-1",
      tabId: "browser-tab-1",
      maxWidth: 1280,
      maxHeight: 720,
      quality: 80,
      format: "jpeg",
      role: "tile",
      handoffToken: null,
      callbacks: {
        onServerFrame: (frame) => {
          received.push(frame);
        },
        onConnectionStatus: (status, reason) => {
          statuses.push({ status, reason });
        },
      },
    });

    completeHandshakeWithManifest(sockets[0], V1_ONLY_SERVED);

    const subscribeFrame = parseSent(sockets[0].textSent[1]);
    expect(subscribeFrame.kind).toBe("subscribe");
    expect(subscribeFrame.schemaVersion).toMatchObject({ major: 1, minor: 0 });
    expect(subscribeFrame.params).toEqual({
      scope: { kind: "independent" },
      sessionId: "browser-session-1",
      tabId: "browser-tab-1",
      maxWidth: 1280,
      maxHeight: 720,
      quality: 80,
      format: "jpeg",
      role: "tile",
      handoffToken: null,
    });
    expect(
      browserScreencastOpenRequestSchemaV10.safeParse(subscribeFrame.params)
        .success,
    ).toBe(false);

    sockets[0].fireText({
      kind: "fatalError",
      details: {
        code: "INCOMPATIBLE",
        reason: "browser.screencast @1 does not accept scope-shaped params",
        incompatibleMethods: null,
        upgradeGuidance: {
          clientShouldUpgrade: false,
          hostShouldUpgrade: true,
        },
      },
    });

    const kinds = sockets[0].textSent.map((raw) => parseSent(raw).kind);
    expect(kinds).toEqual(["open", "subscribe"]);

    const last = statuses[statuses.length - 1];
    if (last === undefined) throw new Error("expected closed status");
    expect(browserSessionsLifecycle(last.status, last.reason)).toBe(
      "unsupported",
    );
    expect(received).toEqual([]);

    stream.close();
  });

  it("subscribes at the latest browser.sessions minor with scope: independent against a host serving both majors", () => {
    const { factory, sockets } = makeFactory();
    const client = makeClient(factory);
    const stream = new BrowserSessionsStreamClient({
      wsStreamClient: client,
      scope: { kind: "independent" },
      callbacks: {
        onServerFrame: () => undefined,
        onConnectionStatus: () => undefined,
      },
    });

    completeHandshake(sockets[0]);

    const subscribeFrame = parseSent(sockets[0].textSent[1]);
    expect(subscribeFrame.schemaVersion).toMatchObject({ major: 2, minor: 9 });
    expect(subscribeFrame.params).toEqual({ scope: { kind: "independent" } });

    stream.close();
  });

  it.each([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])(
    "handles a hybrid identity challenge on a negotiated v2.%i stream",
    (minor) => {
      const { factory, sockets } = makeFactory();
      const client = makeClient(factory);
      const received: BrowserSessionsServerFrame[] = [];
      const stream = new BrowserSessionsStreamClient({
        wsStreamClient: client,
        scope: { kind: "independent" },
        callbacks: {
          onServerFrame: (frame) => received.push(frame),
          onConnectionStatus: () => undefined,
        },
      });
      completeHandshakeAtBrowserSessionsMinor(sockets[0], minor);
      // The subscribe the client actually sent names this exact minor, so a
      // negative row cannot be satisfied by a mis-negotiated stream.
      expect(parseSent(sockets[0].textSent[1]).schemaVersion).toMatchObject({
        major: 2,
        minor,
      });

      const challenge: BrowserSessionsServerFrame = {
        kind: "desktopIdentityHybridChallenge",
        hasBinaryPayload: false,
        requestId: `hybrid-v${minor}`,
        nonce: "bm9uY2U=",
      };
      sockets[0].fireText(challenge);

      expect(received).toEqual(minor >= 8 ? [challenge] : []);
      stream.close();
    },
  );

  it.each([0, 1, 2, 3, 4, 5, 6, 7])(
    "never writes a hybrid identity attestation to a negotiated v2.%i stream, and still writes other frames",
    (minor) => {
      const { factory, sockets } = makeFactory();
      const client = makeClient(factory);
      const stream = new BrowserSessionsStreamClient({
        wsStreamClient: client,
        scope: { kind: "independent" },
        callbacks: {
          onServerFrame: () => undefined,
          onConnectionStatus: () => undefined,
        },
      });
      completeHandshakeAtBrowserSessionsMinor(sockets[0], minor);
      const sentBefore = sockets[0].textSent.length;

      stream.sendClientFrame(HYBRID_ATTEST_FRAME);
      stream.sendClientFrame(CLOSE_TAB_FRAME);

      const sent = sockets[0].textSent.slice(sentBefore).map(parseSent);
      expect(sent.map((frame) => frame.kind)).toEqual(["closeTab"]);
      stream.close();
    },
  );

  it("writes a hybrid identity attestation to a negotiated v2.8 stream unchanged", () => {
    const { factory, sockets } = makeFactory();
    const client = makeClient(factory);
    const stream = new BrowserSessionsStreamClient({
      wsStreamClient: client,
      scope: { kind: "independent" },
      callbacks: {
        onServerFrame: () => undefined,
        onConnectionStatus: () => undefined,
      },
    });
    completeHandshakeAtBrowserSessionsMinor(sockets[0], 8);
    const sentBefore = sockets[0].textSent.length;

    stream.sendClientFrame(HYBRID_ATTEST_FRAME);

    expect(sockets[0].textSent.slice(sentBefore).map(parseSent)).toEqual([
      HYBRID_ATTEST_FRAME,
    ]);
    stream.close();
  });

  it("sends crashed-tab retry only on 2.9 and immediately acknowledges older lines", () => {
    const retry = {
      kind: "retryCrashedTab",
      hasBinaryPayload: false,
      requestId: "retry-1",
      sessionId: "browser-session-1",
      tabId: "browser-tab-1",
      viewerId: "viewer-1",
    } as const;

    const current = makeFactory();
    const currentStream = new BrowserSessionsStreamClient({
      wsStreamClient: makeClient(current.factory),
      scope: { kind: "independent" },
      callbacks: {
        onServerFrame: () => undefined,
        onConnectionStatus: () => undefined,
      },
    });
    completeHandshakeAtBrowserSessionsMinor(current.sockets[0], 9);
    const currentSentBefore = current.sockets[0].textSent.length;

    currentStream.sendClientFrame(retry);

    expect(
      current.sockets[0].textSent.slice(currentSentBefore).map(parseSent),
    ).toEqual([retry]);
    currentStream.close();

    const older = makeFactory();
    const acknowledgements: BrowserSessionsServerFrame[] = [];
    const olderStream = new BrowserSessionsStreamClient({
      wsStreamClient: makeClient(older.factory),
      scope: { kind: "independent" },
      callbacks: {
        onServerFrame: (frame) => acknowledgements.push(frame),
        onConnectionStatus: () => undefined,
      },
    });
    completeHandshakeAtBrowserSessionsMinor(older.sockets[0], 8);
    const olderSentBefore = older.sockets[0].textSent.length;

    olderStream.sendClientFrame(retry);

    expect(older.sockets[0].textSent.slice(olderSentBefore)).toEqual([]);
    expect(acknowledgements).toEqual([
      {
        kind: "actionAck",
        hasBinaryPayload: false,
        requestId: "retry-1",
        ok: false,
        reason: "Update this computer to retry this tab.",
      },
    ]);
    olderStream.close();

    const legacy = makeFactory();
    const legacyAcknowledgements: BrowserSessionsServerFrame[] = [];
    const legacyStream = new BrowserSessionsStreamClient({
      wsStreamClient: makeClient(legacy.factory),
      scope: { kind: "epic", epicId: "epic-1" },
      callbacks: {
        onServerFrame: (frame) => legacyAcknowledgements.push(frame),
        onConnectionStatus: () => undefined,
      },
    });
    completeHandshakeWithManifest(legacy.sockets[0], V1_ONLY_SERVED);
    const legacySentBefore = legacy.sockets[0].textSent.length;

    legacyStream.sendClientFrame(retry);

    expect(legacy.sockets[0].textSent.slice(legacySentBefore)).toEqual([]);
    expect(legacyAcknowledgements).toEqual([
      {
        kind: "actionAck",
        hasBinaryPayload: false,
        requestId: "retry-1",
        ok: false,
        reason: "Update this computer to retry this tab.",
      },
    ]);
    legacyStream.close();
  });

  it("never writes a hybrid identity attestation to a host serving only @1", () => {
    const { factory, sockets } = makeFactory();
    const client = makeClient(factory);
    const stream = new BrowserSessionsStreamClient({
      wsStreamClient: client,
      scope: { kind: "independent" },
      callbacks: {
        onServerFrame: () => undefined,
        onConnectionStatus: () => undefined,
      },
    });
    completeHandshakeWithManifest(sockets[0], V1_ONLY_SERVED);
    const sentBefore = sockets[0].textSent.length;

    stream.sendClientFrame(HYBRID_ATTEST_FRAME);

    expect(sockets[0].textSent).toHaveLength(sentBefore);
    stream.close();
  });

  it("withholds legacy identity challenges at v2.8 while preserving them at v2.7", () => {
    for (const [minor, expected] of [
      [7, true],
      [8, false],
    ] as const) {
      const { factory, sockets } = makeFactory();
      const client = makeClient(factory);
      const received: BrowserSessionsServerFrame[] = [];
      const stream = new BrowserSessionsStreamClient({
        wsStreamClient: client,
        scope: { kind: "independent" },
        callbacks: {
          onServerFrame: (frame) => received.push(frame),
          onConnectionStatus: () => undefined,
        },
      });
      completeHandshakeAtBrowserSessionsMinor(sockets[0], minor);
      sockets[0].fireText({
        kind: "desktopIdentityChallenge",
        hasBinaryPayload: false,
        requestId: `legacy-v${minor}`,
        nonce: "bm9uY2U=",
      });

      expect(received.map((frame) => frame.kind)).toEqual(
        expected ? ["desktopIdentityChallenge"] : [],
      );
      stream.close();
    }
  });
});

describe("browser.sessions against a host serving @1 and @2 (epic scope)", () => {
  it("negotiates @2 verbatim: params carry scope, and window-bound frames pass through unprojected", () => {
    const { factory, sockets } = makeFactory();
    const client = makeClient(factory);
    const received: BrowserSessionsServerFrame[] = [];
    const stream = new BrowserSessionsStreamClient({
      wsStreamClient: client,
      scope: { kind: "epic", epicId: "epic-1" },
      callbacks: {
        onServerFrame: (frame) => {
          received.push(frame);
        },
        onConnectionStatus: () => undefined,
      },
    });

    completeHandshake(sockets[0]);

    const subscribeFrame = parseSent(sockets[0].textSent[1]);
    expect(subscribeFrame.schemaVersion).toMatchObject({ major: 2, minor: 9 });
    expect(subscribeFrame.params).toEqual({
      scope: { kind: "epic", epicId: "epic-1" },
    });

    const liveSession = {
      openedBy: "user" as const,
      sessionId: "browser-session-1",
      scope: { kind: "epic" as const, epicId: "epic-1" },
      hostId: "host-1",
      profile: "primary" as const,
      lastActivityAt: 1,
      runtime: { kind: "headless" as const, revision: 0 },
      tabs: [
        {
          tabId: "browser-tab-1",
          url: "https://example.com",
          originTier: "external" as const,
          status: "ready" as const,
          title: "Example",
          viewed: false,
          agentDriven: false,
          drivenBy: [],
          boundWindowId: "window-1",
          nativePlacement: null,
        },
      ],
    };
    sockets[0].fireText({
      kind: "snapshot",
      hasBinaryPayload: false,
      sessions: [liveSession],
    });

    expect(received).toHaveLength(1);
    const snapshot = received[0];
    if (snapshot.kind !== "snapshot") throw new Error("expected snapshot");
    expect(snapshot.sessions[0]).toEqual(liveSession);

    const sentBeforeClientFrames = sockets[0].textSent.length;
    stream.sendClientFrame({
      kind: "attachTab",
      hasBinaryPayload: false,
      requestId: "attach-1",
      tabId: "browser-tab-1",
    });
    stream.sendClientFrame({
      kind: "electronTabLifecycleReady",
      hasBinaryPayload: false,
      coLocatedHostId: "host-1",
      desktopWindowId: "window-1",
    });
    expect(sockets[0].textSent).toHaveLength(sentBeforeClientFrames + 2);
    expect(parseSent(sockets[0].textSent[sentBeforeClientFrames])).toEqual({
      kind: "attachTab",
      hasBinaryPayload: false,
      requestId: "attach-1",
      tabId: "browser-tab-1",
    });
    expect(parseSent(sockets[0].textSent[sentBeforeClientFrames + 1])).toEqual({
      kind: "electronTabLifecycleReady",
      hasBinaryPayload: false,
      coLocatedHostId: "host-1",
      desktopWindowId: "window-1",
    });

    stream.close();
  });
});

describe("browser.sessions@2.2 and @2.3 minor gate", () => {
  it("drops 2.3 sends and receives at 2.2 while passing a 2.2 frame unchanged", () => {
    const { factory, sockets } = makeFactory();
    const client = makeClient(factory);
    const received: BrowserSessionsServerFrame[] = [];
    const stream = new BrowserSessionsStreamClient({
      wsStreamClient: client,
      scope: { kind: "independent" },
      callbacks: {
        onServerFrame: (frame) => received.push(frame),
        onConnectionStatus: () => undefined,
      },
    });
    completeHandshakeAtBrowserSessionsMinor(sockets[0], 2);
    expect(stream.supportsNativeCapture()).toBe(false);

    const sentBefore = sockets[0].textSent.length;
    stream.sendClientFrame({
      kind: "nativeCaptureRouteCapability",
      hasBinaryPayload: false,
      nativeCapture: { formats: ["jpeg"], maxFrameBytes: 1 },
    });
    stream.sendClientFrame(CLOSE_TAB_FRAME);
    expect(sockets[0].textSent).toHaveLength(sentBefore + 1);
    expect(parseSent(sockets[0].textSent[sentBefore])).toEqual(CLOSE_TAB_FRAME);

    const v22Frame = {
      kind: "sessionClosed",
      hasBinaryPayload: false,
      sessionId: "browser-session-1",
      reason: "completed",
    };
    sockets[0].fireText(v22Frame);
    sockets[0].fireText({
      kind: "startNativeCapture",
      hasBinaryPayload: false,
      sessionId: "s",
      tabId: "t",
      registrationId: "r",
      captureGeneration: 1,
      captureToken: "capture-token-fixture",
      format: "jpeg",
      quality: 80,
      maxFramesPerSecond: 30,
      maxWidth: 800,
      maxHeight: 600,
    });
    sockets[0].fireText({
      kind: "cdpRequest",
      hasBinaryPayload: false,
      requestId: "r",
      tabId: "t",
      registrationId: "b",
      target: { kind: "root" },
      command: { kind: "cdpReload", ignoreCache: false },
    });
    expect(received).toEqual([v22Frame]);
    stream.close();
  });

  it("delivers and sends 2.3 frames at 2.3, and reports support only after negotiation", () => {
    const { factory, sockets } = makeFactory();
    const client = makeClient(factory);
    const received: BrowserSessionsServerFrame[] = [];
    const stream = new BrowserSessionsStreamClient({
      wsStreamClient: client,
      scope: { kind: "independent" },
      callbacks: {
        onServerFrame: (frame) => received.push(frame),
        onConnectionStatus: () => undefined,
      },
    });
    expect(stream.supportsNativeCapture()).toBe(false);
    completeHandshakeAtBrowserSessionsMinor(sockets[0], 3);
    expect(parseSent(sockets[0].textSent[1]).schemaVersion).toMatchObject({
      major: 2,
      minor: 3,
    });
    expect(stream.supportsNativeCapture()).toBe(true);

    const clientFrame = {
      kind: "nativeCaptureRouteCapability" as const,
      hasBinaryPayload: false as const,
      nativeCapture: { formats: ["jpeg"] as ["jpeg"], maxFrameBytes: 1 },
    };
    const sentBefore = sockets[0].textSent.length;
    stream.sendClientFrame(clientFrame);
    expect(parseSent(sockets[0].textSent[sentBefore])).toEqual(clientFrame);

    const serverFrame = {
      kind: "startNativeCapture",
      hasBinaryPayload: false,
      sessionId: "s",
      tabId: "t",
      registrationId: "r",
      captureGeneration: 1,
      captureToken: "capture-token-fixture",
      format: "jpeg",
      quality: 80,
      maxFramesPerSecond: 30,
      maxWidth: 800,
      maxHeight: 600,
    };
    const cdpRequest = {
      kind: "cdpRequest",
      hasBinaryPayload: false,
      requestId: "r",
      tabId: "t",
      registrationId: "b",
      target: { kind: "root" },
      command: { kind: "cdpReload", ignoreCache: false },
    };
    sockets[0].fireText(serverFrame);
    sockets[0].fireText(cdpRequest);
    expect(received.map((frame) => frame.kind)).toEqual([
      "startNativeCapture",
      "cdpRequest",
    ]);
    stream.close();
  });

  it("drops 2.4 sends/receives and refuses openTabOnWindow locally at 2.3, and speaks 2.4 after negotiating 2.4", () => {
    const { factory, sockets } = makeFactory();
    const client = makeClient(factory);
    const received: BrowserSessionsServerFrame[] = [];
    const stream = new BrowserSessionsStreamClient({
      wsStreamClient: client,
      scope: { kind: "epic", epicId: "epic-1" },
      callbacks: {
        onServerFrame: (frame) => received.push(frame),
        onConnectionStatus: () => undefined,
      },
    });
    expect(stream.supportsRemoteDesktopPlacement()).toBe(false);
    completeHandshakeAtBrowserSessionsMinor(sockets[0], 3);
    expect(stream.supportsNativeCapture()).toBe(true);
    expect(stream.supportsRemoteDesktopPlacement()).toBe(false);

    const sentBefore = sockets[0].textSent.length;
    stream.sendClientFrame({
      kind: "remoteDesktopLifecycleReady",
      hasBinaryPayload: false,
      desktopWindowId: "win-1",
      deviceLabel: "My Mac",
    });
    stream.sendClientFrame({
      kind: "openTabOnWindow",
      hasBinaryPayload: false,
      requestId: "req-23",
      sessionId: null,
      tabId: null,
      url: "http://localhost:5173",
      desktopWindowId: "win-1",
    });
    expect(sockets[0].textSent).toHaveLength(sentBefore);
    expect(received).toEqual([
      {
        kind: "openTabOnWindowResult",
        hasBinaryPayload: false,
        requestId: "req-23",
        result: {
          ok: false,
          placement: "not_accepted",
          reason: "Remote desktop placement requires a newer host.",
        },
      },
    ]);

    sockets[0].fireText({
      kind: "remoteDesktopLifecycleAcceptance",
      hasBinaryPayload: false,
      desktopWindowId: "win-1",
      accepted: true,
      refusalReason: null,
    });
    expect(received).toHaveLength(1);
    stream.close();

    const { factory: factory24, sockets: sockets24 } = makeFactory();
    const client24 = makeClient(factory24);
    const received24: BrowserSessionsServerFrame[] = [];
    const stream24 = new BrowserSessionsStreamClient({
      wsStreamClient: client24,
      scope: { kind: "epic", epicId: "epic-1" },
      callbacks: {
        onServerFrame: (frame) => received24.push(frame),
        onConnectionStatus: () => undefined,
      },
    });
    completeHandshakeAtBrowserSessionsMinor(sockets24[0], 4);
    expect(stream24.supportsRemoteDesktopPlacement()).toBe(true);

    const sent24Before = sockets24[0].textSent.length;
    const readyFrame = {
      kind: "remoteDesktopLifecycleReady" as const,
      hasBinaryPayload: false as const,
      desktopWindowId: "win-1",
      deviceLabel: "My Mac",
    };
    stream24.sendClientFrame(readyFrame);
    expect(parseSent(sockets24[0].textSent[sent24Before])).toEqual(readyFrame);

    const openWindowFrame = {
      kind: "openTabOnWindow" as const,
      hasBinaryPayload: false as const,
      requestId: "req-24",
      sessionId: "sess-1",
      tabId: "tab-1",
      url: "http://localhost:5173",
      desktopWindowId: "win-1",
    };
    const sentOpenBefore = sockets24[0].textSent.length;
    stream24.sendClientFrame(openWindowFrame);
    expect(parseSent(sockets24[0].textSent[sentOpenBefore])).toEqual(
      openWindowFrame,
    );

    const acceptFrame = {
      kind: "remoteDesktopLifecycleAcceptance",
      hasBinaryPayload: false,
      desktopWindowId: "win-1",
      accepted: true,
      refusalReason: null,
    };
    sockets24[0].fireText(acceptFrame);
    expect(received24).toEqual([acceptFrame]);
    stream24.close();
  });

  it.each([3, 4])(
    "refuses reopenTabHere locally and strips/lifts 2.5 tab fields at minor 2.%i",
    (minor) => {
      const { factory, sockets } = makeFactory();
      const client = makeClient(factory);
      const received: BrowserSessionsServerFrame[] = [];
      const stream = new BrowserSessionsStreamClient({
        wsStreamClient: client,
        scope: { kind: "epic", epicId: "epic-1" },
        callbacks: {
          onServerFrame: (frame) => received.push(frame),
          onConnectionStatus: () => undefined,
        },
      });
      expect(stream.supportsReopenTabHere()).toBe(false);
      completeHandshakeAtBrowserSessionsMinor(sockets[0], minor);
      expect(stream.supportsReopenTabHere()).toBe(false);

      const sentBefore = sockets[0].textSent.length;
      stream.sendClientFrame({
        kind: "reopenTabHere",
        hasBinaryPayload: false,
        requestId: "req-below-25",
        sessionId: "sess-1",
        tabId: "tab-1",
        targetWindowId: null,
      });
      expect(sockets[0].textSent).toHaveLength(sentBefore);
      expect(received).toEqual([
        {
          kind: "reopenTabHereResult",
          hasBinaryPayload: false,
          requestId: "req-below-25",
          result: { ok: false, reason: "no_runtime" },
        },
      ]);

      // A 2.5 frame emitted anyway is dropped by the strict legacy schema.
      sockets[0].fireText({
        kind: "reopenTabHereResult",
        hasBinaryPayload: false,
        requestId: "req-unexpected-25",
        result: {
          ok: true,
          sessionId: "sess-1",
          tabId: "tab-1",
          runtimeKind: "headless",
          alreadyReachable: false,
        },
      });
      expect(received).toHaveLength(1);

      // Legacy 2.4 snapshot without 2.5 fields lifts with null defaults.
      sockets[0].fireText({
        kind: "snapshot",
        hasBinaryPayload: false,
        sessions: [
          {
            sessionId: "sess-1",
            scope: { kind: "epic", epicId: "epic-1" },
            hostId: "host-1",
            profile: "primary",
            lastActivityAt: 100,
            runtime: { kind: "electron", revision: 1 },
            tabs: [
              {
                tabId: "tab-1",
                url: "https://example.com/",
                originTier: "external",
                status: "ready",
                title: "Example",
                viewed: false,
                drivenBy: [],
                boundWindowId: "win-1",
              },
            ],
          },
        ],
      });
      expect(received).toHaveLength(2);
      const snap = received[1];
      if (snap.kind !== "snapshot") throw new Error("expected snapshot");
      expect(snap.sessions[0]?.tabs[0]?.nativePlacement).toBeNull();
      expect(snap.sessions[0]?.openedBy).toBe("agent");

      stream.close();
    },
  );

  it("sends reopenTabHere and delivers nativePlacement verbatim at 2.5", () => {
    const { factory, sockets } = makeFactory();
    const client = makeClient(factory);
    const received: BrowserSessionsServerFrame[] = [];
    const stream = new BrowserSessionsStreamClient({
      wsStreamClient: client,
      scope: { kind: "epic", epicId: "epic-1" },
      callbacks: {
        onServerFrame: (frame) => received.push(frame),
        onConnectionStatus: () => undefined,
      },
    });
    completeHandshakeAtBrowserSessionsMinor(sockets[0], 5);
    expect(stream.supportsReopenTabHere()).toBe(true);

    const reopenFrame = {
      kind: "reopenTabHere" as const,
      hasBinaryPayload: false as const,
      requestId: "req-25",
      sessionId: "sess-1",
      tabId: "tab-1",
      targetWindowId: null,
    };
    const sentBefore = sockets[0].textSent.length;
    stream.sendClientFrame(reopenFrame);
    expect(parseSent(sockets[0].textSent[sentBefore])).toEqual(reopenFrame);

    const resultFrame: BrowserSessionsServerFrame = {
      kind: "reopenTabHereResult",
      hasBinaryPayload: false,
      requestId: "req-25",
      result: {
        ok: true,
        sessionId: "sess-1",
        tabId: "tab-1",
        runtimeKind: "headless",
        alreadyReachable: false,
      },
    };
    const updatedFrame: Extract<
      BrowserSessionsServerFrameV28,
      { kind: "sessionUpdated" }
    > = {
      kind: "sessionUpdated",
      hasBinaryPayload: false,
      session: {
        openedBy: "agent",
        sessionId: "sess-1",
        scope: { kind: "epic", epicId: "epic-1" },
        hostId: "host-1",
        profile: "primary",
        lastActivityAt: 200,
        runtime: { kind: "electron", revision: 2 },
        tabs: [
          {
            tabId: "tab-1",
            url: "https://example.com/",
            originTier: "external",
            status: "ready",
            title: "Example",
            viewed: false,
            drivenBy: [],
            boundWindowId: "win-1",
            nativePlacement: {
              locality: "remote",
              deviceLabel: "Work MacBook",
            },
          },
        ],
      },
    };
    sockets[0].fireText(resultFrame);
    sockets[0].fireText(updatedFrame);
    expect(received).toEqual([
      resultFrame,
      {
        ...updatedFrame,
        session: {
          ...updatedFrame.session,
          tabs: updatedFrame.session.tabs.map((tab) => ({
            ...tab,
            agentDriven: false,
          })),
        },
      },
    ]);
    stream.close();
  });
});

describe("browser.sessions@2.5 and @2.6 minor gate", () => {
  it("gates remote-partition write-back frames at @2.6 while preserving @2.5 reopenTabHere and nativePlacement", () => {
    const cookie = {
      name: "sid",
      value: "secret-cookie",
      domain: "example.com",
      path: "/",
      expires: -1,
      httpOnly: true,
      secure: true,
      sameSite: "Lax" as const,
      partitionKey: null,
    };
    const snapshotPayload = {
      cookies: [cookie],
      capturedAt: 1_000,
    };
    const deltaPayload = {
      domain: "example.com",
      cookies: [cookie],
      removedKeys: [
        {
          domain: "example.com",
          name: "old",
          path: "/",
          valueDigest: "digest-of-the-old-value",
        },
      ],
      capturedAt: 2_000,
      removalId: "removal-1",
    };
    const { removalId: _removalId, ...deltaPayloadV26 } = deltaPayload;
    const forgetPayload = {
      forgottenAt: 3_000,
      writerId: "desktop-1",
    };
    const { writerId: _writerId, ...forgetPayloadV26 } = forgetPayload;
    const releasePayload = {
      sessionId: "sess-1",
      tabId: "tab-1",
      registrationId: "reg-1",
    };
    const snapshotFrame: BrowserSessionsClientFrame = {
      kind: "remotePartitionCookiesSnapshot",
      hasBinaryPayload: false,
      ...snapshotPayload,
    };
    const deltaFrame: BrowserSessionsClientFrame = {
      kind: "remotePartitionCookiesDelta",
      hasBinaryPayload: false,
      ...deltaPayload,
    };
    const forgetFrame: BrowserSessionsClientFrame = {
      kind: "forgetRemotePartitionCookies",
      hasBinaryPayload: false,
      ...forgetPayload,
    };
    const releaseFlushedFrame: BrowserSessionsClientFrame = {
      kind: "remotePartitionReleaseFlushed",
      hasBinaryPayload: false,
      ...releasePayload,
    };
    const guestClosedFrame: BrowserSessionsClientFrame = {
      kind: "electronTabGuestClosed",
      hasBinaryPayload: false,
      ...releasePayload,
      reason: "replaced",
    };
    const reopenFrame: BrowserSessionsClientFrame = {
      kind: "reopenTabHere",
      hasBinaryPayload: false,
      requestId: "req-reopen-25-26",
      sessionId: "sess-1",
      tabId: "tab-1",
      targetWindowId: "win-1",
    };
    const reopenResultFrame: BrowserSessionsServerFrame = {
      kind: "reopenTabHereResult",
      hasBinaryPayload: false,
      requestId: "req-reopen-25-26",
      result: {
        ok: true,
        sessionId: "sess-1",
        tabId: "tab-1",
        runtimeKind: "electron",
        alreadyReachable: true,
      },
    };
    const updatedWithNativePlacement: Extract<
      BrowserSessionsServerFrameV28,
      { kind: "sessionUpdated" }
    > = {
      kind: "sessionUpdated",
      hasBinaryPayload: false,
      session: {
        openedBy: "agent",
        sessionId: "sess-1",
        scope: { kind: "epic", epicId: "epic-1" },
        hostId: "host-1",
        profile: "primary",
        lastActivityAt: 200,
        runtime: { kind: "electron", revision: 2 },
        tabs: [
          {
            tabId: "tab-1",
            url: "https://example.com/",
            originTier: "external",
            status: "ready",
            title: "Example",
            viewed: false,
            drivenBy: [],
            boundWindowId: "win-1",
            nativePlacement: {
              locality: "remote",
              deviceLabel: "Work MacBook",
            },
          },
        ],
      },
    };

    // 1. Before handshake settles + on negotiated @2.5
    const { factory: factory25, sockets: sockets25 } = makeFactory();
    const received25: BrowserSessionsServerFrame[] = [];
    const stream25 = new BrowserSessionsStreamClient({
      wsStreamClient: makeClient(factory25),
      scope: { kind: "epic", epicId: "epic-1" },
      callbacks: {
        onServerFrame: (frame) => received25.push(frame),
        onConnectionStatus: () => undefined,
      },
    });

    expect(stream25.supportsReopenTabHere()).toBe(false);
    expect(stream25.supportsRemotePartitionCookieWriteBack()).toBe(false);
    expect(stream25.sendRemotePartitionCookiesSnapshot(snapshotPayload)).toBe(
      false,
    );
    expect(stream25.sendRemotePartitionCookiesDelta(deltaPayload)).toBe(false);
    expect(stream25.sendForgetRemotePartitionCookies(forgetPayload)).toBe(
      false,
    );
    expect(stream25.sendRemotePartitionReleaseFlushed(releasePayload)).toBe(
      false,
    );
    expect(sockets25[0].textSent).toEqual([]);

    completeHandshakeAtBrowserSessionsMinor(sockets25[0], 5);
    expect(parseSent(sockets25[0].textSent[1]).schemaVersion).toMatchObject({
      major: 2,
      minor: 5,
    });
    expect(stream25.supportsReopenTabHere()).toBe(true);
    expect(stream25.supportsRemotePartitionCookieWriteBack()).toBe(false);

    const sentBefore25 = sockets25[0].textSent.length;
    expect(stream25.sendRemotePartitionCookiesSnapshot(snapshotPayload)).toBe(
      false,
    );
    expect(stream25.sendRemotePartitionCookiesDelta(deltaPayload)).toBe(false);
    expect(stream25.sendForgetRemotePartitionCookies(forgetPayload)).toBe(
      false,
    );
    expect(stream25.sendRemotePartitionReleaseFlushed(releasePayload)).toBe(
      false,
    );
    stream25.sendClientFrame(snapshotFrame);
    stream25.sendClientFrame(deltaFrame);
    stream25.sendClientFrame(forgetFrame);
    stream25.sendClientFrame(releaseFlushedFrame);
    stream25.sendClientFrame(guestClosedFrame);
    expect(sockets25[0].textSent).toHaveLength(sentBefore25);

    stream25.sendClientFrame(reopenFrame);
    expect(sockets25[0].textSent).toHaveLength(sentBefore25 + 1);
    expect(parseSent(sockets25[0].textSent[sentBefore25])).toEqual(reopenFrame);

    sockets25[0].fireText(reopenResultFrame);
    sockets25[0].fireText(updatedWithNativePlacement);
    expect(received25).toEqual([
      reopenResultFrame,
      {
        ...updatedWithNativePlacement,
        session: {
          ...updatedWithNativePlacement.session,
          tabs: updatedWithNativePlacement.session.tabs.map((tab) => ({
            ...tab,
            agentDriven: false,
          })),
        },
      },
    ]);
    stream25.close();

    // 2. On negotiated @2.6
    const { factory: factory26, sockets: sockets26 } = makeFactory();
    const received26: BrowserSessionsServerFrame[] = [];
    const stream26 = new BrowserSessionsStreamClient({
      wsStreamClient: makeClient(factory26),
      scope: { kind: "epic", epicId: "epic-1" },
      callbacks: {
        onServerFrame: (frame) => received26.push(frame),
        onConnectionStatus: () => undefined,
      },
    });
    expect(stream26.supportsRemotePartitionCookieWriteBack()).toBe(false);

    completeHandshakeAtBrowserSessionsMinor(sockets26[0], 6);
    expect(parseSent(sockets26[0].textSent[1]).schemaVersion).toMatchObject({
      major: 2,
      minor: 6,
    });
    expect(stream26.supportsReopenTabHere()).toBe(true);
    expect(stream26.supportsRemotePartitionCookieWriteBack()).toBe(true);

    const sentBefore26 = sockets26[0].textSent.length;
    expect(stream26.sendRemotePartitionCookiesSnapshot(snapshotPayload)).toBe(
      true,
    );
    expect(stream26.sendRemotePartitionCookiesDelta(deltaPayload)).toBe(true);
    expect(stream26.sendForgetRemotePartitionCookies(forgetPayload)).toBe(true);
    expect(stream26.sendRemotePartitionReleaseFlushed(releasePayload)).toBe(
      true,
    );
    stream26.sendClientFrame(guestClosedFrame);
    stream26.sendClientFrame(reopenFrame);

    // A 2.6 host's strict arms reject the 2.7 digest, removal id and writer,
    // so the delta and the forget go without them.
    expect(sockets26[0].textSent.slice(sentBefore26).map(parseSent)).toEqual([
      snapshotFrame,
      {
        kind: "remotePartitionCookiesDelta",
        hasBinaryPayload: false,
        ...deltaPayloadV26,
        removedKeys: [{ domain: "example.com", name: "old", path: "/" }],
      },
      {
        kind: "forgetRemotePartitionCookies",
        hasBinaryPayload: false,
        ...forgetPayloadV26,
      },
      releaseFlushedFrame,
      guestClosedFrame,
      reopenFrame,
    ]);

    sockets26[0].fireText(reopenResultFrame);
    sockets26[0].fireText(updatedWithNativePlacement);
    expect(received26).toEqual([
      reopenResultFrame,
      {
        ...updatedWithNativePlacement,
        session: {
          ...updatedWithNativePlacement.session,
          tabs: updatedWithNativePlacement.session.tabs.map((tab) => ({
            ...tab,
            agentDriven: false,
          })),
        },
      },
    ]);

    stream26.close();
    const sentAfterClose = sockets26[0].textSent.length;
    expect(stream26.sendRemotePartitionCookiesSnapshot(snapshotPayload)).toBe(
      false,
    );
    expect(stream26.sendRemotePartitionCookiesDelta(deltaPayload)).toBe(false);
    expect(stream26.sendForgetRemotePartitionCookies(forgetPayload)).toBe(
      false,
    );
    expect(stream26.sendRemotePartitionReleaseFlushed(releasePayload)).toBe(
      false,
    );
    expect(sockets26[0].textSent).toHaveLength(sentAfterClose);

    // 3. On negotiated @2.7: the removal names the copy it ended, and itself;
    // the forget names its desktop.
    const { factory: factory27, sockets: sockets27 } = makeFactory();
    const stream27 = new BrowserSessionsStreamClient({
      wsStreamClient: makeClient(factory27),
      scope: { kind: "epic", epicId: "epic-1" },
      callbacks: {
        onServerFrame: () => undefined,
        onConnectionStatus: () => undefined,
      },
    });
    completeHandshakeAtBrowserSessionsMinor(sockets27[0], 7);
    const sentBefore27 = sockets27[0].textSent.length;
    expect(stream27.sendRemotePartitionCookiesDelta(deltaPayload)).toBe(true);
    expect(stream27.sendForgetRemotePartitionCookies(forgetPayload)).toBe(true);
    expect(sockets27[0].textSent.slice(sentBefore27).map(parseSent)).toEqual([
      deltaFrame,
      forgetFrame,
    ]);
    stream27.close();
  });

  it("withholds a primary-jar removal from the desktop's first minute from a 2.6 home, and sends it to a 2.7 home", () => {
    const sentAtMinor = (minor: number): unknown[] => {
      const { factory, sockets } = makeFactory();
      const stream = new BrowserSessionsStreamClient({
        wsStreamClient: makeClient(factory),
        scope: { kind: "epic", epicId: "epic-1" },
        callbacks: {
          onServerFrame: () => undefined,
          onConnectionStatus: () => undefined,
        },
      });
      completeHandshakeAtBrowserSessionsMinor(sockets[0], minor);
      const sentBefore = sockets[0].textSent.length;
      stream.sendClientFrame(PRIMARY_DELTA_WITH_A_FIRST_MINUTE_REMOVAL);
      const sent = sockets[0].textSent.slice(sentBefore).map(parseSent);
      stream.close();
      return sent;
    };

    expect(sentAtMinor(6)).toEqual([
      {
        ...PRIMARY_DELTA_UNNAMED,
        removedKeys: [{ domain: "example.com", name: "later", path: "/" }],
      },
    ]);
    expect(sentAtMinor(7)).toEqual([PRIMARY_DELTA_WITH_A_FIRST_MINUTE_REMOVAL]);
  });
});

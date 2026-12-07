import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  BrowserSessionsClientFrame,
  BrowserSessionsServerFrame,
  BrowserStorageState,
} from "@traycer/protocol/host/browser/contracts";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import {
  EGRESS_TUNNEL_OPEN_METHOD,
  HOST_TUNNEL_OPEN_METHOD,
  LOOPBACK_SESSION_TUNNEL_OPEN_METHOD,
  LOOPBACK_TUNNEL_OPEN_METHOD,
} from "@traycer/protocol/host/tunnel-stream";
import type { BearerSourceProvider } from "@traycer-clients/shared/auth/bearer-source";
import {
  createHostTokenSource,
  createMemoryHostTokenPersistence,
  type HostTokenMintOutcome,
} from "@traycer-clients/shared/auth/host-token-source";
import {
  poolHostDirectoryEntry,
  type HostDirectoryEntry,
  type HostKind,
} from "@traycer-clients/shared/host-client/host-directory";
import {
  hostListItemToDirectoryEntry,
  type RemoteHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  FakeStreamClient,
  FakeStreamSession,
} from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import type {
  IStreamSession,
  StreamCloseReason,
  StreamFrameEnvelope,
} from "@traycer-clients/shared/host-transport/i-stream-session";
import type { StreamMethodSupport } from "@traycer-clients/shared/host-transport/ws-stream-client";

/**
 * The jar stream carries the desktop's whole cookie jar, so main never builds
 * one for a sandbox or team computer: the Noise session would be held by a
 * machine the user does not own before any refusal could run. Instead those
 * targets take the jar-free transport lane, whose stream client and tunnel
 * session enforce a closed allowlist of methods and frame kinds in both
 * directions.
 */

const logger = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));
vi.mock("../../app/logger", () => ({
  log: logger,
  describeLogError: (error: unknown) => String(error),
}));

interface FakeRemoteSessionDouble {
  readonly start: () => void;
  readonly close: () => void;
  readonly isReady: () => boolean;
  readonly isClosed: () => boolean;
  readonly getMethodSupport: (method: string) => StreamMethodSupport;
  readonly subscribe: (method: string, params: unknown) => IStreamSession;
  readonly subscribeAvailabilityRecovered: (listener: () => void) => () => void;
  readonly subscribeMethodSupport: (listener: () => void) => () => void;
  readonly onClosed: (listener: () => void) => () => void;
  readonly terminalFatal: () => string | null;
}

interface CapturedRemoteTransport {
  readonly options: {
    readonly opensReleasedWay: () => boolean;
    readonly confirmRowBeforeSignIn: (attach: Promise<void>) => Promise<boolean>;
    readonly proactiveWakeEligible: boolean;
  };
  readonly streamClient: FakeStreamClient;
  readonly tunnelSubscribes: Array<{
    readonly method: string;
    readonly params: unknown;
  }>;
}

const remote = vi.hoisted(() => {
  const start = vi.fn<() => void>();
  const close = vi.fn<() => void>();
  const captured: CapturedRemoteTransport[] = [];
  return {
    start,
    close,
    captured,
    createRemoteHostTransport: vi.fn(
      (options: {
        readonly opensReleasedWay: () => boolean;
        readonly confirmRowBeforeSignIn: (
          attach: Promise<void>,
        ) => Promise<boolean>;
        readonly proactiveWakeEligible: boolean;
      }) => {
        const streamClient = new FakeStreamClient(true);
        const tunnelSubscribes: Array<{
          readonly method: string;
          readonly params: unknown;
        }> = [];
        const session: FakeRemoteSessionDouble = {
          start,
          close,
          isReady: () => true,
          isClosed: () => false,
          getMethodSupport: () => "supported",
          subscribe: (method, params) => {
            tunnelSubscribes.push({ method, params });
            const sub = new FakeStreamSession();
            sub.emitStatus("open");
            return sub;
          },
          subscribeAvailabilityRecovered: () => () => undefined,
          subscribeMethodSupport: () => () => undefined,
          onClosed: () => () => undefined,
          terminalFatal: () => null,
        };
        captured.push({ options, streamClient, tunnelSubscribes });
        return { session, streamClient };
      },
    ),
  };
});
vi.mock(
  "@traycer-clients/shared/host-transport/remote/index",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@traycer-clients/shared/host-transport/remote/index")
    >()),
    createRemoteHostTransport: remote.createRemoteHostTransport,
  }),
);

const wsStream = vi.hoisted(() => ({
  constructed: vi.fn<(options: { readonly hostId: string }) => void>(),
  close: vi.fn<(reason: string) => void>(),
}));
vi.mock("@traycer-clients/shared/host-transport/ws-stream-client", () => ({
  WsStreamClient: class {
    constructor(options: { readonly hostId: string }) {
      wsStream.constructed(options);
    }
    close(reason: string): void {
      wsStream.close(reason);
    }
  },
}));

import {
  jarFreeTransportKindOf,
  jarFreeTransportLane,
  openBrowserSessionsConnection,
  openBrowserSessionsTransport,
  openJarFreeBrowserSessionsTransport,
  openRemoteTunnelSession,
  sanitizeJarFreeClientFrame,
  sanitizeJarFreeServerFrame,
} from "../browser-sessions-transport";

const BEARER: BearerSourceProvider = () => ({
  getBearerToken: () => "bearer-token",
  identity: { userId: "user-1" },
});

const HOST_TOKENS = createHostTokenSource({
  persistence: createMemoryHostTokenPersistence(),
  mint: (): Promise<HostTokenMintOutcome> =>
    Promise.resolve({ kind: "no-sign-in" }),
  signIn: null,
  now: () => Date.now(),
});

const DEPS = {
  authnBaseUrl: () => "https://authn.test",
  bearer: BEARER,
  cloudAuthorized: () => true,
  endpoint: () => null,
  liveRow: () => null,
  confirmRow: () => Promise.resolve(true),
  appVersion: "1.5.0",
  hostTokens: HOST_TOKENS,
};

const SEED_STATE: BrowserStorageState = {
  cookies: [
    {
      name: "sid",
      value: "secret-cookie",
      domain: ".example.test",
      path: "/",
      expires: 4102444800,
      httpOnly: true,
      secure: true,
      sameSite: "Lax",
      partitionKey: null,
    },
  ],
  origins: [
    {
      origin: "https://example.test",
      localStorage: [{ name: "token", value: "secret" }],
    },
  ],
};

function remoteEntry(
  kind: "personal" | "sandbox" | "team" | "team-sandbox",
  ownerId: string | null,
): RemoteHostDirectoryEntry {
  const item: HostListItem = {
    hostId: `host-${kind}`,
    displayName: "Remote",
    platform: "linux",
    kind: kind === "sandbox" || kind === "team-sandbox" ? "sandbox" : "personal",
    publicKey: "cHVibGljS2V5",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatePolicy: "auto",
    status: {
      connectivity: "connectable",
      viewerReachability: "ok",
      clientCloud: "ok",
      updateState: "current",
      appVersion: "2.0.0",
      lastSeenAt: null,
    },
    ...(kind === "sandbox"
      ? { sandboxState: "awake", sandboxFrozen: false, profile: "agent" }
      : {}),
    ...(kind === "team"
      ? { owner: { kind: "team", id: "team-a", name: "Alpha" } }
      : {}),
    ...(kind === "team-sandbox"
      ? {
          sandboxState: "awake",
          sandboxFrozen: false,
          profile: "agent",
          owner: { kind: "team", id: "team-a", name: "Alpha" },
        }
      : {}),
    ...(kind === "personal" && ownerId !== null
      ? { owner: { kind: "user", id: ownerId } }
      : {}),
  };
  return hostListItemToDirectoryEntry(item, "wss://relay.test/attach");
}

function entryWithKind(
  kind: Exclude<HostKind, "pool" | "remote">,
): HostDirectoryEntry {
  return {
    hostId: `host-${kind}`,
    label: kind,
    kind,
    websocketUrl: "ws://127.0.0.1:4455/ws",
    version: null,
    transportDialability: "dialable",
  };
}

function poolEntry(): HostDirectoryEntry {
  const pool = poolHostDirectoryEntry("wss://pool.test/v1/session");
  if (pool === null) {
    throw new Error("a non-empty pool URL synthesizes an entry");
  }
  return pool;
}

const KINDS: readonly HostKind[] = ["local", "remote", "mock", "pool"];

type JarTransport = "local-socket" | "personal-remote" | null;

/**
 * Exhaustive over `HostKind`: a kind added later fails to compile here until
 * someone decides whether the cookie jar may ride it.
 */
const EXPECTED: Readonly<Record<HostKind, JarTransport>> = {
  local: "local-socket",
  remote: "personal-remote",
  mock: null,
  pool: null,
};

const ENTRY_OF_KIND: Readonly<Record<HostKind, () => HostDirectoryEntry>> = {
  local: () => entryWithKind("local"),
  remote: () => remoteEntry("personal", null),
  mock: () => entryWithKind("mock"),
  pool: poolEntry,
};

const DISALLOWED_SERVER_FRAMES: ReadonlyArray<BrowserSessionsServerFrame> = [
  { kind: "capturePrimaryProfile", hasBinaryPayload: false, requestId: "req-1", standing: false },
  { kind: "primaryProfileObserved", hasBinaryPayload: false, domain: "example.test", cookies: SEED_STATE.cookies },
  { kind: "storeKeyWrapRequest", hasBinaryPayload: false, requestId: "req-2", rawKey: "cmF3" },
  { kind: "storeKeyUnwrapRequest", hasBinaryPayload: false, requestId: "req-3", wrappedKey: "d3JhcA==" },
  { kind: "desktopIdentityChallenge", hasBinaryPayload: false, requestId: "req-4", nonce: "bm9uY2U=" },
  { kind: "primaryProfileCaptureAck", hasBinaryPayload: false, requestId: "req-5" },
  { kind: "primaryProfileForgetLedgerAck", hasBinaryPayload: false, revision: 1 },
  {
    kind: "cdpRequest",
    hasBinaryPayload: false,
    requestId: "req-6",
    tabId: "tab-1",
    registrationId: "reg-1",
    target: { kind: "root" },
    command: { kind: "cdpGetFrameTree" },
  },
  {
    kind: "startNativeCapture",
    hasBinaryPayload: false,
    sessionId: "sess-1",
    tabId: "tab-1",
    registrationId: "reg-1",
    captureGeneration: 1,
    captureToken: "tok-0123456789abcdef",
    format: "jpeg",
    fps: 10,
    maxWidth: 1280,
    maxHeight: 720,
    quality: 80,
  },
  {
    kind: "stopNativeCapture",
    hasBinaryPayload: false,
    sessionId: "sess-1",
    tabId: "tab-1",
    registrationId: "reg-1",
    captureGeneration: 1,
  },
  {
    kind: "resetNativeInput",
    hasBinaryPayload: false,
    sessionId: "sess-1",
    tabId: "tab-1",
    registrationId: "reg-1",
  },
  {
    kind: "electronDialogOwner",
    hasBinaryPayload: false,
    sessionId: "sess-1",
    tabId: "tab-1",
    registrationId: "reg-1",
    dialogId: "dlg-1",
    owner: "remote",
  },
  {
    kind: "answerElectronDialog",
    hasBinaryPayload: false,
    sessionId: "sess-1",
    tabId: "tab-1",
    registrationId: "reg-1",
    dialogId: "dlg-1",
    accept: true,
    promptText: null,
  },
];

const DISALLOWED_CLIENT_FRAMES: ReadonlyArray<BrowserSessionsClientFrame> = [
  {
    kind: "primaryProfileCaptured",
    hasBinaryPayload: false,
    requestId: "req-1",
    storageState: SEED_STATE,
    status: "captured",
    reason: null,
  },
  {
    kind: "primaryProfileDelta",
    hasBinaryPayload: false,
    domain: "example.test",
    upserts: SEED_STATE.cookies,
    removedKeys: [],
  },
  {
    kind: "desktopIdentityAttest",
    hasBinaryPayload: false,
    requestId: "req-2",
    publicKey: "cHVi",
    keystoreId: "ks-1",
    signature: "c2ln",
    jarEligible: true,
  },
  { kind: "storeKeyWrapped", hasBinaryPayload: false, requestId: "req-3", wrappedKey: "d3JhcA==" },
  { kind: "storeKeyUnwrapped", hasBinaryPayload: false, requestId: "req-4", rawKey: "cmF3" },
  { kind: "clearSite", hasBinaryPayload: false, domain: "example.test" },
  { kind: "forgetLogins", hasBinaryPayload: false },
  {
    kind: "primaryProfileForgetLedger",
    hasBinaryPayload: false,
    forgetAllAt: null,
    domains: [],
    revision: 1,
  },
  {
    kind: "electronTabLifecycleReady",
    hasBinaryPayload: false,
    coLocatedHostId: "host-1",
    desktopWindowId: "win-1",
  },
  {
    kind: "electronTabLifecycleReadyOnDemand",
    hasBinaryPayload: false,
    coLocatedHostId: "host-1",
    desktopWindowId: "win-1",
  },
  { kind: "desktopDevToolsPort", hasBinaryPayload: false, port: 9222 },
  {
    kind: "nativeCaptureRouteCapability",
    hasBinaryPayload: false,
    nativeCapture: { maxFps: 30, formats: ["jpeg"] },
  },
  {
    kind: "nativeCaptureBindingCapability",
    hasBinaryPayload: false,
    sessionId: "sess-1",
    tabId: "tab-1",
    registrationId: "reg-1",
    nativeCapture: { maxFps: 30, formats: ["jpeg"] },
  },
  {
    kind: "nativeCaptureStopped",
    hasBinaryPayload: false,
    sessionId: "sess-1",
    tabId: "tab-1",
    registrationId: "reg-1",
    captureGeneration: 1,
    reason: "client_stopped",
  },
  {
    kind: "electronTabTakeover",
    hasBinaryPayload: false,
    sessionId: "sess-1",
    tabId: "tab-1",
    registrationId: "reg-1",
    trigger: "pointer",
  },
  {
    kind: "electronDialogOpened",
    hasBinaryPayload: false,
    sessionId: "sess-1",
    tabId: "tab-1",
    registrationId: "reg-1",
    dialogId: "dlg-1",
    type: "alert",
    message: "hi",
    defaultPrompt: "",
    url: "https://example.test/",
  },
  {
    kind: "electronDialogClosed",
    hasBinaryPayload: false,
    sessionId: "sess-1",
    tabId: "tab-1",
    registrationId: "reg-1",
    dialogId: "dlg-1",
    accepted: true,
    answeredBy: "desktop",
  },
  {
    kind: "cdpResult",
    hasBinaryPayload: false,
    requestId: "req-5",
    result: { kind: "cdpGetFrameTree", ok: true, frameTree: { id: "f-1", url: "https://example.test", childFrames: [] } },
  },
];

beforeEach(() => {
  wsStream.constructed.mockClear();
  wsStream.close.mockClear();
  remote.createRemoteHostTransport.mockClear();
  remote.start.mockClear();
  remote.close.mockClear();
  remote.captured.length = 0;
  logger.info.mockClear();
  logger.warn.mockClear();
  logger.error.mockClear();
});

describe("openBrowserSessionsTransport", () => {
  it.each(["sandbox", "team", "team-sandbox"] as const)(
    "builds no cookie-jar transport for %s hosts",
    (kind) => {
      const transport = openBrowserSessionsTransport(
        remoteEntry(kind, null),
        "user-1",
        DEPS,
      );

      expect(transport).toBeNull();
      expect(remote.createRemoteHostTransport).not.toHaveBeenCalled();
      expect(remote.start).not.toHaveBeenCalled();
    },
  );

  it("builds a personal remote host's transport on the host-only token, and starts it", () => {
    const transport = openBrowserSessionsTransport(
      remoteEntry("personal", null),
      "user-1",
      DEPS,
    );

    expect(transport).not.toBeNull();
    expect(remote.createRemoteHostTransport).toHaveBeenCalledTimes(1);
    expect(remote.createRemoteHostTransport).toHaveBeenCalledWith(
      expect.objectContaining({
        hostId: "host-personal",
        userId: "user-1",
        hostTokens: HOST_TOKENS,
        proactiveWakeEligible: true,
      }),
    );
    expect(remote.start).toHaveBeenCalledTimes(1);

    transport?.close();
    expect(remote.close).toHaveBeenCalledTimes(1);
  });

  it("reads the target's row afresh for every open, so a row that left the person is sent no sign-in", () => {
    let row: HostDirectoryEntry | null = remoteEntry("personal", "user-1");
    const transport = openBrowserSessionsTransport(
      remoteEntry("personal", "user-1"),
      "user-1",
      { ...DEPS, liveRow: () => row },
    );
    const opensReleasedWay = remote.captured[0]?.options.opensReleasedWay;
    if (opensReleasedWay === undefined) {
      throw new Error("the remote transport was not built");
    }

    expect(opensReleasedWay()).toBe(true);
    row = remoteEntry("personal", "user-2");
    expect(opensReleasedWay()).toBe(false);
    row = remoteEntry("personal", "user-1");
    expect(opensReleasedWay()).toBe(true);
    row = null;
    expect(opensReleasedWay()).toBe(false);

    transport?.close();
  });

  it.each(KINDS)(
    "gives a %s entry its allowlisted jar transport and no other",
    (kind) => {
      const transport = openBrowserSessionsTransport(
        ENTRY_OF_KIND[kind](),
        "user-1",
        DEPS,
      );

      const expected = EXPECTED[kind];
      expect(transport === null).toBe(expected === null);
      expect(wsStream.constructed).toHaveBeenCalledTimes(
        expected === "local-socket" ? 1 : 0,
      );
      expect(remote.createRemoteHostTransport).toHaveBeenCalledTimes(
        expected === "personal-remote" ? 1 : 0,
      );
      transport?.close();
    },
  );
});

describe("jar-free transport lane and stream client", () => {
  it("classifies personal sandbox vs team vs personal/non-remote lanes accurately", () => {
    expect(jarFreeTransportLane(remoteEntry("sandbox", null))).toMatchObject({
      kind: "personal-sandbox",
    });
    expect(jarFreeTransportLane(remoteEntry("team", null))).toMatchObject({
      kind: "team",
    });
    expect(
      jarFreeTransportLane(remoteEntry("team-sandbox", null)),
    ).toMatchObject({
      kind: "team",
    });
    expect(jarFreeTransportLane(remoteEntry("personal", null))).toBeNull();
    expect(jarFreeTransportLane(entryWithKind("local"))).toBeNull();
    expect(jarFreeTransportLane(entryWithKind("mock"))).toBeNull();
    expect(jarFreeTransportLane(poolEntry())).toBeNull();
  });

  it("opens jar-free connections for sandbox and team hosts without sign-in or wake probes", async () => {
    expect(
      openJarFreeBrowserSessionsTransport(
        remoteEntry("personal", null),
        "user-1",
        DEPS,
      ),
    ).toBeNull();
    expect(
      openJarFreeBrowserSessionsTransport(entryWithKind("local"), "user-1", DEPS),
    ).toBeNull();

    const sandboxTransport = openBrowserSessionsConnection(
      remoteEntry("sandbox", null),
      "user-1",
      DEPS,
    );
    const teamTransport = openBrowserSessionsConnection(
      remoteEntry("team", null),
      "user-1",
      DEPS,
    );
    const teamSandboxTransport = openBrowserSessionsConnection(
      remoteEntry("team-sandbox", null),
      "user-1",
      DEPS,
    );
    const personalTransport = openBrowserSessionsConnection(
      remoteEntry("personal", null),
      "user-1",
      DEPS,
    );

    if (
      sandboxTransport === null ||
      teamTransport === null ||
      teamSandboxTransport === null ||
      personalTransport === null
    ) {
      throw new Error("expected transports to open");
    }

    expect(jarFreeTransportKindOf(sandboxTransport)).toBe("personal-sandbox");
    expect(jarFreeTransportKindOf(teamTransport)).toBe("team");
    expect(jarFreeTransportKindOf(teamSandboxTransport)).toBe("team");
    expect(jarFreeTransportKindOf(personalTransport)).toBeNull();

    for (const index of [0, 1, 2]) {
      const cap = remote.captured[index];
      expect(cap?.options.opensReleasedWay()).toBe(false);
      await expect(
        cap?.options.confirmRowBeforeSignIn(Promise.resolve()),
      ).resolves.toBe(false);
      expect(cap?.options.proactiveWakeEligible).toBe(false);
    }
    expect(remote.captured[3]?.options.proactiveWakeEligible).toBe(true);
  });

  it.each(["sandbox", "team", "team-sandbox"] as const)(
    "enforces stream method allowlist and filters every disallowed frame in both directions on %s",
    async (homeKind) => {
      const transport = openJarFreeBrowserSessionsTransport(
        remoteEntry(homeKind, null),
        "user-1",
        DEPS,
      );
      if (transport === null) throw new Error("expected jar-free transport");
      const cap = remote.captured[0];
      if (cap === undefined) throw new Error("expected captured remote");
      const client = transport.wsStreamClient;

      // Disallowed stream methods are refused on every subscribe variant and logged once.
      const disallowedCalls: ReadonlyArray<{
        readonly method: keyof HostStreamRpcRegistry & string;
        readonly subscribeAll: () => IStreamSession;
      }> = [
        {
          method: HOST_TUNNEL_OPEN_METHOD,
          subscribeAll: () => {
            const params = {
              targetHostId: "host-target",
              port: 3000,
              grant: "grant-1",
            };
            client.subscribeAtVersion?.(
              HOST_TUNNEL_OPEN_METHOD,
              { major: 1, minor: 0 },
              params,
            );
            client.subscribeWithParamsProvider(
              HOST_TUNNEL_OPEN_METHOD,
              () => params,
            );
            client.subscribeWithParamsProviderAtVersion?.(
              HOST_TUNNEL_OPEN_METHOD,
              { major: 1, minor: 0 },
              () => params,
            );
            return client.subscribe(HOST_TUNNEL_OPEN_METHOD, params);
          },
        },
        {
          method: LOOPBACK_TUNNEL_OPEN_METHOD,
          subscribeAll: () => {
            const params = {
              host: "127.0.0.1",
              port: 3000,
              grant: "grant-1",
            };
            client.subscribeAtVersion?.(
              LOOPBACK_TUNNEL_OPEN_METHOD,
              { major: 1, minor: 0 },
              params,
            );
            client.subscribeWithParamsProvider(
              LOOPBACK_TUNNEL_OPEN_METHOD,
              () => params,
            );
            client.subscribeWithParamsProviderAtVersion?.(
              LOOPBACK_TUNNEL_OPEN_METHOD,
              { major: 1, minor: 0 },
              () => params,
            );
            return client.subscribe(LOOPBACK_TUNNEL_OPEN_METHOD, params);
          },
        },
        {
          method: "nativeCapture.open",
          subscribeAll: () => {
            const params = {
              sessionId: "sess-1",
              tabId: "tab-1",
              registrationId: "reg-1",
              captureGeneration: 1,
              captureToken: "tok-0123456789abcdef",
            };
            client.subscribeAtVersion?.(
              "nativeCapture.open",
              { major: 1, minor: 0 },
              params,
            );
            client.subscribeWithParamsProvider(
              "nativeCapture.open",
              () => params,
            );
            client.subscribeWithParamsProviderAtVersion?.(
              "nativeCapture.open",
              { major: 1, minor: 0 },
              () => params,
            );
            return client.subscribe("nativeCapture.open", params);
          },
        },
      ];
      for (const { method, subscribeAll } of disallowedCalls) {
        const reasons: StreamCloseReason[] = [];
        const s1 = subscribeAll();
        s1.onStatusChange((_status, reason) => {
          if (reason !== null) reasons.push(reason);
        });
        await Promise.resolve();
        expect(reasons).toHaveLength(1);
        expect(reasons[0]).toMatchObject({
          kind: "fatalError",
          details: { code: "INCOMPATIBLE" },
        });
        expect(client.getMethodSchemaVersion(method)).toBeNull();
        expect(client.getMethodSupport(method)).toBe("unsupported");
      }
      expect(cap.streamClient.subscribes).toHaveLength(0);
      expect(logger.warn).toHaveBeenCalledTimes(disallowedCalls.length);

      // Allowed tunnel stream methods forward cleanly.
      client.subscribe(LOOPBACK_SESSION_TUNNEL_OPEN_METHOD, {
        sessionId: "sess-1",
        host: "127.0.0.1",
        port: 3000,
      });
      client.subscribe(EGRESS_TUNNEL_OPEN_METHOD, {
        host: "example.test",
        port: 443,
      });
      expect(cap.streamClient.subscribes.map((s) => s.method)).toEqual([
        LOOPBACK_SESSION_TUNNEL_OPEN_METHOD,
        EGRESS_TUNNEL_OPEN_METHOD,
      ]);

      logger.warn.mockClear();
      const session = client.subscribe("browser.sessions.subscribe", {
        scope: { kind: "epic", epicId: "epic-1" },
      });
      const innerSession = cap.streamClient.sessions.at(-1);
      if (innerSession === undefined) throw new Error("expected inner session");
      const received: StreamFrameEnvelope[] = [];
      session.onServerFrame((frame) => received.push(frame));

      // Every single disallowed server frame kind is dropped and logged once.
      for (const frame of DISALLOWED_SERVER_FRAMES) {
        expect(sanitizeJarFreeServerFrame(frame)).toBeNull();
        innerSession.emit(frame, null);
        innerSession.emit(frame, null);
      }
      // Binary payload on an otherwise-allowed server frame is also dropped.
      innerSession.emit(
        { kind: "snapshot", hasBinaryPayload: false, sessions: [] },
        new Uint8Array([1, 2, 3]),
      );
      expect(received).toHaveLength(0);
      expect(logger.warn).toHaveBeenCalledTimes(
        DISALLOWED_SERVER_FRAMES.length + 1,
      );

      // createElectronTab carrying seedStorageState reaches the handler with seedStorageState: null.
      innerSession.emit(
        {
          kind: "createElectronTab",
          hasBinaryPayload: false,
          requestId: "create-seed-1",
          sessionId: "sess-1",
          tabId: "tab-1",
          requestedUrl: "https://example.test/",
          reason: "session-bootstrap",
          profile: "primary",
          seedStorageState: SEED_STATE,
        },
        null,
      );
      expect(received).toHaveLength(1);
      expect(received[0]).toMatchObject({
        kind: "createElectronTab",
        requestId: "create-seed-1",
        seedStorageState: null,
      });

      logger.warn.mockClear();
      // Every single disallowed client frame kind is blocked outbound and logged once.
      for (const frame of DISALLOWED_CLIENT_FRAMES) {
        expect(sanitizeJarFreeClientFrame(frame)).toBeNull();
        session.sendClientFrame(frame, null);
        session.sendClientFrame(frame, null);
      }
      // Uncontained remoteDesktopLifecycleReady and binary payloads are also blocked outbound.
      const uncontainedReady: BrowserSessionsClientFrame = {
        kind: "remoteDesktopLifecycleReady",
        hasBinaryPayload: false,
        desktopWindowId: "win-1",
        deviceLabel: "Mac",
        egressContained: false,
      };
      expect(sanitizeJarFreeClientFrame(uncontainedReady)).toBeNull();
      session.sendClientFrame(uncontainedReady, null);
      session.sendClientFrame(
        { kind: "requestSnapshot", hasBinaryPayload: false },
        new Uint8Array([9]),
      );
      expect(innerSession.sentFrames).toHaveLength(0);
      expect(logger.warn).toHaveBeenCalledTimes(
        DISALLOWED_CLIENT_FRAMES.length + 2,
      );

      // Allowed outbound frames (including egressContained: true readiness) reach the wire.
      const containedReady: BrowserSessionsClientFrame = {
        kind: "remoteDesktopLifecycleReady",
        hasBinaryPayload: false,
        desktopWindowId: "win-1",
        deviceLabel: "Mac",
        egressContained: true,
      };
      session.sendClientFrame(containedReady, null);
      session.sendClientFrame(
        { kind: "requestSnapshot", hasBinaryPayload: false },
        null,
      );
      expect(innerSession.sentFrames.map((f) => f.kind)).toEqual([
        "remoteDesktopLifecycleReady",
        "requestSnapshot",
      ]);
    },
  );

  it.each(["sandbox", "team", "team-sandbox"] as const)(
    "restricts openRemoteTunnelSession on %s to the two tunnel streams and logs disallowed verbs once",
    async (homeKind) => {
      const tunnelPort = openRemoteTunnelSession(
        remoteEntry(homeKind, null),
        "user-1",
        DEPS,
      );
      if (tunnelPort === null) throw new Error("expected tunnel port");
      const cap = remote.captured[0];
      if (cap === undefined) throw new Error("expected captured remote");
      expect(cap.options.proactiveWakeEligible).toBe(false);
      expect(cap.options.opensReleasedWay()).toBe(false);

      tunnelPort.subscribe(LOOPBACK_SESSION_TUNNEL_OPEN_METHOD, {
        sessionId: "sess-1",
        host: "127.0.0.1",
        port: 4000,
      });
      tunnelPort.subscribe(EGRESS_TUNNEL_OPEN_METHOD, {
        host: "example.test",
        port: 443,
      });
      expect(cap.tunnelSubscribes.map((s) => s.method)).toEqual([
        LOOPBACK_SESSION_TUNNEL_OPEN_METHOD,
        EGRESS_TUNNEL_OPEN_METHOD,
      ]);

      const unauthorizedMethods = [
        HOST_TUNNEL_OPEN_METHOD,
        LOOPBACK_TUNNEL_OPEN_METHOD,
        "nativeCapture.open",
        "browser.sessions.subscribe",
        "loopbackGrant.open",
      ];
      for (const method of unauthorizedMethods) {
        const closedReasons: StreamCloseReason[] = [];
        const s1 = tunnelPort.subscribe(method, {});
        s1.onStatusChange((_status, reason) => {
          if (reason !== null) closedReasons.push(reason);
        });
        // Repeat to verify single-log deduplication per method.
        tunnelPort.subscribe(method, {});
        await Promise.resolve();
        expect(closedReasons).toHaveLength(1);
        expect(closedReasons[0]).toMatchObject({
          kind: "fatalError",
          details: { code: "INCOMPATIBLE" },
        });
      }
      expect(cap.tunnelSubscribes).toHaveLength(2);
      expect(logger.warn).toHaveBeenCalledTimes(unauthorizedMethods.length);
    },
  );
});

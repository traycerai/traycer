// @vitest-environment node
import { clearHostKeyPinStore } from "@traycer-clients/shared/host-client/host-key-pin";
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import type { IStreamWebSocketFactory } from "@traycer-clients/shared/host-transport/ws-stream-factory";
import type { RemoteNetworksDeps } from "../../browser-view/remote-network/remote-networks";

/**
 * A machine stops and starts again under open browser tabs. Everything between
 * main's IPC and the relay's socket is the production code: the stream owner,
 * main's directory, its transports and the relay session they ride.
 */

const state = vi.hoisted(() => ({
  socketFactory: null as IStreamWebSocketFactory | null,
  remoteNetworksDeps: null as RemoteNetworksDeps | null,
}));

vi.mock("electron", () => ({
  app: {
    getPath: (): string => "/tmp/traycer-desktop-test",
    getVersion: (): string => "1.0.0",
  },
  BrowserWindow: class {},
  session: {
    fromPartition: () => ({
      on: () => undefined,
    }),
  },
  safeStorage: {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => "unknown",
  },
}));

vi.mock("../../app/logger", () => ({
  log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  describeLogError: (err: unknown) => String(err),
  isDebugEnabled: () => false,
  sanitizeLogFields: (fields: unknown) => fields,
}));

vi.mock("../../browser-view/browser-session", () => ({
  browserPrimaryRemovalGeneration: () => 0,
  browserPrimaryUnsentRemovalSites: () => [],
  setBrowserViewOnScreenProbe: vi.fn(),
  discardHeldBrowserViewDownloads: vi.fn(),
  setBrowserPrimaryAccount: vi.fn(() => true),
  onBrowserPrimaryProfileDelta: vi.fn(() => () => undefined),
  onBrowserViewCertificateError: vi.fn(() => () => undefined),
  onBrowserViewPasskeyRequest: vi.fn(() => () => undefined),
  onBrowserViewDownloadChange: vi.fn(() => () => undefined),
  suppressAllBrowserPrimaryProfileDeltas: vi.fn(
    (action: () => Promise<unknown>) => action(),
  ),
}));

vi.mock(
  "@traycer-clients/shared/host-transport/whatwg-stream-ws-factory",
  () => ({
    createWhatwgStreamWebSocketFactory: (): IStreamWebSocketFactory => ({
      create: (url, priority) => {
        if (state.socketFactory === null) throw new Error("no relay to dial");
        return state.socketFactory.create(url, priority);
      },
    }),
  }),
);

// Kept for what the registration hands it: the session the real tabs' page
// traffic rides, which a guest's partition would open.
vi.mock(
  "../../browser-view/remote-network/remote-networks",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../browser-view/remote-network/remote-networks")
      >();
    return {
      ...actual,
      RemoteNetworks: class extends actual.RemoteNetworks {
        constructor(deps: RemoteNetworksDeps) {
          super(deps);
          state.remoteNetworksDeps = deps;
        }
      },
    };
  },
);

import {
  createHostTokenSource,
  createMemoryHostTokenPersistence,
} from "@traycer-clients/shared/auth/host-token-source";
import { isRemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { retireAllRemoteSessions } from "@traycer-clients/shared/host-transport/remote/active-remote-sessions";
import { FakeRelayHost } from "@traycer-clients/shared/host-transport/remote/__tests__/fake-relay-host";
import type {
  BrowserSessionsLifecycle,
  BrowserSessionsStreamEventEnvelope,
} from "@traycer-clients/shared/platform/browser-view";
import {
  SERVES_EVERY_INSTALLED_MAJOR,
  splitConnectionManifest,
} from "@traycer/protocol/framework/capability-manifest";
import { buildStreamManifest } from "@traycer/protocol/framework/stream-compat";
import {
  hostRpcRegistry,
  hostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
import { RELEASED_FLOOR_METHOD_NAMES } from "@traycer/protocol/host/released-floor";
import {
  RunnerHostEvent,
  RunnerHostInvoke,
} from "../../../ipc-contracts/ipc-channels";
import { registerBrowserViewIpc } from "../browser-view-ipc";

type InvokeHandler = (event: unknown, payload: unknown) => unknown;

const HOST_ID = "host-remote";

function hostRow(
  kind: "personal" | "sandbox",
  relay: FakeRelayHost,
): HostListItem {
  return {
    hostId: HOST_ID,
    displayName: "Remote",
    platform: "linux",
    kind,
    publicKey: Buffer.from(relay.hostStaticPublicKey).toString("hex"),
    pqPublicKey: relay.hostPqPublicKeyWire,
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
    owner: { kind: "user", id: "user-1" },
  };
}

/** What the renderer is told of the tabs' stream, in order. */
class Lifecycles {
  private readonly seen: BrowserSessionsLifecycle[] = [];
  private waiter: (() => void) | null = null;

  add(lifecycle: BrowserSessionsLifecycle): void {
    this.seen.push(lifecycle);
    this.waiter?.();
  }

  /** The next one of `wanted`, dropping what came before it. */
  async next(
    wanted: readonly BrowserSessionsLifecycle[],
  ): Promise<BrowserSessionsLifecycle> {
    for (;;) {
      const lifecycle = this.seen.shift();
      if (lifecycle === undefined) {
        await new Promise<void>((resolve) => {
          this.waiter = resolve;
        });
      } else if (wanted.includes(lifecycle)) {
        return lifecycle;
      }
    }
  }
}

function startMain(kind: "personal" | "sandbox") {
  const relay = new FakeRelayHost();
  relay.streamManifest = buildStreamManifest(
    hostStreamRpcRegistry,
    SERVES_EVERY_INSTALLED_MAJOR,
  );
  relay.floorRpcManifest = splitConnectionManifest(
    hostRpcRegistry,
    RELEASED_FLOOR_METHOD_NAMES,
    SERVES_EVERY_INSTALLED_MAJOR,
  ).manifest;
  relay.subscribeAnswer = {
    kind: "snapshot",
    hasBinaryPayload: false,
    sessions: [],
  };
  state.socketFactory = relay.factory;
  const row = hostRow(kind, relay);
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input) => {
      const { pathname } = new URL(String(input));
      if (pathname === "/api/v3/hosts") return Response.json({ hosts: [row] });
      if (pathname === `/api/v3/hosts/${HOST_ID}/attach-grant`) {
        return Response.json({
          grant: "relay-grant",
          role: "client",
          expires_in: 120,
          session_grant: "host-token",
          session_grant_expires_in: 120,
        });
      }
      return new Response(null, { status: 404 });
    }),
  );

  const auth = new EventEmitter();
  const handlers = new Map<string, InvokeHandler>();
  const disposeFns: Array<() => void> = [];
  const tabs = new Lifecycles();
  const snapshot = {
    status: "signed-in",
    token: "sign-in-token",
    profile: { userId: "user-1" },
    verified: true,
  };
  const bridge = {
    handleInvoke: (channel: string, handler: InvokeHandler) => {
      handlers.set(channel, handler);
    },
    disposeFns,
    hostTokens: createHostTokenSource({
      persistence: createMemoryHostTokenPersistence(),
      mint: () => Promise.resolve({ kind: "no-sign-in" }),
      signIn: null,
      now: () => Date.now(),
    }),
    windowRegistry: {
      getRecordById: () => null,
      on: () => undefined,
      off: () => undefined,
    },
    zoomController: {
      getZoomPercent: () => 100,
      getZoomFactor: () => 1,
      onChange: () => () => undefined,
    },
    safeSendToWindow: (
      _windowId: string,
      channel: string,
      envelope: BrowserSessionsStreamEventEnvelope,
    ) => {
      if (
        channel === RunnerHostEvent.browserViewSessionsEvent &&
        envelope.event.kind === "status"
      ) {
        tabs.add(envelope.event.lifecycle);
      }
      return true;
    },
    fanOut: () => undefined,
    resolveSenderWindowId: () => "window-1",
    markRendererUnavailable: () => undefined,
    options: {
      authnBaseUrl: "https://authn.test",
      host: {
        getSnapshot: () => null,
        on: () => undefined,
        off: () => undefined,
      },
    },
    authSession: {
      get: () => snapshot,
      on: (event: string, listener: () => void) => auth.on(event, listener),
      off: (event: string, listener: () => void) => auth.off(event, listener),
    },
  };
  registerBrowserViewIpc(bridge as never);

  return {
    relay,
    disposeFns,
    tabs,
    openTabs: async () => {
      const open = handlers.get(RunnerHostInvoke.browserViewSessionsOpen);
      if (open === undefined) throw new Error("no open handler registered");
      await open(
        {},
        {
          scope: { kind: "epic", epicId: "epic-1" },
          hostId: HOST_ID,
          identityKey: "identity-1",
        },
      );
    },
    openPageTraffic: async () => {
      const networks = state.remoteNetworksDeps;
      if (networks === null) throw new Error("no remote networks registered");
      const entry = await networks.directory.resolve(HOST_ID);
      if (entry === null || !isRemoteHostDirectoryEntry(entry))
        throw new Error("the machine is not in main's directory");
      const session = networks.openSession(entry, "user-1");
      if (session === null) throw new Error("no session for page traffic");
      return session;
    },
  };
}

describe("open browser tabs when their machine stops and starts again", () => {
  const disposers: Array<() => void> = [];

  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });

  afterEach(() => {
    for (const dispose of disposers.splice(0)) dispose();
    retireAllRemoteSessions();
    clearHostKeyPinStore();
    state.socketFactory = null;
    state.remoteNetworksDeps = null;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each(["personal", "sandbox"] as const)(
    "come back by themselves on a %s machine whose page traffic opened after their list",
    async (kind) => {
      const { relay, tabs, ...main } = startMain(kind);
      disposers.push(...main.disposeFns);
      await main.openTabs();
      await tabs.next(["live"]);

      const traffic = await main.openPageTraffic();
      disposers.push(() => traffic.close());

      relay.hostLeaves("suspended");
      await tabs.next(["reconnecting", "closed", "failed"]);
      relay.hostReturns();
      expect(await tabs.next(["live", "closed", "failed"])).toBe("live");
      expect(traffic.isClosed()).toBe(false);
      // One connection before the stop and one after it, for both.
      expect(relay.attachGrants).toHaveLength(2);
      expect(relay.errors).toEqual([]);
    },
  );
});

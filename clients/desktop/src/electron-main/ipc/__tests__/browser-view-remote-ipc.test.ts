// @vitest-environment node
import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BrowserStorageState } from "@traycer/protocol/host/browser/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IpcMainInvokeEvent } from "electron";
import { RunnerHostInvoke } from "../../../ipc-contracts/ipc-channels";
import type {
  BrowserSessionReleaseRequest,
  BrowserViewEnsureTab,
} from "../../browser-view/browser-view-port";
import type { BrowserSessionProfile } from "../../browser-view/browser-session";
import {
  RunnerIpcBridge,
  type IpcHostLifecycle,
  type IpcManagedWindow,
} from "../runner-ipc-bridge";
import { FakeHostController } from "./fake-host-controller";

const state = vi.hoisted(() => ({
  userDataDir: "",
  ensureCalls: [] as string[],
  ensureIsolatedCalls: [] as Array<{
    readonly hostId: string;
    readonly sessionId: string;
  }>,
  ensureAnswer: {
    kind: "ready" as const,
    partition: "persist:traycer-remote-home",
    mode: "direct" as const,
  } as
    | {
        readonly kind: "ready";
        readonly partition: string;
        readonly mode: "direct";
      }
    | { readonly kind: "unsupported" }
    | { readonly kind: "unavailable" },
  ensureIsolatedPartition: "traycer-remote-mem-isolated-0123456789abcdef",
  remoteSessionMarker: new WeakSet<object>(),
  releasedRemotePartitions: [] as string[],
  releasedLocalPartitions: [] as string[],
  observedPrimaryUrls: [] as string[],
  retainedOrigins: [] as string[],
  invokeHandlers: new Map<
    string,
    (event: IpcMainInvokeEvent, payload: unknown) => unknown
  >(),
  capturedOptions: null as {
    readonly resolvePartition: (
      input: BrowserViewEnsureTab,
    ) => string | Promise<string>;
    readonly seedStorageState: (
      input: BrowserViewEnsureTab,
      webContents: { readonly session: object },
    ) => Promise<BrowserStorageState | null>;
    readonly observePrimaryProfileOrigin: (
      url: string,
      webContents: { readonly session: object },
      profile: BrowserSessionProfile,
    ) => void;
    readonly releaseSessionStorage: (
      request: BrowserSessionReleaseRequest,
    ) => void;
  } | null,
}));

vi.mock("electron", () => {
  class BrowserWindow {
    constructor(_options: unknown) {}
  }
  return {
    app: {
      getPath: (): string => state.userDataDir,
      getVersion: (): string => "1.0.0",
      relaunch: (): void => undefined,
      exit: (): void => undefined,
    },
    BrowserWindow,
    dialog: {
      showMessageBox: vi.fn(async () => ({ response: 1 })),
    },
    ipcMain: {
      handle: vi.fn(),
      on: vi.fn(),
      removeHandler: vi.fn(),
      removeListener: vi.fn(),
    },
    session: { fromPartition: () => ({}) },
    safeStorage: {
      isEncryptionAvailable: () => true,
      getSelectedStorageBackend: () => "unknown",
    },
  };
});

vi.mock("electron-log", () => ({
  default: {
    transports: { file: { level: "info" }, console: { level: "info" } },
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

vi.mock("@sentry/electron/main", () => ({
  init: vi.fn(),
  captureMessage: vi.fn(),
  captureException: vi.fn(),
}));

vi.mock("../../app/logger", () => ({
  isDebugEnabled: () => false,
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  describeLogError: (error: unknown) => String(error),
  sanitizeLogFields: (fields: unknown) => fields,
}));

vi.mock("../../app/cert-trust", () => ({
  trustBrowserCertificate: vi.fn(() => Promise.resolve()),
}));

vi.mock("../../browser-view/browser-view-manager", () => ({
  BrowserViewManager: class {
    constructor(options: NonNullable<typeof state.capturedOptions>) {
      state.capturedOptions = options;
    }

    dispose(): void {}
  },
}));

vi.mock("../../browser-view/browser-session", () => {
  const durableSession = { partition: "persist:traycer-browser" };
  return {
    BROWSER_VIEW_PARTITION: "persist:traycer-browser",
    createBrowserViewWebPreferences: vi.fn(() => ({})),
    cancelBrowserViewDownload: vi.fn(),
    setBrowserViewOnScreenProbe: vi.fn(),
    discardHeldBrowserViewDownloads: vi.fn(),
    clearBrowserViewPendingCertificateError: vi.fn(),
    ensureBrowserViewSession: vi.fn(() => durableSession),
    ensureBrowserViewSessionForPartition: vi.fn(() => durableSession),
    forgetBrowserPrimaryProfileAppliedKeys: vi.fn(),
    noteBrowserPrimaryProfileAppliedKeys: vi.fn(),
    onBrowserPrimaryProfileDelta: vi.fn(() => () => undefined),
    onBrowserViewCertificateError: vi.fn(),
    onBrowserViewDownloadChange: vi.fn(),
    partitionForProfile: vi.fn((profile: string, sessionId: string) =>
      profile === "isolated"
        ? `traycer-isolated-${sessionId}`
        : "persist:traycer-browser",
    ),
    readBrowserViewPendingCertificateError: vi.fn(() => null),
    registerBrowserViewWebContents: vi.fn(),
    releaseBrowserViewSession: vi.fn((partition: string) => {
      state.releasedLocalPartitions.push(partition);
      return Promise.resolve();
    }),
    suppressAllBrowserPrimaryProfileDeltas: vi.fn(
      (action: () => Promise<unknown>) => action(),
    ),
  };
});

vi.mock("../../browser-view/storage/browser-saved-logins", () => ({
  isBrowserSavedLoginsEnabled: vi.fn(() => true),
  setBrowserSavedLoginsEnabled: vi.fn(() => Promise.resolve(true)),
  wrapStoreKey: vi.fn(() => "wrapped"),
  unwrapStoreKey: vi.fn(() => "unwrapped"),
}));

vi.mock("../../browser-view/storage/browser-storage-state", () => ({
  BrowserPrimaryProfileSnapshotCoordinator: class {
    observe(url: string): void {
      state.observedPrimaryUrls.push(url);
    }

    retainSeededOrigins(seed: {
      readonly origins: readonly { readonly origin: string }[];
    }): void {
      for (const origin of seed.origins) {
        state.retainedOrigins.push(origin.origin);
      }
    }

    rememberedOrigins(): readonly { readonly origin: string }[] {
      return [];
    }

    forgetOriginsUnder(): void {}

    reset(): void {}
  },
  captureBrowserOriginLocalStorage: vi.fn(() => Promise.resolve(null)),
  captureBrowserPrimaryProfile: vi.fn(() =>
    Promise.resolve({
      status: "captured",
      storageState: { cookies: [], origins: [] },
      reason: null,
    }),
  ),
  clearBrowserSite: vi.fn(() => Promise.resolve()),
  browserJarCookies: vi.fn(() => Promise.resolve([])),
  mergeObservedProfileCookies: vi.fn(
    (cookies: readonly { readonly name: string }[]) =>
      Promise.resolve({ applied: cookies.length, refused: [] }),
  ),
  cookieKeyId: (key: {
    readonly domain: string;
    readonly name: string;
    readonly path: string;
  }) => `${key.domain}\u0000${key.name}\u0000${key.path}`,
}));

vi.mock("../../browser-view/remote-network/remote-networks", () => ({
  RemoteNetworks: class {
    async ensure(hostId: string) {
      state.ensureCalls.push(hostId);
      return state.ensureAnswer;
    }

    async ensureIsolated(hostId: string, sessionId: string) {
      state.ensureIsolatedCalls.push({ hostId, sessionId });
      return {
        kind: "ready" as const,
        partition: state.ensureIsolatedPartition,
        mode: "direct" as const,
      };
    }

    isRemoteSession(session: object): boolean {
      return state.remoteSessionMarker.has(session);
    }

    async releaseIsolatedPartition(partition: string): Promise<void> {
      state.releasedRemotePartitions.push(partition);
    }

    isHostEgressContained(): boolean {
      return false;
    }

    subscribeContainmentChange(): () => void {
      return () => undefined;
    }

    endNetworksExcept(): void {}

    followDirectory(): void {}

    dispose(): void {}
  },
}));

class IdleHost extends EventEmitter implements IpcHostLifecycle {
  readonly pidMetadataFile = "/tmp/idle-host/pid.json";
  readonly identityEnrollmentFile = "/tmp/idle-host/enrollment.json";
  readonly isDisposed = false;
  getSnapshot(): null {
    return null;
  }
  notifyRespawning(): void {}
  async reloadSnapshotFromDisk(): Promise<null> {
    return null;
  }
  noteEndpointAnswered(): void {}
  ensureWatcherInstalled(): void {}
  async getRecentLogTail(): Promise<null> {
    return null;
  }
}

const managedWindow: IpcManagedWindow = {
  isDestroyed: () => false,
  isFocused: () => true,
  isVisible: () => true,
  show: () => undefined,
  focus: () => undefined,
  webContents: { send: () => undefined },
};

function makeEnsureInput(
  overrides: Partial<BrowserViewEnsureTab>,
): BrowserViewEnsureTab {
  return {
    hostId: "remote-host-1",
    sessionId: "sess-1",
    tabId: "tab-1",
    requestedUrl: "https://app.example.test/dashboard",
    profile: "primary",
    remoteRoute: true,
    seedStorageState: null,
    connectionId: "connection-1",
    ...overrides,
  };
}

describe("browser-view-ipc remote partition and primary-jar isolation", () => {
  const disposers: Array<() => void> = [];

  beforeEach(async () => {
    state.userDataDir = await mkdtemp(join(tmpdir(), "bv-remote-ipc-"));
    state.ensureCalls = [];
    state.ensureIsolatedCalls = [];
    state.ensureAnswer = {
      kind: "ready",
      partition: "persist:traycer-remote-home",
      mode: "direct",
    };
    state.releasedRemotePartitions = [];
    state.releasedLocalPartitions = [];
    state.observedPrimaryUrls = [];
    state.retainedOrigins = [];
    state.invokeHandlers.clear();
    state.capturedOptions = null;

    const { registerBrowserViewIpc } = await import("../browser-view-ipc");
    const bridge = new RunnerIpcBridge({
      host: new IdleHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "https://authn.test",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      window: managedWindow,
    });
    const origHandleInvoke = bridge.handleInvoke.bind(bridge);
    bridge.handleInvoke = (channel, handler) => {
      state.invokeHandlers.set(channel, (event, payload) =>
        handler(event, payload),
      );
      origHandleInvoke(channel, handler);
    };
    vi.spyOn(bridge, "resolveSenderWindowId").mockReturnValue("window-1");
    registerBrowserViewIpc(bridge);
    disposers.push(...bridge.disposeFns);
  });

  afterEach(async () => {
    for (const dispose of disposers.splice(0)) dispose();
    await rm(state.userDataDir, { recursive: true, force: true });
  });

  it("routes remote primary creates to ensure(hostId) regardless of sessionId and remote isolated to ensureIsolated", async () => {
    const opts = state.capturedOptions;
    if (opts === null) throw new Error("expected captured options");

    const p1 = await opts.resolvePartition(
      makeEnsureInput({ sessionId: "sess-a", profile: "primary" }),
    );
    const p2 = await opts.resolvePartition(
      makeEnsureInput({ sessionId: "sess-b", profile: "primary" }),
    );
    expect(p1).toBe("persist:traycer-remote-home");
    expect(p2).toBe("persist:traycer-remote-home");
    expect(state.ensureCalls).toEqual(["remote-host-1", "remote-host-1"]);

    const iso = await opts.resolvePartition(
      makeEnsureInput({ sessionId: "sess-iso", profile: "isolated" }),
    );
    expect(iso).toBe(state.ensureIsolatedPartition);
    expect(state.ensureIsolatedCalls).toEqual([
      { hostId: "remote-host-1", sessionId: "sess-iso" },
    ]);

    const local = await opts.resolvePartition(
      makeEnsureInput({
        hostId: "local-1",
        remoteRoute: false,
        profile: "primary",
      }),
    );
    expect(local).toBe("persist:traycer-browser");

    state.ensureAnswer = { kind: "unsupported" };
    await expect(
      opts.resolvePartition(makeEnsureInput({ profile: "primary" })),
    ).rejects.toThrow("tunnels");
  });

  it("never observes remote sessions or retains remote seeded origins into the local primary jar, and drops seeds on isolated profiles", async () => {
    const opts = state.capturedOptions;
    if (opts === null) throw new Error("expected captured options");

    const remoteSession = {};
    state.remoteSessionMarker.add(remoteSession);

    opts.observePrimaryProfileOrigin(
      "https://app.example.test/home",
      { session: remoteSession },
      "primary",
    );
    expect(state.observedPrimaryUrls).toEqual([]);

    const seedPayload: BrowserStorageState = {
      cookies: [
        {
          name: "sid",
          value: "tok",
          domain: ".example.test",
          path: "/",
          expires: -1,
          httpOnly: true,
          secure: false,
          sameSite: "Lax",
          partitionKey: null,
        },
      ],
      origins: [
        {
          origin: "https://app.example.test",
          localStorage: [{ name: "k", value: "v" }],
        },
      ],
    };

    const unseeded = await opts.seedStorageState(
      makeEnsureInput({
        profile: "primary",
        seedStorageState: null,
      }),
      { session: remoteSession },
    );
    expect(unseeded).toBeNull();

    const isolatedSeed = await opts.seedStorageState(
      makeEnsureInput({
        profile: "isolated",
        seedStorageState: seedPayload,
      }),
      { session: remoteSession },
    );
    expect(isolatedSeed).toBeNull();

    const remotePrimarySeed = await opts.seedStorageState(
      makeEnsureInput({
        profile: "primary",
        seedStorageState: seedPayload,
      }),
      { session: remoteSession },
    );
    expect(remotePrimarySeed).toEqual({
      cookies: [],
      origins: seedPayload.origins,
    });
    expect(state.retainedOrigins).toEqual([]);
  });

  it("routes remote isolated partition releases through remoteNetworks.releaseIsolatedPartition", async () => {
    const opts = state.capturedOptions;
    if (opts === null) throw new Error("expected captured options");

    opts.releaseSessionStorage({
      profile: "isolated",
      sessionId: "sess-iso",
      partition: state.ensureIsolatedPartition,
    });
    opts.releaseSessionStorage({
      profile: "isolated",
      sessionId: "sess-local",
      partition: "traycer-isolated-sess-local",
    });

    await vi.waitFor(() => {
      expect(state.releasedRemotePartitions).toEqual([
        state.ensureIsolatedPartition,
      ]);
      expect(state.releasedLocalPartitions).toEqual([
        "traycer-isolated-sess-local",
      ]);
    });
  });

  it("rejects renderer browserViewSessionsSend payloads that declare remoteDesktopLifecycleReady with egressContained", () => {
    const sendHandler = state.invokeHandlers.get(
      RunnerHostInvoke.browserViewSessionsSend,
    );
    if (sendHandler === undefined) {
      throw new Error("expected browserViewSessionsSend handler");
    }
    const fakeTypedEvent = {} as IpcMainInvokeEvent;
    for (const egressContained of [true, false]) {
      expect(() =>
        sendHandler(fakeTypedEvent, {
          key: {
            scope: { kind: "epic", epicId: "epic-1" },
            hostId: "remote-host-1",
            identityKey: "identity-1",
          },
          frame: {
            kind: "remoteDesktopLifecycleReady",
            hasBinaryPayload: false,
            desktopWindowId: "window-1",
            deviceLabel: "Spoofed",
            egressContained,
          },
        }),
      ).toThrow("Only tab requests may be sent from a renderer.");
    }
  });
});

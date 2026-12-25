// @vitest-environment node
import { EventEmitter } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  hostListItemToDirectoryEntry,
  type RemoteHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  BrowserWindow,
  type Cookie,
  type CookiesGetFilter,
  type CookiesSetDetails,
  type ProxyConfig,
} from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  FakeStreamClient,
  LOCAL_HOST_ENTRY,
  type FakeStreamSession,
} from "../../browser-sessions/__tests__/browser-sessions-stream-fixture";
import { FakeTunnelSessionPort } from "../../browser-view/remote-network/__tests__/tunnel-test-helpers";
import {
  makeCookie,
  makeSessionCookie,
  matchesDomainFilter,
  type CookieChangeListener,
} from "../../browser-view/storage/__tests__/cookie-jar-fixture";
import { FakeHostController } from "./fake-host-controller";
import {
  RunnerHostEvent,
  RunnerHostInvoke,
} from "../../../ipc-contracts/ipc-channels";
import type { WindowSummary } from "../../../ipc-contracts/window-types";
import { DesktopAuthSession } from "../../auth/desktop-auth-session";
import type {
  IpcHostLifecycle,
  IpcManagedWindow,
  IpcWindowRecord,
  IpcWindowRegistry,
} from "../runner-ipc-bridge";

class FakeElectronCookieJar {
  private readonly jar: Cookie[] = [];
  private readonly listeners = new Set<CookieChangeListener>();
  readonly proxyConfigs: ProxyConfig[] = [];
  failNextCookiesGet: Error | null = null;

  setPermissionRequestHandler(): void {}
  setPermissionCheckHandler(): void {}
  setDevicePermissionHandler(): void {}
  setUSBProtectedClassesHandler(): void {}
  setBluetoothPairingHandler(): void {}
  registerPreloadScript(): string {
    return "preload";
  }
  setCertificateVerifyProc(): void {}
  setDisplayMediaRequestHandler(): void {}
  readonly webRequest = {
    onBeforeRequest: (): void => undefined,
    onBeforeSendHeaders: (): void => undefined,
  };
  on(): void {}

  async setProxy(config: ProxyConfig): Promise<void> {
    this.proxyConfigs.push(config);
  }
  async clearCache(): Promise<void> {}
  async clearStorageData(): Promise<void> {
    const removed = this.jar.splice(0);
    for (const cookie of removed) {
      this.emit(cookie, "explicit", true);
    }
  }

  reset(): void {
    this.jar.length = 0;
    this.proxyConfigs.length = 0;
  }

  setLocal(cookie: Cookie): void {
    this.upsert(cookie);
    this.emit(cookie, "explicit", false);
  }

  readonly cookies = {
    get: async (filter: CookiesGetFilter): Promise<Cookie[]> => {
      if (this.failNextCookiesGet !== null) {
        const error = this.failNextCookiesGet;
        this.failNextCookiesGet = null;
        throw error;
      }
      if (filter.domain === undefined) return [...this.jar];
      const domain = filter.domain;
      return this.jar.filter((cookie) =>
        matchesDomainFilter(cookie.domain ?? "", domain),
      );
    },
    set: async (details: CookiesSetDetails): Promise<void> => {
      const url = new URL(details.url);
      const name = details.name ?? "";
      const domain = details.domain ?? url.hostname;
      const path = details.path ?? url.pathname;
      const cookie: Cookie = {
        name,
        value: details.value ?? "",
        domain,
        hostOnly: !domain.startsWith("."),
        path,
        secure: details.secure === true,
        httpOnly: details.httpOnly === true,
        session: details.expirationDate === undefined,
        sameSite: "lax",
        ...(details.expirationDate !== undefined
          ? { expirationDate: details.expirationDate }
          : {}),
      };
      this.upsert(cookie);
      this.emit(cookie, "explicit", false);
    },
    remove: async (url: string, name: string): Promise<void> => {
      const parsed = new URL(url);
      const path = parsed.pathname === "" ? "/" : parsed.pathname;
      const index = this.jar.findIndex((cookie) => {
        const cookieDomain = (cookie.domain ?? "").replace(/^\./, "");
        return (
          cookie.name === name &&
          cookieDomain === parsed.hostname &&
          cookie.path === path
        );
      });
      if (index === -1) return;
      const [removed] = this.jar.splice(index, 1);
      if (removed !== undefined) this.emit(removed, "explicit", true);
    },
    flushStore: async (): Promise<void> => {},
    on: (_event: "changed", listener: CookieChangeListener): void => {
      this.listeners.add(listener);
    },
    off: (_event: "changed", listener: CookieChangeListener): void => {
      this.listeners.delete(listener);
    },
  };

  private upsert(cookie: Cookie): void {
    const index = this.indexOf(cookie);
    if (index === -1) this.jar.push(cookie);
    else this.jar[index] = cookie;
  }

  private indexOf(cookie: Cookie): number {
    return this.jar.findIndex(
      (existing) =>
        existing.name === cookie.name &&
        existing.domain === cookie.domain &&
        existing.path === cookie.path,
    );
  }

  private emit(cookie: Cookie, cause: string, removed: boolean): void {
    for (const listener of [...this.listeners]) {
      listener({}, cookie, cause, removed);
    }
  }
}

type InvokeHandler = (
  event: unknown,
  ...args: unknown[]
) => unknown | Promise<unknown>;

interface ElectronFlushState {
  userDataDir: string;
  readonly sessions: Map<string, FakeElectronCookieJar>;
  readonly ipcHandlers: Map<string, InvokeHandler>;
  readonly powerMonitor: EventEmitter & {
    getSystemIdleState: () => string;
  };
  confirmResponse: number;
  readonly directoryEntries: Map<string, HostDirectoryEntry>;
  readonly streamClients: Map<string, FakeStreamClient>;
  readonly tunnelPorts: Map<string, FakeTunnelSessionPort>;
  snapshotHostId: string | null;
  readonly webContentsCreatedListeners: Set<
    (event: unknown, contents: unknown) => void
  >;
  nextGuestId: number;
}

const electronState: ElectronFlushState = await vi.hoisted(async () => {
  const { EventEmitter: EE } = await import("node:events");
  const powerMonitor = Object.assign(new EE(), {
    getSystemIdleState: () => "active",
  });
  return {
    userDataDir: "",
    sessions: new Map<string, FakeElectronCookieJar>(),
    ipcHandlers: new Map<string, InvokeHandler>(),
    powerMonitor,
    confirmResponse: 1,
    directoryEntries: new Map<string, HostDirectoryEntry>(),
    streamClients: new Map<string, FakeStreamClient>(),
    tunnelPorts: new Map<string, FakeTunnelSessionPort>(),
    snapshotHostId: "host-1",
    webContentsCreatedListeners: new Set<
      (event: unknown, contents: unknown) => void
    >(),
    nextGuestId: 1_000,
  };
});

function getSession(partition: string): FakeElectronCookieJar {
  const existing = electronState.sessions.get(partition);
  if (existing !== undefined) return existing;
  const created = new FakeElectronCookieJar();
  electronState.sessions.set(partition, created);
  return created;
}

vi.mock("@sentry/electron/main", () => ({
  init: vi.fn(),
  captureMessage: vi.fn(),
  captureException: vi.fn(),
}));

vi.mock("electron-log", () => ({
  default: {
    transports: { file: { level: "info" }, console: { level: "info" } },
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

vi.mock("electron", async () => {
  const { EventEmitter: EE } = await import("node:events");
  const { z: zod } = await import("zod");
  const { RunnerHostEvent: HostEvent } =
    await import("../../../ipc-contracts/ipc-channels");
  const guestMountRequestSchema = zod.object({
    registrationId: zod.string(),
    partition: zod.string(),
  });
  class FakeGuestWebContents extends EE {
    private destroyed = false;
    private currentUrl = "about:blank";
    readonly focusedFrame = null;
    readonly navigationHistory = undefined;
    readonly debugger = {
      attach: (): void => undefined,
      detach: (): void => undefined,
      isAttached: (): boolean => false,
      sendCommand: async (): Promise<Record<string, never>> => ({}),
      on: (): void => undefined,
      off: (): void => undefined,
    };
    constructor(
      readonly id: number,
      readonly hostWebContents: EventEmitter & { readonly id: number },
      readonly session: FakeElectronCookieJar,
    ) {
      super();
    }
    getType(): string {
      return "webview";
    }
    isDestroyed(): boolean {
      return this.destroyed;
    }
    close(): void {
      if (this.destroyed) return;
      this.destroyed = true;
      this.emit("destroyed");
    }
    setIgnoreMenuShortcuts(): void {}
    async loadURL(url: string): Promise<void> {
      this.currentUrl = url;
    }
    async executeJavaScript(): Promise<unknown> {
      return undefined;
    }
    async executeJavaScriptInIsolatedWorld(): Promise<unknown> {
      return undefined;
    }
    async capturePage(): Promise<{
      readonly toPNG: () => Buffer;
      readonly getSize: () => {
        readonly width: number;
        readonly height: number;
      };
    }> {
      return {
        toPNG: () => Buffer.alloc(0),
        getSize: () => ({ width: 1, height: 1 }),
      };
    }
    getURL(): string {
      return this.currentUrl;
    }
    getTitle(): string {
      return "Remote";
    }
    reload(): void {}
    reloadIgnoringCache(): void {}
    stop(): void {}
    findInPage(): number {
      return 0;
    }
    stopFindInPage(): void {}
    getZoomFactor(): number {
      return 1;
    }
    setZoomFactor(): void {}
    setVisualZoomLevelLimits(): Promise<void> {
      return Promise.resolve();
    }
    setBackgroundThrottling(): void {}
    setDevToolsWebContents(): void {}
    openDevTools(): void {}
    setWindowOpenHandler(): void {}
    setWebRTCIPHandlingPolicy(): void {}
  }
  class FakeWindowWebContents extends EE {
    readonly id = 101;
    focus(): void {}
    sendInputEvent(): void {}
    send(channel: string, payload: unknown): void {
      if (channel !== HostEvent.browserViewGuestMountRequested) return;
      const parsed = guestMountRequestSchema.safeParse(payload);
      if (!parsed.success) return;
      const mount = parsed.data;
      queueMicrotask(() => {
        const attachEvent = { preventDefault: vi.fn() };
        const webPreferences = {
          nodeIntegration: false,
          sandbox: true,
          contextIsolation: true,
          transparent: false,
        };
        this.emit("will-attach-webview", attachEvent, webPreferences, {
          src: `about:blank#${mount.registrationId}`,
          partition: mount.partition,
        });
        if (attachEvent.preventDefault.mock.calls.length > 0) return;
        const guest = new FakeGuestWebContents(
          electronState.nextGuestId++,
          this,
          getSession(mount.partition),
        );
        for (const listener of electronState.webContentsCreatedListeners) {
          listener({}, guest);
        }
        this.emit("did-attach-webview", {}, guest);
      });
    }
  }
  class BrowserWindow {
    static fromWebContents = vi.fn(() => null);
    readonly webContents = new FakeWindowWebContents();
    isDestroyed(): boolean {
      return false;
    }
    isFocused(): boolean {
      return true;
    }
    isVisible(): boolean {
      return true;
    }
    show(): void {}
    focus(): void {}
    getBounds() {
      return { x: 0, y: 0, width: 800, height: 600 };
    }
  }
  return {
    app: {
      getVersion: (): string => "1.0.0",
      getPath: (): string => electronState.userDataDir,
      on: (
        event: string,
        listener: (event: unknown, contents: unknown) => void,
      ): void => {
        if (event === "web-contents-created") {
          electronState.webContentsCreatedListeners.add(listener);
        }
      },
      off: (
        event: string,
        listener: (event: unknown, contents: unknown) => void,
      ): void => {
        if (event === "web-contents-created") {
          electronState.webContentsCreatedListeners.delete(listener);
        }
      },
      relaunch: vi.fn(),
      exit: vi.fn(),
      commandLine: {
        hasSwitch: () => false,
        getSwitchValue: () => "",
      },
    },
    BrowserWindow,
    screen: {
      getDisplayMatching: () => ({ scaleFactor: 1 }),
    },
    Notification: {
      isSupported: (): boolean => false,
    },
    powerMonitor: electronState.powerMonitor,
    powerSaveBlocker: {
      start: vi.fn(() => 1),
      stop: vi.fn(),
      isStarted: vi.fn(() => true),
    },
    dialog: {
      showMessageBox: vi.fn(async () => ({
        response: electronState.confirmResponse,
      })),
      showOpenDialog: vi.fn(async () => ({ canceled: true, filePaths: [] })),
      showSaveDialog: vi.fn(async () => ({ canceled: true })),
    },
    shell: {
      openExternal: vi.fn(async () => undefined),
      openPath: vi.fn(async () => ""),
    },
    safeStorage: {
      isEncryptionAvailable: (): boolean => true,
      getSelectedStorageBackend: (): string => "unknown",
      encryptString: (text: string): Buffer => Buffer.from(text, "utf8"),
      decryptString: (buf: Buffer): string => buf.toString("utf8"),
    },
    session: {
      fromPartition: (partition: string) => getSession(partition),
    },
    ipcMain: {
      handle: (channel: string, handler: InvokeHandler): void => {
        electronState.ipcHandlers.set(channel, handler);
      },
      removeHandler: (channel: string): void => {
        electronState.ipcHandlers.delete(channel);
      },
      on: vi.fn(),
      removeListener: vi.fn(),
    },
  };
});

vi.mock("../../browser-sessions/browser-sessions-transport", () => ({
  browserSessionsOwnerKey: (entry: HostDirectoryEntry | null): string | null =>
    entry === null ? null : JSON.stringify([entry.kind, entry.hostId]),
  // No row changes route in this suite, so one key per host is enough.
  browserSessionsTransportKey: (entry: HostDirectoryEntry): string =>
    entry.hostId,
  createBrowserSessionsHostDirectory: () => ({
    peek: (hostId: string) =>
      electronState.directoryEntries.get(hostId) ?? null,
    subscribe: () => (): void => undefined,
    invalidate: (): void => undefined,
    reset: (): void => undefined,
    resolve: async (hostId: string) =>
      electronState.directoryEntries.get(hostId) ?? null,
    endpoint: (hostId: string) => {
      const entry = electronState.directoryEntries.get(hostId);
      if (entry === undefined) return null;
      return { hostId: entry.hostId, websocketUrl: entry.websocketUrl };
    },
    confirmRows: async () => true,
  }),
  openBrowserSessionsTransport: (target: HostDirectoryEntry) => {
    const client = new FakeStreamClient(false);
    electronState.streamClients.set(target.hostId, client);
    return {
      wsStreamClient: client,
      close: () => undefined,
    };
  },
  openRemoteTunnelSession: (target: RemoteHostDirectoryEntry) => {
    const port = new FakeTunnelSessionPort(true, "supported");
    // Without it the app draws no tab of a sandbox.
    if (target.sandbox !== null) port.egress = "supported";
    electronState.tunnelPorts.set(target.hostId, port);
    return port;
  },
}));

import { log } from "../../app/logger";
import { installPowerMonitorListeners } from "../../app/lifecycle";
import {
  clearAllAttachmentGrants,
  installWebviewAttachGuards,
} from "../../browser-view/webview-guest-birth";
import {
  browserForgetLedgerFilePath,
  initBrowserForgetLedger,
} from "../../browser-view/storage/browser-forget-ledger";
import {
  browserSavedLoginsFilePath,
  initBrowserSavedLogins,
} from "../../browser-view/storage/browser-saved-logins";
import {
  browserRemotePartitionsFilePath,
  initRemotePartitionStore,
  remotePartitionFor,
  removeRemotePartitions,
} from "../../browser-view/remote-network/remote-partition-store";
import { RemoteNetworks } from "../../browser-view/remote-network/remote-networks";
import { FINAL_PRIMARY_PROFILE_FLUSH_TIMEOUT_MS } from "../../browser-sessions/browser-sessions-owner";
import { EpicWindowOwnership } from "../../windows/epic-window-ownership";
import { PerWindowState } from "../../windows/per-window-state";
import { installHostWakeRecovery } from "../../startup/host-wake-recovery";
import { RunnerIpcBridge } from "../register-runner-ipc";

function makeRemoteEntry(options: {
  readonly hostId: string;
  readonly kind: "personal" | "sandbox";
  readonly ownerId: string;
}): RemoteHostDirectoryEntry {
  const item: HostListItem = {
    hostId: options.hostId,
    displayName: options.hostId,
    platform: "linux",
    kind: options.kind,
    publicKey: `pub-${options.hostId}`,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatePolicy: "auto",
    status: {
      connectivity: "connectable",
      viewerReachability: "ok",
      clientCloud: "ok",
      updateState: "current",
      appVersion: "2.5.0",
      lastSeenAt: null,
    },
    ...(options.kind === "sandbox"
      ? {
          sandboxState: "awake",
          sandboxFrozen: false,
          profile: "agent",
          owner: { kind: "user", id: options.ownerId },
        }
      : { owner: { kind: "user", id: options.ownerId } }),
  };
  return hostListItemToDirectoryEntry(
    item,
    `wss://relay.test/${options.hostId}`,
  );
}

class FakeHost extends EventEmitter implements IpcHostLifecycle {
  readonly pidMetadataFile = "/tmp/fake-host/pid.json";
  readonly identityEnrollmentFile = "/tmp/fake-host/enrollment.json";
  readonly isDisposed = false;
  getSnapshot() {
    if (electronState.snapshotHostId === null) return null;
    return {
      hostId: electronState.snapshotHostId,
      pid: 1234,
      websocketUrl: "ws://127.0.0.1:1234",
      version: "2.5.0",
      startedAt: "2026-01-01T00:00:00.000Z",
      availability: "available" as const,
      lastProbedAt: Date.now(),
      systemHostName: "fake-host",
      displayName: "Fake Host",
    };
  }
  notifyRespawning(): void {}
  async reloadSnapshotFromDisk() {
    return this.getSnapshot();
  }
  noteEndpointAnswered(): void {}
  ensureWatcherInstalled(): void {}
  onLifecycleRecordsChanged(): () => void {
    return () => undefined;
  }
  async getRecentLogTail(): Promise<null> {
    return null;
  }
}

class FakeWindowRegistry implements IpcWindowRegistry {
  private readonly recordsById = new Map<string, IpcWindowRecord>();
  add(windowId: string, webContentsId: number, window: IpcManagedWindow): void {
    this.recordsById.set(windowId, {
      windowId,
      webContentsId,
      window,
      initialRoute: null,
    });
  }
  remove(): void {}
  create(): Promise<string> {
    return Promise.reject(new Error("unused"));
  }
  closeById(): Promise<void> {
    return Promise.resolve();
  }
  forceCloseById(): Promise<void> {
    return Promise.resolve();
  }
  focusMru(): boolean {
    return true;
  }
  focusById(): boolean {
    return true;
  }
  list(): readonly WindowSummary[] {
    return [];
  }
  records(): readonly IpcWindowRecord[] {
    return [...this.recordsById.values()];
  }
  getRecordById(windowId: string): IpcWindowRecord | null {
    return this.recordsById.get(windowId) ?? null;
  }
  getRecordByWebContentsId(webContentsId: number): IpcWindowRecord | null {
    return (
      [...this.recordsById.values()].find(
        (r) => r.webContentsId === webContentsId,
      ) ?? null
    );
  }
  getMruRecord(): IpcWindowRecord | null {
    return this.records()[0] ?? null;
  }
  mostRecentlyFocusedId(): string | null {
    return "window-1";
  }
  on(): void {}
  off(): void {}
}

describe("RunnerIpcBridge eager remote-partition flush (quit, sleep/lock, forget-all, clear-site) (RT-5B)", () => {
  const bridges: RunnerIpcBridge[] = [];

  beforeEach(async () => {
    vi.clearAllMocks();
    electronState.userDataDir = await mkdtemp(
      join(tmpdir(), "runner-ipc-remote-flush-"),
    );
    for (const sess of electronState.sessions.values()) sess.reset();
    electronState.ipcHandlers.clear();
    electronState.powerMonitor.removeAllListeners();
    electronState.confirmResponse = 1;
    electronState.directoryEntries.clear();
    electronState.streamClients.clear();
    electronState.tunnelPorts.clear();
    electronState.snapshotHostId = "host-1";

    clearAllAttachmentGrants();
    await initBrowserSavedLogins(browserSavedLoginsFilePath());
    await initBrowserForgetLedger(browserForgetLedgerFilePath());
    await initRemotePartitionStore(browserRemotePartitionsFilePath());
  });

  afterEach(async () => {
    for (const bridge of bridges.splice(0)) bridge.dispose();
    clearAllAttachmentGrants();
    electronState.powerMonitor.removeAllListeners();
    await removeRemotePartitions(() => true);
    await rm(electronState.userDataDir, { recursive: true, force: true });
  });

  async function setupBridgeAndOpenHosts(): Promise<{
    readonly bridge: RunnerIpcBridge;
    readonly localSession: FakeStreamSession;
    readonly remoteSession: FakeStreamSession;
    readonly sandboxSession: FakeStreamSession;
    readonly invoke: (channel: string, payload: unknown) => Promise<unknown>;
  }> {
    electronState.directoryEntries.set(
      LOCAL_HOST_ENTRY.hostId,
      LOCAL_HOST_ENTRY,
    );
    electronState.directoryEntries.set(
      "remote-a",
      makeRemoteEntry({
        hostId: "remote-a",
        kind: "personal",
        ownerId: "user-1",
      }),
    );
    electronState.directoryEntries.set(
      "sandbox-1",
      makeRemoteEntry({
        hostId: "sandbox-1",
        kind: "sandbox",
        ownerId: "user-1",
      }),
    );

    const registry = new FakeWindowRegistry();
    const win = new BrowserWindow();
    installWebviewAttachGuards(win.webContents, "window-1");
    registry.add("window-1", 101, win);

    const authSession = new DesktopAuthSession();
    const authGen = authSession.beginSet();
    authSession.setVerified(
      {
        status: "signed-in",
        credentialVersion: 1,
        token: "verified-bearer-token",
        profile: {
          userId: "user-1",
          userName: "User",
          email: "user@example.test",
        },
      },
      authGen,
    );
    const bridge = new RunnerIpcBridge({
      host: new FakeHost(),
      hostController: new FakeHostController(),
      authnBaseUrl: "https://authn.test",
      authRedirectUri: null,
      tray: null,
      zoomController: undefined,
      authTokenStore: undefined,
      windowRegistry: registry,
      ownership: new EpicWindowOwnership(null),
      perWindowState: new PerWindowState(null),
      authSession,
      quitState: undefined,
    });
    bridge.install();
    bridges.push(bridge);

    const invoke = async (
      channel: string,
      payload: unknown,
    ): Promise<unknown> => {
      const handler = electronState.ipcHandlers.get(channel);
      if (handler === undefined) throw new Error(`missing handler ${channel}`);
      return await handler(
        { sender: { id: 101 }, senderFrame: { parent: null } },
        payload,
      );
    };

    const openHost = async (hostId: string): Promise<FakeStreamSession> => {
      const openRes = await invoke(RunnerHostInvoke.browserViewSessionsOpen, {
        scope: { kind: "epic", epicId: "epic-1" },
        hostId,
        identityKey: "id-1",
      });
      if (openRes !== undefined) {
        throw new Error(
          "browserViewSessionsOpen failed: " + JSON.stringify(openRes),
        );
      }
      await vi.waitFor(() =>
        expect(electronState.streamClients.get(hostId)).toBeDefined(),
      );
      const client = electronState.streamClients.get(hostId);
      if (client === undefined) throw new Error(`missing client ${hostId}`);
      const session = client.sessions[0];
      if (session === undefined) throw new Error(`missing session ${hostId}`);
      session.negotiatedSchemaVersion = { major: 2, minor: 6 };
      session.emitStatus("open");
      return session;
    };

    const localSession = await openHost("host-1");
    const remoteSession = await openHost("remote-a");
    const sandboxSession = await openHost("sandbox-1");

    await vi.waitFor(() => {
      expect(
        remoteSession.framesOfKind("remoteDesktopLifecycleReady"),
      ).toHaveLength(1);
      expect(
        sandboxSession.framesOfKind("remoteDesktopLifecycleReady"),
      ).toHaveLength(1);
    });

    // Accept remote desktop placement and create one tab on remote-a and sandbox-1 so
    // RemoteNetworks.ensure() opens and observes their persisted partitions.
    remoteSession.emit(
      {
        kind: "remoteDesktopLifecycleAcceptance",
        hasBinaryPayload: false,
        desktopWindowId: "window-1",
        accepted: true,
        refusalReason: null,
      },
      null,
    );
    sandboxSession.emit(
      {
        kind: "remoteDesktopLifecycleAcceptance",
        hasBinaryPayload: false,
        desktopWindowId: "window-1",
        accepted: true,
        refusalReason: null,
      },
      null,
    );
    remoteSession.emit(
      {
        kind: "createElectronTab",
        hasBinaryPayload: false,
        requestId: "req-remote-a",
        sessionId: "sess-a",
        tabId: "tab-a",
        requestedUrl: "https://remote-a.test/",
        reason: "session-bootstrap",
        profile: "primary",
        seedStorageState: null,
      },
      null,
    );
    sandboxSession.emit(
      {
        kind: "createElectronTab",
        hasBinaryPayload: false,
        requestId: "req-sandbox-1",
        sessionId: "sess-sb",
        tabId: "tab-sb",
        requestedUrl: "https://sandbox.test/",
        reason: "session-bootstrap",
        profile: "primary",
        seedStorageState: null,
      },
      null,
    );

    const remotePartition = remotePartitionFor("user-1", "remote-a");
    const sandboxPartition = remotePartitionFor("user-1", "sandbox-1");
    await vi.waitFor(() => {
      expect(electronState.sessions.has(remotePartition)).toBe(true);
      expect(electronState.sessions.has(sandboxPartition)).toBe(true);
      expect(getSession(remotePartition).proxyConfigs.length).toBeGreaterThan(
        0,
      );
      expect(getSession(sandboxPartition).proxyConfigs.length).toBeGreaterThan(
        0,
      );
      expect(remoteSession.framesOfKind("electronTabProvisioned")).toHaveLength(
        1,
      );
      expect(
        sandboxSession.framesOfKind("electronTabProvisioned"),
      ).toHaveLength(1);
    });

    const provisionedSchema = z.object({
      kind: z.literal("electronTabProvisioned"),
      requestId: z.string(),
      sessionId: z.string(),
      tabId: z.string(),
      registrationId: z.string(),
    });
    const remoteProvisioned = provisionedSchema.parse(
      remoteSession.framesOfKind("electronTabProvisioned")[0],
    );
    const sandboxProvisioned = provisionedSchema.parse(
      sandboxSession.framesOfKind("electronTabProvisioned")[0],
    );
    remoteSession.emit(
      {
        kind: "electronTabAccepted",
        hasBinaryPayload: false,
        requestId: remoteProvisioned.requestId,
        sessionId: remoteProvisioned.sessionId,
        tabId: remoteProvisioned.tabId,
        registrationId: remoteProvisioned.registrationId,
      },
      null,
    );
    sandboxSession.emit(
      {
        kind: "electronTabAccepted",
        hasBinaryPayload: false,
        requestId: sandboxProvisioned.requestId,
        sessionId: sandboxProvisioned.sessionId,
        tabId: sandboxProvisioned.tabId,
        registrationId: sandboxProvisioned.registrationId,
      },
      null,
    );

    localSession.emit(
      { kind: "snapshot", hasBinaryPayload: false, sessions: [] },
      null,
    );
    await vi.waitFor(() =>
      expect(
        localSession.framesOfKind("electronTabLifecycleReady"),
      ).toHaveLength(1),
    );

    return { bridge, localSession, remoteSession, sandboxSession, invoke };
  }

  it("flushes sign-ins inside the coalescing window on captureFinalBrowserState (quit), captureFinalBrowserStateForWindow, and powerMonitor suspend/lock-screen", async () => {
    const { bridge, remoteSession } = await setupBridgeAndOpenHosts();
    const remotePartition = remotePartitionFor("user-1", "remote-a");
    const remoteJar = getSession(remotePartition);

    // Install the real power-monitor wake/leave hook wired to bridge.flushBrowserStateForSleep().
    installHostWakeRecovery(
      new FakeHost(),
      installPowerMonitorListeners,
      () => undefined,
      () => {
        bridge.fanOut(RunnerHostEvent.systemSuspended, undefined);
        void bridge.flushBrowserStateForSleep();
      },
    );

    // 1. Quit flush (captureFinalBrowserState)
    remoteJar.setLocal(
      makeSessionCookie({ name: "quit_sid", domain: "quit.test" }),
    );
    expect(remoteSession.framesOfKind("remotePartitionCookiesDelta")).toEqual(
      [],
    );
    await bridge.captureFinalBrowserState();
    expect(
      remoteSession.framesOfKind("remotePartitionCookiesDelta"),
    ).toHaveLength(1);
    expect(
      remoteSession.framesOfKind("remotePartitionCookiesDelta")[0],
    ).toMatchObject({ domain: "quit.test" });

    // 2. Window close flush (captureFinalBrowserStateForWindow)
    remoteJar.setLocal(
      makeSessionCookie({ name: "win_sid", domain: "window-close.test" }),
    );
    await bridge.captureFinalBrowserStateForWindow("window-1");
    expect(
      remoteSession.framesOfKind("remotePartitionCookiesDelta"),
    ).toHaveLength(2);
    expect(
      remoteSession.framesOfKind("remotePartitionCookiesDelta")[1],
    ).toMatchObject({ domain: "window-close.test" });

    // 3. powerMonitor suspend & lock-screen flush
    remoteJar.setLocal(
      makeSessionCookie({ name: "suspend_sid", domain: "suspend.test" }),
    );
    electronState.powerMonitor.emit("suspend");
    await vi.waitFor(() =>
      expect(
        remoteSession.framesOfKind("remotePartitionCookiesDelta"),
      ).toHaveLength(3),
    );
    expect(
      remoteSession.framesOfKind("remotePartitionCookiesDelta")[2],
    ).toMatchObject({ domain: "suspend.test" });

    remoteJar.setLocal(
      makeSessionCookie({ name: "lock_sid", domain: "lock.test" }),
    );
    electronState.powerMonitor.emit("lock-screen");
    await vi.waitFor(() =>
      expect(
        remoteSession.framesOfKind("remotePartitionCookiesDelta"),
      ).toHaveLength(4),
    );
    expect(
      remoteSession.framesOfKind("remotePartitionCookiesDelta")[3],
    ).toMatchObject({ domain: "lock.test" });
  });

  it("handles browserViewClearSavedLoginSite while a primary tab is open, and browserViewForgetLogins (suppresses removals, sends forgetRemotePartitionCookies per home, tells an accepted personal sandbox forgetLogins too)", async () => {
    const { localSession, remoteSession, sandboxSession, invoke } =
      await setupBridgeAndOpenHosts();
    const remotePartition = remotePartitionFor("user-1", "remote-a");
    const sandboxPartition = remotePartitionFor("user-1", "sandbox-1");
    const remoteJar = getSession(remotePartition);
    const sandboxJar = getSession(sandboxPartition);

    remoteJar.setLocal(
      makeSessionCookie({ name: "clear_me", domain: "clear-site.test" }),
    );
    await invoke(RunnerHostInvoke.browserViewClearSavedLoginSite, {
      domain: "clear-site.test",
    });
    await vi.waitFor(() =>
      expect(
        remoteSession.framesOfKind("remotePartitionCookiesDelta"),
      ).toHaveLength(1),
    );
    expect(
      remoteSession.framesOfKind("remotePartitionCookiesDelta")[0],
    ).toMatchObject({
      domain: "clear-site.test",
      cookies: [],
      removedKeys: [{ domain: "clear-site.test", name: "clear_me", path: "/" }],
    });

    // Now sign in inside the coalescing window on remote-a and sandbox-1, then run Forget All.
    remoteJar.setLocal(makeCookie({ name: "r_sid", domain: "example.test" }));
    sandboxJar.setLocal(
      makeSessionCookie({ name: "sb_sid", domain: "example.test" }),
    );

    const forgot = await invoke(
      RunnerHostInvoke.browserViewForgetLogins,
      undefined,
    );
    expect(forgot).toBe(true);

    // No per-key removal (or pre-forget flush) deltas emitted for the emptied remote partitions.
    expect(
      remoteSession.framesOfKind("remotePartitionCookiesDelta"),
    ).toHaveLength(1);
    expect(sandboxSession.framesOfKind("remotePartitionCookiesDelta")).toEqual(
      [],
    );

    // Both remote-a and sandbox-1 received forgetRemotePartitionCookies.
    expect(
      remoteSession.framesOfKind("forgetRemotePartitionCookies"),
    ).toHaveLength(1);
    expect(
      sandboxSession.framesOfKind("forgetRemotePartitionCookies"),
    ).toHaveLength(1);

    // forgetLogins goes to each jar-authorized connection, and a personal
    // sandbox that has accepted this desktop is one.
    expect(localSession.framesOfKind("forgetLogins")).toHaveLength(1);
    expect(remoteSession.framesOfKind("forgetLogins")).toHaveLength(1);
    expect(sandboxSession.framesOfKind("forgetLogins")).toHaveLength(1);
  });
  it("tells a personal sandbox a Remove all, hears its ack, and tells it nothing more at its next attach", async () => {
    const { sandboxSession, invoke } = await setupBridgeAndOpenHosts();
    const digestOf = (frame: unknown) =>
      z
        .object({ forgetAllAt: z.number().nullable(), revision: z.number() })
        .parse(frame);

    expect(
      await invoke(RunnerHostInvoke.browserViewForgetLogins, undefined),
    ).toBe(true);
    const told = digestOf(
      sandboxSession.framesOfKind("primaryProfileForgetLedger").at(-1),
    );
    expect(told.forgetAllAt).not.toBeNull();

    sandboxSession.emit(
      {
        kind: "primaryProfileForgetLedgerAck",
        hasBinaryPayload: false,
        revision: told.revision,
      },
      null,
    );
    const sent = sandboxSession.framesOfKind(
      "primaryProfileForgetLedger",
    ).length;
    sandboxSession.emitStatus("reconnecting");
    sandboxSession.emitStatus("open");
    // The list waits for the sandbox's answer on this connection.
    expect(
      sandboxSession.framesOfKind("primaryProfileForgetLedger"),
    ).toHaveLength(sent);
    sandboxSession.emit(
      { kind: "snapshot", hasBinaryPayload: false, sessions: [] },
      null,
    );
    sandboxSession.emit(
      {
        kind: "remoteDesktopLifecycleAcceptance",
        hasBinaryPayload: false,
        desktopWindowId: "window-1",
        accepted: true,
        refusalReason: null,
      },
      null,
    );

    const atAttach = sandboxSession.framesOfKind("primaryProfileForgetLedger");
    expect(atAttach).toHaveLength(sent + 1);
    expect(atAttach.at(-1)).toMatchObject({
      forgetAllAt: null,
      domains: [],
      revision: told.revision,
    });
  });

  it("flushes local last-tab close before retiring primary ownership, and queues clearRemoteSiteForUser offline once no primary tab remains", async () => {
    const { remoteSession, invoke } = await setupBridgeAndOpenHosts();
    const remotePartition = remotePartitionFor("user-1", "remote-a");
    const remoteJar = getSession(remotePartition);

    // Sign in inside the 2s coalescing window; no delta sent yet.
    remoteJar.setLocal(
      makeSessionCookie({ name: "close_flush_sid", domain: "closeflush.test" }),
    );
    expect(remoteSession.framesOfKind("remotePartitionCookiesDelta")).toEqual(
      [],
    );

    // Local close via browserViewCloseRealTabsOfTask runs destroyEntry -> onPartitionLastTabClosed
    // strictly BEFORE notifyNativeTabClosed retires primary ownership, so the flushed delta reaches remoteSession.
    await invoke(RunnerHostInvoke.browserViewCloseRealTabsOfTask, {
      epicId: "epic-1",
    });
    await vi.waitFor(() =>
      expect(
        remoteSession.framesOfKind("remotePartitionCookiesDelta"),
      ).toHaveLength(1),
    );
    expect(
      remoteSession.framesOfKind("remotePartitionCookiesDelta")[0],
    ).toMatchObject({
      domain: "closeflush.test",
    });

    // Now zero primary tabs remain on remote-a even though the stream is still open.
    // Clearing a site records offline pendingRemovals in browser-remote-partitions.json instead of emitting on the stream.
    remoteJar.setLocal(
      makeSessionCookie({
        name: "offline_clear_sid",
        domain: "offline-clear.test",
      }),
    );
    await invoke(RunnerHostInvoke.browserViewClearSavedLoginSite, {
      domain: "offline-clear.test",
    });
    expect(
      remoteSession.framesOfKind("remotePartitionCookiesDelta"),
    ).toHaveLength(1);

    const persistedSchema = z.object({
      entries: z.array(
        z.object({
          hostId: z.string(),
          pendingRemovals: z.array(
            z.object({
              domain: z.string(),
              key: z.object({
                domain: z.string(),
                name: z.string(),
                path: z.string(),
              }),
            }),
          ),
        }),
      ),
    });
    await vi.waitFor(
      async () => {
        const persisted = persistedSchema.parse(
          JSON.parse(await readFile(browserRemotePartitionsFilePath(), "utf8")),
        );
        const remoteEntry = persisted.entries.find(
          (entry) => entry.hostId === "remote-a",
        );
        expect(remoteEntry?.pendingRemovals).toEqual([
          expect.objectContaining({
            domain: "offline-clear.test",
            key: {
              domain: "offline-clear.test",
              name: "offline_clear_sid",
              path: "/",
            },
          }),
        ]);
      },
      { timeout: 4_000 },
    );
  });

  it("lets a window close and a quit go on once a stalled remote partition flush passes the final-flush deadline", async () => {
    const { bridge } = await setupBridgeAndOpenHosts();
    const stalled = vi
      .spyOn(RemoteNetworks.prototype, "flushAllPartitions")
      .mockImplementation(() => new Promise<void>(() => undefined));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      let quitDone = false;
      let closeDone = false;
      void bridge.captureFinalBrowserState().then(() => {
        quitDone = true;
      });
      void bridge.captureFinalBrowserStateForWindow("window-1").then(() => {
        closeDone = true;
      });

      await vi.advanceTimersByTimeAsync(FINAL_PRIMARY_PROFILE_FLUSH_TIMEOUT_MS);

      expect(stalled).toHaveBeenCalledTimes(2);
      expect(quitDone).toBe(true);
      expect(closeDone).toBe(true);
    } finally {
      vi.useRealTimers();
      stalled.mockRestore();
    }
  });

  it("logs a warning with describeLogError when flushing remote partitions on suspend fails (Nit #4)", async () => {
    const { bridge } = await setupBridgeAndOpenHosts();
    installHostWakeRecovery(
      new FakeHost(),
      installPowerMonitorListeners,
      () => undefined,
      () => {
        void bridge.flushBrowserStateForSleep();
      },
    );
    const warnSpy = vi.spyOn(log, "warn");
    const flushSpy = vi
      .spyOn(RemoteNetworks.prototype, "flushAllPartitions")
      .mockRejectedValueOnce(new Error("sleep flush failed"));

    try {
      electronState.powerMonitor.emit("suspend");
      await vi.waitFor(() => expect(flushSpy).toHaveBeenCalledTimes(1));
      await vi.waitFor(() =>
        expect(warnSpy).toHaveBeenCalledWith(
          "[desktop] flushing remote partition cookies for sleep failed",
          {
            error: expect.objectContaining({
              name: "Error",
              message: "sleep flush failed",
            }),
          },
        ),
      );
    } finally {
      flushSpy.mockRestore();
      warnSpy.mockRestore();
    }
  });
});

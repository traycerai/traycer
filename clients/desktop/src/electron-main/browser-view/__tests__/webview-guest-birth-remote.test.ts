// @vitest-environment node
import { EventEmitter } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import { hostListItemToDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { ProxyConfig, WebContents, WebPreferences } from "electron";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import { FakeTunnelSessionPort } from "../remote-network/__tests__/tunnel-test-helpers";

type HeadersReceivedListener = (
  details: {
    readonly responseHeaders: Record<string, string | string[]> | undefined;
  },
  callback: (response: {
    readonly responseHeaders: Record<string, string | string[]> | undefined;
  }) => void,
) => void;

interface FakeSession {
  readonly partition: string;
  readonly proxyConfigs: ProxyConfig[];
  readonly headersReceivedListeners: HeadersReceivedListener[];
  setProxy(config: ProxyConfig): Promise<void>;
  clearStorageData(...args: readonly unknown[]): Promise<void>;
  clearCache(): Promise<void>;
  closeAllConnections(): Promise<void>;
  webRequest: { onHeadersReceived(listener: HeadersReceivedListener): void };
}

const state = vi.hoisted(() => ({
  userDataDir: "",
  sessions: new Map<string, FakeSession>(),
  setProxyDeferred: null as PromiseWithResolvers<void> | null,
  gateDisposers: [] as Array<Mock<() => void>>,
  registered: [] as number[],
  createdListeners: [] as Array<(event: unknown, contents: unknown) => void>,
}));

function getOrCreateSession(partition: string): FakeSession {
  const existing = state.sessions.get(partition);
  if (existing !== undefined) return existing;
  const created: FakeSession = {
    partition,
    proxyConfigs: [],
    headersReceivedListeners: [],
    setProxy: async (config) => {
      created.proxyConfigs.push(config);
      if (state.setProxyDeferred !== null) {
        await state.setProxyDeferred.promise;
      }
    },
    clearStorageData: async () => undefined,
    clearCache: async () => undefined,
    closeAllConnections: async () => undefined,
    webRequest: {
      onHeadersReceived: (listener) => {
        created.headersReceivedListeners.push(listener);
      },
    },
  };
  state.sessions.set(partition, created);
  return created;
}

vi.mock("electron", () => ({
  app: {
    getPath: (): string => state.userDataDir,
    on: (
      event: string,
      listener: (event: unknown, contents: unknown) => void,
    ): void => {
      if (event === "web-contents-created")
        state.createdListeners.push(listener);
    },
  },
  session: {
    fromPartition: (partition: string) => getOrCreateSession(partition),
  },
  safeStorage: {
    encryptString: (text: string) => Buffer.from(text, "utf8"),
    decryptString: (buf: Buffer) => buf.toString("utf8"),
  },
}));

vi.mock("../../app/logger", () => ({
  log: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
  describeLogError: (error: unknown) => String(error),
}));

vi.mock("../browser-session", () => ({
  ensureBrowserViewSessionForPartition: (partition: string) =>
    getOrCreateSession(partition),
  gateBrowserViewGuestRequests: (_webContentsId: number): (() => void) => {
    const dispose = vi.fn();
    state.gateDisposers.push(dispose);
    return dispose;
  },
  registerBrowserViewWebContents: (webContents: {
    readonly id: number;
  }): void => {
    state.registered.push(webContents.id);
  },
}));

import { initBrowserSavedLogins } from "../storage/browser-saved-logins";
import {
  browserRemotePartitionsFilePath,
  initRemotePartitionStore,
  remotePartitionFor,
  removeRemotePartitions,
} from "../remote-network/remote-partition-store";
import { RemoteNetworks } from "../remote-network/remote-networks";
import {
  clearAllAttachmentGrants,
  installWebviewAttachGuards,
  mintAttachmentGrant,
} from "../webview-guest-birth";

class FakeHost extends EventEmitter {
  constructor(readonly id: number) {
    super();
  }
}

class FakeGuest extends EventEmitter {
  type = "webview";
  destroyed = false;
  close = vi.fn((): void => {
    if (this.destroyed) return;
    this.destroyed = true;
    this.emit("destroyed");
  });

  constructor(
    readonly id: number,
    public hostWebContents: FakeHost | null,
    public session: FakeSession,
  ) {
    super();
  }

  getType(): string {
    return this.type;
  }

  isDestroyed(): boolean {
    return this.destroyed;
  }

  setWebRTCIPHandlingPolicy = vi.fn((_policy: string): void => undefined);
}

function makeRemoteEntry(hostId: string) {
  const item: HostListItem = {
    hostId,
    displayName: "Remote Home",
    platform: "linux",
    kind: "personal",
    publicKey: "a2V5",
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
    owner: { kind: "user", id: "user-a" },
  };
  return hostListItemToDirectoryEntry(item, "wss://relay.test/home");
}

function makeWebPreferences(): WebPreferences & { transparent: boolean } {
  return {
    nodeIntegration: false,
    sandbox: true,
    contextIsolation: true,
    transparent: false,
  };
}

describe("webview guest birth remote partition proxy gate", () => {
  const networksList: RemoteNetworks[] = [];

  beforeEach(async () => {
    state.userDataDir = await mkdtemp(join(tmpdir(), "guest-birth-remote-"));
    state.sessions.clear();
    state.setProxyDeferred = null;
    state.gateDisposers.length = 0;
    state.registered.length = 0;
    clearAllAttachmentGrants();
    await initBrowserSavedLogins(join(state.userDataDir, "logins.json"));
    await initRemotePartitionStore(browserRemotePartitionsFilePath());
  });

  afterEach(async () => {
    clearAllAttachmentGrants();
    for (const net of networksList.splice(0)) net.dispose();
    await removeRemotePartitions(() => true);
    await rm(state.userDataDir, { recursive: true, force: true });
  });

  it("holds the guest request gate until setProxy resolves, including for a partition restored from disk", async () => {
    const restoredPartition = remotePartitionFor("user-a", "host-a");
    await writeFile(
      browserRemotePartitionsFilePath(),
      JSON.stringify({
        entries: [
          {
            userId: "user-a",
            hostId: "host-a",
            partition: restoredPartition,
          },
        ],
      }),
      "utf8",
    );
    await initRemotePartitionStore(browserRemotePartitionsFilePath());

    const deferred = Promise.withResolvers<void>();
    state.setProxyDeferred = deferred;
    const row = makeRemoteEntry("host-a");
    const networks = new RemoteNetworks({
      userId: () => "user-a",
      directory: {
        resolve: async () => row,
        peek: () => row,
      },
      openSession: () =>
        new FakeTunnelSessionPort(true, "supported", "supported"),
      closeGuests: async () => undefined,
      lookup: async () => [],
    });
    networksList.push(networks);

    const ensurePromise = networks.ensure("host-a");
    await vi.waitFor(() => {
      const sess = getOrCreateSession(restoredPartition);
      expect(sess.proxyConfigs).toHaveLength(1);
    });

    const host = new FakeHost(10);
    installWebviewAttachGuards(host as WebContents, "win-1");
    const onAttached = vi.fn(async () => undefined);
    const granted = mintAttachmentGrant({
      windowId: "win-1",
      partition: restoredPartition,
      onAttached,
      onExpired: null,
    });
    const guest = new FakeGuest(
      101,
      host,
      getOrCreateSession(restoredPartition),
    );
    const event = { preventDefault: vi.fn() };
    host.emit("will-attach-webview", event, makeWebPreferences(), {
      src: `about:blank#${granted.mount.registrationId}`,
      partition: restoredPartition,
    });
    expect(event.preventDefault).not.toHaveBeenCalled();

    for (const listener of state.createdListeners) listener({}, guest);
    host.emit("did-attach-webview", {}, guest);
    await Promise.resolve();
    await Promise.resolve();

    const dispose = state.gateDisposers.at(-1);
    if (dispose === undefined) throw new Error("expected gate disposer");
    expect(onAttached).not.toHaveBeenCalled();
    expect(dispose).not.toHaveBeenCalled();
    expect(guest.close).not.toHaveBeenCalled();

    deferred.resolve();
    await ensurePromise;
    await granted.ready;

    expect(onAttached).toHaveBeenCalledTimes(1);
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(guest.close).not.toHaveBeenCalled();
  });

  it("refuses to release a guest into a restored remote partition that has no live network in this run", async () => {
    const restoredPartition = remotePartitionFor("user-a", "host-unensured");
    await writeFile(
      browserRemotePartitionsFilePath(),
      JSON.stringify({
        entries: [
          {
            userId: "user-a",
            hostId: "host-unensured",
            partition: restoredPartition,
          },
        ],
      }),
      "utf8",
    );
    await initRemotePartitionStore(browserRemotePartitionsFilePath());

    const networks = new RemoteNetworks({
      userId: () => "user-a",
      directory: {
        resolve: async () => null,
        peek: () => null,
      },
      openSession: () => null,
      closeGuests: async () => undefined,
      lookup: async () => [],
    });
    networksList.push(networks);

    const host = new FakeHost(11);
    installWebviewAttachGuards(host as WebContents, "win-1");
    const onAttached = vi.fn(async () => undefined);
    const granted = mintAttachmentGrant({
      windowId: "win-1",
      partition: restoredPartition,
      onAttached,
      onExpired: null,
    });
    const guest = new FakeGuest(
      102,
      host,
      getOrCreateSession(restoredPartition),
    );
    host.emit(
      "will-attach-webview",
      { preventDefault: vi.fn() },
      makeWebPreferences(),
      {
        src: `about:blank#${granted.mount.registrationId}`,
        partition: restoredPartition,
      },
    );
    for (const listener of state.createdListeners) listener({}, guest);
    host.emit("did-attach-webview", {}, guest);

    await expect(granted.ready).rejects.toThrow("webview guest birth failed");
    expect(onAttached).not.toHaveBeenCalled();
    expect(guest.close).toHaveBeenCalledTimes(1);
  });

  it("applies all 3 Mode B containment controls at birth (WebRTC policy, dnsPrefetchingEnabled=false, X-DNS-Prefetch-Control: off) and none to Mode A or local guests", async () => {
    const rowModeB = makeRemoteEntry("host-mode-b");
    const rowModeA = makeRemoteEntry("host-mode-a");
    const sessionB = new FakeTunnelSessionPort(true, "supported", "supported");
    const sessionA = new FakeTunnelSessionPort(
      true,
      "supported",
      "unsupported",
    );
    const networks = new RemoteNetworks({
      userId: () => "user-a",
      directory: {
        resolve: async (hostId) =>
          hostId === "host-mode-b" ? rowModeB : rowModeA,
        peek: (hostId) => (hostId === "host-mode-b" ? rowModeB : rowModeA),
      },
      openSession: (target) =>
        target.hostId === "host-mode-b" ? sessionB : sessionA,
      closeGuests: async () => undefined,
      lookup: async () => [],
    });
    networksList.push(networks);

    const ansB = await networks.ensure("host-mode-b");
    const ansA = await networks.ensure("host-mode-a");
    if (ansB.kind !== "ready" || ansA.kind !== "ready") {
      throw new Error("expected ready");
    }
    expect(ansB.mode).toBe("home-only");
    expect(ansA.mode).toBe("direct");

    const host = new FakeHost(20);
    installWebviewAttachGuards(host as WebContents, "win-controls");

    // 1. Mode B remote guest receives all 3 containment controls.
    const grantB = mintAttachmentGrant({
      windowId: "win-controls",
      partition: ansB.partition,
      onAttached: async () => undefined,
      onExpired: null,
    });
    const prefsB = makeWebPreferences();
    const guestB = new FakeGuest(201, host, getOrCreateSession(ansB.partition));
    host.emit("will-attach-webview", { preventDefault: vi.fn() }, prefsB, {
      src: `about:blank#${grantB.mount.registrationId}`,
      partition: ansB.partition,
    });
    expect(prefsB.additionalArguments).toEqual([
      "--blink-settings=dnsPrefetchingEnabled=false",
    ]);
    for (const listener of state.createdListeners) listener({}, guestB);
    expect(guestB.setWebRTCIPHandlingPolicy).toHaveBeenCalledWith(
      "disable_non_proxied_udp",
    );
    host.emit("did-attach-webview", {}, guestB);
    await grantB.ready;

    const sessB = getOrCreateSession(ansB.partition);
    expect(sessB.headersReceivedListeners).toHaveLength(1);
    const injectedB: Array<unknown> = [];
    sessB.headersReceivedListeners[0]?.(
      { responseHeaders: { "Content-Type": ["text/html"] } },
      (resp) => injectedB.push(resp),
    );
    expect(injectedB).toEqual([
      {
        responseHeaders: {
          "Content-Type": ["text/html"],
          "X-DNS-Prefetch-Control": ["off"],
        },
      },
    ]);

    // Non-webview contents on Mode B session also gets WebRTC UDP containment.
    const childB = new FakeGuest(204, null, sessB);
    childB.type = "window";
    for (const listener of state.createdListeners) listener({}, childB);
    expect(childB.setWebRTCIPHandlingPolicy).toHaveBeenCalledWith(
      "disable_non_proxied_udp",
    );

    // 2. Mode A remote guest receives NONE of the 3 Mode B controls.
    const grantA = mintAttachmentGrant({
      windowId: "win-controls",
      partition: ansA.partition,
      onAttached: async () => undefined,
      onExpired: null,
    });
    const prefsA = {
      ...makeWebPreferences(),
      additionalArguments: ["--blink-settings=dnsPrefetchingEnabled=false"],
    };
    const guestA = new FakeGuest(202, host, getOrCreateSession(ansA.partition));
    host.emit("will-attach-webview", { preventDefault: vi.fn() }, prefsA, {
      src: `about:blank#${grantA.mount.registrationId}`,
      partition: ansA.partition,
    });
    expect(prefsA.additionalArguments).toBeUndefined();
    for (const listener of state.createdListeners) listener({}, guestA);
    expect(guestA.setWebRTCIPHandlingPolicy).not.toHaveBeenCalled();
    host.emit("did-attach-webview", {}, guestA);
    await grantA.ready;

    const sessA = getOrCreateSession(ansA.partition);
    const passthroughA: Array<unknown> = [];
    sessA.headersReceivedListeners[0]?.(
      { responseHeaders: { "Content-Type": ["text/html"] } },
      (resp) => passthroughA.push(resp),
    );
    expect(passthroughA).toEqual([{}]);

    // 3. Local guest receives NONE of the 3 Mode B controls.
    const localPartition = "persist:traycer-browser";
    const grantLocal = mintAttachmentGrant({
      windowId: "win-controls",
      partition: localPartition,
      onAttached: async () => undefined,
      onExpired: null,
    });
    const prefsLocal = {
      ...makeWebPreferences(),
      additionalArguments: ["--blink-settings=dnsPrefetchingEnabled=false"],
    };
    const guestLocal = new FakeGuest(
      203,
      host,
      getOrCreateSession(localPartition),
    );
    host.emit("will-attach-webview", { preventDefault: vi.fn() }, prefsLocal, {
      src: `about:blank#${grantLocal.mount.registrationId}`,
      partition: localPartition,
    });
    expect(prefsLocal.additionalArguments).toBeUndefined();
    for (const listener of state.createdListeners) listener({}, guestLocal);
    expect(guestLocal.setWebRTCIPHandlingPolicy).not.toHaveBeenCalled();
    host.emit("did-attach-webview", {}, guestLocal);
    await grantLocal.ready;
    expect(
      getOrCreateSession(localPartition).headersReceivedListeners,
    ).toHaveLength(0);
  });

  it("rejects and closes a Mode A guest in handleDidAttach if the partition upgrades to Mode B before or during proxyReady", async () => {
    const row = makeRemoteEntry("host-mid-upgrade");
    const tunnelSession = new FakeTunnelSessionPort(
      true,
      "supported",
      "unsupported",
    );
    const networks = new RemoteNetworks({
      userId: () => "user-a",
      directory: {
        resolve: async () => row,
        peek: () => row,
      },
      openSession: () => tunnelSession,
      closeGuests: async () => undefined,
      lookup: async () => [],
    });
    networksList.push(networks);

    const ans = await networks.ensure("host-mid-upgrade");
    if (ans.kind !== "ready") throw new Error("expected ready");
    expect(ans.mode).toBe("direct");

    const host = new FakeHost(30);
    installWebviewAttachGuards(host as WebContents, "win-mid-upgrade");

    // Case 1: Upgrade between will-attach-webview and did-attach-webview.
    const onAttached1 = vi.fn(async () => undefined);
    const grant1 = mintAttachmentGrant({
      windowId: "win-mid-upgrade",
      partition: ans.partition,
      onAttached: onAttached1,
      onExpired: null,
    });
    const prefs1 = makeWebPreferences();
    const guest1 = new FakeGuest(301, host, getOrCreateSession(ans.partition));
    host.emit("will-attach-webview", { preventDefault: vi.fn() }, prefs1, {
      src: `about:blank#${grant1.mount.registrationId}`,
      partition: ans.partition,
    });
    expect(prefs1.additionalArguments).toBeUndefined();
    for (const listener of state.createdListeners) listener({}, guest1);

    tunnelSession.setReady(true, "supported", "supported");
    host.emit("did-attach-webview", {}, guest1);
    await expect(grant1.ready).rejects.toThrow("webview guest birth failed");
    expect(onAttached1).not.toHaveBeenCalled();
    expect(guest1.close).toHaveBeenCalledTimes(1);

    // Case 2: Upgrade while proxyReady is pending after did-attach-webview.
    tunnelSession.setReady(true, "supported", "unsupported");
    await vi.waitFor(() =>
      expect(networks.isPartitionEgressContained(ans.partition)).toBe(false),
    );

    const deferredProxy = Promise.withResolvers<void>();
    state.setProxyDeferred = deferredProxy;
    const row2 = makeRemoteEntry("host-mid-async");
    const tunnelSession2 = new FakeTunnelSessionPort(
      true,
      "supported",
      "unsupported",
    );
    const networks2 = new RemoteNetworks({
      userId: () => "user-a",
      directory: {
        resolve: async () => row2,
        peek: () => row2,
      },
      openSession: () => tunnelSession2,
      closeGuests: async () => undefined,
      lookup: async () => [],
    });
    networksList.push(networks2);

    const ensuring2 = networks2.ensure("host-mid-async");
    const partition2 = remotePartitionFor("user-a", "host-mid-async");
    await vi.waitFor(() =>
      expect(getOrCreateSession(partition2).proxyConfigs).toHaveLength(1),
    );

    const onAttached2 = vi.fn(async () => undefined);
    const grant2 = mintAttachmentGrant({
      windowId: "win-mid-upgrade",
      partition: partition2,
      onAttached: onAttached2,
      onExpired: null,
    });
    const guest2 = new FakeGuest(302, host, getOrCreateSession(partition2));
    host.emit(
      "will-attach-webview",
      { preventDefault: vi.fn() },
      makeWebPreferences(),
      {
        src: `about:blank#${grant2.mount.registrationId}`,
        partition: partition2,
      },
    );
    for (const listener of state.createdListeners) listener({}, guest2);
    host.emit("did-attach-webview", {}, guest2);
    await Promise.resolve();
    expect(onAttached2).not.toHaveBeenCalled();

    tunnelSession2.setReady(true, "supported", "supported");
    deferredProxy.resolve();
    await ensuring2;

    await expect(grant2.ready).rejects.toThrow("webview guest birth failed");
    expect(onAttached2).not.toHaveBeenCalled();
    expect(guest2.close).toHaveBeenCalledTimes(1);
  });
});

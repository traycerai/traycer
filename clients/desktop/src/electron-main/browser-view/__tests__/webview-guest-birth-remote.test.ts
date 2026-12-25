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

interface FakeSession {
  readonly partition: string;
  readonly proxyConfigs: ProxyConfig[];
  setProxy(config: ProxyConfig): Promise<void>;
  setCertificateVerifyProc(): void;
  registerPreloadScript(): string;
  readonly webRequest: { onHeadersReceived(): void };
  clearStorageData(): Promise<void>;
  clearCache(): Promise<void>;
  readonly cookies: {
    get(): Promise<never[]>;
    on(): void;
    off(): void;
  };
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
    setCertificateVerifyProc: () => undefined,
    registerPreloadScript: () => "preload",
    webRequest: { onHeadersReceived: () => undefined },
    setProxy: async (config) => {
      created.proxyConfigs.push(config);
      if (state.setProxyDeferred !== null) {
        await state.setProxyDeferred.promise;
      }
    },
    clearStorageData: async () => undefined,
    clearCache: async () => undefined,
    cookies: {
      get: async () => [],
      on: () => undefined,
      off: () => undefined,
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
  isDebugEnabled: () => false,
  sanitizeLogFields: (fields: unknown) => fields,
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
}

function makeRemoteEntry(hostId: string, kind: "personal" | "sandbox") {
  const item: HostListItem = {
    hostId,
    displayName: "Remote Home",
    platform: "linux",
    kind,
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
    ...(kind === "sandbox"
      ? { sandboxState: "awake", sandboxFrozen: false, profile: "agent" }
      : {}),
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
    const row = makeRemoteEntry("host-a", "personal");
    const networks = new RemoteNetworks({
      userId: () => "user-a",
      directory: {
        resolve: async () => row,
        peek: () => row,
      },
      openSession: () => new FakeTunnelSessionPort(true, "supported"),
      closeGuests: async () => undefined,
      lookup: async () => [],
      fetchTrustAnchor: async () => null,
      onPartitionDelta: () => false,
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
      fetchTrustAnchor: async () => null,
      onPartitionDelta: () => false,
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

  it("keeps WebRTC off the person's own address in every page and popup of a via-home partition only", async () => {
    const rows = new Map([
      ["host-sandbox", makeRemoteEntry("host-sandbox", "sandbox")],
      ["host-computer", makeRemoteEntry("host-computer", "personal")],
    ]);
    const networks = new RemoteNetworks({
      userId: () => "user-a",
      directory: {
        resolve: async (hostId) => rows.get(hostId) ?? null,
        peek: (hostId) => rows.get(hostId) ?? null,
      },
      openSession: (target) => {
        const port = new FakeTunnelSessionPort(true, "supported");
        if (target.hostId === "host-sandbox") port.egress = "supported";
        return port;
      },
      closeGuests: async () => undefined,
      lookup: async () => [],
      fetchTrustAnchor: async () => null,
      onPartitionDelta: () => false,
    });
    networksList.push(networks);
    const viaHome = await networks.ensure("host-sandbox");
    const direct = await networks.ensure("host-computer");
    if (viaHome.kind !== "ready" || direct.kind !== "ready") {
      throw new Error("expected both partitions ready");
    }
    expect([viaHome.mode, direct.mode]).toEqual(["via-home", "direct"]);
    installWebviewAttachGuards(new FakeHost(20) as WebContents, "win-1");

    const born = (type: string, partition: string) => {
      const contents = new FakeGuest(200, null, getOrCreateSession(partition));
      contents.type = type;
      const setPolicy = vi.fn();
      Object.assign(contents, { setWebRTCIPHandlingPolicy: setPolicy });
      for (const listener of state.createdListeners) listener({}, contents);
      return setPolicy;
    };

    expect(born("webview", viaHome.partition)).toHaveBeenCalledWith(
      "disable_non_proxied_udp",
    );
    expect(born("window", viaHome.partition)).toHaveBeenCalledWith(
      "disable_non_proxied_udp",
    );
    expect(born("webview", direct.partition)).not.toHaveBeenCalled();
    expect(born("webview", "persist:traycer-browser")).not.toHaveBeenCalled();
  });
});

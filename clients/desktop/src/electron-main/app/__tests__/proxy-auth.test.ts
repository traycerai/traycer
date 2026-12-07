// @vitest-environment node
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import {
  hostListItemToDirectoryEntry,
  type RemoteHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import { session, type AuthInfo, type ProxyConfig } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeTunnelSessionPort } from "../../browser-view/remote-network/__tests__/tunnel-test-helpers";

type LoginHandler = (
  event: { preventDefault: () => void },
  webContents: object | undefined,
  request: { readonly url: string },
  authInfo: AuthInfo,
  callback: (...args: readonly string[]) => void,
) => void;

interface FakeSession {
  readonly proxyConfigs: ProxyConfig[];
  setProxy(config: ProxyConfig): Promise<void>;
  clearStorageData(): Promise<void>;
  clearCache(): Promise<void>;
  closeAllConnections(): Promise<void>;
  webRequest: { onHeadersReceived(listener: unknown): void };
}

const state = vi.hoisted(() => ({
  userDataDir: "",
  loginListeners: [] as LoginHandler[],
  sessions: new Map<string, FakeSession>(),
}));

function getOrCreateSession(partition: string): FakeSession {
  const existing = state.sessions.get(partition);
  if (existing !== undefined) return existing;
  const created: FakeSession = {
    proxyConfigs: [],
    setProxy: async (config) => {
      created.proxyConfigs.push(config);
    },
    clearStorageData: async () => undefined,
    clearCache: async () => undefined,
    closeAllConnections: async () => undefined,
    webRequest: { onHeadersReceived: () => undefined },
  };
  state.sessions.set(partition, created);
  return created;
}

vi.mock("electron", () => ({
  app: {
    getPath: (): string => state.userDataDir,
    on: (event: string, listener: LoginHandler): void => {
      if (event === "login") state.loginListeners.push(listener);
    },
  },
  session: {
    defaultSession: {
      setProxy: vi.fn(async (_config: ProxyConfig) => undefined),
      resolveProxy: vi.fn(async () => "DIRECT"),
    },
    fromPartition: (partition: string) => getOrCreateSession(partition),
  },
  safeStorage: {
    encryptString: (text: string) => Buffer.from(text, "utf8"),
    decryptString: (buf: Buffer) => buf.toString("utf8"),
  },
}));

vi.mock("../logger", () => ({
  log: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
  describeLogError: (error: unknown) => String(error),
}));

vi.mock("../../browser-view/browser-session", () => ({
  ensureBrowserViewSessionForPartition: (partition: string) =>
    getOrCreateSession(partition),
}));

import { initBrowserSavedLogins } from "../../browser-view/storage/browser-saved-logins";
import {
  browserRemotePartitionsFilePath,
  initRemotePartitionStore,
  removeRemotePartitions,
} from "../../browser-view/remote-network/remote-partition-store";
import { RemoteNetworks } from "../../browser-view/remote-network/remote-networks";
import {
  clearProxyCredentials,
  installProductionProxyAuthHandler,
  saveProxyCredentials,
} from "../proxy-auth";

function remoteEntry(hostId: string): RemoteHostDirectoryEntry {
  const item: HostListItem = {
    hostId,
    displayName: hostId,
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
  return hostListItemToDirectoryEntry(item, `wss://relay.test/${hostId}`);
}

function listenerPortFor(partition: string): number {
  const sess = getOrCreateSession(partition);
  const rules = sess.proxyConfigs[0]?.proxyRules ?? "";
  const match = /^127\.0\.0\.1:(\d+)$/.exec(rules);
  if (match === null) throw new Error(`missing proxyRules: ${rules}`);
  return Number.parseInt(match[1], 10);
}

describe("installProductionProxyAuthHandler with remote partition proxies", () => {
  const networksList: RemoteNetworks[] = [];

  beforeEach(async () => {
    state.userDataDir = await mkdtemp(join(tmpdir(), "proxy-auth-test-"));
    state.loginListeners.length = 0;
    state.sessions.clear();
    await initBrowserSavedLogins(join(state.userDataDir, "logins.json"));
    await initRemotePartitionStore(browserRemotePartitionsFilePath());
    installProductionProxyAuthHandler();
  });

  afterEach(async () => {
    for (const net of networksList.splice(0)) net.dispose();
    clearProxyCredentials("corp-proxy.internal:8080", "Corp");
    await removeRemotePartitions(() => true);
    await rm(state.userDataDir, { recursive: true, force: true });
  });

  function fireLogin(
    webContents: object | undefined,
    authInfo: AuthInfo,
  ): {
    readonly prevented: boolean;
    readonly calls: ReadonlyArray<readonly string[]>;
  } {
    const listener = state.loginListeners.at(-1);
    if (listener === undefined) throw new Error("login listener not installed");
    let prevented = false;
    const calls: Array<readonly string[]> = [];
    listener(
      {
        preventDefault: () => {
          prevented = true;
        },
      },
      webContents,
      { url: "http://localhost:5173/" },
      authInfo,
      (...args) => {
        calls.push(args);
      },
    );
    return { prevented, calls };
  }

  it("answers a remote listener challenge without webContents immediately by port alone and leaves foreign proxy challenges to Electron's dialog", async () => {
    const rowA = remoteEntry("host-a");
    const rowB = remoteEntry("host-b");
    const networks = new RemoteNetworks({
      userId: () => "user-a",
      directory: {
        resolve: async (hostId) => (hostId === "host-a" ? rowA : rowB),
        peek: (hostId) => (hostId === "host-a" ? rowA : rowB),
      },
      openSession: () =>
        new FakeTunnelSessionPort(true, "supported", "unsupported"),
      closeGuests: async () => undefined,
      lookup: async () => [],
    });
    networksList.push(networks);

    const ansA = await networks.ensure("host-a");
    const ansB = await networks.ensure("host-b");
    if (ansA.kind !== "ready" || ansB.kind !== "ready") {
      throw new Error("expected ready");
    }

    const challPortA = listenerPortFor(ansA.partition);
    const challPortB = listenerPortFor(ansB.partition);

    const resA = fireLogin(undefined, {
      isProxy: true,
      scheme: "basic",
      host: "127.0.0.1",
      port: challPortA,
      realm: "traycer",
    });
    expect(resA.prevented).toBe(true);
    expect(resA.calls).toHaveLength(1);
    const credA = resA.calls[0];
    expect(credA?.[0]).toBeTruthy();
    expect(credA?.[1]).toBeTruthy();

    const resB = fireLogin(undefined, {
      isProxy: true,
      scheme: "basic",
      host: "127.0.0.1",
      port: challPortB,
      realm: "traycer",
    });
    expect(resB.prevented).toBe(true);
    expect(resB.calls[0]).not.toEqual(credA);

    const foreign = fireLogin(
      { id: 99 },
      {
        isProxy: true,
        scheme: "basic",
        host: "corp-proxy.internal",
        port: 8080,
        realm: "Corp",
      },
    );
    expect(foreign.prevented).toBe(false);
    expect(foreign.calls).toHaveLength(0);

    const foreignLocalhost = fireLogin(
      { id: 99 },
      {
        isProxy: true,
        scheme: "basic",
        host: "127.0.0.1",
        port: challPortA + 10_000,
        realm: "Other",
      },
    );
    expect(foreignLocalhost.prevented).toBe(false);
    expect(foreignLocalhost.calls).toHaveLength(0);

    saveProxyCredentials("corp-proxy.internal:8080", "Corp", "alice", "pw");
    const cachedForeign = fireLogin(
      { id: 99 },
      {
        isProxy: true,
        scheme: "basic",
        host: "corp-proxy.internal",
        port: 8080,
        realm: "Corp",
      },
    );
    expect(cachedForeign.prevented).toBe(true);
    expect(cachedForeign.calls).toEqual([["alice", "pw"]]);

    networks.endNetworksExcept(null);
    const afterEnd = fireLogin(undefined, {
      isProxy: true,
      scheme: "basic",
      host: "127.0.0.1",
      port: challPortA,
      realm: "traycer",
    });
    expect(afterEnd.prevented).toBe(true);
    expect(afterEnd.calls).toEqual([[]]);
  });

  it("leaves session.defaultSession proxy configuration completely untouched across Mode A/B remote ensures, upgrades, challenges, and teardowns", async () => {
    const row = remoteEntry("host-default-check");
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

    const ans = await networks.ensure("host-default-check");
    if (ans.kind !== "ready") throw new Error("expected ready");
    expect(ans.mode).toBe("direct");

    tunnelSession.setReady(true, "supported", "supported");
    await networks.proxyReady(ans.partition);
    expect(networks.isPartitionEgressContained(ans.partition)).toBe(true);

    const port = listenerPortFor(ans.partition);
    const challenge = fireLogin(undefined, {
      isProxy: true,
      scheme: "basic",
      host: "127.0.0.1",
      port,
      realm: "traycer",
    });
    expect(challenge.prevented).toBe(true);

    networks.endNetworksExcept(null);
    networks.dispose();

    expect(state.sessions.get(ans.partition)?.proxyConfigs).toEqual([
      {
        mode: "fixed_servers",
        proxyRules: `127.0.0.1:${port}`,
        proxyBypassRules: "<-loopback>",
      },
    ]);
    expect(session.defaultSession.setProxy).not.toHaveBeenCalled();
  });
});

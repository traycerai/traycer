// @vitest-environment node
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import type { AddressInfo, NetConnectOpts, Server, Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import { LOOPBACK_NOT_ADMITTED_CODE } from "@traycer/protocol/host/loopback-tunnel";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  hostListItemToDirectoryEntry,
  type RemoteHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import type { AuthInfo, ProxyConfig } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ProxyCredential,
  ResolvedAddress,
} from "../remote-proxy-listener";
import { REMOTE_CONNECT_TIMEOUT_MS } from "../remote-host-link";
import { FakeTunnelSessionPort } from "./tunnel-test-helpers";

interface DirectDialCall {
  readonly host: string;
  readonly port: number;
}

type HeadersReceivedListener = (
  details: {
    readonly responseHeaders: Record<string, string | string[]> | undefined;
  },
  callback: (response: {
    readonly responseHeaders: Record<string, string | string[]> | undefined;
  }) => void,
) => void;

interface FakeBrowserSession {
  readonly partition: string;
  readonly proxyConfigs: ProxyConfig[];
  clearStorageDataCalls: number;
  readonly clearStorageDataOptions: Array<unknown>;
  clearCacheCalls: number;
  closeAllConnectionsCalls: number;
  readonly headersReceivedListeners: HeadersReceivedListener[];
  setProxy(config: ProxyConfig): Promise<void>;
  clearStorageData(...args: readonly unknown[]): Promise<void>;
  clearCache(): Promise<void>;
  closeAllConnections(): Promise<void>;
  webRequest: { onHeadersReceived(listener: HeadersReceivedListener): void };
}

const state = vi.hoisted(() => ({
  userDataDir: "",
  sessions: new Map<string, FakeBrowserSession>(),
  directDials: [] as DirectDialCall[],
  listenedPorts: [] as number[],
  defaultSessionSetProxyCalls: [] as ProxyConfig[],
  setProxyHook: null as ((partition: string) => Promise<void>) | null,
  clearHook: null as
    | ((partition: string, options: unknown) => Promise<void>)
    | null,
  redirectDirectToPort: null as number | null,
  realConnect: null as ((opts: NetConnectOpts) => Socket) | null,
}));

function getOrCreateSession(partition: string): FakeBrowserSession {
  const existing = state.sessions.get(partition);
  if (existing !== undefined) return existing;
  const created: FakeBrowserSession = {
    partition,
    proxyConfigs: [],
    clearStorageDataCalls: 0,
    clearStorageDataOptions: [],
    clearCacheCalls: 0,
    closeAllConnectionsCalls: 0,
    headersReceivedListeners: [],
    setProxy: async (config) => {
      created.proxyConfigs.push(config);
      if (state.setProxyHook !== null) await state.setProxyHook(partition);
    },
    clearStorageData: async (...args: readonly unknown[]) => {
      const options = args[0] ?? null;
      created.clearStorageDataCalls += 1;
      created.clearStorageDataOptions.push(options);
      if (state.clearHook !== null) await state.clearHook(partition, options);
    },
    clearCache: async () => {
      created.clearCacheCalls += 1;
    },
    closeAllConnections: async () => {
      created.closeAllConnectionsCalls += 1;
    },
    webRequest: {
      onHeadersReceived: (listener) => {
        created.headersReceivedListeners.push(listener);
      },
    },
  };
  state.sessions.set(partition, created);
  return created;
}

vi.mock("node:net", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:net")>();
  state.realConnect = actual.connect;
  return {
    ...actual,
    createServer: (
      options: Parameters<typeof actual.createServer>[0],
      listener: Parameters<typeof actual.createServer>[1],
    ): Server => {
      const server = actual.createServer(options, listener);
      server.once("listening", () => {
        const addr = server.address();
        if (addr !== null && typeof addr !== "string") {
          state.listenedPorts.push(addr.port);
        }
      });
      return server;
    },
    connect: (options: NetConnectOpts): Socket => {
      if (
        typeof options === "object" &&
        "host" in options &&
        typeof options.host === "string" &&
        typeof options.port === "number"
      ) {
        state.directDials.push({ host: options.host, port: options.port });
        if (state.redirectDirectToPort !== null) {
          return actual.connect({
            host: "127.0.0.1",
            port: state.redirectDirectToPort,
          });
        }
      }
      return actual.connect(options);
    },
  };
});

vi.mock("electron", () => ({
  app: {
    getPath: (): string => state.userDataDir,
  },
  session: {
    defaultSession: {
      setProxy: async (config: ProxyConfig): Promise<void> => {
        state.defaultSessionSetProxyCalls.push(config);
      },
    },
    fromPartition: (partition: string) => getOrCreateSession(partition),
  },
  safeStorage: {
    encryptString: (text: string) => Buffer.from(text, "utf8"),
    decryptString: (buf: Buffer) => buf.toString("utf8"),
  },
}));

vi.mock("../../../app/logger", () => ({
  log: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
  describeLogError: (error: unknown) => String(error),
}));

vi.mock("../../browser-session", () => ({
  ensureBrowserViewSessionForPartition: (partition: string) =>
    getOrCreateSession(partition),
}));

import { createServer as createRawServer } from "node:net";
import { ensureBrowserViewSessionForPartition } from "../../browser-session";
import { initBrowserSavedLogins } from "../../storage/browser-saved-logins";
import {
  browserRemotePartitionsFilePath,
  initRemotePartitionStore,
  recordRemotePartition,
  remotePartitionFor,
  remotePartitionsOfUser,
  removeRemotePartitions,
} from "../remote-partition-store";
import { isRemotePartitionSession, RemoteNetworks } from "../remote-networks";

function makeRemoteEntry(options: {
  readonly hostId: string;
  readonly label: string;
  readonly kind: "personal" | "sandbox";
  readonly ownerId: string;
  readonly websocketUrl: string;
  readonly publicKey: string;
}): RemoteHostDirectoryEntry {
  const item: HostListItem = {
    hostId: options.hostId,
    displayName: options.label,
    platform: "linux",
    kind: options.kind,
    publicKey: options.publicKey,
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
    ...(options.kind === "sandbox"
      ? { sandboxState: "awake", sandboxFrozen: false, profile: "agent" }
      : { owner: { kind: "user", id: options.ownerId } }),
  };
  return hostListItemToDirectoryEntry(item, options.websocketUrl);
}

function proxyPortFromSession(partition: string): number {
  const sess = getOrCreateSession(partition);
  const rules = sess.proxyConfigs.at(-1)?.proxyRules ?? "";
  const match = /^127\.0\.0\.1:(\d+)$/.exec(rules);
  if (match === null) throw new Error(`missing proxyRules: ${rules}`);
  return Number.parseInt(match[1], 10);
}

function makeProxyChallenge(port: number): AuthInfo {
  return {
    isProxy: true,
    scheme: "basic",
    host: "127.0.0.1",
    port,
    realm: "traycer",
  };
}

function connectSocket(
  port: number,
  authority: string,
  cred: ProxyCredential,
): Promise<{
  readonly head: string;
  readonly socket: Socket;
  readonly closed: Promise<void>;
}> {
  const realConnect = state.realConnect;
  if (realConnect === null) throw new Error("realConnect missing");
  const encoded = Buffer.from(`${cred.user}:${cred.secret}`, "utf8").toString(
    "base64",
  );
  return new Promise((resolve, reject) => {
    const socket = realConnect({ host: "127.0.0.1", port });
    let resolved = false;
    let buf = Buffer.alloc(0);
    const closed = new Promise<void>((resolveClose) => {
      socket.once("close", () => {
        resolveClose();
      });
    });
    socket.on("error", (err) => {
      if (!resolved) {
        resolved = true;
        reject(err);
      }
    });
    socket.on("data", (chunk: Buffer) => {
      if (resolved) return;
      buf = Buffer.concat([buf, chunk]);
      const end = buf.indexOf("\r\n\r\n");
      if (end !== -1) {
        resolved = true;
        resolve({
          head: buf.subarray(0, end).toString("latin1"),
          socket,
          closed,
        });
      }
    });
    socket.once("connect", () => {
      socket.write(
        [
          `CONNECT ${authority} HTTP/1.1`,
          `Host: ${authority}`,
          `Proxy-Authorization: Basic ${encoded}`,
          "",
          "",
        ].join("\r\n"),
      );
    });
  });
}

describe("RemoteNetworks", () => {
  const activeNetworks: RemoteNetworks[] = [];
  const serverClosers: Array<() => Promise<void>> = [];

  beforeEach(async () => {
    state.setProxyHook = null;
    state.userDataDir = await mkdtemp(join(tmpdir(), "remote-networks-"));
    state.sessions.clear();
    state.directDials.length = 0;
    state.listenedPorts.length = 0;
    state.clearHook = null;
    state.redirectDirectToPort = null;
    await initBrowserSavedLogins(join(state.userDataDir, "logins.json"));
    await initRemotePartitionStore(browserRemotePartitionsFilePath());
  });

  beforeEach(() => {
    state.defaultSessionSetProxyCalls.length = 0;
  });

  afterEach(async () => {
    vi.useRealTimers();
    state.setProxyHook = null;
    state.clearHook = null;
    for (const net of activeNetworks.splice(0)) net.dispose();
    for (const close of serverClosers.splice(0)) await close();
    await removeRemotePartitions(() => true);
    await rm(state.userDataDir, { recursive: true, force: true });
  });

  it("routes each partition's listener strictly to its own home session, chooses credentials by port alone, and closes removed listeners", async () => {
    let currentUser: string | null = "user-a";
    const rowA = makeRemoteEntry({
      hostId: "host-a",
      label: "Home A",
      kind: "personal",
      ownerId: "user-a",
      websocketUrl: "wss://relay.test/a",
      publicKey: "a2V5LWE=",
    });
    const rowB = makeRemoteEntry({
      hostId: "host-b",
      label: "Home B",
      kind: "personal",
      ownerId: "user-a",
      websocketUrl: "wss://relay.test/b",
      publicKey: "a2V5LWI=",
    });
    const rows = new Map<string, HostDirectoryEntry>([
      ["host-a", rowA],
      ["host-b", rowB],
    ]);
    const sessionA = new FakeTunnelSessionPort(
      true,
      "supported",
      "unsupported",
    );
    const sessionB = new FakeTunnelSessionPort(
      true,
      "supported",
      "unsupported",
    );
    const sessionsByHost = new Map<string, FakeTunnelSessionPort>([
      ["host-a", sessionA],
      ["host-b", sessionB],
    ]);
    const closeGuests = vi.fn(async () => undefined);

    const networks = new RemoteNetworks({
      userId: () => currentUser,
      directory: {
        resolve: async (hostId) => rows.get(hostId) ?? null,
        peek: (hostId) => rows.get(hostId) ?? null,
      },
      openSession: (target) => sessionsByHost.get(target.hostId) ?? null,
      closeGuests,
      lookup: async () => [],
    });
    activeNetworks.push(networks);

    const ansA = await networks.ensure("host-a");
    const ansB = await networks.ensure("host-b");
    expect(ansA.kind).toBe("ready");
    expect(ansB.kind).toBe("ready");
    if (ansA.kind !== "ready" || ansB.kind !== "ready") {
      throw new Error("expected ready");
    }

    const portA = proxyPortFromSession(ansA.partition);
    const portB = proxyPortFromSession(ansB.partition);
    expect(portA).not.toBe(portB);

    const credA = networks.answerChallenge(makeProxyChallenge(portA));
    const credB = networks.answerChallenge(makeProxyChallenge(portB));
    if (
      credA === null ||
      credA === "cancel" ||
      credB === null ||
      credB === "cancel"
    ) {
      throw new Error("expected credentials");
    }
    expect(credA).not.toEqual(credB);

    const connPromise = connectSocket(portA, "localhost:5173", credA);
    await vi.waitFor(() => {
      expect(sessionA.openedStreams).toHaveLength(1);
    });
    expect(sessionB.openedStreams).toHaveLength(0);
    sessionA.openedStreams[0]?.emitAccept();
    const conn = await connPromise;
    expect(conn.head).toBe("HTTP/1.1 200 Connection Established");

    await networks.removePartition(ansA.partition);
    expect(closeGuests).toHaveBeenCalledWith(
      ensureBrowserViewSessionForPartition(ansA.partition),
    );
    await conn.closed;
    expect(networks.answerChallenge(makeProxyChallenge(portA))).toBeNull();
    expect(networks.answerChallenge(makeProxyChallenge(portB))).toEqual(credB);

    const realConnect = state.realConnect;
    if (realConnect === null) throw new Error("realConnect missing");
    await expect(
      new Promise<void>((resolve, reject) => {
        const probe = realConnect({ host: "127.0.0.1", port: portA });
        probe.once("connect", () => {
          probe.destroy();
          resolve();
        });
        probe.once("error", reject);
      }),
    ).rejects.toThrow();

    currentUser = null;
    networks.endNetworksExcept(currentUser);
    expect(networks.answerChallenge(makeProxyChallenge(portB))).toBe("cancel");
  });

  it("enforces mode A (direct non-loopback) and mode B fail-closed 502 when egress is unsupported while keeping local loopback silent", async () => {
    let canaryConnections = 0;
    const canary = createRawServer((s) => {
      canaryConnections += 1;
      s.destroy();
    });
    await new Promise<void>((resolve) => {
      canary.listen({ host: "127.0.0.1", port: 0 }, () => resolve());
    });
    serverClosers.push(
      () => new Promise<void>((resolve) => canary.close(() => resolve())),
    );
    const canaryPort = (canary.address() as AddressInfo).port;

    const echo = createRawServer((s) => {
      s.once("data", () => s.end("OK"));
    });
    await new Promise<void>((resolve) => {
      echo.listen({ host: "127.0.0.1", port: 0 }, () => resolve());
    });
    serverClosers.push(
      () => new Promise<void>((resolve) => echo.close(() => resolve())),
    );
    state.redirectDirectToPort = (echo.address() as AddressInfo).port;

    const personal = makeRemoteEntry({
      hostId: "host-personal",
      label: "Personal",
      kind: "personal",
      ownerId: "user-a",
      websocketUrl: "wss://relay.test/p",
      publicKey: "cGVyc29uYWw=",
    });
    const sandbox = makeRemoteEntry({
      hostId: "host-sandbox",
      label: "Sandbox",
      kind: "sandbox",
      ownerId: "user-a",
      websocketUrl: "wss://relay.test/s",
      publicKey: "c2FuZGJveA==",
    });
    const rows = new Map<string, HostDirectoryEntry>([
      ["host-personal", personal],
      ["host-sandbox", sandbox],
    ]);
    const sessionP = new FakeTunnelSessionPort(
      true,
      "supported",
      "unsupported",
    );
    const sessionS = new FakeTunnelSessionPort(
      true,
      "supported",
      "unsupported",
    );
    const lookup = vi.fn(async (): Promise<readonly ResolvedAddress[]> => [
      { address: "203.0.113.5", family: 4 },
    ]);

    const networks = new RemoteNetworks({
      userId: () => "user-a",
      directory: {
        resolve: async (hostId) => rows.get(hostId) ?? null,
        peek: (hostId) => rows.get(hostId) ?? null,
      },
      openSession: (target) =>
        target.hostId === "host-personal" ? sessionP : sessionS,
      closeGuests: async () => undefined,
      lookup,
    });
    activeNetworks.push(networks);

    const ansP = await networks.ensure("host-personal");
    const ansS = await networks.ensure("host-sandbox");
    if (ansP.kind !== "ready" || ansS.kind !== "ready") {
      throw new Error("expected ready");
    }
    expect(ansP.mode).toBe("direct");
    expect(ansS.mode).toBe("home-only");

    const portP = proxyPortFromSession(ansP.partition);
    const portS = proxyPortFromSession(ansS.partition);
    const credP = networks.answerChallenge(makeProxyChallenge(portP));
    const credS = networks.answerChallenge(makeProxyChallenge(portS));
    if (
      credP === null ||
      credP === "cancel" ||
      credS === null ||
      credS === "cancel"
    ) {
      throw new Error("expected creds");
    }

    const loopbackP = connectSocket(portP, `localhost:${canaryPort}`, credP);
    await vi.waitFor(() => {
      expect(sessionP.openedStreams).toHaveLength(1);
    });
    sessionP.openedStreams[0]?.emitAccept();
    const connLoopbackP = await loopbackP;
    connLoopbackP.socket.destroy();

    const loopbackS = connectSocket(portS, `127.0.0.1:${canaryPort}`, credS);
    await vi.waitFor(() => {
      expect(sessionS.openedStreams).toHaveLength(1);
    });
    sessionS.openedStreams[0]?.emitAccept();
    const connLoopbackS = await loopbackS;
    connLoopbackS.socket.destroy();

    expect(canaryConnections).toBe(0);

    const blockedS = await connectSocket(portS, "example.com:443", credS);
    expect(blockedS.head).toContain("HTTP/1.1 502 Bad Gateway");
    expect(lookup).not.toHaveBeenCalled();
    expect(state.directDials).toHaveLength(0);
    blockedS.socket.destroy();

    const directP = await connectSocket(portP, "example.com:443", credP);
    expect(directP.head).toBe("HTTP/1.1 200 Connection Established");
    expect(lookup).toHaveBeenCalledWith("example.com");
    expect(state.directDials).toEqual([{ host: "203.0.113.5", port: 443 }]);
    directP.socket.destroy();
  });

  it("tears down held and open connections on account change, computer removal, and LOOPBACK_NOT_ADMITTED", async () => {
    let activeUser: string | null = "user-a";
    const rowA = makeRemoteEntry({
      hostId: "host-a",
      label: "Home A",
      kind: "personal",
      ownerId: "user-a",
      websocketUrl: "wss://relay.test/a",
      publicKey: "a2V5LWE=",
    });
    const rowB = makeRemoteEntry({
      hostId: "host-b",
      label: "Home B",
      kind: "personal",
      ownerId: "user-b",
      websocketUrl: "wss://relay.test/b",
      publicKey: "a2V5LWI=",
    });
    const rows = new Map<string, HostDirectoryEntry>([
      ["host-a", rowA],
      ["host-b", rowB],
    ]);
    const sessionA = new FakeTunnelSessionPort(
      true,
      "supported",
      "unsupported",
    );
    const sessionB = new FakeTunnelSessionPort(
      true,
      "supported",
      "unsupported",
    );
    const sessionB2 = new FakeTunnelSessionPort(
      true,
      "supported",
      "unsupported",
    );
    const networks = new RemoteNetworks({
      userId: () => activeUser,
      directory: {
        resolve: async (hostId) => rows.get(hostId) ?? null,
        peek: (hostId) => rows.get(hostId) ?? null,
      },
      openSession: (target) => {
        if (target.hostId === "host-a") return sessionA;
        return target.websocketUrl === "wss://relay.test/b2"
          ? sessionB2
          : sessionB;
      },
      closeGuests: async () => undefined,
      lookup: async () => [],
    });
    activeNetworks.push(networks);

    const ansA = await networks.ensure("host-a");
    activeUser = "user-b";
    const ansB = await networks.ensure("host-b");
    if (ansA.kind !== "ready" || ansB.kind !== "ready") {
      throw new Error("expected ready");
    }
    const portA = proxyPortFromSession(ansA.partition);
    const portB = proxyPortFromSession(ansB.partition);
    const credA = networks.answerChallenge(makeProxyChallenge(portA));
    const credB = networks.answerChallenge(makeProxyChallenge(portB));
    if (
      credA === null ||
      credA === "cancel" ||
      credB === null ||
      credB === "cancel"
    ) {
      throw new Error("expected creds");
    }

    const connAPromise = connectSocket(portA, "localhost:5173", credA);
    await vi.waitFor(() => expect(sessionA.openedStreams).toHaveLength(1));
    sessionA.openedStreams[0]?.emitAccept();
    const connA = await connAPromise;

    const connBPromise = connectSocket(portB, "localhost:5173", credB);
    await vi.waitFor(() => expect(sessionB.openedStreams).toHaveLength(1));
    sessionB.openedStreams[0]?.emitAccept();
    const connB = await connBPromise;

    networks.endNetworksExcept("user-b");
    await connA.closed;
    expect(networks.answerChallenge(makeProxyChallenge(portA))).toBe("cancel");
    expect(networks.answerChallenge(makeProxyChallenge(portB))).toEqual(credB);

    sessionB.openedStreams[0]?.emitFatal(
      LOOPBACK_NOT_ADMITTED_CODE,
      "not admitted",
    );
    await connB.closed;
    expect(networks.answerChallenge(makeProxyChallenge(portB))).toBe("cancel");

    rows.set(
      "host-b",
      makeRemoteEntry({
        hostId: "host-b",
        label: "Home B",
        kind: "personal",
        ownerId: "user-b",
        websocketUrl: "wss://relay.test/b2",
        publicKey: "a2V5LWIy",
      }),
    );
    const rearmedB = await networks.ensure("host-b");
    expect(rearmedB.kind).toBe("ready");
    const credB2 = networks.answerChallenge(makeProxyChallenge(portB));
    expect(credB2).not.toBeNull();
    expect(credB2).not.toBe("cancel");

    rows.delete("host-b");
    networks.followDirectory();
    expect(networks.answerChallenge(makeProxyChallenge(portB))).toBe("cancel");
  });

  it("derives the partition strictly from (accountId, hostId) regardless of frame or directory transport fields, verified via session lookup", async () => {
    let activeUser = "user-a";
    let currentRow = makeRemoteEntry({
      hostId: "host-a",
      label: "First Label",
      kind: "personal",
      ownerId: "user-a",
      websocketUrl: "wss://relay.test/one",
      publicKey: "a2V5LTE=",
    });
    const hostB = makeRemoteEntry({
      hostId: "host-b",
      label: "Other Host",
      kind: "personal",
      ownerId: "user-a",
      websocketUrl: "wss://relay.test/other",
      publicKey: "a2V5LW90aGVy",
    });

    const networks = new RemoteNetworks({
      userId: () => activeUser,
      directory: {
        resolve: async (hostId) => (hostId === "host-b" ? hostB : currentRow),
        peek: (hostId) => (hostId === "host-b" ? hostB : currentRow),
      },
      openSession: () =>
        new FakeTunnelSessionPort(true, "supported", "unsupported"),
      closeGuests: async () => undefined,
      lookup: async () => [],
    });
    activeNetworks.push(networks);

    const first = await networks.ensure("host-a");
    if (first.kind !== "ready") throw new Error("expected ready");
    const sessionFirst = ensureBrowserViewSessionForPartition(first.partition);
    expect(isRemotePartitionSession(sessionFirst)).toBe(true);

    currentRow = makeRemoteEntry({
      hostId: "host-a",
      label: "Renamed Host",
      kind: "personal",
      ownerId: "user-a",
      websocketUrl: "wss://relay.test/two",
      publicKey: "a2V5LTI=",
    });
    networks.followDirectory();

    const afterMetaChange = await networks.ensure("host-a");
    if (afterMetaChange.kind !== "ready") throw new Error("expected ready");
    const sessionAfterMetaChange = ensureBrowserViewSessionForPartition(
      afterMetaChange.partition,
    );
    expect(sessionAfterMetaChange).toBe(sessionFirst);

    const differentHost = await networks.ensure("host-b");
    if (differentHost.kind !== "ready") throw new Error("expected ready");
    const sessionDifferentHost = ensureBrowserViewSessionForPartition(
      differentHost.partition,
    );
    expect(sessionDifferentHost).not.toBe(sessionFirst);

    activeUser = "user-b";
    currentRow = makeRemoteEntry({
      hostId: "host-a",
      label: "First Label",
      kind: "personal",
      ownerId: "user-b",
      websocketUrl: "wss://relay.test/one",
      publicKey: "a2V5LTE=",
    });
    const differentUser = await networks.ensure("host-a");
    if (differentUser.kind !== "ready") throw new Error("expected ready");
    const sessionDifferentUser = ensureBrowserViewSessionForPartition(
      differentUser.partition,
    );
    expect(sessionDifferentUser).not.toBe(sessionFirst);
  });

  it("does not reuse a retired listener when removePartition runs during probeSupport", async () => {
    const row = makeRemoteEntry({
      hostId: "host-a",
      label: "Home A",
      kind: "personal",
      ownerId: "user-a",
      websocketUrl: "wss://relay.test/a",
      publicKey: "a2V5LWE=",
    });
    const session1 = new FakeTunnelSessionPort(
      true,
      "supported",
      "unsupported",
    );
    const session2 = new FakeTunnelSessionPort(false, "unknown", "unknown");
    let openCalls = 0;

    const networks = new RemoteNetworks({
      userId: () => "user-a",
      directory: {
        resolve: async () => row,
        peek: () => row,
      },
      openSession: () => {
        openCalls += 1;
        return openCalls === 1 ? session1 : session2;
      },
      closeGuests: async () => undefined,
      lookup: async () => [],
    });
    activeNetworks.push(networks);

    const first = await networks.ensure("host-a");
    if (first.kind !== "ready") throw new Error("expected first ready");
    const port1 = proxyPortFromSession(first.partition);

    session1.emitClosed(true);
    expect(networks.answerChallenge(makeProxyChallenge(port1))).toBe("cancel");

    const rearming = networks.ensure("host-a");
    await vi.waitFor(() => expect(openCalls).toBe(2));

    await networks.removePartition(first.partition);
    session2.setReady(true, "supported", "unsupported");

    const second = await rearming;
    if (second.kind !== "ready") throw new Error("expected second ready");
    const port2 = proxyPortFromSession(second.partition);
    expect(port2).not.toBe(port1);

    const cred2 = networks.answerChallenge(makeProxyChallenge(port2));
    if (cred2 === null || cred2 === "cancel") {
      throw new Error("expected credential for fresh listener");
    }
    const connPromise = connectSocket(port2, "localhost:5173", cred2);
    await vi.waitFor(() => expect(session2.openedStreams).toHaveLength(1));
    session2.openedStreams[0]?.emitAccept();
    const conn = await connPromise;
    expect(conn.head).toBe("HTTP/1.1 200 Connection Established");
    conn.socket.destroy();
  });

  it("closes the listener and leaves no disk index row when signed out during createNetwork", async () => {
    let activeUser: string | null = "user-a";
    const row = makeRemoteEntry({
      hostId: "host-a",
      label: "Home A",
      kind: "personal",
      ownerId: "user-a",
      websocketUrl: "wss://relay.test/a",
      publicKey: "a2V5LWE=",
    });
    const session = new FakeTunnelSessionPort(true, "supported", "unsupported");
    const networks = new RemoteNetworks({
      userId: () => activeUser,
      directory: {
        resolve: async () => row,
        peek: () => row,
      },
      openSession: () => session,
      closeGuests: async () => undefined,
      lookup: async () => [],
    });
    activeNetworks.push(networks);

    const holdPartition = remotePartitionFor("user-hold", "host-hold");
    await recordRemotePartition({
      userId: "user-hold",
      hostId: "host-hold",
      partition: holdPartition,
    });
    const holdRef: { release: (() => void) | null } = { release: null };
    state.clearHook = async (partition) => {
      if (partition === holdPartition) {
        await new Promise<void>((resolve) => {
          holdRef.release = resolve;
        });
      }
    };

    const holdClear = removeRemotePartitions(
      (entry) => entry.partition === holdPartition,
    );
    await vi.waitFor(() => expect(holdRef.release).not.toBeNull());

    const ensuring = networks.ensure("host-a");
    await vi.waitFor(() => expect(state.listenedPorts).toHaveLength(1));
    const boundPort = state.listenedPorts[0];
    if (boundPort === undefined) throw new Error("expected bound port");

    activeUser = null;
    state.clearHook = null;
    const release = holdRef.release;
    if (release === null) throw new Error("expected hold release");
    release();

    const [answer] = await Promise.all([ensuring, holdClear]);
    expect(answer).toEqual({ kind: "unavailable" });
    expect(remotePartitionsOfUser("user-a")).toEqual([]);

    const onDisk = JSON.parse(
      await readFile(browserRemotePartitionsFilePath(), "utf8"),
    ) as { readonly entries: readonly unknown[] };
    expect(onDisk.entries).toEqual([]);
    expect(
      state.sessions.get(remotePartitionFor("user-a", "host-a"))
        ?.proxyConfigs ?? [],
    ).toEqual([]);

    const realConnect = state.realConnect;
    if (realConnect === null) throw new Error("missing realConnect");
    await expect(
      new Promise<void>((resolve, reject) => {
        const probe = realConnect({ host: "127.0.0.1", port: boundPort });
        probe.once("connect", () => {
          probe.destroy();
          resolve();
        });
        probe.once("error", reject);
      }),
    ).rejects.toThrow();
  });

  it("re-checks host presence and egress mode after probeSupport before arming credentials", async () => {
    let currentRow: HostDirectoryEntry | null = makeRemoteEntry({
      hostId: "host-a",
      label: "Sandbox A",
      kind: "sandbox",
      ownerId: "user-a",
      websocketUrl: "wss://relay.test/s",
      publicKey: "a2V5LXM=",
    });
    const session1 = new FakeTunnelSessionPort(
      true,
      "supported",
      "unsupported",
    );
    const session2 = new FakeTunnelSessionPort(false, "unknown", "unknown");
    const session3 = new FakeTunnelSessionPort(false, "unknown", "unknown");
    const sessions = [session1, session2, session3];
    let openCalls = 0;

    const networks = new RemoteNetworks({
      userId: () => "user-a",
      directory: {
        resolve: async () => currentRow,
        peek: () => currentRow,
      },
      openSession: () => {
        const next = sessions[openCalls] ?? null;
        openCalls += 1;
        return next;
      },
      closeGuests: async () => undefined,
      lookup: async () => [],
    });
    activeNetworks.push(networks);

    const first = await networks.ensure("host-a");
    if (first.kind !== "ready") throw new Error("expected sandbox ready");
    expect(first.mode).toBe("home-only");
    const port1 = proxyPortFromSession(first.partition);

    session1.emitClosed(true);
    const removedAttempt = networks.ensure("host-a");
    await vi.waitFor(() => expect(openCalls).toBe(2));
    currentRow = null;
    session2.setReady(true, "supported", "unsupported");

    expect(await removedAttempt).toEqual({ kind: "unavailable" });
    expect(networks.answerChallenge(makeProxyChallenge(port1))).toBe("cancel");

    currentRow = makeRemoteEntry({
      hostId: "host-a",
      label: "Sandbox A",
      kind: "sandbox",
      ownerId: "user-a",
      websocketUrl: "wss://relay.test/s2",
      publicKey: "a2V5LXMy",
    });
    const modeChangedAttempt = networks.ensure("host-a");
    await vi.waitFor(() => expect(openCalls).toBe(3));
    currentRow = makeRemoteEntry({
      hostId: "host-a",
      label: "Personal A",
      kind: "personal",
      ownerId: "user-a",
      websocketUrl: "wss://relay.test/p",
      publicKey: "a2V5LXA=",
    });
    session3.setReady(true, "supported", "unsupported");

    const flipped = await modeChangedAttempt;
    if (flipped.kind !== "ready") throw new Error("expected flipped ready");
    expect(flipped.mode).toBe("direct");
    expect(proxyPortFromSession(flipped.partition)).not.toBe(port1);
  });

  it("isolates a remote isolated session in memory with its own listener and credential and keeps it off disk and the index", async () => {
    const row = makeRemoteEntry({
      hostId: "host-a",
      label: "Personal A",
      kind: "personal",
      ownerId: "user-a",
      websocketUrl: "wss://relay.test/a",
      publicKey: "a2V5LWE=",
    });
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
    activeNetworks.push(networks);

    const home = await networks.ensure("host-a");
    const iso1 = await networks.ensureIsolated("host-a", "sess-1");
    const iso2 = await networks.ensureIsolated("host-a", "sess-2");
    if (
      home.kind !== "ready" ||
      iso1.kind !== "ready" ||
      iso2.kind !== "ready"
    ) {
      throw new Error("expected ready networks");
    }

    expect(iso1.partition.startsWith("traycer-remote-mem-isolated-")).toBe(
      true,
    );
    expect(iso2.partition.startsWith("traycer-remote-mem-isolated-")).toBe(
      true,
    );
    expect(iso1.partition).not.toBe(home.partition);
    expect(iso1.partition).not.toBe(iso2.partition);
    expect(iso1.mode).toBe(home.mode);

    const portHome = proxyPortFromSession(home.partition);
    const portIso1 = proxyPortFromSession(iso1.partition);
    const portIso2 = proxyPortFromSession(iso2.partition);
    expect(new Set([portHome, portIso1, portIso2]).size).toBe(3);

    const credHome = networks.answerChallenge(makeProxyChallenge(portHome));
    const credIso1 = networks.answerChallenge(makeProxyChallenge(portIso1));
    const credIso2 = networks.answerChallenge(makeProxyChallenge(portIso2));
    if (
      credHome === null ||
      credHome === "cancel" ||
      credIso1 === null ||
      credIso1 === "cancel" ||
      credIso2 === null ||
      credIso2 === "cancel"
    ) {
      throw new Error("expected credentials");
    }
    expect(credIso1).not.toEqual(credHome);
    expect(credIso1).not.toEqual(credIso2);

    const wrongCredConn = await connectSocket(
      portIso1,
      "localhost:5173",
      credHome,
    );
    expect(wrongCredConn.head.startsWith("HTTP/1.1 407")).toBe(true);
    await wrongCredConn.closed;
    expect(tunnelSession.openedStreams).toHaveLength(0);

    const rightCredPromise = connectSocket(
      portIso1,
      "localhost:5173",
      credIso1,
    );
    await vi.waitFor(() => {
      expect(tunnelSession.openedStreams).toHaveLength(1);
    });
    tunnelSession.openedStreams[0]?.emitAccept();
    const rightCredConn = await rightCredPromise;
    expect(rightCredConn.head).toBe("HTTP/1.1 200 Connection Established");

    expect(remotePartitionsOfUser("user-a")).toEqual([home.partition]);
    const onDisk = JSON.parse(
      await readFile(browserRemotePartitionsFilePath(), "utf8"),
    ) as { readonly entries: ReadonlyArray<{ readonly partition: string }> };
    expect(onDisk.entries.map((entry) => entry.partition)).toEqual([
      home.partition,
    ]);
  });

  it("tears down an isolated partition and listener on release and holds re-ensure behind the release barrier", async () => {
    const row = makeRemoteEntry({
      hostId: "host-a",
      label: "Personal A",
      kind: "personal",
      ownerId: "user-a",
      websocketUrl: "wss://relay.test/a",
      publicKey: "a2V5LWE=",
    });
    const networks = new RemoteNetworks({
      userId: () => "user-a",
      directory: {
        resolve: async () => row,
        peek: () => row,
      },
      openSession: () =>
        new FakeTunnelSessionPort(true, "supported", "unsupported"),
      closeGuests: async () => undefined,
      lookup: async () => [],
    });
    activeNetworks.push(networks);

    const home = await networks.ensure("host-a");
    const iso1 = await networks.ensureIsolated("host-a", "sess-1");
    if (home.kind !== "ready" || iso1.kind !== "ready") {
      throw new Error("expected ready");
    }
    const isoPort1 = proxyPortFromSession(iso1.partition);

    await expect(
      networks.releaseIsolatedPartition(home.partition),
    ).rejects.toThrow("non-isolated");

    const clearStarted = Promise.withResolvers<void>();
    const clearGate = Promise.withResolvers<void>();
    state.clearHook = async (partition) => {
      if (partition !== iso1.partition) return;
      clearStarted.resolve();
      await clearGate.promise;
    };

    const releasing = networks.releaseIsolatedPartition(iso1.partition);
    await clearStarted.promise;
    expect(networks.answerChallenge(makeProxyChallenge(isoPort1))).toBeNull();

    const realConnect = state.realConnect;
    if (realConnect === null) throw new Error("realConnect missing");
    await expect(
      new Promise<void>((resolve, reject) => {
        const probe = realConnect({ host: "127.0.0.1", port: isoPort1 });
        probe.once("connect", () => {
          probe.destroy();
          resolve();
        });
        probe.once("error", reject);
      }),
    ).rejects.toThrow();

    let reEnsuredSettled = false;
    const reEnsuring = networks
      .ensureIsolated("host-a", "sess-1")
      .then((answer) => {
        reEnsuredSettled = true;
        return answer;
      });
    await Promise.resolve();
    await Promise.resolve();
    expect(reEnsuredSettled).toBe(false);

    state.clearHook = null;
    clearGate.resolve();
    await releasing;

    const second = await reEnsuring;
    if (second.kind !== "ready") throw new Error("expected second ready");
    expect(second.partition).toBe(iso1.partition);
    expect(proxyPortFromSession(second.partition)).not.toBe(isoPort1);
  });

  it("retires isolated listeners when followDirectory detects computer-removed", async () => {
    let row: HostDirectoryEntry | null = makeRemoteEntry({
      hostId: "host-a",
      label: "Personal A",
      kind: "personal",
      ownerId: "user-a",
      websocketUrl: "wss://relay.test/a",
      publicKey: "a2V5LWE=",
    });
    const networks = new RemoteNetworks({
      userId: () => "user-a",
      directory: {
        resolve: async () => row,
        peek: () => row,
      },
      openSession: () =>
        new FakeTunnelSessionPort(true, "supported", "unsupported"),
      closeGuests: async () => undefined,
      lookup: async () => [],
    });
    activeNetworks.push(networks);

    const home = await networks.ensure("host-a");
    const iso = await networks.ensureIsolated("host-a", "sess-follow");
    if (home.kind !== "ready" || iso.kind !== "ready") {
      throw new Error("expected ready");
    }
    const homePort = proxyPortFromSession(home.partition);
    const isoPort = proxyPortFromSession(iso.partition);

    row = null;
    networks.followDirectory();

    expect(networks.answerChallenge(makeProxyChallenge(homePort))).toBe(
      "cancel",
    );
    expect(networks.answerChallenge(makeProxyChallenge(isoPort))).toBeNull();

    const realConnect = state.realConnect;
    if (realConnect === null) throw new Error("realConnect missing");
    await expect(
      new Promise<void>((resolve, reject) => {
        const probe = realConnect({ host: "127.0.0.1", port: isoPort });
        probe.once("connect", () => {
          probe.destroy();
          resolve();
        });
        probe.once("error", reject);
      }),
    ).rejects.toThrow();
  });

  it("routes Mode B non-loopback HTTP and CONNECT through egressTunnel.open with raw hostnames, zero Mac DNS lookups, zero direct dials, and untouched defaultSession", async () => {
    const row = makeRemoteEntry({
      hostId: "host-mode-b",
      label: "Home B",
      kind: "personal",
      ownerId: "user-a",
      websocketUrl: "wss://relay.test/b",
      publicKey: "a2V5LWI=",
    });
    const session = new FakeTunnelSessionPort(true, "supported", "supported");
    const lookup = vi.fn(async (): Promise<readonly ResolvedAddress[]> => [
      { address: "127.0.0.1", family: 4 },
    ]);
    const networks = new RemoteNetworks({
      userId: () => "user-a",
      directory: {
        resolve: async () => row,
        peek: () => row,
      },
      openSession: () => session,
      closeGuests: async () => undefined,
      lookup,
    });
    activeNetworks.push(networks);

    const ans = await networks.ensure("host-mode-b");
    if (ans.kind !== "ready") throw new Error("expected ready");
    expect(ans.mode).toBe("home-only");
    expect(networks.isPartitionEgressContained(ans.partition)).toBe(true);
    expect(
      networks.isSessionEgressContained(getOrCreateSession(ans.partition)),
    ).toBe(true);
    expect(
      networks.isHostEgressContained({
        userId: "user-a",
        hostId: "host-mode-b",
        hostSupportsEgressTunnel: true,
      }),
    ).toBe(true);

    const partitionSess = getOrCreateSession(ans.partition);
    expect(partitionSess.proxyConfigs).toEqual([
      {
        mode: "fixed_servers",
        proxyRules: `127.0.0.1:${proxyPortFromSession(ans.partition)}`,
        proxyBypassRules: "<-loopback>",
      },
    ]);
    expect(state.defaultSessionSetProxyCalls).toHaveLength(0);

    const port = proxyPortFromSession(ans.partition);
    const cred = networks.answerChallenge(makeProxyChallenge(port));
    if (cred === null || cred === "cancel") {
      throw new Error("expected credential");
    }

    const connectPromise = connectSocket(port, "example.internal:443", cred);
    await vi.waitFor(() => expect(session.openedEgressStreams).toHaveLength(1));
    const connectStream = session.openedEgressStreams[0];
    if (connectStream === undefined) throw new Error("expected egress stream");
    expect(connectStream.target).toEqual({
      host: "example.internal",
      port: 443,
    });
    connectStream.emitAccept();
    const conn = await connectPromise;
    expect(conn.head).toBe("HTTP/1.1 200 Connection Established");
    conn.socket.destroy();

    const realConnect = state.realConnect;
    if (realConnect === null) throw new Error("realConnect missing");
    const encoded = Buffer.from(`${cred.user}:${cred.secret}`, "utf8").toString(
      "base64",
    );
    const httpReply =
      "HTTP/1.1 200 OK\r\nContent-Length: 4\r\nConnection: close\r\n\r\nbody";
    const httpResPromise = new Promise<string>((resolve, reject) => {
      const sock = realConnect({ host: "127.0.0.1", port });
      const chunks: Buffer[] = [];
      sock.on("error", reject);
      sock.on("data", (chunk: Buffer) => chunks.push(chunk));
      sock.on("end", () => resolve(Buffer.concat(chunks).toString("latin1")));
      sock.once("connect", () => {
        sock.end(
          [
            "GET http://example.internal/hello HTTP/1.1",
            "Host: example.internal",
            `Proxy-Authorization: Basic ${encoded}`,
            "",
            "",
          ].join("\r\n"),
        );
      });
    });
    await vi.waitFor(() => expect(session.openedEgressStreams).toHaveLength(2));
    const httpStream = session.openedEgressStreams[1];
    if (httpStream === undefined) throw new Error("expected second stream");
    expect(httpStream.target).toEqual({ host: "example.internal", port: 80 });
    httpStream.emitAccept();
    httpStream.emitData(Buffer.from(httpReply, "latin1"));
    httpStream.emitEnd();
    httpStream.emitFinished();
    expect(await httpResPromise).toBe(httpReply);

    expect(lookup).not.toHaveBeenCalled();
    expect(state.directDials).toHaveLength(0);
    expect(session.openedStreams).toHaveLength(0);
  });

  it("fails Mode B egress closed on 30 s held timeout (504) and on LOOPBACK_NOT_ADMITTED (502) without direct fallback", async () => {
    const row = makeRemoteEntry({
      hostId: "host-fail",
      label: "Home Fail",
      kind: "personal",
      ownerId: "user-a",
      websocketUrl: "wss://relay.test/f",
      publicKey: "a2V5LWY=",
    });
    const session = new FakeTunnelSessionPort(true, "supported", "supported");
    const openSession = vi.fn(() => session);
    const lookup = vi.fn(async (): Promise<readonly ResolvedAddress[]> => [
      { address: "203.0.113.99", family: 4 },
    ]);
    const networks = new RemoteNetworks({
      userId: () => "user-a",
      directory: {
        resolve: async () => row,
        peek: () => row,
      },
      openSession,
      closeGuests: async () => undefined,
      lookup,
    });
    activeNetworks.push(networks);

    const ans = await networks.ensure("host-fail");
    if (ans.kind !== "ready") throw new Error("expected ready");
    const port = proxyPortFromSession(ans.partition);
    const cred = networks.answerChallenge(makeProxyChallenge(port));
    if (cred === null || cred === "cancel") {
      throw new Error("expected credential");
    }

    // Disconnect/unready session holds request until 30 s timeout -> 504 Gateway Timeout.
    session.setReady(false, "unknown", "unknown");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const heldPromise = connectSocket(port, "example.internal:443", cred);
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    await vi.advanceTimersByTimeAsync(REMOTE_CONNECT_TIMEOUT_MS);
    const timedOut = await heldPromise;
    expect(timedOut.head).toContain("HTTP/1.1 504 Gateway Timeout");
    timedOut.socket.destroy();
    vi.useRealTimers();

    // Bring session back and verify LOOPBACK_NOT_ADMITTED tears down with 502 and no retry.
    session.setReady(true, "supported", "supported");
    const notAdmittedPromise = connectSocket(
      port,
      "example.internal:443",
      cred,
    );
    await vi.waitFor(() => expect(session.openedEgressStreams).toHaveLength(1));
    session.openedEgressStreams[0]?.emitFatal(
      LOOPBACK_NOT_ADMITTED_CODE,
      "not admitted",
    );
    const notAdmitted = await notAdmittedPromise;
    expect(notAdmitted.head).toContain("HTTP/1.1 502 Bad Gateway");
    notAdmitted.socket.destroy();

    expect(networks.answerChallenge(makeProxyChallenge(port))).toBe("cancel");
    expect(networks.isPartitionEgressContained(ans.partition)).toBe(false);
    expect(
      networks.isSessionEgressContained(getOrCreateSession(ans.partition)),
    ).toBe(false);
    expect(
      networks.isHostEgressContained({
        userId: "user-a",
        hostId: "host-fail",
        hostSupportsEgressTunnel: true,
      }),
    ).toBe(false);
    expect(openSession).toHaveBeenCalledTimes(1);
    expect(lookup).not.toHaveBeenCalled();
    expect(state.directDials).toHaveLength(0);
  });

  it("upgrades Mode A -> Mode B by closing open sockets, closing connections, clearing only serviceworkers+cachestorage, and persisting home-only only after clear succeeds", async () => {
    const echo = createRawServer((s) => {
      s.on("data", () => undefined);
    });
    await new Promise<void>((resolve) => {
      echo.listen({ host: "127.0.0.1", port: 0 }, () => resolve());
    });
    serverClosers.push(
      () => new Promise<void>((resolve) => echo.close(() => resolve())),
    );
    state.redirectDirectToPort = (echo.address() as AddressInfo).port;

    const row = makeRemoteEntry({
      hostId: "host-up",
      label: "Upgrade Host",
      kind: "personal",
      ownerId: "user-a",
      websocketUrl: "wss://relay.test/up",
      publicKey: "a2V5LXVw",
    });
    const session = new FakeTunnelSessionPort(true, "supported", "unsupported");
    const closeGuests = vi.fn(async () => undefined);
    const networks = new RemoteNetworks({
      userId: () => "user-a",
      directory: {
        resolve: async () => row,
        peek: () => row,
      },
      openSession: () => session,
      closeGuests,
      lookup: async () => [{ address: "203.0.113.10", family: 4 }],
    });
    activeNetworks.push(networks);
    const containmentEvents: number[] = [];
    networks.subscribeContainmentChange(() => {
      containmentEvents.push(containmentEvents.length + 1);
    });

    const ans = await networks.ensure("host-up");
    if (ans.kind !== "ready") throw new Error("expected ready");
    expect(ans.mode).toBe("direct");
    expect(networks.isPartitionEgressContained(ans.partition)).toBe(false);
    expect(
      networks.isHostEgressContained({
        userId: "user-a",
        hostId: "host-up",
        hostSupportsEgressTunnel: true,
      }),
    ).toBe(false);

    const port = proxyPortFromSession(ans.partition);
    const cred = networks.answerChallenge(makeProxyChallenge(port));
    if (cred === null || cred === "cancel") {
      throw new Error("expected credential");
    }
    const modeAConn = await connectSocket(port, "example.com:443", cred);
    expect(modeAConn.head).toBe("HTTP/1.1 200 Connection Established");

    const clearGate = Promise.withResolvers<void>();
    state.clearHook = async (partition) => {
      if (partition === ans.partition) await clearGate.promise;
    };

    session.setReady(true, "supported", "supported");
    // Open Mode A proxy socket is closed immediately on upgrade start.
    await modeAConn.closed;
    expect(
      networks.isHostEgressContained({
        userId: "user-a",
        hostId: "host-up",
        hostSupportsEgressTunnel: true,
      }),
    ).toBe(false);

    const partitionSess = getOrCreateSession(ans.partition);
    await vi.waitFor(() => expect(partitionSess.clearStorageDataCalls).toBe(1));
    expect(partitionSess.clearStorageDataOptions).toEqual([
      { storages: ["serviceworkers", "cachestorage"] },
    ]);
    expect(partitionSess.closeAllConnectionsCalls).toBe(1);
    expect(closeGuests).toHaveBeenCalledWith(partitionSess);

    // Must not persist "home-only" before the SW/cache clear succeeds.
    const diskMidUpgrade = JSON.parse(
      await readFile(browserRemotePartitionsFilePath(), "utf8"),
    ) as {
      readonly entries: ReadonlyArray<{
        readonly partition: string;
        readonly mode?: string;
      }>;
    };
    expect(
      diskMidUpgrade.entries.find((e) => e.partition === ans.partition)?.mode,
    ).toBe("direct");

    state.clearHook = null;
    clearGate.resolve();
    await networks.proxyReady(ans.partition);

    expect(
      networks.isHostEgressContained({
        userId: "user-a",
        hostId: "host-up",
        hostSupportsEgressTunnel: true,
      }),
    ).toBe(true);
    expect(networks.isPartitionEgressContained(ans.partition)).toBe(true);
    expect(partitionSess.clearCacheCalls).toBe(1);
    expect(containmentEvents.length).toBeGreaterThanOrEqual(2);

    const diskAfterUpgrade = JSON.parse(
      await readFile(browserRemotePartitionsFilePath(), "utf8"),
    ) as {
      readonly entries: ReadonlyArray<{
        readonly partition: string;
        readonly mode?: string;
      }>;
    };
    expect(
      diskAfterUpgrade.entries.find((e) => e.partition === ans.partition)?.mode,
    ).toBe("home-only");

    // New non-loopback requests now travel via egressTunnel.open, never direct.
    state.directDials.length = 0;
    const modeBConnPromise = connectSocket(port, "example.internal:443", cred);
    await vi.waitFor(() => expect(session.openedEgressStreams).toHaveLength(1));
    session.openedEgressStreams[0]?.emitAccept();
    const modeBConn = await modeBConnPromise;
    expect(modeBConn.head).toBe("HTTP/1.1 200 Connection Established");
    expect(state.directDials).toHaveLength(0);
    modeBConn.socket.destroy();

    // Mode B -> Mode A fallback clears containment and restores onHeadersReceived passthrough.
    const headersListener = partitionSess.headersReceivedListeners[0];
    if (headersListener === undefined) {
      throw new Error("expected onHeadersReceived listener");
    }
    const modeBHeaders: Array<unknown> = [];
    headersListener(
      {
        responseHeaders: {
          "Content-Type": ["text/html"],
          "x-dns-prefetch-control": ["on"],
        },
      },
      (resp) => modeBHeaders.push(resp),
    );
    expect(modeBHeaders).toEqual([
      {
        responseHeaders: {
          "Content-Type": ["text/html"],
          "X-DNS-Prefetch-Control": ["off"],
        },
      },
    ]);

    session.setReady(true, "supported", "unsupported");
    await vi.waitFor(() =>
      expect(networks.isPartitionEgressContained(ans.partition)).toBe(false),
    );
    expect(
      networks.isHostEgressContained({
        userId: "user-a",
        hostId: "host-up",
        hostSupportsEgressTunnel: true,
      }),
    ).toBe(false);
    const modeAHeaders: Array<unknown> = [];
    headersListener(
      { responseHeaders: { "Content-Type": ["text/html"] } },
      (resp) => modeAHeaders.push(resp),
    );
    expect(modeAHeaders).toEqual([{}]);
    expect(state.defaultSessionSetProxyCalls).toHaveLength(0);
  });

  it("does not persist home-only and tears down the network when Mode A -> Mode B clearStorageData fails", async () => {
    const row = makeRemoteEntry({
      hostId: "host-up-fail",
      label: "Upgrade Fail Host",
      kind: "personal",
      ownerId: "user-a",
      websocketUrl: "wss://relay.test/upf",
      publicKey: "a2V5LXVwZg==",
    });
    const session1 = new FakeTunnelSessionPort(
      true,
      "supported",
      "unsupported",
    );
    const session2 = new FakeTunnelSessionPort(true, "supported", "supported");
    let openCalls = 0;
    const networks = new RemoteNetworks({
      userId: () => "user-a",
      directory: {
        resolve: async () => row,
        peek: () => row,
      },
      openSession: () => {
        openCalls += 1;
        return openCalls === 1 ? session1 : session2;
      },
      closeGuests: async () => undefined,
      lookup: async () => [],
    });
    activeNetworks.push(networks);

    const ans = await networks.ensure("host-up-fail");
    if (ans.kind !== "ready") throw new Error("expected ready");
    expect(ans.mode).toBe("direct");
    const port = proxyPortFromSession(ans.partition);

    state.clearHook = async () => {
      throw new Error("clear failed");
    };
    session1.setReady(true, "supported", "supported");

    await vi.waitFor(() =>
      expect(networks.answerChallenge(makeProxyChallenge(port))).toBe("cancel"),
    );
    expect(networks.isPartitionEgressContained(ans.partition)).toBe(false);
    expect(
      networks.isSessionEgressContained(getOrCreateSession(ans.partition)),
    ).toBe(false);
    expect(
      networks.isHostEgressContained({
        userId: "user-a",
        hostId: "host-up-fail",
        hostSupportsEgressTunnel: true,
      }),
    ).toBe(false);

    const onDisk = JSON.parse(
      await readFile(browserRemotePartitionsFilePath(), "utf8"),
    ) as {
      readonly entries: ReadonlyArray<{
        readonly partition: string;
        readonly mode?: string;
      }>;
    };
    expect(
      onDisk.entries.find((e) => e.partition === ans.partition)?.mode,
    ).toBe("direct");

    // Retired failed upgrade allows subsequent ensure() to recover cleanly once clearStorageData succeeds.
    state.clearHook = null;
    const recovered = await networks.ensure("host-up-fail");
    if (recovered.kind !== "ready") {
      throw new Error("expected clean recovery after failed upgrade");
    }
    expect(recovered.mode).toBe("home-only");
    expect(networks.isPartitionEgressContained(recovered.partition)).toBe(true);
    expect(
      networks.isSessionEgressContained(
        getOrCreateSession(recovered.partition),
      ),
    ).toBe(true);
    expect(
      networks.isHostEgressContained({
        userId: "user-a",
        hostId: "host-up-fail",
        hostSupportsEgressTunnel: true,
      }),
    ).toBe(true);
    const recoveredPort = proxyPortFromSession(recovered.partition);
    expect(recoveredPort).not.toBe(port);
    const recoveredCred = networks.answerChallenge(
      makeProxyChallenge(recoveredPort),
    );
    if (recoveredCred === null || recoveredCred === "cancel") {
      throw new Error("expected recovered credential");
    }
    const connPromise = connectSocket(
      recoveredPort,
      "example.internal:443",
      recoveredCred,
    );
    await vi.waitFor(() =>
      expect(session2.openedEgressStreams).toHaveLength(1),
    );
    session2.openedEgressStreams[0]?.emitAccept();
    const conn = await connPromise;
    expect(conn.head).toBe("HTTP/1.1 200 Connection Established");
    conn.socket.destroy();
  });

  it("clears Mode A serviceworkers and cachestorage before proxyReady resolves when reopening a Step 2 disk partition in Mode B", async () => {
    const legacyPartition = remotePartitionFor("user-a", "host-legacy");
    await writeFile(
      browserRemotePartitionsFilePath(),
      JSON.stringify({
        entries: [
          {
            userId: "user-a",
            hostId: "host-legacy",
            partition: legacyPartition,
          },
        ],
      }),
      "utf8",
    );
    await initRemotePartitionStore(browserRemotePartitionsFilePath());

    const row = makeRemoteEntry({
      hostId: "host-legacy",
      label: "Legacy Host",
      kind: "personal",
      ownerId: "user-a",
      websocketUrl: "wss://relay.test/leg",
      publicKey: "a2V5LWxlZw==",
    });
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
    activeNetworks.push(networks);

    const ans = await networks.ensure("host-legacy");
    if (ans.kind !== "ready") throw new Error("expected ready");
    expect(ans.mode).toBe("home-only");
    const sess = getOrCreateSession(legacyPartition);
    expect(sess.closeAllConnectionsCalls).toBe(1);
    expect(sess.clearStorageDataOptions).toEqual([
      { storages: ["serviceworkers", "cachestorage"] },
    ]);
    expect(sess.clearCacheCalls).toBe(1);
  });

  it("converges rapid support flaps (unsupported -> supported -> unsupported -> supported) to Mode B and holds mid-flap ensure() until settled", async () => {
    const row = makeRemoteEntry({
      hostId: "host-flap",
      label: "Flap Host",
      kind: "personal",
      ownerId: "user-a",
      websocketUrl: "wss://relay.test/flap",
      publicKey: "a2V5LWZsYXA=",
    });
    const session = new FakeTunnelSessionPort(true, "supported", "unsupported");
    const networks = new RemoteNetworks({
      userId: () => "user-a",
      directory: {
        resolve: async () => row,
        peek: () => row,
      },
      openSession: () => session,
      closeGuests: async () => undefined,
      lookup: async () => [],
    });
    activeNetworks.push(networks);

    const first = await networks.ensure("host-flap");
    if (first.kind !== "ready") throw new Error("expected initial ready");
    expect(first.mode).toBe("direct");

    const clearEntered = Promise.withResolvers<void>();
    const clearGate = Promise.withResolvers<void>();
    state.clearHook = async (partition) => {
      if (partition !== first.partition) return;
      clearEntered.resolve();
      await clearGate.promise;
    };

    // Rapid flap while the first Mode A -> Mode B wipe is held pending.
    session.setReady(true, "supported", "supported");
    await clearEntered.promise;
    session.setReady(true, "supported", "unsupported");
    session.setReady(true, "supported", "supported");

    let ensureSettled = false;
    const midFlapEnsure = networks.ensure("host-flap").then((answer) => {
      ensureSettled = true;
      return answer;
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(ensureSettled).toBe(false);
    expect(
      networks.isHostEgressContained({
        userId: "user-a",
        hostId: "host-flap",
        hostSupportsEgressTunnel: true,
      }),
    ).toBe(false);

    state.clearHook = null;
    clearGate.resolve();
    const settled = await midFlapEnsure;
    if (settled.kind !== "ready") throw new Error("expected settled ready");
    expect(settled.mode).toBe("home-only");
    expect(networks.isPartitionEgressContained(settled.partition)).toBe(true);
    expect(
      networks.isSessionEgressContained(getOrCreateSession(settled.partition)),
    ).toBe(true);
    expect(
      networks.isHostEgressContained({
        userId: "user-a",
        hostId: "host-flap",
        hostSupportsEgressTunnel: true,
      }),
    ).toBe(true);

    const onDisk = JSON.parse(
      await readFile(browserRemotePartitionsFilePath(), "utf8"),
    ) as {
      readonly entries: ReadonlyArray<{
        readonly partition: string;
        readonly mode?: string;
      }>;
    };
    expect(
      onDisk.entries.find((e) => e.partition === settled.partition)?.mode,
    ).toBe("home-only");

    const port = proxyPortFromSession(settled.partition);
    const cred = networks.answerChallenge(makeProxyChallenge(port));
    if (cred === null || cred === "cancel") {
      throw new Error("expected credential");
    }
    const connPromise = connectSocket(port, "example.internal:443", cred);
    await vi.waitFor(() => expect(session.openedEgressStreams).toHaveLength(1));
    session.openedEgressStreams[0]?.emitAccept();
    const conn = await connPromise;
    expect(conn.head).toBe("HTTP/1.1 200 Connection Established");
    expect(state.directDials).toHaveLength(0);
    conn.socket.destroy();
  });

  it("serializes an immediate Mode B upgrade during initial createNetwork setProxy so persisted disk mode ends home-only", async () => {
    const row = makeRemoteEntry({
      hostId: "host-init-race",
      label: "Init Race Host",
      kind: "personal",
      ownerId: "user-a",
      websocketUrl: "wss://relay.test/init-race",
      publicKey: "a2V5LWluaXQ=",
    });
    const session = new FakeTunnelSessionPort(true, "supported", "unsupported");
    const setProxyEntered = Promise.withResolvers<void>();
    const setProxyGate = Promise.withResolvers<void>();
    const targetPartition = remotePartitionFor("user-a", "host-init-race");
    state.setProxyHook = async (partition) => {
      if (partition !== targetPartition) return;
      setProxyEntered.resolve();
      await setProxyGate.promise;
    };

    const networks = new RemoteNetworks({
      userId: () => "user-a",
      directory: {
        resolve: async () => row,
        peek: () => row,
      },
      openSession: () => session,
      closeGuests: async () => undefined,
      lookup: async () => [],
    });
    activeNetworks.push(networks);

    const ensuring = networks.ensure("host-init-race");
    await setProxyEntered.promise;
    const port = proxyPortFromSession(targetPartition);
    await vi.waitFor(() => {
      const cred = networks.answerChallenge(makeProxyChallenge(port));
      expect(cred).not.toBeNull();
      expect(cred).not.toBe("cancel");
    });

    // Support flips to Mode B while initial setProxy is still pending.
    session.setReady(true, "supported", "supported");
    state.setProxyHook = null;
    setProxyGate.resolve();

    const ans = await ensuring;
    if (ans.kind !== "ready") throw new Error("expected ready");
    expect(ans.mode).toBe("home-only");
    expect(networks.isPartitionEgressContained(ans.partition)).toBe(true);
    expect(
      networks.isHostEgressContained({
        userId: "user-a",
        hostId: "host-init-race",
        hostSupportsEgressTunnel: true,
      }),
    ).toBe(true);
    expect(getOrCreateSession(targetPartition).clearStorageDataOptions).toEqual(
      [{ storages: ["serviceworkers", "cachestorage"] }],
    );

    const onDisk = JSON.parse(
      await readFile(browserRemotePartitionsFilePath(), "utf8"),
    ) as {
      readonly entries: ReadonlyArray<{
        readonly partition: string;
        readonly mode?: string;
      }>;
    };
    expect(
      onDisk.entries.find((e) => e.partition === targetPartition)?.mode,
    ).toBe("home-only");
  });

  it("returns unavailable with all containment queries false when initial Mode B wipe fails, then recovers cleanly on retry ensure()", async () => {
    const row = makeRemoteEntry({
      hostId: "host-init-fail",
      label: "Init Fail Host",
      kind: "personal",
      ownerId: "user-a",
      websocketUrl: "wss://relay.test/init-fail",
      publicKey: "a2V5LWZhaWw=",
    });
    const session1 = new FakeTunnelSessionPort(true, "supported", "supported");
    const session2 = new FakeTunnelSessionPort(true, "supported", "supported");
    let openCalls = 0;
    const targetPartition = remotePartitionFor("user-a", "host-init-fail");
    state.clearHook = async (partition) => {
      if (partition === targetPartition) {
        throw new Error("initial wipe failed");
      }
    };

    const networks = new RemoteNetworks({
      userId: () => "user-a",
      directory: {
        resolve: async () => row,
        peek: () => row,
      },
      openSession: () => {
        openCalls += 1;
        return openCalls === 1 ? session1 : session2;
      },
      closeGuests: async () => undefined,
      lookup: async () => [],
    });
    activeNetworks.push(networks);

    const first = await networks.ensure("host-init-fail");
    expect(first).toEqual({ kind: "unavailable" });
    const failedPort = proxyPortFromSession(targetPartition);
    expect(networks.answerChallenge(makeProxyChallenge(failedPort))).toBeNull();
    expect(networks.isPartitionEgressContained(targetPartition)).toBe(false);
    expect(
      networks.isSessionEgressContained(getOrCreateSession(targetPartition)),
    ).toBe(false);
    expect(
      networks.isHostEgressContained({
        userId: "user-a",
        hostId: "host-init-fail",
        hostSupportsEgressTunnel: true,
      }),
    ).toBe(false);

    const diskAfterFail = JSON.parse(
      await readFile(browserRemotePartitionsFilePath(), "utf8"),
    ) as {
      readonly entries: ReadonlyArray<{
        readonly partition: string;
        readonly mode?: string;
      }>;
    };
    expect(
      diskAfterFail.entries.find((e) => e.partition === targetPartition)?.mode,
    ).toBeUndefined();

    // Retry ensure() once clearStorageData succeeds recovers cleanly to Mode B.
    state.clearHook = null;
    const retry = await networks.ensure("host-init-fail");
    if (retry.kind !== "ready") throw new Error("expected retry ready");
    expect(retry.mode).toBe("home-only");
    expect(networks.isPartitionEgressContained(retry.partition)).toBe(true);
    expect(
      networks.isSessionEgressContained(getOrCreateSession(retry.partition)),
    ).toBe(true);
    expect(
      networks.isHostEgressContained({
        userId: "user-a",
        hostId: "host-init-fail",
        hostSupportsEgressTunnel: true,
      }),
    ).toBe(true);

    const retryPort = proxyPortFromSession(retry.partition);
    expect(retryPort).not.toBe(failedPort);
    const cred = networks.answerChallenge(makeProxyChallenge(retryPort));
    if (cred === null || cred === "cancel") {
      throw new Error("expected retry credential");
    }
    const connPromise = connectSocket(retryPort, "example.internal:443", cred);
    await vi.waitFor(() =>
      expect(session2.openedEgressStreams).toHaveLength(1),
    );
    session2.openedEgressStreams[0]?.emitAccept();
    const conn = await connPromise;
    expect(conn.head).toBe("HTTP/1.1 200 Connection Established");
    conn.socket.destroy();
  });
});

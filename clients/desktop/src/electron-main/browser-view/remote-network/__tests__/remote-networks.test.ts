// @vitest-environment node
import {
  pqKeyWire,
  staticKeyHex,
} from "@traycer-clients/shared/test-fixtures/pq-public-keys";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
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
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type {
  ProxyCredential,
  ResolvedAddress,
} from "../remote-proxy-listener";
import { FakeTunnelSessionPort } from "./tunnel-test-helpers";

interface DirectDialCall {
  readonly host: string;
  readonly port: number;
}

type CertificateVerifyProc = (
  check: {
    readonly hostname: string;
    readonly certificate: { readonly data: string };
    readonly errorCode: number;
  },
  callback: (result: number) => void,
) => void;

interface FakeBrowserSession {
  readonly partition: string;
  readonly proxyConfigs: ProxyConfig[];
  clearStorageDataCalls: number;
  certificateChecks: number;
  setProxy(config: ProxyConfig): Promise<void>;
  certificateVerifyProc: CertificateVerifyProc | null;
  setCertificateVerifyProc(proc: CertificateVerifyProc): void;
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
  sessions: new Map<string, FakeBrowserSession>(),
  directDials: [] as DirectDialCall[],
  listenedPorts: [] as number[],
  clearHook: null as ((partition: string) => Promise<void>) | null,
  redirectDirectToPort: null as number | null,
  /** The next listener asking the OS for any port is handed this one. */
  forceNextListenPort: null as number | null,
  /**
   * Handed to every listener asking for any port while no server here holds
   * it, as an OS may hand back a port the moment it is free. Capped, so code
   * that keeps freeing it ends instead of hanging.
   */
  offerPortWhileFree: null as number | null,
  offersMade: 0,
  boundPorts: new Set<number>(),
  realConnect: null as ((opts: NetConnectOpts) => Socket) | null,
}));

function getOrCreateSession(partition: string): FakeBrowserSession {
  const existing = state.sessions.get(partition);
  if (existing !== undefined) return existing;
  const created: FakeBrowserSession = {
    partition,
    proxyConfigs: [],
    clearStorageDataCalls: 0,
    certificateChecks: 0,
    certificateVerifyProc: null,
    setCertificateVerifyProc: (proc) => {
      created.certificateChecks += 1;
      created.certificateVerifyProc = proc;
    },
    setProxy: async (config) => {
      created.proxyConfigs.push(config);
    },
    clearStorageData: async () => {
      created.clearStorageDataCalls += 1;
      if (state.clearHook !== null) await state.clearHook(partition);
    },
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
      const listen = server.listen.bind(server) as (
        ...args: unknown[]
      ) => Server;
      const close = server.close.bind(server) as (...args: unknown[]) => Server;
      Object.assign(server, {
        listen: (...args: unknown[]): Server => {
          const [first, ...rest] = args;
          if (
            typeof first === "object" &&
            first !== null &&
            "port" in first &&
            first.port === 0
          ) {
            const forced = state.forceNextListenPort;
            if (forced !== null) {
              state.forceNextListenPort = null;
              return listen({ ...first, port: forced }, ...rest);
            }
            const offered = state.offerPortWhileFree;
            if (
              offered !== null &&
              !state.boundPorts.has(offered) &&
              state.offersMade < 5
            ) {
              state.offersMade += 1;
              return listen({ ...first, port: offered }, ...rest);
            }
          }
          return listen(...args);
        },
        close: (...args: unknown[]): Server => {
          const addr = server.address();
          if (addr !== null && typeof addr !== "string") {
            state.boundPorts.delete(addr.port);
          }
          return close(...args);
        },
      });
      server.once("listening", () => {
        const addr = server.address();
        if (addr !== null && typeof addr !== "string") {
          state.listenedPorts.push(addr.port);
          state.boundPorts.add(addr.port);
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
  isDebugEnabled: () => false,
  sanitizeLogFields: (fields: unknown) => fields,
}));

vi.mock("../../browser-session", () => ({
  ensureBrowserViewSessionForPartition: (partition: string) =>
    getOrCreateSession(partition),
}));

import { createServer as createRawServer } from "node:net";
import {
  applyHostKeyPins,
  clearHostKeyPinStore,
} from "@traycer-clients/shared/host-client/host-key-pin";
import {
  hostListResultForOwner,
  verifiedDirectory,
} from "../../../browser-sessions/__tests__/browser-sessions-stream-fixture";
import { createBrowserSessionsHostDirectory } from "../../../browser-sessions/browser-sessions-transport";
import type { HostListFetchResult } from "@traycer-clients/shared/host-client/remote-fetcher";
import { ensureBrowserViewSessionForPartition } from "../../browser-session";
import {
  initBrowserSavedLogins,
  setBrowserSavedLoginsEnabled,
} from "../../storage/browser-saved-logins";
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
    owner: { kind: "user", id: options.ownerId },
    ...(options.kind === "sandbox"
      ? { sandboxState: "awake", sandboxFrozen: false, profile: "agent" }
      : {}),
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
    state.userDataDir = await mkdtemp(join(tmpdir(), "remote-networks-"));
    state.sessions.clear();
    state.directDials.length = 0;
    state.listenedPorts.length = 0;
    state.clearHook = null;
    state.redirectDirectToPort = null;
    state.forceNextListenPort = null;
    state.offerPortWhileFree = null;
    state.offersMade = 0;
    state.boundPorts.clear();
    await initBrowserSavedLogins(join(state.userDataDir, "logins.json"));
    await initRemotePartitionStore(browserRemotePartitionsFilePath());
  });

  afterEach(async () => {
    state.clearHook = null;
    clearHostKeyPinStore();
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
    const sessionA = new FakeTunnelSessionPort(true, "supported");
    const sessionB = new FakeTunnelSessionPort(true, "supported");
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
      fetchTrustAnchor: async () => null,
      onPartitionDelta: () => false,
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
    // Its account is still the signed-in one: the person still wants those
    // tabs, so their homes are told once the partition is wiped.
    expect(closeGuests).toHaveBeenCalledWith(
      ensureBrowserViewSessionForPartition(ansA.partition),
      true,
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

    // Removed once its account is signed out: nobody here wants those tabs
    // placed again, so their homes are not told.
    await networks.removePartition(ansB.partition);
    expect(closeGuests).toHaveBeenLastCalledWith(
      ensureBrowserViewSessionForPartition(ansB.partition),
      false,
    );
  });

  it("enforces a computer as direct and a sandbox as via-home, keeping local loopback silent", async () => {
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
    const sessionP = new FakeTunnelSessionPort(true, "supported");
    const sessionS = new FakeTunnelSessionPort(true, "supported");
    sessionS.egress = "supported";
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
      fetchTrustAnchor: async () => null,
      onPartitionDelta: () => false,
    });
    activeNetworks.push(networks);

    const ansP = await networks.ensure("host-personal");
    const ansS = await networks.ensure("host-sandbox");
    if (ansP.kind !== "ready" || ansS.kind !== "ready") {
      throw new Error("expected ready");
    }
    expect(ansP.mode).toBe("direct");
    expect(ansS.mode).toBe("via-home");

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

    const siteS = connectSocket(portS, "example.com:443", credS);
    await vi.waitFor(() => {
      expect(sessionS.openedEgressStreams).toHaveLength(1);
    });
    sessionS.openedEgressStreams[0]?.emitAccept();
    const connSiteS = await siteS;
    expect(connSiteS.head).toBe("HTTP/1.1 200 Connection Established");
    expect(lookup).not.toHaveBeenCalled();
    expect(state.directDials).toHaveLength(0);
    connSiteS.socket.destroy();

    const directP = await connectSocket(portP, "example.com:443", credP);
    expect(directP.head).toBe("HTTP/1.1 200 Connection Established");
    expect(lookup).toHaveBeenCalledWith("example.com");
    expect(state.directDials).toEqual([{ host: "203.0.113.5", port: 443 }]);
    directP.socket.destroy();
  });

  const SCOPES = [["shared"], ["isolated"]] as const;
  type Scope = (typeof SCOPES)[number][0];

  function modeRig(kind: "personal" | "sandbox") {
    const row = makeRemoteEntry({
      hostId: "host-a",
      label: "Machine A",
      kind,
      ownerId: "user-a",
      websocketUrl: "wss://relay.test/a",
      publicKey: "a2V5LWE=",
    });
    const sessions = [
      new FakeTunnelSessionPort(true, "supported"),
      new FakeTunnelSessionPort(true, "supported"),
    ] as const;
    let opened = 0;
    const networks = new RemoteNetworks({
      userId: () => "user-a",
      directory: { resolve: async () => row, peek: () => row },
      openSession: () => sessions[opened++] ?? null,
      closeGuests: async () => undefined,
      lookup: async () => [],
      fetchTrustAnchor: async () => null,
      onPartitionDelta: () => false,
    });
    activeNetworks.push(networks);
    const ensure = (scope: Scope) =>
      scope === "shared"
        ? networks.ensure("host-a")
        : networks.ensureIsolated("host-a", "sess-1");
    return { sessions, ensure };
  }

  it.each(SCOPES)(
    "gives a sandbox without page egress no network at all, in a %s session",
    async (scope) => {
      const { ensure } = modeRig("sandbox");

      expect(await ensure(scope)).toEqual({ kind: "unsupported" });
      expect(
        [...state.sessions.values()].flatMap((sess) => sess.proxyConfigs),
      ).toEqual([]);
      expect(remotePartitionsOfUser("user-a")).toEqual([]);
    },
  );

  it.each(SCOPES)(
    "puts a sandbox with page egress in via-home with a certificate check, in a %s session",
    async (scope) => {
      const { sessions, ensure } = modeRig("sandbox");
      sessions[0].egress = "supported";

      const answer = await ensure(scope);

      if (answer.kind !== "ready") throw new Error("expected ready");
      expect(answer.mode).toBe("via-home");
      expect(getOrCreateSession(answer.partition).certificateChecks).toBe(1);
    },
  );

  describe("the certificate of a machine that changes hands", () => {
    const AUTHORITY_INVALID = -202;
    const ACCEPT = 0;
    const USE_CHROMIUM_RESULT = -3;
    let certificate: string;
    let directory: string;

    beforeAll(() => {
      directory = mkdtempSync(join(tmpdir(), "remote-networks-cert-"));
      execFileSync(
        "openssl",
        [
          "req",
          "-x509",
          "-newkey",
          "ec",
          "-pkeyopt",
          "ec_paramgen_curve:prime256v1",
          "-nodes",
          "-days",
          "36500",
          "-subj",
          "/CN=Machine A",
          "-addext",
          "subjectAltName=DNS:site.example",
          "-keyout",
          join(directory, "key.pem"),
          "-out",
          join(directory, "cert.pem"),
        ],
        { stdio: "ignore" },
      );
      certificate = readFileSync(join(directory, "cert.pem"), "utf8");
    });

    afterAll(() => {
      rmSync(directory, { recursive: true, force: true });
    });

    async function viaHomeOf(owner: string) {
      let row: RemoteHostDirectoryEntry | null = makeRemoteEntry({
        hostId: "host-a",
        label: "Machine A",
        kind: "personal",
        ownerId: owner,
        websocketUrl: "wss://relay.test/a",
        publicKey: "a2V5LWE=",
      });
      const session = new FakeTunnelSessionPort(true, "supported");
      session.egress = "supported";
      const fetchTrustAnchor = vi
        .fn<(hostId: string) => Promise<string | null>>()
        .mockResolvedValueOnce(certificate)
        .mockResolvedValue(null);
      const networks = new RemoteNetworks({
        userId: () => owner,
        directory: { resolve: async () => row, peek: () => row },
        openSession: () => session,
        closeGuests: async () => undefined,
        lookup: async () => [],
        fetchTrustAnchor,
        onPartitionDelta: () => false,
      });
      activeNetworks.push(networks);
      const answer = await networks.ensure("host-a");
      if (answer.kind !== "ready") throw new Error("expected ready");
      const verify = getOrCreateSession(answer.partition).certificateVerifyProc;
      if (verify === null) throw new Error("no certificate check");
      const ask = () =>
        new Promise<number>((resolve) => {
          verify(
            {
              hostname: "site.example",
              certificate: { data: certificate },
              errorCode: AUTHORITY_INVALID,
            },
            resolve,
          );
        });
      await expect(ask()).resolves.toBe(ACCEPT);
      return {
        networks,
        ask,
        fetchTrustAnchor,
        setRow: (next: RemoteHostDirectoryEntry | null) => {
          row = next;
        },
      };
    }

    it.each([
      [
        "another owner on the row",
        makeRemoteEntry({
          hostId: "host-a",
          label: "Machine A",
          kind: "personal",
          ownerId: "user-b",
          websocketUrl: "wss://relay.test/a",
          publicKey: "a2V5LWE=",
        }),
      ],
      ["no row", null],
    ])("drops it when a completed list read has %s", async (_label, next) => {
      const rig = await viaHomeOf("user-a");

      rig.setRow(next);
      rig.networks.followDirectory();

      await expect(rig.ask()).resolves.toBe(USE_CHROMIUM_RESULT);
      expect(rig.fetchTrustAnchor).toHaveBeenCalledTimes(2);
    });

    it("keeps it, with no second read, when the same owner is still on the row", async () => {
      const rig = await viaHomeOf("user-a");

      rig.setRow(
        makeRemoteEntry({
          hostId: "host-a",
          label: "Renamed",
          kind: "personal",
          ownerId: "user-a",
          websocketUrl: "wss://relay.test/a",
          publicKey: "a2V5LWE=",
        }),
      );
      rig.networks.followDirectory();

      await expect(rig.ask()).resolves.toBe(ACCEPT);
      expect(rig.fetchTrustAnchor).toHaveBeenCalledTimes(1);
    });
  });

  it.each(SCOPES)(
    "leaves a computer without page egress direct with no certificate check, in a %s session",
    async (scope) => {
      const { ensure } = modeRig("personal");

      const answer = await ensure(scope);

      if (answer.kind !== "ready") throw new Error("expected ready");
      expect(answer.mode).toBe("direct");
      expect(getOrCreateSession(answer.partition).certificateChecks).toBe(0);
    },
  );

  it.each(SCOPES)(
    "gives a computer a new listener when its streams changed between two runs, in a %s session",
    async (scope) => {
      const { sessions, ensure } = modeRig("personal");
      sessions[1].egress = "supported";
      const first = await ensure(scope);
      if (first.kind !== "ready") throw new Error("expected ready");
      const firstPort = proxyPortFromSession(first.partition);

      sessions[0].emitClosed(true);
      const second = await ensure(scope);

      if (second.kind !== "ready") throw new Error("expected ready");
      expect(second.mode).toBe("via-home");
      expect(second.partition).toBe(first.partition);
      expect(proxyPortFromSession(second.partition)).not.toBe(firstPort);
    },
  );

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
    const sessionA = new FakeTunnelSessionPort(true, "supported");
    const sessionB = new FakeTunnelSessionPort(true, "supported");
    const sessionB2 = new FakeTunnelSessionPort(true, "supported");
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
      fetchTrustAnchor: async () => null,
      onPartitionDelta: () => false,
    });
    activeNetworks.push(networks);

    const ansA = await networks.ensure("host-a");
    if (ansA.kind !== "ready") throw new Error("expected A");
    const portA = proxyPortFromSession(ansA.partition);
    const credA = networks.answerChallenge(makeProxyChallenge(portA));
    if (!credA || credA === "cancel") throw new Error("expected A credential");
    const connAPromise = connectSocket(portA, "localhost:5173", credA);
    await vi.waitFor(() => expect(sessionA.openedStreams).toHaveLength(1));
    sessionA.openedStreams[0]?.emitAccept();
    const connA = await connAPromise;

    activeUser = "user-b";
    const ansB = await networks.ensure("host-b");
    if (ansB.kind !== "ready") throw new Error("expected B");
    const portB = proxyPortFromSession(ansB.partition);
    const credB = networks.answerChallenge(makeProxyChallenge(portB));
    if (!credB || credB === "cancel") throw new Error("expected B credential");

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
      openSession: () => new FakeTunnelSessionPort(true, "supported"),
      closeGuests: async () => undefined,
      lookup: async () => [],
      fetchTrustAnchor: async () => null,
      onPartitionDelta: () => false,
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
    const session1 = new FakeTunnelSessionPort(true, "supported");
    const session2 = new FakeTunnelSessionPort(false, "unknown");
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
      fetchTrustAnchor: async () => null,
      onPartitionDelta: () => false,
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
    session2.setReady(true, "supported");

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
    const session = new FakeTunnelSessionPort(true, "supported");
    const networks = new RemoteNetworks({
      userId: () => activeUser,
      directory: {
        resolve: async () => row,
        peek: () => row,
      },
      openSession: () => session,
      closeGuests: async () => undefined,
      lookup: async () => [],
      fetchTrustAnchor: async () => null,
      onPartitionDelta: () => false,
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
    let answer: unknown;
    let boundPort: number | undefined;
    try {
      await vi.waitFor(() => expect(holdRef.release).not.toBeNull());

      const ensuring = networks.ensure("host-a");
      await vi.waitFor(() => expect(state.listenedPorts).toHaveLength(1));
      boundPort = state.listenedPorts[0];
      if (boundPort === undefined) throw new Error("expected bound port");

      activeUser = null;
      state.clearHook = null;
      const release = holdRef.release;
      if (release === null) throw new Error("expected hold release");
      release();

      [answer] = await Promise.all([ensuring, holdClear]);
    } finally {
      // Whatever failed above, the held clear is released and joined: the
      // teardown's own removal queues behind it on the index chain.
      state.clearHook = null;
      holdRef.release?.();
      await holdClear.catch(() => undefined);
    }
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
    const session1 = new FakeTunnelSessionPort(true, "supported");
    session1.egress = "supported";
    const session2 = new FakeTunnelSessionPort(false, "unknown");
    const session3 = new FakeTunnelSessionPort(false, "unknown");
    const sessions = [
      session1,
      session2,
      session3,
      new FakeTunnelSessionPort(true, "supported"),
    ];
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
      fetchTrustAnchor: async () => null,
      onPartitionDelta: () => false,
    });
    activeNetworks.push(networks);

    const first = await networks.ensure("host-a");
    if (first.kind !== "ready") throw new Error("expected sandbox ready");
    expect(first.mode).toBe("via-home");
    const port1 = proxyPortFromSession(first.partition);

    session1.emitClosed(true);
    const removedAttempt = networks.ensure("host-a");
    await vi.waitFor(() => expect(openCalls).toBe(2));
    currentRow = null;
    session2.setReady(true, "supported");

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
    session3.setReady(true, "supported");

    const flipped = await modeChangedAttempt;
    if (flipped.kind !== "ready") throw new Error("expected flipped ready");
    expect(flipped.mode).toBe("direct");
    expect(proxyPortFromSession(flipped.partition)).not.toBe(port1);
  });

  describe("the registration that opened the browser link", () => {
    const base = {
      ...makeRemoteEntry({
        hostId: "home",
        label: "Home",
        kind: "personal",
        ownerId: "user-a",
        websocketUrl: "wss://relay.test/home",
        publicKey: staticKeyHex("browser-home"),
      }),
      pqPublicKey: pqKeyWire("browser-7"),
      registrationRevision: "7",
    };
    function setup(first: FakeTunnelSessionPort) {
      const winner = new FakeTunnelSessionPort(true, "supported");
      winner.egress = "supported";
      let row: RemoteHostDirectoryEntry = base;
      const open = vi.fn().mockReturnValueOnce(first).mockReturnValue(winner);
      const networks = new RemoteNetworks({
        userId: () => "user-a",
        directory: { resolve: async () => row, peek: () => row },
        openSession: open,
        closeGuests: async () => undefined,
        lookup: async () => [],
        fetchTrustAnchor: async () => null,
        onPartitionDelta: () => false,
      });
      activeNetworks.push(networks);
      return {
        networks,
        open,
        winner,
        change(next: RemoteHostDirectoryEntry) {
          row = next;
          networks.followDirectory();
        },
      };
    }

    it.each(["supported", "unsupported", "closed"] as const)(
      "ignores %s from an obsolete probe before choosing the page route",
      async (reply) => {
        const prior = new FakeTunnelSessionPort(false, "unknown");
        const { networks, open, winner, change } = setup(prior);
        const pending = networks.ensure("home");
        await vi.waitFor(() => expect(open).toHaveBeenCalledOnce());
        change({
          ...base,
          pqPublicKey: pqKeyWire("browser-12"),
          registrationRevision: "12",
        });
        if (reply === "closed") prior.emitClosed(true);
        else prior.setReady(true, reply);
        expect(await pending).toMatchObject({
          kind: "ready",
          mode: "via-home",
        });
        expect(prior.closeCalls).toBe(1);
        expect(open).toHaveBeenCalledTimes(2);
        expect(winner.closeCalls).toBe(0);
      },
    );

    it("keeps the replacement socket opened before proxy completion", async () => {
      const prior = new FakeTunnelSessionPort(true, "supported");
      prior.egress = "supported";
      const { networks, open, winner, change } = setup(prior);
      const last = new FakeTunnelSessionPort(true, "supported");
      last.egress = "supported";
      open.mockReturnValueOnce(winner).mockReturnValue(last);
      const session = getOrCreateSession(remotePartitionFor("user-a", "home"));
      const proxySet = Promise.withResolvers<void>();
      session.setProxy = async (config) => {
        session.proxyConfigs.push(config);
        await proxySet.promise;
      };
      const pending = networks.ensure("home");
      await vi.waitFor(() => expect(session.proxyConfigs).toHaveLength(1));
      change({ ...base, registrationRevision: "12" });
      const port = proxyPortFromSession(remotePartitionFor("user-a", "home"));
      const credential = networks.answerChallenge(makeProxyChallenge(port));
      if (!credential || credential === "cancel")
        throw new Error("expected credential");
      const fresh = connectSocket(port, "localhost:8080", credential);
      await vi.waitFor(() => expect(winner.openedStreams).toHaveLength(1));
      winner.openedStreams[0]?.emitAccept();
      const socket = await fresh;
      proxySet.resolve();
      await pending;
      socket.socket.destroy();
      expect.soft(open).toHaveBeenCalledTimes(2);
      expect(winner.closeCalls).toBe(0);
    });

    it("probes again when the computer registers again while the proxy is set", async () => {
      const prior = new FakeTunnelSessionPort(true, "supported");
      prior.egress = "supported";
      const { networks, open, winner, change } = setup(prior);
      const session = getOrCreateSession(remotePartitionFor("user-a", "home"));
      const proxySet = Promise.withResolvers<void>();
      session.setProxy = async (config) => {
        session.proxyConfigs.push(config);
        await proxySet.promise;
      };
      const pending = networks.ensure("home");
      await vi.waitFor(() => expect(session.proxyConfigs).toHaveLength(1));
      change({ ...base, registrationRevision: "12" });
      proxySet.resolve();
      expect(await pending).toMatchObject({ kind: "ready", mode: "via-home" });
      expect(prior.closeCalls).toBe(1);
      expect(open).toHaveBeenCalledTimes(2);
      expect(winner.closeCalls).toBe(0);
    });

    it("fails only a new connection while the listing is withheld", async () => {
      const prior = new FakeTunnelSessionPort(true, "supported");
      prior.egress = "supported";
      const listing = hostListResultForOwner("home", {
        kind: "user",
        id: "user-a",
      });
      if (listing.kind !== "ok") throw new Error("expected listing");
      const duplicate = {
        kind: "ok",
        response: {
          hosts: [...listing.response.hosts, ...listing.response.hosts],
        },
      };
      const directory = createBrowserSessionsHostDirectory({
        authnBaseUrl: () => "https://authn.test",
        relayBaseUrl: "wss://relay.test/attach",
        localHost: () => null,
        login: verifiedDirectory("user-a", () => "bearer"),
        listRegisteredHosts: vi
          .fn()
          .mockResolvedValueOnce(listing)
          .mockResolvedValueOnce(duplicate),
        now: () => 1,
      });
      const networks = new RemoteNetworks({
        userId: () => "user-a",
        directory,
        openSession: vi.fn().mockReturnValueOnce(prior).mockReturnValue(null),
        closeGuests: async () => undefined,
        lookup: async () => [],
        fetchTrustAnchor: async () => null,
        onPartitionDelta: () => false,
      });
      activeNetworks.push(networks);
      directory.subscribe(() => networks.followDirectory());
      const answer = await networks.ensure("home");
      if (answer.kind !== "ready") throw new Error("expected ready");
      const port = proxyPortFromSession(answer.partition);
      const credential = networks.answerChallenge(makeProxyChallenge(port));
      if (!credential || credential === "cancel")
        throw new Error("expected credential");
      const connecting = [
        connectSocket(port, "localhost:8080", credential),
        connectSocket(port, "example.com:443", credential),
      ];
      await vi.waitFor(() =>
        expect([
          prior.openedStreams.length,
          prior.openedEgressStreams.length,
        ]).toEqual([1, 1]),
      );
      prior.openedStreams[0]?.emitAccept();
      prior.openedEgressStreams[0]?.emitAccept();
      const connections = await Promise.all(connecting);
      directory.invalidate("home");
      await directory.resolve("home");
      expect(directory.peek("home")).toBeNull();
      expect(prior.closeCalls).toBe(0);
      const fresh = await connectSocket(port, "example.com:443", credential);
      fresh.socket.destroy();
      for (const c of connections) c.socket.destroy();
      expect(prior.closeCalls).toBe(0);
    });

    /** One page open before the computer's first post-quantum key, which another reader then commits. */
    async function firstKeyUnderOnePage(afterKey: HostListFetchResult | null) {
      const first = new FakeTunnelSessionPort(true, "supported");
      first.egress = "supported";
      const hybrid = new FakeTunnelSessionPort(true, "supported");
      hybrid.egress = "supported";
      const keyless = hostListResultForOwner("home", {
        kind: "user",
        id: "user-a",
      });
      if (keyless.kind !== "ok") throw new Error("expected listing");
      const pqPublicKey = pqKeyWire("browser-first");
      const keyed: HostListFetchResult = {
        ...keyless,
        response: {
          hosts: keyless.response.hosts.map((host) => ({
            ...host,
            pqPublicKey,
          })),
        },
      };
      const list = vi
        .fn<() => Promise<HostListFetchResult>>()
        .mockResolvedValueOnce(keyless)
        .mockResolvedValue(afterKey ?? keyed);
      const directory = createBrowserSessionsHostDirectory({
        authnBaseUrl: () => "https://authn.test",
        relayBaseUrl: "wss://relay.test/attach",
        localHost: () => null,
        login: verifiedDirectory("user-a", () => "bearer"),
        listRegisteredHosts: list,
        now: () => 1,
      });
      const open = vi
        .fn<(target: RemoteHostDirectoryEntry) => FakeTunnelSessionPort>()
        .mockReturnValueOnce(first)
        .mockReturnValue(hybrid);
      const networks = new RemoteNetworks({
        userId: () => "user-a",
        directory,
        openSession: open,
        closeGuests: async () => undefined,
        lookup: async () => [],
        fetchTrustAnchor: async () => null,
        onPartitionDelta: () => false,
      });
      activeNetworks.push(networks);
      directory.subscribe(() => networks.followDirectory());
      const answer = await networks.ensure("home");
      if (answer.kind !== "ready") throw new Error("expected ready");
      const port = proxyPortFromSession(answer.partition);
      const credential = networks.answerChallenge(makeProxyChallenge(port));
      if (!credential || credential === "cancel")
        throw new Error("expected credential");
      const connect = (address: string) =>
        connectSocket(port, address, credential);
      const opening = connect("localhost:8080");
      await vi.waitFor(() => expect(first.openedStreams).toHaveLength(1));
      first.openedStreams[0]?.emitAccept();
      const page = await opening;
      await applyHostKeyPins(keyed.response.hosts);
      expect(directory.peek("home")).toBeNull();
      expect(first.closeCalls).toBe(0);
      return { first, hybrid, pqPublicKey, list, open, connect, page };
    }

    it("opens a new page beside the old one after the computer's first post-quantum key", async () => {
      const { first, hybrid, pqPublicKey, list, open, connect, page } =
        await firstKeyUnderOnePage(null);

      const next = connect("localhost:8081");
      await vi.waitFor(() => expect(hybrid.openedStreams).toHaveLength(1));
      hybrid.openedStreams[0]?.emitAccept();
      const second = await next;
      expect(second.head).toContain("200");
      expect(list).toHaveBeenCalledTimes(2);
      expect(open.mock.calls.map(([target]) => target.pqPublicKey)).toEqual([
        null,
        pqPublicKey,
      ]);
      expect(first.openedStreams).toHaveLength(1);
      expect(page.socket.destroyed).toBe(false);
      expect(first.closeCalls).toBe(0);

      page.socket.destroy();
      first.openedStreams[0]?.emitEnd();
      first.openedStreams[0]?.emitFinished();
      await vi.waitFor(() => expect(first.closeCalls).toBe(1));
      expect(second.socket.destroyed).toBe(false);
      expect(hybrid.closeCalls).toBe(0);
      second.socket.destroy();
    });

    it("keeps the new page when the old session resets its own after the first post-quantum key", async () => {
      const { first, hybrid, connect, page } = await firstKeyUnderOnePage(null);
      const next = connect("localhost:8081");
      await vi.waitFor(() => expect(hybrid.openedStreams).toHaveLength(1));
      hybrid.openedStreams[0]?.emitAccept();
      const second = await next;

      const ended = new Promise<void>((resolve) => {
        page.socket.once("close", () => resolve());
      });
      page.socket.on("error", () => undefined);
      first.openedStreams[0]?.emitFatal(LOOPBACK_NOT_ADMITTED_CODE, "late");
      await ended;

      expect(first.closeCalls).toBe(1);
      expect(hybrid.closeCalls).toBe(0);
      expect(second.socket.destroyed).toBe(false);
      second.socket.destroy();
    });

    it("fails only the new page when the read after the first post-quantum key fails", async () => {
      const { first, list, open, connect, page } = await firstKeyUnderOnePage({
        kind: "network-error",
      });
      for (const address of ["localhost:8081", "localhost:8082"]) {
        const next = await connect(address);
        expect(next.head).not.toContain("200");
        next.socket.destroy();
      }
      expect(list).toHaveBeenCalledTimes(2);
      expect(open).toHaveBeenCalledTimes(1);
      expect(first.closeCalls).toBe(0);
      expect(page.socket.destroyed).toBe(false);
      page.socket.destroy();
    });

    it("drops loopback and page traffic once on a revision-only change", async () => {
      const prior = new FakeTunnelSessionPort(true, "supported");
      prior.egress = "supported";
      const { networks, winner, change } = setup(prior);
      const answer = await networks.ensure("home");
      if (answer.kind !== "ready") throw new Error("expected ready");
      const port = proxyPortFromSession(answer.partition);
      const credential = networks.answerChallenge(makeProxyChallenge(port));
      if (!credential || credential === "cancel")
        throw new Error("expected credential");
      const connecting = [
        connectSocket(port, "localhost:8080", credential),
        connectSocket(port, "example.com:443", credential),
      ];
      await vi.waitFor(() =>
        expect([
          prior.openedStreams.length,
          prior.openedEgressStreams.length,
        ]).toEqual([1, 1]),
      );
      prior.openedStreams[0]?.emitAccept();
      prior.openedEgressStreams[0]?.emitAccept();
      const connections = await Promise.all(connecting);
      const replacement = { ...base, registrationRevision: "12" };
      change(replacement);
      expect(prior.closeCalls).toBe(1);
      await Promise.all(connections.map((c) => c.closed));
      const next = connectSocket(port, "localhost:8080", credential);
      await vi.waitFor(() => expect(winner.openedStreams).toHaveLength(1));
      change(replacement);
      prior.emitClosed(true);
      winner.openedStreams[0]?.emitAccept();
      (await next).socket.destroy();
      expect(winner.closeCalls).toBe(0);
    });
  });

  it("drops a session opened with a relay key the directory rotated during the probe, and probes the new key before use", async () => {
    let currentRow: HostDirectoryEntry = makeRemoteEntry({
      hostId: "host-a",
      label: "Home A",
      kind: "personal",
      ownerId: "user-a",
      websocketUrl: "wss://relay.test/a",
      publicKey: "a2V5LW9sZA==",
    });
    const opened: {
      readonly publicKey: string;
      readonly port: FakeTunnelSessionPort;
    }[] = [];
    const networks = new RemoteNetworks({
      userId: () => "user-a",
      directory: {
        resolve: async () => currentRow,
        peek: () => currentRow,
      },
      openSession: (target) => {
        const port = opened.length
          ? new FakeTunnelSessionPort(true, "supported")
          : new FakeTunnelSessionPort(false, "unknown");
        opened.push({ publicKey: target.publicKey, port });
        return port;
      },
      closeGuests: async () => undefined,
      lookup: async () => [],
      fetchTrustAnchor: async () => null,
      onPartitionDelta: () => false,
    });
    activeNetworks.push(networks);

    const attempt = networks.ensure("host-a");
    await vi.waitFor(() => expect(opened).toHaveLength(1));
    // The key rotates while the probe is waiting, and the refresh that
    // carries it finds no network to follow yet.
    currentRow = makeRemoteEntry({
      hostId: "host-a",
      label: "Home A",
      kind: "personal",
      ownerId: "user-a",
      websocketUrl: "wss://relay.test/a",
      publicKey: "a2V5LW5ldw==",
    });
    networks.followDirectory();
    const probed = opened[0];
    if (probed === undefined) throw new Error("expected the probe's session");
    probed.port.setReady(true, "supported");

    const answer = await attempt;
    if (answer.kind !== "ready") throw new Error("expected ready");
    expect(probed.publicKey).toBe("a2V5LW9sZA==");
    expect(probed.port.isClosed()).toBe(true);

    // A later refresh with the same key changes nothing more.
    networks.followDirectory();
    expect(opened).toHaveLength(2);
    expect(opened[1]?.publicKey).toBe("a2V5LW5ldw==");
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
    const tunnelSession = new FakeTunnelSessionPort(true, "supported");
    const networks = new RemoteNetworks({
      userId: () => "user-a",
      directory: {
        resolve: async () => row,
        peek: () => row,
      },
      openSession: () => tunnelSession,
      closeGuests: async () => undefined,
      lookup: async () => [],
      fetchTrustAnchor: async () => null,
      onPartitionDelta: () => false,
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
    const closeGuests = vi.fn(async () => undefined);
    const row = makeRemoteEntry({
      hostId: "host-a",
      label: "Personal A",
      kind: "personal",
      ownerId: "user-a",
      websocketUrl: "wss://relay.test/a",
      publicKey: "a2V5LWE=",
    });
    let sessionsOpened = 0;
    const networks = new RemoteNetworks({
      userId: () => "user-a",
      directory: {
        resolve: async () => row,
        peek: () => row,
      },
      openSession: () => {
        sessionsOpened += 1;
        return new FakeTunnelSessionPort(true, "supported");
      },
      closeGuests,
      lookup: async () => [],
      fetchTrustAnchor: async () => null,
      onPartitionDelta: () => false,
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
    // Released after its last tab closed: whatever it closes is nobody's to
    // place again, and no wiped hook follows to report it.
    expect(closeGuests).toHaveBeenCalledWith(
      ensureBrowserViewSessionForPartition(iso1.partition),
      false,
    );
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

    // Opening the probe's session is the first thing a re-ensure does past
    // the release barrier. Without the barrier it is reached within one
    // macrotask, while the clear is still held; with it, not until the clear
    // is done.
    const openedBeforeReEnsure = sessionsOpened;
    let reEnsuredSettled = false;
    const reEnsuring = networks
      .ensureIsolated("host-a", "sess-1")
      .then((answer) => {
        reEnsuredSettled = true;
        return answer;
      });
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 25);
    });
    expect(sessionsOpened).toBe(openedBeforeReEnsure);
    expect(reEnsuredSettled).toBe(false);

    state.clearHook = null;
    clearGate.resolve();
    await releasing;
    await vi.waitFor(() =>
      expect(sessionsOpened).toBe(openedBeforeReEnsure + 1),
    );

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
      openSession: () => new FakeTunnelSessionPort(true, "supported"),
      closeGuests: async () => undefined,
      lookup: async () => [],
      fetchTrustAnchor: async () => null,
      onPartitionDelta: () => false,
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

  it("starts again on the in-memory partition, recording nothing on disk, when saving logins is turned off during the probe", async () => {
    await setBrowserSavedLoginsEnabled(true);
    const row = makeRemoteEntry({
      hostId: "host-a",
      label: "Home A",
      kind: "personal",
      ownerId: "user-a",
      websocketUrl: "wss://relay.test/a",
      publicKey: "a2V5LWE=",
    });
    const probing = new FakeTunnelSessionPort(false, "unknown");
    const opened: FakeTunnelSessionPort[] = [];
    const networks = new RemoteNetworks({
      userId: () => "user-a",
      directory: {
        resolve: async () => row,
        peek: () => row,
      },
      openSession: () => {
        const next =
          opened.length === 0
            ? probing
            : new FakeTunnelSessionPort(true, "supported");
        opened.push(next);
        return next;
      },
      closeGuests: async () => undefined,
      lookup: async () => [],
      fetchTrustAnchor: async () => null,
      onPartitionDelta: () => false,
    });
    activeNetworks.push(networks);
    const persisted = remotePartitionFor("user-a", "host-a");

    const ensuring = networks.ensure("host-a");
    await vi.waitFor(() => expect(opened).toHaveLength(1));
    // Settings turns saving off before anything is recorded.
    await setBrowserSavedLoginsEnabled(false);
    probing.setReady(true, "supported");

    const answer = await ensuring;
    const inMemory = remotePartitionFor("user-a", "host-a");
    expect(inMemory).not.toBe(persisted);
    expect(answer).toMatchObject({ kind: "ready", partition: inMemory });
    expect(remotePartitionsOfUser("user-a")).toEqual([inMemory]);
    expect(state.sessions.get(persisted)?.proxyConfigs ?? []).toEqual([]);
  });

  it("retires the persisted network it built, keeping its partition on disk, and starts again in memory when saving logins is turned off while the proxy is set", async () => {
    await setBrowserSavedLoginsEnabled(true);
    const row = makeRemoteEntry({
      hostId: "host-a",
      label: "Home A",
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
      openSession: () => new FakeTunnelSessionPort(true, "supported"),
      closeGuests: async () => undefined,
      lookup: async () => [],
      fetchTrustAnchor: async () => null,
      onPartitionDelta: () => false,
    });
    activeNetworks.push(networks);
    const persisted = remotePartitionFor("user-a", "host-a");
    const persistedSession = getOrCreateSession(persisted);
    const proxySet = Promise.withResolvers<void>();
    persistedSession.setProxy = async (config) => {
      persistedSession.proxyConfigs.push(config);
      await proxySet.promise;
    };

    const ensuring = networks.ensure("host-a");
    await vi.waitFor(() =>
      expect(persistedSession.proxyConfigs).toHaveLength(1),
    );
    const persistedPort = proxyPortFromSession(persisted);
    expect(remotePartitionsOfUser("user-a")).toEqual([persisted]);
    // Settings turns saving off while the persisted network is still coming up.
    await setBrowserSavedLoginsEnabled(false);
    proxySet.resolve();

    const answer = await ensuring;
    const inMemory = remotePartitionFor("user-a", "host-a");
    expect(answer).toMatchObject({ kind: "ready", partition: inMemory });
    expect(networks.answerChallenge(makeProxyChallenge(persistedPort))).toBe(
      null,
    );
    // The persisted partition stays on disk with what it holds, unused, as
    // turning saving off leaves every one, for turning it on to bring back.
    expect(persistedSession.clearStorageDataCalls).toBe(0);
    const onDisk = JSON.parse(
      await readFile(browserRemotePartitionsFilePath(), "utf8"),
    ) as { readonly entries: ReadonlyArray<{ readonly partition: string }> };
    expect(onDisk.entries.map((entry) => entry.partition)).toEqual([persisted]);
    expect(remotePartitionsOfUser("user-a")).toEqual([persisted, inMemory]);
  });

  it("ends a home network the saved-logins toggle left, releasing its hold on main's session and keeping its jar, and builds it again when saving comes back", async () => {
    await setBrowserSavedLoginsEnabled(true);
    const row = makeRemoteEntry({
      hostId: "host-a",
      label: "Home A",
      kind: "personal",
      ownerId: "user-a",
      websocketUrl: "wss://relay.test/a",
      publicKey: "a2V5LWE=",
    });
    const opened: FakeTunnelSessionPort[] = [];
    const networks = new RemoteNetworks({
      userId: () => "user-a",
      directory: {
        resolve: async () => row,
        peek: () => row,
      },
      openSession: () => {
        const next = new FakeTunnelSessionPort(true, "supported");
        opened.push(next);
        return next;
      },
      closeGuests: async () => undefined,
      lookup: async () => [],
      fetchTrustAnchor: async () => null,
      onPartitionDelta: () => false,
    });
    activeNetworks.push(networks);
    const persisted = remotePartitionFor("user-a", "host-a");
    expect(await networks.ensure("host-a")).toMatchObject({
      kind: "ready",
      partition: persisted,
    });
    const persistedPort = proxyPortFromSession(persisted);
    const [persistedView] = opened;
    if (persistedView === undefined) throw new Error("no session opened");
    // A private session's network follows no pref: no toggle ends it.
    const isolated = await networks.ensureIsolated("host-a", "session-1");
    if (isolated.kind !== "ready") throw new Error("expected isolated network");
    const isolatedPort = proxyPortFromSession(isolated.partition);
    const isolatedView = opened.at(-1);
    const isolatedStaysLive = (): void => {
      expect(isolatedView?.closeCalls).toBe(0);
      const answer = networks.answerChallenge(makeProxyChallenge(isolatedPort));
      expect(answer).not.toBe(null);
      expect(answer).not.toBe("cancel");
    };

    // Off: the tabs moved to memory, and nothing of the persisted network
    // stays live - its listener answers nothing, and main's session to the
    // home is no longer held for it. Its jar is untouched.
    await setBrowserSavedLoginsEnabled(false);
    await networks.endNetworksOffCurrentPartition();
    expect(persistedView.closeCalls).toBe(1);
    expect(networks.answerChallenge(makeProxyChallenge(persistedPort))).toBe(
      null,
    );
    expect(getOrCreateSession(persisted).clearStorageDataCalls).toBe(0);
    expect(remotePartitionsOfUser("user-a")).toEqual([persisted]);
    isolatedStaysLive();

    const inMemory = remotePartitionFor("user-a", "host-a");
    expect(await networks.ensure("host-a")).toMatchObject({
      kind: "ready",
      partition: inMemory,
    });
    const inMemoryView = opened.at(-1);

    // On: the same for the in-memory network, and the persisted partition
    // gets a network again.
    await setBrowserSavedLoginsEnabled(true);
    await networks.endNetworksOffCurrentPartition();
    expect(inMemoryView?.closeCalls).toBe(1);
    isolatedStaysLive();
    expect(await networks.ensure("host-a")).toMatchObject({
      kind: "ready",
      partition: persisted,
    });
    expect(getOrCreateSession(persisted).clearStorageDataCalls).toBe(0);
  });

  it("keeps the port a retired network's session still points at from the next listener, even when the OS hands it straight back", async () => {
    await setBrowserSavedLoginsEnabled(true);
    const row = makeRemoteEntry({
      hostId: "host-a",
      label: "Home A",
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
      openSession: () => new FakeTunnelSessionPort(true, "supported"),
      closeGuests: async () => undefined,
      lookup: async () => [],
      fetchTrustAnchor: async () => null,
      onPartitionDelta: () => false,
    });
    activeNetworks.push(networks);
    const persisted = remotePartitionFor("user-a", "host-a");
    const persistedSession = getOrCreateSession(persisted);
    const proxySet = Promise.withResolvers<void>();
    persistedSession.setProxy = async (config) => {
      persistedSession.proxyConfigs.push(config);
      await proxySet.promise;
    };

    const ensuring = networks.ensure("host-a");
    await vi.waitFor(() =>
      expect(persistedSession.proxyConfigs).toHaveLength(1),
    );
    const persistedPort = proxyPortFromSession(persisted);
    // Saving is turned off, so the persisted network is retired and the run
    // starts again in memory. The OS hands the retired port to the next
    // listener that asks for one.
    await setBrowserSavedLoginsEnabled(false);
    state.forceNextListenPort = persistedPort;
    proxySet.resolve();

    const answer = await ensuring;
    const inMemory = remotePartitionFor("user-a", "host-a");
    expect(answer).toMatchObject({ kind: "ready", partition: inMemory });
    expect(state.forceNextListenPort).toBeNull();
    expect(proxyPortFromSession(inMemory)).not.toBe(persistedPort);
    expect(networks.answerChallenge(makeProxyChallenge(persistedPort))).toBe(
      null,
    );
  });

  it("never answers a page left on a retired port with another home's credential while its partition is being rebuilt", async () => {
    let rowA: HostDirectoryEntry = makeRemoteEntry({
      hostId: "host-a",
      label: "Sandbox A",
      kind: "sandbox",
      ownerId: "user-a",
      websocketUrl: "wss://relay.test/s",
      publicKey: "a2V5LXM=",
    });
    const rowB = makeRemoteEntry({
      hostId: "host-b",
      label: "Home B",
      kind: "personal",
      ownerId: "user-a",
      websocketUrl: "wss://relay.test/b",
      publicKey: "a2V5LWI=",
    });
    const firstA = new FakeTunnelSessionPort(true, "supported");
    firstA.egress = "supported";
    const rebuiltA = new FakeTunnelSessionPort(false, "unknown");
    const sessionsA = [firstA, rebuiltA];
    let openedA = 0;
    const networks = new RemoteNetworks({
      userId: () => "user-a",
      directory: {
        resolve: async (hostId) => (hostId === "host-a" ? rowA : rowB),
        peek: (hostId) => (hostId === "host-a" ? rowA : rowB),
      },
      openSession: (target) => {
        if (target.hostId !== "host-a") {
          return new FakeTunnelSessionPort(true, "supported");
        }
        const next = sessionsA[openedA] ?? null;
        openedA += 1;
        return next;
      },
      closeGuests: async () => undefined,
      lookup: async () => [],
      fetchTrustAnchor: async () => null,
      onPartitionDelta: () => false,
    });
    activeNetworks.push(networks);

    const a = await networks.ensure("host-a");
    if (a.kind !== "ready") throw new Error("expected host-a ready");
    const portA = proxyPortFromSession(a.partition);
    // Host A's session ends and its streams change: the next ensure retires
    // its listener, while host A's pages point at portA until the session
    // takes the new proxy.
    firstA.emitClosed(true);
    rowA = makeRemoteEntry({
      hostId: "host-a",
      label: "Personal A",
      kind: "personal",
      ownerId: "user-a",
      websocketUrl: "wss://relay.test/p",
      publicKey: "a2V5LXA=",
    });
    const sessionOfA = getOrCreateSession(a.partition);
    const proxySet = Promise.withResolvers<void>();
    const repoint = vi
      .spyOn(sessionOfA, "setProxy")
      .mockImplementation(async (config) => {
        await proxySet.promise;
        sessionOfA.proxyConfigs.push(config);
      });
    const rebuilding = networks.ensure("host-a");
    await vi.waitFor(() => expect(openedA).toBe(2));
    rebuiltA.setReady(true, "supported");
    await vi.waitFor(() => expect(repoint).toHaveBeenCalled());

    // Meanwhile host B's network starts, and the OS offers it portA.
    state.forceNextListenPort = portA;
    const b = await networks.ensure("host-b");
    if (b.kind !== "ready") throw new Error("expected host-b ready");
    expect(state.forceNextListenPort).toBeNull();
    const portB = proxyPortFromSession(b.partition);
    expect(portB).not.toBe(portA);
    expect(proxyPortFromSession(a.partition)).toBe(portA);
    expect(networks.answerChallenge(makeProxyChallenge(portA))).toBe(null);

    proxySet.resolve();
    const rebuilt = await rebuilding;
    if (rebuilt.kind !== "ready") throw new Error("expected host-a rebuilt");
    expect(proxyPortFromSession(rebuilt.partition)).not.toBe(portA);
  });

  it("frees a retired port for any listener once its session points at its new one", async () => {
    await setBrowserSavedLoginsEnabled(true);
    const rows = new Map<string, HostDirectoryEntry>([
      [
        "host-a",
        makeRemoteEntry({
          hostId: "host-a",
          label: "Home A",
          kind: "personal",
          ownerId: "user-a",
          websocketUrl: "wss://relay.test/a",
          publicKey: "a2V5LWE=",
        }),
      ],
      [
        "host-b",
        makeRemoteEntry({
          hostId: "host-b",
          label: "Home B",
          kind: "personal",
          ownerId: "user-a",
          websocketUrl: "wss://relay.test/b",
          publicKey: "a2V5LWI=",
        }),
      ],
    ]);
    const networks = new RemoteNetworks({
      userId: () => "user-a",
      directory: {
        resolve: async (hostId) => rows.get(hostId) ?? null,
        peek: (hostId) => rows.get(hostId) ?? null,
      },
      openSession: () => new FakeTunnelSessionPort(true, "supported"),
      closeGuests: async () => undefined,
      lookup: async () => [],
      fetchTrustAnchor: async () => null,
      onPartitionDelta: () => false,
    });
    activeNetworks.push(networks);

    const first = await networks.ensure("host-a");
    if (first.kind !== "ready") throw new Error("expected host-a ready");
    const oldPort = proxyPortFromSession(first.partition);
    await networks.removePartition(first.partition);
    const again = await networks.ensure("host-a");
    if (again.kind !== "ready") throw new Error("expected host-a again");
    expect(proxyPortFromSession(again.partition)).not.toBe(oldPort);

    // Host A's session points at its new port, so its old one is free.
    state.forceNextListenPort = oldPort;
    const b = await networks.ensure("host-b");
    if (b.kind !== "ready") throw new Error("expected host-b ready");
    expect(proxyPortFromSession(b.partition)).toBe(oldPort);
    expect(networks.answerChallenge(makeProxyChallenge(oldPort))).not.toBe(
      null,
    );
  });

  it("holds a passed-over port until a clear one is found, so an OS that keeps offering it cannot stall the next listener", async () => {
    await setBrowserSavedLoginsEnabled(true);
    const row = makeRemoteEntry({
      hostId: "host-a",
      label: "Home A",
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
      openSession: () => new FakeTunnelSessionPort(true, "supported"),
      closeGuests: async () => undefined,
      lookup: async () => [],
      fetchTrustAnchor: async () => null,
      onPartitionDelta: () => false,
    });
    activeNetworks.push(networks);
    const persisted = remotePartitionFor("user-a", "host-a");
    const persistedSession = getOrCreateSession(persisted);
    const proxySet = Promise.withResolvers<void>();
    persistedSession.setProxy = async (config) => {
      persistedSession.proxyConfigs.push(config);
      await proxySet.promise;
    };

    const ensuring = networks.ensure("host-a");
    await vi.waitFor(() =>
      expect(persistedSession.proxyConfigs).toHaveLength(1),
    );
    const persistedPort = proxyPortFromSession(persisted);
    // The OS offers the retired port to every listener for as long as it is
    // free.
    await setBrowserSavedLoginsEnabled(false);
    state.offerPortWhileFree = persistedPort;
    proxySet.resolve();

    const answer = await ensuring;
    const inMemory = remotePartitionFor("user-a", "host-a");
    expect(answer).toMatchObject({ kind: "ready", partition: inMemory });
    // Offered once: the passed-over listener held it while the next one asked.
    expect(state.offersMade).toBe(1);
    expect(proxyPortFromSession(inMemory)).not.toBe(persistedPort);
    expect(state.boundPorts.has(persistedPort)).toBe(false);
    expect(networks.answerChallenge(makeProxyChallenge(persistedPort))).toBe(
      null,
    );
  });
});

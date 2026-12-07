// @vitest-environment node
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  BrowserPrimaryProfileDelta,
  BrowserRemotePartitionCookiesDelta,
  BrowserSessionsServerFrame,
  BrowserStorageCookie,
} from "@traycer/protocol/host/browser/contracts";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import {
  hostListItemToDirectoryEntry,
  type RemoteHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createRegistryHarness,
  LOCAL_HOST_ENTRY,
  type FakeStreamSession,
  type RegistryHarness,
} from "./browser-sessions-stream-fixture";

const electronState = vi.hoisted(() => ({
  userDataDir: "",
}));

vi.mock("electron", () => ({
  app: {
    getPath: (): string => electronState.userDataDir,
  },
  session: {
    fromPartition: () => ({
      clearStorageData: async () => undefined,
      clearCache: async () => undefined,
    }),
  },
  safeStorage: {
    encryptString: (text: string) => Buffer.from(text, "utf8"),
    decryptString: (buf: Buffer) => buf.toString("utf8"),
  },
}));

vi.mock(
  "@traycer-clients/shared/host-client/minimum-host-version",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-client/minimum-host-version")
      >();
    return { ...actual, MINIMUM_HOST_VERSION: "2.0.0" };
  },
);

const loggerMocks = vi.hoisted(() => ({
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

vi.mock("../../app/logger", () => ({
  log: loggerMocks,
  describeLogError: (error: unknown) => String(error),
  isDebugEnabled: () => true,
  sanitizeLogFields: (fields: Record<string, unknown>) => fields,
}));

import { log } from "../../app/logger";
import { initBrowserSavedLogins } from "../../browser-view/storage/browser-saved-logins";
import {
  browserRemotePartitionsFilePath,
  flushPendingRemotePartitionWriteBack,
  initRemotePartitionStore,
  recordPendingRemotePartitionForget,
  recordPendingRemotePartitionRemovals,
  recordRemotePartition,
  remotePartitionEntryFor,
  remotePartitionFor,
  removeRemotePartitions,
} from "../../browser-view/remote-network/remote-partition-store";
import { BrowserSessionsRegistry } from "../browser-sessions-owner";

const OPEN_BASE = {
  scope: { kind: "epic", epicId: "epic-1" } as const,
  identityKey: "identity-1",
};

function makeRemoteDirectoryEntry(options: {
  readonly hostId: string;
  readonly kind: "personal" | "sandbox";
  readonly ownerId: string;
  readonly ownerKind: "user" | "team";
}): RemoteHostDirectoryEntry {
  const item: HostListItem = {
    hostId: options.hostId,
    displayName: `Host ${options.hostId}`,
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
          owner:
            options.ownerKind === "team"
              ? { kind: "team", id: options.ownerId, name: "Team" }
              : { kind: "user", id: options.ownerId },
        }
      : {
          owner:
            options.ownerKind === "team"
              ? { kind: "team", id: options.ownerId, name: "Team" }
              : { kind: "user", id: options.ownerId },
        }),
  };
  return hostListItemToDirectoryEntry(
    item,
    `wss://relay.test/${options.hostId}`,
  );
}

function makeCookie(name: string, domain: string): BrowserStorageCookie {
  return {
    name,
    value: `${name}-secret-value`,
    domain,
    path: "/",
    expires: 4_102_444_800,
    httpOnly: true,
    secure: true,
    sameSite: "Lax",
    partitionKey: null,
  };
}

function makeDelta(
  domain: string,
  cookies: readonly BrowserStorageCookie[],
  removedKeys: readonly {
    readonly domain: string;
    readonly name: string;
    readonly path: string;
  }[],
  capturedAt: number,
): BrowserRemotePartitionCookiesDelta {
  return {
    domain,
    cookies: [...cookies],
    removedKeys: [...removedKeys],
    capturedAt,
  };
}

function snapshotFrame(): BrowserSessionsServerFrame {
  return { kind: "snapshot", hasBinaryPayload: false, sessions: [] };
}

function acceptanceFrame(
  desktopWindowId: string,
  accepted: boolean,
): BrowserSessionsServerFrame {
  return {
    kind: "remoteDesktopLifecycleAcceptance",
    hasBinaryPayload: false,
    desktopWindowId,
    accepted,
    refusalReason: accepted ? null : "host_disallows_remote_runtime",
  };
}

async function openRemoteStream(
  harness: RegistryHarness,
  registry: BrowserSessionsRegistry,
  options: {
    readonly windowId: string;
    readonly hostId: string;
    readonly minor: number;
  },
): Promise<FakeStreamSession> {
  const next = harness.nextClient();
  registry.open(options.windowId, { ...OPEN_BASE, hostId: options.hostId });
  const client = await next;
  const session = client.sessions[0];
  if (session === undefined) throw new Error("expected FakeStreamSession");
  session.negotiatedSchemaVersion = { major: 2, minor: options.minor };
  session.emitStatus("open");
  return session;
}

describe("BrowserSessionsRegistry remote partition write-back (RT-5B)", () => {
  const registries: BrowserSessionsRegistry[] = [];

  beforeEach(async () => {
    vi.clearAllMocks();
    electronState.userDataDir = await mkdtemp(
      join(tmpdir(), "bs-remote-writeback-"),
    );
    await initBrowserSavedLogins(
      join(electronState.userDataDir, "logins.json"),
    );
    await initRemotePartitionStore(browserRemotePartitionsFilePath());
  });

  afterEach(async () => {
    for (const registry of registries.splice(0)) registry.dispose();
    await removeRemotePartitions(() => true);
    await rm(electronState.userDataDir, { recursive: true, force: true });
  });

  it("isolates remote partition frames from local hosts, other homes, other users, and primary-jar frames", async () => {
    const harness = createRegistryHarness();
    const remoteA = makeRemoteDirectoryEntry({
      hostId: "remote-a",
      kind: "personal",
      ownerId: "user-1",
      ownerKind: "user",
    });
    const remoteB = makeRemoteDirectoryEntry({
      hostId: "remote-b",
      kind: "personal",
      ownerId: "user-1",
      ownerKind: "user",
    });
    const entries = new Map<
      string,
      typeof LOCAL_HOST_ENTRY | RemoteHostDirectoryEntry
    >([
      [LOCAL_HOST_ENTRY.hostId, LOCAL_HOST_ENTRY],
      ["remote-a", remoteA],
      ["remote-b", remoteB],
    ]);
    harness.publishDirectoryEntry("remote-a", remoteA);
    harness.publishDirectoryEntry("remote-b", remoteB);
    harness.resolveHost = async (hostId) => entries.get(hostId) ?? null;

    const partitionCookies = new Map<string, readonly BrowserStorageCookie[]>([
      ["remote-a", [makeCookie("remote_a_sid", "a.test")]],
      ["remote-b", [makeCookie("remote_b_sid", "b.test")]],
    ]);
    harness.deps = {
      ...harness.deps,
      remotePartitions: {
        ...harness.deps.remotePartitions,
        captureCookies: async (_userId, hostId) =>
          partitionCookies.get(hostId) ?? null,
      },
    };

    const registry = new BrowserSessionsRegistry(harness.deps);
    registries.push(registry);

    const localSession = await openRemoteStream(harness, registry, {
      windowId: "win-local",
      hostId: LOCAL_HOST_ENTRY.hostId,
      minor: 5,
    });
    const remoteASession = await openRemoteStream(harness, registry, {
      windowId: "win-a",
      hostId: "remote-a",
      minor: 5,
    });
    const remoteBSession = await openRemoteStream(harness, registry, {
      windowId: "win-b",
      hostId: "remote-b",
      minor: 5,
    });

    await vi.waitFor(() => {
      expect(
        remoteASession.framesOfKind("remotePartitionCookiesSnapshot"),
      ).toHaveLength(1);
      expect(
        remoteBSession.framesOfKind("remotePartitionCookiesSnapshot"),
      ).toHaveLength(1);
    });

    // Send a delta and a forget targeted at remote-a for user-1.
    const deltaA = makeDelta(
      "a.test",
      [makeCookie("remote_a_sid", "a.test")],
      [],
      1_000,
    );
    expect(
      registry.sendRemotePartitionCookiesDelta("user-1", "remote-a", deltaA),
    ).toBe(true);
    expect(
      registry.sendForgetRemotePartitionCookies("user-1", "remote-a", {
        forgottenAt: 2_000,
      }),
    ).toBe(true);

    // Wrong user never sends to user-1's stream.
    expect(
      registry.sendRemotePartitionCookiesDelta("user-2", "remote-a", deltaA),
    ).toBe(false);
    expect(
      registry.sendForgetRemotePartitionCookies("user-2", "remote-a", {
        forgottenAt: 2_000,
      }),
    ).toBe(false);

    // Local host NEVER receives any remote partition frame.
    expect(localSession.framesOfKind("remotePartitionCookiesSnapshot")).toEqual(
      [],
    );
    expect(localSession.framesOfKind("remotePartitionCookiesDelta")).toEqual(
      [],
    );
    expect(localSession.framesOfKind("forgetRemotePartitionCookies")).toEqual(
      [],
    );

    // remote-b NEVER receives remote-a's delta or forget.
    expect(remoteBSession.framesOfKind("remotePartitionCookiesDelta")).toEqual(
      [],
    );
    expect(remoteBSession.framesOfKind("forgetRemotePartitionCookies")).toEqual(
      [],
    );

    // remote-a receives its own delta and forget, and NEVER primaryProfileDelta or forgetLogins from them.
    expect(remoteASession.framesOfKind("remotePartitionCookiesDelta")).toEqual([
      {
        kind: "remotePartitionCookiesDelta",
        hasBinaryPayload: false,
        ...deltaA,
      },
    ]);
    expect(remoteASession.framesOfKind("forgetRemotePartitionCookies")).toEqual(
      [
        {
          kind: "forgetRemotePartitionCookies",
          hasBinaryPayload: false,
          forgottenAt: 2_000,
        },
      ],
    );
    expect(remoteASession.framesOfKind("primaryProfileDelta")).toEqual([]);
    expect(remoteASession.framesOfKind("forgetLogins")).toEqual([]);

    // Primary jar delta emits primaryProfileDelta ONLY on jar-authorized streams, never as remotePartitionCookiesDelta.
    localSession.emit(snapshotFrame(), null);
    localSession.emit(
      {
        kind: "desktopIdentityChallenge",
        hasBinaryPayload: false,
        requestId: "chal-local",
        nonce: "bm9uY2U=",
      },
      null,
    );
    const primaryDelta: BrowserPrimaryProfileDelta = {
      domain: "primary.test",
      cookies: [makeCookie("primary_sid", "primary.test")],
      removedKeys: [],
      issuedAt: 3_000,
    };
    await vi.waitFor(() =>
      expect(
        localSession.framesOfKind("electronTabLifecycleReady"),
      ).toHaveLength(1),
    );
    harness.jar.emitDelta(primaryDelta);
    expect(localSession.framesOfKind("primaryProfileDelta")).toEqual([
      { kind: "primaryProfileDelta", hasBinaryPayload: false, ...primaryDelta },
    ]);
    expect(localSession.framesOfKind("remotePartitionCookiesDelta")).toEqual(
      [],
    );
  });

  it("handles personal sandboxes (write-back allowed, jar-free so forgetLogins never sent) and rejects team homes & team sandboxes", async () => {
    const harness = createRegistryHarness();
    const sandbox = makeRemoteDirectoryEntry({
      hostId: "personal-sandbox",
      kind: "sandbox",
      ownerId: "user-1",
      ownerKind: "user",
    });
    const teamHome = makeRemoteDirectoryEntry({
      hostId: "team-home",
      kind: "personal",
      ownerId: "team-1",
      ownerKind: "team",
    });
    const teamSandbox = makeRemoteDirectoryEntry({
      hostId: "team-sandbox",
      kind: "sandbox",
      ownerId: "team-1",
      ownerKind: "team",
    });
    const entries = new Map<string, RemoteHostDirectoryEntry>([
      ["personal-sandbox", sandbox],
      ["team-home", teamHome],
      ["team-sandbox", teamSandbox],
    ]);
    for (const [id, entry] of entries) harness.publishDirectoryEntry(id, entry);
    harness.resolveHost = async (hostId) => entries.get(hostId) ?? null;

    harness.deps = {
      ...harness.deps,
      remotePartitions: {
        ...harness.deps.remotePartitions,
        captureCookies: async (_userId, hostId) => [
          makeCookie("tok", `${hostId}.test`),
        ],
      },
    };

    const registry = new BrowserSessionsRegistry(harness.deps);
    registries.push(registry);

    const sandboxSession = await openRemoteStream(harness, registry, {
      windowId: "win-sb",
      hostId: "personal-sandbox",
      minor: 5,
    });
    const teamHomeSession = await openRemoteStream(harness, registry, {
      windowId: "win-th",
      hostId: "team-home",
      minor: 5,
    });
    const teamSandboxSession = await openRemoteStream(harness, registry, {
      windowId: "win-tsb",
      hostId: "team-sandbox",
      minor: 5,
    });

    await vi.waitFor(() =>
      expect(
        sandboxSession.framesOfKind("remotePartitionCookiesSnapshot"),
      ).toHaveLength(1),
    );

    // Emit snapshot on all streams to verify forgetLoginsOnEveryHost never reaches jar-free connections.
    sandboxSession.emit(snapshotFrame(), null);
    teamHomeSession.emit(snapshotFrame(), null);
    teamSandboxSession.emit(snapshotFrame(), null);

    expect(registry.forgetLoginsOnEveryHost()).toBe(0);
    expect(sandboxSession.framesOfKind("forgetLogins")).toEqual([]);
    expect(teamHomeSession.framesOfKind("forgetLogins")).toEqual([]);
    expect(teamSandboxSession.framesOfKind("forgetLogins")).toEqual([]);

    // Personal sandbox accepts write-back deltas and forgetRemotePartitionCookies; team targets do not.
    const sbDelta = makeDelta(
      "sb.test",
      [makeCookie("sb_tok", "sb.test")],
      [],
      100,
    );
    expect(
      registry.sendRemotePartitionCookiesDelta(
        "user-1",
        "personal-sandbox",
        sbDelta,
      ),
    ).toBe(true);
    expect(
      registry.sendForgetRemotePartitionCookies("user-1", "personal-sandbox", {
        forgottenAt: 200,
      }),
    ).toBe(true);
    expect(
      registry.sendRemotePartitionCookiesDelta("user-1", "team-home", sbDelta),
    ).toBe(false);
    expect(
      registry.sendForgetRemotePartitionCookies("user-1", "team-home", {
        forgottenAt: 200,
      }),
    ).toBe(false);
    expect(
      registry.sendRemotePartitionCookiesDelta(
        "user-1",
        "team-sandbox",
        sbDelta,
      ),
    ).toBe(false);
    expect(
      registry.sendForgetRemotePartitionCookies("user-1", "team-sandbox", {
        forgottenAt: 200,
      }),
    ).toBe(false);

    expect(
      teamHomeSession.framesOfKind("remotePartitionCookiesSnapshot"),
    ).toEqual([]);
    expect(
      teamSandboxSession.framesOfKind("remotePartitionCookiesSnapshot"),
    ).toEqual([]);
    expect(
      sandboxSession.framesOfKind("remotePartitionCookiesDelta"),
    ).toHaveLength(1);
    expect(
      sandboxSession.framesOfKind("forgetRemotePartitionCookies"),
    ).toHaveLength(1);
  });

  it("sends remotePartitionCookiesSnapshot strictly once per connection, after pending forget/removals and before live buffered deltas", async () => {
    const harness = createRegistryHarness();
    const remoteEntry = makeRemoteDirectoryEntry({
      hostId: "remote-attach",
      kind: "personal",
      ownerId: "user-1",
      ownerKind: "user",
    });
    harness.publishDirectoryEntry("remote-attach", remoteEntry);
    harness.resolveHost = async () => remoteEntry;

    // Seed offline pending forget + pending removals into the REAL store, then reload (restart).
    const partition = remotePartitionFor("user-1", "remote-attach");
    await recordRemotePartition({
      userId: "user-1",
      hostId: "remote-attach",
      partition,
    });
    await recordPendingRemotePartitionForget("user-1", "remote-attach", 900);
    await recordPendingRemotePartitionRemovals({
      userId: "user-1",
      hostId: "remote-attach",
      domain: "offline-cleared.test",
      removedKeys: [
        { domain: "offline-cleared.test", name: "old_sid", path: "/" },
      ],
      presentCookies: [],
      capturedAt: 1_000,
    });
    await initRemotePartitionStore(browserRemotePartitionsFilePath());

    const captureGate =
      Promise.withResolvers<readonly BrowserStorageCookie[]>();
    let flushObserverCalls = 0;
    const snapCookie = makeCookie("snap_sid", "snap.test");

    harness.deps = {
      ...harness.deps,
      remotePartitions: {
        flushPartition: async () => {
          flushObserverCalls += 1;
        },
        forgetEpoch: () => 0,
        captureCookies: () => captureGate.promise,
        flushPendingWriteBack: (userId, hostId, send) =>
          flushPendingRemotePartitionWriteBack(userId, hostId, (pending) =>
            send({
              pendingForgetAt: pending.pendingForgetAt,
              pendingRemovalDeltas: pending.pendingRemovalDeltas,
            }),
          ),
        recordPendingRemovals: async ({ userId, hostId, delta }) => {
          await recordPendingRemotePartitionRemovals({
            userId,
            hostId,
            domain: delta.domain,
            removedKeys: delta.removedKeys,
            presentCookies: delta.cookies,
            capturedAt: delta.capturedAt,
          });
        },
      },
    };

    const registry = new BrowserSessionsRegistry(harness.deps);
    registries.push(registry);

    const session = await openRemoteStream(harness, registry, {
      windowId: "win-1",
      hostId: "remote-attach",
      minor: 5,
    });

    await vi.waitFor(() => expect(flushObserverCalls).toBe(1));

    // A live delta arriving while captureCookies is in flight must be buffered, NOT sent before snapshot!
    const liveDelta = makeDelta(
      "live.test",
      [makeCookie("live_sid", "live.test")],
      [],
      2_000,
    );
    expect(
      registry.sendRemotePartitionCookiesDelta(
        "user-1",
        "remote-attach",
        liveDelta,
      ),
    ).toBe(true);
    expect(session.framesOfKind("remotePartitionCookiesDelta")).toEqual([]);
    expect(session.framesOfKind("remotePartitionCookiesSnapshot")).toEqual([]);

    captureGate.resolve([snapCookie]);

    await vi.waitFor(() =>
      expect(session.framesOfKind("remotePartitionCookiesDelta")).toHaveLength(
        2,
      ),
    );

    const sentWriteBackKinds = session.sentFrames
      .map((frame) => frame.kind)
      .filter(
        (kind) =>
          kind === "forgetRemotePartitionCookies" ||
          kind === "remotePartitionCookiesDelta" ||
          kind === "remotePartitionCookiesSnapshot",
      );
    expect(sentWriteBackKinds).toEqual([
      "forgetRemotePartitionCookies",
      "remotePartitionCookiesDelta",
      "remotePartitionCookiesSnapshot",
      "remotePartitionCookiesDelta",
    ]);

    const firstDelta = session.framesOfKind("remotePartitionCookiesDelta")[0];
    const secondDelta = session.framesOfKind("remotePartitionCookiesDelta")[1];
    expect(firstDelta).toMatchObject({ domain: "offline-cleared.test" });
    expect(secondDelta).toMatchObject({ domain: "live.test" });

    // Re-arrivals of snapshot / continued open / extra tab creation on the same connection never duplicate snapshot.
    session.emit(snapshotFrame(), null);
    session.emitContinuityStatus("reconnecting", "held");
    session.emitContinuityStatus("open", "continued");
    session.emit(acceptanceFrame("win-1", true), null);
    session.emit(
      {
        kind: "createElectronTab",
        hasBinaryPayload: false,
        requestId: "tab-req-1",
        sessionId: "sess-1",
        tabId: "tab-1",
        requestedUrl: "https://snap.test/",
        reason: "session-bootstrap",
        profile: "primary",
        seedStorageState: null,
      },
      null,
    );
    session.emit(
      {
        kind: "createElectronTab",
        hasBinaryPayload: false,
        requestId: "tab-req-2",
        sessionId: "sess-1",
        tabId: "tab-2",
        requestedUrl: "https://snap.test/2",
        reason: "session-bootstrap",
        profile: "primary",
        seedStorageState: null,
      },
      null,
    );
    await vi.waitFor(() => expect(harness.tabs.ensured).toHaveLength(2));
    expect(session.framesOfKind("remotePartitionCookiesSnapshot")).toHaveLength(
      1,
    );

    // Persisted queue was cleared once sent, and stays cleared after store reload.
    await initRemotePartitionStore(browserRemotePartitionsFilePath());
    const reloaded = remotePartitionEntryFor("user-1", "remote-attach");
    if (reloaded === null) throw new Error("expected persisted entry");
    expect(reloaded.pendingForgetAt).toBeNull();
    expect(reloaded.pendingRemovals).toEqual([]);

    // Fresh non-continued reconnect sends a new snapshot once for the new connection.
    session.emitStatus("reconnecting");
    session.emitStatus("open");
    await vi.waitFor(() =>
      expect(
        session.framesOfKind("remotePartitionCookiesSnapshot"),
      ).toHaveLength(2),
    );

    // Logs must never contain cookie names or values.
    const serializedLogs = JSON.stringify([
      ...vi.mocked(log.debug).mock.calls,
      ...vi.mocked(log.info).mock.calls,
      ...vi.mocked(log.warn).mock.calls,
      ...vi.mocked(log.error).mock.calls,
    ]);
    expect(serializedLogs).not.toContain("snap_sid");
    expect(serializedLogs).not.toContain("snap_sid-secret-value");
    expect(serializedLogs).not.toContain("live_sid");
    expect(serializedLogs).not.toContain("live_sid-secret-value");
  });

  it("does not send remote partition frames on @2.4 connections and keeps pending queue on disk if attach is refused", async () => {
    const harness = createRegistryHarness();
    const remoteEntry = makeRemoteDirectoryEntry({
      hostId: "remote-v24",
      kind: "personal",
      ownerId: "user-1",
      ownerKind: "user",
    });
    harness.publishDirectoryEntry("remote-v24", remoteEntry);
    harness.resolveHost = async () => remoteEntry;

    const partition = remotePartitionFor("user-1", "remote-v24");
    await recordRemotePartition({
      userId: "user-1",
      hostId: "remote-v24",
      partition,
    });
    await recordPendingRemotePartitionForget("user-1", "remote-v24", 777);

    harness.deps = {
      ...harness.deps,
      remotePartitions: {
        ...harness.deps.remotePartitions,
        captureCookies: async () => [makeCookie("v24_sid", "v24.test")],
        flushPendingWriteBack: (userId, hostId, send) =>
          flushPendingRemotePartitionWriteBack(userId, hostId, (pending) =>
            send({
              pendingForgetAt: pending.pendingForgetAt,
              pendingRemovalDeltas: pending.pendingRemovalDeltas,
            }),
          ),
      },
    };

    const registry = new BrowserSessionsRegistry(harness.deps);
    registries.push(registry);

    const v24Session = await openRemoteStream(harness, registry, {
      windowId: "win-24",
      hostId: "remote-v24",
      minor: 4,
    });
    await vi.waitFor(() =>
      expect(
        v24Session.framesOfKind("remoteDesktopLifecycleReady"),
      ).toHaveLength(1),
    );
    expect(v24Session.framesOfKind("remotePartitionCookiesSnapshot")).toEqual(
      [],
    );
    expect(
      registry.sendRemotePartitionCookiesDelta(
        "user-1",
        "remote-v24",
        makeDelta("v24.test", [], [], 10),
      ),
    ).toBe(false);
    expect(
      registry.sendForgetRemotePartitionCookies("user-1", "remote-v24", {
        forgottenAt: 20,
      }),
    ).toBe(false);

    // Pending forget stays persisted on disk across restart.
    await initRemotePartitionStore(browserRemotePartitionsFilePath());
    expect(
      remotePartitionEntryFor("user-1", "remote-v24")?.pendingForgetAt,
    ).toBe(777);
  });

  it("persists buffered attach deltas if captureCookies fails and retries attach sync if forgetEpoch changes mid-capture", async () => {
    const harness = createRegistryHarness();
    const remoteEntry = makeRemoteDirectoryEntry({
      hostId: "remote-race",
      kind: "personal",
      ownerId: "user-1",
      ownerKind: "user",
    });
    harness.publishDirectoryEntry("remote-race", remoteEntry);
    harness.resolveHost = async () => remoteEntry;

    let epoch = 0;
    let captureAttempt = 0;
    const firstCapture =
      Promise.withResolvers<readonly BrowserStorageCookie[]>();
    const secondCapture =
      Promise.withResolvers<readonly BrowserStorageCookie[]>();
    const thirdCapture =
      Promise.withResolvers<readonly BrowserStorageCookie[]>();
    const recordedPending: BrowserRemotePartitionCookiesDelta[] = [];

    harness.deps = {
      ...harness.deps,
      remotePartitions: {
        flushPartition: async () => undefined,
        forgetEpoch: () => epoch,
        captureCookies: () => {
          captureAttempt += 1;
          if (captureAttempt === 1) return firstCapture.promise;
          if (captureAttempt === 2) return secondCapture.promise;
          return thirdCapture.promise;
        },
        flushPendingWriteBack: async () => true,
        recordPendingRemovals: async ({ delta }) => {
          recordedPending.push(delta);
        },
      },
    };

    const registry = new BrowserSessionsRegistry(harness.deps);
    registries.push(registry);

    const session = await openRemoteStream(harness, registry, {
      windowId: "win-race",
      hostId: "remote-race",
      minor: 5,
    });
    await vi.waitFor(() => expect(captureAttempt).toBe(1));

    // A forget bumps forgetEpoch while first capture is in flight: stale snapshot must be dropped and retried!
    epoch = 1;
    firstCapture.resolve([makeCookie("stale_before_forget", "stale.test")]);
    await vi.waitFor(() => expect(captureAttempt).toBe(2));
    expect(session.framesOfKind("remotePartitionCookiesSnapshot")).toEqual([]);

    const freshCookie = makeCookie("fresh_after_forget", "fresh.test");
    secondCapture.resolve([freshCookie]);
    await vi.waitFor(() =>
      expect(
        session.framesOfKind("remotePartitionCookiesSnapshot"),
      ).toHaveLength(1),
    );
    expect(
      session.framesOfKind("remotePartitionCookiesSnapshot")[0],
    ).toMatchObject({
      cookies: [freshCookie],
    });

    // Reconnect and have capture reject while a live delta is buffered: delta is persisted as pending.
    session.emitStatus("reconnecting");
    session.emitStatus("open");
    await vi.waitFor(() => expect(captureAttempt).toBe(3));
    const bufferedDelta = makeDelta(
      "buffered.test",
      [],
      [{ domain: "buffered.test", name: "sid", path: "/" }],
      9_000,
    );
    expect(
      registry.sendRemotePartitionCookiesDelta(
        "user-1",
        "remote-race",
        bufferedDelta,
      ),
    ).toBe(true);
    thirdCapture.reject(new Error("capture failed"));
    expect(session.framesOfKind("remotePartitionCookiesSnapshot")).toHaveLength(
      1,
    );
    await vi.waitFor(() => expect(recordedPending).toEqual([bufferedDelta]));
  });
});

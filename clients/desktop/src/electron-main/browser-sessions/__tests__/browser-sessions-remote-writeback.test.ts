// @vitest-environment node
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  BrowserPrimaryProfileDelta,
  BrowserRemotePartitionCookiesDelta,
  BrowserRemovedCookieKey,
  BrowserSessionsClientFrameV26,
  BrowserSessionsServerFrame,
  BrowserStorageCookie,
} from "@traycer/protocol/host/browser/contracts";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import type {
  BrowserSessionsStreamKey,
  BrowserViewNativeTabCapability,
} from "@traycer-clients/shared/platform/browser-view";
import {
  hostListItemToDirectoryEntry,
  type RemoteHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import { BrowserSessionsStreamClient } from "@traycer-clients/shared/host-transport/browser-sessions-stream-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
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
  acknowledgeRemotePartitionForget,
  browserRemotePartitionsFilePath,
  flushPendingRemotePartitionWriteBack,
  initRemotePartitionStore,
  recordPendingRemotePartitionForget,
  recordPendingRemotePartitionRemovals,
  recordRemotePartition,
  recordUnansweredRemotePartitionRemoval,
  remotePartitionEntryFor,
  remotePartitionFor,
  remotePartitionWriterId,
  removeRemotePartitions,
  retireRemotePartitionRemoval,
  unansweredRemotePartitionRemovals,
} from "../../browser-view/remote-network/remote-partition-store";
import type { BrowserViewHomePartitionGate } from "../../browser-view/browser-view-port";
import {
  BrowserSessionsRegistry,
  type BrowserSessionsRemotePartitionPort,
} from "../browser-sessions-owner";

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
  removedKeys: readonly BrowserRemovedCookieKey[],
  capturedAt: number,
): BrowserRemotePartitionCookiesDelta {
  return {
    domain,
    cookies: [...cookies],
    removedKeys: [...removedKeys],
    capturedAt,
    removalId: null,
  };
}

/** `delta` as the 2.6 home these streams negotiate receives it: no removal id. */
function deltaFrameAt26(
  delta: BrowserRemotePartitionCookiesDelta,
): BrowserSessionsClientFrameV26 {
  const { removalId: _removalId, ...fields } = delta;
  return {
    kind: "remotePartitionCookiesDelta",
    hasBinaryPayload: false,
    ...fields,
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

function releaseFrame(
  capability: BrowserViewNativeTabCapability,
): BrowserSessionsServerFrame {
  return {
    kind: "releaseElectronTab",
    hasBinaryPayload: false,
    sessionId: capability.sessionId,
    tabId: capability.tabId,
    registrationId: capability.registrationId,
  };
}

async function openRemoteStream(
  harness: RegistryHarness,
  registry: BrowserSessionsRegistry,
  options: {
    readonly windowId: string;
    readonly hostId: string;
    readonly minor: number;
    readonly scope: BrowserSessionsStreamKey["scope"];
  },
): Promise<FakeStreamSession> {
  const next = harness.nextClient();
  registry.open(options.windowId, {
    scope: options.scope,
    hostId: options.hostId,
    identityKey: OPEN_BASE.identityKey,
  });
  const client = await next;
  const session = client.sessions[0];
  if (session === undefined) throw new Error("expected FakeStreamSession");
  session.negotiatedSchemaVersion = { major: 2, minor: options.minor };
  session.emitStatus("open");
  return session;
}

async function acceptRemoteDesktop(
  session: FakeStreamSession,
  windowId: string,
  accepted: boolean,
): Promise<void> {
  await vi.waitFor(() =>
    expect(
      session.framesOfKind("remoteDesktopLifecycleReady"),
    ).not.toHaveLength(0),
  );
  session.emit(acceptanceFrame(windowId, accepted), null);
}

async function provisionRemoteTab(
  session: FakeStreamSession,
  options: {
    readonly hostId: string;
    readonly requestId: string;
    readonly sessionId: string;
    readonly tabId: string;
    readonly requestedUrl: string;
    readonly profile: "primary" | "isolated";
    readonly accept: boolean;
  },
): Promise<BrowserViewNativeTabCapability> {
  session.emit(
    {
      kind: "createElectronTab",
      hasBinaryPayload: false,
      requestId: options.requestId,
      sessionId: options.sessionId,
      tabId: options.tabId,
      requestedUrl: options.requestedUrl,
      reason: "session-bootstrap",
      profile: options.profile,
      seedStorageState: null,
    },
    null,
  );
  const provisionedSchema = z.object({
    kind: z.literal("electronTabProvisioned"),
    requestId: z.string(),
    sessionId: z.string(),
    tabId: z.string(),
    registrationId: z.string(),
  });
  let provisioned: z.infer<typeof provisionedSchema> | undefined;
  await vi.waitFor(() => {
    provisioned = session
      .framesOfKind("electronTabProvisioned")
      .flatMap((frame) => {
        const parsed = provisionedSchema.safeParse(frame);
        return parsed.success && parsed.data.requestId === options.requestId
          ? [parsed.data]
          : [];
      })[0];
    expect(provisioned).toBeDefined();
  });
  if (provisioned === undefined) {
    throw new Error(`expected electronTabProvisioned for ${options.requestId}`);
  }
  if (options.accept) {
    session.emit(
      {
        kind: "electronTabAccepted",
        hasBinaryPayload: false,
        requestId: provisioned.requestId,
        sessionId: provisioned.sessionId,
        tabId: provisioned.tabId,
        registrationId: provisioned.registrationId,
      },
      null,
    );
  }
  return {
    hostId: options.hostId,
    sessionId: provisioned.sessionId,
    tabId: provisioned.tabId,
    registrationId: provisioned.registrationId,
  };
}

/** The write-back port over the real store, for a home's partition holding nothing. */
function partitionsKeepingRemovals(
  harness: RegistryHarness,
): BrowserSessionsRemotePartitionPort {
  return {
    ...harness.deps.remotePartitions,
    captureCookies: async () => [],
    flushPendingWriteBack: flushPendingRemotePartitionWriteBack,
    acknowledgeForget: acknowledgeRemotePartitionForget,
    pendingForgetAt: (userId, hostId) =>
      remotePartitionEntryFor(userId, hostId)?.pendingForgetAt ?? null,
    recordUnansweredRemoval: recordUnansweredRemotePartitionRemoval,
    unansweredRemovals: unansweredRemotePartitionRemovals,
    retireRemoval: retireRemotePartitionRemoval,
    writerId: remotePartitionWriterId,
  };
}

/**
 * A personal home of `user-1`'s, behind a registry over the real store and
 * `overrides`.
 */
function registryForHome(
  hostId: string,
  registries: BrowserSessionsRegistry[],
  overrides: Partial<BrowserSessionsRemotePartitionPort>,
): {
  readonly harness: RegistryHarness;
  readonly registry: BrowserSessionsRegistry;
} {
  const harness = createRegistryHarness();
  const home = makeRemoteDirectoryEntry({
    hostId,
    kind: "personal",
    ownerId: "user-1",
    ownerKind: "user",
  });
  harness.publishDirectoryEntry(hostId, home);
  harness.resolveHost = async (candidate) =>
    candidate === hostId ? home : null;
  harness.deps = {
    ...harness.deps,
    remotePartitions: { ...partitionsKeepingRemovals(harness), ...overrides },
  };
  const registry = new BrowserSessionsRegistry(harness.deps);
  registries.push(registry);
  return { harness, registry };
}

const GONE_KEY: BrowserRemovedCookieKey = {
  domain: "gone.test",
  name: "sid",
  path: "/",
  valueDigest: null,
};

function removalIdsSent(session: FakeStreamSession): readonly string[] {
  return session
    .framesOfKind("remotePartitionCookiesDelta")
    .map((frame) => z.object({ removalId: z.string() }).parse(frame).removalId);
}

/** What the next create on `session` is held to in the home's partition. */
async function homePartitionOfCreate(
  harness: RegistryHarness,
  session: FakeStreamSession,
  tabId: string,
): Promise<BrowserViewHomePartitionGate | null> {
  const index = harness.tabs.ensured.length;
  session.emit(
    {
      kind: "createElectronTab",
      hasBinaryPayload: false,
      requestId: `req-${tabId}`,
      sessionId: "sess-seeded",
      tabId,
      requestedUrl: "https://gone.test/",
      reason: "session-bootstrap",
      profile: "primary",
      seedStorageState: { cookies: [], origins: [] },
    },
    null,
  );
  await vi.waitFor(() => expect(harness.tabs.ensured).toHaveLength(index + 1));
  return (
    harness.tabs.ensured[index]?.input.seedStorageState?.homePartition ?? null
  );
}

function forgetAnswer(forgottenAt: number): BrowserSessionsServerFrame {
  return {
    kind: "remotePartitionForgetApplied",
    hasBinaryPayload: false,
    forgottenAt,
  };
}

/**
 * A Remove all of a home's partition as main tracks it, per home: made, and
 * answered on the first connection that hears it.
 */
function forgetsOfHome(): {
  readonly start: (registry: BrowserSessionsRegistry, at: number) => void;
  readonly port: Partial<BrowserSessionsRemotePartitionPort>;
} {
  let made: number | null = null;
  let answered: number | null = null;
  return {
    start: (registry, at) => {
      made = at;
      registry.holdRemotePartitionForget("user-1", "remote-forget", at);
    },
    port: {
      pendingForgetAt: () =>
        made !== null && (answered === null || made > answered) ? made : null,
      acknowledgeForget: async (_userId, _hostId, forgottenAt) => {
        answered = Math.max(answered ?? forgottenAt, forgottenAt);
      },
    },
  };
}

function writeBackKinds(session: FakeStreamSession): readonly string[] {
  return session.sentFrames
    .map((frame) => frame.kind)
    .filter(
      (kind) =>
        kind === "forgetRemotePartitionCookies" ||
        kind === "remotePartitionCookiesDelta" ||
        kind === "remotePartitionCookiesSnapshot",
    );
}

function removalAnswer(removalId: string): BrowserSessionsServerFrame {
  return {
    kind: "remotePartitionRemovalApplied",
    hasBinaryPayload: false,
    removalId,
  };
}

async function openAcceptedPrimaryRemoteStream(
  harness: RegistryHarness,
  registry: BrowserSessionsRegistry,
  options: {
    readonly windowId: string;
    readonly hostId: string;
    readonly minor: number;
    readonly tabId: string;
  },
): Promise<{
  readonly session: FakeStreamSession;
  readonly capability: BrowserViewNativeTabCapability;
}> {
  const session = await openRemoteStream(harness, registry, {
    windowId: options.windowId,
    hostId: options.hostId,
    minor: options.minor,
    scope: OPEN_BASE.scope,
  });
  await acceptRemoteDesktop(session, options.windowId, true);
  const capability = await provisionRemoteTab(session, {
    hostId: options.hostId,
    requestId: `req-${options.windowId}-${options.tabId}`,
    sessionId: `sess-${options.windowId}`,
    tabId: options.tabId,
    requestedUrl: `https://${options.hostId}.test/`,
    profile: "primary",
    accept: true,
  });
  return { session, capability };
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
      minor: 6,
      scope: OPEN_BASE.scope,
    });
    const { session: remoteASession } = await openAcceptedPrimaryRemoteStream(
      harness,
      registry,
      {
        windowId: "win-a",
        hostId: "remote-a",
        minor: 6,
        tabId: "tab-a",
      },
    );
    const { session: remoteBSession } = await openAcceptedPrimaryRemoteStream(
      harness,
      registry,
      {
        windowId: "win-b",
        hostId: "remote-b",
        minor: 6,
        tabId: "tab-b",
      },
    );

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
      registry.sendRemotePartitionCookiesDelta(
        "user-1",
        "remote-a",
        deltaA,
        false,
      ),
    ).toBe(true);
    expect(
      registry.sendForgetRemotePartitionCookies("user-1", "remote-a", 2_000),
    ).toBe(true);

    // Wrong user never sends to user-1's stream.
    expect(
      registry.sendRemotePartitionCookiesDelta(
        "user-2",
        "remote-a",
        deltaA,
        false,
      ),
    ).toBe(false);
    expect(
      registry.sendForgetRemotePartitionCookies("user-2", "remote-a", 2_000),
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
      deltaFrameAt26(deltaA),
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

  it("sends Remove all to personal and team computers but keeps write-back personal", async () => {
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

    const { session: sandboxSession } = await openAcceptedPrimaryRemoteStream(
      harness,
      registry,
      {
        windowId: "win-sb",
        hostId: "personal-sandbox",
        minor: 6,
        tabId: "tab-sb",
      },
    );
    const { session: teamHomeSession } = await openAcceptedPrimaryRemoteStream(
      harness,
      registry,
      {
        windowId: "win-th",
        hostId: "team-home",
        minor: 6,
        tabId: "tab-th",
      },
    );
    const { session: teamSandboxSession } =
      await openAcceptedPrimaryRemoteStream(harness, registry, {
        windowId: "win-tsb",
        hostId: "team-sandbox",
        minor: 6,
        tabId: "tab-tsb",
      });

    await vi.waitFor(() =>
      expect(
        sandboxSession.framesOfKind("remotePartitionCookiesSnapshot"),
      ).toHaveLength(1),
    );

    sandboxSession.emit(snapshotFrame(), null);
    teamHomeSession.emit(snapshotFrame(), null);
    teamSandboxSession.emit(snapshotFrame(), null);

    const before = [teamHomeSession, teamSandboxSession].map(
      (session) => session.sentFrames.length,
    );
    const result = registry.prepareForgetLogins("user-1")();
    for (const [index, session] of [
      teamHomeSession,
      teamSandboxSession,
    ].entries()) {
      expect(session.sentFrames.slice(before[index])).toEqual([
        { kind: "forgetLogins", hasBinaryPayload: false },
      ]);
      expect(
        session.sentFrames.filter((frame) =>
          frame.kind.startsWith("primaryProfile"),
        ),
      ).toEqual([]);
    }
    expect(result).toEqual(
      new Map([
        ["personal-sandbox", true],
        ["team-home", true],
        ["team-sandbox", true],
      ]),
    );
    expect(sandboxSession.framesOfKind("forgetLogins")).toHaveLength(1);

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
        false,
      ),
    ).toBe(true);
    expect(
      registry.sendForgetRemotePartitionCookies(
        "user-1",
        "personal-sandbox",
        200,
      ),
    ).toBe(true);
    expect(
      registry.sendRemotePartitionCookiesDelta(
        "user-1",
        "team-home",
        sbDelta,
        false,
      ),
    ).toBe(false);
    expect(
      registry.sendForgetRemotePartitionCookies("user-1", "team-home", 200),
    ).toBe(false);
    expect(
      registry.sendRemotePartitionCookiesDelta(
        "user-1",
        "team-sandbox",
        sbDelta,
        false,
      ),
    ).toBe(false);
    expect(
      registry.sendForgetRemotePartitionCookies("user-1", "team-sandbox", 200),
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
        {
          domain: "offline-cleared.test",
          name: "old_sid",
          path: "/",
          valueDigest: null,
        },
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
        ...harness.deps.remotePartitions,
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
        acknowledgeForget: (userId, hostId, forgottenAt) =>
          acknowledgeRemotePartitionForget(userId, hostId, forgottenAt),
      },
    };

    const registry = new BrowserSessionsRegistry(harness.deps);
    registries.push(registry);

    const session = await openRemoteStream(harness, registry, {
      windowId: "win-1",
      hostId: "remote-attach",
      minor: 6,
      scope: OPEN_BASE.scope,
    });
    await acceptRemoteDesktop(session, "win-1", true);
    await vi.waitFor(() => expect(flushObserverCalls).toBe(1));
    await provisionRemoteTab(session, {
      hostId: "remote-attach",
      requestId: "tab-req-init",
      sessionId: "sess-1",
      tabId: "tab-init",
      requestedUrl: "https://snap.test/init",
      profile: "primary",
      accept: true,
    });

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
        false,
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
    await vi.waitFor(() => expect(harness.tabs.ensured).toHaveLength(3));
    expect(session.framesOfKind("remotePartitionCookiesSnapshot")).toHaveLength(
      1,
    );

    // The sent removals are cleared and stay cleared after a store reload.
    // The forget is not: only the home's answer proves it arrived, so it
    // stays pending across the reload.
    await initRemotePartitionStore(browserRemotePartitionsFilePath());
    const reloaded = remotePartitionEntryFor("user-1", "remote-attach");
    if (reloaded === null) throw new Error("expected persisted entry");
    expect(reloaded.pendingForgetAt).toBe(900);
    expect(reloaded.pendingRemovals).toEqual([]);

    // The session is rebuilt before any answer, which discards whatever was
    // in flight. The fresh connection waits for remoteDesktopLifecycleAcceptance,
    // then sends the forget again, ahead of its one new snapshot.
    session.emitStatus("reconnecting");
    session.emitStatus("open");
    await vi.waitFor(() =>
      expect(session.framesOfKind("remoteDesktopLifecycleReady")).toHaveLength(
        2,
      ),
    );
    expect(session.framesOfKind("remotePartitionCookiesSnapshot")).toHaveLength(
      1,
    );
    session.emit(acceptanceFrame("win-1", true), null);
    await vi.waitFor(() =>
      expect(
        session.framesOfKind("remotePartitionCookiesSnapshot"),
      ).toHaveLength(2),
    );
    expect(session.framesOfKind("forgetRemotePartitionCookies")).toEqual([
      {
        kind: "forgetRemotePartitionCookies",
        hasBinaryPayload: false,
        forgottenAt: 900,
      },
      {
        kind: "forgetRemotePartitionCookies",
        hasBinaryPayload: false,
        forgottenAt: 900,
      },
    ]);
    const rebuiltKinds = session.sentFrames
      .map((frame) => frame.kind)
      .filter(
        (kind) =>
          kind === "forgetRemotePartitionCookies" ||
          kind === "remotePartitionCookiesSnapshot",
      );
    expect(rebuiltKinds.slice(-2)).toEqual([
      "forgetRemotePartitionCookies",
      "remotePartitionCookiesSnapshot",
    ]);

    // An answer for an older forget leaves this one pending; the answer
    // naming it retires it, on disk.
    session.emit(
      {
        kind: "remotePartitionForgetApplied",
        hasBinaryPayload: false,
        forgottenAt: 899,
      },
      null,
    );
    session.emit(
      {
        kind: "remotePartitionForgetApplied",
        hasBinaryPayload: false,
        forgottenAt: 900,
      },
      null,
    );
    await vi.waitFor(() =>
      expect(
        remotePartitionEntryFor("user-1", "remote-attach")?.pendingForgetAt,
      ).toBeNull(),
    );
    await initRemotePartitionStore(browserRemotePartitionsFilePath());
    expect(
      remotePartitionEntryFor("user-1", "remote-attach")?.pendingForgetAt,
    ).toBeNull();

    // Retired: the next fresh connection sends no forget.
    session.emitStatus("reconnecting");
    session.emitStatus("open");
    await vi.waitFor(() =>
      expect(session.framesOfKind("remoteDesktopLifecycleReady")).toHaveLength(
        3,
      ),
    );
    session.emit(acceptanceFrame("win-1", true), null);
    await vi.waitFor(() =>
      expect(
        session.framesOfKind("remotePartitionCookiesSnapshot"),
      ).toHaveLength(3),
    );
    expect(session.framesOfKind("forgetRemotePartitionCookies")).toHaveLength(
      2,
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

  it("keeps a change's justUsed mark while it waits for the stream to attach", async () => {
    const harness = createRegistryHarness();
    const remoteEntry = makeRemoteDirectoryEntry({
      hostId: "remote-used",
      kind: "personal",
      ownerId: "user-1",
      ownerKind: "user",
    });
    harness.publishDirectoryEntry("remote-used", remoteEntry);
    harness.resolveHost = async () => remoteEntry;
    const captureGate =
      Promise.withResolvers<readonly BrowserStorageCookie[]>();
    let captureStarted = false;
    harness.deps = {
      ...harness.deps,
      remotePartitions: {
        ...harness.deps.remotePartitions,
        captureCookies: () => {
          captureStarted = true;
          return captureGate.promise;
        },
      },
    };
    const registry = new BrowserSessionsRegistry(harness.deps);
    registries.push(registry);
    const session = await openRemoteStream(harness, registry, {
      windowId: "win-1",
      hostId: "remote-used",
      minor: 14,
      scope: OPEN_BASE.scope,
    });
    await acceptRemoteDesktop(session, "win-1", true);
    await provisionRemoteTab(session, {
      hostId: "remote-used",
      requestId: "tab-req-init",
      sessionId: "sess-1",
      tabId: "tab-init",
      requestedUrl: "https://used.test/",
      profile: "primary",
      accept: true,
    });
    await vi.waitFor(() => expect(captureStarted).toBe(true));

    expect(
      registry.sendRemotePartitionCookiesDelta(
        "user-1",
        "remote-used",
        makeDelta("used.test", [makeCookie("sid", "used.test")], [], 2_000),
        true,
      ),
    ).toBe(true);
    expect(session.framesOfKind("remotePartitionCookiesDelta")).toEqual([]);
    captureGate.resolve([]);

    await vi.waitFor(() =>
      expect(session.framesOfKind("remotePartitionCookiesDelta")).toEqual([
        expect.objectContaining({ domain: "used.test", justUsed: true }),
      ]),
    );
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

    let flushPartitionCalls = 0;
    let captureCalls = 0;
    let flushPendingCalls = 0;
    harness.deps = {
      ...harness.deps,
      remotePartitions: {
        ...harness.deps.remotePartitions,
        flushPartition: async () => {
          flushPartitionCalls += 1;
        },
        captureCookies: async () => {
          captureCalls += 1;
          return [makeCookie("v24_sid", "v24.test")];
        },
        flushPendingWriteBack: (userId, hostId, send) => {
          flushPendingCalls += 1;
          return flushPendingRemotePartitionWriteBack(
            userId,
            hostId,
            (pending) =>
              send({
                pendingForgetAt: pending.pendingForgetAt,
                pendingRemovalDeltas: pending.pendingRemovalDeltas,
              }),
          );
        },
      },
    };

    const registry = new BrowserSessionsRegistry(harness.deps);
    registries.push(registry);

    const v24Session = await openRemoteStream(harness, registry, {
      windowId: "win-24",
      hostId: "remote-v24",
      minor: 4,
      scope: OPEN_BASE.scope,
    });
    await vi.waitFor(() =>
      expect(
        v24Session.framesOfKind("remoteDesktopLifecycleReady"),
      ).toHaveLength(1),
    );
    // Placement is accepted and a primary tab provisioned, so the version is
    // all that keeps the attach sync from running.
    v24Session.emit(acceptanceFrame("win-24", true), null);
    await provisionRemoteTab(v24Session, {
      hostId: "remote-v24",
      requestId: "req-v24",
      sessionId: "sess-v24",
      tabId: "tab-v24",
      requestedUrl: "https://v24.test/",
      profile: "primary",
      accept: true,
    });
    // The attach sync starts at acceptance, synchronously, with its flush.
    expect(flushPartitionCalls).toBe(0);
    expect(captureCalls).toBe(0);
    expect(flushPendingCalls).toBe(0);
    expect(v24Session.framesOfKind("remotePartitionCookiesSnapshot")).toEqual(
      [],
    );
    expect(v24Session.framesOfKind("forgetRemotePartitionCookies")).toEqual([]);
    expect(
      registry.sendRemotePartitionCookiesDelta(
        "user-1",
        "remote-v24",
        makeDelta("v24.test", [], [], 10),
        false,
      ),
    ).toBe(false);
    expect(
      registry.sendForgetRemotePartitionCookies("user-1", "remote-v24", 20),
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
        ...harness.deps.remotePartitions,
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
        acknowledgeForget: async () => undefined,
      },
    };

    const registry = new BrowserSessionsRegistry(harness.deps);
    registries.push(registry);

    const session = await openRemoteStream(harness, registry, {
      windowId: "win-race",
      hostId: "remote-race",
      minor: 6,
      scope: OPEN_BASE.scope,
    });
    await acceptRemoteDesktop(session, "win-race", true);
    await vi.waitFor(() => expect(captureAttempt).toBe(1));
    await provisionRemoteTab(session, {
      hostId: "remote-race",
      requestId: "req-race-init",
      sessionId: "sess-race",
      tabId: "tab-race",
      requestedUrl: "https://fresh.test/",
      profile: "primary",
      accept: true,
    });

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

    // Reconnect, accept placement, and have capture reject while a live delta is buffered: delta is persisted as pending.
    session.emitStatus("reconnecting");
    session.emitStatus("open");
    await vi.waitFor(() =>
      expect(session.framesOfKind("remoteDesktopLifecycleReady")).toHaveLength(
        2,
      ),
    );
    session.emit(acceptanceFrame("win-race", true), null);
    await vi.waitFor(() => expect(captureAttempt).toBe(3));
    const bufferedDelta = makeDelta(
      "buffered.test",
      [],
      [{ domain: "buffered.test", name: "sid", path: "/", valueDigest: null }],
      9_000,
    );
    expect(
      registry.sendRemotePartitionCookiesDelta(
        "user-1",
        "remote-race",
        bufferedDelta,
        false,
      ),
    ).toBe(true);
    thirdCapture.reject(new Error("capture failed"));
    expect(session.framesOfKind("remotePartitionCookiesSnapshot")).toHaveLength(
      1,
    );
    await vi.waitFor(() => expect(recordedPending).toEqual([bufferedDelta]));
  });
  it("never runs attach sync on @2.6 before remoteDesktopLifecycleAcceptance and keeps pending queue on disk on accepted: false", async () => {
    const harness = createRegistryHarness();
    const remoteEntry = makeRemoteDirectoryEntry({
      hostId: "remote-accept",
      kind: "personal",
      ownerId: "user-1",
      ownerKind: "user",
    });
    harness.publishDirectoryEntry("remote-accept", remoteEntry);
    harness.resolveHost = async () => remoteEntry;

    const partition = remotePartitionFor("user-1", "remote-accept");
    await recordRemotePartition({
      userId: "user-1",
      hostId: "remote-accept",
      partition,
    });
    await recordPendingRemotePartitionForget("user-1", "remote-accept", 777);
    await recordPendingRemotePartitionRemovals({
      userId: "user-1",
      hostId: "remote-accept",
      domain: "queued.test",
      removedKeys: [
        {
          domain: "queued.test",
          name: "queued_sid",
          path: "/",
          valueDigest: null,
        },
      ],
      presentCookies: [],
      capturedAt: 888,
    });

    let captureCalls = 0;
    harness.deps = {
      ...harness.deps,
      remotePartitions: {
        ...harness.deps.remotePartitions,
        captureCookies: async () => {
          captureCalls += 1;
          return [makeCookie("accept_sid", "accept.test")];
        },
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

    const session = await openRemoteStream(harness, registry, {
      windowId: "win-accept",
      hostId: "remote-accept",
      minor: 6,
      scope: OPEN_BASE.scope,
    });
    await vi.waitFor(() =>
      expect(session.framesOfKind("remoteDesktopLifecycleReady")).toHaveLength(
        1,
      ),
    );
    // Even if the host sends createElectronTab before acceptance, it is buffered until accepted: true.

    // While waiting for remoteDesktopLifecycleAcceptance, attach sync and write-back frames must not run.
    expect(captureCalls).toBe(0);
    expect(session.framesOfKind("remotePartitionCookiesSnapshot")).toEqual([]);
    expect(session.framesOfKind("forgetRemotePartitionCookies")).toEqual([]);
    expect(session.framesOfKind("remotePartitionCookiesDelta")).toEqual([]);
    expect(
      registry.sendRemotePartitionCookiesDelta(
        "user-1",
        "remote-accept",
        makeDelta("accept.test", [], [], 1_000),
        false,
      ),
    ).toBe(false);
    expect(
      registry.sendForgetRemotePartitionCookies(
        "user-1",
        "remote-accept",
        1_001,
      ),
    ).toBe(false);

    // Explicit refusal (accepted: false) leaves attach unrun and pending queue intact on disk.
    session.emit(acceptanceFrame("win-accept", false), null);
    await Promise.resolve();
    await Promise.resolve();

    expect(captureCalls).toBe(0);
    expect(session.framesOfKind("remotePartitionCookiesSnapshot")).toEqual([]);
    expect(
      registry.sendRemotePartitionCookiesDelta(
        "user-1",
        "remote-accept",
        makeDelta("accept.test", [], [], 1_002),
        false,
      ),
    ).toBe(false);
    expect(
      registry.sendForgetRemotePartitionCookies(
        "user-1",
        "remote-accept",
        1_003,
      ),
    ).toBe(false);

    await initRemotePartitionStore(browserRemotePartitionsFilePath());
    const reloaded = remotePartitionEntryFor("user-1", "remote-accept");
    expect(reloaded?.pendingForgetAt).toBe(777);
    expect(reloaded?.pendingRemovals).toHaveLength(1);
  });

  it("refuses sendRemotePartitionCookiesDelta when no stream holds an accepted primary tab (0 primary tabs or isolated-only)", async () => {
    const harness = createRegistryHarness();
    const remoteEntry = makeRemoteDirectoryEntry({
      hostId: "remote-no-primary",
      kind: "personal",
      ownerId: "user-1",
      ownerKind: "user",
    });
    harness.publishDirectoryEntry("remote-no-primary", remoteEntry);
    harness.resolveHost = async () => remoteEntry;
    harness.deps = {
      ...harness.deps,
      remotePartitions: {
        ...harness.deps.remotePartitions,
        captureCookies: async () => [],
      },
    };

    const registry = new BrowserSessionsRegistry(harness.deps);
    registries.push(registry);

    const session = await openRemoteStream(harness, registry, {
      windowId: "win-np",
      hostId: "remote-no-primary",
      minor: 6,
      scope: OPEN_BASE.scope,
    });
    await acceptRemoteDesktop(session, "win-np", true);
    await vi.waitFor(() =>
      expect(
        session.framesOfKind("remotePartitionCookiesSnapshot"),
      ).toHaveLength(1),
    );

    const delta = makeDelta(
      "np.test",
      [makeCookie("np_sid", "np.test")],
      [],
      500,
    );
    expect(
      registry.sendRemotePartitionCookiesDelta(
        "user-1",
        "remote-no-primary",
        delta,
        false,
      ),
    ).toBe(false);

    // An isolated-only tab (and even an unaccepted primary tab) still does not hold primary ownership.
    await provisionRemoteTab(session, {
      hostId: "remote-no-primary",
      requestId: "req-iso",
      sessionId: "sess-iso",
      tabId: "tab-iso",
      requestedUrl: "https://np.test/iso",
      profile: "isolated",
      accept: true,
    });
    await provisionRemoteTab(session, {
      hostId: "remote-no-primary",
      requestId: "req-unaccepted-prim",
      sessionId: "sess-up",
      tabId: "tab-up",
      requestedUrl: "https://np.test/up",
      profile: "primary",
      accept: false,
    });

    expect(
      registry.sendRemotePartitionCookiesDelta(
        "user-1",
        "remote-no-primary",
        delta,
        false,
      ),
    ).toBe(false);
    expect(session.framesOfKind("remotePartitionCookiesDelta")).toEqual([]);
  });

  it("routes deltas strictly to the stream holding a live primary tab when an independent or isolated-only stream connected first", async () => {
    const harness = createRegistryHarness();
    const remoteEntry = makeRemoteDirectoryEntry({
      hostId: "remote-multi",
      kind: "personal",
      ownerId: "user-1",
      ownerKind: "user",
    });
    harness.publishDirectoryEntry("remote-multi", remoteEntry);
    harness.resolveHost = async () => remoteEntry;
    harness.deps = {
      ...harness.deps,
      remotePartitions: {
        ...harness.deps.remotePartitions,
        captureCookies: async () => [],
      },
    };

    const registry = new BrowserSessionsRegistry(harness.deps);
    registries.push(registry);

    // First stream: independent scope, accepted, no primary tab.
    const indepSession = await openRemoteStream(harness, registry, {
      windowId: "win-indep",
      hostId: "remote-multi",
      minor: 6,
      scope: { kind: "independent" },
    });
    await acceptRemoteDesktop(indepSession, "win-indep", true);

    // Second stream: epic window holding ONLY an isolated tab.
    const isolatedWindowSession = await openRemoteStream(harness, registry, {
      windowId: "win-iso",
      hostId: "remote-multi",
      minor: 6,
      scope: OPEN_BASE.scope,
    });
    await acceptRemoteDesktop(isolatedWindowSession, "win-iso", true);
    await provisionRemoteTab(isolatedWindowSession, {
      hostId: "remote-multi",
      requestId: "req-win-iso",
      sessionId: "sess-iso",
      tabId: "tab-iso",
      requestedUrl: "https://multi.test/iso",
      profile: "isolated",
      accept: true,
    });

    // Third stream: epic window holding an accepted primary tab.
    const { session: primaryWindowSession } =
      await openAcceptedPrimaryRemoteStream(harness, registry, {
        windowId: "win-prim",
        hostId: "remote-multi",
        minor: 6,
        tabId: "tab-prim",
      });

    const delta = makeDelta(
      "multi.test",
      [makeCookie("multi_sid", "multi.test")],
      [],
      3_000,
    );
    expect(
      registry.sendRemotePartitionCookiesDelta(
        "user-1",
        "remote-multi",
        delta,
        false,
      ),
    ).toBe(true);

    expect(indepSession.framesOfKind("remotePartitionCookiesDelta")).toEqual(
      [],
    );
    expect(
      isolatedWindowSession.framesOfKind("remotePartitionCookiesDelta"),
    ).toEqual([]);
    expect(
      primaryWindowSession.framesOfKind("remotePartitionCookiesDelta"),
    ).toHaveLength(1);
  });

  it("keeps primary ownership live across host releaseElectronTab while releaseTab is in flight, and retires local ownership on notifyNativeTabClosed", async () => {
    const harness = createRegistryHarness();
    const remoteEntry = makeRemoteDirectoryEntry({
      hostId: "remote-rel",
      kind: "personal",
      ownerId: "user-1",
      ownerKind: "user",
    });
    harness.publishDirectoryEntry("remote-rel", remoteEntry);
    harness.resolveHost = async () => remoteEntry;

    let pendingReleaseGate = Promise.withResolvers<boolean>();
    harness.deps = {
      ...harness.deps,
      remotePartitions: {
        ...harness.deps.remotePartitions,
        captureCookies: async () => [],
      },
      tabs: {
        ...harness.tabs.port,
        releaseTab: async (input) => {
          harness.tabs.released.push(input);
          return await pendingReleaseGate.promise;
        },
      },
    };

    const registry = new BrowserSessionsRegistry(harness.deps);
    registries.push(registry);

    const { session, capability } = await openAcceptedPrimaryRemoteStream(
      harness,
      registry,
      {
        windowId: "win-rel",
        hostId: "remote-rel",
        minor: 6,
        tabId: "tab-host-close",
      },
    );

    // Host releases the last primary tab: primaryReleasesInFlight keeps holdsLivePrimaryTab true
    // until releaseTab finishes (including onPartitionLastTabClosed inside BrowserViewManager.releaseTab).
    session.emit(
      {
        kind: "releaseElectronTab",
        hasBinaryPayload: false,
        sessionId: capability.sessionId,
        tabId: capability.tabId,
        registrationId: capability.registrationId,
      },
      null,
    );
    await vi.waitFor(() => expect(harness.tabs.released).toHaveLength(1));

    const inFlightDelta = makeDelta(
      "inflight.test",
      [makeCookie("inflight_sid", "inflight.test")],
      [],
      4_000,
    );
    expect(
      registry.sendRemotePartitionCookiesDelta(
        "user-1",
        "remote-rel",
        inFlightDelta,
        false,
      ),
    ).toBe(true);
    expect(session.framesOfKind("remotePartitionCookiesDelta")).toHaveLength(1);

    pendingReleaseGate.resolve(true);
    // The release has settled once it is answered.
    await vi.waitFor(() =>
      expect(
        session.framesOfKind("remotePartitionReleaseFlushed"),
      ).toHaveLength(1),
    );
    expect(
      registry.sendRemotePartitionCookiesDelta(
        "user-1",
        "remote-rel",
        makeDelta("after-host-close.test", [], [], 4_001),
        false,
      ),
    ).toBe(false);

    // Local tab close: stream holds primary ownership until notifyNativeTabClosed runs after flush.
    pendingReleaseGate = Promise.withResolvers<boolean>();
    const localCap = await provisionRemoteTab(session, {
      hostId: "remote-rel",
      requestId: "req-local-close",
      sessionId: "sess-local",
      tabId: "tab-local-close",
      requestedUrl: "https://localclose.test/",
      profile: "primary",
      accept: true,
    });
    expect(
      registry.sendRemotePartitionCookiesDelta(
        "user-1",
        "remote-rel",
        makeDelta(
          "before-native-close.test",
          [makeCookie("local_sid", "before-native-close.test")],
          [],
          5_000,
        ),
        false,
      ),
    ).toBe(true);
    expect(session.framesOfKind("remotePartitionCookiesDelta")).toHaveLength(2);

    registry.notifyNativeTabClosed(localCap);
    expect(
      registry.sendRemotePartitionCookiesDelta(
        "user-1",
        "remote-rel",
        makeDelta("after-native-close.test", [], [], 5_001),
        false,
      ),
    ).toBe(false);
  });

  it("tells a guest's home it closed on the stream holding its birth alone, once, and never below @2.6", async () => {
    const harness = createRegistryHarness();
    const remoteEntry = makeRemoteDirectoryEntry({
      hostId: "remote-gc",
      kind: "personal",
      ownerId: "user-1",
      ownerKind: "user",
    });
    harness.publishDirectoryEntry("remote-gc", remoteEntry);
    harness.resolveHost = async () => remoteEntry;
    harness.deps = {
      ...harness.deps,
      remotePartitions: {
        ...harness.deps.remotePartitions,
        captureCookies: async () => [],
      },
    };
    const registry = new BrowserSessionsRegistry(harness.deps);
    registries.push(registry);

    const closedHere = await openAcceptedPrimaryRemoteStream(
      harness,
      registry,
      { windowId: "win-a", hostId: "remote-gc", minor: 6, tabId: "tab-a" },
    );
    const sibling = await openAcceptedPrimaryRemoteStream(harness, registry, {
      windowId: "win-b",
      hostId: "remote-gc",
      minor: 6,
      tabId: "tab-b",
    });
    const olderHome = await openAcceptedPrimaryRemoteStream(harness, registry, {
      windowId: "win-c",
      hostId: "remote-gc",
      minor: 5,
      tabId: "tab-c",
    });

    registry.reportGuestsClosed(
      [closedHere.capability, olderHome.capability],
      "replaced",
    );
    // A repeat, whatever its reason, is not the stream's to send again.
    registry.reportGuestsClosed([closedHere.capability], "closedHere");

    expect(closedHere.session.framesOfKind("electronTabGuestClosed")).toEqual([
      {
        kind: "electronTabGuestClosed",
        hasBinaryPayload: false,
        sessionId: closedHere.capability.sessionId,
        tabId: closedHere.capability.tabId,
        registrationId: closedHere.capability.registrationId,
        reason: "replaced",
      },
    ]);
    expect(sibling.session.framesOfKind("electronTabGuestClosed")).toEqual([]);
    expect(olderHome.session.framesOfKind("electronTabGuestClosed")).toEqual(
      [],
    );
  });

  it("persists queued attach deltas via recordPendingRemovals if the holding primary tab closes mid-capture", async () => {
    const harness = createRegistryHarness();
    const remoteEntry = makeRemoteDirectoryEntry({
      hostId: "remote-mid",
      kind: "personal",
      ownerId: "user-1",
      ownerKind: "user",
    });
    harness.publishDirectoryEntry("remote-mid", remoteEntry);
    harness.resolveHost = async () => remoteEntry;

    const captureGate =
      Promise.withResolvers<readonly BrowserStorageCookie[]>();
    const recordedPending: BrowserRemotePartitionCookiesDelta[] = [];
    harness.deps = {
      ...harness.deps,
      remotePartitions: {
        ...harness.deps.remotePartitions,
        captureCookies: () => captureGate.promise,
        recordPendingRemovals: async ({ delta }) => {
          recordedPending.push(delta);
        },
      },
    };

    const registry = new BrowserSessionsRegistry(harness.deps);
    registries.push(registry);

    const session = await openRemoteStream(harness, registry, {
      windowId: "win-mid",
      hostId: "remote-mid",
      minor: 6,
      scope: OPEN_BASE.scope,
    });
    await acceptRemoteDesktop(session, "win-mid", true);
    const capability = await provisionRemoteTab(session, {
      hostId: "remote-mid",
      requestId: "req-mid",
      sessionId: "sess-mid",
      tabId: "tab-mid",
      requestedUrl: "https://mid.test/",
      profile: "primary",
      accept: true,
    });

    const queuedDelta = makeDelta(
      "mid.test",
      [makeCookie("mid_sid", "mid.test")],
      [],
      6_000,
    );
    expect(
      registry.sendRemotePartitionCookiesDelta(
        "user-1",
        "remote-mid",
        queuedDelta,
        false,
      ),
    ).toBe(true);
    expect(session.framesOfKind("remotePartitionCookiesDelta")).toEqual([]);

    // Primary tab closes before captureCookies resolves.
    registry.notifyNativeTabClosed(capability);
    captureGate.resolve([makeCookie("snap_mid", "snapmid.test")]);

    await vi.waitFor(() =>
      expect(
        session.framesOfKind("remotePartitionCookiesSnapshot"),
      ).toHaveLength(1),
    );
    expect(session.framesOfKind("remotePartitionCookiesDelta")).toEqual([]);
    await vi.waitFor(() => expect(recordedPending).toEqual([queuedDelta]));
  });

  it("never emits remote partition frames on accepted @2.5 streams with an active primary tab and keeps pendingForgetAt on disk", async () => {
    const harness = createRegistryHarness();
    const remoteEntry = makeRemoteDirectoryEntry({
      hostId: "remote-v25",
      kind: "personal",
      ownerId: "user-1",
      ownerKind: "user",
    });
    harness.publishDirectoryEntry("remote-v25", remoteEntry);
    harness.resolveHost = async () => remoteEntry;

    const partition = remotePartitionFor("user-1", "remote-v25");
    await recordRemotePartition({
      userId: "user-1",
      hostId: "remote-v25",
      partition,
    });
    await recordPendingRemotePartitionForget("user-1", "remote-v25", 777);

    let flushPartitionCalls = 0;
    let captureCalls = 0;
    let flushPendingCalls = 0;
    harness.deps = {
      ...harness.deps,
      remotePartitions: {
        ...harness.deps.remotePartitions,
        flushPartition: async () => {
          flushPartitionCalls += 1;
        },
        captureCookies: async () => {
          captureCalls += 1;
          return [makeCookie("v25_sid", "v25.test")];
        },
        flushPendingWriteBack: (userId, hostId, send) => {
          flushPendingCalls += 1;
          return flushPendingRemotePartitionWriteBack(
            userId,
            hostId,
            (pending) =>
              send({
                pendingForgetAt: pending.pendingForgetAt,
                pendingRemovalDeltas: pending.pendingRemovalDeltas,
              }),
          );
        },
      },
    };

    const registry = new BrowserSessionsRegistry(harness.deps);
    registries.push(registry);

    const { session: v25Session } = await openAcceptedPrimaryRemoteStream(
      harness,
      registry,
      {
        windowId: "win-25",
        hostId: "remote-v25",
        minor: 5,
        tabId: "tab-25",
      },
    );

    // The attach sync starts at acceptance, synchronously, with its flush.
    expect(flushPartitionCalls).toBe(0);
    expect(captureCalls).toBe(0);
    expect(flushPendingCalls).toBe(0);
    expect(v25Session.framesOfKind("remotePartitionCookiesSnapshot")).toEqual(
      [],
    );
    expect(v25Session.framesOfKind("forgetRemotePartitionCookies")).toEqual([]);
    expect(
      registry.sendRemotePartitionCookiesDelta(
        "user-1",
        "remote-v25",
        makeDelta("v25.test", [makeCookie("v25_delta", "v25.test")], [], 10),
        false,
      ),
    ).toBe(false);
    expect(
      registry.sendForgetRemotePartitionCookies("user-1", "remote-v25", 20),
    ).toBe(false);
    expect(v25Session.framesOfKind("remotePartitionCookiesDelta")).toEqual([]);
    expect(v25Session.framesOfKind("forgetRemotePartitionCookies")).toEqual([]);
    expect(
      harness.emitted.some(
        (entry) =>
          entry.windowId === "win-25" &&
          entry.envelope.event.kind === "status" &&
          entry.envelope.event.supportsReopenTabHere === true,
      ),
    ).toBe(true);

    // Pending forget stays persisted on disk across store reload.
    await initRemotePartitionStore(browserRemotePartitionsFilePath());
    expect(
      remotePartitionEntryFor("user-1", "remote-v25")?.pendingForgetAt,
    ).toBe(777);
  });

  it("sends a released primary tab's owed write-back on the releasing stream, ahead of that release's remotePartitionReleaseFlushed", async () => {
    const harness = createRegistryHarness();
    const home = makeRemoteDirectoryEntry({
      hostId: "remote-home",
      kind: "personal",
      ownerId: "user-1",
      ownerKind: "user",
    });
    harness.publishDirectoryEntry("remote-home", home);
    harness.resolveHost = async () => home;

    // What the real flush does with a sign-in still in its coalescing window:
    // hands the partition's owed change to the registry to route.
    const signIn = makeDelta(
      "app.test",
      [makeCookie("app_sid", "app.test")],
      [],
      5_000,
    );
    let routeTo: BrowserSessionsRegistry | null = null;
    let owed: BrowserRemotePartitionCookiesDelta | null = null;
    const flushed: string[] = [];
    harness.deps = {
      ...harness.deps,
      remotePartitions: {
        ...harness.deps.remotePartitions,
        captureCookies: async () => [makeCookie("attach_sid", "app.test")],
        flushPartition: async (userId, hostId) => {
          flushed.push(hostId);
          const delta = owed;
          owed = null;
          if (delta !== null) {
            routeTo?.sendRemotePartitionCookiesDelta(
              userId,
              hostId,
              delta,
              false,
            );
          }
        },
      },
    };
    const registry = new BrowserSessionsRegistry(harness.deps);
    registries.push(registry);
    routeTo = registry;

    // Two windows on one home, each holding a primary tab: either could carry
    // the change, and each connection reaches the home on its own transport.
    const { session: other } = await openAcceptedPrimaryRemoteStream(
      harness,
      registry,
      { windowId: "win-1", hostId: "remote-home", minor: 6, tabId: "tab-1" },
    );
    const { session: releasing, capability } =
      await openAcceptedPrimaryRemoteStream(harness, registry, {
        windowId: "win-2",
        hostId: "remote-home",
        minor: 6,
        tabId: "tab-2",
      });
    await vi.waitFor(() => {
      expect(other.framesOfKind("remotePartitionCookiesSnapshot")).toHaveLength(
        1,
      );
      expect(
        releasing.framesOfKind("remotePartitionCookiesSnapshot"),
      ).toHaveLength(1);
    });

    // The sign-in is still owed when the home releases the tab.
    flushed.length = 0;
    owed = signIn;
    releasing.emit(releaseFrame(capability), null);
    await vi.waitFor(() =>
      expect(
        releasing.framesOfKind("remotePartitionReleaseFlushed"),
      ).toHaveLength(1),
    );

    expect(flushed).toEqual(["remote-home"]);
    expect(
      releasing.sentFrames.filter(
        (frame) =>
          frame.kind === "remotePartitionCookiesDelta" ||
          frame.kind === "remotePartitionReleaseFlushed",
      ),
    ).toEqual([
      deltaFrameAt26(signIn),
      {
        kind: "remotePartitionReleaseFlushed",
        hasBinaryPayload: false,
        sessionId: capability.sessionId,
        tabId: capability.tabId,
        registrationId: capability.registrationId,
      },
    ]);
    expect(other.framesOfKind("remotePartitionCookiesDelta")).toEqual([]);
    expect(other.framesOfKind("remotePartitionReleaseFlushed")).toEqual([]);
  });

  it("keeps a stream its renderer let go of until the release of its last primary tab is answered, then lets it go", async () => {
    const harness = createRegistryHarness();
    const home = makeRemoteDirectoryEntry({
      hostId: "remote-demand",
      kind: "personal",
      ownerId: "user-1",
      ownerKind: "user",
    });
    harness.publishDirectoryEntry("remote-demand", home);
    harness.resolveHost = async () => home;
    const flushed: string[] = [];
    harness.deps = {
      ...harness.deps,
      remotePartitions: {
        ...harness.deps.remotePartitions,
        captureCookies: async () => [makeCookie("attach_sid", "app.test")],
        flushPartition: async (_userId, hostId) => {
          flushed.push(hostId);
        },
      },
    };
    const registry = new BrowserSessionsRegistry(harness.deps);
    registries.push(registry);

    const session = await openRemoteStream(harness, registry, {
      windowId: "win-demand",
      hostId: "remote-demand",
      minor: 6,
      scope: OPEN_BASE.scope,
    });
    // The snapshot is what lets this stream live on its tabs' demand alone.
    session.emit(snapshotFrame(), null);
    await acceptRemoteDesktop(session, "win-demand", true);
    const capability = await provisionRemoteTab(session, {
      hostId: "remote-demand",
      requestId: "req-demand",
      sessionId: "sess-demand",
      tabId: "tab-demand",
      requestedUrl: "https://app.test/",
      profile: "primary",
      accept: true,
    });
    await vi.waitFor(() =>
      expect(
        session.framesOfKind("remotePartitionCookiesSnapshot"),
      ).toHaveLength(1),
    );
    registry.close("win-demand", {
      scope: OPEN_BASE.scope,
      hostId: "remote-demand",
      identityKey: OPEN_BASE.identityKey,
    });
    await Promise.resolve();
    expect(harness.closedTransports).toEqual([]);

    flushed.length = 0;
    session.emit(releaseFrame(capability), null);
    await vi.waitFor(() => expect(harness.closedTransports).toEqual([0]));

    expect(flushed).toEqual(["remote-demand"]);
    expect(session.framesOfKind("remotePartitionReleaseFlushed")).toEqual([
      {
        kind: "remotePartitionReleaseFlushed",
        hasBinaryPayload: false,
        sessionId: capability.sessionId,
        tabId: capability.tabId,
        registrationId: capability.registrationId,
      },
    ]);
  });

  it("answers a release of an isolated tab without a flush, and sends no answer below @2.6", async () => {
    const harness = createRegistryHarness();
    const home26 = makeRemoteDirectoryEntry({
      hostId: "remote-26",
      kind: "personal",
      ownerId: "user-1",
      ownerKind: "user",
    });
    const home25 = makeRemoteDirectoryEntry({
      hostId: "remote-25",
      kind: "personal",
      ownerId: "user-1",
      ownerKind: "user",
    });
    const entries = new Map<string, RemoteHostDirectoryEntry>([
      ["remote-26", home26],
      ["remote-25", home25],
    ]);
    harness.publishDirectoryEntry("remote-26", home26);
    harness.publishDirectoryEntry("remote-25", home25);
    harness.resolveHost = async (hostId) => entries.get(hostId) ?? null;
    const flushed: string[] = [];
    harness.deps = {
      ...harness.deps,
      remotePartitions: {
        ...harness.deps.remotePartitions,
        captureCookies: async () => [makeCookie("attach_sid", "app.test")],
        flushPartition: async (_userId, hostId) => {
          flushed.push(hostId);
        },
      },
    };
    const registry = new BrowserSessionsRegistry(harness.deps);
    registries.push(registry);

    const isolated = await openRemoteStream(harness, registry, {
      windowId: "win-iso",
      hostId: "remote-26",
      minor: 6,
      scope: OPEN_BASE.scope,
    });
    await acceptRemoteDesktop(isolated, "win-iso", true);
    const isolatedTab = await provisionRemoteTab(isolated, {
      hostId: "remote-26",
      requestId: "req-iso",
      sessionId: "sess-iso",
      tabId: "tab-iso",
      requestedUrl: "https://app.test/",
      profile: "isolated",
      accept: true,
    });
    await vi.waitFor(() =>
      expect(
        isolated.framesOfKind("remotePartitionCookiesSnapshot"),
      ).toHaveLength(1),
    );
    flushed.length = 0;
    isolated.emit(releaseFrame(isolatedTab), null);
    await vi.waitFor(() =>
      expect(isolated.framesOfKind("remotePartitionReleaseFlushed")).toEqual([
        {
          kind: "remotePartitionReleaseFlushed",
          hasBinaryPayload: false,
          sessionId: isolatedTab.sessionId,
          tabId: isolatedTab.tabId,
          registrationId: isolatedTab.registrationId,
        },
      ]),
    );
    expect(flushed).toEqual([]);

    const { session: v25, capability: v25Tab } =
      await openAcceptedPrimaryRemoteStream(harness, registry, {
        windowId: "win-25",
        hostId: "remote-25",
        minor: 5,
        tabId: "tab-25",
      });
    const answer = vi.spyOn(
      BrowserSessionsStreamClient.prototype,
      "sendRemotePartitionReleaseFlushed",
    );
    flushed.length = 0;
    v25.emit(releaseFrame(v25Tab), null);
    // The release settles and asks for its answer, which @2.5 does not send.
    await vi.waitFor(() =>
      expect(answer).toHaveBeenCalledWith({
        sessionId: v25Tab.sessionId,
        tabId: v25Tab.tabId,
        registrationId: v25Tab.registrationId,
      }),
    );
    expect(answer.mock.results.at(-1)?.value).toBe(false);
    answer.mockRestore();
    expect(flushed).toEqual(["remote-25"]);
    expect(v25.framesOfKind("remotePartitionReleaseFlushed")).toEqual([]);
  });
  describe("with the host away (the resume mask)", () => {
    function storeBackedPartitions(
      harness: RegistryHarness,
      captureCookies: () => Promise<readonly BrowserStorageCookie[] | null>,
    ): void {
      harness.deps = {
        ...harness.deps,
        remotePartitions: {
          ...harness.deps.remotePartitions,
          flushPartition: async () => undefined,
          forgetEpoch: () => 0,
          captureCookies,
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
          acknowledgeForget: (userId, hostId, forgottenAt) =>
            acknowledgeRemotePartitionForget(userId, hostId, forgottenAt),
        },
      };
    }

    function pendingRemovalDomains(hostId: string): readonly string[] {
      return (
        remotePartitionEntryFor("user-1", hostId)?.pendingRemovals.map(
          (removal) => removal.domain,
        ) ?? []
      );
    }

    it("sends a live delta but answers false, so the caller keeps its removals", async () => {
      const harness = createRegistryHarness();
      const remoteEntry = makeRemoteDirectoryEntry({
        hostId: "remote-masked",
        kind: "personal",
        ownerId: "user-1",
        ownerKind: "user",
      });
      harness.publishDirectoryEntry("remote-masked", remoteEntry);
      harness.resolveHost = async () => remoteEntry;
      storeBackedPartitions(harness, async () => []);
      const registry = new BrowserSessionsRegistry(harness.deps);
      registries.push(registry);
      const { session } = await openAcceptedPrimaryRemoteStream(
        harness,
        registry,
        {
          windowId: "win-masked",
          hostId: "remote-masked",
          minor: 6,
          tabId: "tab-masked",
        },
      );
      await vi.waitFor(() =>
        expect(
          session.framesOfKind("remotePartitionCookiesSnapshot"),
        ).toHaveLength(1),
      );
      const removal = makeDelta(
        "masked.test",
        [],
        [{ domain: "masked.test", name: "sid", path: "/", valueDigest: null }],
        4_000,
      );

      harness.hostAttached = false;
      expect(
        registry.sendRemotePartitionCookiesDelta(
          "user-1",
          "remote-masked",
          removal,
          false,
        ),
      ).toBe(false);
      // Still sent once, on that stream: a resume delivers it in order.
      expect(session.framesOfKind("remotePartitionCookiesDelta")).toEqual([
        expect.objectContaining({ domain: "masked.test" }),
      ]);

      harness.hostAttached = true;
      expect(
        registry.sendRemotePartitionCookiesDelta(
          "user-1",
          "remote-masked",
          removal,
          false,
        ),
      ).toBe(true);
    });

    it("keeps on disk the removals an attach sync sends, flushed and buffered alike", async () => {
      const harness = createRegistryHarness();
      const remoteEntry = makeRemoteDirectoryEntry({
        hostId: "remote-masked-sync",
        kind: "personal",
        ownerId: "user-1",
        ownerKind: "user",
      });
      harness.publishDirectoryEntry("remote-masked-sync", remoteEntry);
      harness.resolveHost = async () => remoteEntry;
      await recordRemotePartition({
        userId: "user-1",
        hostId: "remote-masked-sync",
        partition: remotePartitionFor("user-1", "remote-masked-sync"),
      });
      await recordPendingRemotePartitionRemovals({
        userId: "user-1",
        hostId: "remote-masked-sync",
        domain: "offline.test",
        removedKeys: [
          {
            domain: "offline.test",
            name: "old_sid",
            path: "/",
            valueDigest: null,
          },
        ],
        presentCookies: [],
        capturedAt: 1_000,
      });
      const captureGate =
        Promise.withResolvers<readonly BrowserStorageCookie[]>();
      storeBackedPartitions(harness, () => captureGate.promise);
      const registry = new BrowserSessionsRegistry(harness.deps);
      registries.push(registry);
      const session = await openRemoteStream(harness, registry, {
        windowId: "win-masked-sync",
        hostId: "remote-masked-sync",
        minor: 6,
        scope: OPEN_BASE.scope,
      });
      await acceptRemoteDesktop(session, "win-masked-sync", true);
      await provisionRemoteTab(session, {
        hostId: "remote-masked-sync",
        requestId: "req-masked-sync",
        sessionId: "sess-masked-sync",
        tabId: "tab-masked-sync",
        requestedUrl: "https://masked.test/",
        profile: "primary",
        accept: true,
      });
      // Buffered behind the attach sync's snapshot read.
      expect(
        registry.sendRemotePartitionCookiesDelta(
          "user-1",
          "remote-masked-sync",
          makeDelta(
            "buffered.test",
            [],
            [
              {
                domain: "buffered.test",
                name: "sid",
                path: "/",
                valueDigest: null,
              },
            ],
            2_000,
          ),
          false,
        ),
      ).toBe(true);

      harness.hostAttached = false;
      captureGate.resolve([]);

      await vi.waitFor(() =>
        expect(
          session
            .framesOfKind("remotePartitionCookiesDelta")
            .map((frame) => frame.domain),
        ).toEqual(["offline.test", "buffered.test"]),
      );
      await vi.waitFor(() =>
        expect([...pendingRemovalDomains("remote-masked-sync")].sort()).toEqual(
          ["buffered.test", "offline.test"],
        ),
      );
      await initRemotePartitionStore(browserRemotePartitionsFilePath());
      expect([...pendingRemovalDomains("remote-masked-sync")].sort()).toEqual([
        "buffered.test",
        "offline.test",
      ]);
    });
  });

  it("keeps a rebuilt connection's attach buffer when the sync of the connection it replaced reads its snapshot late", async () => {
    const harness = createRegistryHarness();
    const home = makeRemoteDirectoryEntry({
      hostId: "remote-rebuilt",
      kind: "personal",
      ownerId: "user-1",
      ownerKind: "user",
    });
    harness.publishDirectoryEntry("remote-rebuilt", home);
    harness.resolveHost = async () => home;
    const captures: PromiseWithResolvers<readonly BrowserStorageCookie[]>[] =
      [];
    const recordedPending: BrowserRemotePartitionCookiesDelta[] = [];
    harness.deps = {
      ...harness.deps,
      remotePartitions: {
        ...harness.deps.remotePartitions,
        captureCookies: () => {
          const capture =
            Promise.withResolvers<readonly BrowserStorageCookie[]>();
          captures.push(capture);
          return capture.promise;
        },
        recordPendingRemovals: async ({ delta }) => {
          recordedPending.push(delta);
        },
      },
    };
    const registry = new BrowserSessionsRegistry(harness.deps);
    registries.push(registry);

    const session = await openRemoteStream(harness, registry, {
      windowId: "win-rebuilt",
      hostId: "remote-rebuilt",
      minor: 6,
      scope: OPEN_BASE.scope,
    });
    await acceptRemoteDesktop(session, "win-rebuilt", true);
    await vi.waitFor(() => expect(captures).toHaveLength(1));

    // The connection is rebuilt while its attach sync still reads the
    // snapshot, and the new connection's sync starts reading its own.
    session.emitStatus("reconnecting");
    session.emitStatus("open");
    await vi.waitFor(() =>
      expect(session.framesOfKind("remoteDesktopLifecycleReady")).toHaveLength(
        2,
      ),
    );
    session.emit(acceptanceFrame("win-rebuilt", true), null);
    await vi.waitFor(() => expect(captures).toHaveLength(2));
    await provisionRemoteTab(session, {
      hostId: "remote-rebuilt",
      requestId: "req-rebuilt",
      sessionId: "sess-rebuilt",
      tabId: "tab-rebuilt",
      requestedUrl: "https://rebuilt.test/",
      profile: "primary",
      accept: true,
    });
    const signIn = makeDelta(
      "rebuilt.test",
      [makeCookie("rebuilt_sid", "rebuilt.test")],
      [],
      7_000,
    );
    expect(
      registry.sendRemotePartitionCookiesDelta(
        "user-1",
        "remote-rebuilt",
        signIn,
        false,
      ),
    ).toBe(true);

    // Reactions run in the order the reads settle, so the replaced sync sees
    // its read back first and ends before the current one goes on.
    const attachCookies = [makeCookie("attach_sid", "rebuilt.test")];
    captures[0]?.resolve([makeCookie("stale_sid", "rebuilt.test")]);
    captures[1]?.resolve(attachCookies);

    await vi.waitFor(() =>
      expect(session.framesOfKind("remotePartitionCookiesDelta")).toHaveLength(
        1,
      ),
    );
    expect(
      session.sentFrames.filter(
        (frame) =>
          frame.kind === "remotePartitionCookiesSnapshot" ||
          frame.kind === "remotePartitionCookiesDelta",
      ),
    ).toEqual([
      {
        kind: "remotePartitionCookiesSnapshot",
        hasBinaryPayload: false,
        cookies: attachCookies,
        capturedAt: expect.any(Number),
      },
      deltaFrameAt26(signIn),
    ]);
    expect(recordedPending).toEqual([]);
  });

  it("starts an attach sync again on the same connection when a held reconnect cut it short", async () => {
    const harness = createRegistryHarness();
    const home = makeRemoteDirectoryEntry({
      hostId: "remote-held",
      kind: "personal",
      ownerId: "user-1",
      ownerKind: "user",
    });
    harness.publishDirectoryEntry("remote-held", home);
    harness.resolveHost = async () => home;
    const captures: PromiseWithResolvers<readonly BrowserStorageCookie[]>[] =
      [];
    const recordedPending: BrowserRemotePartitionCookiesDelta[] = [];
    harness.deps = {
      ...harness.deps,
      remotePartitions: {
        ...harness.deps.remotePartitions,
        captureCookies: () => {
          const capture =
            Promise.withResolvers<readonly BrowserStorageCookie[]>();
          captures.push(capture);
          return capture.promise;
        },
        recordPendingRemovals: async ({ delta }) => {
          recordedPending.push(delta);
        },
      },
    };
    const registry = new BrowserSessionsRegistry(harness.deps);
    registries.push(registry);

    const session = await openRemoteStream(harness, registry, {
      windowId: "win-held",
      hostId: "remote-held",
      minor: 6,
      scope: OPEN_BASE.scope,
    });
    await acceptRemoteDesktop(session, "win-held", true);
    await vi.waitFor(() => expect(captures).toHaveLength(1));
    await provisionRemoteTab(session, {
      hostId: "remote-held",
      requestId: "req-held",
      sessionId: "sess-held",
      tabId: "tab-held",
      requestedUrl: "https://held.test/",
      profile: "primary",
      accept: true,
    });
    const signIn = makeDelta(
      "held.test",
      [makeCookie("held_sid", "held.test")],
      [],
      8_000,
    );
    expect(
      registry.sendRemotePartitionCookiesDelta(
        "user-1",
        "remote-held",
        signIn,
        false,
      ),
    ).toBe(true);

    // The home holds the subscription through a reconnect while the snapshot
    // is read. The sync is cut short and keeps what it buffered on disk.
    session.emitContinuityStatus("reconnecting", "held");
    captures[0]?.resolve([makeCookie("stale_sid", "held.test")]);
    await vi.waitFor(() => expect(recordedPending).toEqual([signIn]));
    expect(session.framesOfKind("remotePartitionCookiesSnapshot")).toEqual([]);

    // The same connection continues, and its attach sync runs again.
    session.emitContinuityStatus("open", "continued");
    await vi.waitFor(() => expect(captures).toHaveLength(2));
    const attachCookies = [makeCookie("held_sid", "held.test")];
    captures[1]?.resolve(attachCookies);
    await vi.waitFor(() =>
      expect(
        session.framesOfKind("remotePartitionCookiesSnapshot"),
      ).toHaveLength(1),
    );
    expect(session.framesOfKind("remotePartitionCookiesSnapshot")).toEqual([
      {
        kind: "remotePartitionCookiesSnapshot",
        hasBinaryPayload: false,
        cookies: attachCookies,
        capturedAt: expect.any(Number),
      },
    ]);
  });

  it("queues a change made during a primary tab's release on the releasing stream while its attach sync reads, ahead of the answer", async () => {
    const harness = createRegistryHarness();
    const home = makeRemoteDirectoryEntry({
      hostId: "remote-two",
      kind: "personal",
      ownerId: "user-1",
      ownerKind: "user",
    });
    harness.publishDirectoryEntry("remote-two", home);
    harness.resolveHost = async () => home;
    let captureCalls = 0;
    const secondCapture =
      Promise.withResolvers<readonly BrowserStorageCookie[]>();
    harness.deps = {
      ...harness.deps,
      remotePartitions: {
        ...harness.deps.remotePartitions,
        captureCookies: () => {
          captureCalls += 1;
          return captureCalls === 1
            ? Promise.resolve([makeCookie("first_sid", "two.test")])
            : secondCapture.promise;
        },
      },
    };
    const registry = new BrowserSessionsRegistry(harness.deps);
    registries.push(registry);

    // The first window on the home is synced. The second window's attach
    // sync is still reading its snapshot.
    const { session: synced } = await openAcceptedPrimaryRemoteStream(
      harness,
      registry,
      { windowId: "win-1", hostId: "remote-two", minor: 6, tabId: "tab-1" },
    );
    await vi.waitFor(() =>
      expect(
        synced.framesOfKind("remotePartitionCookiesSnapshot"),
      ).toHaveLength(1),
    );
    const { session: releasing, capability } =
      await openAcceptedPrimaryRemoteStream(harness, registry, {
        windowId: "win-2",
        hostId: "remote-two",
        minor: 6,
        tabId: "tab-2",
      });
    await vi.waitFor(() => expect(captureCalls).toBe(2));

    // The home releases the second window's tab, and a sign-in in it lands
    // before that window's attach sync has read its snapshot.
    releasing.emit(releaseFrame(capability), null);
    const signIn = makeDelta(
      "two.test",
      [makeCookie("two_sid", "two.test")],
      [],
      9_000,
    );
    expect(
      registry.sendRemotePartitionCookiesDelta(
        "user-1",
        "remote-two",
        signIn,
        false,
      ),
    ).toBe(true);
    expect(synced.framesOfKind("remotePartitionCookiesDelta")).toEqual([]);

    const attachCookies = [makeCookie("second_sid", "two.test")];
    secondCapture.resolve(attachCookies);
    await vi.waitFor(() =>
      expect(
        releasing.framesOfKind("remotePartitionReleaseFlushed"),
      ).toHaveLength(1),
    );
    expect(
      releasing.sentFrames.filter(
        (frame) =>
          frame.kind === "remotePartitionCookiesSnapshot" ||
          frame.kind === "remotePartitionCookiesDelta" ||
          frame.kind === "remotePartitionReleaseFlushed",
      ),
    ).toEqual([
      {
        kind: "remotePartitionCookiesSnapshot",
        hasBinaryPayload: false,
        cookies: attachCookies,
        capturedAt: expect.any(Number),
      },
      deltaFrameAt26(signIn),
      {
        kind: "remotePartitionReleaseFlushed",
        hasBinaryPayload: false,
        sessionId: capability.sessionId,
        tabId: capability.tabId,
        registrationId: capability.registrationId,
      },
    ]);
    expect(synced.framesOfKind("remotePartitionCookiesDelta")).toEqual([]);
  });

  it("answers a release only after an attach sync that restarted during the release's flush has sent what the flush queued", async () => {
    const harness = createRegistryHarness();
    const home = makeRemoteDirectoryEntry({
      hostId: "remote-restart",
      kind: "personal",
      ownerId: "user-1",
      ownerKind: "user",
    });
    harness.publishDirectoryEntry("remote-restart", home);
    harness.resolveHost = async () => home;
    const captures: PromiseWithResolvers<readonly BrowserStorageCookie[]>[] =
      [];
    const releaseFlushGate = Promise.withResolvers<void>();
    let releaseFlushArmed = false;
    let releaseFlushStarted = false;
    let routeTo: BrowserSessionsRegistry | null = null;
    const signIn = makeDelta(
      "restart.test",
      [makeCookie("restart_sid", "restart.test")],
      [],
      10_000,
    );
    harness.deps = {
      ...harness.deps,
      remotePartitions: {
        ...harness.deps.remotePartitions,
        captureCookies: () => {
          const capture =
            Promise.withResolvers<readonly BrowserStorageCookie[]>();
          captures.push(capture);
          return capture.promise;
        },
        // The pending write-back is read from disk, which finishes on a later
        // turn than anything the release still has to do.
        flushPendingWriteBack: async () => {
          await new Promise((resolve) => setImmediate(resolve));
          return true;
        },
        // The release's flush hands the owed sign-in to the registry; the
        // attach syncs' own flushes owe nothing.
        flushPartition: async (userId, hostId) => {
          if (!releaseFlushArmed) return;
          releaseFlushArmed = false;
          releaseFlushStarted = true;
          await releaseFlushGate.promise;
          routeTo?.sendRemotePartitionCookiesDelta(
            userId,
            hostId,
            signIn,
            false,
          );
        },
      },
    };
    const registry = new BrowserSessionsRegistry(harness.deps);
    registries.push(registry);
    routeTo = registry;

    const session = await openRemoteStream(harness, registry, {
      windowId: "win-restart",
      hostId: "remote-restart",
      minor: 6,
      scope: OPEN_BASE.scope,
    });
    await acceptRemoteDesktop(session, "win-restart", true);
    await vi.waitFor(() => expect(captures).toHaveLength(1));
    const capability = await provisionRemoteTab(session, {
      hostId: "remote-restart",
      requestId: "req-restart",
      sessionId: "sess-restart",
      tabId: "tab-restart",
      requestedUrl: "https://restart.test/",
      profile: "primary",
      accept: true,
    });

    // The home releases the tab while the attach sync reads its snapshot, and
    // a held reconnect then cuts that sync short. The release's flush starts.
    releaseFlushArmed = true;
    session.emit(releaseFrame(capability), null);
    session.emitContinuityStatus("reconnecting", "held");
    captures[0]?.resolve([makeCookie("stale_sid", "restart.test")]);
    await vi.waitFor(() => expect(releaseFlushStarted).toBe(true));

    // The connection continues during the flush, so its attach sync starts
    // again, and the flush's sign-in is queued behind that sync's snapshot.
    session.emitContinuityStatus("open", "continued");
    await vi.waitFor(() => expect(captures).toHaveLength(2));
    const attachCookies = [makeCookie("restart_sid", "restart.test")];
    releaseFlushGate.resolve();
    captures[1]?.resolve(attachCookies);

    await vi.waitFor(() =>
      expect(
        session.framesOfKind("remotePartitionReleaseFlushed"),
      ).toHaveLength(1),
    );
    expect(
      session.sentFrames.filter(
        (frame) =>
          frame.kind === "remotePartitionCookiesSnapshot" ||
          frame.kind === "remotePartitionCookiesDelta" ||
          frame.kind === "remotePartitionReleaseFlushed",
      ),
    ).toEqual([
      {
        kind: "remotePartitionCookiesSnapshot",
        hasBinaryPayload: false,
        cookies: attachCookies,
        capturedAt: expect.any(Number),
      },
      deltaFrameAt26(signIn),
      {
        kind: "remotePartitionReleaseFlushed",
        hasBinaryPayload: false,
        sessionId: capability.sessionId,
        tabId: capability.tabId,
        registrationId: capability.registrationId,
      },
    ]);
  });

  describe("a removal's answer", () => {
    it("names each removal it sends a 2.7 home, and holds its site against each create until the home answers it", async () => {
      const capturedAt = Date.now();
      const { harness, registry } = registryForHome(
        "remote-answer",
        registries,
        {},
      );
      const { session } = await openAcceptedPrimaryRemoteStream(
        harness,
        registry,
        {
          windowId: "win-1",
          hostId: "remote-answer",
          minor: 7,
          tabId: "tab-1",
        },
      );
      await vi.waitFor(() =>
        expect(
          session.framesOfKind("remotePartitionCookiesSnapshot"),
        ).toHaveLength(1),
      );

      expect(
        registry.sendRemotePartitionCookiesDelta(
          "user-1",
          "remote-answer",
          makeDelta("gone.test", [], [GONE_KEY], capturedAt),
          false,
        ),
      ).toBe(true);
      const [removalId] = removalIdsSent(session);
      if (removalId === undefined) throw new Error("expected a named removal");
      expect(
        unansweredRemotePartitionRemovals("user-1", "remote-answer"),
      ).toEqual([
        {
          domain: "gone.test",
          cookies: [],
          removedKeys: [GONE_KEY],
          capturedAt,
          removalId,
        },
      ]);
      expect(
        await homePartitionOfCreate(harness, session, "tab-before-answer"),
      ).toMatchObject({ unansweredRemovalSites: ["gone.test"] });

      session.emit(removalAnswer(removalId), null);

      expect(
        unansweredRemotePartitionRemovals("user-1", "remote-answer"),
      ).toEqual([]);
      expect(
        await homePartitionOfCreate(harness, session, "tab-after-answer"),
      ).toMatchObject({ unansweredRemovalSites: [] });
    });

    it("holds a site whose removal waits in the attach's buffer against a create arriving meanwhile, until it is sent", async () => {
      let releaseCapture: (
        cookies: readonly BrowserStorageCookie[],
      ) => void = () => undefined;
      const capture = new Promise<readonly BrowserStorageCookie[]>(
        (resolve) => {
          releaseCapture = resolve;
        },
      );
      let captureAsked = false;
      const { harness, registry } = registryForHome(
        "remote-buffered",
        registries,
        {
          captureCookies: () => {
            captureAsked = true;
            return capture;
          },
        },
      );
      const { session } = await openAcceptedPrimaryRemoteStream(
        harness,
        registry,
        {
          windowId: "win-1",
          hostId: "remote-buffered",
          minor: 7,
          tabId: "tab-1",
        },
      );
      await vi.waitFor(() => expect(captureAsked).toBe(true));

      // The attach is reading the partition: the removal waits behind it.
      expect(
        registry.sendRemotePartitionCookiesDelta(
          "user-1",
          "remote-buffered",
          makeDelta("gone.test", [], [GONE_KEY], Date.now()),
          false,
        ),
      ).toBe(true);
      expect(removalIdsSent(session)).toEqual([]);
      expect(
        await homePartitionOfCreate(harness, session, "tab-buffered"),
      ).toMatchObject({
        unansweredRemovalSites: [],
        unsentRemovalSites: ["gone.test"],
      });

      releaseCapture([]);
      await vi.waitFor(() => expect(removalIdsSent(session)).toHaveLength(1));
      expect(
        await homePartitionOfCreate(harness, session, "tab-sent"),
      ).toMatchObject({
        unansweredRemovalSites: ["gone.test"],
        unsentRemovalSites: [],
      });
    });

    it("holds a site whose removal the partition made and has not yet sent home against a create arriving now", async () => {
      const { harness, registry } = registryForHome(
        "remote-unsent",
        registries,
        {},
      );
      const { session } = await openAcceptedPrimaryRemoteStream(
        harness,
        registry,
        {
          windowId: "win-1",
          hostId: "remote-unsent",
          minor: 7,
          tabId: "tab-1",
        },
      );
      await vi.waitFor(() =>
        expect(
          session.framesOfKind("remotePartitionCookiesSnapshot"),
        ).toHaveLength(1),
      );

      harness.unsentPartitionRemovalSites = ["gone.test"];

      expect(
        await homePartitionOfCreate(harness, session, "tab-unsent"),
      ).toMatchObject({
        unansweredRemovalSites: [],
        unsentRemovalSites: ["gone.test"],
      });
    });

    it("sends a 2.7 home each removal it has not answered again at the next attach, under the same id and ahead of the snapshot", async () => {
      const capturedAt = Date.now();
      const { harness, registry } = registryForHome(
        "remote-resend",
        registries,
        {},
      );
      const { session } = await openAcceptedPrimaryRemoteStream(
        harness,
        registry,
        {
          windowId: "win-1",
          hostId: "remote-resend",
          minor: 7,
          tabId: "tab-1",
        },
      );
      await vi.waitFor(() =>
        expect(
          session.framesOfKind("remotePartitionCookiesSnapshot"),
        ).toHaveLength(1),
      );
      registry.sendRemotePartitionCookiesDelta(
        "user-1",
        "remote-resend",
        makeDelta(
          "gone.test",
          [makeCookie("kept", "gone.test")],
          [GONE_KEY],
          capturedAt,
        ),
        false,
      );
      const [removalId] = removalIdsSent(session);

      // Rebuilt before the answer: whatever was in flight is gone.
      session.emitStatus("reconnecting");
      session.emitStatus("open");
      await vi.waitFor(() =>
        expect(
          session.framesOfKind("remoteDesktopLifecycleReady"),
        ).toHaveLength(2),
      );
      session.emit(acceptanceFrame("win-1", true), null);
      expect(
        await homePartitionOfCreate(harness, session, "tab-on-new-connection"),
      ).toMatchObject({ unansweredRemovalSites: ["gone.test"] });
      await vi.waitFor(() =>
        expect(
          session.framesOfKind("remotePartitionCookiesSnapshot"),
        ).toHaveLength(2),
      );

      expect(session.framesOfKind("remotePartitionCookiesDelta")[1]).toEqual({
        kind: "remotePartitionCookiesDelta",
        hasBinaryPayload: false,
        domain: "gone.test",
        cookies: [],
        removedKeys: [GONE_KEY],
        capturedAt,
        removalId,
      });
      expect(
        session.sentFrames
          .map((frame) => frame.kind)
          .filter(
            (kind) =>
              kind === "remotePartitionCookiesDelta" ||
              kind === "remotePartitionCookiesSnapshot",
          )
          .slice(-2),
      ).toEqual([
        "remotePartitionCookiesDelta",
        "remotePartitionCookiesSnapshot",
      ]);
    });

    it("holds a removal's site on every window's connection to the home until each hears the answer", async () => {
      const { harness, registry } = registryForHome(
        "remote-shared",
        registries,
        {},
      );
      const { session: first } = await openAcceptedPrimaryRemoteStream(
        harness,
        registry,
        {
          windowId: "win-1",
          hostId: "remote-shared",
          minor: 7,
          tabId: "tab-1",
        },
      );
      const { session: second } = await openAcceptedPrimaryRemoteStream(
        harness,
        registry,
        {
          windowId: "win-2",
          hostId: "remote-shared",
          minor: 7,
          tabId: "tab-2",
        },
      );
      await vi.waitFor(() => {
        expect(
          first.framesOfKind("remotePartitionCookiesSnapshot"),
        ).toHaveLength(1);
        expect(
          second.framesOfKind("remotePartitionCookiesSnapshot"),
        ).toHaveLength(1);
      });

      registry.sendRemotePartitionCookiesDelta(
        "user-1",
        "remote-shared",
        makeDelta("gone.test", [], [GONE_KEY], Date.now()),
        false,
      );
      const [removalId] = removalIdsSent(first);
      if (removalId === undefined) throw new Error("expected a named removal");
      expect(second.framesOfKind("remotePartitionCookiesDelta")).toEqual([]);

      // The home answers on each connection it holds, and the two answers
      // reach this desktop apart.
      first.emit(removalAnswer(removalId), null);
      expect(
        await homePartitionOfCreate(harness, second, "tab-second-unanswered"),
      ).toMatchObject({ unansweredRemovalSites: ["gone.test"] });
      second.emit(removalAnswer(removalId), null);
      expect(
        await homePartitionOfCreate(harness, second, "tab-second-answered"),
      ).toMatchObject({ unansweredRemovalSites: [] });
    });

    it("sends a 2.6 home its removals as before: unnamed, kept for no answer, and holding no create back", async () => {
      const { harness, registry } = registryForHome(
        "remote-26",
        registries,
        {},
      );
      const { session } = await openAcceptedPrimaryRemoteStream(
        harness,
        registry,
        { windowId: "win-1", hostId: "remote-26", minor: 6, tabId: "tab-1" },
      );
      await vi.waitFor(() =>
        expect(
          session.framesOfKind("remotePartitionCookiesSnapshot"),
        ).toHaveLength(1),
      );
      registry.sendRemotePartitionCookiesDelta(
        "user-1",
        "remote-26",
        makeDelta("gone.test", [], [GONE_KEY], Date.now()),
        false,
      );

      expect(session.framesOfKind("remotePartitionCookiesDelta")).toHaveLength(
        1,
      );
      expect(unansweredRemotePartitionRemovals("user-1", "remote-26")).toEqual(
        [],
      );
      expect(
        await homePartitionOfCreate(harness, session, "tab-2"),
      ).toMatchObject({ unansweredRemovalSites: null });
    });

    it("sends again at a connection's attach the removals it holds, though another connection's answer retired them first", async () => {
      const { harness, registry } = registryForHome(
        "remote-late",
        registries,
        {},
      );
      const { session: first } = await openAcceptedPrimaryRemoteStream(
        harness,
        registry,
        { windowId: "win-1", hostId: "remote-late", minor: 7, tabId: "tab-1" },
      );
      await vi.waitFor(() =>
        expect(
          first.framesOfKind("remotePartitionCookiesSnapshot"),
        ).toHaveLength(1),
      );
      const second = await openRemoteStream(harness, registry, {
        windowId: "win-2",
        hostId: "remote-late",
        minor: 7,
        scope: OPEN_BASE.scope,
      });
      registry.sendRemotePartitionCookiesDelta(
        "user-1",
        "remote-late",
        makeDelta("gone.test", [], [GONE_KEY], Date.now()),
        false,
      );
      const [removalId] = removalIdsSent(first);
      if (removalId === undefined) throw new Error("expected a named removal");

      // The first connection's answer retires it before the second attaches.
      first.emit(removalAnswer(removalId), null);
      expect(
        unansweredRemotePartitionRemovals("user-1", "remote-late"),
      ).toEqual([]);
      await acceptRemoteDesktop(second, "win-2", true);
      await vi.waitFor(() =>
        expect(
          second.framesOfKind("remotePartitionCookiesSnapshot"),
        ).toHaveLength(1),
      );

      expect(removalIdsSent(second)).toEqual([removalId]);
      expect(
        await homePartitionOfCreate(harness, second, "tab-second-held"),
      ).toMatchObject({ unansweredRemovalSites: ["gone.test"] });
      second.emit(removalAnswer(removalId), null);
      expect(
        await homePartitionOfCreate(harness, second, "tab-second-answered"),
      ).toMatchObject({ unansweredRemovalSites: [] });
    });
  });

  describe("a Remove all's answer", () => {
    it("names this desktop on every Remove all it sends a 2.7 home, the same on every window: pending on disk at attach, and live", async () => {
      const { harness, registry } = registryForHome(
        "remote-writer",
        registries,
        // Held by no connection, so each sends it from disk at its attach.
        { pendingForgetAt: () => null },
      );
      await recordRemotePartition({
        userId: "user-1",
        hostId: "remote-writer",
        partition: remotePartitionFor("user-1", "remote-writer"),
      });
      await recordPendingRemotePartitionForget("user-1", "remote-writer", 800);
      const windows: FakeStreamSession[] = [];
      for (const n of [1, 2]) {
        const { session } = await openAcceptedPrimaryRemoteStream(
          harness,
          registry,
          {
            windowId: `win-${n}`,
            hostId: "remote-writer",
            minor: 7,
            tabId: `tab-${n}`,
          },
        );
        await vi.waitFor(() =>
          expect(
            session.framesOfKind("remotePartitionCookiesSnapshot"),
          ).toHaveLength(1),
        );
        windows.push(session);
      }
      expect(
        registry.sendForgetRemotePartitionCookies(
          "user-1",
          "remote-writer",
          900,
        ),
      ).toBe(true);

      const forget = (forgottenAt: number): unknown => ({
        kind: "forgetRemotePartitionCookies",
        hasBinaryPayload: false,
        forgottenAt,
        writerId: remotePartitionWriterId(),
      });
      expect(
        windows.map((session) =>
          session.framesOfKind("forgetRemotePartitionCookies"),
        ),
      ).toEqual([[forget(800), forget(900)], [forget(800)]]);
    });

    it("holds a Remove all on every live connection to the home from its start, until each hears its own answer", async () => {
      const forgets = forgetsOfHome();
      const { harness, registry } = registryForHome(
        "remote-forget",
        registries,
        forgets.port,
      );
      const { session: first } = await openAcceptedPrimaryRemoteStream(
        harness,
        registry,
        {
          windowId: "win-1",
          hostId: "remote-forget",
          minor: 7,
          tabId: "tab-1",
        },
      );
      const { session: second } = await openAcceptedPrimaryRemoteStream(
        harness,
        registry,
        {
          windowId: "win-2",
          hostId: "remote-forget",
          minor: 7,
          tabId: "tab-2",
        },
      );

      forgets.start(registry, 900);
      first.emit(forgetAnswer(900), null);

      // The second connection may still carry a create the home built before
      // it applied the forget.
      expect(
        await homePartitionOfCreate(harness, second, "tab-second-held"),
      ).toMatchObject({ forgetUnanswered: true });
      expect(
        await homePartitionOfCreate(harness, first, "tab-first-answered"),
      ).toMatchObject({ forgetUnanswered: false });
      second.emit(forgetAnswer(900), null);
      expect(
        await homePartitionOfCreate(harness, second, "tab-second-answered"),
      ).toMatchObject({ forgetUnanswered: false });
    });

    it("holds a pending Remove all on each connection that opens, and sends it there ahead of every removal, so it hears its own answer", async () => {
      const forgets = forgetsOfHome();
      const { harness, registry } = registryForHome(
        "remote-forget",
        registries,
        forgets.port,
      );
      forgets.start(registry, 900);
      await recordUnansweredRemotePartitionRemoval({
        userId: "user-1",
        hostId: "remote-forget",
        removalId: "removal-after-forget",
        delta: makeDelta("gone.test", [], [GONE_KEY], 1_000),
      });
      const { session: first } = await openAcceptedPrimaryRemoteStream(
        harness,
        registry,
        {
          windowId: "win-1",
          hostId: "remote-forget",
          minor: 7,
          tabId: "tab-1",
        },
      );
      const { session: second } = await openAcceptedPrimaryRemoteStream(
        harness,
        registry,
        {
          windowId: "win-2",
          hostId: "remote-forget",
          minor: 7,
          tabId: "tab-2",
        },
      );
      await vi.waitFor(() => {
        for (const session of [first, second]) {
          expect(
            session.framesOfKind("remotePartitionCookiesSnapshot"),
          ).toHaveLength(1);
        }
      });

      for (const session of [first, second]) {
        expect(writeBackKinds(session)).toEqual([
          "forgetRemotePartitionCookies",
          "remotePartitionCookiesDelta",
          "remotePartitionCookiesSnapshot",
        ]);
        expect(session.framesOfKind("forgetRemotePartitionCookies")).toEqual([
          {
            kind: "forgetRemotePartitionCookies",
            hasBinaryPayload: false,
            forgottenAt: 900,
            writerId: remotePartitionWriterId(),
          },
        ]);
        expect(removalIdsSent(session)).toEqual(["removal-after-forget"]);
      }
      first.emit(forgetAnswer(900), null);
      expect(
        await homePartitionOfCreate(harness, second, "tab-second-held"),
      ).toMatchObject({ forgetUnanswered: true });
      second.emit(forgetAnswer(900), null);
      expect(
        await homePartitionOfCreate(harness, second, "tab-second-answered"),
      ).toMatchObject({ forgetUnanswered: false });

      // Opened once a connection has heard it answered, a connection holds
      // none and sends none.
      const { session: third } = await openAcceptedPrimaryRemoteStream(
        harness,
        registry,
        {
          windowId: "win-3",
          hostId: "remote-forget",
          minor: 7,
          tabId: "tab-3",
        },
      );
      await vi.waitFor(() =>
        expect(
          third.framesOfKind("remotePartitionCookiesSnapshot"),
        ).toHaveLength(1),
      );
      expect(third.framesOfKind("forgetRemotePartitionCookies")).toEqual([]);
      expect(
        await homePartitionOfCreate(harness, third, "tab-third"),
      ).toMatchObject({ forgetUnanswered: false });
    });
  });
});

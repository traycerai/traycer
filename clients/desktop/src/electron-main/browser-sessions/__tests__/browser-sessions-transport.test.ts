import { beforeEach, describe, expect, it, vi } from "vitest";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import type { BearerSourceProvider } from "@traycer-clients/shared/auth/bearer-source";
import {
  createHostTokenSource,
  createMemoryHostTokenPersistence,
  type HostTokenMintOutcome,
} from "@traycer-clients/shared/auth/host-token-source";
import {
  poolHostDirectoryEntry,
  type HostDirectoryEntry,
  type HostKind,
} from "@traycer-clients/shared/host-client/host-directory";
import {
  hostListItemToDirectoryEntry,
  type RemoteHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import { verifiedDirectory } from "./browser-sessions-stream-fixture";
import {
  staticKeyHex,
  pqKeyWire,
} from "@traycer-clients/shared/test-fixtures/pq-public-keys";

/**
 * The stream carries the whole cookie jar. Reject team hosts, the server
 * pool and unknown targets before building a transport. Personal remote
 * hosts use main's host-only token. Personal sandboxes can connect but
 * must accept this desktop before receiving the jar.
 */

vi.mock("../../app/logger", () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  describeLogError: (error: unknown) => String(error),
}));

const remote = vi.hoisted(() => {
  const start = vi.fn<() => void>();
  const close = vi.fn<() => void>();
  const state = { ready: false, hostAttached: false };
  const hostAttachedListeners = new Set<() => void>();
  const recoveredListeners = new Set<() => void>();
  const session = {
    start,
    close,
    isReady: () => state.ready,
    isHostAttached: () => state.hostAttached,
    subscribeHostAttached: (listener: () => void) => {
      hostAttachedListeners.add(listener);
      return () => {
        hostAttachedListeners.delete(listener);
      };
    },
    subscribeAvailabilityRecovered: (listener: () => void) => {
      recoveredListeners.add(listener);
      return () => {
        recoveredListeners.delete(listener);
      };
    },
  };
  return {
    start,
    close,
    state,
    hostAttachedListeners,
    recoveredListeners,
    createRemoteHostTransport: vi.fn(
      (_options: {
        readonly opensReleasedWay: () => boolean;
        readonly hostPqPublicKey: string | null;
      }) => ({
        session,
        streamClient: {},
      }),
    ),
  };
});
vi.mock(
  "@traycer-clients/shared/host-transport/remote/index",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@traycer-clients/shared/host-transport/remote/index")
    >()),
    createRemoteHostTransport: remote.createRemoteHostTransport,
  }),
);

const wsStream = vi.hoisted(() => ({
  constructed: vi.fn<(options: { readonly hostId: string }) => void>(),
  close: vi.fn<(reason: string) => void>(),
}));
vi.mock("@traycer-clients/shared/host-transport/ws-stream-client", () => ({
  WsStreamClient: class {
    constructor(options: { readonly hostId: string }) {
      wsStream.constructed(options);
    }
    close(reason: string): void {
      wsStream.close(reason);
    }
  },
}));

import {
  openBrowserSessionsTransport,
  openRemoteTunnelSession,
  openMcpLoginSession,
  createBrowserSessionsHostDirectory,
} from "../browser-sessions-transport";

const BEARER: BearerSourceProvider = () => ({
  getBearerToken: () => "bearer-token",
  identity: { userId: "user-1" },
});

const HOST_TOKENS = createHostTokenSource({
  persistence: createMemoryHostTokenPersistence(),
  mint: (): Promise<HostTokenMintOutcome> =>
    Promise.resolve({ kind: "no-sign-in" }),
  signIn: null,
  now: () => Date.now(),
});

const DEPS = {
  authnBaseUrl: () => "https://authn.test",
  bearer: BEARER,
  cloudAuthorized: () => true,
  endpoint: () => null,
  liveRow: () => null,
  confirmRow: () => Promise.resolve(true),
  appVersion: "1.5.0",
  hostTokens: HOST_TOKENS,
};

function remoteItem(
  kind: "personal" | "sandbox" | "team",
  ownerId: string | null,
): HostListItem {
  return {
    hostId: "host-r",
    displayName: "Remote",
    platform: "linux",
    kind: kind === "sandbox" ? "sandbox" : "personal",
    publicKey: "cHVibGljS2V5",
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
    ...(kind === "team"
      ? { owner: { kind: "team", id: "team-a", name: "Alpha" } }
      : {}),
    ...(kind === "personal" && ownerId !== null
      ? { owner: { kind: "user", id: ownerId } }
      : {}),
  };
}

function remoteEntry(
  kind: "personal" | "sandbox" | "team",
  ownerId: string | null,
): RemoteHostDirectoryEntry {
  return hostListItemToDirectoryEntry(
    remoteItem(kind, ownerId),
    "wss://relay.test/attach",
  );
}

function remoteEntryWithPq(
  pqPublicKey: string | null,
): RemoteHostDirectoryEntry {
  return { ...remoteEntry("personal", null), pqPublicKey };
}

function entryWithKind(
  kind: Exclude<HostKind, "pool" | "remote">,
): HostDirectoryEntry {
  return {
    hostId: `host-${kind}`,
    label: kind,
    kind,
    websocketUrl: "ws://127.0.0.1:4455/ws",
    version: null,
    transportDialability: "dialable",
  };
}

function poolEntry(): HostDirectoryEntry {
  const pool = poolHostDirectoryEntry("wss://pool.test/v1/session");
  if (pool === null) {
    throw new Error("a non-empty pool URL synthesizes an entry");
  }
  return pool;
}

const KINDS: readonly HostKind[] = ["local", "remote", "mock", "pool"];

type JarTransport = "local-socket" | "personal-remote" | null;

/**
 * Exhaustive over `HostKind`: a kind added later fails to compile here until
 * someone decides whether the cookie jar may ride it.
 */
const EXPECTED: Readonly<Record<HostKind, JarTransport>> = {
  local: "local-socket",
  remote: "personal-remote",
  mock: null,
  pool: null,
};

const ENTRY_OF_KIND: Readonly<Record<HostKind, () => HostDirectoryEntry>> = {
  local: () => entryWithKind("local"),
  remote: () => remoteEntry("personal", null),
  mock: () => entryWithKind("mock"),
  pool: poolEntry,
};

beforeEach(() => {
  wsStream.constructed.mockClear();
  wsStream.close.mockClear();
  remote.createRemoteHostTransport.mockClear();
  remote.start.mockClear();
  remote.close.mockClear();
  remote.state.ready = false;
  remote.state.hostAttached = false;
  remote.hostAttachedListeners.clear();
  remote.recoveredListeners.clear();
});

describe("openBrowserSessionsTransport", () => {
  it("builds a transport for a personal sandbox and starts it", () => {
    const transport = openBrowserSessionsTransport(
      remoteEntry("sandbox", null),
      "user-1",
      DEPS,
    );

    expect(transport).not.toBeNull();
    expect(remote.createRemoteHostTransport).toHaveBeenCalledTimes(1);
    expect(remote.start).toHaveBeenCalledTimes(1);

    transport?.close();
    expect(remote.close).toHaveBeenCalledTimes(1);
  });

  it("builds no transport for a team sandbox, and never constructs a remote one", () => {
    const entry = hostListItemToDirectoryEntry(
      {
        ...remoteItem("sandbox", null),
        owner: { kind: "team", id: "team-a", name: "Alpha" },
      },
      "wss://relay.test/attach",
    );

    const transport = openBrowserSessionsTransport(entry, "user-1", DEPS);

    expect(transport).toBeNull();
    expect(remote.createRemoteHostTransport).not.toHaveBeenCalled();
    expect(remote.start).not.toHaveBeenCalled();
  });

  it("builds no cookie-jar transport for a physical team host", () => {
    const entry = remoteEntry("team", null);
    expect(entry.sandbox).toBeNull();

    const transport = openBrowserSessionsTransport(entry, "user-1", DEPS);

    expect(transport).toBeNull();
    expect(remote.createRemoteHostTransport).not.toHaveBeenCalled();
    expect(remote.start).not.toHaveBeenCalled();
  });

  it("carries the original directory admission into the jar, tunnel and MCP and refuses reuse after removal", async () => {
    const login = verifiedDirectory("user-1", () => "bearer");
    const row = {
      ...remoteItem("personal", "user-1"),
      publicKey: staticKeyHex("browser"),
      pqPublicKey: pqKeyWire("browser"),
      registrationRevision: "7",
    };
    let hosts = [row];
    const directory = createBrowserSessionsHostDirectory({
      authnBaseUrl: DEPS.authnBaseUrl,
      relayBaseUrl: "wss://relay.test",
      localHost: () => null,
      login,
      now: Date.now,
      listRegisteredHosts: async () => ({ kind: "ok", response: { hosts } }),
    });
    const target = await directory.resolve(row.hostId);
    if (!target) throw new Error("missing row");
    const open = () =>
      [
        openBrowserSessionsTransport,
        openRemoteTunnelSession,
        openMcpLoginSession,
      ].map((fn) => fn(target, "user-1", DEPS));
    const opened = open();
    expect(remote.createRemoteHostTransport).toHaveBeenCalledTimes(3);
    for (const [options] of remote.createRemoteHostTransport.mock.calls) {
      expect(options).toMatchObject({
        registration: {
          authority: login()?.authority,
          admission: { row: { registrationRevision: "7" } },
        },
      });
    }
    hosts = [];
    await directory.confirmRows(() => true, new Promise<void>(() => {}));
    expect(open()).toEqual([null, null, null]);
    for (const port of opened) port?.close();
  });

  it("builds a personal remote host's transport on the host-only token, and starts it", () => {
    const transport = openBrowserSessionsTransport(
      remoteEntry("personal", null),
      "user-1",
      DEPS,
    );

    expect(transport).not.toBeNull();
    expect(remote.createRemoteHostTransport).toHaveBeenCalledTimes(1);
    expect(remote.createRemoteHostTransport).toHaveBeenCalledWith(
      expect.objectContaining({
        hostId: "host-r",
        userId: "user-1",
        hostTokens: HOST_TOKENS,
      }),
    );
    expect(remote.start).toHaveBeenCalledTimes(1);

    transport?.close();
    expect(remote.close).toHaveBeenCalledTimes(1);
  });

  it("starts a 2.0.0 keyless computer with NK and no post-quantum floor", () => {
    const target = remoteEntryWithPq(null);
    expect(target.version).toBe("2.0.0");

    const transport = openBrowserSessionsTransport(target, "user-1", DEPS);

    expect(transport).not.toBeNull();
    expect(
      remote.createRemoteHostTransport.mock.calls[0]?.[0].hostPqPublicKey,
    ).toBeNull();
    expect(remote.start).toHaveBeenCalledTimes(1);
    transport?.close();
  });

  it("passes a known K to the hybrid remote transport", () => {
    const key = pqKeyWire("desktop-browser-sessions");
    const transport = openBrowserSessionsTransport(
      remoteEntryWithPq(key),
      "user-1",
      DEPS,
    );

    expect(transport).not.toBeNull();
    expect(
      remote.createRemoteHostTransport.mock.calls[0]?.[0].hostPqPublicKey,
    ).toBe(key);
    transport?.close();
  });

  it("reads the target's row afresh for every open, so a row that left the person is sent no sign-in", () => {
    let row: HostDirectoryEntry | null = remoteEntry("personal", "user-1");
    const transport = openBrowserSessionsTransport(
      remoteEntry("personal", "user-1"),
      "user-1",
      { ...DEPS, liveRow: () => row },
    );
    const opensReleasedWay =
      remote.createRemoteHostTransport.mock.calls[0]?.[0].opensReleasedWay;
    if (opensReleasedWay === undefined)
      throw new Error("the remote transport was not built");

    expect(opensReleasedWay()).toBe(true);
    row = remoteEntry("personal", "user-2");
    expect(opensReleasedWay()).toBe(false);
    row = remoteEntry("personal", "user-1");
    expect(opensReleasedWay()).toBe(true);
    row = null;
    expect(opensReleasedWay()).toBe(false);

    transport?.close();
  });

  it.each(KINDS)(
    "gives a %s entry its allowlisted jar transport and no other",
    (kind) => {
      const transport = openBrowserSessionsTransport(
        ENTRY_OF_KIND[kind](),
        "user-1",
        DEPS,
      );

      const expected = EXPECTED[kind];
      expect(transport === null).toBe(expected === null);
      expect(wsStream.constructed).toHaveBeenCalledTimes(
        expected === "local-socket" ? 1 : 0,
      );
      expect(remote.createRemoteHostTransport).toHaveBeenCalledTimes(
        expected === "personal-remote" ? 1 : 0,
      );
      transport?.close();
    },
  );
});

describe("openRemoteTunnelSession", () => {
  it.each<[string, "personal" | "sandbox" | "team", string | null]>([
    ["a personal computer", "personal", "user-1"],
    ["a personal sandbox", "sandbox", null],
  ])("opens a session for %s", (_label, kind, ownerId) => {
    const port = openRemoteTunnelSession(
      remoteEntry(kind, ownerId),
      "user-1",
      DEPS,
    );

    expect(port).not.toBeNull();
    expect(remote.createRemoteHostTransport).toHaveBeenCalledTimes(1);
    port?.close();
  });

  it("opens none for a team's computer", () => {
    const port = openRemoteTunnelSession(
      remoteEntry("team", null),
      "user-1",
      DEPS,
    );

    expect(port).toBeNull();
    expect(remote.createRemoteHostTransport).not.toHaveBeenCalled();
  });

  it("reads the host attached, not readiness, and wakes held tunnels on the host-attached edge", () => {
    // Ready, with the host away inside the session's resume mask.
    remote.state.ready = true;
    remote.state.hostAttached = false;
    const port = openRemoteTunnelSession(
      remoteEntry("personal", null),
      "user-1",
      DEPS,
    );
    if (port === null) {
      throw new Error("a personal remote computer gets a tunnel session");
    }
    expect(port.isReady()).toBe(true);
    expect(port.isHostAttached()).toBe(false);

    const onReady = vi.fn();
    port.onReady(onReady);
    for (const listener of [...remote.recoveredListeners]) listener();
    expect(onReady).not.toHaveBeenCalled();

    remote.state.hostAttached = true;
    for (const listener of [...remote.hostAttachedListeners]) listener();
    expect(onReady).toHaveBeenCalledTimes(1);
    expect(port.isHostAttached()).toBe(true);
    port.close();
  });
});

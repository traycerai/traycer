import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  pqKeyWire,
  staticKeyHex,
} from "@traycer-clients/shared/test-fixtures/pq-public-keys";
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
  acceptHostPqKeyForDial,
  clearHostKeyPinStore,
} from "@traycer-clients/shared/host-client/host-key-pin";
import {
  hostListItemToDirectoryEntry,
  type RemoteHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/remote-fetcher";

/**
 * The jar stream carries the desktop's whole cookie jar, so main never builds
 * one for a sandbox: the Noise session would be held by a machine the user
 * does not own before any refusal could run. These pin that no remote
 * transport is even constructed for a sandbox, and that a personal host's
 * opens with main's host-only token. The jar transport is an allowlist of the two
 * kinds that are the person's own hosts: the server pool and any kind this
 * build does not know get none.
 */

vi.mock("../../app/logger", () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  describeLogError: (error: unknown) => String(error),
}));

const remote = vi.hoisted(() => {
  const start = vi.fn<() => void>();
  const close = vi.fn<() => void>();
  return {
    start,
    close,
    createRemoteHostTransport: vi.fn(
      (_options: {
        readonly opensReleasedWay: () => boolean;
        readonly onHostPqKeyDigest: (digest: Uint8Array) => void;
      }) => ({
        session: { start, close },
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
  browserSessionsTransportKey,
  openBrowserSessionsTransport,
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

const ROW_S = staticKeyHex("browser-transport");
const ROW_K = pqKeyWire("browser-transport");

function remoteEntry(
  kind: "personal" | "sandbox" | "team",
  ownerId: string | null,
): RemoteHostDirectoryEntry {
  const item: HostListItem = {
    hostId: "host-r",
    displayName: "Remote",
    platform: "linux",
    kind: kind === "sandbox" ? "sandbox" : "personal",
    publicKey: ROW_S,
    pqPublicKey: ROW_K,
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
  return hostListItemToDirectoryEntry(item, "wss://relay.test/attach");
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
  clearHostKeyPinStore();
  wsStream.constructed.mockClear();
  wsStream.close.mockClear();
  remote.createRemoteHostTransport.mockClear();
  remote.start.mockClear();
  remote.close.mockClear();
});

describe("openBrowserSessionsTransport", () => {
  it("builds no transport for a sandbox, and never constructs a remote one", () => {
    const transport = openBrowserSessionsTransport(
      remoteEntry("sandbox", null),
      "user-1",
      DEPS,
    );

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

  it("opens a personal remote host's transport with the row's K and a digest observer that holds the digest for that host and S", () => {
    openBrowserSessionsTransport(remoteEntry("personal", null), "user-1", DEPS);

    const options = remote.createRemoteHostTransport.mock.calls.at(0)?.[0];
    expect(options).toMatchObject({
      hostPublicKey: ROW_S,
      hostPqPublicKey: ROW_K,
    });
    // A digest learned from an old-handshake answer refuses a later different K for this host and S.
    const digest = new Uint8Array(32).fill(7);
    options?.onHostPqKeyDigest(digest);
    expect(acceptHostPqKeyForDial("host-r", ROW_S, null)).toBe(false);
  });

  it("gives two spellings of one S the same transport key", () => {
    const s32 = Uint8Array.from({ length: 32 }, (_, index) => 0x60 + index);
    const hexRow = {
      ...remoteEntry("personal", "user-1"),
      publicKey: Array.from(s32, (byte) =>
        byte.toString(16).padStart(2, "0"),
      ).join(""),
    };
    const base64Row = {
      ...hexRow,
      publicKey: Buffer.from(s32).toString("base64"),
    };

    expect(browserSessionsTransportKey(base64Row)).toBe(
      browserSessionsTransportKey(hexRow),
    );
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

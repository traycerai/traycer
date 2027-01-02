import { keylessDirectoryPq } from "@traycer-clients/shared/test-fixtures/remote-host-identity";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  pqKeyWire,
  staticKeyHex,
} from "@traycer-clients/shared/test-fixtures/pq-public-keys";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  hostListItemToDirectoryEntry,
  type RemoteHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/remote-fetcher";

// Mock readiness at the module boundary to prove the gate consults live
// sessions even when the directory reports offline.
const readySessionHosts = vi.hoisted(() => ({ value: new Set<string>() }));
vi.mock(
  "@traycer-clients/shared/host-transport/remote/index",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-transport/remote/index")
      >();
    return {
      ...actual,
      hasReadyRemoteSession: (hostId: string) =>
        readySessionHosts.value.has(hostId),
    };
  },
);

import {
  hostTransportKey,
  hostTransportKeyFor,
  dialableHostEndpoint,
  connectionIdentity,
  remoteAwareOwnerIdentityKey,
} from "@/lib/host/transport-key";
import {
  OTHER_ORIGIN_FEED_DIAL_LIMIT,
  otherOriginDialsInFlight,
  resetOtherOriginFeedAdmissionForTests,
  OtherOriginDial,
} from "@/providers/other-origin-feed-admission";

afterEach(() => {
  readySessionHosts.value = new Set();
  resetOtherOriginFeedAdmissionForTests();
});

function entry(overrides: Partial<HostDirectoryEntry>): HostDirectoryEntry {
  return {
    hostId: "host-a",
    label: "Host A",
    kind: "local",
    websocketUrl: "ws://127.0.0.1:9/stream",
    version: "2.0.0",
    transportDialability: "dialable",
    ...overrides,
  };
}

function remoteEntry(
  overrides: Partial<RemoteHostDirectoryEntry>,
): RemoteHostDirectoryEntry {
  return {
    ...keylessDirectoryPq,
    hostId: "host-a",
    label: "Host A",
    kind: "remote",
    websocketUrl: "wss://relay.test/attach",
    version: "2.0.0",
    transportDialability: "dialable",
    publicKey: "pubkey-a",
    relayFuseGrace: false,
    sandbox: null,
    owner: null,
    remoteStatus: {
      connectivity: "connectable",
      viewerReachability: "ok",
      clientCloud: "ok",
      updateState: "current",
      appVersion: null,
      lastSeenAt: null,
    },
    ...overrides,
  };
}

/**
 * Derive dialability from connectivity to match the production mapper.
 */
function remoteWithConnectivity(
  connectivity: "connectable" | "unknown" | "offline",
): RemoteHostDirectoryEntry {
  return remoteEntry({
    transportDialability:
      connectivity === "connectable" ? "dialable" : "not-dialable",
    remoteStatus: {
      connectivity,
      viewerReachability: "unknown",
      clientCloud: "ok",
      updateState: "current",
      appVersion: null,
      lastSeenAt: null,
    },
  });
}

describe("dialableHostEndpoint", () => {
  it("returns the endpoint for an available, dialable entry", () => {
    expect(dialableHostEndpoint(entry({}))).toEqual({
      hostId: "host-a",
      websocketUrl: "ws://127.0.0.1:9/stream",
    });
  });

  it("returns null when not dialable or not available", () => {
    expect(dialableHostEndpoint(null)).toBeNull();
    expect(dialableHostEndpoint(entry({ websocketUrl: null }))).toBeNull();
    expect(
      dialableHostEndpoint(entry({ transportDialability: "not-dialable" })),
    ).toBeNull();
  });

  it("agrees with hostTransportKey on dialability", () => {
    // A non-null transport key must imply a dialable endpoint (the durable
    // streams gate on the key but dial the endpoint), and vice-versa.
    const dialable = entry({});
    const undialable = entry({ websocketUrl: null });
    expect(hostTransportKey(dialable)).not.toBeNull();
    expect(dialableHostEndpoint(dialable)).not.toBeNull();
    expect(hostTransportKey(undialable)).toBeNull();
    expect(dialableHostEndpoint(undialable)).toBeNull();
  });
});

/**
 * A blind liveness read cannot confirm an outage. Returning a null key would
 * release live sessions and strand active chats on a loading tile.
 */
describe("the transport's refusal gate", () => {
  it("dials a host whose liveness read came back blind (`unknown` ⇒ indeterminate)", () => {
    const blind = remoteWithConnectivity("unknown");
    expect(hostTransportKey(blind)).not.toBeNull();
    expect(dialableHostEndpoint(blind)).not.toBeNull();
  });

  it("refuses a confirmed-offline host", () => {
    const dead = remoteWithConnectivity("offline");
    expect(hostTransportKey(dead)).toBeNull();
    expect(dialableHostEndpoint(dead)).toBeNull();
  });

  it("keeps the key UNCHANGED across a dialable → indeterminate flip", () => {
    // Clients memoize by key. Changing it tears down the socket even though a
    // new verdict leaves the address unchanged.
    const before = hostTransportKey(remoteWithConnectivity("connectable"));
    const after = hostTransportKey(remoteWithConnectivity("unknown"));
    expect(before).not.toBeNull();
    expect(after).toBe(before);
  });

  it("keeps the endpoint unchanged across the same flip", () => {
    expect(dialableHostEndpoint(remoteWithConnectivity("unknown"))).toEqual(
      dialableHostEndpoint(remoteWithConnectivity("connectable")),
    );
  });

  it("a ready live session outranks a confirmed-offline verdict — key and endpoint stay non-null", () => {
    const dead = remoteWithConnectivity("offline");
    readySessionHosts.value = new Set([dead.hostId]);
    expect(hostTransportKey(dead)).not.toBeNull();
    expect(dialableHostEndpoint(dead)).not.toBeNull();
  });
});

describe("hostTransportKeyFor - whose computer it is", () => {
  const personal = remoteEntry({ sandbox: null });
  const sandbox = remoteEntry({
    sandbox: {
      state: "suspended",
      frozen: false,
      profile: null,
      ownerTeamName: null,
      ownerTeamId: null,
    },
  });

  // `connectionIdentity` tells it, where the connection is opened.
  it("stays the same when a physical host's owner changes from personal to team", () => {
    const owned = (owner: RemoteHostDirectoryEntry["owner"]) =>
      hostTransportKeyFor(remoteEntry({ owner }), false);
    const asPersonal = owned({ kind: "user", id: "user-a" });
    expect(asPersonal).not.toBeNull();
    expect(owned({ kind: "team", id: "team-a", name: "Alpha" })).toBe(
      asPersonal,
    );
  });

  it("keeps one key across a same-content re-emit, and across a sandbox's state change", () => {
    expect(hostTransportKeyFor(remoteEntry({ sandbox: null }), false)).toBe(
      hostTransportKeyFor(personal, false),
    );
    expect(
      hostTransportKeyFor(
        remoteEntry({
          sandbox: {
            state: "suspended",
            frozen: false,
            profile: null,
            ownerTeamName: null,
            ownerTeamId: null,
          },
        }),
        false,
      ),
    ).toBe(hostTransportKeyFor(sandbox, false));
    // The lifecycle word is not identity: waking it must not tear the stream
    // down.
    expect(
      hostTransportKeyFor(
        remoteEntry({
          sandbox: {
            state: "awake",
            frozen: false,
            profile: null,
            ownerTeamName: null,
            ownerTeamId: null,
          },
        }),
        false,
      ),
    ).toBe(hostTransportKeyFor(sandbox, false));
  });
});

describe("connectionIdentity", () => {
  // What is open is built on the first identity, its connection on the second.
  it.each([
    ["registered again with the same keys", { registrationRevision: "2" }],
    [
      "moved to a team",
      { owner: { kind: "team" as const, id: "team-a", name: "Alpha" } },
    ],
    ["came back after the access to it ended", { access: 2 }],
  ])(
    "is another one for a computer that %s, under the same holder",
    (_, now) => {
      const before = remoteEntry({ registrationRevision: "1", access: 1 });
      const after = { ...before, ...now };
      expect(connectionIdentity(after, "user-1")).not.toBe(
        connectionIdentity(before, "user-1"),
      );
      expect(remoteAwareOwnerIdentityKey(after, "user-1")).toBe(
        remoteAwareOwnerIdentityKey(before, "user-1"),
      );
    },
  );
});

describe("remoteAwareOwnerIdentityKey", () => {
  it("returns null without a target or a signed-in user", () => {
    expect(remoteAwareOwnerIdentityKey(null, "user-1")).toBeNull();
    expect(remoteAwareOwnerIdentityKey(entry({}), null)).toBeNull();
  });

  it("names no connection for a computer the directory withholds", () => {
    const withheld = entry({
      kind: "remote",
      websocketUrl: null,
      withheld: true,
    });
    expect(remoteAwareOwnerIdentityKey(withheld, "user-1")).toBeNull();
  });

  it("(the R-1 discriminator) treats a remote host's public-key rotation as a distinct identity, isolated from every other field", () => {
    // Rotation leaves the shared relay URL and other transport fields fixed.
    const keyA = remoteAwareOwnerIdentityKey(
      remoteEntry({ publicKey: "pubkey-a" }),
      "user-1",
    );
    const keyB = remoteAwareOwnerIdentityKey(
      remoteEntry({ publicKey: "pubkey-b" }),
      "user-1",
    );
    expect(keyA).not.toBeNull();
    expect(keyB).not.toBeNull();
    expect(keyA).not.toBe(keyB);

    // The owner identity distinguishes keys that hostTransportKey ignores.
    expect(hostTransportKey(remoteEntry({ publicKey: "pubkey-a" }))).toBe(
      hostTransportKey(remoteEntry({ publicKey: "pubkey-b" })),
    );
  });

  it("is mode-aware: a local host's identity ignores a websocket URL move (self-healed live by the owned transport, not by owner rebuild)", () => {
    const before = remoteAwareOwnerIdentityKey(
      entry({ websocketUrl: "ws://127.0.0.1:9/stream" }),
      "user-1",
    );
    const after = remoteAwareOwnerIdentityKey(
      entry({ websocketUrl: "ws://127.0.0.1:60001/stream" }),
      "user-1",
    );
    expect(before).not.toBeNull();
    expect(before).toBe(after);
  });

  it("differs across users and hosts", () => {
    const target = remoteEntry({});
    expect(remoteAwareOwnerIdentityKey(target, "user-1")).not.toBe(
      remoteAwareOwnerIdentityKey(target, "user-2"),
    );
    expect(remoteAwareOwnerIdentityKey(target, "user-1")).not.toBe(
      remoteAwareOwnerIdentityKey(remoteEntry({ hostId: "host-b" }), "user-1"),
    );
  });

  it("gives two spellings of one S and K the same owner identity", () => {
    const s32 = Uint8Array.from({ length: 32 }, (_, index) => 0x20 + index);
    const sHex = Array.from(s32, (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
    const sBase64 = Buffer.from(s32).toString("base64");
    const key = pqKeyWire("owner-identity-held");
    const keyed = remoteAwareOwnerIdentityKey(
      remoteEntry({ hostId: "host-held", publicKey: sHex, pqPublicKey: key }),
      "user-1",
    );

    expect(
      remoteAwareOwnerIdentityKey(
        remoteEntry({
          hostId: "host-held",
          publicKey: sBase64,
          pqPublicKey: key,
        }),
        "user-1",
      ),
    ).toBe(keyed);
  });

  it("distinguishes a held K from keyless identity and detects K rotation", () => {
    const publicKey = staticKeyHex("owner-identity-k");
    const classical = remoteAwareOwnerIdentityKey(
      remoteEntry({ hostId: "host-held", publicKey, pqPublicKey: null }),
      "user-1",
    );
    const key = pqKeyWire("owner-identity-k");
    const hybrid = remoteAwareOwnerIdentityKey(
      remoteEntry({ hostId: "host-held", publicKey, pqPublicKey: key }),
      "user-1",
    );
    const hybridAgain = remoteAwareOwnerIdentityKey(
      remoteEntry({ hostId: "host-held", publicKey, pqPublicKey: key }),
      "user-1",
    );
    const rotated = remoteAwareOwnerIdentityKey(
      remoteEntry({
        hostId: "host-held",
        publicKey,
        pqPublicKey: pqKeyWire("owner-identity-k2"),
      }),
      "user-1",
    );

    expect(classical).not.toBeNull();
    expect(hybrid).not.toBe(classical);
    expect(hybrid).toBe(hybridAgain);
    expect(rotated).not.toBe(hybrid);
  });
});

// Use the real mapper. A recent lastSeenAt allows recovery while the relay
// fuse may hold the host leg. Past the cap, an offline host needs a ready
// session to remain dialable.
function offlineHostListItem(lastSeenAt: string): HostListItem {
  return {
    hostId: "fuse-host",
    displayName: "Fuse Host",
    platform: "Ubuntu",
    kind: "personal",
    publicKey: "pk-fuse-host",
    createdAt: "2026-07-01T12:00:00.000Z",
    status: {
      connectivity: "offline",
      viewerReachability: "unknown",
      clientCloud: "ok",
      updateState: "current",
      appVersion: null,
      lastSeenAt,
    },
    updatePolicy: "manual",
  };
}

describe("launch admission does not queue a transport dial behind other-origin feeds", () => {
  function fillOtherOriginSlots(): void {
    for (let index = 0; index < OTHER_ORIGIN_FEED_DIAL_LIMIT; index += 1) {
      const dial = new OtherOriginDial(`feed-${String(index)}`, () => true);
      dial.mount();
      dial.request();
    }
    expect(otherOriginDialsInFlight()).toBe(OTHER_ORIGIN_FEED_DIAL_LIMIT);
  }

  it("dials fuse grace, an indeterminate listing, and a ready session immediately, and still refuses confirmed-offline past fuse grace", () => {
    fillOtherOriginSlots();
    const recentLastSeen = new Date(Date.now() - 60_000).toISOString();
    const fuseGrace = hostListItemToDirectoryEntry(
      offlineHostListItem(recentLastSeen),
      "wss://relay.example.test/attach",
    );
    const indeterminate = remoteWithConnectivity("unknown");
    const pastFuse = remoteWithConnectivity("offline");

    // The key is the dial decision, and it is synchronous: a full feed
    // queue does not hold it. Nothing here takes a feed slot.
    expect(hostTransportKey(fuseGrace)).not.toBeNull();
    expect(dialableHostEndpoint(fuseGrace)).not.toBeNull();
    expect(hostTransportKey(indeterminate)).not.toBeNull();
    expect(dialableHostEndpoint(indeterminate)).not.toBeNull();
    expect(hostTransportKey(pastFuse)).toBeNull();
    expect(dialableHostEndpoint(pastFuse)).toBeNull();

    readySessionHosts.value = new Set([pastFuse.hostId]);
    expect(hostTransportKey(pastFuse)).not.toBeNull();
    expect(dialableHostEndpoint(pastFuse)).not.toBeNull();
    expect(otherOriginDialsInFlight()).toBe(OTHER_ORIGIN_FEED_DIAL_LIMIT);
  });
});

describe("F7 relay fuse grace - recovery dial on a lease-lapse offline entry", () => {
  it("attempts the dial (non-null key and endpoint) for an offline entry still within the relay fuse grace", () => {
    const recentLastSeen = new Date(Date.now() - 60_000).toISOString();
    const fuseGraceEntry = hostListItemToDirectoryEntry(
      offlineHostListItem(recentLastSeen),
      "wss://relay.example.test/attach",
    );
    expect(hostTransportKey(fuseGraceEntry)).not.toBeNull();
    expect(dialableHostEndpoint(fuseGraceEntry)).not.toBeNull();
  });

  it("refuses the dial (null key and endpoint) for a genuinely offline entry past the fuse cap", () => {
    const oldLastSeen = new Date(Date.now() - 5 * 60 * 60 * 1000).toISOString();
    const genuineOfflineEntry = hostListItemToDirectoryEntry(
      offlineHostListItem(oldLastSeen),
      "wss://relay.example.test/attach",
    );
    expect(hostTransportKey(genuineOfflineEntry)).toBeNull();
    expect(dialableHostEndpoint(genuineOfflineEntry)).toBeNull();
  });
});

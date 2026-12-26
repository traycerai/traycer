import { describe, expect, it, vi } from "vitest";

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

import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { remoteEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { HostLeaseSnapshot } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type { HostRpcRegistry } from "@/lib/host";
import {
  deriveHostScopeStatus,
  hostListReadiness,
  hostReadsAway,
  isHostScopeUsable,
  sandboxSummariesPending,
  sandboxSummariesUnread,
  type HostScopeStatus,
} from "@/components/settings/host-scope/host-scope-status";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";

/**
 * The status machine is the safety contract of the whole settings host scope:
 * every "may this panel read through a client, and which one" decision reduces
 * to its return value.
 *
 * Nothing else covered it. Every panel suite mocks `useHostScope` wholesale
 * with a fixture pinned to `following`, so the derivation never ran in a test —
 * which is how a `vanished` scope came to resolve as this computer's host, and
 * how a signed-out client came to render a spinner that could never resolve.
 */

// A REAL client, not a cast. The derivation only branches on its presence, so
// a stub would do behaviourally — but a chained `as unknown as` assertion is
// exactly what this repo's lint forbids, in tests as much as in production,
// and constructing the real thing over a mock messenger costs three lines.
const SOME_CLIENT: HostClient<HostRpcRegistry> =
  new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: { invalidateHostScope: () => undefined },
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "req-status-test",
      handlers: {},
    }),
  });

const CONNECTABLE = hostScopeOptionFixture({
  hostId: "host-b",
  connectable: true,
});
const UNROUTABLE = hostScopeOptionFixture({
  hostId: "host-c",
  connectable: false,
});

interface DeriveOverrides {
  readonly isFollowing: boolean | undefined;
  readonly host: HostScopeOption | null | undefined;
  readonly vanishedHostId: string | null | undefined;
  readonly overrideClient: HostClient<HostRpcRegistry> | null | undefined;
  readonly hasRequestAuthority: boolean | undefined;
  readonly listsResolved: boolean | undefined;
  readonly awaitsFirstListing: boolean | undefined;
}

function derive(overrides: Partial<DeriveOverrides>): HostScopeStatus {
  return deriveHostScopeStatus({
    isFollowing: overrides.isFollowing ?? false,
    host: overrides.host === undefined ? CONNECTABLE : overrides.host,
    vanishedHostId: overrides.vanishedHostId ?? null,
    overrideClient:
      overrides.overrideClient === undefined
        ? SOME_CLIENT
        : overrides.overrideClient,
    hasRequestAuthority: overrides.hasRequestAuthority ?? true,
    listsResolved: overrides.listsResolved ?? true,
    listedOffline: false,
    awaitsFirstListing: overrides.awaitsFirstListing ?? false,
  });
}

describe("hostListReadiness", () => {
  const ANSWERED = { hasData: true, isError: false };
  const PENDING = { hasData: false, isError: false };
  const FAILED = { hasData: false, isError: true };

  it("treats a rejected list as settled, not as perpetual loading", () => {
    // The regression this exists for: a failed request left `resolved` false
    // forever, so a pinned host that was genuinely gone could never be called
    // `vanished` and spun until the app restarted.
    expect(hostListReadiness(FAILED, ANSWERED)).toEqual({
      resolved: true,
      failed: true,
    });
  });

  it("is unresolved while either list is still pending", () => {
    expect(hostListReadiness(PENDING, ANSWERED).resolved).toBe(false);
    expect(hostListReadiness(ANSWERED, PENDING).resolved).toBe(false);
  });

  it("separates a clean empty answer from a failure", () => {
    // Both produce no hosts. Only one of them may say "No hosts yet".
    expect(hostListReadiness(ANSWERED, ANSWERED)).toEqual({
      resolved: true,
      failed: false,
    });
    expect(hostListReadiness(ANSWERED, FAILED).failed).toBe(true);
  });

  it("reports a failure even while the other list is still in flight", () => {
    expect(hostListReadiness(FAILED, PENDING)).toEqual({
      resolved: false,
      failed: true,
    });
  });
});

describe("deriveHostScopeStatus", () => {
  it("blocks local and remote hosts whose own version is below the test floor", () => {
    const local = hostScopeOptionFixture({
      hostId: "local-old",
      entry: { ...mockLocalHostEntry, hostId: "local-old", version: "1.5.4" },
    });
    const remoteBase = remoteEntry("remote-old", null);
    const remoteBelowFloor: RemoteHostDirectoryEntry = {
      ...remoteBase,
      version: "2.0.0",
      remoteStatus: { ...remoteBase.remoteStatus, appVersion: "1.5.4" },
    };
    const remote = hostScopeOptionFixture({
      hostId: remoteBase.hostId,
      isLocalMachine: false,
      entry: remoteBelowFloor,
    });

    expect(derive({ host: local, isFollowing: true })).toBe("unreachable");
    expect(derive({ host: remote, isFollowing: true })).toBe("unreachable");
  });

  it("admits equal, newer, and unknown local and remote versions using each host's version source", () => {
    for (const version of ["2.0.0", "2.0.1", null]) {
      const local = hostScopeOptionFixture({
        hostId: `local-${version ?? "unknown"}`,
        entry: {
          ...mockLocalHostEntry,
          hostId: `local-${version ?? "unknown"}`,
          version,
        },
      });
      const remoteBase = remoteEntry(`remote-${version ?? "unknown"}`, null);
      const remoteAtVersion: RemoteHostDirectoryEntry = {
        ...remoteBase,
        version: "1.0.0",
        remoteStatus: { ...remoteBase.remoteStatus, appVersion: version },
      };
      const remote = hostScopeOptionFixture({
        hostId: remoteBase.hostId,
        isLocalMachine: false,
        entry: remoteAtVersion,
      });

      expect(derive({ host: local, isFollowing: true })).toBe("following");
      expect(derive({ host: remote, isFollowing: true })).toBe("following");
    }
  });

  it("reports vanished before anything else, even when a host resolved", () => {
    // Precedence matters: a stale `host` alongside a vanished id must not be
    // read as usable. This ordering is what stops an administration surface
    // silently re-pointing at a machine the user never chose.
    expect(
      derive({ vanishedHostId: "gone", host: CONNECTABLE, isFollowing: true }),
    ).toBe("vanished");
  });

  it("is not usable while vanished", () => {
    expect(isHostScopeUsable(derive({ vanishedHostId: "gone" }))).toBe(false);
  });

  it("distinguishes a cold load from a resolved empty account", () => {
    // Both have no host. Only one of them is an answer.
    expect(derive({ host: null, listsResolved: false })).toBe("connecting");
    expect(derive({ host: null, listsResolved: true })).toBe("unreachable");
  });

  it("keeps an absent or unroutable host connecting until the first registry answer", () => {
    expect(
      derive({ host: null, listsResolved: true, awaitsFirstListing: true }),
    ).toBe("connecting");
    expect(derive({ host: UNROUTABLE, awaitsFirstListing: true })).toBe(
      "connecting",
    );
    expect(
      derive({ host: null, listsResolved: true, awaitsFirstListing: false }),
    ).toBe("unreachable");
    expect(derive({ host: UNROUTABLE, awaitsFirstListing: false })).toBe(
      "unreachable",
    );
  });

  it("calls an unroutable host unreachable, never connecting", () => {
    // Terminal, not pending: no route exists and none is being built, so a
    // spinner here would never resolve.
    expect(derive({ host: UNROUTABLE, overrideClient: null })).toBe(
      "unreachable",
    );
  });

  it("treats a missing credential as unreachable rather than connecting", () => {
    // The transient client is built synchronously, so a connectable host with
    // no client means no request context / no bound user — signed out. This
    // rendered "Connecting to X…" forever before.
    expect(derive({ overrideClient: null, hasRequestAuthority: false })).toBe(
      "unreachable",
    );
  });

  it("still reports connecting when authority exists but the client does not", () => {
    expect(derive({ overrideClient: null, hasRequestAuthority: true })).toBe(
      "connecting",
    );
  });

  it("reports ready only with a resolved client on a connectable host", () => {
    expect(derive({ overrideClient: SOME_CLIENT })).toBe("ready");
    expect(isHostScopeUsable("ready")).toBe(true);
  });

  it("reports following when the scope matches the serving computer", () => {
    expect(derive({ isFollowing: true })).toBe("following");
    expect(isHostScopeUsable("following")).toBe(true);
  });

  it("reports the Settings default as unreachable when its route becomes unavailable", () => {
    // A matching ID can outlive the route. RPC panels still need a usable connection.
    expect(derive({ isFollowing: true, host: UNROUTABLE })).toBe("unreachable");
  });

  it("marks exactly the two client-bearing states usable", () => {
    // The list is the contract: adding a state must force a decision here
    // rather than defaulting into "usable".
    expect(
      (["following", "connecting", "unreachable", "vanished", "ready"] as const)
        .filter(isHostScopeUsable)
        .slice(),
    ).toEqual(["following", "ready"]);
  });
});

describe("sandboxSummariesUnread", () => {
  const FAILED_FIRST_READ = { hasData: false, isError: true };
  const sandboxHost = (hasSummary: boolean): HostScopeOption =>
    hostScopeOptionFixture({
      hostId: "sbx-host",
      kind: "sandbox",
      sandbox: {
        state: "awake",
        registryState: "awake",
        frozen: false,
        summary: hasSummary
          ? sandboxSummaryFixture({ hostId: "sbx-host" })
          : null,
        ownerKind: "unknown",
        teamOwned: false,
      },
    });
  const personalHost = hostScopeOptionFixture({ hostId: "laptop" });

  it("is true when the first sandbox read failed and a sandbox has no summary row", () => {
    expect(
      sandboxSummariesUnread(
        [personalHost, sandboxHost(false)],
        FAILED_FIRST_READ,
      ),
    ).toBe(true);
  });

  it("is false once the list has answered, even if the query is now in error: the last good rows are kept", () => {
    expect(
      sandboxSummariesUnread([sandboxHost(false)], {
        hasData: true,
        isError: true,
      }),
    ).toBe(false);
  });

  it("is false while the first read is still loading", () => {
    expect(
      sandboxSummariesUnread([sandboxHost(false)], {
        hasData: false,
        isError: false,
      }),
    ).toBe(false);
  });

  it("is false when no host is a sandbox", () => {
    expect(sandboxSummariesUnread([personalHost], FAILED_FIRST_READ)).toBe(
      false,
    );
    expect(sandboxSummariesUnread([], FAILED_FIRST_READ)).toBe(false);
  });

  it("is false when every sandbox has its summary row", () => {
    expect(sandboxSummariesUnread([sandboxHost(true)], FAILED_FIRST_READ)).toBe(
      false,
    );
  });
});

describe("sandboxSummariesPending", () => {
  const PENDING_FIRST_READ = {
    hasData: false,
    isError: false,
    isPending: true,
  };
  const sandboxHost = (hasSummary: boolean): HostScopeOption =>
    hostScopeOptionFixture({
      hostId: "sbx-host",
      kind: "sandbox",
      sandbox: {
        state: "awake",
        registryState: "awake",
        frozen: false,
        summary: hasSummary
          ? sandboxSummaryFixture({ hostId: "sbx-host" })
          : null,
        ownerKind: "unknown",
        teamOwned: false,
      },
    });
  const personalHost = hostScopeOptionFixture({ hostId: "laptop" });

  it("is true while the first read is in flight and a sandbox has no summary row", () => {
    expect(
      sandboxSummariesPending(
        [personalHost, sandboxHost(false)],
        PENDING_FIRST_READ,
      ),
    ).toBe(true);
  });

  it("is false once the list has answered", () => {
    expect(
      sandboxSummariesPending([sandboxHost(false)], {
        ...PENDING_FIRST_READ,
        hasData: true,
      }),
    ).toBe(false);
  });

  it("is false once the read failed: that is the unread verdict, not a wait", () => {
    expect(
      sandboxSummariesPending([sandboxHost(false)], {
        ...PENDING_FIRST_READ,
        isError: true,
      }),
    ).toBe(false);
  });

  it("is false when no read is in flight, as for a disabled query", () => {
    expect(
      sandboxSummariesPending([sandboxHost(false)], {
        hasData: false,
        isError: false,
        isPending: false,
      }),
    ).toBe(false);
  });

  it("is false when no host is a sandbox, or every sandbox has its summary", () => {
    expect(sandboxSummariesPending([personalHost], PENDING_FIRST_READ)).toBe(
      false,
    );
    expect(
      sandboxSummariesPending([sandboxHost(true)], PENDING_FIRST_READ),
    ).toBe(false);
  });
});

describe("hostReadsAway", () => {
  const offline = hostScopeOptionFixture({
    hostId: "m",
    isLocalMachine: false,
    health: {
      state: "offline",
      label: "Offline",
      detail: null,
      tone: "idle",
    },
  });
  const online = hostScopeOptionFixture({ hostId: "m", isLocalMachine: false });
  const lease = (
    status: "ready" | "degraded" | "connecting",
  ): HostLeaseSnapshot => ({ hostId: "m", status, dead: null });

  it.each([
    ["offline row, degraded lease", offline, lease("degraded"), false],
    ["offline row, ready lease", offline, lease("ready"), false],
    ["offline row, connecting lease", offline, lease("connecting"), true],
    ["offline row, no lease", offline, null, true],
    ["online row, no lease", online, null, false],
  ])("%s", (_label, host, hostLease, expected) => {
    expect(hostReadsAway(host, hostLease)).toBe(expected);
  });
});

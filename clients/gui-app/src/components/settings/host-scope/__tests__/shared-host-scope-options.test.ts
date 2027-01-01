import { composerComputerSubLine } from "@/components/settings/host-scope/host-option-model";
import { describe, expect, it } from "vitest";
import type {
  HostConnectivity,
  HostListItem,
} from "@traycer/protocol/host/host-status";
import {
  mockLocalHostEntry,
  mockRemoteHostEntry,
} from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { hostListItemToDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { ServiceStatusSnapshot } from "@traycer-clients/shared/platform/runner-host";
import { hostLeaseFixture } from "@/components/settings/host-scope/host-scope-fixture";
import {
  buildHostScopeOptions,
  type HostScopeOption,
} from "@/components/settings/host-scope/host-scope-model";
import {
  sharedHostScopeOptions,
  type HostScopeSources,
} from "@/components/settings/host-scope/shared-host-scope-options";
import {
  sandboxHostEntryFixture,
  sandboxHostListItemFixture,
  sandboxSummaryFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";

const HOUR_MS = 3_600_000;
const LAST_SEEN = "2026-01-01T00:00:00.000Z";
const NOW_MS = Date.parse(LAST_SEEN) + 2 * HOUR_MS;
const RELAY_URL = "wss://relay.example.test";

const SERVICE: ServiceStatusSnapshot = {
  state: "running",
  version: "2.1.0",
  listenUrl: "ws://127.0.0.1:4917/rpc",
  pid: 1,
};

function registryItem(
  hostId: string,
  displayName: string,
  connectivity: HostConnectivity,
): HostListItem {
  return {
    hostId,
    displayName,
    platform: "linux-x64",
    kind: "personal",
    publicKey: "pk",
    createdAt: LAST_SEEN,
    updatePolicy: "manual",
    status: {
      connectivity,
      viewerReachability: "unknown",
      clientCloud: "ok",
      updateState: "current",
      appVersion: "2.1.0",
      lastSeenAt: LAST_SEEN,
    },
  };
}

const REMOTE = registryItem(
  mockRemoteHostEntry.hostId,
  "Build server",
  "connectable",
);
const AWAY = registryItem("host-away", "Old laptop", "offline");
const AWAY_ENTRY = {
  ...hostListItemToDirectoryEntry(AWAY, RELAY_URL),
  // The mapper reads the real clock for this; the away host is past it.
  relayFuseGrace: false,
};
const LISTED_SANDBOX = sandboxHostListItemFixture("host-sbx", "awake", false);
const UNENROLLED_SUMMARY = sandboxSummaryFixture({
  id: "sbx_unenrolled",
  hostId: "host-unenrolled",
  state: "failed",
});

/** The fleet, in arrays no earlier build has seen. */
function fleetSources(): HostScopeSources {
  return {
    directory: [
      mockLocalHostEntry,
      mockRemoteHostEntry,
      AWAY_ENTRY,
      sandboxHostEntryFixture("host-sbx", "awake", false),
    ],
    registry: [REMOTE, AWAY, LISTED_SANDBOX],
    localHostId: mockLocalHostEntry.hostId,
    activeHostId: mockLocalHostEntry.hostId,
    localService: SERVICE,
    localPlatform: "win32",
    liveHostIds: `${mockRemoteHostEntry.hostId}\nhost-sbx`,
    leases: [
      hostLeaseFixture(AWAY.hostId, { reason: "offline" }),
      hostLeaseFixture(mockRemoteHostEntry.hostId, null),
      // Nothing but the authority says this, so it shows whether it attached.
      hostLeaseFixture("host-sbx", { reason: "removed" }),
    ],
    authorityAttached: true,
    localHostSettingUp: false,
    localHostTerminalRunNote: null,
    sandboxes: [
      sandboxSummaryFixture({
        id: "sbx_listed",
        hostId: "host-sbx",
        payerTeamId: "team-acme",
      }),
      UNENROLLED_SUMMARY,
    ],
    sandboxListFailed: false,
    teams: [],
  };
}

function directBuild(
  sources: HostScopeSources,
  nowMs: number,
): readonly HostScopeOption[] {
  const { liveHostIds, ...input } = sources;
  const live = liveHostIds.split("\n");
  return buildHostScopeOptions({
    ...input,
    hasLiveSession: (hostId) => live.includes(hostId),
    nowMs,
  });
}

function detailOf(
  hosts: readonly HostScopeOption[],
  hostId: string,
): string | null | undefined {
  return hosts.find((host) => host.hostId === hostId)?.health.detail;
}

describe("sharedHostScopeOptions", () => {
  it("uses the directory while the registry still reports offline", () => {
    const sources = {
      ...fleetSources(),
      directory: [hostListItemToDirectoryEntry(REMOTE, RELAY_URL)],
      registry: [registryItem(REMOTE.hostId, "Mac", "offline")],
      liveHostIds: "",
      leases: [hostLeaseFixture(REMOTE.hostId, { reason: "offline" })],
    };
    expect(
      sharedHostScopeOptions(sources, NOW_MS).find(
        (row) => row.hostId === REMOTE.hostId,
      )?.health,
    ).toMatchObject({ state: "offline", label: "Unreachable" });
  });
  it("answers as a direct build does after any one source changes", () => {
    const base = fleetSources();
    const changes: {
      readonly [Source in keyof HostScopeSources]-?: Pick<
        HostScopeSources,
        Source
      >;
    } = {
      directory: {
        directory: base.directory.filter(
          (entry) => entry.hostId !== mockRemoteHostEntry.hostId,
        ),
      },
      registry: {
        registry: [
          { ...REMOTE, displayName: "Renamed server" },
          AWAY,
          LISTED_SANDBOX,
        ],
      },
      localHostId: { localHostId: mockRemoteHostEntry.hostId },
      activeHostId: { activeHostId: mockRemoteHostEntry.hostId },
      localService: { localService: { ...SERVICE, state: "stopped" } },
      localPlatform: { localPlatform: "linux" },
      liveHostIds: {
        liveHostIds: `${mockRemoteHostEntry.hostId}\n${AWAY.hostId}`,
      },
      leases: {
        leases: [
          hostLeaseFixture(AWAY.hostId, { reason: "removed" }),
          hostLeaseFixture(mockRemoteHostEntry.hostId, null),
        ],
      },
      authorityAttached: { authorityAttached: false },
      localHostSettingUp: { localHostSettingUp: true },
      localHostTerminalRunNote: {
        localHostTerminalRunNote: "Started from a terminal.",
      },
      sandboxes: {
        sandboxes: [
          sandboxSummaryFixture({
            id: "sbx_listed",
            hostId: "host-sbx",
            state: "suspended",
          }),
          UNENROLLED_SUMMARY,
        ],
      },
      sandboxListFailed: { sandboxListFailed: true },
      teams: {
        teams: [{ teamId: "team-acme", slug: "Acme", avatarUrl: null }],
      },
    };

    for (const [source, change] of Object.entries<Partial<HostScopeSources>>(
      changes,
    )) {
      const changed: HostScopeSources = { ...base, ...change };
      // A change the rows cannot show would prove nothing about the comparison.
      expect(directBuild(changed, NOW_MS), source).not.toEqual(
        directBuild(base, NOW_MS),
      );
      expect(sharedHostScopeOptions(base, NOW_MS), source).toEqual(
        directBuild(base, NOW_MS),
      );
      expect(sharedHostScopeOptions(changed, NOW_MS), source).toEqual(
        directBuild(changed, NOW_MS),
      );
    }
  });

  it("hands readers with equal sources the same rows, each with its own local service object", () => {
    const sources = fleetSources();
    const first = sharedHostScopeOptions(
      { ...sources, localService: { ...SERVICE } },
      NOW_MS,
    );

    const second = sharedHostScopeOptions(
      { ...sources, localService: { ...SERVICE } },
      NOW_MS,
    );

    expect(second).toBe(first);
  });

  it("keeps the picker's explanation and wait hint when last seen advances", () => {
    const sources = {
      ...fleetSources(),
      liveHostIds: "",
      leases: [REMOTE, AWAY].map((item) =>
        hostLeaseFixture(item.hostId, { reason: "offline" }),
      ),
      directory: [hostListItemToDirectoryEntry(REMOTE, RELAY_URL), AWAY_ENTRY],
    };
    sharedHostScopeOptions(sources, NOW_MS);
    const later = sharedHostScopeOptions(sources, NOW_MS + 3 * HOUR_MS);
    for (const item of [AWAY, REMOTE]) {
      const row = later.find((host) => host.hostId === item.hostId);
      if (!row) throw new Error("Expected a listed computer");
      expect(row.health.detail).toBe("Last seen 5h ago");
      const line = composerComputerSubLine(row, true);
      expect(line).toContain(
        item === AWAY ? "Offline since" : "Unreachable · last seen",
      );
      expect(line).toContain("picking it waits for it");
    }
  });

  it("words an offline host for each reader's own clock and shares every other row", () => {
    const sources = fleetSources();
    const laterMs = NOW_MS + 3 * HOUR_MS;

    const first = sharedHostScopeOptions(sources, NOW_MS);
    const sameWording = sharedHostScopeOptions(sources, NOW_MS + 60_000);
    const later = sharedHostScopeOptions(sources, laterMs);
    const laterWording = sharedHostScopeOptions(sources, laterMs + 60_000);

    expect(detailOf(first, AWAY.hostId)).toBe("Last seen 2h ago");
    expect(detailOf(later, AWAY.hostId)).toBe("Last seen 5h ago");
    expect(first).toEqual(directBuild(sources, NOW_MS));
    expect(later).toEqual(directBuild(sources, laterMs));
    expect(
      later
        .filter((host, index) => host === first[index])
        .map((host) => host.hostId),
    ).toEqual(
      first
        .map((host) => host.hostId)
        .filter((hostId) => hostId !== AWAY.hostId),
    );
    expect(sameWording).toBe(first);
    expect(laterWording).toBe(later);
  });
});

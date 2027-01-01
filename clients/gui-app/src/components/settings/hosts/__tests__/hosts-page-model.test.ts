import { listedComputerEntry } from "@/lib/host/test-support/listed-computer-entries";
import { describe, expect, it } from "vitest";
import { hostListItemToDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import { buildHostScopeOptions } from "@/components/settings/host-scope/host-scope-model";
import { reachableHost } from "@/components/settings/environment/__tests__/mcp-skills-test-support";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import {
  buildHostsPageRows,
  compareSemver,
  resolveHostOverviewRow,
  type BuildHostsPageRowsInput,
  type HostListRowItem,
} from "@/components/settings/hosts/hosts-page-model";
import {
  sandboxHostListItemFixture,
  sandboxSummaryFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";

const OVERRIDE = {
  kind: "variable",
  key: "EDITOR",
  harnessId: null,
} as const;

it("retains only the moving computer of this team through the registry gap", () => {
  const { envHosts } = buildHostsPageRows({
    isTeamEnvironment: true,
    environmentId: "team",
    envRecords: [],
    fallbackMembers: [],
    stillLocalRows: [],
    scopeHosts: [
      hostScopeOptionFixture({
        hostId: "atlas",
        movingFrom: "team",
        connectable: false,
      }),
      hostScopeOptionFixture({ hostId: "other", movingFrom: "elsewhere" }),
    ],
    listedSandboxes: [],
    summaryByHostId: null,
  });
  expect(envHosts).toMatchObject([{ hostId: "atlas", statusWord: "Moving…" }]);
});

it("keeps the local 1.x host setting up on the Hosts list", () => {
  const { envHosts } = buildHostsPageRows({
    isTeamEnvironment: false,
    envRecords: [reachableHost],
    fallbackMembers: [],
    stillLocalRows: [],
    scopeHosts: [
      hostScopeOptionFixture({
        hostId: reachableHost.hostId,
        isLocalMachine: true,
        settingUp: true,
        version: "1.5.4",
        connectable: false,
      }),
    ],
    listedSandboxes: [],
    summaryByHostId: null,
  });
  expect(envHosts[0]?.statusWord).toBe("Setting up");
});

it.each(["unknown", "connectable"] as const)(
  "requires positive liveness for batch updates when a 1.x computer reports %s",
  (connectivity) => {
    const item: HostListItem = {
      hostId: reachableHost.hostId,
      displayName: "Old Mac",
      kind: "personal",
      platform: "darwin-arm64",
      publicKey: "pk",
      createdAt: "2026-01-01T00:00:00Z",
      updatePolicy: "manual",
      status: {
        connectivity,
        clientCloud: "ok",
        viewerReachability: "unknown",
        appVersion: "1.5.4",
        updateState: "available",
        lastSeenAt: null,
      },
    };
    const scopeHosts = buildHostScopeOptions({
      registry: [item],
      directory: [
        hostListItemToDirectoryEntry(item, "wss://relay.example.test/attach"),
      ],
      leases: [],
      authorityAttached: true,
      localHostId: null,
      activeHostId: null,
      localService: undefined,
      localPlatform: null,
      hasLiveSession: () => false,
      localHostSettingUp: false,
      localHostTerminalRunNote: null,
      sandboxes: null,
      sandboxListFailed: false,
      nowMs: 0,
    });
    const { envHosts } = buildHostsPageRows({
      isTeamEnvironment: false,
      envRecords: [
        {
          ...reachableHost,
          reachable: false,
          appVersion: "1.5.4",
          desiredVersion: null,
          latestAvailableVersion: "2.0.1",
        },
      ],
      fallbackMembers: [],
      stillLocalRows: [],
      scopeHosts,
      listedSandboxes: [],
      summaryByHostId: null,
    });
    const listedOnline = connectivity === "connectable";
    expect(envHosts[0]).toMatchObject({
      statusWord: "Update required",
      isOnline: listedOnline,
      canUpdate: listedOnline,
      isQueuedForUpdate: false,
    });
  },
);

it("keeps dead computers out of updates regardless of their listing", () => {
  const hostId = reachableHost.hostId;
  for (const state of ["offline", "connectable"] as const) {
    const scopeHosts = buildHostScopeOptions({
      registry: [],
      directory: [listedComputerEntry(hostId, "Laptop", state)],
      leases: [{ hostId, status: "dead", dead: { reason: "offline" } }],
      authorityAttached: true,
      localHostId: null,
      activeHostId: null,
      localService: undefined,
      localPlatform: null,
      hasLiveSession: () => false,
      localHostSettingUp: false,
      localHostTerminalRunNote: null,
      sandboxes: null,
      sandboxListFailed: false,
      nowMs: 0,
    });
    const { envHosts } = buildHostsPageRows({
      isTeamEnvironment: false,
      envRecords: [{ ...reachableHost, latestAvailableVersion: "9.0.0" }],
      fallbackMembers: [],
      stillLocalRows: [],
      scopeHosts,
      listedSandboxes: [],
      summaryByHostId: null,
    });
    expect(envHosts[0]).toMatchObject({
      statusWord: state === "offline" ? "Offline" : "Unreachable",
      isOnline: false,
      canUpdate: false,
    });
  }
});
it("keeps Update required instead of a green dot or a failed read on a 1.x computer", () => {
  const { stillLocalHosts } = buildHostsPageRows({
    isTeamEnvironment: false,
    envRecords: [],
    fallbackMembers: [],
    stillLocalRows: [
      { hostId: "remote", name: "Linux", statusUnavailable: true },
    ],
    scopeHosts: [
      hostScopeOptionFixture({
        hostId: "remote",
        isLocalMachine: false,
        connectable: false,
        health: {
          state: "update-required",
          label: "Update required",
          tone: "warn",
          detail: null,
        },
      }),
    ],
    listedSandboxes: [],
    summaryByHostId: null,
  });
  expect(stillLocalHosts).toMatchObject([
    {
      hostId: "remote",
      dotTone: "idle",
      statusWord: "Update required",
      canUpdate: false,
    },
  ]);
});

it("shows a failed status read instead of a green dot on a listed-online computer", () => {
  const { stillLocalHosts } = buildHostsPageRows({
    isTeamEnvironment: false,
    envRecords: [],
    fallbackMembers: [],
    stillLocalRows: [
      { hostId: "remote", name: "Linux", statusUnavailable: true },
    ],
    scopeHosts: [
      hostScopeOptionFixture({
        hostId: "remote",
        isLocalMachine: false,
        updateState: "available",
      }),
    ],
    listedSandboxes: [],
    summaryByHostId: null,
  });
  expect(stillLocalHosts).toMatchObject([
    {
      hostId: "remote",
      dotTone: "idle",
      statusWord: "Can't reach",
      canUpdate: false,
    },
  ]);
});

it.each([true, false])(
  "excludes a Personal member with failed status from updates (moving=%s)",
  (moving) => {
    const { envHosts } = buildHostsPageRows({
      isTeamEnvironment: false,
      envRecords: [],
      fallbackMembers: [
        {
          hostId: "remote",
          name: "Linux",
          isThisComputer: false,
          kind: "personal",
          statusUnavailable: true,
        },
      ],
      stillLocalRows: [],
      scopeHosts: [
        hostScopeOptionFixture({
          hostId: "remote",
          isLocalMachine: false,
          ...(moving ? { movingFrom: "personal" } : {}),
          updateState: "available",
        }),
      ],
      listedSandboxes: [],
      summaryByHostId: null,
    });
    expect(envHosts).toMatchObject([
      {
        hostId: "remote",
        dotTone: "idle",
        statusWord: moving ? "Moving…" : "Can't reach",
        canUpdate: false,
      },
    ]);
  },
);

it("keeps a host's own update signal when its directory release is missing", () => {
  const { envHosts } = buildHostsPageRows({
    isTeamEnvironment: false,
    envRecords: [reachableHost],
    fallbackMembers: [],
    stillLocalRows: [],
    scopeHosts: [
      hostScopeOptionFixture({
        hostId: reachableHost.hostId,
        updateState: "available",
      }),
    ],
    listedSandboxes: [],
    summaryByHostId: null,
  });
  expect(envHosts[0]?.canUpdate).toBe(true);
});

it("withholds a fallback row from Overview until the detail host matches", () => {
  const { envHosts } = buildHostsPageRows({
    isTeamEnvironment: false,
    envRecords: [{ ...reachableHost, hostId: "host-b", appVersion: "2.0.0" }],
    fallbackMembers: [],
    stillLocalRows: [],
    scopeHosts: [],
    listedSandboxes: [],
    summaryByHostId: new Map([["host-b", [OVERRIDE]]]),
  });
  expect(resolveHostOverviewRow(envHosts[0], "host-a")).toBeNull();
  expect(resolveHostOverviewRow(envHosts[0], "host-b")).toMatchObject({
    versionFacts: { currentVersion: "2.0.0" },
  });
});

it("uses registry Auto-update only when the directory omits the policy", () => {
  const record = { ...reachableHost, latestAvailableVersion: "2.0.1" };
  const { envHosts } = buildHostsPageRows({
    isTeamEnvironment: false,
    envRecords: [
      record,
      { ...record, hostId: "host-b", updatePolicy: "manual" },
    ],
    fallbackMembers: [],
    stillLocalRows: [],
    scopeHosts: [record.hostId, "host-b"].map((hostId) =>
      hostScopeOptionFixture({
        hostId,
        isLocalMachine: hostId === record.hostId,
        version: "2.0.0",
        item: {
          ...sandboxHostListItemFixture(hostId, null, false),
          kind: "personal",
          updatePolicy: "auto",
        },
      }),
    ),
    listedSandboxes: [],
    summaryByHostId: null,
  });
  expect(envHosts[0].versionFacts).toMatchObject({
    autoUpdate: true,
    line: "2.0.1 installs on its own",
  });
  expect(envHosts[1].versionFacts).toMatchObject({
    autoUpdate: false,
    line: "2.0.1 is available",
  });
});

it("routes team writes only through the matching listed sandbox", () => {
  const cached = sandboxSummaryFixture({ id: "old", hostId: "host-a" });
  const routes = (
    listedSandboxes: BuildHostsPageRowsInput["listedSandboxes"],
  ): HostListRowItem["policyRoute"][] =>
    buildHostsPageRows({
      isTeamEnvironment: true,
      envRecords: [cached.hostId, "host-b"].map((hostId) => ({
        ...reachableHost,
        hostId,
        kind: "sandbox" as const,
        sandboxState: "awake",
      })),
      fallbackMembers: [],
      stillLocalRows: [],
      scopeHosts: [
        hostScopeOptionFixture({
          hostId: cached.hostId,
          isLocalMachine: false,
          kind: "sandbox",
          sandbox: {
            state: "awake",
            registryState: "awake",
            frozen: false,
            summary: cached,
            teamOwned: true,
            ownerKind: "team",
          },
        }),
      ],
      listedSandboxes,
      summaryByHostId: null,
    }).envHosts.map((host) => host.policyRoute);
  expect(routes(null)).toEqual([{ kind: "unknown" }, { kind: "unknown" }]);
  const listed = sandboxSummaryFixture({ id: "new", hostId: "host-b" });
  expect(routes([listed])).toEqual([
    { kind: "denied" },
    { kind: "sandbox", sandboxId: "new" },
  ]);
});

describe("compareSemver", () => {
  it("rejects missing and non-decimal core components", () => {
    expect(compareSemver("2.0.", "2.0.1")).toBeNull();
    expect(compareSemver("2..1", "2.0.1")).toBeNull();
    expect(compareSemver("2.0.1", "2.0.1e2")).toBeNull();
  });

  it("orders prereleases and ignores version prefixes and build metadata", () => {
    expect(
      compareSemver("2.0.0-rc.2+build.7", "2.0.0-rc.10+build.9"),
    ).toBeLessThan(0);
    expect(compareSemver("v2.0.0+build.1", "2.0.0+build.2")).toBe(0);
  });
});

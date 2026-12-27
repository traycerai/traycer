import { describe, expect, it } from "vitest";
import { hostListItemToDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import { buildHostScopeOptions } from "@/components/settings/host-scope/host-scope-model";
import { reachableHost } from "@/components/settings/environment/__tests__/mcp-skills-test-support";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import {
  buildHostOsById,
  buildHostsListPresentation,
  buildHostsPageRows,
  compareSemver,
  resolveHostOverviewRow,
  type BuildHostsPageRowsInput,
  type HostListRowItem,
  type HostsListPresentation,
} from "@/components/settings/hosts/hosts-page-model";
import {
  sandboxHostListItemFixture,
  sandboxSummaryFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";

const OVERRIDE = {
  kind: "variable",
  key: "EDITOR",
  label: "EDITOR",
  tab: "variables",
  segment: null,
  harnessId: null,
} as const;

function presentation(input: {
  readonly hostIds: readonly string[];
  readonly hostFilter: readonly string[] | null;
  readonly stickHostId: string | null;
  readonly summaryByHostId: BuildHostsPageRowsInput["summaryByHostId"];
}): HostsListPresentation {
  const { envHosts } = buildHostsPageRows({
    isTeamEnvironment: false,
    envRecords: input.hostIds.map((hostId) => ({ ...reachableHost, hostId })),
    fallbackMembers: [],
    stillLocalRows: [],
    scopeHosts: [],
    listedSandboxes: [],
    summaryByHostId: input.summaryByHostId,
  });
  return buildHostsListPresentation({
    envName: "Personal",
    envHosts,
    stillLocalHosts: [],
    query: "",
    differs: true,
    hostFilter: input.hostFilter,
    hostFilterLabel: null,
    stickHostId: input.stickHostId,
    summaryByHostId: input.summaryByHostId,
    listSegment: "computers",
    suspendedExpanded: false,
    offlineShown: 0,
    localOfflineShown: false,
  });
}

function countText(result: HostsListPresentation): string {
  const heading = result.virtualItems[0];
  if (result.virtualItems.length === 0 || heading.kind !== "heading") {
    throw new Error("expected a differs heading");
  }
  return heading.countText;
}

function hostIds(result: HostsListPresentation): string[] {
  return result.virtualItems.flatMap((item) =>
    item.kind === "host" ? [item.host.hostId] : [],
  );
}

describe("buildHostsListPresentation differs counts", () => {
  it("keeps a narrowed host visible and uncounted after its last difference clears", () => {
    const result = presentation({
      hostIds: ["host-a"],
      hostFilter: ["host-a"],
      stickHostId: "host-a",
      summaryByHostId: new Map(),
    });
    expect(countText(result)).toBe("No differences");
    expect(hostIds(result)).toEqual(["host-a"]);
    const host = result.virtualItems.find((item) => item.kind === "host");
    expect(host?.kind === "host" ? host.rightStatusOverride : null).toBe(
      "Matches Personal",
    );
    expect(result.settableFilteredHostIds).toEqual(["host-a"]);
  });

  it("keeps a narrowed host visible before the summary has loaded", () => {
    const result = presentation({
      hostIds: ["host-a"],
      hostFilter: ["host-a"],
      stickHostId: null,
      summaryByHostId: null,
    });
    expect(hostIds(result)).toEqual(["host-a"]);
    expect(countText(result)).toBe("No differences");
    const host = result.virtualItems.find((item) => item.kind === "host");
    expect(host?.rightStatusOverride).toBeNull();
  });

  it("omits the narrowed host when the loaded summary is empty and no host is sticky", () => {
    const result = presentation({
      hostIds: ["host-a"],
      hostFilter: ["host-a"],
      stickHostId: null,
      summaryByHostId: new Map(),
    });
    expect(hostIds(result)).toEqual([]);
    expect(result.virtualItems.some((item) => item.kind === "empty")).toBe(
      true,
    );
  });

  it("leaves a cleared host out of an unfiltered Differs list unless it is stuck", () => {
    const input = {
      hostIds: ["host-a", "host-b"],
      hostFilter: null,
      summaryByHostId: new Map([["host-a", [OVERRIDE]]]),
    };
    const open = presentation({ ...input, stickHostId: null });
    expect(hostIds(open)).toEqual(["host-a"]);
    expect(countText(open)).toBe("1");

    const stuck = presentation({ ...input, stickHostId: "host-b" });
    expect(hostIds(stuck)).toEqual(["host-a", "host-b"]);
    expect(countText(stuck)).toBe("1");
  });

  it("counts only the host that still differs when a narrowed sibling has cleared", () => {
    const result = presentation({
      hostIds: ["host-a", "host-b"],
      hostFilter: ["host-a", "host-b"],
      stickHostId: "host-b",
      summaryByHostId: new Map([["host-a", [OVERRIDE]]]),
    });
    expect(countText(result)).toBe("1 of 1");
    expect(hostIds(result)).toEqual(["host-a", "host-b"]);
    const cleared = result.virtualItems.find(
      (item) => item.kind === "host" && item.host.hostId === "host-b",
    );
    expect(cleared?.kind === "host" ? cleared.rightStatusOverride : null).toBe(
      "Matches Personal",
    );
  });

  it("counts a narrowed host whose summary is loaded and still differs", () => {
    const result = presentation({
      hostIds: ["host-a"],
      hostFilter: ["host-a"],
      stickHostId: null,
      summaryByHostId: new Map([["host-a", [OVERRIDE]]]),
    });
    expect(countText(result)).toBe("1 of 1");
    expect(hostIds(result)).toEqual(["host-a"]);
  });

  it("offers Show all when a scoped list excludes a differing host", () => {
    const result = presentation({
      hostIds: ["host-a", "host-b", "host-c"],
      hostFilter: ["host-a"],
      stickHostId: "host-c",
      summaryByHostId: new Map([
        ["host-a", [OVERRIDE]],
        ["host-b", [OVERRIDE]],
      ]),
    });
    expect(result.virtualItems[0]).toMatchObject({
      countText: "1 of 2",
      showAllTotal: 2,
    });
  });
});

it("keeps the scope OS for Save and next unless the directory knows the platform", () => {
  const byId = buildHostOsById(
    [
      hostScopeOptionFixture({ hostId: "a", platform: "darwin-arm64" }),
      hostScopeOptionFixture({ hostId: "b", platform: "linux-x64" }),
    ],
    [
      { ...reachableHost, hostId: "a", hostPlatform: null },
      { ...reachableHost, hostId: "b", hostPlatform: "win32" },
    ],
  );
  expect(byId.get("a")).toBe("macos");
  expect(byId.get("b")).toBe("windows");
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

it("keeps a Personal member with a failed status read under its environment as unreachable", () => {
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
      statusWord: "Can't reach",
      canUpdate: false,
    },
  ]);
});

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

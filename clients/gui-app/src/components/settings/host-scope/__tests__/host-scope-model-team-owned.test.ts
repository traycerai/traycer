import { describe, expect, it } from "vitest";
import type {
  HostListItem,
  HostOwnerPrincipal,
} from "@traycer/protocol/host/host-status";
import type {
  SandboxMember,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import {
  hostListItemToDirectoryEntry,
  type RemoteHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  buildHostScopeOptions,
  type HostScopeOption,
} from "@/components/settings/host-scope/host-scope-model";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";

/**
 * A sandbox option says whether a team owns it (`teamOwned`) and its
 * `ownerKind`. The registry row's `owner` answers first; a row the registry
 * has not answered for falls back to its directory entry's owner/team facts
 * and control-plane creator or wake payer, never inferring Personal from
 * absent metadata.
 */

const TEAM: HostOwnerPrincipal = { kind: "team", id: "team-a", name: "Alpha" };
const ME: HostOwnerPrincipal = { kind: "user", id: "user-me" };
const ADA: SandboxMember = { userId: "user-ada", displayName: "Ada" };
const VIEWER_MEMBER: SandboxMember = { userId: "user-me", displayName: "Me" };

function item(
  hostId: string,
  kind: HostListItem["kind"],
  owner: HostOwnerPrincipal | undefined,
): HostListItem {
  const base: HostListItem = {
    hostId,
    displayName: hostId,
    platform: "linux",
    kind,
    publicKey: "pk",
    createdAt: "2026-01-01T00:00:00Z",
    updatePolicy: "manual",
    status: {
      connectivity: "connectable",
      viewerReachability: "unknown",
      clientCloud: "ok",
      updateState: "current",
      appVersion: "1.5.0",
      lastSeenAt: "2026-01-01T00:00:00Z",
    },
    ...(kind === "sandbox" ? { sandboxState: "stopped" as const } : {}),
  };
  return owner === undefined ? base : { ...base, owner };
}

function build(input: {
  readonly registry: readonly HostListItem[];
  readonly directory: readonly HostListItem[];
  readonly sandboxes: readonly SandboxSummary[] | null;
}): ReadonlyMap<string, HostScopeOption> {
  const options = buildHostScopeOptions({
    leases: [],
    authorityAttached: false,
    directory: input.directory.map((row) =>
      hostListItemToDirectoryEntry(row, "wss://relay.example.test"),
    ),
    registry: input.registry,
    localHostId: null,
    activeHostId: null,
    localService: undefined,
    localPlatform: null,
    hasLiveSession: () => false,
    localHostSettingUp: false,
    localHostTerminalRunNote: null,
    sandboxes: input.sandboxes,
    sandboxListFailed: false,
    nowMs: 0,
  });
  return new Map(options.map((option) => [option.hostId, option]));
}

describe("buildHostScopeOptions teamOwned", () => {
  it("is true for a sandbox whose registry row names a team owner", () => {
    const row = item("sbx", "sandbox", TEAM);
    const option = build({
      registry: [row],
      directory: [row],
      sandboxes: null,
    }).get("sbx");
    expect(option?.sandbox?.teamOwned).toBe(true);
    expect(option?.sandbox?.ownerKind).toBe("team");
  });

  it("is false for a sandbox the person owns, and for one the registry sent without an owner", () => {
    const own = item("sbx-own", "sandbox", ME);
    const bare = item("sbx-bare", "sandbox", undefined);
    const options = build({
      registry: [own, bare],
      directory: [own, bare],
      sandboxes: null,
    });
    expect(options.get("sbx-own")?.sandbox?.teamOwned).toBe(false);
    expect(options.get("sbx-own")?.sandbox?.ownerKind).toBe("user");
    expect(options.get("sbx-bare")?.sandbox?.teamOwned).toBe(false);
    expect(options.get("sbx-bare")?.sandbox?.ownerKind).toBe("unknown");
  });

  it("is true for a directory-only row whose entry names a team (no registry row at all)", () => {
    const row = item("sbx-dir", "sandbox", TEAM);
    const option = build({
      registry: [],
      directory: [row],
      sandboxes: null,
    }).get("sbx-dir");
    expect(option?.item).toBeNull();
    expect(option?.sandbox?.teamOwned).toBe(true);
  });

  it("is false for a directory-only row whose entry names no team", () => {
    const row = item("sbx-dir", "sandbox", ME);
    const option = build({
      registry: [],
      directory: [row],
      sandboxes: null,
    }).get("sbx-dir");
    expect(option?.item).toBeNull();
    expect(option?.sandbox?.teamOwned).toBe(false);
    expect(option?.sandbox?.ownerKind).toBe("user");
  });

  it("is true when the registry row names no owner but the directory entry names a team", () => {
    const registryRow = item("sbx", "sandbox", undefined);
    const entryRow = item("sbx", "sandbox", TEAM);
    const option = build({
      registry: [registryRow],
      directory: [entryRow],
      sandboxes: null,
    }).get("sbx");
    expect(option?.item?.owner).toBeUndefined();
    expect(option?.sandbox?.teamOwned).toBe(true);
  });

  it("reads directory sandbox team fallback when principal owner is null", () => {
    const bareRow = item("sbx-dir-team", "sandbox", undefined);
    const baseEntry = hostListItemToDirectoryEntry(
      bareRow,
      "wss://relay.example.test",
    );
    const entryWithTeamFacts: RemoteHostDirectoryEntry = {
      ...baseEntry,
      owner: null,
      sandbox: {
        state: "stopped",
        frozen: false,
        profile: null,
        ownerTeamId: "team-a",
        ownerTeamName: "Alpha",
      },
    };
    const [option] = buildHostScopeOptions({
      leases: [],
      authorityAttached: false,
      directory: [entryWithTeamFacts],
      registry: [bareRow],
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
    expect(option.sandbox?.ownerKind).toBe("team");
    expect(option.sandbox?.teamOwned).toBe(true);
  });

  it("derives team ownership from summary creator or wake payer without inferring Personal from keptBy or withheld facts", () => {
    const rows = [
      item("sbx-creator-only", "sandbox", undefined),
      item("sbx-wakepayer-only", "sandbox", undefined),
      item("sbx-kept-only", "sandbox", undefined),
      item("sbx-withheld", "sandbox", undefined),
      item("sbx-legacy-personal", "sandbox", ME),
    ];
    const options = build({
      registry: rows,
      directory: rows,
      sandboxes: [
        sandboxSummaryFixture({
          hostId: "sbx-creator-only",
          createdBy: ADA,
          wakePayer: null,
          keptBy: null,
        }),
        sandboxSummaryFixture({
          hostId: "sbx-wakepayer-only",
          createdBy: null,
          wakePayer: ADA,
          keptBy: null,
        }),
        sandboxSummaryFixture({
          hostId: "sbx-kept-only",
          createdBy: null,
          wakePayer: null,
          keptBy: VIEWER_MEMBER,
        }),
        sandboxSummaryFixture({
          hostId: "sbx-withheld",
          createdBy: null,
          wakePayer: null,
          keptBy: null,
        }),
        sandboxSummaryFixture({
          hostId: "sbx-legacy-personal",
          createdBy: null,
          wakePayer: null,
          keptBy: null,
        }),
      ],
    });
    const ownershipOf = (hostId: string) => {
      const sandbox = options.get(hostId)?.sandbox ?? null;
      return sandbox === null
        ? null
        : { ownerKind: sandbox.ownerKind, teamOwned: sandbox.teamOwned };
    };

    expect(ownershipOf("sbx-creator-only")).toEqual({
      ownerKind: "team",
      teamOwned: true,
    });
    expect(ownershipOf("sbx-wakepayer-only")).toEqual({
      ownerKind: "team",
      teamOwned: true,
    });
    expect(ownershipOf("sbx-kept-only")).toEqual({
      ownerKind: "unknown",
      teamOwned: false,
    });
    expect(ownershipOf("sbx-withheld")).toEqual({
      ownerKind: "unknown",
      teamOwned: false,
    });
    expect(ownershipOf("sbx-legacy-personal")).toEqual({
      ownerKind: "user",
      teamOwned: false,
    });
  });

  it("leaves a team-owned personal host with no sandbox facts at all", () => {
    const row = item("host-p", "personal", TEAM);
    const option = build({
      registry: [row],
      directory: [row],
      sandboxes: null,
    }).get("host-p");
    expect(option?.sandbox).toBeNull();
  });
});

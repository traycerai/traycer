import type {
  HostFleetEntry,
  HostLeaseSnapshot,
} from "@traycer-clients/shared/host-selection/selection-authority-contract";
import type { HostSandboxState } from "@traycer/protocol/host/host-status";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import {
  sandboxHostListItemFixture,
  sandboxSummaryFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import type {
  NewBotHostFacts,
  NewBotTaskTeam,
} from "@/lib/composer/new-bot-host";

export const VIEWER_ID = "viewer-1";
export const TEAM_ID = "team-1";
export const OTHER_TEAM_ID = "team-2";

type Owner =
  | { readonly kind: "own" }
  | { readonly kind: "team"; readonly teamId: string }
  | { readonly kind: "other-user" };

/** A computer the account lists, reachable unless `offline`. */
export function computerRow(
  hostId: string,
  options: {
    readonly owner: Owner;
    readonly local: boolean;
    readonly offline: boolean;
  },
): HostScopeOption {
  const base = hostScopeOptionFixture({
    hostId,
    isLocalMachine: options.local,
    isActive: false,
    kind: options.owner.kind === "team" ? "machine" : "personal",
    connectable: !options.offline,
    health: options.offline
      ? { state: "offline", label: "Offline", detail: null, tone: "idle" }
      : { state: "online", label: "Online", detail: null, tone: "live" },
  });
  return withOwner(base, options.owner);
}

/** A sandbox row: `awake` by default, an ordinary one unless `summary` says more. */
export function sandboxRow(
  hostId: string,
  options: {
    readonly owner: Owner;
    readonly state: HostSandboxState;
    readonly summary: Partial<SandboxSummary> | null;
    readonly frozen: boolean;
  },
): HostScopeOption {
  const awake = options.state === "awake";
  const base = hostScopeOptionFixture({
    hostId,
    isLocalMachine: false,
    isActive: false,
    kind: "sandbox",
    connectable: awake,
    health: awake
      ? { state: "online", label: "Online", detail: null, tone: "live" }
      : { state: "offline", label: "Offline", detail: null, tone: "idle" },
    sandbox: {
      state: options.state,
      registryState: options.state,
      frozen: options.frozen,
      summary:
        options.summary === null
          ? null
          : sandboxSummaryFixture({
              hostId,
              state: options.state,
              frozen: options.frozen,
              ...options.summary,
            }),
      teamOwned: options.owner.kind === "team",
      ownerKind: sandboxOwnerKind(options.owner),
    },
  });
  return withOwner(base, options.owner);
}

function sandboxOwnerKind(owner: Owner): "user" | "team" | "unknown" {
  if (owner.kind === "team") return "team";
  return owner.kind === "own" ? "user" : "unknown";
}

function withOwner(host: HostScopeOption, owner: Owner): HostScopeOption {
  if (owner.kind === "team")
    return {
      ...host,
      item: {
        ...sandboxHostListItemFixture(host.hostId, null, false),
        owner: { kind: "team", id: owner.teamId, name: `Team ${owner.teamId}` },
      },
    };
  if (owner.kind === "other-user")
    return {
      ...host,
      item: {
        ...sandboxHostListItemFixture(host.hostId, null, false),
        owner: { kind: "user", id: "someone-else" },
      },
    };
  return host;
}

/** The facts of a settled account with nothing to choose from; override what a case is about. */
export function newBotFacts(
  overrides: Partial<NewBotHostFacts>,
): NewBotHostFacts {
  return {
    hosts: [],
    viewerId: VIEWER_ID,
    ownersRead: true,
    servingHostId: null,
    leases: [],
    returnWatchHostIds: [],
    localHostId: null,
    thisComputerStarting: false,
    lastUsedHostId: null,
    chatsRead: true,
    taskHostIds: new Set(),
    team: { kind: "read", teamId: null },
    sandboxList: "read",
    unfinishedSandboxHostIds: new Set(),
    olderHostIds: new Set(),
    stagedAhead: false,
    ...overrides,
  };
}

export const TEAM_READ: NewBotTaskTeam = { kind: "read", teamId: TEAM_ID };

/** A lease for each host that reads `status`: `ready` takes a send, `dead` refuses it. */
export function leasesOf(
  status: "ready" | "connecting" | "restarting-expected" | "dead",
  ...hostIds: readonly string[]
): readonly HostLeaseSnapshot[] {
  return hostIds.map((hostId): HostLeaseSnapshot =>
    status === "dead"
      ? { hostId, status, dead: { reason: "offline" } }
      : { hostId, status, dead: null },
  );
}

/** The account's fleet row for a computer that is not this machine. */
export function fleetEntry(hostId: string): HostFleetEntry {
  return { hostId, kind: "remote", teamOwned: false, route: "relay" };
}

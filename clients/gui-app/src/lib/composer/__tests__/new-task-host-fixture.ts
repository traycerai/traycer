import type { HostLeaseSnapshot } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import type { HostSandboxState } from "@traycer/protocol/host/host-status";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import {
  NEW_TASK,
  type AccountFacts,
} from "@/lib/composer/new-bot-account-facts";
import type { NewBotHostFacts } from "@/lib/composer/new-bot-host";

export const VIEWER = "user-me";
export const TEAM = "team-a";

/** Who owns a host, as its registry row says. */
export type FixtureOwner = "me" | "team" | "other";

function ownerOf(owner: FixtureOwner): HostListItem["owner"] {
  switch (owner) {
    case "me":
      return { kind: "user", id: VIEWER };
    case "team":
      return { kind: "team", id: TEAM, name: "Alpha" };
    case "other":
      return { kind: "user", id: "user-other" };
  }
}

function registryItem(
  hostId: string,
  kind: "machine" | "sandbox",
  owner: FixtureOwner,
): HostListItem {
  return {
    hostId,
    displayName: hostId,
    platform: "linux-x64",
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
      lastSeenAt: null,
    },
    owner: ownerOf(owner),
  };
}

/** A computer; `local` is the machine this app runs on. */
export function computerOption(
  hostId: string,
  owner: FixtureOwner,
  local: boolean,
): HostScopeOption {
  return hostScopeOptionFixture({
    hostId,
    name: hostId,
    isLocalMachine: local,
    isActive: false,
    kind: owner === "team" ? "machine" : "personal",
    item: registryItem(hostId, "machine", owner),
  });
}

/** A sandbox in `state`; `burst` is one an agent created for a task. */
export function sandboxOption(
  hostId: string,
  state: HostSandboxState,
  owner: FixtureOwner,
  burst: boolean,
): HostScopeOption {
  return hostScopeOptionFixture({
    hostId,
    name: hostId,
    isLocalMachine: false,
    isActive: false,
    kind: "sandbox",
    item: registryItem(hostId, "sandbox", owner),
    sandbox: {
      state,
      registryState: state,
      frozen: false,
      teamOwned: owner === "team",
      ownerKind: owner === "team" ? "team" : "user",
      summary: sandboxSummaryFixture({ hostId, state, burst }),
    },
  });
}

export function readyLease(hostId: string): HostLeaseSnapshot {
  return { hostId, status: "ready", dead: null };
}

/** The account's facts: a ready lease for every host listed but `unleased`. */
export function accountFacts(input: {
  readonly hosts: readonly HostScopeOption[];
  readonly servingHostId: string | null;
  readonly unleased: readonly string[];
}): AccountFacts {
  return {
    hosts: input.hosts,
    viewerId: VIEWER,
    ownersRead: true,
    servingHostId: input.servingHostId,
    leases: input.hosts
      .filter((host) => !input.unleased.includes(host.hostId))
      .map((host) => readyLease(host.hostId)),
    returnWatchHostIds: [],
    localHostId:
      input.hosts.find((host) => host.isLocalMachine)?.hostId ?? null,
    thisComputerStarting: false,
    sandboxList: "read",
    unfinishedSandboxHostIds: new Set(),
    olderHostIds: new Set(),
  };
}

/** The facts for the first bot of a new task: no last used, no team yet. */
export function newTaskFacts(input: {
  readonly hosts: readonly HostScopeOption[];
  readonly servingHostId: string | null;
  readonly unleased: readonly string[];
  readonly overrides: Partial<NewBotHostFacts>;
}): NewBotHostFacts {
  return {
    ...accountFacts(input),
    ...NEW_TASK,
    stagedAhead: false,
    ...input.overrides,
  };
}

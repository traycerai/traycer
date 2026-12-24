import type { HostListItem } from "@traycer/protocol/host/host-status";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { hostListItemToDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import type {
  SandboxCost,
  SandboxOperation,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import type {
  HostStatusAgentSession,
  HostStatusSessions,
  HostStatusTerminalSession,
} from "@traycer/protocol/host/status/contracts";
import type { SandboxSessionReport } from "@/lib/sandboxes/sandbox-row-lines";

/** One row of `GET /api/sandboxes/cost` with nothing charged, with overrides. */
export function sandboxCostFixture(
  overrides: Partial<SandboxCost>,
): SandboxCost {
  return {
    sandboxId: "sbx_1",
    currentRateMillicreditsPerHour: 0,
    state: "suspended",
    frozen: true,
    charged: {
      computeMillicredits: 0,
      storageMillicredits: 0,
      sinceCreatedAt: 1_791_000_000_000,
    },
    pendingMillicredits: 0,
    segments: [],
    todayMillicredits: 0,
    todayAwakeMs: null,
    history: [],
    keptFilesMillicredits: null,
    ...overrides,
  };
}

/**
 * One sandbox row as `GET /api/sandboxes` carries it, with overrides. The
 * provider follows the row's OS unless an override names one.
 */
export function sandboxSummaryFixture(
  overrides: Partial<SandboxSummary>,
): SandboxSummary {
  return {
    id: "sbx_1",
    hostId: "host-sbx-1",
    kind: "agent",
    provider: overrides.os === "windows" ? "gce-windows" : "firecracker",
    region: "us-east",
    os: "linux",
    cpus: 2,
    memoryMb: 4096,
    diskMb: 20480,
    displayName: "build-box",
    state: "awake",
    updating: false,
    frozen: false,
    failureCode: null,
    idleMinutes: null,
    burst: false,
    createdByHostId: null,
    createdByAgentId: null,
    createdAt: 1_791_000_000_000,
    lastTransitionAt: 1_791_000_010_000,
    lastActivityAt: null,
    destroyedAt: null,
    frozenAt: null,
    guestConfigured: null,
    guestConfigFailureReason: null,
    phase: null,
    routes: null,
    priceMcPerHour: { awakeMc: 120, suspendedMc: 4, stoppedMc: 2 },
    environmentId: null,
    createdBy: null,
    wakePayer: null,
    keptBy: null,
    restingSince: null,
    destroyAfterRestingMinutes: null,
    destroyAt: null,
    createdByTaskId: null,
    createdByAgentName: null,
    createdByTaskTitle: null,
    keptAt: null,
    operation: null,
    regionLabel: null,
    withdrawalEndsAt: null,
    ...overrides,
  };
}

/** One running agent in `host.status`'s `sessions`, with overrides. */
export function agentSessionFixture(
  overrides: Partial<HostStatusAgentSession>,
): HostStatusAgentSession {
  return {
    kind: "chat",
    taskId: "task-1",
    sessionId: "chat-1",
    name: "Planner",
    working: false,
    ...overrides,
  };
}

/** One open terminal in `host.status`'s `sessions`, with overrides. */
export function terminalSessionFixture(
  overrides: Partial<HostStatusTerminalSession>,
): HostStatusTerminalSession {
  return {
    taskId: "task-1",
    sessionId: "term-1",
    name: "build",
    ...overrides,
  };
}

/** The report a live read of `sessions` gives: its count and split. */
export function liveSessionReport(
  sessions: HostStatusSessions,
  busy: boolean,
): Extract<SandboxSessionReport, { kind: "live" }> {
  return {
    kind: "live",
    count: sessions.agents.length + sessions.terminals.length,
    busy,
    kinds: {
      agents: sessions.agents.length,
      terminals: sessions.terminals.length,
    },
    shells: 0,
    sessions,
  };
}

/** The operation a row's state comes from, with overrides. */
export function sandboxOperationFixture(
  overrides: Partial<SandboxOperation>,
): SandboxOperation {
  return {
    at: 1_791_000_020_000,
    fromState: "awake",
    state: "destroying",
    cause: "verb",
    outcomeCause: "verb",
    outcomeDetail: null,
    actor: { userId: "u-me", displayName: "Me" },
    gesture: null,
    ...overrides,
  };
}

/** One Automations host list row, in `state`, frozen or not. */
export function sandboxHostListItemFixture(
  hostId: string,
  state: HostListItem["sandboxState"],
  frozen: boolean,
): HostListItem {
  return {
    hostId,
    displayName: "build-box",
    platform: "linux",
    kind: "sandbox",
    publicKey: "pk",
    createdAt: "2026-10-01T00:00:00.000Z",
    status: {
      connectivity: "connectable",
      viewerReachability: "unknown",
      clientCloud: "ok",
      updateState: "current",
      appVersion: "1.5.0",
      lastSeenAt: null,
    },
    updatePolicy: "manual",
    sandboxState: state,
    sandboxFrozen: frozen,
    profile: "agent",
  };
}

/** The host directory's entry for the sandbox behind `hostId`, in `state`, frozen or not. */
export function sandboxHostEntryFixture(
  hostId: string,
  state: HostListItem["sandboxState"],
  frozen: boolean,
): HostDirectoryEntry {
  return hostListItemToDirectoryEntry(
    sandboxHostListItemFixture(hostId, state, frozen),
    "wss://relay.example.test",
  );
}

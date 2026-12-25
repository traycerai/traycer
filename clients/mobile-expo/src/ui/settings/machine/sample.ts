import type { EnvironmentHostSummary } from "@traycer-clients/shared/environment/configuration-hosts";
import type { HostOverrideSummaryHostRead } from "@traycer-clients/shared/environment/host-overrides";
import type { EnvironmentInvitation } from "@traycer/protocol/host/environment/contracts";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { sampleEnvironments, sampleHosts } from "../../../live/sample/hosts";
import { Cell, Cells, Held } from "./cell";
import type {
  Connections,
  Fleet,
  OwnPlacement,
  PlacementStatus,
  QueuedHost,
} from "./fleet";

const HOUR = 3_600_000;

const hosts = sampleHosts();
const personal = sampleEnvironments.find(({ kind }) => kind === "personal");

function sandbox(
  id: "build" | "nightly",
  state: "awake" | "suspended",
): SandboxSummary {
  const now = Date.now();
  return {
    id: `sample-${id}`,
    hostId: id,
    kind: "agent",
    provider: "sample",
    region: "us",
    regionLabel: "US East",
    os: "linux",
    cpus: 4,
    memoryMb: 8192,
    diskMb: 40_960,
    displayName: hosts.find(({ hostId }) => hostId === id)?.displayName ?? id,
    state,
    updating: false,
    frozen: false,
    failureCode: null,
    idleMinutes: 30,
    burst: false,
    createdByHostId: null,
    createdByAgentId: null,
    createdAt: now - 48 * HOUR,
    lastTransitionAt: now - HOUR,
    lastActivityAt: now - HOUR,
    destroyedAt: null,
    frozenAt: null,
    guestConfigured: true,
    guestConfigFailureReason: null,
    phase: null,
    routes: null,
    priceMcPerHour: { awakeMc: 120_000, suspendedMc: 2_000, stoppedMc: 1_000 },
    environmentId: personal?.environmentId ?? null,
    createdBy: null,
    wakePayer: null,
    keptBy: null,
    restingSince: state === "awake" ? null : now - HOUR,
    destroyAfterRestingMinutes: null,
    destroyAt: null,
    createdByTaskId: null,
    createdByAgentName: null,
    createdByTaskTitle: null,
    keptAt: null,
    operation: null,
    withdrawalEndsAt: null,
  };
}

function summary(row: HostListItem): EnvironmentHostSummary {
  return {
    hostId: row.hostId,
    hostLabel: row.displayName,
    hostPlatform: row.platform,
    enrolledByUserId: null,
    kind: row.kind === "sandbox" ? "sandbox" : "personal",
    boundAt: null,
    reachable: row.status.connectivity === "connectable",
    lastReportedAt: Date.now() - HOUR,
    hasLocalRow: false,
    appVersion: row.status.appVersion,
    desiredVersion: null,
    updatePolicy: row.updatePolicy,
    updatesExternallyManaged: false,
    sandboxState: row.sandboxState ?? null,
    overrideCount: 0,
    latestAvailableVersion: "1.4.2",
  };
}

/** The one computer still on its own settings, so the picker offers a Local row. */
const LOCAL = "studio";

const placed: OwnPlacement["status"] = {
  principal: { kind: "personal" },
  reachability: "connected",
  bindingGeneration: null,
  desiredRevision: null,
  receivedRevision: null,
  appliedRevision: null,
  receiptAgeMs: null,
  items: [],
  pendingUploads: [],
  setup: null,
  remoteAccess: "on",
  consent: null,
  planes: { records: "moved", broker: "moved", room: "moved" },
  returnedFromTeam: null,
  stoppedAt: null,
};

function answers<T>(value: T): Cell<T> {
  return new Cell<T>(async () => value, null);
}

/** Sample mode reaches no account and no computer. */
export function sampleFleet(connections: Connections): Fleet {
  return {
    connections,
    hosts: answers(hosts),
    sandboxes: answers<readonly SandboxSummary[]>([
      sandbox("build", "awake"),
      sandbox("nightly", "suspended"),
    ]),
    environments: answers(sampleEnvironments),
    invitations: answers<readonly EnvironmentInvitation[]>([]),
    placements: answers<ReadonlyMap<string, PlacementStatus>>(
      new Map([
        [
          LOCAL,
          {
            failed: false,
            status: {
              ...placed,
              principal: null,
              planes: { records: "local", broker: "local", room: "local" },
            },
          },
        ],
      ]),
    ),
    summaries: new Cells<readonly EnvironmentHostSummary[]>(async (id) => {
      const owner = sampleEnvironments.find(
        ({ environmentId }) => environmentId === id,
      )?.ownerId;
      return hosts
        .filter((row) => row.hostId !== LOCAL && row.owner?.id === owner)
        .map(summary);
    }, null),
    overrides: new Cells<readonly HostOverrideSummaryHostRead[]>(
      async () => [],
      null,
    ),
    own: answers<OwnPlacement>({
      environmentId: personal?.environmentId ?? "",
      status: placed,
    }),
    picked: new Held<string | null>(null),
    viewed: new Held<string | null>(null),
    queue: new Held<readonly QueuedHost[]>([]),
    accept: () => Promise.reject(new Error("Sign in to accept invitations.")),
  };
}

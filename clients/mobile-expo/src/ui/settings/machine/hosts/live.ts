import type { ResponseOfMethod } from "@traycer/protocol/host-transport/remote/rpc-types";
import type { HostRpcRegistry } from "@traycer/protocol/host/registry";
import { observationFromCanonicalRead } from "@/lib/host/fleet-update/canonical-status-observation";
import { FLEET_ACTIVE_POLL_MS } from "@/lib/host/fleet-update/fleet-poll-policy";
import {
  projectFleetUpdateView,
  warrantsFastPoll,
} from "@/lib/host/fleet-update/fleet-update-view";
import type {
  CliShellFailure,
  OverviewDegradeReason,
} from "@/components/settings/panels/host-overview-model";
import { moveIsRunning } from "@/lib/environment/move-in-progress";
import type { HostUpdateStoreFloorRefusal } from "@traycer/protocol/host/maintenance/index";
import { rpc, type Remote } from "../../controls";
import { Cell, Cells, Held } from "../cell";
import type { ForceUpdateRefusal } from "../reference/host-updates";

export type Answer<M extends keyof HostRpcRegistry & string> = ResponseOfMethod<
  HostRpcRegistry,
  M
>;

const STATUS_POLL_MS = 10_000;
const CLI_RECOVERY_POLL_MS = 30_000;
const SIMULATOR_INSTALL_POLL_MS = 2_000;
const MOVE_RUNNING_POLL_MS = 1_000;
const PLACEMENT_POLL_MS = 5_000;
const PREVIOUS_ACCOUNT_POLL_MS = 2_000;
const PREVIOUS_ACCOUNT_READS = 30;

/** What the last update request on a computer came to, kept while it is open. */
export interface UpdateAttempt {
  readonly sending: { readonly version: string | null } | null;
  readonly discovered: {
    readonly reason: OverviewDegradeReason;
    readonly at: number;
  } | null;
  readonly failure: CliShellFailure | null;
  readonly refusal: ForceUpdateRefusal | null;
  readonly retained: {
    readonly hostVersion: string | null;
    readonly message: string;
    readonly storeFloor: HostUpdateStoreFloorRefusal | null;
    readonly taskStoreFloorVersion: string | null;
    readonly setupNotFinished: boolean;
  } | null;
}

export const NO_ATTEMPT: UpdateAttempt = {
  sending: null,
  discovered: null,
  failure: null,
  refusal: null,
  retained: null,
};

/** Release candidates listed or not, or as the computer itself decides. */
export type PreReleases = "own" | "include" | "exclude";

export interface HostLive {
  readonly status: Cell<Answer<"host.status">>;
  readonly identity: Cell<Answer<"host.identity.get">>;
  readonly installation: Cell<Answer<"host.getInstallationInfo">>;
  readonly service: Cell<Answer<"host.service.status">>;
  readonly previousAccount: Cell<Answer<"host.previousAccount.read">>;
  readonly placement: Cell<Answer<"environment.status">>;
  readonly binding: Cell<Answer<"environment.host.read">>;
  readonly versions: Cells<Answer<"host.update.check">>;
  readonly preReleases: Held<PreReleases>;
  readonly attempt: Held<UpdateAttempt>;
  readonly logLevels: Cell<Answer<"config.logLevels.get">>;
  readonly logs: Cell<Answer<"diagnostics.logs.list">>;
  readonly snapshots: Cell<Answer<"snapshots.getLocalStorageSize">>;
  readonly simulatorConfig: Cell<Answer<"config.simulator.get">>;
  readonly simulatorStatus: Cell<Answer<"simulator.status">>;
  readonly simulators: Cell<Answer<"simulator.instances">>;
}

const lives = new WeakMap<Remote, HostLive>();

/** The reads the pages of one connected computer share. */
export function liveOf(remote: Remote): HostLive {
  const held = lives.get(remote);
  if (held !== undefined) return held;
  const live = liveReads(remote);
  lives.set(remote, live);
  return live;
}

function statusPoll(hostId: string, status: Answer<"host.status"> | null) {
  if (status === null) return STATUS_POLL_MS;
  const now = Date.now();
  const view = projectFleetUpdateView({
    observation: observationFromCanonicalRead({
      hostId,
      status,
      dataUpdatedAt: now,
      health: {
        isError: false,
        fetchStatus: "idle",
        isStale: false,
        hasLiveSource: true,
      },
      source: "selected",
      legacyFacts: null,
    }),
    nowMs: now,
    connected: true,
  });
  return warrantsFastPoll(view) ? FLEET_ACTIVE_POLL_MS : STATUS_POLL_MS;
}

/** Where the computer's settings are, watched closely while a move runs. */
export function placementCell(remote: Remote) {
  return new Cell<Answer<"environment.status">>(
    () => rpc(remote, "environment.status", {}),
    (status) =>
      status !== null &&
      (moveIsRunning(status) || status.move?.state === "running")
        ? MOVE_RUNNING_POLL_MS
        : PLACEMENT_POLL_MS,
  );
}

/** The hold can lift or change by itself, so it is watched for a minute. */
function previousAccountCell(remote: Remote) {
  let reads = 0;
  return new Cell<Answer<"host.previousAccount.read">>(
    () => {
      reads += 1;
      return rpc(remote, "host.previousAccount.read", {});
    },
    (answer) =>
      answer?.held === false || reads >= PREVIOUS_ACCOUNT_READS
        ? null
        : PREVIOUS_ACCOUNT_POLL_MS,
  );
}

function liveReads(remote: Remote): HostLive {
  const { hostId } = remote;
  return {
    status: new Cell(
      () => rpc(remote, "host.status", {}),
      (status) => statusPoll(hostId, status),
    ),
    identity: new Cell(() => rpc(remote, "host.identity.get", {}), null),
    installation: new Cell(
      () => rpc(remote, "host.getInstallationInfo", {}),
      STATUS_POLL_MS,
    ),
    service: new Cell(() => rpc(remote, "host.service.status", {}), null),
    previousAccount: previousAccountCell(remote),
    placement: placementCell(remote),
    binding: new Cell(() => rpc(remote, "environment.host.read", {}), null),
    versions: new Cells(
      (choice) =>
        rpc(
          remote,
          "host.update.check",
          choice === "own" ? {} : { includePreReleases: choice === "include" },
        ),
      (answer) =>
        answer?.outcome === "cli-unavailable" ? CLI_RECOVERY_POLL_MS : null,
    ),
    preReleases: new Held<PreReleases>("own"),
    attempt: new Held(NO_ATTEMPT),
    logLevels: new Cell(() => rpc(remote, "config.logLevels.get", {}), null),
    logs: new Cell(() => rpc(remote, "diagnostics.logs.list", {}), null),
    snapshots: new Cell(
      () => rpc(remote, "snapshots.getLocalStorageSize", {}),
      null,
    ),
    simulatorConfig: new Cell(
      () => rpc(remote, "config.simulator.get", {}),
      null,
    ),
    simulatorStatus: new Cell(
      () => rpc(remote, "simulator.status", {}),
      (status) =>
        status?.packState.kind === "installing"
          ? SIMULATOR_INSTALL_POLL_MS
          : null,
    ),
    simulators: new Cell(
      () => rpc(remote, "simulator.instances", {}),
      STATUS_POLL_MS,
    ),
  };
}

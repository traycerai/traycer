import type { HostLeaseSnapshot } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import {
  SETUP_STEPS,
  setupView,
} from "@/components/settings/host-scope/host-access-model";
import type { EnvironmentStatusResponseV11 } from "@traycer/protocol/host/environment-schemas";
import {
  localRowCohort,
  type LocalRowVerb,
} from "@/components/settings/environment/local-row-cohort";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import {
  hostReadsAway,
  unreachableNoticeTitle,
} from "@/components/settings/host-scope/host-scope-status";
import type {
  HostsRunningConfiguration,
  RunningHost,
} from "@/components/settings/environment/hosts-running-configuration-model";
import type { NegotiatedMethodVersion } from "@/lib/host/read-negotiated-method-version";
import {
  PERSONAL_PICK,
  UNRESOLVED_PICK,
  type EnvironmentPick,
} from "@/lib/settings-environment-pages";

/** The tooltip on every `Local` badge. */
export const LOCAL_BADGE_TOOLTIP = "Settings on this computer only";

export function needsUpdateSubtitle(hostName: string): string {
  return `${hostName} needs an update to show its settings here.`;
}

/** A computer with its own settings or unfinished setup. */
export interface LocalPickerRow {
  readonly kind: "local" | "setup";
  readonly hostId: string;
  readonly name: string;
  readonly subtitle: string;
  readonly verb: LocalRowVerb | null;
  /** A host too old to show its settings here: greyed, not pickable. */
  readonly needsUpdate: boolean;
  readonly defaultsToLocal: boolean;
  readonly statusUnavailable?: boolean;
}

export interface EnvironmentPickerHost {
  readonly hostId: string;
  readonly name: string;
}

/** A computer the dropdown reads, with what the account's host row says of its owner. */
export interface EnvironmentPickerComputer extends EnvironmentPickerHost {
  /**
   * A team owns it (`teamOwnsHost`): it has no settings of its own to show
   * or move, whatever its status reads before it first serves the team.
   */
  readonly teamOwned: boolean;
}

/** The account's host row names a team as the owner: a team machine. */
export function teamOwnsHost(
  host: Pick<HostScopeOption, "kind" | "item">,
): boolean {
  return host.kind === "machine" || host.item?.owner?.kind === "team";
}

export interface EnvironmentPickerModel {
  /**
   * The dropdown's computer rows, in its order: each computer's status row,
   * then the computers away since the app opened. The default reads the same.
   */
  readonly localRows: readonly LocalPickerRow[];
  /** What the window opens on when the person has picked nothing. */
  readonly defaultPick: EnvironmentPick;
}

/**
 * The computers the Environment group reads `environment.status` from. This
 * window's own computer always counts: a new computer registers with remote
 * access off, and the account's host list leaves such a host out, so registry
 * membership would hide it until its settings had moved. Any other computer
 * counts once the account lists it, since an unlisted one cannot be reached
 * from this window. A sandbox never counts: it is created on a
 * configuration's settings and has none of its own to move.
 */
export function isEnvironmentComputer(
  host: Pick<HostScopeOption, "isLocalMachine" | "registered" | "sandbox">,
): boolean {
  return host.sandbox === null && (host.isLocalMachine || host.registered);
}

/**
 * A computer's own-settings or setup row, from `environment.status` and
 * the version negotiated for that method, or `null` for none.
 *
 * A Local row exists while any plane is still this computer's own or stopped,
 * and its wording comes from those planes (`localRowCohort`). An unfinished
 * setup with no known configuration keeps a separate setup row, so the person
 * can still open the computer and finish or retry it. A host whose
 * `environment.status` predates 1.1 reports no
 * planes at all, so one that has not reached `applying` gets the greyed
 * `needs an update` row instead; one that has is already shared and has no
 * row. A host that has not answered, or not been dialled, has no row:
 * nothing is known about it.
 */
export function localPickerRow(
  host: EnvironmentPickerHost,
  status: EnvironmentStatusResponseV11 | null,
  version: NegotiatedMethodVersion,
): LocalPickerRow | null {
  if (isBeforeConsentGate(version)) {
    return isUnmovedOldHost(status, version) ? needsUpdateRow(host) : null;
  }
  if (status === null) return null;
  const cohort = localRowCohort(status);
  if (cohort.kind === "none") {
    const setup = unresolvedSetupText(status);
    return setup === null
      ? null
      : {
          kind: "setup",
          hostId: host.hostId,
          name: host.name,
          subtitle: setup,
          verb: null,
          needsUpdate: false,
          defaultsToLocal: true,
        };
  }
  return {
    kind: "local",
    hostId: host.hostId,
    name: host.name,
    subtitle: cohort.subtitle,
    verb: cohort.verb,
    needsUpdate: false,
    defaultsToLocal: cohort.defaultsToLocal,
  };
}

/** An unfinished setup that cannot yet identify its configuration. */
export function unresolvedSetupText(
  status: EnvironmentStatusResponseV11,
): string | null {
  if (status.principal !== null || localRowCohort(status).kind !== "none")
    return null;
  const setup = setupView(status.setup);
  if (setup === null) return null;
  return setup.kind === "stopped"
    ? setup.text
    : (SETUP_STEPS[setup.stepIndex]?.label ?? "Setting up this computer");
}

/**
 * Whether `host` runs Personal: it reports Personal as its configuration and
 * has no Local row. The dropdown lists it under Personal by this rule, and a
 * Personal page reads that host's own pages only when the window's host
 * passes it.
 */
export function hostRunsPersonal(
  host: EnvironmentPickerHost,
  status: EnvironmentStatusResponseV11 | null,
  version: NegotiatedMethodVersion,
): boolean {
  return (
    status?.principal?.kind === "personal" &&
    localPickerRow(host, status, version) === null
  );
}

/** An old host that has not reached `applying`: it has not moved. */
function isUnmovedOldHost(
  status: EnvironmentStatusResponseV11 | null,
  version: NegotiatedMethodVersion,
): boolean {
  if (version === false || status === null || status.setup === null) {
    return true;
  }
  const { stage } = status.setup;
  return stage === "registering" || stage === "moving_settings";
}

function needsUpdateRow(host: EnvironmentPickerHost): LocalPickerRow {
  return {
    kind: "local",
    hostId: host.hostId,
    name: host.name,
    subtitle: "Update to view these settings.",
    verb: null,
    needsUpdate: true,
    defaultsToLocal: false,
  };
}

/**
 * `environment.status` below 1.1: the host predates the move's consent gate.
 * `null` (no handshake yet) is not "too old": nothing is known.
 */
function isBeforeConsentGate(version: NegotiatedMethodVersion): boolean {
  if (version === null) return false;
  if (version === false) return true;
  return version.major < 1 || (version.major === 1 && version.minor < 1);
}

/**
 * `your settings · on MacBook Pro, dev-box`: the hosts running Personal
 * (`useHostsRunningPersonal`), two named, the rest counted, or `· not on any
 * computer or sandbox` while none does.
 */
export function personalSubtitle(names: readonly string[]): string {
  if (names.length === 0)
    return "your settings · not on any computer or sandbox";
  const [first, second] = names;
  if (names.length === 1) return `your settings · on ${first}`;
  const rest = names.length - 2;
  return rest === 0
    ? `your settings · on ${first}, ${second}`
    : `your settings · on ${first}, ${second} and ${rest} more`;
}

/** Personal's host list, as the computer rows and the default read it. */
interface PersonalRunning {
  readonly state: HostsRunningConfiguration["state"];
  readonly hosts: readonly Pick<RunningHost, "hostId">[];
  /**
   * The computer Personal's list names while its own status is still to come
   * (`unreadListedHostId`): it is left out of `hosts`, and it is not Local.
   */
  readonly unreadListedHostId: string | null;
}

export function environmentPickerModel(input: {
  readonly hosts: readonly EnvironmentPickerComputer[];
  readonly statuses: ReadonlyMap<string, EnvironmentStatusResponseV11 | null>;
  readonly versions: ReadonlyMap<string, NegotiatedMethodVersion>;
  /** This window's own host, whose Local row is the default pick. */
  readonly windowHostId: string | null;
  /** Personal's host list (`useHostsRunningPersonal`). */
  readonly running: PersonalRunning;
  /** The account's hosts, for computers away since the app opened. */
  readonly accountHosts: readonly HostScopeOption[];
  /** The selection authority's leases, which say a listed-offline host is not away. */
  readonly leases: readonly HostLeaseSnapshot[];
  readonly failedHostIds?: ReadonlySet<string>;
}): EnvironmentPickerModel {
  const statusRows: LocalPickerRow[] = [];
  for (const host of input.hosts) {
    if (host.teamOwned) continue;
    const row = localPickerRow(
      host,
      input.statuses.get(host.hostId) ?? null,
      input.versions.get(host.hostId) ?? null,
    );
    if (row !== null) statusRows.push(row);
  }
  const localRows = [
    ...statusRows,
    ...awayPickerRows({
      hosts: input.accountHosts,
      statuses: input.statuses,
      statusRows,
      running: input.running,
      leases: input.leases,
      failedHostIds: input.failedHostIds,
    }),
  ];
  if (input.windowHostId === null) {
    return {
      localRows,
      defaultPick: noWindowHostDefault(input.running, localRows),
    };
  }
  const windowRow =
    localRows.find((row) => row.hostId === input.windowHostId) ?? null;
  const windowStatusKnown =
    input.hosts.some((host) => host.hostId === input.windowHostId) &&
    (input.statuses.get(input.windowHostId) ?? null) !== null;
  let defaultPick = UNRESOLVED_PICK;
  if (windowStatusKnown || windowHostIsDown(input)) {
    defaultPick =
      windowRow !== null && !windowRow.needsUpdate && windowRow.defaultsToLocal
        ? { kind: "local", hostId: windowRow.hostId, hostName: windowRow.name }
        : PERSONAL_PICK;
  }
  return { localRows, defaultPick };
}

/**
 * This computer's own service says no host runs on it: Traycer was removed, or
 * the host is stopped. Its status may never come, and its page is where the
 * person reinstalls or diagnoses it, so Personal's list decides where its
 * settings are, as for a computer that is away.
 */
function windowHostIsDown(input: {
  readonly windowHostId: string | null;
  readonly running: PersonalRunning;
  readonly accountHosts: readonly HostScopeOption[];
}): boolean {
  return (
    input.running.state === "ready" &&
    input.accountHosts.some(
      (host) =>
        host.hostId === input.windowHostId &&
        !host.connectable &&
        (host.health.state === "not-installed" ||
          host.health.state === "stopped"),
    )
  );
}

/**
 * The default while no computer serves this window (Traycer cloud, or a
 * desktop whose own computer is off). It waits until Personal's list has
 * answered, so Settings never opens on Personal and then moves, and while the
 * list cannot be read, rather than open an empty Personal that may be wrong.
 * Any host on Personal keeps Personal. Otherwise the account's computers
 * still run their own settings, so the window opens on the first of them, in
 * the dropdown's order, by the rule a window's own computer follows: a row
 * too old to show, or one already partly moved, is not opened on.
 */
function noWindowHostDefault(
  running: PersonalRunning,
  localRows: readonly LocalPickerRow[],
): EnvironmentPick {
  if (running.state !== "ready") return UNRESOLVED_PICK;
  if (running.hosts.length > 0) return PERSONAL_PICK;
  const first = localRows.find(
    (row) => !row.needsUpdate && row.defaultsToLocal,
  );
  return first === undefined
    ? PERSONAL_PICK
    : { kind: "local", hostId: first.hostId, hostName: first.name };
}

/**
 * A computer that is away and has not answered since the app opened, so its
 * own status is unknown, still has a row the person can pick: it says the
 * computer cannot be reached, offers no move, and its pages show it away.
 * Only while Personal's host list has answered without it (its settings have
 * not moved, so as far as is known nothing has, and it can be the default),
 * and never for a team's computer. A computer the list names keeps Personal
 * while its own status cannot be read: a failed read moves nothing.
 */
function awayPickerRows(input: {
  readonly hosts: readonly HostScopeOption[];
  readonly statuses: ReadonlyMap<string, EnvironmentStatusResponseV11 | null>;
  readonly statusRows: readonly LocalPickerRow[];
  readonly running: PersonalRunning;
  readonly leases: readonly HostLeaseSnapshot[];
  readonly failedHostIds?: ReadonlySet<string>;
}): readonly LocalPickerRow[] {
  if (input.running.state !== "ready") return [];
  const runningIds = new Set(input.running.hosts.map((host) => host.hostId));
  return input.hosts
    .filter(
      (host) =>
        isEnvironmentComputer(host) &&
        !teamOwnsHost(host) &&
        (!host.connectable ||
          input.failedHostIds?.has(host.hostId) === true ||
          hostReadsAway(
            host,
            input.leases.find((lease) => lease.hostId === host.hostId) ?? null,
          )) &&
        (input.statuses.get(host.hostId) ?? null) === null &&
        !runningIds.has(host.hostId) &&
        host.hostId !== input.running.unreadListedHostId &&
        !input.statusRows.some((row) => row.hostId === host.hostId),
    )
    .map((host) => ({
      kind: "local",
      hostId: host.hostId,
      name: host.name,
      subtitle: unreachableNoticeTitle(host),
      verb: null,
      needsUpdate: false,
      // A failed status read alone does not establish where settings live.
      defaultsToLocal: !input.failedHostIds?.has(host.hostId),
      statusUnavailable: input.failedHostIds?.has(host.hostId) === true,
    }));
}

/**
 * Whether the person's per-computer pick is gone: its computer answered and
 * has neither local settings nor unfinished setup (or is too old). The pick
 * then becomes Personal, never the window's default, so it does not change
 * to a different computer by itself. A computer that has not answered yet
 * keeps the pick: nothing is known.
 */
export function isStaleLocalPick(
  pick: EnvironmentPick | null,
  model: EnvironmentPickerModel,
  statuses: ReadonlyMap<string, EnvironmentStatusResponseV11 | null>,
): boolean {
  if (pick === null || pick.kind !== "local") return false;
  if ((statuses.get(pick.hostId) ?? null) === null) return false;
  const row = model.localRows.find((entry) => entry.hostId === pick.hostId);
  return row === undefined || row.needsUpdate;
}

/**
 * The computer of a Local pick that has moved to Personal: its own status
 * says it runs Personal and it has no Local row any more. Such a pick turns
 * into Personal with the computer still shown. Any other stale pick (a
 * computer that runs a team now, or needs an update) is not a move, and nor
 * is a computer that has not answered.
 */
export function movedLocalPickHostId(
  pick: EnvironmentPick | null,
  model: EnvironmentPickerModel,
  statuses: ReadonlyMap<string, EnvironmentStatusResponseV11 | null>,
): string | null {
  if (pick === null || pick.kind !== "local") return null;
  const status = statuses.get(pick.hostId) ?? null;
  if (status?.principal?.kind !== "personal") return null;
  return model.localRows.some((row) => row.hostId === pick.hostId)
    ? null
    : pick.hostId;
}

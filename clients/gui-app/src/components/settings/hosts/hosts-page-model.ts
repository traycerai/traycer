import {
  hostVersionNeedsUpdate,
  MINIMUM_HOST_VERSION,
} from "@traycer-clients/shared/host-client/minimum-host-version";
import { thisComputerLabel } from "@/components/settings/host-scope/this-computer-label";
import type { EnvironmentHostSummary } from "@traycer-clients/shared/environment/configuration-hosts";
import {
  hostOsOfPlatform,
  type HostOs,
} from "@traycer/protocol/host/environment/host-os";
import {
  HOST_SANDBOX_STATES,
  HOST_SANDBOX_STATE_WORDS,
  type HostSandboxState,
} from "@traycer/protocol/host/host-status";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { HOST_DESIRED_VERSION_LATEST } from "@traycer/protocol/host/version";
import { compareHostVersions } from "@traycer/protocol/host/version-order";
import type { RemovableOfflineSandbox } from "@/components/hosts/sandbox-confirm-dialogs";
import {
  buildShortHostIds,
  formatHostsCountWord,
  hostMatchesSearch,
} from "@/components/settings/environments/environments-page-model";
import {
  formatPlatform,
  type HostScopeOption,
} from "@/components/settings/host-scope/host-scope-model";
import {
  hostPolicyWritable,
  resolveHostPolicyWriteRoute,
  type HostPolicyWriteRoute,
} from "@/hooks/auth/use-host-policy-write-route";
import { answeredDestroyState } from "@/hooks/sandboxes/record-answered-destroy-state";
import type { HostOverrideSummaryEntry } from "@/hooks/environment/use-host-overrides-summary-query";
import type {
  HostsListFold,
  HostsListSegment,
} from "@/stores/settings/hosts-page-store";

export type HostSandboxBucket = "awake" | "suspended" | "offline" | "excluded";

/**
 * Exhaustive 12-state mapping of `HOST_SANDBOX_STATES` onto the Hosts list's
 * three visible sandbox groups (`Awake`, `Suspended`, `Offline`) plus
 * `excluded` (`destroyed`, `destroying`).
 */
export function classifySandboxBucket(
  state: HostSandboxState,
): HostSandboxBucket {
  switch (state) {
    case "awake":
    case "creating":
    case "starting":
    case "resuming":
    case "suspending":
    case "stopping":
      return "awake";
    case "suspended":
      return "suspended";
    case "stopped":
    case "failed":
    case "released":
      return "offline";
    case "destroyed":
    case "destroying":
      return "excluded";
  }
}

export function isHostSandboxState(
  value: string | null | undefined,
): value is HostSandboxState {
  if (typeof value !== "string") return false;
  return HOST_SANDBOX_STATES.some((candidate) => candidate === value);
}

export function normalizeSemver(
  version: string | null | undefined,
): string | null {
  if (typeof version !== "string") return null;
  const trimmed = version.trim().replace(/^v/i, "");
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Compares two semver strings (`< 0` when `left < right`, `0` when equal,
 * `> 0` when `left > right`). Returns `null` if either string is not semver.
 */
export function compareSemver(
  left: string | null | undefined,
  right: string | null | undefined,
): number | null {
  const a = normalizeSemver(left);
  const b = normalizeSemver(right);
  if (a === null || b === null) return null;
  const result = compareHostVersions(a, b);
  if (!result.comparable) return null;
  if (result.ordering === "equal") return 0;
  return result.ordering === "less" ? -1 : 1;
}

export interface HostListRowItem {
  readonly hostId: string;
  readonly name: string;
  readonly shortId: string;
  readonly isDuplicateName: boolean;
  /** Plain text label (`<name>` or `<name> · <shortId>` when duplicated). */
  readonly displayLabel: string;
  readonly kind: "computer" | "sandbox";
  readonly isStillLocal: boolean;
  readonly localLabel: string | null;
  readonly platformLabel: string | null;
  readonly dotTone: "online" | "idle" | "offline";
  readonly isOnline: boolean;
  readonly statusWord: string | null;
  readonly sandboxState: HostSandboxState | null;
  readonly sandboxBucket: HostSandboxBucket | null;
  readonly isAutomationSandbox: boolean;
  readonly sandboxSummary: SandboxSummary | null;
  readonly currentVersion: string | null;
  readonly desiredVersion: string | null;
  readonly latestAvailableVersion: string | null;
  readonly updatesExternallyManaged: boolean;
  readonly policyRoute: HostPolicyWriteRoute;
  /** True when this host can be updated now (or queued while suspended) and caller has a valid write route. */
  readonly canUpdate: boolean;
  readonly isQueuedForUpdate: boolean;
  /**
   * Shared by Overview's version line, Auto-update switch and pending tag.
   * `null` when the environment host list carries no record for this host.
   */
  readonly versionFacts: HostRowVersionFacts | null;
  readonly hasDifferences: boolean;
}

/** A list fallback can precede the scope change that binds Overview's controls. */
export function resolveHostOverviewRow(
  selectedRow: HostListRowItem | null,
  detailHostId: string | null,
): HostListRowItem | null {
  return selectedRow?.hostId === detailHostId ? selectedRow : null;
}

export const SUSPENDED_SANDBOXES_INITIAL_LIMIT = 4;
export const SEARCH_FIELD_VISIBLE_ROW_THRESHOLD = 8;

/**
 * An update was asked that the host does not run yet: its desired version is
 * newer than the one it runs, or, its version unknown, the latest. The one
 * rule for the row's pending tag and the Update N hosts count, which pass the
 * versions as the record holds them: it normalizes them itself, so a `v`
 * prefix or a blank reads the same for both.
 */
export function isUpdateAsked(
  currentVersion: string | null,
  desiredVersion: string | null,
  latestVersion: string | null,
): boolean {
  const desiredNorm = normalizeSemver(desiredVersion);
  if (desiredNorm === null) return false;
  const currentNorm = normalizeSemver(currentVersion);
  const latestNorm = normalizeSemver(latestVersion);
  if (currentNorm === null) return desiredNorm === latestNorm;
  return (compareSemver(currentNorm, desiredNorm) ?? 0) < 0;
}

/**
 * Determines whether a host row can be updated via Traycer's update policy /
 * `Update N hosts` batch action.
 */
export function computeHostUpdateEligibility(input: {
  readonly kind: "computer" | "sandbox";
  readonly isOnline: boolean;
  readonly sandboxBucket: HostSandboxBucket | null;
  readonly isAutomationSandbox: boolean;
  readonly currentVersion: string | null;
  readonly desiredVersion: string | null;
  readonly latestAvailableVersion: string | null;
  readonly updatesExternallyManaged: boolean;
  readonly scopeUpdateAvailable: boolean;
  readonly policyRoute: HostPolicyWriteRoute;
}): { readonly canUpdate: boolean; readonly isQueuedForUpdate: boolean } {
  if (
    input.updatesExternallyManaged ||
    input.isAutomationSandbox ||
    !hostPolicyWritable(input.policyRoute)
  ) {
    return { canUpdate: false, isQueuedForUpdate: false };
  }
  const latestNorm = normalizeSemver(input.latestAvailableVersion);
  const currentNorm = normalizeSemver(input.currentVersion);
  const isQueuedForUpdate = isUpdateAsked(
    input.currentVersion,
    input.desiredVersion,
    input.latestAvailableVersion,
  );

  // Offline computers and offline/excluded sandboxes are not offered in Update N hosts;
  // suspended sandboxes ARE eligible (policy updates queue for resume).
  const reachableForUpdate =
    input.kind === "sandbox"
      ? input.sandboxBucket === "awake" || input.sandboxBucket === "suspended"
      : input.isOnline;
  if (!reachableForUpdate || isQueuedForUpdate) {
    return { canUpdate: false, isQueuedForUpdate };
  }
  if (latestNorm !== null && currentNorm !== null) {
    const cmp = compareSemver(currentNorm, latestNorm);
    return { canUpdate: cmp !== null && cmp < 0, isQueuedForUpdate: false };
  }
  return { canUpdate: input.scopeUpdateAvailable, isQueuedForUpdate: false };
}

/** A host's update facts, including registry fallbacks for older records. */
export interface HostRowVersionFacts {
  readonly currentVersion: string | null;
  /** The version line; `null` says nothing. */
  readonly line: string | null;
  readonly autoUpdate: boolean;
  /** An update was asked and the host does not run it yet. */
  readonly updateAsked: boolean;
}

/** An awake or online host whose asked update is not applied yet. */
export function updatingToLine(version: string): string {
  return `Updating to ${version}`;
}

/**
 * A host's version line, in the words the Hosts page uses for each state.
 * An offline host behind the latest version says it updates when next online
 * only when Auto-update is on. An offline host whose update was asked has no
 * line: the pending tag speaks for it.
 */
export function hostVersionLine(input: {
  readonly kind: "computer" | "sandbox";
  readonly isOnline: boolean;
  readonly sandboxBucket: HostSandboxBucket | null;
  readonly currentVersion: string | null;
  readonly desiredVersion: string | null;
  readonly latestAvailableVersion: string | null;
  readonly updatesExternallyManaged: boolean;
  readonly autoUpdate: boolean;
}): string | null {
  const current = normalizeSemver(input.currentVersion);
  if (input.updatesExternallyManaged || current === null) return null;
  const desired = normalizeSemver(input.desiredVersion);
  const latest = normalizeSemver(input.latestAvailableVersion);
  const offline =
    input.kind === "sandbox"
      ? input.sandboxBucket === "offline"
      : !input.isOnline;
  if (desired !== null && (compareSemver(current, desired) ?? 0) < 0) {
    if (input.sandboxBucket === "suspended") return "Updates when it resumes";
    if (offline) return null;
    return updatingToLine(desired);
  }
  if (latest === null) return null;
  const behind = compareSemver(current, latest);
  if (behind === null) return null;
  if (behind >= 0) {
    return hostVersionNeedsUpdate(current, MINIMUM_HOST_VERSION)
      ? "Update required"
      : "Up to date";
  }
  if (offline) {
    return input.autoUpdate ? "Updates when it is next online" : null;
  }
  return `${latest} ${input.autoUpdate ? "installs on its own" : "is available"}`;
}

export function isRemovableOfflineSandboxRow(row: HostListRowItem): boolean {
  if (row.kind !== "sandbox" || row.sandboxBucket !== "offline") return false;
  if (row.isAutomationSandbox) return false;
  if (row.sandboxSummary === null || row.sandboxSummary.frozen) return false;
  return (
    row.sandboxSummary.kind !== "automation" &&
    (row.sandboxSummary.state === "stopped" ||
      row.sandboxSummary.state === "failed")
  );
}

/**
 * The page's map from a loaded override-summary answer. `undefined` is the
 * query still pending. A loaded array, including one that omits a host or
 * lists it with no entries, is the server's answer after the last override
 * on that host is gone. The directory record's `overrideCount` is not read
 * once this map exists.
 */
export function summaryByHostIdFromAnswer<TEntry>(
  data:
    | readonly {
        readonly hostId: string;
        readonly entries: readonly TEntry[];
      }[]
    | undefined,
): ReadonlyMap<string, readonly TEntry[]> | null {
  if (data === undefined) return null;
  return new Map(data.map((host) => [host.hostId, host.entries]));
}

export interface BuildHostsPageRowsInput {
  readonly isTeamEnvironment: boolean;
  readonly envRecords: readonly EnvironmentHostSummary[];
  readonly fallbackMembers: ReadonlyArray<{
    readonly hostId: string;
    readonly name: string;
    readonly isThisComputer: boolean;
    readonly kind: "personal" | "sandbox";
    /** Its status read failed: it keeps the row its last known environment gave it. */
    readonly statusUnavailable?: boolean;
  }>;
  readonly stillLocalRows: ReadonlyArray<{
    readonly hostId: string;
    readonly name: string;
    readonly statusUnavailable?: boolean;
  }>;
  readonly scopeHosts: readonly HostScopeOption[];
  readonly listedSandboxes: readonly SandboxSummary[] | null;
  readonly summaryByHostId: ReadonlyMap<
    string,
    readonly HostOverrideSummaryEntry[]
  > | null;
}

export function buildHostOsById(
  scopeHosts: BuildHostsPageRowsInput["scopeHosts"],
  envRecords: BuildHostsPageRowsInput["envRecords"],
): ReadonlyMap<string, HostOs> {
  const byId = new Map<string, HostOs>();
  for (const host of scopeHosts) {
    const os = hostOsOfPlatform(host.platform);
    if (os !== null) byId.set(host.hostId, os);
  }
  for (const record of envRecords) {
    const os = hostOsOfPlatform(record.hostPlatform);
    if (os !== null) byId.set(record.hostId, os);
  }
  return byId;
}

function isComputerOnline(
  scopeHost: HostScopeOption | undefined,
  recordReachable: boolean | null,
): boolean {
  if (scopeHost !== undefined) {
    return (
      scopeHost.health.state === "online" ||
      scopeHost.health.state === "reported-reachable" ||
      scopeHost.health.state === "restarting"
    );
  }
  return recordReachable === true;
}

function collectOrderedEnvHostIds(input: BuildHostsPageRowsInput): {
  readonly orderedEnvIds: readonly string[];
  readonly seenEnvIds: ReadonlySet<string>;
} {
  const seenEnvIds = new Set<string>();
  const orderedEnvIds: string[] = [];
  if (input.fallbackMembers.length > 0) {
    for (const member of input.fallbackMembers) {
      if (!seenEnvIds.has(member.hostId)) {
        seenEnvIds.add(member.hostId);
        orderedEnvIds.push(member.hostId);
      }
    }
    return { orderedEnvIds, seenEnvIds };
  }
  for (const record of input.envRecords) {
    if (record.hasLocalRow === true && !input.isTeamEnvironment) continue;
    if (!seenEnvIds.has(record.hostId)) {
      seenEnvIds.add(record.hostId);
      orderedEnvIds.push(record.hostId);
    }
  }
  return { orderedEnvIds, seenEnvIds };
}

function collectFallbackMemberLookup(
  members: BuildHostsPageRowsInput["fallbackMembers"],
): {
  readonly fallbackNameById: ReadonlyMap<string, string>;
  readonly fallbackThisMacIds: ReadonlySet<string>;
  readonly fallbackSandboxIds: ReadonlySet<string>;
} {
  const fallbackNameById = new Map<string, string>();
  const fallbackThisMacIds = new Set<string>();
  const fallbackSandboxIds = new Set<string>();
  for (const member of members) {
    fallbackNameById.set(member.hostId, member.name);
    if (member.isThisComputer) fallbackThisMacIds.add(member.hostId);
    if (member.kind === "sandbox") fallbackSandboxIds.add(member.hostId);
  }
  return { fallbackNameById, fallbackThisMacIds, fallbackSandboxIds };
}

function findHighestLatestVersion(
  records: readonly EnvironmentHostSummary[],
): string | null {
  let highestLatest: string | null = null;
  for (const record of records) {
    const candidate = normalizeSemver(record.latestAvailableVersion);
    if (candidate === null) continue;
    if (
      highestLatest === null ||
      (compareSemver(highestLatest, candidate) ?? 0) < 0
    ) {
      highestLatest = candidate;
    }
  }
  return highestLatest;
}

function resolveHostName(input: {
  readonly hostId: string;
  readonly explicitLocalName: string | null;
  readonly scopeHost: HostScopeOption | undefined;
  readonly sbSummary: SandboxSummary | null;
  readonly record: EnvironmentHostSummary | undefined;
  readonly fallbackNameById: ReadonlyMap<string, string>;
}): string {
  if (input.explicitLocalName !== null) return input.explicitLocalName;
  if (input.scopeHost !== undefined) return input.scopeHost.name;
  if (input.sbSummary !== null) return input.sbSummary.displayName;
  if (
    input.record?.hostLabel !== undefined &&
    input.record.hostLabel !== null
  ) {
    return input.record.hostLabel;
  }
  return input.fallbackNameById.get(input.hostId) ?? input.hostId;
}

function buildPageShortIds(ctx: {
  readonly orderedEnvIds: readonly string[];
  readonly stillLocalRows: BuildHostsPageRowsInput["stillLocalRows"];
  readonly scopeHosts: readonly HostScopeOption[];
  readonly scopeById: ReadonlyMap<string, HostScopeOption>;
  readonly sandboxByHostId: ReadonlyMap<string, SandboxSummary>;
  readonly recordById: ReadonlyMap<string, EnvironmentHostSummary>;
  readonly fallbackNameById: ReadonlyMap<string, string>;
}): ReadonlyMap<string, ShortHostIdEntry> {
  const nameEntries: Array<{ readonly hostId: string; readonly name: string }> =
    [];
  const added = new Set<string>();
  const pushName = (hostId: string, name: string): void => {
    if (added.has(hostId)) return;
    added.add(hostId);
    nameEntries.push({ hostId, name });
  };
  for (const hostId of ctx.orderedEnvIds) {
    const name = resolveHostName({
      hostId,
      explicitLocalName: null,
      scopeHost: ctx.scopeById.get(hostId),
      sbSummary: ctx.sandboxByHostId.get(hostId) ?? null,
      record: ctx.recordById.get(hostId),
      fallbackNameById: ctx.fallbackNameById,
    });
    pushName(hostId, name);
  }
  for (const localRow of ctx.stillLocalRows) {
    const scopeHost = ctx.scopeById.get(localRow.hostId);
    pushName(localRow.hostId, scopeHost?.name ?? localRow.name);
  }
  for (const scopeHost of ctx.scopeHosts) {
    pushName(scopeHost.hostId, scopeHost.name);
  }
  return buildShortHostIds(nameEntries);
}

/**
 * A destroy the server already answered, preferred over the hosts-table
 * mirror and the directory. A listed row in another state still speaks for
 * itself: a list read sent after the answer that lists the host outside the
 * destroy has already dropped the mark.
 */
function preferredAnsweredDestroy(
  scopeHost: HostScopeOption | undefined,
  sbSummary: SandboxSummary | null,
  record: EnvironmentHostSummary | undefined,
): HostSandboxState | null {
  const hostId =
    scopeHost?.hostId ?? sbSummary?.hostId ?? record?.hostId ?? null;
  if (hostId === null) return null;
  const answered = answeredDestroyState(hostId);
  if (answered === null) return null;
  if (sbSummary !== null && sbSummary.state !== answered) return null;
  return answered;
}

function resolveSandboxStateAndBucket(
  scopeHost: HostScopeOption | undefined,
  sbSummary: SandboxSummary | null,
  record: EnvironmentHostSummary | undefined,
): {
  readonly sandboxState: HostSandboxState;
  readonly sandboxBucket: HostSandboxBucket;
} {
  const answered = preferredAnsweredDestroy(scopeHost, sbSummary, record);
  if (answered !== null) {
    return {
      sandboxState: answered,
      sandboxBucket: classifySandboxBucket(answered),
    };
  }
  const recordState = isHostSandboxState(record?.sandboxState)
    ? record.sandboxState
    : null;
  const rawState = scopeHost?.sandbox?.state ?? sbSummary?.state ?? recordState;
  if (rawState !== null) {
    return {
      sandboxState: rawState,
      sandboxBucket: classifySandboxBucket(rawState),
    };
  }
  if (record?.reachable === true) {
    return { sandboxState: "awake", sandboxBucket: "awake" };
  }
  return { sandboxState: "stopped", sandboxBucket: "offline" };
}

function resolveSandboxDisplayStatus(
  sandboxBucket: HostSandboxBucket,
  sandboxState: HostSandboxState,
  isAutomationSandbox: boolean,
): {
  readonly dotTone: "online" | "idle" | "offline";
  readonly isOnline: boolean;
  readonly statusWord: string | null;
} {
  if (sandboxBucket === "awake") {
    let statusWord: string | null = null;
    if (sandboxState !== "awake") {
      statusWord = HOST_SANDBOX_STATE_WORDS[sandboxState];
    } else if (isAutomationSandbox) {
      statusWord = "Automation";
    }
    return { dotTone: "online", isOnline: true, statusWord };
  }
  if (sandboxBucket === "suspended") {
    return {
      dotTone: "idle",
      isOnline: false,
      statusWord: isAutomationSandbox ? "Automation" : null,
    };
  }
  let statusWord: string | null = null;
  if (isAutomationSandbox) {
    statusWord = "Automation";
  } else if (sandboxState === "failed") {
    statusWord = "Failed";
  }
  return { dotTone: "offline", isOnline: false, statusWord };
}

function resolveComputerDisplayStatus(
  scopeHost: HostScopeOption | undefined,
  record: EnvironmentHostSummary | undefined,
  localLabel: string | null,
): {
  readonly dotTone: HostListRowItem["dotTone"];
  readonly isOnline: boolean;
  readonly statusWord: string | null;
} {
  const isOnline = isComputerOnline(scopeHost, record?.reachable ?? null);
  if (scopeHost?.settingUp) {
    return { dotTone: "idle", isOnline, statusWord: "Setting up" };
  }
  if (scopeHost?.health.state === "update-required") {
    // Version is independent of liveness. Only a positive report can put
    // this remote computer in the batch update.
    const status = scopeHost.item?.status;
    return {
      dotTone: "idle",
      isOnline:
        !scopeHost.isLocalMachine &&
        status?.connectivity === "connectable" &&
        status.clientCloud !== "down",
      statusWord: scopeHost.health.label,
    };
  }
  let statusWord: string | null = null;
  if (localLabel !== null) {
    statusWord = localLabel;
  } else if (!isOnline) {
    statusWord = "Offline";
  }
  return {
    dotTone: isOnline ? "online" : "offline",
    isOnline,
    statusWord,
  };
}

function resolveHostDifferences(input: {
  readonly isStillLocal: boolean;
  readonly hostId: string;
  readonly summaryByHostId: BuildHostsPageRowsInput["summaryByHostId"];
  readonly record: EnvironmentHostSummary | undefined;
}): boolean {
  if (input.isStillLocal) return false;
  if (input.summaryByHostId !== null) {
    return (input.summaryByHostId.get(input.hostId) ?? []).length > 0;
  }
  return (input.record?.overrideCount ?? 0) > 0;
}

interface ShortHostIdEntry {
  readonly shortId: string;
  readonly isDuplicateName: boolean;
}

interface RowBuildContext {
  readonly input: BuildHostsPageRowsInput;
  readonly scopeById: ReadonlyMap<string, HostScopeOption>;
  readonly sandboxByHostId: ReadonlyMap<string, SandboxSummary>;
  readonly recordById: ReadonlyMap<string, EnvironmentHostSummary>;
  readonly fallbackNameById: ReadonlyMap<string, string>;
  readonly fallbackThisMacIds: ReadonlySet<string>;
  readonly fallbackSandboxIds: ReadonlySet<string>;
  readonly shortIds: ReadonlyMap<string, ShortHostIdEntry>;
}

function detectIsSandboxRow(
  ctx: RowBuildContext,
  hostId: string,
  isStillLocal: boolean,
  sbSummary: SandboxSummary | null,
): boolean {
  if (isStillLocal) return false;
  const record = ctx.recordById.get(hostId);
  const scopeHost = ctx.scopeById.get(hostId);
  return (
    record?.kind === "sandbox" ||
    ctx.fallbackSandboxIds.has(hostId) ||
    (scopeHost !== undefined && scopeHost.sandbox !== null) ||
    sbSummary !== null
  );
}

function resolveRowIdentity(input: {
  readonly ctx: RowBuildContext;
  readonly hostId: string;
  readonly explicitLocalName: string | null;
  readonly scopeHost: HostScopeOption | undefined;
  readonly sbSummary: SandboxSummary | null;
  readonly record: EnvironmentHostSummary | undefined;
}): {
  readonly name: string;
  readonly shortId: string;
  readonly isDuplicateName: boolean;
  readonly displayLabel: string;
  readonly localLabel: string | null;
} {
  const { ctx, hostId, explicitLocalName, scopeHost, sbSummary, record } =
    input;
  const name = resolveHostName({
    hostId,
    explicitLocalName,
    scopeHost,
    sbSummary,
    record,
    fallbackNameById: ctx.fallbackNameById,
  });
  const idInfo = ctx.shortIds.get(hostId) ?? {
    shortId: hostId.slice(0, 4),
    isDuplicateName: false,
  };
  const displayLabel = idInfo.isDuplicateName
    ? `${name} · ${idInfo.shortId}`
    : name;
  const isLocal =
    scopeHost?.isLocalMachine === true || ctx.fallbackThisMacIds.has(hostId);
  return {
    name,
    shortId: idInfo.shortId,
    isDuplicateName: idInfo.isDuplicateName,
    displayLabel,
    localLabel: isLocal
      ? thisComputerLabel(
          hostOsOfPlatform(scopeHost?.platform ?? record?.hostPlatform ?? null),
        )
      : null,
  };
}

function resolveRowVersions(
  scopeHost: HostScopeOption | undefined,
  record: EnvironmentHostSummary | undefined,
): {
  readonly currentVersion: string | null;
  readonly desiredVersion: string | null;
  readonly latestAvailableVersion: string | null;
  readonly updatesExternallyManaged: boolean;
} {
  const latestAvailableVersion = normalizeSemver(
    record?.latestAvailableVersion,
  );
  return {
    currentVersion:
      normalizeSemver(scopeHost?.version) ??
      normalizeSemver(record?.appVersion),
    desiredVersion: askedVersion(
      record?.desiredVersion ?? null,
      latestAvailableVersion,
    ),
    latestAvailableVersion,
    updatesExternallyManaged: record?.updatesExternallyManaged ?? false,
  };
}

/**
 * The version a stored desired version asks for. A request for the newest
 * (`latest`, stored as `latest:<press>`) asks for the latest release.
 */
function askedVersion(
  desiredVersion: string | null,
  latestAvailableVersion: string | null,
): string | null {
  if (
    desiredVersion !== null &&
    desiredVersion.split(":")[0] === HOST_DESIRED_VERSION_LATEST &&
    !desiredVersion.includes(".")
  ) {
    return latestAvailableVersion;
  }
  return normalizeSemver(desiredVersion);
}

function resolveRowPolicyRoute(
  ctx: RowBuildContext,
  hostId: string,
  isSandbox: boolean,
  scopeHost: HostScopeOption | undefined,
): HostPolicyWriteRoute {
  const isTeamSandbox =
    isSandbox &&
    (ctx.input.isTeamEnvironment || scopeHost?.sandbox?.teamOwned === true);
  // Only the listed row can authorize a write, even if scope has a summary.
  const listed = ctx.sandboxByHostId.get(hostId);
  const matches = listed === undefined ? [] : [listed];
  return resolveHostPolicyWriteRoute({
    hostId,
    isTeamSandbox,
    listedSandboxes: ctx.input.listedSandboxes === null ? null : matches,
  });
}

function resolveIsAutomationSandbox(
  isSandbox: boolean,
  sbSummary: SandboxSummary | null,
  sandboxState: HostSandboxState | null,
): boolean {
  return (
    isSandbox &&
    (sbSummary?.kind === "automation" || sandboxState === "released")
  );
}

function resolveRowDisplayStatus(input: {
  readonly sandboxResolved: {
    readonly sandboxState: HostSandboxState;
    readonly sandboxBucket: HostSandboxBucket;
  } | null;
  readonly isAutomationSandbox: boolean;
  readonly scopeHost: HostScopeOption | undefined;
  readonly record: EnvironmentHostSummary | undefined;
  readonly localLabel: string | null;
}): {
  readonly dotTone: "online" | "idle" | "offline";
  readonly isOnline: boolean;
  readonly statusWord: string | null;
} {
  if (input.sandboxResolved !== null) {
    return resolveSandboxDisplayStatus(
      input.sandboxResolved.sandboxBucket,
      input.sandboxResolved.sandboxState,
      input.isAutomationSandbox,
    );
  }
  return resolveComputerDisplayStatus(
    input.scopeHost,
    input.record,
    input.localLabel,
  );
}

function resolveSandboxSummaryForRow(
  ctx: RowBuildContext,
  hostId: string,
  scopeHost: HostScopeOption | undefined,
): SandboxSummary | null {
  return ctx.sandboxByHostId.get(hostId) ?? scopeHost?.sandbox?.summary ?? null;
}

function resolveRowPlatformLabel(
  scopeHost: HostScopeOption | undefined,
  record: EnvironmentHostSummary | undefined,
): string | null {
  return formatPlatform(scopeHost?.platform ?? record?.hostPlatform ?? null);
}

function buildSingleHostRow(
  ctx: RowBuildContext,
  hostId: string,
  isStillLocal: boolean,
  explicitLocalName: string | null,
): HostListRowItem | null {
  const scopeHost = ctx.scopeById.get(hostId);
  const record = isStillLocal ? undefined : ctx.recordById.get(hostId);
  const sbSummary = resolveSandboxSummaryForRow(ctx, hostId, scopeHost);
  const isSandbox = detectIsSandboxRow(ctx, hostId, isStillLocal, sbSummary);

  const sandboxResolved = isSandbox
    ? resolveSandboxStateAndBucket(scopeHost, sbSummary, record)
    : null;
  if (
    sandboxResolved !== null &&
    sandboxResolved.sandboxBucket === "excluded"
  ) {
    return null;
  }

  const sandboxState =
    sandboxResolved === null ? null : sandboxResolved.sandboxState;
  const sandboxBucket =
    sandboxResolved === null ? null : sandboxResolved.sandboxBucket;
  const isAutomationSandbox = resolveIsAutomationSandbox(
    isSandbox,
    sbSummary,
    sandboxState,
  );
  const identity = resolveRowIdentity({
    ctx,
    hostId,
    explicitLocalName,
    scopeHost,
    sbSummary,
    record,
  });
  const kind: "sandbox" | "computer" = isSandbox ? "sandbox" : "computer";
  const displayStatus = resolveRowDisplayStatus({
    sandboxResolved,
    isAutomationSandbox,
    scopeHost,
    record,
    localLabel: identity.localLabel,
  });
  const versions = resolveRowVersions(scopeHost, record);
  const policyRoute = resolveRowPolicyRoute(ctx, hostId, isSandbox, scopeHost);

  const { canUpdate, isQueuedForUpdate } = computeHostUpdateEligibility({
    kind,
    isOnline: displayStatus.isOnline,
    sandboxBucket,
    isAutomationSandbox,
    currentVersion: versions.currentVersion,
    desiredVersion: versions.desiredVersion,
    latestAvailableVersion: versions.latestAvailableVersion,
    updatesExternallyManaged: versions.updatesExternallyManaged,
    scopeUpdateAvailable: scopeHost?.updateState === "available",
    policyRoute,
  });

  const autoUpdate =
    (record?.updatePolicy ?? scopeHost?.item?.updatePolicy) === "auto";
  const versionFacts =
    record === undefined
      ? null
      : {
          currentVersion: versions.currentVersion,
          line: hostVersionLine({
            kind,
            isOnline: displayStatus.isOnline,
            sandboxBucket,
            currentVersion: versions.currentVersion,
            desiredVersion: versions.desiredVersion,
            latestAvailableVersion: versions.latestAvailableVersion,
            updatesExternallyManaged: versions.updatesExternallyManaged,
            autoUpdate,
          }),
          autoUpdate,
          updateAsked: isUpdateAsked(
            versions.currentVersion,
            versions.desiredVersion,
            versions.latestAvailableVersion,
          ),
        };

  const hasDifferences = resolveHostDifferences({
    isStillLocal,
    hostId,
    summaryByHostId: ctx.input.summaryByHostId,
    record,
  });

  return {
    hostId,
    ...identity,
    kind,
    isStillLocal,
    platformLabel: resolveRowPlatformLabel(scopeHost, record),
    dotTone: displayStatus.dotTone,
    isOnline: displayStatus.isOnline,
    statusWord: displayStatus.statusWord,
    sandboxState,
    sandboxBucket,
    isAutomationSandbox,
    sandboxSummary: sbSummary,
    ...versions,
    policyRoute,
    canUpdate,
    isQueuedForUpdate,
    versionFacts,
    hasDifferences,
  };
}

/**
 * The directory can still show a live relay while this client cannot reach
 * the computer. Keep it in view and show the failed read.
 */
function withFailedRead(
  row: HostListRowItem,
  statusUnavailable: boolean,
): HostListRowItem {
  return statusUnavailable && row.dotTone === "online"
    ? { ...row, dotTone: "idle", statusWord: "Can't reach", canUpdate: false }
    : row;
}

export function buildHostsPageRows(input: BuildHostsPageRowsInput): {
  readonly envHosts: readonly HostListRowItem[];
  readonly stillLocalHosts: readonly HostListRowItem[];
  readonly latestVersion: string | null;
} {
  const scopeById = new Map(input.scopeHosts.map((h) => [h.hostId, h]));
  const sandboxByHostId = new Map(
    (input.listedSandboxes ?? []).map((sb) => [sb.hostId, sb]),
  );
  const recordById = new Map(input.envRecords.map((r) => [r.hostId, r]));

  const { orderedEnvIds, seenEnvIds } = collectOrderedEnvHostIds(input);
  const { fallbackNameById, fallbackThisMacIds, fallbackSandboxIds } =
    collectFallbackMemberLookup(input.fallbackMembers);

  const shortIds = buildPageShortIds({
    orderedEnvIds,
    stillLocalRows: input.stillLocalRows,
    scopeHosts: input.scopeHosts,
    scopeById,
    sandboxByHostId,
    recordById,
    fallbackNameById,
  });
  const highestLatest = findHighestLatestVersion(input.envRecords);

  const ctx: RowBuildContext = {
    input,
    scopeById,
    sandboxByHostId,
    recordById,
    fallbackNameById,
    fallbackThisMacIds,
    fallbackSandboxIds,
    shortIds,
  };

  const unavailableMemberIds = new Set(
    input.fallbackMembers
      .filter((member) => member.statusUnavailable === true)
      .map((member) => member.hostId),
  );
  const envHosts: HostListRowItem[] = [];
  for (const hostId of orderedEnvIds) {
    const row = buildSingleHostRow(ctx, hostId, false, null);
    if (row !== null)
      envHosts.push(withFailedRead(row, unavailableMemberIds.has(hostId)));
  }
  envHosts.sort(
    (left, right) =>
      Number(right.localLabel !== null) - Number(left.localLabel !== null),
  );

  const stillLocalHosts: HostListRowItem[] = [];
  for (const localRow of input.stillLocalRows) {
    if (seenEnvIds.has(localRow.hostId)) continue;
    const scopeHost = scopeById.get(localRow.hostId);
    const row = buildSingleHostRow(
      ctx,
      localRow.hostId,
      true,
      scopeHost?.name ?? localRow.name,
    );
    if (row === null) continue;
    stillLocalHosts.push(
      withFailedRead(row, localRow.statusUnavailable === true),
    );
  }
  stillLocalHosts.sort(
    (left, right) =>
      Number(right.localLabel !== null) - Number(left.localLabel !== null),
  );

  return { envHosts, stillLocalHosts, latestVersion: highestLatest };
}

export type HostsVirtualItem =
  | {
      readonly kind: "heading";
      readonly key: string;
      readonly title: string;
      readonly countText: string;
      readonly showAllTotal: number | null;
    }
  | {
      readonly kind: "host";
      readonly key: string;
      readonly host: HostListRowItem;
      /** Overrides the right-hand status text, e.g. "Matches Personal" on a stuck Differs row. */
      readonly rightStatusOverride: string | null;
      /** Optional second line under the host name (e.g. differing provider name). */
      readonly sublabel: string | null;
    }
  | {
      readonly kind: "more-suspended";
      readonly key: string;
      readonly hiddenCount: number;
    }
  | {
      readonly kind: "more-offline-sandboxes";
      readonly key: string;
      readonly label: string;
    }
  | {
      readonly kind: "remove-offline-sandboxes";
      readonly key: string;
      readonly count: number;
    }
  | {
      readonly kind: "more-local-offline";
      readonly key: string;
      readonly hiddenCount: number;
    }
  | {
      /** Folds an opened group back to what it showed at first. */
      readonly kind: "fold-group";
      readonly key: string;
      readonly group: HostsListFold;
      readonly label: string;
    }
  | {
      readonly kind: "empty";
      readonly key: string;
      readonly message: string;
      readonly testId: string | undefined;
    };

export interface BuildHostsListPresentationInput {
  readonly envName: string;
  readonly envHosts: readonly HostListRowItem[];
  readonly stillLocalHosts: readonly HostListRowItem[];
  readonly query: string;
  readonly differs: boolean;
  readonly hostFilter: readonly string[] | null;
  readonly hostFilterLabel: string | null;
  readonly stickHostId: string | null;
  /**
   * Null until the override summary has loaded. An empty map has loaded and
   * found no differences; that is not the same as "not loaded yet".
   */
  readonly summaryByHostId: BuildHostsPageRowsInput["summaryByHostId"];
  readonly listSegment: HostsListSegment;
  readonly suspendedExpanded: boolean;
  readonly offlineShown: number;
  readonly localOfflineShown: boolean;
}

export interface HostsListPresentation {
  readonly searchVisible: boolean;
  readonly differsButtonVisible: boolean;
  readonly totalDiffersCount: number;
  readonly segmentToggleVisible: boolean;
  readonly computersCount: number;
  readonly sandboxesCount: number;
  readonly isFiltered: boolean;
  /** The ordered environment hosts eligible for `Save and next` when filtered (`isFiltered` is true). */
  readonly settableFilteredHostIds: readonly string[];
  /** The host rows currently matching a search or Differs filter, or `null` when unfiltered. */
  readonly filteredRows: readonly HostListRowItem[] | null;
  readonly virtualItems: readonly HostsVirtualItem[];
  readonly removableOfflineSandboxes: readonly RemovableOfflineSandbox[];
}

function appendPlainHostItems(
  items: HostsVirtualItem[],
  hosts: readonly HostListRowItem[],
): void {
  for (const host of hosts) {
    items.push({
      kind: "host",
      key: `host-${host.hostId}`,
      host,
      rightStatusOverride: null,
      sublabel: null,
    });
  }
}

function buildDiffersHeadingItem(input: {
  readonly envName: string;
  readonly hostFilter: readonly string[] | null;
  readonly hostFilterLabel: string | null;
  readonly hits: readonly HostListRowItem[];
  readonly totalDiffersCount: number;
}): HostsVirtualItem {
  if (input.hostFilter !== null) {
    const counted = input.hits.filter((host) => host.hasDifferences).length;
    return {
      kind: "heading",
      key: "heading-differs-scoped",
      title: input.hostFilterLabel ?? `Differs from ${input.envName}`,
      countText:
        counted > 0
          ? `${counted} of ${input.totalDiffersCount}`
          : "No differences",
      showAllTotal:
        counted < input.totalDiffersCount ? input.totalDiffersCount : null,
    };
  }
  return {
    kind: "heading",
    key: "heading-differs-all",
    title: `Differs from ${input.envName}`,
    countText:
      input.totalDiffersCount > 0
        ? String(input.totalDiffersCount)
        : "No differences",
    showAllTotal: null,
  };
}

function buildDiffersFilteredItems(
  input: BuildHostsListPresentationInput,
  normalizedQuery: string,
  totalDiffersCount: number,
): {
  readonly hits: readonly HostListRowItem[];
  readonly virtualItems: readonly HostsVirtualItem[];
} {
  const { envHosts, envName } = input;
  const hasQuery = normalizedQuery.length > 0;
  const filterSet =
    input.hostFilter === null ? null : new Set(input.hostFilter);
  // "Not loaded" is only a null summary. A loaded empty map means every
  // host in the narrowed list has been cleared, so it stays visible through
  // the stick (or, before the summary arrives, through the filter) and is
  // not counted.
  const summaryNotLoaded = input.summaryByHostId === null;
  const inDiffScope = (host: HostListRowItem): boolean => {
    if (filterSet === null) return host.hasDifferences;
    if (!filterSet.has(host.hostId)) return false;
    if (summaryNotLoaded) return true;
    return host.hasDifferences;
  };
  const hits = envHosts.filter(
    (host) =>
      (inDiffScope(host) || host.hostId === input.stickHostId) &&
      (!hasQuery || hostMatchesSearch(host, normalizedQuery)),
  );
  if (hits.length === 0 && hasQuery) {
    return {
      hits,
      virtualItems: [
        {
          kind: "empty",
          key: "empty-no-match",
          message: "No host matches",
          testId: "hosts-list-no-match",
        },
      ],
    };
  }

  const virtualItems: HostsVirtualItem[] = [
    buildDiffersHeadingItem({
      envName,
      hostFilter: input.hostFilter,
      hostFilterLabel: input.hostFilterLabel,
      hits,
      totalDiffersCount,
    }),
  ];
  for (const host of hits) {
    virtualItems.push({
      kind: "host",
      key: `host-${host.hostId}`,
      host,
      rightStatusOverride:
        summaryNotLoaded || host.hasDifferences ? null : `Matches ${envName}`,
      sublabel: null,
    });
  }
  if (hits.length === 0) {
    virtualItems.push({
      kind: "empty",
      key: "empty-no-diffs",
      message: "No hosts differ",
      testId: "hosts-list-no-differences",
    });
  }
  return { hits, virtualItems };
}

function buildSearchOnlyItems(
  input: BuildHostsListPresentationInput,
  normalizedQuery: string,
): {
  readonly hits: readonly HostListRowItem[];
  readonly inEnv: readonly HostListRowItem[];
  readonly virtualItems: readonly HostsVirtualItem[];
} {
  const { envHosts, stillLocalHosts, envName } = input;
  const hits = [...envHosts, ...stillLocalHosts].filter((host) =>
    hostMatchesSearch(host, normalizedQuery),
  );
  const inEnv = hits.filter((host) => !host.isStillLocal);
  const inLoc = hits.filter((host) => host.isStillLocal);
  if (hits.length === 0) {
    return {
      hits,
      inEnv,
      virtualItems: [
        {
          kind: "empty",
          key: "empty-no-match",
          message: "No host matches",
          testId: "hosts-list-no-match",
        },
      ],
    };
  }

  const virtualItems: HostsVirtualItem[] = [];
  if (stillLocalHosts.length > 0) {
    if (inEnv.length > 0) {
      virtualItems.push({
        kind: "heading",
        key: "heading-search-env",
        title: `In ${envName}`,
        countText: String(inEnv.length),
        showAllTotal: null,
      });
      appendPlainHostItems(virtualItems, inEnv);
    }
    if (inLoc.length > 0) {
      virtualItems.push({
        kind: "heading",
        key: "heading-search-local",
        title: "Still local",
        countText: String(inLoc.length),
        showAllTotal: null,
      });
      appendPlainHostItems(virtualItems, inLoc);
    }
  } else {
    virtualItems.push({
      kind: "heading",
      key: "heading-search-count",
      title: `${hits.length} of ${envHosts.length}`,
      countText: "",
      showAllTotal: null,
    });
    appendPlainHostItems(virtualItems, hits);
  }
  return { hits, inEnv, virtualItems };
}

function buildSandboxesSegmentItems(input: {
  readonly sandboxes: readonly HostListRowItem[];
  readonly offlineSandboxes: readonly HostListRowItem[];
  readonly removableCount: number;
  readonly suspendedExpanded: boolean;
  readonly offlineShown: number;
}): readonly HostsVirtualItem[] {
  const awake = input.sandboxes.filter((h) => h.sandboxBucket === "awake");
  const suspended = input.sandboxes.filter(
    (h) => h.sandboxBucket === "suspended",
  );
  const virtualItems: HostsVirtualItem[] = [
    {
      kind: "heading",
      key: "heading-sbx-awake",
      title: "Awake",
      countText: String(awake.length),
      showAllTotal: null,
    },
  ];
  appendPlainHostItems(virtualItems, awake);

  virtualItems.push({
    kind: "heading",
    key: "heading-sbx-suspended",
    title: "Suspended",
    countText: String(suspended.length),
    showAllTotal: null,
  });
  const shownSuspended = input.suspendedExpanded
    ? suspended
    : suspended.slice(0, SUSPENDED_SANDBOXES_INITIAL_LIMIT);
  appendPlainHostItems(virtualItems, shownSuspended);
  if (suspended.length > SUSPENDED_SANDBOXES_INITIAL_LIMIT) {
    // One key for both, so the row pressed keeps the focus.
    virtualItems.push(
      input.suspendedExpanded
        ? {
            kind: "fold-group",
            key: "more-suspended",
            group: "suspended",
            label: "Show less",
          }
        : {
            kind: "more-suspended",
            key: "more-suspended",
            hiddenCount: suspended.length - SUSPENDED_SANDBOXES_INITIAL_LIMIT,
          },
    );
  }

  if (input.offlineSandboxes.length > 0) {
    virtualItems.push({
      kind: "heading",
      key: "heading-sbx-offline",
      title: "Offline",
      countText: String(input.offlineSandboxes.length),
      showAllTotal: null,
    });
    appendPlainHostItems(
      virtualItems,
      input.offlineSandboxes.slice(0, input.offlineShown),
    );
    if (input.offlineSandboxes.length > input.offlineShown) {
      const remaining = input.offlineSandboxes.length - input.offlineShown;
      virtualItems.push({
        kind: "more-offline-sandboxes",
        key: "more-offline-sandboxes",
        label: input.offlineShown > 0 ? `${remaining} more` : "Show",
      });
    }
    if (input.offlineShown > 0) {
      virtualItems.push({
        kind: "fold-group",
        // With none left to show, it stands where Show will: one key, so the
        // row pressed keeps the focus.
        key:
          input.offlineSandboxes.length > input.offlineShown
            ? "fold-offline-sandboxes"
            : "more-offline-sandboxes",
        group: "offline-sandboxes",
        label: "Hide",
      });
    }
    if (input.removableCount > 0) {
      virtualItems.push({
        kind: "remove-offline-sandboxes",
        key: "remove-offline-sandboxes",
        count: input.removableCount,
      });
    }
  }
  return virtualItems;
}

function buildComputersSegmentItems(input: {
  readonly envName: string;
  readonly computers: readonly HostListRowItem[];
  readonly stillLocalHosts: readonly HostListRowItem[];
  readonly localOfflineShown: boolean;
}): readonly HostsVirtualItem[] {
  const virtualItems: HostsVirtualItem[] = [];
  if (input.stillLocalHosts.length > 0) {
    virtualItems.push({
      kind: "heading",
      key: "heading-in-env",
      title: `In ${input.envName}`,
      countText: String(input.computers.length),
      showAllTotal: null,
    });
  }
  if (input.computers.length === 0) {
    virtualItems.push({
      kind: "empty",
      key: "empty-no-computers",
      message: "No computers yet",
      testId: "hosts-list-no-computers",
    });
  } else {
    appendPlainHostItems(virtualItems, input.computers);
  }

  if (input.stillLocalHosts.length > 0) {
    virtualItems.push({
      kind: "heading",
      key: "heading-still-local",
      title: "Still local",
      countText: String(input.stillLocalHosts.length),
      showAllTotal: null,
    });
    const onlineLocal = input.stillLocalHosts.filter((h) => h.isOnline);
    const shownLocal = input.localOfflineShown
      ? input.stillLocalHosts
      : onlineLocal;
    appendPlainHostItems(virtualItems, shownLocal);
    const hiddenOfflineLocal =
      input.stillLocalHosts.length - onlineLocal.length;
    if (hiddenOfflineLocal > 0) {
      virtualItems.push(
        input.localOfflineShown
          ? {
              kind: "fold-group",
              key: "more-local-offline",
              group: "local-offline",
              label: `Hide ${hiddenOfflineLocal} offline`,
            }
          : {
              kind: "more-local-offline",
              key: "more-local-offline",
              hiddenCount: hiddenOfflineLocal,
            },
      );
    }
  }
  return virtualItems;
}

/**
 * Builds the flat virtualized item list and `Save and next` queue for the
 * Hosts list pane.
 */
export function buildHostsListPresentation(
  input: BuildHostsListPresentationInput,
): HostsListPresentation {
  const { envHosts, stillLocalHosts, envName } = input;
  const normalizedQuery = input.query.trim().toLowerCase();

  const searchVisible =
    normalizedQuery.length > 0 ||
    envHosts.length + stillLocalHosts.length >
      SEARCH_FIELD_VISIBLE_ROW_THRESHOLD;
  const totalDiffersCount = envHosts.filter((h) => h.hasDifferences).length;
  const differsButtonVisible = totalDiffersCount > 0 || input.differs;

  const computers = envHosts.filter((h) => h.kind === "computer");
  const sandboxes = envHosts.filter((h) => h.kind === "sandbox");
  const offlineSandboxes = sandboxes.filter(
    (h) => h.sandboxBucket === "offline",
  );
  const removableOfflineSandboxes = offlineSandboxes.flatMap((row) =>
    isRemovableOfflineSandboxRow(row) && row.sandboxSummary !== null
      ? [{ sandbox: row.sandboxSummary, shortId: row.shortId }]
      : [],
  );

  if (input.differs) {
    const { hits, virtualItems } = buildDiffersFilteredItems(
      input,
      normalizedQuery,
      totalDiffersCount,
    );
    return {
      searchVisible,
      differsButtonVisible,
      totalDiffersCount,
      segmentToggleVisible: false,
      computersCount: computers.length,
      sandboxesCount: sandboxes.length,
      isFiltered: true,
      settableFilteredHostIds: hits.map((h) => h.hostId),
      filteredRows: hits,
      virtualItems,
      removableOfflineSandboxes,
    };
  }

  if (normalizedQuery.length > 0) {
    const { hits, inEnv, virtualItems } = buildSearchOnlyItems(
      input,
      normalizedQuery,
    );
    return {
      searchVisible,
      differsButtonVisible,
      totalDiffersCount,
      segmentToggleVisible: false,
      computersCount: computers.length,
      sandboxesCount: sandboxes.length,
      isFiltered: true,
      settableFilteredHostIds: inEnv.map((h) => h.hostId),
      filteredRows: hits,
      virtualItems,
      removableOfflineSandboxes,
    };
  }

  const hasComputers = computers.length > 0 || stillLocalHosts.length > 0;
  const activeSegment: HostsListSegment =
    (input.listSegment === "sandboxes" || !hasComputers) && sandboxes.length > 0
      ? "sandboxes"
      : "computers";
  const virtualItems =
    activeSegment === "sandboxes"
      ? buildSandboxesSegmentItems({
          sandboxes,
          offlineSandboxes,
          removableCount: removableOfflineSandboxes.length,
          suspendedExpanded: input.suspendedExpanded,
          offlineShown: input.offlineShown,
        })
      : buildComputersSegmentItems({
          envName,
          computers,
          stillLocalHosts,
          localOfflineShown: input.localOfflineShown,
        });

  return {
    searchVisible,
    differsButtonVisible,
    totalDiffersCount,
    segmentToggleVisible: hasComputers && sandboxes.length > 0,
    computersCount: computers.length,
    sandboxesCount: sandboxes.length,
    isFiltered: false,
    settableFilteredHostIds: [],
    filteredRows: null,
    virtualItems,
    removableOfflineSandboxes,
  };
}

/**
 * Prototype `reach()` subtitle for environment pages and the Hosts page header:
 * `in Personal · Studio, Linux VM`, `in Personal · 283 hosts`,
 * `in traycerai · 5 hosts · View only`, or `on Pro`.
 */
export function formatHostsPageSubtitle(input: {
  readonly isLocalPick: boolean;
  readonly envName: string;
  readonly envHosts: readonly HostListRowItem[];
  readonly canEdit: boolean;
}): string {
  if (input.isLocalPick) {
    return `on ${input.envName}`;
  }
  const computers = input.envHosts.filter((h) => h.kind === "computer");
  const sandboxesCount = input.envHosts.length - computers.length;
  let what: string;
  if (input.envHosts.length === 0) {
    what = "no hosts yet";
  } else if (computers.length > 0 && computers.length <= 3) {
    const names = computers.map((h) => h.name).join(", ");
    const sbPart =
      sandboxesCount > 0
        ? ` and ${sandboxesCount} ${sandboxesCount === 1 ? "sandbox" : "sandboxes"}`
        : "";
    what = `${names}${sbPart}`;
  } else {
    what = formatHostsCountWord(input.envHosts.length);
  }
  return `in ${input.envName} · ${what}${input.canEdit ? "" : " · View only"}`;
}

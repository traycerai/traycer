import {
  OFFLINE_LABEL,
  type OfflineCause,
} from "@/lib/host/lease-unavailability";
import { hostOsOfPlatform } from "@traycer/protocol/host/environment/host-os";
import { thisComputerLabel } from "@/components/settings/host-scope/this-computer-label";
import type {
  EnvironmentDescriptorV11,
  EnvironmentEffectiveRole,
} from "@traycer/protocol/host/environment/contracts";
import type { LocalPickerRow } from "@/components/settings/environment/environment-picker-model";
import type { HostsRunningConfiguration } from "@/components/settings/environment/hosts-running-configuration-model";
import type { EnvironmentPickerStatusModel } from "@/components/settings/environment/use-environment-picker-model";
import {
  formatPlatform,
  type HostScopeOption,
} from "@/components/settings/host-scope/host-scope-model";
import type { HostScope } from "@/components/settings/host-scope/use-host-scope";
import {
  environmentPickValue,
  environmentSectionShown,
  type ConfigurationPick,
  type EnvironmentPick,
} from "@/lib/settings-environment-pages";
import {
  SETTINGS_SECTIONS,
  type SettingsSectionId,
} from "@/lib/settings-sections";
import type { EnvironmentsTransientSnapshot } from "@/stores/settings/environments-page-store";
import type { MoveSheetTarget } from "@/stores/settings/move-sheet-store";

export interface ThisMacEnvironmentInfo {
  readonly localLabel: string;
  readonly hostId: string;
  readonly hostName: string;
  readonly pick: ResolvedEnvironmentPick;
  readonly envLabel: string;
}

export type ResolvedEnvironmentPick = Exclude<
  EnvironmentPick,
  { readonly kind: "unresolved" }
>;

const RESOLVED_PERSONAL_PICK = { kind: "personal" } as const;

function resolveThisMacTeam(
  host: HostScopeOption,
  reportedName: string | null,
  environments: readonly EnvironmentDescriptorV11[],
): ThisMacEnvironmentInfo | null {
  const teams = environments.filter(
    (entry) => entry.ownerKind === "organization",
  );
  const owner = host.item?.owner;
  const teamOwner = owner?.kind === "team" ? owner : null;
  // Status alone names the team. A shared label cannot identify it.
  const byName = (name: string | null) => {
    const matches = teams.filter((team) => team.label === name);
    return matches.length === 1 ? matches[0] : null;
  };
  const match =
    teams.find((team) => team.ownerId === teamOwner?.id) ??
    byName(reportedName) ??
    byName(teamOwner?.name ?? null);
  if (match === null) return null;
  return {
    hostId: host.hostId,
    hostName: host.name,
    localLabel: thisComputerLabel(hostOsOfPlatform(host.platform)),
    pick: { kind: "team", environmentId: match.environmentId },
    envLabel: match.label,
  };
}

/**
 * Resolves which environment this local machine belongs to (`Personal`, a
 * `Team`, or its own `Local` row), or `null` until placement is known.
 */
export function resolveThisMacEnvironment(input: {
  readonly scope: HostScope;
  readonly status: EnvironmentPickerStatusModel;
  readonly personal: Pick<
    HostsRunningConfiguration,
    "state" | "hosts" | "thisComputerUnread"
  >;
  readonly environments: readonly EnvironmentDescriptorV11[];
}): ThisMacEnvironmentInfo | null {
  const hereHost = input.scope.hosts.find((host) => host.isLocalMachine);
  if (hereHost === undefined) return null;
  const localRow = input.status.picker.localRows.find(
    (row) => row.hostId === hereHost.hostId,
  );
  if (localRow !== undefined) {
    return {
      hostId: hereHost.hostId,
      hostName: hereHost.name,
      localLabel: thisComputerLabel(hostOsOfPlatform(hereHost.platform)),
      pick: {
        kind: "local",
        hostId: hereHost.hostId,
        hostName: localRow.name,
      },
      envLabel: localRow.name,
    };
  }
  const principal = input.status.statuses.get(hereHost.hostId)?.principal;
  const teamName = principal?.kind === "team" ? principal.teamName : null;
  if (teamName !== null || hereHost.item?.owner?.kind === "team") {
    return resolveThisMacTeam(hereHost, teamName, input.environments);
  }
  if (input.personal.thisComputerUnread) return null;
  if (
    principal?.kind !== "personal" &&
    (input.personal.state !== "ready" ||
      !input.personal.hosts.some((host) => host.hostId === hereHost.hostId))
  ) {
    return null;
  }
  return {
    hostId: hereHost.hostId,
    hostName: hereHost.name,
    localLabel: thisComputerLabel(hostOsOfPlatform(hereHost.platform)),
    pick: RESOLVED_PERSONAL_PICK,
    envLabel: "Personal",
  };
}

/** A zero in the directory can also mean the host count could not be read. */
export function teamHostCount(
  visibleCount: number | undefined,
  descriptorCount: number | null,
  authoritative: boolean,
): number | null {
  return (
    visibleCount ??
    (descriptorCount === 0 && !authoritative ? null : descriptorCount)
  );
}

export function formatHostsCountWord(count: number): string {
  if (count === 0) return "no hosts yet";
  return count === 1 ? "1 host" : `${count} hosts`;
}

export interface LocalRowActionVerb {
  readonly label: string;
  readonly testId: string;
  readonly onSelect: () => void;
}

export function localRowVerb(
  row: LocalPickerRow,
  openMoveSheet: (target: MoveSheetTarget) => void,
  finishMoving: (hostId: string) => void,
): LocalRowActionVerb | null {
  if (row.verb === "move_to_personal") {
    return {
      label: "Move to Personal…",
      testId: `environments-move-${row.hostId}`,
      onSelect: () => openMoveSheet({ hostId: row.hostId, hostName: row.name }),
    };
  }
  if (row.verb === "finish_moving") {
    return {
      label: "Finish moving",
      testId: `environments-finish-${row.hostId}`,
      onSelect: () => finishMoving(row.hostId),
    };
  }
  return null;
}

export interface EnvironmentHostPreviewItem {
  readonly hostId: string;
  readonly name: string;
  readonly shortId: string;
  readonly isDuplicateName: boolean;
  readonly kind: "computer" | "sandbox";
  readonly platformLabel: string | null;
  readonly localLabel: string | null;
  readonly status: "online" | "offline" | "unreachable" | "awake" | "suspended";
  readonly statusLabel: string;
  readonly canUpdate: boolean;
  readonly environmentPick: EnvironmentPick;
  readonly environmentLabel: string;
}

export interface LocalEnvironmentRowItem {
  readonly offlineCause?: OfflineCause;
  readonly hostId: string;
  readonly name: string;
  readonly shortId: string;
  readonly isDuplicateName: boolean;
  readonly platformLabel: string | null;
  readonly localLabel: string | null;
  readonly isOnline: boolean;
  readonly canUpdate: boolean;
  readonly pickerRow: LocalPickerRow;
  readonly subtitle: string;
}

export interface TeamEnvironmentRowItem {
  readonly environmentId: string;
  readonly label: string;
  readonly effectiveRole: EnvironmentEffectiveRole;
  readonly hostCount: number | null;
  readonly memberCount?: number | null;
}

export const TEAMS_COLLAPSED_THRESHOLD = 5;
export const TEAMS_COLLAPSED_COUNT = 4;
export const LOCAL_COLLAPSED_THRESHOLD = 4;
export const SEARCH_HOSTS_CAP = 6;
export const DETAIL_HOSTS_PREVIEW_CAP = 6;

function cleanAlphanumericHostId(hostId: string): string {
  const stripped = hostId.replace(/^(?:host|sbx|sandbox)[-_]/i, "");
  const source = stripped.length > 0 ? stripped : hostId;
  const alphanumeric = source.replace(/[^a-zA-Z0-9]/g, "").toLowerCase();
  return alphanumeric.length > 0 ? alphanumeric : hostId.slice(0, 4);
}

/** Prefer four leading characters, then four trailing ones for shared prefixes. */
export function buildShortHostIds(
  hosts: ReadonlyArray<{ readonly hostId: string; readonly name: string }>,
): ReadonlyMap<
  string,
  { readonly shortId: string; readonly isDuplicateName: boolean }
> {
  const result = new Map<
    string,
    { readonly shortId: string; readonly isDuplicateName: boolean }
  >();
  const byName = Map.groupBy(hosts, (host) => host.name.trim().toLowerCase());
  for (const group of byName.values()) {
    if (group.length === 1) {
      const { hostId } = group[0];
      result.set(hostId, {
        shortId: cleanAlphanumericHostId(hostId).slice(0, 4),
        isDuplicateName: false,
      });
      continue;
    }
    const ids = new Map(
      group.map(({ hostId }) => [hostId, cleanAlphanumericHostId(hostId)]),
    );
    const labels = new Map<string, string>();
    for (const [prefix, peers] of Map.groupBy(ids, ([, id]) =>
      id.slice(0, 4),
    )) {
      for (const [hostId, id] of peers) {
        labels.set(hostId, peers.length > 1 ? id.slice(-4) : prefix);
      }
    }

    // A suffix can also collide with another host's prefix. Recheck the
    // whole name group, using the original ID when normalization loses detail.
    let width = 4;
    while (new Set(labels.values()).size < labels.size) {
      width++;
      for (const peers of Map.groupBy(labels, ([, label]) => label).values()) {
        if (peers.length < 2) continue;
        for (const [hostId, label] of peers) {
          const clean = ids.get(hostId) ?? "";
          const longer = clean.startsWith(label)
            ? clean.slice(0, width)
            : clean.slice(-width);
          labels.set(hostId, longer.length < width ? hostId : longer);
        }
      }
    }
    for (const [hostId, shortId] of labels) {
      result.set(hostId, { shortId, isDuplicateName: ids.size > 1 });
    }
  }
  return result;
}

export function formatLocalRowSubtitle(input: {
  readonly offlineCause?: OfflineCause;
  readonly platform: string | null;
  readonly isOnline: boolean;
  readonly pickerRow: LocalPickerRow;
}): string {
  if (input.pickerRow.needsUpdate || input.pickerRow.kind === "setup") {
    return input.pickerRow.subtitle;
  }
  const os = formatPlatform(input.platform);
  const status = input.isOnline
    ? "Online"
    : OFFLINE_LABEL[input.offlineCause ?? "offline"];
  return os === null ? status : `${os} · ${status}`;
}

export function formatTeamRoleLabel(role: EnvironmentEffectiveRole): string {
  switch (role) {
    case "owner":
    case "admin":
      return "Admin";
    case "editor":
      return "Editor";
    case "viewer":
      return "Viewer";
  }
}

function formatCloudEnvironmentCounts(
  hosts: ReadonlyArray<EnvironmentHostPreviewItem> | undefined,
  fallbackCount: number | null,
): string | null {
  if (hosts === undefined || hosts.length === 0) {
    if (fallbackCount !== null && fallbackCount > 0) {
      return formatHostsCountWord(fallbackCount);
    }
    return hosts === undefined ? null : "no hosts yet";
  }
  const totalWord = hosts.length === 1 ? "1 host" : `${hosts.length} hosts`;
  const computers = hosts.filter((host) => host.kind === "computer").length;
  const sandboxes = hosts.length - computers;
  const updates = hosts.filter((host) => host.canUpdate).length;
  const parts: string[] = [totalWord];
  if (sandboxes > 0) {
    const compWord = computers === 1 ? "1 computer" : `${computers} computers`;
    const sbxWord = sandboxes === 1 ? "1 sandbox" : `${sandboxes} sandboxes`;
    parts.push(`${compWord}, ${sbxWord}`);
  }
  if (updates > 0) {
    parts.push(`${updates} can update`);
  }
  return parts.join(" · ");
}

export interface LocalDetailViewModel {
  readonly displayName: string;
  readonly shortId: string | null;
  readonly metaLine: string;
  readonly moveButtonDisabled: boolean;
  readonly moveButtonLabel: string;
  readonly openSettingsDisabled: boolean;
}

/** The prototype budgets title, duplicate ID, gap and named action together. */
export function localOpenSettingsLabel(view: LocalDetailViewModel): string {
  const named = `Open ${view.displayName}'s settings`;
  const titleWidth =
    view.displayName.length * 10.5 + (view.shortId === null ? 0 : 52);
  return titleWidth + 22 + named.length * 6.3 <= 408 ? named : "Open settings";
}

export function buildLocalDetailViewModel(
  env: Extract<ResolvedEnvironmentPick, { readonly kind: "local" }>,
  local: LocalEnvironmentRowItem | undefined,
  settingsCounts: string,
): LocalDetailViewModel {
  if (local === undefined) {
    return {
      displayName: env.hostName,
      shortId: null,
      metaLine: "Local · Offline",
      moveButtonDisabled: true,
      moveButtonLabel: "Move when online",
      openSettingsDisabled: false,
    };
  }
  const statusPart = local.isOnline
    ? "Online"
    : OFFLINE_LABEL[local.offlineCause ?? "offline"];
  const detailStatePart =
    local.pickerRow.needsUpdate || local.pickerRow.kind === "setup"
      ? local.pickerRow.subtitle
      : statusPart;
  const parts = ["Local"];
  if (local.platformLabel !== null) parts.push(local.platformLabel);
  if (detailStatePart.length > 0) parts.push(detailStatePart);
  if (settingsCounts.length > 0) parts.push(settingsCounts);
  if (local.canUpdate) parts.push("Update available");
  const needsUpdate = local.pickerRow.needsUpdate;
  return {
    displayName: local.name,
    shortId: local.isDuplicateName ? local.shortId : null,
    metaLine: parts.join(" · "),
    moveButtonDisabled:
      !local.isOnline || needsUpdate || local.pickerRow.kind === "setup",
    moveButtonLabel: local.isOnline ? "Move to Personal…" : "Move when online",
    openSettingsDisabled: needsUpdate,
  };
}

export function formatMembersWord(count: number | null): string | null {
  if (count === null) return null;
  return count === 1 ? "1 member" : `${count} members`;
}

export function buildCloudDetailMetaLine(input: {
  readonly env: Extract<
    ResolvedEnvironmentPick,
    { readonly kind: "personal" | "team" }
  >;
  readonly team: TeamEnvironmentRowItem | undefined;
  readonly hosts: ReadonlyArray<EnvironmentHostPreviewItem> | undefined;
  readonly memberCount: number | null;
}): { readonly envName: string; readonly metaLine: string } {
  const { env, team, hosts, memberCount } = input;
  const envName =
    env.kind === "personal" ? "Personal" : (team?.label ?? "Team");
  const counts = formatCloudEnvironmentCounts(hosts, team?.hostCount ?? null);
  if (env.kind === "personal") {
    return {
      envName,
      metaLine: counts === null ? "Individual" : `Individual · ${counts}`,
    };
  }
  const rolePart =
    team === undefined ? null : formatTeamRoleLabel(team.effectiveRole);
  const metaLine = ["Team", formatMembersWord(memberCount), rolePart, counts]
    .filter((part): part is string => part !== null && part.length > 0)
    .join(" · ");
  return { envName, metaLine };
}

export function sortPreviewHosts(
  hosts: ReadonlyArray<EnvironmentHostPreviewItem>,
  selectedHostId: string | null,
): ReadonlyArray<EnvironmentHostPreviewItem> {
  const rank = (host: EnvironmentHostPreviewItem): number => {
    if (selectedHostId !== null && host.hostId === selectedHostId) return -1;
    if (host.localLabel !== null) return 0;
    if (host.kind === "computer" && host.status === "online") return 1;
    if (host.kind === "computer") return 2;
    if (host.status === "awake" || host.status === "online") return 3;
    return 4;
  };
  return [...hosts].sort((left, right) => rank(left) - rank(right));
}

export function hostMatchesSearch(
  host: {
    readonly name: string;
    readonly shortId: string;
    readonly localLabel: string | null;
  },
  normalizedQuery: string,
): boolean {
  if (normalizedQuery.length === 0) return true;
  return (
    host.name.toLowerCase().includes(normalizedQuery) ||
    host.shortId.toLowerCase().includes(normalizedQuery) ||
    host.localLabel?.toLowerCase().includes(normalizedQuery) === true
  );
}

export function environmentLocalLabel(
  local: ThisMacEnvironmentInfo | null,
  pick: EnvironmentPick,
): string | null {
  return local !== null &&
    environmentPickValue(local.pick) === environmentPickValue(pick)
    ? local.localLabel
    : null;
}

export function environmentMatchesSearch(input: {
  readonly thisMac: ThisMacEnvironmentInfo | null;
  readonly pick: EnvironmentPick;
  readonly teamLabelById: ReadonlyMap<string, string>;
  readonly localById: ReadonlyMap<string, LocalEnvironmentRowItem>;
  readonly normalizedQuery: string;
}): boolean {
  const { pick, teamLabelById, localById, normalizedQuery } = input;
  if (normalizedQuery.length === 0) return true;
  if (
    environmentLocalLabel(input.thisMac, pick)
      ?.toLowerCase()
      .includes(normalizedQuery)
  )
    return true;
  if (pick.kind === "personal") {
    return "personal".includes(normalizedQuery);
  }
  if (pick.kind === "team") {
    const label = teamLabelById.get(pick.environmentId) ?? "";
    return label.toLowerCase().includes(normalizedQuery);
  }
  if (pick.kind === "local") {
    const local = localById.get(pick.hostId);
    return local !== undefined && hostMatchesSearch(local, normalizedQuery);
  }
  return false;
}

export type EnvironmentsDetailResolution =
  | {
      readonly kind: "detail";
      readonly env: ResolvedEnvironmentPick;
      readonly selectedHost: EnvironmentHostPreviewItem | null;
    }
  | { readonly kind: "select-result" }
  | { readonly kind: "empty" };

function clearedSearchResolution(
  anySearchMatch: boolean,
): EnvironmentsDetailResolution {
  return anySearchMatch ? { kind: "select-result" } : { kind: "empty" };
}

function isVanishedPreviewCandidate(
  candidate: ResolvedEnvironmentPick,
  activePick: EnvironmentPick,
  teamLabelById: ReadonlyMap<string, string>,
  localById: ReadonlyMap<string, LocalEnvironmentRowItem>,
): boolean {
  if (environmentPickValue(activePick) === environmentPickValue(candidate)) {
    return false;
  }
  if (candidate.kind === "team") {
    return !teamLabelById.has(candidate.environmentId);
  }
  if (candidate.kind === "local") {
    return !localById.has(candidate.hostId);
  }
  return false;
}

/**
 * Resolves the right preview pane, enforcing the search staleness guard:
 * whenever `normalizedQuery` is non-empty and no explicit pick still matches
 * the current query, the right pane clears to `"select-result"` (when matches
 * exist) or `"empty"` (when zero results match) so a stale `Open …` action
 * button can never remain actionable.
 */
export function resolveEnvironmentsDetail(input: {
  readonly thisMac: ThisMacEnvironmentInfo | null;
  readonly activePick: EnvironmentPick;
  readonly selectedEnv: EnvironmentPick | null;
  readonly selectedHostId: string | null;
  readonly searchOrigin: EnvironmentsTransientSnapshot["searchOrigin"];
  readonly normalizedQuery: string;
  readonly anySearchMatch: boolean;
  readonly teamLabelById: ReadonlyMap<string, string>;
  readonly localById: ReadonlyMap<string, LocalEnvironmentRowItem>;
  readonly hostsForEnv: (
    env: ConfigurationPick,
  ) => ReadonlyArray<EnvironmentHostPreviewItem>;
}): EnvironmentsDetailResolution {
  const candidateRaw = input.selectedEnv ?? input.activePick;
  const candidate: ResolvedEnvironmentPick =
    candidateRaw.kind === "unresolved" ? RESOLVED_PERSONAL_PICK : candidateRaw;
  if (
    isVanishedPreviewCandidate(
      candidate,
      input.activePick,
      input.teamLabelById,
      input.localById,
    )
  ) {
    if (input.normalizedQuery.length > 0) {
      return clearedSearchResolution(input.anySearchMatch);
    }
    const fallback: ResolvedEnvironmentPick =
      input.activePick.kind === "unresolved"
        ? RESOLVED_PERSONAL_PICK
        : input.activePick;
    return { kind: "detail", env: fallback, selectedHost: null };
  }

  const pickedHost =
    input.selectedHostId !== null && candidate.kind !== "local"
      ? (input
          .hostsForEnv(candidate)
          .find((host) => host.hostId === input.selectedHostId) ?? null)
      : null;
  if (input.normalizedQuery.length > 0) {
    const matches =
      input.searchOrigin === "host"
        ? pickedHost !== null &&
          hostMatchesSearch(pickedHost, input.normalizedQuery)
        : input.searchOrigin === "environment" &&
          environmentMatchesSearch({
            pick: candidate,
            thisMac: input.thisMac,
            teamLabelById: input.teamLabelById,
            localById: input.localById,
            normalizedQuery: input.normalizedQuery,
          });
    if (!matches || (input.selectedHostId !== null && pickedHost === null)) {
      return clearedSearchResolution(input.anySearchMatch);
    }
  }
  return { kind: "detail", env: candidate, selectedHost: pickedHost };
}

/**
 * Determines which Settings section to land on after clicking
 * `Open <name>'s settings` on `EnvironmentsPage`.
 */
export function resolveTargetSectionForEnvironmentSwitch(
  targetEnv: ResolvedEnvironmentPick,
  returnSection: SettingsSectionId | null,
): SettingsSectionId {
  if (returnSection === null || returnSection === "environments") {
    return targetEnv.kind === "local" ? "host" : "providers";
  }
  const entry = SETTINGS_SECTIONS.find(
    (section) => section.id === returnSection,
  );
  if (targetEnv.kind === "local") {
    if (
      entry?.group === "personal" &&
      environmentSectionShown(targetEnv, returnSection)
    ) {
      return returnSection;
    }
    return "host";
  }
  if (
    entry?.group === "personal" &&
    environmentSectionShown(targetEnv, returnSection)
  ) {
    return returnSection;
  }
  return "providers";
}

export function formatHostDisplayName(host: {
  readonly name: string;
  readonly shortId: string;
  readonly isDuplicateName: boolean;
}): string {
  return host.isDuplicateName ? `${host.name} · ${host.shortId}` : host.name;
}

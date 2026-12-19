import type { EnvironmentEffectiveRole } from "@traycer/protocol/host/environment/contracts";
import type { LocalPickerRow } from "@/components/settings/environment/environment-picker-model";
import type { EnvironmentPickerStatusModel } from "@/components/settings/environment/use-environment-picker-model";
import { formatPlatform } from "@/components/settings/host-scope/host-scope-model";
import type { HostScope } from "@/components/settings/host-scope/use-host-scope";
import {
  environmentPickValue,
  environmentSectionShown,
  PERSONAL_PICK,
  type EnvironmentPick,
} from "@/lib/settings-environment-pages";
import {
  SETTINGS_SECTIONS,
  type SettingsSectionId,
} from "@/lib/settings-sections";
import type { MoveSheetTarget } from "@/stores/settings/move-sheet-store";

export interface ThisMacEnvironmentInfo {
  readonly hostId: string;
  readonly hostName: string;
  readonly pick: EnvironmentPick;
  readonly envLabel: string;
}

export type ResolvedEnvironmentPick = Exclude<
  EnvironmentPick,
  { readonly kind: "unresolved" }
>;

const RESOLVED_PERSONAL_PICK = { kind: "personal" } as const;

function findTeamIdByNameOrId(
  teamLabelById: ReadonlyMap<string, string>,
  teamName: string,
  ownerId: string | null,
): { readonly environmentId: string; readonly label: string } | null {
  for (const [environmentId, label] of teamLabelById) {
    if (label === teamName || (ownerId !== null && environmentId === ownerId)) {
      return { environmentId, label };
    }
  }
  return null;
}

/**
 * Resolves which environment this local machine belongs to (`Personal`, a
 * `Team`, or its own `Local` row), or `null` on shells with no local machine.
 */
export function resolveThisMacEnvironment(input: {
  readonly scope: HostScope;
  readonly status: EnvironmentPickerStatusModel;
  readonly teamLabelById: ReadonlyMap<string, string>;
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
      pick: {
        kind: "local",
        hostId: hereHost.hostId,
        hostName: localRow.name,
      },
      envLabel: localRow.name,
    };
  }
  const hostStatus = input.status.statuses.get(hereHost.hostId) ?? null;
  if (hostStatus?.principal?.kind === "team") {
    const match = findTeamIdByNameOrId(
      input.teamLabelById,
      hostStatus.principal.teamName,
      null,
    );
    if (match !== null) {
      return {
        hostId: hereHost.hostId,
        hostName: hereHost.name,
        pick: { kind: "team", environmentId: match.environmentId },
        envLabel: match.label,
      };
    }
  }
  const owner = hereHost.item?.owner;
  if (owner?.kind === "team") {
    const match = findTeamIdByNameOrId(
      input.teamLabelById,
      owner.name,
      owner.id,
    );
    if (match !== null) {
      return {
        hostId: hereHost.hostId,
        hostName: hereHost.name,
        pick: { kind: "team", environmentId: match.environmentId },
        envLabel: match.label,
      };
    }
  }
  return {
    hostId: hereHost.hostId,
    hostName: hereHost.name,
    pick: PERSONAL_PICK,
    envLabel: "Personal",
  };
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
  readonly isThisMac: boolean;
  readonly status: "online" | "offline" | "awake" | "suspended";
  readonly statusLabel: string;
  readonly canUpdate: boolean;
  readonly environmentPick: EnvironmentPick;
  readonly environmentLabel: string;
}

export interface LocalEnvironmentRowItem {
  readonly hostId: string;
  readonly name: string;
  readonly shortId: string;
  readonly isDuplicateName: boolean;
  readonly platformLabel: string | null;
  readonly isThisMac: boolean;
  readonly isOnline: boolean;
  readonly canUpdate: boolean;
  readonly pickerRow: LocalPickerRow;
  readonly subtitle: string;
}

export interface TeamEnvironmentRowItem {
  readonly environmentId: string;
  readonly label: string;
  readonly effectiveRole: EnvironmentEffectiveRole;
  readonly hostCount: number;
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

function countNormalizedHostNames(
  hosts: ReadonlyArray<{ readonly hostId: string; readonly name: string }>,
): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const host of hosts) {
    const key = host.name.trim().toLowerCase();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

function countDuplicateLeadingPrefixes(
  hosts: ReadonlyArray<{ readonly hostId: string; readonly name: string }>,
  countByName: ReadonlyMap<string, number>,
  cleanedById: ReadonlyMap<string, string>,
): ReadonlyMap<string, number> {
  const leadingCounts = new Map<string, number>();
  for (const host of hosts) {
    const nameKey = host.name.trim().toLowerCase();
    if ((countByName.get(nameKey) ?? 0) <= 1) continue;
    const clean = cleanedById.get(host.hostId) ?? "";
    const compound = `${nameKey}::${clean.slice(0, 4)}`;
    leadingCounts.set(compound, (leadingCounts.get(compound) ?? 0) + 1);
  }
  return leadingCounts;
}

/**
 * Computes concise 4-character alphanumeric short IDs for hosts, falling back
 * to the trailing 4 characters whenever two hosts with the same name share a
 * leading prefix (for example `runner-dup-1` and `runner-dup-2`).
 */
export function buildShortHostIds(
  hosts: ReadonlyArray<{ readonly hostId: string; readonly name: string }>,
): ReadonlyMap<
  string,
  { readonly shortId: string; readonly isDuplicateName: boolean }
> {
  const countByName = countNormalizedHostNames(hosts);
  const cleanedById = new Map<string, string>();
  for (const host of hosts) {
    cleanedById.set(host.hostId, cleanAlphanumericHostId(host.hostId));
  }
  const leadingCounts = countDuplicateLeadingPrefixes(
    hosts,
    countByName,
    cleanedById,
  );
  const result = new Map<
    string,
    { readonly shortId: string; readonly isDuplicateName: boolean }
  >();
  for (const host of hosts) {
    const nameKey = host.name.trim().toLowerCase();
    const isDuplicateName = (countByName.get(nameKey) ?? 0) > 1;
    const clean = cleanedById.get(host.hostId) ?? host.hostId.slice(0, 4);
    const lead = clean.slice(0, 4);
    const useTail =
      isDuplicateName &&
      clean.length > 4 &&
      (leadingCounts.get(`${nameKey}::${lead}`) ?? 0) > 1;
    result.set(host.hostId, {
      shortId: useTail ? clean.slice(-4) : lead,
      isDuplicateName,
    });
  }
  return result;
}

export function formatLocalRowSubtitle(input: {
  readonly platform: string | null;
  readonly isOnline: boolean;
  readonly pickerRow: LocalPickerRow;
}): string {
  if (input.pickerRow.needsUpdate || input.pickerRow.kind === "setup") {
    return input.pickerRow.subtitle;
  }
  const os = formatPlatform(input.platform);
  const status = input.isOnline ? "Online" : "Offline";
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

export function formatCloudEnvironmentCounts(
  hosts: ReadonlyArray<EnvironmentHostPreviewItem>,
  fallbackCount: number | null,
): string {
  if (hosts.length === 0) {
    if (fallbackCount !== null && fallbackCount > 0) {
      return fallbackCount === 1 ? "1 host" : `${fallbackCount} hosts`;
    }
    return "no hosts yet";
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
  const statusPart = local.isOnline ? "Online" : "Offline";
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
    moveButtonDisabled: !local.isOnline || needsUpdate,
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
  readonly hosts: ReadonlyArray<EnvironmentHostPreviewItem>;
  readonly memberCount: number | null;
}): { readonly envName: string; readonly metaLine: string } {
  const { env, team, hosts, memberCount } = input;
  const envName =
    env.kind === "personal" ? "Personal" : (team?.label ?? "Team");
  const counts = formatCloudEnvironmentCounts(
    hosts,
    team === undefined ? null : team.hostCount,
  );
  if (env.kind === "personal") {
    return { envName, metaLine: `Cloud · ${counts}` };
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
    if (host.isThisMac) return 0;
    if (host.kind === "computer" && host.status === "online") return 1;
    if (host.kind === "computer") return 2;
    if (host.status === "awake" || host.status === "online") return 3;
    return 4;
  };
  return [...hosts].sort((left, right) => rank(left) - rank(right));
}

export function hostMatchesSearch(
  host: { readonly name: string; readonly shortId: string },
  normalizedQuery: string,
): boolean {
  if (normalizedQuery.length === 0) return true;
  return (
    host.name.toLowerCase().includes(normalizedQuery) ||
    host.shortId.toLowerCase().includes(normalizedQuery)
  );
}

export function environmentMatchesSearch(input: {
  readonly pick: EnvironmentPick;
  readonly teamLabelById: ReadonlyMap<string, string>;
  readonly localById: ReadonlyMap<string, LocalEnvironmentRowItem>;
  readonly normalizedQuery: string;
}): boolean {
  const { pick, teamLabelById, localById, normalizedQuery } = input;
  if (normalizedQuery.length === 0) return true;
  if (pick.kind === "personal") {
    return "personal".includes(normalizedQuery);
  }
  if (pick.kind === "team") {
    const label = teamLabelById.get(pick.environmentId) ?? "";
    return label.toLowerCase().includes(normalizedQuery);
  }
  if (pick.kind === "local") {
    const local = localById.get(pick.hostId);
    if (local !== undefined) {
      return hostMatchesSearch(local, normalizedQuery);
    }
    return pick.hostName.toLowerCase().includes(normalizedQuery);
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

function resolveSearchEnvironmentsDetail(input: {
  readonly candidate: ResolvedEnvironmentPick;
  readonly selectedHostId: string | null;
  readonly pickedHost: EnvironmentHostPreviewItem | null;
  readonly explicitSearchPick: boolean;
  readonly normalizedQuery: string;
  readonly anySearchMatch: boolean;
  readonly teamLabelById: ReadonlyMap<string, string>;
  readonly localById: ReadonlyMap<string, LocalEnvironmentRowItem>;
}): EnvironmentsDetailResolution {
  if (!input.explicitSearchPick) {
    return clearedSearchResolution(input.anySearchMatch);
  }
  if (input.selectedHostId !== null) {
    if (
      input.pickedHost === null ||
      !hostMatchesSearch(input.pickedHost, input.normalizedQuery)
    ) {
      return clearedSearchResolution(input.anySearchMatch);
    }
    return {
      kind: "detail",
      env: input.candidate,
      selectedHost: input.pickedHost,
    };
  }
  const envStillMatches = environmentMatchesSearch({
    pick: input.candidate,
    teamLabelById: input.teamLabelById,
    localById: input.localById,
    normalizedQuery: input.normalizedQuery,
  });
  if (!envStillMatches) {
    return clearedSearchResolution(input.anySearchMatch);
  }
  return { kind: "detail", env: input.candidate, selectedHost: null };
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
  readonly activePick: EnvironmentPick;
  readonly selectedEnv: EnvironmentPick | null;
  readonly selectedHostId: string | null;
  readonly explicitSearchPick: boolean;
  readonly normalizedQuery: string;
  readonly anySearchMatch: boolean;
  readonly teamLabelById: ReadonlyMap<string, string>;
  readonly localById: ReadonlyMap<string, LocalEnvironmentRowItem>;
  readonly hostsForEnv: (
    env: ResolvedEnvironmentPick,
  ) => ReadonlyArray<EnvironmentHostPreviewItem>;
}): EnvironmentsDetailResolution {
  const candidateRaw = input.selectedEnv ?? input.activePick;
  const candidate: ResolvedEnvironmentPick =
    candidateRaw.kind === "unresolved" ? RESOLVED_PERSONAL_PICK : candidateRaw;
  const candidateHosts =
    candidate.kind === "local" ? [] : input.hostsForEnv(candidate);
  const pickedHost =
    input.selectedHostId !== null && candidate.kind !== "local"
      ? (candidateHosts.find((host) => host.hostId === input.selectedHostId) ??
        null)
      : null;

  if (input.normalizedQuery.length > 0) {
    return resolveSearchEnvironmentsDetail({
      candidate,
      selectedHostId: input.selectedHostId,
      pickedHost,
      explicitSearchPick: input.explicitSearchPick,
      normalizedQuery: input.normalizedQuery,
      anySearchMatch: input.anySearchMatch,
      teamLabelById: input.teamLabelById,
      localById: input.localById,
    });
  }

  if (
    isVanishedPreviewCandidate(
      candidate,
      input.activePick,
      input.teamLabelById,
      input.localById,
    )
  ) {
    const fallback: ResolvedEnvironmentPick =
      input.activePick.kind === "unresolved"
        ? RESOLVED_PERSONAL_PICK
        : input.activePick;
    return { kind: "detail", env: fallback, selectedHost: null };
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

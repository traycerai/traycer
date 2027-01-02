import { PendingEnvironmentInvitations } from "../members/pending-environment-invitations";
import { usePeopleIdentity, negotiated } from "../members/people-service";
import { SettingsDirectoryRefresh } from "./settings-directory-refresh";
import { EnvironmentListRow } from "./environment-list-row";
import { environmentLabel } from "@/components/environments/environment-view";
import { configurationForHome } from "./configuration-for-home";
import { SettingsDirectoryContext } from "./settings-picker-context";
import {
  CreatedEnvironmentRefresh,
  CreatedEnvironmentRows,
} from "./created-environment-refresh";
import { useCreatedPreview } from "@/stores/settings/created-environments";
import { LiveEnvironmentDirectory } from "./live-environment-directory";
import { hostOsOfPlatform } from "@traycer/protocol/host/environment/host-os";
import { thisComputerLabel } from "@/components/settings/host-scope/this-computer-label";
import { environmentReadData } from "@/hooks/environment/environment-read-data";
import type { SettingsEnvironment } from "@traycer-clients/shared/environment/environment-list";
import {
  use,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { EnvironmentInvitation } from "@traycer/protocol/host/environment/contracts";
import {
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronUp,
  ChevronRight,
  CircleArrowUp,
  Cloud,
  Laptop,
  Monitor,
  Plus,
  Search,
  Server,
  Users,
} from "lucide-react";
import {
  useEnvironmentPickerModel,
  type EnvironmentPickerStatusModel,
} from "@/components/settings/environment/use-environment-picker-model";
import {
  useHostsRunningPersonal,
  type LiveConfigurationMembership,
} from "@/components/settings/environment/use-hosts-running-configuration";
import {
  useListedHosts,
  type ListedHost,
} from "@/components/settings/environment/use-listed-hosts";
import { carryViewedHostIntoSettingsScope } from "@/components/settings/host-scope/carry-viewed-host-into-settings";
import {
  formatPlatform,
  type HostScopeOption,
} from "@/components/settings/host-scope/host-scope-model";
import { useDashboardPageOpener } from "@/components/settings/host-scope/use-dashboard-page-opener";
import {
  useHostScopeFor,
  WINDOW_HOST_SELECTION,
  type HostScope,
} from "@/components/settings/host-scope/use-host-scope";
import {
  buildHostsPageRows,
  type BuildHostsPageRowsInput,
  type HostListRowItem,
} from "@/components/settings/hosts/hosts-page-model";
import { InviteAcceptDialog } from "@/components/settings/members/invite-accept-dialog";
import { SettingsMasterDetail } from "@/components/settings/settings-master-detail";
import { SettingsPanelShell } from "@/components/settings/settings-panel-shell";
import {
  OverflowButtonTooltip,
  TruncatedTextWithTooltip,
} from "@/components/settings/truncated-text-with-tooltip";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useEnvironmentHostLists } from "@/hooks/environment/use-environment-host-lists-query";
import { useEnvironmentInvitationsQuery } from "@/hooks/environment/use-environment-invitations";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { useRereadEnvironmentListOnFocus } from "@/hooks/environment/use-reread-environment-list-on-focus";
import { useSandboxList } from "@/hooks/sandboxes/use-sandbox-list-query";
import { listedSandboxRows } from "@/lib/sandboxes/listed-sandbox-rows";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { resolvePlatformBaseUrl } from "@/lib/auth/platform-base-url";
import type { LinkClickEvent } from "@/lib/links/open-link";
import {
  environmentPickValue,
  PERSONAL_PICK,
  type ConfigurationPick,
  type EnvironmentPick,
} from "@/lib/settings-environment-pages";
import { navigateToSettingsSection } from "@/lib/settings-navigation";
import { cn } from "@/lib/utils";
import { useAddHostDialogStore } from "@/stores/settings/add-host-dialog-store";
import {
  takeEnvironmentsSnapshot,
  useEnvironmentsPageStore,
  type EnvironmentsTransientSnapshot,
} from "@/stores/settings/environments-page-store";
import type { MoveSheetTarget } from "@/stores/settings/move-sheet-store";
import { openMoveDialog } from "@/stores/settings/one-plan-move-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useLocalMovePicker } from "@/hooks/environment/computer-placement";
import { useHostsPageStore } from "@/stores/settings/hosts-page-store";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";
import { useLocalSettingsCounts } from "./use-local-settings-counts";
import { ENVIRONMENTS } from "./environments.definitions";
import {
  buildCloudDetailMetaLine,
  buildLocalDetailViewModel,
  buildShortHostIds,
  DETAIL_HOSTS_PREVIEW_CAP,
  environmentMatchesSearch,
  environmentLocalLabel,
  formatHostDisplayName,
  formatHostsCountWord,
  formatLocalRowSubtitle,
  formatMembersWord,
  localOpenSettingsLabel,
  hostMatchesSearch,
  LOCAL_COLLAPSED_THRESHOLD,
  localRowVerb,
  resolveEnvironmentsDetail,
  resolveTargetSectionForEnvironmentSwitch,
  resolveThisMacEnvironment,
  SEARCH_HOSTS_CAP,
  sortPreviewHosts,
  teamHostCount,
  TEAMS_COLLAPSED_COUNT,
  TEAMS_COLLAPSED_THRESHOLD,
  type EnvironmentHostPreviewItem,
  type EnvironmentsDetailResolution,
  type LocalEnvironmentRowItem,
  type ResolvedEnvironmentPick,
  type TeamEnvironmentRowItem,
  type ThisMacEnvironmentInfo,
} from "./environments-page-model";

function isScopeHostOnline(host: HostScopeOption): boolean {
  if (host.sandbox !== null) {
    const state = host.sandbox.state;
    return (
      state === "awake" ||
      state === "creating" ||
      state === "resuming" ||
      state === "starting"
    );
  }
  return (
    host.health.state === "online" ||
    host.health.state === "reported-reachable" ||
    host.health.state === "restarting"
  );
}

function previewStatus(
  row: HostListRowItem,
  statusUnavailable: boolean,
): EnvironmentHostPreviewItem["status"] {
  if (row.sandboxBucket === "suspended") return "suspended";
  if (!row.isOnline) return "offline";
  if (statusUnavailable) return "unreachable";
  return row.kind === "sandbox" ? "awake" : "online";
}

function formatPageSubtitle(thisMac: ThisMacEnvironmentInfo | null): string {
  if (thisMac === null) return ENVIRONMENTS.page.description;
  if (thisMac.pick.kind === "local") {
    return `${thisMac.localLabel} (${thisMac.hostName}) is a local environment`;
  }
  return `${thisMac.localLabel} (${thisMac.hostName}) is in ${thisMac.envLabel}`;
}

function CloudDetailTileIcon(props: {
  readonly kind: "personal" | "team";
}): ReactNode {
  if (props.kind === "team") {
    return <Users className="size-5 shrink-0" />;
  }
  return <Cloud className="size-5 shrink-0" />;
}

function HostKindIcon(props: {
  readonly kind: "computer" | "sandbox";
}): ReactNode {
  if (props.kind === "sandbox") {
    return (
      <Server className="size-4 shrink-0 text-muted-foreground" aria-hidden />
    );
  }
  return (
    <Monitor className="size-4 shrink-0 text-muted-foreground" aria-hidden />
  );
}

function previewDotClass(status: EnvironmentHostPreviewItem["status"]): string {
  if (status === "online" || status === "awake") return "bg-success";
  if (status === "suspended") return "bg-warning";
  return "bg-muted-foreground/40";
}

function previewTrailingStateText(
  host: EnvironmentHostPreviewItem,
): string | null {
  if (host.status === "unreachable") return "Can't reach";
  if (host.localLabel !== null) return host.localLabel;
  if (host.kind === "sandbox") return host.statusLabel;
  if (host.status === "offline") return "Offline";
  return null;
}

interface HostInventory {
  readonly hosts: ReadonlyArray<EnvironmentHostPreviewItem>;
  readonly state: "loading" | "failed" | "ready";
  readonly hasExactCount: boolean;
  readonly retry: () => void;
}

interface EnvironmentsFleetData {
  readonly failedEnvironmentIds: ReadonlySet<string>;
  readonly retryFailed: () => void;
  readonly teams: ReadonlyArray<TeamEnvironmentRowItem>;
  readonly teamLabelById: ReadonlyMap<string, string>;
  readonly personalHosts: ReadonlyArray<EnvironmentHostPreviewItem>;
  readonly hostsById: ReadonlyMap<
    string,
    ReadonlyArray<EnvironmentHostPreviewItem>
  >;
  readonly localItems: ReadonlyArray<LocalEnvironmentRowItem>;
  readonly localById: ReadonlyMap<string, LocalEnvironmentRowItem>;
  readonly thisMac: ThisMacEnvironmentInfo | null;
}

function useEnvironmentsFleetData(input: {
  readonly globalScope: HostScope;
  readonly status: EnvironmentPickerStatusModel;
  readonly personal: LiveConfigurationMembership;
  readonly rawEnvironments: readonly SettingsEnvironment[] | undefined;
  readonly preview: EnvironmentPick;
  readonly searching: boolean;
}): EnvironmentsFleetData {
  const { globalScope, status, personal, rawEnvironments } = input;
  const personalRunningHosts = useListedHosts(personal);
  const picker = use(SettingsDirectoryContext);
  const homes = useMemo(
    () => picker?.groups.flatMap((group) => group.choices),
    [picker],
  );

  const scopeByHostId = useMemo(() => {
    const map = new Map<string, HostScopeOption>();
    for (const host of globalScope.hosts) {
      map.set(host.hostId, host);
    }
    return map;
  }, [globalScope.hosts]);

  const teams: readonly TeamEnvironmentRowItem[] = useMemo(() => {
    if (homes)
      return homes
        .filter((home) => !home.personal)
        .map((home): TeamEnvironmentRowItem => ({
          environmentId: home.id,
          label: environmentLabel(home),
          effectiveRole: home.role === "Editor" ? "editor" : "viewer",
          hostCount: null,
          memberCount: null,
        }));
    const entries = rawEnvironments ?? [];
    return entries
      .filter((entry) => entry.ownerKind === "organization")
      .map((entry) => ({
        environmentId: entry.environmentId,
        label: entry.label,
        effectiveRole: entry.effectiveRole,
        hostCount: entry.hostCount,
        memberCount: entry.memberCount ?? null,
      }));
  }, [rawEnvironments, homes]);

  const teamLabelById = useMemo(() => {
    const map = new Map<string, string>();
    for (const home of homes ?? []) map.set(home.id, environmentLabel(home));
    for (const team of teams) {
      map.set(team.environmentId, team.label);
    }
    return map;
  }, [teams, homes]);

  const { preview, searching } = input;
  const personalId = homes
    ? homes.find((home) => home.personal && home.isDefault)?.id
    : rawEnvironments?.find((entry) => entry.ownerKind === "user")
        ?.environmentId;
  const environmentIds = useMemo(() => {
    const ids =
      homes?.map((home) => home.id) ??
      rawEnvironments?.map((env) => env.environmentId) ??
      [];
    const selected =
      preview.kind === "team" || preview.kind === "personal"
        ? preview.environmentId
        : undefined;
    return ids.filter(
      (id) => id === personalId || searching || id === selected,
    );
  }, [homes, rawEnvironments, preview, searching, personalId]);
  const { hostsByEnvironmentId, failedEnvironmentIds, retryFailed } =
    useEnvironmentHostLists(
      environmentIds,
      environmentIds.length > 0,
      "left-out",
    );
  // Host scope already reads the sandbox list. Observe its existing answer.
  const sandboxList = useSandboxList(false).data ?? null;

  const { shortIds, names } = useMemo(() => {
    const names = new Map<string, string>();
    for (const host of personalRunningHosts)
      names.set(host.hostId, host.hostName);
    for (const team of teams) {
      const rows = hostsByEnvironmentId.get(team.environmentId) ?? [];
      for (const row of rows) {
        if (names.has(row.hostId)) continue;
        const scopeHost = scopeByHostId.get(row.hostId);
        names.set(row.hostId, scopeHost?.name ?? row.hostLabel ?? row.hostId);
      }
    }
    for (const row of status.picker.localRows) {
      if (!names.has(row.hostId)) names.set(row.hostId, row.name);
    }
    const shortIds = buildShortHostIds(
      Array.from(names, ([hostId, name]) => ({ hostId, name })),
    );
    return { shortIds, names };
  }, [
    personalRunningHosts,
    scopeByHostId,
    status.picker.localRows,
    hostsByEnvironmentId,
    teams,
  ]);

  const { personalHosts, hostsById } = useMemo(() => {
    // Use the sidebar's inventory and update rules. Only the picker knows
    // about duplicate names across environments, so keep its global IDs.
    const listedSandboxes =
      sandboxList === null ? null : listedSandboxRows(sandboxList);
    function preview(
      environmentPick: EnvironmentPick,
      environmentLabel: string,
      envRecords: BuildHostsPageRowsInput["envRecords"],
    ): readonly EnvironmentHostPreviewItem[] {
      const fallbackMembers: readonly ListedHost[] =
        environmentPick.kind === "personal" && !environmentPick.environmentId
          ? personalRunningHosts
          : [];
      const { envHosts } = buildHostsPageRows({
        isTeamEnvironment: environmentPick.kind === "team",
        envRecords,
        fallbackMembers,
        stillLocalRows: [],
        scopeHosts: globalScope.hosts,
        listedSandboxes,
        summaryByHostId: null,
      });
      const unavailableIds = new Set(
        fallbackMembers
          .filter((member) => member.statusUnavailable === true)
          .map((member) => member.hostId),
      );
      return envHosts.map((row) => {
        const status = previewStatus(row, unavailableIds.has(row.hostId));
        const id = shortIds.get(row.hostId) ?? row;
        return {
          hostId: row.hostId,
          name: names.get(row.hostId) ?? row.name,
          shortId: id.shortId,
          isDuplicateName: id.isDuplicateName,
          kind: row.kind,
          platformLabel: row.platformLabel,
          localLabel: row.localLabel,
          status,
          statusLabel: status.charAt(0).toUpperCase() + status.slice(1),
          canUpdate: row.canUpdate,
          environmentPick,
          environmentLabel,
        };
      });
    }
    // A listed computer can still be waiting on its first placement answer.
    const personalRecords =
      personalId === undefined || (!homes && personalRunningHosts.length === 0)
        ? []
        : (hostsByEnvironmentId.get(personalId) ?? []);
    const hostsById = new Map<string, readonly EnvironmentHostPreviewItem[]>();
    for (const team of teams) {
      const records = hostsByEnvironmentId.get(team.environmentId);
      if (records === undefined) continue;
      hostsById.set(
        team.environmentId,
        preview(
          { kind: "team", environmentId: team.environmentId },
          team.label,
          records,
        ),
      );
    }
    for (const home of homes ?? []) {
      if (!home.personal || home.isDefault) continue;
      const records = hostsByEnvironmentId.get(home.id);
      if (records)
        hostsById.set(
          home.id,
          preview(configurationForHome(home), environmentLabel(home), records),
        );
    }
    return {
      personalHosts: preview(
        PERSONAL_PICK,
        (personalId && teamLabelById.get(personalId)) || "Personal",
        personalRecords,
      ),
      hostsById,
    };
  }, [
    globalScope.hosts,
    hostsByEnvironmentId,
    names,
    homes,
    teamLabelById,
    personalId,
    personalRunningHosts,
    sandboxList,
    shortIds,
    teams,
  ]);

  const localItems: readonly LocalEnvironmentRowItem[] = useMemo(() => {
    const mapped = status.picker.localRows.map((pickerRow) => {
      const scopeHost = scopeByHostId.get(pickerRow.hostId);
      const isOnline =
        scopeHost === undefined ? false : isScopeHostOnline(scopeHost);
      const platform = scopeHost?.platform ?? null;
      const idInfo = shortIds.get(pickerRow.hostId) ?? {
        shortId: pickerRow.hostId.slice(0, 4),
        isDuplicateName: false,
      };
      return {
        hostId: pickerRow.hostId,
        name: pickerRow.name,
        shortId: idInfo.shortId,
        isDuplicateName: idInfo.isDuplicateName,
        platformLabel: formatPlatform(platform),
        localLabel: scopeHost?.isLocalMachine
          ? thisComputerLabel(hostOsOfPlatform(platform))
          : null,
        isOnline,
        canUpdate: scopeHost?.updateState === "available" && isOnline,
        pickerRow,
        subtitle: formatLocalRowSubtitle({
          platform,
          isOnline,
          pickerRow,
        }),
      };
    });
    return [...mapped].sort(
      (left, right) =>
        Number(right.localLabel !== null) - Number(left.localLabel !== null),
    );
  }, [scopeByHostId, shortIds, status.picker.localRows]);

  const localById = useMemo(() => {
    const map = new Map<string, LocalEnvironmentRowItem>();
    for (const item of localItems) {
      map.set(item.hostId, item);
    }
    return map;
  }, [localItems]);

  const thisMac = useMemo(
    () =>
      resolveThisMacEnvironment({
        scope: globalScope,
        status,
        personal,
        environments: rawEnvironments ?? [],
      }),
    [globalScope, status, personal, rawEnvironments],
  );

  const countedTeams = useMemo(
    () =>
      teams.map((team) => ({
        ...team,
        hostCount: teamHostCount(
          hostsById.get(team.environmentId)?.length,
          team.hostCount,
          typeof team.memberCount === "number",
        ),
      })),
    [teams, hostsById],
  );

  return {
    teams: countedTeams,
    failedEnvironmentIds,
    retryFailed,
    teamLabelById,
    personalHosts,
    hostsById,
    localItems,
    localById,
    thisMac,
  };
}

let mountedEnvironmentsPages = 0;

function useEnvironmentsPageLifecycle(): void {
  const replayRef = useRef<EnvironmentsTransientSnapshot | null>(null);
  useEffect(() => {
    mountedEnvironmentsPages += 1;
    const store = useEnvironmentsPageStore.getState();
    if (replayRef.current !== null) {
      store.restoreSnapshot(replayRef.current);
      replayRef.current = null;
    } else if (store.handoffPending) {
      store.endHandoff();
    }
    return () => {
      mountedEnvironmentsPages -= 1;
      const current = useEnvironmentsPageStore.getState();
      if (current.handoffPending || mountedEnvironmentsPages > 0) return;
      replayRef.current = takeEnvironmentsSnapshot(current);
      current.reset();
    };
  }, []);
}

export function EnvironmentsPage(): ReactNode {
  useEnvironmentsPageLifecycle();
  const named = use(SettingsDirectoryContext);
  useRereadEnvironmentListOnFocus(true);

  const isMobile = useIsMobileViewport();
  const globalScope = useHostScopeFor(WINDOW_HOST_SELECTION);
  const status = useEnvironmentPickerModel(globalScope);
  const personalRunning = useHostsRunningPersonal(true);
  const envListQuery = useEnvironmentListQuery(true);
  const invitationsQuery = useEnvironmentInvitationsQuery();

  const heldDefault = status.moved;
  const activePick = useSettingsEnvironmentPickStore(
    (state) => state.pick ?? heldDefault ?? status.picker.defaultPick,
  );
  const setPick = useSettingsEnvironmentPickStore((state) => state.setPick);

  const selectedEnv = useEnvironmentsPageStore((state) => state.selectedEnv);
  const selectedHostId = useEnvironmentsPageStore(
    (state) => state.selectedHostId,
  );
  const searchQuery = useEnvironmentsPageStore((state) => state.searchQuery);
  const searchOrigin = useEnvironmentsPageStore((state) => state.searchOrigin);
  const showMoreTeams = useEnvironmentsPageStore(
    (state) => state.showMoreTeams,
  );
  const showMoreLocal = useEnvironmentsPageStore(
    (state) => state.showMoreLocal,
  );
  const mobileDetailOpen = useEnvironmentsPageStore(
    (state) => state.mobileDetailOpen,
  );
  const returnSection = useEnvironmentsPageStore(
    (state) => state.returnSection,
  );
  const setSearchQuery = useEnvironmentsPageStore(
    (state) => state.setSearchQuery,
  );
  const previewEnvironment = useEnvironmentsPageStore(
    (state) => state.previewEnvironment,
  );
  const previewHost = useEnvironmentsPageStore((state) => state.previewHost);
  const setShowMoreTeams = useEnvironmentsPageStore(
    (state) => state.setShowMoreTeams,
  );
  const setShowMoreLocal = useEnvironmentsPageStore(
    (state) => state.setShowMoreLocal,
  );
  const closeMobileDetail = useEnvironmentsPageStore(
    (state) => state.closeMobileDetail,
  );
  const clearAfterSwitch = useEnvironmentsPageStore(
    (state) => state.clearAfterSwitch,
  );

  const openAddHost = useAddHostDialogStore((state) => state.openDialog);
  const choose = useLocalMovePicker();
  const openMoveSheet = (target: MoveSheetTarget): void => {
    openMoveDialog({
      hostId: target.hostId,
      from: "local",
      to: choose ? null : { kind: "personal" },
    });
  };
  const openCreateTeam = useDashboardPageOpener(
    (signInUrl) =>
      `${resolvePlatformBaseUrl(signInUrl)}/settings?create-team=1`,
  );

  const [reviewingInvitation, setReviewingInvitation] =
    useState<EnvironmentInvitation | null>(null);

  const fleet = useEnvironmentsFleetData({
    globalScope,
    status,
    personal: personalRunning,
    rawEnvironments: environmentReadData(envListQuery)?.environments,
    preview: selectedEnv ?? activePick,
    searching: searchQuery.trim().length > 0,
  });

  const created = useCreatedPreview();
  // A removed preview must not keep the active team's inventory from loading.
  useEffect(() => {
    const localGone =
      selectedEnv?.kind === "local" && !fleet.localById.has(selectedEnv.hostId);
    const teamGone =
      (selectedEnv?.kind === "team" || selectedEnv?.kind === "personal") &&
      selectedEnv.environmentId !== undefined &&
      envListQuery.isSuccess &&
      !created &&
      !fleet.teamLabelById.has(selectedEnv.environmentId);
    if (!localGone && !teamGone) return;
    if (useEnvironmentsPageStore.getState().selectedEnv !== selectedEnv) return;
    useEnvironmentsPageStore.setState({
      selectedEnv: null,
      selectedHostId: null,
      searchOrigin: null,
      mobileDetailOpen: false,
    });
  }, [
    created,
    fleet.localById,
    fleet.teamLabelById,
    envListQuery.isSuccess,
    selectedEnv,
  ]);

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const matchingCloudHosts = useMemo(() => {
    if (normalizedQuery.length === 0) return [];
    const hits: EnvironmentHostPreviewItem[] = [];
    for (const host of fleet.personalHosts) {
      if (hostMatchesSearch(host, normalizedQuery)) hits.push(host);
    }
    for (const rows of fleet.hostsById.values()) {
      for (const host of rows) {
        if (hostMatchesSearch(host, normalizedQuery)) hits.push(host);
      }
    }
    return hits;
  }, [fleet.personalHosts, fleet.hostsById, normalizedQuery]);

  const matchesEnvironment = (pick: EnvironmentPick): boolean =>
    environmentMatchesSearch({
      thisMac: fleet.thisMac,
      pick,
      teamLabelById: fleet.teamLabelById,
      localById: fleet.localById,
      normalizedQuery,
    });
  const personalMatches = matchesEnvironment(PERSONAL_PICK);
  const matchingTeams = fleet.teams.filter((team) =>
    matchesEnvironment({ kind: "team", environmentId: team.environmentId }),
  );
  const matchingLocal = fleet.localItems.filter((item) =>
    hostMatchesSearch(item, normalizedQuery),
  );
  const anySearchMatch =
    personalMatches ||
    named?.groups.some((group) =>
      [...group.choices, ...(group.outside ?? [])].some((home) =>
        (group.name + " / " + home.name)
          .toLowerCase()
          .includes(normalizedQuery),
      ),
    ) ||
    matchingTeams.length > 0 ||
    matchingLocal.length > 0 ||
    matchingCloudHosts.length > 0;

  const searchFailed =
    envListQuery.isError ||
    personalRunning.state === "failed" ||
    fleet.failedEnvironmentIds.size > 0;
  const searchPending =
    envListQuery.isPending ||
    personalRunning.state === "loading" ||
    fleet.teams.some((team) => !fleet.hostsById.has(team.environmentId));
  const personalCountKnown =
    personalRunning.state === "ready" && !personalRunning.thisComputerUnread;
  const inventoryForEnv = (env: ConfigurationPick): HostInventory => {
    if (env.environmentId !== undefined) {
      const hosts = fleet.hostsById.get(env.environmentId);
      const unreadState = fleet.failedEnvironmentIds.has(env.environmentId)
        ? "failed"
        : "loading";
      return {
        hosts: hosts ?? [],
        state: hosts === undefined ? unreadState : "ready",
        hasExactCount: hosts !== undefined,
        retry: fleet.retryFailed,
      };
    }
    return {
      hosts: fleet.personalHosts,
      state: personalRunning.state,
      hasExactCount: personalCountKnown,
      retry: personalRunning.retry,
    };
  };

  const detail = resolveEnvironmentsDetail({
    thisMac: fleet.thisMac,
    activePick,
    selectedEnv,
    selectedHostId,
    searchOrigin,
    normalizedQuery,
    anySearchMatch: anySearchMatch || searchPending || searchFailed,
    teamLabelById: fleet.teamLabelById,
    localById: fleet.localById,
    hostsForEnv: (env) => inventoryForEnv(env).hosts,
  });

  const openHostOverview = (hostId: string): void => {
    carryViewedHostIntoSettingsScope(hostId);
    navigateToSettingsSection("host");
  };

  const handleOpenEnvironmentSettings = (
    targetEnv: ResolvedEnvironmentPick,
  ): void => {
    if (targetEnv.kind === "local" && !fleet.localById.has(targetEnv.hostId))
      return;
    const nextSection = resolveTargetSectionForEnvironmentSwitch(
      targetEnv,
      returnSection,
    );
    setPick(targetEnv);
    clearAfterSwitch();
    navigateToSettingsSection(nextSection);
  };

  const handleOpenHostInEnvironment = (
    targetEnv: ResolvedEnvironmentPick,
    host: EnvironmentHostPreviewItem,
  ): void => {
    // An explicit open also ends any outstanding follow of another computer.
    setPick(targetEnv);
    useHostsPageStore
      .getState()
      .openTarget({ hostId: host.hostId, tab: "overview", returnTo: null });
    useSettingsHostScopeStore
      .getState()
      .selectHost(targetEnv, { hostId: host.hostId, name: host.name });
    clearAfterSwitch();
    navigateToSettingsSection("host");
  };

  const handleOpenAllEnvironmentHosts = (
    targetEnv: ResolvedEnvironmentPick,
  ): void => {
    const envVal = environmentPickValue(targetEnv);
    if (environmentPickValue(activePick) !== envVal) {
      setPick(targetEnv);
    }
    clearAfterSwitch();
    navigateToSettingsSection("host");
  };

  const openAddHostForFleet = (): void => {
    openAddHost(globalScope.hosts.map((host) => host.hostId));
  };

  const leftListPane = (
    <EnvironmentsListPane
      named={!!named}
      computer={globalScope.hosts.find((host) => host.isLocalMachine)}
      searchQuery={searchQuery}
      onSearchQueryChange={setSearchQuery}
      isSearching={normalizedQuery.length > 0}
      anySearchMatch={anySearchMatch}
      searchFailed={searchFailed}
      searchPending={searchPending}
      retrySearch={() => {
        if (envListQuery.isError) void envListQuery.refetch();
        if (personalRunning.state === "failed") personalRunning.retry();
        fleet.retryFailed();
      }}
      personalMatches={personalMatches}
      personalCountKnown={personalCountKnown}
      personalFailed={personalRunning.state === "failed"}
      onRetryPersonalHosts={personalRunning.retry}
      personalHostCount={fleet.personalHosts.length}
      matchingTeams={matchingTeams}
      showMoreTeams={showMoreTeams}
      onToggleTeams={() => setShowMoreTeams(!showMoreTeams)}
      envListQuery={envListQuery}
      invitationsQuery={invitationsQuery}
      openCreateTeam={openCreateTeam}
      onReviewInvitation={setReviewingInvitation}
      matchingLocal={matchingLocal}
      showMoreLocal={showMoreLocal}
      onToggleLocal={() => setShowMoreLocal(!showMoreLocal)}
      matchingCloudHosts={matchingCloudHosts}
      activePick={activePick}
      thisMac={fleet.thisMac}
      detail={detail}
      onPreviewEnvironment={previewEnvironment}
      onPreviewHost={(env, hostId) => previewHost(env, hostId, "host")}
      onOpenAddHost={openAddHostForFleet}
      onOpenMoveSheet={openMoveSheet}
      onFinishMoving={openHostOverview}
    />
  );

  const rightDetailPane = (
    <EnvironmentsDetailPane
      isMobile={isMobile}
      onCloseMobileDetail={closeMobileDetail}
      detail={detail}
      activePick={activePick}
      teams={fleet.teams}
      localById={fleet.localById}
      inventoryForEnv={inventoryForEnv}
      onPreviewHost={(host) => {
        const env = host.environmentPick;
        const parentMatches = matchesEnvironment(env);
        if (!parentMatches && !hostMatchesSearch(host, normalizedQuery)) {
          setSearchQuery("");
        }
        previewHost(env, host.hostId, parentMatches ? "environment" : "host");
      }}
      onOpenEnvironmentSettings={handleOpenEnvironmentSettings}
      onOpenHostInEnvironment={handleOpenHostInEnvironment}
      onOpenAllHosts={handleOpenAllEnvironmentHosts}
      onOpenAddHost={openAddHostForFleet}
      onOpenMoveSheet={openMoveSheet}
      onFinishMoving={openHostOverview}
    />
  );

  return (
    <div data-settings-page="environments" className="h-full">
      <SettingsDirectoryRefresh />
      <CreatedEnvironmentRefresh />
      <SettingsPanelShell
        title={ENVIRONMENTS.page.label}
        description={
          <span data-testid="environments-page-subtitle">
            {named
              ? ENVIRONMENTS.page.description
              : formatPageSubtitle(fleet.thisMac)}
          </span>
        }
        fillHeight={!isMobile}
      >
        <EnvironmentsMasterDetailFrame
          isMobile={isMobile}
          mobileDetailOpen={mobileDetailOpen}
          leftListPane={leftListPane}
          rightDetailPane={rightDetailPane}
        />
      </SettingsPanelShell>

      <InviteAcceptDialog
        invitation={reviewingInvitation}
        onClose={() => setReviewingInvitation(null)}
        onAccepted={() => {
          clearAfterSwitch();
          setReviewingInvitation(null);
        }}
      />
    </div>
  );
}

function EnvironmentsMasterDetailFrame(props: {
  readonly isMobile: boolean;
  readonly mobileDetailOpen: boolean;
  readonly leftListPane: ReactNode;
  readonly rightDetailPane: ReactNode;
}): ReactNode {
  if (props.isMobile) {
    return (
      <div className="flex min-w-0 flex-col">
        {props.mobileDetailOpen ? props.rightDetailPane : props.leftListPane}
      </div>
    );
  }
  return (
    <SettingsMasterDetail
      phoneDetailHidden={false}
      railLabel="Environments"
      railSize="default"
      mobileSelect={null}
      rail={props.leftListPane}
    >
      {props.rightDetailPane}
    </SettingsMasterDetail>
  );
}

interface QueryStatusHandle {
  readonly isError: boolean;
  readonly errorUpdateCount: number;
  readonly isPending: boolean;
  readonly isEnabled: boolean;
  readonly isFetching: boolean;
  readonly refetch: () => Promise<unknown>;
}

function EnvironmentsListPane(props: {
  readonly named: boolean;
  readonly computer: HostScopeOption | undefined;
  readonly searchQuery: string;
  readonly onSearchQueryChange: (value: string) => void;
  readonly isSearching: boolean;
  readonly anySearchMatch: boolean;
  readonly searchFailed: boolean;
  readonly searchPending: boolean;
  readonly retrySearch: () => void;
  readonly personalMatches: boolean;
  readonly personalCountKnown: boolean;
  readonly personalFailed: boolean;
  readonly onRetryPersonalHosts: () => void;
  readonly personalHostCount: number;
  readonly matchingTeams: ReadonlyArray<TeamEnvironmentRowItem>;
  readonly showMoreTeams: boolean;
  readonly onToggleTeams: () => void;
  readonly envListQuery: QueryStatusHandle;
  readonly invitationsQuery: QueryStatusHandle & {
    readonly data:
      | { readonly invitations: ReadonlyArray<EnvironmentInvitation> }
      | undefined;
  };
  readonly openCreateTeam: ((event: LinkClickEvent) => void) | null;
  readonly onReviewInvitation: (invitation: EnvironmentInvitation) => void;
  readonly matchingLocal: ReadonlyArray<LocalEnvironmentRowItem>;
  readonly showMoreLocal: boolean;
  readonly onToggleLocal: () => void;
  readonly matchingCloudHosts: ReadonlyArray<EnvironmentHostPreviewItem>;
  readonly activePick: EnvironmentPick;
  readonly thisMac: ThisMacEnvironmentInfo | null;
  readonly detail: EnvironmentsDetailResolution;
  readonly onPreviewEnvironment: (env: EnvironmentPick) => void;
  readonly onPreviewHost: (env: EnvironmentPick, hostId: string) => void;
  readonly onOpenAddHost: () => void;
  readonly onOpenMoveSheet: (target: MoveSheetTarget) => void;
  readonly onFinishMoving: (hostId: string) => void;
}): ReactNode {
  const activeValue = environmentPickValue(props.activePick);
  const isRowSelected = (rowPick: EnvironmentPick): boolean => {
    if (props.detail.kind !== "detail" || props.detail.selectedHost !== null) {
      return false;
    }
    return (
      environmentPickValue(props.detail.env) === environmentPickValue(rowPick)
    );
  };
  const invitations = props.invitationsQuery.data?.invitations ?? [];
  function localRows(area: "placed" | "remaining" | "all") {
    const items = props.matchingLocal.filter(
      (item) =>
        area === "all" ||
        (item.hostId === props.computer?.hostId) === (area === "placed"),
    );
    return (
      <LocalComputersListSection
        isSearching={props.isSearching}
        placed={area === "placed"}
        matchingLocal={items}
        showMoreLocal={props.showMoreLocal}
        onToggleLocal={props.onToggleLocal}
        personalFailed={area !== "placed" && props.personalFailed}
        onRetryPersonalHosts={props.onRetryPersonalHosts}
        activeValue={activeValue}
        isRowSelected={isRowSelected}
        onPreviewEnvironment={props.onPreviewEnvironment}
        onOpenMoveSheet={props.onOpenMoveSheet}
        onFinishMoving={props.onFinishMoving}
      />
    );
  }

  return (
    <div
      data-testid="environments-list-pane"
      className="flex min-h-0 min-w-0 flex-1 flex-col"
    >
      <div className="shrink-0 p-2.5 pb-1.5">
        <label className="flex min-w-0 items-center gap-2 rounded-md border border-border/70 bg-foreground/5 px-2.5 py-1.5 text-ui-sm focus-within:ring-2 focus-within:ring-ring/50">
          <Search
            className="size-3.5 shrink-0 text-muted-foreground"
            aria-hidden
          />
          <input
            type="search"
            value={props.searchQuery}
            onChange={(event) => props.onSearchQueryChange(event.target.value)}
            placeholder="Find an environment or host"
            aria-label="Find an environment or host"
            data-testid="environments-search-input"
            autoComplete="off"
            className="min-w-0 flex-1 bg-transparent text-ui-sm text-foreground placeholder:text-muted-foreground focus:outline-none"
          />
        </label>
      </div>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto px-2.5 pt-1.5 pb-3">
        <CreatedEnvironmentRows />
        {props.named ? (
          <LiveEnvironmentDirectory
            computer={
              props.computer
                ? {
                    hostId: props.computer.hostId,
                    localLabel: thisComputerLabel(
                      hostOsOfPlatform(props.computer.platform),
                    ),
                  }
                : null
            }
            controls={{
              query: props.searchQuery.trim().toLowerCase(),
              preview: props.onPreviewEnvironment,
              localRow: localRows("placed"),
              remainingLocal: (placed) =>
                localRows(placed ? "remaining" : "all"),
            }}
          />
        ) : null}
        {!props.named && props.personalMatches ? (
          <EnvironmentListRow
            testId="environments-row-personal"
            selected={isRowSelected(PERSONAL_PICK)}
            isActiveEnv={activeValue === environmentPickValue(PERSONAL_PICK)}
            localLabel={environmentLocalLabel(props.thisMac, PERSONAL_PICK)}
            tileKind="personal"
            hostIcon={null}
            title="Personal"
            shortId={null}
            subtitle={
              props.personalCountKnown
                ? `Individual · ${formatHostsCountWord(props.personalHostCount)}`
                : "Individual"
            }
            trailingAction={null}
            onSelect={() => props.onPreviewEnvironment(PERSONAL_PICK)}
          />
        ) : null}

        <TeamsListSection
          isSearching={props.isSearching}
          matchingTeams={props.named ? [] : props.matchingTeams}
          showMoreTeams={props.showMoreTeams}
          onToggleTeams={props.onToggleTeams}
          envListQuery={props.envListQuery}
          invitationsQuery={props.invitationsQuery}
          openCreateTeam={props.openCreateTeam}
          activeValue={activeValue}
          thisMac={props.thisMac}
          isRowSelected={isRowSelected}
          onPreviewEnvironment={props.onPreviewEnvironment}
          onOpenAddHost={props.onOpenAddHost}
        />

        {!props.isSearching && (
          <InvitationsListSection
            invitations={invitations}
            onReview={props.onReviewInvitation}
          />
        )}

        {!props.named && localRows("all")}

        {props.matchingCloudHosts.length > 0 ? (
          <SearchHostsListSection
            hosts={props.matchingCloudHosts}
            detail={props.detail}
            onPreviewHost={props.onPreviewHost}
          />
        ) : null}

        {props.isSearching ? (
          <HostSearchStatus
            failed={props.searchFailed}
            pending={props.searchPending}
            retrySearch={props.retrySearch}
            anyMatch={props.anySearchMatch}
          />
        ) : null}
      </div>
    </div>
  );
}

function HostSearchStatus(props: {
  readonly failed: boolean;
  readonly pending: boolean;
  readonly anyMatch: boolean;
  readonly retrySearch: () => void;
}): ReactNode {
  if (props.failed)
    return (
      <div role="status" className="px-2.5 py-3 text-ui-xs">
        Some hosts could not be searched.{" "}
        <Button
          type="button"
          variant="link"
          size="inline-xs"
          onClick={props.retrySearch}
        >
          Retry
        </Button>
      </div>
    );
  if (props.pending)
    return (
      <p role="status" className="px-2.5 py-3 text-ui-xs text-muted-foreground">
        Searching hosts…
      </p>
    );
  if (props.anyMatch) return null;
  return (
    <p
      data-testid="environments-no-matches"
      className="px-2.5 py-3 text-ui-xs text-muted-foreground"
    >
      No environment or host matches
    </p>
  );
}

interface TeamsListSectionProps {
  readonly thisMac: ThisMacEnvironmentInfo | null;
  readonly isSearching: boolean;
  readonly matchingTeams: ReadonlyArray<TeamEnvironmentRowItem>;
  readonly showMoreTeams: boolean;
  readonly onToggleTeams: () => void;
  readonly envListQuery: QueryStatusHandle;
  readonly invitationsQuery: QueryStatusHandle;
  readonly openCreateTeam: ((event: LinkClickEvent) => void) | null;
  readonly activeValue: string;
  readonly isRowSelected: (pick: EnvironmentPick) => boolean;
  readonly onPreviewEnvironment: (pick: EnvironmentPick) => void;
  readonly onOpenAddHost: () => void;
}

/** A retry without cached data goes back to pending until it answers. */
function isUnread(
  result: TeamsListSectionProps["envListQuery" | "invitationsQuery"],
): boolean {
  return (
    result.isError ||
    (result.isPending && (!result.isEnabled || result.errorUpdateCount > 0))
  );
}

function TeamsListSection(props: TeamsListSectionProps): ReactNode {
  const results = [props.envListQuery, props.invitationsQuery];
  const unread = results.filter(isUnread);
  const loading = results.some(
    (result) => result.isPending && !unread.includes(result),
  );
  const hasMoreThanTeams =
    loading || unread.length > 0 || props.openCreateTeam !== null;
  if (
    props.matchingTeams.length === 0 &&
    (props.isSearching || !hasMoreThanTeams)
  )
    return null;

  const folds =
    !props.isSearching &&
    props.matchingTeams.length > TEAMS_COLLAPSED_THRESHOLD;
  const shownTeams =
    folds && !props.showMoreTeams
      ? props.matchingTeams.slice(0, TEAMS_COLLAPSED_COUNT)
      : props.matchingTeams;

  return (
    <section className="flex min-w-0 flex-col gap-1">
      <TeamsListHeading {...props} />

      {loading ? (
        <div
          className="flex flex-col gap-1.5 px-2 py-2"
          role="status"
          aria-label="Reading your teams"
        >
          <Skeleton className="h-2 w-3/5" />
          <Skeleton className="h-2 w-2/5" />
        </div>
      ) : null}

      {unread.length > 0 && !props.isSearching ? (
        <TeamsUnreadNotice
          unread={unread}
          onOpenAddHost={props.onOpenAddHost}
        />
      ) : null}

      {shownTeams.map((team) => (
        <TeamListRow key={team.environmentId} team={team} section={props} />
      ))}

      {folds ? (
        <ShowMoreRow
          testId="environments-show-more-teams"
          expanded={props.showMoreTeams}
          label={
            props.showMoreTeams
              ? "Show less"
              : `${props.matchingTeams.length - shownTeams.length} more teams`
          }
          onToggle={props.onToggleTeams}
        />
      ) : null}
    </section>
  );
}

function TeamsListHeading(props: TeamsListSectionProps): ReactNode {
  return (
    <div className="flex min-w-0 items-center justify-between gap-2 px-2 pt-1">
      <h3 className="min-w-0 truncate font-semibold text-ui-xs tracking-wide text-muted-foreground uppercase">
        {props.matchingTeams.length > 0
          ? `Teams · ${props.matchingTeams.length}`
          : "Teams"}
      </h3>
      {props.openCreateTeam !== null && !props.isSearching ? (
        <Button
          type="button"
          variant="ghost"
          size="inline-xs"
          data-testid="environments-create-team"
          onClick={(event) => props.openCreateTeam?.(event)}
        >
          <Plus className="size-3 shrink-0" aria-hidden />
          Create team
        </Button>
      ) : null}
    </div>
  );
}

function ShowMoreRow(props: {
  readonly testId: string;
  readonly expanded: boolean;
  readonly label: string;
  readonly onToggle: () => void;
}): ReactNode {
  const Chevron = props.expanded ? ChevronUp : ChevronDown;
  return (
    <button
      type="button"
      data-testid={props.testId}
      aria-expanded={props.expanded}
      onClick={props.onToggle}
      className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-left text-ui-xs font-medium text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground"
    >
      <Chevron className="size-3.5 shrink-0" aria-hidden />
      <span>{props.label}</span>
    </button>
  );
}

function TeamListRow(props: {
  readonly team: TeamEnvironmentRowItem;
  readonly section: TeamsListSectionProps;
}): ReactNode {
  const { team, section } = props;
  const pick: EnvironmentPick = {
    kind: "team",
    environmentId: team.environmentId,
  };
  const value = environmentPickValue(pick);
  const members = formatMembersWord(team.memberCount ?? null);
  const hosts =
    team.hostCount === null ? null : formatHostsCountWord(team.hostCount);
  return (
    <EnvironmentListRow
      testId={`environments-row-team-${team.environmentId}`}
      selected={section.isRowSelected(pick)}
      isActiveEnv={section.activeValue === value}
      localLabel={environmentLocalLabel(section.thisMac, pick)}
      tileKind="team"
      hostIcon={null}
      title={team.label}
      shortId={null}
      subtitle={[members, hosts].filter(Boolean).join(" · ") || "Team"}
      trailingAction={null}
      onSelect={() => section.onPreviewEnvironment(pick)}
    />
  );
}

function TeamsUnreadNotice(props: {
  readonly unread: ReadonlyArray<QueryStatusHandle>;
  readonly onOpenAddHost: () => void;
}): ReactNode {
  const retrying = props.unread.some((result) => result.isFetching);
  return (
    <div
      className="flex flex-col items-start gap-1.5 rounded-md border border-border/60 bg-foreground/5 p-2.5 text-ui-xs"
      data-testid="environments-teams-failed"
    >
      <p className="text-muted-foreground" role="status">
        Your teams couldn&apos;t be read from here.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="xs"
          data-testid="environments-teams-retry"
          disabled={retrying}
          aria-busy={retrying}
          onClick={() => {
            for (const result of props.unread) {
              void result.refetch();
            }
          }}
        >
          Try again
          {retrying ? (
            <AgentSpinningDots
              className={undefined}
              testId="environments-teams-retrying"
              variant={undefined}
            />
          ) : null}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          data-testid="environments-connect-computer"
          onClick={props.onOpenAddHost}
        >
          Connect a computer
        </Button>
      </div>
    </div>
  );
}

function InvitationsListSection(props: {
  readonly invitations: ReadonlyArray<EnvironmentInvitation>;
  readonly onReview: (invitation: EnvironmentInvitation) => void;
}): ReactNode {
  const identity = usePeopleIdentity();
  if (identity && negotiated(identity, "scoped.environment.accept"))
    return <PendingEnvironmentInvitations identity={identity} />;
  if (!props.invitations.length) return null;
  return (
    <section className="flex min-w-0 flex-col gap-1">
      <h3 className="px-2 pt-1 font-semibold text-ui-xs tracking-wide text-muted-foreground uppercase">
        {`Invitations · ${props.invitations.length}`}
      </h3>
      {props.invitations.map((invitation) => (
        <div
          key={invitation.environmentId}
          data-testid={`environments-invitation-${invitation.environmentId}`}
          className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-border/60 bg-foreground/5 px-2.5 py-2"
        >
          <div className="min-w-0 flex-1">
            <TruncatedTextWithTooltip
              text={invitation.teamName}
              className="block min-w-0 truncate text-ui-sm font-medium text-foreground"
            />
            <p className="text-ui-xs text-muted-foreground">
              Invited you · not yours to edit until you accept
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            size="xs"
            data-testid={`environments-invitation-review-${invitation.environmentId}`}
            onClick={() => props.onReview(invitation)}
          >
            Review
          </Button>
        </div>
      ))}
    </section>
  );
}

function selectShownLocalItems(
  items: ReadonlyArray<LocalEnvironmentRowItem>,
  isSearching: boolean,
  showMoreLocal: boolean,
): ReadonlyArray<LocalEnvironmentRowItem> {
  if (
    isSearching ||
    showMoreLocal ||
    items.length <= LOCAL_COLLAPSED_THRESHOLD
  ) {
    return items;
  }
  const onlineOnly = items.filter((item) => item.isOnline);
  if (onlineOnly.length > 0 && onlineOnly.length < items.length) {
    return onlineOnly;
  }
  return items.slice(0, LOCAL_COLLAPSED_THRESHOLD);
}

function LocalComputersListSection(props: {
  readonly placed: boolean;
  readonly isSearching: boolean;
  readonly matchingLocal: ReadonlyArray<LocalEnvironmentRowItem>;
  readonly showMoreLocal: boolean;
  readonly onToggleLocal: () => void;
  readonly personalFailed: boolean;
  readonly onRetryPersonalHosts: () => void;
  readonly activeValue: string;
  readonly isRowSelected: (pick: EnvironmentPick) => boolean;
  readonly onPreviewEnvironment: (pick: EnvironmentPick) => void;
  readonly onOpenMoveSheet: (target: MoveSheetTarget) => void;
  readonly onFinishMoving: (hostId: string) => void;
}): ReactNode {
  const showFailed = props.personalFailed && !props.isSearching;
  if (props.matchingLocal.length === 0 && !showFailed) return null;

  const shownLocal = selectShownLocalItems(
    props.matchingLocal,
    props.isSearching,
    props.showMoreLocal,
  );
  const shownIds = new Set(shownLocal.map((item) => item.hostId));
  const hidden = props.matchingLocal.filter(
    (item) => !shownIds.has(item.hostId),
  );
  const remaining = hidden.length;
  const remainingAllOffline = hidden.every((item) => !item.isOnline);
  const folds =
    !props.isSearching &&
    props.matchingLocal.length > LOCAL_COLLAPSED_THRESHOLD;
  let foldLabel = "Show less";
  if (!props.showMoreLocal) {
    foldLabel = remainingAllOffline
      ? `${remaining} offline`
      : `Show ${remaining} more`;
  }

  return (
    <section className="flex min-w-0 flex-col gap-1">
      {!props.placed && (
        <h3 className="px-2 pt-1 font-semibold text-ui-xs tracking-wide text-muted-foreground uppercase">
          {props.matchingLocal.length > 0
            ? `Local · ${props.matchingLocal.length}`
            : "Local"}
        </h3>
      )}
      {shownLocal.map((item) => {
        const localPick: EnvironmentPick = {
          kind: "local",
          hostId: item.hostId,
          hostName: item.name,
        };
        const localVal = environmentPickValue(localPick);
        const verb = localRowVerb(
          item.pickerRow,
          props.onOpenMoveSheet,
          props.onFinishMoving,
        );
        return (
          <EnvironmentListRow
            key={item.hostId}
            testId={`environments-row-local-${item.hostId}`}
            selected={props.isRowSelected(localPick)}
            isActiveEnv={props.activeValue === localVal}
            localLabel={item.localLabel}
            tileKind="local"
            hostIcon={null}
            title={item.name}
            shortId={item.isDuplicateName ? item.shortId : null}
            subtitle={item.subtitle}
            trailingAction={
              verb?.label === "Finish moving" ? (
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  className="@max-[22rem]/env-row:w-full"
                  data-testid={`environments-list-finish-${item.hostId}`}
                  onClick={(event) => {
                    event.stopPropagation();
                    verb.onSelect();
                  }}
                >
                  Finish moving
                </Button>
              ) : null
            }
            onSelect={() => props.onPreviewEnvironment(localPick)}
          />
        );
      })}

      {folds ? (
        <ShowMoreRow
          testId="environments-show-more-local"
          expanded={props.showMoreLocal}
          label={foldLabel}
          onToggle={props.onToggleLocal}
        />
      ) : null}

      {showFailed ? (
        <div
          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/60 bg-foreground/5 px-2.5 py-2 text-ui-xs"
          data-testid="environments-computers-failed"
        >
          <span className="text-muted-foreground">
            Couldn&apos;t load your hosts
          </span>
          <Button
            type="button"
            variant="outline"
            size="xs"
            data-testid="environments-computers-retry"
            onClick={props.onRetryPersonalHosts}
          >
            Try again
          </Button>
        </div>
      ) : null}
    </section>
  );
}

function SearchHostsListSection(props: {
  readonly hosts: ReadonlyArray<EnvironmentHostPreviewItem>;
  readonly detail: EnvironmentsDetailResolution;
  readonly onPreviewHost: (env: EnvironmentPick, hostId: string) => void;
}): ReactNode {
  return (
    <section className="flex min-w-0 flex-col gap-1">
      <h3 className="px-2 pt-1 font-semibold text-ui-xs tracking-wide text-muted-foreground uppercase">
        {`Hosts · ${props.hosts.length}`}
      </h3>
      {props.hosts.slice(0, SEARCH_HOSTS_CAP).map((host) => {
        const selected =
          props.detail.kind === "detail" &&
          props.detail.selectedHost?.hostId === host.hostId &&
          environmentPickValue(props.detail.env) ===
            environmentPickValue(host.environmentPick);
        const whereLabel =
          host.kind === "sandbox"
            ? "Sandbox"
            : (host.platformLabel ?? "Computer");
        return (
          <EnvironmentListRow
            key={`${environmentPickValue(host.environmentPick)}:${host.hostId}`}
            testId={`environments-search-host-${host.hostId}`}
            selected={selected}
            isActiveEnv={false}
            localLabel={host.localLabel}
            tileKind={
              host.environmentPick.kind === "team" ? "team" : "personal"
            }
            hostIcon={host.kind}
            title={host.name}
            shortId={host.isDuplicateName ? host.shortId : null}
            subtitle={`In ${host.environmentLabel} · ${whereLabel}`}
            trailingAction={null}
            onSelect={() =>
              props.onPreviewHost(host.environmentPick, host.hostId)
            }
          />
        );
      })}
      {props.hosts.length > SEARCH_HOSTS_CAP ? (
        <p className="px-2.5 py-1 text-ui-xs text-muted-foreground">
          {`${props.hosts.length - SEARCH_HOSTS_CAP} more · keep typing`}
        </p>
      ) : null}
    </section>
  );
}

function EnvironmentsDetailPane(props: {
  readonly isMobile: boolean;
  readonly onCloseMobileDetail: () => void;
  readonly detail: EnvironmentsDetailResolution;
  readonly activePick: EnvironmentPick;
  readonly teams: ReadonlyArray<TeamEnvironmentRowItem>;
  readonly localById: ReadonlyMap<string, LocalEnvironmentRowItem>;
  readonly inventoryForEnv: (env: ConfigurationPick) => HostInventory;
  readonly onPreviewHost: (host: EnvironmentHostPreviewItem) => void;
  readonly onOpenEnvironmentSettings: (env: ResolvedEnvironmentPick) => void;
  readonly onOpenHostInEnvironment: (
    env: ResolvedEnvironmentPick,
    host: EnvironmentHostPreviewItem,
  ) => void;
  readonly onOpenAllHosts: (env: ResolvedEnvironmentPick) => void;
  readonly onOpenAddHost: () => void;
  readonly onOpenMoveSheet: (target: MoveSheetTarget) => void;
  readonly onFinishMoving: (hostId: string) => void;
}): ReactNode {
  const { detail } = props;
  const created = useCreatedPreview();
  let body: ReactNode = null;
  if (created) {
    body = (
      <h2 className="text-base font-semibold wrap-anywhere">
        {created.owner} / {created.name}
      </h2>
    );
  } else if (detail.kind === "select-result") {
    body = (
      <div
        data-testid="environments-select-result"
        className="flex min-h-32 flex-1 items-center justify-center rounded-lg border border-dashed border-border/60 p-6 text-ui-sm text-muted-foreground"
      >
        Select a result
      </div>
    );
  } else if (detail.kind === "detail") {
    body = (
      <EnvironmentDetailView
        env={detail.env}
        selectedHost={detail.selectedHost}
        activePick={props.activePick}
        teams={props.teams}
        localById={props.localById}
        inventoryForEnv={props.inventoryForEnv}
        onPreviewHost={props.onPreviewHost}
        onOpenEnvironmentSettings={() =>
          props.onOpenEnvironmentSettings(detail.env)
        }
        onOpenHostInEnvironment={(host) =>
          props.onOpenHostInEnvironment(detail.env, host)
        }
        onOpenAllHosts={() => props.onOpenAllHosts(detail.env)}
        onOpenAddHost={props.onOpenAddHost}
        onOpenMoveSheet={props.onOpenMoveSheet}
        onFinishMoving={props.onFinishMoving}
      />
    );
  }

  return (
    <div
      data-testid="environments-detail-pane"
      className={cn(
        "flex min-w-0 flex-1 flex-col gap-5 pb-5 md:min-h-0 md:overflow-y-auto",
        props.isMobile && "p-4",
      )}
    >
      {props.isMobile ? (
        <div>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            data-testid="environments-mobile-back"
            onClick={props.onCloseMobileDetail}
          >
            <ArrowLeft className="size-3.5 shrink-0" aria-hidden />
            Environments
          </Button>
        </div>
      ) : null}
      {body}
    </div>
  );
}

function EnvironmentDetailView(props: {
  readonly env: ResolvedEnvironmentPick;
  readonly selectedHost: EnvironmentHostPreviewItem | null;
  readonly activePick: EnvironmentPick;
  readonly teams: ReadonlyArray<TeamEnvironmentRowItem>;
  readonly localById: ReadonlyMap<string, LocalEnvironmentRowItem>;
  readonly inventoryForEnv: (env: ConfigurationPick) => HostInventory;
  readonly onPreviewHost: (host: EnvironmentHostPreviewItem) => void;
  readonly onOpenEnvironmentSettings: () => void;
  readonly onOpenHostInEnvironment: (host: EnvironmentHostPreviewItem) => void;
  readonly onOpenAllHosts: () => void;
  readonly onOpenAddHost: () => void;
  readonly onOpenMoveSheet: (target: MoveSheetTarget) => void;
  readonly onFinishMoving: (hostId: string) => void;
}): ReactNode {
  const isCurrentEnv =
    props.activePick.kind !== "unresolved" &&
    environmentPickValue(props.activePick) === environmentPickValue(props.env);

  if (props.env.kind === "local") {
    return (
      <LocalEnvironmentDetailView
        env={props.env}
        isCurrentEnv={isCurrentEnv}
        local={props.localById.get(props.env.hostId)}
        onOpenEnvironmentSettings={props.onOpenEnvironmentSettings}
        onOpenMoveSheet={props.onOpenMoveSheet}
        onFinishMoving={props.onFinishMoving}
      />
    );
  }

  return (
    <CloudEnvironmentDetailView
      env={props.env}
      isCurrentEnv={isCurrentEnv}
      selectedHost={props.selectedHost}
      teams={props.teams}
      inventory={props.inventoryForEnv(props.env)}
      onPreviewHost={props.onPreviewHost}
      onOpenEnvironmentSettings={props.onOpenEnvironmentSettings}
      onOpenHostInEnvironment={props.onOpenHostInEnvironment}
      onOpenAllHosts={props.onOpenAllHosts}
      onOpenAddHost={props.onOpenAddHost}
    />
  );
}

function LocalEnvironmentDetailView(props: {
  readonly env: Extract<ResolvedEnvironmentPick, { readonly kind: "local" }>;
  readonly isCurrentEnv: boolean;
  readonly local: LocalEnvironmentRowItem | undefined;
  readonly onOpenEnvironmentSettings: () => void;
  readonly onOpenMoveSheet: (target: MoveSheetTarget) => void;
  readonly onFinishMoving: (hostId: string) => void;
}): ReactNode {
  const { env, local } = props;
  const choose = useLocalMovePicker();
  const settingsCounts = useLocalSettingsCounts(env.hostId);
  const view = buildLocalDetailViewModel(env, local, settingsCounts);
  const verb =
    local === undefined
      ? null
      : localRowVerb(
          local.pickerRow,
          props.onOpenMoveSheet,
          props.onFinishMoving,
        );

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-auto w-max max-w-full items-start gap-3">
          <span
            className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-foreground/8 text-foreground"
            aria-hidden
          >
            <Laptop className="size-5 shrink-0" />
          </span>
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <h2 className="min-w-0 max-w-full font-semibold text-base text-foreground">
                <span className="wrap-anywhere">{view.displayName}</span>
              </h2>
              {view.shortId === null ? null : (
                <span className="shrink-0 font-mono text-ui-xs text-muted-foreground">
                  {view.shortId}
                </span>
              )}
            </div>
            <p
              data-testid="environments-detail-meta"
              className="text-ui-sm text-muted-foreground"
            >
              {view.metaLine}
            </p>
          </div>
        </div>

        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {verb?.label === "Finish moving" ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid={verb.testId}
              onClick={verb.onSelect}
            >
              Finish moving
            </Button>
          ) : (
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid={`environments-move-${env.hostId}`}
              disabled={view.moveButtonDisabled}
              onClick={() =>
                props.onOpenMoveSheet({
                  hostId: env.hostId,
                  hostName: view.displayName,
                })
              }
            >
              {choose && !view.moveButtonDisabled
                ? "Move to…"
                : view.moveButtonLabel}
            </Button>
          )}

          {props.isCurrentEnv ? (
            <CurrentEnvironmentBadge />
          ) : (
            <OverflowButtonTooltip label={localOpenSettingsLabel(view)}>
              <Button
                type="button"
                size="sm"
                data-testid="environments-open-settings"
                disabled={view.openSettingsDisabled}
                onClick={props.onOpenEnvironmentSettings}
                className="max-w-[min(100%,18rem)] min-w-0"
              >
                <span className="min-w-0 truncate">
                  {localOpenSettingsLabel(view)}
                </span>
              </Button>
            </OverflowButtonTooltip>
          )}
        </div>
      </div>
    </div>
  );
}

function CloudEnvironmentDetailView(props: {
  readonly env: Extract<
    ResolvedEnvironmentPick,
    { readonly kind: "personal" | "team" }
  >;
  readonly isCurrentEnv: boolean;
  readonly selectedHost: EnvironmentHostPreviewItem | null;
  readonly teams: ReadonlyArray<TeamEnvironmentRowItem>;
  readonly inventory: HostInventory;
  readonly onPreviewHost: (host: EnvironmentHostPreviewItem) => void;
  readonly onOpenEnvironmentSettings: () => void;
  readonly onOpenHostInEnvironment: (host: EnvironmentHostPreviewItem) => void;
  readonly onOpenAllHosts: () => void;
  readonly onOpenAddHost: () => void;
}): ReactNode {
  const { env, selectedHost, inventory } = props;
  const { hosts } = inventory;

  const team =
    env.kind === "team"
      ? props.teams.find((entry) => entry.environmentId === env.environmentId)
      : undefined;
  const picker = use(SettingsDirectoryContext);
  const selectedHome = picker?.groups
    .flatMap((group) => group.choices)
    .find(
      (home) =>
        environmentPickValue(configurationForHome(home)) ===
        environmentPickValue(env),
    );
  const { envName: fallbackName, metaLine } = buildCloudDetailMetaLine({
    env,
    team,
    hosts: inventory.hasExactCount ? hosts : undefined,
    memberCount: team?.memberCount ?? null,
  });

  if (
    env.kind === "team" &&
    picker?.groups.some((group) =>
      group.outside?.some((row) => row.environmentId === env.environmentId),
    )
  )
    return null;
  const envName = selectedHome ? environmentLabel(selectedHome) : fallbackName;
  const selectedHostId = selectedHost === null ? null : selectedHost.hostId;
  const previewHosts = sortPreviewHosts(hosts, selectedHostId).slice(
    0,
    DETAIL_HOSTS_PREVIEW_CAP,
  );

  return (
    <div className="flex min-w-0 flex-col gap-5">
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-[min(100%,10rem)] flex-[1_1_12rem] items-start gap-3">
          <span
            className={cn(
              "flex size-10 shrink-0 items-center justify-center rounded-lg",
              env.kind === "team"
                ? "bg-info/15 text-info-foreground"
                : "bg-primary/12 text-primary",
            )}
            aria-hidden
          >
            <CloudDetailTileIcon kind={env.kind} />
          </span>
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <h2 className="min-w-0 max-w-full font-semibold text-base text-foreground">
              <TruncatedTextWithTooltip
                text={envName}
                className="block min-w-0 truncate"
              />
            </h2>
            <p
              data-testid="environments-detail-meta"
              className="text-ui-sm text-muted-foreground"
            >
              {metaLine}
            </p>
          </div>
        </div>
        <div className="flex max-w-full min-w-0 flex-wrap items-center gap-2">
          <CloudDetailPrimaryAction
            envName={envName}
            isCurrentEnv={props.isCurrentEnv}
            selectedHost={selectedHost}
            onOpenEnvironmentSettings={props.onOpenEnvironmentSettings}
            onOpenHostInEnvironment={props.onOpenHostInEnvironment}
          />
        </div>
      </div>

      {hosts.length > 0 ? (
        <CloudHostsPreviewSection
          envName={envName}
          isCurrentEnv={props.isCurrentEnv}
          knownHostCount={hosts.length}
          hasExactCount={inventory.hasExactCount}
          previewHosts={previewHosts}
          selectedHostId={selectedHostId}
          onPreviewHost={props.onPreviewHost}
          onOpenAllHosts={props.onOpenAllHosts}
        />
      ) : (
        <CloudHostsNotice
          inventory={inventory}
          onOpenAddHost={props.onOpenAddHost}
        />
      )}
    </div>
  );
}

function CloudHostsNotice(props: {
  readonly inventory: HostInventory;
  readonly onOpenAddHost: () => void;
}): ReactNode {
  const { inventory } = props;
  if (inventory.state === "loading") {
    return (
      <p role="status" className="text-ui-sm text-muted-foreground">
        Loading hosts…
      </p>
    );
  }
  if (inventory.state === "failed") {
    return (
      <div className="flex items-center justify-between gap-2 text-ui-sm text-muted-foreground">
        <span role="status">Couldn&apos;t load hosts</span>
        <Button
          type="button"
          variant="outline"
          size="xs"
          onClick={inventory.retry}
        >
          Try again
        </Button>
      </div>
    );
  }
  return (
    <div
      data-testid={
        inventory.hasExactCount ? "environments-no-hosts" : undefined
      }
      className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-lg border border-border/60 bg-foreground/5 px-3.5 py-3 text-ui-sm"
    >
      <span className="flex min-w-0 items-center gap-2 text-muted-foreground">
        <Monitor className="size-4 shrink-0" aria-hidden />
        <span>{inventory.hasExactCount ? "No hosts yet" : "Hosts"}</span>
      </span>
      <Button
        type="button"
        variant="outline"
        size="xs"
        data-testid="environments-add-host"
        onClick={props.onOpenAddHost}
      >
        <Plus className="size-3.5 shrink-0" aria-hidden />
        Add a host
      </Button>
    </div>
  );
}

function CurrentEnvironmentBadge(): ReactNode {
  return (
    <Badge variant="secondary" data-testid="environments-current-badge">
      <Check className="size-3 shrink-0" aria-hidden />
      Current
    </Badge>
  );
}

function CloudDetailPrimaryAction(props: {
  readonly envName: string;
  readonly isCurrentEnv: boolean;
  readonly selectedHost: EnvironmentHostPreviewItem | null;
  readonly onOpenEnvironmentSettings: () => void;
  readonly onOpenHostInEnvironment: (host: EnvironmentHostPreviewItem) => void;
}): ReactNode {
  const { selectedHost } = props;
  if (selectedHost !== null) {
    const label = props.isCurrentEnv
      ? `Open ${formatHostDisplayName(selectedHost)}`
      : `Open ${formatHostDisplayName(selectedHost)} in ${props.envName}`;
    return (
      <OverflowButtonTooltip label={label}>
        <Button
          type="button"
          size="sm"
          data-testid="environments-open-host"
          onClick={() => props.onOpenHostInEnvironment(selectedHost)}
          className="max-w-[min(100%,18rem)] min-w-0"
        >
          <span className="min-w-0 truncate">{label}</span>
        </Button>
      </OverflowButtonTooltip>
    );
  }
  if (props.isCurrentEnv) {
    return <CurrentEnvironmentBadge />;
  }
  const envSettingsLabel = `Open ${props.envName}'s settings`;
  return (
    <OverflowButtonTooltip label={envSettingsLabel}>
      <Button
        type="button"
        size="sm"
        data-testid="environments-open-settings"
        onClick={props.onOpenEnvironmentSettings}
        className="max-w-[min(100%,18rem)] min-w-0"
      >
        <span className="min-w-0 truncate">{envSettingsLabel}</span>
      </Button>
    </OverflowButtonTooltip>
  );
}

function CloudHostsPreviewSection(props: {
  readonly envName: string;
  readonly isCurrentEnv: boolean;
  readonly knownHostCount: number;
  readonly hasExactCount: boolean;
  readonly previewHosts: ReadonlyArray<EnvironmentHostPreviewItem>;
  readonly selectedHostId: string | null;
  readonly onPreviewHost: (host: EnvironmentHostPreviewItem) => void;
  readonly onOpenAllHosts: () => void;
}): ReactNode {
  const hostsLabel = props.hasExactCount
    ? `${props.knownHostCount} hosts`
    : "hosts";
  const allLabel = props.isCurrentEnv
    ? `All ${hostsLabel}`
    : `Open ${props.envName}'s ${hostsLabel}`;
  return (
    <section
      data-testid="environments-hosts-preview"
      className="flex min-w-0 flex-col gap-2"
    >
      <div className="flex min-w-0 items-center justify-between gap-2">
        <h3 className="font-semibold text-ui-xs tracking-wide text-muted-foreground uppercase">
          Hosts
        </h3>
        {props.knownHostCount > props.previewHosts.length ? (
          <OverflowButtonTooltip label={allLabel}>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              data-testid="environments-all-hosts"
              onClick={props.onOpenAllHosts}
              className="max-w-[min(100%,16rem)] min-w-0"
            >
              <span className="min-w-0 truncate">{allLabel}</span>
              <ChevronRight className="size-3.5 shrink-0" aria-hidden />
            </Button>
          </OverflowButtonTooltip>
        ) : null}
      </div>

      <div className="flex min-w-0 flex-col divide-y divide-border/60 overflow-hidden rounded-lg border border-border/60 bg-foreground/5">
        {props.previewHosts.map((host) => {
          const picked = props.selectedHostId === host.hostId;
          const stateText = previewTrailingStateText(host);
          return (
            <button
              key={host.hostId}
              type="button"
              data-testid={`environments-preview-host-${host.hostId}`}
              aria-pressed={picked}
              onClick={() => props.onPreviewHost(host)}
              className={cn(
                "flex min-w-0 items-center gap-2.5 px-3 py-2 text-left text-ui-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
                picked
                  ? "bg-accent text-accent-foreground"
                  : "hover:bg-accent/50",
              )}
            >
              <span
                className={cn(
                  "size-2 shrink-0 rounded-full",
                  previewDotClass(host.status),
                )}
                aria-hidden
              />
              <HostKindIcon kind={host.kind} />
              <TruncatedTextWithTooltip
                text={host.name}
                className="min-w-0 flex-1 truncate font-medium text-foreground"
              />
              <span className="flex shrink-0 items-center gap-1.5 text-ui-xs text-muted-foreground">
                {host.isDuplicateName ? (
                  <span className="font-mono">{host.shortId}</span>
                ) : null}
                {stateText === null ? null : <span>{stateText}</span>}
                {host.canUpdate ? (
                  <CircleArrowUp
                    className="size-3.5 shrink-0 text-info"
                    aria-label="Update available"
                  />
                ) : null}
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type {
  EnvironmentHostRecordV11,
  EnvironmentInvitation,
} from "@traycer/protocol/host/environment/contracts";
import {
  ArrowLeft,
  Check,
  ChevronDown,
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
import { useHostsRunningPersonal } from "@/components/settings/environment/use-hosts-running-configuration";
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
import { InviteAcceptDialog } from "@/components/settings/members/invite-accept-dialog";
import { SettingsMasterDetail } from "@/components/settings/settings-master-detail";
import { SettingsPanelShell } from "@/components/settings/settings-panel-shell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { StartTruncatedText } from "@/components/ui/start-truncated-text";
import { useEnvironmentHostLists } from "@/hooks/environment/use-environment-host-lists-query";
import { useEnvironmentInvitationsQuery } from "@/hooks/environment/use-environment-invitations";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { useEnvironmentMembersList } from "@/hooks/environment/use-environment-members-list";
import { useEnvironmentStatusPlacementLists } from "@/hooks/environment/use-environment-status-lifecycle";
import { refreshEnvironmentHostLists } from "@/hooks/environment/environment-host-list-key";
import { useRereadEnvironmentListOnFocus } from "@/hooks/environment/use-reread-environment-list-on-focus";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { resolvePlatformBaseUrl } from "@/lib/auth/platform-base-url";
import type { LinkClickEvent } from "@/lib/links/open-link";
import {
  environmentPickValue,
  PERSONAL_PICK,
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
import {
  useMoveSheetStore,
  type MoveSheetTarget,
} from "@/stores/settings/move-sheet-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";
import { ENVIRONMENTS } from "./environments.definitions";
import {
  buildCloudDetailMetaLine,
  buildLocalDetailViewModel,
  buildShortHostIds,
  DETAIL_HOSTS_PREVIEW_CAP,
  environmentMatchesSearch,
  formatHostDisplayName,
  formatHostsCountWord,
  formatLocalRowSubtitle,
  formatTeamRoleLabel,
  hostMatchesSearch,
  LOCAL_COLLAPSED_THRESHOLD,
  localRowVerb,
  resolveEnvironmentsDetail,
  resolveTargetSectionForEnvironmentSwitch,
  resolveThisMacEnvironment,
  SEARCH_HOSTS_CAP,
  sortPreviewHosts,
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

function previewSandboxStatus(
  sbState: string | null,
  recordReachable: boolean,
): {
  readonly status: "awake" | "suspended" | "offline";
  readonly statusLabel: string;
} {
  if (
    sbState === "awake" ||
    sbState === "creating" ||
    sbState === "resuming" ||
    sbState === "starting"
  ) {
    return { status: "awake", statusLabel: "Awake" };
  }
  if (sbState === "suspended" || sbState === "suspending") {
    return { status: "suspended", statusLabel: "Suspended" };
  }
  if (sbState === null && recordReachable) {
    return { status: "awake", statusLabel: "Awake" };
  }
  return { status: "offline", statusLabel: "Offline" };
}

function previewHostStatus(
  scopeHost: HostScopeOption | undefined,
  recordReachable: boolean,
  isSandbox: boolean,
): {
  readonly status: "online" | "offline" | "awake" | "suspended";
  readonly statusLabel: string;
} {
  if (isSandbox) {
    return previewSandboxStatus(
      scopeHost?.sandbox?.state ?? null,
      recordReachable,
    );
  }
  const online =
    scopeHost !== undefined ? isScopeHostOnline(scopeHost) : recordReachable;
  return online
    ? { status: "online", statusLabel: "Online" }
    : { status: "offline", statusLabel: "Offline" };
}

function formatPageSubtitle(thisMac: ThisMacEnvironmentInfo | null): string {
  if (thisMac === null) return ENVIRONMENTS.page.description;
  if (thisMac.pick.kind === "local") {
    return `This Mac (${thisMac.hostName}) is a local environment`;
  }
  return `This Mac (${thisMac.hostName}) is in ${thisMac.envLabel}`;
}

function EnvironmentRowIcon(props: {
  readonly tileKind: "personal" | "team" | "local";
  readonly hostIcon: "computer" | "sandbox" | null;
}): ReactNode {
  if (props.hostIcon === "sandbox") {
    return <Server className="size-4 shrink-0" />;
  }
  if (props.hostIcon === "computer") {
    return <Monitor className="size-4 shrink-0" />;
  }
  if (props.tileKind === "local") {
    return <Laptop className="size-4 shrink-0" />;
  }
  if (props.tileKind === "team") {
    return <Users className="size-4 shrink-0" />;
  }
  return <Cloud className="size-4 shrink-0" />;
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

function listRowTileClass(tileKind: "personal" | "team" | "local"): string {
  if (tileKind === "local") return "bg-foreground/8 text-foreground";
  if (tileKind === "team") return "bg-info/15 text-info-foreground";
  return "bg-primary/12 text-primary";
}

function previewDotClass(status: EnvironmentHostPreviewItem["status"]): string {
  if (status === "online" || status === "awake") return "bg-success";
  if (status === "suspended") return "bg-warning";
  return "bg-muted-foreground/40";
}

function previewTrailingStateText(
  host: EnvironmentHostPreviewItem,
): string | null {
  if (host.isThisMac) return "This Mac";
  if (host.kind === "sandbox") return host.statusLabel;
  if (host.status === "offline") return "Offline";
  return null;
}

interface EnvironmentsFleetData {
  readonly teams: ReadonlyArray<TeamEnvironmentRowItem>;
  readonly teamLabelById: ReadonlyMap<string, string>;
  readonly personalHosts: ReadonlyArray<EnvironmentHostPreviewItem>;
  readonly teamHostsById: ReadonlyMap<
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
  readonly personalRunningHosts: ReadonlyArray<{
    readonly hostId: string;
    readonly name: string;
    readonly kind: "personal" | "sandbox";
    readonly isThisComputer: boolean;
  }>;
  readonly rawEnvironments:
    | ReadonlyArray<{
        readonly environmentId: string;
        readonly label: string;
        readonly ownerKind: "user" | "organization";
        readonly effectiveRole: "owner" | "admin" | "editor" | "viewer";
        readonly hostCount: number;
      }>
    | undefined;
}): EnvironmentsFleetData {
  const { globalScope, status, personalRunningHosts, rawEnvironments } = input;

  const scopeByHostId = useMemo(() => {
    const map = new Map<string, HostScopeOption>();
    for (const host of globalScope.hosts) {
      map.set(host.hostId, host);
    }
    return map;
  }, [globalScope.hosts]);

  const teams: readonly TeamEnvironmentRowItem[] = useMemo(() => {
    const entries = rawEnvironments ?? [];
    return entries
      .filter((entry) => entry.ownerKind === "organization")
      .map((entry) => ({
        environmentId: entry.environmentId,
        label: entry.label,
        effectiveRole: entry.effectiveRole,
        hostCount: entry.hostCount,
      }));
  }, [rawEnvironments]);

  const teamLabelById = useMemo(() => {
    const map = new Map<string, string>();
    for (const team of teams) {
      map.set(team.environmentId, team.label);
    }
    return map;
  }, [teams]);

  const teamIds = useMemo(
    () => teams.map((team) => team.environmentId),
    [teams],
  );
  const teamHostLists = useEnvironmentHostLists(teamIds, teamIds.length > 0);

  const shortIds = useMemo(() => {
    const allHosts: Array<{ readonly hostId: string; readonly name: string }> =
      [];
    const seen = new Set<string>();
    for (const host of personalRunningHosts) {
      if (seen.has(host.hostId)) continue;
      seen.add(host.hostId);
      allHosts.push({ hostId: host.hostId, name: host.name });
    }
    for (const team of teams) {
      const rows =
        teamHostLists.hostsByEnvironmentId.get(team.environmentId) ?? [];
      for (const row of rows) {
        if (seen.has(row.hostId)) continue;
        seen.add(row.hostId);
        const scopeHost = scopeByHostId.get(row.hostId);
        allHosts.push({
          hostId: row.hostId,
          name: scopeHost?.name ?? row.hostLabel ?? row.hostId,
        });
      }
    }
    for (const row of status.picker.localRows) {
      if (seen.has(row.hostId)) continue;
      seen.add(row.hostId);
      allHosts.push({ hostId: row.hostId, name: row.name });
    }
    return buildShortHostIds(allHosts);
  }, [
    personalRunningHosts,
    scopeByHostId,
    status.picker.localRows,
    teamHostLists.hostsByEnvironmentId,
    teams,
  ]);

  const personalHosts: readonly EnvironmentHostPreviewItem[] = useMemo(
    () =>
      personalRunningHosts.map((host) => {
        const scopeHost = scopeByHostId.get(host.hostId);
        const isSandbox =
          host.kind === "sandbox" ||
          (scopeHost !== undefined && scopeHost.sandbox !== null);
        const { status: st, statusLabel } = previewHostStatus(
          scopeHost,
          true,
          isSandbox,
        );
        const idInfo = shortIds.get(host.hostId) ?? {
          shortId: host.hostId.slice(0, 4),
          isDuplicateName: false,
        };
        return {
          hostId: host.hostId,
          name: host.name,
          shortId: idInfo.shortId,
          isDuplicateName: idInfo.isDuplicateName,
          kind: isSandbox ? "sandbox" : "computer",
          platformLabel: formatPlatform(scopeHost?.platform ?? null),
          isThisMac:
            host.isThisComputer || (scopeHost?.isLocalMachine ?? false),
          status: st,
          statusLabel,
          canUpdate: scopeHost?.updateState === "available" && st !== "offline",
          environmentPick: PERSONAL_PICK,
          environmentLabel: "Personal",
        };
      }),
    [personalRunningHosts, scopeByHostId, shortIds],
  );

  const teamHostsById = useMemo(() => {
    const map = new Map<string, readonly EnvironmentHostPreviewItem[]>();
    for (const team of teams) {
      const records: ReadonlyArray<EnvironmentHostRecordV11> =
        teamHostLists.hostsByEnvironmentId.get(team.environmentId) ?? [];
      const teamPick: EnvironmentPick = {
        kind: "team",
        environmentId: team.environmentId,
      };
      const items: EnvironmentHostPreviewItem[] = records.map((record) => {
        const scopeHost = scopeByHostId.get(record.hostId);
        const isSandbox =
          record.kind === "sandbox" ||
          (scopeHost !== undefined && scopeHost.sandbox !== null);
        const { status: st, statusLabel } = previewHostStatus(
          scopeHost,
          record.reachable,
          isSandbox,
        );
        const name = scopeHost?.name ?? record.hostLabel ?? record.hostId;
        const idInfo = shortIds.get(record.hostId) ?? {
          shortId: record.hostId.slice(0, 4),
          isDuplicateName: false,
        };
        return {
          hostId: record.hostId,
          name,
          shortId: idInfo.shortId,
          isDuplicateName: idInfo.isDuplicateName,
          kind: isSandbox ? "sandbox" : "computer",
          platformLabel: formatPlatform(
            scopeHost?.platform ?? record.hostPlatform,
          ),
          isThisMac: scopeHost?.isLocalMachine ?? false,
          status: st,
          statusLabel,
          canUpdate: scopeHost?.updateState === "available" && st !== "offline",
          environmentPick: teamPick,
          environmentLabel: team.label,
        };
      });
      map.set(team.environmentId, items);
    }
    return map;
  }, [scopeByHostId, shortIds, teamHostLists.hostsByEnvironmentId, teams]);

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
        isThisMac: scopeHost?.isLocalMachine ?? false,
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
      (left, right) => Number(right.isThisMac) - Number(left.isThisMac),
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
        teamLabelById,
      }),
    [globalScope, status, teamLabelById],
  );

  return {
    teams,
    teamLabelById,
    personalHosts,
    teamHostsById,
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

/**
 * Settings ▸ Environments: two-pane master-detail environment switcher and
 * preview surface. Selecting any row or typing in search is strictly
 * preview-only — the active edited environment never changes until the person
 * presses an explicit `Open …` action button.
 */
export function EnvironmentsPage(): ReactNode {
  useEnvironmentsPageLifecycle();
  const queryClient = useQueryClient();
  useEffect(() => {
    refreshEnvironmentHostLists(queryClient);
  }, [queryClient]);
  useEnvironmentStatusPlacementLists();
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
  const explicitSearchPick = useEnvironmentsPageStore(
    (state) => state.explicitSearchPick,
  );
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
  const openMoveSheet = useMoveSheetStore((state) => state.openSheet);
  const openCreateTeam = useDashboardPageOpener(
    (signInUrl) =>
      `${resolvePlatformBaseUrl(signInUrl)}/settings?create-team=1`,
  );

  const [reviewingInvitation, setReviewingInvitation] =
    useState<EnvironmentInvitation | null>(null);

  const fleet = useEnvironmentsFleetData({
    globalScope,
    status,
    personalRunningHosts: personalRunning.hosts,
    rawEnvironments: envListQuery.data?.environments,
  });

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const matchingCloudHosts = useMemo(() => {
    if (normalizedQuery.length === 0) return [];
    const hits: EnvironmentHostPreviewItem[] = [];
    for (const host of fleet.personalHosts) {
      if (hostMatchesSearch(host, normalizedQuery)) hits.push(host);
    }
    for (const team of fleet.teams) {
      const rows = fleet.teamHostsById.get(team.environmentId) ?? [];
      for (const host of rows) {
        if (hostMatchesSearch(host, normalizedQuery)) hits.push(host);
      }
    }
    return hits;
  }, [fleet.personalHosts, fleet.teamHostsById, fleet.teams, normalizedQuery]);

  const personalMatches = environmentMatchesSearch({
    pick: PERSONAL_PICK,
    teamLabelById: fleet.teamLabelById,
    localById: fleet.localById,
    normalizedQuery,
  });
  const matchingTeams = fleet.teams.filter((team) =>
    environmentMatchesSearch({
      pick: { kind: "team", environmentId: team.environmentId },
      teamLabelById: fleet.teamLabelById,
      localById: fleet.localById,
      normalizedQuery,
    }),
  );
  const matchingLocal = fleet.localItems.filter((item) =>
    hostMatchesSearch(item, normalizedQuery),
  );
  const anySearchMatch =
    personalMatches ||
    matchingTeams.length > 0 ||
    matchingLocal.length > 0 ||
    matchingCloudHosts.length > 0;

  const hostsForEnv = (
    env: ResolvedEnvironmentPick,
  ): ReadonlyArray<EnvironmentHostPreviewItem> => {
    if (env.kind === "personal") return fleet.personalHosts;
    if (env.kind === "team") {
      return fleet.teamHostsById.get(env.environmentId) ?? [];
    }
    return [];
  };

  const detail = resolveEnvironmentsDetail({
    activePick,
    selectedEnv,
    selectedHostId,
    explicitSearchPick,
    normalizedQuery,
    anySearchMatch,
    teamLabelById: fleet.teamLabelById,
    localById: fleet.localById,
    hostsForEnv,
  });

  const openHostOverview = (hostId: string): void => {
    carryViewedHostIntoSettingsScope(hostId);
    navigateToSettingsSection("host");
  };

  const handleOpenEnvironmentSettings = (
    targetEnv: ResolvedEnvironmentPick,
  ): void => {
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
    const envVal = environmentPickValue(targetEnv);
    useSettingsHostScopeStore.setState((state) => ({
      hostByEnvironment: {
        ...state.hostByEnvironment,
        [envVal]: { hostId: host.hostId, name: host.name },
      },
    }));
    if (environmentPickValue(activePick) !== envVal) {
      setPick(targetEnv);
    }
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
      searchQuery={searchQuery}
      onSearchQueryChange={setSearchQuery}
      isSearching={normalizedQuery.length > 0}
      anySearchMatch={anySearchMatch}
      personalMatches={personalMatches}
      personalReady={personalRunning.state === "ready"}
      personalFailed={personalRunning.state === "failed"}
      onRetryPersonalHosts={personalRunning.retry}
      personalHostCount={fleet.personalHosts.length}
      matchingTeams={matchingTeams}
      showMoreTeams={showMoreTeams}
      onExpandTeams={() => setShowMoreTeams(true)}
      teamHostsById={fleet.teamHostsById}
      envListQuery={envListQuery}
      invitationsQuery={invitationsQuery}
      openCreateTeam={openCreateTeam}
      onReviewInvitation={setReviewingInvitation}
      matchingLocal={matchingLocal}
      showMoreLocal={showMoreLocal}
      onExpandLocal={() => setShowMoreLocal(true)}
      matchingCloudHosts={matchingCloudHosts}
      activePick={activePick}
      thisMac={fleet.thisMac}
      detail={detail}
      onPreviewEnvironment={previewEnvironment}
      onPreviewHost={previewHost}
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
      hostsForEnv={hostsForEnv}
      onPreviewHost={previewHost}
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
      <SettingsPanelShell
        title={ENVIRONMENTS.page.label}
        description={
          <span data-testid="environments-page-subtitle">
            {formatPageSubtitle(fleet.thisMac)}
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
      railLabel="Environments"
      mobileSelect={null}
      rail={props.leftListPane}
    >
      {props.rightDetailPane}
    </SettingsMasterDetail>
  );
}

interface QueryStatusHandle {
  readonly isError: boolean;
  readonly isPending: boolean;
  readonly isEnabled: boolean;
  readonly isFetching: boolean;
  readonly refetch: () => Promise<unknown>;
}

function EnvironmentsListPane(props: {
  readonly searchQuery: string;
  readonly onSearchQueryChange: (value: string) => void;
  readonly isSearching: boolean;
  readonly anySearchMatch: boolean;
  readonly personalMatches: boolean;
  readonly personalReady: boolean;
  readonly personalFailed: boolean;
  readonly onRetryPersonalHosts: () => void;
  readonly personalHostCount: number;
  readonly matchingTeams: ReadonlyArray<TeamEnvironmentRowItem>;
  readonly showMoreTeams: boolean;
  readonly onExpandTeams: () => void;
  readonly teamHostsById: ReadonlyMap<
    string,
    ReadonlyArray<EnvironmentHostPreviewItem>
  >;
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
  readonly onExpandLocal: () => void;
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
  const activeValue = environmentPickValue(
    props.activePick.kind === "unresolved" ? PERSONAL_PICK : props.activePick,
  );
  const thisMacValue =
    props.thisMac === null ? null : environmentPickValue(props.thisMac.pick);
  const isRowSelected = (rowPick: EnvironmentPick): boolean => {
    if (props.detail.kind !== "detail" || props.detail.selectedHost !== null) {
      return false;
    }
    return (
      environmentPickValue(props.detail.env) === environmentPickValue(rowPick)
    );
  };
  const invitations = props.invitationsQuery.data?.invitations ?? [];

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
        {props.personalMatches ? (
          <EnvironmentListRow
            testId="environments-row-personal"
            selected={isRowSelected(PERSONAL_PICK)}
            isActiveEnv={activeValue === environmentPickValue(PERSONAL_PICK)}
            isThisMac={thisMacValue === environmentPickValue(PERSONAL_PICK)}
            tileKind="personal"
            hostIcon={null}
            title="Personal"
            shortId={null}
            subtitle={
              props.personalReady
                ? `Cloud · ${formatHostsCountWord(props.personalHostCount)}`
                : "Cloud"
            }
            trailingAction={null}
            onSelect={() => props.onPreviewEnvironment(PERSONAL_PICK)}
          />
        ) : null}

        <TeamsListSection
          isSearching={props.isSearching}
          matchingTeams={props.matchingTeams}
          showMoreTeams={props.showMoreTeams}
          onExpandTeams={props.onExpandTeams}
          teamHostsById={props.teamHostsById}
          envListQuery={props.envListQuery}
          invitationsQuery={props.invitationsQuery}
          openCreateTeam={props.openCreateTeam}
          activeValue={activeValue}
          thisMacValue={thisMacValue}
          isRowSelected={isRowSelected}
          onPreviewEnvironment={props.onPreviewEnvironment}
          onOpenAddHost={props.onOpenAddHost}
        />

        {invitations.length > 0 && !props.isSearching ? (
          <InvitationsListSection
            invitations={invitations}
            onReview={props.onReviewInvitation}
          />
        ) : null}

        <LocalComputersListSection
          isSearching={props.isSearching}
          matchingLocal={props.matchingLocal}
          showMoreLocal={props.showMoreLocal}
          onExpandLocal={props.onExpandLocal}
          personalFailed={props.personalFailed}
          onRetryPersonalHosts={props.onRetryPersonalHosts}
          activeValue={activeValue}
          thisMacValue={thisMacValue}
          isRowSelected={isRowSelected}
          onPreviewEnvironment={props.onPreviewEnvironment}
          onOpenMoveSheet={props.onOpenMoveSheet}
          onFinishMoving={props.onFinishMoving}
        />

        {props.matchingCloudHosts.length > 0 ? (
          <SearchHostsListSection
            hosts={props.matchingCloudHosts}
            detail={props.detail}
            onPreviewHost={props.onPreviewHost}
          />
        ) : null}

        {props.isSearching && !props.anySearchMatch ? (
          <p
            data-testid="environments-no-matches"
            className="px-2.5 py-3 text-ui-xs text-muted-foreground"
          >
            No environment or host matches
          </p>
        ) : null}
      </div>
    </div>
  );
}

function TeamsListSection(props: {
  readonly isSearching: boolean;
  readonly matchingTeams: ReadonlyArray<TeamEnvironmentRowItem>;
  readonly showMoreTeams: boolean;
  readonly onExpandTeams: () => void;
  readonly teamHostsById: ReadonlyMap<
    string,
    ReadonlyArray<EnvironmentHostPreviewItem>
  >;
  readonly envListQuery: QueryStatusHandle;
  readonly invitationsQuery: QueryStatusHandle;
  readonly openCreateTeam: ((event: LinkClickEvent) => void) | null;
  readonly activeValue: string;
  readonly thisMacValue: string | null;
  readonly isRowSelected: (pick: EnvironmentPick) => boolean;
  readonly onPreviewEnvironment: (pick: EnvironmentPick) => void;
  readonly onOpenAddHost: () => void;
}): ReactNode {
  const results = [props.envListQuery, props.invitationsQuery];
  const unread = results.filter(
    (result) => result.isError || (result.isPending && !result.isEnabled),
  );
  const loading = results.some(
    (result) => result.isPending && result.isEnabled,
  );
  const visible = props.isSearching
    ? props.matchingTeams.length > 0
    : props.matchingTeams.length > 0 ||
      loading ||
      unread.length > 0 ||
      props.openCreateTeam !== null;
  if (!visible) return null;

  const shownTeams =
    props.isSearching ||
    props.showMoreTeams ||
    props.matchingTeams.length <= TEAMS_COLLAPSED_THRESHOLD
      ? props.matchingTeams
      : props.matchingTeams.slice(0, TEAMS_COLLAPSED_COUNT);

  return (
    <section className="flex min-w-0 flex-col gap-1">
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

      {shownTeams.map((team) => {
        const teamPick: EnvironmentPick = {
          kind: "team",
          environmentId: team.environmentId,
        };
        const teamVal = environmentPickValue(teamPick);
        const answered = props.teamHostsById.get(team.environmentId);
        const hostCount =
          answered === undefined ? team.hostCount : answered.length;
        return (
          <EnvironmentListRow
            key={team.environmentId}
            testId={`environments-row-team-${team.environmentId}`}
            selected={props.isRowSelected(teamPick)}
            isActiveEnv={props.activeValue === teamVal}
            isThisMac={props.thisMacValue === teamVal}
            tileKind="team"
            hostIcon={null}
            title={team.label}
            shortId={null}
            subtitle={`${formatTeamRoleLabel(team.effectiveRole)} · ${formatHostsCountWord(hostCount)}`}
            trailingAction={null}
            onSelect={() => props.onPreviewEnvironment(teamPick)}
          />
        );
      })}

      {shownTeams.length < props.matchingTeams.length ? (
        <button
          type="button"
          data-testid="environments-show-more-teams"
          onClick={props.onExpandTeams}
          className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-left text-ui-xs font-medium text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground"
        >
          <ChevronDown className="size-3.5 shrink-0" aria-hidden />
          <span>{`${props.matchingTeams.length - shownTeams.length} more teams`}</span>
        </button>
      ) : null}
    </section>
  );
}

function TeamsUnreadNotice(props: {
  readonly unread: ReadonlyArray<QueryStatusHandle>;
  readonly onOpenAddHost: () => void;
}): ReactNode {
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
          disabled={props.unread.some((result) => result.isFetching)}
          onClick={() => {
            for (const result of props.unread) {
              void result.refetch();
            }
          }}
        >
          Try again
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
            <StartTruncatedText className="block min-w-0 truncate text-ui-sm font-medium text-foreground">
              {invitation.teamName}
            </StartTruncatedText>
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
  readonly isSearching: boolean;
  readonly matchingLocal: ReadonlyArray<LocalEnvironmentRowItem>;
  readonly showMoreLocal: boolean;
  readonly onExpandLocal: () => void;
  readonly personalFailed: boolean;
  readonly onRetryPersonalHosts: () => void;
  readonly activeValue: string;
  readonly thisMacValue: string | null;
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
  const remaining = props.matchingLocal.length - shownLocal.length;
  const remainingAllOffline = props.matchingLocal
    .slice(shownLocal.length)
    .every((item) => !item.isOnline);

  return (
    <section className="flex min-w-0 flex-col gap-1">
      <h3 className="px-2 pt-1 font-semibold text-ui-xs tracking-wide text-muted-foreground uppercase">
        {props.matchingLocal.length > 0
          ? `Local · ${props.matchingLocal.length}`
          : "Local"}
      </h3>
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
            isThisMac={props.thisMacValue === localVal}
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

      {remaining > 0 ? (
        <button
          type="button"
          data-testid="environments-show-more-local"
          onClick={props.onExpandLocal}
          className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-left text-ui-xs font-medium text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground"
        >
          <ChevronDown className="size-3.5 shrink-0" aria-hidden />
          <span>
            {remainingAllOffline
              ? `${remaining} offline`
              : `Show ${remaining} more`}
          </span>
        </button>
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
            isThisMac={host.isThisMac}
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
  readonly hostsForEnv: (
    env: ResolvedEnvironmentPick,
  ) => ReadonlyArray<EnvironmentHostPreviewItem>;
  readonly onPreviewHost: (env: EnvironmentPick, hostId: string) => void;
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
  let body: ReactNode = null;
  if (detail.kind === "select-result") {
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
        hosts={props.hostsForEnv(detail.env)}
        onPreviewHost={(hostId) => props.onPreviewHost(detail.env, hostId)}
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

function EnvironmentListRow(props: {
  readonly testId: string;
  readonly selected: boolean;
  readonly isActiveEnv: boolean;
  readonly isThisMac: boolean;
  readonly tileKind: "personal" | "team" | "local";
  readonly hostIcon: "computer" | "sandbox" | null;
  readonly title: string;
  readonly shortId: string | null;
  readonly subtitle: string;
  readonly trailingAction: ReactNode;
  readonly onSelect: () => void;
}): ReactNode {
  const tileClass = cn(
    "flex size-7 shrink-0 items-center justify-center rounded-md",
    listRowTileClass(props.tileKind),
  );
  return (
    <div
      className={cn(
        "flex min-w-0 items-center gap-2 rounded-lg px-2 py-1.5 transition-colors",
        props.selected
          ? "bg-accent text-accent-foreground"
          : "hover:bg-accent/50",
      )}
    >
      <button
        type="button"
        data-testid={props.testId}
        aria-pressed={props.selected}
        onClick={props.onSelect}
        className="flex min-w-0 flex-1 items-center gap-2.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
      >
        <span className={tileClass} aria-hidden>
          <EnvironmentRowIcon
            tileKind={props.tileKind}
            hostIcon={props.hostIcon}
          />
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex min-w-0 items-center gap-1.5">
            <StartTruncatedText className="min-w-0 truncate text-ui-sm font-medium text-foreground">
              {props.title}
            </StartTruncatedText>
            {props.shortId === null ? null : (
              <span className="shrink-0 font-mono text-ui-xs text-muted-foreground">
                {props.shortId}
              </span>
            )}
          </span>
          <span className="min-w-0 truncate text-ui-xs text-muted-foreground">
            {props.subtitle}
          </span>
        </span>
        {props.isThisMac ? (
          <Badge variant="secondary" size="xs" className="shrink-0">
            This Mac
          </Badge>
        ) : null}
        {props.isActiveEnv ? (
          <span
            aria-label="Current environment"
            className="shrink-0 text-primary"
          >
            <Check className="size-3.5" aria-hidden />
          </span>
        ) : null}
      </button>
      {props.trailingAction}
    </div>
  );
}

function EnvironmentDetailView(props: {
  readonly env: ResolvedEnvironmentPick;
  readonly selectedHost: EnvironmentHostPreviewItem | null;
  readonly activePick: EnvironmentPick;
  readonly teams: ReadonlyArray<TeamEnvironmentRowItem>;
  readonly localById: ReadonlyMap<string, LocalEnvironmentRowItem>;
  readonly hosts: ReadonlyArray<EnvironmentHostPreviewItem>;
  readonly onPreviewHost: (hostId: string) => void;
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
      hosts={props.hosts}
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
  const view = buildLocalDetailViewModel(env, local);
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
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <span
            className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-foreground/8 text-foreground"
            aria-hidden
          >
            <Laptop className="size-5 shrink-0" />
          </span>
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <h2 className="min-w-0 max-w-full font-semibold text-base text-foreground">
                <StartTruncatedText className="block min-w-0 truncate">
                  {view.displayName}
                </StartTruncatedText>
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
              {view.moveButtonLabel}
            </Button>
          )}

          {props.isCurrentEnv ? (
            <CurrentEnvironmentBadge />
          ) : (
            <Button
              type="button"
              size="sm"
              data-testid="environments-open-settings"
              disabled={view.openSettingsDisabled}
              onClick={props.onOpenEnvironmentSettings}
              className="max-w-full"
            >
              <StartTruncatedText className="min-w-0 truncate">
                {`Open ${view.displayName}'s settings`}
              </StartTruncatedText>
            </Button>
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
  readonly hosts: ReadonlyArray<EnvironmentHostPreviewItem>;
  readonly onPreviewHost: (hostId: string) => void;
  readonly onOpenEnvironmentSettings: () => void;
  readonly onOpenHostInEnvironment: (host: EnvironmentHostPreviewItem) => void;
  readonly onOpenAllHosts: () => void;
  readonly onOpenAddHost: () => void;
}): ReactNode {
  const { env, selectedHost } = props;
  const teamId = env.kind === "team" ? env.environmentId : null;
  const membersList = useEnvironmentMembersList(teamId, teamId !== null);
  const team =
    env.kind === "team"
      ? props.teams.find((entry) => entry.environmentId === env.environmentId)
      : undefined;
  const memberCount =
    env.kind === "team" && !membersList.isPending && !membersList.isError
      ? membersList.members.length + membersList.legacyMembers.length
      : null;
  const { envName, metaLine } = buildCloudDetailMetaLine({
    env,
    team,
    hosts: props.hosts,
    memberCount,
  });

  const selectedHostId = selectedHost === null ? null : selectedHost.hostId;
  const previewHosts = sortPreviewHosts(props.hosts, selectedHostId).slice(
    0,
    DETAIL_HOSTS_PREVIEW_CAP,
  );

  return (
    <div className="flex min-w-0 flex-col gap-5">
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-1 items-start gap-3">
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
              <StartTruncatedText className="block min-w-0 truncate">
                {envName}
              </StartTruncatedText>
            </h2>
            <p
              data-testid="environments-detail-meta"
              className="text-ui-sm text-muted-foreground"
            >
              {metaLine}
            </p>
          </div>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <CloudDetailPrimaryAction
            envName={envName}
            isCurrentEnv={props.isCurrentEnv}
            selectedHost={selectedHost}
            onOpenEnvironmentSettings={props.onOpenEnvironmentSettings}
            onOpenHostInEnvironment={props.onOpenHostInEnvironment}
          />
        </div>
      </div>

      {props.hosts.length > 0 ? (
        <CloudHostsPreviewSection
          envName={envName}
          isCurrentEnv={props.isCurrentEnv}
          totalHosts={props.hosts.length}
          previewHosts={previewHosts}
          selectedHostId={selectedHostId}
          onPreviewHost={props.onPreviewHost}
          onOpenAllHosts={props.onOpenAllHosts}
        />
      ) : (
        <div
          data-testid="environments-no-hosts"
          className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-lg border border-border/60 bg-foreground/5 px-3.5 py-3 text-ui-sm"
        >
          <span className="flex min-w-0 items-center gap-2 text-muted-foreground">
            <Monitor className="size-4 shrink-0" aria-hidden />
            <span>No hosts yet</span>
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
      )}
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
      <Button
        type="button"
        size="sm"
        data-testid="environments-open-host"
        onClick={() => props.onOpenHostInEnvironment(selectedHost)}
        className="max-w-full"
      >
        <StartTruncatedText className="min-w-0 truncate">
          {label}
        </StartTruncatedText>
      </Button>
    );
  }
  if (props.isCurrentEnv) {
    return <CurrentEnvironmentBadge />;
  }
  return (
    <Button
      type="button"
      size="sm"
      data-testid="environments-open-settings"
      onClick={props.onOpenEnvironmentSettings}
      className="max-w-full"
    >
      <StartTruncatedText className="min-w-0 truncate">
        {`Open ${props.envName}'s settings`}
      </StartTruncatedText>
    </Button>
  );
}

function CloudHostsPreviewSection(props: {
  readonly envName: string;
  readonly isCurrentEnv: boolean;
  readonly totalHosts: number;
  readonly previewHosts: ReadonlyArray<EnvironmentHostPreviewItem>;
  readonly selectedHostId: string | null;
  readonly onPreviewHost: (hostId: string) => void;
  readonly onOpenAllHosts: () => void;
}): ReactNode {
  const allLabel = props.isCurrentEnv
    ? `All ${props.totalHosts} hosts`
    : `Open ${props.envName}'s ${props.totalHosts} hosts`;
  return (
    <section
      data-testid="environments-hosts-preview"
      className="flex min-w-0 flex-col gap-2"
    >
      <div className="flex min-w-0 items-center justify-between gap-2">
        <h3 className="font-semibold text-ui-xs tracking-wide text-muted-foreground uppercase">
          Hosts
        </h3>
        {props.totalHosts > props.previewHosts.length ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            data-testid="environments-all-hosts"
            onClick={props.onOpenAllHosts}
          >
            <StartTruncatedText className="min-w-0 truncate">
              {allLabel}
            </StartTruncatedText>
            <ChevronRight className="size-3.5 shrink-0" aria-hidden />
          </Button>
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
              onClick={() => props.onPreviewHost(host.hostId)}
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
              <StartTruncatedText className="min-w-0 flex-1 truncate font-medium text-foreground">
                {host.name}
              </StartTruncatedText>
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

import { SettingsDirectoryContext } from "../environments/settings-picker-context";
import { environmentLabel } from "@/components/environments/environment-view";
import { MoveBackdrop } from "@/components/settings/move/move-backdrop";
import { ClaimJoining } from "@/components/settings/team/claim-placement-row";
import { useClaimPlacementRead } from "@/hooks/auth/use-team-computers";
import {
  reviewedDestination,
  useOnePlanMoveStore,
} from "@/stores/settings/one-plan-move-store";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";
import {
  use,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ArrowLeft, CircleArrowUp, Plus } from "lucide-react";
import {
  useCanEditConfiguration,
  useConfigurationEnvironmentId,
  useConfigurationSource,
  type ConfigurationSource,
} from "@/components/settings/environment/configuration-source";
import { OwnSandboxConfigurationSource } from "../environment/own-sandbox-configuration-source";
import { buildShortHostIds } from "@/components/settings/environments/environments-page-model";
import { useConfigurationName } from "@/components/settings/environment/team-pick-label";
import { useEnvironmentPickerModel } from "@/components/settings/environment/use-environment-picker-model";
import { useHostsRunningConfigurationRead } from "@/components/settings/environment/use-hosts-running-configuration";
import { useListedHosts } from "@/components/settings/environment/use-listed-hosts";
import { SandboxRemoveOfflineDialog } from "@/components/hosts/sandbox-confirm-dialogs";
import { HostScopeGate } from "@/components/settings/host-scope/host-scope-gate";
import {
  useHostScope,
  useHostScopeFor,
  useStillLocalHostScope,
  WINDOW_HOST_SELECTION,
  type HostScope,
  type HostScopeSelection,
  type SettingsHostScope,
} from "@/components/settings/host-scope/use-host-scope";
import {
  HostOverviewPageContext,
  type HostOverviewPageContextValue,
} from "@/components/settings/hosts/host-overview-page-context";
import {
  useHostsBatchUpdateMutation,
  type HostBatchUpdateReceipt,
} from "@/components/settings/hosts/hosts-batch-update";
import {
  HostsBatchUpdateDialog,
  HostsBatchUpdateStatusSummary,
} from "@/components/settings/hosts/hosts-batch-update-dialog";
import { HostsListPane } from "@/components/settings/hosts/hosts-list";
import { PANEL_PANE_SELECTOR } from "@/components/settings/use-settings-anchor-reveal";
import { HostKeyAlerts } from "@/components/settings/hosts/host-key-alerts";
import { HostsPageLayout } from "@/components/settings/hosts/hosts-page-layout";
import { HostsListNavigationContext } from "@/components/settings/hosts/hosts-list-navigation";
import {
  buildHostsListPresentation,
  buildHostsPageRows,
  compareSemver,
  formatHostsPageSubtitle,
  resolveHostOverviewRow,
  summaryByHostIdFromAnswer,
  SUSPENDED_SANDBOXES_INITIAL_LIMIT,
  type HostListRowItem,
  type HostsListPresentation,
} from "@/components/settings/hosts/hosts-page-model";
import type { HostOverviewTab } from "@/components/settings/panels/host-overview.definitions";
import { HostOverviewOpening } from "@/components/settings/panels/host-overview-settings-card";
import {
  useHostsPageTabSelection,
  type HostOverviewSelectTab,
} from "@/components/settings/panels/host-overview-tab-state";
import { HostSettingsDetailPane } from "@/components/settings/panels/host-settings-panel";
import { Button } from "@/components/ui/button";
import { usePersonalEnvironment } from "@/hooks/environment/use-addressed-environment";
import {
  useHostOverridesSummaryQuery,
  type HostOverrideSummaryEntry,
} from "@/hooks/environment/use-host-overrides-summary-query";
import { useSandboxList } from "@/hooks/sandboxes/use-sandbox-list-query";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { listedSandboxRows } from "@/lib/sandboxes/listed-sandbox-rows";
import {
  configurationOf,
  type EnvironmentPick,
} from "@/lib/settings-environment-pages";
import { navigateToSettingsSection } from "@/lib/settings-navigation";
import { useAuthStore } from "@/stores/auth/auth-store";
import { RETURN_TO_SANDBOXES } from "@/stores/sandboxes/sandbox-page-request-store";
import { noteSandboxRowPageOpened } from "@/stores/sandboxes/sandboxes-page-store";
import { useAddHostDialogStore } from "@/stores/settings/add-host-dialog-store";
import {
  useHostsPageStore,
  type HostPageReturn,
} from "@/stores/settings/hosts-page-store";
import {
  currentConfirmedMove,
  hostWhileMembershipLoads,
  useEnvironmentPick,
  useSettingsEnvironmentPickStore,
} from "@/stores/settings/settings-environment-pick-store";

function highestTargetVersion(
  targets: readonly HostListRowItem[],
  fallbackLatest: string | null,
): string {
  let best: string | null = fallbackLatest;
  for (const host of targets) {
    const candidate = host.latestAvailableVersion;
    if (candidate === null) continue;
    if (best === null || (compareSemver(best, candidate) ?? 0) < 0) {
      best = candidate;
    }
  }
  return best ?? "";
}

function resolvePageEnvironmentId(
  configEnvId: string | null,
  pick: EnvironmentPick,
  personalEnvironmentId: string | null,
): string | null {
  if (configEnvId !== null) return configEnvId;
  if (pick.kind === "team") return pick.environmentId;
  if (pick.kind === "personal")
    return pick.environmentId ?? personalEnvironmentId;
  return null;
}

function resolvePageEnvironmentName(input: {
  readonly pick: EnvironmentPick;
  readonly configSource: ConfigurationSource;
  readonly configName: string;
  readonly scopeHostName: string | null;
}): string {
  if (input.pick.kind === "local") return input.pick.hostName;
  if (input.pick.kind === "personal") return "Personal";
  if (input.configSource.kind === "pool") return input.configName;
  return input.scopeHostName ?? "Hosts";
}

function resolveHostsSubtitleText(input: {
  readonly membershipAnswered: boolean;
  readonly isLocalPick: boolean;
  readonly isPersonalPick: boolean;
  readonly isTeamPick: boolean;
  readonly totalRows: number;
  readonly envName: string;
  readonly envHosts: readonly HostListRowItem[];
  readonly canEdit: boolean;
  readonly detailHostName: string | null;
}): string {
  if (!input.isLocalPick && !input.membershipAnswered && !input.envHosts.length)
    return `in ${input.envName}`;
  if (
    input.isLocalPick ||
    input.totalRows > 0 ||
    input.isPersonalPick ||
    input.isTeamPick
  ) {
    return formatHostsPageSubtitle({
      isLocalPick: input.isLocalPick,
      envName: input.envName,
      envHosts: input.envHosts,
      canEdit: input.canEdit,
    });
  }
  if (input.detailHostName === null) {
    return "Status, updates and maintenance for the selected host.";
  }
  return `Status, updates and maintenance for ${input.detailHostName}.`;
}

function revealRowInBuckets(input: {
  readonly targetRow: HostListRowItem;
  readonly envHosts: readonly HostListRowItem[];
  readonly listSegment: "computers" | "sandboxes";
  readonly suspendedExpanded: boolean;
  readonly offlineShown: number;
  readonly localOfflineShown: boolean;
}): void {
  const store = useHostsPageStore.getState();
  const { targetRow } = input;
  if (targetRow.isStillLocal) {
    if (input.listSegment !== "computers") store.selectListSegment("computers");
    if (!targetRow.isOnline && !input.localOfflineShown) {
      store.showLocalOffline();
    }
    return;
  }
  if (targetRow.kind !== "sandbox") {
    if (input.listSegment !== "computers") {
      store.selectListSegment("computers");
    }
    return;
  }
  if (input.listSegment !== "sandboxes") {
    store.selectListSegment("sandboxes");
  }
  if (targetRow.sandboxBucket === "suspended" && !input.suspendedExpanded) {
    const suspendedRows = input.envHosts.filter(
      (row) => row.kind === "sandbox" && row.sandboxBucket === "suspended",
    );
    const idx = suspendedRows.findIndex(
      (row) => row.hostId === targetRow.hostId,
    );
    if (idx >= SUSPENDED_SANDBOXES_INITIAL_LIMIT) {
      store.expandSuspended();
    }
    return;
  }
  if (targetRow.sandboxBucket === "offline") {
    const offlineRows = input.envHosts.filter(
      (row) => row.kind === "sandbox" && row.sandboxBucket === "offline",
    );
    const idx = offlineRows.findIndex((row) => row.hostId === targetRow.hostId);
    if (idx !== -1 && idx + 1 > input.offlineShown) {
      store.showMoreOffline(idx + 1);
    }
  }
}

interface HostsPageInventoryData {
  readonly membershipAnswered: boolean;
  readonly arrivingHostId: string | null;
  readonly pick: EnvironmentPick;
  readonly isPersonalPick: boolean;
  readonly isTeamPick: boolean;
  readonly isLocalPick: boolean;
  readonly personalEmptyAnswered: boolean;
  readonly canEdit: boolean;
  readonly resolvedEnvironmentId: string | null;
  readonly envName: string;
  readonly envHosts: readonly HostListRowItem[];
  readonly stillLocalHosts: readonly HostListRowItem[];
  readonly latestVersion: string | null;
  readonly knownHostIds: readonly string[];
  readonly accountAnswered: boolean;
  readonly knownNames: ReadonlyMap<string, string>;
  readonly localHost: SettingsHostScope["host"];
  readonly summaryByHostId: ReadonlyMap<
    string,
    readonly HostOverrideSummaryEntry[]
  > | null;
}

function hostListsAnswered(scope: HostScope): boolean {
  return !scope.isLoading && !scope.listsFailed;
}

function isPersonalEmptyAnswered(input: {
  readonly isPersonalPick: boolean;
  readonly membershipState: "ready" | "loading" | "failed";
  readonly membershipReadFailed: boolean;
  readonly scope: SettingsHostScope;
}): boolean {
  return (
    input.isPersonalPick &&
    input.membershipState === "ready" &&
    !input.membershipReadFailed &&
    hostListsAnswered(input.scope) &&
    input.scope.vanishedSelection === null
  );
}

function buildMobileListRecoveryNotice(scope: SettingsHostScope): ReactNode {
  const needsRecovery =
    (scope.host === null && scope.listsFailed) ||
    scope.vanishedSelection !== null;
  if (!needsRecovery) return null;
  return (
    <div className="p-2 pb-0">
      <HostScopeGate scope={scope} skeleton={null}>
        {null}
      </HostScopeGate>
    </div>
  );
}

function shouldShowHostsListPane(
  inventory: HostsPageInventoryData,
  totalRows: number,
  isFiltered: boolean,
): boolean {
  if (inventory.isLocalPick) return false;
  if (totalRows > 1 || isFiltered) return true;
  return (
    inventory.stillLocalHosts.length > 0 && !inventory.personalEmptyAnswered
  );
}

function useHostsPageName(environmentId: string | null) {
  const selected = use(SettingsDirectoryContext)?.selected;
  const name = useConfigurationName();
  return selected &&
    selected.id === environmentId &&
    !selected.personal &&
    selected.capabilities.includes("read")
    ? environmentLabel(selected)
    : name;
}

function useHostsPageInventory(
  scope: SettingsHostScope,
): HostsPageInventoryData {
  const pick = useEnvironmentPick();
  const configSource = useConfigurationSource();
  const configEnvId = useConfigurationEnvironmentId();
  const configName = useHostsPageName(configEnvId);
  const canEdit = useCanEditConfiguration();

  const globalScope = useHostScopeFor(WINDOW_HOST_SELECTION);
  const pickerModel = useEnvironmentPickerModel(globalScope);
  const configuration = configurationOf(pick);
  const isPersonalPick = pick.kind === "personal";
  const isTeamPick = pick.kind === "team";
  const isLocalPick = pick.kind === "local";

  const personalEnv = usePersonalEnvironment(
    isPersonalPick && pick.environmentId === undefined && configEnvId === null,
  );
  const resolvedEnvironmentId = resolvePageEnvironmentId(
    configEnvId,
    pick,
    personalEnv.environmentId,
  );

  const { membership, listed: listedHosts } = useHostsRunningConfigurationRead(
    configuration ?? { kind: "personal" },
    configuration !== null,
  );
  const overridesSummaryQuery = useHostOverridesSummaryQuery({
    environmentId: resolvedEnvironmentId,
    enabled: resolvedEnvironmentId !== null,
  });
  const summaryByHostId = useMemo(
    () => summaryByHostIdFromAnswer(overridesSummaryQuery.data),
    [overridesSummaryQuery.data],
  );
  const sandboxList = useSandboxList().data ?? null;
  const listedSandboxes = useMemo(
    () => (sandboxList === null ? null : listedSandboxRows(sandboxList)),
    [sandboxList],
  );

  const envName = resolvePageEnvironmentName({
    pick,
    configSource,
    configName,
    scopeHostName: scope.host?.name ?? null,
  });

  const stillLocalRows = useMemo(
    () =>
      pick.kind === "personal" && pick.environmentId === undefined
        ? pickerModel.picker.localRows
        : [],
    [pick, pickerModel.picker.localRows],
  );

  const listedMembers = useListedHosts(membership);
  const personalMembers = isPersonalPick ? listedMembers : null;
  const arrivingHostId = useSettingsEnvironmentPickStore(
    hostWhileMembershipLoads,
  );
  const arriving =
    membership.state === "loading" && scope.host?.hostId === arrivingHostId
      ? scope.host
      : null;

  const { envHosts, stillLocalHosts, latestVersion } = useMemo(
    () =>
      isLocalPick
        ? { envHosts: [], stillLocalHosts: [], latestVersion: null }
        : buildHostsPageRows({
            environmentId: resolvedEnvironmentId,
            isTeamEnvironment: isTeamPick,
            envRecords: listedHosts?.hosts ?? [],
            fallbackMembers: arriving
              ? [
                  {
                    hostId: arriving.hostId,
                    name: arriving.name,
                    isThisComputer: arriving.isLocalMachine,
                    kind: "personal",
                  },
                  ...listedMembers.filter(
                    (member) => member.hostId !== arriving.hostId,
                  ),
                ]
              : (personalMembers ?? []),
            stillLocalRows,
            scopeHosts: globalScope.hosts,
            listedSandboxes,
            summaryByHostId,
          }),
    [
      globalScope.hosts,
      resolvedEnvironmentId,
      listedHosts?.hosts,
      isLocalPick,
      isTeamPick,
      listedSandboxes,
      arriving,
      personalMembers,
      listedMembers,
      stillLocalRows,
      summaryByHostId,
    ],
  );

  const knownHostIds = useMemo(
    () => globalScope.hosts.map((host) => host.hostId),
    [globalScope.hosts],
  );

  // Match the short-ID population, including other known machines. A host
  // visible both through the registry and through membership counts once.
  const localHost = isLocalPick ? scope.host : null;
  const knownNames = useMemo(() => {
    const byId = new Map(
      globalScope.hosts.map((host) => [host.hostId, host.name]),
    );
    for (const row of [...envHosts, ...stillLocalHosts])
      byId.set(row.hostId, row.name);
    if (localHost !== null) byId.set(localHost.hostId, localHost.name);
    return byId;
  }, [globalScope.hosts, envHosts, stillLocalHosts, localHost]);

  const personalEmptyAnswered = isPersonalEmptyAnswered({
    isPersonalPick,
    membershipState: membership.state,
    membershipReadFailed: membership.readFailed,
    scope,
  });
  return {
    pick,
    arrivingHostId: arriving?.hostId ?? null,
    accountAnswered: hostListsAnswered(globalScope),
    knownNames,
    localHost,
    isPersonalPick,
    isTeamPick,
    isLocalPick,
    personalEmptyAnswered,
    membershipAnswered:
      listedHosts === undefined
        ? personalEmptyAnswered
        : !membership.thisComputerUnread,
    canEdit,
    resolvedEnvironmentId,
    envName,
    envHosts,
    stillLocalHosts,
    latestVersion,
    knownHostIds,
    summaryByHostId,
  };
}

function findActiveStillLocalRow(input: {
  readonly isPersonalPick: boolean;
  readonly waitingPersonalHost: boolean;
  readonly personalEmptyAnswered: boolean;
  readonly stillLocalSelectedId: string | null;
  readonly reveal: { readonly hostId: string; readonly at: number } | null;
  readonly envHosts: readonly HostListRowItem[];
  readonly stillLocalHosts: readonly HostListRowItem[];
}): HostListRowItem | null {
  if (!input.isPersonalPick) return null;
  if (input.stillLocalSelectedId !== null) {
    const found = input.stillLocalHosts.find(
      (row) => row.hostId === input.stillLocalSelectedId,
    );
    if (found !== undefined) return found;
  }
  if (input.reveal !== null) {
    const revealedId = input.reveal.hostId;
    const revealedLocal = input.stillLocalHosts.find(
      (row) => row.hostId === revealedId,
    );
    if (revealedLocal !== undefined) return revealedLocal;
  }
  if (
    !input.waitingPersonalHost &&
    input.personalEmptyAnswered &&
    input.envHosts.length === 0 &&
    input.stillLocalHosts.length > 0
  ) {
    return input.stillLocalHosts[0];
  }
  return null;
}

function useConsumeHostReveal(input: {
  readonly mobileDetailVisible: boolean;
  readonly inventory: HostsPageInventoryData;
  readonly presentation: HostsListPresentation;
  readonly rowById: ReadonlyMap<string, HostListRowItem>;
  readonly reveal: { readonly hostId: string; readonly at: number } | null;
  readonly listSegment: "computers" | "sandboxes";
  readonly suspendedExpanded: boolean;
  readonly offlineShown: number;
  readonly localOfflineShown: boolean;
}): void {
  const {
    mobileDetailVisible,
    inventory,
    presentation,
    rowById,
    reveal,
    listSegment,
    suspendedExpanded,
    offlineShown,
    localOfflineShown,
  } = input;
  const handledRevealRef = useRef<{
    readonly hostId: string;
    readonly at: number;
  } | null>(null);
  const seenRevealRef = useRef<{
    readonly hostId: string;
    readonly at: number;
  } | null>(null);
  useEffect(() => {
    if (reveal === null) return;
    seenRevealRef.current = reveal;
    if (mobileDetailVisible || presentation.isFiltered) return;
    const targetRow = rowById.get(reveal.hostId);
    if (targetRow === undefined) return;
    if (handledRevealRef.current !== reveal) {
      handledRevealRef.current = reveal;
      revealRowInBuckets({
        targetRow,
        envHosts: inventory.envHosts,
        listSegment,
        suspendedExpanded,
        offlineShown,
        localOfflineShown,
      });
    }
    const visible = presentation.virtualItems.some(
      (item) => item.kind === "host" && item.host.hostId === reveal.hostId,
    );
    if (visible && useHostsPageStore.getState().reveal === reveal) {
      useHostsPageStore.setState({ reveal: null });
    }
  }, [
    inventory.envHosts,
    listSegment,
    localOfflineShown,
    mobileDetailVisible,
    offlineShown,
    presentation.isFiltered,
    presentation.virtualItems,
    reveal,
    rowById,
    suspendedExpanded,
  ]);
  useEffect(
    () => () => {
      const seen = seenRevealRef.current;
      if (seen !== null && useHostsPageStore.getState().reveal === seen) {
        useHostsPageStore.setState({ reveal: null });
      }
    },
    [],
  );
}

function resolveSelectedHostId(input: {
  readonly activeStillLocalRow: HostListRowItem | null;
  readonly scopeHostId: string | null;
  /** A saved computer that left this configuration: no row is open while it shows. */
  readonly selectionVanished: boolean;
  /** The saved Personal computer awaits its status: do not mark another row current. */
  readonly waitingPersonalHost: boolean;
  readonly rowById: ReadonlyMap<string, HostListRowItem>;
  readonly candidateRows: readonly HostListRowItem[];
  readonly filtered: boolean;
}): string | null {
  if (
    input.filtered &&
    !input.selectionVanished &&
    !input.waitingPersonalHost
  ) {
    const selected = input.activeStillLocalRow?.hostId ?? input.scopeHostId;
    const match = input.candidateRows.find((row) => row.hostId === selected);
    return match?.hostId ?? null;
  }
  if (input.activeStillLocalRow !== null) {
    return input.activeStillLocalRow.hostId;
  }
  if (input.selectionVanished) return null;
  if (input.scopeHostId !== null && input.rowById.has(input.scopeHostId)) {
    return input.scopeHostId;
  }
  if (input.waitingPersonalHost) return null;
  if (input.candidateRows.length > 0) {
    return input.candidateRows[0].hostId;
  }
  return input.scopeHostId;
}

function useStillLocalSelectionState(input: {
  readonly isPersonalPick: boolean;
  readonly reveal: { readonly hostId: string; readonly at: number } | null;
  readonly rowById: ReadonlyMap<string, HostListRowItem>;
}): readonly [string | null, (nextHostId: string | null) => void] {
  const { isPersonalPick, reveal, rowById } = input;
  const [stillLocalSelectedId, setStillLocalSelectedId] = useState<
    string | null
  >(null);
  const [appliedReveal, setAppliedReveal] = useState<{
    readonly hostId: string;
    readonly at: number;
  } | null>(null);

  if (reveal === null && appliedReveal !== null) {
    setAppliedReveal(null);
  } else if (reveal !== null && reveal !== appliedReveal) {
    const revealedRow = rowById.get(reveal.hostId);
    if (revealedRow !== undefined) {
      setAppliedReveal(reveal);
      setStillLocalSelectedId(
        isPersonalPick && revealedRow.isStillLocal ? revealedRow.hostId : null,
      );
    }
  }
  if (!isPersonalPick && stillLocalSelectedId !== null) {
    setStillLocalSelectedId(null);
  }
  return [stillLocalSelectedId, setStillLocalSelectedId];
}

function canSelectFallback(row: HostListRowItem, personal: boolean): boolean {
  if (row.isStillLocal) return false;
  // Personal can lose the computer before Done closes. Picking another
  // row here would cancel navigation to the team on dismissal.
  const { coveredBy } = useOnePlanMoveStore.getState();
  return !(
    personal &&
    coveredBy?.from === "personal" &&
    reviewedDestination(coveredBy)?.kind === "team"
  );
}

function useHostsSelectionAndDetailScope(input: {
  readonly mobileDetailVisible: boolean;
  readonly scope: SettingsHostScope;
  readonly inventory: HostsPageInventoryData;
  readonly presentation: HostsListPresentation;
}): {
  readonly selectedHostId: string | null;
  readonly selectedRow: HostListRowItem | null;
  readonly detailScope: SettingsHostScope;
  readonly selectHostById: (hostId: string) => void;
} {
  const { scope, inventory, presentation } = input;
  const listSegment = useHostsPageStore((state) => state.listSegment);
  const suspendedExpanded = useHostsPageStore(
    (state) => state.suspendedExpanded,
  );
  const offlineShown = useHostsPageStore((state) => state.offlineShown);
  const localOfflineShown = useHostsPageStore(
    (state) => state.localOfflineShown,
  );
  const reveal = useHostsPageStore((state) => state.reveal);
  const revealHost = useHostsPageStore((state) => state.revealHost);

  const rowById = useMemo(() => {
    const map = new Map<string, HostListRowItem>();
    for (const row of inventory.envHosts) map.set(row.hostId, row);
    for (const row of inventory.stillLocalHosts) map.set(row.hostId, row);
    return map;
  }, [inventory.envHosts, inventory.stillLocalHosts]);

  const [stillLocalSelectedId, setStillLocalSelectedId] =
    useStillLocalSelectionState({
      isPersonalPick: inventory.isPersonalPick,
      reveal,
      rowById,
    });

  const savedLocalRow = useMemo(
    () =>
      findActiveStillLocalRow({
        isPersonalPick: inventory.isPersonalPick,
        waitingPersonalHost: scope.waitingPersonalHost,
        personalEmptyAnswered: inventory.personalEmptyAnswered,
        stillLocalSelectedId,
        reveal,
        envHosts: inventory.envHosts,
        stillLocalHosts: inventory.stillLocalHosts,
      }),
    [
      inventory.envHosts,
      inventory.isPersonalPick,
      inventory.personalEmptyAnswered,
      inventory.stillLocalHosts,
      reveal,
      scope.waitingPersonalHost,
      stillLocalSelectedId,
    ],
  );

  // Search can preview a Local result without saving it as the person's
  // choice or writing a Local ID into the Personal scope.
  const candidateRows = presentation.filteredRows ?? inventory.envHosts;
  const selectedHostId = resolveSelectedHostId({
    activeStillLocalRow: savedLocalRow,
    scopeHostId: scope.hostId,
    selectionVanished: scope.vanishedSelection !== null,
    waitingPersonalHost: scope.waitingPersonalHost,
    rowById,
    candidateRows,
    filtered: !inventory.isLocalPick && presentation.isFiltered,
  });
  const selectedRow =
    selectedHostId === null ? null : (rowById.get(selectedHostId) ?? null);
  // A Local row the scope already shows from its account row keeps that
  // row's offline details and Retry action. A live preview would remount the
  // failed status read every time the fallback row appears.
  const activeStillLocalRow =
    selectedRow?.isStillLocal &&
    !(scope.shownFromRow && selectedRow.hostId === scope.hostId)
      ? selectedRow
      : null;

  const stillLocalSelection = useMemo<HostScopeSelection>(
    () => ({
      scopedHostId: activeStillLocalRow?.hostId ?? null,
      setScopedHostId: (nextHostId) => {
        setStillLocalSelectedId(nextHostId);
      },
      defaultsToFirstHost: false,
    }),
    [activeStillLocalRow?.hostId, setStillLocalSelectedId],
  );
  const stillLocalScope = useStillLocalHostScope(stillLocalSelection);
  const detailScope = activeStillLocalRow === null ? scope : stillLocalScope;

  useEffect(() => {
    if (
      presentation.isFiltered ||
      inventory.isLocalPick ||
      activeStillLocalRow !== null ||
      useSettingsHostScopeStore.getState().editing !== null ||
      useSettingsHostScopeStore.getState().pendingHostId !== null
    )
      return;
    if (candidateRows.length === 0) return;
    // An explicit open can still be waiting on an account row even when
    // Personal has no saved choice. Auto-selecting would cancel that request.
    if (
      scope.isLoading ||
      scope.listsFailed ||
      scope.shownFromRow ||
      scope.vanishedSelection !== null ||
      scope.waitingPersonalHost
    )
      return;
    const currentInCandidates =
      scope.hostId !== null &&
      candidateRows.some((row) => row.hostId === scope.hostId);
    if (
      !currentInCandidates &&
      canSelectFallback(candidateRows[0], inventory.isPersonalPick)
    ) {
      const nextId = candidateRows[0].hostId;
      scope.setHostId(nextId);
    }
  }, [
    activeStillLocalRow,
    candidateRows,
    inventory.isLocalPick,
    inventory.isPersonalPick,
    scope,
    presentation.isFiltered,
  ]);

  useConsumeHostReveal({
    mobileDetailVisible: input.mobileDetailVisible,
    inventory,
    presentation,
    rowById,
    reveal,
    listSegment,
    suspendedExpanded,
    offlineShown,
    localOfflineShown,
  });

  const selectHostById = useCallback(
    (hostId: string): void => {
      const row = rowById.get(hostId);
      if (row?.isStillLocal) {
        setStillLocalSelectedId(hostId);
      } else {
        setStillLocalSelectedId(null);
        scope.setHostId(hostId);
      }
      revealHost(hostId);
    },
    [revealHost, rowById, scope, setStillLocalSelectedId],
  );

  return {
    selectedHostId,
    selectedRow,
    detailScope,
    selectHostById,
  };
}

function buildOverviewPageContext(input: {
  readonly inventory: HostsPageInventoryData;
  readonly selectedRow: HostListRowItem | null;
}): HostOverviewPageContextValue {
  const { inventory, selectedRow } = input;
  const isSelectedStillLocal = selectedRow?.isStillLocal === true;
  const isLocalSettingsHost =
    inventory.isLocalPick ||
    isSelectedStillLocal ||
    (!inventory.isPersonalPick &&
      !inventory.isTeamPick &&
      inventory.resolvedEnvironmentId === null);

  let onOpenStillLocalSettings: (() => void) | null = null;
  if (inventory.isPersonalPick && selectedRow?.isStillLocal === true) {
    const targetId = selectedRow.hostId;
    const targetName = selectedRow.name;
    onOpenStillLocalSettings = () => {
      useHostsPageStore.setState({ query: "", reveal: null });
      useSettingsEnvironmentPickStore.getState().setPick({
        kind: "local",
        hostId: targetId,
        hostName: targetName,
      });
    };
  }

  return {
    arrivingHostId: inventory.arrivingHostId,
    environmentId: isLocalSettingsHost ? null : inventory.resolvedEnvironmentId,
    isLocalSettingsHost,
    environmentName: inventory.envName,
    isTeamEnvironment: inventory.isTeamPick,
    isStillLocal: isSelectedStillLocal,
    isStillLocalViewedFromPersonal:
      inventory.isPersonalPick && isSelectedStillLocal,
    onOpenStillLocalSettings,
    ...duplicateIdentity(inventory, selectedRow),
    versionFacts: selectedRow?.versionFacts ?? null,
    overrides: isLocalSettingsHost
      ? null
      : overridesOf(inventory.summaryByHostId, selectedRow),
  };
}

/** What the row's host has of its own; `null` while that isn't known. */
function overridesOf(
  summaries: HostsPageInventoryData["summaryByHostId"],
  row: HostListRowItem | null,
): HostOverviewPageContextValue["overrides"] {
  if (row === null || summaries === null) return null;
  return summaries.get(row.hostId) ?? [];
}

function duplicateIdentity(
  inventory: HostsPageInventoryData,
  row: HostListRowItem | null,
): Pick<
  HostOverviewPageContextValue,
  "duplicateShortId" | "duplicateNameCount"
> {
  const host = row ?? inventory.localHost;
  const none = { duplicateShortId: null, duplicateNameCount: 0 };
  if (host === null) return none;
  const key = host.name.trim().toLowerCase();
  const peers = Array.from(inventory.knownNames, ([hostId, name]) => ({
    hostId,
    name,
  })).filter((entry) => entry.name.trim().toLowerCase() === key);
  if (peers.length < 2) return none;
  // Direct Local has no list row, so resolve the same collision rule here.
  const shortId =
    row?.shortId ?? buildShortHostIds(peers).get(host.hostId)?.shortId ?? null;
  return { duplicateShortId: shortId, duplicateNameCount: peers.length };
}

function HostsPageDescription(props: {
  readonly subtitleText: string;
  readonly returnTo: HostPageReturn | null;
  readonly onClearReturn: () => void;
}): ReactNode {
  if (props.returnTo === null) {
    return props.subtitleText;
  }
  const { section: destination, label } = props.returnTo;
  return (
    <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
      <button
        type="button"
        data-testid="hosts-return-link"
        onClick={() => {
          props.onClearReturn();
          navigateToSettingsSection(destination);
        }}
        className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
      >
        <ArrowLeft className="size-3.5 shrink-0" aria-hidden />
        <span>{label}</span>
      </button>
      <span aria-hidden>·</span>
      <span>{props.subtitleText}</span>
    </span>
  );
}

interface ScopedBatchReceipt {
  readonly owner: string;
  readonly receipt: HostBatchUpdateReceipt;
}

function HostsPageHeaderActions(props: {
  readonly batchScope: string;
  readonly batchReceipt: ScopedBatchReceipt | null;
  readonly hasRelease: boolean;
  readonly envHosts: readonly HostListRowItem[];
  readonly updatableCount: number;
  readonly canEdit: boolean;
  readonly batchPending: boolean;
  readonly knownHostIds: readonly string[];
  readonly onOpenBatchUpdate: () => void;
}): ReactNode {
  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      <HostsBatchUpdateStatusSummary
        receipt={
          props.batchReceipt?.owner === props.batchScope
            ? props.batchReceipt.receipt
            : null
        }
        envHosts={props.envHosts}
      />
      {props.hasRelease && props.updatableCount >= 2 ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={props.batchPending}
          data-testid="hosts-update-batch-button"
          onClick={props.onOpenBatchUpdate}
        >
          <CircleArrowUp aria-hidden />
          {`Update ${props.updatableCount} hosts`}
        </Button>
      ) : null}
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={!props.canEdit}
        data-testid="hosts-add-host-button"
        onClick={() =>
          useAddHostDialogStore.getState().openDialog(props.knownHostIds)
        }
      >
        <Plus aria-hidden />
        Add a host
      </Button>
    </div>
  );
}

function shouldHideHostsDetail(input: {
  readonly showListPane: boolean;
  readonly filteredRows: readonly HostListRowItem[] | null;
  readonly scope: SettingsHostScope;
  readonly selectedHostId: string | null;
  readonly detailHostId: string | null;
}): boolean {
  return (
    input.showListPane &&
    input.filteredRows !== null &&
    !input.scope.waitingPersonalHost &&
    input.scope.vanishedSelection === null &&
    (input.selectedHostId === null ||
      input.selectedHostId !== input.detailHostId)
  );
}

// The release answers before either the Local row or Personal membership
// has to exist. The claim can describe the restart, never supply a live host.
function useJoiningClaim(
  inventory: HostsPageInventoryData,
  selectedId: string | null,
): string | null {
  const move = useSettingsEnvironmentPickStore(currentConfirmedMove);
  const joining = move?.joiningClaimName !== undefined;
  const placement = useClaimPlacementRead(move?.hostId ?? "", joining).data;
  if (
    !joining ||
    !inventory.isPersonalPick ||
    (selectedId !== null && selectedId !== move.hostId) ||
    placement?.state !== "wanted" ||
    placement.generation !== move.commitGeneration ||
    (inventory.accountAnswered &&
      !inventory.knownHostIds.includes(move.hostId)) ||
    inventory.envHosts.some((row) => row.hostId === move.hostId) ||
    inventory.stillLocalHosts.some(
      (row) => row.hostId === move.hostId && !row.isOnline,
    )
  )
    return null;
  return move.joiningClaimName ?? null;
}

function HostsPageDetailContent(props: {
  readonly hideDetail: boolean;
  readonly showListPane: boolean;
  readonly overviewPageContext: HostOverviewPageContextValue;
  readonly detailScope: SettingsHostScope;
  readonly tab: HostOverviewTab;
  readonly onSelectTab: HostOverviewSelectTab;
}): ReactNode {
  if (props.hideDetail) return null;
  return (
    <HostsListNavigationContext.Provider value={props.showListPane}>
      <HostOverviewPageContext.Provider value={props.overviewPageContext}>
        <div
          data-testid="hosts-detail-pane"
          className="flex min-h-0 min-w-0 flex-1 flex-col"
        >
          <OwnSandboxConfigurationSource
            own={props.detailScope.host?.sandbox?.ownerKind === "user"}
          >
            <HostSettingsDetailPane
              key={
                props.detailScope.hostId === null
                  ? undefined
                  : props.detailScope.hostId
              }
              scope={props.detailScope}
              tab={props.tab}
              onSelectTab={props.onSelectTab}
            />
          </OwnSandboxConfigurationSource>
        </div>
      </HostOverviewPageContext.Provider>
    </HostsListNavigationContext.Provider>
  );
}

/**
 * Opened from a row on Settings ▸ Sandboxes, the page starts at its top, where
 * the way back is: the pane outlives the list, and on a phone keeps how far the
 * list was scrolled.
 */
function useOpenedFromSandboxRow(): void {
  useLayoutEffect(() => {
    const { returnTo, reveal } = useHostsPageStore.getState();
    // The way back outlasts one visit; the host asked for does not.
    if (returnTo !== RETURN_TO_SANDBOXES || reveal === null) return;
    noteSandboxRowPageOpened();
    const pane = document.querySelector(PANEL_PANE_SELECTOR);
    if (pane !== null) pane.scrollTop = 0;
  }, []);
}

/**
 * Settings ▸ Hosts (`section: "host"`):
 * - Full-width single-host detail when `Local` is picked or the configuration
 *   has ≤ 1 host and 0 still-local hosts.
 * - Virtualized two-pane master-detail (and `<768px` list→detail drill-down)
 *   across Personal and Team computers, sandboxes, and `Still local` computers.
 */
export function HostsPage(): ReactNode {
  const scope = useHostScope();
  const { tab, selectTab, scopePending } = useHostsPageTabSelection(scope);
  useOpenedFromSandboxRow();

  return (
    <MoveBackdrop>
      <HostOverviewOpening>
        {scopePending ? null : (
          <HostsPageBody scope={scope} tab={tab} onSelectTab={selectTab} />
        )}
      </HostOverviewOpening>
    </MoveBackdrop>
  );
}

function HostsPageBody(props: {
  readonly scope: SettingsHostScope;
  readonly tab: HostOverviewTab;
  readonly onSelectTab: HostOverviewSelectTab;
}): ReactNode {
  const isMobile = useIsMobileViewport();
  const inventory = useHostsPageInventory(props.scope);

  const query = useHostsPageStore((state) => state.query);
  const ownOnly = useHostsPageStore((state) => state.ownOnly);
  const listSegment = useHostsPageStore((state) => state.listSegment);
  const suspendedExpanded = useHostsPageStore(
    (state) => state.suspendedExpanded,
  );
  const offlineShown = useHostsPageStore((state) => state.offlineShown);
  const localOfflineShown = useHostsPageStore(
    (state) => state.localOfflineShown,
  );
  const returnTo = useHostsPageStore((state) => state.returnTo);
  const mobileDetailOpen = useHostsPageStore((state) => state.mobileDetailOpen);
  const reveal = useHostsPageStore((state) => state.reveal);

  const setQuery = useHostsPageStore((state) => state.setQuery);
  const setOwnOnly = useHostsPageStore((state) => state.setOwnOnly);
  const selectListSegment = useHostsPageStore(
    (state) => state.selectListSegment,
  );
  const expandSuspended = useHostsPageStore((state) => state.expandSuspended);
  const showMoreOffline = useHostsPageStore((state) => state.showMoreOffline);
  const showLocalOffline = useHostsPageStore((state) => state.showLocalOffline);
  const foldGroup = useHostsPageStore((state) => state.foldGroup);
  const openMobileDetail = useHostsPageStore((state) => state.openMobileDetail);
  const closeMobileDetail = useHostsPageStore(
    (state) => state.closeMobileDetail,
  );
  const clearReturn = useHostsPageStore((state) => state.clearReturn);

  const presentation = useMemo(
    () =>
      buildHostsListPresentation({
        envName: inventory.envName,
        envHosts: inventory.envHosts,
        stillLocalHosts: inventory.stillLocalHosts,
        query,
        ownOnly,
        listSegment,
        suspendedExpanded,
        offlineShown,
        localOfflineShown,
      }),
    [
      ownOnly,
      inventory.envHosts,
      inventory.envName,
      inventory.stillLocalHosts,
      listSegment,
      localOfflineShown,
      offlineShown,
      query,
      suspendedExpanded,
    ],
  );

  const { selectedHostId, selectedRow, detailScope, selectHostById } =
    useHostsSelectionAndDetailScope({
      mobileDetailVisible: isMobile && mobileDetailOpen,
      scope: props.scope,
      inventory,
      presentation,
    });

  const detailRow = resolveHostOverviewRow(selectedRow, detailScope.hostId);
  const overviewPageContext = useMemo(
    () => buildOverviewPageContext({ inventory, selectedRow: detailRow }),
    [inventory, detailRow],
  );

  const totalRows =
    inventory.envHosts.length + inventory.stillLocalHosts.length;
  const showListPane = shouldShowHostsListPane(
    inventory,
    totalRows,
    presentation.isFiltered,
  );
  // Keep the saved selection on an empty search, but never display controls
  // for a previous host while the matching scope is changing.
  const hideDetail = shouldHideHostsDetail({
    showListPane,
    filteredRows: presentation.filteredRows,
    scope: props.scope,
    selectedHostId,
    detailHostId: detailScope.hostId,
  });
  const handleSelectListRow = useCallback(
    (row: HostListRowItem): void => {
      selectHostById(row.hostId);
      openMobileDetail();
    },
    [openMobileDetail, selectHostById],
  );

  const viewerId = useAuthStore((s) => s.contextMetadata?.userId ?? null);
  const batchScope = JSON.stringify([
    viewerId,
    inventory.resolvedEnvironmentId,
  ]);
  const [batchOwner, setBatchOwner] = useState<string | null>(null);
  const batchUpdateOpen = batchOwner !== null;
  const canConfirmBatch = batchOwner === batchScope;
  const batchLife = useRef(0);
  useLayoutEffect(() => {
    if (!batchUpdateOpen) return;
    return () => {
      batchLife.current += 1;
    };
  }, [batchUpdateOpen]);
  const [batchReceipt, setBatchReceipt] = useState<ScopedBatchReceipt | null>(
    null,
  );
  const [removeOfflineOpen, setRemoveOfflineOpen] = useState(false);
  const batchUpdate = useHostsBatchUpdateMutation(canConfirmBatch);
  if (batchUpdateOpen && !canConfirmBatch && !batchUpdate.isPending) {
    setBatchOwner(null);
  }

  const updatableHosts = useMemo(
    () =>
      (presentation.filteredRows ?? inventory.envHosts).filter(
        (host) => !host.isStillLocal && host.canUpdate,
      ),
    [presentation.filteredRows, inventory.envHosts],
  );
  const batchTargetVersion = useMemo(
    () =>
      highestTargetVersion(
        updatableHosts,
        presentation.isFiltered ? null : inventory.latestVersion,
      ),
    [inventory.latestVersion, presentation.isFiltered, updatableHosts],
  );

  const title = inventory.isLocalPick ? "Host" : "Hosts";
  const joiningName = useJoiningClaim(inventory, selectedHostId);
  const subtitleText =
    joiningName !== null
      ? "in Personal"
      : resolveHostsSubtitleText({
          membershipAnswered: inventory.membershipAnswered,
          isLocalPick: inventory.isLocalPick,
          isPersonalPick: inventory.isPersonalPick,
          isTeamPick: inventory.isTeamPick,
          totalRows,
          envName: inventory.envName,
          envHosts: inventory.envHosts,
          canEdit: inventory.canEdit,
          detailHostName: detailScope.host?.name ?? null,
        });

  const descriptionNode = (
    <HostsPageDescription
      subtitleText={subtitleText}
      returnTo={returnTo}
      onClearReturn={clearReturn}
    />
  );

  const headerAction = inventory.isLocalPick ? undefined : (
    <HostsPageHeaderActions
      batchScope={batchScope}
      batchReceipt={batchReceipt}
      envHosts={inventory.envHosts}
      hasRelease={batchTargetVersion.length > 0}
      updatableCount={updatableHosts.length}
      canEdit={inventory.canEdit}
      batchPending={batchUpdate.isPending}
      knownHostIds={inventory.knownHostIds}
      onOpenBatchUpdate={() => setBatchOwner(batchScope)}
    />
  );

  const progress =
    joiningName === null ? null : (
      <div className="flex min-w-0 flex-col gap-4 p-4">
        <h2 className="text-base font-semibold wrap-anywhere">{joiningName}</h2>
        <div role="status" className="rounded-lg border p-3">
          <ClaimJoining />
        </div>
      </div>
    );
  const detailPane = progress ?? (
    <HostsPageDetailContent
      hideDetail={hideDetail}
      showListPane={showListPane}
      overviewPageContext={overviewPageContext}
      detailScope={detailScope}
      tab={props.tab}
      onSelectTab={props.onSelectTab}
    />
  );

  const listPane = (
    <HostsListPane
      presentation={presentation}
      selectedHostId={selectedHostId}
      query={query}
      ownOnly={ownOnly}
      listSegment={listSegment}
      reveal={reveal}
      onQueryChange={setQuery}
      onOwnOnlyChange={setOwnOnly}
      onSelectListSegment={selectListSegment}
      onSelectHost={handleSelectListRow}
      onExpandSuspended={expandSuspended}
      onShowMoreOffline={() => showMoreOffline(0)}
      onShowLocalOffline={showLocalOffline}
      onFoldGroup={foldGroup}
      onOpenRemoveOffline={() => setRemoveOfflineOpen(true)}
    />
  );

  const dialogs = (
    <>
      <HostsBatchUpdateDialog
        open={batchUpdateOpen}
        targets={updatableHosts}
        targetVersion={batchTargetVersion}
        canEdit={canConfirmBatch}
        onOpenChange={(open) => setBatchOwner(open ? batchScope : null)}
        onConfirm={async (targets, targetVersion) => {
          if (!canConfirmBatch) return;
          const life = batchLife.current;
          const receipt = await batchUpdate.mutateAsync({
            targets,
            targetVersion,
          });
          if (batchLife.current !== life) return;
          setBatchReceipt({ owner: batchScope, receipt });
          setBatchOwner(null);
        }}
      />
      <SandboxRemoveOfflineDialog
        targets={presentation.removableOfflineSandboxes}
        open={removeOfflineOpen}
        onOpenChange={setRemoveOfflineOpen}
      />
    </>
  );

  return (
    <>
      <MoveBackdrop>
        <HostsPageLayout
          notices={<HostKeyAlerts team={inventory.isTeamPick} />}
          showListPane={showListPane}
          isLocalPick={inventory.isLocalPick}
          isMobile={isMobile}
          mobileDetailOpen={mobileDetailOpen}
          unresolved={
            detailScope.host === null || detailScope.status === "vanished"
          }
          title={title}
          description={descriptionNode}
          headerAction={headerAction}
          mobileListNotice={
            progress ?? buildMobileListRecoveryNotice(props.scope)
          }
          listPane={listPane}
          detailPane={detailPane}
          onCloseMobileDetail={closeMobileDetail}
        />
      </MoveBackdrop>
      {dialogs}
    </>
  );
}

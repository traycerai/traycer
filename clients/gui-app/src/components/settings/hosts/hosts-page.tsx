import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { ArrowLeft, CircleArrowUp, Plus } from "lucide-react";
import {
  useCanEditConfiguration,
  useConfigurationEnvironmentId,
  useConfigurationSource,
  type ConfigurationSource,
} from "@/components/settings/environment/configuration-source";
import { buildShortHostIds } from "@/components/settings/environments/environments-page-model";
import { useConfigurationName } from "@/components/settings/environment/team-pick-label";
import { useEnvironmentPickerModel } from "@/components/settings/environment/use-environment-picker-model";
import { useHostsRunningConfiguration } from "@/components/settings/environment/use-hosts-running-configuration";
import { SandboxRemoveOfflineDialog } from "@/components/hosts/sandbox-confirm-dialogs";
import { HostScopeGate } from "@/components/settings/host-scope/host-scope-gate";
import {
  useHostScope,
  useHostScopeFor,
  WINDOW_HOST_SELECTION,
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
import {
  HostsListNavigationContext,
  type HostsListNavigation,
} from "@/components/settings/hosts/hosts-list-navigation";
import {
  buildHostsListPresentation,
  buildHostsPageRows,
  compareSemver,
  formatHostsPageSubtitle,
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
import { SettingsPanelShell } from "@/components/settings/settings-panel-shell";
import { Button } from "@/components/ui/button";
import { usePersonalEnvironment } from "@/hooks/environment/use-addressed-environment";
import { useConfigurationHostListQuery } from "@/hooks/environment/use-configuration-host-list-query";
import {
  useHostOverridesSummaryQuery,
  type HostOverrideSummaryEntry,
} from "@/hooks/environment/use-host-overrides-summary-query";
import { useSandboxList } from "@/hooks/sandboxes/use-sandbox-list-query";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { ORDERED_PROVIDERS } from "@/lib/provider-ordering";
import { listedSandboxRows } from "@/lib/sandboxes/listed-sandbox-rows";
import {
  configurationOf,
  type EnvironmentPick,
} from "@/lib/settings-environment-pages";
import { navigateToSettingsSection } from "@/lib/settings-navigation";
import { cn } from "@/lib/utils";
import { useAddHostDialogStore } from "@/stores/settings/add-host-dialog-store";
import {
  readNotedDetailHostId,
  useHostsPageStore,
  type HostPageReturn,
} from "@/stores/settings/hosts-page-store";
import { useProvidersFocusStore } from "@/stores/settings/providers-focus-store";
import {
  useEnvironmentPick,
  useSettingsEnvironmentPickStore,
} from "@/stores/settings/settings-environment-pick-store";

function hasBlockingFloatingOverlay(detailContainer: HTMLElement): boolean {
  if (
    document.querySelector(
      '[role="alertdialog"], [role="menu"], [role="listbox"], [data-radix-popper-content-wrapper]',
    ) !== null
  ) {
    return true;
  }
  const dialogs = document.querySelectorAll('[role="dialog"]');
  for (const dialog of dialogs) {
    // The Settings modal overlay itself is a dialog that contains `detailContainer`;
    // any confirmation dialog opened over Settings does not contain `detailContainer`.
    if (!dialog.contains(detailContainer)) {
      return true;
    }
  }
  return false;
}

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
  if (pick.kind === "personal") return personalEnvironmentId;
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
  readonly isLocalPick: boolean;
  readonly isPersonalPick: boolean;
  readonly isTeamPick: boolean;
  readonly totalRows: number;
  readonly envName: string;
  readonly envHosts: readonly HostListRowItem[];
  readonly canEdit: boolean;
  readonly detailHostName: string | null;
}): string {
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
  readonly knownNames: ReadonlyMap<string, string>;
  readonly localHost: SettingsHostScope["host"];
  readonly summaryByHostId: ReadonlyMap<
    string,
    readonly HostOverrideSummaryEntry[]
  > | null;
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
    !input.scope.isLoading &&
    !input.scope.listsFailed &&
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

function useHostsPageInventory(
  scope: SettingsHostScope,
): HostsPageInventoryData {
  const pick = useEnvironmentPick();
  const configSource = useConfigurationSource();
  const configEnvId = useConfigurationEnvironmentId();
  const configName = useConfigurationName();
  const canEdit = useCanEditConfiguration();

  const globalScope = useHostScopeFor(WINDOW_HOST_SELECTION);
  const pickerModel = useEnvironmentPickerModel(globalScope);
  const configuration = configurationOf(pick);
  const isPersonalPick = pick.kind === "personal";
  const isTeamPick = pick.kind === "team";
  const isLocalPick = pick.kind === "local";

  const personalEnv = usePersonalEnvironment(
    isPersonalPick && configEnvId === null,
  );
  const resolvedEnvironmentId = resolvePageEnvironmentId(
    configEnvId,
    pick,
    personalEnv.environmentId,
  );

  const membership = useHostsRunningConfiguration(
    configuration ?? { kind: "personal" },
    configuration !== null,
  );
  const hostListQuery = useConfigurationHostListQuery({
    environmentId: resolvedEnvironmentId ?? "",
    enabled: resolvedEnvironmentId !== null,
    poll: true,
  });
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
    () => (isPersonalPick ? pickerModel.picker.localRows : []),
    [isPersonalPick, pickerModel.picker.localRows],
  );

  const { envHosts, stillLocalHosts, latestVersion } = useMemo(
    () =>
      isLocalPick
        ? { envHosts: [], stillLocalHosts: [], latestVersion: null }
        : buildHostsPageRows({
            isTeamEnvironment: isTeamPick,
            envRecords: hostListQuery.data?.hosts ?? [],
            fallbackMembers: isPersonalPick ? membership.hosts : [],
            stillLocalRows,
            scopeHosts: globalScope.hosts,
            listedSandboxes,
            summaryByHostId,
          }),
    [
      globalScope.hosts,
      hostListQuery.data?.hosts,
      isLocalPick,
      isPersonalPick,
      isTeamPick,
      listedSandboxes,
      membership.hosts,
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
    knownNames,
    localHost,
    isPersonalPick,
    isTeamPick,
    isLocalPick,
    personalEmptyAnswered,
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
    const targetRow = rowById.get(reveal.hostId);
    if (targetRow === undefined || presentation.isFiltered) return;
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
    return (match ?? input.candidateRows.at(0))?.hostId ?? null;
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

function useHostsSelectionAndDetailScope(input: {
  readonly scope: SettingsHostScope;
  readonly inventory: HostsPageInventoryData;
  readonly presentation: HostsListPresentation;
}): {
  readonly rowById: ReadonlyMap<string, HostListRowItem>;
  readonly selectedHostId: string | null;
  readonly selectedRow: HostListRowItem | null;
  readonly detailScope: SettingsHostScope;
  readonly selectHostById: (hostId: string) => void;
} {
  const { scope, inventory, presentation } = input;
  const differs = useHostsPageStore((state) => state.differs);
  const stickHostId = useHostsPageStore((state) => state.stickHostId);
  const listSegment = useHostsPageStore((state) => state.listSegment);
  const suspendedExpanded = useHostsPageStore(
    (state) => state.suspendedExpanded,
  );
  const offlineShown = useHostsPageStore((state) => state.offlineShown);
  const localOfflineShown = useHostsPageStore(
    (state) => state.localOfflineShown,
  );
  const reveal = useHostsPageStore((state) => state.reveal);
  const setStickHostId = useHostsPageStore((state) => state.setStickHostId);
  const revealHost = useHostsPageStore((state) => state.revealHost);
  const noteDetailHost = useHostsPageStore((state) => state.noteDetailHost);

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
  const activeStillLocalRow = selectedRow?.isStillLocal ? selectedRow : null;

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
  const rawStillLocalScope = useHostScopeFor(stillLocalSelection);

  const detailScope: SettingsHostScope = useMemo(
    () =>
      activeStillLocalRow === null
        ? scope
        : {
            ...rawStillLocalScope,
            shownFromRow: false,
            waitingPersonalHost: false,
            accountListsAnswered: scope.accountListsAnswered,
          },
    [activeStillLocalRow, rawStillLocalScope, scope],
  );

  useEffect(() => {
    if (inventory.isLocalPick || activeStillLocalRow !== null) return;
    if (candidateRows.length === 0) return;
    // A saved computer that left this configuration or still awaits its own
    // status keeps its choice until the person forgets it or picks another.
    if (scope.vanishedSelection !== null || scope.waitingPersonalHost) return;
    const currentInCandidates =
      scope.hostId !== null &&
      candidateRows.some((row) => row.hostId === scope.hostId);
    if (!currentInCandidates && !candidateRows[0].isStillLocal) {
      const nextId = candidateRows[0].hostId;
      noteDetailHost(nextId);
      scope.setHostId(nextId);
    }
  }, [
    activeStillLocalRow,
    candidateRows,
    inventory.isLocalPick,
    noteDetailHost,
    scope,
  ]);

  useLayoutEffect(() => {
    noteDetailHost(selectedHostId);
  }, [noteDetailHost, selectedHostId]);

  useEffect(() => {
    if (!differs || selectedRow === null) return;
    if (selectedRow.hasDifferences && stickHostId !== selectedRow.hostId) {
      setStickHostId(selectedRow.hostId);
    }
  }, [differs, selectedRow, setStickHostId, stickHostId]);

  useConsumeHostReveal({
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
      noteDetailHost(hostId);
      const row = rowById.get(hostId);
      if (row?.isStillLocal) {
        setStillLocalSelectedId(hostId);
      } else {
        setStillLocalSelectedId(null);
        scope.setHostId(hostId);
      }
      if (differs) {
        setStickHostId(row?.hasDifferences ? hostId : null);
      }
      revealHost(hostId);
    },
    [
      differs,
      noteDetailHost,
      revealHost,
      rowById,
      scope,
      setStickHostId,
      setStillLocalSelectedId,
    ],
  );

  return {
    rowById,
    selectedHostId,
    selectedRow,
    detailScope,
    selectHostById,
  };
}

function useHostsDetailNavigation(input: {
  readonly selectedHostId: string | null;
  readonly isFiltered: boolean;
  readonly settableFilteredHostIds: readonly string[];
  readonly rowById: ReadonlyMap<string, HostListRowItem>;
  readonly selectHostById: (hostId: string) => void;
}): {
  readonly listNavigation: HostsListNavigation;
  readonly detailContainerRef: RefObject<HTMLDivElement | null>;
} {
  const {
    selectedHostId,
    isFiltered,
    settableFilteredHostIds,
    rowById,
    selectHostById,
  } = input;

  const advanceRef = useRef<(() => void) | null>(null);
  const registerAdvance = useCallback((advance: () => void): (() => void) => {
    advanceRef.current = advance;
    return () => {
      if (advanceRef.current === advance) {
        advanceRef.current = null;
      }
    };
  }, []);

  const readCurrentHostId = readNotedDetailHostId;

  const readNextHostId = useCallback(
    (hostId: string): string | null => {
      const ids = isFiltered ? settableFilteredHostIds : [];
      const index = ids.indexOf(hostId);
      if (index === -1 || index + 1 >= ids.length) return null;
      return ids[index + 1];
    },
    [isFiltered, settableFilteredHostIds],
  );

  const hostLabel = useCallback(
    (hostId: string): string => rowById.get(hostId)?.displayLabel ?? hostId,
    [rowById],
  );

  const listNavigation = useMemo<HostsListNavigation>(
    () => ({
      currentHostId: selectedHostId,
      readCurrentHostId,
      readNextHostId,
      hostLabel,
      selectHost: selectHostById,
      registerAdvance,
    }),
    [
      hostLabel,
      readCurrentHostId,
      readNextHostId,
      registerAdvance,
      selectHostById,
      selectedHostId,
    ],
  );

  const detailContainerRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const container = detailContainerRef.current;
    if (container === null) return undefined;
    const onKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.defaultPrevented) return;
      if (
        !event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        event.key !== "ArrowDown"
      ) {
        return;
      }
      if (event.target instanceof HTMLSelectElement) return;
      if (hasBlockingFloatingOverlay(container)) return;
      if (advanceRef.current === null) return;
      event.preventDefault();
      event.stopPropagation();
      advanceRef.current();
    };
    container.addEventListener("keydown", onKeyDown);
    return () => {
      container.removeEventListener("keydown", onKeyDown);
    };
  });

  return { listNavigation, detailContainerRef };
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
    overrideEntries: selectedRow?.overrideEntries ?? [],
  };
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
  const { section: destination, providerId, label } = props.returnTo;
  return (
    <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
      <button
        type="button"
        data-testid="hosts-return-link"
        onClick={() => {
          props.onClearReturn();
          if (destination === "providers" && providerId !== null) {
            const match = ORDERED_PROVIDERS.find(
              (entry) =>
                entry.providerId === providerId ||
                entry.harnessId === providerId,
            );
            if (match !== undefined) {
              useProvidersFocusStore
                .getState()
                .setFocusHarnessId(match.harnessId);
            }
          }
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

function HostsPageHeaderActions(props: {
  readonly batchReceipt: HostBatchUpdateReceipt | null;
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
        receipt={props.batchReceipt}
        envHosts={props.envHosts}
      />
      {props.updatableCount >= 2 ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={!props.canEdit || props.batchPending}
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

  return (
    <HostOverviewOpening>
      {scopePending ? null : (
        <HostsPageBody scope={scope} tab={tab} onSelectTab={selectTab} />
      )}
    </HostOverviewOpening>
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
  const differs = useHostsPageStore((state) => state.differs);
  const hostFilter = useHostsPageStore((state) => state.hostFilter);
  const hostFilterLabel = useHostsPageStore((state) => state.hostFilterLabel);
  const stickHostId = useHostsPageStore((state) => state.stickHostId);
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
  const toggleDiffers = useHostsPageStore((state) => state.toggleDiffers);
  const clearHostFilter = useHostsPageStore((state) => state.clearHostFilter);
  const selectListSegment = useHostsPageStore(
    (state) => state.selectListSegment,
  );
  const expandSuspended = useHostsPageStore((state) => state.expandSuspended);
  const showMoreOffline = useHostsPageStore((state) => state.showMoreOffline);
  const showLocalOffline = useHostsPageStore((state) => state.showLocalOffline);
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
        differs,
        hostFilter,
        hostFilterLabel,
        stickHostId,
        summaryByHostId: inventory.summaryByHostId,
        listSegment,
        suspendedExpanded,
        offlineShown,
        localOfflineShown,
      }),
    [
      differs,
      hostFilter,
      hostFilterLabel,
      inventory.envHosts,
      inventory.envName,
      inventory.stillLocalHosts,
      inventory.summaryByHostId,
      listSegment,
      localOfflineShown,
      offlineShown,
      query,
      stickHostId,
      suspendedExpanded,
    ],
  );

  const { rowById, selectedHostId, selectedRow, detailScope, selectHostById } =
    useHostsSelectionAndDetailScope({
      scope: props.scope,
      inventory,
      presentation,
    });

  const handleSelectListRow = useCallback(
    (row: HostListRowItem): void => {
      selectHostById(row.hostId);
      openMobileDetail();
    },
    [openMobileDetail, selectHostById],
  );

  const { listNavigation, detailContainerRef } = useHostsDetailNavigation({
    selectedHostId,
    isFiltered: presentation.isFiltered,
    settableFilteredHostIds: presentation.settableFilteredHostIds,
    rowById,
    selectHostById,
  });

  const overviewPageContext = useMemo(
    () => buildOverviewPageContext({ inventory, selectedRow }),
    [inventory, selectedRow],
  );

  const [batchUpdateOpen, setBatchUpdateOpen] = useState(false);
  const batchLife = useRef(0);
  useLayoutEffect(() => {
    if (!batchUpdateOpen) return;
    return () => {
      batchLife.current += 1;
    };
  }, [batchUpdateOpen]);
  const [batchReceipt, setBatchReceipt] =
    useState<HostBatchUpdateReceipt | null>(null);
  const [removeOfflineOpen, setRemoveOfflineOpen] = useState(false);
  const batchUpdate = useHostsBatchUpdateMutation();

  const updatableHosts = useMemo(
    () =>
      (presentation.filteredRows ?? inventory.envHosts).filter(
        (host) => !host.isStillLocal && host.canUpdate,
      ),
    [inventory.envHosts, presentation.filteredRows],
  );
  const batchTargetVersion = useMemo(
    () =>
      highestTargetVersion(
        updatableHosts,
        presentation.isFiltered ? null : inventory.latestVersion,
      ),
    [inventory.latestVersion, presentation.isFiltered, updatableHosts],
  );

  const totalRows =
    inventory.envHosts.length + inventory.stillLocalHosts.length;
  const showListPane = shouldShowHostsListPane(
    inventory,
    totalRows,
    presentation.isFiltered,
  );

  const title = inventory.isLocalPick ? "Host" : "Hosts";
  const subtitleText = resolveHostsSubtitleText({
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
      batchReceipt={batchReceipt}
      envHosts={inventory.envHosts}
      updatableCount={updatableHosts.length}
      canEdit={inventory.canEdit}
      batchPending={batchUpdate.isPending}
      knownHostIds={inventory.knownHostIds}
      onOpenBatchUpdate={() => setBatchUpdateOpen(true)}
    />
  );

  // Keep the saved selection on an empty search, but never display controls
  // for a previous host while the matching scope is changing.
  const hideDetail =
    showListPane &&
    presentation.filteredRows !== null &&
    !props.scope.waitingPersonalHost &&
    props.scope.vanishedSelection === null &&
    (selectedHostId === null || selectedHostId !== detailScope.hostId);
  const detailPane = hideDetail ? null : (
    <HostsListNavigationContext.Provider
      value={showListPane ? listNavigation : null}
    >
      <HostOverviewPageContext.Provider value={overviewPageContext}>
        <div
          ref={detailContainerRef}
          data-testid="hosts-detail-pane"
          className="flex min-h-0 min-w-0 flex-1 flex-col"
        >
          <HostSettingsDetailPane
            key={detailScope.hostId === null ? undefined : detailScope.hostId}
            scope={detailScope}
            tab={props.tab}
            onSelectTab={props.onSelectTab}
          />
        </div>
      </HostOverviewPageContext.Provider>
    </HostsListNavigationContext.Provider>
  );

  const listPane = (
    <HostsListPane
      presentation={presentation}
      selectedHostId={selectedHostId}
      query={query}
      differs={differs}
      listSegment={listSegment}
      canEdit={inventory.canEdit}
      reveal={reveal}
      onQueryChange={(next) => {
        // Clearing restores the unfiltered bucket containing the shown match,
        // including one chosen automatically. No match keeps the saved host.
        if (
          next.trim() === "" &&
          selectedRow !== null &&
          !props.scope.waitingPersonalHost &&
          props.scope.vanishedSelection === null
        ) {
          selectHostById(selectedRow.hostId);
        }
        setQuery(next);
      }}
      onToggleDiffers={toggleDiffers}
      onClearHostFilter={clearHostFilter}
      onSelectListSegment={selectListSegment}
      onSelectHost={handleSelectListRow}
      onExpandSuspended={expandSuspended}
      onShowMoreOffline={() => showMoreOffline(0)}
      onShowLocalOffline={showLocalOffline}
      onOpenRemoveOffline={() => setRemoveOfflineOpen(true)}
    />
  );

  const dialogs = (
    <>
      <HostsBatchUpdateDialog
        open={batchUpdateOpen}
        targets={updatableHosts}
        targetVersion={batchTargetVersion}
        canEdit={inventory.canEdit}
        onOpenChange={setBatchUpdateOpen}
        onConfirm={async (confirmedTargets) => {
          const life = batchLife.current;
          const receipt = await batchUpdate.mutateAsync({
            targets: confirmedTargets,
            targetVersion: batchTargetVersion,
          });
          if (batchLife.current !== life) return;
          setBatchReceipt(receipt);
          setBatchUpdateOpen(false);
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
      <HostsPageShellLayout
        showListPane={showListPane}
        isMobile={isMobile}
        mobileDetailOpen={mobileDetailOpen}
        unresolved={
          detailScope.host === null || detailScope.status === "vanished"
        }
        title={title}
        description={descriptionNode}
        headerAction={headerAction}
        mobileListNotice={buildMobileListRecoveryNotice(props.scope)}
        listPane={listPane}
        detailPane={detailPane}
        onCloseMobileDetail={closeMobileDetail}
      />
      {dialogs}
    </>
  );
}

function HostsPageShellLayout(props: {
  readonly showListPane: boolean;
  readonly isMobile: boolean;
  readonly mobileDetailOpen: boolean;
  readonly unresolved: boolean;
  readonly title: string;
  readonly description: ReactNode;
  readonly headerAction: ReactNode | undefined;
  readonly mobileListNotice: ReactNode;
  readonly listPane: ReactNode;
  readonly detailPane: ReactNode;
  readonly onCloseMobileDetail: () => void;
}): ReactNode {
  if (!props.showListPane) {
    const pinned = !props.isMobile && !props.unresolved;
    return (
      <SettingsPanelShell
        title={props.title}
        description={props.description}
        headerAction={props.headerAction}
        fillHeight={pinned}
        bodyClassName={cn(
          "overflow-visible rounded-none border-none bg-transparent",
          pinned && "flex flex-col",
        )}
      >
        {props.detailPane}
      </SettingsPanelShell>
    );
  }

  if (props.isMobile) {
    return (
      <SettingsPanelShell
        title={props.title}
        description={props.description}
        headerAction={props.headerAction}
        fillHeight={false}
        bodyClassName={
          props.mobileDetailOpen
            ? "overflow-visible rounded-none border-none bg-transparent"
            : undefined
        }
      >
        {props.mobileDetailOpen ? (
          <div className="flex flex-col gap-3">
            <div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                data-testid="hosts-mobile-back"
                onClick={props.onCloseMobileDetail}
              >
                <ArrowLeft aria-hidden />
                Hosts
              </Button>
            </div>
            {props.detailPane}
          </div>
        ) : (
          <div className="flex max-h-[70vh] min-h-80 flex-col">
            {props.mobileListNotice}
            {props.listPane}
          </div>
        )}
      </SettingsPanelShell>
    );
  }

  return (
    <SettingsPanelShell
      title={props.title}
      description={props.description}
      headerAction={props.headerAction}
      fillHeight
    >
      <div
        data-testid="hosts-two-pane"
        className="flex h-full min-h-0 flex-row"
      >
        <nav
          aria-label="Hosts"
          className="flex min-h-0 w-[clamp(13rem,30%,17.5rem)] shrink-0 flex-col border-r border-border/60"
        >
          {props.listPane}
        </nav>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col p-4">
          {props.detailPane}
        </div>
      </div>
    </SettingsPanelShell>
  );
}

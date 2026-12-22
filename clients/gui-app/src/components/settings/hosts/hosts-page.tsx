import { environmentReadData } from "@/hooks/environment/environment-read-data";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ArrowLeft, CircleArrowUp, Plus } from "lucide-react";
import type { HostOs } from "@traycer/protocol/host/environment/host-os";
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
import { isOwnerPersonalSandbox } from "@/components/settings/host-scope/host-choice-consequence";
import { HostScopeGate } from "@/components/settings/host-scope/host-scope-gate";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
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
import { HostsPageLayout } from "@/components/settings/hosts/hosts-page-layout";
import {
  HostsListNavigationContext,
  type HostsListNavigation,
} from "@/components/settings/hosts/hosts-list-navigation";
import {
  SaveAndNextQueueProvider,
  type SaveAndNextArrival,
  type SaveAndNextField,
} from "@/components/settings/hosts/save-and-next";
import {
  HostSaveFeedbackProvider,
  type SaveAndNextArrivalContextValue,
} from "@/components/settings/hosts/tabs/providers/host-env-segment";
import {
  buildHostOsById,
  buildHostsListPresentation,
  buildHostsPageRows,
  compareSemver,
  formatHostsPageSubtitle,
  resolveHostOverviewRow,
  summaryByHostIdFromAnswer,
  SUSPENDED_SANDBOXES_INITIAL_LIMIT,
  type BuildHostsPageRowsInput,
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
import type { ConfigurationItem } from "@/hooks/environment/team/use-configuration-items-query";
import { useConfigurationHostListQuery } from "@/hooks/environment/use-configuration-host-list-query";
import {
  useHostOverridesSummaryQuery,
  type HostOverrideSummaryEntry,
} from "@/hooks/environment/use-host-overrides-summary-query";
import { useEnvironmentItemsByIdQuery } from "@/hooks/environment/use-provider-environment-items";
import { useSandboxList } from "@/hooks/sandboxes/use-sandbox-list-query";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { listedSandboxRows } from "@/lib/sandboxes/listed-sandbox-rows";
import {
  configurationOf,
  type EnvironmentPick,
} from "@/lib/settings-environment-pages";
import { navigateToSettingsSection } from "@/lib/settings-navigation";
import { signedInUserId, useAuthStore } from "@/stores/auth/auth-store";
import { useAddHostDialogStore } from "@/stores/settings/add-host-dialog-store";
import {
  readNotedDetailHostId,
  useHostsPageStore,
  type HostPageReturn,
  type HostProviderSegment,
} from "@/stores/settings/hosts-page-store";
import {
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
  readonly ownerLocalSandboxIds: ReadonlySet<string>;
  readonly latestVersion: string | null;
  readonly knownHostIds: readonly string[];
  readonly knownNames: ReadonlyMap<string, string>;
  readonly localHost: SettingsHostScope["host"];
  readonly summaryByHostId: ReadonlyMap<
    string,
    readonly HostOverrideSummaryEntry[]
  > | null;
  readonly hostOsById: ReadonlyMap<string, HostOs | null>;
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

const EMPTY_HOST_ID_SET: ReadonlySet<string> = new Set();

function resolvePersonalSandboxInventory(input: {
  readonly isPersonalPick: boolean;
  readonly membershipReady: boolean;
  readonly membershipHosts: BuildHostsPageRowsInput["fallbackMembers"];
  readonly envRecords: BuildHostsPageRowsInput["envRecords"];
  readonly scopeHosts: readonly HostScopeOption[];
  readonly viewerId: string | null;
  readonly summaryByHostId: ReadonlyMap<
    string,
    readonly HostOverrideSummaryEntry[]
  > | null;
}): {
  readonly fallbackMembers: BuildHostsPageRowsInput["fallbackMembers"];
  readonly ownerLocalSandboxIds: ReadonlySet<string>;
  readonly effectiveSummaryByHostId: ReadonlyMap<
    string,
    readonly HostOverrideSummaryEntry[]
  > | null;
} {
  if (!input.isPersonalPick) {
    return {
      fallbackMembers: [],
      ownerLocalSandboxIds: EMPTY_HOST_ID_SET,
      effectiveSummaryByHostId: input.summaryByHostId,
    };
  }
  if (!input.membershipReady) {
    return {
      fallbackMembers: input.membershipHosts,
      ownerLocalSandboxIds: EMPTY_HOST_ID_SET,
      effectiveSummaryByHostId: input.summaryByHostId,
    };
  }
  const activeRecords = input.envRecords.filter(
    (record) => record.hasLocalRow !== true,
  );
  const personalIds = new Set<string>([
    ...input.membershipHosts.map((host) => host.hostId),
    ...activeRecords.map((record) => record.hostId),
  ]);
  const ownerLocalSandboxes = input.scopeHosts.filter(
    (host) =>
      !personalIds.has(host.hostId) &&
      isOwnerPersonalSandbox(host, input.viewerId),
  );
  if (ownerLocalSandboxes.length === 0) {
    return {
      fallbackMembers: input.membershipHosts,
      ownerLocalSandboxIds: EMPTY_HOST_ID_SET,
      effectiveSummaryByHostId: input.summaryByHostId,
    };
  }
  const ownerLocalSandboxIds = new Set(
    ownerLocalSandboxes.map((host) => host.hostId),
  );
  const baseMembers: BuildHostsPageRowsInput["fallbackMembers"] =
    input.membershipHosts.length > 0
      ? input.membershipHosts
      : activeRecords.map((record) => ({
          hostId: record.hostId,
          name: record.hostLabel ?? record.hostId,
          isThisComputer: false,
          kind: record.kind === "sandbox" ? "sandbox" : "personal",
        }));
  const fallbackMembers: BuildHostsPageRowsInput["fallbackMembers"] = [
    ...baseMembers,
    ...ownerLocalSandboxes.map((host) => ({
      hostId: host.hostId,
      name: host.name,
      isThisComputer: false,
      kind: "sandbox" as const,
    })),
  ];
  let effectiveSummaryByHostId = input.summaryByHostId;
  if (input.summaryByHostId !== null) {
    const filtered = new Map(input.summaryByHostId);
    for (const hostId of ownerLocalSandboxIds) filtered.delete(hostId);
    effectiveSummaryByHostId = filtered;
  }
  return { fallbackMembers, ownerLocalSandboxIds, effectiveSummaryByHostId };
}

function useHostsPageInventory(
  scope: SettingsHostScope,
): HostsPageInventoryData {
  const viewerId = useAuthStore(signedInUserId);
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
  const listedHosts = environmentReadData(hostListQuery);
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
  const { fallbackMembers, ownerLocalSandboxIds, effectiveSummaryByHostId } =
    useMemo(
      () =>
        resolvePersonalSandboxInventory({
          isPersonalPick,
          membershipReady: membership.state === "ready",
          membershipHosts: membership.hosts,
          envRecords: listedHosts?.hosts ?? [],
          scopeHosts: globalScope.hosts,
          viewerId,
          summaryByHostId,
        }),
      [
        globalScope.hosts,
        isPersonalPick,
        listedHosts?.hosts,
        membership.hosts,
        membership.state,
        summaryByHostId,
        viewerId,
      ],
    );

  const { envHosts, stillLocalHosts, latestVersion } = useMemo(
    () =>
      isLocalPick
        ? { envHosts: [], stillLocalHosts: [], latestVersion: null }
        : buildHostsPageRows({
            isTeamEnvironment: isTeamPick,
            envRecords: listedHosts?.hosts ?? [],
            fallbackMembers,
            stillLocalRows,
            scopeHosts: globalScope.hosts,
            listedSandboxes,
            summaryByHostId: effectiveSummaryByHostId,
          }),
    [
      effectiveSummaryByHostId,
      fallbackMembers,
      globalScope.hosts,
      listedHosts?.hosts,
      isLocalPick,
      isTeamPick,
      listedSandboxes,
      stillLocalRows,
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
  const hostOsById = useMemo(
    () => buildHostOsById(globalScope.hosts, listedHosts?.hosts ?? []),
    [globalScope.hosts, listedHosts?.hosts],
  );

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
    ownerLocalSandboxIds,
    latestVersion,
    knownHostIds,
    summaryByHostId: effectiveSummaryByHostId,
    hostOsById,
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
  readonly mobileDetailVisible: boolean;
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

interface TrackedSaveAndNextArrival {
  readonly arrival: SaveAndNextArrival;
  readonly filterScopeKey: string | null;
  readonly providerId: string | null;
  readonly segment: HostProviderSegment | null;
}

function isTrackedArrivalValid(
  tracked: TrackedSaveAndNextArrival,
  current: {
    readonly environmentId: string | null;
    readonly tab: HostOverviewTab;
    readonly selectedHostId: string | null;
    readonly filterScopeKey: string | null;
    readonly providerId: string | null;
    readonly segment: HostProviderSegment | null;
  },
): boolean {
  if (tracked.arrival.environmentId !== current.environmentId) return false;
  if (tracked.arrival.tab !== current.tab) return false;
  if (tracked.filterScopeKey !== current.filterScopeKey) return false;
  if (tracked.providerId !== current.providerId) return false;
  if (tracked.segment !== current.segment) return false;
  if (
    current.selectedHostId !== null &&
    current.selectedHostId !== tracked.arrival.hostId &&
    current.selectedHostId !== tracked.arrival.fromHostId
  ) {
    return false;
  }
  return true;
}

function useSaveAndNextArrivalState(input: {
  readonly environmentId: string | null;
  readonly tab: HostOverviewTab;
  readonly selectedHostId: string | null;
  readonly filterScopeKey: string | null;
}): {
  readonly arrival: SaveAndNextArrival | null;
  readonly prepareArrival: (
    toHostId: string,
    field: SaveAndNextField | null,
  ) => void;
  readonly consumeArrival: (token: number) => void;
  readonly clearArrival: () => void;
} {
  const { environmentId, tab, selectedHostId, filterScopeKey } = input;
  const providerId = useHostsPageStore((state) => state.providerId);
  const segment = useHostsPageStore((state) => state.segment);
  const arrivalTokenRef = useRef(0);
  const [tracked, setTracked] = useState<TrackedSaveAndNextArrival | null>(
    null,
  );

  const prepareArrival = useCallback(
    (toHostId: string, field: SaveAndNextField | null): void => {
      if (field === null) {
        setTracked(null);
        return;
      }
      if (field.kind === "cli_path") {
        // The editor can show a fallback while the store remembers another provider.
        useHostsPageStore.getState().selectProvider(field.providerId, "cli");
      } else {
        useHostsPageStore.getState().clearFocusKey();
      }
      const store = useHostsPageStore.getState();
      arrivalTokenRef.current += 1;
      setTracked({
        arrival: {
          token: arrivalTokenRef.current,
          environmentId,
          tab,
          fromHostId: readNotedDetailHostId(),
          hostId: toHostId,
          field,
        },
        filterScopeKey,
        providerId: store.providerId,
        segment: store.segment,
      });
    },
    [environmentId, filterScopeKey, tab],
  );

  const consumeArrival = useCallback((token: number): void => {
    setTracked((prev) =>
      prev !== null && prev.arrival.token === token ? null : prev,
    );
  }, []);

  const clearArrival = useCallback((): void => {
    setTracked(null);
  }, []);

  const valid =
    tracked !== null &&
    isTrackedArrivalValid(tracked, {
      environmentId,
      tab,
      selectedHostId,
      filterScopeKey,
      providerId,
      segment,
    });
  if (tracked !== null && !valid) {
    setTracked(null);
  }
  const arrival = valid ? tracked.arrival : null;

  return { arrival, prepareArrival, consumeArrival, clearArrival };
}

function useSaveAndNextFilterScopeKey(
  filterSignature: string | null,
): string | null {
  const [tracker, setTracker] = useState<{
    readonly signature: string | null;
    readonly generation: number;
  }>(() => ({ signature: filterSignature, generation: 1 }));
  const generation =
    tracker.signature !== filterSignature
      ? tracker.generation + 1
      : tracker.generation;
  if (tracker.signature !== filterSignature) {
    setTracker({
      signature: filterSignature,
      generation,
    });
  }
  return filterSignature === null ? null : String(generation);
}

function useHostsDetailNavigation(input: {
  readonly environmentId: string | null;
  readonly tab: HostOverviewTab;
  readonly selectedHostId: string | null;
  readonly isFiltered: boolean;
  readonly filterSignature: string | null;
  readonly showListPane: boolean;
  readonly detailVisible: boolean;
  readonly settableFilteredHostIds: readonly string[];
  readonly rowById: ReadonlyMap<string, HostListRowItem>;
  readonly selectHostById: (hostId: string) => void;
}): {
  readonly listNavigation: HostsListNavigation;
  readonly envItems: readonly ConfigurationItem[] | null;
  readonly filterScopeKey: string | null;
  readonly readNavigationGeneration: () => number;
  readonly bumpNavigationGeneration: () => void;
  readonly arrivalContextValue: SaveAndNextArrivalContextValue;
  readonly prepareArrival: (
    toHostId: string,
    field: SaveAndNextField | null,
  ) => void;
  readonly clearArrival: () => void;
  readonly detailContainer: HTMLDivElement | null;
  readonly setDetailContainerNode: (node: HTMLDivElement | null) => void;
} {
  const {
    environmentId,
    tab,
    selectedHostId,
    isFiltered,
    filterSignature,
    showListPane,
    detailVisible,
    settableFilteredHostIds,
    rowById,
    selectHostById,
  } = input;

  const providerId = useHostsPageStore((state) => state.providerId);
  const segment = useHostsPageStore((state) => state.segment);
  const filterScopeKey = useSaveAndNextFilterScopeKey(filterSignature);

  const navigationGenerationRef = useRef(0);
  const bumpNavigationGeneration = useCallback((): void => {
    navigationGenerationRef.current += 1;
  }, []);
  const readNavigationGeneration = useCallback(
    (): number => navigationGenerationRef.current,
    [],
  );
  useLayoutEffect(() => {
    navigationGenerationRef.current += 1;
    return () => {
      navigationGenerationRef.current += 1;
    };
  }, [
    detailVisible,
    environmentId,
    filterScopeKey,
    providerId,
    segment,
    showListPane,
    tab,
  ]);

  const envItemsQuery = useEnvironmentItemsByIdQuery({
    environmentId,
    enabled:
      isFiltered &&
      environmentId !== null &&
      (tab === "variables" || tab === "providers"),
  });

  const advanceRef = useRef<(() => void) | null>(null);
  const registerAdvance = useCallback((advance: () => void): (() => void) => {
    advanceRef.current = advance;
    return () => {
      if (advanceRef.current === advance) {
        advanceRef.current = null;
      }
    };
  }, []);

  const { arrival, prepareArrival, consumeArrival, clearArrival } =
    useSaveAndNextArrivalState({
      environmentId,
      tab,
      selectedHostId,
      filterScopeKey,
    });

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

  const arrivalContextValue = useMemo<SaveAndNextArrivalContextValue>(
    () => ({
      arrival,
      consumeArrival,
    }),
    [arrival, consumeArrival],
  );

  const [detailContainer, setDetailContainer] = useState<HTMLDivElement | null>(
    null,
  );
  const setDetailContainerNode = useCallback(
    (node: HTMLDivElement | null): void => {
      setDetailContainer(node);
    },
    [],
  );

  return {
    listNavigation,
    envItems: envItemsQuery.data ?? null,
    filterScopeKey,
    readNavigationGeneration,
    bumpNavigationGeneration,
    arrivalContextValue,
    prepareArrival,
    clearArrival,
    detailContainer,
    setDetailContainerNode,
  };
}

function buildOverviewPageContext(input: {
  readonly inventory: HostsPageInventoryData;
  readonly selectedRow: HostListRowItem | null;
}): HostOverviewPageContextValue {
  const { inventory, selectedRow } = input;
  const isSelectedStillLocal = selectedRow?.isStillLocal === true;
  const isSelectedLocalSandbox =
    selectedRow !== null &&
    inventory.ownerLocalSandboxIds.has(selectedRow.hostId);
  const isLocalSettingsHost =
    inventory.isLocalPick ||
    isSelectedStillLocal ||
    isSelectedLocalSandbox ||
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

function HostsPageDetailContent(props: {
  readonly hideDetail: boolean;
  readonly showListPane: boolean;
  readonly filterScopeKey: string | null;
  readonly readNavigationGeneration: () => number;
  readonly listNavigation: HostsListNavigation;
  readonly detailContainer: HTMLDivElement | null;
  readonly envItems: readonly ConfigurationItem[] | null;
  readonly editableHostIds: readonly string[];
  readonly hostOsById: ReadonlyMap<string, HostOs | null>;
  readonly summaryByHostId: ReadonlyMap<
    string,
    readonly HostOverrideSummaryEntry[]
  > | null;
  readonly prepareArrival: (
    toHostId: string,
    field: SaveAndNextField | null,
  ) => void;
  readonly arrivalContextValue: SaveAndNextArrivalContextValue;
  readonly overviewPageContext: HostOverviewPageContextValue;
  readonly setDetailContainerNode: (node: HTMLDivElement | null) => void;
  readonly detailScope: SettingsHostScope;
  readonly tab: HostOverviewTab;
  readonly onSelectTab: HostOverviewSelectTab;
}): ReactNode {
  if (props.hideDetail) return null;
  return (
    <HostsListNavigationContext.Provider
      value={props.showListPane ? props.listNavigation : null}
    >
      <SaveAndNextQueueProvider
        enabled={props.showListPane}
        detailContainer={props.detailContainer}
        envItems={props.envItems}
        environmentId={props.overviewPageContext.environmentId}
        editableHostIds={props.editableHostIds}
        hostOsById={props.hostOsById}
        summaryByHostId={props.summaryByHostId}
        readNavigationGeneration={props.readNavigationGeneration}
        prepareArrival={props.prepareArrival}
      >
        {(hostHasField) => (
          <HostSaveFeedbackProvider
            feedback={
              props.showListPane
                ? {
                    filterScopeKey: props.filterScopeKey,
                    terminalHostLabel: (hostId, field) => {
                      if (props.filterScopeKey === null) return null;
                      const nextHostId =
                        props.listNavigation.readNextHostId(hostId);
                      if (
                        nextHostId !== null &&
                        hostHasField(nextHostId, field)
                      ) {
                        return null;
                      }
                      return props.listNavigation.hostLabel(hostId);
                    },
                  }
                : null
            }
            arrival={props.showListPane ? props.arrivalContextValue : null}
          >
            <HostOverviewPageContext.Provider value={props.overviewPageContext}>
              <div
                ref={props.setDetailContainerNode}
                data-testid="hosts-detail-pane"
                className="flex min-h-0 min-w-0 flex-1 flex-col"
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
              </div>
            </HostOverviewPageContext.Provider>
          </HostSaveFeedbackProvider>
        )}
      </SaveAndNextQueueProvider>
    </HostsListNavigationContext.Provider>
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
  const detailVisible =
    !hideDetail && (!showListPane || !isMobile || mobileDetailOpen);
  const filterSignature = presentation.isFiltered
    ? JSON.stringify([
        query.trim().toLowerCase(),
        differs,
        hostFilter,
        hostFilterLabel,
      ])
    : null;

  const {
    listNavigation,
    envItems,
    filterScopeKey,
    readNavigationGeneration,
    bumpNavigationGeneration,
    arrivalContextValue,
    prepareArrival,
    clearArrival,
    detailContainer,
    setDetailContainerNode,
  } = useHostsDetailNavigation({
    environmentId: overviewPageContext.environmentId,
    tab: props.tab,
    selectedHostId,
    isFiltered: presentation.isFiltered,
    filterSignature,
    showListPane,
    detailVisible,
    settableFilteredHostIds: presentation.settableFilteredHostIds,
    rowById,
    selectHostById,
  });

  const handleSelectListRow = useCallback(
    (row: HostListRowItem): void => {
      bumpNavigationGeneration();
      clearArrival();
      selectHostById(row.hostId);
      openMobileDetail();
    },
    [bumpNavigationGeneration, clearArrival, openMobileDetail, selectHostById],
  );

  const viewerId = useAuthStore((s) => s.contextMetadata?.userId ?? null);
  const batchScope = JSON.stringify([
    viewerId,
    inventory.resolvedEnvironmentId,
  ]);
  const [batchOwner, setBatchOwner] = useState<string | null>(null);
  const batchUpdateOpen = batchOwner !== null;
  const canConfirmBatch = inventory.canEdit && batchOwner === batchScope;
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
      (presentation.filteredRows ?? inventory.envHosts).filter((host) => {
        if (host.isStillLocal || !host.canUpdate) return false;
        // A cleared row stays visible for inspection, outside the filter.
        if (!differs || host.hostId !== stickHostId) return true;
        if (hostFilter === null) return host.hasDifferences;
        return (
          hostFilter.includes(host.hostId) &&
          (inventory.summaryByHostId === null || host.hasDifferences)
        );
      }),
    [
      differs,
      hostFilter,
      inventory.envHosts,
      inventory.summaryByHostId,
      presentation.filteredRows,
      stickHostId,
    ],
  );
  const batchTargetVersion = useMemo(
    () =>
      highestTargetVersion(
        updatableHosts,
        presentation.isFiltered ? null : inventory.latestVersion,
      ),
    [inventory.latestVersion, presentation.isFiltered, updatableHosts],
  );

  const runningEnvHosts = useMemo(
    () =>
      inventory.ownerLocalSandboxIds.size === 0
        ? inventory.envHosts
        : inventory.envHosts.filter(
            (row) => !inventory.ownerLocalSandboxIds.has(row.hostId),
          ),
    [inventory.envHosts, inventory.ownerLocalSandboxIds],
  );
  const editableHostIds = useMemo(
    () =>
      inventory.canEdit
        ? presentation.settableFilteredHostIds.filter(
            (hostId) => !inventory.ownerLocalSandboxIds.has(hostId),
          )
        : [],
    [
      inventory.canEdit,
      inventory.ownerLocalSandboxIds,
      presentation.settableFilteredHostIds,
    ],
  );
  const title = inventory.isLocalPick ? "Host" : "Hosts";
  const subtitleText = resolveHostsSubtitleText({
    isLocalPick: inventory.isLocalPick,
    isPersonalPick: inventory.isPersonalPick,
    isTeamPick: inventory.isTeamPick,
    totalRows,
    envName: inventory.envName,
    envHosts: runningEnvHosts,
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

  const detailPane = (
    <HostsPageDetailContent
      hideDetail={hideDetail}
      showListPane={showListPane}
      filterScopeKey={filterScopeKey}
      readNavigationGeneration={readNavigationGeneration}
      listNavigation={listNavigation}
      detailContainer={detailContainer}
      envItems={envItems}
      editableHostIds={editableHostIds}
      hostOsById={inventory.hostOsById}
      summaryByHostId={inventory.summaryByHostId}
      prepareArrival={prepareArrival}
      arrivalContextValue={arrivalContextValue}
      overviewPageContext={overviewPageContext}
      setDetailContainerNode={setDetailContainerNode}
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
      differs={differs}
      listSegment={listSegment}
      canEdit={inventory.canEdit}
      reveal={reveal}
      onQueryChange={(next) => {
        bumpNavigationGeneration();
        clearArrival();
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
      onToggleDiffers={() => {
        bumpNavigationGeneration();
        clearArrival();
        toggleDiffers();
      }}
      onClearHostFilter={() => {
        bumpNavigationGeneration();
        clearArrival();
        clearHostFilter();
      }}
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
      <HostsPageLayout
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
        mobileListNotice={buildMobileListRecoveryNotice(props.scope)}
        listPane={listPane}
        detailPane={detailPane}
        onCloseMobileDetail={closeMobileDetail}
      />
      {dialogs}
    </>
  );
}

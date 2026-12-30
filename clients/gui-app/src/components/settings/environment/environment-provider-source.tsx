import { SettingsPageLoading } from "@/components/settings/settings-page-loading";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useState,
  type ReactNode,
} from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { EnvironmentProfileRecords } from "@traycer-clients/shared/host-client/profile-record-actions";
import { isProviderKeyProviderId } from "@traycer-clients/shared/host-client/provider-api-key-change";
import {
  useCloudProviderApiKeyQuery,
  useCloudProviderKeyScope,
} from "@/hooks/providers/use-cloud-provider-api-key-query";
import { CloudProviderApiKeySection } from "./cloud-provider-api-key-section";
import {
  PROVIDER_DISPLAY_NAMES,
  type ProviderCliState,
  type ProviderId,
  type ProviderProfile,
} from "@traycer/protocol/host/provider-schemas";
import { packIdForProviderInEnvironment } from "@traycer/protocol/host/provider-pack-map";
import type { GuiHarnessId } from "@traycer/protocol/host/index";
import { useContext } from "react";
import { HostsDifferMenu } from "./hosts-differ-menu";
import { useEnvironmentHostOverridesOfKindQuery } from "@/hooks/environment/use-host-overrides-query";
import { parseCliOverride } from "@/components/settings/hosts/tabs/providers/cli-path-model";
import { harnessIdOfProvider } from "@traycer/protocol/host/environment/item-identity";
import { AMBIENT_PROFILE_ID_SENTINEL } from "@traycer/protocol/host/agent/shared";
import type {
  EnvironmentOs,
  EnvironmentSecret,
} from "@traycer/protocol/host/environment-schemas";
import type {
  EnvironmentConfigurationItemWriteResponse,
  EnvironmentPlan,
} from "@traycer/protocol/host/environment/configuration-contracts";
import {
  ProvidersShell,
  ProvidersLayout,
  ProviderSections,
} from "../panels/providers-layout";
import {
  PROVIDERS_COPY,
  PROVIDER_TAB_ORDER,
  type ProviderTabKey,
  providerSupportsPersonalProfileSignIn,
} from "@/components/settings/panels/provider-settings-tabs";
import {
  useTeamViewingHostWithInventoryRetention,
  type TeamViewingHost,
} from "@/hooks/environment/team/use-team-viewing-host";
import type { ConfigurationItem } from "@/hooks/environment/team/use-configuration-items-query";
import {
  PersonalProviderProfileLogin,
  type PersonalProfileLoginRequest,
} from "./personal-provider-profile-login";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Switch } from "@/components/ui/switch";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useBoundedRead } from "@/hooks/environment/team/use-bounded-read";
import {
  ORDERED_PROVIDERS,
  guiHarnessIdToProviderId,
  providerIdToGuiHarnessId,
  providerCliIdForHarness,
} from "@/lib/provider-ordering";
import { useProvidersFocusStore } from "@/stores/settings/providers-focus-store";
import { useConfigurationProviderItemsQuery } from "@/hooks/environment/team/use-provider-items-query";
import { useConfigurationPlansQuery } from "@/hooks/environment/team/use-plans-query";
import { useHostOverridesSummaryReadQuery } from "@/hooks/environment/use-host-overrides-summary-query";
import {
  ENVIRONMENT_ITEM_WRITE_FAILED,
  findProviderEnvironmentItem,
  resolveCloudProviderEnabled,
  usePutProviderEnvironmentItemMutation,
} from "@/hooks/environment/use-provider-environment-items";
import { useEnvironmentCloudQuery } from "@/hooks/environment/use-environment-cloud";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import type { HostRpcRegistry } from "@/lib/host";
import { Button } from "@/components/ui/button";
import { ChevronDown } from "lucide-react";
import { configurationProfileValueSchema } from "@/hooks/environment/team/configuration-item-values";
import type { HostProviderSegment } from "@/stores/settings/hosts-page-store";
import { ConfigurationOsPicker } from "./configuration-os-picker";
import { TeamProviderWriteFeedback } from "./configuration-write-feedback";
import {
  configurationWriteIssue,
  type ConfigurationWriteIssue,
} from "./configuration-write-issue";
import { ConfigurationVariableEditor } from "./configuration-variable-editor";
import {
  useConfigurationItemWrites,
  type ConfigurationItemWrites,
} from "./configuration-item-writes";
import {
  TeamPackRows,
  type EnvironmentPackHostMenu,
} from "./team-provider-items";
import { TeamViewingHostBinding } from "./team-viewing-host-binding";
import {
  EnvironmentNoProfileRateLimits,
  EnvironmentSelectedProfileLimits,
} from "./environment-selected-profile-limits";
import { ConfigurationProfiles } from "./team-configuration-profiles";
import {
  TeamProviderRecordsContext,
  useTeamProviderRecordsRead,
  type TeamProviderRecords,
} from "./team-provider-records";
import { TeamSyncedProviderProfiles } from "./team-synced-provider-profiles";
import {
  accountProfileRows,
  answeredProfileRecords,
  type AnsweredProfileRecords,
  type AccountProfileRow,
} from "./account-profile-rows";
import { ProviderRowDetails } from "@/components/settings/details/provider-row-details";
import {
  cloudProviderStanding,
  teamProviderStateWord,
  type CloudProviderStanding,
} from "./team-provider-state-word";
import { ConfigurationReadFailed } from "./team-read-failed";
import { PROVIDERS } from "@/components/settings/panels/providers-settings.definitions";
import { SettingsGroup } from "@/components/settings/settings-group";
import { SettingsRow } from "@/components/settings/settings-row";
import { PROVIDER_ENV_TAB_SUBTITLE } from "@/components/settings/panels/provider-env-subtitle";
import { EnvironmentProvidersGlobalStatus } from "@/components/settings/panels/providers-global-status";
import { FallbackCrossLinkRow } from "@/components/settings/panels/fallback/fallback-cross-link-row";
import { TraycerSubscriptionSection } from "@/components/settings/panels/traycer-subscription-section";
import {
  canManageTeamProviderAccounts,
  mayChangeConfiguration,
  useCanEditConfiguration,
  useConfigurationEnvironmentId,
  useConfigurationIsPersonal,
  useConfigurationSource,
  type ConfigurationSource,
} from "./configuration-source";
import {
  ConfigurationScopePanel,
  EditingScope,
  HostScopeDropdown,
  type SharedScope,
} from "./configuration-scope-panel";
import { useConfigurationName } from "./team-pick-label";
import type { HostOverrideSummaryHostRead } from "@traycer-clients/shared/environment/host-overrides";
import type { CloudProviderKeyScope } from "@/hooks/providers/use-cloud-provider-api-key-query";
import { useEnvironmentReachLine } from "./environment-reach-line";
import { UsedByHostsLabel } from "./environment-host-controls";
import {
  diffingHostIdsFor,
  specificOsesOf,
  useEnvironmentOverrideHostList,
  EnvironmentHostsCompleteContext,
  type EnvironmentOverrideHost,
} from "./environment-host-controls-model";
import { CloudProviderOptionsGroups } from "./cloud-provider-options-groups";
import { CloudProviderPermissionsSection } from "./cloud-provider-permissions-section";
import { CloudModelProvidersSection } from "./cloud-model-providers-section";
import { EnvironmentLocalSignInDialog } from "./environment-local-sign-in-dialog";
import { EnvironmentProfileLaunchCommand } from "./environment-profile-launch-command";
import {
  computerProviderState,
  environmentAccountDetails,
  environmentLocalSignInStatus,
  matchedHostProfileForRow,
} from "./environment-provider-accounts";
import {
  OFFLINE_REPORT_CACHE_MS,
  useEnvironmentProviderComputers,
  type EnvironmentProviderComputer,
} from "./use-environment-provider-computers";

type RailClass = "configured" | "unconfigured" | "unknown";

interface ProviderRailRow {
  readonly providerId: ProviderId;
  readonly railClass: RailClass;
  readonly hasCloudAuth: boolean;
  readonly subtitle: string | null;
}

interface TeamSignInRequest {
  readonly providerId: ProviderId;
  readonly profileId: string;
  readonly hostId: string;
}

const MODEL_PROVIDERS_CLOUD_PROVIDERS: ReadonlySet<ProviderId> = new Set([
  "opencode",
]);

function useTeamSignInIntent(
  scope: TeamViewingHost,
  personal: boolean,
  onIntent: (request: TeamSignInRequest) => void,
): void {
  const harnessId = useProvidersFocusStore((state) => state.focusHarnessId);
  const hostId = useProvidersFocusStore((state) => state.focusTargetHostId);
  const profileId = useProvidersFocusStore((state) => state.focusProfileId);
  const startSignIn = useProvidersFocusStore((state) => state.startSignIn);
  const providerId =
    harnessId === null ? null : providerCliIdForHarness(harnessId);
  const viewedHostId = scope.viewingHost?.hostId ?? null;
  useEffect(() => {
    if (
      !startSignIn ||
      profileId === null ||
      hostId === null ||
      providerId === null
    )
      return;
    if (
      !personal &&
      profileId !== AMBIENT_PROFILE_ID_SENTINEL &&
      viewedHostId !== hostId
    ) {
      if (scope.canSelectHost(hostId)) scope.selectHost(hostId);
      return;
    }
    onIntent({ providerId, profileId, hostId });
    useProvidersFocusStore.getState().clearFocusHarnessId();
    useProvidersFocusStore.getState().clearFocusTab();
  }, [
    startSignIn,
    profileId,
    hostId,
    providerId,
    personal,
    viewedHostId,
    scope,
    onIntent,
  ]);
}

export function EnvironmentProviderSource(): ReactNode {
  const environmentId = useConfigurationEnvironmentId();
  if (environmentId === null) return null;
  return (
    <ConfigurationScopePanel section="providers" environmentId={environmentId}>
      {(scope) => (
        <EnvironmentProviders {...scope} environmentId={environmentId} />
      )}
    </ConfigurationScopePanel>
  );
}

function restoredProviderTab(
  provider: SharedScope["provider"],
): ProviderTabKey | null {
  switch (provider?.segment) {
    case "sign-in":
      return "usage";
    case "cli":
      return "general";
    case "env":
      return "env";
    case "permissions":
      return "permissions";
    case "model-providers":
      return "modelProviders";
    default:
      return null;
  }
}

/**
 * Each navigation to a provider (a link, a sign-in, an arrival from a host
 * view) shows its detail on a phone; the rail settling on a default does not.
 */
function usePhoneProviderReveal(arrived: boolean): {
  readonly phoneReveal: number | null;
  readonly revealDetail: () => void;
} {
  const linkHarness = useProvidersFocusStore((state) => state.focusHarnessId);
  const [phoneReveal, setPhoneReveal] = useState<number | null>(() =>
    arrived || linkHarness !== null ? 0 : null,
  );
  const revealDetail = useCallback(
    () => setPhoneReveal((count) => (count ?? 0) + 1),
    [],
  );
  const [seenLink, setSeenLink] = useState(linkHarness);
  if (linkHarness !== seenLink) {
    setSeenLink(linkHarness);
    if (linkHarness !== null) revealDetail();
  }
  return { phoneReveal, revealDetail };
}

function EnvironmentProviders(
  props: SharedScope & { readonly environmentId: string },
): ReactNode {
  const source = useConfigurationSource();
  const { environmentId } = props;
  const environmentName = useConfigurationName();
  const reachLine = useEnvironmentReachLine({
    localHostName: null,
    usedOnHostName: null,
  });
  const personal = useConfigurationIsPersonal();
  const canSignIn = canManageTeamProviderAccounts(source);
  const keyScope = useCloudProviderKeyScope();
  const keyQuery = useCloudProviderApiKeyQuery(keyScope);
  const query = useConfigurationProviderItemsQuery();
  const read = useBoundedRead(query);
  const scope = useTeamViewingHostWithInventoryRetention(
    OFFLINE_REPORT_CACHE_MS,
  );
  const records = useTeamProviderRecordsRead();
  const computers = useEnvironmentProviderComputers(
    scope.hosts,
    keyScope,
    personal,
    null,
  );
  const { hosts: overrideHosts, complete: hostsComplete } =
    useEnvironmentOverrideHostList();
  const overrideSummary = useHostOverridesSummaryReadQuery({
    environmentId,
    enabled: true,
  });
  const canEdit = useCanEditConfiguration();
  const items = query.data ?? [];
  const [providerId, setProviderId] = useState<ProviderId>(
    () => props.provider?.providerId ?? "claude-code",
  );
  const [preferredTab, setPreferredTab] = useState<ProviderTabKey | null>(
    () => props.provider?.environmentTab ?? restoredProviderTab(props.provider),
  );
  const {
    canEditSignIns,
    signInRequest,
    setSignInRequest,
    personalLogin,
    setPersonalLogin,
  } = useSignInRequests(source);
  const [personalFocus, setPersonalFocus] = useState<string | null>(null);
  const [os, setOs] = useState<EnvironmentOs>("any");
  const [feedback, setFeedback] = useState<ProviderWriteIssue | null>(null);
  const onIssue = (issue: ConfigurationWriteIssue): void => {
    setFeedback(issue === null ? null : { providerId, issue });
  };
  const onOutcome = (result: EnvironmentConfigurationItemWriteResponse): void =>
    onIssue(configurationWriteIssue(result));
  const writes = useConfigurationItemWrites(query, onOutcome);
  const [userPicked, setUserPicked] = useState(props.provider !== null);
  const { phoneReveal, revealDetail } = usePhoneProviderReveal(
    props.provider !== null,
  );
  const onSignInIntent = useCallback(
    (request: TeamSignInRequest): void => {
      revealDetail();
      setUserPicked(true);
      setProviderId(request.providerId);
      setPreferredTab("usage");
      if (personal && request.profileId !== AMBIENT_PROFILE_ID_SENTINEL) {
        if (
          canEditSignIns &&
          providerSupportsPersonalProfileSignIn(request.providerId)
        )
          setPersonalLogin(request);
        return;
      }
      const allowed =
        request.profileId === AMBIENT_PROFILE_ID_SENTINEL
          ? canEditSignIns
          : canSignIn;
      setSignInRequest(allowed ? request : null);
    },
    [
      canSignIn,
      canEditSignIns,
      personal,
      revealDetail,
      setSignInRequest,
      setPersonalLogin,
    ],
  );
  useTeamSignInIntent(scope, personal, onSignInIntent);
  const [seenRailKey, setSeenRailKey] = useState<string | null>(null);
  const answeredRecords = answeredProfileRecords(keyQuery);
  const listing = accountProfileListing({
    items: query.data,
    records: answeredRecords,
    personal,
  });
  const rows = useProviderRailRows(listing.railItems, keyQuery, computers);
  const { cloudRailRows, enabledCount, selectedEnabled } =
    buildCloudProviderRailRows(rows, items, providerId);

  const railKey = rows
    .map((row) => `${row.providerId}:${row.railClass}`)
    .join("|");
  const adjustment = providerRailAdjustment({
    picked: userPicked,
    ready: query.data !== undefined,
    seenRailKey,
    railKey,
    rows,
    providerId,
  });
  if (adjustment !== null) {
    setSeenRailKey(adjustment.railKey);
    if (adjustment.providerId !== providerId) {
      setProviderId(adjustment.providerId);
      setPreferredTab(null);
    }
  }
  const selectProvider = (next: ProviderId): void => {
    setUserPicked(true);
    setProviderId(next);
    const focus = useProvidersFocusStore.getState();
    const tab = PROVIDER_TAB_ORDER.find((tab) => tab === focus.focusTab);
    setPreferredTab(focus.startSignIn ? "usage" : (tab ?? null));
    setSignInRequest(null);
    setPersonalLogin(null);
    setPersonalFocus(null);
  };
  const { nextProvider, nextTab } = useProvidersDeepLinkSelection({
    providerId,
    preferredTab,
    userPicked,
    scope,
    personal,
  });
  if (nextProvider !== null) selectProvider(nextProvider);
  if (nextTab !== null) setPreferredTab(nextTab);
  const harness = providerIdToGuiHarnessId(providerId);
  const canonicalHarnessId = harnessIdOfProvider(providerId);
  const providerName = PROVIDER_DISPLAY_NAMES[providerId];
  const profileRows = listing.rows.filter(
    ({ item }) =>
      configurationProfileValueSchema.parse(item.value).harnessId === harness,
  );
  const profileRowsById = environmentProfileRowIds(
    profileRows,
    records,
    answeredRecords.list,
    providerId,
  );
  const accountDetails = environmentAccountDetails(
    computers,
    providerId,
    profileRowsById,
  );
  const personalFocusKey = resolvePersonalFocusKey(
    personalFocus,
    profileRowsById,
    harness,
  );
  const { viewingComputer, viewingHostId, viewingProviderState, hostMenu } =
    useResolvedViewingComputer(computers, scope, providerId);
  const matchedHostProfile = (rowKey: string): ProviderProfile | null =>
    matchedHostProfileForRow(viewingProviderState, rowKey, profileRowsById);
  const onSignInRateLimitProfile = (
    targetProfileId: string,
    hostId: string,
  ): void => {
    if (personal) {
      setPersonalLogin({ providerId, profileId: targetProfileId, hostId });
      return;
    }
    setSignInRequest({ providerId, profileId: targetProfileId, hostId });
  };
  const renderSelectedProfileLimits = (selectedRowKey: string): ReactNode => (
    <EnvironmentSelectedProfileLimits
      providerId={providerId}
      selectedRowKey={selectedRowKey}
      profileRowsById={profileRowsById}
      computer={viewingComputer}
      onSignInProfile={onSignInRateLimitProfile}
    />
  );
  const renderLaunchCommand = (rowKey: string): ReactNode => (
    <EnvironmentProfileLaunchCommand
      key={`${providerId}:${rowKey}`}
      providerId={providerId}
      rowKey={rowKey}
      profileRowsById={profileRowsById}
      computers={computers}
    />
  );
  const noProfiles = hasNoEnvironmentProfiles({
    personal,
    profileRowsCount: profileRows.length,
    records,
    providerId,
  });
  const headerAction = (
    <EnvironmentHeaderGlobalStatus
      viewingComputer={viewingComputer}
      refetchItems={query.refetch}
      refetchKeys={keyQuery.refetch}
    />
  );

  const { packId, pack } = resolveEnvironmentPackInfo({
    providerId,
    personal,
    items,
  });

  const { tabs, activeTab, inertTabs } = resolveEnvironmentProviderTabState({
    providerId,
    keyData: keyQuery.data,
    preferredTab,
    selectedEnabled,
  });
  useSyncEnvironmentProviderLocation({
    userPicked,
    recorded: props.provider,
    providerId,
    activeTab,
    onLocationChange: props.onLocationChange,
  });

  const profiles = (
    <ConfigurationProfiles
      key={personalFocusKey ?? undefined}
      providerId={providerId}
      providerLabel={providerName}
      environmentName={environmentName}
      profiles={profileRows}
      accountDetails={accountDetails}
      focusProfileKey={personalFocusKey}
      onProfileSignIn={resolvePersonalProfileSignIn({
        personal,
        canEditSignIns,
        providerId,
        hostId: viewingHostId,
        setPersonalLogin,
      })}
      matchedHostProfile={matchedHostProfile}
      renderProfileLimits={renderSelectedProfileLimits}
      renderLaunchCommand={renderLaunchCommand}
      onOutcome={onOutcome}
    />
  );

  const renderSection = (tab: ProviderTabKey): ReactNode => (
    <EnvironmentProviderTabSection
      tab={tab}
      environmentId={environmentId}
      personal={personal}
      canEdit={canEdit}
      providerId={providerId}
      providerName={providerName}
      harness={harness}
      canonicalHarnessId={canonicalHarnessId}
      items={items}
      packId={packId}
      pack={pack}
      cliHosts={buildCliHostsAction({
        selectedEnabled,
        overrideHosts,
        chooseHost: props.chooseHost,
        providerId,
        activeTab,
      })}
      overrideHosts={overrideHosts}
      overrideSummary={overrideSummary.data}
      os={os}
      onOsChange={setOs}
      writes={writes}
      keyScope={keyScope}
      keyQuery={keyQuery}
      profiles={profiles}
      accountDetails={accountDetails}
      signInRequest={signInRequest}
      onSignInHandled={() => setSignInRequest(null)}
      viewingComputer={viewingComputer}
      onOutcome={onOutcome}
      matchedHostProfile={matchedHostProfile}
      renderProfileLimits={renderSelectedProfileLimits}
      renderLaunchCommand={renderLaunchCommand}
      noProfiles={noProfiles}
      hostMenu={hostMenu}
    />
  );

  const isLastEnabled = selectedEnabled && enabledCount <= 1;

  return (
    <EnvironmentHostsCompleteContext.Provider value={hostsComplete}>
      <TeamProviderRecordsContext.Provider value={records}>
        <TeamViewingHostBinding hostId={viewingHostId} unavailable={null}>
          {null}
        </TeamViewingHostBinding>
        <ProvidersShell
          title={PROVIDERS_COPY.title}
          scopeControl={
            <ProviderScopeControl
              tab={activeTab}
              hosts={overrideHosts}
              chooseHost={props.chooseHost}
              providerId={providerId}
              selectedEnabled={selectedEnabled}
              os={os}
            />
          }
          description={reachLine ?? PROVIDERS_COPY.description}
          headerAction={headerAction}
        >
          <div className="flex flex-col md:h-full md:min-h-0">
            <ProviderWriteFeedback feedback={feedback} selected={providerId} />
            {!listing.ready && !read.failed ? (
              <SettingsPageLoading>Loading providers…</SettingsPageLoading>
            ) : null}
            {read.failed ? (
              <ConfigurationReadFailed page="providers" onRetry={read.retry} />
            ) : null}
            {listing.ready ? (
              <div className="flex-1 md:min-h-0">
                <ProvidersLayout
                  providerId={providerId}
                  rows={cloudRailRows}
                  statusFilter
                  phone={{
                    revealKey: phoneReveal,
                    onReopen: () => setUserPicked(true),
                  }}
                  onSelect={(next) => {
                    const focus = useProvidersFocusStore.getState();
                    focus.clearFocusHarnessId();
                    focus.clearFocusTab();
                    selectProvider(next);
                  }}
                >
                  <ProviderSections
                    key={providerId}
                    providerId={providerId}
                    badge={null}
                    action={
                      <CloudProviderEnabledAction
                        environmentId={environmentId}
                        providerId={providerId}
                        items={items}
                        enabled={selectedEnabled}
                        isLastEnabled={isLastEnabled}
                        canEdit={canEdit}
                        onIssue={onIssue}
                      />
                    }
                    footer={null}
                    tabs={tabs}
                    activeTab={activeTab}
                    onActiveTabChange={(tab) => {
                      setUserPicked(true);
                      setPreferredTab(tab);
                    }}
                    inertTabs={inertTabs}
                    offHintNamesKey={isProviderKeyProviderId(providerId)}
                    canEnable={canEdit}
                    environmentName={environmentName}
                    renderSection={renderSection}
                  />
                </ProvidersLayout>
              </div>
            ) : null}
          </div>
        </ProvidersShell>
        <ProviderSignInDialogs
          computers={computers}
          source={source}
          personal={personal}
          canEdit={canEditSignIns}
          signInRequest={signInRequest}
          personalLogin={personalLogin}
          profileRows={profileRows}
          profileRowsById={profileRowsById}
          onOutcome={onOutcome}
          onCloseLocal={() => setSignInRequest(null)}
          onClosePersonal={() => setPersonalLogin(null)}
          onAddAsNew={(hostId) =>
            setPersonalLogin({ providerId, profileId: null, hostId })
          }
          onSignedIn={(profileId) => {
            setPersonalFocus(profileId);
            setPersonalLogin(null);
            void query.refetch();
            void keyQuery.refetch();
          }}
        />
      </TeamProviderRecordsContext.Provider>
    </EnvironmentHostsCompleteContext.Provider>
  );
}

interface ProviderWriteIssue {
  readonly providerId: ProviderId;
  readonly issue: NonNullable<ConfigurationWriteIssue>;
}

function useResolvedViewingComputer(
  computers: readonly EnvironmentProviderComputer[],
  scope: TeamViewingHost,
  providerId: ProviderId,
): {
  readonly viewingComputer: EnvironmentProviderComputer | null;
  readonly viewingHostId: string | null;
  readonly viewingProviderState: ProviderCliState | undefined;
  readonly hostMenu: EnvironmentPackHostMenu | null;
} {
  const viewingComputer = resolveViewingComputer(
    computers,
    scope.viewingHost?.hostId ?? null,
  );
  const viewingHostId = viewingComputer?.hostId ?? null;
  const namedViewingClient = useHostClientForHostId(viewingHostId);
  const viewingComputerClient = resolveViewingComputerClient(
    viewingComputer,
    scope,
    namedViewingClient,
  );
  const viewingProviderState = liveViewingProviderState(
    viewingComputer,
    providerId,
  );
  const hostMenu = viewingHostMenu(
    viewingComputer,
    viewingComputerClient,
    providerId,
  );
  return { viewingComputer, viewingHostId, viewingProviderState, hostMenu };
}

function resolveViewingComputer(
  computers: readonly EnvironmentProviderComputer[],
  viewingHostId: string | null,
): EnvironmentProviderComputer | null {
  const matched =
    viewingHostId === null
      ? null
      : (computers.find((computer) => computer.hostId === viewingHostId) ??
        null);
  if (matched !== null && !matched.offline) return matched;
  return computers.find((computer) => !computer.offline) ?? matched;
}

function resolveViewingComputerClient(
  viewingComputer: EnvironmentProviderComputer | null,
  scope: TeamViewingHost,
  namedClient: HostClient<HostRpcRegistry> | null,
): HostClient<HostRpcRegistry> | null {
  if (viewingComputer === null) return null;
  if (
    scope.viewingHost?.hostId === viewingComputer.hostId &&
    scope.client !== null
  ) {
    return scope.client;
  }
  return namedClient;
}

function useSyncEnvironmentProviderLocation(input: {
  readonly userPicked: boolean;
  readonly recorded: SharedScope["provider"];
  readonly providerId: ProviderId;
  readonly activeTab: ProviderTabKey;
  readonly onLocationChange: SharedScope["onLocationChange"];
}): void {
  const { userPicked, recorded, providerId, activeTab, onLocationChange } =
    input;
  useEffect(() => {
    if (!userPicked) return;
    if (
      recorded?.providerId === providerId &&
      recorded.environmentTab === activeTab
    ) {
      return;
    }
    onLocationChange({
      providerId,
      segment: hostSegmentOfTab(activeTab),
      environmentTab: activeTab,
    });
  }, [userPicked, recorded, providerId, activeTab, onLocationChange]);
}

function buildCliHostsAction(input: {
  readonly selectedEnabled: boolean;
  readonly overrideHosts: ReadonlyArray<EnvironmentOverrideHost>;
  readonly chooseHost: SharedScope["chooseHost"];
  readonly providerId: ProviderId;
  readonly activeTab: ProviderTabKey;
}): {
  readonly hosts: ReadonlyArray<EnvironmentOverrideHost>;
  readonly choose: (id: string) => void;
} | null {
  if (!input.selectedEnabled) return null;
  return {
    hosts: input.overrideHosts,
    choose: (id) =>
      input.chooseHost(id, {
        providerId: input.providerId,
        segment: "cli",
        focusKey: "cli_path",
        environmentTab: input.activeTab,
      }),
  };
}

function ProviderWriteFeedback(props: {
  readonly feedback: ProviderWriteIssue | null;
  readonly selected: ProviderId;
}): ReactNode {
  const { feedback, selected } = props;
  if (feedback === null) return null;
  if (feedback.providerId === selected) {
    return <TeamProviderWriteFeedback issue={feedback.issue} />;
  }
  return (
    <div className="flex flex-wrap items-baseline gap-x-2">
      <span className="text-ui-sm font-medium only:hidden">
        {PROVIDER_DISPLAY_NAMES[feedback.providerId]}
      </span>
      <TeamProviderWriteFeedback issue={feedback.issue} />
    </div>
  );
}

function CloudProviderEnabledAction(props: {
  readonly environmentId: string;
  readonly providerId: ProviderId;
  readonly items: readonly ConfigurationItem[];
  readonly enabled: boolean;
  readonly isLastEnabled: boolean;
  readonly canEdit: boolean;
  readonly onIssue: (issue: ConfigurationWriteIssue) => void;
}): ReactNode {
  const { environmentId, providerId, items, enabled, isLastEnabled, canEdit } =
    props;
  const harnessId = harnessIdOfProvider(providerId);
  const providerName = PROVIDER_DISPLAY_NAMES[providerId];
  const existing = findProviderEnvironmentItem(
    items,
    "provider_enabled",
    harnessId,
  );
  const putItem = usePutProviderEnvironmentItemMutation();
  const disabled = !canEdit || isLastEnabled || putItem.isPending;

  const controls = (
    <div className="flex items-center gap-2">
      {putItem.isPending ? <MutedAgentSpinner /> : null}
      <span className="text-ui-xs text-muted-foreground">
        {enabled ? "Enabled" : "Disabled"}
      </span>
      <Switch
        checked={enabled}
        disabled={disabled}
        aria-label={`${providerName} enabled`}
        data-testid="cloud-provider-enabled-switch"
        onCheckedChange={(next) => {
          if (disabled) return;
          // Feedback outlives this switch. An older success must not clear
          // another provider's refusal, so clear only at the next press.
          props.onIssue(null);
          void putItem
            .mutateAsync({
              environmentId,
              kind: "provider_enabled",
              key: harnessId,
              value: { enabled: next },
              revision: existing?.revision ?? null,
            })
            .then(
              (answer) => {
                const issue = configurationWriteIssue(answer);
                if (issue !== null) props.onIssue(issue);
              },
              () =>
                props.onIssue({
                  kind: "refused",
                  line: ENVIRONMENT_ITEM_WRITE_FAILED,
                }),
            );
        }}
      />
    </div>
  );

  if (isLastEnabled) {
    return (
      <TooltipWrapper
        label="At least one provider must stay enabled."
        side="bottom"
        sideOffset={undefined}
        align="end"
      >
        {controls}
      </TooltipWrapper>
    );
  }
  return controls;
}

function buildCloudProviderRailRows(
  rows: readonly ProviderRailRow[],
  items: readonly ConfigurationItem[],
  selectedProviderId: ProviderId,
) {
  const cloudRailRows = rows.map((row) => {
    const enabled = resolveCloudProviderEnabled({
      providerId: row.providerId,
      items,
      hasExistingAuth: row.hasCloudAuth,
    });
    return {
      ...row,
      enabled,
      subtitle: enabled ? row.subtitle : "off",
    };
  });
  const enabledCount = cloudRailRows.filter((row) => row.enabled).length;
  const selectedRow = cloudRailRows.find(
    (row) => row.providerId === selectedProviderId,
  );
  return {
    cloudRailRows,
    enabledCount,
    selectedEnabled: selectedRow?.enabled ?? true,
  };
}

function resolvePersonalFocusKey(
  personalFocus: string | null,
  profileRowsById: ReadonlyMap<string, string>,
  harness: GuiHarnessId,
): string | null {
  if (personalFocus === null) return null;
  return profileRowsById.get(personalFocus) ?? `${harness}:${personalFocus}`;
}

function resolveEnvironmentPackInfo(args: {
  readonly providerId: ProviderId;
  readonly personal: boolean;
  readonly items: readonly ConfigurationItem[];
}) {
  const packId = packIdForProviderInEnvironment(
    args.providerId,
    args.personal ? "personal" : "team",
  );
  const pack =
    packId === null
      ? null
      : (args.items.find(
          (item) => item.kind === "pack_policy" && item.key === packId,
        ) ?? null);
  return { packId, pack };
}

function resolveEnvironmentProviderTabState(args: {
  readonly providerId: ProviderId;
  readonly keyData: EnvironmentProfileRecords | undefined;
  readonly preferredTab: ProviderTabKey | null;
  readonly selectedEnabled: boolean;
}) {
  const tabs = environmentTabs({
    providerId: args.providerId,
    keyAvailable: args.keyData?.profileSyncEnabled !== false,
  });
  const defaultTab = providerSupportsPersonalProfileSignIn(args.providerId)
    ? "usage"
    : (tabs[0] ?? "general");
  const activeTab =
    args.preferredTab !== null && tabs.includes(args.preferredTab)
      ? args.preferredTab
      : defaultTab;
  const inertTabs = args.selectedEnabled
    ? []
    : tabs.filter((tab) => tab !== "usage");
  return { tabs, activeTab, inertTabs };
}

function resolvePersonalProfileSignIn(args: {
  readonly personal: boolean;
  readonly canEditSignIns: boolean;
  readonly providerId: ProviderId;
  readonly hostId: string | null;
  readonly setPersonalLogin: (
    request: PersonalProfileLoginRequest | null,
  ) => void;
}): ((profileId: string | null) => void) | undefined {
  if (
    !args.personal ||
    !args.canEditSignIns ||
    !providerSupportsPersonalProfileSignIn(args.providerId)
  ) {
    return undefined;
  }
  return (profileId) =>
    args.setPersonalLogin({
      providerId: args.providerId,
      profileId,
      hostId: args.hostId,
    });
}

interface ProviderScopeProps {
  readonly tab: ProviderTabKey;
  readonly hosts: readonly EnvironmentOverrideHost[];
  readonly providerId: ProviderId;
  readonly selectedEnabled: boolean;
  readonly os: EnvironmentOs;
  readonly chooseHost: SharedScope["chooseHost"];
}

/** The host view's tab for an Environment view tab; null where the host has none. */
function hostSegmentOfTab(tab: ProviderTabKey): HostProviderSegment | null {
  switch (tab) {
    case "usage":
      return "sign-in";
    case "general":
      return "cli";
    case "env":
      return "env";
    case "permissions":
      return "permissions";
    case "modelProviders":
      return "model-providers";
    default:
      return null;
  }
}

function ProviderScopeControl(props: ProviderScopeProps): ReactNode {
  const os = props.tab === "env" && props.os !== "any" ? props.os : null;
  if (!props.hosts.some((host) => os === null || host.os === os)) return null;
  return (
    <EditingScope shared hostName={null}>
      {props.selectedEnabled ? (
        <HostScopeDropdown
          hosts={props.hosts}
          os={os}
          selectedHostId={null}
          label="Choose host"
          onChoose={(id) =>
            props.chooseHost(id, {
              providerId: props.providerId,
              segment: hostSegmentOfTab(props.tab),
              environmentTab: props.tab,
            })
          }
        />
      ) : (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled
          data-testid="settings-scope-host-off"
        >
          Choose host
          <ChevronDown aria-hidden />
        </Button>
      )}
    </EditingScope>
  );
}

interface CliHostChoice {
  readonly hosts: readonly EnvironmentOverrideHost[];
  readonly choose: (hostId: string) => void;
}

/** A host-only setting has no environment value: the row opens one host's. */
function CliPathHostRow(props: {
  readonly cliHosts: CliHostChoice;
  readonly environmentId: string | null;
  readonly providerId: ProviderId;
}): ReactNode {
  const complete = useContext(EnvironmentHostsCompleteContext);
  const paths = useEnvironmentHostOverridesOfKindQuery({
    environmentId: props.environmentId,
    kind: "cli_path",
    enabled: complete,
  });
  const harness = harnessIdOfProvider(props.providerId);
  const byHost = new Map(
    paths.data
      ?.filter((row) => row.key === harness)
      .map((row) => [row.hostId, parseCliOverride(row)]),
  );
  const differing = props.cliHosts.hosts.flatMap((host) => {
    const path = byHost.get(host.hostId);
    return path === null || path === undefined
      ? []
      : [
          {
            host,
            value:
              path.selection === "inherit"
                ? path.customPaths.join(", ")
                : path.path,
          },
        ];
  });
  return (
    <SettingsRow
      row={PROVIDERS.definitions.installationCliPath}
      dataTestId="environment-cli-path-row"
      control={
        complete && differing.length > 0 ? (
          <HostsDifferMenu
            mono
            settingName="CLI path"
            heading="CLI path"
            differing={differing}
            onOpenHost={props.cliHosts.choose}
          />
        ) : (
          <HostScopeDropdown
            label="Choose host"
            selectedHostId={null}
            hosts={props.cliHosts.hosts}
            os={null}
            onChoose={props.cliHosts.choose}
          />
        )
      }
    />
  );
}

function EnvironmentProviderGeneralSection(props: {
  readonly environmentId: string | null;
  readonly providerId: ProviderId;
  readonly canEdit: boolean;
  readonly items: readonly ConfigurationItem[];
  readonly packId: string | null;
  readonly pack: ConfigurationItem | null;
  /** Opens one host's CLI & Args; null while the provider is off. */
  readonly cliHosts: CliHostChoice | null;
  readonly overrideHosts: readonly EnvironmentOverrideHost[];
  readonly hostMenu: EnvironmentPackHostMenu | null;
  readonly onOutcome: (
    result: EnvironmentConfigurationItemWriteResponse,
  ) => void;
}): ReactNode {
  const pathHosts =
    props.cliHosts !== null && props.cliHosts.hosts.length > 0
      ? props.cliHosts
      : null;
  return (
    <div className="flex flex-col gap-4">
      {props.packId !== null || pathHosts !== null ? (
        <SettingsGroup
          group={PROVIDERS.definitions.installation}
          showTitle
          tone="default"
          dataTestId="environment-installation-group"
          fill={false}
        >
          {props.packId !== null ? (
            <TeamPackRows
              key={props.packId}
              packId={props.packId}
              item={props.pack}
              host={props.hostMenu}
              onOutcome={props.onOutcome}
            />
          ) : null}
          {pathHosts !== null ? (
            <CliPathHostRow
              environmentId={props.environmentId}
              providerId={props.providerId}
              cliHosts={pathHosts}
            />
          ) : null}
        </SettingsGroup>
      ) : null}
      {props.environmentId !== null ? (
        <CloudProviderOptionsGroups
          environmentId={props.environmentId}
          providerId={props.providerId}
          items={props.items}
          canEdit={props.canEdit}
          mode={{
            kind: "environment",
            hosts: props.overrideHosts,
            onOpenHost: props.cliHosts?.choose ?? null,
          }}
        />
      ) : null}
    </div>
  );
}

function EnvironmentProviderEnvSection(props: {
  readonly providerId: ProviderId;
  readonly providerName: string;
  readonly harness: GuiHarnessId;
  readonly canonicalHarnessId: string;
  readonly items: readonly ConfigurationItem[];
  readonly os: EnvironmentOs;
  readonly onOsChange: (os: EnvironmentOs) => void;
  readonly writes: ConfigurationItemWrites;
  readonly overrideHosts: readonly EnvironmentOverrideHost[];
  readonly overrideSummary: readonly HostOverrideSummaryHostRead[] | undefined;
}): ReactNode {
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p
          className="text-ui-xs text-muted-foreground"
          data-testid="team-provider-env-subtitle"
        >
          {PROVIDER_ENV_TAB_SUBTITLE}
        </p>
      </div>
      <ConfigurationOsPicker value={props.os} onChange={props.onOsChange} />
      <ConfigurationVariableEditor
        items={props.items}
        kind="env_override"
        os={props.os}
        providerId={props.harness}
        writes={props.writes}
        renderDetails={(item) => {
          const varName = item.key.startsWith(`${props.harness}:`)
            ? item.key.slice(props.harness.length + 1)
            : item.key;
          const rowDiffingIds = diffingHostIdsFor(props.overrideSummary, {
            kinds: ["env_override"],
            exactKey: `${props.canonicalHarnessId}:${varName}`,
            keyPrefix: null,
            keys: null,
            envOs: item.os,
          });
          return (
            <div className="flex flex-wrap items-center gap-2">
              <ProviderRowDetails
                kind={item.kind}
                itemKey={item.storedKey ?? item.key}
                title={item.key}
              />
              <UsedByHostsLabel
                hosts={props.overrideHosts}
                diffingHostIds={
                  props.overrideSummary === undefined ? null : rowDiffingIds
                }
                row={{
                  os: item.os,
                  specificOses: specificOsesOf(
                    props.items,
                    "env_override",
                    item.key,
                  ),
                }}
                className={undefined}
              />
            </div>
          );
        }}
      />
    </div>
  );
}

function EnvironmentProviderTabSection(props: {
  readonly tab: ProviderTabKey;
  readonly environmentId: string | null;
  readonly personal: boolean;
  readonly canEdit: boolean;
  readonly providerId: ProviderId;
  readonly providerName: string;
  readonly harness: GuiHarnessId;
  readonly canonicalHarnessId: string;
  readonly items: readonly ConfigurationItem[];
  readonly packId: string | null;
  readonly pack: ConfigurationItem | null;
  readonly cliHosts: CliHostChoice | null;
  readonly overrideHosts: readonly EnvironmentOverrideHost[];
  readonly overrideSummary: readonly HostOverrideSummaryHostRead[] | undefined;
  readonly os: EnvironmentOs;
  readonly onOsChange: (os: EnvironmentOs) => void;
  readonly writes: ConfigurationItemWrites;
  readonly keyScope: CloudProviderKeyScope;
  readonly keyQuery: UseQueryResult<EnvironmentProfileRecords, HostRpcError>;
  readonly profiles: ReactNode;
  readonly accountDetails: ReadonlyMap<string, string>;
  readonly signInRequest: TeamSignInRequest | null;
  readonly onSignInHandled: () => void;
  readonly viewingComputer: EnvironmentProviderComputer | null;
  readonly onOutcome: (
    result: EnvironmentConfigurationItemWriteResponse,
  ) => void;
  readonly matchedHostProfile: (rowKey: string) => ProviderProfile | null;
  readonly renderProfileLimits: (rowKey: string) => ReactNode;
  readonly renderLaunchCommand: (rowKey: string) => ReactNode;
  readonly noProfiles: boolean;
  readonly hostMenu: EnvironmentPackHostMenu | null;
}): ReactNode {
  switch (props.tab) {
    case "usage":
      return (
        <div className="flex flex-col gap-4">
          {props.personal ? (
            props.profiles
          ) : (
            <TeamSyncedProviderProfiles
              providerId={props.providerId}
              accountDetails={props.accountDetails}
              signInRequest={
                props.signInRequest?.providerId === props.providerId &&
                props.signInRequest.profileId !== AMBIENT_PROFILE_ID_SENTINEL
                  ? props.signInRequest
                  : null
              }
              onSignInHandled={props.onSignInHandled}
              matchedHostProfile={props.matchedHostProfile}
              renderProfileLimits={props.renderProfileLimits}
              renderLaunchCommand={props.renderLaunchCommand}
              onOutcome={props.onOutcome}
              fallback={props.profiles}
            />
          )}
          {props.noProfiles ? (
            <EnvironmentNoProfileRateLimits
              providerId={props.providerId}
              personal={props.personal}
              computer={props.viewingComputer}
            />
          ) : null}
          {props.providerId === "traycer" ? (
            <TraycerSubscriptionSection />
          ) : null}
          <FallbackCrossLinkRow />
        </div>
      );
    case "account":
      return (
        <CloudProviderApiKeySection
          scope={props.keyScope}
          providerId={props.providerId}
          query={props.keyQuery}
        />
      );
    case "general":
      return (
        <EnvironmentProviderGeneralSection
          environmentId={props.environmentId}
          providerId={props.providerId}
          canEdit={props.canEdit}
          items={props.items}
          packId={props.packId}
          pack={props.pack}
          cliHosts={props.cliHosts}
          overrideHosts={props.overrideHosts}
          hostMenu={props.hostMenu}
          onOutcome={props.onOutcome}
        />
      );
    case "env":
      return (
        <EnvironmentProviderEnvSection
          providerId={props.providerId}
          providerName={props.providerName}
          harness={props.harness}
          canonicalHarnessId={props.canonicalHarnessId}
          items={props.items}
          os={props.os}
          onOsChange={props.onOsChange}
          writes={props.writes}
          overrideHosts={props.overrideHosts}
          overrideSummary={props.overrideSummary}
        />
      );
    case "permissions":
      return (
        <div className="flex flex-col gap-3">
          {props.environmentId !== null ? (
            <CloudProviderPermissionsSection
              environmentId={props.environmentId}
              providerId={props.providerId}
              items={props.items}
              canEdit={props.canEdit}
              mode={{
                kind: "environment",
                hosts: props.overrideHosts,
                summary: props.overrideSummary,
              }}
            />
          ) : null}
        </div>
      );
    case "modelProviders":
      return (
        <div className="flex flex-col gap-3">
          {props.environmentId !== null ? (
            <CloudModelProvidersSection
              environmentId={props.environmentId}
              providerId={props.providerId}
              items={props.items}
              canEdit={props.canEdit}
              mode={{
                kind: "environment",
                hosts: props.overrideHosts,
                summary: props.overrideSummary,
              }}
            />
          ) : null}
        </div>
      );
    default:
      return null;
  }
}

function EnvironmentHeaderGlobalStatus(props: {
  readonly viewingComputer: EnvironmentProviderComputer | null;
  readonly refetchItems: () => Promise<unknown>;
  readonly refetchKeys: () => Promise<unknown>;
}): ReactNode {
  const { viewingComputer, refetchItems, refetchKeys } = props;
  const source = useConfigurationSource();
  const onAfterRefresh = useCallback(
    () => Promise.all([refetchItems(), refetchKeys()]),
    [refetchItems, refetchKeys],
  );
  if (
    source.kind !== "pool" ||
    viewingComputer === null ||
    viewingComputer.offline ||
    viewingComputer.query.isError
  ) {
    return null;
  }
  return (
    <TeamViewingHostBinding hostId={viewingComputer.hostId} unavailable={null}>
      <EnvironmentProvidersGlobalStatus
        expectedEnvironmentId={source.environmentId}
        providers={viewingComputer.list?.providers ?? []}
        isFetching={viewingComputer.query.isFetching}
        refetchComputer={viewingComputer.query.refetch}
        onAfterRefresh={onAfterRefresh}
      />
    </TeamViewingHostBinding>
  );
}

function liveViewingProviderState(
  computer: EnvironmentProviderComputer | null,
  providerId: ProviderId,
) {
  if (computer?.offline !== false || computer.query.isError) return undefined;
  return computerProviderState(computer, providerId);
}

function viewingHostMenu(
  computer: EnvironmentProviderComputer | null,
  client: HostClient<HostRpcRegistry> | null,
  providerId: ProviderId,
): EnvironmentPackHostMenu | null {
  const state = liveViewingProviderState(computer, providerId);
  if (computer === null || state === undefined) return null;
  return {
    hostId: computer.hostId,
    client,
    packId: state.packId,
    managedVersions: state.managedVersions,
    managedVersionsUnavailable: state.managedVersionsUnavailable,
    macosRequirement: state.macosRequirement,
  };
}

function hasNoEnvironmentProfiles(input: {
  readonly personal: boolean;
  readonly profileRowsCount: number;
  readonly records: TeamProviderRecords | null;
  readonly providerId: ProviderId;
}): boolean {
  if (input.personal || input.records === null) {
    return input.profileRowsCount === 0;
  }
  if (input.records.readPending || input.records.readFailed) return true;
  const profiles =
    input.records.providers.find(
      (provider) => provider.providerId === input.providerId,
    )?.profiles ?? [];
  return profiles.length === 0;
}

interface SignInRequests {
  readonly canEditSignIns: boolean;
  readonly signInRequest: TeamSignInRequest | null;
  readonly setSignInRequest: (request: TeamSignInRequest | null) => void;
  readonly personalLogin: PersonalProfileLoginRequest | null;
  readonly setPersonalLogin: (
    request: PersonalProfileLoginRequest | null,
  ) => void;
}

function useSignInRequests(source: ConfigurationSource): SignInRequests {
  const canEditSignIns =
    source.kind === "pool" && mayChangeConfiguration(source.effectiveRole);
  const [signInRequest, setSignInRequest] = useState<TeamSignInRequest | null>(
    null,
  );
  const [personalLogin, setPersonalLogin] =
    useState<PersonalProfileLoginRequest | null>(null);
  if (!canEditSignIns && (personalLogin !== null || signInRequest !== null)) {
    setPersonalLogin(null);
    setSignInRequest(null);
  }
  return {
    canEditSignIns,
    signInRequest,
    setSignInRequest,
    personalLogin,
    setPersonalLogin,
  };
}

function ProviderSignInDialogs(props: {
  readonly computers: readonly EnvironmentProviderComputer[];
  readonly source: ConfigurationSource;
  readonly personal: boolean;
  readonly canEdit: boolean;
  readonly signInRequest: TeamSignInRequest | null;
  readonly personalLogin: PersonalProfileLoginRequest | null;
  readonly profileRows: readonly AccountProfileRow<ConfigurationItem>[];
  readonly profileRowsById: ReadonlyMap<string, string>;
  readonly onOutcome: (
    result: EnvironmentConfigurationItemWriteResponse,
  ) => void;
  readonly onCloseLocal: () => void;
  readonly onClosePersonal: () => void;
  readonly onAddAsNew: (hostId: string) => void;
  readonly onSignedIn: (profileId: string) => void;
}): ReactNode {
  const { computers, source, personal, canEdit, signInRequest, personalLogin } =
    props;
  if (!canEdit) return null;
  return (
    <>
      {signInRequest?.profileId === AMBIENT_PROFILE_ID_SENTINEL ? (
        <EnvironmentLocalSignInDialog
          key={`${signInRequest.hostId}:${signInRequest.providerId}`}
          computers={computers}
          request={signInRequest}
          onClose={props.onCloseLocal}
        />
      ) : null}
      {personal && source.kind === "pool" && personalLogin !== null ? (
        <PersonalProviderProfileLogin
          key={`${personalLogin.providerId}:${personalLogin.profileId}:${personalLogin.hostId}`}
          computers={computers}
          request={personalLogin}
          environmentId={source.environmentId}
          profileRows={props.profileRows}
          profileRowsById={props.profileRowsById}
          onOutcome={props.onOutcome}
          onClose={props.onClosePersonal}
          onAddAsNew={props.onAddAsNew}
          onSignedIn={props.onSignedIn}
        />
      ) : null}
    </>
  );
}

/**
 * Cloud environment provider tabs: drops `mcp` and `plugins` (those live on the
 * environment's Connectors page or on individual hosts) and keeps `account`, `usage`, `general`, `env`, `permissions`, and
 * `modelProviders` in product order with zero host RPC dependency.
 */
function environmentTabs(input: {
  readonly providerId: ProviderId;
  readonly keyAvailable: boolean;
}): readonly ProviderTabKey[] {
  const { providerId, keyAvailable } = input;
  const supported = new Set<ProviderTabKey>([
    "usage",
    "general",
    "env",
    "permissions",
  ]);
  if (keyAvailable && isProviderKeyProviderId(providerId)) {
    supported.add("account");
  }
  if (MODEL_PROVIDERS_CLOUD_PROVIDERS.has(providerId)) {
    supported.add("modelProviders");
  }
  return PROVIDER_TAB_ORDER.filter((tab) => supported.has(tab));
}

function useProvidersDeepLinkSelection(input: {
  readonly providerId: ProviderId;
  readonly preferredTab: ProviderTabKey | null;
  readonly userPicked: boolean;
  readonly scope: TeamViewingHost;
  readonly personal: boolean;
}): {
  readonly nextProvider: ProviderId | null;
  readonly nextTab: ProviderTabKey | null;
} {
  const focusHarnessId = useProvidersFocusStore((s) => s.focusHarnessId);
  const focusTab = useProvidersFocusStore((s) => s.focusTab);
  const startSignIn = useProvidersFocusStore((s) => s.startSignIn);
  useLayoutEffect(() => {
    if (focusHarnessId === null) return;
    const focus = useProvidersFocusStore.getState();
    const target = focus.focusTargetHostId;
    if (
      focus.startSignIn &&
      focus.focusProfileId !== null &&
      target !== null &&
      providerCliIdForHarness(focusHarnessId) !== null &&
      (input.personal ||
        focus.focusProfileId === AMBIENT_PROFILE_ID_SENTINEL ||
        !input.scope.hosts.isFetchedAfterMount ||
        input.scope.hosts.isFetching ||
        input.scope.viewingHost?.hostId === target ||
        input.scope.canSelectHost(target))
    )
      return;
    focus.clearFocusHarnessId();
    focus.clearFocusTab();
  }, [focusHarnessId, focusTab, input.scope, input.personal]);
  const focused =
    focusHarnessId === null ? null : guiHarnessIdToProviderId(focusHarnessId);
  if (focused !== null && (focused !== input.providerId || !input.userPicked)) {
    return { nextProvider: focused, nextTab: null };
  } else if (
    focused === input.providerId &&
    focusTab !== null &&
    !startSignIn
  ) {
    const tab = PROVIDER_TAB_ORDER.find((candidate) => candidate === focusTab);
    if (tab !== undefined && tab !== input.preferredTab) {
      return { nextProvider: null, nextTab: tab };
    }
  }
  return { nextProvider: null, nextTab: null };
}

function providerRailAdjustment(input: {
  readonly picked: boolean;
  readonly ready: boolean;
  readonly seenRailKey: string | null;
  readonly railKey: string;
  readonly rows: readonly ProviderRailRow[];
  readonly providerId: ProviderId;
}): { readonly railKey: string; readonly providerId: ProviderId } | null {
  if (input.picked || !input.ready || input.seenRailKey === input.railKey) {
    return null;
  }
  const current = input.rows.find((row) => row.providerId === input.providerId);
  const firstConfigured = input.rows.find(
    (row) => row.railClass === "configured",
  );
  if (
    current !== undefined &&
    current.railClass === "unconfigured" &&
    firstConfigured !== undefined
  ) {
    return { railKey: input.railKey, providerId: firstConfigured.providerId };
  }
  return { railKey: input.railKey, providerId: input.providerId };
}

function accountProfileListing(input: {
  readonly items: readonly ConfigurationItem[] | undefined;
  readonly records: AnsweredProfileRecords;
  readonly personal: boolean;
}): {
  readonly rows: readonly AccountProfileRow<ConfigurationItem>[];
  readonly railItems: readonly ConfigurationItem[] | undefined;
  readonly ready: boolean;
} {
  if (input.items === undefined)
    return { rows: [], railItems: undefined, ready: false };
  const rows = accountProfileRows(input.items, input.records.list);
  const waiting = input.personal && input.records.waiting;
  return {
    rows,
    railItems: rows.map(({ item }) => item),
    ready: !waiting,
  };
}

function environmentProfileRowIds(
  rows: readonly AccountProfileRow<ConfigurationItem>[],
  renderedRecords: TeamProviderRecords | null,
  records: AnsweredProfileRecords["list"],
  providerId: ProviderId,
): ReadonlyMap<string, string> {
  const byId = new Map<string, string>();
  if (
    renderedRecords?.readPending === true ||
    renderedRecords?.readFailed === true
  )
    return byId;
  if (renderedRecords === null) {
    for (const row of rows) {
      for (const id of row.profileIds) byId.set(id, row.item.key);
    }
  }
  const profiles =
    (renderedRecords ?? records)?.providers.find(
      (row) => row.providerId === providerId,
    )?.profiles ?? [];
  for (const profile of profiles) {
    const ids = environmentProfileIds(profile, records, providerId);
    const displayRow =
      renderedRecords === null
        ? ids.map((id) => byId.get(id)).find((key) => key !== undefined)
        : profile.profileId;
    if (displayRow === undefined) continue;
    for (const id of ids) byId.set(id, displayRow);
  }
  return byId;
}

function environmentProfileIds(
  profile: ProviderProfile,
  records: AnsweredProfileRecords["list"],
  providerId: ProviderId,
): readonly string[] {
  const ids = [profile.profileId, ...(profile.aliases ?? [])];
  for (const alias of records?.accountAliases ?? []) {
    if (
      alias.providerId === providerId &&
      alias.profileId === profile.profileId
    )
      ids.push(alias.oldProfileId);
  }
  return ids;
}

function useProviderRailRows(
  items: readonly ConfigurationItem[] | undefined,
  keyQuery: UseQueryResult<EnvironmentProfileRecords, HostRpcError>,
  computers: readonly EnvironmentProviderComputer[],
): readonly ProviderRailRow[] {
  const source = useConfigurationSource();
  const plans = useConfigurationPlansQuery().data?.plans ?? null;
  const keyRecords = keyQuery.isError ? null : (keyQuery.data ?? null);
  // Only an environment without key records has its keys read from its secrets.
  const list = useEnvironmentCloudQuery({
    method: "environment.secrets.list",
    params: {
      environmentId: source.kind === "pool" ? source.environmentId : null,
    },
    cacheKeyIdentity: [],
    mapResponse: (response) => response,
    enabled: source.kind === "pool" && keyRecords?.profileSyncEnabled === false,
    poll: false,
  });
  const secrets = list.data?.secrets ?? null;
  return providerRailRows({ items, plans, secrets, keyRecords, computers });
}

function providerRailRows(input: {
  readonly keyRecords: EnvironmentProfileRecords | null;
  readonly items: readonly ConfigurationItem[] | undefined;
  readonly plans: readonly EnvironmentPlan[] | null;
  readonly secrets: readonly EnvironmentSecret[] | null;
  readonly computers: readonly EnvironmentProviderComputer[];
}): readonly ProviderRailRow[] {
  return ORDERED_PROVIDERS.map((provider) => {
    const count =
      input.items === undefined
        ? null
        : managedProfileCount(input.items, provider.harnessId);
    const usesKeyRecords =
      isProviderKeyProviderId(provider.providerId) &&
      input.keyRecords?.profileSyncEnabled !== false;
    const linkedPlan =
      input.plans?.some(
        (plan) =>
          plan.harness === provider.harnessId && plan.status === "linked",
      ) === true;
    const recordKey =
      input.keyRecords?.providerKeys.some(
        (record) =>
          record.providerId === provider.providerId && record.state === "live",
      ) === true;
    let standing: CloudProviderStanding;
    let word: string | null;
    if (usesKeyRecords) {
      standing = recordProviderStanding({
        profileCount: count,
        linkedPlan,
        recordKey,
        plansKnown: input.plans !== null,
        recordsKnown: input.keyRecords !== null,
      });
      if (linkedPlan) word = "plan";
      else if (recordKey) word = "key";
      else word = null;
    } else {
      word = teamProviderStateWord({
        providerId: provider.providerId,
        harnessId: provider.harnessId,
        plans: input.plans,
        secrets: input.secrets,
      });
      standing = cloudProviderStanding({
        providerId: provider.providerId,
        harnessId: provider.harnessId,
        profileCount: count,
        plans: input.plans,
        secrets: input.secrets,
      });
    }
    const localStatus =
      count === 0 && word !== "key" && !linkedPlan
        ? environmentLocalSignInStatus(input.computers, provider.providerId)
        : null;
    const cloudClass = providerRailClass(standing);
    return {
      providerId: provider.providerId,
      railClass: localStatus === "local sign-in" ? "configured" : cloudClass,
      hasCloudAuth: cloudClass === "configured",
      subtitle: word === "key" ? "key" : localStatus,
    };
  });
}

function recordProviderStanding(input: {
  readonly profileCount: number | null;
  readonly linkedPlan: boolean;
  readonly recordKey: boolean;
  readonly plansKnown: boolean;
  readonly recordsKnown: boolean;
}): CloudProviderStanding {
  if (
    (input.profileCount !== null && input.profileCount > 0) ||
    input.linkedPlan ||
    input.recordKey
  )
    return "configured";
  if (input.profileCount === null || !input.plansKnown || !input.recordsKnown)
    return "unknown";
  return "absent";
}

function providerRailClass(standing: CloudProviderStanding): RailClass {
  switch (standing) {
    case "configured":
      return "configured";
    case "absent":
      return "unconfigured";
    case "unknown":
      return "unknown";
  }
}

function managedProfileCount(
  items: readonly ConfigurationItem[],
  harnessId: string,
): number {
  return items.filter((item) => {
    if (item.kind !== "managed_profile") return false;
    const profile = configurationProfileValueSchema.parse(item.value);
    return profile.harnessId === harnessId;
  }).length;
}

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useState,
  type ReactNode,
} from "react";
import type { UseQueryResult } from "@tanstack/react-query";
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
  stripAntigravityNativeCapabilitiesForPreV1016,
  type ProviderCliState,
  type ProviderId,
  type ProviderProfile,
} from "@traycer/protocol/host/provider-schemas";
import { removedProfilesForProvider } from "@/components/providers/provider-profile-model";
import {
  useAntigravityAccountTabsAllowed,
  type AntigravityAccountTabContext,
} from "../panels/antigravity-account-selection";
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
  ProviderOffHint,
  ProvidersShell,
  ProvidersLayout,
  ProviderSections,
} from "../panels/providers-layout";
import { cn } from "@/lib/utils";
import {
  ProviderEnabledAction,
  ComputerProviderSection,
} from "../panels/computer-provider-section";
import { TeamViewingHostBinding } from "./team-viewing-host-binding";
import { catalogLineKnowsAutoMode } from "@/components/home/data/landing-options";
import { useEffectiveHostId } from "@/hooks/host/use-effective-host-id";
import { useHostMethodSchemaVersion } from "@/hooks/host/use-host-supports-method";
import {
  PROVIDERS_COPY,
  providerTabInputs,
  supportedTabsFor,
  PROVIDER_TAB_ORDER,
  type ProviderTabKey,
  providerSupportsManagedProfiles,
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
import { useEnvironmentSecretsQuery } from "@/hooks/environment/team/use-secrets-query";
import { useHostClient } from "@/lib/host";
import { configurationProfileValueSchema } from "@/hooks/environment/team/configuration-item-values";
import { ConfigurationOsPicker } from "./configuration-os-picker";
import { TeamProviderWriteFeedback } from "./configuration-write-feedback";
import {
  configurationWriteIssue,
  type ConfigurationWriteIssue,
} from "./configuration-write-issue";
import { ConfigurationVariableEditor } from "./configuration-variable-editor";
import { useConfigurationItemWrites } from "./configuration-item-writes";
import { TeamPackItem } from "./team-provider-items";
import { EnvironmentProviderMcpTab } from "./environment-provider-mcp-tab";
import {
  EnvironmentNoProfileRateLimits,
  EnvironmentSelectedProfileLimits,
} from "./environment-selected-profile-limits";
import { TeamViewingHostPicker } from "./team-viewing-host-picker";
import { useConfigurationName } from "./team-pick-label";
import { FallbackCrossLinkRow } from "../panels/fallback/fallback-cross-link-row";
import { TraycerSubscriptionSection } from "../panels/traycer-subscription-section";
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
import { PROVIDER_ENV_TAB_SUBTITLE } from "@/components/settings/panels/provider-env-subtitle";
import {
  canManageTeamProviderAccounts,
  mayChangeConfiguration,
  useCanEditConfiguration,
  useConfigurationIsPersonal,
  useConfigurationSource,
  type ConfigurationSource,
} from "./configuration-source";
import {
  EnvironmentLocalSignInDialog,
  EnvironmentLocalSignIns,
} from "./environment-local-sign-ins";
import {
  computerProviderState,
  environmentLocalSignInStatus,
  environmentProviderAccounts,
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
  readonly subtitle: string | null;
}

interface TeamSignInRequest {
  readonly providerId: ProviderId;
  readonly profileId: string;
  readonly hostId: string;
}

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
  const source = useConfigurationSource();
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
  );
  const canEdit = useCanEditConfiguration();
  const items = query.data ?? [];
  const [providerId, setProviderId] = useState<ProviderId>("claude-code");
  const [preferredTab, setPreferredTab] = useState<ProviderTabKey | null>(null);
  const {
    canEditSignIns,
    openPersonalProfileSignIn,
    signInRequest,
    setSignInRequest,
    personalLogin,
    setPersonalLogin,
  } = useSignInRequests(source, scope.viewingHost, computers);
  const [personalFocus, setPersonalFocus] = useState<string | null>(null);
  const [hostPickerOpen, setHostPickerOpen] = useState(false);
  const [os, setOs] = useState<EnvironmentOs>("any");
  const configurationName = useConfigurationName();
  const [issue, setIssue] = useState<ConfigurationWriteIssue>(null);
  const writes = useConfigurationItemWrites(query, (result) =>
    setIssue(configurationWriteIssue(result)),
  );
  const [userPicked, setUserPicked] = useState(false);
  const onSignInIntent = useCallback(
    (request: TeamSignInRequest): void => {
      setUserPicked(true);
      setProviderId(request.providerId);
      setPreferredTab("usage");
      if (personal && request.profileId !== AMBIENT_PROFILE_ID_SENTINEL) {
        if (canEditSignIns) setPersonalLogin(request);
        return;
      }
      const allowed =
        request.profileId === AMBIENT_PROFILE_ID_SENTINEL
          ? canEditSignIns
          : canSignIn;
      setSignInRequest(allowed ? request : null);
    },
    [canSignIn, canEditSignIns, personal, setSignInRequest, setPersonalLogin],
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
  const railKey = rows
    .map((row) => `${row.providerId}:${row.railClass}`)
    .join("|");
  // Latch the first configured provider once the reads settle, during render
  // rather than an effect: the selection is derived from those reads, and a
  // later explicit pick stays put.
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
    setHostPickerOpen(false);
  };
  useProvidersDeepLinkSelection({
    providerId,
    preferredTab,
    userPicked,
    selectProvider,
    selectTab: setPreferredTab,
    scope,
    personal,
  });
  const harness = providerIdToGuiHarnessId(providerId);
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
  const accounts = environmentProviderAccounts(
    computers,
    providerId,
    profileRowsById,
  );
  const personalFocusKey =
    personalFocus === null
      ? null
      : (profileRowsById.get(personalFocus) ?? `${harness}:${personalFocus}`);
  const requestLocalSignIn = (hostId: string): void =>
    setSignInRequest({
      providerId,
      profileId: AMBIENT_PROFILE_ID_SENTINEL,
      hostId,
    });
  const localSignIns = {
    rows: accounts.localSignIns,
    canEdit: canEditSignIns,
    onSignIn: requestLocalSignIn,
  };
  const accountDropdown = {
    accountDetails: accounts.profileDetails,
    localSignIns: <EnvironmentLocalSignIns {...localSignIns} inMenu />,
    standaloneLocalSignIns: (
      <EnvironmentLocalSignIns {...localSignIns} inMenu={false} />
    ),
  };
  const viewingComputer =
    computers.find(
      (computer) => computer.hostId === scope.viewingHost?.hostId,
    ) ?? null;
  const onOutcome = (result: EnvironmentConfigurationItemWriteResponse): void =>
    setIssue(configurationWriteIssue(result));
  const { tabs, activeTab, action, footer, renderComputerSection } =
    useComputerSections({
      viewingComputer,
      providerId,
      preferredTab,
      items,
      canEdit,
      keyAvailable: keyQuery.data?.profileSyncEnabled !== false,
      hostPickerOpen,
      onHostPickerOpenChange: setHostPickerOpen,
      configurationName,
      onOutcome,
    });
  const viewingProviderState = liveViewingProviderState(
    viewingComputer,
    providerId,
  );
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
      onOpenHostPicker={() => setHostPickerOpen(true)}
    />
  );
  const noProfiles = hasNoEnvironmentProfiles({
    personal,
    profileRowsCount: profileRows.length,
    records,
    providerId,
  });
  const canPersonalSignIn =
    personal && canEditSignIns && providerSupportsManagedProfiles(providerId);
  const profiles = (
    <ConfigurationProfiles
      key={personalFocusKey ?? undefined}
      providerLabel={PROVIDER_DISPLAY_NAMES[providerId]}
      profiles={profileRows.map(({ item }) => item)}
      accounts={accountDropdown}
      focusProfileKey={personalFocusKey}
      onProfileSignIn={
        canPersonalSignIn
          ? (profileId) => openPersonalProfileSignIn(providerId, profileId)
          : undefined
      }
      matchedHostProfile={matchedHostProfile}
      renderProfileLimits={renderSelectedProfileLimits}
      onOutcome={onOutcome}
    />
  );
  const renderSection = (tab: ProviderTabKey): ReactNode => {
    switch (tab) {
      case "usage":
        return (
          <EnvironmentUsageSection
            personal={personal}
            providerId={providerId}
            profiles={profiles}
            accounts={accountDropdown}
            signInRequest={activeTeamProfileSignInRequest(
              signInRequest,
              providerId,
            )}
            onSignInHandled={() => setSignInRequest(null)}
            matchedHostProfile={matchedHostProfile}
            renderProfileLimits={renderSelectedProfileLimits}
            onOutcome={onOutcome}
            noProfiles={noProfiles}
            viewingComputer={viewingComputer}
            onOpenHostPicker={() => setHostPickerOpen(true)}
          />
        );
      case "account":
        return (
          <CloudProviderApiKeySection
            scope={keyScope}
            providerId={providerId}
            query={keyQuery}
          />
        );
      case "env":
        return (
          <div className="flex flex-col gap-3">
            <p
              className="text-ui-xs text-muted-foreground"
              data-testid="team-provider-env-subtitle"
            >
              {PROVIDER_ENV_TAB_SUBTITLE}
            </p>
            <ConfigurationOsPicker value={os} onChange={setOs} />
            <ConfigurationVariableEditor
              items={items}
              kind="env_override"
              os={os}
              providerId={harness}
              writes={writes}
              renderDetails={(item) => (
                <ProviderRowDetails
                  kind={item.kind}
                  itemKey={item.key}
                  title={item.key}
                />
              )}
            />
          </div>
        );
      case "mcp":
        return <EnvironmentProviderMcpTab providerId={providerId} />;
      default:
        return renderComputerSection(tab);
    }
  };
  return (
    <TeamProviderRecordsContext.Provider value={records}>
      {/* Keep the viewing-host transport-error watcher mounted across initial
          providers.list loads, non-rate-limit providers, and non-usage tabs so
          a gone viewing host always triggers an immediate host-list refetch. */}
      <TeamViewingHostBinding unavailable={null}>{null}</TeamViewingHostBinding>
      <ProvidersShell {...PROVIDERS_COPY} headerAction={null}>
        <div className="flex flex-col md:h-full md:min-h-0">
          <TeamProviderWriteFeedback issue={issue} />
          {read.pending || listing.waiting ? <MutedAgentSpinner /> : null}
          {read.failed ? (
            <ConfigurationReadFailed page="providers" onRetry={read.retry} />
          ) : null}
          {listing.ready ? (
            <div className="flex-1 md:min-h-0">
              <ProvidersLayout
                providerId={providerId}
                rows={computerRailRows(rows, viewingComputer)}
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
                  action={action}
                  footer={footer}
                  beforeTabs={null}
                  tabs={tabs}
                  activeTab={activeTab}
                  onActiveTabChange={setPreferredTab}
                  inertTabs={offComputerTabs(viewingComputer, providerId, tabs)}
                  offHintNamesKey={false}
                  canEnable={canEdit}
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
        profileRowsById={profileRowsById}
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
  );
}

interface SignInRequests {
  readonly canEditSignIns: boolean;
  readonly openPersonalProfileSignIn: (
    providerId: ProviderId,
    profileId: string | null,
  ) => void;
  readonly signInRequest: TeamSignInRequest | null;
  readonly setSignInRequest: (request: TeamSignInRequest | null) => void;
  readonly personalLogin: PersonalProfileLoginRequest | null;
  readonly setPersonalLogin: (
    request: PersonalProfileLoginRequest | null,
  ) => void;
}

function useSignInRequests(
  source: ConfigurationSource,
  viewingHost: TeamViewingHost["viewingHost"],
  computers: readonly EnvironmentProviderComputer[],
): SignInRequests {
  // A sign-in runs on the person's own session, so a computer that serves this
  // window read-only (Personal on a team computer) does not withhold it.
  const canEditSignIns =
    source.kind === "pool" && mayChangeConfiguration(source.effectiveRole);
  const appHostId = useEffectiveHostId();
  const servingHostId =
    computers.find((computer) => computer.hostId === appHostId)?.hostId ?? null;
  const viewingHostId = viewingHost?.hostId ?? null;
  const [signInRequest, setSignInRequest] = useState<TeamSignInRequest | null>(
    null,
  );
  const [personalLogin, setPersonalLogin] =
    useState<PersonalProfileLoginRequest | null>(null);
  // A sign-in dialog starts its login on mount, so a request kept across a
  // lost permission would start again unpressed when the permission returns.
  if (!canEditSignIns && (personalLogin !== null || signInRequest !== null)) {
    setPersonalLogin(null);
    setSignInRequest(null);
  }
  return {
    canEditSignIns,
    openPersonalProfileSignIn: (providerId, profileId) => {
      const hostId =
        profileId === null
          ? (servingHostId ?? viewingHostId)
          : (viewingHostId ?? servingHostId);
      setPersonalLogin({ providerId, profileId, hostId });
    },
    signInRequest,
    setSignInRequest,
    personalLogin,
    setPersonalLogin,
  };
}

/** The rail as the viewed computer reports it: a provider it has off reads "off". */
function computerRailRows<
  Row extends {
    readonly providerId: ProviderId;
    readonly subtitle: string | null;
  },
>(
  rows: readonly Row[],
  computer: EnvironmentProviderComputer | null,
): readonly (Row & { readonly enabled: boolean | undefined })[] {
  return rows.map((row) => {
    const enabled = computerProviderState(computer, row.providerId)?.enabled;
    return {
      ...row,
      enabled,
      subtitle: enabled === false ? "off" : row.subtitle,
    };
  });
}

/**
 * The viewed computer's own sections, inert while the provider is off there.
 * CLI & Args is left out: it also holds the environment's pack setting, and
 * dims only its computer part.
 */
function offComputerTabs(
  computer: EnvironmentProviderComputer | null,
  providerId: ProviderId,
  tabs: readonly ProviderTabKey[],
): readonly ProviderTabKey[] {
  return computerProviderState(computer, providerId)?.enabled === false
    ? tabs.filter((tab) => isComputerTab(tab) && tab !== "general")
    : [];
}

function ProviderSignInDialogs(props: {
  readonly computers: readonly EnvironmentProviderComputer[];
  readonly source: ConfigurationSource;
  readonly personal: boolean;
  readonly canEdit: boolean;
  readonly signInRequest: TeamSignInRequest | null;
  readonly personalLogin: PersonalProfileLoginRequest | null;
  readonly profileRowsById: ReadonlyMap<string, string>;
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
          profileRowsById={props.profileRowsById}
          onClose={props.onClosePersonal}
          onAddAsNew={props.onAddAsNew}
          onSignedIn={props.onSignedIn}
        />
      ) : null}
    </>
  );
}

interface ComputerSections {
  readonly tabs: readonly ProviderTabKey[];
  readonly activeTab: ProviderTabKey;
  readonly action: ReactNode;
  readonly footer: ReactNode;
  readonly renderComputerSection: (
    tab: Exclude<ProviderTabKey, "usage" | "account" | "env" | "mcp">,
  ) => ReactNode;
}

/** Offline reports still identify local accounts, but cannot supply live controls. */
function useComputerSections(input: {
  readonly viewingComputer: EnvironmentProviderComputer | null;
  readonly providerId: ProviderId;
  readonly preferredTab: ProviderTabKey | null;
  readonly items: readonly ConfigurationItem[];
  readonly canEdit: boolean;
  readonly keyAvailable: boolean;
  readonly hostPickerOpen: boolean;
  readonly onHostPickerOpenChange: (open: boolean) => void;
  readonly configurationName: string;
  readonly onOutcome: (
    result: EnvironmentConfigurationItemWriteResponse,
  ) => void;
}): ComputerSections {
  const {
    viewingComputer,
    providerId,
    items,
    preferredTab,
    canEdit,
    onOutcome,
  } = input;
  const report = computerProviderState(viewingComputer, providerId);
  const live = useNormalizedLiveProviderState(viewingComputer, report);
  const antigravityAccountContext = useAntigravityAccountContext(
    viewingComputer,
    providerId,
    live,
  );
  const packId = report?.packId ?? null;
  const pack =
    items.find((item) => item.kind === "pack_policy" && item.key === packId) ??
    null;
  const permissionsLine = useHostMethodSchemaVersion(
    viewingComputer?.hostId ?? null,
    "agent.gui.listHarnesses",
  );
  const advertised =
    live === undefined
      ? []
      : supportedTabsFor(
          providerTabInputs(live, catalogLineKnowsAutoMode(permissionsLine)),
        );
  const tabs = environmentTabs({
    providerId,
    advertised,
    packId,
    keyAvailable: input.keyAvailable,
  });
  const defaultTab = providerSupportsManagedProfiles(providerId)
    ? "usage"
    : tabs[0];
  const activeTab =
    preferredTab !== null && tabs.includes(preferredTab)
      ? preferredTab
      : defaultTab;
  const renderComputerSection: ComputerSections["renderComputerSection"] = (
    tab,
  ) => {
    return (
      <div className="flex flex-col gap-3">
        {tab === "general" && packId !== null ? (
          <TeamPackItem
            key={`${packId}:${pack?.revision ?? "new"}`}
            packId={packId}
            item={pack}
            onOutcome={onOutcome}
          />
        ) : null}
        {live !== undefined &&
        viewingComputer?.list !== undefined &&
        (tab !== "general" ||
          live.nativeCapabilities.supportedTabs.includes("general")) ? (
          <TeamViewingHostBinding unavailable={null}>
            {/* CLI & Args also holds the environment's pack setting, which
                stays live; only the computer's part dims while it is off. */}
            {tab === "general" && !live.enabled ? (
              <ProviderOffHint
                providerId={providerId}
                namesKey={false}
                canEnable={canEdit}
              />
            ) : null}
            <fieldset
              key={viewingComputer.hostId}
              disabled={!live.enabled}
              inert={!live.enabled}
              className={cn(
                "min-w-0",
                !live.enabled && "pointer-events-none opacity-50",
              )}
            >
              <ComputerProviderSection
                tab={tab}
                state={live}
                providers={viewingComputer.list.providers}
                hostId={viewingComputer.hostId}
                accountContext={antigravityAccountContext}
                packVersionMenu={false}
              />
            </fieldset>
          </TeamViewingHostBinding>
        ) : null}
      </div>
    );
  };
  return {
    tabs,
    activeTab,
    renderComputerSection,
    action: (
      <EnvironmentEnablement
        computer={viewingComputer}
        providerId={providerId}
        canEdit={canEdit}
      />
    ),
    footer: (
      <TeamViewingHostPicker
        open={input.hostPickerOpen}
        onOpenChange={input.onHostPickerOpenChange}
        configurationName={input.configurationName}
      />
    ),
  };
}

function activeTeamProfileSignInRequest(
  request: TeamSignInRequest | null,
  providerId: ProviderId,
): TeamSignInRequest | null {
  if (
    request === null ||
    request.providerId !== providerId ||
    request.profileId === AMBIENT_PROFILE_ID_SENTINEL
  ) {
    return null;
  }
  return request;
}

function EnvironmentUsageSection(props: {
  readonly personal: boolean;
  readonly providerId: ProviderId;
  readonly profiles: ReactNode;
  readonly accounts: {
    readonly accountDetails: ReadonlyMap<string, string>;
    readonly localSignIns: ReactNode;
    readonly standaloneLocalSignIns: ReactNode;
  };
  readonly signInRequest: TeamSignInRequest | null;
  readonly onSignInHandled: () => void;
  readonly matchedHostProfile: (rowKey: string) => ProviderProfile | null;
  readonly renderProfileLimits: (rowKey: string) => ReactNode;
  readonly onOutcome: (
    result: EnvironmentConfigurationItemWriteResponse,
  ) => void;
  readonly noProfiles: boolean;
  readonly viewingComputer: EnvironmentProviderComputer | null;
  readonly onOpenHostPicker: () => void;
}): ReactNode {
  return (
    <div className="flex flex-col gap-3">
      {props.personal ? (
        props.profiles
      ) : (
        <TeamSyncedProviderProfiles
          providerId={props.providerId}
          accounts={props.accounts}
          signInRequest={props.signInRequest}
          onSignInHandled={props.onSignInHandled}
          matchedHostProfile={props.matchedHostProfile}
          renderProfileLimits={props.renderProfileLimits}
          onOutcome={props.onOutcome}
          fallback={props.profiles}
        />
      )}
      {props.noProfiles ? (
        <EnvironmentNoProfileRateLimits
          providerId={props.providerId}
          personal={props.personal}
          computer={props.viewingComputer}
          onOpenHostPicker={props.onOpenHostPicker}
        />
      ) : null}
      {props.providerId === "traycer" ? <TraycerSubscriptionSection /> : null}
      <FallbackCrossLinkRow />
    </div>
  );
}

function liveViewingProviderState(
  computer: EnvironmentProviderComputer | null,
  providerId: ProviderId,
): ProviderCliState | undefined {
  if (computer?.offline !== false || computer.query.isError) return undefined;
  return computerProviderState(computer, providerId);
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

function EnvironmentEnablement(props: {
  readonly computer: EnvironmentProviderComputer | null;
  readonly providerId: ProviderId;
  readonly canEdit: boolean;
}): ReactNode {
  const { computer, providerId, canEdit } = props;
  const state = computerProviderState(computer, providerId);
  if (
    computer?.list === undefined ||
    computer.offline ||
    computer.query.isError ||
    state === undefined
  )
    return null;
  return (
    <TeamViewingHostBinding unavailable={null}>
      <ProviderEnabledAction
        key={computer.hostId}
        state={state}
        providers={computer.list.providers}
        hostId={computer.hostId}
        canEdit={canEdit}
        disabledLocalProfile={state.localSignIn?.disabledProfile !== undefined}
      />
    </TeamViewingHostBinding>
  );
}

const ENVIRONMENT_TABS: ReadonlySet<ProviderTabKey> = new Set([
  "usage",
  "account",
  "env",
  "mcp",
]);

/** A tab that shows the viewed computer's own settings, not the environment's. */
function isComputerTab(tab: ProviderTabKey): boolean {
  return !ENVIRONMENT_TABS.has(tab);
}

/** Match the host panel's Antigravity capability gate and terminal-profile de-duping. */
function useNormalizedLiveProviderState(
  viewingComputer: EnvironmentProviderComputer | null,
  report: ProviderCliState | undefined,
): ProviderCliState | undefined {
  const antigravityAccountTabsAllowed = useAntigravityAccountTabsAllowed(
    viewingComputer?.hostId ?? null,
  );
  if (
    viewingComputer?.offline !== false ||
    viewingComputer.query.isError ||
    report === undefined
  ) {
    return undefined;
  }
  const gated = antigravityAccountTabsAllowed
    ? report
    : stripAntigravityNativeCapabilitiesForPreV1016(report);
  if (
    !gated.profiles.some(
      (profile) =>
        profile.kind === "managed" &&
        "terminalOnThisComputer" in profile &&
        profile.terminalOnThisComputer === true,
    )
  ) {
    return gated;
  }
  return {
    ...gated,
    profiles: gated.profiles.filter((profile) => profile.kind !== "ambient"),
  };
}

function useAntigravityAccountContext(
  viewingComputer: EnvironmentProviderComputer | null,
  providerId: ProviderId,
  live: ProviderCliState | undefined,
): AntigravityAccountTabContext | null {
  const [selection, setSelection] = useState<{
    readonly hostId: string;
    readonly profileId: string | null;
  } | null>(null);
  if (
    live === undefined ||
    providerId !== "antigravity" ||
    viewingComputer?.list === undefined
  ) {
    return null;
  }
  const hostId = viewingComputer.hostId;
  return {
    state: live,
    removedProfiles: removedProfilesForProvider(
      viewingComputer.list,
      providerId,
    ),
    selectedProfileId:
      selection !== null && selection.hostId === hostId
        ? selection.profileId
        : null,
    onSelectedProfileIdChange: (profileId) =>
      setSelection({ hostId, profileId }),
    onAddProfile: null,
    canAddProfile: false,
    addProfileDisabledReason: null,
    profileEnablementAvailable: false,
    profileEnablementPending: () => false,
    onSetProfileEnabled: () => undefined,
    computerName: viewingComputer.name,
  };
}

/** Environment-backed sections remain available while every computer is offline. */
function environmentTabs(input: {
  readonly providerId: ProviderId;
  readonly advertised: readonly ProviderTabKey[];
  readonly packId: string | null;
  readonly keyAvailable: boolean;
}): readonly ProviderTabKey[] {
  const { providerId, advertised, packId, keyAvailable } = input;
  const supported = new Set(advertised);
  supported.add("usage");
  supported.add("env");
  supported.add("mcp");
  if (packId !== null) supported.add("general");
  if (keyAvailable && isProviderKeyProviderId(providerId))
    supported.add("account");
  else supported.delete("account");
  return PROVIDER_TAB_ORDER.filter((tab) => supported.has(tab));
}

/**
 * Select the provider for a link that lands here. An eligible Team sign-in
 * is consumed by useTeamSignInIntent; other links are spent on this page.
 */
function useProvidersDeepLinkSelection(input: {
  readonly providerId: ProviderId;
  readonly preferredTab: ProviderTabKey | null;
  readonly userPicked: boolean;
  readonly selectProvider: (providerId: ProviderId) => void;
  readonly selectTab: (tab: ProviderTabKey) => void;
  readonly scope: TeamViewingHost;
  readonly personal: boolean;
}): void {
  const focusHarnessId = useProvidersFocusStore((s) => s.focusHarnessId);
  const focusTab = useProvidersFocusStore((s) => s.focusTab);
  const startSignIn = useProvidersFocusStore((s) => s.startSignIn);
  const focused =
    focusHarnessId === null ? null : guiHarnessIdToProviderId(focusHarnessId);
  if (focused !== null && (focused !== input.providerId || !input.userPicked)) {
    input.selectProvider(focused);
  } else if (
    focused === input.providerId &&
    focusTab !== null &&
    !startSignIn
  ) {
    const tab = PROVIDER_TAB_ORDER.find((candidate) => candidate === focusTab);
    if (tab !== undefined && tab !== input.preferredTab) {
      input.selectTab(tab);
    }
  }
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
}

/**
 * While the user has not picked a provider, follow the first configured one
 * once each classification is known. Returns null when nothing should move.
 */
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

/**
 * The page's `managed_profile` rows, one per account. Personal draws its rows
 * from items, so it waits for the first record list on the page's spinner.
 */
function accountProfileListing(input: {
  readonly items: readonly ConfigurationItem[] | undefined;
  readonly records: AnsweredProfileRecords;
  readonly personal: boolean;
}): {
  readonly rows: readonly AccountProfileRow<ConfigurationItem>[];
  /** Undefined until the items read answers, as the rail reads it. */
  readonly railItems: readonly ConfigurationItem[] | undefined;
  readonly waiting: boolean;
  readonly ready: boolean;
} {
  if (input.items === undefined)
    return { rows: [], railItems: undefined, waiting: false, ready: false };
  const rows = accountProfileRows(input.items, input.records.list);
  const waiting = input.personal && input.records.waiting;
  return {
    rows,
    railItems: rows.map(({ item }) => item),
    waiting,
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
  const plans = useConfigurationPlansQuery().data?.plans ?? null;
  const secrets =
    useEnvironmentSecretsQuery(useHostClient()).data?.secrets ?? null;
  const keyRecords = keyQuery.isError ? null : (keyQuery.data ?? null);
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
      // Enabled record mode owns absence too: a removed key cannot be revived by a stale legacy secret.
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
    return {
      providerId: provider.providerId,
      railClass:
        localStatus === "local sign-in"
          ? "configured"
          : providerRailClass(standing),
      subtitle: word === "key" ? "key" : localStatus,
    };
  });
}

/** A broker key read owns both presence and absence, after known profiles/plans. */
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

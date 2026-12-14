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
  type CloudProviderKeyScope,
} from "@/hooks/providers/use-cloud-provider-api-key-query";
import { CloudProviderApiKeySection } from "./cloud-provider-api-key-section";
import type {
  ProviderId,
  ProviderProfile,
} from "@traycer/protocol/host/provider-schemas";
import { AMBIENT_PROFILE_ID_SENTINEL } from "@traycer/protocol/host/agent/shared";
import type {
  EnvironmentOs,
  EnvironmentSecret,
} from "@traycer/protocol/host/environment-schemas";
import type {
  EnvironmentConfigurationItemWriteResponse,
  EnvironmentPlan,
} from "@traycer/protocol/host/environment/configuration-contracts";
import { SettingsPanelShell } from "@/components/settings/settings-panel-shell";
import { providerSupportsManagedProfiles } from "@/components/settings/panels/provider-settings-tabs";
import { SettingsMasterSelect } from "@/components/settings/settings-master-detail";
import { HarnessIcon } from "@/components/home/pickers/harness-icon";
import {
  useTeamViewingHostWithInventoryRetention,
  type TeamViewingHost,
} from "@/hooks/environment/team/use-team-viewing-host";
import type { ConfigurationItem } from "@/hooks/environment/team/use-configuration-items-query";
import {
  PersonalProviderProfileLogin,
  type PersonalProfileLoginRequest,
} from "./personal-provider-profile-login";
import { Tabs, TabsList, TabsContent, TabsTrigger } from "@/components/ui/tabs";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { useBoundedRead } from "@/hooks/environment/team/use-bounded-read";
import {
  ORDERED_PROVIDERS,
  guiHarnessIdToProviderId,
  providerDisplayName,
  providerIdToGuiHarnessId,
  providerCliIdForHarness,
} from "@/lib/provider-ordering";
import { useProvidersFocusStore } from "@/stores/settings/providers-focus-store";
import { useConfigurationProviderItemsQuery } from "@/hooks/environment/team/use-provider-items-query";
import { useConfigurationPlansQuery } from "@/hooks/environment/team/use-plans-query";
import { useEnvironmentSecretsQuery } from "@/hooks/environment/team/use-secrets-query";
import { useHostClient } from "@/lib/host";
import { configurationProfileValueSchema } from "@/hooks/environment/team/configuration-item-values";
import { cn } from "@/lib/utils";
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
import { TeamPackItem } from "./team-provider-items";
import { EnvironmentProviderMcpTab } from "./environment-provider-mcp-tab";
import { TeamProviderLiveFacts } from "./team-provider-live-facts";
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
  useConfigurationIsPersonal,
  useConfigurationSource,
  type ConfigurationSource,
} from "./configuration-source";
import {
  EnvironmentLocalSignInDialog,
  EnvironmentLocalSignIns,
  type EnvironmentAccountDropdown,
} from "./environment-local-sign-ins";
import {
  computerProviderState,
  environmentLocalSignInStatus,
  environmentProviderAccounts,
} from "./environment-provider-accounts";
import {
  OFFLINE_REPORT_CACHE_MS,
  useEnvironmentProviderComputers,
  type EnvironmentProviderComputer,
} from "./use-environment-provider-computers";

type RailClass = "configured" | "unconfigured" | "unknown";

interface ProviderRailRow {
  readonly providerId: ProviderId;
  readonly harnessId: string;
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

export function TeamProviders(): ReactNode {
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
  const canEditLocalSignIns =
    source.kind === "pool" && mayChangeConfiguration(source.effectiveRole);
  const items = query.data ?? [];
  const [providerId, setProviderId] = useState<ProviderId>("claude-code");
  const [activeTab, setActiveTab] = useState("plans");
  const [signInRequest, setSignInRequest] = useState<TeamSignInRequest | null>(
    null,
  );
  const [personalLogin, setPersonalLogin] =
    useState<PersonalProfileLoginRequest | null>(null);
  const [personalFocus, setPersonalFocus] = useState<string | null>(null);
  const [os, setOs] = useState<EnvironmentOs>("any");
  const [issue, setIssue] = useState<ConfigurationWriteIssue>(null);
  const writes = useConfigurationItemWrites(query, (result) =>
    setIssue(configurationWriteIssue(result)),
  );
  const [userPicked, setUserPicked] = useState(false);
  const onSignInIntent = useCallback(
    (request: TeamSignInRequest): void => {
      setUserPicked(true);
      setProviderId(request.providerId);
      setActiveTab("plans");
      if (personal && request.profileId !== AMBIENT_PROFILE_ID_SENTINEL) {
        if (canEditLocalSignIns) setPersonalLogin(request);
        return;
      }
      const allowed =
        request.profileId === AMBIENT_PROFILE_ID_SENTINEL
          ? canEditLocalSignIns
          : canSignIn;
      setSignInRequest(allowed ? request : null);
    },
    [canSignIn, canEditLocalSignIns, personal],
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
    }
  }
  const selectProvider = (next: ProviderId): void => {
    setUserPicked(true);
    setProviderId(next);
    setActiveTab("plans");
    setSignInRequest(null);
    setPersonalLogin(null);
    setPersonalFocus(null);
  };
  useProvidersDeepLinkSelection({
    providerId,
    userPicked,
    selectProvider,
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
    canEdit: canEditLocalSignIns,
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
  const { packs, packIds } = providerPacks(items, viewingComputer, providerId);
  if (activeTab === "pack" && packIds.length === 0) setActiveTab("plans");
  return (
    <TeamProviderRecordsContext.Provider value={records}>
      <TeamProvidersView
        providerId={providerId}
        activeTab={activeTab}
        onActiveTabChange={setActiveTab}
        keyScope={keyScope}
        keyQuery={keyQuery}
        os={os}
        onOsChange={setOs}
        issue={issue}
        readPending={read.pending || listing.waiting}
        readFailed={read.failed}
        onRetry={read.retry}
        ready={listing.ready}
        rows={rows}
        onSelect={(next) => {
          const focus = useProvidersFocusStore.getState();
          focus.clearFocusHarnessId();
          focus.clearFocusTab();
          selectProvider(next);
        }}
        profiles={profileRows.map(({ item }) => item)}
        accounts={accountDropdown}
        personalFocusKey={personalFocusKey}
        onPersonalProfileSignIn={
          personal &&
          canEditLocalSignIns &&
          providerSupportsManagedProfiles(providerId)
            ? (profileId) =>
                setPersonalLogin({ providerId, profileId, hostId: null })
            : undefined
        }
        viewingComputer={viewingComputer}
        packIds={packIds}
        packs={packs}
        items={items}
        writes={writes}
        harness={harness}
        onOutcome={(result) => setIssue(configurationWriteIssue(result))}
        signInRequest={
          signInRequest?.profileId === AMBIENT_PROFILE_ID_SENTINEL
            ? null
            : signInRequest
        }
        onSignInHandled={() => setSignInRequest(null)}
        onSignInProfile={(profileId, hostId) =>
          setSignInRequest({ providerId, profileId, hostId })
        }
      />
      <ProviderSignInDialogs
        computers={computers}
        source={source}
        personal={personal}
        canEdit={canEditLocalSignIns}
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

function providerPacks(
  items: readonly ConfigurationItem[],
  viewingComputer: EnvironmentProviderComputer | null,
  providerId: ProviderId,
): {
  readonly packs: readonly ConfigurationItem[];
  readonly packIds: readonly string[];
} {
  const packId =
    computerProviderState(viewingComputer, providerId)?.packId ?? null;
  if (packId === null) return { packs: [], packIds: [] };
  const packs = items.filter(
    (item) => item.kind === "pack_policy" && item.key === packId,
  );
  return { packs, packIds: [packId] };
}

/**
 * Select the provider for a link that lands here. An eligible Team sign-in
 * is consumed by useTeamSignInIntent; other links are spent on this page.
 */
function useProvidersDeepLinkSelection(input: {
  readonly providerId: ProviderId;
  readonly userPicked: boolean;
  readonly selectProvider: (providerId: ProviderId) => void;
  readonly scope: TeamViewingHost;
  readonly personal: boolean;
}): void {
  const focusHarnessId = useProvidersFocusStore((s) => s.focusHarnessId);
  const focused =
    focusHarnessId === null ? null : guiHarnessIdToProviderId(focusHarnessId);
  if (focused !== null && (focused !== input.providerId || !input.userPicked)) {
    input.selectProvider(focused);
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
  }, [focusHarnessId, input.scope, input.personal]);
}

function TeamProvidersView(props: {
  readonly signInRequest: {
    readonly providerId: ProviderId;
    readonly profileId: string;
    readonly hostId: string;
  } | null;
  readonly onSignInHandled: () => void;
  readonly onSignInProfile: (profileId: string, hostId: string) => void;
  readonly activeTab: string;
  readonly onActiveTabChange: (tab: string) => void;
  readonly keyScope: CloudProviderKeyScope;
  readonly keyQuery: UseQueryResult<EnvironmentProfileRecords, HostRpcError>;
  readonly providerId: ProviderId;
  readonly os: EnvironmentOs;
  readonly onOsChange: (os: EnvironmentOs) => void;
  readonly issue: ConfigurationWriteIssue;
  readonly readPending: boolean;
  readonly readFailed: boolean;
  readonly onRetry: () => void;
  readonly ready: boolean;
  readonly rows: readonly ProviderRailRow[];
  readonly onSelect: (providerId: ProviderId) => void;
  readonly profiles: readonly ConfigurationItem[];
  readonly accounts: EnvironmentAccountDropdown;
  readonly personalFocusKey: string | null;
  readonly onPersonalProfileSignIn:
    | ((profileId: string | null) => void)
    | undefined;
  readonly viewingComputer: EnvironmentProviderComputer | null;
  readonly packIds: readonly string[];
  readonly packs: readonly ConfigurationItem[];
  readonly items: readonly ConfigurationItem[];
  readonly writes: ConfigurationItemWrites;
  readonly harness: string;
  readonly onOutcome: (
    result: EnvironmentConfigurationItemWriteResponse,
  ) => void;
}): ReactNode {
  const {
    providerId,
    os,
    onOsChange,
    issue,
    readPending,
    readFailed,
    onRetry,
    ready,
    rows,
    onSelect,
    profiles,
    packIds,
    packs,
    items,
    writes,
    harness,
    onOutcome,
  } = props;
  const source = useConfigurationSource();
  return (
    <SettingsPanelShell
      title="Providers"
      description="Sign-ins, keys and tools for each coding agent."
      bodyClassName="flex flex-col gap-4 overflow-visible rounded-none border-none bg-transparent"
    >
      <TeamProviderWriteFeedback issue={issue} />
      {readPending ? <MutedAgentSpinner /> : null}
      {readFailed ? (
        <ConfigurationReadFailed page="providers" onRetry={onRetry} />
      ) : null}
      {ready ? (
        <>
          <div className="lg:hidden">
            <SettingsMasterSelect
              label="Provider"
              value={providerId}
              options={rows.map((row) => ({
                value: row.providerId,
                label: providerDisplayName(row.providerId),
                icon: <HarnessIcon harnessId={row.harnessId} />,
                trailing: null,
              }))}
              onSelect={onSelect}
            />
          </div>
          <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,3fr)]">
            <nav
              aria-label="Providers"
              className="hidden min-w-0 flex-col gap-1 lg:flex"
            >
              {rows.map((row) => (
                <ProviderRailButton
                  key={row.providerId}
                  row={row}
                  selected={providerId === row.providerId}
                  onSelect={onSelect}
                />
              ))}
            </nav>
            <Tabs
              key={providerId}
              value={props.activeTab}
              onValueChange={props.onActiveTabChange}
              className="min-w-0 gap-3"
            >
              <TabsList
                variant="line"
                className="h-auto w-full max-w-full flex-wrap justify-start"
              >
                <TabsTrigger value="plans">Plans & limits</TabsTrigger>
                <TabsTrigger value="env">Env</TabsTrigger>
                <TabsTrigger value="mcp">MCP</TabsTrigger>
                {packIds.length > 0 ? (
                  <TabsTrigger value="pack">Pack version</TabsTrigger>
                ) : null}
              </TabsList>
              <TabsContent value="plans" className="flex flex-col gap-4">
                {source.kind === "pool" && source.configuration === "team" ? (
                  <TeamSyncedProviderProfiles
                    providerId={providerId}
                    accounts={props.accounts}
                    signInRequest={
                      props.signInRequest?.providerId === providerId
                        ? props.signInRequest
                        : null
                    }
                    onSignInHandled={props.onSignInHandled}
                    onOutcome={onOutcome}
                    fallback={
                      <ConfigurationProfiles
                        providerLabel={providerDisplayName(providerId)}
                        profiles={profiles}
                        accounts={props.accounts}
                        onOutcome={onOutcome}
                      />
                    }
                  />
                ) : (
                  <ConfigurationProfiles
                    key={props.personalFocusKey ?? undefined}
                    providerLabel={providerDisplayName(providerId)}
                    profiles={profiles}
                    accounts={props.accounts}
                    focusProfileKey={props.personalFocusKey}
                    onProfileSignIn={props.onPersonalProfileSignIn}
                    onOutcome={onOutcome}
                  />
                )}
                {/* A team's Viewer, or a role the app does not know, sees no key field. */}
                {source.kind === "pool" &&
                source.configuration === "team" &&
                !props.keyScope.canEdit ? null : (
                  <CloudProviderApiKeySection
                    scope={props.keyScope}
                    providerId={providerId}
                    query={props.keyQuery}
                  />
                )}
                <TeamProviderLiveFacts
                  providerId={providerId}
                  computer={props.viewingComputer}
                  onSignInProfile={props.onSignInProfile}
                />
              </TabsContent>
              <TabsContent value="env" className="flex flex-col gap-3">
                <p
                  className="text-ui-xs text-muted-foreground"
                  data-testid="team-provider-env-subtitle"
                >
                  {PROVIDER_ENV_TAB_SUBTITLE}
                </p>
                <ConfigurationOsPicker value={os} onChange={onOsChange} />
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
              </TabsContent>
              <TabsContent value="mcp">
                <EnvironmentProviderMcpTab providerId={providerId} />
              </TabsContent>
              <TabsContent value="pack" className="flex flex-col gap-3">
                {packIds.map((id) => (
                  <TeamPackItem
                    key={`${id}:${packs.find((item) => item.key === id)?.revision ?? "new"}`}
                    packId={id}
                    item={packs.find((item) => item.key === id) ?? null}
                    onOutcome={onOutcome}
                  />
                ))}
              </TabsContent>
            </Tabs>
          </div>
        </>
      ) : null}
    </SettingsPanelShell>
  );
}

function ProviderRailButton(props: {
  readonly row: ProviderRailRow;
  readonly selected: boolean;
  readonly onSelect: (providerId: ProviderId) => void;
}): ReactNode {
  const name = providerDisplayName(props.row.providerId);
  return (
    <button
      type="button"
      aria-current={props.selected ? "true" : undefined}
      onClick={() => props.onSelect(props.row.providerId)}
      className={railButtonClass(props.selected)}
    >
      <span className="min-w-0 whitespace-normal break-words">{name}</span>
      {props.row.subtitle === null ? null : (
        <span className="min-w-0 whitespace-normal break-words text-ui-xs text-muted-foreground">
          {props.row.subtitle}
        </span>
      )}
    </button>
  );
}

function railButtonClass(selected: boolean): string {
  return cn(
    "flex h-auto w-full min-w-0 flex-col items-start gap-0.5 rounded-md px-2.5 py-2 text-left text-ui-sm whitespace-normal break-words transition-colors focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring",
    selected
      ? "bg-accent text-accent-foreground"
      : "text-foreground/70 hover:bg-accent/60 hover:text-accent-foreground",
  );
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
      harnessId: provider.harnessId,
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

import { SettingsPageLoading } from "@/components/settings/settings-page-loading";
import { useWriteSlot } from "@/hooks/use-write-slot";
import {
  useGithubConnect,
  type GithubChoice,
  type GithubConnection,
} from "@/hooks/environment/use-github-connect";
import {
  GithubAccountsStatus,
  GithubConnectorRow,
} from "./github-connector-row";
import {
  type ConnectorUsageRead,
  useConnectorUsageQuery,
} from "@/hooks/bot-connectors/use-connector-usage-query";
import { useHostOverridesSummaryReadQuery } from "@/hooks/environment/use-host-overrides-summary-query";
import { useEnvironmentReachLine } from "./environment-reach-line";
import {
  DiffersOnLink,
  SetForOneHostButton,
} from "./environment-host-controls";
import {
  EnvironmentConnectorOverridesContext,
  connectorDifferencesByServer,
  firstByHostId,
  useEnvironmentOverrideHosts,
  type ConnectorDifference,
  type EnvironmentOverrideHost,
} from "./environment-host-controls-model";
import {
  ConnectorCatalogueList,
  ConnectorCatalogueRow,
  ConnectorUsage,
} from "./connector-catalogue-row";
import { connectorCatalogueName } from "@traycer/protocol/environment/connector-catalogue";
import { useConfigurationKey } from "@/components/settings/environment/use-configuration-key";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Trash2 } from "lucide-react";
import { ConnectorMark } from "@/components/settings/environment/connector-mark";
import {
  CONNECTOR_CATALOGUE,
  CONNECTOR_SERVICE_ONLY_CATALOGUE,
  connectorCatalogueProvider,
  type ConnectorCatalogueEntry,
} from "@traycer/protocol/environment/connector-catalogue";
import { useOpenLink } from "@/lib/links/open-link";
import {
  useEnvironmentCloud,
  useEnvironmentHandOver,
} from "@/hooks/environment/use-environment-cloud";
import {
  invalidateBotConnectorSettings,
  readHandoffReturn,
  useDirectConnectorAction,
} from "@/hooks/environment/use-direct-connector-action";
import {
  ConnectorRevisionConflictError,
  ConnectorStartRefusal,
  listConfigurationConnectors,
  type DirectStartProvider,
} from "@traycer-clients/shared/environment/configuration-connectors";
import {
  EnvironmentCloudError,
  SETTINGS_REFUSED_MESSAGE,
  type EnvironmentCloud,
  type EnvironmentCloudSource,
} from "@traycer-clients/shared/environment/environment-cloud";
import {
  isManagedElsewhere,
  ownedCatalogueId,
  unifiedConnectStep,
} from "./unified-connector-connect";
import {
  connectorServiceConnected,
  useConnectorServices,
  useRenderedConnectorServicesRead,
  type ConnectorServicesFencedRead,
  type ConnectorServicesResult,
} from "@/hooks/environment/use-connector-services";
import type { McpListData } from "@/hooks/providers/native-response-map";
import {
  useQueryClient,
  type QueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { ProviderId } from "@traycer/protocol/host/provider-schemas";
import type { EnvironmentConfigurationWriteResponse } from "@traycer/protocol/host/environment/configuration-contracts";
import {
  GITHUB_ACCOUNT_COPY,
  type ConnectorServiceActionSnapshot,
  type EnvironmentConnectorSummary,
} from "@traycer/protocol/environment/connector-installs";
import { SettingsPanelShell } from "@/components/settings/settings-panel-shell";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { Button } from "@/components/ui/button";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { useProvidersMcpList } from "@/hooks/providers/use-providers-mcp-list-query";
import { useIsTextTruncated } from "@/hooks/ui/use-is-text-truncated";
import {
  useConfigurationMcpServerMutations,
  useConfigurationMcpServerSave,
  useConfigurationMcpServersQuery,
  useConnectorAction,
  type EnvironmentMcpServer,
  type GuardedConnectorFence,
  type McpServerSave,
  useFencedMcpServerRemove,
  useFencedMcpServerSetEnabled,
} from "@/hooks/environment/team/use-mcp-servers";
import type { ConfigurationConnectorServer } from "@traycer-clients/shared/environment/configuration-settings";
import {
  isHostTransportFailure,
  toastFromHostError,
} from "@/lib/host-error-toast";
import { redialHostForRetry } from "@/lib/host/session-connectivity";
import { useAddressableHostId } from "@/hooks/host/use-addressable-host-id";
import { cn } from "@/lib/utils";
import {
  providerDisplayName,
  providerIdToGuiHarnessId,
} from "@/lib/provider-ordering";
import {
  useCanEditConfiguration,
  useCanEditConfigurationNow,
  useConfigurationIsPersonal,
  useConfigurationSource,
} from "./configuration-source";
import { ConfigurationWriteFeedback } from "./configuration-write-feedback";
import {
  configurationWriteIssue,
  typedWriteIssue,
  type ConfigurationWriteIssue,
} from "./configuration-write-issue";
import { McpServerDialog } from "./mcp-server-dialog";
import { OnHostOnlyServersLine } from "./on-host-only-entries";
import {
  initialMcpServerForm,
  isGithubMcpUrl,
  mcpServerSave,
  mcpServerReady,
  type McpServerForm,
} from "./mcp-server-form";
import {
  mcpItemValue,
  type McpToolToggles,
  providersUsing,
  useConfigurationName,
  useMcpProviders,
} from "./mcp-servers-model";
import {
  DISABLED_SERVER_PHRASE,
  REMOVE_SERVER_LABEL,
  mcpReadFailed,
  providersPhrase,
  removeReach,
  removeSecretLine,
  removeTitle,
  serverSwitchFailed,
  serverSwitchLabel,
  serverSwitchRefusal,
  toolCountPhrase,
} from "./mcp-skills-copy";
import { TeamReadFailed } from "./team-read-failed";
import { TeamViewingHostBinding } from "./team-viewing-host-binding";

const CONNECT_FAILED = "Couldn't connect. Try again.";
const DISCONNECT_FAILED = "Couldn't disconnect. Try again.";

const CONNECT_SIGN_IN_REQUIRED = "Sign in to Traycer again to connect.";
const CONNECT_PERMISSION_REQUIRED =
  "You don’t have permission to connect here. Ask an environment admin for access or choose another environment.";
const CONNECT_UNAVAILABLE =
  "Connecting is temporarily unavailable. Try again in a few minutes.";
const BROWSER_SIGN_IN_UNAVAILABLE =
  "Browser sign-in is unavailable for this connector. Use an access token if the service supports it.";
const connectRefusals = new Map([
  // Only Linear can reclaim a retained workspace before the browser opens.
  [
    "connector_account_taken",
    "This Linear workspace is already connected to another Traycer environment. Use that environment or choose another workspace.",
  ],
  [
    "connector_callback_forbidden",
    "This connection can’t finish in this session. Sign in to Traycer as the person who started it and try again.",
  ],
  ["unauthorized", CONNECT_SIGN_IN_REQUIRED],
  ["connector_authority_changed", CONNECT_PERMISSION_REQUIRED],
  ["environment_action_forbidden", CONNECT_PERMISSION_REQUIRED],
  ["forbidden", CONNECT_PERMISSION_REQUIRED],
  [
    "environment_not_found",
    "This environment is unavailable to you. Open an environment you can access and try again.",
  ],
  [
    "connector_install_changed",
    "This connection changed during setup. Return to Connectors and start again.",
  ],
  [
    "connector_install_exists",
    "This connector is already set up here. Open it in Connectors to use the existing connection.",
  ],
  [
    "mcp_server_not_found",
    "This connector was removed. Refresh Connectors and choose a connector.",
  ],
  [
    "connector_not_ready",
    "This connector isn’t ready to connect. Refresh Connectors and try again.",
  ],
  [
    "connector_credential_conflict",
    "Remove the existing credential before connecting.",
  ],
  ["connector_unavailable", CONNECT_UNAVAILABLE],
  ["relay_unavailable", CONNECT_UNAVAILABLE],
  ["broker_unavailable", CONNECT_UNAVAILABLE],
  ["oauth_client_unconfigured", BROWSER_SIGN_IN_UNAVAILABLE],
  ["oauth_not_enabled", BROWSER_SIGN_IN_UNAVAILABLE],
  [
    "revision_conflict",
    "This connector changed. Refresh Connectors and try again.",
  ],
  [
    "name_taken",
    "A connector already uses this name. Refresh Connectors and check the existing connection.",
  ],
]);

function connectRefusalLine(code: string): string {
  return connectRefusals.get(code) ?? CONNECT_FAILED;
}

function directConnectFailureLine(error: unknown): string {
  if (!(error instanceof EnvironmentCloudError)) return CONNECT_FAILED;
  if (
    error instanceof ConnectorStartRefusal &&
    error.kind === "refused" &&
    error.code === "github_connect_required"
  )
    return SETTINGS_REFUSED_MESSAGE;
  if (error.kind === "unauthorized") return CONNECT_SIGN_IN_REQUIRED;
  if (error instanceof ConnectorRevisionConflictError)
    return connectRefusalLine("revision_conflict");
  if (error instanceof ConnectorStartRefusal) {
    const line = connectRefusals.get(error.code);
    if (line !== undefined) return line;
  }
  return error.kind === "forbidden"
    ? CONNECT_PERMISSION_REQUIRED
    : CONNECT_FAILED;
}

/** An endpoint edit leaves the server's sign-in as it is. */
const UNCHANGED_CREDENTIAL = { kind: "unchanged" } as const;

interface ConnectorVisit {
  readonly catalogueId: string;
  readonly environmentId: string;
  readonly onReturn: (connected: boolean) => void;
  readonly onConnected?: (
    eventsInstallKey: string | null,
    github: GithubChoice | null,
  ) => void;
}

export function EnvironmentMcpServersPage(props: {
  readonly visit?: ConnectorVisit;
}): ReactNode {
  const configurationKey = useConfigurationKey();
  const source = useConfigurationSource();
  const services = useConnectorServices(
    source.kind === "pool" ? source.environmentId : null,
  );
  if (props.visit?.catalogueId === "github") {
    return (
      <GithubVisit
        key={configurationKey}
        services={services}
        visit={props.visit}
        matches={
          source.kind === "pool" &&
          source.environmentId === props.visit.environmentId
        }
      />
    );
  }
  return (
    <EnvironmentMcpServers
      key={`${configurationKey}:${services.viewKey}`}
      services={services}
      visit={props.visit}
    />
  );
}

function GithubVisit({
  services,
  visit,
  matches,
}: {
  readonly services: ConnectorServicesResult;
  readonly visit: ConnectorVisit;
  readonly matches: boolean;
}) {
  const ready = useVisitReady(services, matches);
  const canEdit = useCanEditConfiguration();
  const connection = useGithubConnect(
    services,
    canEdit && matches,
    visit.environmentId,
    (choice) => {
      if (visit.onConnected) visit.onConnected(choice.installKey, choice);
      else visit.onReturn(true);
    },
  );
  return (
    <McpPage>
      {matches && (ready || connection.busy || connection.message !== null) ? (
        <GithubConnectorRow
          connection={connection}
          canEdit={canEdit ? ready || connection.busy : false}
          focused
        />
      ) : (
        <GithubAccountsStatus fetching={services.isFetching} />
      )}
      {!connection.busy && (!ready || !connection.row) ? (
        <Button
          size="sm"
          variant="outline"
          onClick={() => void services.refetch()}
        >
          Refresh
        </Button>
      ) : null}
    </McpPage>
  );
}

function McpPage(props: {
  readonly headerAction?: ReactNode;
  readonly children: ReactNode;
}): ReactNode {
  const reachLine = useEnvironmentReachLine(null);
  return (
    <SettingsPanelShell
      title="Connectors"
      description={reachLine ?? undefined}
      headerAction={props.headerAction}
      bodyClassName="overflow-visible rounded-none border-none bg-transparent"
    >
      {props.children}
    </SettingsPanelShell>
  );
}

interface ConnectorAttempt {
  readonly serverId: string;
  readonly attempt: number;
  readonly expiresAt: number;
  readonly nextStep: DirectStartProvider | null;
  readonly origin: EnvironmentCloud | null;
}

function liveConnectorAttempt(
  allowed: boolean,
  pending: ConnectorAttempt | null,
): ConnectorAttempt | null {
  return allowed && pending?.origin?.onOriginSignIn() === true ? pending : null;
}

interface SavedConnectRefusal {
  readonly line: string;
  readonly origin: EnvironmentCloud;
}

function connectRefusalFeedback(
  refusal: SavedConnectRefusal | null,
): ReactNode {
  return refusal !== null && refusal.origin.onOriginSignIn() ? (
    <ConfigurationWriteFeedback
      issue={{ kind: "refused", line: refusal.line }}
    />
  ) : null;
}

function connectorServicesGate(props: {
  readonly showGithub: boolean;
  readonly visit: ConnectorVisit | undefined;
  readonly queryPending: boolean;
  readonly queryError: boolean;
  readonly name: string;
  readonly stopControl: ReactNode;
  readonly refusal: SavedConnectRefusal | null;
  readonly onRetryQuery: () => void;
  readonly environmentId: string | null;
  readonly viewAllowed: boolean;
  readonly accessRefused: boolean;
  readonly onRetryServices: () => void;
}): ReactNode {
  const loading =
    props.showGithub || props.visit !== undefined ? (
      <MutedAgentSpinner />
    ) : (
      <SettingsPageLoading>Loading connectors…</SettingsPageLoading>
    );
  if (props.queryPending) return <McpPage>{loading}</McpPage>;
  const refusal = connectRefusalFeedback(props.refusal);
  if (props.queryError) {
    return (
      <McpPage>
        {refusal}
        <TeamReadFailed
          message={mcpReadFailed(props.name)}
          onRetry={props.onRetryQuery}
        />
        {props.stopControl}
      </McpPage>
    );
  }
  if (props.environmentId !== null && !props.viewAllowed) {
    return (
      <McpPage>
        {props.accessRefused ? (
          <>
            {refusal}
            <TeamReadFailed
              message={mcpReadFailed(props.name)}
              onRetry={props.onRetryServices}
            />
          </>
        ) : (
          loading
        )}
      </McpPage>
    );
  }
  return (
    <McpPage
      headerAction={
        <SetForOneHostButton
          tab="providers"
          providerId={null}
          segment="connectors"
          focusKey={null}
          returnTo={{
            section: "mcp-servers",
            label: "Connectors",
            providerId: null,
          }}
          scope={{
            kinds: ["mcp_server_toggle", "host_mcp_server"],
            exactKey: null,
            keyPrefix: null,
            keys: null,
            envOs: null,
          }}
          hostFilterLabel="Connectors"
          providerOff={false}
          providerDisplayName={null}
          selectedOs="any"
        />
      }
    >
      {loading}
    </McpPage>
  );
}

interface ListedConnectorModel {
  readonly service: EnvironmentConnectorSummary | undefined;
  readonly uncertain: boolean;
  readonly owned: EnvironmentConnectorSummary | undefined;
  readonly connected: boolean;
}

/** A listed server as the two reads are compared: its id and its address. */
interface ListedServerAddress {
  readonly serverId: string;
  readonly url: string | null;
}

/**
 * The combined rows this page rendered, and the read they came from. They are
 * one value so that a stamp taken from a row can only be fenced to the read
 * that row was rendered from, whatever the cache holds by the time the write
 * it carries settles.
 */
interface RenderedConnectorRows {
  readonly rows: readonly EnvironmentConnectorSummary[];
  readonly read: ConnectorServicesFencedRead | null;
}

/**
 * The two reads of one catalogue address do not agree: the combined row
 * renders no tools server yet, or the server it names is gone from the list or
 * no longer sits at this catalogue address. Either way this address has no
 * fence a write may carry, and a write sent without one is resolved by
 * address, so it would reach the row the combined read still calls canonical -
 * which, after a retarget, is a different server than the one on screen.
 */
function toolsReadsDisagree(input: {
  readonly url: string | null;
  readonly combined: readonly EnvironmentConnectorSummary[];
  readonly listed: readonly ListedServerAddress[];
}): boolean {
  const entry = catalogueEntry(input.url);
  if (entry === undefined) return false;
  const row = input.combined.find((item) => item.catalogueId === entry.id);
  if (row === undefined || row.tools === null) return false;
  const named = row.tools.serverId;
  if (named === null) return true;
  const selected = input.listed.find((server) => server.serverId === named);
  return (
    selected === undefined || catalogueEntry(selected.url)?.id !== entry.id
  );
}

/** A catalogue create's rendered absence; "pending" while the read on screen predates a row. */
function renderedAbsenceFence(
  combined: RenderedConnectorRows,
  catalogueId: string,
): GuardedConnectorFence | "pending" | null {
  const row = combined.rows.find((item) => item.catalogueId === catalogueId);
  if (row === undefined || row.tools === null) return null;
  if (row.tools.serverId !== null) return "pending";
  return {
    stamp: { catalogueId: row.catalogueId, actionSnapshot: row.actionSnapshot },
    read: combined.read,
  };
}

/** The selected tools row's rendered fence; "pending" while the two reads disagree. */
function renderedToolsFence(
  combined: RenderedConnectorRows,
  server: ListedServerAddress,
  listed: readonly ListedServerAddress[],
): GuardedConnectorFence | "pending" | null {
  const service = combined.rows.find(
    (row) => row.tools?.serverId === server.serverId,
  );
  if (service === undefined) {
    return toolsReadsDisagree({
      url: server.url,
      combined: combined.rows,
      listed,
    })
      ? "pending"
      : null;
  }
  return {
    stamp: {
      catalogueId: service.catalogueId,
      actionSnapshot: service.actionSnapshot,
    },
    read: combined.read,
  };
}

function listedConnectorModel(
  server: ConfigurationConnectorServer,
  combined: readonly EnvironmentConnectorSummary[],
  combinedUnavailable: boolean,
  listed: readonly ListedServerAddress[],
): ListedConnectorModel {
  const service = combined.find(
    (row) => row.tools?.serverId === server.serverId,
  );
  const uncertain =
    (combinedUnavailable && catalogueEntry(server.url) !== undefined) ||
    (service === undefined &&
      toolsReadsDisagree({ url: server.url, combined, listed }));
  if (service === undefined || ownedCatalogueId(service.catalogueId) === null) {
    return {
      service,
      uncertain,
      owned: undefined,
      connected: server.oauthConnected,
    };
  }
  return {
    service,
    uncertain,
    owned: service,
    connected: connectorServiceConnected(service),
  };
}

function connectorActionState(
  actionPending: boolean,
  directPending: boolean,
  waiting: boolean,
  findingCreatedServer: boolean,
) {
  const toolsPending = actionPending || findingCreatedServer;
  return { toolsPending, held: toolsPending || directPending || waiting };
}

function ListedConnectorStatus(props: {
  readonly uncertain: boolean;
  readonly connected: boolean;
  readonly connecting: boolean;
}): ReactNode {
  if (props.uncertain) return null;
  if (props.connected) return <span role="status">Connected</span>;
  if (props.connecting) return <span role="status">Connecting</span>;
  return null;
}

function ListedConnectorButtons(props: {
  readonly server: ConfigurationConnectorServer;
  readonly service: EnvironmentConnectorSummary | undefined;
  readonly owned: EnvironmentConnectorSummary | undefined;
  readonly connected: boolean;
  readonly canEdit: boolean;
  readonly pool: boolean;
  readonly held: boolean;
  readonly onPress: () => void;
  readonly onClearCredential: () => void;
}): ReactNode {
  const show =
    !isGithubMcpUrl(props.server.url) &&
    (props.server.authType === "OAUTH" || hasEvents(props.service)) &&
    props.canEdit &&
    props.pool;
  if (!show) return null;
  return (
    <div className="flex items-center justify-end gap-2">
      <Button
        type="button"
        size="sm"
        disabled={
          props.held || serviceActionUnavailable(props.service, props.server)
        }
        onClick={props.onPress}
      >
        {serviceActionLabel(props.owned, props.server, props.connected)}
      </Button>
      {props.service === undefined &&
      !props.server.oauthConnected &&
      props.server.oauthPresent ? (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={props.held}
          onClick={props.onClearCredential}
        >
          Disconnect
        </Button>
      ) : null}
    </div>
  );
}

function ListedConnectorRow(props: {
  readonly usage: ConnectorUsageRead;
  readonly server: ConfigurationConnectorServer;
  readonly combined: RenderedConnectorRows;
  readonly model: ListedConnectorModel;
  readonly connectingServerId: string | null;
  readonly canEdit: boolean;
  readonly pool: boolean;
  readonly actionPending: boolean;
  readonly actionsHeld: boolean;
  readonly providers: readonly ProviderId[];
  readonly onPress: (
    server: ConfigurationConnectorServer,
    model: ListedConnectorModel,
  ) => void;
  readonly onClearCredential: (server: ConfigurationConnectorServer) => void;
  readonly onIssue: (issue: ConfigurationWriteIssue) => void;
  readonly overrideHosts: ReadonlyMap<string, EnvironmentOverrideHost>;
  readonly difference: ConnectorDifference | undefined;
}): ReactNode {
  const { model } = props;
  const held = model.uncertain || props.actionsHeld;
  const service = model.service;
  const hasToolsServer = service === undefined || service.tools !== null;
  const difference = hasToolsServer ? props.difference : undefined;
  const displayName = connectorDisplayName(props.server);
  const fence: GuardedConnectorFence | null =
    service === undefined
      ? null
      : {
          stamp: {
            catalogueId: service.catalogueId,
            actionSnapshot: service.actionSnapshot,
          },
          read: props.combined.read,
        };
  const listedCanEdit = props.canEdit && !model.uncertain;
  return (
    <McpServerRow
      statusBadge={
        <ListedConnectorStatus
          uncertain={model.uncertain}
          connected={model.connected}
          connecting={props.connectingServerId === props.server.serverId}
        />
      }
      overrideHosts={props.overrideHosts}
      difference={difference}
      actions={
        <>
          <ConnectorUsage usage={props.usage} service={model.service} />
          <ListedConnectorButtons
            server={props.server}
            service={model.service}
            owned={model.owned}
            connected={model.connected}
            canEdit={props.canEdit}
            pool={props.pool}
            held={held}
            onPress={() => props.onPress(props.server, model)}
            onClearCredential={() => props.onClearCredential(props.server)}
          />
        </>
      }
      server={props.server}
      displayName={displayName}
      providers={props.providers}
      canEdit={listedCanEdit}
      canToggle={
        !model.uncertain &&
        canToggleConnector(props.server, props.actionPending)
      }
      fence={fence}
      onIssue={props.onIssue}
    />
  );
}

interface NewTokenConnector {
  readonly entry: ConnectorCatalogueEntry;
  readonly name: string;
  readonly notice: string | null;
}

interface ExistingTokenConnector {
  readonly server: EnvironmentMcpServer;
  readonly enableAfterSave: boolean;
  readonly notice: string | null;
}

function visibleConnectorDialogs(
  fallback: NewTokenConnector | null,
  editing: ExistingTokenConnector | null,
  combinedUnavailable: boolean,
  listed: readonly ConfigurationConnectorServer[],
) {
  const visibleFallback =
    combinedUnavailable || fallback?.entry.id === "github" ? null : fallback;
  const visibleEditor =
    editing !== null &&
    listed.some((server) => server.serverId === editing.server.serverId) &&
    !isGithubMcpUrl(editing.server.url) &&
    (!combinedUnavailable || catalogueEntry(editing.server.url) === undefined)
      ? editing
      : null;
  return {
    fallback: visibleFallback,
    editing: visibleEditor,
    hasNotice: Boolean(visibleFallback?.notice || visibleEditor?.notice),
  };
}

function inlineConnectFeedback(
  refusal: SavedConnectRefusal | null,
  toolsPending: boolean,
  directPending: boolean,
  dialogNotice: boolean,
): ReactNode {
  if (toolsPending || directPending || dialogNotice) return null;
  return connectRefusalFeedback(refusal);
}

function ConnectorWriteDialogs(props: {
  readonly adding: boolean;
  readonly onCloseAdding: () => void;
  readonly fallback: NewTokenConnector | null;
  readonly combined: RenderedConnectorRows;
  readonly listed: readonly ConfigurationConnectorServer[];
  readonly onCloseFallback: () => void;
  readonly editingToken: ExistingTokenConnector | null;
  readonly onIssue: (issue: ConfigurationWriteIssue) => void;
  readonly onCloseEditing: () => void;
}): ReactNode {
  const editing = props.editingToken;
  const editingFence =
    editing === null
      ? null
      : renderedToolsFence(props.combined, editing.server, props.listed);
  return (
    <>
      {props.adding ? (
        <McpServerDialog
          server={null}
          fence={null}
          onClose={props.onCloseAdding}
        />
      ) : null}
      {props.fallback !== null ? (
        <McpServerDialog
          server={null}
          initialEntry={{
            name: props.fallback.name,
            url: props.fallback.entry.url,
          }}
          displayName={props.fallback.entry.name}
          notice={props.fallback.notice}
          tokenOnly
          fence={renderedAbsenceFence(props.combined, props.fallback.entry.id)}
          onClose={props.onCloseFallback}
        />
      ) : null}
      {editing !== null ? (
        <McpServerDialog
          server={editing.server}
          lockName={catalogueLabel(editing.server) !== null}
          displayName={connectorDisplayName(editing.server)}
          notice={editing.notice}
          tokenOnly={editing.enableAfterSave}
          enableAfterSave={editing.enableAfterSave}
          fence={editingFence}
          onSaved={(outcome) => {
            props.onIssue(
              outcome === "refused" || outcome === "unknown"
                ? {
                    kind: "refused",
                    line:
                      outcome === "unknown"
                        ? `Token saved. Couldn't confirm whether ${connectorDisplayName(editing.server)} is on. Refresh and check its switch.`
                        : `Token saved. ${connectorDisplayName(editing.server)} is off. Check its token and try turning it on again.`,
                  }
                : null,
            );
          }}
          onClose={props.onCloseEditing}
        />
      ) : null}
    </>
  );
}

/** What the polled list says about the server a browser hand-off is waiting on. */
function pendingServerState(
  servers: readonly ConfigurationConnectorServer[] | undefined,
  serverId: string | null,
): { readonly connected: boolean; readonly activationReady: boolean } {
  const row = servers?.find((server) => server.serverId === serverId);
  if (row === undefined) return { connected: false, activationReady: false };
  return {
    connected: row.oauthConnected,
    activationReady: row.oauthConnected && row.item !== null,
  };
}

/**
 * A browser hand-off is a connection only once the window comes back and a
 * fresh combined read shows this catalogue's events connected - the part a
 * provider start and a vendor install page both write. Opening the page is
 * not, and neither is coming back before the vendor page is finished: an
 * early focus refreshes the read and leaves the wait in place for the return
 * that is a connection.
 */
function useInstallReturnRefresh(input: {
  readonly catalogueId: string | null;
  readonly environmentId: string | null;
  readonly cloudSource: EnvironmentCloudSource | null;
  readonly pageCurrent: () => boolean;
  readonly queries: QueryClient;
  readonly refetch: () => Promise<unknown>;
  readonly onReturned: () => void;
}): void {
  const latest = useRef(input);
  useEffect(() => {
    latest.current = input;
  });
  const { catalogueId, environmentId } = input;
  useEffect(() => {
    if (catalogueId === null || environmentId === null) return;
    const refresh = (): void => {
      const held = latest.current;
      void held.refetch();
      const origin = held.cloudSource?.() ?? null;
      if (origin === null) return;
      void readHandoffReturn(
        origin,
        environmentId,
        {
          catalogueId,
          part: "events",
          serverId: null,
          owed: null,
          lifetime: held.pageCurrent,
        },
        held.pageCurrent,
      ).then((answer) => {
        if (
          answer.kind !== "connected" ||
          !held.pageCurrent() ||
          !origin.onOriginSignIn()
        ) {
          return;
        }
        held.onReturned();
        void invalidateBotConnectorSettings(held.queries);
      });
    };
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [catalogueId, environmentId]);
}

function filterEnvironmentConnectors(
  allServers: readonly ConfigurationConnectorServer[],
  serviceRows: RenderedConnectorRows["rows"],
  environmentId: string | null,
  search: string,
) {
  const needle = search.trim().toLowerCase();
  const matches = (text: string): boolean =>
    text.toLowerCase().includes(needle);
  const servers = allServers.filter(
    (server) =>
      matches(server.name) ||
      matches(
        serviceRows.find((row) => row.tools?.serverId === server.serverId)
          ?.events?.installs[0]?.vendorAccountLabel ?? "",
      ) ||
      matches(connectorDisplayName(server)) ||
      (server.url !== null && matches(server.url)),
  );
  const available = CONNECTOR_CATALOGUE.filter(
    (entry) =>
      matches(entry.name) ||
      matches(entry.category) ||
      matches(
        serviceRows.find((row) => row.catalogueId === entry.id)?.events
          ?.installs[0]?.vendorAccountLabel ?? "",
      ),
  ).filter((entry) => {
    const service = serviceRows.find((row) => row.catalogueId === entry.id);
    if (entry.id === "github") return false;
    if (environmentId !== null) {
      return (
        service !== undefined &&
        !allServers.some(
          (server) => server.serverId === service.tools?.serverId,
        )
      );
    }
    return !allServers.some((server) =>
      sameConnectorUrl(server.url, entry.url),
    );
  });
  return { servers, available, matches };
}

function resolveConnectorUsageEnvironmentId(
  visit: ConnectorVisit | undefined,
  servicesSucceeded: boolean,
  environmentId: string | null,
): string | null {
  if (visit !== undefined || !servicesSucceeded) return null;
  return environmentId;
}

function isServiceGateClosed(
  environmentId: string | null,
  viewAllowed: boolean,
): boolean {
  return environmentId !== null && !viewAllowed;
}

function useHandOverActivation(args: {
  readonly activationReady: boolean;
  readonly environmentId: string | null;
  readonly livePending: {
    readonly serverId: string;
    readonly attempt: number;
    readonly nextStep: DirectStartProvider | null;
    readonly origin: EnvironmentCloud | null;
  } | null;
  readonly activeAttemptRef: React.RefObject<number>;
  readonly handOver: (environmentId: string) => Promise<unknown>;
  readonly queries: QueryClient;
  readonly refetchConnectorServices: () => Promise<unknown>;
  readonly resumeAfterTools: (
    step: DirectStartProvider,
    origin: EnvironmentCloud | null,
    serverId: string | null,
  ) => void;
  readonly onClearPending: () => void;
}): void {
  const handOverAttemptRef = useRef(0);
  const {
    activationReady,
    environmentId,
    livePending,
    activeAttemptRef,
    handOver,
    queries,
    refetchConnectorServices,
    resumeAfterTools,
    onClearPending,
  } = args;
  useEffect(() => {
    if (!activationReady || environmentId === null || livePending === null) {
      return;
    }
    if (livePending.origin === null || !livePending.origin.onOriginSignIn()) {
      return;
    }
    const attempt = livePending.attempt;
    if (handOverAttemptRef.current === attempt) return;
    handOverAttemptRef.current = attempt;
    void handOver(environmentId).finally(() => {
      if (activeAttemptRef.current !== attempt) return;
      activeAttemptRef.current += 1;
      onClearPending();
      void invalidateBotConnectorSettings(queries);
      void refetchConnectorServices();
      if (livePending.nextStep !== null) {
        resumeAfterTools(
          livePending.nextStep,
          livePending.origin,
          livePending.serverId,
        );
      }
    });
  }, [
    activationReady,
    activeAttemptRef,
    environmentId,
    handOver,
    livePending,
    onClearPending,
    queries,
    refetchConnectorServices,
    resumeAfterTools,
  ]);
}

function usePendingAttemptExpiry(
  pendingAttempt: {
    readonly attempt: number;
    readonly expiresAt: number;
  } | null,
  activeAttemptRef: React.RefObject<number>,
  onClear: () => void,
): void {
  useEffect(() => {
    if (pendingAttempt === null) return;
    const timeout = window.setTimeout(
      () => {
        if (activeAttemptRef.current !== pendingAttempt.attempt) return;
        activeAttemptRef.current += 1;
        onClear();
      },
      Math.max(0, pendingAttempt.expiresAt - Date.now()),
    );
    return () => window.clearTimeout(timeout);
  }, [activeAttemptRef, onClear, pendingAttempt]);
}

/** A service row's status is the combined read's, so a new sign-in refreshes it once. */
function useSignedInAttemptRefresh(
  attempt: number | null,
  refetch: () => Promise<unknown>,
): void {
  const refreshed = useRef<number | null>(null);
  useEffect(() => {
    if (attempt === null || refreshed.current === attempt) return;
    refreshed.current = attempt;
    void refetch();
  }, [attempt, refetch]);
}

function githubServerRows(
  rows: RenderedConnectorRows["rows"],
  query: UseQueryResult<readonly ConfigurationConnectorServer[], HostRpcError>,
) {
  const listed = query.isSuccess ? query.data : [];
  const githubService = rows.find((row) => row.catalogueId === "github");
  const githubIds = new Set(
    githubService && "github" in githubService
      ? githubService.github.accounts.map((account) => account.toolsServerId)
      : [],
  );
  const managed: ConfigurationConnectorServer[] = [];
  const legacy: ConfigurationConnectorServer[] = [];
  const genericServers: ConfigurationConnectorServer[] = [];
  for (const server of listed) {
    if (server.managedGithub !== undefined) managed.push(server);
    else if (!githubIds.has(server.serverId)) {
      if (isGithubMcpUrl(server.url)) legacy.push(server);
      else if (server.serverId !== githubService?.tools?.serverId)
        genericServers.push(server);
    }
  }
  const toolBackedConnectors = new Map(
    genericServers.map((server) => [
      server.serverId,
      connectorDisplayName(server),
    ]),
  );
  for (const server of legacy) {
    toolBackedConnectors.set(server.serverId, server.name);
  }
  return {
    genericServers,
    toolBackedConnectors,
    githubServers: { hasService: githubService !== undefined, managed, legacy },
  };
}

function matchesGithub(
  github: GithubConnection,
  {
    hasService,
    managed,
    legacy,
  }: {
    readonly hasService: boolean;
    readonly managed: readonly ConfigurationConnectorServer[];
    readonly legacy: readonly ConfigurationConnectorServer[];
  },
  matches: (text: string) => boolean,
) {
  return (
    (managed.length > 0 ||
      legacy.length > 0 ||
      hasService ||
      github.waiting ||
      github.message !== null) &&
    (matches("GitHub") ||
      legacy.some(
        (server) =>
          matches(server.name) || (server.url !== null && matches(server.url)),
      ) ||
      managed.some((server) =>
        matches(server.managedGithub?.accountLogin ?? ""),
      ) ||
      github.row?.github.accounts.some((account) =>
        matches(account.accountLogin ?? ""),
      ))
  );
}

function EnvironmentMcpServers({
  services,
  visit,
}: {
  readonly visit: ConnectorVisit | undefined;
  readonly services: ConnectorServicesResult;
}): ReactNode {
  const [pendingAttempt, setPendingAttempt] = useState<{
    serverId: string;
    attempt: number;
    expiresAt: number;
    nextStep: DirectStartProvider | null;
    origin: EnvironmentCloud | null;
  } | null>(null);
  const activeAttempt = useRef(0);
  const viewAlive = useRef<boolean>(true);
  useLayoutEffect(() => {
    viewAlive.current = true;
    return () => {
      viewAlive.current = false;
      activeAttempt.current += 1;
    };
  }, []);
  const serviceViewAllowed = services.isViewAllowed;
  const refetchConnectorServices = services.refetch;
  const livePending = liveConnectorAttempt(
    serviceViewAllowed(),
    pendingAttempt,
  );
  const query = useConfigurationMcpServersQuery(livePending !== null);
  const providers = useMcpProviders();
  const canEdit = useCanEditConfiguration();
  const name = useConfigurationName();
  const source = useConfigurationSource();
  const handOver = useEnvironmentHandOver();
  const queries = useQueryClient();
  const cloudSource = useEnvironmentCloud();
  const openLink = useOpenLink();
  // Captured in the render the rows below are built from, so every stamp this
  // page sends travels with the answer it was read from.
  const renderedRead = useRenderedConnectorServicesRead(services.answer);
  const pageCurrent = useCallback(
    (): boolean => viewAlive.current && serviceViewAllowed(),
    [serviceViewAllowed],
  );
  const [adding, setAdding] = useState(false);
  const [fallback, setFallback] = useState<NewTokenConnector | null>(null);
  const [editingToken, setEditingToken] =
    useState<ExistingTokenConnector | null>(null);
  const [search, setSearch] = useState("");
  const [issue, setIssue] = useState<ConfigurationWriteIssue>(null);
  const [connectRefusal, setConnectRefusal] =
    useState<SavedConnectRefusal | null>(null);
  // A spent read may take down the rows before the mutation callback runs.
  // Store only the fixed refusal line while the write still owns this view.
  const rememberConnectRefusal = useCallback(
    (line: string, origin: EnvironmentCloud): void => {
      if (!pageCurrent() || !origin.onOriginSignIn()) return;
      setConnectRefusal({ line, origin });
    },
    [pageCurrent, setConnectRefusal],
  );
  const action = useConnectorAction((reason, origin) =>
    rememberConnectRefusal(connectRefusalLine(reason), origin),
  );
  const direct = useDirectConnectorAction((error, origin) =>
    rememberConnectRefusal(directConnectFailureLine(error), origin),
  );
  const [findingCreatedServer, setFindingCreatedServer] = useState(false);
  const { toolsPending, held: actionsHeld } = connectorActionState(
    action.isPending,
    direct.isPending,
    livePending !== null,
    findingCreatedServer,
  );
  const mutateDirect = direct.mutate;
  const [awaitingInstall, setAwaitingInstall] = useState<string | null>(null);
  const environmentId = source.kind === "pool" ? source.environmentId : null;
  const overrideHosts = useEnvironmentOverrideHosts();
  const overrideSummary = useHostOverridesSummaryReadQuery({
    environmentId,
    enabled: visit === undefined && environmentId !== null,
  });
  const viewAllowed = serviceViewAllowed();
  const usageEnvId = resolveConnectorUsageEnvironmentId(
    visit,
    services.isSuccess,
    environmentId,
  );
  const usage = useConnectorUsageQuery(usageEnvId, services.isFetching);
  const github = useGithubConnect(
    services,
    canEdit,
    "settings",
    () => undefined,
  );
  const rows = connectorServiceRows(services);
  const { genericServers, githubServers, toolBackedConnectors } =
    githubServerRows(rows, query);
  const members = firstByHostId(overrideHosts);
  const differences = connectorDifferencesByServer(
    overrideSummary.data,
    members,
  );
  const githubRow = githubSettingsRow(github, providers, {
    managed: githubServers.managed,
    legacy: githubServers.legacy,
    overrideHosts: members,
    differences,
    toolsPending,
    usage,
    canEdit,
    onIssue: setIssue,
  });
  const startNextStep = useCallback(
    (
      step: DirectStartProvider,
      origin: EnvironmentCloud | null,
      fence: {
        readonly actionSnapshot: ConnectorServiceActionSnapshot;
        readonly read: ConnectorServicesFencedRead | null;
      },
      catalogueId: string,
    ): void => {
      if (
        !pageCurrent() ||
        origin === null ||
        !origin.onOriginSignIn() ||
        source.kind !== "pool"
      )
        return;
      setIssue(null);
      setConnectRefusal(null);
      mutateDirect(
        {
          kind: "start",
          provider: step,
          environmentId: source.environmentId,
          actionSnapshot: fence.actionSnapshot,
          read: fence.read,
          viewCurrent: pageCurrent,
        },
        {
          onSuccess: (result) => {
            if (
              !("url" in result) ||
              !pageCurrent() ||
              !origin.onOriginSignIn()
            )
              return;
            setIssue(null);
            setAwaitingInstall(catalogueId);
          },
          onError: (error) => {
            if (!pageCurrent() || !origin.onOriginSignIn()) return;
            setAwaitingInstall(null);
            rememberConnectRefusal(directConnectFailureLine(error), origin);
          },
        },
      );
    },
    [
      mutateDirect,
      pageCurrent,
      rememberConnectRefusal,
      setIssue,
      setConnectRefusal,
      setAwaitingInstall,
      source,
    ],
  );
  const resumeAfterTools = useCallback(
    (
      step: DirectStartProvider,
      origin: EnvironmentCloud | null,
      serverId: string | null,
    ): void => {
      if (
        origin === null ||
        environmentId === null ||
        serverId === null ||
        !pageCurrent() ||
        !origin.onOriginSignIn()
      )
        return;
      void listConfigurationConnectors(origin, environmentId)
        .then((answer) => {
          if (!pageCurrent() || !origin.onOriginSignIn()) return;
          const row = answer.connectors.find(
            (item) =>
              item.tools?.serverId === serverId &&
              item.tools.status === "connected" &&
              item.events?.status === "disconnected" &&
              !isManagedElsewhere(item.events) &&
              connectorCatalogueProvider(item.catalogueId) === step,
          );
          if (row === undefined) {
            setIssue({ kind: "refused", line: CONNECT_FAILED });
            return;
          }
          startNextStep(
            step,
            origin,
            { actionSnapshot: row.actionSnapshot, read: null },
            row.catalogueId,
          );
        })
        .catch(() => {
          if (pageCurrent())
            setIssue({ kind: "refused", line: CONNECT_FAILED });
        });
    },
    [environmentId, pageCurrent, setIssue, startNextStep],
  );
  useInstallReturnRefresh({
    catalogueId: awaitingInstall,
    environmentId,
    cloudSource,
    pageCurrent,
    queries,
    refetch: refetchConnectorServices,
    onReturned: () => setAwaitingInstall(null),
  });
  const stopWaiting = useCallback((): void => {
    activeAttempt.current += 1;
    setPendingAttempt(null);
  }, []);
  const clearPendingAttempt = useCallback(() => setPendingAttempt(null), []);
  usePendingAttemptExpiry(pendingAttempt, activeAttempt, clearPendingAttempt);
  const pending = pendingServerState(query.data, livePending?.serverId ?? null);
  const listedConnected = pending.connected;
  const connecting = listedConnected ? null : livePending;
  useSignedInAttemptRefresh(
    listedConnected ? (livePending?.attempt ?? null) : null,
    refetchConnectorServices,
  );
  useHandOverActivation({
    activationReady: pending.activationReady,
    environmentId,
    livePending,
    activeAttemptRef: activeAttempt,
    handOver,
    queries,
    refetchConnectorServices,
    resumeAfterTools,
    onClearPending: clearPendingAttempt,
  });
  if (
    query.isPending ||
    query.isError ||
    isServiceGateClosed(environmentId, viewAllowed)
  ) {
    const showGithub = canShowGithubDuringGate(visit, viewAllowed, github);
    const gate = connectorServicesGate({
      showGithub,
      visit,
      queryPending: query.isPending,
      queryError: query.isError,
      name,
      refusal: connectRefusal,
      stopControl: (
        <WaitingControl
          failed={query.isError}
          waiting={livePending !== null}
          stop={stopWaiting}
        />
      ),
      onRetryQuery: () => void query.refetch(),
      environmentId,
      viewAllowed: serviceViewAllowed(),
      accessRefused: services.accessRefused,
      onRetryServices: () => void refetchConnectorServices(),
    });
    return showGithub ? (
      <>
        {gate}
        {githubRow}
      </>
    ) : (
      gate
    );
  }
  const { combinedUnavailable, loadingServices, servicesNotice } =
    connectorServicesReadState(environmentId, services, name);
  const combined: RenderedConnectorRows = {
    rows,
    read: renderedRead,
  };
  const dialogs = visibleConnectorDialogs(
    fallback,
    editingToken,
    combinedUnavailable,
    genericServers,
  );
  const { servers, available, matches } = filterEnvironmentConnectors(
    genericServers,
    combined.rows,
    environmentId,
    search,
  );
  const showGithub = matchesGithub(github, githubServers, matches);
  const editCreatedToken = (
    serverId: string,
    origin: EnvironmentCloud,
  ): void => {
    // The editor still belongs to this press until the newly created row is read.
    setFindingCreatedServer(true);
    void query
      .refetch()
      .then((result) => {
        if (!pageCurrent() || !origin.onOriginSignIn()) return;
        if (!result.isSuccess) return;
        const server = result.data.find((row) => row.serverId === serverId);
        if (server === undefined) {
          setIssue({
            kind: "refused",
            line: "Couldn't read this connector. Try again.",
          });
          return;
        }
        setEditingToken({
          server,
          enableAfterSave: true,
          notice: BROWSER_SIGN_IN_UNAVAILABLE,
        });
      })
      .catch(() => {
        if (!pageCurrent() || !origin.onOriginSignIn()) return;
        setIssue({
          kind: "refused",
          line: "Couldn't read this connector. Try again.",
        });
      })
      .finally(() => setFindingCreatedServer(false));
  };
  const noteRefusal = (
    result: {
      readonly reason: string | null;
      readonly serverId: string | null;
    },
    next: Parameters<typeof action.mutate>[0],
    origin: EnvironmentCloud,
  ): boolean => {
    if (result.reason === null) return false;
    if (next.kind === "disconnect") {
      setIssue({ kind: "refused", line: DISCONNECT_FAILED });
      return true;
    }
    rememberConnectRefusal(connectRefusalLine(result.reason), origin);
    if (
      result.reason === "oauth_client_unconfigured" &&
      next.kind === "create"
    ) {
      if (result.serverId === null) {
        setFallback({
          entry: next.entry,
          name: next.name,
          notice: BROWSER_SIGN_IN_UNAVAILABLE,
        });
      } else {
        editCreatedToken(result.serverId, origin);
      }
      return true;
    }
    if (
      next.kind === "connect" &&
      (result.reason === "oauth_client_unconfigured" ||
        result.reason === "connector_credential_conflict")
    ) {
      const server = query.data.find((row) => row.serverId === next.serverId);
      if (server !== undefined) {
        setEditingToken({
          server,
          enableAfterSave: result.reason === "oauth_client_unconfigured",
          notice: connectRefusalLine(result.reason),
        });
        return true;
      }
    }
    return true;
  };
  const run = (
    next: Parameters<typeof action.mutate>[0],
    nextStep: DirectStartProvider | null,
  ): void => {
    const origin = cloudSource?.() ?? null;
    setIssue(null);
    setConnectRefusal(null);
    action.mutate(next, {
      onSuccess: (result) => {
        if (!pageCurrent() || origin === null || !origin.onOriginSignIn())
          return;
        if (noteRefusal(result, next, origin)) return;
        setIssue(null);
        if (result.authorizationUrl === null) void refetchConnectorServices();
        if (result.authorizationUrl !== null && result.serverId !== null) {
          const attempt = ++activeAttempt.current;
          setPendingAttempt({
            serverId: result.serverId,
            attempt,
            expiresAt: Date.now() + 10 * 60 * 1000,
            nextStep,
            origin,
          });
          if (!pageCurrent()) return;
          void openLink(result.authorizationUrl, "auth", null).catch(() => {
            if (activeAttempt.current !== attempt) return;
            activeAttempt.current += 1;
            setPendingAttempt(null);
            setIssue({ kind: "refused", line: CONNECT_FAILED });
          });
        } else if (nextStep !== null) {
          resumeAfterTools(nextStep, origin, result.serverId);
        }
      },
    });
  };
  /** A service with every part connected: the atomic action, or the guarded tools row. */
  const disconnectService = (
    service: EnvironmentConnectorSummary,
    environmentId: string,
  ): void => {
    const catalogueId = ownedCatalogueId(service.catalogueId);
    const managedWithoutTools =
      isManagedElsewhere(service.events) && service.tools === null;
    if (
      catalogueId !== null &&
      !managedWithoutTools &&
      service.events !== null
    ) {
      setConnectRefusal(null);
      mutateDirect(
        {
          kind: "disconnect",
          environmentId,
          catalogueId,
          actionSnapshot: service.actionSnapshot,
          read: renderedRead,
          viewCurrent: pageCurrent,
        },
        {
          onSuccess: () => setIssue(null),
          onError: () => setIssue({ kind: "refused", line: DISCONNECT_FAILED }),
        },
      );
      return;
    }
    const toolsServerId = service.tools?.serverId ?? null;
    if (toolsServerId === null) return;
    run(
      {
        kind: "disconnect",
        environmentId,
        serverId: toolsServerId,
        fence: {
          stamp: {
            catalogueId: service.catalogueId,
            actionSnapshot: service.actionSnapshot,
          },
          read: renderedRead,
        },
      },
      null,
    );
  };
  const runService = (
    service: EnvironmentConnectorSummary,
    entry: ConnectorCatalogueEntry | undefined,
  ): void => {
    if (environmentId === null || service.catalogueId === "github") return;
    const step = unifiedConnectStep(service);
    if (step.kind === "done") {
      disconnectService(service, environmentId);
      return;
    }
    if (step.kind === "unavailable") return;
    if (step.kind === "tools") {
      const fence: GuardedConnectorFence = {
        stamp: {
          catalogueId: service.catalogueId,
          actionSnapshot: service.actionSnapshot,
        },
        read: renderedRead,
      };
      if (step.serverId !== null) {
        run(
          {
            kind: "connect",
            environmentId,
            serverId: step.serverId,
            fence,
          },
          step.next,
        );
      } else if (entry !== undefined) {
        run(
          {
            kind: "create",
            environmentId,
            entry,
            name: availableConnectorName(
              entry.id,
              query.data.map((item) => item.name),
            ),
            fence,
            current: pageCurrent,
          },
          step.next,
        );
      }
      return;
    }
    startNextStep(
      step.provider,
      cloudSource?.() ?? null,
      { actionSnapshot: service.actionSnapshot, read: renderedRead },
      service.catalogueId,
    );
  };
  const pressListedConnector = (
    server: ConfigurationConnectorServer,
    model: ListedConnectorModel,
  ): void => {
    const service = model.service;
    if (service !== undefined && service.tools !== null) {
      const entry = CONNECTOR_CATALOGUE.find(
        (candidate) => candidate.id === service.catalogueId,
      );
      // A connector that takes a token rather than an authorization page -
      // the same ones the catalogue offers an "Add" for - is connected by
      // saving one, with this row's rendered fence on the save.
      const tokenOnly =
        entry !== undefined &&
        (entry.signIn === "none" || entry.id === "square");
      if (tokenOnly && unifiedConnectStep(service).kind === "tools") {
        setEditingToken({ server, enableAfterSave: true, notice: null });
        return;
      }
      runService(service, entry);
      return;
    }
    if (source.kind !== "pool") return;
    if (!model.connected && catalogueEntry(server.url)?.id === "square") {
      setEditingToken({
        server,
        enableAfterSave: true,
        notice: null,
      });
      return;
    }
    if (model.connected) {
      run(
        {
          kind: "disconnect",
          environmentId: source.environmentId,
          serverId: server.serverId,
          fence: null,
        },
        null,
      );
      return;
    }
    run(
      {
        kind: "connect",
        environmentId: source.environmentId,
        serverId: server.serverId,
        fence: null,
      },
      null,
    );
  };
  const clearListedCredential = (
    server: ConfigurationConnectorServer,
  ): void => {
    const fence = renderedToolsFence(combined, server, query.data);
    if (source.kind !== "pool" || fence === "pending") return;
    run(
      {
        kind: "disconnect",
        environmentId: source.environmentId,
        serverId: server.serverId,
        fence,
      },
      null,
    );
  };
  const writeDialogs = (
    <ConnectorWriteDialogs
      adding={adding}
      onCloseAdding={() => setAdding(false)}
      fallback={dialogs.fallback}
      combined={combined}
      listed={query.data}
      onCloseFallback={() => {
        setFallback(null);
        setConnectRefusal(null);
      }}
      editingToken={dialogs.editing}
      onIssue={setIssue}
      onCloseEditing={() => {
        setEditingToken(null);
        setConnectRefusal(null);
      }}
    />
  );
  const connectFeedback = inlineConnectFeedback(
    connectRefusal,
    action.isPending,
    direct.isPending,
    dialogs.hasNotice,
  );
  if (visit !== undefined) {
    return (
      <McpPage>
        {connectFeedback}
        <ConfigurationWriteFeedback issue={issue} />
        {servicesNotice}
        <VisitTarget
          visit={visit}
          name={name}
          environmentId={environmentId}
          services={services}
          rows={combined.rows}
          listed={genericServers}
          canEdit={canEdit}
          pending={actionsHeld}
          waiting={awaitingInstall !== null}
          onRetry={() => {
            void query.refetch();
            void refetchConnectorServices();
          }}
          pageCurrent={pageCurrent}
          runService={runService}
          pressListedConnector={pressListedConnector}
        />
        {writeDialogs}
      </McpPage>
    );
  }
  return (
    <McpPage
      headerAction={
        <EnvironmentConnectorOverridesContext.Provider
          value={toolBackedConnectors}
        >
          <SetForOneHostButton
            tab="providers"
            providerId={null}
            segment="connectors"
            focusKey={null}
            returnTo={{
              section: "mcp-servers",
              label: "Connectors",
              providerId: null,
            }}
            scope={{
              kinds: ["mcp_server_toggle", "host_mcp_server"],
              exactKey: null,
              keyPrefix: null,
              keys: null,
              envOs: null,
            }}
            hostFilterLabel="Connectors"
            providerOff={false}
            providerDisplayName={null}
            selectedOs="any"
          />
        </EnvironmentConnectorOverridesContext.Provider>
      }
    >
      <section className="flex flex-col gap-3" aria-label="Connectors">
        {connectFeedback}
        <ConfigurationWriteFeedback issue={issue} />
        {servicesNotice}
        <ConnectedServersHeading
          canEdit={canEdit}
          onAdd={() => setAdding(true)}
        />
        {livePending !== null ? (
          <Button type="button" size="sm" variant="ghost" onClick={stopWaiting}>
            Stop waiting
          </Button>
        ) : null}
        <EmptyConnectorHostLine
          empty={query.data.length === 0}
          providers={providers}
        />
        <ConnectorCatalogueList
          loading={loadingServices}
          search={search}
          onSearch={setSearch}
          rows={[
            ...servers.map((server) => {
              const model = listedConnectorModel(
                server,
                combined.rows,
                combinedUnavailable,
                query.data,
              );
              return {
                key: "server:" + server.serverId,
                connected:
                  !model.uncertain &&
                  (model.owned ? model.connected : connectorConfigured(server)),
                content: (
                  <ListedConnectorRow
                    usage={usage}
                    server={server}
                    combined={combined}
                    model={model}
                    connectingServerId={connecting?.serverId ?? null}
                    canEdit={canEdit}
                    pool={source.kind === "pool"}
                    actionPending={toolsPending}
                    actionsHeld={actionsHeld}
                    providers={providers}
                    onPress={pressListedConnector}
                    onClearCredential={clearListedCredential}
                    onIssue={setIssue}
                    overrideHosts={members}
                    difference={differences.get(server.serverId)}
                  />
                ),
              };
            }),
            ...(showGithub
              ? [
                  {
                    key: "github",
                    connected: isGithubConnected(github, githubServers.legacy),
                    content: githubRow,
                  },
                ]
              : []),
            ...available.map((entry) => {
              const service = combined.rows.find(
                (row) => row.catalogueId === entry.id,
              );
              const ownedService =
                service !== undefined &&
                ownedCatalogueId(service.catalogueId) !== null
                  ? service
                  : undefined;
              const connected =
                ownedService !== undefined &&
                connectorServiceConnected(ownedService);
              return {
                key: entry.id,
                connected,
                content: (
                  <ConnectorCatalogueRow
                    name={entry.name}
                    catalogueId={entry.id}
                    connected={connected}
                    subtitle={!canEdit && !connected ? "Not connected" : null}
                    service={service}
                    usage={usage}
                    actions={
                      canEdit && source.kind === "pool" ? (
                        <Button
                          type="button"
                          size="sm"
                          disabled={
                            actionsHeld ||
                            serviceActionUnavailable(ownedService, undefined) ||
                            query.data.some(
                              (server) =>
                                catalogueEntry(server.url)?.id === entry.id &&
                                toolsReadsDisagree({
                                  url: server.url,
                                  combined: combined.rows,
                                  listed: query.data,
                                }),
                            )
                          }
                          onClick={() => {
                            const name = availableConnectorName(
                              entry.id,
                              query.data.map((server) => server.name),
                            );
                            if (entry.id === "square") {
                              setFallback({ entry, name, notice: null });
                              return;
                            }
                            if (service !== undefined) {
                              runService(service, entry);
                              return;
                            }
                            run(
                              {
                                kind: "create",
                                environmentId: source.environmentId,
                                entry,
                                name,
                                fence: null,
                                current: pageCurrent,
                              },
                              null,
                            );
                          }}
                        >
                          {availableActionLabel(entry, connected)}
                        </Button>
                      ) : null
                    }
                  />
                ),
              };
            }),
            ...CONNECTOR_SERVICE_ONLY_CATALOGUE.flatMap((entry) => {
              if (
                entry.connectScope !== "environment" ||
                environmentId === null
              )
                return [];
              const service = combined.rows.find(
                (row) => row.catalogueId === entry.id,
              );
              if (
                !service?.events ||
                !(
                  matches(entry.name) ||
                  matches(service.events.installs[0]?.vendorAccountLabel ?? "")
                )
              )
                return [];
              const connected = connectorServiceConnected(service);
              return [
                {
                  key: entry.id,
                  connected,
                  content: (
                    <ConnectorCatalogueRow
                      name={entry.name}
                      catalogueId={entry.id}
                      connected={connected}
                      subtitle={!canEdit && !connected ? "Not connected" : null}
                      service={service}
                      usage={usage}
                      actions={
                        canEdit && source.kind === "pool" ? (
                          <Button
                            type="button"
                            size="sm"
                            disabled={
                              actionsHeld ||
                              unifiedConnectStep(service).kind === "unavailable"
                            }
                            onClick={() => runService(service, undefined)}
                          >
                            {connected ? "Disconnect" : "Connect"}
                          </Button>
                        ) : null
                      }
                    />
                  ),
                },
              ];
            }),
          ]}
        />
        {writeDialogs}
      </section>
    </McpPage>
  );
}

function hasEvents(service: EnvironmentConnectorSummary | undefined): boolean {
  return service !== undefined && service.events !== null;
}

function serviceActionUnavailable(
  service: EnvironmentConnectorSummary | undefined,
  server: EnvironmentMcpServer | undefined,
): boolean {
  if (service === undefined || ownedCatalogueId(service.catalogueId) === null)
    return false;
  if (
    service.tools !== null &&
    service.tools.serverId !== null &&
    server === undefined
  )
    return true;
  if (service.events === null) return false;
  if (unifiedConnectStep(service).kind === "unavailable") return true;
  return isManagedElsewhere(service.events);
}

function EmptyConnectorHostLine(props: {
  readonly empty: boolean;
  readonly providers: readonly ProviderId[];
}): ReactNode {
  if (!props.empty) return null;
  return (
    <TeamViewingHostBinding unavailable={null}>
      <OnHostOnlyServersLine
        providers={props.providers}
        environmentNames={[]}
      />
    </TeamViewingHostBinding>
  );
}

function connectorServiceRows(
  services: ConnectorServicesResult,
): readonly EnvironmentConnectorSummary[] {
  return services.data?.connectors ?? [];
}

function connectorServicesReadState(
  environmentId: string | null,
  services: ConnectorServicesResult,
  name: string,
) {
  if (environmentId === null || services.data !== undefined) {
    return {
      combinedUnavailable: false,
      loadingServices: false,
      servicesNotice: null,
    };
  }
  const servicesNotice = services.isError ? (
    <TeamReadFailed
      message={mcpReadFailed(name)}
      onRetry={() => void services.refetch()}
    />
  ) : (
    <MutedAgentSpinner />
  );
  return {
    combinedUnavailable: true,
    loadingServices: services.isFetching,
    servicesNotice,
  };
}

function serviceActionLabel(
  service: EnvironmentConnectorSummary | undefined,
  server: ConfigurationConnectorServer,
  connected: boolean,
): string {
  if (service === undefined) return connectorActionLabel(server);
  return connected ? "Disconnect" : "Connect";
}

function availableActionLabel(
  entry: ConnectorCatalogueEntry,
  connected: boolean,
): string {
  if (connected) return "Disconnect";
  return entry.signIn === "none" || entry.id === "square" ? "Add" : "Connect";
}

function ConnectedServersHeading(props: {
  readonly canEdit: boolean;
  readonly onAdd: () => void;
}): ReactNode {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="flex-1" />
      {props.canEdit ? (
        <Button type="button" size="sm" onClick={props.onAdd}>
          Add custom
        </Button>
      ) : null}
    </div>
  );
}

function sameConnectorUrl(first: string | null, second: string): boolean {
  if (first === null) return false;
  try {
    const a = new URL(first);
    const b = new URL(second);
    return (
      a.search === "" &&
      a.hash === "" &&
      a.origin === b.origin &&
      a.pathname.replace(/\/+$/, "") === b.pathname.replace(/\/+$/, "")
    );
  } catch {
    return false;
  }
}

function catalogueEntry(
  url: string | null,
): ConnectorCatalogueEntry | undefined {
  return CONNECTOR_CATALOGUE.find((entry) => sameConnectorUrl(url, entry.url));
}

function catalogueLabel(server: EnvironmentMcpServer): string | null {
  const entry = catalogueEntry(server.url);
  if (entry === undefined) return null;
  if (server.name === entry.id) return entry.name;
  const prefix = `${entry.id}-`;
  if (!server.name.startsWith(prefix)) return null;
  const suffix = server.name.slice(prefix.length);
  const number = Number(suffix);
  return Number.isSafeInteger(number) &&
    number >= 2 &&
    String(number) === suffix
    ? `${entry.name} ${suffix}`
    : null;
}

function connectorDisplayName(server: EnvironmentMcpServer): string {
  return catalogueLabel(server) ?? server.name;
}

function availableConnectorName(id: string, names: readonly string[]): string {
  const used = new Set(names.map((name) => name.toLowerCase()));
  if (!used.has(id)) return id;
  for (let number = 2; ; number += 1) {
    const suffix = `-${number}`;
    const candidate = `${id.slice(0, 64 - suffix.length)}${suffix}`;
    if (!used.has(candidate)) return candidate;
  }
}

function canToggleConnector(
  server: {
    readonly authType: string | null;
    readonly oauthConnected: boolean;
    readonly item: unknown;
    readonly credential: { readonly kind: string };
  },
  pending: boolean,
): boolean {
  return (
    !pending &&
    (server.authType !== "OAUTH" ||
      server.oauthConnected ||
      server.credential.kind === "secret" ||
      server.item !== null)
  );
}

function connectorActionLabel(server: {
  readonly oauthConnected: boolean;
  readonly url: string | null;
}): string {
  if (server.oauthConnected) return "Disconnect";
  if (catalogueEntry(server.url)?.id === "square") return "Add token";
  return "Connect";
}

function connectorConfigured(server: {
  readonly authType: string | null;
  readonly oauthConnected: boolean;
  readonly item: unknown;
}): boolean {
  return server.authType === "OAUTH"
    ? server.oauthConnected
    : server.item !== null;
}

function switchIssue(
  result: EnvironmentConfigurationWriteResponse,
  configuration: string,
  server: string,
  enabled: boolean,
): ConfigurationWriteIssue {
  if (result.outcome === "forbidden") return { kind: "forbidden" };
  if (result.outcome === "refused")
    return {
      kind: "refused",
      line: serverSwitchRefusal(result.reason, configuration, server, enabled),
    };
  return null;
}

function McpServerRow(props: {
  readonly statusBadge: ReactNode;
  readonly overrideHosts: ReadonlyMap<string, EnvironmentOverrideHost>;
  readonly difference: ConnectorDifference | undefined;
  readonly actions: ReactNode;
  readonly server: EnvironmentMcpServer;
  readonly displayName: string;
  readonly providers: readonly ProviderId[];
  readonly canEdit: boolean;
  readonly canToggle: boolean;
  readonly fence: GuardedConnectorFence | null;
  readonly onIssue: (issue: ConfigurationWriteIssue) => void;
}): ReactNode {
  const { server } = props;
  const legacyGithub = isGithubMcpUrl(server.url);
  const catalogueId =
    props.fence?.stamp.catalogueId ?? catalogueEntry(server.url)?.id ?? null;
  const source = useConfigurationSource();
  const name = useConfigurationName();
  const { remove, setEnabled } = useConfigurationMcpServerMutations();
  const fencedRemove = useFencedMcpServerRemove();
  const fencedSetEnabled = useFencedMcpServerSetEnabled();
  const [open, setOpen] = useState(false);
  const [detail, setDetail] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const using = providersUsing(server, props.providers);
  const enabled = server.item !== null;
  const pending = [setEnabled, fencedSetEnabled, remove, fencedRemove].some(
    (write) => write.isPending,
  );
  const removeOpen = props.canEdit && confirming;
  const status =
    open && detail !== null
      ? detail
      : collapsedServerStatus(server, using, props.providers.length);
  return (
    <div className="rounded-lg border border-border/60">
      <div className="flex min-w-0 flex-wrap items-center gap-2 p-3">
        <button
          type="button"
          className="flex min-w-0 grow items-center gap-3 text-left"
          aria-expanded={legacyGithub ? undefined : open}
          disabled={legacyGithub}
          onClick={() => {
            setDetail(null);
            setOpen((current) => !current);
          }}
        >
          <ConnectorMark name={props.displayName} catalogueId={catalogueId} />
          <span className="min-w-0">
            <span className="block truncate text-ui-sm font-medium">
              {props.displayName}
            </span>
            <span className="flex min-w-0 items-center gap-1 text-ui-xs text-muted-foreground">
              {props.statusBadge}
              <ServerStatus enabled={enabled} line={status} />
            </span>
          </span>
        </button>
        {props.difference !== undefined ? (
          <DiffersOnLink
            hosts={props.overrideHosts}
            diffingHostIds={[...props.difference.keys()]}
            filteredProviderTargets={props.difference}
            tab="providers"
            providerId={null}
            segment="connectors"
            focusKey={server.serverId}
            returnTo={{
              section: "mcp-servers",
              label: "Connectors",
              providerId: null,
            }}
            hostFilterLabel={props.displayName}
            className={undefined}
          />
        ) : null}
        {props.actions}
        <div className="flex shrink-0 items-center gap-2">
          {props.canEdit ? (
            <Switch
              aria-label={props.displayName}
              checked={enabled}
              disabled={pending || !props.canToggle}
              onCheckedChange={(next) => {
                if (source.kind !== "pool") return;
                const settled = {
                  // A switch answers a configuration write, not an item
                  // write: it has no conflict to show.
                  onSuccess: (result: EnvironmentConfigurationWriteResponse) =>
                    props.onIssue(
                      switchIssue(result, name, props.displayName, next),
                    ),
                  onError: (error: HostRpcError) =>
                    toastFromHostError(
                      error,
                      serverSwitchFailed(props.displayName, next),
                    ),
                };
                if (props.fence === null) {
                  setEnabled.mutate(
                    {
                      environmentId: source.environmentId,
                      serverId: server.serverId,
                      enabled: next,
                    },
                    settled,
                  );
                  return;
                }
                fencedSetEnabled.mutate(
                  {
                    environmentId: source.environmentId,
                    serverId: server.serverId,
                    enabled: next,
                    fence: props.fence,
                  },
                  settled,
                );
              }}
            />
          ) : null}
          {props.canEdit ? (
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              disabled={pending}
              aria-label={`Remove ${props.displayName}`}
              onClick={() => setConfirming(true)}
            >
              <Trash2 className="size-4" />
            </Button>
          ) : null}
        </div>
      </div>
      <RemoveServerDialog
        server={server}
        displayName={props.displayName}
        open={removeOpen}
        pending={remove.isPending || fencedRemove.isPending}
        onOpenChange={setConfirming}
        onConfirm={() => {
          if (source.kind !== "pool" || !props.canEdit) return;
          const settled = {
            onSuccess: (result: EnvironmentConfigurationWriteResponse) =>
              props.onIssue(
                typedWriteIssue(result, "Couldn't remove this server."),
              ),
            onSettled: () => setConfirming(false),
          };
          if (props.fence === null) {
            remove.mutate(
              {
                environmentId: source.environmentId,
                serverId: server.serverId,
              },
              settled,
            );
            return;
          }
          fencedRemove.mutate(
            {
              environmentId: source.environmentId,
              serverId: server.serverId,
              fence: props.fence,
            },
            settled,
          );
        }}
      />
      {open && !legacyGithub ? (
        <McpServerCardBody
          server={server}
          using={using}
          total={props.providers.length}
          canEdit={props.canEdit}
          onIssue={props.onIssue}
          onDetail={setDetail}
          fence={props.fence}
        />
      ) : null}
    </div>
  );
}

function ServerStatus(props: {
  readonly enabled: boolean;
  readonly line: string;
}): ReactNode {
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-ui-xs text-muted-foreground">
      <span
        aria-hidden
        className={cn(
          "size-1.5 shrink-0 rounded-full",
          props.enabled ? "bg-success" : "bg-muted-foreground/30",
        )}
      />
      <span className="truncate">{props.line}</span>
    </span>
  );
}

function collapsedServerStatus(
  server: EnvironmentMcpServer,
  using: readonly ProviderId[],
  total: number,
): string {
  if (server.item === null)
    return [server.transport, DISABLED_SERVER_PHRASE].join(" · ");
  return [
    serverSwitchLabel(true),
    server.transport,
    providersPhrase(
      using.map((id) => providerDisplayName(id)),
      total,
    ),
  ].join(" · ");
}

/** Remove's confirm: where the server goes from, and what its secret does. */
function RemoveServerDialog(props: {
  readonly server: EnvironmentMcpServer;
  readonly displayName: string;
  readonly open: boolean;
  readonly pending: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onConfirm: () => void;
}): ReactNode {
  const personal = useConfigurationIsPersonal();
  const name = useConfigurationName();
  const { credential } = props.server;
  return (
    <ConfirmDestructiveDialog
      open={props.open}
      onOpenChange={props.onOpenChange}
      title={removeTitle(props.displayName)}
      description={removeReach(personal, name, props.displayName)}
      cascadeSummary={null}
      actionLabel={REMOVE_SERVER_LABEL}
      isPending={props.pending}
      blockedReason={null}
      onConfirm={props.onConfirm}
    >
      {credential.kind === "secret" && credential.secretName !== null ? (
        <p className="px-5 pb-5 text-ui-sm text-muted-foreground">
          {removeSecretLine(credential.secretName, credential.owned)}
        </p>
      ) : null}
    </ConfirmDestructiveDialog>
  );
}

// Keep the native item under its account even when the connectors read is
// unavailable. The only editable fields here are toolToggles and offFor.
function GithubTools(props: {
  readonly server: ConfigurationConnectorServer;
  readonly providers: readonly ProviderId[];
  readonly canEdit: boolean;
  readonly onIssue: (issue: ConfigurationWriteIssue) => void;
}): ReactNode {
  const { server, providers, onIssue } = props;
  const source = useConfigurationSource();
  const { putItem } = useConfigurationMcpServerMutations();
  const slot = useWriteSlot<string>();
  const mayEdit = useCanEditConfigurationNow();
  const [expanded, setExpanded] = useState(false);
  const { item, managedGithub } = server;
  if (!item || !managedGithub || item.key !== managedGithub.nativeKey)
    return null;
  const canEdit = props.canEdit && slot.holder === null;
  const disabledProviders = new Set(item.offFor);
  const save = (
    control: string,
    toggles: McpToolToggles,
    offFor: readonly string[],
  ) => {
    if (!canEdit || !mayEdit() || source.kind !== "pool") return;
    const release = slot.take(control);
    if (!release) return;
    void putItem
      .mutateAsync({
        environmentId: source.environmentId,
        kind: "mcp_server",
        key: item.key,
        os: null,
        value: mcpItemValue(server, toggles, offFor),
        revision: item.revision,
        from: null,
      })
      .then((result) => {
        if (mayEdit()) onIssue(configurationWriteIssue(result));
      })
      .catch(() => undefined)
      .finally(release);
  };
  return (
    <div className="flex flex-col gap-2">
      <button
        type="button"
        className="text-left text-ui-xs underline"
        aria-expanded={expanded}
        onClick={() => setExpanded((value) => !value)}
      >
        {GITHUB_ACCOUNT_COPY.tools(managedGithub.accountLogin)}
      </button>
      {expanded
        ? providers.map((providerId) => {
            const harness = providerIdToGuiHarnessId(providerId);
            const enabled = !disabledProviders.has(harness);
            const label = providerDisplayName(providerId);
            return (
              <div key={providerId} className="flex flex-col gap-2">
                <div className="flex items-center justify-between text-ui-xs">
                  <span className="inline-flex items-center gap-1">
                    {label}
                    {slot.holder === providerId ? <MutedAgentSpinner /> : null}
                  </span>
                  <Switch
                    checked={enabled}
                    aria-label={GITHUB_ACCOUNT_COPY.toolsSwitch(
                      managedGithub.accountLogin,
                      label,
                    )}
                    disabled={!canEdit}
                    onCheckedChange={(next) => {
                      if (
                        !canEdit ||
                        source.kind !== "pool" ||
                        next === enabled
                      )
                        return;
                      const offFor = next
                        ? item.offFor.filter((id) => id !== harness)
                        : [...item.offFor, harness];
                      save(providerId, item.toolToggles, offFor);
                    }}
                  />
                </div>
                {enabled ? (
                  <TeamViewingHostBinding unavailable={null}>
                    <McpServerTools
                      server={server}
                      providerId={providerId}
                      pending={slot.holder}
                      saveToggles={save}
                      canEdit={canEdit}
                    />
                  </TeamViewingHostBinding>
                ) : null}
              </div>
            );
          })
        : null}
    </div>
  );
}

/**
 * One provider's tools of a server, each with its switch, as the viewing host
 * reports them. A tool's switch writes the server's item.
 */
function McpServerTools(props: {
  readonly server: EnvironmentMcpServer;
  readonly providerId: ProviderId;
  readonly canEdit: boolean;
  readonly pending: string | null;
  readonly saveToggles: (
    control: string,
    toggles: McpToolToggles,
    offFor: readonly string[],
  ) => void;
}): ReactNode {
  const source = useConfigurationSource();
  const item = props.server.item;
  const hostId = useAddressableHostId();
  const listEnabled = item !== null && props.providerId !== "antigravity";
  const list = useProvidersMcpList({
    providerId: props.providerId,
    scope: "global",
    workspaceRoot: null,
    enabled: listEnabled,
    pollWhilePending: false,
  });
  if (item === null) return null;
  const harness = providerIdToGuiHarnessId(props.providerId);
  const reported = list.data?.servers.find((row) => row.name === item.key);
  const tools = reported?.tools ?? [];
  const label = providerDisplayName(props.providerId);
  return (
    <div className="flex flex-col gap-2">
      {listEnabled && list.isPending ? <MutedAgentSpinner /> : null}
      {/* The tools are the host's read, not the page's: say where it is. */}
      {list.isError && !list.isFetching ? (
        <TeamReadFailed
          message={`Couldn't read ${label}'s tools for this server.`}
          onRetry={() => retryToolRead(list, hostId)}
        />
      ) : null}
      {list.data !== undefined && reported === undefined ? (
        <p role="status" className="text-ui-xs text-muted-foreground">
          {`${label} hasn't listed this server's tools yet.`}
        </p>
      ) : null}
      {tools.map((tool) => {
        const control = `${props.providerId}:${tool.name}`;
        const enabled = item.toolToggles[harness]?.[tool.name] ?? tool.enabled;
        return (
          <div
            key={tool.name}
            className="flex items-center justify-between gap-3"
          >
            <span className="min-w-0 wrap-anywhere text-ui-sm">
              {tool.name}
              {props.pending === control ? <MutedAgentSpinner /> : null}
            </span>
            <Switch
              aria-label={`${connectorDisplayName(props.server)} ${label} ${tool.name}`}
              checked={enabled}
              disabled={!props.canEdit}
              onCheckedChange={(next) => {
                if (
                  source.kind !== "pool" ||
                  !props.canEdit ||
                  next === enabled
                )
                  return;
                const toggles = {
                  ...item.toolToggles,
                  [harness]: {
                    ...item.toolToggles[harness],
                    [tool.name]: next,
                  },
                };
                props.saveToggles(control, toggles, item.offFor);
              }}
            />
          </div>
        );
      })}
    </div>
  );
}

type ToolListQuery = UseQueryResult<McpListData, HostRpcError>;

/**
 * A person's Retry of a tools read. When the read never reached the computer
 * it went to, that computer's session redials first; a read the computer
 * answered is only asked again.
 */
function retryToolRead(list: ToolListQuery, hostId: string | null): void {
  if (
    hostId !== null &&
    list.error !== null &&
    isHostTransportFailure(list.error)
  ) {
    redialHostForRetry(hostId);
  }
  void list.refetch();
}

/** Each provider retains its own cached read and discovery polling. */
function McpToolReads(props: {
  readonly providers: readonly ProviderId[];
  readonly enabled: boolean;
  readonly lists: readonly ToolListQuery[];
  readonly children: (lists: readonly ToolListQuery[]) => ReactNode;
}): ReactNode {
  const providerId = props.providers.at(0);
  const list = useProvidersMcpList({
    providerId: providerId ?? "claude-code",
    scope: "global",
    workspaceRoot: null,
    enabled:
      props.enabled && providerId !== undefined && providerId !== "antigravity",
    pollWhilePending: false,
  });
  if (providerId === undefined) return props.children(props.lists);
  return (
    <McpToolReads
      providers={props.providers.slice(1)}
      enabled={props.enabled}
      lists={[...props.lists, list]}
    >
      {props.children}
    </McpToolReads>
  );
}

interface McpToolListing {
  readonly providerId: ProviderId;
  readonly enabled: boolean;
}

interface McpToolGroup {
  readonly name: string;
  readonly listed: readonly McpToolListing[];
}

type ToolDraft = Readonly<Record<string, boolean>>;

function McpServerCardBody(props: {
  readonly server: EnvironmentMcpServer;
  readonly using: readonly ProviderId[];
  readonly total: number;
  readonly canEdit: boolean;
  readonly fence: GuardedConnectorFence | null;
  readonly onIssue: (issue: ConfigurationWriteIssue) => void;
  readonly onDetail: (line: string | null) => void;
}): ReactNode {
  if (props.server.item === null) {
    return (
      <McpOpenEditor
        server={props.server}
        using={props.using}
        total={props.total}
        lists={[]}
        toolsKnown={false}
        canEdit={props.canEdit}
        fence={props.fence}
        onIssue={props.onIssue}
        onDetail={props.onDetail}
      />
    );
  }
  return (
    <TeamViewingHostBinding
      unavailable={
        <McpOpenEditor
          server={props.server}
          using={props.using}
          total={props.total}
          lists={[]}
          toolsKnown={false}
          canEdit={props.canEdit}
          fence={props.fence}
          onIssue={props.onIssue}
          onDetail={props.onDetail}
        />
      }
    >
      <McpToolReads providers={props.using} enabled lists={[]}>
        {(lists) => (
          <McpOpenEditor
            server={props.server}
            using={props.using}
            total={props.total}
            lists={lists}
            toolsKnown
            canEdit={props.canEdit}
            fence={props.fence}
            onIssue={props.onIssue}
            onDetail={props.onDetail}
          />
        )}
      </McpToolReads>
    </TeamViewingHostBinding>
  );
}

function McpOpenEditor(props: {
  readonly server: EnvironmentMcpServer;
  readonly using: readonly ProviderId[];
  readonly total: number;
  readonly lists: readonly ToolListQuery[];
  readonly toolsKnown: boolean;
  readonly canEdit: boolean;
  readonly fence: GuardedConnectorFence | null;
  readonly onIssue: (issue: ConfigurationWriteIssue) => void;
  readonly onDetail: (line: string | null) => void;
}): ReactNode {
  const source = useConfigurationSource();
  const { putItem } = useConfigurationMcpServerMutations();
  const put = useConfigurationMcpServerSave(() => UNCHANGED_CREDENTIAL, false);
  // The draft and its baseline are one snapshot: a refreshed server replaces both or neither.
  const [baseline, setBaseline] = useState(props.server);
  // After a save settles saved or as a revision conflict, the next server replaces
  // the draft, edited or not.
  const [adoptNext, setAdoptNext] = useState(false);
  const initial = endpointInitial(baseline);
  const [endpoint, setEndpoint] = useState(initial);
  const groups = groupServerTools(baseline, props.using, props.lists);
  const draft = useToolDraft(groups);
  const endpointDirty = endpoint !== initial;
  const toolsDirty = toolDraftDirty(groups, draft.value, draft.edited);
  if (
    props.server !== baseline &&
    (adoptNext || !(endpointDirty || toolsDirty))
  ) {
    setBaseline(props.server);
    setEndpoint(endpointInitial(props.server));
    draft.reset();
    setAdoptNext(false);
  }
  const canDisableAll = groups.some(
    (group) =>
      draft.value[group.name] ||
      (!draft.edited.has(group.name) &&
        group.listed.some((entry) => entry.enabled)),
  );
  const ready = endpointReady(baseline, endpoint);
  const pending = put.isPending || putItem.isPending;
  const canSave =
    !pending && (toolsDirty || endpointDirty) && (!endpointDirty || ready);
  const { onDetail, toolsKnown } = props;
  const enabledCount = enabledInDraft(groups, draft.value);
  const line =
    toolsKnown && groups.length > 0 ? enabledToolsLine(enabledCount) : null;
  useEffect(() => {
    onDetail(line);
  }, [onDetail, line]);
  const save = (): void => {
    if (source.kind !== "pool" || !canSave) return;
    const item = baseline.item;
    // mcpServers.put writes the item's toggles itself. Sending the stored
    // toggles beside a parallel items.put loses whichever lands last.
    if (endpointDirty) {
      const request = endpointPutRequest(
        baseline,
        endpoint,
        source.environmentId,
        props.fence,
      );
      const saved =
        request === null || !toolsDirty || item === null
          ? request
          : {
              ...request,
              request: {
                ...request.request,
                toolToggles: togglesFromDraft(
                  item.toolToggles,
                  groups,
                  draft.value,
                  draft.edited,
                ),
              },
            };
      if (saved !== null)
        put.mutate(saved, {
          onSuccess: (result) => {
            if (
              result.outcome === "saved" ||
              result.reason === "revision_conflict"
            )
              setAdoptNext(true);
            props.onIssue(
              typedWriteIssue(result, "Couldn't save this server."),
            );
          },
        });
    }
    if (toolsDirty && item !== null && !endpointDirty)
      putItem.mutate(
        {
          environmentId: source.environmentId,
          kind: "mcp_server",
          key: item.key,
          os: null,
          value: mcpItemValue(
            baseline,
            togglesFromDraft(
              item.toolToggles,
              groups,
              draft.value,
              draft.edited,
            ),
            item.offFor,
          ),
          revision: item.revision,
          from: null,
        },
        {
          onSuccess: (result) => {
            if (result.outcome === "saved" || result.outcome === "conflict")
              setAdoptNext(true);
            props.onIssue(configurationWriteIssue(result));
          },
        },
      );
  };
  return (
    <div className="flex flex-col gap-4 border-t border-border/60 px-3 py-4">
      <McpServerDetails
        server={baseline}
        endpoint={endpoint}
        using={props.using}
        total={props.total}
        toolCount={toolsKnown && groups.length > 0 ? groups.length : null}
        canEdit={props.canEdit}
        pending={pending}
        onEndpoint={setEndpoint}
      />
      <ToolReadNotices
        serverKey={baseline.item?.key ?? baseline.name}
        providers={props.using}
        lists={props.lists}
      />
      <McpToolGrid
        serverName={connectorDisplayName(baseline)}
        groups={groups}
        draft={draft.value}
        canEdit={props.canEdit}
        canDisableAll={canDisableAll}
        pending={pending}
        onToggle={draft.setTool}
        onEnableAll={() => draft.setAll(true)}
        onDisableAll={() => draft.setAll(false)}
      />
      <div className="flex justify-end">
        <Button type="button" size="sm" disabled={!canSave} onClick={save}>
          Save changes
        </Button>
      </div>
    </div>
  );
}

function McpServerDetails(props: {
  readonly server: EnvironmentMcpServer;
  readonly endpoint: string;
  readonly using: readonly ProviderId[];
  readonly total: number;
  readonly toolCount: number | null;
  readonly canEdit: boolean;
  readonly pending: boolean;
  readonly onEndpoint: (value: string) => void;
}): ReactNode {
  const label = props.server.transport === "http" ? "Endpoint URL" : "Command";
  const fieldId = `mcp-endpoint-${props.server.serverId}`;
  return (
    <div className="flex flex-col gap-3 rounded-lg bg-foreground/5 p-4">
      <h3 className="text-ui-sm font-medium">Server details</h3>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={fieldId} variant="muted">
          {label}
        </Label>
        <Input
          id={fieldId}
          value={props.endpoint}
          disabled={!props.canEdit || props.pending}
          spellCheck={false}
          aria-label={`${label} for ${connectorDisplayName(props.server)}`}
          onChange={(event) => props.onEndpoint(event.target.value)}
          font="mono"
          size="xs"
        />
      </div>
      <p className="text-ui-xs text-muted-foreground">
        {serverDetailsMeta(
          props.server,
          props.using,
          props.total,
          props.toolCount,
        )}
      </p>
    </div>
  );
}

function serverDetailsMeta(
  server: EnvironmentMcpServer,
  using: readonly ProviderId[],
  total: number,
  toolCount: number | null,
): string {
  const names = using.map((id) => providerDisplayName(id));
  const phrase = providersPhrase(names, total);
  const parts: string[] = [server.transport];
  if (toolCount !== null) parts.push(toolCountPhrase(toolCount));
  parts.push(phrase);
  if (phrase === "all providers" && names.length > 0)
    parts.push(names.join(", "));
  return parts.join(" · ");
}

function endpointInitial(server: EnvironmentMcpServer): string {
  return server.transport === "http"
    ? (server.url ?? "")
    : (server.command ?? "");
}

function formForEndpoint(
  server: EnvironmentMcpServer,
  endpoint: string,
): McpServerForm {
  const form = initialMcpServerForm(server);
  if (server.transport === "http") return { ...form, url: endpoint };
  return { ...form, command: endpoint };
}

function endpointReady(
  server: EnvironmentMcpServer,
  endpoint: string,
): boolean {
  const form = formForEndpoint(server, endpoint);
  return mcpServerReady(form, UNCHANGED_CREDENTIAL);
}

function endpointPutRequest(
  server: EnvironmentMcpServer,
  endpoint: string,
  environmentId: string,
  fence: GuardedConnectorFence | null,
): McpServerSave | null {
  const form = formForEndpoint(server, endpoint);
  if (!mcpServerReady(form, UNCHANGED_CREDENTIAL)) return null;
  return mcpServerSave(form, server, environmentId, fence);
}

function ToolReadNotices(props: {
  readonly serverKey: string;
  readonly providers: readonly ProviderId[];
  readonly lists: readonly ToolListQuery[];
}): ReactNode {
  return (
    <>
      {/* `isLoading`, not `isPending`: a read disabled on purpose (Antigravity's)
          with nothing cached stays pending for good, and the list keeps its
          slot so it lines up with `providers`. */}
      {props.lists.some((list) => list.isLoading) ? (
        <MutedAgentSpinner />
      ) : null}
      {props.lists.map((list, index) => {
        const providerId = props.providers.at(index);
        if (providerId === undefined) return null;
        return (
          <ToolReadNotice
            key={providerId}
            providerId={providerId}
            serverKey={props.serverKey}
            list={list}
          />
        );
      })}
    </>
  );
}

function ToolReadNotice(props: {
  readonly providerId: ProviderId;
  readonly serverKey: string;
  readonly list: ToolListQuery;
}): ReactNode {
  const label = providerDisplayName(props.providerId);
  const hostId = useAddressableHostId();
  if (props.list.isError && !props.list.isFetching)
    return (
      <TeamReadFailed
        message={`Couldn't read ${label}'s tools for this server.`}
        onRetry={() => retryToolRead(props.list, hostId)}
      />
    );
  if (
    props.list.data !== undefined &&
    !props.list.data.servers.some((server) => server.name === props.serverKey)
  )
    return (
      <p role="status" className="text-ui-xs text-muted-foreground">
        {`${label} hasn't listed this server's tools yet.`}
      </p>
    );
  return null;
}

function McpToolGrid(props: {
  readonly serverName: string;
  readonly groups: readonly McpToolGroup[];
  readonly draft: ToolDraft;
  readonly canEdit: boolean;
  readonly canDisableAll: boolean;
  readonly pending: boolean;
  readonly onToggle: (name: string, next: boolean) => void;
  readonly onEnableAll: () => void;
  readonly onDisableAll: () => void;
}): ReactNode {
  if (props.groups.length === 0) return null;
  const enabled = enabledInDraft(props.groups, props.draft);
  const total = props.groups.length;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-ui-sm font-medium">
          {"Available tools "}
          <span className="font-normal text-muted-foreground">
            {`(${enabled} of ${total})`}
          </span>
        </h3>
        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={!props.canEdit || props.pending || enabled === total}
            onClick={props.onEnableAll}
          >
            Enable all
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={!props.canEdit || props.pending || !props.canDisableAll}
            onClick={props.onDisableAll}
          >
            Disable all
          </Button>
        </div>
      </div>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {props.groups.map((group) => (
          <div
            key={group.name}
            className="flex items-center justify-between gap-2 rounded-md border border-border/60 px-3 py-2"
          >
            <McpToolName name={group.name} />
            <Switch
              aria-label={`${props.serverName} ${group.name}`}
              checked={props.draft[group.name]}
              disabled={!props.canEdit || props.pending}
              onCheckedChange={(next) => props.onToggle(group.name, next)}
            />
          </div>
        ))}
      </div>
    </div>
  );
}

function McpToolName(props: { readonly name: string }): ReactNode {
  const { ref, isTruncated } = useIsTextTruncated<HTMLSpanElement>(props.name);
  return (
    <div className="min-w-0 flex-1">
      <TooltipWrapper
        label={isTruncated ? props.name : null}
        side="top"
        sideOffset={undefined}
        align={undefined}
      >
        <span ref={ref} className="block truncate text-ui-sm">
          {props.name}
        </span>
      </TooltipWrapper>
    </div>
  );
}

function groupServerTools(
  server: EnvironmentMcpServer,
  providers: readonly ProviderId[],
  lists: readonly ToolListQuery[],
): readonly McpToolGroup[] {
  const item = server.item;
  if (item === null) return [];
  const tools = new Map<string, McpToolListing[]>();
  lists.forEach((list, index) => {
    const providerId = providers.at(index);
    if (providerId === undefined) return;
    const harness = providerIdToGuiHarnessId(providerId);
    list.data?.servers
      .find((row) => row.name === item.key)
      ?.tools.forEach((tool) => {
        const listed = tools.get(tool.name) ?? [];
        listed.push({
          providerId,
          enabled: item.toolToggles[harness]?.[tool.name] ?? tool.enabled,
        });
        tools.set(tool.name, listed);
      });
  });
  return [...tools].map(([name, listed]) => ({ name, listed }));
}

function useToolDraft(groups: readonly McpToolGroup[]): {
  readonly value: ToolDraft;
  readonly edited: ReadonlySet<string>;
  readonly setTool: (name: string, next: boolean) => void;
  readonly setAll: (next: boolean) => void;
  readonly reset: () => void;
} {
  const signature = groups
    .map(
      (group) =>
        `${group.name}:${group.listed.every((entry) => entry.enabled)}`,
    )
    .join("|");
  const [held, setHeld] = useState(signature);
  const [value, setValue] = useState<ToolDraft>(() => initialToolDraft(groups));
  const [edited, setEdited] = useState<ReadonlySet<string>>(() => new Set());
  if (held !== signature) {
    setHeld(signature);
    setValue(adoptToolDraft(groups, value, edited));
  }
  return {
    value,
    edited,
    setTool: (name, next) => {
      setEdited((current) => {
        const names = new Set(current);
        names.add(name);
        return names;
      });
      setValue((current) => ({ ...current, [name]: next }));
    },
    setAll: (next) => {
      setEdited(new Set(groups.map((group) => group.name)));
      setValue(draftAll(groups, next));
    },
    reset: () => {
      setEdited(new Set());
      setValue(initialToolDraft(groups));
    },
  };
}

/**
 * A key the person has not changed is not an edit, including one filled in
 * while the tool list was still loading. Keep only names they set, and take
 * the rest from the lists that just arrived.
 */
function adoptToolDraft(
  groups: readonly McpToolGroup[],
  draft: ToolDraft,
  edited: ReadonlySet<string>,
): ToolDraft {
  const next: { [name: string]: boolean } = { ...initialToolDraft(groups) };
  for (const group of groups) {
    if (!edited.has(group.name)) continue;
    next[group.name] = draft[group.name];
  }
  return next;
}

function initialToolDraft(groups: readonly McpToolGroup[]): ToolDraft {
  const draft: { [name: string]: boolean } = {};
  for (const group of groups) {
    draft[group.name] = group.listed.every((entry) => entry.enabled);
  }
  return draft;
}

function draftAll(groups: readonly McpToolGroup[], next: boolean): ToolDraft {
  const draft: { [name: string]: boolean } = {};
  for (const group of groups) draft[group.name] = next;
  return draft;
}

/**
 * Whether saving writes this group: only an edited group whose providers do
 * not all match the draft. An untouched group never is, a mixed one included.
 */
function draftChangesGroup(
  group: McpToolGroup,
  draft: ToolDraft,
  edited: ReadonlySet<string>,
): boolean {
  return (
    edited.has(group.name) &&
    group.listed.some((entry) => entry.enabled !== draft[group.name])
  );
}

function toolDraftDirty(
  groups: readonly McpToolGroup[],
  draft: ToolDraft,
  edited: ReadonlySet<string>,
): boolean {
  return groups.some((group) => draftChangesGroup(group, draft, edited));
}

function enabledInDraft(
  groups: readonly McpToolGroup[],
  draft: ToolDraft,
): number {
  return groups.filter((group) => draft[group.name]).length;
}

function enabledToolsLine(count: number): string {
  return count === 1 ? "1 tool enabled" : `${count} tools enabled`;
}

/**
 * A group saving changes gets the draft on every listed harness, so a mixed
 * group turned off still clears the providers that were on.
 */
function togglesFromDraft(
  stored: { [harness: string]: { [tool: string]: boolean } },
  groups: readonly McpToolGroup[],
  draft: ToolDraft,
  edited: ReadonlySet<string>,
): { [harness: string]: { [tool: string]: boolean } } {
  const toggles: { [harness: string]: { [tool: string]: boolean } } = {};
  for (const [harness, tools] of Object.entries(stored)) {
    toggles[harness] = { ...tools };
  }
  for (const group of groups) {
    if (!draftChangesGroup(group, draft, edited)) continue;
    const next = draft[group.name];
    for (const entry of group.listed) {
      const harness = providerIdToGuiHarnessId(entry.providerId);
      toggles[harness] = { ...toggles[harness], [group.name]: next };
    }
  }
  return toggles;
}

/** A cached connected row from before the visit cannot complete a Connect. */
function useVisitReady(
  services: ConnectorServicesResult,
  matches: boolean,
): boolean {
  const [arrival] = useState(() => ({
    sequence: services.answer?.sequence,
    refresh:
      services.answer !== null && !services.isFetching
        ? services.refetch
        : null,
  }));
  useEffect(() => {
    void arrival.refresh?.();
  }, [arrival]);
  return (
    matches &&
    services.isSuccess &&
    !services.isFetching &&
    services.answer !== null &&
    services.answer.sequence !== arrival.sequence &&
    services.isViewAllowed()
  );
}

function VisitTarget(props: {
  readonly visit: ConnectorVisit;
  readonly name: string;
  readonly environmentId: string | null;
  readonly services: ConnectorServicesResult;
  readonly rows: readonly EnvironmentConnectorSummary[];
  readonly listed: readonly ConfigurationConnectorServer[];
  readonly canEdit: boolean;
  readonly pending: boolean;
  readonly waiting: boolean;
  readonly onRetry: () => void;
  readonly pageCurrent: () => boolean;
  readonly runService: (
    service: EnvironmentConnectorSummary,
    entry: ConnectorCatalogueEntry | undefined,
  ) => void;
  readonly pressListedConnector: (
    server: ConfigurationConnectorServer,
    model: ListedConnectorModel,
  ) => void;
}): ReactNode {
  const { visit, services, rows, listed } = props;
  const ready = useVisitReady(
    services,
    props.environmentId === visit.environmentId,
  );
  const service = rows.find((item) => item.catalogueId === visit.catalogueId);
  const server = listed.find(
    (item) => item.serverId === service?.tools?.serverId,
  );
  const entry = CONNECTOR_CATALOGUE.find(
    (item) => item.id === visit.catalogueId,
  );
  const unavailable =
    service === undefined ||
    serviceActionUnavailable(service, server) ||
    listed.some(
      (item) =>
        catalogueEntry(item.url)?.id === visit.catalogueId &&
        toolsReadsDisagree({ url: item.url, combined: rows, listed }),
    ) ||
    (server !== undefined &&
      catalogueEntry(server.url)?.id !== visit.catalogueId);
  return (
    <ConnectorVisitStep
      visit={visit}
      name={props.name}
      service={service}
      ready={ready}
      disabled={!props.canEdit || unavailable}
      pending={props.pending}
      waiting={props.waiting}
      onRetry={props.onRetry}
      onPress={() => {
        if (
          service === undefined ||
          !props.pageCurrent() ||
          unifiedConnectStep(service).kind === "done"
        )
          return;
        if (server === undefined) props.runService(service, entry);
        else {
          const model = listedConnectorModel(server, rows, false, listed);
          if (model.service === service)
            props.pressListedConnector(server, model);
        }
      }}
    />
  );
}

function connectedEventsKey(
  service: EnvironmentConnectorSummary | undefined,
): string | null {
  const key = service?.actionSnapshot.install?.installKey;
  const events = service?.events;
  if (events?.status !== "connected" || key === undefined) return null;
  return events.installs.some(
    (row) => row.id === key && row.status === "connected",
  )
    ? key
    : null;
}

/** A focused Connect visit must never run the row's Disconnect action. */
function ConnectorVisitStep(props: {
  readonly visit: ConnectorVisit;
  readonly name: string;
  readonly service: EnvironmentConnectorSummary | undefined;
  readonly ready: boolean;
  readonly disabled: boolean;
  readonly pending: boolean;
  readonly waiting: boolean;
  readonly onPress: () => void;
  readonly onRetry: () => void;
}): ReactNode {
  const { visit, ready, service, pending } = props;
  const key = connectedEventsKey(service);
  const completion = useRef({ visit, key });
  useLayoutEffect(() => {
    completion.current = { visit, key };
  }, [visit, key]);
  const queries = useQueryClient();
  const label = connectorCatalogueName(visit.catalogueId) ?? visit.catalogueId;
  const complete =
    ready && service !== undefined && connectorServiceConnected(service);
  const button = useRef<HTMLButtonElement>(null);
  const held = useRef(false);
  useLayoutEffect(() => {
    if (!pending) held.current = false;
  });
  useEffect(() => {
    if (complete) {
      // The chat visit pins the first install before refreshing. A second
      // service read may restart this effect with a different account.
      const completed = completion.current;
      if (completed.visit.onConnected !== undefined) {
        completed.visit.onConnected(completed.key, null);
        return;
      }
      let current = true;
      void invalidateBotConnectorSettings(queries).then(() => {
        if (current) completion.current.visit.onReturn(true);
      });
      return () => {
        current = false;
      };
    }
    if (!ready) return;
    button.current?.focus();
  }, [complete, ready, queries]);
  return (
    <div className="flex min-w-0 flex-col gap-3 rounded-lg border border-ring/50 bg-foreground/5 p-3">
      <div className="flex items-center gap-3">
        <ConnectorMark name={label} catalogueId={visit.catalogueId} />
        <div className="min-w-0">
          <div className="truncate font-medium">{label}</div>
          <div className="truncate text-ui-xs text-muted-foreground">
            {props.name}
          </div>
        </div>
      </div>
      {props.waiting ? <span role="status">Waiting for {label}</span> : null}
      {ready && service === undefined ? (
        <span role="status">Unavailable</span>
      ) : null}
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() => visit.onReturn(false)}
        >
          Cancel
        </Button>
        {props.waiting || !ready || service === undefined ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={pending}
            onClick={props.onRetry}
          >
            Refresh
          </Button>
        ) : null}
        <Button
          type="button"
          size="sm"
          ref={button}
          disabled={!ready || props.disabled || pending || complete}
          onClick={() => {
            if (held.current) return;
            held.current = true;
            props.onPress();
          }}
        >
          Continue in browser{pending ? <MutedAgentSpinner /> : null}
        </Button>
      </div>
    </div>
  );
}

function WaitingControl({
  failed,
  waiting,
  stop,
}: {
  readonly failed: boolean;
  readonly waiting: boolean;
  readonly stop: () => void;
}): ReactNode {
  return failed && waiting ? (
    <Button type="button" variant="ghost" onClick={stop}>
      Stop waiting
    </Button>
  ) : null;
}

function canShowGithubDuringGate(
  visit: ConnectorVisit | undefined,
  allowed: boolean,
  github: GithubConnection,
) {
  return visit === undefined && allowed && github.row !== undefined;
}

function isGithubConnected(
  github: GithubConnection,
  legacy: readonly ConfigurationConnectorServer[],
) {
  return (
    github.row?.events.status === "connected" ||
    legacy.some(connectorConfigured)
  );
}

function githubSettingsRow(
  github: GithubConnection,
  providers: readonly ProviderId[],
  props: {
    readonly managed: readonly ConfigurationConnectorServer[];
    readonly legacy: readonly ConfigurationConnectorServer[];
    readonly overrideHosts: ReadonlyMap<string, EnvironmentOverrideHost>;
    readonly differences: ReadonlyMap<string, ConnectorDifference>;
    readonly toolsPending: boolean;
    readonly usage: ConnectorUsageRead;
    readonly canEdit: boolean;
    readonly onIssue: (issue: ConfigurationWriteIssue) => void;
  },
) {
  return (
    <GithubConnectorRow
      connection={github}
      canEdit={props.canEdit}
      focused={false}
    >
      <ConnectorUsage service={github.row} usage={props.usage} />
      {props.legacy.map((server) => (
        <McpServerRow
          key={server.serverId}
          server={server}
          displayName={server.name}
          overrideHosts={props.overrideHosts}
          difference={props.differences.get(server.serverId)}
          providers={providers}
          canEdit={props.canEdit}
          canToggle={canToggleConnector(
            server,
            props.toolsPending || github.busy,
          )}
          statusBadge={null}
          actions={null}
          fence={null}
          onIssue={props.onIssue}
        />
      ))}
      {props.managed.map((server) => (
        <GithubTools
          key={server.serverId}
          server={server}
          providers={providers}
          canEdit={props.canEdit ? !github.busy : false}
          onIssue={props.onIssue}
        />
      ))}
    </GithubConnectorRow>
  );
}
